// What is being dragged into the Workspace's panes (internal #102): a session
// from the list, or a pane by its header.
//
// THE PAGE'S OWN DRAG. A drop target is told only the drag's types until the
// drop, never its data, and the panes need to know more while the pointer is
// still moving: which session it is, to say "Already open here" over the pane
// that has it. Both ends are on this page, so the drag is held here from its
// start to its end, and the data transfer carries a type of our own and the
// id, never text/plain: a terminal's textarea takes plain text dropped on it,
// and a session row dropped there would have typed its id into the session.
// A drop from anywhere else (a file from the desktop, which the pane takes as
// an attachment) carries none of these types and is left alone.
//
// No React and no stage code: the list, in the first-load chunk, starts a
// drag; the panes, in the stage's lazy chunk, read it.

import type { SavedSession } from "./session-history";
import { inDesktopApp } from "./in-app";
import { windowId } from "./window-role";
import { isRemoteRowId } from "./device-groups";

export const SESSION_DRAG = "application/x-ccdeck-session";
export const PANE_DRAG = "application/x-ccdeck-pane";
/** BETWEEN WINDOWS. The page's own drag state is one window's;
 *  another window's panes see only the types until the drop. This type carries
 *  what the drop needs, and its presence is what tells a pane that a drag from
 *  another ccdeck window is over it. */
export const MOVE_DRAG = "application/x-ccdeck-move";

export type Dragged =
  | { kind: "session"; id: string; name: string; fromTab?: boolean; history?: SavedSession }
  // A plain terminal: `id` is its held id (workspace-split heldId). Its tab
  // (`fromTab`) moves among this window's panes as a session's tab does, or
  // leaves for another window; its row in the list, as a session's row does,
  // opens it where it is dropped and never leaves for a window of its own.
  | { kind: "shell"; id: string; name: string; fromTab?: boolean }
  // `sessions`: the pane's tabs, for another window to open (the move payload).
  | { kind: "pane"; id: string; name: string; sessions?: readonly string[] };

/** What a drop in another window reads: who it came from and what it carries. */
export interface MovePayload { v: 1; from: string; sessions: string[]; pane: boolean }

export function parseMovePayload(raw: string | null | undefined): MovePayload | null {
  if (!raw) return null;
  let d: unknown;
  try { d = JSON.parse(raw); } catch { return null; }
  const o = d as Partial<MovePayload> | null;
  if (!o || o.v !== 1 || typeof o.from !== "string" || !Array.isArray(o.sessions) || typeof o.pane !== "boolean") return null;
  if (!o.sessions.every(s => typeof s === "string" && s.length > 0 && s.length <= (s.startsWith("sh:") ? 1200 : 200))) return null;
  return { v: 1, from: o.from, sessions: [...new Set(o.sessions as string[])].slice(0, 8), pane: o.pane };
}

/** Whether a drag event carries another window's move. */
export function isMoveDrag(types: ReadonlyArray<string> | DOMStringList | null | undefined): boolean {
  return !!types && Array.from(types as ArrayLike<string>).includes(MOVE_DRAG);
}

/** What stands in for a drag from another window while it is over a pane: its
 *  data is not readable before the drop, so it is a session that no pane has,
 *  named by `name`. Null when the drag is this page's own, or not a move. */
export const FOREIGN_DRAG_ID = "\u0000foreign";
export function foreignDrag(types: ReadonlyArray<string> | DOMStringList | null | undefined, name: string): Dragged | null {
  return current === null && isMoveDrag(types) ? { kind: "session", id: FOREIGN_DRAG_ID, name } : null;
}

/** Whether the pointer is outside the window: a drag's `dragend` reports the
 *  screen point it ended at, and (0, 0) is what a browser reports when it does
 *  not know, which is no answer. */
export function pointerOutsideWindow(
  at: { x: number; y: number },
  win: { screenX: number; screenY: number; outerWidth: number; outerHeight: number },
): boolean {
  if (at.x === 0 && at.y === 0) return false;
  return at.x < win.screenX || at.y < win.screenY || at.x > win.screenX + win.outerWidth || at.y > win.screenY + win.outerHeight;
}

