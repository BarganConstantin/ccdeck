// Whether the board canvas is out of sight (Workspace is the view).
//
// The canvas stays mounted underneath Workspace, pinned at its box
// (view-switch.ts), so the cards on it keep their camera, their measurements
// and the navigator that reads their store. What it must not do is keep
// counting: each card's elapsed clocks used to beat once a second behind the
// pane, in every window, for nobody. Anything on the canvas that beats
// subscribes through `useBoardNow`, which is quiet while the board is hidden
// and catches up on the first render after it is shown.
import { createContext, useContext, useRef, type ReactElement } from "react";
import { useNowWhen } from "./use-now";
import type { useClaudeFm } from "./use-claude-fm";

export const BoardHiddenContext = createContext(false);

/**
 * The radio the board carries (components/BoardFlow.tsx BoardRadio): what it
 * plays and whether its dialog is open. It is heard, and its dialog seen, from
 * Workspace too — the left stripe opens it there — so it takes these through
 * this context, which reaches it past BoardHold, and not as the board's props,
 * which stay as they were while the board is hidden.
 */
export interface BoardRadioState {
  fm: ReturnType<typeof useClaudeFm>;
  open: boolean;
  onClose: () => void;
}
export const BoardRadioContext = createContext<BoardRadioState | null>(null);

/** `useNow(intervalMs)` for the board's own clocks: no timer while hidden. */
export function useBoardNow(intervalMs = 1000): number {
  const hidden = useContext(BoardHiddenContext);
  return useNowWhen(!hidden, intervalMs);
}

/**
 * The board's subtree, held as it was while Workspace hides it.
 *
 * App renders once per live event, and every render used to reach the hidden
 * board: React Flow diffed every node, the cluster layer measured the chrome,
 * and each card measured its foot, for a canvas nobody could see. Handed the
 * same element it had, React does not go into the subtree at all, so while
 * hidden the board keeps the element of the last render before it was hidden;
 * the first render after it is shown takes the newest one and catches up in a
 * single pass. The context above still reaches it, which is how its clocks
 * learn to stop (useBoardNow).
 */
export function BoardHold({ hidden, children }: { hidden: boolean; children: ReactElement }): ReactElement {
  const held = useRef(children);
  if (!hidden) held.current = children;
  return held.current;
}
