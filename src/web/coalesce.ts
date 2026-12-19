// Pure render-scheduling rule for the SSE stream.
//
// Every hook POST is broadcast as its own SSE message, and each message lands
// in its own macrotask, so React 18's automatic batching never merges them: a
// parallel fan-out of eight subagents firing PreToolUse/PostToolUse delivers
// dozens of events inside a few tens of milliseconds, and rendering per event
// means dozens of full snapshotToFlow + groupNodes + ToolBursts passes over
// every agent on the canvas. Dragging stutters and the tab pegs a core.
//
// Coalescing here is about renders only — the reducer still applies every
// envelope, in arrival order, the moment it arrives — so nothing is dropped or
// reordered, the canvas simply stops redrawing intermediate states nobody can
// perceive at 50 events/sec.
//
// Kept out of App.tsx so the scheduling rule can be unit-tested without React,
// a DOM or real timers.

/** The three ambient functions the coalescer needs, injected so tests can
 *  drive it with a fake clock instead of waiting on real ones. */
export interface CoalescerTimers {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
}

/**
 * Live window. Long enough that a tool storm collapses into one render per
 * frame-ish interval, short enough that a burst still looks instant. The first
 * event of a quiet stream never waits at all — see `live()`. This is the
 * smallest window; slow renders widen it (see `LIVE_COALESCE_MAX_MS`).
 */
export const LIVE_COALESCE_MS = 40;

/** The widest live window. The window follows the cost of the last render
 *  (twice its cost, so the page spends at most a third of its time rendering),
 *  and this caps it so a very slow render still shows news within a blink. */
export const LIVE_COALESCE_MAX_MS = 400;

/** A render that has not reported its commit after this long counts as done,
 *  so a commit that never comes (unmount, a render React bailed out of)
 *  cannot stall the stream. */
export const RENDER_IN_FLIGHT_MAX_MS = 1_000;

/** Replay window. Replay drains a whole ring buffer as fast as the socket
 *  allows, so it wants a plain trailing debounce: one render once it settles. */
export const REPLAY_COALESCE_MS = 120;

export interface RenderCoalescer {
  /** A live event arrived. */
  live(windowMs?: number): void;
  /** A replayed event arrived. */
  replay(windowMs?: number): void;
  /** Render now, dropping any render already scheduled (the replay-end
   *  sentinel, un-pausing, anything that wants the canvas current at once). */
  flush(): void;
  /** The component committed. Call it after every commit (an effect with no
   *  dependency list): when a render is in flight it ends it, and when live
   *  events arrived meanwhile it schedules the one trailing render. */
  committed(): void;
  /** Forget any scheduled render without running it (unmount). */
  cancel(): void;
}

/**
 * Collapse bursts of events into renders that stay ahead of the eye.
 *
 * `live()` is leading-edge: when no render is in flight and none finished
 * inside the window, the render is requested synchronously, in the same task
 * as the event, so a single event arriving alone — the common case on an idle
 * deck — costs exactly the latency it always did. Only an event inside the
 * window is deferred, and then to the end of that window, where it is joined by
 * every other event of the burst for one render.
 *
 * The window counts from when a render ENDS, not from when it was requested.
 * With a concurrent root React renders later, in its own task, so a request
 * time says nothing about the work: a render that takes 200 ms would be
 * followed at once by the next one. `fire()` therefore only marks a render in
 * flight, `committed()` closes it and measures its cost, and the next window is
 * twice that cost, clamped between `LIVE_COALESCE_MS` and
 * `LIVE_COALESCE_MAX_MS`. While a render is in flight a live event only notes
 * that it is owed one; the single trailing render is scheduled at the commit.
 * If no commit is reported within `RENDER_IN_FLIGHT_MAX_MS` the render counts as
 * done, so a missing commit never stalls the stream.
 *
 * The scheduling uses setTimeout rather than requestAnimationFrame on purpose:
 * a background tab stops rAF entirely, which would strand the trailing render
 * of a burst until the tab is looked at again. Browsers clamp background
 * timers instead of stopping them, so a hidden deck renders less often and
 * still converges. For the same reason the delay is clamped to the window —
 * a wall-clock adjustment must not be able to park a render in the future.
 */
