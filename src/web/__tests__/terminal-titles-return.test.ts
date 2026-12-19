// Three parts of the page use the terminal names (the list, the tabs, the
// stage). When the window comes back they make ONE request between them, not
// three, and the page's listeners go with the last one.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);

import { flush, mount } from "./fake-react";
import { resetPageReturnForTest, RETURN_SPACING_MS } from "../page-return";
import { resetTerminalTitlesForTest, useTerminalTitles } from "../shell-titles";

const listeners = new Map<string, Set<() => void>>();
let visibility = "visible";
let asked = 0;
const on = (type: string, fn: () => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); };
const off = (type: string, fn: () => void) => { listeners.get(type)?.delete(fn); };
const fire = (type: string) => { for (const fn of [...(listeners.get(type) ?? [])]) fn(); };
const count = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);

beforeEach(() => {
  vi.useFakeTimers();
  listeners.clear();
  visibility = "visible";
  asked = 0;
  vi.stubGlobal("window", { addEventListener: on, removeEventListener: off });
  vi.stubGlobal("document", { get visibilityState() { return visibility; }, addEventListener: on, removeEventListener: off });
  vi.stubGlobal("fetch", async () => { asked++; return { ok: true, json: async () => ({ ok: true, names: {} }) }; });
  resetPageReturnForTest();
  resetTerminalTitlesForTest();
});
afterEach(() => {
  resetPageReturnForTest();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useTerminalTitles on the window's return", () => {
  it("asks the deck once per return however many consumers are mounted", async () => {
    const views = [mount(() => useTerminalTitles(), {}), mount(() => useTerminalTitles(), {}), mount(() => useTerminalTitles(), {})];
    await flush();
    expect(asked, "the first read of the page").toBe(1);
    expect(listeners.get("focus")?.size).toBe(1);
    expect(listeners.get("visibilitychange")?.size).toBe(1);
    fire("visibilitychange");
    fire("focus");
    await vi.advanceTimersByTimeAsync(RETURN_SPACING_MS * 3);
    expect(asked, "one request for the return").toBe(2);
    views[0].unmount();
    views[1].unmount();
    expect(count(), "still used by one").toBe(2);
    views[2].unmount();
    expect(count(), "nobody left").toBe(0);
  });
});
