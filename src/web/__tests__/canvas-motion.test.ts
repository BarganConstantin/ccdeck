// Four motion defects that only the stylesheet can be asked about — there is no
// jsdom here, so nothing rendered can be observed and the rules themselves are
// the evidence.
//
// #259: .tool-burst-wrap eased `top` and not `left`. ToolBursts rewrites both
// from the viewport on every pan and zoom frame, and the SVG leader line to the
// same bubble is redrawn from those coordinates with no easing at all, so the
// pill trailed its own connector down the screen for 220ms of every vertical
// move — and equally for the sibling index shift the easing was added for. Both
// axes are transitioned together or neither is; the connector cannot ease, so
// it is neither.
//
// #260: every reduced-motion block in the sheet covered the accounts panel, the
// success mark or the relayout easing. The canvas — spinning orbits, marching
// dashes, wobbling emoji, a bubble flying out of an agent per tool call — was
// untouched. The sweep below holds the whole canvas to it: any rule there that
// animates, or that eases a property which moves the element, must be answered
// by a rule of the same selector inside a prefers-reduced-motion block, placed
// later so it wins the tie. Coverage is matched on the exact selector because
// a media query adds no specificity: `.tool-burst { animation: none }` does not
// reach `.tool-burst.status-done`.
//
// #266: the hover lift on a clickable bubble was dead. bubble-spawn runs with
// `both` and so keeps filling its 100% transform for the element's whole life,
// and animation declarations outrank author rules while they fill. The lift is
// the independent `translate` property now, which composes with the animated
// transform instead of losing to it.
//
// #267: the press convention this codebase invented — scale(0.97), neutralised
// under reduced motion — was on four controls and missing from nine more.
//
// #355: fifteen further controls declared `cursor: pointer` and had no `:active`
// rule of any kind, so a press on the session row, a tool bubble, the context
// donut or the Restart button was indistinguishable from a hover. The
// enumeration below is no longer a snapshot of what happened to exist when it
// was written: the sweep at the end holds it against every `cursor: pointer`
// rule in the sheet, so the next pressable control either joins the convention
// or is written down as an exception.
//
// #356: one job, several answers, twice over. Nine rules run the `pulse`
// keyframes and five of them paint --inflight and mean "this is running right
// now" — they beat at 1.2s, 1.1s and 1.4s across two easings. And three centred
// dialogs over a dimmed backdrop are reached from this canvas through one
// useModalDismiss, of which one arrived on fadeIn + popIn and two were simply
// present on the next frame. Both families are swept at the bottom of this file,
// each derived from something the sheet says about itself rather than from a
// list: the pulses by the colour token they paint, the dialogs by the shape they
// are laid out in.
//
// Deliberately outside the canvas sweep: the topbar, banners and sidebar, whose
// single status dots pulse opacity in a fixed strip rather than across the
// surface the deck is watched on. (.cat-filter-bar, chrome that floated over
// the canvas, was the other; it is a group of the canvas bar's ⋯ menu since
// V4 top-10 #5, and nothing floats there now.)
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { sheetText } from "./sheet-source";

const web = fileURLToPath(new URL("..", import.meta.url));
/** Comments quote declarations while explaining them; strip before reading. */
const css = sheetText().replace(/\/\*[\s\S]*?\*\//g, "");
const bursts = readFileSync(join(web, "components/ToolBursts.tsx"), "utf8");

type Rule = { selector: string; body: string; reduced: boolean; at: number };

/** The `{…}` opened at `open`, and the index of its closing brace. */
function block(src: string, open: number): [string, number] {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return [src.slice(open + 1, i), i];
  }
  throw new Error("unbalanced braces in styles.css");
}

/** Flat rule list. @keyframes are skipped — their `0%`/`to` are not selectors —
 *  and every other at-rule is descended into, carrying the reduced-motion flag
 *  and an absolute source position down with it. */
function collect(src: string, base: number, reduced: boolean, out: Rule[]): Rule[] {
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf("{", i);
    if (open < 0) break;
    const prelude = src.slice(i, open).replace(/\s+/g, " ").trim();
    const [inner, end] = block(src, open);
    if (prelude.startsWith("@keyframes")) {
      // not a rule
    } else if (prelude.startsWith("@")) {
      collect(inner, base + open + 1, reduced || /prefers-reduced-motion\s*:\s*reduce/.test(prelude), out);
    } else if (prelude) {
      out.push({ selector: prelude, body: inner, reduced, at: base + open });
    }
    i = end + 1;
  }
  return out;
}

const all = collect(css, 0, false, []);

/** Commas inside cubic-bezier() and color-mix() are not list separators. */
function splitTop(value: string): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    else if (value[i] === ")") depth--;
    else if (value[i] === "," && depth === 0) { parts.push(value.slice(start, i)); start = i + 1; }
  }
  parts.push(value.slice(start));
  return parts.map(p => p.trim()).filter(Boolean);
}

