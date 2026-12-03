// A detached window that is gone gives its terminals back (internal #207): the
// main window reads what the window had kept, forgets the window, and takes
// the sessions as tabs. The decisions are here, the store and the stage behind
// small seams, so the suite walks every case without a window.
import { paneSessions, parseSplit } from "./workspace-split";
import { MAX_DETACHED, readRegistry, registryIds, removeWindow, splitKeyFor, writeRegistry } from "./window-role";
import { readStored, removeStored } from "./storage";

/** The ids that are registered but not among the live ones, never `self`. */
export function deadWindows(registered: readonly string[], alive: ReadonlySet<string>, self = "main"): string[] {
  return registered.filter(id => id !== self && !alive.has(id));
}

export interface DockIo {
  /** The raw split a window kept, or null. */
  read(key: string): string | null;
  remove(key: string): void;
  registry(): string[];
  /** Forget a window in the registry. */
  unregister(id: string): void;
}

export const storeDockIo: DockIo = {
  read: readStored,
  remove: removeStored,
  registry: () => registryIds(readRegistry()),
  unregister(id) { writeRegistry(removeWindow(readRegistry(), id)); },
};

/** The sessions of the windows in `ids`, window by window and pane by pane,
 *  each once. Each window's key and registry entry go FIRST, before anyone
 *  adds a tab: a second main window reading a moment later finds nothing, so
 *  nothing is docked twice. */
export function takeWindows(ids: readonly string[], io: DockIo = storeDockIo): string[] {
  const out: string[] = [];
  for (const id of ids) {
    const key = splitKeyFor(id);
    const kept = parseSplit(io.read(key), true);
    io.remove(key);
    io.unregister(id);
    if (kept) for (const s of paneSessions(kept, null)) if (!out.includes(s)) out.push(s);
  }
  return out;
}

/** The sessions the live windows hold, for the main window to let go of: read
 *  from what each one kept, without touching it. */
export function heldBy(ids: readonly string[], io: Pick<DockIo, "read"> = storeDockIo): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const id of ids) {
    const kept = parseSplit(io.read(splitKeyFor(id)), true);
    out.set(id, kept ? paneSessions(kept, null) : []);
  }
  return out;
}

/** Whether another window fits under the cap, counting the registered ones. */
export function canOpenAnother(registered: readonly string[]): boolean {
  return registered.length < MAX_DETACHED;
}
