// An integration panel (Jira, GitHub, GitLab) in a window of its own, for a
// second monitor: the rules, with no React. The windows themselves are the
// terminal tear-off's: the desktop app's `ccdeckWindows` (desktop-windows.ts,
// desktop/detached-windows.mjs) or a browser pop-up, the channel between the
// windows (window-channel.ts) and the drag-out test (split-drag.ts).
//
// MOVE, NEVER COPY. A panel is in one place: the main window's modal or its
// own window. While it is out, its door on the Panel bar (and I, and Quick
// open) brings that window forward instead of opening the modal. Closing the
// window gives the panel back quietly; Back to ccdeck gives it back and opens
// it in the main window (use-panel-windows.ts).
//
// A session never opens in the panel's window. Start session on a row asks
// the main window over the channel (`ask`), and the main window opens New
// session in its own Workspace, as it does for the modal.
import type { TaskRef } from "./session-task";
import { canDragOut, clientPoint, dragExit, pointerOutsideWindow, watchDragExit, windowPlaceUnknown, type ExitWatch } from "./split-drag";
import { readStored, writeStored } from "./storage";

/** What a panel's header drag carries: a type of its own, so no pane and no
 *  other ccdeck window takes it for a session. Let go outside the window, the
 *  panel leaves for a window of its own there. */
export const PANEL_DRAG = "application/x-ccdeck-panel";

/** A panel window's size when nothing is remembered: a board wants room. */
export const PANEL_WINDOW_SIZE = Object.freeze({ width: 1200, height: 800 });

/** Where a browser remembers each panel window (the desktop app keeps its own). */
export const PANEL_PLACES_KEY = "agent-dag.panelWindows";

/** Where a new window goes, and how big, when the mover knows. */
export interface PanelPlace {
  at?: { x: number; y: number };
  size?: { width: number; height: number };
}

// ── what a panel window asks the main window ─────────────────────────────────

/** Start a session on a task (a Jira row's Start session), or open
 *  Settings › Integrations at one connection (Reconnect). */
export type PanelAsk =
  | { do: "start"; task: TaskRef }
  | { do: "reconnect"; connectionId: string };

const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const optional = (v: unknown, max: number): v is string | undefined => v === undefined || (typeof v === "string" && v.length <= max);

/** An ask as it came off the channel, or null. Every field is checked: the
 *  channel is any page of this origin. */
export function parsePanelAsk(raw: unknown): PanelAsk | null {
  const a = raw as { do?: unknown; task?: unknown; connectionId?: unknown } | null;
  if (!a || typeof a !== "object") return null;
  if (a.do === "reconnect") return text(a.connectionId, 200) ? { do: "reconnect", connectionId: a.connectionId } : null;
  if (a.do !== "start") return null;
  const t = a.task as Partial<Record<keyof TaskRef, unknown>> | null;
  if (!t || typeof t !== "object") return null;
  if (!text(t.connectionId, 200) || !text(t.key, 200) || typeof t.summary !== "string" || t.summary.length > 2000 || !text(t.url, 4000)) return null;
  if (!optional(t.type, 200) || !optional(t.status, 200)) return null;
  const task: TaskRef = { connectionId: t.connectionId, key: t.key, summary: t.summary, url: t.url };
  if (t.type !== undefined) task.type = t.type;
  if (t.status !== undefined) task.status = t.status;
  return { do: "start", task };
}

/** Whether the main window, as it last said of itself, can do `ask` now: it is
 *  there, and for a session it can start one. An ask it cannot do waits. */
export function mainAnswers(main: { here: boolean; canStart: boolean }, ask: PanelAsk): boolean {
  return main.here && (ask.do === "reconnect" || main.canStart);
}

// ── which panels are out ─────────────────────────────────────────────────────

/** The kinds a census or the app's list names, from every id it holds. */
export function kindsOut(ids: Iterable<string>, kindOf: (id: string) => string | null): Set<string> {
  const out = new Set<string>();
  for (const id of ids) { const kind = kindOf(id); if (kind) out.add(kind); }
  return out;
}

// ── dragging a panel's header out ────────────────────────────────────────────

/** Whether a press here starts the header's drag: never on one of its controls. */
export function startsPanelDrag(target: EventTarget | null): boolean {
  const el = target as { closest?: (sel: string) => unknown } | null;
  return !el?.closest?.("button, input, select, textarea, label, a, [role=menu]");
}

/** Whether this page offers the header's drag at all: where a drag out of the
 *  window can be told from one cancelled (Chromium's browsers and the desktop
 *  app), as for a terminal's tab. Elsewhere the menu is the way. */
