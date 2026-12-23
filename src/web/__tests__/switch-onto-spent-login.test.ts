// A switch onto a login a paired deck has already renewed.
//
// Two paired decks can hold copies of one Claude login, and a Claude login
// renews only once: the refresh token a renewal spends is gone for every copy
// of it. Since usage sharing, one paired deck reads each account's usage for
// the others, and the others hold that reading. So when this deck switches
// away from an account, a paired deck can become the one that reads it, renew
// ITS copy on a 401, and spend the copy stored here — while this deck, which
// no longer reads that account, sees a row that looks healthy.
//
// Switching back then put the spent copy live, and every Claude Code session
// on the machine stopped with "Login expired · Please run /login" on a login
// that worked everywhere else. Switching away and back again later "fixed" it,
// because the next pairing round had replaced the slot from the paired deck.
//
// The switch now asks first. When the target's reading is held for a paired
// deck, or its stored copy is known dead, the paired decks that hold it are
// asked for their copy, and one whose access token runs out strictly later
// replaces this deck's before `cswap switch` runs. Anything else — no answer,
// an equal or older copy, another account, an answer that comes too late —
// leaves the switch exactly as it was.
//
// exec.mjs's `run` and `runInteractive` are scripts, AGENTS_DECK_CSWAP names a
// path that does not exist, and the store is a temp CLAUDE_SWAP_BACKUP with
// fake accounts. No real login, token or paired deck is involved.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rmTempDir } from "./rm-temp-dir";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-spent-login-"));
const ENV_KEYS = ["HOME", "USERPROFILE", "CLAUDE_SWAP_BACKUP", "AGENTS_DECK_CSWAP", "AGENTS_DECK_CLAUDE"] as const;
const PREV = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_SWAP_BACKUP = join(DIR, "cswap");
process.env.AGENTS_DECK_CSWAP = join(DIR, "no-such-cswap");
process.env.AGENTS_DECK_CLAUDE = join(DIR, "no-such-claude");

const inside = (p: string) => resolve(p).startsWith(resolve(DIR));
for (const k of ENV_KEYS) {
  if (!inside(process.env[k]!)) throw new Error(`sandbox escaped: ${k}=${process.env[k]}`);
}
if (!inside(homedir())) throw new Error(`sandbox escaped: homedir ${homedir()}`);

const STORE = join(DIR, "cswap");

// `exported` is what `cswap export` prints for a slot, `written` what each
// `cswap import` was fed, and `onImport` what the import does to the store.
const { proc } = vi.hoisted(() => ({
  proc: {
    calls: [] as string[][],
    written: [] as string[],
    exported: null as null | ((n: number) => string),
    onImport: null as null | (() => void),
  },
}));

vi.mock("../../server/exec.mjs", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const okay = { ok: true, code: 0, killed: false, timedOut: false, stdout: "", stderr: "" };
  return {
    ...real,
    run: async (_cmd: string, args: string[] = []) => {
      proc.calls.push(args);
      if (args[0] === "list") return { ...okay, stdout: JSON.stringify({ accounts: [] }) };
      if (args[0] === "export") {
        const text = proc.exported?.(Number(args[3])) ?? "";
        return text ? { ...okay, stdout: text } : { ...okay, ok: false, code: 1, stderr: "no such account" };
      }
      return okay;
    },
    runDetached: (_cmd: string, args: string[] = []) => { proc.calls.push(args); },
    // claude-swap narrates a `--force` that rewrote a row; the store diff
    // cannot show one, since no slot moves. See importOutcomes.
    runInteractive: (_cmd: string, args: string[] = []) => {
      proc.calls.push(args);
      return {
        done: Promise.resolve().then(() => {
          proc.onImport?.();
          return { ...okay, stderr: "Overwrote user2@example.test" };
        }),
        write(text: string) { proc.written.push(text); },
        end() {}, onLine() {}, kill() {},
      };
    },
  };
});

