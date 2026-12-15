// The saved torn-off windows come back one at a time, after the main window,
// fading in (desktop/restore-sequence.mjs; main.mjs wires it).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain .mjs without types
import { FADE_MS, GAP_MS, SHOWN_CAP_MS, fadeIn, fadeSteps, restoreInSequence } from "../../../desktop/restore-sequence.mjs";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("restoreInSequence", () => {
  it("does nothing for an empty list", async () => {
    const open = vi.fn();
    await restoreInSequence([], open);
    expect(open).not.toHaveBeenCalled();
  });

  it("opens in saved order, each after the previous was shown plus the gap", async () => {
    const log: string[] = [];
    const shown: Array<() => void> = [];
    const open = (e: { id: string }) => new Promise<void>(resolve => { log.push(e.id); shown.push(resolve); });
    const done = restoreInSequence([{ id: "a" }, { id: "b" }, { id: "c" }], open);
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(log, "waits for shown").toEqual(["a"]);
    shown[0]();
    await vi.advanceTimersByTimeAsync(GAP_MS - 1);
    expect(log).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(log).toEqual(["a", "b"]);
    shown[1]();
    await vi.advanceTimersByTimeAsync(GAP_MS);
    expect(log).toEqual(["a", "b", "c"]);
    shown[2]();
    await done;
  });

  it("gives up waiting for a window after the cap", async () => {
    const log: string[] = [];
    const open = (e: { id: string }) => { log.push(e.id); return new Promise<void>(() => {}); };
    const done = restoreInSequence([{ id: "a" }, { id: "b" }], open);
    await vi.advanceTimersByTimeAsync(SHOWN_CAP_MS + GAP_MS - 1);
    expect(log).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(log).toEqual(["a", "b"]);
    await vi.advanceTimersByTimeAsync(SHOWN_CAP_MS);
    await done;
  });
});

describe("fade-in", () => {
  const fake = () => {
    const opacities: number[] = [];
    return { opacities, shows: 0, isDestroyed: () => false, setOpacity: (o: number) => { opacities.push(o); } };
  };

  it("steps up and ends at exactly 1", () => {
    const steps = fadeSteps();
    expect(steps.at(-1)).toBe(1);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    const w = fake();
    const show = vi.fn();
    fadeIn(w, show);
    expect(w.opacities).toEqual([0]);
    expect(show).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(FADE_MS + 1);
    expect(w.opacities.at(-1)).toBe(1);
    expect(w.opacities).toHaveLength(steps.length + 1);
  });

  it("skips the fade for reduced motion", () => {
    const w = fake();
    const show = vi.fn();
    fadeIn(w, show, { reducedMotion: true });
    vi.advanceTimersByTime(FADE_MS * 2);
    expect(show).toHaveBeenCalledTimes(1);
    expect(w.opacities).toEqual([]);
  });

  it("stops stepping once the window is gone", () => {
    const w = { ...fake(), destroyed: false };
    w.isDestroyed = () => w.destroyed;
    fadeIn(w, vi.fn());
    w.destroyed = true;
    vi.advanceTimersByTime(FADE_MS * 2);
    expect(w.opacities).toEqual([0]);
  });
});
