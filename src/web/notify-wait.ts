// "Notify only after a session has waited at least N" (#2050).
//
// The wait is a preference kept by the SERVER (`notifyWaitSec`, deck-prefs.mjs):
// the closed-deck notifier reads it with no page open (block-notify.mjs), and
// this file is the page's copy of it, for the two things a page raises itself,
// the OS notification of a hidden tab (notify.ts `noticesFor`) and the
// "needs input" chime (sound.ts). The queue, the top-bar count, the tray count
// and the tab title are NOT delayed: they say what is true now, and this only
// holds back what interrupts.
//
// Off (0) is today's behaviour exactly, and every function here returns what it
// returned before when the wait is 0.
import { useSyncExternalStore } from "react";
import type { Chime } from "./sound";

/** The choices Settings offers, in seconds. Mirrors deck-prefs.mjs
 *  NOTIFY_WAIT_CHOICES; prefs-route-fields / notify-wait tests keep them equal. */
export const NOTIFY_WAIT_CHOICES = [0, 30, 60, 120, 300] as const;
export type NotifyWaitSec = (typeof NOTIFY_WAIT_CHOICES)[number];

/** `value` as one of the choices, or 0 (off) for anything else. */
export function notifyWaitOf(value: unknown): NotifyWaitSec {
  return (NOTIFY_WAIT_CHOICES as readonly unknown[]).includes(value) ? value as NotifyWaitSec : 0;
}

let held: NotifyWaitSec = 0;
const listeners = new Set<() => void>();

function publish(sec: NotifyWaitSec): void {
  if (sec === held) return;
  held = sec;
  for (const fn of listeners) fn();
}

/** The wait now, in seconds. */
export function notifyWaitSec(): NotifyWaitSec { return held; }

/** Adopt what a /api/prefs answer carries (the page's one read at boot). */
export function loadNotifyWait(answer: { prefs?: { notifyWaitSec?: unknown } } | null | undefined): void {
  if (answer?.prefs && Object.hasOwn(answer.prefs, "notifyWaitSec")) publish(notifyWaitOf(answer.prefs.notifyWaitSec));
}

/** Choose the wait. Optimistic, like the other notification switches: the
 *  select moves at once, and a refused write slides it back. */
export function setNotifyWait(sec: NotifyWaitSec): void {
  const before = held;
  publish(sec);
  fetch("/api/prefs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ notifyWaitSec: sec }),
  }).then(async r => {
    const d = await r.json().catch(() => null);
    if (!r.ok || !d?.ok) { publish(before); return; }
    loadNotifyWait(d);
  }).catch(() => publish(before));
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** The wait, redrawn when it changes. */
export function useNotifyWaitSec(): NotifyWaitSec {
  return useSyncExternalStore(subscribe, notifyWaitSec, notifyWaitSec);
}

/** How long, in ms, is left of the wait for a block that began at `since`:
 *  0 when the wait is off or has passed. A `since` in the future (a deck whose
 *  clock runs ahead) counts as now, so a skewed clock can only delay by the
 *  wait itself, never by more. */
export function waitLeftMs(since: number, now: number, waitSec: number): number {
  if (!(waitSec > 0)) return 0;
  const waited = Math.max(0, now - since);
  return Math.max(0, waitSec * 1000 - waited);
}

/**
 * The needs-input chime, held for the wait.
 *
 * `hold` is called where the chime would have played. With the wait off it
 * plays at once. Otherwise it is timed per session: asked again at the end
 * (`stillWaiting`, `isMuted`), so a prompt answered in the meantime, or a
 * session muted, plays nothing, and a second copy of the same prompt does not
 * restart the count. The done tone is never held: a finished turn is not a
 * session waiting on you.
 */
export function createChimeDelay(deps: {
  wait: () => number;
  play: (chime: Chime) => void;
  /** Is this block (`token`, its start) still the one the session waits on? */
  stillWaiting: (sessionId: string, token: number | null) => boolean;
  isMuted: (sessionId: string) => boolean;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}) {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? (h => clearTimeout(h as ReturnType<typeof setTimeout>));
  const timers = new Map<string, { handle: unknown; token: number | null }>();
  return {
    hold(chime: Chime, sessionId: string | null, token: number | null = null): void {
      const sec = deps.wait();
      if (chime !== "needs-input" || !(sec > 0) || !sessionId) { deps.play(chime); return; }
      const held = timers.get(sessionId);
      // The same block said again: it began when it first began. A different
      // one (the first was answered and the session blocked anew) is timed from
      // its own start.
      if (held && held.token === token) return;
      if (held) clearTimer(held.handle);
      timers.set(sessionId, {
        token,
        handle: setTimer(() => {
          timers.delete(sessionId);
          if (deps.stillWaiting(sessionId, token) && !deps.isMuted(sessionId)) deps.play(chime);
        }, sec * 1000),
      });
    },
    /** The session moved on: nothing is left to ring for. */
    cancel(sessionId: string): void {
      const h = timers.get(sessionId);
      if (!h) return;
      timers.delete(sessionId);
      clearTimer(h.handle);
    },
    /** Drop every held tone (the stream is being torn down). */
    clear(): void {
      for (const h of timers.values()) clearTimer(h.handle);
      timers.clear();
    },
    pending(): number { return timers.size; },
  };
}
