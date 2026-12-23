// When Claude refuses the login this machine is signed in with, the account's
// card says "Login expired" with "Sign in again" instead of the last thing
// claude-swap's own poll said about its copy (a rate limit, most often).
// Plain node: the rules are the pure account-issue.ts and login-refusal.mjs,
// and the deck's own usage read runs against a scratch config and a stubbed
// fetch. Nothing here starts Claude Code or claude-swap.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { rmTempDir } from "./rm-temp-dir";
import { accountIssue } from "../account-issue";
import { clockTime } from "../i18n/format";
import { t as translated, type MessageKey } from "../i18n";
import { accountFacts } from "../components/AccountRow";
import type { Account } from "../claude-accounts";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-login-refusal-"));
const ENV_KEYS = ["HOME", "USERPROFILE", "CLAUDE_SWAP_BACKUP", "CLAUDE_CONFIG_DIR", "AGENTS_DECK_CSWAP", "AGENTS_DECK_CLAUDE"] as const;
const PREV = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_SWAP_BACKUP = join(DIR, "cswap");
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.AGENTS_DECK_CSWAP = join(DIR, "no-such-cswap");
process.env.AGENTS_DECK_CLAUDE = join(DIR, "no-such-claude");
const inside = (p: string) => resolve(p).startsWith(resolve(DIR));
for (const k of ENV_KEYS) if (!inside(process.env[k]!)) throw new Error(`sandbox escaped: ${k}`);
if (!inside(homedir())) throw new Error("sandbox escaped: homedir");

const refusal = await import("../../server/login-refusal.mjs");
const {
  noteLoginTurn, noteRefused, noteWorked, clearRefusal, refusalFor, withLoginRefusal,
  inOtherConfig, noteUsageRefused, noteUsageWorked, _resetLoginRefusals,
  saysLoginRefused, loginWatchBlocker, homeShort,
} = refusal;

const t = (key: MessageKey, vars?: Record<string, string | number>) => translated(key, vars);
const NOW_SEC = 1_790_000_000;
const NOW = NOW_SEC * 1000;
const ME = { email: "dana@example.com", orgUuid: "org-1" };
const OTHER = { email: "lee@example.com", orgUuid: "org-2" };
const read = (login: typeof ME | null) => async () => login;
const noProfiles = async () => join(DIR, "cswap", "sessions");
const settle = () => new Promise(r => setTimeout(r, 0));
/** No Claude Code on disk is too old: the roster tests below do not depend on
 *  what the machine running them has installed. */
const quiet = { blocker: () => null };

function row(over: Partial<Account> = {}): Account {
  return {
    num: 1, email: ME.email, alias: null, org: null, orgUuid: ME.orgUuid, alive: true, active: true, disabled: false,
    lanes: [{ key: "five_hour", label: "5h", pct: 40, resetsAt: NOW_SEC + 3600 }], headroom: 60,
    fetchedAt: NOW_SEC - 60, nextAt: null, stale: false, error: null, staleCopy: false, stopped: false, collector: null,
    ...over,
  } as Account;
}

beforeEach(() => _resetLoginRefusals());
afterAll(() => {
  for (const k of ENV_KEYS) {
    if (PREV[k] === undefined) delete process.env[k];
    else process.env[k] = PREV[k];
  }
  rmTempDir(DIR);
});

