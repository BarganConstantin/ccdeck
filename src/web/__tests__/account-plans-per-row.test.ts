// Each Claude account says its own plan, and two accounts at one address can be
// told apart.
//
// The Accounts list drew the plan on the live row only, and only while it had
// no state line, so two rows at one address (claude-swap keys an account on
// address plus organization) looked alike. The provider reports a plan for the
// signed-in login alone, so the deck now keeps what it reported for each
// account under that account's identity (account-plans.mjs), and every roster
// row carries its own. These pin: the plan follows the identity and never the
// live row, an account never seen live says no plan, a login with no plan we
// know drops its record; and the tag the row draws, with its fallback and the
// detail that tells twins apart.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rmTempDir } from "./rm-temp-dir";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AccountRow from "../components/AccountRow";
import { planTag } from "../account-plan";
import type { Account } from "../claude-accounts";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-plans-"));
const ENV_KEYS = ["HOME", "USERPROFILE", "CLAUDE_SWAP_BACKUP", "CLAUDE_CONFIG_DIR",
  "AGENTS_DECK_CSWAP", "AGENTS_DECK_CLAUDE", "CCDECK_HOME"] as const;
const PREV = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_SWAP_BACKUP = join(DIR, "cswap");
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.AGENTS_DECK_CSWAP = join(DIR, "no-such-cswap");
process.env.AGENTS_DECK_CLAUDE = join(DIR, "no-such-claude");
// The deck's own data folder, where the plan records are kept. A CCDECK_HOME
// from the shell wins over CLAUDE_CONFIG_DIR, so it is set here too, inside
// the folder each test starts without: a record one test writes never
// reaches the next.
process.env.CCDECK_HOME = join(DIR, "claude", "deck");
const inside = (p: string) => resolve(p).startsWith(resolve(DIR));
for (const k of ENV_KEYS) {
  if (!inside(process.env[k]!)) throw new Error(`sandbox escaped: ${k}=${process.env[k]}`);
}
if (!inside(homedir())) throw new Error(`sandbox escaped: homedir ${homedir()}`);

const STORE = join(DIR, "cswap");
const CONFIG = join(DIR, "claude", ".claude.json");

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

type Row = { num: number; active: boolean; plan: string | null; planLabel: string | null };
type Roster = { ok: boolean; accounts: Row[] };
type Accounts = { fetchClaudeAccounts: (o?: { force?: boolean }) => Promise<Roster> };

const sec = () => Math.floor(Date.now() / 1000);
const P = { email: "dana@northwind.example" };
const PRO = { ...P, organizationUuid: "org-pro", organizationName: "Northwind Labs" };
const MAX = { ...P, organizationUuid: "org-max", organizationName: "Northwind Studio" };
const NEVER = { email: "eli@elsewhere.example", organizationUuid: "org-e" };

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

/** Claude Code's own config, signed in as `who` on `type`/`tier`. */
function signIn(who: { email: string; organizationUuid: string }, type?: string, tier?: string) {
  mkdirSync(join(DIR, "claude"), { recursive: true });
  writeFileSync(CONFIG, JSON.stringify({
    // The padding keeps size distinct, so the login cache never serves a stale read.
    pad: "x".repeat(Math.floor(Math.random() * 1000)),
    oauthAccount: {
      emailAddress: who.email, organizationUuid: who.organizationUuid,
      ...(type && { organizationType: type }), ...(tier && { organizationRateLimitTier: tier }),
    },
  }));
}

async function fresh(): Promise<Accounts> {
  vi.resetModules();
  return await import("../../server/claude-accounts.mjs") as unknown as Accounts;
}

beforeEach(() => { rmTempDir(join(DIR, "claude")); seed(); });
afterAll(() => {
  for (const k of ENV_KEYS) {
    if (PREV[k] === undefined) delete process.env[k]; else process.env[k] = PREV[k]!;
  }
  rmTempDir(DIR);
});

const plans = (r: Roster) => Object.fromEntries(r.accounts.map(a => [a.num, a.planLabel]));

describe("the roster says each account's own plan", () => {
  it("gives the live account its plan and no other account one it was never seen on", async () => {
    signIn(PRO, "claude_pro");
    const { fetchClaudeAccounts } = await fresh();
    expect(plans(await fetchClaudeAccounts({ force: true }))).toEqual({ 2: "Pro", 3: null, 4: null });
  });

  it("keeps an account's plan after another one is live, and never lends the live row's label", async () => {
    // Two accounts at ONE address on different plans: the case that looked alike.
    // A fresh module per read: a forced read is rate-limited inside one.
    signIn(PRO, "claude_pro");
    await (await fresh()).fetchClaudeAccounts({ force: true });
    signIn(MAX, "claude_max", "default_claude_max_20x");
    const roster = await (await fresh()).fetchClaudeAccounts({ force: true });
    expect(roster.accounts.find(a => a.active)?.num).toBe(3);
    expect(plans(roster)).toEqual({ 2: "Pro", 3: "Max 20x", 4: null });
    expect(roster.accounts.find(a => a.num === 2)).toMatchObject({ active: false, plan: "pro" });
  });

  it("remembers a plan across a restart of the deck", async () => {
    signIn(MAX, "claude_max", "default_claude_max_5x");
    await (await fresh()).fetchClaudeAccounts({ force: true });
    signIn(PRO);                       // now signed in as an account with no plan we know
    expect(plans(await (await fresh()).fetchClaudeAccounts({ force: true }))).toEqual({ 2: null, 3: "Max 5x", 4: null });
  });

  it("drops a record when the live login reports no plan it knows", async () => {
    signIn(PRO, "claude_pro");
    await (await fresh()).fetchClaudeAccounts({ force: true });
    signIn(PRO, "claude_galaxy");      // a value the code cannot name is not guessed at
    expect(plans(await (await fresh()).fetchClaudeAccounts({ force: true }))[2]).toBeNull();
  });

  it("says no plan when nobody can be read as signed in", async () => {
    const { fetchClaudeAccounts } = await fresh();
    expect(plans(await fetchClaudeAccounts({ force: true }))).toEqual({ 2: null, 3: null, 4: null });
  });
});

