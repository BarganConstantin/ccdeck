// The Sessions list's pins (list-pinned.ts holds the rules), kept in storage
// the way the hidden rows are (use-list-hidden.ts): read once when the list
// is drawn and written on every change.
//
// NEVER TAKEN OFF FROM HERE. A pin goes when the user takes it off (Unpin, or
// another tab's Unpin through the deck), when its terminal is ended from the
// list (`drop`), or when the board is cleared (the deck unpins every session,
// not the terminals or the sessions of other devices, list-marks.mjs
// unpinAllSessions). A session the page
// does not hold right now is not one that is gone: the deck keeps a pinned
// session's events past its window and across a restart (pinned-history.mjs),
// and the page used to read a refresh or an update that came back without
// them as the user's leave to drop the pin.
//
// Nothing here reaches a process, a pane or the Board's cards: a pin only
// decides where the list draws a row.
import { useCallback, useEffect, useState } from "react";
import { movePinned, noteUnpinned, readListPinned, readRemoteSnapshots, saveListPinned, saveRemoteSnapshots, togglePinned, type PinnedIds, type RemoteSnapshots } from "./list-pinned";
import { LIST_PINNED_REMOTE_KEY, isRemotePinId, sameSnapshot, type RemotePinSnapshot } from "./remote-pin";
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

  // The snapshots of the pinned remote rows (remote-pin.ts): what a pin whose
  // session is not listed now is drawn from. They go with their pin when it is
  // taken off from here, and are kept for as long as it is on.
  const [remoteSnaps, setRemoteSnaps] = useState<RemoteSnapshots>(() => readRemoteSnapshots(localStore()));
  useEffect(() => onMarkApplied(LIST_PINNED_REMOTE_KEY, () => setRemoteSnaps(readRemoteSnapshots(localStore()))), []);
  const changeSnaps = useCallback((make: (previous: RemoteSnapshots) => RemoteSnapshots) => setRemoteSnaps(previous => {
    const next = make(previous);
    if (next !== previous) saveRemoteSnapshots(localStore(), next);
    return next;
  }), []);
  const forgetSnap = useCallback((id: string) => changeSnaps(previous => {
    if (!(id in previous)) return previous;
    const next = { ...previous };
    delete next[id];
    return next;
  }), [changeSnaps]);
  /** The live row of a pinned remote session was seen: keep what it looks like
   *  now. The same array, and no write, when it looks as it did. */
  const noteRemote = useCallback((id: string, snap: RemotePinSnapshot) => {
    if (!isRemotePinId(id)) return;
    changeSnaps(previous => (sameSnapshot(previous[id], snap) ? previous : { ...previous, [id]: snap }));
  }, [changeSnaps]);

  const isPinned = (id: string) => pinnedIds.includes(id);
  /** Pins the session, or takes its pin off, and then gives it back the grace
   *  a session gets once it finishes (list-pinned.ts). */
  const toggle = useCallback((id: string) => {
    const store = localStore();
    const was = readListPinned(store).includes(id);
    if (was) noteUnpinned(store, id, Date.now());
    change(previous => togglePinned(previous, id));
    // After the pin, so no render sees a snapshot gone while its row is pinned
    // (the list would write it again).
    if (was) forgetSnap(id);
  }, [change, forgetSnap]);

  /** Moves a pinned row next to another one (list-pinned.ts movePinned). */
  const move = useCallback((id: string, target: string, edge: "before" | "after") => {
    change(previous => movePinned(previous, id, target, edge));
  }, [change]);
  /** Takes a pin off with no grace: for a terminal that has been ended, which
   *  has nothing to be kept for. */
  const drop = useCallback((id: string) => change(previous => (previous.includes(id) ? previous.filter(x => x !== id) : previous)), [change]);

  return { pinnedIds, isPinned, toggle, move, drop, remoteSnaps, noteRemote };
}
