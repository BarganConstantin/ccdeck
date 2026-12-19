// Sessions whose alerts the user silenced ("Mute notifications" in a session's
// menus). A muted session still shows its real state everywhere — Waiting,
// Done — only the four alert channels and the tab count go quiet: the chime
// (sound.ts), the tab's notifications (notify.ts, notify-finished.ts) and the
// desktop one of a closed deck (src/server/block-notify.mjs).
//
// KEPT IN THE SERVER'S PREFS (`mutedSessions`, deck-prefs.mjs), not in this
// browser: the closed-deck notifier has no page to ask, and two tabs on one deck
// are one deck. This module is the page's copy of that list, so the pure
// decisions elsewhere take a plain id set and never read it themselves.
//
// Keyed on the board's session id, the one the hook envelope carries. A `/clear`
// starts a new session, so it starts unmuted; that is accepted.
import { useSyncExternalStore } from "react";
import { t, type TFunction } from "./i18n";
import { onPageReturn, RETURN_ORDER } from "./page-return";

/** The most ids kept: deck-prefs.mjs MUTED_MAX, which drops the rest. */
export const MUTED_MAX = 500;

/** The ids with `id` muted or not. Unmuting removes it; muting puts it last,
 *  and past the cap the oldest go, as the server would cut them. */
export function withMuted(list: readonly string[], id: string, on: boolean): string[] {
  const rest = list.filter(x => x !== id);
  return on ? [...rest, id].slice(-MUTED_MAX) : rest;
}

/** The menu row's words: the action it does, not the state it is in. */
export function muteLabel(muted: boolean, tr: TFunction = t): string {
  return tr(muted ? "board.mute.unmute" : "board.mute.mute");
}

/** `mutedSessions` off a /api/prefs answer, or null when it holds none. */
export function mutedFrom(answer: { prefs?: { mutedSessions?: unknown } } | null | undefined): string[] | null {
  const list = answer?.prefs?.mutedSessions;
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : null;
}

// ---- the page's copy ---------------------------------------------------

const CHANNEL = "ccdeck-muted-sessions";
let held: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
let watching = false;
let channel: BroadcastChannel | null = null;

function publish(list: readonly string[]): void {
  held = new Set(list);
  for (const fn of listeners) fn();
}

/** The muted ids now: a stable set, replaced (never mutated) on a change. */
export function mutedSet(): ReadonlySet<string> { return held; }

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  watch();
  return () => { listeners.delete(fn); };
}

/** Another tab's change arrives on a channel, and a tab coming back to the
 *  front asks again: a browser may not deliver to one that sat in the
 *  background, and a desktop window and a browser tab share no channel. */
function watch(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  if (typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = e => { if (Array.isArray(e.data)) publish(e.data.filter((x): x is string => typeof x === "string")); };
  }
  const reread = () => {
    if (typeof fetch !== "function" || document.visibilityState === "hidden") return;
    fetch("/api/prefs").then(r => (r.ok ? r.json() : null)).then(d => loadMuted(d)).catch(() => {});
  };
  // Guarded for the suite's stand-in page, which has the parts a test needs.
  if (typeof window.addEventListener === "function" && typeof document !== "undefined" && typeof document.addEventListener === "function") {
    onPageReturn(reread, { order: RETURN_ORDER.muted });
  }
}

/** Adopt the list a /api/prefs answer carries (the page's one read at boot). */
export function loadMuted(answer: Parameters<typeof mutedFrom>[0]): void {
  const list = mutedFrom(answer);
  if (!list) return;
  const same = list.length === held.size && list.every(id => held.has(id));
  if (!same) publish(list);
  watch();
}

/** Mute or unmute one session. Optimistic, like the notifications switch: the
 *  mark appears at once, and a refused write slides it back. */
export function setMuted(id: string, on: boolean): void {
  const before = [...held];
  const next = withMuted(before, id, on);
  publish(next);
  fetch("/api/prefs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mutedSessions: next }),
  }).then(async r => {
    const d = await r.json().catch(() => null);
    if (!r.ok || !d?.ok) { publish(before); return; }
    // The server's answer is the truth (it may have cut the list).
    const saved = mutedFrom(d);
    if (saved) publish(saved);
    channel?.postMessage(saved ?? next);
  }).catch(() => publish(before));
}

/** Whether `id` is muted, redrawn when that changes. */
export function useMuted(id: string | null | undefined): boolean {
  return useSyncExternalStore(subscribe, () => (id ? held.has(id) : false), () => false);
}

/** The whole set, for the hooks that raise alerts. */
export function useMutedSet(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, mutedSet, mutedSet);
}
