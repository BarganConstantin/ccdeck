// #1721: a shut row in Other accounts shows what opening it would show, in a
// card beside the panel, without opening it. Plain node, no DOM (see
// block-announce.test.ts), so the rules that decide WHEN the card shows run as
// the pure controller under fake timers, and WHAT it shows is the pieces the
// open row renders, drawn to static markup. The pointer and layout half is
// checked in a browser (the delivery notes).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createAccountPeek, peekedAccount } from "../account-peek";
import { PEEK_DELAY_MS, PEEK_GRACE_MS } from "../use-hover-peek";
import AccountRow, { AccountDetail, LaneBar, ResetLines, accountFacts, stateWords } from "../components/AccountRow";
import type { Account } from "../claude-accounts";
import { t as translated, type MessageKey } from "../i18n";
import { sheetText } from "./sheet-source";
import { withoutComments } from "./tsx-scan";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const NOW = 1_790_000_000;
const HOUR = 3600;
const t = (key: MessageKey, vars?: Record<string, string | number>) => translated(key, vars);

const acct = (num: number, over: Partial<Account> = {}): Account => ({
  num, email: `a${num}@example.com`, alias: null, org: null, active: false, disabled: false,
  lanes: [
    { id: "five_hour", label: "5h", pct: 31, resetAt: NOW + 2 * HOUR },
    { id: "seven_day", label: "7d", pct: 62, resetAt: NOW + 50 * HOUR },
    { id: "fable", label: "Fable", pct: 44, resetAt: NOW + 30 * HOUR },
  ],
  headroom: 38, fetchedAt: (NOW - 120) * 1000, nextAt: null, stale: false, error: null, ...over,
});

