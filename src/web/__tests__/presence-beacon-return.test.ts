// The presence beacon on a window that comes back: one "looking" for the
// return, sent in line with the page's other returns, and the way out still
// told at once. Two sends for one return were measured in the return A/B.
import "./web-globals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { onPageReturn, resetPageReturnForTest, RETURN_ORDER, RETURN_SPACING_MS } from "../page-return";
import { PRESENCE_BEAT_MS } from "../presence";
import { usePresenceBeacon } from "../use-presence-beacon";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const listeners = new Map<string, Set<() => void>>();
const on = (type: string, fn: () => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); };
const off = (type: string, fn: () => void) => { listeners.get(type)?.delete(fn); };
const fire = (type: string) => { for (const fn of [...(listeners.get(type) ?? [])]) fn(); };
let visibility: "visible" | "hidden" = "visible";
let focused = true;
const sent: boolean[] = [];

let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  listeners.clear();
  sent.length = 0;
  visibility = "visible";
  focused = true;
  vi.stubGlobal("window", {
    HTMLIFrameElement: class {},
    addEventListener: on,
    removeEventListener: off,
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
    location: { search: "" },
  });
  vi.stubGlobal("document", {
    get visibilityState() { return visibility; },
    hasFocus: () => focused,
    addEventListener: on,
    removeEventListener: off,
  });
  vi.stubGlobal("fetch", (_url: string, init: { body: string }) => {
    sent.push((JSON.parse(init.body) as { looking: boolean }).looking);
    return Promise.resolve({ ok: true });
  });
  resetPageReturnForTest();
  const container = {
    nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: null, textContent: "", addEventListener() {}, removeEventListener() {},
  };
  root = createRoot(container as unknown as Element);
});
afterEach(() => {
  act(() => root.unmount());
  resetPageReturnForTest();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Beacon() { usePresenceBeacon(); return null; }

describe("the presence beacon on a return", () => {
  it("tells the way out at once and the return once, in line", async () => {
    act(() => { root.render(createElement(Beacon)); });
    expect(sent).toEqual([true]);

    visibility = "hidden"; focused = false;
    fire("blur");
    fire("visibilitychange");
    expect(sent).toEqual([true, false]);

    visibility = "visible"; focused = true;
    fire("visibilitychange");
    fire("focus");
    // Nothing in the very moment the window comes back.
    expect(sent).toEqual([true, false]);
    await act(async () => { await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * (RETURN_ORDER.presence / 10 + 2)); });
    expect(sent).toEqual([true, false, true]);
  });

  it("leaves a beat that lands while the return waits in line to the return", async () => {
    // Two reads ahead of presence in the line, so its turn comes 200 ms in.
    onPageReturn(() => {}, { order: 10 });
    onPageReturn(() => {}, { order: 20 });
    act(() => { root.render(createElement(Beacon)); });
    visibility = "hidden"; focused = false;
    fire("blur");
    fire("visibilitychange");
    expect(sent).toEqual([true, false]);
    // Shown 50 ms before the next beat: the beat lands while presence waits.
    await act(async () => { await vi.advanceTimersByTimeAsync(PRESENCE_BEAT_MS - 50); });
    visibility = "visible"; focused = true;
    fire("visibilitychange");
    fire("focus");
    await act(async () => { await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * 3); });
    expect(sent).toEqual([true, false, true]);
    // The next beat, with no return under way, says so as always.
    await act(async () => { await vi.advanceTimersByTimeAsync(PRESENCE_BEAT_MS); });
    expect(sent).toEqual([true, false, true, true]);
  });
});
