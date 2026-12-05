// THE READER ASKED FOR THIS SESSION, just now: a click on its row in Sessions,
// Quick open, a card, Open from an alert or the desktop app, a tile, a drag
// onto a pane, a move to a window of its own. If I opened it, I want to work
// in it: a pane that lands on such a session already ended reopens it by
// itself, exactly as its Reopen here would (use-terminal-session.ts takes the
// ask; the reopen is that same press, folder check and all).
//
// AN ASK IS A MOMENT, NOT A STATE. It is kept for REOPEN_ASK_MS and taken once,
// by the pane that shows the session, whatever it finds: a live session
// spends it on nothing, so an ending later is never reopened by an ask that
// was made for another reason. Nothing that shows a session without being
// asked makes one: a pane brought back by a reload or a deck restart, a tab
// another pane holds, j and k walking the list, the asks run. Those wait for
// the reader's first key or message (use-terminal-session.ts, foundEnded).
//
// IN THIS PAGE ONLY, but for a move to a new window: the window that moves a
// pane out leaves the ask beside the layout it writes for the new one, and
// the new window takes it as it starts (takeWindowAsks), with the longer
// REOPEN_WINDOW_ASK_MS a window needs to come up.
import { readStored, removeStored, writeStored } from "./storage";
import { splitKeyFor } from "./window-role";

/** How long an ask made in this page is kept for the pane that shows it. */
export const REOPEN_ASK_MS = 15_000;
/** How long an ask carried to a new window is kept, from when it was made. */
export const REOPEN_WINDOW_ASK_MS = 60_000;

const asks = new Map<string, number>();
const listeners = new Set<(sessionId: string) => void>();

/** The reader asked for `sessionId` now: the pane that shows it reopens it if
 *  it finds it ended. Said at once to every pane already showing a session
 *  (onReopenAsk), so a pane that is on it already can answer too. */
export function askReopen(sessionId: string, now: number = Date.now(), ttl: number = REOPEN_ASK_MS): void {
  if (!sessionId) return;
  asks.set(sessionId, now + ttl);
  for (const listener of [...listeners]) listener(sessionId);
}

/** Whether the reader asked for `sessionId` within its time; the ask is gone
 *  after this either way. */
export function takeReopen(sessionId: string, now: number = Date.now()): boolean {
  const until = asks.get(sessionId);
  if (until === undefined) return false;
  asks.delete(sessionId);
  return until >= now;
}

/** Hears every ask as it is made. Returns the way to stop hearing. */
export function onReopenAsk(listener: (sessionId: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Every ask and every listener forgotten (the suite's): a case that fails
 *  before its pane is let go leaves nothing to take the next case's asks. */
export function forgetReopenAsks(): void {
  asks.clear();
  listeners.clear();
}

/** Where a new window finds the asks made for it: beside its layout, under
 *  the layout's own key, which a detached window may write (detached-writes.ts)
 *  and the orphan sweep does not take for a window's (window-dock.ts). */
export const windowAsksKey = (windowId: string): string => `${splitKeyFor(windowId)}.reopen`;

/** The window `windowId`, about to open, shows these sessions because the
 *  reader moved them there: it takes the asks as it starts. */
export function askReopenInWindow(windowId: string, sessionIds: readonly string[], now: number = Date.now()): void {
  const ids = sessionIds.filter(Boolean);
  if (!ids.length) return;
  writeStored(windowAsksKey(windowId), JSON.stringify({ at: now, ids }));
}

/** This window's asks, made by the window that moved its panes here: each
 *  one asked again here, for what is left of its time, and the record gone. */
export function takeWindowAsks(windowId: string, now: number = Date.now()): string[] {
  const key = windowAsksKey(windowId);
  const raw = readStored(key);
  if (raw === null) return [];
  removeStored(key);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  const at = (parsed as { at?: unknown })?.at;
  const ids = (parsed as { ids?: unknown })?.ids;
  if (typeof at !== "number" || !Array.isArray(ids)) return [];
  const left = at + REOPEN_WINDOW_ASK_MS - now;
  if (left <= 0) return [];
  const taken = ids.filter((id): id is string => typeof id === "string" && id.length > 0);
  for (const id of taken) askReopen(id, now, left);
  return taken;
}

/** Forgets the asks left for a window that never came up. */
export function dropWindowAsks(windowId: string): void {
  removeStored(windowAsksKey(windowId));
}
