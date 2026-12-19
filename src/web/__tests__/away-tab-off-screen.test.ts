// A tab switched away from stops drawing, and stays laid out.
//
// xterm pauses a terminal's drawing only when its IntersectionObserver reports
// it off screen, and an element with `visibility: hidden` still counts as on
// screen, so the warm tabs of a Workspace pane (warm-tabs.ts) went on
// rebuilding their rows on every frame of output. They are moved off the
// screen now. They are not `display: none`: a terminal drawn as text keeps a
// character's width only when it measured above 0, so in a box that is not
// laid out every redraw measured every character again, and a busy hidden tab
// held the page for seconds. These pin the rule, and the behaviours of xterm
// it relies on.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { sheetText } from "./sheet-source";

const css = sheetText().replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of every rule whose selector list names `selector`. */
function declarationsFor(selector: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].split(",").some(sel => sel.trim() === selector)) out.push(m[2].trim());
  }
  return out;
}

describe("the CSS of a tab that is away", () => {
  const away = () => declarationsFor(".ts-stage[data-away]").join(" ");

  it("keeps the stage laid out, over the shown tab, at the pane's size", () => {
    expect(away()).not.toMatch(/display:\s*none/);
    expect(away()).toMatch(/position:\s*absolute/);
    expect(away()).toMatch(/inset:\s*0/);
  });

  it("moves it off the screen with a transform, which keeps its size", () => {
    expect(away()).toMatch(/transform:\s*translateX\(-200vw\)/);
    expect(away()).not.toMatch(/\b(left|right|top|width|height):\s*-/);
  });

  it("hides every box in it and lets nothing be pressed", () => {
    for (const sel of [".ts-stage[data-away]", ".ts-stage[data-away] *"]) {
      expect(declarationsFor(sel).join(" ")).toMatch(/visibility:\s*hidden/);
      expect(declarationsFor(sel).join(" ")).toMatch(/pointer-events:\s*none/);
    }
  });
});

describe("what xterm does with a terminal off the screen", () => {
  const dir = createRequire(import.meta.url).resolve("@xterm/xterm/package.json").replace(/package\.json$/, "");
  const read = (file: string) => readFileSync(`${dir}src/browser/${file}`, "utf8");
  const render = read("services/RenderService.ts");
  const widths = read("renderer/dom/WidthCache.ts");

  it("pauses on an observer entry that does not intersect", () => {
    expect(render).toContain("this._isPaused = entry.isIntersecting === undefined ? (entry.intersectionRatio === 0) : !entry.isIntersecting;");
  });

  it("marks its rows stale while paused and draws them all once it intersects again", () => {
    expect(render).toMatch(/if \(this\._isPaused\) \{\s*this\._needsFullRefresh = true;/);
    expect(render).toMatch(/if \(!this\._isPaused && this\._needsFullRefresh\) \{[\s\S]*?this\.refreshRows\(0, this\._rowCount - 1\);/);
  });

  it("still redraws a paused terminal's rows when its selection is refreshed", () => {
    const body = render.slice(render.indexOf("public handleSelectionChanged("));
    const method = body.slice(0, body.indexOf("\n  }\n") + 4);
    expect(method).toContain("this._renderer.value?.handleSelectionChanged(start, end, columnSelectMode);");
    expect(method).not.toContain("_isPaused");
  });

  it("keeps a character's measured width only when it is above 0, read from a laid-out box", () => {
    expect(widths).toContain("return el.offsetWidth / WidthCacheSettings.REPEAT;");
    expect(widths.match(/if \(width > 0\) \{/g)).toHaveLength(2);
  });
});
