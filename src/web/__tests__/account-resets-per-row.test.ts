// Every Claude account says its own saved limit resets (#2818).
//
// The count is a read with Claude Code's own token, so it can only ever be
// taken for the account in use. The deck now keeps the last count it took for
// each account under that account's identity (account-resets.mjs), and every
// Accounts row says its own, with when it was counted. These pin: what is kept
// and what never is, that a zero replaces an earlier count, that a count goes
// when its resets end or when it is too old to vouch for, that the roster hands
// each row its own and no other; and what the row draws.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rmTempDir } from "./rm-temp-dir";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AccountRow from "../components/AccountRow";
import { planTag } from "../account-plan";
import type { Account } from "../claude-accounts";
import {
  SHOWN_FOR_MS, accountResetsNow, recordAccountResets, resetAccountResets, resetsOfRecord,
} from "../../server/account-resets.mjs";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-resets-"));
const ENV_KEYS = ["HOME", "USERPROFILE", "CLAUDE_SWAP_BACKUP", "CLAUDE_CONFIG_DIR",
  "AGENTS_DECK_CSWAP", "AGENTS_DECK_CLAUDE", "CCDECK_HOME"] as const;
const PREV = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_SWAP_BACKUP = join(DIR, "cswap");
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.AGENTS_DECK_CSWAP = join(DIR, "no-such-cswap");
process.env.AGENTS_DECK_CLAUDE = join(DIR, "no-such-claude");
// The deck's own data folder, where the records are kept, inside the folder
// each test starts without.
process.env.CCDECK_HOME = join(DIR, "claude", "deck");
const inside = (p: string) => resolve(p).startsWith(resolve(DIR));
for (const k of ENV_KEYS) {
  if (!inside(process.env[k]!)) throw new Error(`sandbox escaped: ${k}=${process.env[k]}`);
}
if (!inside(homedir())) throw new Error(`sandbox escaped: homedir ${homedir()}`);

const STORE = join(DIR, "cswap");
const DECK = join(DIR, "claude", "deck");
const FILE = join(DECK, "account-resets.json");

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

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);

type Grant = { resetsLeft: number; paused: boolean; startsAt: number | null; endsAt: number | null; kind: string };
const grant = (over: Partial<Grant> = {}): Grant => ({
  resetsLeft: 1, paused: false, startsAt: T0 - DAY, endsAt: T0 + 9 * DAY, kind: "weekly", ...over,
});

const P = { email: "dana@northwind.example" };
const PRO = { ...P, organizationUuid: "org-pro" };
const MAX = { ...P, organizationUuid: "org-max" };
const NEVER = { email: "eli@elsewhere.example", organizationUuid: "org-e" };

// ── The record ────────────────────────────────────────────────────────────

