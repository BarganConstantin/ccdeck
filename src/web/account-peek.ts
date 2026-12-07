// WHEN THE CARD BESIDE A SHUT ACCOUNT ROW IS SHOWING, and for which row.
//
// The way-in row of Local network (use-hover-peek.ts) keeps one flag and one
// timer; the accounts column has a card per row, but only one at a time, so the
// same timer decides which row's card it is. The timings are that hook's, not
// new ones: two hover cards in one panel on different delays would be two
// behaviours to learn.
//
// A plain object with no React in it, so the rules — one card, a grace that
// lets the pointer cross the gap onto it, a press that drops it at once — run
// under the suite's node environment with fake timers; useAccountPeek is the
// thin hook that puts its answer in state.
import { PEEK_DELAY_MS, PEEK_GRACE_MS } from "./use-hover-peek";

export interface AccountPeekControl {
  /** The pointer, or a keyboard, arrived on this row. */
  enter: (num: number, delay?: number) => void;
  /** The pointer left the row or the card: shut it, after the grace. */
  leave: () => void;
  /** The pointer is on the card: whatever was pending is not wanted. */
  hold: () => void;
  /** A press, or the row opening: no card, no grace. */
  drop: () => void;
  /** The component is going away. */
  dispose: () => void;
}

export function createAccountPeek(onChange: (num: number | null) => void): AccountPeekControl {
  let shown: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const set = (num: number | null) => { shown = num; onChange(num); };
  const clear = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; };
  return {
    // A card already up moves to the next row at once: the reader is scanning,
    // and a second wait per row would make the scan the slow thing.
    enter: (num, delay = PEEK_DELAY_MS) => {
      clear();
      timer = setTimeout(() => set(num), shown == null ? delay : 0);
    },
    leave: () => { clear(); timer = setTimeout(() => set(null), PEEK_GRACE_MS); },
    hold: clear,
    drop: () => { clear(); set(null); },
    dispose: clear,
  };
}

/** The account the card is about, or null: it is drawn only for a row that
 *  exists, is not the live one and is shut. A row that opens, is removed, or
 *  becomes the live account takes its card with it, whatever the timer says. */
export function peekedAccount<A extends { num: number; active?: boolean }>(
  num: number | null, accounts: readonly A[] | null | undefined, isOpened: (a: A) => boolean,
): A | null {
  if (num == null) return null;
  const a = accounts?.find(x => x.num === num);
  return a && !a.active && !isOpened(a) ? a : null;
}
