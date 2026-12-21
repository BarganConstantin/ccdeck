// The Sessions list's pins (list-pinned.ts holds the rules), kept in storage
// the way the hidden rows are (use-list-hidden.ts): read once when the list
// is drawn and written on every change.
//
// NEVER TAKEN OFF FROM HERE. A pin goes when the user takes it off (Unpin, or
// another tab's Unpin through the deck), when its terminal is ended from the
// list (`drop`), or when the board is cleared (the deck unpins every session,
// not the terminals, list-marks.mjs unpinAllSessions). A session the page
// does not hold right now is not one that is gone: the deck keeps a pinned
// session's events past its window and across a restart (pinned-history.mjs),
// and the page used to read a refresh or an update that came back without
// them as the user's leave to drop the pin.
//
// Nothing here reaches a process, a pane or the Board's cards: a pin only
// decides where the list draws a row.
import { useCallback, useEffect, useState } from "react";
import { movePinned, noteUnpinned, readListPinned, saveListPinned, togglePinned, type PinnedIds } from "./list-pinned";
import { LIST_PINNED_KEY } from "./list-pinned";
import { onMarkApplied } from "./list-marks-sync";
import { localStore } from "./storage";

export function useListPinned() {
  // Through localStore(), never `window.localStorage` as the argument: on a
  // profile that blocks site data the accessor itself throws (#1628).
  const [pinnedIds, setPinned] = useState<PinnedIds>(() => readListPinned(localStore()));
  const change = useCallback((make: (previous: PinnedIds) => PinnedIds) => setPinned(previous => {
    const next = make(previous);
    if (next !== previous) saveListPinned(localStore(), next);
    return next;
  }), []);

  // The deck changed the pins (list-marks-sync.ts): read them again. Written
  // nowhere from here, so it is not sent back.
  useEffect(() => onMarkApplied(LIST_PINNED_KEY, () => setPinned(readListPinned(localStore()))), []);

  const isPinned = (id: string) => pinnedIds.includes(id);
  /** Pins the session, or takes its pin off, and then gives it back the grace
   *  a session gets once it finishes (list-pinned.ts). */
  const toggle = useCallback((id: string) => {
    const store = localStore();
    if (readListPinned(store).includes(id)) noteUnpinned(store, id, Date.now());
    change(previous => togglePinned(previous, id));
  }, [change]);

  /** Moves a pinned row next to another one (list-pinned.ts movePinned). */
  const move = useCallback((id: string, target: string, edge: "before" | "after") => {
    change(previous => movePinned(previous, id, target, edge));
  }, [change]);
  /** Takes a pin off with no grace: for a terminal that has been ended, which
   *  has nothing to be kept for. */
  const drop = useCallback((id: string) => change(previous => (previous.includes(id) ? previous.filter(x => x !== id) : previous)), [change]);

  return { pinnedIds, isPinned, toggle, move, drop };
}
