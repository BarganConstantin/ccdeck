// Terminal tear-off: the pure parts of the windows a Workspace pane can
// be moved into. main.mjs owns the BrowserWindows; what may be asked of it, where
// a window opens and what desktop-state.json remembers of them is decided here,
// so that none of it needs Electron to be tested.
//
// Everything that comes from the page or from the state file is read with
// suspicion: the page is not trusted to have checked, and neither is a file
// somebody may have edited.
//
// AN INTEGRATION PANEL IN A WINDOW OF ITS OWN (src/web/panel-windows.ts) is
// one of these windows too, by the id `p-<kind>`: the same window, the same
// rules for links, the same list kept across a restart, the same Back. It
// shows `/#panel=<kind>` instead of `/#window=<id>`, counts against a cap of
// its own (one per panel), and its place is remembered per panel after it
// closes, so the next one opens where the last one was.
import { clamp, displayOf, rectangle, WINDOW_MIN } from "./window-place.mjs";

/** At most this many detached windows at once, main process included. */
export const DETACHED_CAP = 3;
/** At most this many panel windows at once: one per panel, with room to spare. */
export const PANEL_CAP = 8;

/** A detached window's size when the page asks for none. */
export const DETACHED_SIZE = Object.freeze({ width: 900, height: 600 });

/** Nobody asks for a window larger than this; a number past it is a mistake. */
const SIZE_LIMIT = 20_000;

/** The ids the web side makes (src/web/window-role.ts); "main" is not one. */
const ID = /^w-[a-z0-9]{6,12}$/;

export function isDetachedId(id) {
  return typeof id === "string" && ID.test(id);
}

/** The panels that open in a window of their own: the integration panels the
 *  page knows (src/web/integrations/registry.ts INTEGRATIONS). The suite holds
 *  the two lists equal; any other name is not a window this app opens. */
export const PANEL_KINDS = Object.freeze(["jira", "github", "gitlab"]);

/** A panel window's id (src/web/window-role.ts panelWindowId): `p-` and its kind. */
const PANEL_ID = /^p-([a-z]{2,16})$/;

export function isPanelId(id) {
  const kind = typeof id === "string" ? PANEL_ID.exec(id)?.[1] : undefined;
  return kind !== undefined && PANEL_KINDS.includes(kind);
}

/** Any window the page may open: a detached terminal window or a panel's. */
export function isWindowId(id) {
  return isDetachedId(id) || isPanelId(id);
}

/** The address window `id` shows on the deck at `origin`. */
export function windowUrl(origin, id) {
  return isPanelId(id) ? `${origin}/#panel=${id.slice(2)}` : `${origin}/#window=${id}`;
}

/** The ways a detached window may ask to be closed. */
export function isCloseIntent(intent) {
  return intent === "back" || intent === "close";
}