describe("the card's issue", () => {
  it("a refused login outranks the rate limit claude-swap's last poll reported", () => {
    const rated = accountIssue({ error: "http-429" }, NOW_SEC, undefined, t);
    expect(rated?.kind).toBe("rate");

    const issue = accountIssue({ error: "http-429", loginRefusedAt: NOW - 5 * 60_000 }, NOW_SEC, undefined, t);
    expect(issue?.text).toBe("Login expired");
    expect(issue?.fix).toBe("Sign in again");
    expect(issue?.tone).toBe("warn");
    expect(issue?.blocksSwitch).toBe(true);
    expect(issue?.kind).toBeUndefined();
    expect(issue?.hint).toMatch(/^Claude refused this account's login at .+\. Sessions on it stop until you sign in again\.$/);
  });

  it("outranks a stale copy and a stopped collector too", () => {
    for (const a of [{ error: null, staleCopy: true }, { error: null, stopped: true, collector: "keychain_unavailable" }]) {
      const issue = accountIssue({ ...a, loginRefusedAt: NOW }, NOW_SEC, undefined, t);
      expect(issue?.text).toBe("Login expired");
      expect(issue?.fix).toBe("Sign in again");
    }
  });

  it("a row with no refusal says what it said before", () => {
    expect(accountIssue({ error: null }, NOW_SEC, undefined, t)).toBeNull();
    for (const bad of [0, -1, Number.NaN, null, undefined]) {
      expect(accountIssue({ error: null, loginRefusedAt: bad as number }, NOW_SEC, undefined, t)).toBeNull();
    }
  });

  it("the row's numbers stop reading as live: frozen, with the error mark", () => {
    const facts = accountFacts(row({ error: "http-429", loginRefusedAt: NOW - 1000 }), NOW_SEC, t);
    expect(facts.issue?.text).toBe("Login expired");
    expect(facts.frozen).toBe(true);
  });

  it("every language has the hint", async () => {
    for (const lang of ["de", "en", "es", "fr", "ja", "ko", "pt-BR", "ro", "zh-CN", "zh-TW"]) {
      const mod = await import(`../i18n/areas/accounts/${lang}.ts`);
      const table = (mod.default ?? Object.values(mod)[0]) as Record<string, string>;
      expect(table["accounts.issue.refusedHint"], lang).toContain("{time}");
    }
  });
});

describe("what records a refusal, and what clears it", () => {
  it("a turn that ended on authentication_failed marks the live login", async () => {
    noteLoginTurn({ hook_event_name: "StopFailure", error: "authentication_failed", transcript_path: join(DIR, "claude", "projects", "p", "s.jsonl") }, NOW, { readLogin: read(ME), profiles: noProfiles });
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).toMatchObject({ at: NOW, source: "turn" });
  });

  it("other stops, other events and Codex's posts record nothing", async () => {
    const opts = { readLogin: read(ME), profiles: noProfiles };
    noteLoginTurn({ hook_event_name: "StopFailure", error: "rate_limit" }, NOW, opts);
    noteLoginTurn({ hook_event_name: "StopFailure", error: "server_error" }, NOW, opts);
    noteLoginTurn({ hook_event_name: "UserPromptSubmit", error: "authentication_failed" }, NOW, opts);
    noteLoginTurn({ hook_event_name: "StopFailure", error: "authentication_failed", provider: "codex" }, NOW, opts);
    noteLoginTurn(null, NOW, opts);
    noteLoginTurn("nonsense", NOW, opts);
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).toBeNull();
  });

  it("a cswap run session works on its own copy, so its refusal is not the live login's", async () => {
    const profiles = join(DIR, "cswap", "sessions");
    const path = join(profiles, "1-dana_example.com", "projects", "p", "s.jsonl");
    expect(inOtherConfig(path, profiles)).toBe(true);
    expect(inOtherConfig(join(DIR, "claude", "projects", "s.jsonl"), profiles)).toBe(false);
    expect(inOtherConfig(undefined, profiles)).toBe(false);
    noteLoginTurn({ hook_event_name: "StopFailure", error: "authentication_failed", transcript_path: path }, NOW, { readLogin: read(ME), profiles: async () => profiles });
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).toBeNull();
  });

  it("nothing is recorded when nobody is signed in to put it on", async () => {
    noteLoginTurn({ hook_event_name: "StopFailure", error: "authentication_failed" }, NOW, { readLogin: read(null), profiles: noProfiles });
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).toBeNull();
  });

  it("a turn that STARTED after the refusal and finished clears it", async () => {
    const opts = { readLogin: read(ME), profiles: noProfiles };
    noteRefused(ME, { at: NOW, source: "turn" });
    noteLoginTurn({ hook_event_name: "UserPromptSubmit", session_id: "late" }, NOW + 1000, opts);
    noteLoginTurn({ hook_event_name: "Stop", session_id: "late" }, NOW + 2000, opts);
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).toBeNull();
  });

  // With a dozen sessions, a turn already running when the
  // login died finished seconds later and took the mark off before the panel
  // drew it, and the card went back to "Rate limited".
  it("a turn already running when the login was refused does not clear it, however late it ends", async () => {
    const opts = { readLogin: read(ME), profiles: noProfiles };
    noteLoginTurn({ hook_event_name: "UserPromptSubmit", session_id: "early" }, NOW - 5000, opts);
    noteRefused(ME, { at: NOW, source: "turn" });
    noteLoginTurn({ hook_event_name: "Stop", session_id: "early" }, NOW + 60_000, opts);
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).not.toBeNull();
  });

  it("a finished turn whose start the deck never saw proves nothing", async () => {
    const opts = { readLogin: read(ME), profiles: noProfiles };
    noteRefused(ME, { at: NOW, source: "turn" });
    noteLoginTurn({ hook_event_name: "Stop", session_id: "unseen" }, NOW + 1000, opts);
    noteLoginTurn({ hook_event_name: "Stop" }, NOW + 1000, opts);
    noteLoginTurn({ hook_event_name: "SubagentStop", session_id: "unseen" }, NOW + 1000, opts);
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).not.toBeNull();
  });

  it("Codex's turns are about Codex's login, start or end", async () => {
    const opts = { readLogin: read(ME), profiles: noProfiles };
    noteRefused(ME, { at: NOW, source: "turn" });
    noteLoginTurn({ hook_event_name: "UserPromptSubmit", session_id: "cx", provider: "codex" }, NOW + 1000, opts);
    noteLoginTurn({ hook_event_name: "Stop", session_id: "cx" }, NOW + 2000, opts);
    noteLoginTurn({ hook_event_name: "UserPromptSubmit", session_id: "cx2" }, NOW + 1000, opts);
    noteLoginTurn({ hook_event_name: "Stop", session_id: "cx2", provider: "codex" }, NOW + 2000, opts);
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).not.toBeNull();
  });

  it("a session's latest start is the one that counts", async () => {
    const opts = { readLogin: read(ME), profiles: noProfiles };
    noteLoginTurn({ hook_event_name: "UserPromptSubmit", session_id: "s" }, NOW - 9000, opts);
    noteRefused(ME, { at: NOW, source: "turn" });
    noteLoginTurn({ hook_event_name: "UserPromptSubmit", session_id: "s" }, NOW + 500, opts);
    noteLoginTurn({ hook_event_name: "Stop", session_id: "s" }, NOW + 900, opts);
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).toBeNull();
  });

  it("a turn that finished on another login leaves this one's refusal", () => {
    noteRefused(ME, { at: NOW });
    noteWorked(OTHER, NOW + 1000);
    expect(refusalFor(ME.email, ME.orgUuid)).not.toBeNull();
  });

  it("the address is matched without case, the organization exactly", () => {
    noteRefused(ME, { at: NOW });
    expect(refusalFor(ME.email.toUpperCase(), ME.orgUuid)).not.toBeNull();
    expect(refusalFor(ME.email, "org-other")).toBeNull();
  });

  it("the deck's own sign-in of the account clears it", () => {
    noteRefused(ME, { at: NOW });
    clearRefusal(ME.email, ME.orgUuid);
    expect(refusalFor(ME.email, ME.orgUuid)).toBeNull();
  });

  it("the deck's usage read: a 401 records, a read sent after it that went through clears", async () => {
    await noteUsageRefused(NOW, read(ME));
    expect(refusalFor(ME.email, ME.orgUuid)).toMatchObject({ source: "usage" });
    await noteUsageWorked(NOW - 1, read(ME));
    expect(refusalFor(ME.email, ME.orgUuid)).not.toBeNull();
    await noteUsageWorked(NOW + 1, read(ME));
    expect(refusalFor(ME.email, ME.orgUuid)).toBeNull();
  });

  it("keeps at most 32 accounts, the oldest going first", () => {
    for (let i = 0; i < 40; i++) noteRefused({ email: `a${i}@example.com`, orgUuid: "o" }, { at: NOW + i });
    expect(refusalFor("a0@example.com", "o")).toBeNull();
    expect(refusalFor("a39@example.com", "o")).not.toBeNull();
  });
});

