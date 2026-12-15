// The page's one read of the deck's prefs, made again until the deck answers
// (use-prefs-read.ts). At start-up the page can load before the deck answers
// anything; a read that got nothing was never made again, so the Command
// Panel's switch stayed unknown and a Workspace window drew the Board.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);
vi.mock("../muted-sessions", () => ({ loadMuted: vi.fn() }));
vi.mock("../notify-wait", () => ({ loadNotifyWait: vi.fn() }));

import { mount } from "./fake-react";
import { PREFS_RETRY_MS, prefsReadAgain, prefsRetryWait, usePrefsRead } from "../use-prefs-read";

type Loaders = Parameters<typeof usePrefsRead>[0];

function loaders(): Loaders & { [K in keyof Loaders]-?: ReturnType<typeof vi.fn> } {
  return {
    loadAutoRestartPrefs: vi.fn(),
    loadNotifyPrefs: vi.fn(),
    loadReportsPrefs: vi.fn(),
    loadTerminalPrefs: vi.fn(),
    loadAccountPrefs: vi.fn(),
  } as never;
}

function Harness(props: Loaders) {
  usePrefsRead(props);
  return null;
}

const answer = { ok: true, terminalOn: true };
const okResponse = () => ({ ok: true, status: 200, json: async () => answer });
const status = (code: number) => ({ ok: false, status: code, json: async () => ({}) });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("which reads are made again", () => {
  it("no answer at all, and the deck's own trouble; a 4xx is an answer", () => {
    expect(prefsReadAgain(null)).toBe(true);
    expect(prefsReadAgain(500)).toBe(true);
    expect(prefsReadAgain(502)).toBe(true);
    expect(prefsReadAgain(503)).toBe(true);
    expect(prefsReadAgain(401)).toBe(false);
    expect(prefsReadAgain(403)).toBe(false);
    expect(prefsReadAgain(404)).toBe(false);
  });

  it("waits sooner first, then the last wait repeats", () => {
    expect(PREFS_RETRY_MS).toEqual([500, 1000, 2000, 3000]);
    expect([0, 1, 2, 3, 4, 9].map(prefsRetryWait)).toEqual([500, 1000, 2000, 3000, 3000, 3000]);
  });
});

describe("usePrefsRead", () => {
  it("reads again after no answer and after a 503, and hands the answer over once", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(status(503))
      .mockResolvedValueOnce(okResponse());
    const l = loaders();
    mount(Harness, l);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(l.loadTerminalPrefs).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(PREFS_RETRY_MS[0]);
    expect(fetchMock, "read again after no answer").toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(PREFS_RETRY_MS[1]);
    expect(fetchMock, "read again after the deck's 503").toHaveBeenCalledTimes(3);
    expect(l.loadTerminalPrefs).toHaveBeenCalledTimes(1);
    expect(l.loadTerminalPrefs).toHaveBeenCalledWith(answer);
    expect(l.loadAutoRestartPrefs).toHaveBeenCalledTimes(1);
    expect(l.loadAccountPrefs).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock, "an answer ends the reading").toHaveBeenCalledTimes(3);
  });

  it("reads once when the deck answers at once", async () => {
    fetchMock.mockResolvedValue(okResponse());
    const l = loaders();
    mount(Harness, l);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(l.loadTerminalPrefs).toHaveBeenCalledTimes(1);
  });

  it("does not ask again after a 4xx", async () => {
    fetchMock.mockResolvedValue(status(401));
    const l = loaders();
    mount(Harness, l);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(l.loadTerminalPrefs).not.toHaveBeenCalled();
  });

  it("keeps asking every few seconds while the deck is down, and stops when the page goes", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const l = loaders();
    const view = mount(Harness, l);
    // 0, +500, +1000, +2000, then every 3000: by 15.5 s, 0.5+1+2 = 3.5 s then 4 more.
    await vi.advanceTimersByTimeAsync(15_500);
    expect(fetchMock).toHaveBeenCalledTimes(8);
    view.unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock, "a page that went asks nothing more").toHaveBeenCalledTimes(8);
  });
});