describe("when the card shows (the controller)", () => {
  let seen: (number | null)[];
  let peek: ReturnType<typeof createAccountPeek>;
  const now = () => seen[seen.length - 1] ?? null;
  beforeEach(() => {
    vi.useFakeTimers();
    seen = [];
    peek = createAccountPeek(n => seen.push(n));
  });
  afterEach(() => { peek.dispose(); vi.useRealTimers(); });

  it("shows after the hover delay, not before", () => {
    peek.enter(2);
    vi.advanceTimersByTime(PEEK_DELAY_MS - 1);
    expect(now()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(now()).toBe(2);
  });

  it("a pointer that crosses the row without resting never opens it", () => {
    peek.enter(2);
    vi.advanceTimersByTime(PEEK_DELAY_MS - 10);
    peek.leave();
    vi.advanceTimersByTime(PEEK_GRACE_MS + PEEK_DELAY_MS);
    expect(seen).toEqual([null]);
  });

  it("a keyboard lands on it at once", () => {
    peek.enter(2, 0);
    vi.advanceTimersByTime(0);
    expect(now()).toBe(2);
  });

  it("leaving row and card hides it, after the grace", () => {
    peek.enter(2);
    vi.advanceTimersByTime(PEEK_DELAY_MS);
    peek.leave();
    vi.advanceTimersByTime(PEEK_GRACE_MS - 1);
    expect(now()).toBe(2);
    vi.advanceTimersByTime(1);
    expect(now()).toBeNull();
  });

  it("moving from the row onto the card keeps it: the card's hold cancels the grace", () => {
    peek.enter(2);
    vi.advanceTimersByTime(PEEK_DELAY_MS);
    peek.leave(); // the pointer leaves the row…
    vi.advanceTimersByTime(PEEK_GRACE_MS - 20);
    peek.hold(); // …and reaches the card across the gap
    vi.advanceTimersByTime(10_000);
    expect(now()).toBe(2);
    peek.leave(); // leaving the card shuts it on the same grace
    vi.advanceTimersByTime(PEEK_GRACE_MS);
    expect(now()).toBeNull();
  });

  it("hovering another row switches to it at once, never showing two", () => {
    peek.enter(2);
    vi.advanceTimersByTime(PEEK_DELAY_MS);
    peek.leave();
    peek.enter(3);
    vi.advanceTimersByTime(0);
    expect(now()).toBe(3);
    vi.advanceTimersByTime(PEEK_GRACE_MS * 2);
    expect(now()).toBe(3);
    expect(seen.filter(n => n != null)).toEqual([2, 3]);
  });

  it("a press drops it with no grace, and nothing pending brings it back", () => {
    peek.enter(2);
    vi.advanceTimersByTime(PEEK_DELAY_MS);
    peek.drop();
    expect(now()).toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(now()).toBeNull();
  });
});

describe("which row the card may be about", () => {
  const rows = [acct(2), acct(3), acct(4, { active: true })];
  it("is a shut row behind the fold", () => {
    expect(peekedAccount(3, rows, () => false)?.num).toBe(3);
  });
  it("is none for a row that is open, so an expanded row never has a duplicate", () => {
    expect(peekedAccount(3, rows, a => a.num === 3)).toBeNull();
  });
  it("is none for the live account, for a removed one and for no hover", () => {
    expect(peekedAccount(4, rows, () => false)).toBeNull();
    expect(peekedAccount(9, rows, () => false)).toBeNull();
    expect(peekedAccount(null, rows, () => false)).toBeNull();
    expect(peekedAccount(2, null, () => false)).toBeNull();
  });
});

describe("what the card shows is what the open row shows", () => {
  const f = (a: Account) => accountFacts(a, NOW, t);
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  it("draws every window with its figure and reset, a model's own included", () => {
    const a = acct(2);
    const html = a.lanes.map(l => renderToStaticMarkup(createElement(LaneBar, { lane: l, nowSec: NOW, readAt: a.fetchedAt }))).join("");
    expect(text(html)).toContain("5h 31% resets in 2h 00m");
    expect(text(html)).toContain("7d 62% resets in 2d 2h");
    expect(text(html)).toContain("Fable 44% resets in 1d 6h");
  });

  it("says when it was read, from the same markup the open row uses", () => {
    const a = acct(2);
    const detail = renderToStaticMarkup(createElement(AccountDetail, { a, nowSec: NOW, f: f(a) }));
    expect(detail).toContain('class="ap-detail"');
    expect(text(detail)).toMatch(/Read\s+2m ago/);
    const open = renderToStaticMarkup(createElement(AccountRow, {
      a, nowSec: NOW, opened: true, onToggleLanes() {}, busy: null, pressProps: () => ({}), onSwitch() {},
      menuOpen: false, onOpenMenu() {}, onCloseMenu() {}, refusal: null, onDismissRefusal() {},
      switchedHere: false, swapped: null, displaced: undefined, issueExpanded: false, onOpenIssue() {},
    } as never));
    // Byte for byte the open row's own detail, given the id the row gives it.
    const withId = renderToStaticMarkup(createElement(AccountDetail, { a, nowSec: NOW, f: f(a), id: "ap-detail-2" }));
    expect(open).toContain(withId);
  });

  it("says a rate-limited account is rate-limited", () => {
    const a = acct(3, { error: "http-429", stale: true });
    expect(stateWords(f(a), t)).toBe(f(a).issue?.text);
    expect(f(a).issue?.kind).toBe("rate");
    expect(stateWords(f(a), t)).toMatch(/rate/i);
  });

  it("says an unavailable login is unavailable, and keeps its bars as a record", () => {
    const a = acct(4, { error: "http-401", stale: true });
    const facts = f(a);
    expect(facts.blocked).toBe(true);
    expect(stateWords(facts, t)).toBeTruthy();
    // The shut row withholds a blocked login's bars; the card is where they are read.
    const shut = renderToStaticMarkup(createElement(AccountRow, {
      a, nowSec: NOW, opened: false, onToggleLanes() {}, busy: null, pressProps: () => ({}), onSwitch() {},
      menuOpen: false, onOpenMenu() {}, onCloseMenu() {}, refusal: null, onDismissRefusal() {},
      switchedHere: false, swapped: null, displaced: undefined, issueExpanded: false, onOpenIssue() {},
    } as never));
    expect(shut).not.toContain('class="ap-lanes"');
  });

  it("says an old reading is old", () => {
    const a = acct(5, { stale: true, fetchedAt: (NOW - 3 * HOUR) * 1000 });
    expect(stateWords(f(a), t)).toBe(t("accounts.row.lastReadAgo", { ago: f(a).age! }));
  });

  it("prints the saved resets through the shared component, and nothing when there are none", () => {
    expect(renderToStaticMarkup(createElement(ResetLines, { a: acct(2), f: f(acct(2)) }))).toBe("");
  });
});

describe("how it is wired", () => {
  const card = withoutComments(read("../components/AccountPeek.tsx"));
  const row = withoutComments(read("../components/AccountRow.tsx"));
  const panel = withoutComments(read("../components/AccountsPanel.tsx"));
  const css = sheetText().replace(/\/\*[\s\S]*?\*\//g, "");

  it("is read-only: no control in the card", () => {
    expect(card).not.toMatch(/<button|<a\s|onClick|tabIndex/);
  });

  it("reuses LanPeek's shell and placement, and the open row's own pieces", () => {
    expect(card).toContain("placeBeside");
    expect(card).toContain('className="ap-peek ap-acct-peek"');
    expect(card).toMatch(/LaneBar[\s\S]*ResetLines[\s\S]*AccountDetail|AccountDetail[\s\S]*LaneBar/);
    expect(row).toMatch(/\{open && <AccountDetail /);
  });

  it("opens for a mouse only, and for the keyboard's focus-visible, as LanEntryRow does", () => {
    expect(row).toContain('e.pointerType === "mouse"');
    expect(row).toContain('matches(":focus-visible")');
  });

  it("is asked for by shut rows behind the fold, never the live row, and pressing drops it", () => {
    expect(panel).toContain("peek={a.active ? undefined");
    expect(panel).toMatch(/restOpen \? peekedAccount\(/);
    expect(row).toMatch(/onClick=\{\(\) => \{ peek\?\.drop\(\); onToggleLanes\(\); \}\}/);
  });

  it("is a fixed-position card, so it adds nothing to the panel's width", () => {
    expect(css).toMatch(/\.ap-peek\s*\{[^}]*position:\s*fixed/);
    expect(css).toMatch(/\.ap-acct-peek\s*\{[^}]*width:\s*min\(288px/);
  });
});