describe("the roster the panel is sent", () => {
  const roster = (accounts: Account[]) => ({ ok: true, accounts, activeNum: 1 });

  it("the refused account's row carries when; the others are untouched", () => {
    noteRefused(ME, { at: NOW });
    const other = row({ num: 2, email: OTHER.email, orgUuid: OTHER.orgUuid, active: false });
    const out = withLoginRefusal(roster([row({ error: "http-429" }), other]), NOW + 1000, quiet);
    expect(out.accounts[0].loginRefusedAt).toBe(NOW);
    expect(out.accounts[1]).toBe(other);
  });

  it("a roster with nothing to say is returned as it was", () => {
    const r = roster([row()]);
    expect(withLoginRefusal(r, NOW, quiet)).toBe(r);
    expect(withLoginRefusal({ ok: false }, NOW, quiet)).toEqual({ ok: false });
    expect(withLoginRefusal(null, NOW, quiet)).toBeNull();
  });

  it("an account no longer in use drops it once claude-swap read it cleanly after", () => {
    noteRefused(ME, { at: NOW });
    const later = withLoginRefusal(roster([row({ active: false, fetchedAt: NOW + 60_000 })]), NOW + 120_000, quiet);
    expect(later.accounts[0].loginRefusedAt).toBeUndefined();
    expect(refusalFor(ME.email, ME.orgUuid)).toBeNull();
  });

  it("but keeps it while that read failed, or while it is the account in use", () => {
    noteRefused(ME, { at: NOW });
    const failing = withLoginRefusal(roster([row({ active: false, fetchedAt: NOW + 60_000, error: "http-429" })]), NOW + 120_000, quiet);
    expect(failing.accounts[0].loginRefusedAt).toBe(NOW);
    const inUse = withLoginRefusal(roster([row({ active: true, fetchedAt: NOW + 60_000 })]), NOW + 120_000, quiet);
    expect(inUse.accounts[0].loginRefusedAt).toBe(NOW);
  });

  it("the live access token ran out with no refresh token beside it", () => {
    const dead = withLoginRefusal(roster([row({ accessTokenExpiresAt: NOW - 60_000, refreshable: false })]), NOW, quiet);
    expect(dead.accounts[0].loginRefusedAt).toBe(NOW - 60_000);
    // Claude Code renews it by itself, or it has not run out, or it is not the live one.
    for (const over of [
      { accessTokenExpiresAt: NOW - 60_000, refreshable: true },
      { accessTokenExpiresAt: NOW - 60_000 },
      { accessTokenExpiresAt: NOW + 60_000, refreshable: false },
      { accessTokenExpiresAt: NOW - 60_000, refreshable: false, active: false },
    ]) {
      expect(withLoginRefusal(roster([row(over)]), NOW, quiet).accounts[0].loginRefusedAt).toBeUndefined();
    }
  });
});

