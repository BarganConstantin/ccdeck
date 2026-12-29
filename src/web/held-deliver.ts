// "Always deliver for this session": a held message (another session's message
// that Claude Code asks you to Deliver or Deny) is delivered by ccdeck itself
// for the sessions the person ticked it for. The tick is on the board's alert
// card and on Chat's Decision card, and a toggle row of the session's ⋯ menus
// (deliverRow) turns it on ahead of the first held message, or off again.
//
// KEPT IN THE DECK SERVER'S MEMORY (src/server/held-deliver.mjs), never on
// disk and never in this browser: a restart of ccdeck forgets it, and so does
// the session's end. Several windows can be open on one deck, so the server
// also grants one of them the press, per block (`claimHeldDeliver`). This
// module is the page's copy of the list, so the pure decisions elsewhere take
// a plain id set and never read it themselves.
//
// It is not Claude Code's own Ctrl+X A, which is computer-wide and permanent:
// ccdeck presses Deliver for each block, through the card's own path
// (alert-answer.ts), and writes nothing to Claude Code's settings.
import { useSyncExternalStore } from "react";
import { t, type TFunction } from "./i18n";
import { onPageReturn, RETURN_ORDER } from "./page-return";
import { isHeldMessage } from "./waiting-subject";
import type { BlockedSession } from "./ambient-counts";
import { isRemoteRowId } from "./device-groups";

/** What the page knows: the remembered sessions, and the blocks whose card is
 *  drawn all the same (an automatic press that failed, or one a card sent). */
export interface HeldDeliverState {
  sessions: ReadonlySet<string>;
  shown: ReadonlySet<string>;
}

const key = (b: BlockedSession) => `${b.id}@${b.waiting.since}`;

/** The held messages of `remembered` Claude sessions: the blocks pressed by themselves. */
export function autoDeliverBlocks(
  waiting: readonly BlockedSession[], remembered: ReadonlySet<string>, providerOf: (sessionId: string) => string | undefined,
): BlockedSession[] {
  return waiting.filter(b =>
    b.waiting.kind === "permission" && isHeldMessage(b.waiting.message) && remembered.has(b.id)
    && (providerOf(b.id) ?? "claude") === "claude");
}

/** Whether `b` is a held message that is delivered by itself and has no
 *  reason to be seen: no card, no chime, no notification. */
export function isQuietHeld(b: BlockedSession, remembered: ReadonlySet<string>, shown: ReadonlySet<string>): boolean {
  return b.waiting.kind === "permission" && isHeldMessage(b.waiting.message) && remembered.has(b.id) && !shown.has(key(b));
}

/** Whether a held message of `id` is delivered by itself and no card is wanted
 *  for it: Chat's side, which knows the session but not the block, asks this.
 *  A card shown for the session's standing block (its press failed, or a card
 *  answered) says no. */
export function autoDelivering(s: HeldDeliverState, id: string): boolean {
  return s.sessions.has(id) && ![...s.shown].some(k => k.startsWith(`${id}@`));
}

/** The ⋯ menus' one toggle row, after Mute: "Always deliver for this session"
 *  while it is off, "Stop always delivering" while it is on. */
export interface DeliverRow { label: string; title: string; on: boolean; run(): void }

export function deliverRow(id: string, on: boolean, tr: TFunction = t): DeliverRow {
  return {
    label: tr(on ? "board.heldDeliver.stop" : "board.chat.alert.alwaysDeliver"),
    title: tr("board.heldDeliver.title"),
    on,
    run: () => setHeldDeliver(id, !on),
  };
}

/** The row for a session's menus, or null where it does not apply: only a
 *  Claude Code session of this computer (no other agent, no remote row, no
 *  session the menu cannot name). A provider not given is Claude, as elsewhere. */
export function deliverRowFor(
  id: string | null | undefined, provider: string | null | undefined, on: boolean, tr: TFunction = t,
): DeliverRow | null {
  if (!id || isRemoteRowId(id) || (provider ?? "claude") !== "claude") return null;
  return deliverRow(id, on, tr);
}

