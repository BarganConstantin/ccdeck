// The Workspace pane's header with tabs closes on the tabs and leaves its
// corner free (StageHeader.tsx, PaneTabs.tsx); a plain terminal is named from
// its pane as from its Sessions row; text size and zoom are rows of the ⋯ menu.
//
// Before: the corner ✕ stayed beside the tabs and closed the tab on show; only
// a session could be renamed from its pane; Aa and ⤢ were header buttons.
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import StageHeader, { type StageHeaderProps } from "../components/terminal/StageHeader";
import { StripTab, type PaneTabItem, type PaneTabsView } from "../components/terminal/PaneTabs";
import { en } from "../i18n/en";
import { sourceOf } from "./client-source";
import { withoutComments } from "./tsx-scan";

const items: PaneTabItem[] = [
  { key: "s:s1", id: "t1", name: "api refactor", status: { state: "idle", phrase: "idle" }, on: true, panel: "p" },
  { key: "l:launch-a", id: "t2", name: "Terminal · api", shell: true, status: { state: "idle", phrase: "idle" }, on: false, panel: "p" },
];
const view = (list: PaneTabItem[]): PaneTabsView => ({ items: list, onSelect() {}, onClose() {} });
const base = (over: Partial<StageHeaderProps> = {}): StageHeaderProps => ({
  identity: "session:s1", name: "api refactor", provider: "claude", workspace: "pane", split: true,
  status: { state: "idle", phrase: "idle" }, keysOwner: "pane", chordLabel: "Ctrl+Shift+X",
  canType: true, canFull: true, expanded: false, takeover: false, onKeys() {}, onExpand() {}, onClose() {}, ...over,
});
const draw = (over: Partial<StageHeaderProps> = {}) => renderToStaticMarkup(createElement(StageHeader, base(over)));
const text = { step: 110, onStep: vi.fn(), onAll() {}, allDisabled: false };
const rename = { facts: { sessionId: "launch-a", current: "Terminal · api", fallback: "api", deckNamed: false }, on: false, start: vi.fn(), done() {}, back: { current: null } };

describe("closing is done on the tabs", () => {
  it("draws no corner ✕ while the strip is drawn, and draws it for one session", () => {
    expect(draw({ tabs: view(items) })).not.toContain("data-stage-close");
    expect(draw()).toContain("data-stage-close");
  });

  it("draws the tab on show's × always, and every tab has its own", () => {
    const out = draw({ tabs: view(items) });
    expect(out.match(/class="glyph-btn ts-tab-x"/g)).toHaveLength(2);
    expect(out).toContain('data-on="true"');
  });

  it("names the tab on show's tooltip for a double press, and the others not", () => {
    const w = { glyph: null, word: null, sentence: "" };
    const tip = (x: PaneTabItem) => /<button[^>]*role="tab"[^>]*>/.exec(renderToStaticMarkup(createElement(StripTab, { x, w, stop: null, view: view(items), closeName: "c", onRename() {}, renameTip: en["board.rename.double"] })))![0];
    expect(tip(items[0]!)).toContain(`title="api refactor · ${en["board.rename.double"]}"`);
    expect(tip(items[1]!)).toContain('title="Terminal · api"');
  });

  it("gives the strip's focus landing a tab when there is no ✕", () => {
    expect(withoutComments(sourceOf("use-stage.ts"))).toContain('[role=tab][aria-selected=true]');
    expect(withoutComments(sourceOf("components/terminal/TerminalStage.tsx"))).toContain('[role=tab][aria-selected=true]');
  });
});

describe("renaming a terminal from its pane", () => {
  it("names a plain terminal by its launch key, in the Sessions row's field", () => {
    const ts = withoutComments(sourceOf("components/terminal/TerminalStage.tsx"));
    expect(ts).toContain('p.show.kind === "launch" && p.show.agent === "shell"');
    expect(ts).toContain("shellRenameFacts(p.show.key, p.show.name,");
  });

  it("says Double-click to rename on the one-session header's name, in every language", () => {
    expect(draw({ rename })).toContain(`title="${en["board.rename.double"]}"`);
    expect(draw()).not.toContain(en["board.rename.double"]);
    expect(en["board.rename.double"]).toBe("Double-click to rename");
  });
});

describe("text size and zoom are in the ⋯ menu", () => {
  it("draws no Aa and no ⤢ in a pane's header, and keeps them in the Board's", () => {
    const pane = draw({ textSize: text });
    expect(pane).not.toContain(`aria-label="${en["board.stage.textSize"]}"`);
    expect(pane).not.toContain("ap-menu-item");
    expect(pane).toContain("data-pane");
    expect(pane).not.toMatch(/class="glyph-btn"[^>]*aria-label="Zoom/);
    const board = draw({ workspace: undefined, textSize: text });
    expect(board).toContain(`aria-label="${en["board.stage.textSize"]}"`);
  });

  it("holds a text size row and the zoom item in the menu's source", () => {
    const src = withoutComments(sourceOf("components/terminal/StageHeader.tsx"));
    // CHANGED ON PURPOSE (CCD-65, the menu in groups): the row leads the view's group, keyed.
    expect(src).toContain('<TextSizeRow key="size" size={size} />');
    expect(src).toContain('data-ts-text-size=""');
    expect(src).toContain('p.workspace !== "pane" && <TextSizeControl');
    expect(src).toContain('always: true as const');
  });
});

describe("a session of another machine's pane has the same ⋯", () => {
  it("draws the ⋯ at every width for a remote pane, with Text size and Full screen in its menu", () => {
    // A remote pane is the local pane's component (StageShell, StageHeader),
    // with no Move to window, Chat or End terminal to have drawn the ⋯ before.
    const out = draw({ identity: "session:remote:home:abc", name: "api", canFull: false, textSize: text });
    expect(out).toContain('aria-label="More"');
    expect(out).toMatch(/class="[^"]*ts-more[^"]*"[^>]*data-pane|data-pane=""[^>]*class="[^"]*ts-more/);
    const src = withoutComments(sourceOf("components/terminal/StageHeader.tsx"));
    expect(src).toContain('pane={p.workspace === "pane" && !p.takeover}');
    // CHANGED ON PURPOSE (CCD-65, the menu in groups): the row leads the view's group, keyed.
    expect(src).toContain('<TextSizeRow key="size" size={size} />');
    expect(src).toContain('id: "expand"');
    expect(withoutComments(sourceOf("components/terminal/TerminalStage.tsx"))).toContain("linkedSession && !isRemoteRowId(linkedSession)");
  });
});
