// What a detached window may write to the browser's store (internal #207).
//
// A detached window is the same page with its chrome out of sight, and the
// hooks behind that chrome write the main window's preferences by themselves:
// panel open flags as the layout changes, the theme and text size on mount,
// side-column and floating-panel places, the board's layout and viewport, the
// handled turns the hide timer keeps. None of that is the detached window's to
// say, and some of it is synced to a ccdeck account. So one gate, in the
// store's own writers (storage.ts): a detached window writes only what is
// about its panes and what a person types or sets in them.
import { MAIN_SPLIT_KEY, WINDOWS_KEY, isDetachedWindow, splitKeyFor } from "./window-role";

/** Exact keys and prefixes a detached window may write besides its own layout
 *  and the registry: the terminal text sizes, what each pane remembers (Chat or
 *  Term, drafts, the details), what was seen, and the devices and projects its
 *  new sessions use. */
const ALLOWED = [
  "agent-dag.term-text-size",
  "agent-dag.paneViews",
  "agent-dag.chatHistory",
  "agent-dag.chatDetails",
  "agent-dag.feedbackDrafts",
  "agent-dag.sessionsSeen",
  "agent-dag.terminalDevices",
  "agent-dag.remotePanes",
  "agent-dag.newSession.",
  "agent-dag.recapsDismissed",
  "agent-dag.keyUses",
];

export function detachedMayWrite(key: string, detached: boolean = isDetachedWindow(), own: string = splitKeyFor()): boolean {
  if (!detached) return true;
  if (key === own || key === WINDOWS_KEY) return true;
  // The layout of a window it moves a pane out to (use-windows.ts writes it before opening).
  if (key.startsWith(`${MAIN_SPLIT_KEY}.`)) return true;
  return ALLOWED.some(a => key === a || key.startsWith(a));
}

/** A store whose writes a detached window's gate has judged: reads are the
 *  store's own. `storageArea` events name the real store, so `rawStore` is
 *  what to compare them with. */
export function guardedStore(store: Storage, detached: boolean = isDetachedWindow()): Storage {
  if (!detached) return store;
  return new Proxy(store, {
    get(target, prop) {
      if (prop === "setItem") return (key: string, value: string) => { if (detachedMayWrite(key, detached)) target.setItem(key, value); };
      if (prop === "removeItem") return (key: string) => { if (detachedMayWrite(key, detached)) target.removeItem(key); };
      if (prop === "clear") return () => {};
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}