const NOW = 1_790_000_000;
const acct = (over: Partial<Account> = {}): Account => ({
  num: 2, email: "dana@northwind.example", alias: null, org: null, plan: null, planLabel: null, active: false, disabled: false,
  lanes: [{ id: "five_hour", label: "5h", pct: 10, resetAt: NOW + 3600 }],
  headroom: 90, fetchedAt: (NOW - 60) * 1000, nextAt: (NOW + 240) * 1000, stale: false, error: null, ...over,
});
const t = ((k: string, v?: Record<string, unknown>) =>
  k === "accounts.row.planUnknown" ? "Plan unknown" : k === "accounts.row.slotTitle" ? `Slot ${v?.n}` : k) as never;

describe("the plan tag", () => {
  it("is the plan alone when twins differ by plan", () => {
    const pro = acct({ num: 2, planLabel: "Pro", org: "Northwind Labs" });
    const max = acct({ num: 3, planLabel: "Max 20x", org: "Northwind Studio" });
    expect(planTag(pro, [pro, max], t)).toEqual({ plan: "Pro", detail: null });
    expect(planTag(max, [pro, max], t)).toEqual({ plan: "Max 20x", detail: null });
  });

  it("adds the organization when twins share address and plan", () => {
    const a = acct({ num: 2, planLabel: "Pro", org: "Northwind Labs" });
    const b = acct({ num: 3, planLabel: "Pro", org: "Northwind Studio" });
    expect(planTag(a, [a, b], t).detail).toBe("Northwind Labs");
    expect(planTag(b, [a, b], t).detail).toBe("Northwind Studio");
  });

  it("falls back to the slot when the organization is missing or shared", () => {
    const a = acct({ num: 2, planLabel: "Pro", org: "Same" });
    const b = acct({ num: 3, planLabel: "Pro", org: "Same" });
    const c = acct({ num: 4, planLabel: "Pro", org: null });
    expect(planTag(a, [a, b], t).detail).toBe("Slot 2");
    expect(planTag(c, [a, c], t).detail).toBe("Slot 4");
  });

  it("needs no detail for an alias, which is already the name", () => {
    const a = acct({ num: 2, planLabel: "Pro", alias: "work" });
    const b = acct({ num: 3, planLabel: "Pro", alias: "home" });
    expect(planTag(a, [a, b], t).detail).toBeNull();
  });

  it("says Plan unknown for a missing plan, and matches twins on it", () => {
    const a = acct({ num: 2 });
    const b = acct({ num: 3, org: "Other" });
    expect(planTag(a, [a, b], t).plan).toBe("Plan unknown");
    expect(planTag(b, [a, b], t)).toEqual({ plan: "Plan unknown", detail: "Other" });
  });

  it("gives other addresses no detail", () => {
    const a = acct({ num: 2, planLabel: "Pro" });
    const b = acct({ num: 3, planLabel: "Pro", email: "eli@elsewhere.example" });
    expect(planTag(a, [a, b], t).detail).toBeNull();
  });
});

const draw = (a: Account, roster: Account[]) => renderToStaticMarkup(createElement(AccountRow, {
  a, nowSec: NOW, opened: false, onToggleLanes: () => {}, busy: null, pressProps: () => ({}),
  onSwitch: () => {}, menuOpen: false, onOpenMenu: () => {}, onCloseMenu: () => {}, refusal: null,
  onDismissRefusal: () => {}, onSignIn: () => {}, switchedHere: false, swapped: null, displaced: undefined,
  issueExpanded: false, onOpenIssue: () => {}, planTag: planTag(a, roster, t),
} as never));

describe("the row", () => {
  it("draws its own plan beside the name, and keeps a rate-limited row's plan and status", () => {
    const limited = acct({ num: 2, planLabel: "Pro", error: "http-429", fetchedAt: (NOW - 300) * 1000 });
    const active = acct({ num: 3, planLabel: "Max 20x", active: true });
    const html = draw(limited, [limited, active]);
    expect(html).toContain('<span class="ap-plan-name">Pro</span>');
    expect(html).not.toContain("Max 20x");
    expect(html).toMatch(/ap-issue-line/);
    expect(html.indexOf("ap-plan-tag")).toBeLessThan(html.indexOf("ap-issue-line"));
    expect(draw(active, [limited, active])).toContain('<span class="ap-plan-name">Max 20x</span>');
  });

  it("draws the fallback and the twin detail", () => {
    const a = acct({ num: 2, org: "Northwind Labs" });
    const b = acct({ num: 3, org: "Northwind Studio" });
    const html = draw(a, [a, b]);
    expect(html).toContain('<span class="ap-plan-name">Plan unknown</span>');
    expect(html).toContain('<span class="ap-plan-detail">Northwind Labs</span>');
  });
});
