// Throwing away saved state that a new version can no longer read.
//
// The deck upgrades itself now, so a tab can go from one version to the next
// without anyone clearing anything. Most of what it stores is preferences —
// theme, which panels are open, whether auto-restart is on — and those survive
// any release. Two keys do not: the saved layout and the viewport hold the
// SHAPE the canvas code expected at the time, so a release that changes that
// shape leaves the next boot reading positions keyed to node ids that no longer
// exist. That is a broken canvas with no visible cause and no obvious fix
// besides "clear site data", which nobody thinks to do.
//
// The version number is deliberately NOT the package version. Clearing the
// layout on every patch release would throw away hand-arranged canvases for no
// reason; this is bumped by hand, in the same commit that changes the shape.

import { UI_STORAGE_KEYS } from "./account-ui-fields";
import { detachedMayWrite, guardedStore } from "./detached-writes";

/** Bump ONLY when the stored shape of a key below changes. */
export const STATE_SCHEMA = "1";

export const SCHEMA_KEY = "agent-dag.schema";

/** Keys whose contents are tied to a version's data shape. Everything else in
 *  the agent-dag.* namespace is a preference and is kept across upgrades. */
export const SHAPE_KEYS = ["agent-dag.layout", "agent-dag.viewport"];

/** How many times each key the status bar names has been used from the
 *  keyboard in this browser, as one JSON object of counts by hint id
 *  (key-learning.ts). A key used often enough is learned and the bar stops
 *  naming it. A preference like the rest: kept across upgrades. */
export const KEY_USES_KEY = "agent-dag.keyUses";

/**
 * One stored string, or null when it is absent OR the browser refuses the store.
 *
 * `window.localStorage` is a getter that THROWS — SecurityError under Safari's
 * "Block All Cookies", Chrome with site data blocked, Firefox in strict mode —
 * so the failing step is the property read itself and a try that only wraps
 * `getItem` never runs. App restores preferences inside useState initialisers,
 * and src/web has no error boundary, so one throw escaping there rejects
 * root.render() and leaves #root empty: a blank deck with no message, on a
 * browser profile the user cannot tell is the cause. A blocked store must cost
 * a preference and nothing more, so both failures collapse to "not stored" and
 * the caller falls back to its default.
 */
export function readStored(key: string): string | null {
  if (typeof window === "undefined") return null;
  try { return window.localStorage.getItem(key); } catch { return null; }
}

/**
 * Stores one string, or does nothing where the store refuses.
 *
 * The mirror of `readStored`, with the same two failures — the accessor that
 * throws, the store that throws when asked — and a third a write has: a full
 * quota. Each one costs the next load its memory of a preference and never
 * this one's render, so all of them are swallowed. A caller that has to know
 * whether the write stuck (the release notes' `writeSeen`) asks the store
 * itself, through `localStore`.
 */
export function writeStored(key: string, value: string): void {
  if (typeof window === "undefined" || !detachedMayWrite(key)) return;
  try { window.localStorage.setItem(key, value); } catch { /* private mode, blocked site data, full quota */ }
  // A setting a ccdeck account can carry, announced to this tab: the browser's
  // own `storage` event reaches only the OTHER tabs. Heard by the account's
  // sync (account-bridge.ts) when the account is on; with nobody listening, a
  // dispatch is all it costs, and only for the dozen keys that sync.
  if (UI_STORAGE_KEYS.has(key)) {
    try { window.dispatchEvent(new CustomEvent(STORED_EVENT, { detail: { key, value } })); } catch { /* no events here */ }
  }
}

/** What writeStored dispatches for a setting an account can carry. */
export const STORED_EVENT = "ccdeck:stored";

/** Forgets one key, or does nothing where the store refuses — see `writeStored`. */
export function removeStored(key: string): void {
  if (typeof window === "undefined" || !detachedMayWrite(key)) return;
  try { window.localStorage.removeItem(key); } catch { /* private mode, blocked site data */ }
}

/**
 * The tab's store itself, or null where there is not one to have: outside a
 * browser, or on a profile whose `window.localStorage` accessor throws.
 *
 * For the callers that hand a store to a function taking one, so the rules can
 * be driven with a fake — the release notes' seen markers, the cards "Remove
 * node" took off the board. Those functions guard their own `getItem` and
 * `setItem`; what they cannot guard is the accessor, because it is read by the
 * CALLER, as the argument, before any try of theirs has begun (#1628). Read
 * here, it is inside one.
 */
