import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "./fake-react";

vi.mock("react", async () => (await import("./fake-react")).react);
const { backoffMs, useLiveRefresh, LIVE_INTERVAL_MS, LIVE_MAX_BACKOFF_MS, OPEN_REFRESH_AFTER_MS } = await import("../integrations/live-refresh");

// The suite has no DOM: a document that holds a visibility state and the
// listeners a tab's visibilitychange would call.
let visibility: "visible" | "hidden" = "visible";
const listeners = new Set<() => void>();
const fakeDocument = {
  get visibilityState() { return visibility; },
  addEventListener: (type: string, fn: () => void) => { if (type === "visibilitychange") listeners.add(fn); },
  removeEventListener: (type: string, fn: () => void) => { if (type === "visibilitychange") listeners.delete(fn); },
};
const setVisibility = (state: "visible" | "hidden") => { visibility = state; for (const fn of [...listeners]) fn(); };

interface Props { loading: boolean; loadedAt: number | null; failure: { retryAfter?: number | null } | null; resetKey: string; paused: boolean }
function open(initial: Partial<Props> = {}) {
  const trigger = vi.fn();
  let props: Props = { loading: false, loadedAt: Date.now(), failure: null, resetKey: "a", paused: false, ...initial };
  const view = mount((p: Props) => { useLiveRefresh({ trigger, ...p }); return null; }, props);
  return {
    trigger, view,
    set(next: Partial<Props>) { props = { ...props, ...next }; view.rerender(props); },
    /** A read the panel started and ended: loading goes up, then down with the outcome. */
    read(failure: Props["failure"] = null) {
      props = { ...props, loading: true }; view.rerender(props);
      props = { ...props, loading: false, failure, loadedAt: failure ? props.loadedAt : Date.now() }; view.rerender(props);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  visibility = "visible";
  listeners.clear();
  vi.stubGlobal("document", fakeDocument);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("backoffMs", () => {
  it("doubles from the interval and stops at the ceiling", () => {
    expect(backoffMs(1)).toBe(2 * LIVE_INTERVAL_MS);
    expect(backoffMs(2)).toBe(4 * LIVE_INTERVAL_MS);
    expect(backoffMs(30)).toBe(LIVE_MAX_BACKOFF_MS);
  });
  it("waits for a Retry-After that is longer, within a ceiling", () => {
    expect(backoffMs(1, { retryAfter: 300 })).toBe(300_000);
    expect(backoffMs(1, { retryAfter: 5 })).toBe(2 * LIVE_INTERVAL_MS);
    expect(backoffMs(1, { retryAfter: 999_999 })).toBe(15 * 60_000);
  });
});

describe("useLiveRefresh", () => {
  it("asks once per interval while the panel is open and the tab visible", () => {
    const h = open();
    vi.advanceTimersByTime(LIVE_INTERVAL_MS - 1);
    expect(h.trigger).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.trigger).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LIVE_INTERVAL_MS);
    expect(h.trigger).toHaveBeenCalledTimes(2);
    h.view.unmount();
  });

  it("asks nothing once the panel closes", () => {
    const h = open();
    h.view.unmount();
    vi.advanceTimersByTime(LIVE_INTERVAL_MS * 5);
    expect(h.trigger).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });

  it("asks nothing while the dialog is leaving", () => {
    const h = open();
    h.set({ paused: true });
    vi.advanceTimersByTime(LIVE_INTERVAL_MS * 3);
    expect(h.trigger).not.toHaveBeenCalled();
    h.view.unmount();
  });

  it("pauses in a hidden tab and reads again at once on coming back when the answer is old", () => {
    const h = open();
    setVisibility("hidden");
    vi.advanceTimersByTime(LIVE_INTERVAL_MS * 5);
    expect(h.trigger).not.toHaveBeenCalled();
    setVisibility("visible");
    expect(h.trigger).toHaveBeenCalledTimes(1);
    h.view.unmount();
  });

  it("does not read again on coming back when the answer is younger than the open threshold", () => {
    const h = open({ loadedAt: Date.now() });
    setVisibility("hidden");
    vi.advanceTimersByTime(OPEN_REFRESH_AFTER_MS - 2000);
    h.set({ loadedAt: Date.now() });
    setVisibility("visible");
    expect(h.trigger).not.toHaveBeenCalled();
    h.view.unmount();
  });

  it("does not stack a read on one that is out: the timer looks again later", () => {
    const h = open({ loading: true });
    vi.advanceTimersByTime(LIVE_INTERVAL_MS);
    expect(h.trigger).not.toHaveBeenCalled();
    h.set({ loading: false });
    vi.advanceTimersByTime(LIVE_INTERVAL_MS);
    expect(h.trigger).toHaveBeenCalledTimes(1);
    h.view.unmount();
  });

  it("backs off after a failed read, and starts over after one that lands", () => {
    const h = open();
    vi.advanceTimersByTime(LIVE_INTERVAL_MS);
    expect(h.trigger).toHaveBeenCalledTimes(1);
    h.read({});
    vi.advanceTimersByTime(2 * LIVE_INTERVAL_MS - 1);
    expect(h.trigger).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(h.trigger).toHaveBeenCalledTimes(2);
    h.read({});
    vi.advanceTimersByTime(4 * LIVE_INTERVAL_MS - 1);
    expect(h.trigger).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(h.trigger).toHaveBeenCalledTimes(3);
    h.read(null);
    vi.advanceTimersByTime(LIVE_INTERVAL_MS);
    expect(h.trigger).toHaveBeenCalledTimes(4);
    h.view.unmount();
  });

  it("honours Retry-After from a rate limit, and a return to the tab does not skip it", () => {
    const h = open();
    vi.advanceTimersByTime(LIVE_INTERVAL_MS);
    h.read({ retryAfter: 600 });
    setVisibility("hidden");
    setVisibility("visible");
    expect(h.trigger).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(600_000 - 1);
    expect(h.trigger).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(h.trigger).toHaveBeenCalledTimes(2);
    h.view.unmount();
  });

  it("starts the countdown over when the project, board or query on show changes", () => {
    const h = open();
    vi.advanceTimersByTime(LIVE_INTERVAL_MS - 10_000);
    h.set({ resetKey: "b" });
    vi.advanceTimersByTime(LIVE_INTERVAL_MS - 1);
    expect(h.trigger).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.trigger).toHaveBeenCalledTimes(1);
    h.view.unmount();
  });
});
