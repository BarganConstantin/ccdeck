// Which window this page is: the main ccdeck window, or a detached one a
// Workspace pane was moved out to.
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

// ── a panel in a window of its own ───────────────────────────────────────────
// An integration panel (Jira, GitHub, GitLab) moved out of the main window is
// the same page at `/#panel=<kind>`, read once like `#window=`. It shows that
// panel alone (components/PanelWindow.tsx), never the deck: it is not a
// detached window, which is a Workspace, so isDetachedWindow() stays false.
// On the channel and in the desktop app its id is `p-<kind>`.

/** A panel's kind as an address names it: two to sixteen of a-z. */
export const PANEL_KIND = /^[a-z]{2,16}$/;
/** A panel window's id on the channel and in the desktop app. */
export const PANEL_WINDOW_ID = /^p-[a-z]{2,16}$/;

/** The kind a hash names (`#panel=jira`), or null. A hash that names a
 *  detached window as well is that window, not a panel. */
export function parsePanelKind(hash: string | null | undefined): string | null {
  if (!hash || parseWindowId(hash)) return null;
  const part = hash.replace(/^#/, "").split("&").find(p => p.startsWith("panel="));
  const kind = part?.slice("panel=".length) ?? "";
  return PANEL_KIND.test(kind) ? kind : null;
}

export function panelWindowId(kind: string): string {
  return `p-${kind}`;
}

/** The kind of a panel window's id, or null for any other id. */
export function panelKindOf(id: string | null | undefined): string | null {
  return typeof id === "string" && PANEL_WINDOW_ID.test(id) ? id.slice(2) : null;
}

// WHICH MAIN TAB OPENED IT. In a browser every tab at `/` is a main window,
// and they all hear the channel. A pop-up carries the token of the tab that
// opened it (`#panel=jira&tab=<token>`), every message says the token of its
// page, and a panel window and a main tab heed each other only when the two
// agree: one tab counts the panel out, hears its asks and its Back. The
// token is the tab's for as long as the tab lives (sessionStorage), so a
// reload of either page keeps the pair. The desktop app has one main window,
// and its panel windows, which it opens and restores itself, carry none.

/** A tab's token: eight to sixteen of a-z, 0-9. */
export const TAB_TOKEN = /^[a-z0-9]{8,16}$/;

/** The opener's token a panel window's hash carries, or null. */
export function parsePanelTab(hash: string | null | undefined): string | null {
  if (!parsePanelKind(hash)) return null;
  const part = hash!.replace(/^#/, "").split("&").find(p => p.startsWith("tab="));
  const tab = part?.slice("tab=".length) ?? "";
  return TAB_TOKEN.test(tab) ? tab : null;
}

/** Whether a panel window and a main window belong together: the same token,
 *  or, in the desktop app, a panel window with none (the app's own). */
export function samePair(panelTab: string | null | undefined, mainTabToken: string | null | undefined, desktop: boolean): boolean {
  return panelTab ? panelTab === mainTabToken : desktop;
}

/** The address a panel's own window opens at, with its opener's token. */
export function panelUrl(kind: string, origin: string = typeof location === "undefined" ? "" : location.origin, tab: string | null = null): string {
  return `${origin}/#panel=${kind}${tab ? `&tab=${tab}` : ""}`;
}

let role: string | null = parseWindowId(typeof location === "undefined" ? "" : location.hash);
let panel: string | null = parsePanelKind(typeof location === "undefined" ? "" : location.hash);
let panelTab: string | null = parsePanelTab(typeof location === "undefined" ? "" : location.hash);
let mainToken: string | null = null;

/** Where a main tab keeps its token: per tab, kept over a reload. */
export const MAIN_TAB_KEY = "agent-dag.mainTab";

interface TabStore { getItem(key: string): string | null; setItem(key: string, value: string): void }

function sessionStore(): TabStore | null {
  try { return typeof window === "undefined" ? null : window.sessionStorage; } catch { return null; }
}

/** This main tab's token, made once and kept for the tab's life. A blocked
 *  store keeps it for this page's life only. */
export function mainTab(store: TabStore | null = sessionStore(), random: () => number = Math.random): string {
  if (mainToken) return mainToken;
  let saved: string | null = null;
  try { saved = store?.getItem(MAIN_TAB_KEY) ?? null; } catch { saved = null; }
  if (saved && TAB_TOKEN.test(saved)) mainToken = saved;
  else {
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    let token = "";
    for (let i = 0; i < 10; i++) token += alphabet[Math.floor(random() * alphabet.length) % alphabet.length];
    mainToken = token;
    try { store?.setItem(MAIN_TAB_KEY, token); } catch { /* this page's life only */ }
  }
  return mainToken;
}

/** The token this page says on the channel: a panel window's opener's, a
 *  main window's own; a detached terminal window says none. */
export function windowTab(): string | null {
  if (role) return null;
  return panel ? panelTab : mainTab();
}

/** The opener's token this panel window was opened with, or null. */
export function panelOpener(): string | null {
  return role === null && panel ? panelTab : null;
}

/** This page is a detached window. */
export function isDetachedWindow(): boolean {
  return role !== null;
}

/** The panel this page shows alone, or null when it is not a panel window. */
export function panelWindowKind(): string | null {
  return role === null ? panel : null;
}

/** This window's name on the channel: "main", the detached window's id, or a
 *  panel window's `p-<kind>`. */
export function windowId(): string {
  if (role) return role;
  return panel ? panelWindowId(panel) : "main";
}

/** The suite's seam: pretend this page was loaded as `id` (null: the main window). */
export function setWindowIdForTests(id: string | null): void {
  role = id;
}

/** The suite's seam: pretend this page was loaded at `#panel=<kind>&tab=<tab>` (null: not). */
export function setPanelKindForTests(kind: string | null, tab: string | null = null): void {
  panel = kind;
  panelTab = kind ? tab : null;
}

/** The suite's seam: forget this main tab's token. */
export function resetMainTabForTests(): void {
  mainToken = null;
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