// ---- the page's copy ---------------------------------------------------

let state: HeldDeliverState = { sessions: new Set(), shown: new Set() };
const listeners = new Set<() => void>();
let watching = false;

function publish(next: HeldDeliverState): void {
  state = next;
  for (const fn of listeners) fn();
}

/** The state now: stable, replaced (never mutated) on a change. */
export function heldDeliverState(): HeldDeliverState { return state; }

/** Forget everything (the suite's). */
export function resetHeldDeliverForTest(): void {
  state = { sessions: new Set(), shown: new Set() };
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  watch();
  return () => { listeners.delete(fn); };
}

/** The first subscriber asks the deck for the list, and a window coming back
 *  to the front asks again: a page that sat in the background may have missed
 *  the deck's frames. */
function watch(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  const read = () => {
    if (typeof fetch !== "function") return;
    fetch("/api/held-deliver").then(r => (r.ok ? r.json() : null)).then(d => loadHeldDeliver(d)).catch(() => {});
  };
  read();
  // Guarded for the suite's stand-in page, which has the parts a test needs.
  if (typeof window.addEventListener === "function" && typeof document !== "undefined" && typeof document.addEventListener === "function") {
    onPageReturn(() => { if (document.visibilityState !== "hidden") read(); }, { order: RETURN_ORDER.heldDeliver });
  }
}

/** Adopt the list the deck says: a /api/held-deliver answer or its frame, parsed or as text. */
export function loadHeldDeliver(data: unknown): void {
  let body = data;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { return; } }
  const list = (body as { sessions?: unknown } | null)?.sessions;
  if (!Array.isArray(list)) return;
  const ids = list.filter((x): x is string => typeof x === "string");
  const same = ids.length === state.sessions.size && ids.every(id => state.sessions.has(id));
  if (!same) publish({ ...state, sessions: new Set(ids) });
}

/** Turn it on or off for one session. Optimistic, like Mute: it shows at once,
 *  and a refused write slides it back. */
export function setHeldDeliver(id: string, on: boolean): void {
  const put = (to: boolean) => {
    if (state.sessions.has(id) === to) return;
    const sessions = new Set(state.sessions);
    if (to) sessions.add(id); else sessions.delete(id);
    publish({ ...state, sessions });
  };
  put(on);
  fetch("/api/held-deliver", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: id, on }),
  }).then(async r => {
    const d = await r.json().catch(() => null);
    if (!r.ok || !d?.ok) { put(!on); return; }
    // The deck's answer is the truth.
    loadHeldDeliver(d);
  }).catch(() => put(!on));
}

/** Ask the deck for the right to press the block `id@since`: true when this
 *  window has it, false when another window does (or the session is off now).
 *  Rejects when the deck cannot be asked. */
export async function claimHeldDeliver(id: string, since: number): Promise<boolean> {
  const r = await fetch("/api/held-deliver/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId: id, since }),
  });
  if (r.status === 409) return false;
  if (!r.ok) throw new Error(`claim refused (${r.status})`);
  return true;
}

/** The card of block `blockKey` is drawn although its session is remembered:
 *  its automatic press failed, or a card sent an answer and says what became of it. */
export function showCardFor(blockKey: string): void {
  if (state.shown.has(blockKey)) return;
  publish({ ...state, shown: new Set([...state.shown, blockKey]) });
}

/** Drop what is no longer waiting from `shown`. */
export function pruneShown(live: ReadonlySet<string>): void {
  if ([...state.shown].every(k => live.has(k))) return;
  publish({ ...state, shown: new Set([...state.shown].filter(k => live.has(k))) });
}

/** The state, redrawn when it changes. */
export function useHeldDeliverState(): HeldDeliverState {
  return useSyncExternalStore(subscribe, heldDeliverState, heldDeliverState);
}

/** Whether `id` is remembered, redrawn when that changes. */
export function useHeldDeliver(id: string | null | undefined): boolean {
  return useSyncExternalStore(subscribe, () => (id ? state.sessions.has(id) : false), () => false);
}