/** A screen point with finite numbers, or null. */
export function pointOf(value) {
  if (!value || typeof value !== "object") return null;
  const { x, y } = value;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/** A wanted size with finite positive numbers, or null. */
export function sizeOf(value) {
  if (!value || typeof value !== "object") return null;
  const { width, height } = value;
  if (![width, height].every(n => Number.isFinite(n) && n > 0 && n <= SIZE_LIMIT)) return null;
  return { width, height };
}

/** Whether window `id` may be opened now. `open` holds every id that is open
 *  or still to be restored. An id already there is not new: opening it again
 *  only brings it forward, whatever the cap says. */
export function canOpen(id, open) {
  if (!isWindowId(id)) return { ok: false, reason: "id" };
  const ids = Array.isArray(open) ? open : [];
  if (ids.includes(id)) return { ok: true, existing: true };
  // A terminal window and a panel's count against caps of their own.
  const panel = isPanelId(id);
  const same = ids.filter(each => (panel ? isPanelId(each) : isDetachedId(each)));
  if (same.length >= (panel ? PANEL_CAP : DETACHED_CAP)) return { ok: false, reason: "cap" };
  return { ok: true, existing: false };
}

/** The work area whose rectangle holds `point`, else the one nearest to it. */
function areaAt(point, areas) {
  let best = null;
  let nearest = Infinity;
  for (const area of areas) {
    const dx = Math.max(area.x - point.x, 0, point.x - (area.x + area.width));
    const dy = Math.max(area.y - point.y, 0, point.y - (area.y + area.height));
    const distance = dx * dx + dy * dy;
    if (distance < nearest) { nearest = distance; best = area; }
  }
  return best;
}

function areasOf(workAreas) {
  return (Array.isArray(workAreas) ? workAreas : []).map(rectangle).filter(Boolean);
}

/** A window of `size` whose top-left is as near `want` as `area` allows, never
 *  larger than the area and never below the deck's own minimum. */
function fit(want, size, area) {
  const width = Math.round(Math.min(Math.max(size.width, Math.min(WINDOW_MIN.width, area.width)), area.width));
  const height = Math.round(Math.min(Math.max(size.height, Math.min(WINDOW_MIN.height, area.height)), area.height));
  return {
    x: Math.round(clamp(want.x, area.x, area.x + area.width - width)),
    y: Math.round(clamp(want.y, area.y, area.y + area.height - height)),
    width,
    height,
  };
}

/** The place an area gives a window of `size` when nothing better is known: its middle. */
function centred(size, area) {
  const width = Math.min(Math.max(size.width, Math.min(WINDOW_MIN.width, area.width)), area.width);
  const height = Math.min(Math.max(size.height, Math.min(WINDOW_MIN.height, area.height)), area.height);
  return fit({ x: area.x + (area.width - width) / 2, y: area.y + (area.height - height) / 2 }, { width, height }, area);
}

/**
 * Where a window the person just made opens: its top-left near `at` (the
 * cursor when the page named no point), inside the work area of the display
 * that point is on, so a drop on the second monitor opens there.
 * @param {unknown} at A screen point in DIP, or anything else for none.
 * @param {unknown} size The wanted size, or anything else for the default.
 * @param {Array<{ x: number, y: number, width: number, height: number }>} workAreas
 * @param {{ x: number, y: number } | null} cursor Where the cursor is now.
 * @param {{ x: number, y: number, width: number, height: number } | null} primary
 * @returns {{ x?: number, y?: number, width: number, height: number }} Without
 *   x and y when there is no display to place it on: Electron then centres it.
 */
export function placeNew(at, size, workAreas, cursor, primary) {
  const wanted = sizeOf(size) ?? { ...DETACHED_SIZE };
  const areas = areasOf(workAreas);
  const point = pointOf(at) ?? pointOf(cursor);
  const prime = rectangle(primary) ?? areas[0] ?? null;
  const area = point && areas.length ? areaAt(point, areas) : prime;
  if (!area) return { ...wanted };
  return point && areas.length ? fit(point, wanted, area) : centred(wanted, area);
}

/**
 * Where a remembered window opens again: where it was when its display is
 * still connected, otherwise the middle of the primary display's work area.
 * @param {unknown} saved What desktop-state.json holds for the window.
 * @returns {{ x?: number, y?: number, width: number, height: number }}
 */
export function placeRestored(saved, workAreas, primary) {
  const bounds = rectangle(saved);
  const areas = areasOf(workAreas);
  const area = displayOf(bounds, areas);
  if (bounds && area) return fit(bounds, bounds, area);
  const prime = rectangle(primary) ?? areas[0] ?? null;
  const size = bounds ? { width: bounds.width, height: bounds.height } : { ...DETACHED_SIZE };
  return prime ? centred(size, prime) : { ...size };
}

/** One entry of the remembered list, or null when it is not one. */
function entryOf(value) {
  if (!value || typeof value !== "object" || !isWindowId(value.id)) return null;
  return { id: value.id, bounds: rectangle(value.bounds), maximized: value.maximized === true };
}

/** The remembered list out of whatever desktop-state.json holds: valid, one
 *  entry per id, no more than each kind's cap. */
export function readDetached(raw) {
  const out = [];
  let terminals = 0;
  let panels = 0;
  for (const value of Array.isArray(raw) ? raw : []) {
    const entry = entryOf(value);
    if (!entry || out.some(each => each.id === entry.id)) continue;
    if (isPanelId(entry.id) ? panels++ >= PANEL_CAP : terminals++ >= DETACHED_CAP) continue;
    out.push(entry);
  }
  return out;
}

/** `list` with `entry` in it: replaced where its id is there, added otherwise. */
export function addDetached(list, entry) {
  const next = entryOf(entry);
  const rest = readDetached(list);
  if (!next) return rest;
  const at = rest.findIndex(each => each.id === next.id);
  if (at >= 0) { rest[at] = next; return rest; }
  return readDetached([...rest, next]);
}

/** `list` without window `id`. */
export function removeDetached(list, id) {
  return readDetached(list).filter(each => each.id !== id);
}

/** `list` with `patch` (bounds and/or maximized) applied to window `id`; a
 *  window that is not in the list is not added by a move it made while closing. */
export function updateDetached(list, id, patch) {
  return readDetached(list).map(each => {
    if (each.id !== id) return each;
    const bounds = patch && "bounds" in patch ? rectangle(patch.bounds) ?? each.bounds : each.bounds;
    const maximized = patch && "maximized" in patch ? patch.maximized === true : each.maximized;
    return { id, bounds, maximized };
  });
}

// ── a panel window's place, remembered after it closes ──────────────────────

/** desktop-state.json's `panelPlaces`, valid entries only: per panel window
 *  id, where it was and whether it was maximized when it last moved. */
export function readPanelPlaces(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, value] of Object.entries(raw)) {
    if (!isPanelId(id) || !value || typeof value !== "object") continue;
    const bounds = rectangle(value.bounds);
    if (bounds) out[id] = { bounds, maximized: value.maximized === true };
    if (Object.keys(out).length >= PANEL_CAP * 2) break;
  }
  return out;
}

/** `places` with panel window `id` at `place`; anything that is not a panel
 *  window or a place leaves it as it was. */
export function keepPanelPlace(places, id, place) {
  const out = readPanelPlaces(places);
  const bounds = rectangle(place?.bounds);
  if (!isPanelId(id) || !bounds) return out;
  return readPanelPlaces({ ...out, [id]: { bounds, maximized: place.maximized === true } });
}

/**
 * Where a panel window opens. Let go at a point (a header dragged out of the
 * main window), it opens there, at the size it had last time; from the menu,
 * where it was last time, while that display is still there. A panel never
 * shown opens as a new detached window does.
 */
export function placePanel(at, size, remembered, workAreas, cursor, primary) {
  const last = remembered && rectangle(remembered.bounds);
  if (pointOf(at)) return placeNew(at, last ? { width: last.width, height: last.height } : size, workAreas, cursor, primary);
  if (last) return placeRestored(last, workAreas, primary);
  return placeNew(undefined, size, workAreas, cursor, primary);
}