const decl = (body: string, prop: string): string | null => {
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:([^;]*)`).exec(body);
  return m ? m[1].replace(/\s+/g, " ").trim() : null;
};

/** Property names from a `transition` shorthand — the first token of each part. */
const transitioned = (body: string): string[] => {
  const value = decl(body, "transition");
  if (value == null || value === "none") return [];
  return splitTop(value).map(p => p.split(/\s/)[0]).filter(p => p !== "none");
};

/** Properties whose change moves the element on screen. Opacity, colour, stroke
 *  and shadow are not here: a fade is the recommended reduced-motion answer,
 *  not the thing being escaped from. */
const MOVES = new Set([
  "transform", "translate", "rotate", "scale", "all",
  "top", "left", "right", "bottom", "inset", "width", "height", "margin",
]);

/** Every selector in a list, normalised so two spellings of one selector match. */
const selectors = (rule: Rule): string[] =>
  splitTop(rule.selector).map(s => s.replace(/\s*([>+~])\s*/g, " $1 ").replace(/\s+/g, " ").trim());

const CANVAS = /(^|[\s>+~])(\.canvas-wrap|\.react-flow|\.agent-node|\.state-pill|\.tool-burst|\.tool-conn|\.cluster-|\.session-clusters|\.session-group-handle|\.empty-hero|\.ctx-donut)/;
const onCanvas = (sel: string) => CANVAS.test(sel);

/** Selector → the reduced-motion rules that redeclare it, in source order. */
const answers = new Map<string, Rule[]>();
for (const rule of all.filter(r => r.reduced)) {
  for (const sel of selectors(rule)) {
    if (!answers.has(sel)) answers.set(sel, []);
    answers.get(sel)!.push(rule);
  }
}

/** Canvas rules that put something in motion, one entry per selector. */
const moving: { sel: string; why: string; at: number }[] = [];
for (const rule of all.filter(r => !r.reduced)) {
  const animation = decl(rule.body, "animation") ?? decl(rule.body, "animation-name");
  const travels = transitioned(rule.body).filter(p => MOVES.has(p));
  for (const sel of selectors(rule)) {
    if (!onCanvas(sel)) continue;
    if (animation != null && animation !== "none") moving.push({ sel, why: `animation: ${animation}`, at: rule.at });
    if (travels.length) moving.push({ sel, why: `transition: ${travels.join(", ")}`, at: rule.at });
  }
}

const uncovered = moving.filter(m =>
  !(answers.get(m.sel) ?? []).some(r => r.at > m.at));

describe("reduced motion reaches the canvas, not just the panels", () => {
  it("answers every canvas animation with a rule of the same selector", () => {
    expect(uncovered.filter(m => m.why.startsWith("animation")).map(m => `${m.sel} — ${m.why}`)).toEqual([]);
  });

  it("answers every canvas transition that carries the element somewhere", () => {
    expect(uncovered.filter(m => m.why.startsWith("transition")).map(m => `${m.sel} — ${m.why}`)).toEqual([]);
  });

  it("sees the motion it is sweeping for, so a passing run means something", () => {
    // If a rename ever slips the canvas out of CANVAS, this collapses first.
    // The floor is 15, not 20: V4's motion spec took the done flash, the error
    // shake, the emoji wobble, the nodeExit and the bubble exit keyframes, and
    // their per-status rules, off the canvas.
    expect(moving.length).toBeGreaterThan(15);
    for (const sel of [".tool-burst", ".tool-burst.sub",
                       ".react-flow__node", ".tool-conn.status-inflight", ".cluster-card", ".agent-node"]) {
      expect(moving.some(m => m.sel === sel), sel).toBe(true);
    }
  });

  it("keeps the canvas legible instead of switching it off wholesale", () => {
    // A tool bubble still has to announce itself: its rise becomes the fade
    // (the same keyframes name, the 4px of travel is what goes). Its exit is
    // opacity only already, in Exit, so it needs no answer of its own.
    const rm = all.filter(r => r.reduced);
    const entering = rm.find(r => selectors(r).includes(".tool-burst"))!;
    expect(decl(entering.body, "animation")).toMatch(/^burst-fade-in /);
    expect(/@keyframes burst-fade-in\s*\{[^]*?\n\}/.exec(css)![0]).not.toMatch(/transform|translate|scale/);
    const leaving = all.find(r => r.selector === ".tool-burst.fading")!;
    expect(decl(leaving.body, "opacity")).toBe("0");
    expect(transitioned(leaving.body).filter(p => MOVES.has(p))).toEqual([]);
    // The status colours are what "in flight" and "done" fall back to, so no
    // reduced-motion rule may take the classes that carry them away.
    for (const rule of rm) expect(rule.body).not.toMatch(/(^|;)\s*(background|border-color|color)\s*:/);
  });
});

describe(".tool-burst-wrap and the connector drawn to it", () => {
  const wrap = all.find(r => r.selector === ".tool-burst-wrap")!;

  it("eases both of the axes it is positioned on, or neither of them", () => {
    const eased = transitioned(wrap.body);
    expect(eased.includes("left")).toBe(eased.includes("top"));
  });

  it("eases neither, because the leader line to the bubble cannot ease with it", () => {
    expect(transitioned(wrap.body).filter(p => MOVES.has(p))).toEqual([]);
    const conn = all.find(r => r.selector === ".tool-conn")!;
    expect(transitioned(conn.body).filter(p => MOVES.has(p))).toEqual([]);
  });

  it("promotes only the property still written per frame", () => {
    // A pan or zoom frame writes one transform, on the layer that carries the
    // camera for every bubble; the wraps under it are not written per frame and
    // are not promoted (tool-bursts-camera.test.ts draws the layer at two
    // cameras).
    const world = all.find(r => r.selector === ".tool-bursts-world")!;
    expect(decl(world.body, "will-change")).toBe("transform");
    expect(decl(wrap.body, "will-change")).toBeNull();
  });

  it("is still positioned by both axes in JS, so the pairing is not theoretical", () => {
    const style = /const wrapStyle[\s\S]*?\};/.exec(bursts)![0];
    expect(style).toMatch(/left:\s*`\$\{b\.worldX\}px`/);
    expect(style).toMatch(/top:\s*`\$\{b\.worldY\}px`/);
  });
});

describe("the hover lift on a clickable bubble", () => {
  const hover = all.find(r => r.selector === ".tool-burst.clickable:hover")!;
  const base = all.find(r => r.selector === ".tool-burst.clickable")!;

  it("rises with a transform it no longer holds, and lifts with the property that composes anyway", () => {
    // V4's motion spec: the rise is opacity and 4px of y, Base, and it does not
    // fill after it ends (`backwards`, not `both`), so nothing pins the bubble's
    // opacity or transform for its life. The lift stays on `translate`, which
    // composes with any transform and cannot lose to one.
    const rise = decl(all.find(r => r.selector === ".tool-burst")!.body, "animation")!;
    expect(rise).toMatch(/burst-rise/);
    expect(rise).toMatch(/\bbackwards\b/);
    expect(rise).not.toMatch(/\b(both|forwards)\b/);
    expect(/@keyframes burst-rise\s*\{[^]*?\n\}/.exec(css)![0]).toMatch(/transform\s*:/);
  });

  it("lifts with a property the keyframes do not own", () => {
    expect(decl(hover.body, "transform")).toBeNull();
    expect(decl(hover.body, "translate")).toBe("0 -1px");
  });

  it("eases the lift; the shadow lands at once, since only transform and opacity animate", () => {
    const eased = transitioned(base.body);
    expect(eased).toContain("translate");
    expect(eased).not.toContain("box-shadow");
  });
});

/** A press: the `:active` selector, the scale it shrinks to, and the property
 *  that carries it. `transform` for all but one — the tool bubble's transform is
 *  owned for the element's whole life by the filling bubble-spawn keyframe, the
 *  same conflict that put its hover lift on `translate`, so its press is the
 *  independent `scale` property and composes instead of losing. */
type Press = [selector: string, scale: string, prop: "transform" | "scale"];

/** Every custom-styled control that answers a press, with the scale it uses:
 *  0.94 where the target is an 18–28px icon and three percent would be
 *  sub-pixel, 0.97 where a label makes three percent visible. The sweep at the
 *  bottom holds this list against every `cursor: pointer` rule in the sheet, so
 *  it is the spec for what a pressable control does rather than a record of
 *  which ones had been got to. */
const PRESSES: Press[] = [
  [".session-history-row:active:not([aria-disabled=\"true\"]):not(:focus-visible)", "0.97", "transform"],
  [".up-session-open:active", "0.97", "transform"],
  [".su-id summary:active", "0.97", "transform"],
  [".empty-hero .empty-help summary:active", "0.97", "transform"],
  [".tr-details > summary:active", "0.97", "transform"],
  [".tr-activation > summary:active", "0.97", "transform"],
  [".tr-monitor-footer summary:active", "0.97", "transform"],
  [".tr-tab:active", "0.97", "transform"],
  [".tr-message:active", "0.97", "transform"],
  [".tr-help summary:active", "0.97", "transform"],
  [".tr-inline-copy:active", "0.97", "transform"],
  [".tr-json-tree summary:active", "0.97", "transform"],
  [".tr-file-picker:active", "0.97", "transform"],
  // V4's button: the press reads --press and holds back under keyboard focus.
  ["button.btn:active:not(:disabled):not(:focus-visible)", "var(--press)", "transform"],
  ['.ui-button:active:not(:disabled):not(:focus-visible):not([aria-disabled="true"])', "var(--press)", "transform"],
  // Every panel and dialog header close, in one entry. This used to be five —
  // `.sd-close` at 0.97 and `.detail-close`, `.ctx-modal-close` and `.uh-close`
  // at 0.94, with the rest pressing as `button.btn` because they were wearing
  // `btn icon-btn` — and the five are one control now. 0.94 is the number the
  // sheet's own rule asks for at this size, and it is what three of the four
  // already used; `.sd-close`'s 0.97 was three percent of a 16px box, which is
  // half a pixel and was never visible.
  [".glyph-btn:active:not(:disabled):not(:focus-visible)", "0.94", "transform"],
  // The machine panel's process-table column headers, which stopped being inert
  // cells in #739. 0.97 like every other labelled control: the ink is a
  // three-letter word, and 0.94 of a 40px cell would read as a jump rather than
  // as a press.
  // The process table's column headers, in the panel and in the modal that
  // lists every candidate — one selector, because it is one control.
  [":is(.sysdetail, .pl-body) .sd-sort:active", "0.97", "transform"],
  // The account report's column names, the same header in its own table.
  [".ap-report-table .sd-sort:active", "0.97", "transform"],
  // Claude FM's character. 0.94, the tier a control with no label wears: the
  // sprite IS the ink, and 0.97 of it would be invisible against a character
  // that is very likely bobbing at the moment it is pressed.
  [".fm-sprite:active", "0.94", "transform"],
  // The whole THERMAL section, which opens its own history (#738). A block that
  // opens something, like `.sl-row` and `.bw-ep-head` above — same tier, same
  // number.
  [".sysdetail .sd-open:active", "0.97", "transform"],
  // The block under each of those headings, which takes the press the whole
  // button took before #1771 moved the readings out of it and forwards it to
  // the heading. The same block, so the same number.
  [".sysdetail .sd-reading:active", "0.97", "transform"],
  // `Connection details` in the network section — the panel's one disclosure,
  // a row rather than a section, and pressed at the same 0.97 as the block
  // above it: it is a labelled control in the same panel, and a second number
  // for a second shape would make one panel answer a press two ways.
  [".sysdetail .sd-detail:active", "0.97", "transform"],
  // Busiest processes is `.sd-open` too now. It was the one section that could
  // not be — its column headers are buttons and a button cannot contain one —
  // and it drew eight rows with a small `more` beside the heading, each of
  // which had its own entry here. The rows are gone and the section is the
  // button above, so the two entries went with them.
  [".topbar .count-pill.waiting-stat:active", "0.97", "transform"],
  // (The queue's names and its "+N more" are the count's popover now, V4's
  // V4's top bar; its rows answer a press with a fill, like the menus' — EXEMPT.)
  // The chrome's eight panel and dialog controls, wherever they stand: the
  // edge stripes, the phone's dock, the topbar's corner (EdgeRails.tsx). One
  // rule for all three placements, because they are one control; 0.97 because
  // the dock's and the corner's carry their word. A stripe's door is a glyph
  // alone, V4's Icon button, and presses at 0.94 (v4-bars.test.ts pins it).
  [".rail-btn:active", "0.97", "transform"],
  // The permission ask beside it, at the same scale for the same reason: it is
  // a labelled control, and 0.94 of a two-word pill reads as a jump.
  [".topbar button.v:active", "0.97", "transform"],
  [".ap-manage-btn:active:not(:disabled)", "0.97", "transform"],
  [".ap-more:active", "0.94", "transform"],
  // The account rows in the LAN section, which are labels wrapping their own
  // checkbox: a 13px box is under the 24px SC 2.5.8 asks for, so the target is
  // the whole sentence and the sentence is what answers the press. 0.97 like
  // every other labelled control.
  [".ap-lan-pick:active", "0.97", "transform"],
  // The LAN section's two foot words — `+ add a deck` and `name & shared
  // logins`. They gave up their pills so the one press the section is for could
  // have the column, and a control with no box still owes an answer to a press.
  // 0.97 like every other labelled control.
  [".ap-lan-word:active:not(:disabled)", "0.97", "transform"],
  // The Local network intro card: a button the size of a section, pressed
  // like the labelled buttons it sits among.
  [".ap-lan-intro:active:not(:disabled)", "0.97", "transform"],
  [".ap-fix:active", "0.97", "transform"],
  // The quiet "Report this" on a warning's popover (#1853): a text button, so it
  // takes the press the way the Projects report's Copy does rather than an edge.
  [".ap-issue-report:active", "0.97", "transform"],
  [".ap-failure-x:active", "0.94", "transform"],
  // The switch is not here any more: V4's press is the knob stretching to 18px
  // (menus.css, V4's motion rules for the Switch), not the whole track scaling, so there is
  // no `transform: scale` on `.switch:active` to list.
  [".ap-field select:active:not(:disabled)", "0.97", "transform"],
  // Browser Watch's two range selects, in the same language as the panel's:
  // the popup opens anchored to this box, so 0.97 rather than 0.94.
  [".bw-settings select:active:not(:disabled)", "0.97", "transform"],
  // The usage panel's session heading, which opens and shuts the one unbounded
  // block in it. 0.97 like every other labelled control — the target is the
  // whole 250px heading rather than the 9px chevron drawn on it.
  [".up-disclose:active", "0.97", "transform"],
  // The overview's help disclosure. 0.94 like the other small round controls
  // it is shaped as: a 16px circle is a box, and 0.97 of a box that size is
  // not visible.
  [".bw-help:active", "0.94", "transform"],
  // An inactive account's one verb, a word on the control fill: a labelled
  // control, 0.97 like every other one.
  [".ap-switch:active:not(:disabled)", "0.97", "transform"],
  // CHANGED ON PURPOSE (V4's Figma): the Auto-switch popover's chips and
  // options, and the Move list's rows are labelled controls too, 0.97 like the
  // rest. The row that opens it is one of the column's `.ap-nav` rows now.
  [".ap-chip:active:not(:disabled)", "0.97", "transform"],
  [".ap-auto-option:active:not(:disabled)", "0.97", "transform"],
  [".ap-slot-row:active:not(:disabled)", "0.97", "transform"],
  [".ap-sign-in:active:not(:disabled)", "0.97", "transform"],
  // #856's two disclosures: a warning that opens its reason, a pace note that
  // opens its number. Text-weight, and still a thing being pressed — the
  // reason #355 gave — so 0.97 of a word.
  [".ap-issue:active", "0.97", "transform"],
  ["button.qb-pace:active", "0.97", "transform"],
  // The one press on the live account's notice, a labelled control.
  [".ap-notice-fix:active", "0.97", "transform"],
  [".ap-side:active", "0.97", "transform"],
  [".ap-proj-copy:active", "0.97", "transform"],
  [".aa-tab:active", "0.97", "transform"],
  // The sign-in's "Paste a code, if the page shows one" disclosure: a
  // sentence that opens the code field. A labelled control, so 0.97.
  [".aa-code > summary:active", "0.97", "transform"],
  // CHANGED ON PURPOSE: the tool legend's items and its "Show all" are gone;
  // the one "Tools" button stands at every width. A labelled control, so 0.97.
  // CHANGED ON PURPOSE (V4 top-10 #5): .cat-filter-tools:active at 0.97 → gone, because
  // the floating Tools button is gone: its rows are a group of the canvas bar's ⋯ menu,
  // and ⋯ presses as the bar's other buttons do (.react-flow__controls-button, above).
  [".ctx-donut:active", "0.94", "transform"],
  [".uh-range-btn:active", "0.97", "transform"],
  [".ta-period-btn:active", "0.97", "transform"],
  [".uh-bar-col:active", "0.97", "transform"],
  [".session-list .sl-row:active", "0.97", "transform"],
  // A device's line at the foot of the rail (CCD-13): a row of the list like the
  // session rows above it, so it answers the same press.
  [".session-list .sl-device-main:active:not(:disabled)", "0.97", "transform"],
  // A card of the phone's Board (critique 3, point 7): a session's row, at the row's tier.
  [".phone-board .pb-card:active", "0.97", "transform"],
  // The rail's header icon buttons (Plus, and the phone's close), 24px icons: the icon tier.
  // Renamed from .sl-close for V4's header, which has two such buttons.
  [".session-list .sl-icon-btn:active", "0.94", "transform"],
  // The scope button beside the title, a 24px quiet button: the icon tier too.
  [".session-list .sl-scope:active", "0.94", "transform"],
  // A row's one act (Hide from list, Show in list), a 24px icon button at the
  // row's trailing edge: the icon tier, as the header's buttons above.
  [".session-list .sl-row-act:active", "0.94", "transform"],
  // The rail's usage meter, a labelled row that opens Usage: the rows' tier.
  // Browser Watch's episode disclosure. Same tier and same number as the row
  // above it: a full-width row that opens to show what it is summarising.
  [".bw-ep-head:active", "0.97", "transform"],
  // Tool activity: a tool's row and a finding are full-width rows that open
  // details, and How this is counted is a disclosure.
  [".ta-row:active", "0.97", "transform"],
  [".ta-highlight:active", "0.97", "transform"],
  [".ta-explain summary:active", "0.97", "transform"],
  // Where the time went: a lane in the ring's legend opens its level, and a
  // part is a full-width row that opens the command or the rest of the list.
  [".tt-lane:active", "0.97", "transform"],
  ["button.tt-part:active", "0.97", "transform"],
  [".sa-session:active", "0.97", "transform"],
  ["button.tool.clickable:active", "0.97", "transform"],
  // The Inspector's kind chips over that list, each a filter for it.
  [".call-kind:active", "0.97", "transform"],
  // (The selected ribbon and its × are gone, V4's top bar.)
  // CHANGED ON PURPOSE (V4's Figma): the command is a box with an icon-only Copy at its end, so the press is the Copy button's (a 24px glyph button, the 0.94 the round glyphs take), not a pill's.
  [".ver-banner .ver-copy:active", "0.94", "transform"],
  [".ver-banner .ver-act:active:not(:disabled)", "0.97", "transform"],
  [".ver-banner .ver-close:active", "0.94", "transform"],
  // A number on the one question's scale: a 24px square with a digit in it,
  // so the 0.94 the round glyphs take.
  [".rating-banner .rating-pick:active", "0.94", "transform"],
  // "Not now": an outlined 28px button with a word in it, so 0.97 like every other labelled control.
  [".rating-banner .rating-later:active", "0.97", "transform"],
  [".tool-burst.clickable:active", "0.97", "scale"],
  // "update anyway" on an import result row. A 10px word in a pill, so
  // 0.97 like every other labelled control rather than the 0.94 the round
  // glyphs take.
  [".aa-result-fix:active", "0.97", "transform"],
  // CHANGED ON PURPOSE (V4 top-10 #3): #820's "Fit all" chip pressed at 0.97
  // with `scale` → it is gone, because the control bar's recenter, which
  // presses like the bar's other buttons, did the very same thing.
  // Re-arrange's Undo, the one pressable part of its strip. A labelled
  // control, so 0.97.
  [".rearrange-undo-act:active", "0.97", "transform"],
  // The spoken-voice disclosure under the custom-sound cards: a full-width
  // row, like `.up-disclose`. A labelled control, so 0.97.
  [".sm-voice summary:active", "0.97", "transform"],
  // A section of Settings, in the nav down its side: a labelled row the width
  // of the nav, pressed like every other labelled control — 0.97.
  [".settings-tab:active", "0.97", "transform"],
  // A search result in Settings (SettingsSearch.tsx), a row of its list.
  [".settings-result:active", "0.97", "transform"],
  // The Other accounts list's expand-all (#1579): a glyph in a 24px box, but a
  // labelled control by its name, like the header's icon buttons — 0.97.
  [".ap-rest-all:active", "0.97", "transform"],
  // The network map's way in, over Local network's row: a glyph in a 26px box,
  // named "Show the network map" like the header's icon buttons — 0.97. And
  // a deck on the map, a 40px disc that opens that deck's own dialog: a
  // labelled control by its name under it, so the same 0.97.
  [".ap-lan-map:active", "0.97", "transform"],
  [".nm-node:active", "0.97", "transform"],
  // The feedback dialog's three kinds (#1853): a word in a segmented track,
  // a <label> round its radio — a labelled control, so 0.97.
  [".fb-kind:active", "0.97", "transform"],
  // With a ccdeck account: the dialog's two tabs, Send without my account,
  // and a row of Your conversations, which opens its thread.
  [".fc-tab:active", "0.97", "transform"],
  [".fc-anon:active", "0.97", "transform"],
  [".fc-row:active", "0.97", "transform"],
  // And the two quiet buttons under its message, Add screenshot and Add
  // details: a glyph or a chevron and their words, labelled controls, so 0.97.
  [".fb-tool:active", "0.97", "transform"],
  // And each screenshot's thumbnail, which is the button that replaces it: a
  // picture named by its label, pressed as the labelled controls are. Each
  // image's remove is a .glyph-btn and presses as one.
  [".fb-shot-pick:active", "0.97", "transform"],
  // The way to a panel's 30-second video on ccdeck.dev: two words and a
  // number, so 0.97 like every other labelled control.
  [".film-link:active", "0.97", "transform"],
  // Settings › About's Source, the same kind of link out of the deck (#2176).
  [".settings-link:active", "0.97", "transform"],
  // Devices' worded switch between User, Host and Port and an SSH alias: a
  // labelled control on its own line, so 0.97 like the links above.
  [".devices-switch:active", "0.97", "transform"],
  // The line a refused settings write leaves under the page head: its give-back
  // press is the banner's word link, 0.97 like .ver-act, and its close is the
  // banner's 24px icon button, 0.94 like .ver-close.
  [".settings-failure-act:active", "0.97", "transform"],
  [".settings-failure-x:active", "0.94", "transform"],
  // Continue on a stopped background session's card (#2193): a word in a
  // 20px pill, a labelled control, so 0.97. And the detail panel's
  // disclosure of the commands it runs, a sentence that opens them.
  [".agent-node .stop-continue:active:not(:disabled)", "0.97", "transform"],
  [".detail-continue-how > summary:active", "0.97", "transform"],
  // The integrations modal (#2178): Back to the list on a narrow window, and
  // the Jira panel's controls — a sprint's header, an issue's disclosure
  // triangle (0.94: a 12px glyph), a board in the picker, a crumb back up its
  // path, and the worded links (Clear filters, Try again). Its rows are
  // exempt, below.
  [".ig-back:active", "0.97", "transform"],
  [".jr-group-toggle:active", "0.97", "transform"],
  [".jr-toggle:active", "0.94", "transform"],
  [".jr-board-item:active", "0.97", "transform"],
  [".jr-crumb:active", "0.97", "transform"],
  [".jr-link-btn:active", "0.97", "transform"],
  // Show more under a sprint: a worded control, 0.97.
  ['.jr-more:active:not([aria-disabled="true"])', "0.97", "transform"],
  // An issue's actions button on a touch screen (⋯, the only way to Move
  // there): a 28px glyph, so 0.94.
  [".jr-move-button:active:not(:disabled)", "0.94", "transform"],
  // The GitHub and GitLab panel (#2179): a group's or a stage's fold, a
  // project in the picker and a link to another item on a page are labelled
  // controls, 0.97. The copy button beside a value is the integrations'
  // shared one, a .glyph-btn, and presses as one (0.94, above). Its rows are
  // exempt, below.
  [".fg-fold:active", "0.97", "transform"],
  [".fgl-repo-option:active", "0.97", "transform"],
  // The same menu's organization rows press as its repository rows do.
  [".fgl-org-option:active", "0.97", "transform"],
  [".fd-jump:active", "0.97", "transform"],
  // A history chart's peak figure, which keeps that minute's reading under the
  // chart: a number and its word, a labelled control, so 0.97.
  [".hist-peak:active", "0.97", "transform"],
  // CHANGED ON PURPOSE (internal #102): the strip over a filled or too narrow
  // split Workspace — a pane's tab and Show all — labelled controls, 0.97.
  [".wsp-tab:active", "0.97", "transform"],
  [".wsp-all:active", "0.97", "transform"],
];

