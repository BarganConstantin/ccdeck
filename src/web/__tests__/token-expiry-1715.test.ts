// #1715: the accounts panel says when each login's ACCESS token runs out.
// Plain node, no DOM: the rules are the pure token-expiry.ts, the detail line is
// drawn to static markup, and the server half runs against a real store and a
// scratch credentials file. Whatever the payload carries, it never carries a
// token.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { rmTempDir } from "./rm-temp-dir";
import { tokenExpiry, tokenWords } from "../token-expiry";
import { AccountDetail, accountFacts } from "../components/AccountRow";
import type { Account } from "../claude-accounts";
import { t as translated, type MessageKey } from "../i18n";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-token-expiry-"));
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

vi.mock("../../server/exec.mjs", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const okay = { ok: true, code: 0, killed: false, timedOut: false, stdout: "", stderr: "" };
  return { ...real, run: async () => okay, runDetached: () => {} };
});

const STORE = join(DIR, "cswap");
const CLAUDE = join(DIR, "claude");
const t = (key: MessageKey, vars?: Record<string, string | number>) => translated(key, vars);
const NOW = 1_790_000_000;
const MIN = 60;
const HOUR = 3600;
const ms = (sec: number) => sec * 1000;

describe("what the token says", () => {
  it("counts down a known future expiry in hours and minutes", () => {
    const x = tokenExpiry({ accessTokenExpiresAt: ms(NOW + 47 * MIN), refreshable: true }, NOW)!;
    expect(x.kind).toBe("left");
    expect(tokenWords(x, t).value).toBe("47m");
    expect(tokenWords(tokenExpiry({ accessTokenExpiresAt: ms(NOW + 3 * HOUR + 12 * MIN) }, NOW)!, t).value).toBe("3h 12m");
    expect(tokenWords(x, t).title).toMatch(/^Access token expires at /);
  });

  it("says under a minute as <1m, not 0m", () => {
    expect(tokenWords(tokenExpiry({ accessTokenExpiresAt: ms(NOW + 20) }, NOW)!, t).value).toBe("<1m");
  });

  it("calls an expired token with a refresh token renewable, never a dead login", () => {
    const x = tokenExpiry({ accessTokenExpiresAt: ms(NOW - 5), refreshable: true }, NOW)!;
    const w = tokenWords(x, t);
    expect(x.kind).toBe("renews");
    expect(w.value).toBe("renews");
    expect(w.title).toMatch(/^Access token expired at .* · renews on next use$/);
    expect(`${w.value} ${w.title}`.toLowerCase()).not.toContain("login");
  });

  it("calls an expired token with no refresh token expired, and says so without claiming the login", () => {
    for (const refreshable of [false, undefined]) {
      const x = tokenExpiry({ accessTokenExpiresAt: ms(NOW - 5), refreshable }, NOW)!;
      const w = tokenWords(x, t);
      expect(x.kind).toBe("expired");
      expect(w.value).toBe("expired");
      expect(w.title).toMatch(/^Access token expired at /);
      expect(w.title.toLowerCase()).not.toContain("login");
    }
  });

  it("says nothing when the expiry is unknown", () => {
    for (const v of [undefined, null, 0, NaN, -1]) expect(tokenExpiry({ accessTokenExpiresAt: v as number | null | undefined, refreshable: true }, NOW)).toBeNull();
  });

  it("follows expiresAt forward: a refresh turns renewable into a fresh countdown", () => {
    const before = { accessTokenExpiresAt: ms(NOW - 10), refreshable: true };
    expect(tokenWords(tokenExpiry(before, NOW)!, t).value).toBe("renews");
    const after = { ...before, accessTokenExpiresAt: ms(NOW + 8 * HOUR) };
    expect(tokenWords(tokenExpiry(after, NOW)!, t).value).toBe("8h 00m");
    // and the clock moving 30 s changes the minutes
    const a = { accessTokenExpiresAt: ms(NOW + 47 * MIN) };
    expect(tokenWords(tokenExpiry(a, NOW + 2 * MIN)!, t).value).toBe("45m");
  });
});

const acct = (over: Partial<Account> = {}): Account => ({
  num: 2, email: "a@example.com", alias: null, org: null, active: false, disabled: false,
  lanes: [{ id: "five_hour", label: "5h", pct: 31, resetAt: NOW + 2 * HOUR }],
  headroom: 69, fetchedAt: (NOW - 120) * 1000, nextAt: null, stale: false, error: null, ...over,
});
const detail = (a: Account) => {
  const f = accountFacts(a, NOW, t);
  return renderToStaticMarkup(createElement(AccountDetail, { a, nowSec: NOW, f }));
};

describe("the detail line", () => {
  it("shows the token beside the other facts when the expiry is known", () => {
    const html = detail(acct({ accessTokenExpiresAt: ms(NOW + 47 * MIN) }));
    expect(html).toContain('data-token="left"');
    expect(html).toContain(">Token<");
    expect(html).toContain(">47m<");
    expect(html).toContain("Access token expires at");
  });

  it("shows nothing for a row without the field", () => {
    const html = detail(acct());
    expect(html).not.toContain("data-token");
    expect(html).not.toContain("Token");
  });
});

// ── the server half ───────────────────────────────────────────────────────────