/** Whether the window does not know where it is on the screen. Wayland gives
 *  a page no window position: screenX and screenY read 0 there (as they do for
 *  a window that really sits at the top-left corner, which is harmless). */
export function windowPlaceUnknown(win: { screenX: number; screenY: number }): boolean {
  return win.screenX === 0 && win.screenY === 0;
}

/** How near an edge of the page a drag must last be seen for its leaving to
 *  count as going out of the window, in CSS pixels. */
export const EXIT_EDGE_PX = 96;
/** How long after a drag left the page its end must come to count as let go
 *  outside. A drag cancelled in the window (Escape, or a drop nothing took)
 *  leaves its target and ends in the same moment. */
export const EXIT_SETTLE_MS = 50;

export interface ExitWatch {
  /** The drag is over the page (dragenter, dragover), at this client point. */
  over(x: number, y: number): void;
  /** A dragleave; `next` is its relatedTarget, null when the page is left. */
  leave(next: EventTarget | null): void;
  /** Whether the drag went out across an edge and stayed out. `end` is the
   *  dragend's client point: one outside the page is a real point (X11,
   *  Windows: let go over the browser's own bar), and the point decides. */
  out(end?: { x: number; y: number }): boolean;
  reset(): void;
}

/** Watches a drag's way out of the page, for a window that cannot tell from a
 *  dragend's point (windowPlaceUnknown). On Wayland a dragend carries the last
 *  point seen inside the window, so a tab let go on another monitor looks like
 *  one let go where it left. What does tell: the drag left the page across one
 *  of its edges, did not come back, and ended a moment later. */
export function createExitWatch(
  view: () => { width: number; height: number },
  now: () => number,
): ExitWatch {
  let seen: { x: number; y: number } | null = null;
  let leftAt: number | null = null;
  return {
    over(x, y) { seen = { x, y }; leftAt = null; },
    leave(next) {
      if (next !== null || seen === null) return;
      const { width, height } = view();
      const m = EXIT_EDGE_PX;
      if (seen.x < m || seen.y < m || seen.x > width - m || seen.y > height - m) leftAt = now();
    },
    out(end) {
      if (leftAt === null || now() - leftAt < EXIT_SETTLE_MS) return false;
      if (!end) return true;
      const { width, height } = view();
      return end.x >= 0 && end.y >= 0 && end.x <= width && end.y <= height;
    },
    reset() { seen = null; leftAt = null; },
  };
}

/** This window's watch, fed by the listeners watchDragExit puts on it. */
export const dragExit: ExitWatch = createExitWatch(
  () => (typeof window === "undefined" ? { width: 0, height: 0 } : { width: window.innerWidth, height: window.innerHeight }),
  () => (typeof performance === "undefined" ? Date.now() : performance.now()),
);

let watchingExit = false;

/** A drag of ours starts (a tab, a pane, a panel's header): the watch starts
 *  afresh, and hears the window from the first one on. */
export function watchDragExit(): void {
  dragExit.reset();
  if (watchingExit || typeof window === "undefined") return;
  watchingExit = true;
  const over = (e: DragEvent) => dragExit.over(e.clientX, e.clientY);
  window.addEventListener("dragenter", over, true);
  window.addEventListener("dragover", over, true);
  window.addEventListener("dragleave", e => dragExit.leave(e.relatedTarget), true);
}

/** Where a drag out of the window can be told from one cancelled: Chromium's
 *  browsers and the desktop app report the screen point; Firefox and Safari do
 *  not reliably, and there the menu and the shortcut are the way. */
export function canDragOut(
  nav: { userAgentData?: { brands?: ReadonlyArray<{ brand: string }> }; userAgent?: string } | undefined = typeof navigator === "undefined" ? undefined : navigator,
): boolean {
  if (!nav) return false;
  if (inDesktopApp(nav.userAgent ?? "")) return true;
  return nav.userAgentData?.brands?.some(b => b.brand === "Chromium") === true;
}

/** `at` is the screen point it was let go at; none where the window cannot
 *  tell (Wayland), and the window manager places the new window. */
type DragOut = (dragged: Dragged, at?: { x: number; y: number }) => void;
let dragOut: DragOut | null = null;

/** Hears a drag of a tab or a pane let go outside the window (App sets it). */
export function onDragOut(fn: DragOut): () => void {
  dragOut = fn;
  return () => { if (dragOut === fn) dragOut = null; };
}

