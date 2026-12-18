// Auto-switch's popover holds the chips, the Custom field and `save` inside its
// edge.
//
// The popover is drawn at the top of the document (AnchoredPopover portals
// it), so a rule written under the Accounts row never reaches what is in it,
// and `.ap-pop`'s own 220px loads after the Accounts sheet and won a tie of one
// class against one. At 220 the field took the whole row and `save` sat past
// the right edge, cut. These read the sheet, because the cut only shows in a
// browser.
import { describe, expect, it } from "vitest";
import { sheetText } from "./sheet-source";

const css = sheetText();
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
};

describe("Auto-switch popover fit", () => {
  it("is 320 wide with two classes, so `.ap-pop`'s 220 does not win, and never wider than the window", () => {
    const pop = rule(".ap-pop.ap-auto-pop");
    expect(pop).toMatch(/width:\s*320px/);
    expect(pop).toMatch(/max-width:\s*calc\(100vw - 16px\)/);
    expect(css).not.toMatch(/(^|[},\s])\.ap-auto-pop\s*\{/);
  });

  it("names the Custom field by its own wrapper, never by the Accounts row it is portaled out of", () => {
    expect(css).not.toMatch(/\.ap-policy\s+\.ap-threshold-input/);
    expect(css).toMatch(/\.ap-threshold-field \.ap-threshold-input\s*\{\s*width:\s*64px;/);
    expect(css).toMatch(/\.ap-threshold-field \.ap-threshold-input\s*\{\s*min-height:\s*24px;/);
  });

  it("keeps the field and `save` one height and wraps `save` under the field rather than past the edge", () => {
    const form = rule(".ap-threshold-form");
    expect(form).toMatch(/flex-wrap:\s*wrap/);
    expect(form).toMatch(/align-items:\s*stretch/);
  });
});
