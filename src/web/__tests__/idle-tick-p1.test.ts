// An idle deck renders nothing (perf P1).
//
// The board used to `setNow` every 250 ms and hand `now` to the graph, the
// list rows and the stage, so every window rebuilt the whole deck four times a
// second whatever had happened. These run the replacements, with timers that
// are faked: the sweep that renders only when it changed something, the
// one-shot for the moment a card's exit fade ends, the clocks that render when
// their words change, the board's clocks that stop while it is hidden, and the
// chime context that suspends while it is idle and resumes before a chime.
import "./web-globals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useCallback, useReducer, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const sweep = vi.hoisted(() => ({ changed: [] as boolean[], calls: 0 }));
vi.mock("../prune", () => ({
  sweepTick: () => ({ changed: sweep.changed[sweep.calls++] ?? false, forgotten: [] }),
}));

import { EXIT_ANIM_MS, exitedCount } from "../visibility";
import { nextExitDeadline, SWEEP_MS, useBoardTick } from "../use-board-tick";
import { useTimeSignature } from "../use-time-signature";
import { useNowWhen } from "../use-now";
import { BoardHiddenContext, useBoardNow } from "../board-hidden";
import { createChimePlayer, IDLE_SUSPEND_MS } from "../chime-player";
import { stageTimeSignature } from "../components/terminal/stage-board";
import type { GraphState } from "../reducer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
  sweep.changed = []; sweep.calls = 0;
  // No DOM in this suite: a container with nothing to draw, as board-flow-stable-props does.
  vi.stubGlobal("window", {
    HTMLIFrameElement: class {},
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
  });
  const container = {
    nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: null, textContent: "", addEventListener() {}, removeEventListener() {},
  };
  root = createRoot(container as unknown as Element);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const mount = (node: ReactNode) => act(() => { root.render(node as never); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

function fakeState(agents: Array<{ id: string; exitAt?: number }>): { current: GraphState } {
  return { current: { agents: new Map(agents.map(a => [a.id, a])), revision: 1 } as unknown as GraphState };
}

describe("the exit deadline", () => {
  it("is the end of the soonest fade still to come", () => {
    expect(nextExitDeadline([{}, { exitAt: 1000 }, { exitAt: 500 }], 400)).toBe(500 + EXIT_ANIM_MS + 1);
    expect(nextExitDeadline([{ exitAt: 100 }], 100 + EXIT_ANIM_MS + 5)).toBeNull();
    expect(nextExitDeadline([{}], 0)).toBeNull();
  });
  it("counts the cards past it, which is what the memos key on instead of a clock", () => {
    const s = fakeState([{ id: "a", exitAt: 0 }, { id: "b" }, { id: "c", exitAt: 1000 }]);
    expect(exitedCount(s.current, EXIT_ANIM_MS + 1)).toBe(1);
    expect(exitedCount(s.current, 1000 + EXIT_ANIM_MS + 1)).toBe(2);
  });
});

describe("the board's sweep", () => {
  function Probe(p: { state: { current: GraphState }; rerender: () => void; onRender: () => void }) {
    p.onRender();
    useBoardTick({
      stateRef: p.state, rerender: p.rerender, pruneSelectionToBoard: () => {},
      setContextFor: () => {}, setSummaryFor: () => {},
    });
    return null;
  }

  it("neither renders nor asks for a render while nothing changes", () => {
    const rerender = vi.fn(); const onRender = vi.fn();
    mount(createElement(Probe, { state: fakeState([{ id: "a" }]), rerender, onRender }));
    tick(60_000);
    expect(sweep.calls).toBeGreaterThanOrEqual(60_000 / SWEEP_MS - 1);
    expect(rerender).not.toHaveBeenCalled();
    expect(onRender).toHaveBeenCalledTimes(1);
  });

  it("renders once, on the sweep that changed something", () => {
    sweep.changed = [false, false, true];
    const rerender = vi.fn();
    mount(createElement(Probe, { state: fakeState([]), rerender, onRender: () => {} }));
    tick(SWEEP_MS * 2);
    expect(rerender).not.toHaveBeenCalled();
    tick(SWEEP_MS);
    expect(rerender).toHaveBeenCalledTimes(1);
    tick(SWEEP_MS * 5);
    expect(rerender).toHaveBeenCalledTimes(1);
  });

  it("renders once at the end of a card's exit fade, and not before", () => {
    const rerender = vi.fn();
    const exitAt = Date.now();
    mount(createElement(Probe, { state: fakeState([{ id: "a", exitAt }]), rerender, onRender: () => {} }));
    tick(EXIT_ANIM_MS);
    expect(rerender).not.toHaveBeenCalled();
    tick(2);
    expect(rerender).toHaveBeenCalledTimes(1);
    tick(10_000);
    expect(rerender).toHaveBeenCalledTimes(1);
  });

  it("gives each of two cards leaving in one revision its own render", () => {
    const calls: number[] = [];
    const t0 = Date.now();
    const state = fakeState([{ id: "a", exitAt: t0 }, { id: "b", exitAt: t0 + 400 }]);
    function Host() {
      // Stable, as App's rerender is: a fresh callback each render would re-arm the timer by itself.
      const [, bump] = useReducer((n: number) => n + 1, 0);
      const rerender = useCallback(() => { calls.push(Date.now() - t0); bump(); }, []);
      return createElement(Probe, { state, rerender, onRender: () => {} });
    }
    mount(createElement(Host));
    tick(EXIT_ANIM_MS + 2);
    expect(calls).toEqual([EXIT_ANIM_MS + 1]);
    tick(400);
    expect(calls).toEqual([EXIT_ANIM_MS + 1, 400 + EXIT_ANIM_MS + 1]);
    tick(10_000);
    expect(calls).toHaveLength(2);
  });
});

describe("a clock that renders when its words change", () => {
  function Age(p: { since: number; onRender: () => void }) {
    p.onRender();
    useTimeSignature(now => `${Math.floor((now - p.since) / 60_000)}m`);
    return null;
  }
  it("renders once a minute for a row that says minutes, not once a second", () => {
    const onRender = vi.fn();
    mount(createElement(Age, { since: Date.now(), onRender }));
    expect(onRender).toHaveBeenCalledTimes(1);
    tick(59_000);
    expect(onRender).toHaveBeenCalledTimes(1);
    tick(2_000);
    expect(onRender).toHaveBeenCalledTimes(2);
  });
});

describe("the stage's words", () => {
  it("are nothing at all on a deck with nobody waiting and no session, however long it sits", () => {
    const agents = new Map() as never;
    expect(stageTimeSignature(agents, [], Date.now())).toBe("");
    expect(stageTimeSignature(agents, [], Date.now() + 3_600_000)).toBe("");
  });
  it("move each second for a session that is waiting on you, which is what its count needs", () => {
    const waiting = [{ id: "w", waiting: { since: Date.now() } }] as never;
    const agents = new Map() as never;
    const a = stageTimeSignature(agents, waiting, Date.now());
    expect(stageTimeSignature(agents, waiting, Date.now() + 1000)).not.toBe(a);
  });
});

describe("the stage's words under a clock that moves between two reads (React #185)", () => {
  /** A root with a call open since `startedAt`: its seconds print as "<n>ms" in the first second. */
  const working = (startedAt: number) => new Map([["r", {
    id: "r", sessionId: "s", kind: "root", state: "active", prompts: ["go"], firstPrompt: "go",
    tools: [{ id: "t", name: "Bash", input: { command: "ls" }, startedAt }], children: [],
  }]]) as never;
  it("is one value for a call under a second old, not one per millisecond", () => {
    const t0 = Date.now();
    const agents = working(t0);
    expect(stageTimeSignature(agents, [], t0 + 11)).toBe(stageTimeSignature(agents, [], t0 + 12));
    expect(stageTimeSignature(agents, [], t0 + 999)).not.toBe(stageTimeSignature(agents, [], t0 + 1000));
  });
  it("mounts and settles when the clock is a millisecond later on every read", () => {
    const t0 = Date.now();
    const agents = working(t0);
    let n = 0;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => t0 + 5 + n++);
    function Stage() { useTimeSignature(now => stageTimeSignature(agents, [], now)); return null; }
    expect(() => mount(createElement(Stage))).not.toThrow();
    spy.mockRestore();
  });
});

describe("the clocks that stop while there is nothing to count", () => {
  function Hidden(p: { onRender: () => void }) { p.onRender(); useBoardNow(1000); return null; }
  it("the board's clocks run when it is shown and stop when it is hidden", () => {
    const onRender = vi.fn();
    mount(createElement(BoardHiddenContext.Provider, { value: true }, createElement(Hidden, { onRender })));
    expect(vi.getTimerCount()).toBe(0);
    tick(5000);
    expect(onRender).toHaveBeenCalledTimes(1);
    mount(createElement(BoardHiddenContext.Provider, { value: false }, createElement(Hidden, { onRender })));
    expect(vi.getTimerCount()).toBe(1);
    const before = onRender.mock.calls.length;
    for (let i = 0; i < 3; i++) tick(1000);
    expect(onRender.mock.calls.length).toBe(before + 3);
    mount(createElement(BoardHiddenContext.Provider, { value: true }, createElement(Hidden, { onRender })));
    expect(vi.getTimerCount()).toBe(0);
  });
  it("useNowWhen is no timer at all while disabled", () => {
    function P(p: { on: boolean }) { useNowWhen(p.on, 1000); return null; }
    mount(createElement(P, { on: false }));
    expect(vi.getTimerCount()).toBe(0);
    mount(createElement(P, { on: true }));
    expect(vi.getTimerCount()).toBe(1);
  });
});

describe("the chime context while idle", () => {
  class Ctx extends EventTarget {
    state: "suspended" | "running" = "suspended";
    currentTime = 0; destination = {} as AudioNode;
    resumes = 0; suspends = 0; oscillators = 0;
    resume() { this.resumes++; this.state = "running"; this.dispatchEvent(new Event("statechange")); return Promise.resolve(); }
    suspend() { this.suspends++; this.state = "suspended"; this.dispatchEvent(new Event("statechange")); return Promise.resolve(); }
    createOscillator() {
      this.oscillators++;
      return { type: "", frequency: { value: 0 }, connect: (n: unknown) => n, start() {}, stop() {} } as unknown as OscillatorNode;
    }
    createGain() {
      return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (n: unknown) => n } as unknown as GainNode;
    }
  }
  const make = () => {
    const states: string[] = [];
    const p = createChimePlayer({ enabled: () => true, ctor: Ctx as unknown as typeof AudioContext, onState: s => states.push(s) });
    p.unlock();
    return { p, ctx: p.context as unknown as Ctx, states };
  };

  it("suspends once idle, still says ready, and resumes before the next chime sounds", async () => {
    const { p, ctx, states } = make();
    await act(async () => { await Promise.resolve(); });
    expect(ctx.state).toBe("running");
    await act(async () => { vi.advanceTimersByTime(IDLE_SUSPEND_MS + 1); await Promise.resolve(); });
    expect(ctx.suspends).toBe(1);
    expect(ctx.state).toBe("suspended");
    expect(p.state()).toBe("ready");
    expect(states.at(-1)).toBe("ready");

    const resumesBefore = ctx.resumes;
    expect(p.play("done")).toBe(true);          // asked for now ...
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(ctx.resumes).toBe(resumesBefore + 1); // ... resumed first ...
    expect(ctx.oscillators).toBeGreaterThan(0);  // ... and heard, not lost
    expect(ctx.state).toBe("running");
  });

  it("does not suspend while chimes keep coming", async () => {
    const { p, ctx } = make();
    await act(async () => { await Promise.resolve(); });
    for (let i = 0; i < 5; i++) {
      await act(async () => { vi.advanceTimersByTime(IDLE_SUSPEND_MS - 1000); await Promise.resolve(); });
      expect(p.play("done")).toBe(true);
    }
    expect(ctx.suspends).toBe(0);
  });
});
