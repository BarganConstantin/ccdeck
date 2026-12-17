// The board's sweep timer. It reaps in-flight tools whose PostToolUse never
// arrived (e.g. the session was killed mid-call) so they don't pulse forever in
// the burst layer, and evicts what has aged out of the board.
//
// IT NO LONGER RENDERS THE DECK. It used to `setNow` every 250 ms, and `now`
// was in the deps of the graph, the list rows and the stage, so an idle deck
// rebuilt everything four times a second in every window. Now:
//   - the sweeps run every SWEEP_MS and render only when one of them changed
//     something (sweepTick's `changed`);
//   - the one moment the board needs on the dot, a card's exit fade ending
//     (EXIT_ANIM_MS after `exitAt`), has its own one-shot timer
//     (useExitDeadline below);
//   - what prints a duration subscribes to a beat of its own (use-now.ts,
//     use-time-signature.ts) and renders when its text changes.
// The `now` returned is the time at THIS render, for the places that read it
// when they render anyway; nothing on a timer sets it.
//
// The sweeps themselves are prune.ts's sweepTick; this is the timer, what it
// tells the server, and the selection and modals it closes behind them.
import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { EXIT_ANIM_MS, exitedCount } from "./visibility";
import { sweepTick } from "./prune";
import { sweepKeeps } from "./list-pinned";
import { tabKeeps } from "./canvas-session";
import { localStore } from "./storage";
import { inTerminalPanel } from "./terminal-keys";

/** How often the sweeps look. Everything they evict ages in minutes (board-limits.ts, STALE_SESSION_MS), so a second and a half late is not seen. */
export const SWEEP_MS = 1500;
/** While the terminal pane has the keys, one sweep in this many runs. */
export const TYPING_EVERY = 2;

/** The soonest moment after `now` that an agent's exit fade ends, or null. */
export function nextExitDeadline(agents: Iterable<{ exitAt?: number | null }>, now: number): number | null {
  let next: number | null = null;
  for (const a of agents) {
    if (a.exitAt == null) continue;
    const at = a.exitAt + EXIT_ANIM_MS + 1;
    if (at > now && (next === null || at < next)) next = at;
  }
  return next;
}

/** One-shot timer for the moment a leaving card stops being visible: it
 *  renders the deck then, once, and not before. Re-armed on every render that
 *  saw the graph move (`revision`) or a fade end (`exited`): two cards leaving
 *  in one revision at different moments each get their render. */
export function useExitDeadline(stateRef: MutableRefObject<GraphState>, rerender: () => void): void {
  const revision = stateRef.current.revision;
  const exited = exitedCount(stateRef.current, Date.now());
  useEffect(() => {
    const at = nextExitDeadline(stateRef.current.agents.values(), Date.now());
    if (at === null) return;
    const id = setTimeout(rerender, Math.max(0, at - Date.now()));
    return () => clearTimeout(id);
  }, [revision, exited, rerender, stateRef]);
}
import type { GraphState } from "./reducer";

export function useBoardTick({ stateRef, rerender, pruneSelectionToBoard, setContextFor, setSummaryFor, tabsHeld }: {
  stateRef: MutableRefObject<GraphState>;
  /** The sessions this window's Workspace tabs hold (use-stage.ts
   *  heldSessions), read on the tick: the sweep keeps them, so a tab never
   *  loses the session it names itself from. */
  tabsHeld?: MutableRefObject<() => Iterable<string>>;
  rerender: () => void;
  pruneSelectionToBoard: () => void;
  /** The context modal's agent id, closed once that agent is evicted (#781). */
  setContextFor: Dispatch<SetStateAction<string | null>>;
  /** The session summary's session id, closed the same way. */
  setSummaryFor: Dispatch<SetStateAction<string | null>>;
}): number {
  useExitDeadline(stateRef, rerender);
  useEffect(() => {
    let beat = 0;
    const id = setInterval(() => {
      // Half as often while someone types into the terminal pane, so a sweep
      // never lands between a key and its echo.
      beat += 1;
      if (beat % TYPING_EVERY !== 0 && typeof document !== "undefined" && inTerminalPanel(document.activeElement)) return;
      const t = Date.now();
      // Every sweep this tick runs, on the shipped constants, with the whole
      // sessions they evicted collected — see sweepTick in prune.ts, which is
      // where the order, the constants and the #1024 collection can be run by
      // a test (#1175).
      // The pins are read from storage on the tick itself, so a pin put on in
      // the list (or in another tab) holds its session from the next tick on,
      // and a pin just taken off holds it for its grace (list-pinned.ts).
      const keep = sweepKeeps(localStore(), t);
      // And the sessions this window's tabs hold, so a tab keeps its name.
      if (tabsHeld) for (const sid of tabKeeps(stateRef.current.agents, tabsHeld.current())) keep.add(sid);
      const { changed, forgotten } = sweepTick(stateRef.current, t, keep);
      if (forgotten.length > 0) {
        // The server drops its change-gated name and model caches for these,
        // or a session evicted while idle and then resumed shows as unnamed for
        // the rest of the day (#1024). Failure is not worth reporting and not
        // worth retrying: the worst it costs is the state this fixes, which is
        // what every deck had before.
        fetch("/api/forget", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ids: forgotten }),
        }).catch(() => {});
      }
      // And the selection along with them, so it never names an agent that has
      // been evicted (#576). Run unconditionally rather than under `changed`:
      // a `__clear` over SSE empties the map through applyEvent, which this
      // tick never hears about. See the operation for why it costs nothing
      // when there is nothing to drop.
      pruneSelectionToBoard();
      // AND THE TWO MODALS THAT NAME AN AGENT, for a reason worse than the
      // selection's (#781). Both render nothing once their subject is gone —
      // DeckDialogs mounts the context modal only while `contextAgent` resolves,
      // and buildSummary returns null on the same `agents.get(sessionId)` — but
      // `modalOpenRef` is computed from the ID rather than from what rendered,
      // so it stayed true with no dialog on screen. From there
      // `shortcutBlocked` refused every key but `?` and `clearActionFor`
      // answered "ignore" for both the trash button and C: every shortcut in
      // the deck dead for the life of the tab, recoverable only by reloading. A
      // session finishing and being evicted two minutes later is all it took.
      //
      // Cleared here rather than fixing the flag to match the render, because a
      // modal whose subject has been evicted should CLOSE rather than sit there
      // invisible-but-counted. `summaryFor` is a session id and `contextFor` an
      // agent id, and both resolve through `agents.get`, so one test serves.
      setContextFor(prev => (prev != null && !stateRef.current.agents.has(prev) ? null : prev));
      setSummaryFor(prev => (prev != null && !stateRef.current.agents.has(prev) ? null : prev));
      if (changed) rerender();
    }, SWEEP_MS);
    return () => clearInterval(id);
  }, [rerender]);
  return Date.now();
}
