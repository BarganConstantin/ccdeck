// Panes coming back with the page take turns, one per frame, the one with the
// keyboard first (pane-return.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { paneTurn, paneTurnsWaiting } from "../pane-return";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

const frame = () => vi.advanceTimersByTime(17);

describe("panes coming back with the page", () => {
  it("run one per frame, in the order they came, never all in one task", () => {
    const ran: string[] = [];
    paneTurn(() => false, () => ran.push("a"));
    paneTurn(() => false, () => ran.push("b"));
    paneTurn(() => false, () => ran.push("c"));
    expect(ran, "nothing in the instant the page came back").toEqual([]);
    frame();
    expect(ran).toEqual(["a"]);
    frame();
    expect(ran).toEqual(["a", "b"]);
    frame();
    expect(ran).toEqual(["a", "b", "c"]);
    expect(paneTurnsWaiting()).toBe(0);
  });

  it("the pane with the keyboard goes first, wherever it stands in the line", () => {
    const ran: string[] = [];
    paneTurn(() => false, () => ran.push("a"));
    paneTurn(() => false, () => ran.push("b"));
    paneTurn(() => true, () => ran.push("typed-in"));
    frame();
    expect(ran).toEqual(["typed-in"]);
    frame();
    frame();
    expect(ran).toEqual(["typed-in", "a", "b"]);
  });

  it("a turn taken back does not run, and the rest still do", () => {
    const ran: string[] = [];
    paneTurn(() => false, () => ran.push("a"));
    const cancel = paneTurn(() => false, () => ran.push("b"));
    paneTurn(() => false, () => ran.push("c"));
    cancel();
    frame();
    frame();
    frame();
    expect(ran).toEqual(["a", "c"]);
  });

  it("a pane that throws leaves the others to come back", () => {
    const ran: string[] = [];
    paneTurn(() => { throw new Error("gone"); }, () => { throw new Error("broken"); });
    paneTurn(() => false, () => ran.push("b"));
    frame();
    frame();
    expect(ran).toEqual(["b"]);
  });

  it("the last turn taken back leaves no frame waiting", () => {
    const cancel = paneTurn(() => false, () => {});
    cancel();
    expect(paneTurnsWaiting()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
