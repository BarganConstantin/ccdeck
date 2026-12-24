// CCD-13 gap 14: a session of another machine named its device in a tag that
// was cut to five letters ("ccdte" for "ccdtest-a") when the row's acts came
// up, and at a narrow window the age went too. The line's parts now share one
// shrink, a million apart, in the order the suffix, the title, the device
// tag; the age and the status never shrink.
import { describe, expect, it } from "vitest";
import { sheetText } from "./sheet-source";

const css = sheetText();
const rule = (sel: string) =>
  [...css.matchAll(new RegExp(`\\n${sel.replace(/[.\[\]="()-]/g, m => `\\${m}`)} \\{([^}]*)\\}`, "g"))].map(m => m[1]).join(";");
const shrink = (sel: string) => Number(/flex: (?:\d+) (\d+) auto/.exec(rule(sel))?.[1]);

// CCD-13 gap 15: a device's line answers as the session rows beside it do.
describe("a device line in the rail", () => {
  it("has the row's hover wash, press, easing and a fine pointer's 24px hit height", () => {
    const main = rule(".session-list .sl-device-main");
    expect(main).toMatch(/min-height: 24px/);
    expect(main).toContain("transition: background var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease)");
    expect(css).toContain(".session-list .sl-device-main:hover { background: var(--ctl-fill); }");
    expect(rule(".session-list .sl-device-main:active:not(:disabled)")).toContain("transform: scale(var(--press))");
  });
});

describe("the compact rail row's cut order", () => {
  it("flattens the name's wrapper so every part is an item of one line", () => {
    expect(rule(".session-list .sl-row[data-compact] .sl-name")).toContain("display: contents");
  });

  it("cuts the suffix, then the title, then the device tag, a million apart", () => {
    const order = [
      ".session-list .sl-row[data-compact] .sl-suffix",
      ".session-list .sl-row[data-compact] .sl-name[data-suffix] > .sl-label",
      ".session-list .sl-device-tag",
    ].map(shrink);
    for (const n of order) expect(Number.isFinite(n)).toBe(true);
    for (let i = 0; i < order.length - 1; i++) expect(order[i]).toBeGreaterThanOrEqual(1e6 * order[i + 1]);
    expect(shrink(".session-list .sl-row[data-compact] .sl-label")).toBe(order[1]);
  });

  it("gives the title a floor, so the tag's ellipsis comes only after it", () => {
    expect(rule(".session-list .sl-row[data-compact] .sl-label")).toMatch(/min-width: \d+ch/);
    expect(rule(".session-list .sl-device-tag")).toContain("min-width: 0");
    expect(rule(".session-list .sl-device-tag")).toContain("text-overflow: ellipsis");
  });

  it("does not cap the tag's padding box at nine letters, the cause of the cut", () => {
    expect(rule(".session-list .sl-device-tag")).not.toContain("max-width: 9ch");
    expect(rule(".session-list .sl-device-tag")).toMatch(/max-width: calc\(16ch \+ 10px\)/);
  });

  it("never shrinks the age or the status", () => {
    expect(rule(".session-list .sl-row-status")).toContain("flex: none");
    expect(rule(".session-list .sl-time")).toContain("flex: none");
  });
});
