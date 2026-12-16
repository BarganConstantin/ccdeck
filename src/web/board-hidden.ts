// Whether the board canvas is out of sight (Workspace is the view).
//
// The canvas stays mounted underneath Workspace, pinned at its box
// (view-switch.ts), so the cards on it keep their camera, their measurements
// and the navigator that reads their store. What it must not do is keep
// counting: each card's elapsed clocks used to beat once a second behind the
// pane, in every window, for nobody. Anything on the canvas that beats
// subscribes through `useBoardNow`, which is quiet while the board is hidden
// and catches up on the first render after it is shown.
import { createContext, useContext } from "react";
import { useNowWhen } from "./use-now";

export const BoardHiddenContext = createContext(false);

/** `useNow(intervalMs)` for the board's own clocks: no timer while hidden. */
export function useBoardNow(intervalMs = 1000): number {
  const hidden = useContext(BoardHiddenContext);
  return useNowWhen(!hidden, intervalMs);
}
