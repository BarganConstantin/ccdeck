// A plain terminal's row in the Sessions list is dragged as a session's row is:
// the same start, the same drag type and move payload for another window, the
// same refusals (never into a window of its own from the list), and the panes
// take it where they take a session: open at the drop, or, when a pane holds
// it, its tab comes back. Target by target, a terminal row and a session row
// are put side by side here. The stage's openBeside/dropHere with a terminal's
// id are use-stage.test.ts's "a terminal's row dragged from the list".
//
// Run for the rows and the drag; read (as workspace-split-wiring.test.ts does)
// for the stage's drop, which lives in a component fake-react cannot draw.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

vi.mock("react", async () => (await import("./fake-react")).react);

import { mount, one } from "./fake-react";
import { RailRow, ShellRow } from "../components/RailParts";
import {
  MOVE_DRAG, SESSION_DRAG, beginDrag, currentDrag, endDrag, finishDrag, foreignDrag, onDragOut, parseMovePayload, type Dragged,
} from "../split-drag";
import { shellStored } from "../workspace-split";

const HELD = shellStored({ kind: "launch", agent: "shell", cwd: "/w/web", key: "launch-row1" })!;
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

function transfer() {
  const data: Record<string, string> = {};
  return { data, dt: { setData: (k: string, v: string) => { data[k] = v; }, effectAllowed: "", dropEffect: "none", types: [] as string[] } };
}

beforeEach(() => {
  vi.stubGlobal("document", { activeElement: null, createElement: () => ({}), body: { appendChild() {} } });
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout });
});
afterEach(() => { endDrag(); vi.unstubAllGlobals(); });

const sessionRow = {
  sessionId: "s1", label: "Work on web", state: "done", startedAt: 1, lastActivity: 2, folder: "web", cwdBasename: "web", provider: "claude", task: "Work on web",
};
const drawSession = (extra: Record<string, unknown> = {}) => mount(RailRow as (p: Record<string, unknown>) => unknown, {
  row: sessionRow, group: 3, now: 10, selected: false, removed: false, leaving: false, landNonce: null, onSelect: () => {}, compact: true, ...extra,
});
const drawShell = (extra: Record<string, unknown> = {}) => mount(ShellRow as (p: Record<string, unknown>) => unknown, {
  shellKey: "launch-row1", name: "web", path: "/w/web", state: "running", active: false, onPress: () => {}, ...extra,
});
const inner = (m: { tree: unknown }) => one(m.tree, e => e.props.className === "sl-row-in")!;
const start = (m: { tree: unknown }) => {
  const { data, dt } = transfer();
  (inner(m).props.onDragStart as (e: unknown) => void)({ dataTransfer: dt });
  return { data, dt };
};
const stop = (m: { tree: unknown }) => (inner(m).props.onDragEnd as () => void)();

describe("the row's own drag: a terminal's row where a session's row is", () => {
  it("is draggable where a session's row is (it has a beside), and not where it is not", () => {
    expect(inner(drawSession({ onOpenBeside: () => {} })).props.draggable).toBe(true);
    expect(inner(drawShell({ drag: { id: HELD, name: "web" } })).props.draggable).toBe(true);
    expect(inner(drawSession()).props.draggable).toBeUndefined();
    expect(inner(drawShell()).props.draggable).toBeUndefined();
    expect(inner(drawShell()).props.onDragStart).toBeUndefined();
  });

  it("starts the page's own drag with the same two types, the move payload for another window, and effect move", () => {
    const s = start(drawSession({ onOpenBeside: () => {} }));
    const sCurrent = currentDrag();
    endDrag();
    const t = start(drawShell({ drag: { id: HELD, name: "web" } }));
    const tCurrent = currentDrag();
    expect(sCurrent).toEqual({ kind: "session", id: "s1", name: "Work on web" });
    expect(tCurrent).toEqual({ kind: "shell", id: HELD, name: "web" });
    expect(Object.keys(t.data).sort()).toEqual(Object.keys(s.data).sort());
    expect(Object.keys(t.data).sort()).toEqual([MOVE_DRAG, SESSION_DRAG].sort());
    expect(t.data[SESSION_DRAG]).toBe(HELD);
    expect(parseMovePayload(t.data[MOVE_DRAG])).toMatchObject({ sessions: [HELD], pane: false });
    expect(parseMovePayload(s.data[MOVE_DRAG])).toMatchObject({ sessions: ["s1"], pane: false });
    expect(t.dt.effectAllowed).toBe(s.dt.effectAllowed);
  });

  it("is over when the row's drag ends, and marks the row while it is carried", () => {
    for (const m of [drawSession({ onOpenBeside: () => {} }), drawShell({ drag: { id: HELD, name: "web" } })]) {
      start(m);
      expect(currentDrag()).not.toBeNull();
      stop(m);
      expect(currentDrag()).toBeNull();
    }
  });

  it("a pinned terminal's row carries its place too, and still drags to a pane; a pinned row with no beside only reorders", () => {
    const reorder = { start: vi.fn(), end: vi.fn(), over: vi.fn(), leave: vi.fn(), drop: vi.fn(), step: vi.fn(), mark: null };
    for (const [make, beside] of [[drawSession, { onOpenBeside: () => {} }], [drawShell, { drag: { id: HELD, name: "web" } }]] as const) {
      const both = make({ ...beside, reorder } as never);
      reorder.start.mockClear();
      start(both);
      expect(reorder.start).toHaveBeenCalledTimes(1);
      expect(currentDrag()).not.toBeNull();
      stop(both);
      const only = make({ reorder } as never);
      expect(inner(only).props.draggable).toBe(true);
      reorder.start.mockClear();
      start(only);
      expect(reorder.start).toHaveBeenCalledTimes(1);
      expect(currentDrag(), "no drag onto a pane").toBeNull();
      expect(reorder.end).toBeDefined();
    }
  });
});