/** What the press declaration has to read, given the property carrying it. */
const pressed = ([, scale, prop]: Press) => {
  // V4's motion rules: the two press scales are tokens now (--press .97 for a
  // labelled control, --press-small .94 for a glyph), so the sweep reads them.
  const token = scale === "0.97" ? "var(--press)" : scale === "0.94" ? "var(--press-small)" : scale;
  return prop === "transform" ? `scale(${token})` : token;
};

/** The control a press belongs to — the selector without its `:active…` tail. */
const owner = (sel: string) => sel.replace(/:active.*$/, "");

/** Controls that say `cursor: pointer` and deliberately stay out of the
 *  convention. An exception has to be written down here, with a reason, rather
 *  than being the silent default it was until #355.
 *
 *  The session header pill joined the sweep in #546, when it stopped claiming a
 *  drag it never had and started saying `cursor: pointer` like the button it
 *  is. The press cannot follow it there: SessionClusters writes this element's
 *  `transform` INLINE on every frame — `scale(min(1, zoom) / zoom)`, the
 *  counter-scale that keeps the label legible through the viewport — and an
 *  inline style beats a stylesheet rule, so `:active { transform: scale(…) }`
 *  would be a declaration the browser discards, which is worse than no
 *  declaration at all. The sheet already says as much a few lines up from the
 *  cursor: "Don't transition transform — it's used inline for viewport scale."
 *  What this control gives back on press instead is the hover brightness it
 *  keeps through the whole gesture, and a fit-view that moves the canvas. */
