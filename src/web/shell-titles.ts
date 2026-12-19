// The names a reader gives plain terminals (the Sessions row's Rename).
//
// The deck keeps them (shell-names.mjs), by the terminal's launch key, so a
// second window or browser on this computer names the terminal the same way.
// This is the page's copy of that list, and the one place every name of a
// terminal asks: the Sessions row (shell-list-rows.ts), the tab and the pane
// header (stage-board.ts), quick open and a detached window's title.
//
// A terminal with no name here is named for what it is and where, as before:
// its folder, or "SSH · device". The copy is read from the deck when a page
// first draws a terminal name and again whenever the window is focused; a name
// saved here is in it at once, and told to this browser's other windows.
import { useEffect, useSyncExternalStore } from "react";
import { onPageReturn, RETURN_ORDER } from "./page-return";

const ROUTE = "/api/terminal/shell-names";
const WRITE = "/api/terminal/shell-name";
const CHANNEL = "ccdeck-shell-titles";

let titles: Readonly<Record<string, string>> = {};
let version = 0;
const listeners = new Set<() => void>();

function replace(next: Readonly<Record<string, string>>) {
  const same = Object.keys(next).length === Object.keys(titles).length && Object.entries(next).every(([k, v]) => titles[k] === v);
  if (same) return;
  titles = next;
  version++;
  for (const l of listeners) l();
}

function put(key: string, name: string | null) {
  const { [key]: _gone, ...rest } = titles;
  replace(name ? { ...rest, [key]: name } : rest);
}

/** The name given to the terminal launched with `key`, or null for none. */
export const terminalTitle = (key: string): string | null => titles[key] ?? null;

let channel: BroadcastChannel | null | undefined;
function bus(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
    channel?.addEventListener("message", e => {
      const m = e.data as { key?: unknown; name?: unknown } | null;
      if (m && typeof m.key === "string" && (m.name === null || typeof m.name === "string")) put(m.key, m.name);
    });
  } catch { channel = null; }
  return channel;
}

/** Read the deck's names. Where the deck does not answer (a page on another
 *  computer, the terminal off), the names stay as they were. */
export function loadTerminalTitles(send: typeof fetch = fetch): Promise<void> {
  // The page's own read joins one already on its way instead of asking twice.
  if (send !== fetch) return readTitles(send);
  inFlight ??= readTitles(send).finally(() => { inFlight = null; });
  return inFlight;
}

let inFlight: Promise<void> | null = null;

async function readTitles(send: typeof fetch): Promise<void> {
  try {
    const res = await send(ROUTE, { cache: "no-store" });
    if (!res.ok) return;
    const body = await res.json() as { ok?: unknown; names?: unknown } | null;
    if (!body || body.ok !== true || !body.names || typeof body.names !== "object") return;
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries(body.names)) if (typeof v === "string" && v) next[k] = v;
    replace(next);
  } catch { /* nothing read: the names stay */ }
}

export type TitleSave = { ok: true; name: string | null } | { ok: false };

/** Ask the deck to keep `name` for the terminal (null drops it). Never throws:
 *  a failure is `{ ok: false }`, and nothing here changes. */
export async function saveTerminalTitle(key: string, name: string | null, send: typeof fetch = fetch): Promise<TitleSave> {
  try {
    const res = await send(WRITE, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, name }),
    });
    const body = await res.json().catch(() => null) as { ok?: unknown; name?: unknown } | null;
    if (!res.ok || !body || body.ok !== true) return { ok: false };
    const kept = typeof body.name === "string" && body.name ? body.name : null;
    put(key, kept);
    bus()?.postMessage({ key, name: kept });
    return { ok: true, name: kept };
  } catch {
    return { ok: false };
  }
}

let readOnce = false;
/** How many parts of the page use the names now: the window's return is
 *  watched once for all of them. */
let users = 0;
let unreturn: (() => void) | null = null;
/** Re-render when a terminal's name changes, and keep the copy read: once when
 *  first used, and each time the window is focused. Returns the revision. */
export function useTerminalTitles(): number {
  useEffect(() => {
    // No page to listen to (a render without a window): nothing to keep read.
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    bus();
    if (!readOnce) { readOnce = true; void loadTerminalTitles(); }
    if (users++ === 0) {
      const wake = () => { if (document.visibilityState !== "hidden") void loadTerminalTitles(); };
      unreturn = onPageReturn(wake, { order: RETURN_ORDER.titles });
    }
    return () => {
      if (--users > 0) return;
      users = 0;
      unreturn?.();
      unreturn = null;
    };
  }, []);
  return useSyncExternalStore(
    cb => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => version,
    () => 0,
  );
}

/** Tests only: forget every name, and that they were read. */
export function resetTerminalTitlesForTest() {
  titles = {};
  version = 0;
  readOnce = false;
}
