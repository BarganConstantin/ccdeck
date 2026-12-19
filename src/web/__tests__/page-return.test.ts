// The page's one "return": focus and visibilitychange of the same coming-back
// count once, subscribers run in order a beat apart, a page hidden again
// drops the rest, and the listeners live only while somebody is subscribed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onPageReturn, resetPageReturnForTest, RETURN_COALESCE_MS, returnQueued, RETURN_SPACING_MS } from "../page-return";

const listeners = new Map<string, Set<() => void>>();
let visibility: "visible" | "hidden";
const on = (type: string, fn: () => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); };
const off = (type: string, fn: () => void) => { listeners.get(type)?.delete(fn); };
const fire = (type: string) => { for (const fn of [...(listeners.get(type) ?? [])]) fn(); };
const count = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);
const hide = () => { visibility = "hidden"; fire("visibilitychange"); };
const show = () => { visibility = "visible"; fire("visibilitychange"); };
const focus = () => fire("focus");

beforeEach(() => {
  vi.useFakeTimers();
  listeners.clear();
  visibility = "visible";
  vi.stubGlobal("window", { addEventListener: on, removeEventListener: off });
  vi.stubGlobal("document", {
    get visibilityState() { return visibility; },
    addEventListener: on,
    removeEventListener: off,
  });
  resetPageReturnForTest();
});
afterEach(() => {
  resetPageReturnForTest();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("page return", () => {
  it("counts the focus and the visibilitychange of one return once", async () => {
    const run = vi.fn();
    onPageReturn(run);
    hide();
    show();
    focus();
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * 5);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("counts a focus after the window was merely covered (the page stayed visible)", async () => {
    const run = vi.fn();
    onPageReturn(run);
    focus();
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("counts the next return once the first one has settled", async () => {
    const run = vi.fn();
    onPageReturn(run);
    focus();
    await vi.advanceTimersByTimeAsync(RETURN_COALESCE_MS + 1);
    focus();
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("ignores a focus while the page is hidden", async () => {
    const run = vi.fn();
    onPageReturn(run);
    hide();
    focus();
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * 3);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs by order, ties in the order they subscribed", async () => {
    const seen: string[] = [];
    onPageReturn(() => seen.push("late"), { order: 50 });
    onPageReturn(() => seen.push("first-tie"), { order: 10 });
    onPageReturn(() => seen.push("early"), { order: 1 });
    onPageReturn(() => seen.push("second-tie"), { order: 10 });
    show();
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * 10);
    expect(seen).toEqual(["early", "first-tie", "second-tie", "late"]);
  });

  it("runs one function handed in twice once a return, and again on the next", async () => {
    // Two readers of one store hand in the store's one wake: one read, not
    // two a beat apart.
    const wake = vi.fn();
    const other = vi.fn();
    const stopA = onPageReturn(wake, { order: 30 });
    onPageReturn(wake, { order: 30 });
    onPageReturn(other, { order: 40 });
    hide();
    show();
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * 5);
    expect(wake).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
    // One reader letting go leaves the other subscribed.
    stopA();
    await vi.advanceTimersByTimeAsync(RETURN_COALESCE_MS);
    hide();
    show();
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * 5);
    expect(wake).toHaveBeenCalledTimes(2);
  });

  it("says a subscriber waits its turn from the return until it runs", async () => {
    const a = vi.fn();
    const b = vi.fn();
    const stranger = () => {};
    onPageReturn(a, { order: 1 });
    onPageReturn(b, { order: 2 });
    expect(returnQueued(a)).toBe(false);
    hide();
    show();
    expect([returnQueued(a), returnQueued(b), returnQueued(stranger)]).toEqual([true, true, false]);
    await vi.advanceTimersByTimeAsync(0);
    expect(a).toHaveBeenCalledTimes(1);
    expect([returnQueued(a), returnQueued(b)]).toEqual([false, true]);
    // Hidden again before its turn: nothing waits any more.
    hide();
    expect(returnQueued(b)).toBe(false);
  });

  it("spaces the subscribers out, never all in one moment", async () => {
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) onPageReturn(() => seen.push(i), { order: i });
    show();
    expect(seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([0]);
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS - 1);
    expect(seen).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS);
    expect(seen).toEqual([0, 1, 2]);
  });

  it("drops the rest when the page is hidden again, and they run on the next return", async () => {
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) onPageReturn(() => seen.push(i), { order: i });
    show();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([0]);
    hide();
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * 5);
    expect(seen).toEqual([0]);
    show();
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * 5);
    expect(seen).toEqual([0, 0, 1, 2]);
  });

  it("does not run one that unsubscribed while waiting its turn", async () => {
    const a = vi.fn();
    const b = vi.fn();
    onPageReturn(a, { order: 1 });
    const stopB = onPageReturn(b, { order: 2 });
    show();
    await vi.advanceTimersByTimeAsync(0);
    stopB();
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * 3);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
  });

  it("keeps going when one subscriber throws", async () => {
    const after = vi.fn();
    onPageReturn(() => { throw new Error("boom"); }, { order: 1 });
    onPageReturn(after, { order: 2 });
    const errors: unknown[] = [];
    const catcher = (e: unknown) => errors.push(e);
    process.on("uncaughtException", catcher);
    show();
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * 3);
    await Promise.resolve();
    process.off("uncaughtException", catcher);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("skips an afterHidden subscriber for a focus alone, runs it after the page was hidden", async () => {
    const plain = vi.fn();
    const hiddenOnly = vi.fn();
    onPageReturn(plain, { order: 1 });
    onPageReturn(hiddenOnly, { order: 2, afterHidden: true });
    focus();
    await vi.advanceTimersByTimeAsync(RETURN_COALESCE_MS + RETURN_SPACING_MS * 3);
    expect([plain.mock.calls.length, hiddenOnly.mock.calls.length]).toEqual([1, 0]);
    hide();
    show();
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * 3);
    expect([plain.mock.calls.length, hiddenOnly.mock.calls.length]).toEqual([2, 1]);
  });

  it("installs the two listeners with the first subscriber and removes them with the last", () => {
    expect(count()).toBe(0);
    const stopA = onPageReturn(() => {});
    const stopB = onPageReturn(() => {});
    expect(listeners.get("focus")?.size).toBe(1);
    expect(listeners.get("visibilitychange")?.size).toBe(1);
    stopA();
    expect(count()).toBe(2);
    stopA();
    expect(count()).toBe(2);
    stopB();
    expect(count()).toBe(0);
  });
});
