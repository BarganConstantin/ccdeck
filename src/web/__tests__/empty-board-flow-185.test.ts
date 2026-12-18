// React's "Maximum update depth exceeded" (#185) with nothing on the board, and
// what a redraw of an empty board hands React Flow.
//
// Reported from 4.24.30 (Firefox on Windows, no session, no machine), with the
// same frames as the boards with many sessions: React Flow's StoreUpdater
// setting its nodes, inside a run of synchronous commits that went past 50.
// Measured in Firefox on an empty board: a window resize redraws the app four
// or five times in one task (the rail's width and three media queries), and
// each redraw built a new, empty node list and a new, empty edge list. React
// Flow takes a new list as a new board: StoreUpdater sets its nodes and edges
// again, and its renderers redraw in one more synchronous commit of their own.
// 24 resizes set the nodes 33 times, for a board that never had one.
//
// The lists are kept now while what they hold is the same: an empty board is
// handed one empty list for good, a board that did not change is handed the
// list it already has, and React Flow sets its nodes only when there is
// something new to set.
//
// Run, not read: a real React root with nothing to draw, the board graph App
// uses, and React Flow cut down to the two parts the error runs through.
import "./web-globals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, Profiler, useEffect, useRef, useSyncExternalStore, type MutableRefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import { initialState, type GraphState } from "../reducer";
import { ensureRoot } from "../agent-attribution";
import { useBoardGraph } from "../use-board-graph";

type Listed = { id: string };

/** React Flow's store, cut down to the part #185 runs through. StoreUpdater
 *  (@reactflow/core) sets the store from an effect on the list itself,
 *  `useEffect(() => setNodes(nodes), [nodes])`, and setNodes builds a new
 *  node map every time; the node and edge renderers read the store through
 *  useSyncExternalStore, which redraws them synchronously. */
function flowStore() {
  let internals = new Map<string, Listed>();
  let edgeList: readonly unknown[] = [];
  const listeners = new Set<() => void>();
  const counts = { setNodes: 0, setEdges: 0, nodeRenders: 0 };
  const tell = () => { for (const l of [...listeners]) l(); };
  return {
    counts,
    setNodes(nodes: readonly Listed[]) { counts.setNodes += 1; internals = new Map(nodes.map(n => [n.id, n])); tell(); },
    setEdges(edges: readonly unknown[]) { counts.setEdges += 1; edgeList = edges; tell(); },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    internals: () => internals,
    edges: () => edgeList,
  };
}
type FlowStore = ReturnType<typeof flowStore>;

function StoreUpdater({ store, nodes, edges }: { store: FlowStore; nodes: readonly Listed[]; edges: readonly unknown[] }) {
  useEffect(() => { store.setNodes(nodes); }, [store, nodes]);
  useEffect(() => { store.setEdges(edges); }, [store, edges]);
  return null;
}
function NodeRenderer({ store }: { store: FlowStore }) {
  useSyncExternalStore(store.subscribe, store.internals);
  useSyncExternalStore(store.subscribe, store.edges);
  store.counts.nodeRenders += 1;
  return null;
}

interface Frame {
  width: number;
  height: number;
  settled: boolean;
  dragging: boolean;
  layoutSig: string;
  selectedIds: Set<string>;
  dragTick: number;
  dragMoveTick: number;
}

const noop = () => {};
const NOW = 1_800_000_000_000;

/** What App passes useBoardGraph, with the parts a test moves in `frame`. */
function makeBoard(store: FlowStore, stateRef: MutableRefObject<GraphState>, dragPatchRef: MutableRefObject<Map<string, { x: number; y: number }> | null>, seen: { nodes: unknown[]; edges: unknown[] }[]) {
  const layout = {
    restoredLayout: { positions: new Map(), pinned: new Map(), restored: new Set<string>() },
    pinnedRef: { current: new Map() },
    positionsRef: { current: new Map() },
    provisionalRef: { current: new Set() },
    returningRef: { current: new Set<string>() },
    lastLayoutSigRef: { current: "" },
    layoutEpoch: 0,
    flowedRef: { current: false },
  } as unknown as Parameters<typeof useBoardGraph>[0]["layout"];
  const removed = new Set<string>();
  return function Board(frame: Frame) {
    const measuredRef = useRef(new Map<string, { width: number; height: number }>());
    const graph = useBoardGraph({
      stateRef, now: NOW, availableWidth: frame.width, availableHeight: frame.height, layout, measuredRef,
      onBubble: noop as never, settled: frame.settled, dragging: frame.dragging, layoutSig: frame.layoutSig,
      selectedIds: frame.selectedIds, openContext: noop, historyReplayed: true, removedNodes: removed,
      removedAgentIds: removed, dragTick: frame.dragTick, dragPatchRef, dragMoveTick: frame.dragMoveTick,
    });
    seen.push({ nodes: graph.allNodes, edges: graph.edges });
    return [
      createElement(StoreUpdater, { key: "u", store, nodes: graph.allNodes as unknown as Listed[], edges: graph.edges }),
      createElement(NodeRenderer, { key: "r", store }),
    ];
  };
}