const FUTURE = Date.now() + 47 * 60_000;
const SECRETS = { accessToken: "sk-ant-oat01-SECRET-ACCESS-VALUE", refreshToken: "sk-ant-ort01-SECRET-REFRESH-VALUE" };

function seedStore(extra: Record<number, Record<string, unknown>> = {}) {
  const sec = Math.floor(Date.now() / 1000);
  const acc = (n: number) => ({ email: `acct${n}@example.invalid`, organizationUuid: `org-${n}` });
  const row = (n: number) => ({
    ...acc(n), fetchedAt: sec - 60, nextPollAt: sec + 3600, consecutiveFailures: 0,
    lastGood: { five_hour: { pct: 10 * n }, seven_day: { pct: n } }, ...(extra[n] ?? {}),
  });
  rmTempDir(STORE);
  mkdirSync(join(STORE, "cache"), { recursive: true });
  writeFileSync(join(STORE, "sequence.json"), JSON.stringify({ activeAccountNumber: 2, accounts: { 1: acc(1), 2: acc(2), 3: acc(3) } }));
  writeFileSync(join(STORE, "cache", "usage.json"), JSON.stringify({ schemaVersion: 2, accounts: { 1: row(1), 2: row(2), 3: row(3) } }));
}
const credentials = (oauth: Record<string, unknown> | null) => {
  mkdirSync(CLAUDE, { recursive: true });
  writeFileSync(join(CLAUDE, ".credentials.json"), JSON.stringify(oauth ? { claudeAiOauth: oauth } : {}));
};

type Row = { num: number; active: boolean; accessTokenExpiresAt?: number | null; refreshable?: boolean };
async function payload() {
  vi.resetModules();
  const accounts = await import("../../server/claude-accounts.mjs") as unknown as { fetchClaudeAccounts: (o?: object) => Promise<{ ok: boolean; accounts: Row[] }> };
  const { withActiveTokenExpiry } = await import("../../server/claude-token-expiry.mjs") as unknown as { withActiveTokenExpiry: (r: unknown) => Promise<{ ok: boolean; accounts: Row[] }> };
  return withActiveTokenExpiry(await accounts.fetchClaudeAccounts({ force: true }));
}

beforeEach(() => { vi.resetModules(); });
afterAll(() => {
  for (const k of ENV_KEYS) { if (PREV[k] === undefined) delete process.env[k]; else process.env[k] = PREV[k]!; }
  rmTempDir(DIR);
});

describe("the accounts payload", () => {
  it("puts the active login's expiry and refreshability on its row only", async () => {
    seedStore();
    credentials({ ...SECRETS, expiresAt: FUTURE });
    const rows = (await payload()).accounts;
    const active = rows.find(r => r.active)!;
    expect(active.num).toBe(2);
    expect(active.accessTokenExpiresAt).toBe(FUTURE);
    expect(active.refreshable).toBe(true);
    for (const r of rows.filter(r => !r.active)) {
      expect(r.accessTokenExpiresAt ?? null).toBeNull();
      expect(r.refreshable).toBeUndefined();
    }
  });

  it("reads the file fresh each time: a refresh that moves expiresAt shows on the next request", async () => {
    seedStore();
    credentials({ ...SECRETS, expiresAt: FUTURE });
    expect((await payload()).accounts.find(r => r.active)!.accessTokenExpiresAt).toBe(FUTURE);
    credentials({ ...SECRETS, expiresAt: FUTURE + 8 * 3600_000 });
    expect((await payload()).accounts.find(r => r.active)!.accessTokenExpiresAt).toBe(FUTURE + 8 * 3600_000);
  });

  it("has no refresh token to renew with: refreshable is false", async () => {
    seedStore();
    credentials({ accessToken: SECRETS.accessToken, refreshToken: "", expiresAt: FUTURE });
    expect((await payload()).accounts.find(r => r.active)!.refreshable).toBe(false);
  });

  it("shows another row's expiry only when claude-swap supplied one, ISO or epoch ms", async () => {
    seedStore({ 1: { accessTokenExpiresAt: new Date(FUTURE).toISOString() }, 3: { accessTokenExpiresAt: FUTURE + 1000 } });
    credentials({ ...SECRETS, expiresAt: FUTURE });
    const rows = (await payload()).accounts;
    expect(rows.find(r => r.num === 1)!.accessTokenExpiresAt).toBe(FUTURE);
    expect(rows.find(r => r.num === 3)!.accessTokenExpiresAt).toBe(FUTURE + 1000);
    seedStore();
    for (const r of (await payload()).accounts.filter(r => !r.active)) expect(r.accessTokenExpiresAt ?? null).toBeNull();
  });

  it("does not guess: no credentials file, no value", async () => {
    seedStore();
    credentials(null);
    expect((await payload()).accounts.find(r => r.active)!.accessTokenExpiresAt ?? null).toBeNull();
  });

  it("contains neither token anywhere", async () => {
    seedStore({ 1: { accessTokenExpiresAt: FUTURE } });
    credentials({ ...SECRETS, expiresAt: FUTURE, scopes: ["user:inference"] });
    const json = JSON.stringify(await payload());
    expect(json).not.toContain(SECRETS.accessToken);
    expect(json).not.toContain(SECRETS.refreshToken);
    expect(json).not.toContain("SECRET");
    expect(json).toContain("accessTokenExpiresAt");
  });
});