describe("the deck's own usage read", () => {
  const CLAUDE = join(DIR, "claude");
  afterEach(() => vi.unstubAllGlobals());

  it("a 401 for the live token puts the refusal on the signed-in account", async () => {
    mkdirSync(CLAUDE, { recursive: true });
    writeFileSync(join(CLAUDE, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: ME.email, organizationUuid: ME.orgUuid } }));
    writeFileSync(join(CLAUDE, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "scratch-access", refreshToken: "scratch-refresh", expiresAt: Date.now() + 3_600_000 } }));
    const fetchStub = vi.fn(async () => new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", fetchStub);
    const { fetchOAuthUsage } = await import("../../server/quota-oauth.mjs");
    expect(await fetchOAuthUsage()).toBeNull();
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(refusalFor(ME.email, ME.orgUuid)).toMatchObject({ source: "usage" });
  });

  it("a 401 for an account the deck has already left is not recorded", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    const { fetchOAuthUsage } = await import("../../server/quota-oauth.mjs");
    await fetchOAuthUsage({ isCurrent: async () => false });
    expect(refusalFor(ME.email, ME.orgUuid)).toBeNull();
  });
});

describe("Claude's own words for a refused login (B)", () => {
  const LINES = [
    "Login expired · Please run /login",
    "OAuth token revoked · Please run /login",
    "Login reached its time limit · Please run /login",
    "Not logged in · Please run /login",
    "Session expired. Please run /login to sign in again.",
    "Your sign-in was not accepted. Run `claude auth login` (or /login in a local session), then try again.",
    "API error: Login expired (authentication_failed)",
    "\x1b[31mLogin expired\x1b[0m ·\n  Please run /login",
  ];

  it("reads every line Claude Code prints for it", () => {
    for (const line of LINES) expect(saysLoginRefused(line), line).toBe(true);
  });

  it("and nothing that only talks about logins", () => {
    for (const text of [
      "", null, undefined, 42,
      "Login expired",
      "Please run /login",
      "I fixed the /login page: Login expired is now handled.",
      "So the login expired yesterday; run /login if it happens again.",
      `Login expired · Please run /login ${"x".repeat(500)}`,
    ]) expect(saysLoginRefused(text as string), String(text).slice(0, 40)).toBe(false);
  });

  it("a StopFailure whose message says it is a refusal, whatever its code", async () => {
    const opts = { readLogin: read(ME), profiles: noProfiles };
    noteLoginTurn({ hook_event_name: "StopFailure", error: "unknown", last_assistant_message: "Login expired · Please run /login" }, NOW, opts);
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).toMatchObject({ at: NOW, source: "turn" });
    _resetLoginRefusals();
    noteLoginTurn({ hook_event_name: "StopFailure", error: "server_error", error_details: "OAuth token revoked · Please run /login" }, NOW, opts);
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).not.toBeNull();
  });

  it("a Stop that ended on the line is a refusal, never proof the login works", async () => {
    const opts = { readLogin: read(ME), profiles: noProfiles };
    noteLoginTurn({ hook_event_name: "UserPromptSubmit", session_id: "s" }, NOW, opts);
    noteLoginTurn({ hook_event_name: "Stop", session_id: "s", last_assistant_message: "Login expired · Please run /login" }, NOW + 1000, opts);
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).toMatchObject({ at: NOW + 1000 });
  });

  it("an agent that stopped on it marks the login; an agent's ordinary finish does nothing", async () => {
    const opts = { readLogin: read(ME), profiles: noProfiles };
    noteLoginTurn({ hook_event_name: "SubagentStop", session_id: "s", last_assistant_message: "API error: Login expired (authentication_failed)" }, NOW, opts);
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).toMatchObject({ at: NOW });
    noteLoginTurn({ hook_event_name: "UserPromptSubmit", session_id: "s" }, NOW + 1000, opts);
    noteLoginTurn({ hook_event_name: "SubagentStop", session_id: "s", last_assistant_message: "Done." }, NOW + 2000, opts);
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).not.toBeNull();
  });

  it("Codex saying the words is about Codex", async () => {
    noteLoginTurn({ hook_event_name: "Stop", provider: "codex", last_assistant_message: "Login expired · Please run /login" }, NOW, { readLogin: read(ME), profiles: noProfiles });
    await settle();
    expect(refusalFor(ME.email, ME.orgUuid)).toBeNull();
  });
});