/** A session arriving the way the reducer adds one: its root card, and the
 *  graph's revision moved. */
function session(state: GraphState, id: string) {
  ensureRoot(state, id, NOW - 1_000, false);
  state.revision += 1;
}

let root: Root;
let commits = 0;
let store: FlowStore;
let stateRef: MutableRefObject<GraphState>;
let dragPatchRef: MutableRefObject<Map<string, { x: number; y: number }> | null>;
let seen: { nodes: unknown[]; edges: unknown[] }[];
let Board: ReturnType<typeof makeBoard>;
let frame: Frame;

const draw = (change: Partial<Frame> = {}) => {
  frame = { ...frame, ...change };
  return act(async () => {
    root.render(createElement(Profiler, { id: "board", onRender: () => { commits += 1; } }, createElement(Board, frame)));
  });
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
  store = flowStore();
  stateRef = { current: initialState() };
  dragPatchRef = { current: null };
  seen = [];
  Board = makeBoard(store, stateRef, dragPatchRef, seen);
  frame = { width: 1280, height: 800, settled: false, dragging: false, layoutSig: "", selectedIds: new Set(), dragTick: 0, dragMoveTick: 0 };
  await draw();
  commits = 0;
  store.counts.setNodes = 0;
  store.counts.setEdges = 0;
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("an empty board, redrawn", () => {
  it("is handed to React Flow once: a resize sets no nodes and no edges, and costs one commit", async () => {
    for (const width of [1279, 1024, 1366, 1365, 900, 1600, 1280]) await draw({ width, height: width / 1.6 });
    expect(store.counts.setNodes).toBe(0);
    expect(store.counts.setEdges).toBe(0);
    // One commit per resize: the board's own. Before, every one was followed
    // by React Flow's renderers redrawing for a list with nothing in it.
    expect(commits).toBe(7);
  });

  it("keeps one empty node list and one empty edge list for good", async () => {
    await draw({ width: 1024 });
    await draw({ settled: true });
    expect(seen.length).toBeGreaterThan(2);
    for (const drawn of seen) {
      expect(drawn.nodes).toEqual([]);
      expect(drawn.nodes).toBe(seen[0].nodes);
      expect(drawn.edges).toBe(seen[0].edges);
    }
  });

  it("sets nothing for any other redraw that leaves it as it was", async () => {
    await draw({ settled: true });
    await draw({ layoutSig: "sig-2" });
    await draw({ selectedIds: new Set() });
    await draw({ dragTick: 1 });
    await draw({ dragging: true });
    await draw({ dragging: false, dragMoveTick: 1 });
    expect(store.counts.setNodes).toBe(0);
    expect(store.counts.setEdges).toBe(0);
  });
});

describe("a board that changes", () => {
  it("is still handed to React Flow when a session comes", async () => {
    session(stateRef.current, "s1");
    await draw();
    expect(store.counts.setNodes).toBe(1);
    const ids = [...store.internals().keys()];
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.some(id => id.includes("s1"))).toBe(true);
  });

  it("moves the card in hand on every pointer move of a drag", async () => {
    session(stateRef.current, "s1");
    await draw();
    const card = [...store.internals().keys()].find(id => id.includes("s1"))!;
    const before = store.counts.setNodes;
    dragPatchRef.current = new Map([[card, { x: 4321, y: 1234 }]]);
    await draw({ dragging: true, dragMoveTick: 1 });
    expect(store.counts.setNodes).toBe(before + 1);
    expect((store.internals().get(card) as unknown as { position: { x: number } }).position.x).toBe(4321);
    dragPatchRef.current = new Map([[card, { x: 4400, y: 1234 }]]);
    await draw({ dragMoveTick: 2 });
    expect(store.counts.setNodes).toBe(before + 2);
    expect((store.internals().get(card) as unknown as { position: { x: number } }).position.x).toBe(4400);
  });
});
