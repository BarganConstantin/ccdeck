import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const styles = (name: string) => readFileSync(join(__dirname, "../styles", name), "utf8");
const css = styles("workspace-split.css");
const forced = styles("touch-and-forced-colours.css");
const rule = (sel: string) => {
  const i = css.indexOf(sel + " {");
  expect(i, sel).toBeGreaterThan(-1);
  return css.slice(i, css.indexOf("}", i));
};

describe("Claude provider avatar eyes", () => {
  const eyes = rule('.provider-avatar[data-provider="claude"]::after');
  it("paints a black eye layer over the avatar box", () => {
    expect(eyes).toContain("background-color: #000");
    expect(eyes).toContain("inset: 0");
    expect(eyes).toContain("position: absolute");
    expect(rule('.provider-avatar[data-provider="claude"]')).toContain("position: relative");
  });
  it("masks exactly the two eye rectangles of the 24-unit artwork", () => {
    const svg = readFileSync(join(__dirname, "../assets/providers/claude-code.svg"), "utf8");
    expect(svg).toContain("M6 10.949h1.488V8.102H6");
    expect(svg).toContain("10.51 0H18V8.102h-1.49");
    expect(eyes).toContain("viewBox='0 0 24 24'");
    expect(eyes).toContain("M6 8.102h1.488v2.847H6zM16.51 8.102H18v2.847h-1.49z");
  });
  it("leaves the body mask and Codex untouched, and gives only Claude the layer", () => {
    expect(rule(".provider-avatar::before")).toContain("background-color: currentColor");
    expect(css).not.toMatch(/data-provider="codex"\]::after/);
    expect(css).not.toMatch(/provider-monogram::after/);
    expect(css.match(/\.provider-avatar[^{]*::after/g)).toHaveLength(1);
  });
  it("keeps the eyes as holes in forced colours", () => {
    expect(forced).toMatch(/\.provider-avatar\[data-provider="claude"\]::after \{[^}]*background-color: Canvas/);
  });
});