const EXEMPT: string[] = [
  // The queue popover's rows (V4's top bar) are menu rows: they answer the
  // pointer and a press with the --selected fill, not a scale, like .ap-menu-item.
  ".queue-row",
  // The 100% in the ⋯ menu's Text size row sits between − and + inside a menu:
  // it answers like the menu's rows, with the --selected fill, not a scale.
  ".ts-more-size-pct",
  // CHANGED ON PURPOSE (V4's Figma): the update banner's command box is pressable as a whole (the pill it replaced was), but a 1400px-wide box does not scale; its Copy button is the control that answers the press (`.ver-copy:active`, listed above).
  ".ver-banner .ver-cmd",
  // V4's switch answers a pointer press with its KNOB (it stretches to 18px,
  // menus.css) and not with a scale of the whole track.
  ".switch",
  // Quick open has no motion (V4's motion rules): its esc chip neither eases nor presses.
  ".qo-esc",
  // A panel's header folded by the Inspector is one button the panel's width:
  // it answers with the hover fill and opens the panel; a 320px row scaled on
  // press would shift its title and figures under the pointer.
  ".fold-head",
  // Native Settings disclosures answer through expanded state, without moving labels.
  ".ig-access summary", ".ig-token-help summary", ".settings-row-details summary",
  // What's new's disclosures are full-width reading rows: they answer through
  // the underlined label, the turning chevron and the expanded state, and a
  // row scaled on press would shift the words under the pointer. The Keyboard
  // sheet's Take the tour is the link-shaped word in its footer; it answers the
  // way a link does, with an underline under the pointer.
  // CHANGED ON PURPOSE (V4's Figma): .kh-tour joins the link-shaped words, and
  // What's new's text button (.rn-text-button) is gone: its Take the tour is a
  // bordered .btn now, which the button rule presses.
  ".release-notes .rn-history > summary", ".release-notes .rn-more > summary", ".kh-tour",
  // The Inspector's Details row (V4 top-10 #6) is the same kind of full-width
  // reading row: it answers by opening, its chevron turning and its words
  // lifting to --text under the pointer; a row scaled on press would slide
  // "Details" and its count out from under the pointer.
  ".detail-more > summary", ".ctx-files-toggle",
  // CHANGED ON PURPOSE (memory file viewer): a memory file's row in the Context tab is the
  // same kind of full-width reading row: it answers with the hover fill and
  // opens the file in a dialog, and a row scaled on press would slide the
  // file's name and size out from under the pointer.
  ".ctx-md-open",
  // CHANGED ON PURPOSE (#2591): New session's "Session options" row is the
  // same kind of full-width disclosure row: it answers by opening and its
  // chevron turning, and a row scaled on press would slide its summary out
  // from under the pointer.
  ".ns-options-summary",
  // Radio uses pointer-only feedback on the control or its child glyph.
  // Range thumbs and map markers must retain fixed interaction geometry.
  ".radio-cluster-preview > div > .radio-cluster-station",
  ".radio-collections .radio-collection", ".radio-controls .sm-row input",
  '.radio-controls input[type="range"]::-moz-range-thumb',
  '.radio-controls input[type="range"]::-webkit-slider-thumb',
  ".radio-filter-back", ".radio-filter-field", ".radio-filter-heading .icon-btn", ".radio-workspace-toggle",
  ".radio-filter-chip", ".radio-filter-toggle",
  ".radio-daily", ".radio-filter-option", ".radio-filter-trigger", ".radio-loading > .icon-btn",
  ".radio-mobile-view .radio-view", ".radio-own summary", ".radio-own-station",
  ".radio-panel .icon-btn", ".radio-pin", ".radio-play",
  ".radio-regions .radio-region", ".radio-reset", ".radio-station-pick",

  // The version at the status bar's end (opens the release notes). The status
  // bar moves nothing (v4-status-bar.test.ts: no transition, animation or
  // transform in its sheet), so the version answers with the hover fill only.
  ".statusbar-version",
  // The status bar's "? Keys", drawn once every key of a layer is learned (V4
  // top-10 #5): the keyboard sheet's door. Exempt for the version's reason: the
  // bar moves nothing, so it answers with the hover fill and the sheet opening.
  ".statusbar-keys",
  // Companion selection answers through its radio check and chosen preview.
  ".character-choice",
  // A day column in the Projects report's chart, clickable to reveal that day's
  // breakdown. It stays out of the transform convention for the reason a thin
  // bar always does: a 3-to-26px column scaled on press moves out from under
  // the pointer, and the width is data (the day's share of the plot), not a
  // control's own size. The feedback it gives instead is a box-shadow ring it
  // keeps through hover and while selected — the same "brightness held through
  // the gesture" answer `.cluster-label` gives.
  ".ap-proj-day",
  // An arc of Tool activity's Where the time went ring, for the same reason:
  // its length is the lane's share of the time, and an arc scaled on press
  // leaves the ring. It thickens under the pointer, and its row in the legend
  // is the control that answers a press (and the keyboard).
  ".tt-arc",
  ".cluster-label",
  // A row in the share picker, which is a <label> and not a second
  // control: it carries `cursor: pointer` because the whole row is the
  // checkbox's hit area, and the press it starts is already answered by
  // the box ticking. The same argument as `.bw-switch` below, and the
  // same cost if it were ignored — scaling the row would move the address
  // out from under the pointer to say what the tick has just said.
  ".sa-row",
  // An option row in a corner alert's several-answer question: a <label>
  // around its tick box, exempt for `.sa-row`'s reason. The box ticking is
  // the answer to the press, and a scaled row would slide the option's
  // words out from under the pointer.
  ".ca-pick",
  // Browser Watch's "what is this?" — underlined text inside a sentence, not a
  // box. #355's argument for joining the convention was that a 9px word is
  // still a thing being pressed; the argument against it here is that this one
  // is shaped as a link and scaling a run of inline text shifts the words
  // around it. It discloses a paragraph and changes nothing else.
  ".bw-why",
  // The status bar's switch LABEL, which is a label and not a second control:
  // it carries `cursor: pointer` because clicking the words toggles the switch
  // via `htmlFor`, and the press it starts is already answered — by the knob
  // travelling and by the switch's own 0.97. Scaling the label too would move
  // the words out from under the pointer to say a second time what the switch
  // beside them has already said.
  ".bw-switch",
  // The LAN dialog's "or let them find this deck on their own" — a <summary>,
  // which is a disclosure triangle rather than a box. Same argument as
  // `.bw-why` above and the same cost if it were ignored: it is a run of 10px
  // text inside a paragraph, and scaling it would shift the words around it to
  // report something the triangle has already turned to say. It discloses a
  // command and changes nothing else.
  ".ap-lan-reach-fix > summary",
  // Account capacity's "How usage is calculated" (#1713) — a <summary> set as
  // a line of 12px text beside its drawn mark, the same kind of control as the
  // LAN dialog's above. It discloses two paragraphs and changes nothing else,
  // and it answers the press by its text lifting to --text while it is open.
  ".ap-report-how > summary",
  // Text view switches, chart-day selection and native disclosures answer
  // through selection/expansion; scaling would move labels or chart data.
  // Usage-history provider selection and native disclosure keep labels still.
  ".qh-provider",
  ".qh-readings summary",
  ".ap-reset-day-button",
  ".ap-reset-disclosure > summary",
  ".ap-reset-about summary",
  // Account detail disclosure uses its native expanded state; names stay still.
  ".ap-reset-account > summary",
  // Full identity is revealed through native details, without moving labels.
  ".ap-reset-next-account > summary",
  // Coverage links open and focus native disclosures without moving text.
  ".ap-reset-coverage-link",
  // The version at the status bar's end (opens the release notes). The status
  // bar moves nothing (v4-status-bar.test.ts: no transition, animation or
  // transform in its sheet), so the version answers with the hover fill only.
  ".statusbar-version",
  // Companion selection answers through its radio check and chosen preview.
  ".character-choice",
  // The file input is an invisible hit target stretched over its visible label.
  // The label owns the press feedback; transforming this overlay would only
  // move the hit target and is not visible to the user.
  ".tr-file-picker input",
  // A machine's row in the LAN list. The whole row is the door to that deck's
  // dialog, and a dense list of machines answers a press the way a desktop list
  // does: its tone deepens and nothing moves. A row that scaled slid the name
  // two pixels under the pointer and eased back under the dialog it had just
  // opened. The verb on the end of the row keeps its own 0.97.
  ".ap-lan-who",
  // The rows of an account's ⋯ menu, for the reason the LAN list's are above:
  // a menu answers a press the way a desktop menu does, its row's fill
  // deepening and nothing moving. A row that scaled would slide its word out
  // from under the pointer in the instant before the menu turns into the form
  // that word opened.
  ".ap-menu-item",
  // An account's row, which is the door to its detail, and the column's
  // navigation rows (the fold, Auto-switch, Local network) — rows in a desktop list, answered the
  // way the LAN list's machines are: the tone deepens and nothing moves. A row
  // that scaled would slide the name and its numbers out from under the
  // pointer in the instant the row opens. The controls on an account row keep
  // their own 0.97.
  ".ap-row-open",
  ".ap-nav",
  // (The Other accounts list's order was a native select here, exempt because
  // the platform's own list answered its press. It is a menu button now
  // (V4's Figma), pressed like the controls listed above.)
  // A theme choice. Its press is answered by the whole deck changing theme and
  // the frame moving to it; a 118px preview scaled by 3% lurches rather than
  // clicks, and the hover plate under it already deepens.
  ".appearance-theme",
  // A row in the GitHub and GitLab panel (#2179) — a change, pipeline or
  // issue in a list, a job or a pipeline on an item's page — is the door to
  // its item, answered the way an account's row is: its tone deepens a step
  // and nothing moves. A full-width row that scaled slid its title and facts
  // out from under the pointer in the instant the item opened.
  ".fg-row",
  // A branch row's hit area in the GitHub and GitLab panel (#2179): an empty
  // button stretched over the row so the copy button and Create merge request
  // inside it stay controls of their own. Scaling it would move only the
  // invisible hit target; the row answers with its fill, as the LAN list's do.
  ".fgl-hit",
  // A row in the Jira panel (#2178) — an issue or a sub-task in the backlog,
  // a sub-task on an issue's page — is the door to its issue, answered as the
  // GitHub and GitLab panel's rows are: its tone deepens a step and nothing
  // moves.
  ".jr-row-main",
  ".jr-detail-sub",
  // An item in a Jira issue's actions menu (Move…), answered the way the
  // account menu's items are: the fill deepens and nothing moves, so the word
  // stays under the pointer as the menu turns into the form it opens.
  ".jr-action-item",
  // A row in quick open (⌘K) runs what it names and the field is gone on the
  // release, so it answers as the deck's other list rows do: its fill
  // deepens a step and nothing moves.
  ".qo-row",
  // CHANGED ON PURPOSE (internal #106): a project row in New session's picker
  // is quick open's row in a listbox (its height, radius and --selected fill).
  // It answers the same way: the fill under the pointer and the tick on the
  // chosen row, and nothing moves, so its name and path stay under the pointer.
  ".ns-option",
  // The rail's group headers that fold and its "N more" line (V4's Attention
  // rail): rows of a list that open the rest of it, answered as the deck's
  // other list rows are, by the fill under the pointer and the chevron turning.
  // A header that scaled would slide its label and count out from under the
  // pointer in the instant the group opens beneath it.
  ".session-list .sl-fold-btn",
  ".session-list .sl-more",
];