describe("the record of each account's resets", () => {
  const dataDir = join(DIR, "unit");
  beforeEach(() => { resetAccountResets(); rmTempDir(dataDir); });

  it("keeps a count under the account's own key, and says it back with when it was counted", async () => {
    await recordAccountResets({ account: PRO, grants: [grant(), grant({ kind: "fable", endsAt: T0 + 3 * DAY })], at: T0 }, { dataDir });
    const saved = JSON.parse(readFileSync(join(dataDir, "account-resets.json"), "utf8"));
    expect(Object.keys(saved)).toEqual(["dana@northwind.example@@org-pro"]);
    resetAccountResets();
    const records = await accountResetsNow({ dataDir, now: T0 + HOUR });
    expect(resetsOfRecord(records["dana@northwind.example@@org-pro"], T0 + HOUR)).toEqual({
      seenAt: T0,
      groups: [
        { kind: "fable", availableCount: 1, nextExpiryAt: T0 + 3 * DAY },
        { kind: "weekly", availableCount: 1, nextExpiryAt: T0 + 9 * DAY },
      ],
    });
    // One address under two organizations is two accounts with two records.
    expect(records["dana@northwind.example@@org-max"]).toBeUndefined();
  });

  it("files an address without regard to its case", async () => {
    await recordAccountResets({ account: { ...PRO, email: "Dana@Northwind.Example" }, grants: [grant()], at: T0 }, { dataDir });
    expect(Object.keys(await accountResetsNow({ dataDir, now: T0 }))).toEqual(["dana@northwind.example@@org-pro"]);
  });

  it("keeps what counting needs and nothing a grant was sent with", async () => {
    const sent = { ...grant(), id: "grant_7f3a", label: "Launch week", resets_total: 3 } as Grant;
    await recordAccountResets({ account: PRO, grants: [sent], at: T0 }, { dataDir });
    const text = readFileSync(join(dataDir, "account-resets.json"), "utf8");
    expect(text).not.toContain("grant_7f3a");
    expect(text).not.toContain("Launch week");
    expect(text).not.toContain("resets_total");
    expect(JSON.parse(text)["dana@northwind.example@@org-pro"].grants).toEqual([grant()]);
  });

  it("drops an account's count when a later read says zero, because the reset was spent", async () => {
    await recordAccountResets({ account: PRO, grants: [grant()], at: T0 }, { dataDir });
    await recordAccountResets({ account: PRO, grants: [], at: T0 + HOUR }, { dataDir });
    expect(await accountResetsNow({ dataDir })).toEqual({});
    expect(JSON.parse(readFileSync(join(dataDir, "account-resets.json"), "utf8"))).toEqual({});
  });

  it("drops it too when a read could not say, rather than keep vouching for the old count", async () => {
    await recordAccountResets({ account: PRO, grants: [grant()], at: T0 }, { dataDir });
    await recordAccountResets({ account: PRO, grants: null, at: T0 + HOUR }, { dataDir });
    expect(await accountResetsNow({ dataDir })).toEqual({});
  });

  it("never touches another account's count", async () => {
    await recordAccountResets({ account: PRO, grants: [grant()], at: T0 }, { dataDir });
    await recordAccountResets({ account: MAX, grants: [], at: T0 + HOUR }, { dataDir });
    expect(Object.keys(await accountResetsNow({ dataDir }))).toEqual(["dana@northwind.example@@org-pro"]);
  });

  it("forgets a reset once it has ended, and an account whose resets all have", async () => {
    await recordAccountResets({
      account: PRO, grants: [grant({ endsAt: T0 + DAY }), grant({ kind: "session", endsAt: T0 + 5 * DAY })], at: T0,
    }, { dataDir });
    await recordAccountResets({ account: MAX, grants: [grant({ endsAt: T0 + DAY })], at: T0 }, { dataDir });
    resetAccountResets();
    const later = await accountResetsNow({ dataDir, now: T0 + 2 * DAY });
    expect(Object.keys(later)).toEqual(["dana@northwind.example@@org-pro"]);
    expect(resetsOfRecord(later["dana@northwind.example@@org-pro"], T0 + 2 * DAY)?.groups)
      .toEqual([{ kind: "session", availableCount: 1, nextExpiryAt: T0 + 5 * DAY }]);
  });

  it("is not shown once the count is older than it can vouch for", () => {
    const record = { grants: [grant({ endsAt: null })], seenAt: T0 };
    expect(resetsOfRecord(record, T0 + SHOWN_FOR_MS)).not.toBeNull();
    expect(resetsOfRecord(record, T0 + SHOWN_FOR_MS + 1)).toBeNull();
  });

  it("shows nothing for a record with nothing to spend now", () => {
    expect(resetsOfRecord(undefined, T0)).toBeNull();
    // Paused, or not started yet: kept, since either may count later, but not shown.
    expect(resetsOfRecord({ grants: [grant({ paused: true })], seenAt: T0 }, T0)).toBeNull();
    expect(resetsOfRecord({ grants: [grant({ startsAt: T0 + DAY })], seenAt: T0 }, T0)).toBeNull();
  });

  it("reads a file it cannot trust as no records, and drops only the records that are wrong", async () => {
    mkdirSync(dataDir, { recursive: true });
    const good = { grants: [grant()], seenAt: T0 };
    writeFileSync(join(dataDir, "account-resets.json"), JSON.stringify({
      "dana@northwind.example@@org-pro": good,
      "no-separator": good,
      "a@@b": { grants: [{ ...grant(), resetsLeft: -1 }], seenAt: T0 },
      "c@@d": { grants: [grant()], seenAt: T0 + DAY },          // counted in the future
      "e@@f": { grants: "many", seenAt: T0 },
      "g@@h": { grants: [{ ...grant(), kind: "galaxy" }], seenAt: T0 },
    }));
    const records = await accountResetsNow({ dataDir, now: T0 });
    expect(Object.keys(records).sort()).toEqual(["dana@northwind.example@@org-pro", "g@@h"]);
    // A kind this deck does not know is counted as the kind nobody named.
    expect(records["g@@h"].grants[0].kind).toBe("unknown");

    for (const text of ["not json", "[]", "null", "42"]) {
      resetAccountResets();
      writeFileSync(join(dataDir, "account-resets.json"), text);
      expect(await accountResetsNow({ dataDir, now: T0 })).toEqual({});
    }
  });

  it("does not rewrite the file to say the count is still the same, but does once in a while", async () => {
    const write = vi.fn(async () => {});
    const opts = { dataDir, write, makeDir: async () => undefined, read: async () => { throw new Error("none"); } };
    await recordAccountResets({ account: PRO, grants: [grant()], at: T0 }, opts);
    await recordAccountResets({ account: PRO, grants: [grant()], at: T0 + 30 * MIN }, opts);
    await recordAccountResets({ account: PRO, grants: [grant()], at: T0 + 5 * HOUR }, opts);
    expect(write).toHaveBeenCalledTimes(1);
    await recordAccountResets({ account: PRO, grants: [grant()], at: T0 + 7 * HOUR }, opts);
    expect(write).toHaveBeenCalledTimes(2);
    // A change is written at once.
    await recordAccountResets({ account: PRO, grants: [grant({ resetsLeft: 2 })], at: T0 + 7 * HOUR + MIN }, opts);
    expect(write).toHaveBeenCalledTimes(3);
    // And a zero for an account never counted writes nothing at all.
    await recordAccountResets({ account: NEVER, grants: [], at: T0 + 8 * HOUR }, opts);
    expect(write).toHaveBeenCalledTimes(3);
  });

  it("never throws, and records nothing without both halves of an identity", async () => {
    const write = vi.fn(async () => { throw new Error("disk full"); });
    await expect(recordAccountResets({ account: PRO, grants: [grant()], at: T0 }, { dataDir, write })).resolves.toBeUndefined();
    const write2 = vi.fn(async () => {});
    await recordAccountResets({ account: { email: "dana@northwind.example" } as never, grants: [grant()], at: T0 }, { dataDir, write: write2 });
    await recordAccountResets({ account: null as never, grants: [grant()], at: T0 }, { dataDir, write: write2 });
    expect(write2).not.toHaveBeenCalled();
  });
});

