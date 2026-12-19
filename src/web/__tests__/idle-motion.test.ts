// A window nobody is looking at holds its endless loops still, and lets them go
// on from where they stood the moment somebody looks again. Everything with an
// end, everything already paused, and everything its own component took back
// meanwhile is left alone.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endless, IDLE_RESCAN_MS, IDLE_SETTLE_MS, startIdleMotion } from "../idle-motion";

type State = "running" | "paused" | "idle" | "finished";

/** The parts of a Web Animation the controller reads and calls. */
class FakeAnimation {
  playState: State;
  pending = false;
  currentTime: number | null;
  pauses = 0;
  plays = 0;
  constructor(public iterations: number, state: State = "running", time: number | null = 120) {
    this.playState = state;
    this.currentTime = time;
  }
  get effect() {
    return { getTiming: () => ({ iterations: this.iterations }) };
  }
  pause() {
    this.pauses++;
    this.playState = "paused";
    // What a real pending pause can do: land a little later than asked.
    if (this.currentTime !== null) this.currentTime += 16;
  }
  play() {
    this.plays++;
    this.playState = "running";
  }
}

function harness() {
  const animations: FakeAnimation[] = [];
  const listeners = new Map<string, Set<() => void>>();
  const on = (type: string, fn: () => void) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type)!.add(fn);
  };
  const off = (type: string, fn: () => void) => listeners.get(type)?.delete(fn);
  const fire = (type: string) => { for (const fn of [...(listeners.get(type) ?? [])]) fn(); };
  const doc = {
    visibilityState: "visible",
    focused: true,
    hasFocus() { return this.focused; },
    getAnimations: () => animations as unknown as Animation[],
    addEventListener: on,
    removeEventListener: off,
  };
  const win = {
    addEventListener: on,
    removeEventListener: off,
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: ReturnType<typeof setTimeout> | number | undefined) => clearTimeout(id as ReturnType<typeof setTimeout>),
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setTimeout> | number | undefined) => clearInterval(id as ReturnType<typeof setTimeout>),
  };
  const blur = () => { doc.focused = false; fire("blur"); };
  const focus = () => { doc.focused = true; fire("focus"); };
  const hide = () => { doc.visibilityState = "hidden"; fire("visibilitychange"); };
  const show = () => { doc.visibilityState = "visible"; fire("visibilitychange"); };
  const listening = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);
  const start = (animation: FakeAnimation) => { animations.push(animation); fire("animationstart"); };
  return { animations, doc, win, blur, focus, hide, show, listening, start };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("idle motion", () => {
  it("holds endless loops still once the window has been out of sight a moment, where they stood", () => {
    const h = harness();
    const loop = new FakeAnimation(Infinity);
    const once = new FakeAnimation(1);
    h.animations.push(loop, once);
    const stop = startIdleMotion(h.doc, h.win);
    expect(loop.pauses).toBe(0);

    h.blur();
    vi.advanceTimersByTime(IDLE_SETTLE_MS - 1);
    expect(loop.playState).toBe("running");
    vi.advanceTimersByTime(1);
    expect(loop.playState).toBe("paused");
    expect(loop.currentTime).toBe(120);
    expect(once.pauses).toBe(0);
    stop();
  });

  it("lets them go on the moment somebody looks again", () => {
    const h = harness();
    const loop = new FakeAnimation(Infinity);
    h.animations.push(loop);
    const stop = startIdleMotion(h.doc, h.win);
    h.blur();
    vi.advanceTimersByTime(IDLE_SETTLE_MS);
    h.focus();
    expect(loop.playState).toBe("running");
    expect(loop.plays).toBe(1);
    stop();
  });

  it("does not stop anything for a blur that is over within the settle time", () => {
    const h = harness();
    const loop = new FakeAnimation(Infinity);
    h.animations.push(loop);
    const stop = startIdleMotion(h.doc, h.win);
    h.blur();
    vi.advanceTimersByTime(IDLE_SETTLE_MS / 2);
    h.focus();
    vi.advanceTimersByTime(IDLE_SETTLE_MS * 4);
    expect(loop.pauses).toBe(0);
    stop();
  });

  it("counts a hidden window as not looked at even when it holds the keyboard", () => {
    const h = harness();
    const loop = new FakeAnimation(Infinity);
    h.animations.push(loop);
    const stop = startIdleMotion(h.doc, h.win);
    h.hide();
    vi.advanceTimersByTime(IDLE_SETTLE_MS);
    expect(loop.playState).toBe("paused");
    h.show();
    expect(loop.playState).toBe("running");
    stop();
  });

  it("does not scan the document's animations while the page is hidden, and loses nothing on return", () => {
    const h = harness();
    const stop = startIdleMotion(h.doc, h.win);
    h.hide();
    vi.advanceTimersByTime(IDLE_SETTLE_MS);
    const scan = vi.spyOn(h.doc, "getAnimations");
    const loop = new FakeAnimation(Infinity);
    h.start(loop);
    vi.advanceTimersByTime(IDLE_RESCAN_MS * 3);
    expect(scan).not.toHaveBeenCalled();
    expect(loop.pauses).toBe(0);
    h.show();
    expect(loop.playState).toBe("running");
    // Shown again but not looked at: the next round holds what began meanwhile.
    h.doc.focused = false;
    h.blur();
    vi.advanceTimersByTime(IDLE_SETTLE_MS + IDLE_RESCAN_MS);
    expect(loop.playState).toBe("paused");
    stop();
  });

  it("starts out still when the window opens behind another one", () => {
    const h = harness();
    h.doc.focused = false;
    const loop = new FakeAnimation(Infinity);
    h.animations.push(loop);
    const stop = startIdleMotion(h.doc, h.win);
    vi.advanceTimersByTime(IDLE_SETTLE_MS);
    expect(loop.playState).toBe("paused");
    stop();
  });

  it("catches a loop that started after the window went still", () => {
    const h = harness();
    const stop = startIdleMotion(h.doc, h.win);
    h.blur();
    vi.advanceTimersByTime(IDLE_SETTLE_MS);
    const late = new FakeAnimation(Infinity);
    h.animations.push(late);
    vi.advanceTimersByTime(IDLE_RESCAN_MS);
    expect(late.playState).toBe("paused");
    h.focus();
    expect(late.playState).toBe("running");
    stop();
  });

  it("holds a loop that starts while nobody looks at once, without waiting for the next round", () => {
    const h = harness();
    const stop = startIdleMotion(h.doc, h.win);
    h.blur();
    vi.advanceTimersByTime(IDLE_SETTLE_MS);
    const flowing = new FakeAnimation(Infinity);
    const burst = new FakeAnimation(1);
    h.start(flowing);
    h.start(burst);
    vi.advanceTimersByTime(0);
    expect(flowing.playState).toBe("paused");
    expect(flowing.pauses).toBe(1);
    expect(burst.pauses).toBe(0);
    h.focus();
    expect(flowing.playState).toBe("running");
    stop();
  });

  it("leaves a loop that starts while somebody looks alone", () => {
    const h = harness();
    const stop = startIdleMotion(h.doc, h.win);
    const flowing = new FakeAnimation(Infinity);
    h.start(flowing);
    vi.advanceTimersByTime(IDLE_RESCAN_MS);
    expect(flowing.pauses).toBe(0);
    // and within the settle time of a blur, too
    h.blur();
    h.start(new FakeAnimation(Infinity));
    vi.advanceTimersByTime(IDLE_SETTLE_MS - 1);
    expect(h.animations.every(a => a.pauses === 0)).toBe(true);
    stop();
  });

  it("leaves alone a loop its own component already paused, and does not start it on return", () => {
    const h = harness();
    const paused = new FakeAnimation(Infinity, "paused");
    h.animations.push(paused);
    const stop = startIdleMotion(h.doc, h.win);
    h.blur();
    vi.advanceTimersByTime(IDLE_SETTLE_MS);
    h.focus();
    expect(paused.pauses).toBe(0);
    expect(paused.plays).toBe(0);
    expect(paused.playState).toBe("paused");
    stop();
  });

  it("does not bring back a loop its element dropped while the window was still", () => {
    const h = harness();
    const edge = new FakeAnimation(Infinity);
    h.animations.push(edge);
    const stop = startIdleMotion(h.doc, h.win);
    h.blur();
    vi.advanceTimersByTime(IDLE_SETTLE_MS);
    // The agent went idle: its edge lost the flowing class and the browser cancelled the loop.
    edge.playState = "idle";
    h.animations.splice(0, 1);
    vi.advanceTimersByTime(IDLE_RESCAN_MS);
    h.focus();
    expect(edge.plays).toBe(0);
    expect(edge.playState).toBe("idle");
    stop();
  });

  it("does not pause twice a loop it already holds", () => {
    const h = harness();
    const loop = new FakeAnimation(Infinity);
    h.animations.push(loop);
    const stop = startIdleMotion(h.doc, h.win);
    h.blur();
    vi.advanceTimersByTime(IDLE_SETTLE_MS + IDLE_RESCAN_MS * 3);
    expect(loop.pauses).toBe(1);
    expect(loop.currentTime).toBe(120);
    stop();
  });

  it("stops listening and lets every held loop go when stopped", () => {
    const h = harness();
    const loop = new FakeAnimation(Infinity);
    h.animations.push(loop);
    const stop = startIdleMotion(h.doc, h.win);
    expect(h.listening()).toBe(4);
    h.blur();
    vi.advanceTimersByTime(IDLE_SETTLE_MS);
    stop();
    expect(loop.playState).toBe("running");
    expect(h.listening()).toBe(0);
    h.blur();
    vi.advanceTimersByTime(IDLE_SETTLE_MS + IDLE_RESCAN_MS);
    expect(loop.pauses).toBe(1);
  });

  it("does nothing in a browser without getAnimations", () => {
    const h = harness();
    const doc = { ...h.doc, getAnimations: undefined };
    const stop = startIdleMotion(doc, h.win);
    expect(h.listening()).toBe(0);
    expect(() => stop()).not.toThrow();
  });

  it("tells an endless animation from one with an end", () => {
    expect(endless(new FakeAnimation(Infinity) as unknown as Animation)).toBe(true);
    expect(endless(new FakeAnimation(3) as unknown as Animation)).toBe(false);
    expect(endless({ effect: null } as unknown as Animation)).toBe(false);
  });
});