describe("press feedback is one convention, applied everywhere", () => {
  it("keeps Radio hit targets stationary while providing pointer feedback", () => {
    expect(css).toContain('.radio-panel :is(.icon-btn, .radio-play):not(:disabled):active:not(:focus-visible)');
    expect(css).toContain('.radio-panel[data-keyboard-interaction] button');
    expect(css).toContain('.radio-cluster-preview > div > .radio-cluster-station:hover');
    expect(css).toContain('.radio-station:hover');
  });
  it("gives every one of these controls something to give back on press", () => {
    const missing = PRESSES.filter(p =>
      !all.some(r => !r.reduced && selectors(r).includes(p[0]) && decl(r.body, p[2]) === pressed(p)));
    expect(missing.map(([sel]) => sel)).toEqual([]);
  });

  it("eases the press on the control itself, so it grows back rather than jumps", () => {
    const unEased = PRESSES.filter(([sel, , prop]) =>
      !all.some(r => !r.reduced && selectors(r).includes(owner(sel)) && transitioned(r.body).includes(prop)));
    expect(unEased.map(([sel]) => sel)).toEqual([]);
  });

  it("puts the press after the hover wherever the two tie on specificity", () => {
    // `.ctx-donut:hover` scales to 1.08 and a press is always a hover as well,
    // so nothing but source order decides which of the two the pointer sees.
    const at = (sel: string) => all.find(r => !r.reduced && selectors(r).includes(sel))?.at ?? -1;
    for (const sel of [".ctx-donut", ".tool-burst.clickable"]) {
      const hover = at(`${sel}:hover`);
      expect(hover, `${sel}:hover`).toBeGreaterThan(-1);
      expect(at(`${sel}:active`), sel).toBeGreaterThan(hover);
    }
  });

  it("hands both close buttons a transition, so their hover stops snapping too", () => {
    // Neither had a transition property at all before the press was added.
    for (const sel of [".ctx-modal-close", ".uh-close"]) {
      const eased = transitioned(all.find(r => r.selector === sel)!.body);
      const hovered = [...all.find(r => r.selector === `${sel}:hover`)!.body.matchAll(/([\w-]+)\s*:/g)].map(m => m[1]);
      expect(hovered.filter(p => !eased.includes(p)), sel).toEqual([]);
    }
  });

  it("neutralises every press under reduced motion", () => {
    const loud = PRESSES.filter(([sel, , prop]) =>
      !(answers.get(sel) ?? []).some(r => decl(r.body, prop) === "none"));
    expect(loud.map(([sel]) => sel)).toEqual([]);
  });

  it("keeps every :has() selector out of a shared reduced-motion list", () => {
    // One selector a browser cannot parse invalidates the whole list it sits
    // in, so a :has() in a list of plain presses would take reduced motion
    // away from every one of them in an engine without :has(). The sheet said
    // so above the selected ribbon's answer, and the list before it still ran
    // into it: `.bw-settings select:active:not(:disabled),` ended on a comma,
    // so the comment between them joined the ribbon to the thirty-three
    // presses it was written to stay out of. A :has() answer stands alone.
    const shared = all
      .filter(r => r.reduced)
      .map(r => selectors(r))
      .filter(list => list.length > 1 && list.some(s => s.includes(":has(")));
    expect(shared.map(list => list.filter(s => s.includes(":has(")).join(" | "))).toEqual([]);
  });

  it("holds the list to every control the sheet itself calls pressable", () => {
    const pressable = new Set<string>();
    for (const rule of all) {
      if (decl(rule.body, "cursor") !== "pointer") continue;
      for (const sel of selectors(rule)) pressable.add(sel);
    }
    // If a rename ever slips the controls out of this sweep, this collapses
    // before the two comparisons below can pass by finding nothing.
    expect(pressable.size).toBeGreaterThan(25);
    const owners = new Set(PRESSES.map(([sel]) => owner(sel)));
    expect([...pressable].filter(s => !owners.has(s) && !EXEMPT.includes(s)).sort()).toEqual([]);
    // And the other way: nothing enumerated has quietly stopped being a control.
    expect([...owners].filter(s => !pressable.has(s)).sort()).toEqual([]);
  });
});

