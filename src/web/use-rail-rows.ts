// The Sessions list's rows, rebuilt when what they say changes.
//
// `now` is a fresh Date.now() on every App render, so a memo keyed on it never
// held: every render rebuilt every row, dates and all. The only thing a row
// builder reads the clock for is the day and the minute a session started
// (the hover line, rail-row-copy.ts startedLine), so the builder gets the
// start of the current minute and the memo is keyed on that. The ages the rows
// print are drawn by the rows themselves from the live `now` and are not part
// of this memo.
import { useMemo } from "react";
import type { GraphState } from "./reducer";

export const ROWS_CLOCK_MS = 60_000;

/** `build(state, minuteStart, watching)`, remembered until the state, the seen
 *  version, the watched set, readiness or the minute changes. `state.revision`
 *  and not the prop itself: the reducer mutates the state in place, so its
 *  identity never moves (panel-memo-revision.test.ts). */
export function useRailRows<R>(
  build: (state: GraphState, now: number, watching?: ReadonlySet<string>) => R[],
  state: GraphState,
  now: number,
  watching: ReadonlySet<string> | undefined,
  seenVersion: number,
  watchKey: string,
  ready: boolean,
): R[] {
  const minute = Math.floor(now / ROWS_CLOCK_MS);
  return useMemo(() => ready ? build(state, minute * ROWS_CLOCK_MS, watching) : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, state.revision, minute, seenVersion, watchKey, ready]);
}