export function localStore(): Storage | null {
  if (typeof window === "undefined") return null;
  try { return guardedStore(window.localStorage); } catch { return null; }
}

/** The browser's store itself, for comparing a `storage` event's area: a
 *  detached window's `localStore()` is a gate in front of it. */
export function rawLocalStore(): Storage | null {
  if (typeof window === "undefined") return null;
  try { return window.localStorage; } catch { return null; }
}

type Storeish = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Drop shape-bearing state written by an incompatible version. Returns the keys
 * removed, which is what makes it testable — the browser is not involved.
 *
 * An unstamped store is treated as CURRENT, not as stale: every existing user
 * has one, and their layouts are fine. The stamp is written on the way past so
 * the next bump has something to compare against.
 */
export function pruneStaleState(store: Storeish, schema: string = STATE_SCHEMA): string[] {
  let seen: string | null = null;
  try { seen = store.getItem(SCHEMA_KEY); } catch { return []; }
  if (seen === schema) return [];

  const removed: string[] = [];
  if (seen !== null) {
    for (const key of SHAPE_KEYS) {
      try {
        if (store.getItem(key) !== null) { store.removeItem(key); removed.push(key); }
      } catch { /* a locked-down store is not worth failing boot over */ }
    }
  }
  try { store.setItem(SCHEMA_KEY, schema); } catch { /* private mode */ }
  return removed;
}

/** The three panels a first run used to open by itself: Accounts, Usage and
 *  This machine. Their flags read a missing value as shut now. */
export const FIRST_RUN_PANEL_KEYS = ["agent-dag.accountsPanelOpen", "agent-dag.usagePanelOpen", "agent-dag.systemPanelOpen"];

/** Set once the three flags above have been settled on this profile. */
export const PANEL_DEFAULTS_KEY = "agent-dag.panelDefaults";

/** Written by every earlier load (the detail flag on every one, phones too),
 *  so a profile holding any of them is not a first run. */
const EARLIER_LOAD_KEYS = [SCHEMA_KEY, "agent-dag.detailOpen", "agent-dag.sessionListOpen", ...FIRST_RUN_PANEL_KEYS];

/**
 * A first run opens no panel now (it used to open Accounts and Usage, and This
 * machine where there was room), so a newcomer meets the board, not two panels
 * saying what is not set up yet.
 *
 * Nobody else's deck changes. Once per profile, before anything reads them: on
 * a profile an earlier load wrote to, each of the three flags still missing is
 * stored as open, which is what it read as until now; a fresh profile is left
 * as it is and gets the closed default. Returns the keys it stored.
 */
export function settlePanelDefaults(store: Storeish): string[] {
  const read = (key: string): string | null => { try { return store.getItem(key); } catch { return null; } };
  let settled: string | null = null;
  try { settled = store.getItem(PANEL_DEFAULTS_KEY); } catch { return []; }
  if (settled !== null) return [];
  const pinned: string[] = [];
  if (EARLIER_LOAD_KEYS.some(key => read(key) !== null)) {
    for (const key of FIRST_RUN_PANEL_KEYS) {
      if (read(key) !== null) continue;
      try { store.setItem(key, "1"); pinned.push(key); } catch { /* private mode */ }
    }
  }
  try { store.setItem(PANEL_DEFAULTS_KEY, "1"); } catch { /* private mode */ }
  return pinned;
}

/** Keys no build reads any more, forgotten on every load: the places Usage and
 *  This machine were moved to on the Board. Since critique 3 (2026-11-12) they
 *  stand in the Board's right column and do not move, so a place an earlier
 *  build saved is dead weight in the store. A part popped out of Workspace's
 *  column keeps its own place under its own key (panel-place.ts floatKey),
 *  which stays. Kept as literals: panel-place.ts reads this module. */
export const RETIRED_KEYS = ["agent-dag.usagePanelPlace", "agent-dag.machinePanelPlace"];

/** Forgets the keys above. Returns the ones it removed. */
export function forgetRetired(store: Storeish): string[] {
  const removed: string[] = [];
  for (const key of RETIRED_KEYS) {
    try {
      if (store.getItem(key) !== null) { store.removeItem(key); removed.push(key); }
    } catch { /* a locked-down store is not worth failing boot over */ }
  }
  return removed;
}