/** Every non-reduced rule that runs the `pulse` keyframes. The name is matched
 *  as a whole token so `--pulse-live` in a value is not mistaken for it. */
const pulsing = all.filter(r => {
  if (r.reduced) return false;
  const value = decl(r.body, "animation");
  return value != null && splitTop(value).some(part => part.split(/\s+/).includes("pulse"));
});

/** The bodies that decide what colour a pulsing rule paints: its own, plus the
 *  rule it is a `::before` of — `.detail … .status-dot.inflight` carries the
 *  `--inflight` its pseudo-element inherits through `currentColor`. */
const paints = (rule: Rule): string =>
  [rule, ...all.filter(r => !r.reduced && r.selector === rule.selector.replace(/::before$/, ""))]
    .map(r => r.body).join(";");

/** "This is running right now" is the --inflight token, so membership in the
 *  live family is read off the token rather than off a list of selectors. A dot
 *  that paints itself in flight joins the family whether or not anyone adds it
 *  here, and then has to keep its tempo. */
const live = pulsing.filter(r => /--inflight/.test(paints(r)));
const otherPulses = pulsing.filter(r => !live.includes(r));

/** The four pulsing rules that say a tool or a session is in flight share a
 *  beat. The rail's Working glyph deliberately spins on the owner's request;
 *  under reduced motion it returns to the same --pulse-live opacity cue. */
