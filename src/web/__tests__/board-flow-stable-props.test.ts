// The board hands React Flow the same drag handlers and fit options on every
// render.
//
// React Flow copies each of those props into its own store from an effect when
// it changes, and a store write re-renders the store's subscribers at once,
// ahead of any update of the ordinary kind. A new arrow or object literal per
// render was a write after every render of App. Measured at a cold start of the
// main window with the board filling: about 30 such writes a second, and the
// Workspace pane's kept tab, put back by an ordinary update, waited behind them
// for seconds (and in some runs never came back).
//
// Run, not read, for the hook: it renders twice under a root with nothing to
// draw. Read for BoardFlow, whose React Flow cannot run here.
import "./web-globals";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Node } from "reactflow";

import { initialState } from "../reducer";
import { useNodeDrag } from "../use-node-drag";

vi.mock("../layout-storage", () => ({ saveLayout: vi.fn() }));
vi.mock("../components/SessionPeek", () => ({ hidePeek: vi.fn() }));

const node: Node = { id: "agent", type: "agent", position: { x: 10, y: 20 }, data: { sessionId: "session" } };

function input() {
  return {
    nodes: [node], stateRef: { current: initialState() },
    pinnedRef: { current: new Map<string, { x: number; y: number }>() },
    positionsRef: { current: new Map([[node.id, { ...node.position }]]) },
    draggingRef: { current: false },
    dragPatchRef: { current: null as Map<string, { x: number; y: number }> | null },
    setDragging: vi.fn(), setDragMoveTick: vi.fn(), setDragTick: vi.fn(),
    endBubble: vi.fn(), markInteract: vi.fn(), disableAutoFit: vi.fn(),
    beginTrashDrag: vi.fn(), trackTrashDrag: vi.fn(), endTrashDrag: vi.fn(() => false), removeNode: vi.fn(),
    dismissUndo: vi.fn(),
  };
}

let root: Root;
const seen: ReturnType<typeof useNodeDrag>[] = [];
function Probe({ props }: { props: ReturnType<typeof input> }) {
  seen.push(useNodeDrag(props));
  return null;
}
const show = (props: ReturnType<typeof input>) => act(async () => root.render(createElement(Probe, { props })));

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", {
    HTMLIFrameElement: class {},
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
  });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  seen.length = 0;
  const container = {
    nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: null, textContent: "", addEventListener() {}, removeEventListener() {},
  };
  root = createRoot(container as unknown as Element);
});
afterEach(async () => {
  await act(async () => root.unmount());
});

describe("the board's drag handlers", () => {
  it("are the same three functions after a render with new values", async () => {
    await show(input());
    await show(input());
    expect(seen.length).toBeGreaterThanOrEqual(2);
    const [first, last] = [seen[0], seen[seen.length - 1]];
    expect(last.onNodeDragStart).toBe(first.onNodeDragStart);
    expect(last.onNodeDrag).toBe(first.onNodeDrag);
    expect(last.onNodeDragStop).toBe(first.onNodeDragStop);
  });

  it("still act on the values of the latest render", async () => {
    const before = input();
    const after = input();
    await show(before);
    await show(after);
    const { onNodeDragStart, onNodeDrag, onNodeDragStop } = seen[0];
    const event = { clientX: 120, clientY: 80 } as unknown as Parameters<typeof onNodeDrag>[0];
    onNodeDragStart(event, node, [node]);
    onNodeDrag(event, { ...node, position: { x: 30, y: 40 } }, [node]);
    onNodeDragStop(event, { ...node, position: { x: 35, y: 45 } }, [node]);
    expect(after.dismissUndo).toHaveBeenCalledTimes(1);
    expect(before.dismissUndo).not.toHaveBeenCalled();
    expect(before.markInteract).not.toHaveBeenCalled();
    expect(after.markInteract).toHaveBeenCalled();
    expect(after.positionsRef.current.get("agent")).toEqual({ x: 35, y: 45 });
    expect(before.positionsRef.current.get("agent")).toEqual({ x: 10, y: 20 });
  });
});

describe("BoardFlow's React Flow props", () => {
  const source = readFileSync(fileURLToPath(new URL("../components/BoardFlow.tsx", import.meta.url)), "utf8");
  const reactFlow = source.slice(source.indexOf("<ReactFlow"), source.indexOf("</ReactFlow>"));

  it("give the fit options as one object kept outside the render", () => {
    expect(reactFlow).toMatch(/fitViewOptions=\{FIT_VIEW_OPTIONS\}/);
    expect(source).toMatch(/^const FIT_VIEW_OPTIONS = \{ padding: 0\.25 \};$/m);
  });

  it("give no handler React Flow copies into its store as an arrow made in the render", () => {
    for (const prop of ["onNodeDragStart", "onNodeDrag", "onNodeDragStop", "fitViewOptions"]) {
      expect(reactFlow).not.toMatch(new RegExp(`${prop}=\\{\\s*(\\(|\\{)`));
    }
    // The drag hook's own three, which keep their identity (above).
    expect(reactFlow).toMatch(/onNodeDragStart=\{onNodeDragStart\}/);
  });
});