describe("let go outside the window (use-windows.ts onDragOut)", () => {
  const win = { screenX: 100, screenY: 50, outerWidth: 1000, outerHeight: 700 };
  const out = (d: Dragged) => {
    const heard: Dragged[] = [];
    const off = onDragOut(x => heard.push(x));
    beginDrag({ dataTransfer: transfer().dt }, d, undefined);
    finishDrag({ dataTransfer: { dropEffect: "none" }, screenX: 1500, screenY: 400 }, win);
    off();
    return heard;
  };

  it("a row from the list never leaves for a window of its own: a session's row, nor a terminal's", () => {
    expect(out({ kind: "session", id: "s1", name: "n" })).toEqual([]);
    expect(out({ kind: "shell", id: HELD, name: "n" })).toEqual([]);
  });
  it("a tab of either does, as it did", () => {
    expect(out({ kind: "session", id: "s1", name: "n", fromTab: true })).toHaveLength(1);
    expect(out({ kind: "shell", id: HELD, name: "n", fromTab: true })).toHaveLength(1);
  });
});

describe("a drag from another ccdeck window (MOVE_DRAG)", () => {
  it("over a pane it is the one stand-in for both, a session no pane has", () => {
    const types = [SESSION_DRAG, MOVE_DRAG];
    expect(foreignDrag(types, "x")).toMatchObject({ kind: "session" });
    endDrag();
  });
});

describe("the panes' side of the drop (StageShell.tsx)", () => {
  const shell = read("../components/terminal/StageShell.tsx");
  const list = read("../components/SessionList.tsx");

  it("a terminal no pane holds is placed as a session no pane holds is: it is not refused", () => {
    expect(shell).not.toMatch(/if \(!has\) return null;\s*\n\s*if \(over && over\.pane\.show\.kind !== "empty"\)/);
    // The held branch ends in `already`; what is not held falls to the one
    // path a new session takes (here, an edge, no room), under the same labels.
    expect(shell).toMatch(/if \(has\) \{[\s\S]*?board\.stage\.split\.already[\s\S]*?\}\s*\}\s*if \(dragged\.kind === "session"\)/);
    expect(shell).toContain('const edge = zoneAt(r, x, y, pane.show.kind !== "empty");');
  });
  it("a held terminal moves to another pane's middle only from its own tab, as a held session does", () => {
    expect(shell).toContain('if (dragged.fromTab && over && over.pane.id !== has.id && stage.sessionMove(dragged.id, over.pane.id, "here")) {');
    // The session's: the same condition, in its branch.
    expect(shell).toContain('if (dragged.fromTab && over && over.pane.id !== has.id && stage.sessionMove(dragged.id, over.pane.id, "here")) {');
    expect((shell.match(/dragged\.fromTab && over && over\.pane\.id !== has\.id/g) ?? []).length).toBe(2);
  });
  it("the drop opens or brings back through the same two calls, history only for a session", () => {
    expect(shell).toContain('const history = dragged.kind === "session" ? dragged.history : undefined;');
    expect(shell).toContain("else if (view.already || view.move) stage.dropHere(view.pane, dragged.id, { history });");
    expect(shell).toContain("else stage.openBeside(dragged.id, { at: view.pane, zone: view.zone, history });");
    expect(shell).not.toContain('if (dragged.kind === "shell") { if (view.move)');
  });
  it("the panes outline themselves for either from the moment it is picked up", () => {
    expect(shell).toContain('const carries = (d: Dragged | null): boolean => d?.kind === "session" || d?.kind === "shell";');
    expect(shell).not.toContain('currentDrag()?.kind === "session"');
  });
  it("one terminal from another window opens at the zone as a session does; a pane's go in as tabs", () => {
    expect(shell).toContain("const single = !moved.pane && moved.sessions.length === 1 && isShellId(moved.sessions[0]!);");
    expect(shell).toContain("const shells = single ? [] : moved.sessions.filter(isShellId);");
  });
  it("a tab of a terminal is a tab drag (it may leave the window); the list's row is not", () => {
    expect(shell).toContain('{ kind: "shell", id, name, fromTab: true }');
    expect(list).toContain("drag={onOpenBeside && held ? { id: held, name: words.name } : undefined}");
  });
});