describe("a stored login past its own end date (C)", () => {
  const roster = (accounts: Account[]) => ({ ok: true, accounts, activeNum: 1 });
  const ENDS = NOW - 3_600_000;

  it("the card says Login expired, ahead of the rate limit from claude-swap's last poll", () => {
    const issue = accountIssue({ error: "http-429", loginLapsedAt: NOW - 60_000 }, NOW_SEC, undefined, t);
    expect(issue?.text).toBe("Login expired");
    expect(issue?.fix).toBe("Sign in again");
    expect(issue?.tone).toBe("warn");
    expect(issue?.blocksSwitch).toBe(true);
    expect(issue?.kind).toBeUndefined();
    expect(issue?.hint).toBe(`This account's stored login ran out (${clockTime(NOW - 60_000)}), and nothing since shows it working. Sessions on it stop until you sign in again.`);
  });

  it("an end on another day carries its date", () => {
    const at = NOW - 2 * 86_400_000;
    const issue = accountIssue({ error: null, loginLapsedAt: at }, NOW_SEC, undefined, t);
    expect(issue?.text).toBe("Login expired");
    expect(issue?.hint).not.toContain(`(${clockTime(at)})`);
  });

  it("a refusal Claude made says so instead; a stale copy and a stopped collector keep their own words", () => {
    expect(accountIssue({ error: null, loginLapsedAt: ENDS, loginRefusedAt: NOW }, NOW_SEC, undefined, t)?.hint).toMatch(/^Claude refused/);
    expect(accountIssue({ error: null, loginLapsedAt: ENDS, staleCopy: true }, NOW_SEC, undefined, t)?.text).not.toBe("Login expired");
    expect(accountIssue({ error: null, loginLapsedAt: ENDS, stopped: true, collector: "keychain_unavailable" }, NOW_SEC, undefined, t)?.text).not.toBe("Login expired");
    for (const bad of [0, -1, Number.NaN, null, undefined]) {
      expect(accountIssue({ error: null, loginLapsedAt: bad as number }, NOW_SEC, undefined, t)).toBeNull();
    }
  });

  it("the roster marks a row whose stored login ran out with nothing since showing it working", () => {
    const other = row({ num: 2, email: OTHER.email, orgUuid: OTHER.orgUuid, active: false, loginExpiresAt: NOW + 86_400_000 });
    const out = withLoginRefusal(roster([row({ error: "http-429", fetchedAt: NOW - 60_000, loginExpiresAt: ENDS }), other]), NOW, quiet);
    expect(out.accounts[0].loginLapsedAt).toBe(ENDS);
    expect(out.accounts[0].loginRefusedAt).toBeUndefined();
    expect(out.accounts[1]).toBe(other);
    // An account not in use too: switching to it would put the dead login live.
    const idle = withLoginRefusal(roster([row({ active: false, fetchedAt: ENDS - 1, loginExpiresAt: ENDS })]), NOW, quiet);
    expect(idle.accounts[0].loginLapsedAt).toBe(ENDS);
  });

  it("but not once anything after that date showed it working", async () => {
    const lapsed = (over: Partial<Account> = {}) =>
      withLoginRefusal(roster([row({ fetchedAt: ENDS - 1, loginExpiresAt: ENDS, ...over })]), NOW, quiet).accounts[0].loginLapsedAt;
    expect(lapsed()).toBe(ENDS);
    // claude-swap read it cleanly after the date.
    expect(lapsed({ fetchedAt: ENDS + 1 })).toBeUndefined();
    expect(lapsed({ fetchedAt: ENDS + 1, error: "http-429" })).toBe(ENDS);
    // A turn that started after the date and finished.
    noteLoginTurn({ hook_event_name: "UserPromptSubmit", session_id: "s" }, ENDS + 10, { readLogin: read(ME), profiles: noProfiles });
    noteLoginTurn({ hook_event_name: "Stop", session_id: "s" }, NOW, { readLogin: read(ME), profiles: noProfiles });
    await settle();
    expect(lapsed()).toBeUndefined();
    // A sign-in, and a usage read sent after the date.
    _resetLoginRefusals();
    clearRefusal(ME.email, ME.orgUuid, ENDS + 10);
    expect(lapsed()).toBeUndefined();
    _resetLoginRefusals();
    await noteUsageWorked(ENDS + 10, read(ME));
    expect(lapsed()).toBeUndefined();
    // Proof from before the date says nothing about after it, nor proof for another login.
    _resetLoginRefusals();
    noteWorked(ME, ENDS - 10);
    noteWorked(OTHER, ENDS + 10);
    expect(lapsed()).toBe(ENDS);
  });

  it("a date still ahead, or none, marks nothing", () => {
    for (const loginExpiresAt of [NOW + 1, null, undefined, 0, Number.NaN]) {
      const r = roster([row({ loginExpiresAt: loginExpiresAt as number })]);
      expect(withLoginRefusal(r, NOW, quiet)).toBe(r);
    }
  });
});

