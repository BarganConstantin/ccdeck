// Live SSE events used to render one full canvas rebuild each: a parallel
// fan-out delivers dozens of events in tens of milliseconds, each in its own
// macrotask, so React never batched them and the tab pegged a core. The
// coalescer collapses a burst into one render per window — without delaying a
// lone event, and without ever dropping the render that shows the last event.
import { describe, it, expect } from "vitest";
import {
  createRenderCoalescer,
  LIVE_COALESCE_MS,
  REPLAY_COALESCE_MS,
  LIVE_COALESCE_MAX_MS,
  RENDER_IN_FLIGHT_MAX_MS,
  type CoalescerTimers,
  type RenderCoalescer,
} from "../coalesce";

/** A fake clock plus a fake timer queue, so the rule can be driven in plain
 *  node with no DOM, no vitest fake timers and no waiting. */
function harness(start = 1_000) {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const rendersAt: number[] = [];

  const clock: CoalescerTimers = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => { timers.delete(id); },
  };

  /** Run the clock forward, firing timers due along the way in time order. */
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      let dueId: number | null = null;
      let dueAt = Infinity;
      for (const [id, t] of timers) {
        if (t.at <= target && t.at < dueAt) { dueId = id; dueAt = t.at; }
      }
      if (dueId == null) break;
      const t = timers.get(dueId)!;
      timers.delete(dueId);
      now = Math.max(now, t.at);
      t.fn();
    }
    now = target;
  };

  // By default a render commits the moment it is requested (cost 0), so the
  // window rules read as they always did. Pass `commitAfter` to model a render
  // that React runs later: the test then calls `h.commit()` itself.
  let autoCommit = true;
  const coalescer: RenderCoalescer = createRenderCoalescer(() => {
    rendersAt.push(now);
    if (autoCommit) coalescer.committed();
  }, clock);
  return {
    manual: () => { autoCommit = false; },
    commit: () => coalescer.committed(),
    coalescer,
    rendersAt,
    advance,
    setNow: (t: number) => { now = t; },
    now: () => now,
    pending: () => timers.size,
  };
}

