// What a new plain terminal types once it is up: the one line a person would
// have typed into it themselves, such as the `ssh` that reaches a device; and
// the name of the device such a terminal reaches, for its tab.
//
// ONCE, AND ONLY IN THIS PAGE. A line is kept by the terminal's launch key
// and taken the first time that terminal is drawn live, so a reconnect, a
// reload or a Try again, which reach the same shell by the same key, never
// type it a second time. The line is never stored: a page that reloads before the
// terminal came up simply opens a shell with nothing typed in it.

const pending = new Map<string, string>();

/** The most lines kept at once; the oldest goes first. */
const MAX_PENDING = 8;

/** Type `text` into the terminal launched with `key`, once it is live. */
export function typeOnce(key: string, text: string): void {
  if (!key || !text) return;
  pending.delete(key);
  pending.set(key, text);
  while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value!);
}

/** The line to type into the terminal launched with `key`, at most once. */
export function takeTyped(key: string): string | null {
  const text = pending.get(key) ?? null;
  pending.delete(key);
  return text;
}

// THE DEVICE A TERMINAL REACHES names its tab ("SSH · home"), kept in this
// browser by the terminal's launch key so the name outlives a reload as the
// terminal itself does. A per-viewer convenience: without storage the tab is
// named for its folder, as any plain terminal is.
const NAMES_KEY = "agent-dag.terminalDevices";
const MAX_NAMES = 24;
let names: Map<string, string> | null = null;

function loadNames(): Map<string, string> {
  if (names) return names;
  names = new Map();
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(NAMES_KEY) ?? "[]") as unknown;
    if (Array.isArray(raw)) {
      for (const entry of raw.slice(-MAX_NAMES)) {
        if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string" && entry[1].length <= 64) names.set(entry[0], entry[1]);
      }
    }
  } catch { /* no storage: names last this page */ }
  return names;
}

/** Name the terminal launched with `key` for the device it reaches. */
export function nameTerminal(key: string, device: string): void {
  if (!key || !device) return;
  const all = loadNames();
  all.delete(key);
  all.set(key, device.slice(0, 64));
  while (all.size > MAX_NAMES) all.delete(all.keys().next().value!);
  try { globalThis.localStorage?.setItem(NAMES_KEY, JSON.stringify([...all])); } catch { /* kept for this page */ }
}

/** The device the terminal launched with `key` reaches, or null. */
export function terminalDevice(key: string): string | null {
  return loadNames().get(key) ?? null;
}
