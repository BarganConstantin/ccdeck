// The rail's rules that need no DOM: how the groups fold, what an order held
// under the pointer does with a session that joins or changes group, and which
// motion each change gets. Pure, so a bare-node suite can call all of it.
//
// The five groups are SessionList.tsx's rank(): 0 Needs you, 1 Done · new,
// 2 Working, 3 Done, 4 Ready. A group's number is its place in the list, which
// is what holdOrder below and the list's sort compare.
//
// CHANGED ON PURPOSE (V4 top-10, inbox): Done · new was 2, below Working. A
// finished turn you have not looked at is your turn, so it now reads second,
// above sessions at work that need nothing from you (herdr's inbox order).
//
// CHANGED ON PURPOSE (design recommendations, 2026-11-09): 2 and 3 were "Done ·
// unseen" and "Idle", so a finished turn the card calls Done sat under Idle
// once seen, beside sessions never given a prompt, whose card said Working.
// One state, one name: a finished turn is Done (new until looked at), and a
// session waiting for its first prompt is Ready, in a group of its own.
//
// PINNED (-1) is a sixth place, above them all, and not one of rank()'s: what a
// session wants never puts it there, only a person's pin does (list-pinned.ts).
// It is -1 so the order the groups are compared in stays the number, and every
// rule here that compares groups (holdOrder above all) treats a row going into
// Pinned or out of it as one more group change.

import { t } from "./i18n";

export type RailGroup = 0 | 1 | 2 | 3 | 4;
export const RAIL_GROUPS: readonly RailGroup[] = [0, 1, 2, 3, 4];
export const RAIL_GROUP_LABEL_MSGS = [
  "board.railGroup.needs", "board.railGroup.new", "board.railGroup.working", "board.railGroup.done", "board.railGroup.ready",
] as const;

/** The pinned sessions' group, first in the list. */
export const RAIL_PINNED = -1;
/** A place in the drawn list: Pinned, or one of rank()'s five groups. */
export type RailSection = typeof RAIL_PINNED | RailGroup;
/** Every place in the order it is drawn. */
export const RAIL_SECTIONS: readonly RailSection[] = [RAIL_PINNED, ...RAIL_GROUPS];
export const RAIL_PINNED_LABEL_MSG = "board.railGroup.pinned";

/** The key of a place's header, Pinned's included. */
export function railSectionLabelMsg(section: RailSection): string {
  return section === RAIL_PINNED ? RAIL_PINNED_LABEL_MSG : RAIL_GROUP_LABEL_MSGS[section];
}

/** Rows drawn before the rail folds. Needs you and Working are never part of
 *  the budget's cut: nobody waiting on you is ever hidden. Neither is Pinned,
 *  which is drawn whole: a pin is a person asking for that row on top, and a
 *  pinned row folded away under "N more" would be the one place it is not.
 *  Done · new, Done and Ready share what is left, in the order they are drawn. */
export const RAIL_FOLD_AT = 8;
/** Inside a group opened or folded, or in the whole list, above this a change
 *  is made at once: a parade of twenty rows is not news. */
export const RAIL_LONG_LIST = 20;
/** More rows than this moving on one release crossfade as a list instead of
 *  each travelling to its place. */
export const RAIL_CROSSFADE_AT = 12;

export interface Slot { id: string; group: RailSection }

/** The groups the fold never cuts: Needs you and Working (and Pinned, which
 *  has no fold at all). */
const UNCUT: readonly RailGroup[] = [0, 2];

/** How many of a group's rows are drawn before its fold, and how many wait
 *  behind it. `counts` is rows per group, in group order. `pinned` is how many
 *  rows Pinned draws above them: all of them, always, so they take their room
 *  from the budget the way Needs you and Working do. */
export function foldPlan(counts: readonly [number, number, number, number, number], pinned = 0): { shown: number; rest: number }[] {
  let budget = Math.max(0, RAIL_FOLD_AT - pinned - counts[0] - counts[2]);
  return counts.map((n, g) => {
    if (UNCUT.includes(g as RailGroup)) return { shown: n, rest: 0 };
    const shown = Math.min(n, budget);
    budget -= shown;
    return { shown, rest: n - shown };
  });
}

/** The order the rules give the list, Pinned first: the pinned sessions that
 *  have a row, in the order they were pinned (`pinned`, oldest first), then
 *  every other row as `rows` has it, in its own group. A pinned row is in
 *  Pinned only, never in its state's group as well. A pin with no row draws
 *  nothing. */
export function railSlots(rows: readonly Slot[], pinned: readonly string[]): Slot[] {
  const listed = new Set(rows.map(s => s.id));
  const first = [...new Set(pinned)].filter(id => listed.has(id));
  if (first.length === 0) return [...rows];
  const pins = new Set(first);
  return [...first.map((id): Slot => ({ id, group: RAIL_PINNED })), ...rows.filter(s => !pins.has(s.id))];
}

/** `slots` with the pinned ones in the order of `pinned`, before the rest. A
 *  held order keeps a row where it was drawn, but a pinned row's place is the
 *  pin's: a drag in Pinned must show at once, under the pointer. */