export function createRenderCoalescer(
  render: () => void,
  timers: CoalescerTimers,
): RenderCoalescer {
  let timer: number | null = null;
  let scheduledFor = 0;
  let lastRenderAt = Number.NEGATIVE_INFINITY;
  let lastCost = 0;
  let inFlight = false;
  let firedAt = 0;
  /** A live event is owed a render. */
  let pending = false;
  let minWindow = LIVE_COALESCE_MS;

  const windowMs = () => Math.min(LIVE_COALESCE_MAX_MS, Math.max(minWindow, 2 * lastCost));

  const clear = () => {
    if (timer != null) {
      timers.clearTimeout(timer);
      timer = null;
    }
  };

  const fire = () => {
    clear();
    pending = false;
    inFlight = true;
    firedAt = timers.now();
    render();
  };

  /** Count a render whose commit never came as done. */
  const settleIfStale = (now: number) => {
    if (!inFlight) return;
    if (now - firedAt < RENDER_IN_FLIGHT_MAX_MS && now >= firedAt) return;
    inFlight = false;
    lastRenderAt = firedAt + RENDER_IN_FLIGHT_MAX_MS;
    lastCost = RENDER_IN_FLIGHT_MAX_MS;
  };

  const scheduleAt = (deadline: number, now: number, clampMs: number, fn: () => void) => {
    if (timer != null) {
      // Already firing no later than we would have asked for: ride along.
      if (scheduledFor <= deadline) return;
      clear();
    }
    const delay = Math.min(clampMs, Math.max(0, deadline - now));
    scheduledFor = deadline;
    timer = timers.setTimeout(fn, delay);
  };

  /** Timer for a live render: after the window, or the in-flight fallback. */
  const tick = () => {
    timer = null;
    const now = timers.now();
    const wasInFlight = inFlight;
    settleIfStale(now);
    if (!pending) return;
    if (inFlight) {
      scheduleAt(firedAt + RENDER_IN_FLIGHT_MAX_MS, now, RENDER_IN_FLIGHT_MAX_MS, tick);
      return;
    }
    if (wasInFlight) {
      // The fallback just ended the render: the owed one follows the window.
      scheduleAt(lastRenderAt + windowMs(), now, windowMs(), tick);
      return;
    }
    // The timer already waited the window (clamped), so a wall clock that
    // stepped back cannot make it wait again.
    fire();
  };

  return {
    live(min = LIVE_COALESCE_MS) {
      minWindow = min;
      const now = timers.now();
      settleIfStale(now);
      if (inFlight) {
        // One render at a time: note the event, the commit schedules the next.
        pending = true;
        scheduleAt(firedAt + RENDER_IN_FLIGHT_MAX_MS, now, RENDER_IN_FLIGHT_MAX_MS, tick);
        return;
      }
      const win = windowMs();
      const deadline = Math.max(lastRenderAt + win, now);
      if (deadline <= now) {
        // Window is clear — render in this very task, no timer involved.
        fire();
        return;
      }
      pending = true;
      scheduleAt(deadline, now, win, tick);
    },
    replay(windowMs = REPLAY_COALESCE_MS) {
      // Trailing debounce: each replayed event pushes the render back, so the
      // drain costs one render however many envelopes it carries.
      clear();
      const now = timers.now();
      scheduledFor = now + windowMs;
      timer = timers.setTimeout(fire, windowMs);
    },
    flush() {
      fire();
    },
    committed() {
      if (!inFlight) return;
      const now = timers.now();
      inFlight = false;
      lastRenderAt = now;
      lastCost = Math.max(0, now - firedAt);
      if (!pending) return;
      // A fallback timer may be waiting; the window now replaces it.
      clear();
      scheduleAt(now + windowMs(), now, windowMs(), tick);
    },
    cancel() {
      clear();
      pending = false;
    },
  };
}