// CHANGED ON PURPOSE (V4's Figma): the state pill (the recap's last use) and the dialog title's pulsing
// status dot are gone from the sheet, so they leave this family.
const LIVE_PULSE = [
  // V4's card: the Working glyph breathes where the pill's dot did.
  '.agent-node .state-line[data-tone="active"] .state-mark',
  ".sl-dot.state-active::before",
  // The Devices dialog's Working and Connecting marks, the list's dot again.
  '.devices-dot[data-tone="active"]::before',
  ".tool-burst .tb-spin",
  ".detail .tool .name .status-dot.inflight::before",
];
const RAIL_WORKING = '.session-list .sl-glyph[data-glyph="working"] .state-mark';

/** The pulses that are NOT that signal, each with the question it answers. They
 *  keep their own rates on purpose: collapsing them would say the version you
 *  are running, the health of the event stream and a tool in flight are one
 *  fact. A new pulse fails this suite until it is either in the family above or
 *  written down here with a reason. */
// CHANGED ON PURPOSE (V4's Figma): the version chip leads with the kit's
// Update icon (Restart while the app holds an update ready), not a dot.
const NEWER_VERSION_ICON = ".topbar button.v .v-icon";
const OTHER_PULSES: [selector: string, meaning: string][] = [
  // `.armed`, not the dot itself: it is still at rest for as long as the
  // notice is only a notice, and pulses only once a restart is actually
  // counting down — which is the one thing in this banner that IS happening
  // right now, and so the one thing the live grammar is for.
  // CHANGED ON PURPOSE (V4's Figma): a banner starts with a 14px kit icon, not a dot. The lost-connection icon is drawn still (the stream's state is also in the words and the top bar), so the --err pulse is gone; only the armed restart's mark moves.
  [":is(.ver-banner, .conn-banner) .banner-mark.armed", "--warn: the deck is about to restart itself"],
];

/** The two live pulses that live on the canvas, and so are switched off by the
 *  canvas block like everything else there. The other two are single dots in
 *  panels and keep pulsing — see the note at the foot of the sheet, and
 *  state-channels.test.ts, which forbids a state mark from depending on it. */
const LIVE_ON_CANVAS = ['.agent-node .state-line[data-tone="active"] .state-mark', ".tool-burst .tb-spin"];

