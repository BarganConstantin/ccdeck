// What the deck does when Anthropic's usage endpoint keeps answering 429.
//
// One backoff, kept by two things: claude-swap's row for the account
// (`backoffUntil`, `last429At`) and the deck's own cooldown in quota-oauth.mjs.
// The deck's self-poll and its `claude --print /usage` run both honour both, a
// 429 seen by either starts the cooldown, and twenty in a row — or a 403 saying
// the organization does not allow the token — makes the deck stop asking.
//
// Nothing here reaches the network or a child process: fetch is a stand-in,
// exec.mjs and claude-accounts.mjs are replaced wholesale, and every home the
// modules resolve points into a temp directory.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rmTempDir } from "./rm-temp-dir";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-quota-429-"));
const ENV_KEYS = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME"] as const;
const PREV = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.CODEX_HOME = join(DIR, "codex");
const inside = (p: string) => resolve(p).startsWith(resolve(DIR));
for (const k of ENV_KEYS) if (!inside(process.env[k]!)) throw new Error(`sandbox escaped: ${k}`);
if (!inside(homedir())) throw new Error(`sandbox escaped: homedir ${homedir()}`);

const { swap } = vi.hoisted(() => ({ swap: { entry: null as unknown } }));
vi.mock("../../server/claude-accounts.mjs", () => ({
  activeAccountUsage: async () => swap.entry,
  requestCollection: async () => false,
}));

const { cli } = vi.hoisted(() => ({ cli: { stdout: "", calls: 0 } }));
vi.mock("../../server/exec.mjs", () => ({
  run: async (_cmd: string, args: string[] = []) => {
    if (args[0] !== "--version") cli.calls++;
    return { ok: true, code: 0, killed: false, timedOut: false, stdout: cli.stdout, stderr: "" };
  },
  pathLookup: (name: string) => `/usr/bin/${name}`,
}));

type Quota = {
  ok: boolean; reason?: string; stale?: boolean; blocked?: boolean; retryAt?: number;
  source?: string; session5hPct?: number; fetchedAt: number;
};
type QuotaModule = {
  fetchClaudeQuota: (o?: { force?: boolean }) => Promise<Quota>;
  maySelfPoll: (a: Record<string, number | boolean>) => boolean;
  retryAtOf: (a: Record<string, number>) => number | null;
  invalidateQuotaCache: () => void;
  resetQuotaPollFloor: () => void;
};
type OAuthModule = {
  startCooldown: (res: unknown, o?: { backoffUntil?: number | null }) => void;
  cooldownUntil: () => number;
  blockedReason: () => string | null;
  noteReadOk: () => void;
  fetchOAuthUsage: (o?: { backoffUntil?: number | null }) => Promise<unknown>;
  GIVE_UP_AFTER_429: number;
};

const MIN = 60_000;
const HOUR = 3_600_000;
const ahead = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

/** claude-swap's row as activeAccountUsage answers it, 50 minutes old: past the
 *  45 it is trusted for, so the poll behind it is the question. */
const row = (extra: Record<string, unknown> = {}) => ({
  num: 2, email: "a@b.c", fetchedAt: Date.now() - 50 * MIN,
  lastGood: { five_hour: { pct: 63, resets_at: ahead(3) }, seven_day: { pct: 18, resets_at: ahead(96) } },
  ...extra,
});

let mod: QuotaModule;
let oauth: OAuthModule;
let fetchCalls: number;
let respond: () => Response;

function writeToken() {
  mkdirSync(join(DIR, "claude"), { recursive: true });
  writeFileSync(join(DIR, "claude", ".credentials.json"),
    JSON.stringify({ claudeAiOauth: { accessToken: "tok-test", expiresAt: Date.now() + 10 * HOUR } }));
}
const tooMany = () => new Response("{}", { status: 429, headers: { "retry-after": "60" } });
const good = () => new Response(JSON.stringify({
  five_hour: { utilization: 10, resets_at: ahead(3) }, seven_day: { utilization: 20, resets_at: ahead(96) },
}), { status: 200 });