// ── The roster ────────────────────────────────────────────────────────────

type Row = { num: number; active: boolean; resets: { groups: unknown; seenAt: number } | null };
type Roster = { ok: boolean; accounts: Row[] };
type Accounts = { fetchClaudeAccounts: (o?: { force?: boolean }) => Promise<Roster> };

const sec = () => Math.floor(Date.now() / 1000);

function seed() {
  rmTempDir(STORE);
  mkdirSync(join(STORE, "cache"), { recursive: true });
  const row = (a: { email: string; organizationUuid: string }) => ({
    ...a, fetchedAt: sec() - 60, nextPollAt: sec() + 3600, consecutiveFailures: 0,
    lastGood: { five_hour: { pct: 10, resets_at: new Date(Date.now() + 3600_000).toISOString() } },
  });
  writeFileSync(join(STORE, "sequence.json"), JSON.stringify({
    activeAccountNumber: 2, sequence: [2, 3, 4], accounts: { 2: PRO, 3: MAX, 4: NEVER },
  }));
  writeFileSync(join(STORE, "cache", "usage.json"), JSON.stringify({
    schemaVersion: 2, accounts: { 2: row(PRO), 3: row(MAX), 4: row(NEVER) },
  }));
}

async function fresh(): Promise<Accounts> {
  vi.resetModules();
  return await import("../../server/claude-accounts.mjs") as unknown as Accounts;
}

describe("the roster says each account's own resets", () => {
  beforeEach(() => { rmTempDir(join(DIR, "claude")); seed(); });

  it("hands every row its own count and no other, and a row never counted none", async () => {
    const now = Date.now();
    mkdirSync(DECK, { recursive: true });
    writeFileSync(FILE, JSON.stringify({
      // MAX's count, taken while MAX was in use; PRO is the account in use now.
      "dana@northwind.example@@org-max": { grants: [grant({ startsAt: now - DAY, endsAt: now + 9 * DAY })], seenAt: now - 2 * DAY },
    }));
    const roster = await (await fresh()).fetchClaudeAccounts({ force: true });
    const byNum = Object.fromEntries(roster.accounts.map(a => [a.num, a.resets]));
    expect(byNum[3]).toEqual({
      seenAt: now - 2 * DAY,
      groups: [{ kind: "weekly", availableCount: 1, nextExpiryAt: now + 9 * DAY }],
    });
    expect(byNum[2]).toBeNull();
    expect(byNum[4]).toBeNull();
  });

  it("says nothing when the file is missing, and writes none by being read", async () => {
    const roster = await (await fresh()).fetchClaudeAccounts({ force: true });
    expect(roster.accounts.map(a => a.resets)).toEqual([null, null, null]);
    expect(existsSync(FILE)).toBe(false);
  });
});