export const panelDragOffered = (): boolean => canDragOut();

interface PanelDragStart {
  dataTransfer: { setData(type: string, data: string): void; effectAllowed: string; setDragImage?(image: Element, x: number, y: number): void } | null;
}

/** The header's drag begins: its type and the kind, and the same chip a
 *  terminal's tab drags, named for the panel. */
export function beginPanelDrag(e: PanelDragStart, kind: string, name: string, doc: Document | undefined = typeof document === "undefined" ? undefined : document): void {
  const dt = e.dataTransfer;
  if (!dt) return;
  dt.setData(PANEL_DRAG, kind);
  dt.effectAllowed = "move";
  watchDragExit();
  if (!doc || typeof dt.setDragImage !== "function") return;
  try {
    const chip = doc.createElement("div");
    chip.className = "wsp-drag-chip";
    chip.textContent = name;
    doc.body.appendChild(chip);
    dt.setDragImage(chip, 12, 14);
    setTimeout(() => chip.remove(), 0);
  } catch { /* the browser's own image of the header stands */ }
}

/** Where a header drag that ended leaves for a window of its own: the point
 *  it was let go at, outside this window and taken by nothing; else null. The
 *  window's title goes under the pointer, as a terminal's does. Where the
 *  window cannot tell the point (Wayland), a drag that went out across an
 *  edge still leaves, and the window manager places the new window. */
export function panelDropPlace(
  e: { dataTransfer?: { dropEffect?: string } | null; screenX: number; screenY: number; clientX?: number; clientY?: number },
  win: Parameters<typeof pointerOutsideWindow>[1] | undefined = typeof window === "undefined" ? undefined : window,
  exit: ExitWatch = dragExit,
): PanelPlace | null {
  if (!win || e.dataTransfer?.dropEffect !== "none") return null;
  const at = { x: e.screenX, y: e.screenY };
  if (pointerOutsideWindow(at, win)) return { at: { x: at.x - 60, y: at.y - 16 } };
  return windowPlaceUnknown(win) && exit.out(clientPoint(e)) ? {} : null;
}

// ── a browser's memory of each panel window ──────────────────────────────────

export interface RememberedPlace { x: number; y: number; width: number; height: number }

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/** What the store holds for each kind, valid entries only. */
export function parsePanelPlaces(raw: string | null | undefined): Record<string, RememberedPlace> {
  if (!raw) return {};
  let d: unknown;
  try { d = JSON.parse(raw); } catch { return {}; }
  if (!d || typeof d !== "object" || Array.isArray(d)) return {};
  const out: Record<string, RememberedPlace> = {};
  for (const [kind, v] of Object.entries(d as Record<string, unknown>)) {
    const p = v as Partial<RememberedPlace> | null;
    if (!/^[a-z]{2,16}$/.test(kind) || !p || !finite(p.x) || !finite(p.y) || !finite(p.width) || !finite(p.height)) continue;
    if (p.width < 200 || p.height < 150 || p.width > 20_000 || p.height > 20_000) continue;
    out[kind] = { x: Math.round(p.x), y: Math.round(p.y), width: Math.round(p.width), height: Math.round(p.height) };
  }
  return out;
}

export function rememberedPlace(kind: string, read: (key: string) => string | null = readStored): RememberedPlace | null {
  return parsePanelPlaces(read(PANEL_PLACES_KEY))[kind] ?? null;
}

export function rememberPlace(kind: string, place: RememberedPlace, read: (key: string) => string | null = readStored, write: (key: string, value: string) => void = writeStored): void {
  const all = parsePanelPlaces(read(PANEL_PLACES_KEY));
  const next = parsePanelPlaces(JSON.stringify({ ...all, [kind]: place }));
  if (!next[kind]) return;
  write(PANEL_PLACES_KEY, JSON.stringify(next));
}

/** A browser pop-up's features: where it was last time, else beside the
 *  opener at the default size, or at the point a drag was let go. */
export function popupFeatures(place: PanelPlace | undefined, remembered: RememberedPlace | null, opener: { screenX?: number; screenY?: number }): string {
  const size = place?.size ?? (remembered ? { width: remembered.width, height: remembered.height } : PANEL_WINDOW_SIZE);
  const at = place?.at ?? (remembered ? { x: remembered.x, y: remembered.y } : { x: (opener.screenX ?? 0) + 60, y: (opener.screenY ?? 0) + 60 });
  return `popup,width=${Math.round(size.width)},height=${Math.round(size.height)},left=${Math.round(at.x)},top=${Math.round(at.y)}`;
}
