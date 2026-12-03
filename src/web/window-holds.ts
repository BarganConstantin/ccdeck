// Which detached window holds which session (internal #207), as the main
// window's list and every way into a session read it.
//
// DERIVED FROM WHAT THE WINDOWS KEEP. A detached window saves its split under
// its own key on every change, so the sessions it holds are written down where
// every window can read them; this is that reading, held in one place with a
// way to hear when it changes. A session of the list that is held there wears
// a quiet mark, and opening it brings that window forward instead of putting
// it in the main Workspace as well: a session is on screen in one window.
import { useSyncExternalStore } from "react";
import { desktopWindows } from "./desktop-windows";
import { windowBus } from "./window-channel";

let holds: ReadonlyMap<string, string> = new Map();
const watchers = new Set<() => void>();

/** The session → window map for `ids`, a window's sessions read by `sessionsOf`
 *  (the first window in `ids` to hold one keeps it, as one tab cannot be in two). */
export function computeHolds(ids: readonly string[], sessionsOf: (id: string) => readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of ids) for (const s of sessionsOf(id)) if (!out.has(s)) out.set(s, id);
  return out;
}

/** Replace what is held, telling the watchers only when it changed. */
export function setHolds(next: ReadonlyMap<string, string>): void {
  const same = next.size === holds.size && [...next].every(([s, w]) => holds.get(s) === w);
  if (same) return;
  holds = next;
  watchers.forEach(fn => fn());
}

/** These sessions are not held elsewhere any more: a drop of them here takes
 *  them, and the window they left lets them go when this one claims them. */
export function releaseHolds(ids: readonly string[]): void {
  if (!ids.some(id => holds.has(id))) return;
  setHolds(new Map([...holds].filter(([s]) => !ids.includes(s))));
}

/** The window that holds `sessionId`, or null. */
export function windowHolding(sessionId: string): string | null {
  return holds.get(sessionId) ?? null;
}

function subscribe(fn: () => void): () => void {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}

/** For a row: the window that holds the session, or null. */
export function useWindowHolding(sessionId: string): string | null {
  const read = () => holds.get(sessionId) ?? null;
  return useSyncExternalStore(subscribe, read, read);
}

// ── bringing a window forward ────────────────────────────────────────────────
const handles = new Map<string, { closed: boolean; focus(): void }>();

/** A window this page opened, kept to bring it forward by name later. */
export function rememberWindow(id: string, win: { closed: boolean; focus(): void } | null): void {
  if (win) handles.set(id, win);
}

export function forgetWindow(id: string): void {
  handles.delete(id);
}

/** Bring window `id` forward: the desktop app's own call, else the handle this
 *  page kept, else a message the window answers with its own focus(). A browser
 *  may refuse to raise a window from another; the message is the best it gets. */
export function focusWindow(id: string): void {
  const desktop = desktopWindows();
  if (desktop) { void desktop.focus(id).catch(() => {}); return; }
  const handle = handles.get(id);
  if (handle && !handle.closed) {
    try { handle.focus(); } catch { /* refused */ }
  }
  windowBus().post({ kind: "focus", to: id });
}

/** The suite's seam: forget everything held. */
export function resetHoldsForTests(): void {
  holds = new Map();
  handles.clear();
  watchers.clear();
}