/** The drag ended: ours is over, and one of a tab or a pane that nothing took
 *  and that ended outside this window leaves for a window of its own. */
export function finishDrag(
  e: { dataTransfer?: { dropEffect?: string } | null; screenX: number; screenY: number; clientX?: number; clientY?: number },
  win: Parameters<typeof pointerOutsideWindow>[1] | undefined = typeof window === "undefined" ? undefined : window,
  exit: ExitWatch = dragExit,
): void {
  const was = current;
  endDrag();
  if (!was || !dragOut || !win) return;
  if (e.dataTransfer?.dropEffect !== "none") return;
  if ((was.kind === "session" || was.kind === "shell") && !was.fromTab) return;
  const at = { x: e.screenX, y: e.screenY };
  if (pointerOutsideWindow(at, win)) dragOut(was, at);
  else if (windowPlaceUnknown(win) && exit.out(clientPoint(e))) dragOut(was);
}

/** A dragend's client point, where the event carries one. */
export function clientPoint(e: { clientX?: number; clientY?: number }): { x: number; y: number } | undefined {
  return typeof e.clientX === "number" && typeof e.clientY === "number" ? { x: e.clientX, y: e.clientY } : undefined;
}

let current: Dragged | null = null;
let listening = false;

const watchers = new Set<() => void>();
const tell = () => watchers.forEach(fn => fn());

/** Hears when a drag of ours starts or ends (the panes light up for it). */
export function subscribeDrag(fn: () => void): () => void {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}

/** The drag on its way, or null. */
export function currentDrag(): Dragged | null {
  return current;
}

/** Whether a drag event carries one of ours. */
export function isOurDrag(types: ReadonlyArray<string> | DOMStringList | null | undefined): boolean {
  if (!types) return false;
  const list = Array.from(types as ArrayLike<string>);
  return list.includes(SESSION_DRAG) || list.includes(PANE_DRAG) || list.includes(MOVE_DRAG);
}

/** The drag ended, dropped or not. */
export function endDrag(): void {
  if (current === null) return;
  current = null;
  tell();
}

interface DragStartLike {
  dataTransfer: {
    setData(type: string, data: string): void;
    effectAllowed: string;
    setDragImage?(image: Element, x: number, y: number): void;
  } | null;
}

/**
 * Starts one of ours. The image under the pointer is a chip with the name
 * (Figma "Dragging a session onto a pane"), drawn off screen for the
 * browser to copy and taken away a frame later.
 */
export function beginDrag(e: DragStartLike, dragged: Dragged, doc: Document | undefined = typeof document === "undefined" ? undefined : document): void {
  const dt = e.dataTransfer;
  if (!dt) return;
  current = dragged;
  watchDragExit();
  tell();
  dt.setData(dragged.kind === "pane" ? PANE_DRAG : SESSION_DRAG, dragged.id);
  const sessions = dragged.kind === "pane" ? [...(dragged.sessions ?? [])] : [dragged.id];
  // A session of another machine is attached through this window's own device
  // link and its remembered facts (remote-panes.ts): another window cannot open
  // it, so it carries no move type, and a window it passes over takes no drop.
  if (!sessions.some(isRemoteRowId)) {
    dt.setData(MOVE_DRAG, JSON.stringify({ v: 1, from: windowId(), sessions, pane: dragged.kind === "pane" } satisfies MovePayload));
  }
  dt.effectAllowed = "move";
  if (doc && typeof dt.setDragImage === "function") {
    try {
      const chip = doc.createElement("div");
      chip.className = "wsp-drag-chip";
      chip.textContent = dragged.name;
      doc.body.appendChild(chip);
      dt.setDragImage(chip, 12, 14);
      setTimeout(() => chip.remove(), 0);
    } catch {
      // The browser's own image of the row stands.
    }
  }
  // A source that leaves the page mid-drag (a row the list takes away) never
  // hears its dragend: the window does.
  if (!listening && typeof window !== "undefined") {
    listening = true;
    window.addEventListener("dragend", e => finishDrag(e), true);
    window.addEventListener("drop", () => setTimeout(endDrag, 0), true);
  }
}