export function inPinOrder(slots: readonly Slot[], pinned: readonly string[]): Slot[] {
  const at = new Map(pinned.map((id, i) => [id, i]));
  const head = slots.filter(s => s.group === RAIL_PINNED).sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
  return head.length === 0 ? [...slots] : [...head, ...slots.filter(s => s.group !== RAIL_PINNED)];
}

/** The longest run of `seq` that only goes up: the rows that can stay where
 *  they are while the rest move. */
function longestRising(seq: readonly number[]): number {
  const tails: number[] = [];
  for (const v of seq) {
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tails[mid] < v) lo = mid + 1; else hi = mid; }
    tails[lo] = v;
  }
  return tails.length;
}

/** The drawn order while the pointer or focus is on the rail. Every row keeps
 *  its place and its group; a session that has joined takes the end of its
 *  group, so news is never hidden; one that has gone is dropped. `moves` is
 *  how many rows would travel if the hold were let go: the ones whose group
 *  changed, and the ones the shortest set of moves has to take out of line.
 *  `held` is what was drawn, `fresh` what the rules say now. */
export function holdOrder(held: readonly Slot[], fresh: readonly Slot[]): { order: Slot[]; moves: number } {
  const freshAt = new Map(fresh.map((s, i) => [s.id, i]));
  const freshGroup = new Map(fresh.map(s => [s.id, s.group]));
  const heldIds = new Set(held.map(s => s.id));
  const order: Slot[] = held.filter(s => freshAt.has(s.id));
  for (const s of fresh) {
    if (heldIds.has(s.id)) continue;
    let at = order.length;
    while (at > 0 && order[at - 1].group > s.group) at--;
    order.splice(at, 0, { id: s.id, group: s.group });
  }
  let moves = 0;
  const stayers: number[] = [];
  for (const s of order) {
    if (!heldIds.has(s.id)) continue;
    if (freshGroup.get(s.id) !== s.group) moves++;
    else stayers.push(freshAt.get(s.id)!);
  }
  moves += stayers.length - longestRising(stayers);
  return { order, moves };
}

/** The Order held line: what waits, in the words the card uses. */
export function heldLine(moves: number): string {
  return t("board.rail.held", { count: moves });
}

/** What opening or folding a group does: the space and the chevron travelling
 *  ("animate"), the content fading alone ("fade": over 20 rows inside, or
 *  reduced motion), or nothing at all ("instant": by key). */
export function foldMotion({ rowsInside, byKey, reduced }: { rowsInside: number; byKey: boolean; reduced: boolean }): "animate" | "fade" | "instant" {
  if (byKey) return "instant";
  if (reduced || rowsInside > RAIL_LONG_LIST) return "fade";
  return "animate";
}

/** What the rail does when the hold is let go and `moved` rows have a new
 *  place: each row travels ("flip"), the list crossfades as one, or, reduced,
 *  the rows jump and only the ones that moved fade in. */
export function releaseMotion({ moved, reduced }: { moved: number; reduced: boolean }): "none" | "flip" | "crossfade" | "fade-moved" {
  if (moved === 0) return "none";
  if (reduced) return "fade-moved";
  return moved > RAIL_CROSSFADE_AT ? "crossfade" : "flip";
}

/** What a row joining or leaving does: its space and its opacity ("animate"),
 *  the opacity alone (reduced), or nothing, in a long list. */
export function joinMotion({ rows, reduced }: { rows: number; reduced: boolean }): "animate" | "fade" | "instant" {
  if (rows > RAIL_LONG_LIST) return "instant";
  return reduced ? "fade" : "animate";
}

/** Whether the order is held. The pointer over the rail holds it; keyboard
 *  focus holds it only when it is inside the list AND shows a focus ring
 *  (:focus-visible), so a mouse click never does. Asked when needed, from the
 *  document, not remembered from focus events: a focused element that is then
 *  removed, made inert or unmounted simply stops answering yes. */
export function railHeld({ pointerInside, focusInside, focusVisible }: { pointerInside: boolean; focusInside: boolean; focusVisible: boolean }): boolean {
  return pointerInside || (focusInside && focusVisible);
}

/** Which rows are really new and really gone between two renders of the list,
 *  by id. A row that only moved (into a fold body, out of a ghost, to another
 *  group) is in both sets and neither list, so nothing plays for it. A null
 *  `prev` is the first render: nothing joins on it. */
export function membershipChange(prev: ReadonlySet<string> | null, next: ReadonlySet<string>): { joined: string[]; left: string[] } {
  if (!prev) return { joined: [], left: [] };
  return { joined: [...next].filter(id => !prev.has(id)), left: [...prev].filter(id => !next.has(id)) };
}

/** Lets a measurement through only when the drawn order or the hold changed
 *  since the last one, so the rail does not read every row's place on each of
 *  the clock's renders. `reads` counts what it let through. */
export function measureGate(): { check: (signature: string, held: boolean) => boolean; reads: number } {
  let last: { signature: string; held: boolean } | null = null;
  const gate = {
    reads: 0,
    check(signature: string, held: boolean): boolean {
      if (last && last.signature === signature && last.held === held) return false;
      last = { signature, held };
      gate.reads++;
      return true;
    },
  };
  return gate;
}
