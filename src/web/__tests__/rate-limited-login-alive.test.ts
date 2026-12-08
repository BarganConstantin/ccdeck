// A rate-limited login is a working login.
//
// claude-swap counts every failed usage read in `consecutiveFailures`, a 429
// from the usage endpoint included, and the roster read any failing row as a
// stored copy that no longer works. That row is what Local network offers and
// plans from, so on a real group of decks:
//
// - a paired deck was told the copy here was broken, and never asked for it;
// - this deck "healed" its own working copy from a peer every round, and
//   claude-swap's plain import rightly kept the slot it had, so the round said
//   the login "did not arrive" again and again;
// - a login rate-limited on two decks read "neither copy works — sign in again
//   here", which sends a person to sign in to an account that works.
//
// A 429, a timeout, no network: none of them says anything about the login,
// which is login-guard.mjs's rule for a switch already (deadLoginOf). The row
// keeps the error, so the accounts panel still says it is rate limited; only
// `alive` stops claiming the copy is dead.
//
// The store is a real one in a temp CLAUDE_SWAP_BACKUP and exec.mjs is
// replaced, as in claude-swap-row-identity.test.ts.
import { afterAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rmTempDir } from "./rm-temp-dir";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-rate-limited-alive-"));
const ENV_KEYS = ["HOME", "USERPROFILE", "CLAUDE_SWAP_BACKUP", "CLAUDE_CONFIG_DIR",
  "AGENTS_DECK_CSWAP", "AGENTS_DECK_CLAUDE"] as const;
const PREV = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_SWAP_BACKUP = join(DIR, "cswap");
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.AGENTS_DECK_CSWAP = join(DIR, "no-such-cswap");
process.env.AGENTS_DECK_CLAUDE = join(DIR, "no-such-claude");

const inside = (p: string) => resolve(p).startsWith(resolve(DIR));
for (const k of ENV_KEYS) {
  if (!inside(process.env[k]!)) throw new Error(`sandbox escaped: ${k}=${process.env[k]}`);
}
if (!inside(homedir())) throw new Error(`sandbox escaped: homedir ${homedir()}`);

const STORE = join(DIR, "cswap");

vi.mock("../../server/exec.mjs", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const okay = { ok: true, code: 0, killed: false, timedOut: false, stdout: "", stderr: "" };
  return {
    ...real,
    run: async () => okay,
    runDetached: () => {},
    pathLookup: (name: string) => `/usr/bin/${name}`,
  };
});

type Row = { num: number; alive: boolean; error: string | null };
type Accounts = { fetchClaudeAccounts: (o?: { force?: boolean }) => Promise<{ ok: boolean; accounts: Row[] }> };

const NOW_S = () => Math.floor(Date.now() / 1000);
const who = (n: number) => ({ email: `user${n}@example.test`, organizationUuid: "org-a" });

/** A row whose last read failed with `lastError`, after a good read an hour
 *  earlier, as claude-swap writes it. */
const failed = (n: number, lastError: string, over: Record<string, unknown> = {}) => ({
  ...who(n),
  fetchedAt: NOW_S() - 3600,
  lastAttemptAt: NOW_S() - 60,
  nextPollAt: NOW_S() + 600,
  backoffUntil: NOW_S() + 600,
  consecutiveFailures: 1,
  lastError,
  authDeadStrikes: 0,
  lastGood: { five_hour: { pct: 10 }, seven_day: { pct: 5 } },
  ...over,
});

function seed(usage: Record<number, unknown>) {
  rmTempDir(STORE);
  mkdirSync(join(STORE, "cache"), { recursive: true });
  const nums = Object.keys(usage).map(Number);
  writeFileSync(join(STORE, "sequence.json"), JSON.stringify({
    activeAccountNumber: null,
    sequence: nums,
    accounts: Object.fromEntries(nums.map(n => [n, who(n)])),
  }));
  writeFileSync(join(STORE, "cache", "usage.json"), JSON.stringify({ schemaVersion: 2, accounts: usage }));
}

async function roster(): Promise<Map<number, Row>> {
  vi.resetModules();
  const { fetchClaudeAccounts } = await import("../../server/claude-accounts.mjs") as unknown as Accounts;
  const got = await fetchClaudeAccounts({ force: true });
  expect(got.ok).toBe(true);
  return new Map(got.accounts.map(a => [a.num, a]));
}

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (PREV[k] === undefined) delete process.env[k];
    else process.env[k] = PREV[k]!;
  }
  rmTempDir(DIR);
});

describe("a login whose last usage read failed for a reason that is not the login", () => {
  it("is still alive, and still says why the read failed", async () => {
    seed({
      2: failed(2, "http-429"),
      3: failed(3, "timeout"),
      4: failed(4, "network"),
      5: failed(5, "transient"),
    });
    const rows = await roster();
    for (const [n, error] of [[2, "http-429"], [3, "timeout"], [4, "network"], [5, "transient"]] as const) {
      expect(rows.get(n), error).toMatchObject({ alive: true, error });
    }
  });
});

describe("a login whose last read proved it dead", () => {
  it("is not alive", async () => {
    seed({
      2: failed(2, "invalid_grant", { authDeadStrikes: 1 }),
      3: failed(3, "no_refresh_token", { authDeadStrikes: 1 }),
      4: failed(4, "http-401"),
    });
    const rows = await roster();
    expect(rows.get(2)).toMatchObject({ alive: false, error: "invalid_grant" });
    expect(rows.get(3)).toMatchObject({ alive: false, error: "no_refresh_token" });
    // A 401 is a sign-in the panel asks for, so the copy is not offered as
    // working either.
    expect(rows.get(4)).toMatchObject({ alive: false, error: "http-401" });
  });
});
