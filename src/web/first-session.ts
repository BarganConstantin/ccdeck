// Whether this browser has ever seen a session on the deck. Until it has, the
// empty board is a first run: it says how to start one (EmptyHero's `firstRun`)
// and, where no CLI is installed, how to install one. Once a session has shown,
// the flag is written and the board is the plain empty board for good.
//
// Kept in the browser's own store, as the tour's "seen" is (release-notes.ts
// readTourSeen), so no route and no field on the deck's side.
import { localStore } from "./storage";

export const FIRST_SESSION_KEY = "agent-dag.firstSessionSeen";

type Store = Pick<Storage, "getItem" | "setItem">;

/** True once a session has been seen here. A store that cannot be read counts
 *  as seen: a first-run hero that could never be dismissed is worse than none. */
export function readFirstSessionSeen(store: Store | null | undefined = localStore()): boolean {
  if (!store) return true;
  try { return store.getItem(FIRST_SESSION_KEY) === "1"; } catch { return true; }
}

/** Records it. Answers whether it stuck. */
export function writeFirstSessionSeen(store: Store | null | undefined = localStore()): boolean {
  if (!store) return false;
  try { store.setItem(FIRST_SESSION_KEY, "1"); return true; } catch { return false; }
}

/** What the desktop window's prefs file is told once a session has shown, in
 *  step with writeFirstSessionSeen: its localhost port changes across restarts
 *  and its localStorage with it, so the file is the one that remembers (as
 *  TOUR_SEEN_PREFS is for the tour). */
export const FIRST_SESSION_PREFS = { firstSessionSeen: true } as const;

/** Tells the deck, for good. Errors are ignored: the browser's own flag stands. */
export function postFirstSessionSeen(): void {
  if (typeof fetch === "undefined") return;
  void fetch("/api/prefs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(FIRST_SESSION_PREFS),
    keepalive: true,
  }).catch(() => {});
}

/** Whether the empty board is a first run. Only when this browser has not seen
 *  a session AND the deck's prefs have answered that none has: until they answer
 *  (or when they cannot be read) the plain hero stands, so nobody who has used
 *  the deck ever sees the first-run one flash. `prefsSeen` is null until the answer. */
export function isFirstRun(localSeen: boolean, prefsSeen: boolean | null): boolean {
  return !localSeen && prefsSeen === false;
}