describe("one tempo for one meaning: the live pulse", () => {
  it("sweeps the pulses the sheet actually has, so a pass means something", () => {
    expect(pulsing.map(r => r.selector).sort())
      .toEqual([...LIVE_PULSE, ...OTHER_PULSES.map(([sel]) => sel)].sort());
  });

  it("puts every --inflight pulse in the live family and nothing else", () => {
    // Derived from the token, compared against the enumeration: a new dot that
    // paints --inflight fails here until it is written down, and one that stops
    // painting it fails here until it is taken out.
    expect(live.map(r => r.selector).sort()).toEqual([...LIVE_PULSE].sort());
    expect(otherPulses.map(r => r.selector).sort()).toEqual(OTHER_PULSES.map(([sel]) => sel).sort());
  });

  it("keeps live pulses on one token and the rail's deliberate spin on the loader token", () => {
    for (const rule of live) {
      expect(decl(rule.body, "animation"), rule.selector).toBe("pulse var(--pulse-live) infinite");
    }
    const rail = all.find(r => !r.reduced && r.selector === RAIL_WORKING)!;
    expect(rail, "the rail still signals Working").toBeDefined();
    expect(decl(rail.body, "color")).toBe("var(--inflight)");
    expect(decl(rail.body, "animation")).toBe("spin var(--loop-loader) linear infinite");
  });

  it("declares that token once, at :root, outside any theme", () => {
    const declared = all.filter(r => !r.reduced && decl(r.body, "--pulse-live") != null);
    expect(declared.map(r => r.selector)).toEqual([":root"]);
    // Symmetric keyframes take the symmetric curve; the default `ease` is
    // front-loaded and made the breathe lopsided.
    expect(decl(declared[0].body, "--pulse-live")).toBe("1.2s ease-in-out");
  });

  it("leaves the two that answer a different question alone", () => {
    // One --warn, one --err. Neither may quietly adopt the live token: that
    // would say an armed restart and a running tool are one fact.
    for (const [sel, meaning] of OTHER_PULSES) {
      const rule = pulsing.find(r => r.selector === sel)!;
      const value = decl(rule.body, "animation")!;
      expect(value, `${sel} — ${meaning}`).not.toContain("--pulse-live");
      expect(value, `${sel} — ${meaning}`).toMatch(/^pulse \d/);
    }
  });

  it("holds the top bar still: the version chip's icon and the stream chip", () => {
    // Since 2026-11-01 Live has no chip, and Paused, Lost and Version
    // hold still — nothing on the top bar pulses at rest. The version mark
    // used to breathe on --pulse-live; a newer version waiting is a fact at
    // rest, not something happening now. It is the kit's icon now, and it
    // holds still as the dot did. And nothing in the stream chip pulses,
    // whichever state it is in.
    expect(pulsing.map(r => r.selector).filter(s => s.startsWith(".topbar button.v") || s.startsWith(".topbar .status .pill"))).toEqual([]);
    const icon = all.find(r => !r.reduced && r.selector === NEWER_VERSION_ICON)!;
    expect(icon, "the version icon is still drawn").toBeDefined();
    expect(decl(icon.body, "animation")).toBeNull();
  });

  it("earns its reduced-motion exemption on the keyframes, not on a promise", () => {
    // The panel dots keep pulsing under reduced motion because `pulse` changes
    // opacity and nothing else, and a fade is the recommended answer rather than
    // the thing being escaped. The moment it moves anything, that stops holding.
    const body = /@keyframes pulse\s*\{([\s\S]*?)\n\}/.exec(css)![1];
    expect([...body.matchAll(/([\w-]+)\s*:/g)].map(m => m[1])).toEqual(["opacity", "opacity"]);
    // And nothing half-neutralises it by rewriting the tempo behind the query.
    expect(all.filter(r => r.reduced && decl(r.body, "--pulse-live") != null)).toEqual([]);
  });

  it("keeps the canvas switched off, panel pulses intact and the rail falling back to pulse", () => {
    // The split is deliberate and predates this: a dozen bubbles pulsing across
    // the surface the deck is watched on is not one dot in a fixed strip.
    for (const sel of LIVE_ON_CANVAS) {
      expect((answers.get(sel) ?? []).some(r => decl(r.body, "animation") === "none"), sel).toBe(true);
    }
    for (const sel of LIVE_PULSE.filter(s => !LIVE_ON_CANVAS.includes(s))) {
      expect(answers.get(sel) ?? [], sel).toEqual([]);
    }
    const rail = all.find(r => !r.reduced && r.selector === RAIL_WORKING)!;
    const fallback = (answers.get(RAIL_WORKING) ?? []).at(-1)!;
    expect(fallback, "reduced motion replaces the rail's spin").toBeDefined();
    expect(fallback.at).toBeGreaterThan(rail.at);
    expect(decl(fallback.body, "animation")).toBe("pulse var(--pulse-live) infinite");
  });
});

/** A centred dialog over a dimmed backdrop, by the shape it is laid out in
 *  rather than by its name — fixed to the viewport, filling it, centring its one
 *  child on both axes. A fourth dialog written this way joins the sweep on its
 *  own and has to answer for its entrance. */
const isBackdrop = (rule: Rule) =>
  decl(rule.body, "position") === "fixed" && decl(rule.body, "inset") === "0" &&
  decl(rule.body, "align-items") === "center" && decl(rule.body, "justify-content") === "center";

const backdrops = all.filter(r => !r.reduced && isBackdrop(r));

/** backdrop → the panel it centres. Every dialog reached from this canvas is
 *  dismissed through one useModalDismiss and one Escape key, so they are one
 *  interaction and get one arrival. The context and usage-history dialogs had
 *  a backdrop and a panel of their own that agreed with this pair; since #874
 *  they compose it, so the sweep below finds one pair and that is the point. */
const DIALOGS: [backdrop: string, panel: string][] = [
  [".modal-backdrop", ".modal"],
];

describe("one entrance for one interaction: the modal", () => {
  it("finds every centred dialog in the sheet, not only the ones listed", () => {
    expect(backdrops.map(r => r.selector).sort()).toEqual(DIALOGS.map(([b]) => b).sort());
  });

  it("dims behind all three of them the same way", () => {
    for (const [backdrop] of DIALOGS) {
      const rule = all.find(r => !r.reduced && r.selector === backdrop)!;
      // A transition with @starting-style, not a keyframe, so a dialog
      // reopened inside its own exit turns around from where it is.
      expect(decl(rule.body, "animation"), backdrop).toBeNull();
      expect(decl(rule.body, "transition"), backdrop).toBe("opacity var(--dur-base) var(--ease)"); // V4's dialog motion: Base, the one ease
    }
  });

  it("brings all three panels in the same way, over that dim", () => {
    // popIn's transform-origin stays centre: a modal is the documented exception
    // to origin-awareness, and nothing in this UI is anchored to its trigger.
    for (const [, panel] of DIALOGS) {
      const rule = all.find(r => !r.reduced && r.selector === panel)!;
      // On V4's one curve, --ease, which the literal here was within a few
      // hundredths of.
      expect(decl(rule.body, "animation"), panel).toBeNull();
      expect(decl(rule.body, "transition"), panel).toBe("opacity var(--dur-base) var(--ease), transform var(--dur-base) var(--ease)"); // V4's dialog motion: Base, not 180ms
      // ... from the enter scale, which is where the transform comes from.
      const start = all.find(r => !r.reduced && r.selector === panel && decl(r.body, "transform")?.includes("--enter-scale"));
      expect(start, panel).toBeDefined();
    }
  });

  it("collapses all three to the backdrop's own fade under reduced motion", () => {
    // popIn lifts 4px and scales, over whatever the reader was looking at, so
    // each panel is answered — by its own selector, since a media query adds no
    // specificity and one dialog's rule does not reach another's.
    for (const [, panel] of DIALOGS) {
      const answer = (answers.get(panel) ?? []).find(r => decl(r.body, "transition-property") != null);
      expect(answer, panel).toBeDefined();
      // Opacity only, on the same durations (the transition itself is kept).
      expect(decl(answer!.body, "transition-property"), panel).toBe("opacity");
      expect(answer!.at, panel).toBeGreaterThan(all.find(r => !r.reduced && r.selector === panel)!.at);
    }
  });
});
