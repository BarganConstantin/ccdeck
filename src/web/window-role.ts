// Which window this page is: the main ccdeck window, or a detached one a
// Workspace pane was moved out to (internal #207).
//
// READ ONCE, FROM THE ADDRESS. A detached window is the same page at
// `/#window=<id>`; the main window has no such hash. The role is fixed when
// the module loads, and never again from the hash: the hash is only the
// window's name, not something a link inside the page may change under it.
//
// THE REGISTRY lists the detached windows the main window knows about, so a
// window that is gone (closed, crashed, never reopened) can be found and its
// terminals given back. Pure functions here, with the browser's store behind
// two small adapters that swallow what a blocked store throws.
import { readStored, removeStored, writeStored } from "./storage";

/** The main window's split key, as it was before windows existed: existing
 *  layouts load unchanged. A detached window keeps its own beside it. */
export const MAIN_SPLIT_KEY = "agent-dag.workspace.split";
/** The detached windows the main window knows. */
export const WINDOWS_KEY = "agent-dag.windows";
/** The most detached windows at once. */
export const MAX_DETACHED = 3;

/** The id of a detached window: `w-` and six to twelve of a-z, 0-9. */
export const WINDOW_ID = /^w-[a-z0-9]{6,12}$/;

/** The id a hash names (`#window=w-abc123`, alone or among other parts), or
 *  null for the main window and for anything that is not an id. */
export function parseWindowId(hash: string | null | undefined): string | null {
  if (!hash) return null;
  const part = hash.replace(/^#/, "").split("&").find(p => p.startsWith("window="));
  const id = part?.slice("window=".length) ?? "";
  return WINDOW_ID.test(id) ? id : null;
}

let role: string | null = parseWindowId(typeof location === "undefined" ? "" : location.hash);

/** This page is a detached window. */
export function isDetachedWindow(): boolean {
  return role !== null;
}

/** This window's name on the channel: "main", or the detached window's id. */
export function windowId(): string {
  return role ?? "main";
}

/** The suite's seam: pretend this page was loaded as `id` (null: the main window). */
export function setWindowIdForTests(id: string | null): void {
  role = id;
}

/** Where a window keeps its split: the main window's key is the old one. */
export function splitKeyFor(id: string | null = role): string {
  return id && id !== "main" ? `${MAIN_SPLIT_KEY}.${id}` : MAIN_SPLIT_KEY;
}

/** The address a detached window opens at. */
export function detachedUrl(id: string, origin: string = typeof location === "undefined" ? "" : location.origin): string {
  return `${origin}/#window=${id}`;
}

/** A new id, never one of `taken`. */
export function newWindowId(taken: Iterable<string> = [], random: () => number = Math.random): string {
  const used = new Set(taken);
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  for (;;) {
    let id = "w-";
    for (let i = 0; i < 8; i++) id += alphabet[Math.floor(random() * alphabet.length) % alphabet.length];
    if (!used.has(id)) return id;
  }
}

// ── the registry ─────────────────────────────────────────────────────────────
export interface WindowEntry { id: string; at: number }
export interface WindowRegistry { v: 1; windows: WindowEntry[] }

export const EMPTY_REGISTRY: WindowRegistry = { v: 1, windows: [] };

/** The registry a stored string holds; anything else is an empty one. Ids that
 *  are not ids, and a second entry of one id, are dropped. */
export function parseRegistry(raw: string | null | undefined): WindowRegistry {
  if (!raw) return EMPTY_REGISTRY;
  let d: unknown;
  try { d = JSON.parse(raw); } catch { return EMPTY_REGISTRY; }
  const list = (d as { v?: unknown; windows?: unknown } | null);
  if (!list || list.v !== 1 || !Array.isArray(list.windows)) return EMPTY_REGISTRY;
  const seen = new Set<string>();
  const windows: WindowEntry[] = [];
  for (const w of list.windows as unknown[]) {
    const e = w as { id?: unknown; at?: unknown } | null;
    if (!e || typeof e.id !== "string" || !WINDOW_ID.test(e.id) || seen.has(e.id)) continue;
    seen.add(e.id);
    windows.push({ id: e.id, at: typeof e.at === "number" && Number.isFinite(e.at) ? e.at : 0 });
  }
  return { v: 1, windows };
}

export function addWindow(reg: WindowRegistry, id: string, at: number): WindowRegistry {
  if (!WINDOW_ID.test(id)) return reg;
  const rest = reg.windows.filter(w => w.id !== id);
  return { v: 1, windows: [...rest, { id, at }] };
}

export function removeWindow(reg: WindowRegistry, id: string): WindowRegistry {
  return reg.windows.some(w => w.id === id) ? { v: 1, windows: reg.windows.filter(w => w.id !== id) } : reg;
}

export function registryIds(reg: WindowRegistry): string[] {
  return reg.windows.map(w => w.id);
}

export function readRegistry(read: (key: string) => string | null = readStored): WindowRegistry {
  return parseRegistry(read(WINDOWS_KEY));
}

export function writeRegistry(reg: WindowRegistry, write: (key: string, value: string) => void = writeStored, remove: (key: string) => void = removeStored): void {
  if (reg.windows.length === 0) remove(WINDOWS_KEY);
  else write(WINDOWS_KEY, JSON.stringify(reg));
}

/** One change to the stored registry, read and written back in the same
 *  turn: two windows changing it a moment apart each see the other's. */
export function updateRegistry(change: (reg: WindowRegistry) => WindowRegistry): WindowRegistry {
  const next = change(readRegistry());
  writeRegistry(next);
  return next;
}