describe("createRenderCoalescer", () => {
  it("renders a lone live event in the same task, with no delay", () => {
    const h = harness();
    h.coalescer.live();
    expect(h.rendersAt).toEqual([h.now()]);
    expect(h.pending()).toBe(0);
  });

  it("does not delay live events that arrive further apart than the window", () => {
    const h = harness();
    for (let i = 0; i < 5; i++) {
      h.coalescer.live();
      h.advance(LIVE_COALESCE_MS + 5);
    }
    expect(h.rendersAt.length).toBe(5);
    expect(h.pending()).toBe(0);
  });

  it("collapses a burst inside one window into a single trailing render", () => {
    const h = harness();
    h.coalescer.live();               // leading edge, renders now
    for (let i = 0; i < 30; i++) {
      h.advance(1);
      h.coalescer.live();             // all inside the window
    }
    expect(h.rendersAt.length).toBe(1);
    h.advance(LIVE_COALESCE_MS);
    expect(h.rendersAt.length).toBe(2); // one render for the whole burst
    expect(h.pending()).toBe(0);
  });

  it("holds a sustained storm to roughly one render per window", () => {
    const h = harness();
    // 50 events/sec for two seconds — the fan-out scenario from the report.
    for (let i = 0; i < 100; i++) {
      h.coalescer.live();
      h.advance(20);
    }
    h.advance(LIVE_COALESCE_MS);
    // Unbounded would be 100. One per 40ms window over 2s is ~50.
    expect(h.rendersAt.length).toBeLessThanOrEqual(2_000 / LIVE_COALESCE_MS + 2);
    expect(h.rendersAt.length).toBeGreaterThan(1);
  });

  it("always renders after the last event of a burst, so nothing is left unseen", () => {
    const h = harness();
    for (let i = 0; i < 12; i++) { h.coalescer.live(); h.advance(3); }
    const lastEventAt = h.now();
    h.advance(LIVE_COALESCE_MS * 2);
    expect(h.rendersAt.at(-1)!).toBeGreaterThanOrEqual(lastEventAt);
  });

  it("never lets a live event wait longer than the window", () => {
    const h = harness();
    h.coalescer.live();
    const at = h.now();
    h.advance(1);
    h.coalescer.live();
    h.advance(LIVE_COALESCE_MS);
    expect(h.rendersAt.at(-1)! - at).toBeLessThanOrEqual(LIVE_COALESCE_MS);
  });

  it("debounces replay traffic to one render once the drain settles", () => {
    const h = harness();
    for (let i = 0; i < 40; i++) { h.coalescer.replay(); h.advance(2); }
    expect(h.rendersAt.length).toBe(0);
    h.advance(REPLAY_COALESCE_MS);
    expect(h.rendersAt.length).toBe(1);
  });

  it("does not make a live event wait out a pending replay debounce", () => {
    const h = harness();
    h.coalescer.replay();
    const at = h.now();
    h.advance(5);
    h.coalescer.live();
    h.advance(LIVE_COALESCE_MS);
    expect(h.rendersAt.length).toBe(1);
    expect(h.rendersAt[0]! - at).toBeLessThan(REPLAY_COALESCE_MS);
  });

  it("pulls a pending replay render earlier for a live event that follows a recent render", () => {
    // The case above starts with nothing ever rendered, so `live()` takes the
    // render-now branch and never meets the pending timer (#1173). After any
    // render — `replay-end` flushes, so this is every deck once its replay has
    // landed — a live event's deadline is the window after that render, and a
    // replay debounce pending for later has to be cleared and re-set to it.
    // Riding along instead would hold the live event for the full 120 ms, and
    // each further replayed event would push it back again.
    const h = harness();
    h.coalescer.flush();
    const t0 = h.now();
    h.advance(1);
    h.coalescer.replay();               // pending for t0 + 121
    h.advance(4);
    h.coalescer.live();                 // inside the window after t0's render
    h.advance(REPLAY_COALESCE_MS * 2);
    expect(h.rendersAt).toEqual([t0, t0 + LIVE_COALESCE_MS]);
    expect(h.pending()).toBe(0);
  });

  it("still debounces a replay that arrives after the pulled-in render", () => {
    // The pulled-in render drew the replayed event with the live one, so there
    // is nothing owed at t0 + 121. A replay after it gets its own debounce and
    // one render at the end of it.
    const h = harness();
    h.coalescer.flush();
    const t0 = h.now();
    h.advance(1);
    h.coalescer.replay();
    h.advance(4);
    h.coalescer.live();
    h.advance(LIVE_COALESCE_MS - 5);
    expect(h.rendersAt).toEqual([t0, t0 + LIVE_COALESCE_MS]);
    h.coalescer.replay();
    h.advance(REPLAY_COALESCE_MS * 2);
    expect(h.rendersAt).toEqual([t0, t0 + LIVE_COALESCE_MS, t0 + LIVE_COALESCE_MS + REPLAY_COALESCE_MS]);
  });

  it("flush renders at once and drops the scheduled render", () => {
    const h = harness();
    h.coalescer.replay();
    h.coalescer.flush();
    expect(h.rendersAt).toEqual([h.now()]);
    h.advance(REPLAY_COALESCE_MS * 2);
    expect(h.rendersAt.length).toBe(1);
    expect(h.pending()).toBe(0);
  });

  it("cancel drops a scheduled render without running it", () => {
    const h = harness();
    h.coalescer.live();
    h.advance(1);
    h.coalescer.live();
    h.coalescer.cancel();
    h.advance(LIVE_COALESCE_MS * 4);
    expect(h.rendersAt.length).toBe(1);
    expect(h.pending()).toBe(0);
  });

  it("survives a background tab clamping the timer far past the window", () => {
    const h = harness();
    h.coalescer.live();
    h.advance(1);
    for (let i = 0; i < 20; i++) h.coalescer.live();
    h.advance(2_000); // hidden tab: browsers clamp timers, they do not drop them
    expect(h.rendersAt.length).toBe(2);
    expect(h.pending()).toBe(0);
    h.coalescer.live();               // and the deck is responsive again after
    expect(h.rendersAt.length).toBe(3);
  });

  it("keeps the wait bounded when the wall clock jumps backwards", () => {
    const h = harness(10_000);
    h.coalescer.live();
    h.setNow(4_000); // NTP correction / DST step between two events
    h.coalescer.live();
    h.advance(LIVE_COALESCE_MS);
    expect(h.rendersAt.length).toBe(2);
  });

  describe("windows counted from the end of a render", () => {
    it("holds the next live event until the commit plus the window", () => {
      const h = harness();
      h.manual();
      h.coalescer.live();               // renders, in flight
      const t0 = h.now();
      h.advance(200);                   // the render takes 200 ms
      h.coalescer.live();               // arrives while in flight
      h.advance(100);
      expect(h.rendersAt).toEqual([t0]); // no second render while in flight
      h.commit();                       // cost 200, window 400
      const committedAt = h.now();
      h.advance(399);
      expect(h.rendersAt).toEqual([t0]);
      h.advance(1);
      expect(h.rendersAt).toEqual([t0, committedAt + 400]);
    });

    it("renders only once for a storm that arrives while one is in flight", () => {
      const h = harness();
      h.manual();
      h.coalescer.live();
      for (let i = 0; i < 20; i++) { h.advance(5); h.coalescer.live(); }
      expect(h.rendersAt.length).toBe(1);
      h.commit();                         // cost 100, window 200
      h.advance(199);
      expect(h.rendersAt.length).toBe(1);
      h.advance(1);
      expect(h.rendersAt.length).toBe(2);
      h.advance(1_000);
      expect(h.rendersAt.length).toBe(2); // the second is in flight, nothing owed
    });

    it("does not schedule anything at a commit when no event is owed", () => {
      const h = harness();
      h.manual();
      h.coalescer.live();
      h.advance(10);
      h.commit();
      expect(h.pending()).toBe(0);
      h.commit();                        // a commit with nothing in flight
      expect(h.pending()).toBe(0);
      h.advance(500);
      expect(h.rendersAt.length).toBe(1);
    });

    it("grows the window with the cost of the render and caps it", () => {
      const costs: Array<[number, number]> = [[10, LIVE_COALESCE_MS], [50, 100], [150, 300], [900, LIVE_COALESCE_MAX_MS]];
      for (const [cost, win] of costs) {
        const h = harness();
        h.manual();
        h.coalescer.live();
        const t0 = h.now();
        h.advance(cost);
        h.coalescer.live();
        h.commit();
        const committedAt = h.now();
        expect(committedAt - t0).toBe(cost);
        h.advance(win - 1);
        expect(h.rendersAt.length).toBe(1);
        h.advance(1);
        expect(h.rendersAt.length).toBe(2);
        expect(h.rendersAt[1]).toBe(committedAt + win);
      }
    });

    it("still renders a lone event at once on a quiet stream, even after a slow render", () => {
      const h = harness();
      h.manual();
      h.coalescer.live();
      h.advance(300);
      h.commit();                         // window 400
      h.advance(400);                     // clear again
      h.coalescer.live();
      expect(h.rendersAt.length).toBe(2);
      expect(h.rendersAt[1]).toBe(h.now());
    });

    it("an event inside the window after a commit waits for the window's end", () => {
      const h = harness();
      h.manual();
      h.coalescer.live();
      h.advance(100);
      h.commit();                         // window 200
      const c = h.now();
      h.advance(50);
      h.coalescer.live();
      h.advance(149);
      expect(h.rendersAt.length).toBe(1);
      h.advance(1);
      expect(h.rendersAt).toEqual([c - 100, c + 200]);
    });

    it("counts a render whose commit never came as done after the fallback", () => {
      const h = harness();
      h.manual();
      h.coalescer.live();
      const t0 = h.now();
      h.advance(10);
      h.coalescer.live();                 // owed, but no commit will come
      h.advance(RENDER_IN_FLIGHT_MAX_MS - 10 - 1);
      expect(h.rendersAt).toEqual([t0]);
      h.advance(1);                       // fallback ends the render, window 400 follows
      expect(h.rendersAt).toEqual([t0]);
      h.advance(LIVE_COALESCE_MAX_MS);
      expect(h.rendersAt).toEqual([t0, t0 + RENDER_IN_FLIGHT_MAX_MS + LIVE_COALESCE_MAX_MS]);
    });

    it("a later event after the fallback window does not stall either", () => {
      const h = harness();
      h.manual();
      h.coalescer.live();
      h.advance(RENDER_IN_FLIGHT_MAX_MS + LIVE_COALESCE_MAX_MS + 10);
      h.coalescer.live();                 // stale in-flight: counted as done, window clear
      expect(h.rendersAt.length).toBe(2);
    });

    it("flush renders at once even while a render is in flight", () => {
      const h = harness();
      h.manual();
      h.coalescer.live();
      h.advance(5);
      h.coalescer.flush();
      expect(h.rendersAt.length).toBe(2);
    });
  });
});