beforeEach(async () => {
  // No token unless a case writes one: the file stays, so it is emptied.
  mkdirSync(join(DIR, "claude"), { recursive: true });
  writeFileSync(join(DIR, "claude", ".credentials.json"), "{}");
  swap.entry = null;
  cli.stdout = "Claude Code usage\nCurrent subscription: Max\n";
  cli.calls = 0;
  fetchCalls = 0;
  respond = tooMany;
  vi.stubGlobal("fetch", async () => { fetchCalls++; return respond(); });
  vi.resetModules();
  mod = await import("../../server/quota.mjs") as unknown as QuotaModule;
  oauth = await import("../../server/quota-oauth.mjs") as unknown as OAuthModule;
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
afterAll(() => {
  for (const k of ENV_KEYS) { if (PREV[k] === undefined) delete process.env[k]; else process.env[k] = PREV[k]; }
  rmTempDir(DIR);
});

describe("maySelfPoll with claude-swap's backoff", () => {
  const now = 10 * HOUR;
  const idle = { now, force: true, lastSelfPollAt: 0, rateLimitedUntil: 0 };

  it("refuses while the row's backoff is in the future, forced or not", () => {
    expect(mod.maySelfPoll({ ...idle, backoffUntil: now + MIN })).toBe(false);
    expect(mod.maySelfPoll({ ...idle, force: false, backoffUntil: now + MIN })).toBe(false);
    expect(mod.maySelfPoll({ ...idle, backoffUntil: now - 1 })).toBe(true);
  });

  it("refuses while the last 429 is under an hour old, and not after", () => {
    expect(mod.maySelfPoll({ ...idle, last429At: now - 59 * MIN })).toBe(false);
    expect(mod.maySelfPoll({ ...idle, last429At: now - 61 * MIN })).toBe(true);
    // A row that never saw one says nothing.
    expect(mod.maySelfPoll({ ...idle, last429At: 0, backoffUntil: 0 })).toBe(true);
  });

  it("names the latest gate as the retry time, and none when no 429 rule applies", () => {
    expect(mod.retryAtOf({ now, backoffUntil: now + 5 * MIN, last429At: now - 10 * MIN }))
      .toBe(now - 10 * MIN + HOUR);
    expect(mod.retryAtOf({ now, rateLimitedUntil: now + 90 * MIN, backoffUntil: now + 5 * MIN })).toBe(now + 90 * MIN);
    expect(mod.retryAtOf({ now, backoffUntil: now - 1, last429At: now - 2 * HOUR })).toBeNull();
  });

  it("serves the held reading marked stale, with the retry time, and asks nobody", async () => {
    writeToken();
    const backoffUntil = Date.now() + 20 * MIN;
    swap.entry = row({ backoffUntil, last429At: 0, lastError: "http-429" });

    const r = await mod.fetchClaudeQuota({ force: true });

    expect(r).toMatchObject({ ok: true, source: "claude-swap", session5hPct: 63, stale: true, retryAt: backoffUntil });
    expect(fetchCalls).toBe(0);
    expect(cli.calls).toBe(0);
  });

  it("holds off for an hour after a recent 429 even with no backoff left", async () => {
    writeToken();
    const last429At = Date.now() - 10 * MIN;
    swap.entry = row({ last429At });
    const r = await mod.fetchClaudeQuota({ force: true });
    expect(r).toMatchObject({ stale: true, retryAt: last429At + HOUR });
    expect(fetchCalls).toBe(0);
  });
});

describe("a 429 seen through the CLI", () => {
  it("starts the shared cooldown, seeded from the row's backoff, once however many tries", async () => {
    // No credentials file: source 2 has no token, so source 3 is the one asked.
    cli.stdout = "Error: Request failed with status code 429 (rate_limit_error)";
    swap.entry = row({ backoffUntil: Date.now() - 1 });   // lapsed: it does not refuse the poll
    const before = Date.now();

    const r = await mod.fetchClaudeQuota({ force: true });

    expect(cli.calls).toBe(1);
    expect(r.stale).toBe(true);
    expect(oauth.cooldownUntil()).toBeGreaterThanOrEqual(before + 5 * MIN);
    expect(r.retryAt).toBe(oauth.cooldownUntil());

    // The next read goes through neither path.
    await mod.fetchClaudeQuota({ force: true });
    expect(cli.calls).toBe(1);
    expect(fetchCalls).toBe(0);
  });

  it("seeds the cooldown from backoffUntil when that is later than the header's wait", () => {
    const later = Date.now() + 40 * MIN;
    oauth.startCooldown(null, { backoffUntil: later });
    expect(oauth.cooldownUntil()).toBe(later);
    // And a row cannot freeze the reader for more than an hour.
    mod.resetQuotaPollFloor();
    oauth.startCooldown(null, { backoffUntil: Date.now() + 10 * HOUR });
    expect(oauth.cooldownUntil()).toBeLessThanOrEqual(Date.now() + HOUR);
  });

  it("does not take a usage screen that mentions limits for a refusal", async () => {
    cli.stdout = "Claude Code usage\nCurrent session: 12% used\nCurrent week (all models): 3% used\nrate limits reset weekly";
    const r = await mod.fetchClaudeQuota({ force: true });
    expect(r).toMatchObject({ ok: true, source: "cli" });
    expect(oauth.cooldownUntil()).toBe(0);
  });

  it("does not run the CLI after the API path was just told to wait", async () => {
    writeToken();
    const r = await mod.fetchClaudeQuota({ force: true });
    expect(fetchCalls).toBe(1);
    expect(cli.calls).toBe(0);
    expect(r).toMatchObject({ ok: false, reason: "rate_limited" });
    expect(r.retryAt).toBe(oauth.cooldownUntil());
  });
});

describe("giving up", () => {
  it("says blocked after 20 consecutive 429s and stops asking", async () => {
    writeToken();
    for (let i = 0; i < oauth.GIVE_UP_AFTER_429 - 1; i++) oauth.startCooldown(null);
    expect(oauth.blockedReason()).toBeNull();
    // Past every cooldown, so the next poll is allowed to go out and be refused.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3 * HOUR });

    const r = await mod.fetchClaudeQuota({ force: true });

    expect(fetchCalls).toBe(1);
    expect(oauth.blockedReason()).toBe("too_many_429");
    expect(r).toMatchObject({ ok: false, reason: "blocked", blocked: true });

    vi.setSystemTime(Date.now() + 3 * HOUR);
    const again = await mod.fetchClaudeQuota({ force: true });
    expect(again.blocked).toBe(true);
    expect(fetchCalls).toBe(1);
    expect(cli.calls).toBe(0);
  });

  it("holds the last reading, marked stale and blocked, when it has one", async () => {
    writeToken();
    swap.entry = row();
    for (let i = 0; i < oauth.GIVE_UP_AFTER_429; i++) oauth.startCooldown(null);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3 * HOUR });
    // 3 hours on, the row is older than anything held is worth, but still the freshest thing.
    const r = await mod.fetchClaudeQuota({ force: true });
    expect(r).toMatchObject({ ok: true, session5hPct: 63, stale: true, blocked: true });
    expect(fetchCalls).toBe(0);
  });

  it("says blocked on oauth_not_allowed_for_organization from the endpoint", async () => {
    writeToken();
    respond = () => new Response(JSON.stringify({ error: { type: "permission_error", message: "oauth_not_allowed_for_organization" } }), { status: 403 });

    const r = await mod.fetchClaudeQuota({ force: true });
    expect(oauth.blockedReason()).toBe("oauth_not_allowed_for_organization");
    expect(r).toMatchObject({ ok: false, reason: "blocked", blocked: true });
    expect(cli.calls).toBe(0);
  });

  it("says blocked on oauth_not_allowed_for_organization from claude-swap's row", async () => {
    writeToken();
    swap.entry = row({ lastError: "oauth_not_allowed_for_organization" });
    const r = await mod.fetchClaudeQuota({ force: true });
    expect(r).toMatchObject({ ok: true, stale: true, blocked: true });
    expect(fetchCalls).toBe(0);
  });

  it("does not block on a 403 that says something else", async () => {
    writeToken();
    respond = () => new Response("forbidden", { status: 403 });
    await mod.fetchClaudeQuota({ force: true });
    expect(oauth.blockedReason()).toBeNull();
  });

  it("asks again once the account is switched or added again", async () => {
    writeToken();
    for (let i = 0; i < oauth.GIVE_UP_AFTER_429; i++) oauth.startCooldown(null);
    expect(oauth.blockedReason()).toBe("too_many_429");
    mod.invalidateQuotaCache();
    expect(oauth.blockedReason()).toBeNull();
  });
});

describe("a success", () => {
  it("resets the run of 429s", () => {
    for (let i = 0; i < oauth.GIVE_UP_AFTER_429 - 1; i++) oauth.startCooldown(null);
    oauth.noteReadOk();
    oauth.startCooldown(null);
    expect(oauth.blockedReason()).toBeNull();
    for (let i = 0; i < oauth.GIVE_UP_AFTER_429 - 2; i++) oauth.startCooldown(null);
    expect(oauth.blockedReason()).toBeNull();
    oauth.startCooldown(null);
    expect(oauth.blockedReason()).toBe("too_many_429");
  });

  it("is a read of the endpoint that came back with numbers", async () => {
    writeToken();
    for (let i = 0; i < oauth.GIVE_UP_AFTER_429 - 1; i++) oauth.startCooldown(null);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3 * HOUR });
    respond = good;
    expect(await oauth.fetchOAuthUsage()).toMatchObject({ session5hPct: 10 });
    respond = tooMany;
    await oauth.fetchOAuthUsage();
    expect(oauth.blockedReason()).toBeNull();
  });
});
