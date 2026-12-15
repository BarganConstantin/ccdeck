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