// @ts-expect-error — plain .mjs server module, no types
const admin = await import("../../server/cswap-admin.mjs");
// @ts-expect-error — plain .mjs server module, no types
const accounts = await import("../../server/claude-accounts.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { accountKey } = await import("../../server/lan-copies.mjs");

const MIN = 60_000;
const HOUR = 60 * MIN;
const nowS = () => Math.floor(Date.now() / 1000);
const rest = (ms: number) => new Promise(r => setTimeout(r, ms));
const steps = () => proc.calls.map(a => a[0]);
const imports = () => proc.calls.filter(a => a[0] === "import");
const acct = (n: number) => ({ email: `user${n}@example.test`, organizationUuid: `org-${n}` });
const KEY2 = accountKey("user2@example.test", "org-2");

/** A row claude-swap read well a minute ago, with nothing due. */
const healthy = (n: number, over: Record<string, unknown> = {}) => ({
  ...acct(n),
  fetchedAt: nowS() - 60,
  lastAttemptAt: nowS() - 60,
  nextPollAt: nowS() + 600,
  consecutiveFailures: 0,
  lastError: null,
  authDeadStrikes: 0,
  lastGood: { five_hour: { pct: 10 }, seven_day: { pct: 5 } },
  ...over,
});
/** The reading a paired deck took for this one: held, so no collector here
 *  reads it — and nothing here learns that its copy was spent meanwhile. */
const held = (n: number) => healthy(n, { heldUntil: nowS() + 600 });
/** A row whose last refresh was refused. */
const struck = (n: number) => healthy(n, {
  fetchedAt: nowS() - 1200,
  lastAttemptAt: nowS() - 1140,
  consecutiveFailures: 1,
  lastError: "invalid_grant",
  authDeadStrikes: 1,
  struckFingerprint: "f".repeat(16),
  backoffUntil: nowS() - 1080,
});

/** claude-swap's export of one account, with the expiry of its access token.
 *  The tokens are placeholders: only `expiresAt` is ever read. */
const envelope = (num: number, n: number, expiresAt: number) => JSON.stringify({
  version: 1,
  activeAccountNumber: null,
  accounts: [{
    number: num,
    ...acct(n),
    credentials: { claudeAiOauth: { accessToken: "placeholder-a", refreshToken: "placeholder-r", expiresAt } },
  }],
});

function seed(rows: Record<number, unknown>, active = 1) {
  rmTempDir(STORE);
  mkdirSync(join(STORE, "cache"), { recursive: true });
  writeFileSync(join(STORE, "sequence.json"), JSON.stringify({
    activeAccountNumber: active,
    sequence: [1, 2, 3],
    accounts: { 1: acct(1), 2: acct(2), 3: acct(3) },
  }));
  writeUsage(rows);
}
function writeUsage(rows: Record<number, unknown>) {
  writeFileSync(join(STORE, "cache", "usage.json"), JSON.stringify({ schemaVersion: 2, accounts: rows }));
}
function readUsage() {
  return JSON.parse(readFileSync(join(STORE, "cache", "usage.json"), "utf8")).accounts;
}

/** The paired decks this deck may ask, and what each one answers. */
const peers = {
  sources: [] as string[],
  answers: new Map<string, unknown>(),
  asked: [] as string[],
  keys: [] as string[],
};
const PEERS = {
  loginSources: async (key: string) => { peers.keys.push(key); return peers.sources; },
  copyFrom: async (fp: string, key: string) => {
    peers.asked.push(fp);
    const a = peers.answers.get(fp);
    return typeof a === "function" ? a(key) : a;
  },
};

// This deck's copy runs out in half an hour; the paired deck renewed its own.
const MINE = Date.now() + 30 * MIN;
const RENEWED = Date.now() + 8 * HOUR;

beforeEach(() => {
  proc.calls.length = 0;
  proc.written.length = 0;
  proc.exported = n => envelope(n, n, MINE);
  proc.onImport = null;
  peers.sources = ["paired-a"];
  peers.answers = new Map([["paired-a", { blob: admin.wrapShare(envelope(7, 2, RENEWED)) }]]);
  peers.asked.length = 0;
  peers.keys.length = 0;
  accounts.accountOriginsWith(null);
  accounts.setSwitchPeers(PEERS);
});

afterAll(() => {
  accounts.setSwitchPeers(null);
  accounts.accountOriginsWith(null);
  for (const k of ENV_KEYS) {
    if (PREV[k] === undefined) delete process.env[k];
    else process.env[k] = PREV[k]!;
  }
  rmTempDir(DIR);
});

describe("a switch onto an account a paired deck reads for this one", () => {
  it("takes the paired deck's renewed copy first, then switches", async () => {
    seed({ 1: healthy(1), 2: held(2) });
    expect(await accounts.switchClaudeAccount(2)).toMatchObject({ ok: true });

    expect(peers.keys).toEqual([KEY2]);
    expect(peers.asked).toEqual(["paired-a"]);
    // Its own copy is read to compare, the newer one written over it, and only
    // then is it put live.
    expect(steps()).toEqual(["export", "import", "switch"]);
    expect(imports()).toEqual([["import", "-", "--force"]]);
    const written = JSON.parse(proc.written[0]);
    expect(written.accounts).toHaveLength(1);
    expect(written.accounts[0]).toMatchObject({ email: "user2@example.test", organizationUuid: "org-2" });
    expect(written.accounts[0].credentials.claudeAiOauth.expiresAt).toBe(RENEWED);
    expect(proc.calls.at(-1)).toEqual(["switch", "2"]);
  });

  it("keeps its own copy when the paired deck's is not newer, and switches as before", async () => {
    for (const theirs of [MINE, MINE - 10 * MIN]) {
      proc.calls.length = 0;
      peers.answers.set("paired-a", { blob: admin.wrapShare(envelope(7, 2, theirs)) });
      seed({ 1: healthy(1), 2: held(2) });
      expect(await accounts.switchClaudeAccount(2)).toMatchObject({ ok: true });
      expect(steps(), String(theirs)).toEqual(["export", "switch"]);
    }
  });

  it("switches as before when no paired deck can give a copy", async () => {
    for (const answer of [{ why: "unreachable" }, { why: "refused" }, null, () => { throw new Error("socket closed"); }]) {
      proc.calls.length = 0;
      peers.answers.set("paired-a", answer);
      seed({ 1: healthy(1), 2: held(2) });
      expect(await accounts.switchClaudeAccount(2)).toMatchObject({ ok: true });
      expect(steps()).toEqual(["export", "switch"]);
    }
  });

  it("never takes a copy of another account, whatever its expiry", async () => {
    peers.answers.set("paired-a", { blob: admin.wrapShare(envelope(7, 3, RENEWED)) });
    seed({ 1: healthy(1), 2: held(2) });
    expect(await accounts.switchClaudeAccount(2)).toMatchObject({ ok: true });
    expect(imports()).toEqual([]);
  });

  it("asks the next paired deck when the first has nothing, and no more than two", async () => {
    peers.sources = ["paired-a", "paired-b", "paired-c"];
    peers.answers = new Map<string, unknown>([
      ["paired-a", { why: "unreachable" }],
      ["paired-b", { blob: admin.wrapShare(envelope(4, 2, RENEWED)) }],
      ["paired-c", { blob: admin.wrapShare(envelope(5, 2, RENEWED + HOUR)) }],
    ]);
    seed({ 1: healthy(1), 2: held(2) });
    expect(await accounts.switchClaudeAccount(2)).toMatchObject({ ok: true });
    expect(peers.asked).toEqual(["paired-a", "paired-b"]);
    expect(JSON.parse(proc.written[0]).accounts[0].credentials.claudeAiOauth.expiresAt).toBe(RENEWED);

    proc.calls.length = 0;
    peers.asked.length = 0;
    peers.answers.set("paired-b", { why: "refused" });
    seed({ 1: healthy(1), 2: held(2) });
    expect(await accounts.switchClaudeAccount(2)).toMatchObject({ ok: true });
    expect(peers.asked).toEqual(["paired-a", "paired-b"]);
    expect(imports()).toEqual([]);
  });

  it("switches as before when this deck cannot read its own copy to compare", async () => {
    proc.exported = () => "";
    seed({ 1: healthy(1), 2: held(2) });
    expect(await accounts.switchClaudeAccount(2)).toMatchObject({ ok: true });
    expect(imports()).toEqual([]);
    expect(proc.calls.at(-1)).toEqual(["switch", "2"]);
  });

  it("writes nothing that arrives after the switch has gone ahead without it", async () => {
    peers.answers.set("paired-a", async () => {
      await rest(150);
      return { blob: admin.wrapShare(envelope(7, 2, RENEWED)) };
    });
    seed({ 1: healthy(1), 2: held(2) });
    expect(await accounts.freshenBeforeSwitch(2, { waitMs: 30 })).toBe(false);
    await rest(300);
    expect(peers.asked).toEqual(["paired-a"]);
    expect(imports()).toEqual([]);
  });
});

describe("a switch onto a stored copy that is known dead", () => {
  it("takes a paired deck's renewed copy, and goes ahead instead of refusing", async () => {
    seed({ 1: healthy(1), 2: struck(2) });
    // claude-swap clears the strike of a row whose login it just replaced.
    proc.onImport = () => writeUsage({ ...readUsage(), 2: healthy(2) });
    expect(await accounts.switchClaudeAccount(2)).toMatchObject({ ok: true });
    expect(steps()).toEqual(["export", "import", "switch"]);
  });

  it("is still refused, naming the account, when no paired deck has a newer copy", async () => {
    peers.answers.set("paired-a", { why: "unreachable" });
    seed({ 1: healthy(1), 2: struck(2) });
    expect(await accounts.switchClaudeAccount(2)).toMatchObject({
      ok: false,
      reason: "login_expired",
      account: { num: 2, email: "user2@example.test" },
    });
    expect(steps()).not.toContain("switch");
  });
});

describe("a switch the paired decks have nothing to do with", () => {
  it("asks no one about an account this deck reads itself", async () => {
    seed({ 1: healthy(1), 2: healthy(2) });
    expect(await accounts.switchClaudeAccount(2)).toMatchObject({ ok: true });
    expect(peers.keys).toEqual([]);
    expect(steps()).toEqual(["switch"]);
  });

  it("asks no one about the account that is already active", async () => {
    seed({ 1: healthy(1), 2: held(2) }, 2);
    expect(await accounts.switchClaudeAccount(2)).toMatchObject({ ok: true });
    expect(peers.keys).toEqual([]);
    expect(steps()).toEqual(["switch"]);
  });

  it("asks no one on a deck with no paired decks", async () => {
    accounts.setSwitchPeers(null);
    seed({ 1: healthy(1), 2: held(2) });
    expect(await accounts.switchClaudeAccount(2)).toMatchObject({ ok: true });
    expect(steps()).toEqual(["switch"]);
  });

  it("asks no one when no paired deck holds the account", async () => {
    peers.sources = [];
    seed({ 1: healthy(1), 2: held(2) });
    expect(await accounts.switchClaudeAccount(2)).toMatchObject({ ok: true });
    expect(peers.keys).toEqual([KEY2]);
    expect(steps()).toEqual(["switch"]);
  });
});
