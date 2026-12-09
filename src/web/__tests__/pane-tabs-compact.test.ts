// A Workspace pane's tab strip keeps only its tabs' glyphs when it is tight
// (PaneTabs.tsx compactMode, workspace-split.css). Names first; then the tabs
// not on show are icon-only; then the tab on show too. The name stays the
// tab's tooltip and accessible name, and the menu's rows do not change.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { StripTab, compactMode, tabLabel, type PaneTabItem } from "../components/terminal/PaneTabs";
import { tabWords } from "../components/terminal/StageHeader";

const css = readFileSync(fileURLToPath(new URL("../styles/workspace-split.css", import.meta.url)), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const src = readFileSync(fileURLToPath(new URL("../components/terminal/PaneTabs.tsx", import.meta.url)), "utf8");

describe("compactMode", () => {
  it("keeps every name when they fit", () => {
    expect(compactMode(() => true)).toBe(0);
  });
  it("icons for the tabs not on show when only that fits", () => {
    expect(compactMode(m => m === 1)).toBe(1);
  });
  it("icons for all when neither fits", () => {
    expect(compactMode(() => false)).toBe(2);
  });
  it("asks names first and stops at the first that fits", () => {
    const asked: number[] = [];
    compactMode(m => { asked.push(m); return true; });
    expect(asked).toEqual([0]);
  });
  it("decides from the width alone: the same answers give the same mode", () => {
    const fits = (m: 0 | 1) => m === 1;
    expect(compactMode(fits)).toBe(compactMode(fits));
  });
});

describe("an icon-only tab", () => {
  const item: PaneTabItem = { key: "s:a", id: "t-a", name: "api refactor", sessionId: "a", status: { state: "waiting", phrase: "waiting", emphasis: "6m" }, mark: "waiting", on: false, panel: "p" };
  const w = tabWords(item.status);
  const html = renderToStaticMarkup(createElement(StripTab, { x: item, w, stop: null, view: { onSelect() {}, onClose() {}, onDragTab() {} }, closeName: "Close api refactor" }));
  it("keeps its name as accessible name and tooltip, and its glyph", () => {
    expect(html).toContain(`aria-label="${tabLabel("api refactor", w.sentence)}"`);
    expect(html).toContain('title="api refactor');
    expect(html).toContain("ts-glyph");
    expect(html).toContain('data-able="true"');
  });
  it("stays draggable, and keeps its × and its name text for the wide mode", () => {
    expect(html).toContain('draggable="true"');
    expect(html).toContain("ts-tab-x");
    expect(html).toContain(">api refactor</span>");
  });
  it("draws the session's agent logo with its state as a badge, for the stylesheet to show", () => {
    for (const provider of ["claude", "codex"] as const) {
      const out = renderToStaticMarkup(createElement(StripTab, { x: { ...item, provider }, w, stop: null, view: { onSelect() {}, onClose() {} }, closeName: "c" }));
      expect(out).toMatch(new RegExp(`ts-tab-logo[^>]*aria-hidden="true"[\\s\\S]*data-provider="${provider}"[\\s\\S]*ts-tab-badge[\\s\\S]*data-glyph="waiting"`));
      expect(out).toContain('title="api refactor');
      expect(out).toContain(`aria-label="${tabLabel("api refactor", w.sentence)}"`);
    }
  });
  it("a tab with no provider draws no logo", () => {
    expect(html).not.toContain("ts-tab-logo");
  });
  it("a tab with no glyph to show is not able, so it keeps its name", () => {
    const bare = renderToStaticMarkup(createElement(StripTab, { x: { ...item, mark: undefined }, w: { glyph: null, word: null, sentence: "" }, stop: null, view: { onSelect() {}, onClose() {} }, closeName: "c" }));
    expect(bare).not.toContain("data-able");
  });
  it("a plain terminal is able", () => {
    const sh = renderToStaticMarkup(createElement(StripTab, { x: { ...item, mark: undefined, shell: true, sessionId: undefined }, w: { glyph: null, word: null, sentence: "" }, stop: null, view: { onSelect() {}, onClose() {} }, closeName: "c" }));
    expect(sh).toContain('data-able="true"');
  });
});

describe("the stylesheet", () => {
  it("takes out the name only of icon-only tabs, in modes 1 and 2", () => {
    expect(css).toMatch(/\.ts-tabs\[data-compact="1"\] \.ts-tab-slot\[data-able\]:not\(\[data-on\]\) \.wsp-tab-name/);
    expect(css).toMatch(/\.ts-tabs\[data-compact="2"\] \.ts-tab-slot\[data-able\] \.wsp-tab-name/);
  });
  it("shows the logo only in icon-only tabs and hides the state mark then", () => {
    expect(css).toMatch(/\.ts-tab-logo \{ display: none; \}/);
    expect(css).toMatch(/data-compact="2"\] \.ts-tab-slot\[data-able\] \.ts-tab-logo \{[^}]*display: inline-grid/);
    expect(css).toMatch(/\.ts-tab-in:has\(> \.ts-tab-logo\) > \.ts-glyph/);
  });
  it("never touches the menu's rows", () => {
    expect(css).not.toMatch(/ts-tabs-item[^{]*data-compact/);
    expect(src).not.toMatch(/TabsMenu[\s\S]{0,200}compact/);
  });
  it("adds no motion of its own", () => {
    expect(css.slice(css.indexOf("ICONS WHEN TIGHT") === -1 ? 0 : 0)).not.toMatch(/data-compact[^{]*\{[^}]*transition/);
  });
});