describe("an old Claude Code that keeps the refusal hook out (D)", () => {
  const roster = (accounts: Account[]) => ({ ok: true, accounts, activeNum: 1 });
  const HOME = join(DIR, "home");

  it("names the oldest install below the hook's first version, home written ~", () => {
    const deep = join(HOME, ".npm-global", "bin", "claude");
    const off = loginWatchBlocker(NOW, {
      home: HOME,
      installs: () => [
        { bin: join(DIR, "new", "claude"), version: "2.1.90" },
        { bin: join(DIR, "unknown", "claude"), version: undefined },
        { bin: join(DIR, "mid", "claude"), version: "2.1.50" },
        { bin: deep, version: "2.0.14" },
      ],
    });
    expect(off).toEqual({ version: "2.0.14", path: `~${deep.slice(HOME.length)}` });
  });

  it("is quiet when every install is new enough, or none is found", () => {
    expect(loginWatchBlocker(NOW, { home: HOME, installs: () => [{ bin: "/a/claude", version: "2.1.78" }, { bin: "/b/claude", version: "2.2.0" }] })).toBeNull();
    expect(loginWatchBlocker(NOW, { home: HOME, installs: () => [] })).toBeNull();
    expect(loginWatchBlocker(NOW, { home: HOME, installs: () => { throw new Error("unreadable"); } })).toBeNull();
  });

  it("writes home as ~ only for a path inside it", () => {
    expect(homeShort(join(HOME, "x", "claude"), HOME)).toBe(`~${sep}x${sep}claude`);
    expect(homeShort(HOME, HOME)).toBe("~");
    expect(homeShort(`${HOME}-other${sep}claude`, HOME)).toBe(`${HOME}-other${sep}claude`);
    expect(homeShort(join(DIR, "elsewhere", "claude"), HOME)).toBe(join(DIR, "elsewhere", "claude"));
  });

  it("the roster puts it on the account in use only", () => {
    const off = { version: "2.0.14", path: "~/old/claude" };
    const other = row({ num: 2, email: OTHER.email, orgUuid: OTHER.orgUuid, active: false });
    const out = withLoginRefusal(roster([row({ error: "http-429" }), other]), NOW, { blocker: () => off });
    expect(out.accounts[0].loginWatchOff).toEqual(off);
    expect(out.accounts[1]).toBe(other);
  });

  it("the card's hint names the copy to update or remove", () => {
    const off = { version: "2.0.14", path: "~/old/claude" };
    const rated = accountIssue({ error: "http-429" }, NOW_SEC, undefined, t);
    const issue = accountIssue({ error: "http-429", loginWatchOff: off }, NOW_SEC, undefined, t);
    expect(issue?.text).toBe(rated?.text);
    expect(issue?.hint).toBe(`${rated?.hint} The deck cannot see when Claude refuses this login: Claude Code 2.0.14 at ~/old/claude is too old to report it. Update or remove that copy, then restart the deck.`);
  });

  it("not on a row that already says the login cannot be used, nor on a row with nothing to say", () => {
    const off = { version: "2.0.14", path: "~/old/claude" };
    expect(accountIssue({ error: null, loginWatchOff: off }, NOW_SEC, undefined, t)).toBeNull();
    for (const a of [{ error: null, loginRefusedAt: NOW }, { error: null, loginLapsedAt: NOW }, { error: "invalid_grant" }]) {
      expect(accountIssue({ ...a, loginWatchOff: off }, NOW_SEC, undefined, t)?.hint).not.toContain("2.0.14");
    }
  });
});

describe("the new words in every language", () => {
  it("each language has the lapsed hint and the old-install sentence, with their slots", async () => {
    for (const lang of ["de", "en", "es", "fr", "ja", "ko", "pt-BR", "ro", "zh-CN", "zh-TW"]) {
      const mod = await import(`../i18n/areas/accounts/${lang}.ts`);
      const table = (mod.default ?? Object.values(mod)[0]) as Record<string, string>;
      expect(table["accounts.issue.lapsedHint"], lang).toContain("{time}");
      expect(table["accounts.issue.watchOff"], lang).toContain("{version}");
      expect(table["accounts.issue.watchOff"], lang).toContain("{path}");
    }
  });
});
