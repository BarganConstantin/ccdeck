// The Sessions list's rows hold across renders inside one minute. `now` is a
// fresh Date.now() on every App render, and the row memo used to key on it, so
// every render rebuilt every row.
import "./web-globals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ROWS_CLOCK_MS, useRailRows } from "../use-rail-rows";
import type { GraphState } from "../reducer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
beforeEach(() => {
  vi.stubGlobal("window", { HTMLIFrameElement: class {} });
  const container = {
    nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: null, textContent: "", addEventListener() {}, removeEventListener() {},
  };
  root = createRoot(container as unknown as Element);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
const mount = (node: ReactNode) => act(() => { root.render(node as never); });

const MIN = ROWS_CLOCK_MS;
const T0 = 50_000 * MIN; // the start of a minute

describe("useRailRows", () => {
  const state = { agents: new Map(), revision: 1 } as unknown as GraphState;
  function setup() {
    const built: number[] = [];
    const seen: string[][] = [];
    const build = (_s: GraphState, at: number) => { built.push(at); return [String(at)]; };
    function Probe(p: { now: number; state?: GraphState; ready?: boolean }) {
      seen.push(useRailRows(build, p.state ?? state, p.now, undefined, 0, "", p.ready ?? true));
      return null;
    }
    const show = (props: { now: number; state?: GraphState; ready?: boolean }) => mount(createElement(Probe, props));
    return { built, seen, show };
  }

  it("builds once for every render inside the same minute", () => {
    const { built, show } = setup();
    show({ now: T0 + 1_000 });
    show({ now: T0 + 1_250 });
    show({ now: T0 + 30_000 });
    show({ now: T0 + MIN - 1 });
    expect(built).toEqual([T0]);
  });

  it("hands the builder the start of the minute, so its output does not depend on the second", () => {
    const { built, show } = setup();
    show({ now: T0 + 41_234 });
    expect(built).toEqual([T0]);
  });

  it("rebuilds, with new rows, when the minute changes", () => {
    const { built, seen, show } = setup();
    show({ now: T0 + 59_000 });
    show({ now: T0 + MIN + 1 });
    expect(built).toEqual([T0, T0 + MIN]);
    expect(seen.at(-1)).toEqual([String(T0 + MIN)]);
  });

  it("rebuilds inside a minute when the state moves on", () => {
    const { built, show } = setup();
    show({ now: T0 + 1_000 });
    show({ now: T0 + 2_000, state: { agents: new Map(), revision: 2 } as unknown as GraphState });
    expect(built.length).toBe(2);
  });

  it("builds nothing until the history is ready", () => {
    const { built, seen, show } = setup();
    show({ now: T0, ready: false });
    expect(built).toEqual([]);
    expect(seen.at(-1)).toEqual([]);
    show({ now: T0 + 5, ready: true });
    expect(built).toEqual([T0]);
  });
});
