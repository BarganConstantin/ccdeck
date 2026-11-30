// What a reader sees of background work once the turn is over: the pane tab and
// the header say "Running in background" with the live mark (the same in Chat
// and Term, which share one header), Chat's live row counts the workflow, and
// the Agents tab lists each workflow as its own entry with its state and time,
// an indeterminate bar while it runs with no step count, and a figure only when
// something supplied one.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { WorkflowsBlock } from "../components/Inspector";
import StageHeader, { type StageHeaderProps } from "../components/terminal/StageHeader";
import { StripTab, stripStop, type PaneTabItem, type PaneTabsView } from "../components/terminal/PaneTabs";
import { tabWords } from "../components/terminal/StageHeader";
import type { StageStatus } from "../components/terminal/stage-model";
import { setLanguage } from "../i18n";
import { en } from "../i18n/en";
import type { AgentNodeData, BackgroundWorkflow } from "../types";

beforeEach(() => setLanguage("en"));

const BG: StageStatus = { state: "idle", phrase: "your turn", arg: "1 background agent running · 1 background workflow running", background: true };
const PLAIN: StageStatus = { state: "idle", phrase: "idle" };

const item = (status: StageStatus, mark?: PaneTabItem["mark"]): PaneTabItem => ({ key: "s:s1", id: "t1", name: "api refactor", status, on: true, panel: "p", ...(mark ? { mark } : {}) });
const view: Pick<PaneTabsView, "onSelect" | "onClose" | "onDragTab"> = { onSelect() {}, onClose() {} };
const tab = (x: PaneTabItem) => renderToStaticMarkup(createElement(() => StripTab({ x, w: tabWords(x.status), stop: stripStop([x], null), view, closeName: "Close" })));

describe("the pane tab", () => {
  it("wears the live mark and says Running in background, with an accessible sentence and a tooltip", () => {
    const html = tab(item(BG, "working"));
    expect(html).toContain('data-glyph="working"');
    expect(html).toContain(">Running in background<");
    expect(html).toContain("title=\"api refactor · Running in background · 1 background agent running · 1 background workflow running\"");
    expect(html).toContain("vis-hidden");
  });
  it("is the plain idle tab once nothing tracked remains", () => {
    const html = tab(item(PLAIN));
    expect(html).not.toContain("Running in background");
    expect(html).toContain('data-glyph="idle"');
  });
});

describe("the header, whether Chat or Term shows below it", () => {
  const head = (status: StageStatus) => renderToStaticMarkup(createElement(StageHeader, {
    identity: "session:s1", name: "api refactor", provider: "claude", workspace: "pane", split: false,
    status, keysOwner: "pane", chordLabel: "Ctrl+Shift+X", canType: true, expanded: false, takeover: false,
    onKeys() {}, onExpand() {}, onClose() {},
  } satisfies StageHeaderProps));
  it("shows the live mark (a Board stage) and the word", () => {
    const html = renderToStaticMarkup(createElement(StageHeader, {
      identity: "session:s1", name: "api refactor", provider: "claude", status: BG, keysOwner: "pane", chordLabel: "Ctrl+Shift+X",
      canType: true, expanded: false, takeover: false, onKeys() {}, onExpand() {}, onClose() {},
    } satisfies StageHeaderProps));
    expect(html).toContain('data-glyph="working"');
    expect(html).toContain("Running in background");
  });
  it("says the word and the counts in a Workspace pane, whose avatar is the provider's", () => {
    const html = head(BG);
    expect(html).toContain("Running in background");
    expect(html).toContain("1 background workflow running");
  });
  it("goes back to the quiet header when the background work is over", () => {
    expect(head(PLAIN)).not.toContain("Running in background");
  });
});

describe("the Agents tab's workflow entries", () => {
  const root = (workflows: BackgroundWorkflow[]) => ({ id: "s", sessionId: "s", kind: "root", workflows } as unknown as AgentNodeData);
  const NOW = Date.now();
  const html = (workflows: BackgroundWorkflow[]) => renderToStaticMarkup(createElement(WorkflowsBlock, { root: root(workflows) }));

  it("draws nothing for a session with no workflow", () => {
    expect(html([])).toBe("");
    expect(renderToStaticMarkup(createElement(WorkflowsBlock, { root: undefined }))).toBe("");
  });
  it("lists each workflow as its own entry: name, state, elapsed; running ones get the indeterminate bar", () => {
    const out = html([
      { id: "w1", name: "spec", state: "running", startedAt: NOW - 65_000 },
      { id: "w2", name: "audit", state: "failed", startedAt: NOW - 90_000, endedAt: NOW - 30_000 },
      { id: "w3", state: "stopped", startedAt: NOW - 20_000, endedAt: NOW - 10_000 },
      { id: "w4", name: "lint", state: "done", startedAt: NOW - 20_000, endedAt: NOW - 10_000 },
    ]);
    expect(out.match(/class="insp-wf-item"/g)).toHaveLength(4);
    for (const w of ["running", "failed", "stopped", "finished"]) expect(out).toContain(`>${w}<`);
    expect(out).toContain(">Workflow<");
    expect(out).toContain(">1m 05s<");
    expect(out).toContain(">1m 00s<");
    // Only the running one draws the bar, and it says why it has no figure.
    expect(out.match(/role="progressbar"/g)).toHaveLength(1);
    expect(out).toContain(en["board.inspector.workflowNoSteps"]);
    expect(out).not.toContain("<progress");
  });
  it("draws steps done of total only when a provider supplied them", () => {
    const out = html([{ id: "w1", name: "spec", state: "running", startedAt: NOW - 5_000, steps: { done: 3, total: 7 } }]);
    expect(out).toContain("<progress");
    expect(out).toContain("3/7");
    expect(out).not.toContain('role="progressbar"');
  });
});
