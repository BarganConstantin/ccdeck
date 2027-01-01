// A plain terminal's tab dragged among the Workspace's panes: found by its held
// id, split out or moved like a session's tab, never twice, and still torn off
// to a window of its own. The stage's side of it is in use-stage.test.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { StageTarget } from "../stage-shell";
import {
  heldId, insertPane, moveTabIntoPane, paneIds, paneTabs, singleSplit, splitOutTab, tabWith, withFocusedTarget, type SplitState,
} from "../workspace-split";
import { beginDrag, currentDrag, endDrag, finishDrag, onDragOut, type Dragged } from "../split-drag";

const S = (id: string): StageTarget => ({ kind: "session", id });
const SH: StageTarget = { kind: "launch", agent: "shell", cwd: "/w/api", key: "launch-abc-1" };
const SHELL_ID = heldId(SH)!;
const ids = (s: SplitState, focused: StageTarget | null = null) => paneIds(s.root).map(id => paneTabs(s, id, focused).map(t => (t.kind === "launch" ? "shell" : t.kind === "session" ? t.id : "empty")));

/** s1 | s2 + the shell, the shell on show in the right pane. */
function arranged(): { s: SplitState; right: string } {
  let s = withFocusedTarget(singleSplit(), S("s1"));
  const out = insertPane(s, "p0", "right", S("s2"))!;
  s = withFocusedTarget({ ...out.state, focused: out.id }, S("s2"));
  s = withFocusedTarget(s, SH);
  return { s, right: out.id };
}

describe("finding a plain terminal's tab", () => {
  it("by its held id, in any pane, and never by a session id", () => {
    const { s, right } = arranged();
    expect(tabWith(s, SHELL_ID, null)).toEqual({ pane: right, target: SH });
    expect(tabWith(s, "s2", null)?.pane).toBe(right);
    expect(tabWith(s, "sh:launch-other:/w/api", null)).toBeNull();
    expect(tabWith(s, SH.kind === "launch" ? SH.key : "", null), "a bare key is not a held id").toBeNull();
  });
});

describe("a plain terminal's tab moved among panes", () => {
  it("splits out to a new pane on an edge: one terminal, same key", () => {
    const { s, right } = arranged();
    const out = splitOutTab(s, SHELL_ID, right, "bottom", null)!;
    expect(out.target).toEqual(SH);
    expect(ids(out.state)).toEqual([["s1"], ["s2"], ["shell"]]);
    expect(ids(out.state).flat().filter(x => x === "shell")).toHaveLength(1);
  });

  it("joins another pane's tabs in the middle", () => {
    const { s } = arranged();
    const next = moveTabIntoPane(s, "p1", "p0", SH, null)!;
    expect(ids(next)).toEqual([["s1", "shell"], ["s2"]]);
    expect(next.focused).toBe("p0");
  });

  it("is refused where nothing would change: into its own pane, or with no pane left", () => {
    const { s, right } = arranged();
    expect(moveTabIntoPane(s, right, right, SH, null)).toBeNull();
    let full = s;
    // Eight panes a window (CCD-64): the two arranged, and six more.
    for (const [i, z] of (["right", "bottom", "right", "bottom", "right", "bottom"] as const).entries()) full = insertPane(full, "p0", z, S(`x${i}`))?.state ?? full;
    expect(paneIds(full.root)).toHaveLength(8);
    expect(splitOutTab(full, SHELL_ID, "p0", "left", null)).toBeNull();
  });
});

describe("the stage's drop, wired", () => {
  const shell = readFileSync(fileURLToPath(new URL("../components/terminal/StageShell.tsx", import.meta.url)), "utf8");
  it("no longer ignores a terminal: it asks the same move a session's tab does", () => {
    expect(shell).not.toContain('dragged.kind === "shell") return null');
    expect(shell).toContain("heldId(tab.target) === dragged.id");
    expect(shell).toContain('stage.sessionMove(dragged.id, over.pane.id, edge)');
    expect(shell).toContain('(dragged.kind === "session" || dragged.kind === "shell") && view.move && stage.moveSessionTo(dragged.id, view.pane, view.zone)');
  });
  it("labels it with the keys a session's move uses, with the terminal's name", () => {
    expect(shell).toMatch(/dragged\.kind === "shell"[\s\S]*moveKey\(edge\), \{ name: dragged\.name \}/);
  });
});

describe("tear-off to another window, as it was", () => {
  afterEach(() => endDrag());
  it("a terminal tab let go outside the window is handed to the window opener", () => {
    const heard: [Dragged, { x: number; y: number }][] = [];
    const off = onDragOut((d, at) => heard.push([d, at]));
    const shell: Dragged = { kind: "shell", id: SHELL_ID, name: "api", fromTab: true };
    beginDrag({ dataTransfer: { setData: vi.fn(), effectAllowed: "" } }, shell, undefined);
    expect(currentDrag()).toEqual(shell);
    finishDrag({ dataTransfer: { dropEffect: "none" }, screenX: 1500, screenY: 400 }, { screenX: 100, screenY: 50, outerWidth: 1000, outerHeight: 700 });
    off();
    expect(heard).toEqual([[shell, { x: 1500, y: 400 }]]);
  });
});