// ── The row ───────────────────────────────────────────────────────────────

const NOW = Math.floor(T0 / 1000);
const acct = (over: Partial<Account> = {}): Account => ({
  num: 2, email: "dana@northwind.example", alias: null, org: null, plan: null, planLabel: null, active: false, disabled: false,
  lanes: [{ id: "five_hour", label: "5h", pct: 10, resetAt: NOW + 3600 }],
  headroom: 90, fetchedAt: (NOW - 60) * 1000, nextAt: (NOW + 240) * 1000, stale: false, error: null, ...over,
});
const t = ((k: string) => k) as never;
const draw = (a: Account, opened = false) => renderToStaticMarkup(createElement(AccountRow, {
  a, nowSec: NOW, opened, onToggleLanes: () => {}, busy: null, pressProps: () => ({}),
  onSwitch: () => {}, menuOpen: false, onOpenMenu: () => {}, onCloseMenu: () => {}, refusal: null,
  onDismissRefusal: () => {}, onSignIn: () => {}, switchedHere: false, swapped: null, displaced: undefined,
  issueExpanded: false, onOpenIssue: () => {}, planTag: planTag(a, [a], t),
} as never));

const RESETS = {
  seenAt: T0 - 2 * DAY,
  groups: [
    { kind: "fable", availableCount: 1, nextExpiryAt: T0 + 3 * DAY },
    { kind: "weekly", availableCount: 2, nextExpiryAt: T0 + 9 * DAY },
  ],
};
const titles = (html: string) => [...html.matchAll(/class="ap-quota ap-resets"[^>]*title="([^"]*)"/g)].map(m => m[1]);

describe("the row", () => {
  it("draws one line per kind, in the Usage card's words", () => {
    const html = draw(acct({ resets: RESETS }));
    expect(html.match(/class="ap-quota ap-resets"/g)).toHaveLength(2);
    expect(html).toContain('data-kind="fable"');
    expect(html).toContain('data-kind="weekly"');
    expect(html).toMatch(/<span class="ap-q-resets">1 Fable reset · expires/);
    expect(html).toMatch(/<span class="ap-q-resets">2 weekly resets · expires/);
  });

  it("says when another account's count was taken, and the account in use does not need to", () => {
    const other = titles(draw(acct({ resets: RESETS })));
    expect(other).toHaveLength(2);
    for (const title of other) {
      expect(title).toContain("Counted 2d ago, the last time this account was in use here");
      expect(title).toContain("Reset for free");
    }
    for (const title of titles(draw(acct({ active: true, resets: RESETS })))) {
      expect(title).not.toContain("the last time this account was in use here");
      expect(title).toContain("Reset for free");
    }
  });

  it("says when it was counted in the open row's details", () => {
    const html = draw(acct({ resets: RESETS }), true);
    expect(html).toContain("Resets counted");
    expect(draw(acct(), true)).not.toContain("Resets counted");
  });

  it("draws nothing for an account with no resets, or with a count the card would not print", () => {
    expect(draw(acct())).not.toContain("ap-resets");
    expect(draw(acct({ resets: null }))).not.toContain("ap-resets");
    expect(draw(acct({ resets: { seenAt: T0, groups: [{ kind: "weekly", availableCount: 0, nextExpiryAt: null }] } }))).not.toContain("ap-resets");
    expect(draw(acct({ resets: { seenAt: T0, groups: "lots" } }))).not.toContain("ap-resets");
  });

  it("keeps a signed-out row's resets in the open row, as it keeps its bars", () => {
    // A collection that stopped because the login is dead: the row that blocks a switch.
    const dead = acct({ resets: RESETS, stopped: true, collector: "relogin_required" } as Partial<Account>);
    expect(draw(dead)).toContain("ap-issue-line");
    expect(draw(dead)).not.toContain("ap-resets");
    expect(draw(dead, true)).toContain("ap-resets");
  });
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (PREV[k] === undefined) delete process.env[k]; else process.env[k] = PREV[k]!;
  }
  rmTempDir(DIR);
});
