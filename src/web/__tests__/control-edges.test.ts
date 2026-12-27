// #325 fixed five controls. #332 measured the other sixty-five.
//
// The defect it fixed was one control filled from `var(--bg-soft)` and edged
// with `var(--line)`, which on this sheet is a control with neither: --bg-soft
// is 1.04:1 against --panel in dark and byte-identical to it in light, and
// --line is 1.14:1 dark / 1.60:1 light — both under the 3:1 that WCAG 1.4.11
// asks of a boundary that is a control's only identification. #325 mixed two
// replacement values out of `var(--text)` and scoped them to `.ap-account`,
// which was right for the blast radius of that issue and wrong as a resting
// place: twenty-two of the app's seventy rendered controls had the same defect,
// in BOTH themes, and every one of them was reading the same two tokens the
// manage block had just stopped reading.
//
// So the two values are at :root now under names that are not --ap-*, the row's
// private copy is gone, and this file is the sweep. It is deliberately not a
// list of the ratios somebody once measured: it asks the sheet, for every
// control that DECLARES a boundary, on every opaque surface that control can
// land on, in both themes, whether the boundary clears 3:1 — and whether any
// state the control can enter draws that boundary fainter than it rests. A
// hover that lowers a contrast is not a hover.
//
// What it does not do is lift --line. That would redraw every panel edge,
// table rule and card in the app to solve a problem that belongs to controls;
// #325 declined and the last test here holds the line by value.
//
// No DOM — plain node, vitest — so this reads styles.css the way
// manage-block.test.ts, contrast-floors.test.ts and session-hue.test.ts do and
// computes the ratios from the sheet's own token values.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { TAG_BUDGET, classesIn, openTags, withoutComments } from "./tsx-scan";
import { gradientStops } from "./gradient-stops";
import { mouseFlat, sheetText } from "./sheet-source";

const web = fileURLToPath(new URL("..", import.meta.url));
const css = sheetText();

/** WCAG 1.4.3 for the words, 1.4.11 for a control's own boundary. */
const BODY = 4.5;
const NON_TEXT = 3;

type Rgba = [number, number, number, number];

function parseColor(input: string): Rgba {
  const s = input.trim();
  const fn = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(s);
  if (fn) return [+fn[1], +fn[2], +fn[3], fn[4] === undefined ? 1 : +fn[4]];
  if (s === "transparent" || s === "none") return [0, 0, 0, 0];
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
  if (!hex) throw new Error(`unparseable colour: ${input}`);
  const h = hex[1].length === 3 ? hex[1].replace(/./g, c => c + c) : hex[1];
  const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), a];
}

/** Source-over compositing onto an already-opaque backdrop. */
function over(fg: Rgba, bg: Rgba): Rgba {
  const a = fg[3];
  return [0, 1, 2].map(i => fg[i] * a + bg[i] * (1 - a)).concat(1) as Rgba;
}

function relativeLuminance(c: Rgba): number {
  const [r, g, b] = [c[0], c[1], c[2]].map(v => {
    const n = v / 255;
    return n <= 0.03928 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: Rgba, b: Rgba): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// ── the stylesheet, as rules ────────────────────────────────────────────────

/** The `{…}` opened at `open`, and the index of its closing brace. */
function block(src: string, open: number): [string, number] {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return [src.slice(open + 1, i), i];
  }
  throw new Error("unbalanced braces in styles.css");
}

/** Top-level rules only. A @media body is a different cascade — the reduced-
 *  motion overrides in particular are not the resting appearance of anything. */
function topLevel(src: string): Array<{ selector: string; body: string }> {
  const out: Array<{ selector: string; body: string }> = [];
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf("{", i);
    if (open < 0) break;
    const prelude = src.slice(i, open).replace(/\s+/g, " ").trim();
    const [inner, end] = block(src, open);
    if (!prelude.startsWith("@")) out.push({ selector: prelude, body: inner });
    i = end + 1;
  }
  return out;
}

const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
// The mouse query's rules are read where they stand, in order: a desktop pointer meets them at the top level.
const RULES = topLevel(mouseFlat(bare));
// Hover-gated controls still owe the same contrast in their pointer state.
const POINTER_RULES = [...bare.matchAll(/@media \(hover: hover\) and \(pointer: fine\)\s*\{/g)]
  .flatMap(m => topLevel(block(bare, m.index! + m[0].length - 1)[0]));

function splitTop(list: string): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "(") depth++;
    else if (list[i] === ")") depth--;
    else if (list[i] === "," && depth === 0) { parts.push(list.slice(start, i)); start = i + 1; }
  }
  parts.push(list.slice(start));
  return parts.map(s => s.trim()).filter(Boolean);
}
const selectors = (list: string) => splitTop(list).map(s => s.replace(/\s+/g, " ").trim());

/** Every top-level rule naming this exact selector, concatenated in source
 *  order — one element's cascade may be written in more than one place. */
function bodyOf(selector: string): string {
  const hit = [...RULES, ...POINTER_RULES].filter(r => selectors(r.selector).includes(selector));
  if (!hit.length) throw new Error(`no rule for ${selector}`);
  return hit.map(r => r.body).join(";");
}

/** The last declaration of `prop`, which is the one that wins. */
function declIn(body: string, prop: string): string | null {
  const all = [...body.matchAll(new RegExp(`(?:^|[;{])\\s*${prop}\\s*:([^;]*)`, "g"))];
  return all.length ? all[all.length - 1][1].replace(/\s+/g, " ").trim() : null;
}

const decl = (selector: string, prop: string) => declIn(bodyOf(selector), prop);

/** The colour in a value that may also carry a width and a style. Parens are
 *  counted rather than matched lazily: `color-mix(in srgb, var(--x) 6%, …)`
 *  nests, and a `[^)]*` stops inside it. */
function colourIn(value: string): string {
  // V4's Figma: the focus width is a token, not a colour (--focus-w).
  value = value.replace(/var\(--focus-w\)/g, "1.5px");
  const head = /(color-mix|var|rgba?)\(/i.exec(value);
  if (head) {
    const open = head.index + head[0].length - 1;
    let depth = 0;
    for (let i = open; i < value.length; i++) {
      if (value[i] === "(") depth++;
      else if (value[i] === ")" && --depth === 0) return value.slice(head.index, i + 1);
    }
    throw new Error(`unbalanced parens in "${value}"`);
  }
  const hex = /#[0-9a-f]{3,8}/i.exec(value);
  if (hex) return hex[0];
  // `border: none` and `border: 0` are the same statement: no boundary.
  if (/\b(transparent|none)\b/.test(value) || /^\s*0\s*$/.test(value)) return "transparent";
  // A ring drawn in the element's own text colour. Returned verbatim rather
  // than resolved: what `color` is at that point in the cascade is a question
  // this file cannot answer, and `resolve` refusing it is the honest outcome —
  // an edge nobody here understands is one for a human to look at.
  if (/\bcurrentColor\b/i.test(value)) return "currentColor";
  throw new Error(`no colour in "${value}"`);
}

/** Split a comma-separated value at the TOP level, so the commas inside
 *  `rgba(0,0,0,.4)` do not tear a box-shadow layer in half. */
function topLevelParts(value: string): string[] {
  const out: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    else if (value[i] === ")") depth--;
    else if (value[i] === "," && depth === 0) { out.push(value.slice(start, i)); start = i + 1; }
  }
  out.push(value.slice(start));
  return out;
}

/** A rule's border colour, whichever way it was written.
 *
 *  #378 widened this from three properties to the whole set. It read
 *  `border-color`, `border` and `border-bottom` only, so a control edged with
 *  `border-top` or a logical `border-inline` returned null — and null is what
 *  `paintsAnEdge` below reads as "no boundary at all", which means such a rule
 *  was neither swept nor reported as unswept. Nothing in the sheet does that
 *  today; the point is that nothing would have said so.
 *
 *  #655 finished it with the ten `-color` longhands, which #629 left out on
 *  purpose. This list is priority-ordered and the first hit wins, so what is in
 *  it — and where — decides which rules count as having an edge at all, and
 *  `paintsAnEdge` and `RING_RULES` both read that answer. Two facts made the
 *  change safe to make rather than to keep deferring, and both are pinned by
 *  the case above `RING_RULES` below so a future edit cannot move them quietly:
 *
 *  WHERE. The longhands go LAST, after every shorthand. A `-color` longhand
 *  recolours ONE side of a boundary whose other three sides came from the
 *  shorthand beside it, so a rule that writes both is still described by the
 *  shorthand — asking `border-bottom-color` first would let one recoloured side
 *  stand in for the whole edge. Appending can therefore only turn a null into a
 *  colour; it can never change an answer this function already had. That is the
 *  whole of what the order was protecting.
 *
 *  WHAT IT CHANGES. Two rules in the sheet write a `-color` longhand and
 *  nothing else — `.ver-banner.done` and `:root[data-theme="light"]
 *  .conn-banner`, each recolouring the `border-bottom` its base rule declares.
 *  Neither is a control rule, so neither reaches `paintsAnEdge`'s
 *  `isControlRule` filter or `RING_RULES`, and both downstream sets are
 *  byte-identical before and after: 11 ring selectors and 62 edged control
 *  selectors either way. The hole this closes is the latent one — a control
 *  whose only edge is `border-top-color` reads as having no boundary, and would
 *  fall out of the swept list and the unswept report at the same time. */
const BORDER_PROPS = [
  "border-color", "border",
  "border-top", "border-bottom", "border-left", "border-right",
  "border-block", "border-inline", "border-block-start", "border-block-end",
  "border-inline-start", "border-inline-end",
  "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
  "border-block-color", "border-inline-color",
  "border-block-start-color", "border-block-end-color",
  "border-inline-start-color", "border-inline-end-color",
];

function borderColourIn(body: string): string | null {
  for (const prop of BORDER_PROPS) {
    const raw = declIn(body, prop);
    if (raw !== null) return colourIn(raw);
  }
  return null;
}

/**
 * Every property name that can put a colour on a border, for the sweeps that
 * ask "does ANY declaration here name this token" rather than "what is this
 * rule's one edge colour".
 *
 * It was a superset of `BORDER_PROPS` and is now the same list, which is what
 * #655 closing the `-color` gap above means. The two names are kept apart
 * because they answer different questions and are read differently:
 * `borderColourIn` walks `BORDER_PROPS` in order and stops at the first hit,
 * while everything reading this one visits every entry. Collapsing them into
 * one constant would put a sweep's exhaustiveness and a resolver's precedence
 * on the same line, and the next widening on either side would have to reason
 * about both at once — which is exactly the coupling that kept the `-color`
 * longhands out of `BORDER_PROPS` for two issues.
 *
 * #629. `declIn` anchors the property name — it must sit straight after a `;`
 * or `{` with nothing but whitespace before the colon — so `border-color` does
 * not match `border-bottom-color` and `border` does not match `border-bottom`.
 * A sweep reading those two names alone therefore sees one spelling in ten,
 * and the sheet writes the others: 23 `border-bottom`, 6 `border-top`, 4
 * `border-right`, 2 `border-left` and 2 `border-bottom-color` at the time of
 * writing, against 81 `border-color` and 74 `border`.
 */
const EDGE_COLOUR_PROPS = [...BORDER_PROPS];

/**
 * Every border-colour declaration in the sheet, as the rule and property that
 * wrote it.
 *
 * Collected, not short-circuited. The check this replaces asked
 * `declIn(body, "border-color") ?? declIn(body, "border")`, and `??` stops at
 * the first non-null: a rule carrying `border-color: var(--line)` had its
 * `border` shorthand never read. No rule in the sheet writes both today, so
 * that half of #629 is latent rather than live — which is exactly the state
 * the property half was in until `border-bottom-color` arrived.
 */
const EDGE_DECLS: Array<{ selector: string; prop: string; raw: string }> = RULES.flatMap(rule =>
  EDGE_COLOUR_PROPS.flatMap(prop => {
    const raw = declIn(rule.body, prop);
    return raw === null ? [] : [{ selector: rule.selector, prop, raw }];
  }));

/**
 * A RING: a boundary drawn outside the box rather than in the border — an
 * `outline`, or a `box-shadow` layer with no offset and no blur.
 *
 * #378. `borderColourIn` returned null for both, and `paintsAnEdge` reads null
 * as "no boundary", so a control whose only visible edge was
 * `outline: 1px solid var(--line)` passed the sweep that calls itself
 * exhaustive at 1.14:1 dark / 1.60:1 light. Measured, by adding exactly that
 * rule to a real control class: all 1849 tests stayed green. It is not a
 * hypothetical shape either — `.uh-bar-col.sel .uh-bar` already marks the
 * selected chart bar this way.
 *
 * Offset and blur are what separates a ring from a drop shadow. `0 0 0 2px X`
 * is a line at a fixed distance from the box and reads as an edge;
 * `0 4px 14px rgba(0,0,0,.45)` is a soft shadow with no boundary anywhere in
 * it, and asking it to clear 3:1 would be asking the wrong question.
 */
function ringColourIn(body: string): string | null {
  const outline = declIn(body, "outline");
  if (outline !== null) return colourIn(outline);
  const shadow = declIn(body, "box-shadow");
  if (shadow === null) return null;
  for (const layer of topLevelParts(shadow)) {
    if (/^\s*(?:inset\s+)?0\s+0\s+0\s+/.test(layer)) return colourIn(layer);
  }
  return null;
}

const borderColour = (selector: string) => {
  const c = borderColourIn(bodyOf(selector));
  if (c === null) throw new Error(`${selector} declares no border`);
  return c;
};

// ── tokens and the surfaces a control can land on ───────────────────────────

const themes = ["dark", "light"] as const;
type Theme = (typeof themes)[number];

function rootTokens(theme: Theme): Record<string, string> {
  const out: Record<string, string> = {};
  // COMMENTS STRIPPED FIRST, and this is not tidiness. `[^;]+` is greedy, so a
  // single `--name:` written inside a comment in the :root block swallows every
  // declaration after it up to the next semicolon — and the tokens it ate are
  // then simply absent from this Record, which every sweep in this file reads
  // by name. A census that silently stops seeing a colour reports no failures
  // for it. Found by writing exactly that comment while adding --text-secondary.
  const body = bodyOf(`:root[data-theme="${theme}"]`).replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    out[name] = value.trim();
  }
  for (const [, name, value] of bodyOf(".modal.tr-modal").matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[name] = value.trim();
  // The reset navigator inherits its selection fill from the calendar body.
  for (const [, name, value] of bodyOf(".ap-reset-body").matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[name] = value.trim();
  return out;
}

const TOK: Record<Theme, Record<string, string>> = { dark: rootTokens("dark"), light: rootTokens("light") };

/** Resolve tokens and two-color sRGB mixes, with premultiplied alpha. */
function resolve(value: string, theme: Theme, scope?: string): Rgba {
  const v = value.trim();
  const mix = /^color-mix\(in srgb,([\s\S]*)\)$/.exec(v);
  if (mix) {
    const parts = topLevelParts(mix[1]).map(part => /^(.*?)(?:\s+([\d.]+)%)?$/.exec(part.trim())!);
    if (parts.length !== 2) throw new Error(`unsupported mix: ${v}`);
    const weights = parts.map(part => part[2] === undefined ? null : +part[2] / 100);
    const first = weights[0] ?? (weights[1] === null ? 0.5 : 1 - weights[1]);
    const second = weights[1] ?? 1 - first;
    const total = first + second;
    if (first < 0 || second < 0 || total <= 0) throw new Error(`invalid mix weights: ${v}`);
    const a = resolve(parts[0][1], theme, scope), b = resolve(parts[1][1], theme, scope);
    const alpha = (a[3] * first + b[3] * second) / total;
    return [0, 1, 2].map(i => alpha === 0 ? 0 : (a[i] * a[3] * first + b[i] * b[3] * second) / (total * alpha))
      .concat(alpha * Math.min(1, total)) as Rgba;
  }
  const blend = /^color-mix\(in srgb,\s*(.+?)\s+([\d.]+)%,\s*(.+)\)$/.exec(v);
  if (blend) {
    const a = resolve(blend[1], theme), b = resolve(blend[3], theme);
    const p = +blend[2] / 100, alpha = a[3] * p + b[3] * (1 - p);
    return [0, 1, 2].map(i => alpha ? (a[i] * a[3] * p + b[i] * b[3] * (1 - p)) / alpha : 0).concat(alpha) as Rgba;
  }
  const ref = /^var\(\s*(--[\w-]+)\s*(?:,\s*([\s\S]+))?\)$/.exec(v);
  if (ref) {
    const defined = (scope ? decl(scope, ref[1]) : null) ?? TOK[theme][ref[1]];
    if (defined !== undefined) return resolve(defined, theme, scope);
    if (ref[2] === undefined) throw new Error(`undefined token with no fallback: ${v}`);
    return resolve(ref[2], theme, scope);
  }
  return parseColor(v);
}

describe('the contrast sweep resolves sRGB color mixes', () => {
  it('interpolates two opaque colors and preserves alpha for transparent tints', () => {
    expect(resolve('color-mix(in srgb, #ff0000 25%, #0000ff)', 'dark')).toEqual([63.75, 0, 191.25, 1]);
    expect(resolve('color-mix(in srgb, #ff0000 25%, transparent)', 'dark')).toEqual([255, 0, 0, 0.25]);
    expect(resolve('color-mix(in srgb, #ff0000 25%, #0000ff 25%)', 'dark')).toEqual([127.5, 0, 127.5, 0.5]);
  });
  it('reads the selected Radar fill from each theme, including the panel contribution', () => {
    for (const theme of ['dark', 'light'] as const) {
      const actual = resolve('var(--tr-selection)', theme, '.modal.tr-modal');
      const mix = decl('.modal.tr-modal', '--tr-selection')!;
      const weight = Number(/var\(--accent\)\s+([\d.]+)%/.exec(mix)?.[1]) / 100;
      expect(weight).toBeGreaterThan(0);
      expect(weight).toBeLessThan(1);
      const accent = resolve('var(--accent)', theme), panel = resolve('var(--panel)', theme);
      for (const channel of [0, 1, 2]) expect(actual[channel]).toBeCloseTo(accent[channel] * weight + panel[channel] * (1 - weight));
      expect(actual[3]).toBe(1);
    }
  });
});

/** Every opaque bed a control is ever painted on, by the name the sheet gives
 *  it. The topbar is flat --panel now (V4's Top bar; it was a gradient between
 *  --panel and --bg-soft in dark and two lights in light, so it counted twice:
 *  "light end" and "dark end"). Its old ends were --panel and --bg-soft (and
 *  their light twins), and both are still beds in this list under their own
 *  names, so every floor is still held on them; the bar's own name stays, now
 *  naming the one bed it is painted with. No floor is lowered.
 *
 *  The beds are read from the sheet by name and checked by VALUE in `bedFloor`
 *  (#664), so a token respelled in a notation this file cannot read fails
 *  loudly instead of shortening the list. */
function surfaces(theme: Theme): Record<string, Rgba> {
  const panel = parseColor(TOK[theme]["--panel"]);
  const bg = parseColor(TOK[theme]["--bg"]);
  const bannerTint = resolve(colourIn(decl(".ver-banner", "background")!), theme);
  // CHANGED ON PURPOSE (V4's Figma): the selected row's fill is the --selected
  // token, which is the text ink at 8% over the panel.
  expect(decl(".ap-account.active", "background")).toBe("var(--selected)");
  const activeTint = resolve("color-mix(in srgb, var(--text) 8%, transparent)", theme);
  return {
    "--panel": panel,
    "--bg-soft": parseColor(TOK[theme]["--bg-soft"]),
    "--bg": bg,
    "the topbar": panel,
    "Radar feed": resolve("var(--tr-feed-surface)", theme, ".modal.tr-modal"),
    "the version banner": over(bannerTint, bg),
    "the active account row": over(activeTint, panel),
  };
}

/** The names `surfaces` answers to, stated once so the sweeps below can floor
 *  themselves against it. */
const BEDS = [
  "--panel", "--bg-soft", "--bg",
  "the topbar",
  "Radar feed",
  "the version banner", "the active account row",
];

/** The floor every bed sweep below opens with, outside the quantification it is
 *  the floor for (#627's lesson, by way of #648 and #662). It is the line that
 *  still fails if a bed's reader is ever softened back to a `?? []`.
 *
 *  It checks the VALUES and not only the names, and that is the whole lesson of
 *  #664. Every sweep here looks a bed up BY NAME out of a Record whose keys are
 *  written by hand, so an unreadable token does not shorten the key list — it
 *  leaves `beds["the topbar"]` holding `undefined`, and the key sweep sails
 *  straight over it into a bare TypeError. A floor that counts names is not a
 *  floor on the colours. */
function bedFloor(beds: Record<string, Rgba>, theme: Theme): void {
  expect(Object.keys(beds), `${theme}: the beds this sweep measures against`).toEqual(BEDS);
  expect(Object.entries(beds).filter(([, c]) => !Array.isArray(c)).map(([n]) => n),
    `${theme}: beds with no colour behind the name — every ratio measured against one of these is measured against nothing`)
    .toEqual([]);
}

/** The beds small text lands on, which is not the same set: the banner and the
 *  active row are washes a control sits in, and nothing writes a status hue on
 *  either. Both ends of the node gradient count — a node's top and bottom
 *  differ, and the cost line runs across both. */
function textBeds(theme: Theme): Array<[string, Rgba]> {
  const named: Array<[string, Rgba]> = (["--panel", "--bg-soft", "--bg"] as const)
    .map(t => [t, parseColor(TOK[theme][t])]);
  // The topbar is flat --panel now, which `named` already holds; it keeps its
  // own name here so a sweep that reads "on the topbar" still says so.
  const top: Array<[string, Rgba]> = [["the topbar", parseColor(TOK[theme]["--panel"])]];
  const node = gradientStops("--node-grad", theme, TOK[theme]).map((s, i): [string, Rgba] =>
    [`a node, stop ${i}`, resolve(s, theme)]);
  return [...named, ...top, ...node];
}

/** And the names `textBeds` answers to. This is the list a respelled
 *  --node-grad used to shorten in silence. */
const TEXT_BEDS = [
  "--panel", "--bg-soft", "--bg",
  "the topbar",
  "a node, stop 0", "a node, stop 1",
];

const TOPBAR = ["the topbar"];
const BANNER = ["the version banner", "--bg"];
const ACCOUNTS = ["--panel", "the active account row"];

// ── which rules in the sheet are a control's ─────────────────────────────────
//
// Harvested from the markup rather than listed, because a hand-kept list rots.
// Hoisted to module scope in #378 so the ring sweep and the exhaustiveness
// check ask the same question of the same set.

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : tsxFiles(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

/** Every component, as [name relative to src/web, source]. Read one at a time
 *  rather than joined into one string, which is what this file used to do: a
 *  scan that runs off the end of one file must not reach into the next, and a
 *  message that can name the file is worth more than one that cannot. Forward
 *  slashes so a Windows run reports the same name a mac one does. */
const COMPONENTS: Array<[string, string]> = tsxFiles(web)
  .map(p => [p.slice(web.length).replaceAll("\\", "/"), readFileSync(p, "utf8")]);

/**
 * Every `<button>`, `<input>`, `<select>` and `<a>` the components open.
 *
 * The scanner is `./tsx-scan`'s now rather than this file's own, for the two
 * reasons #513 gives. It strips comments before it looks for markup — an
 * English possessive in a line comment used to open a string that nothing in
 * the tag ever closed, after which the scan spent its whole budget harvesting
 * other elements' classes into this one's attribute text — and it says when a
 * scan reached that budget instead of handing back a truncated tag that looks
 * exactly like a long one.
 *
 * #378's fix is still in there: braces are counted and quotes tracked, so the
 * `>` in `onClick={() => …}` does not end a tag early.
 */
const TAGS = COMPONENTS.flatMap(([file, src]) =>
  openTags(src, ["button", "input", "select", "a"]).map(t => ({ ...t, file })));

/** The tags the scan could not finish. Empty, and a test below says so by name. */
const RUNAWAYS = TAGS.filter(t => t.ranAway).map(t => `${t.file}:${t.line} <${t.name}`);

/** Every class the components put on one of those four tags. */
const INTERACTIVE = new Set<string>();
for (const tag of TAGS) for (const c of classesIn(tag.attrs)) INTERACTIVE.add(c);

const escapeClass = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MARKS = [...INTERACTIVE].map(c => new RegExp(`\\.${escapeClass(c)}(?![\\w-])`));
MARKS.push(/(?:^|[\s>+~])(?:button|input|select)(?![\w-])/);

const isControlRule = (selector: string) =>
  selectors(selector).some(s => MARKS.some(re => re.test(s)));

/** A control, as the sheet writes it: the rule that draws it at rest, the rule
 *  its fill comes from when that is a base class, every rule that redraws its
 *  boundary in some state, and the beds it can sit on. */
interface Control {
  at: string;
  fillFrom?: string;
  states?: string[];
  beds: string[];
  scope?: string;
}

const CONTROLS: Control[] = [
  // Local shadcn/ui form recipes retain the existing contrast floor.
  { at: ".ui-button", states: ['.ui-button:hover:not(:disabled):not([aria-disabled="true"])'], beds: ["--panel"] },
  { at: ".ui-button-primary", fillFrom: ".ui-button-primary", beds: ["--panel"] },
  { at: ".ui-input", states: ['.ui-input[aria-invalid="true"]'], beds: ["--panel"] },
  // CHANGED ON PURPOSE (V4's Figma): the integrations' tabs, detail tabs and the New session chips
  // are outlined pills on the kit chip's --ctl-edge, swept here like any other control edge.
  { at: ".fg-tabs .uh-range-btn", states: ['.fg-tabs .uh-range-btn[aria-selected="true"]'], beds: ["--panel"] },
  { at: ".fd-sections .uh-range-btn", states: ['.fd-sections .uh-range-btn[aria-selected="true"]'], beds: ["--panel"] },
  { at: '.ns-form .uh-range-btn[aria-pressed="false"]', fillFrom: '.ns-form .uh-range-btn[aria-pressed="false"]', states: ['.ns-form .uh-range-btn[aria-pressed="false"]:hover'], beds: ["--panel"] },
  // CHANGED ON PURPOSE (#2591): New session's two agent buttons are 40px tall
  // and keep the control edge in both states; the chosen one takes --accent
  // as its edge on the --selected fill. Swept like the chips above.
  { at: ".ns-form .ns-agents .uh-range-btn", fillFrom: '.ns-form .uh-range-btn[aria-pressed="false"]', states: ['.ns-form .ns-agents .uh-range-btn[aria-pressed="true"]'], beds: ["--panel"] },
  // CHANGED ON PURPOSE (V4's Figma): Quota history's provider switch is a
  // segmented track in the header. A segment at rest draws no boundary — it is
  // named by its word, inside the track, as the feedback dialog's kinds are —
  // and the chosen one is raised onto the panel with the control edge round it,
  // which is the entry below.
  // CHANGED ON PURPOSE (V4's Figma): the chosen segment sits on the --bg-soft track, not on the panel.
  { at: '.qh-provider[aria-pressed="true"]', beds: ["--bg-soft"] },
  { at: ".qh-window select", beds: ["--panel"] },
  { at: ".radio-controls > .radio-player-button", states: ['.radio-controls > .radio-player-button:not(.radio-mute[aria-pressed="true"]):not(:disabled):hover'], beds: ["--bg-soft"] },
  { at: '.radio-controls .radio-mute[aria-pressed="true"]', beds: ["--bg-soft"] },
  { at: ".radio-search", states: [".radio-search:hover:not(:focus-within)"], beds: ["--panel", "--bg-soft"] },
  { at: ".radio-filter-search input", states: [".radio-filter-search input:focus-visible"], beds: ["--panel"] },
  { at: ".radio-filter-trigger", states: ['.radio-filter-trigger[data-filtered="true"]', ".radio-filter-trigger:hover"], beds: ["--panel", "--bg-soft"] },
  { at: ".radio-map-tools .radio-map-button", beds: ["--bg"] },
  { at: ".radio-play", states: [".radio-play:not(:disabled):hover"], beds: ["--bg-soft"] },
  // CHANGED ON PURPOSE (V4's Figma): the companion tile's frame is its preview's;
  // the tile itself draws no edge. Held to the same 3:1, at rest and chosen.
  { at: '.character-preview', states: ['.character-choice[aria-checked="true"] .character-preview'], beds: ["--panel"] },
  { at: '.ap-reset-day-button[aria-pressed="true"]', fillFrom: '.ap-reset-day-button[aria-pressed="true"]', beds: ["--panel"] },
  { at: '.ap-reset-coverage-link[aria-pressed="true"]', beds: ["--panel"] },
  { at: ".ta-search input", states: [".ta-search input:hover"], beds: ["--bg"] },
  { at: ".tr-input", beds: ["--panel"] },
  { at: ".tr-select", beds: ["--panel"] },
  { at: ".su-pricing select", beds: ["--panel"] },
  { at: '.tr-detail-tabs .btn[aria-pressed="true"]', fillFrom: '.tr-detail-tabs .btn[aria-pressed="true"]', beds: ["--panel"] },
  { at: '.tr-message[aria-pressed="true"]', fillFrom: '.tr-message[aria-pressed="true"]', beds: ["--panel"] },
  { at: '.tr-tab[aria-selected="true"]', fillFrom: '.tr-tab[aria-selected="true"]', beds: ["--panel"] },
  { at: ".tr-body .btn.tr-quiet:hover:not(:disabled)", beds: ["--panel"] },
  { at: ".tr-input:hover:not(:focus-visible)", beds: ["--panel"] },
  { at: ".tr-select:hover:not(:focus-visible)", beds: ["--panel"] },
  // Continue at the end of a stopped background session's stop row (#2193),
  // edged in the row's own hue on the card's face, and in the text colour
  // under the pointer.
  { at: ".agent-node .stop-continue", states: [".agent-node .stop-continue:hover:not(:disabled)"], beds: ["--panel", "--bg-soft"] },
  // Radar's Clear history, armed for its second press. At rest it is a glyph
  // with no boundary; armed, its words and its edge take the error colour until
  // the press lands or focus leaves. The activity list's ground is mixed from
  // --panel and --bg, so it is measured on both.
  { at: ".tr-history-toolbar .btn.armed", fillFrom: ".tr-history-toolbar .btn",
    states: [".tr-history-toolbar .btn:hover:not(:disabled)"], beds: ["--panel", "--bg"] },
  // The Jira panel (#2178): a filter chip that is on, which is a button.btn
  // with the primary button's accent edge. Its search fields and its Open in
  // Jira link are the integrations' shared ones.
  { at: 'button.btn.jr-chip[aria-pressed="true"]', fillFrom: 'button.btn.jr-chip[aria-pressed="true"]', beds: ["--panel"] },
  // The Filters button the chips fold into in a dialog under 900 wide: the
  // same chip, with the on chip's accent edge while any filter is on.
  { at: "button.btn.jr-chip.jr-filter-fold-btn[data-on]", fillFrom: "button.btn.jr-chip.jr-filter-fold-btn[data-on]", beds: ["--panel"] },
  // The forge lists' state chips (#2179): the same chip, on the filter row
  // over the list, and its accent edge when it is on.
  { at: 'button.btn.fgl-chip[aria-pressed="true"]', fillFrom: 'button.btn.fgl-chip[aria-pressed="true"]', beds: ["--panel"] },
  // The corner alert's stepped card: the option picked on a step is a
  // button.btn with Chat's accent edge, so a step reached again with Back
  // shows what was chosen there. It keeps the button's own fill, on the
  // card's --panel.
  { at: 'button.btn.ca-answer[aria-pressed="true"]', fillFrom: "button.btn", beds: ["--panel"] },
  // Move's native destination/position fields sit on the anchored panel.
  { at: ".jr-move-pop select", beds: ["--panel"] },
  // The workflow transition selector is drawn in Jira's detail panel.
  { at: ".jr-transition select", beds: ["--panel"] },
  // The integrations' shared search field (#2178, #2179), which both panels'
  // fields become: on a toolbar over --bg in the modal, or over --panel.
  { at: ".ig-search-input", states: [".ig-search-input:hover"], beds: ["--panel", "--bg"] },
  // topbar
  // The version chip draws no boundary in any state now. The up-to-date one is
  // metadata beside the wordmark, identified by its own text; V4 draws a newer
  // version, a ready update and the press (#1187) as the --accent-16 wash with
  // NO edge, so there is no boundary left for this sweep to measure, the way
  // `.detail-close` left it below. What identifies them is their words, held
  // to 4.5:1 by the "chip words" case at the foot of this file.
  // (The selected ribbon, swept here, is gone: V4's Figma.)
  { at: "button.btn", states: ["button.btn:hover"], beds: [...TOPBAR, "--panel"] },
  { at: "button.btn", fillFrom: "button.btn.ig-manage:not(.primary)", states: ["button.btn:hover"], beds: ["--panel"] },
  { at: "button.btn.primary", fillFrom: "button.btn.primary", beds: [...TOPBAR, "--panel"] },
  { at: "button.btn.primary", fillFrom: "button.btn.primary", states: ["button.btn.ig-manage.primary:hover"], beds: ["--panel"] },
  // The on state of an icon toggle (#370) and a toolbar button that was open,
  // the resting edge on the control fill, were swept here until the topbar's
  // panel toggles left for the window's edges (2026-10-08) and `.icon-btn` left
  // the sheet with them. An open panel is a line on its stripe's inner edge
  // now, a fill rather than an edge, so its 3:1 is measured where the line is
  // drawn: edge-rails-geometry.test.ts, against the stripe and the open fill
  // in both themes.
  // `button.btn.warn` was swept here until the topbar Pause button, its only
  // wearer, moved to the canvas control stack. The rule is gone from the sheet
  // rather than kept unworn, so there is nothing left to measure — and the
  // exhaustiveness check at the bottom of this describe is what would say so if
  // it came back.
  { at: "button.btn.danger", fillFrom: "button.btn", states: ["button.btn.danger:hover"], beds: ["--panel"] },
  { at: ".topbar .count-pill.waiting-stat", states: [".topbar .waiting-stat:hover"], beds: TOPBAR },
  // The permission ask that sits beside the count. Dashed rather than solid, so
  // it reads as an offer next to an alarm — but a dashed boundary is still the
  // whole of what identifies the control, so it is measured on the same floor
  // as every other one here.
  // The sound menu's figure picker (#711). The one control in that popover with
  // a boundary of its own — the switch and the Hear-it button are `button.btn`
  // and are swept two lines up, and the range draws no edge at all. It earns
  // the sweep rather than an exemption for the reason 1.4.11 gives: a `select`
  // is identified by nothing but the option text inside it, so the box IS the
  // control. Its bed is --panel, which is the popover's own surface.
  { at: ".sm-select", states: [".sm-select:hover:not(:focus-visible)"], beds: ["--panel"] },
  // The sound menu's two small buttons, softened off --ctl-edge onto --sm-edge
  // when they were made secondary. Swept here so the softer edge is MEASURED
  // against 1.4.11 rather than argued for in a comment.
  { at: "button.btn.sm-hear", states: ["button.btn:hover"], beds: ["--panel"] },
  { at: "button.btn.sm-channel-action", states: ["button.btn:hover"], beds: ["--panel"] },
  // The skip link (#381). It is only ever on screen while it holds focus, and
  // it is drawn over the topbar it skips past — so the beds are the bar's two
  // ends, like every other control up here. It gets the sweep rather than an
  // exemption because it is the one control on this deck whose entire audience
  // cannot see it until the moment it appears: nobody discovers it by looking,
  // which means it has to be legible the first frame it is there.
  { at: ".skip-link", beds: TOPBAR },
  // version banner
  // CHANGED ON PURPOSE (V4's Figma): the command is a borderless --sunken box with an icon Copy; the old framed pill is gone, so it draws no edge to sweep. Its Copy is a glyph button with no edge either.
  // V4's banner: .ver-act is plain accent text with no edge, so it left this
  // sweep (a text control has no boundary to measure; its ink is held to 4.5:1
  // on --panel by v4-banner.test.ts).
  // CHANGED ON PURPOSE (V4's Figma): the banner draws no auto-restart switch any
  // more; the countdown is said in its sentence and the preference is the
  // shared switch in Settings › Updates, swept with every other switch.
  // The one question's scale, eleven numbered buttons on the calm `note` bed,
  // framed at rest like the version banner's command and louder on hover.
  { at: ".rating-banner .rating-pick", states: [".rating-banner .rating-pick:hover"], beds: BANNER },
  // CHANGED ON PURPOSE (V4's Figma): "Not now" is an outlined 28px button, so its edge is swept like the pills' (the pills now sit on the banner's --panel with no fill).
  { at: ".rating-banner .rating-later", states: [".rating-banner .rating-later:hover"], beds: BANNER },
  // canvas, detail panel, modals
  // `.detail-close:hover` and `.ctx-modal-close` used to be here, and they are
  // gone rather than exempted. Both are `.glyph-btn` now — a bare character in
  // a panel header, no border at rest and none grown on hover — so there is no
  // boundary left for this sweep to measure and no arithmetic an exemption
  // would be excusing it from. 1.4.11 is answered the way it is answered for
  // `.detail .tool` below: the glyph is the identification, inside a box that
  // already draws its own edge and writes its own title. The exhaustiveness
  // check at the bottom of this describe is what keeps that honest — the day
  // either one draws an edge again it lands in `unclassified` and has to come
  // back up here or be written into EXEMPT with a reason.
  // (The session list's rows left this sweep with V4's Attention rail: a rail
  // row draws no border at rest or on hover, its hover is the kit's --ctl-fill
  // and its selection --selected, both fills, and the ink on each is held to
  // 4.5:1 by contrast-floors.test.ts.)
  // accounts panel
  // Every switch in the deck, one control since #886. Its ON state fills with
  // --accent rather than the control fill, which is the point of listing both:
  // a switch whose two states are only told apart by a knob position needs each
  // of them to hold its own boundary, not just the resting one. On the panels
  // and on the version banner, the two kinds of surface a switch sits on.
  { at: ".switch", states: [".switch:hover:not(:disabled)", '.switch[aria-checked="true"]'],
    beds: ["--panel", ...BANNER] },
  // The frame round each theme preview in the appearance menu. The whole
  // choice is a borderless button; the frame is its boundary, and choosing it
  // redraws the frame in --text.
  { at: ".appearance-preview", states: ['.appearance-theme[aria-checked="true"] .appearance-preview'], beds: ["--panel"] },
  // The feedback dialog's three kinds (#1853): words in a segmented track,
  // each a <label> round a 1px radio, so no scan of button and input tags
  // finds them, and they are named here. A word at rest draws no boundary — it
  // is named by itself, inside a track — and the chosen one is raised onto the
  // panel with the control edge round it, which is the mark that says which
  // one is chosen, so that edge is measured. The track sits on the panel.
  { at: ".fb-kind:has(input:checked)", fillFrom: ".fb-kind:has(input:checked)", beds: ["--panel"] },
  // Settings navigation uses a fill/text weight for selection and the global
  // keyboard focus ring. It no longer paints a boundary to sweep here.
  // Its two quiet buttons under the message, Add screenshot and Add details:
  // no boundary at rest, since their words name them, and the control edge
  // under the pointer and the keyboard, as Other accounts' expand-all draws one.
  { at: ".fb-tool:hover", fillFrom: ".fb-tool:hover", states: [".fb-tool:focus-visible"], beds: ["--panel"] },
  // And each image's remove: a disc on the panel's own fill at the corner of a
  // thumbnail, framed at rest because a picture of anything may be under it.
  { at: ".fb-shot > .fb-shot-remove", fillFrom: ".fb-shot > .fb-shot-remove", beds: ["--panel"] },
  // And each image itself, which is the button that replaces it: its edge is
  // the control edge at rest, so a dark screenshot keeps an outline on the
  // dark panel, and --text under the pointer and the keyboard.
  { at: ".fb-shot-img", states: [".fb-shot-pick:hover .fb-shot-img", ".fb-shot-pick:focus-visible .fb-shot-img"], beds: ["--panel"] },
  // Settings › Keyboard's filter (#2176): framed at rest, as Tool activity's
  // search field is, and louder under the pointer.
  { at: ".settings-filter-field", states: [".settings-filter-field:hover:not(:focus-visible)"], beds: ["--panel"] },
  // The one switch whose on gives something away (#828): on, it fills with
  // --warn; waiting for its second press, its edge is --warn, hovered or not.
  // It lives in the LAN dialog, on the panel.
  { at: '.switch[data-tone="warn"][aria-checked="true"]', beds: ["--panel"] },
  { at: ".ap-field select", states: [".ap-field select:hover:not(:disabled):not(:focus-visible)"], beds: ACCOUNTS },
  // The Local network intro card, while the section is off: a drawing and two
  // lines in one button, whose boundary is the same --ctl-edge on --ctl-fill
  // every labelled control wears. Its bed is the panel it sits at the foot of.
  { at: ".ap-lan-intro", states: [".ap-lan-intro:hover:not(:disabled)"], beds: ["--panel"] },
  // browser watch
  { at: ".bw-settings select", states: [".bw-settings select:hover:not(:disabled):not(:focus-visible)"], beds: ["--panel"] },
  // The overview's help disclosure — a 16px circle whose border IS the control,
  // so all three of its states are measured.
  { at: ".bw-help", states: [".bw-help:hover", '.bw-help[aria-expanded="true"]'], beds: ["--panel"] },
  // The feedback message pressed empty takes the error colour on its edge, a
  // mark beside the line that says so (#1853): measured as a state of the
  // field, so it can never be fainter than the field at rest. The auto-switch
  // threshold's custom field holding a value it refused does the same, beside
  // the words under its row that say why.
  { at: ".ap-manage-input", states: [
    ".ap-manage-input:hover:not(:focus-visible)",
    '.ap-manage-input.fb-message[aria-invalid="true"]',
    '.ap-auto-form .ap-threshold-field .ap-threshold-input[aria-invalid="true"]',
  ], beds: ACCOUNTS },
  { at: ".ap-proj-copy", states: [".ap-proj-copy:hover"], beds: ["--panel"] },
  { at: ".ap-manage-btn", states: [".ap-manage-btn:hover:not(:disabled)"], beds: ACCOUNTS },
  { at: ".ap-manage-btn.danger", fillFrom: ".ap-manage-btn",
    states: [".ap-manage-btn.danger:hover:not(:disabled)", ".ap-manage-btn.danger.armed"], beds: ACCOUNTS },
  { at: ".ap-share-foot .ap-manage-btn", fillFrom: ".ap-share-foot .ap-manage-btn",
    states: [".ap-share-foot .ap-manage-btn:hover:not(:disabled)"], beds: ACCOUNTS },
  // The verbs on a LAN roster row. At rest they draw no boundary at all — a
  // transparent border on the section's own ground — because `unpair` in the
  // error colour, once per paired deck, was the loudest repeated thing in a
  // section whose one real press sat below it. That rest state owes nothing
  // under 1.4.11: each is a word, and the word identifies it. What it does owe
  // is that the edge it draws WHERE SOMEBODY IS POINTING clears the bar, and
  // that focus draws the same one as hover rather than less.
  { at: ".ap-lan-who .ap-manage-btn:hover:not(:disabled)",
    fillFrom: ".ap-lan-who .ap-manage-btn:hover:not(:disabled)",
    states: [".ap-lan-who .ap-manage-btn:focus-visible"], beds: ACCOUNTS },
  // The Other accounts list's expand-all (#1579), on the same terms: no
  // boundary at rest — it is named — and the edge it draws under the pointer
  // and the keyboard measured on the column. CHANGED ON PURPOSE (internal
  // #94): the order menu beside it, and its dashed held edge, are gone.
  { at: ".ap-rest-all:hover", fillFrom: ".ap-rest-all:hover",
    states: [".ap-rest-all:focus-visible"], beds: ACCOUNTS },
  // The network map's way in, over Local network's row, on the same terms as
  // the two above: no boundary at rest, an edge under the pointer and the
  // keyboard, measured on the column's foot.
  { at: ".ap-lan-map:hover", fillFrom: ".ap-lan-map:hover",
    states: [".ap-lan-map:focus-visible"], beds: ["--panel"] },
  // A deck on the network map: a disc that is a control at rest, so its edge
  // is the control edge, measured on the stage's ground it floats over.
  { at: ".nm-node", fillFrom: ".nm-node", states: [".nm-node[data-on]"], beds: ["--bg"] },
  { at: ".ap-lan-who .ap-manage-btn.danger:hover:not(:disabled)",
    fillFrom: ".ap-lan-who .ap-manage-btn.danger:hover:not(:disabled)",
    states: [
      ".ap-lan-who .ap-manage-btn.danger:focus-visible",
      // Armed keeps the colour without being pointed at, because the press has
      // already happened once and the next one is the half that cannot be
      // undone.
      ".ap-lan-who .ap-manage-btn.danger.armed",
    ], beds: ACCOUNTS },
  // CHANGED ON PURPOSE (V4's Figma): the deck's own dialog draws Unpair as the
  // quiet outlined button on the left of its foot, so the control now has an
  // edge at rest (the shared control edge) as well as under the pointer and
  // the keyboard, and all three are measured. The foot is the dialog's own
  // --panel now, not the --bg-soft band it used to be.
  { at: ".lan-peer-foot .btn.danger:not(.armed)",
    fillFrom: "button.btn",
    states: [
      ".lan-peer-foot .btn.danger:not(.armed):hover:not(:disabled)",
      ".lan-peer-foot .btn.danger:not(.armed):focus-visible",
    ], beds: ["--panel"] },
  // The feedback dialog's Discard holds the same line in its own foot: it is
  // drawn only while there is a draft, keeps its word and loses the edge until
  // it is pointed at or focused. The foot is the dialog's panel, not a band.
  { at: ".fb-foot .btn.danger:not(.armed):hover:not(:disabled)",
    fillFrom: "button.btn",
    states: [".fb-foot .btn.danger:not(.armed):focus-visible"], beds: ["--panel"] },
  { at: ".ap-fix", states: [".ap-fix:hover"], beds: ["--panel"] },
  // add-account dialog. CHANGED ON PURPOSE (V4's Figma): the two tabs are the
  // segments of one control and draw no edge of their own — the chosen one is
  // the panel fill on the --bg-soft box.
  { at: ".aa-link", states: [".aa-link:hover"], beds: ["--panel"] },
  { at: ".aa-field input", beds: ["--panel"] },
  // The escape hatch on an import result row — a pill whose border is the
  // whole of its boundary, so its hover is measured with it.
  { at: ".aa-result-fix", states: [".aa-result-fix:hover"], beds: ["--panel"] },
  // #820's auto-fit strip is not swept: the strip is a container, not a
  // control, and its Resume draws no edge of its own (it is a word, named by
  // itself, with a fill under the pointer).
];

/** What the control is filled with at rest. `background: none` and a rule that
 *  declares no background at all are both "whatever is behind it". */
function restingFill(c: Control): string {
  return decl(c.fillFrom ?? c.at, "background") ?? "transparent";
}

/** A boundary's ratio against the bed it is drawn on, with the control's own
 *  fill in between — `background-clip` is `border-box` by default, so the
 *  border composites over the fill, not straight onto the surface. */
function edgeRatio(edge: string, fill: string, bed: Rgba, theme: Theme, scope?: string): number {
  const filled = over(resolve(fill, theme, scope), bed);
  return contrastRatio(over(resolve(edge, theme, scope), filled), bed);
}

// ── the rings ────────────────────────────────────────────────────────────────

/**
 * Rings that are decoration rather than identification, each with the reason.
 *
 * The test is whether the ring is the only thing telling you the element is
 * there or which state it is in. A hairline added on hover, over a control
 * whose resting edge the sweep above already measures, is not — it is a lift.
 */
const EXEMPT_RINGS = new Set<string>([
  // An --accent-dim glow added on hover to a pressed icon toggle was excused
  // here, over an edge that stayed; the toggle left the sheet with the topbar's
  // panel buttons (2026-10-08), and so did its glow.
  // `.cluster-label.dragging` was excused here until #546 took the rule out of
  // the sheet: nothing ever put `dragging` on that element, and the check at
  // the bottom of this describe is the one that would have said so the moment
  // the exemption outlived what it excused. Tool bursts lift with a diffuse
  // shadow, so they need no ring exemption either.
  // CHANGED ON PURPOSE (V4 top-10 #1): `.cluster-label:hover` and its light
  // twin were excused for the currentColor hairline the hued pill drew under
  // the pointer. The label is plain text now and its hover is a colour and an
  // underline, so it draws no ring and is excused for none (the last case of
  // the rings' describe holds that).
]);

/** Every rule in the sheet that draws a ring somebody has to be able to see:
 *  a control's, or ANY element's focus indicator, since 2.4.11 is owed to
 *  whatever the keyboard can reach and not only to things with a class.
 *
 *  That includes focus the DOM does not hold. In a combobox the arrows move an
 *  `aria-activedescendant` highlight through options that are never focused
 *  themselves, so `:focus-visible` never matches one — and the station list's
 *  highlight sat outside this sweep as a 1.2:1 tint. `data-highlighted` is
 *  that focus's spelling in this sheet. */
const VIRTUAL_FOCUS = /\[data-highlighted="true"\]/;
const RING_RULES = RULES.filter(rule => {
  if (!isControlRule(rule.selector) && !/:focus-visible/.test(rule.selector) && !VIRTUAL_FOCUS.test(rule.selector)) return false;
  if (selectors(rule.selector).every(s => EXEMPT_RINGS.has(s))) return false;
  // A rule that declares a border is measured as a border above; the ring, if
  // it has one too, is the extra on top.
  if (borderColourIn(rule.body) !== null) return false;
  const ring = ringColourIn(rule.body);
  return ring !== null && ring !== "transparent";
});

/**
 * An edge a reader could see: not `none`, not `0`, not transparent. A value
 * this file cannot resolve counts as visible — an edge nobody here understands
 * is exactly the one that has to be looked at by hand.
 *
 * #378: a ring counts. This used to ask `borderColourIn` alone, so a rule
 * drawing its whole boundary with `outline` or an inset box-shadow answered
 * "no boundary" and fell out of both lists at once — not swept, and not
 * reported as unswept either, which is the failure mode a check calling itself
 * exhaustive can least afford.
 *
 * At module scope since #655, so the case below can pin what it answers
 * without re-declaring it.
 */
function paintsAnEdge(body: string): boolean {
  try {
    const c = borderColourIn(body) ?? ringColourIn(body);
    if (c === null || c === "transparent") return false;
    return resolve(c, "light")[3] > 0;
  } catch { return true; }
}

/** Every control rule the sheet draws a visible boundary on, as selectors. The
 *  input to the exhaustiveness check further down, and the set `BORDER_PROPS`
 *  decides the membership of. */
const EDGED_CONTROLS = [...new Set(RULES
  .filter(r => isControlRule(r.selector) && paintsAnEdge(r.body))
  .flatMap(r => selectors(r.selector)))].sort();

describe("what counts as an edge, which BORDER_PROPS decides (#655)", () => {
  // `borderColourIn` walks BORDER_PROPS and returns the FIRST hit, so that
  // list's contents and its ORDER decide which rules the file believes have a
  // boundary — and two sets are built on that answer. `RING_RULES` skips any
  // rule with a border, so a rule that starts being read as edged silently
  // leaves the ring sweep; `EDGED_CONTROLS` is the input to the exhaustiveness
  // check, so a rule that stops being read as edged silently leaves that one.
  // Both changes are invisible in a green run — the sweeps just quantify over
  // fewer things — which is why #629 declined to widen the list and #655 would
  // not have been safe to widen it without these two.

  it("pins the rules whose only boundary is a ring", () => {
    // Not a count: the names, so a rule that crosses from ring to border shows
    // up as the pair of moves it is. Ten focus indicators and the selected
    // chart bar — the tenth is the LAN section's foot word, which is a control
    // with no box at all, so its ring is the whole of its boundary. The expanded machine meter was the tenth until the meter was
    // removed; the button that replaced it wears the icon-button ring, which is
    // a border rather than a shadow and is swept as one. The canvas card's
    // (#869) makes eleven: React Flow strips the global ring from the node
    // wrapper, so the card draws its own and the ring is its keyboard boundary.
    expect(RING_RULES.flatMap(r => selectors(r.selector)).sort()).toEqual([
      // The Projects report's day column: its selection ring and its keyboard
      // focus ring are the whole of its boundary — the bar itself has no box.
      ".ap-proj-day.selected .ap-proj-col",
      // Workspace's side column: its width edge and the split between its two
      // panels are thin grab strips with no box of their own, so the keyboard
      // ring drawn inside them is the whole of their boundary.
      ".app[data-view=\"workspace\"] .ws-edge:focus-visible",
      ".app[data-view=\"workspace\"] .ws-split:focus-visible",
      // CHANGED ON PURPOSE (memory file viewer): a memory file's row in the Context tab is a
      // full-width reading row with no box of its own (the pointer gets the
      // hover fill), so the keyboard ring drawn inside it is its boundary.
      ".ctx-md-open:focus-visible",
      // The feedback dialog's kinds (#1853): the focused thing is a 1px radio,
      // so the card it stands for draws the ring, as the import card does.
      ".fb-kind:has(input:focus-visible)",
      // Selected metadata pills give up their fill, so their ring is the
      // whole boundary, as is an empty face's. Jira workflow statuses now
      // retain opaque semantic beds, measured in jira-contrast.test.ts.
      ".ig-row[data-selected] .ig-avatar-none",
      ".ig-row[data-selected] .ig-chip",
      // The Inspector's tree: the keyboard's stop is an invisible button, so
      // the agent card beside it draws the ring, as the feedback kinds' cards do.
      ".insp-card:has(.insp-pick:focus-visible) .agent-node",
      // The navigable button now puts its focus ring on the whole issue row.
      ".jr-row:has(> .jr-row-main:focus-visible)",
      // CHANGED ON PURPOSE (internal #103): the Sessions list's right edge is a
      // thin grab strip with no box of its own, as Workspace's .ws-edge is, so
      // the keyboard ring drawn inside it is the whole of its boundary.
      // CHANGED ON PURPOSE (#2591): the strip moved from the Sessions list to
      // the left column, so one edge sizes both panels the column can hold.
      ".left-column > .sl-edge:focus-visible",
      // CHANGED ON PURPOSE (2026-11-24): the split between Sessions and
      // Accounts in the left column is a thin grab strip too, as Workspace's
      // .ws-split is, so the keyboard ring drawn inside it is its boundary.
      ".left-column > .stack-split:focus-visible",
      // (not on a selected card: there the selection ring is the one drawn)
      // And the same ring on the card's face at the compact and overview
      // distances, where the card's own is a hairline of layout units.
      ".react-flow__node:focus-visible .lod-face",
      ".react-flow__node:focus-visible:not(.rf-selected) .agent-node",
      // Settings' search results: the highlight the arrows move while focus
      // stays in the field — VIRTUAL_FOCUS again (SettingsSearch.tsx).
      '.settings-result[data-highlighted="true"]',
      // Chat's terminal handoff has a text action without a resting border;
      // its shared keyboard outline is the action's only ring boundary.
      ".ts-chat-handoff > button.btn:focus-visible",
      ".uh-bar-col.sel .uh-bar",
      // CHANGED ON PURPOSE (internal #102): the line between two panes of a
      // split Workspace is the same kind of grab strip, 1px drawn, so the
      // keyboard ring drawn round it is the whole of its boundary.
      ".wsp-divider:focus-visible",
      ":focus-visible",
    ]);
  });

  it("pins how many control rules paint one at all", () => {
    // A floor and a ceiling rather than the sixty-two names, because this set
    // moves whenever a control gains or loses a hover — what it must not do is
    // move because the PARSER changed its mind. Which of the two happened is
    // what the five direct answers under it are for: they are the shapes the
    // list has been widened to cover, asserted on bodies of their own rather
    // than through a total that a sheet edit also moves. Eighty-one today —
    // the sound menu's two small buttons took a border-color of their own when
    // they were made secondary, which is a control gaining an edge rather than
    // the parser finding one.
    expect(EDGED_CONTROLS.length).toBeGreaterThan(50);
    // The ceiling moved from 96 to 100 with #1579's two quiet controls, which
    // are controls gaining an edge under the pointer, four rules between them,
    // and from 100 to 104 with the network map's two: its way in, which gains
    // one under the pointer and the keyboard, and its decks, which draw one at
    // rest and a louder one while looked at. And from 104 to 106 with the
    // feedback dialog's starters, a pill framed at rest and louder on hover.
    // And from 106 to 109 with its images: the way to add one, which gains an
    // edge under the pointer and the keyboard, and each image's remove, framed
    // at rest. And back down to 106 when the dialog was made effortless: the
    // starters went, pill and hover, and a kind no longer frames itself at
    // rest — only the chosen one does — so three rules stopped drawing one.
    // And from 106 to 108 with the one question's scale: a number framed at
    // rest, and louder under the pointer. And from 108 to 110 with the
    // feedback dialog's Discard, which gains an edge under the pointer and the
    // keyboard the way the LAN dialog's Unpair does. Settings navigation now
    // uses a borderless selection fill. Further controls were added with the
    // feedback dialog's design pass: each image, the button that replaces it,
    // lifting its edge under the pointer and the keyboard, and the message
    // taking the error colour on its edge when Send was pressed with it empty.
    // Radio discovery, session pricing and reset-calendar controls extend the inventory.
    // Gruvbox added one resting cluster-label rim; it left with the session
    // hue (V4 top-10 #1), and the label draws no edge in any theme.
    // Tool activity's search field adds two: framed at rest, louder under the pointer.
    // Settings' redesign (#2176) adds Keyboard's filter field the same way,
    // two more, and took the Music section's station picker away with its own.
    // Its search adds one: the ring a keyboard-highlighted result wears.
    // Continue on a stopped background session's card (#2193) adds two: the
    // stop row's hue at rest, the text colour under the pointer.
    // Radar's Clear history adds one: the error edge it takes while armed.
    // The Jira panel (#2178) adds one: a filter chip that is on. Its search
    // box and Open in Jira, and the GitHub and GitLab panel's (#2179) search
    // field, are now the integrations' shared ones: the shared search field
    // adds two, at rest and under the pointer, and the link to the tracker
    // draws no edge. Quick open's field adds one: the ring its input draws on
    // the row around it.
    // Jira Move adds a select boundary and the full-row keyboard perimeter;
    // both are swept at the unchanged 3:1 floor, not exempted.
    // CHANGED ON PURPOSE (V4's Figma): the integrations' tabs, detail tabs and the New session
    // chips are outlined pills, a few rules more, so the ceiling moves from 166 to 172.
    // CHANGED ON PURPOSE: Jira's Filters button, the chips folded in a dialog
    // under 900 wide, adds one: its accent edge while a filter is on, swept
    // above at the same 3:1 floor. The ceiling moves from 172 to 173.
    // Button/Input add two boundaries and their hover, invalid and focus states.
    expect(EDGED_CONTROLS.length).toBeLessThan(180);
    // The shapes #378 and #655 each added, still answered: a ring-only rule and
    // a `-color`-longhand-only rule both read as edges.
    expect(paintsAnEdge("outline: 1px solid var(--line);")).toBe(true);
    expect(paintsAnEdge("border-top-color: var(--line);")).toBe(true);
    expect(paintsAnEdge("border-bottom-color: var(--line);")).toBe(true);
    expect(paintsAnEdge("color: var(--text);")).toBe(false);
    expect(paintsAnEdge("border: none;")).toBe(false);
  });

  it("keeps the shorthand answering for the whole edge when a longhand recolours one side", () => {
    // What the priority order is protecting, and the reason the ten `-color`
    // longhands were appended rather than inserted. A `-color` longhand names
    // ONE side; the shorthand beside it names four. Asking the longhand first
    // would let a recoloured bottom stand in for a boundary that is `--line` on
    // its other three sides, and every ratio downstream would be measured
    // against the wrong colour.
    const both = "border: 1px solid var(--line); border-bottom-color: var(--accent);";
    expect(borderColourIn(both)).toBe("var(--line)");
    // And with no shorthand to answer for it, the longhand is the edge — which
    // is the null this widening turned into a colour.
    expect(borderColourIn("border-bottom-color: var(--accent);")).toBe("var(--accent)");
  });

  it("reads the banners' bottom rule, which is the one border they draw", () => {
    // V4's banner: the two tinted `-color` longhand rules this case read
    // (.ver-banner.done and the light .conn-banner) are gone — the banners draw
    // one flat --line rule in every theme. The banners still are not controls,
    // so RING_RULES and EDGED_CONTROLS do not move for them.
    expect(borderColourIn(bodyOf(".ver-banner"))).toBe("var(--line)");
    expect(borderColourIn(bodyOf(".conn-banner"))).toBe("var(--line)");
    for (const s of [".ver-banner", ".conn-banner"]) {
      expect(isControlRule(s), `${s} became a control rule — the sets above move`).toBe(false);
    }
  });
});

describe("the scan everything below is built on (#513)", () => {
  it("reads every control in the app without running off the end of one", () => {
    // A runaway is the failure this file could least afford and the one it had
    // no way to report: the scan hits its budget, the truncated window is
    // pushed as though it were a tag, and whatever markup it swallowed hands
    // its classes to a control that never carried them. The sweep can then pass
    // having examined the wrong element. Named here, so it cannot be quiet.
    expect(RUNAWAYS, "a tag scan ran away — the classes it collected belong to something else")
      .toEqual([]);
    // Not a vacuous check: the app really does have controls to find, and they
    // really are spread across the components rather than sitting in one file.
    expect(TAGS.length).toBeGreaterThan(60);
    expect(new Set(TAGS.map(t => t.file)).size).toBeGreaterThan(5);
  });

  it("takes the comments out of the source before it looks for markup", () => {
    // The pre-pass, asked of the file the issue counted. Sixteen comment lines
    // in `AccountsPanel.tsx` carry an apostrophe today; they are benign only
    // because of where its buttons happen to sit, which is a property of this
    // week's markup and not of the scanner. All sixteen stay exactly as their
    // author wrote them, and none of them reaches the scan.
    const panel = COMPONENTS.find(([name]) => name === "components/AccountsPanel.tsx")![1];
    const commentsWithApostrophes = panel.split("\n")
      .filter(line => /^\s*(\/\/|\*)/.test(line) && line.includes("'"));
    expect(commentsWithApostrophes.length,
      "the fixture is gone — this file no longer proves anything").toBeGreaterThanOrEqual(10);
    const bare = withoutComments(panel);
    expect(bare.split("\n").filter(line => /^\s*\/\//.test(line))).toEqual([]);
    // Including the ones written after code on the same line, which is the case
    // every hand-rolled stripper in this suite drops a line-filter on and
    // misses. The panel's own example of one carries an apostrophe, and went
    // with the account types it annotates to claude-accounts.ts — so that is
    // the file it is asked of.
    const shapes = readFileSync(join(web, "claude-accounts.ts"), "utf8");
    expect(shapes).toContain("// unix ms — claude-swap's next planned read");
    expect(withoutComments(shapes)).not.toContain("next planned read");
    // Prose is dropped; the markup and the strings around it are not. An
    // apostrophe in JSX text is prose the browser renders, not a string
    // literal, and it has to survive without swallowing what follows it.
    expect(bare.split("\n").length).toBe(panel.split("\n").length);
    // The panel's own example is its empty state's, which is a component of
    // its own now, so the sentence is asked of the file that renders it.
    const empty = COMPONENTS.find(([name]) => name === "components/AccountsEmptyState.tsx")![1];
    expect(withoutComments(empty)).toContain('t("accounts.empty.unreadable")');
  });

  it("closes a quote at the end of a line, because a string cannot span one", () => {
    // The rule that lets prose have apostrophes at all. JSX text is not
    // JavaScript — `Couldn't read the account store.` is a sentence a browser
    // renders — so an apostrophe in it is not a string opening. Read as one it
    // would swallow every comment after it and hand the scanner back the exact
    // hazard the pre-pass exists to remove. A `'` or `"` still open at a newline
    // was never a string, and closes there; a template literal really can span
    // lines, so a backtick is exempt.
    const prose = ["<span>Couldn't read the account store.</span>", "// this note has to go"].join("\n");
    expect(withoutComments(prose)).not.toContain("this note has to go");
    const template = ["const s = `line one", "// not a comment: still inside the literal", "`;"].join("\n");
    expect(withoutComments(template)).toContain("not a comment");
  });

  it("reads a button through the apostrophe in the comment inside it", () => {
    // The exact shape #512 hit, reduced.
    const source = [
      '<button',
      '  className="the-control"',
      '  onClick={() => {',
      "    // Shift-click restores the user's own hooks.",
      '    restore();',
      '  }}',
      '>x</button>',
      '<div className="somewhere-else" />',
    ].join("\n");
    const [tag] = openTags(source, ["button"]);
    expect(tag.ranAway).toBe(false);
    expect(classesIn(tag.attrs)).toEqual(["the-control"]);
    expect(tag.attrs).not.toContain("somewhere-else");
  });

  it("does not let a `>` written in prose end the tag early", () => {
    // The quiet half of #513 and the worse one. Nothing runs away here: the
    // scan simply stops at the wrong `>`, the className written after it is
    // never seen, and the control drops out of `INTERACTIVE` — so every rule
    // that class names drops out of the exhaustiveness check too, and the sweep
    // passes having examined one control fewer than it believes.
    const source = [
      '<button',
      '  // a note about the > sign',
      '  className="the-control"',
      '>x</button>',
    ].join("\n");
    const [tag] = openTags(source, ["button"]);
    expect(tag.ranAway).toBe(false);
    expect(classesIn(tag.attrs)).toEqual(["the-control"]);
  });

  it("does not let an unbalanced brace in prose swallow the rest of the file", () => {
    // The hazard the old budget comment named, kept as a case rather than as a
    // sentence. An unmatched `{` in a comment holds the depth above zero, so no
    // later `>` closes anything and the scan spends its budget on other
    // people's markup.
    const source = [
      '<button',
      '  // was: onClick={() => setOpen(true)',
      '  className="the-control"',
      '>x</button>',
      '<div className="somewhere-else" />',
    ].join("\n");
    const [tag] = openTags(source, ["button"]);
    expect(tag.ranAway).toBe(false);
    expect(classesIn(tag.attrs)).toEqual(["the-control"]);
    expect(tag.attrs).not.toContain("somewhere-else");
  });

  it("does not let a lone backtick in prose run past the end of the tag", () => {
    // A template literal is the one quote that may span lines, so an unclosed
    // one in a comment is the shape that survives every other rule here.
    const source = [
      '<button className="the-control"',
      '  // the shape it replaced was `btn ${x}',
      '>x</button>',
      '<div className="somewhere-else" />',
    ].join("\n");
    const [tag] = openTags(source, ["button"]);
    expect(tag.ranAway).toBe(false);
    expect(classesIn(tag.attrs)).toEqual(["the-control"]);
  });

  it("says a scan ran away rather than handing back somebody else's classes", () => {
    // What is left once comments are gone: a tag that genuinely never closes.
    // The answer is a flag and an empty attribute string, not a truncated
    // window — attributes read out of a runaway are not this tag's, and
    // returning them is the mis-attribution the whole issue is about.
    const source = `<button className={\`unterminated\n${"x".repeat(TAG_BUDGET)}\n<div className="somewhere-else" />`;
    const [tag] = openTags(source, ["button"]);
    expect(tag.ranAway).toBe(true);
    expect(tag.attrs).toBe("");
    expect(tag.line).toBe(1);
    expect(classesIn(tag.attrs)).toEqual([]);
  });
});

describe("the contrast maths, against the two ends everybody knows", () => {
  it("puts white on black at 21:1 and a colour on itself at 1:1", () => {
    expect(contrastRatio(parseColor("#ffffff"), parseColor("#000"))).toBeCloseTo(21, 5);
    expect(contrastRatio(parseColor("#14161b"), parseColor("#14161b"))).toBeCloseTo(1, 5);
  });

  it("agrees with the known AA boundary grey — #767676 on white is 4.54:1", () => {
    expect(contrastRatio(parseColor("#767676"), parseColor("#ffffff"))).toBeCloseTo(4.54, 2);
  });

  it("reproduces the ratios #332 reported, so the floors below have a baseline", () => {
    // Every one of these is a shipped value from v1.33.135, restated as
    // arithmetic. They are literals on purpose: the tokens have moved, and a
    // baseline that moved with them would not be one.
    const white = parseColor("#ffffff");
    const canvas = parseColor("#eef1f6");
    const darkPanel = parseColor("#14161b");
    // `Pause`, `Re-layout`, `Clear`, the three icon buttons: transparent fill,
    // --line edge. 1.00 on the fill in light because --bg-soft IS --panel.
    expect(contrastRatio(parseColor("#c8cdd6"), white)).toBeCloseTo(1.60, 2);
    expect(contrastRatio(parseColor("#c8cdd6"), canvas)).toBeCloseTo(1.41, 2);
    expect(contrastRatio(parseColor("#1f2229"), darkPanel)).toBeCloseTo(1.14, 2);
    // The `$` button — the only filled .btn — and its --accent-dim edge over it.
    const dimFill = over([3, 105, 161, 0.22], canvas);
    expect(contrastRatio(dimFill, canvas)).toBeCloseTo(1.37, 2);
    expect(contrastRatio(over([3, 105, 161, 0.22], dimFill), canvas)).toBeCloseTo(1.79, 2);
    // What a --panel surface is worth against the canvas, which is why a tab
    // sitting on it could never be found by its fill alone.
    expect(contrastRatio(white, canvas)).toBeCloseTo(1.13, 2);
    // --accent-dim, the hover edge on eleven rules, against what it hovered.
    expect(contrastRatio(over([3, 105, 161, 0.22], white), white)).toBeCloseTo(1.39, 2);
    expect(contrastRatio(over([56, 189, 248, 0x50 / 255], darkPanel), darkPanel)).toBeCloseTo(1.91, 2);
    // --ok and --warn on the canvas: under AA by a tenth, fine on a panel.
    expect(contrastRatio(parseColor("#15803d"), canvas)).toBeCloseTo(4.43, 2);
    expect(contrastRatio(parseColor("#b45309"), canvas)).toBeCloseTo(4.44, 2);
    expect(contrastRatio(parseColor("#15803d"), white)).toBeCloseTo(5.02, 2);
    // .pill.live: --ok on its own 10% wash, at the dark end of the topbar.
    expect(contrastRatio(parseColor("#15803d"), over([21, 128, 61, 0.10], canvas))).toBeCloseTo(3.90, 2);
  });
});

describe("every control that draws a boundary draws one that can be seen (1.4.11)", () => {
  it("clears 3:1 at rest, on every surface it can land on, in both themes", () => {
    for (const theme of themes) {
      const beds = surfaces(theme);
      bedFloor(beds, theme);
      for (const c of CONTROLS) {
        const fill = restingFill(c);
        const edge = borderColour(c.at);
        for (const bedName of c.beds) {
          expect(edgeRatio(edge, fill, beds[bedName], theme, c.scope), `${theme} ${c.at} on ${bedName}`)
            .toBeGreaterThanOrEqual(NON_TEXT);
        }
      }
    }
  });

  it("never draws it fainter in a state than at rest — a hover that lowers a contrast is not a hover", () => {
    for (const theme of themes) {
      const beds = surfaces(theme);
      bedFloor(beds, theme);
      for (const c of CONTROLS) {
        const restFill = restingFill(c);
        const restEdge = borderColour(c.at);
        for (const state of c.states ?? []) {
          const body = bodyOf(state);
          const fill = declIn(body, "background") ?? restFill;
          const edge = borderColourIn(body) ?? restEdge;
          for (const bedName of c.beds) {
            const bed = beds[bedName];
            expect(edgeRatio(edge, fill, bed, theme, c.scope), `${theme} ${state} on ${bedName}`)
              .toBeGreaterThanOrEqual(edgeRatio(restEdge, restFill, bed, theme, c.scope) - 1e-9);
          }
        }
      }
    }
  });

  it("leaves nothing in the sheet drawing a boundary on a control the sweep has not seen", () => {
    // The sweep is only worth its runtime if it is exhaustive, and a hand-kept
    // list rots. So: every class the components put on a <button>, <input>,
    // <select> or <a>, plus the three tag names themselves, and every top-level
    // rule that paints a visible border on one of them has to be either swept
    // above or named below with a reason. A new control cannot be added to this
    // app without landing in one of the two lists.
    expect(INTERACTIVE.size).toBeGreaterThan(20);

    // Named, with the reason. All three are the same reason 1.4.11 gives:
    // a control identified by its own visible label or glyph does not owe you
    // a boundary, and a line BETWEEN grouped controls is not one of them.
    const EXEMPT = new Set([
      // The stack's frame and the rules between its buttons. Each button is a
      // glyph; the group's outline is a group's outline.
      ".react-flow__controls-button",
      // CHANGED ON PURPOSE (the owner's phone layout): the phone's key row. Each key
      // is identified by the cap written in it (Esc, Tab, Ctrl+C...) as the frame
      // draws it, with a --line rim on --bg-soft like the other quiet buttons.
      ".ts-key",
      // A card of the phone's Board (critique 3, point 7): a session's row drawn
      // as a card, identified by the name, state word and task written in it,
      // as the Sessions row it stands for is with no edge at all. Its --line rim
      // on --panel is the card's outline, the canvas cards' own.
      ".phone-board .pb-card",
      // Rows in the tool list. `border: none` plus a hairline separating one
      // row from the next — the row is identified by the tool's name in it.
      ".detail .tool", "button.tool.clickable", "button.tool.clickable:last-child",
      // The selected segment of the usage panel's period strip. Its
      // `border-bottom-color: var(--accent)` is a STATE INDICATOR, not the
      // control's boundary: every segment already draws a 2px transparent rule
      // in the same place at rest, so nothing appears or moves on press, and
      // each segment is identified by the word written in it. What the accent
      // has to be worth is measured — as a state rather than as an edge — by
      // usage-series-contrast.test.ts, which holds it to the same bar #583 set.
      ".up-period .uh-range-btn[aria-pressed=\"true\"]",
      // CHANGED ON PURPOSE (V4's Figma): the Usage panel's period chips are pills
      // with a 1px --line stroke at rest and an --accent stroke when chosen, each
      // identified by the word written in it (today, month, all) — like the
      // history modal's own range strip, which this one is the pills form of.
      ".up-period .uh-range-btn",
      // CHANGED ON PURPOSE (V4's Figma): the history modal's own range chips are the
      // same pills, a 1px --line stroke at rest and an --accent stroke on the
      // accent wash when chosen, each identified by the word written in it
      // (7d, 14d, 30d, 90d).
      ".uh-toolbar .uh-range-btn", '.uh-toolbar .uh-range-btn[aria-pressed="true"]',
      // CHANGED ON PURPOSE (V4's Figma): Discard, once pressed, is the kit's quiet
      // button (a --line stroke, no fill, no red) named by the words "Confirm
      // discard" written in it; the armed state is also said in words to a screen
      // reader and by the bar that drains across it.
      ".fb-foot .btn.danger.armed",
      // A control whose own request is in flight. Same reason as the period
      // strip above and the same shape: the boundary is drawn at rest by
      // whatever control this is, and is measured there; `aria-busy` only
      // RECOLOURS that edge for as long as the request is out. Nothing appears,
      // nothing moves, the geometry is identical before and after, and the
      // button is identified by the word written in it. It is a state
      // indicator, not the control's boundary — and it is the state #518 has
      // been announcing to screen readers since it was written, with nothing on
      // screen saying the same thing.
      "button[aria-busy=\"true\"]:not(:disabled)",
      // CHANGED ON PURPOSE (V4 top-10 #1): `.cluster-label`, its Gruvbox
      // retune and `.cluster-label[data-alarm]` were named here for the rim
      // the hued pill drew, decoration whose floors session-hue.test.ts owned.
      // The label is plain text now — `border: 0`, and the alarm recolours
      // the words to --warn rather than an edge — so it paints no boundary
      // for this sweep to classify, and an exemption would only outlive it.
      // A labelled region button: its rim conveys selection, not identity.
      '.radio-regions .radio-region[aria-pressed="true"]',
      // The text-field family's focus state (V4's Figma: no ring, the 1px border
      // turns --accent, --err when invalid). A state recolour of an edge the
      // sweep above measures at rest; its colours are held to 3:1 on every bed
      // by "the text-field focus border" test below.
      // A DISABLED field or select: V4's kit draws it in --line, because an
      // inactive component owes no boundary (1.4.11 exempts it, as 1.4.3 does its text).
      // A disabled button, of every kind, the same way (V4's kit: no fill, a
      // --line-soft edge, the label in --muted-dim), and LAN's Unpair, whose
      // own rules outrank the shared one, says it again.
      "button.btn:disabled", "button.btn:disabled:hover", ".lan-peer-foot .btn.danger:disabled",
      ".ap-manage-input:disabled", ".ap-manage-input:disabled:hover:not(:focus-visible)",
      ".sm-select:disabled", ".sm-select:disabled:hover:not(:focus-visible)",
      // The checkbox's box: the same --ctl-edge the fields are swept for above,
      // recoloured to --accent when ticked (a state, as the period strip's).
      ".cbx > input", ".cbx > input:checked",
      // A Jira row chosen with others draws the ticked box in its disclosure's
      // place, the sub-tasks' toggle included: a state mark filled solid in the
      // accent (its fill is its shape), as the checkbox's ticked state above.
      // The toggle is named by its label and keeps opening the sub-tasks.
      ".jr-board[data-multi] .jr-row[data-picked] :is(.jr-toggle-space, .jr-toggle)::before",
      ".jr-board[data-multi] .jr-row[data-picked] :is(.jr-toggle-space, .jr-toggle)::after",
      // A key cap: named by the key written in it (and `.qo-esc` by its word);
      // V4's kit gives it the --line hairline, a label's rim and not a boundary.
      "kbd.qo-key", ".qo-esc", ".qo-foot kbd", ".fb-shortcut kbd",
      // CHANGED ON PURPOSE: the category filter's legend items are gone (one
      // Tools button at every width), so `.cat-filter.off .cat-dot` left this
      // list.
      // CHANGED ON PURPOSE (V4 top-10 #3): ".autofit-chip" (the canvas's "Fit
      // all" button) → gone from this list, because the chip left the canvas:
      // ⌖ recenter did the same job, so the sheet no longer draws the selector.
      // CHANGED ON PURPOSE (V4's Figma): the Auto-switch chips are the same
      // pills — a --line rim at rest, and the chosen one filled with
      // --accent-16 and edged in --accent — each named by its own word.
      ".ap-chip", '.ap-chip[aria-pressed="true"]',
      // CHANGED ON PURPOSE (V4's Figma): an account row's Switch and Sign in
      // are the kit's quiet buttons — a --line rim on --bg-soft, like the
      // phone's keys above — each named by the word written in it.
      ".ap-switch", ".ap-sign-in",
      ".settings-filter-field:focus-visible", ".sm-select:focus-visible", ".ap-manage-input:focus-visible",
      ".aa-field input:focus-visible", ".tr-input:focus-visible", ".tr-select:focus-visible",
      ".qh-window select:focus-visible", ".jr-move-pop select:focus-visible", ".jr-transition select:focus-visible",
      ".jr-comment-compose textarea:focus-visible", ".su-pricing select:focus-visible",
      ".ap-field select:focus-visible", ".ap-pop .ap-field select:focus-visible", ".bw-settings select:focus-visible",
      'input[aria-invalid="true"]:focus-visible', 'textarea[aria-invalid="true"]:focus-visible', 'select[aria-invalid="true"]:focus-visible',
      // CHANGED ON PURPOSE (V4's Figma): quick open's field draws no ring. The
      // rule under it takes --accent while the input in it holds focus, the
      // text-field family's focus colour on the line the frame draws: a state
      // indicator, as above, not the boundary of a field named by its caret
      // and its placeholder.
      ".qo-field:has(.qo-input:focus-visible)",
    ]);
    const swept = new Set<string>();
    for (const c of CONTROLS) {
      for (const s of selectors(c.at)) swept.add(s);
      for (const s of c.states ?? []) swept.add(s);
      if (c.fillFrom) swept.add(c.fillFrom);
    }
    // Rings are swept by their own describe below, which measures every one of
    // them rather than working from a list — so a new outline-only control
    // lands there automatically and has to clear 3:1 to pass. What is left for
    // a hand-list is the rings that are decoration, and those name themselves.
    for (const r of RING_RULES) for (const s of selectors(r.selector)) swept.add(s);
    for (const s of EXEMPT_RINGS) swept.add(s);

    const unclassified = EDGED_CONTROLS.filter(s => !swept.has(s) && !EXEMPT.has(s));
    expect([...new Set(unclassified)]).toEqual([]);
  });
});

describe("the rings, which a border sweep cannot see (1.4.11, 2.4.11)", () => {
  it("finds the focus indicator at all, which is the surface nothing here measured", () => {
    // The keyboard focus ring is the whole of what a keyboard user gets, and
    // this file used to be blind to it: `outline` was not one of the three
    // properties it read. quiet-signals.test.ts does measure the search field's
    // ring — against three surfaces — so the issue's "never measured at all" is
    // not quite right; what was missing is every OTHER ring, and the beds this
    // file knows about that the other one does not (the topbar's two gradient
    // ends, the version banner's wash, the active account row).
    //
    // A floor rather than a count: deleting a control must not fail this, and
    // a sheet that has stopped drawing focus rings must.
    const focus = RING_RULES.filter(r => /:focus-visible/.test(r.selector));
    expect(focus.length, "the sheet draws no focus indicator this sweep can find")
      // CHANGED ON PURPOSE (V4 Figma): 8 became 7 because the five-preview picker of Text &
      // density, and with it its one ring rule, was deleted; the Select that replaced it takes
      // the shared `.sm-select:focus-visible` ring already counted. A floor, as above.
      // CHANGED ON PURPOSE (V4's Figma): 7 became 6 because quick open's field draws no ring;
      // its input's focus shows as the --accent rule under the field (exempted above).
      .toBeGreaterThanOrEqual(6);
    expect(RING_RULES.some(r => selectors(r.selector).includes(":focus-visible")),
      "the global :focus-visible bed is gone, so most of the app has no ring").toBe(true);
  });

  it("draws every one of them at 3:1 on every surface it can float over, both themes", () => {
    // `outline-offset` puts the ring OUTSIDE the control, so unlike a border it
    // composites straight onto whatever is behind — no fill in between. Swept
    // against every opaque bed in the sheet rather than a per-rule list: a ring
    // is a few pixels of line, the beds are cheap, and the conservative answer
    // is the one that keeps holding when a control moves.
    //
    // What this catches that nothing did: a future --accent tweak. Measured
    // today it is 9.07–11.72:1 dark and 4.39–5.93:1 light, so there is room —
    // and the day somebody spends it, this is the line that says so rather than
    // the keyboard users finding out.
    for (const theme of themes) {
      const beds = surfaces(theme);
      bedFloor(beds, theme);
      for (const rule of RING_RULES) {
        const raw = ringColourIn(rule.body)!;
        // A ring this file cannot resolve — `currentColor`, or a token only the
        // element itself carries — is not a pass. It fails here by name, rather
        // than throwing an unattributed parse error, so whoever wrote it is
        // told to either sweep it by hand or put it in EXEMPT_RINGS with a
        // reason. That is the same standard the border sweep holds.
        expect(() => resolve(raw, theme),
          `${rule.selector} rings in ${raw}, which cannot be measured here`).not.toThrow();
        const ring = resolve(raw, theme);
        for (const [bedName, bed] of Object.entries(beds)) {
          expect(contrastRatio(over(ring, bed), bed), `${theme} ${rule.selector} on ${bedName}`)
            .toBeGreaterThanOrEqual(NON_TEXT);
        }
      }
    }
  });

  it("names every ring it excuses, and excuses none that is a control's only edge", () => {
    // The one hand-list left in this describe, so it is worth saying out loud
    // what is on it. Each entry is a hairline ADDED in a state, over an element
    // whose identification does not depend on it — and each one is a rule that
    // really is in the sheet, so an exemption cannot outlive the thing it
    // excused and start quietly covering something else.
    for (const excused of EXEMPT_RINGS) {
      const rule = RULES.find(r => selectors(r.selector).includes(excused));
      expect(rule, `${excused} is excused from the ring sweep but is not in the sheet`).toBeTruthy();
      expect(ringColourIn(rule!.body), `${excused} is excused from the ring sweep but draws no ring`)
        .not.toBeNull();
      // A state, never a resting appearance: `:hover`, `.dragging`, `.on`.
      expect(excused, `${excused} is a resting rule and may not be excused`)
        .toMatch(/:hover|\.dragging|:active/);
    }
    // The list's last two entries were the cluster label's hover hairline
    // (V4 top-10 #1). It went with the hued pill, so the label is held to
    // drawing none rather than to an exemption for one.
    const labelHover = RULES.filter(r => selectors(r.selector).some(s => /^(?:.* )?\.cluster-label:hover$/.test(s)));
    expect(labelHover.length, "the cluster label has no hover rule for this to read").toBeGreaterThan(0);
    for (const r of labelHover) expect(ringColourIn(r.body), r.selector).toBeNull();
  });
});

describe("the text-field focus border (V4's Figma: no ring, the border turns --accent)", () => {
  it("the text-field focus border's colours clear 3:1 on every bed, both themes", () => {
    for (const theme of themes) {
      const beds = surfaces(theme);
      bedFloor(beds, theme);
      for (const token of ["var(--accent)", "var(--err)"]) {
        const edge = resolve(token, theme);
        for (const [bedName, bed] of Object.entries(beds)) {
          expect(contrastRatio(over(edge, bed), bed), `${theme} ${token} on ${bedName}`).toBeGreaterThanOrEqual(NON_TEXT);
        }
      }
    }
  });
});

describe("the control surface, promoted (#332)", () => {
  it("lives at :root in both themes and is mixed from the foreground", () => {
    // The property that made #325's fix work and the reason it is safe to
    // promote: a value derived from var(--text) exists in both themes by
    // construction. A value borrowed from another surface does not — --bg-soft
    // was the proof, byte-identical to --panel on white. V4 aligned light
    // --bg-soft to Figma's #f7f8fa on 2026-10-31, so it is no longer the same
    // bytes; the guard is what it always meant: the fill is mixed from the
    // foreground and borrows from neither surface.
    for (const theme of themes) {
      expect(TOK[theme]["--ctl-fill"], theme).toMatch(/var\(--text\)/);
      expect(TOK[theme]["--ctl-edge"], theme).toMatch(/var\(--text\)/);
      expect(TOK[theme]["--ctl-fill"], theme).not.toMatch(/var\(--(?:bg-soft|panel)\)/);
      expect(TOK[theme]["--ctl-edge"], theme).not.toMatch(/var\(--(?:bg-soft|panel)\)/);
    }
  });

  it("did not buy any of it by lifting --line", () => {
    // The trap #325 named and refused. --line is the app's structural hairline
    // — panel edges, table rules, separators, card outlines, the scrollbar
    // thumb — and lifting it to clear 3:1 would redraw all of them to fix a
    // defect that is the controls'. Pinned by value, in both themes. V4 aligned
    // the light pair to Figma on 2026-10-31 (#c8cdd6/#dde1e8 to #d5d9e0/#e4e7ec):
    // lighter, not darker, so the refusal — contrast bought by darkening the
    // hairline — still holds.
    expect(TOK.dark["--line"]).toBe("#1f2229");
    expect(TOK.light["--line"]).toBe("#d5d9e0");
    expect(TOK.dark["--line-soft"]).toBe("#1a1c22");
    expect(TOK.light["--line-soft"]).toBe("#e4e7ec");
  });

  it("left no control reading --line for its own edge", () => {
    for (const c of CONTROLS) {
      expect(borderColour(c.at), c.at).not.toBe("var(--line)");
    }
  });

  it("retired the row-scoped copy rather than keeping two names for one idea", () => {
    expect(bare).not.toMatch(/--ap-ctl-/);
    // …and did not simply move the scope down a level: the readers are spread
    // across the topbar, the banner, the canvas, two side panels and a dialog.
    // Twenty-four rules at the time of writing; a floor rather than a count,
    // so deleting a control does not fail this and re-scoping the tokens back
    // to one block does.
    //
    // The floor was 20 against 23 readers, which left room for three deletions
    // and no more — so the first change that actually did what the sentence
    // above says is allowed failed it. Four rules stopped reading the tokens
    // when the panel and dialog header closes went bare: the fill and edge
    // `.detail-close:hover` grew, the edge `.ctx-modal-close` rested on and the
    // fills under `.ctx-modal-close:hover` and `.uh-close:hover`. None of that
    // is a re-scope; it is four boxes that stopped being drawn.
    //
    // So the count is a floor with slack in it again, and the claim the count
    // was standing in for is asserted directly underneath. A re-scope is not
    // really "fewer readers" — it is readers that all live in one place — and
    // counting the distinct blocks they sit in says so whatever the total does.
    const readers = RULES.filter(r => /var\(--ctl-(fill|edge)\)/.test(r.body));
    expect(readers.length).toBeGreaterThanOrEqual(15);
    expect(readers.filter(r => r.selector.startsWith(".ap-")).length).toBeLessThan(readers.length / 2);
    const areas = new Set(readers.map(r => selectors(r.selector)[0].split(/[\s:.]+/).filter(Boolean)[0]));
    expect(areas.size, `--ctl-* is read from ${[...areas].sort().join(", ")}`).toBeGreaterThanOrEqual(10);
  });

  it("is a fill for controls that write in --text, and the sheet knows which those are", () => {
    // --ctl-fill is mixed FROM the foreground, so it moves the bed toward the
    // words: 7% of --text lifts the dark panel enough that --muted lands at
    // 4.05:1 on it. That is fine under a label written in --text (11.15:1) and
    // wrong under one written in --muted, which is why the four controls below
    // keep the flat --bg-soft wash and take their identification from the edge
    // instead. Not a preference — the arithmetic is in this test.
    for (const theme of themes) {
      // The floor, outside the quantification it is the floor for. A respelled
      // --node-grad used to take the last two of these away in silence.
      expect(textBeds(theme).map(([n]) => n), `${theme}: the beds this sweep measures against`).toEqual(TEXT_BEDS);
      for (const [name, bed] of textBeds(theme)) {
        const fill = over(resolve("var(--ctl-fill)", theme), bed);
        expect(contrastRatio(parseColor(TOK[theme]["--text"]), fill), `${theme} --text on the fill over ${name}`)
          .toBeGreaterThanOrEqual(BODY);
      }
    }
    const darkFill = over(resolve("var(--ctl-fill)", "dark"), parseColor(TOK.dark["--panel"]));
    expect(contrastRatio(parseColor(TOK.dark["--muted"]), darkFill)).toBeLessThan(BODY);
    for (const sel of [".aa-field input"]) {
      expect(decl(sel, "background"), sel).toBe("var(--bg-soft)");
    }
    // The rail's row hover is the control fill itself, the one this case measures.
    expect(decl(".session-list .sl-row:hover", "background")).toBe("var(--ctl-fill)");
  });

  it("stopped asking --accent-dim to be a boundary anywhere, however the boundary is spelled", () => {
    // 1.91:1 dark, 1.39:1 light. It is a fill and a glow and it is fine at
    // both; as a border colour it was under the resting edge of every control
    // that hovered to it, which made the pointer take contrast away.
    //
    // #629 widened this from two property names to every one that can carry a
    // border colour, and turned it into a collecting sweep. It read
    // `border-color` and `border` only, which
    // `declIn` matches anchored, so `border-bottom-color: var(--accent-dim)`
    // — a one-sided hover underline, the ordinary thing to reach for on a
    // control, and a spelling this sheet already uses at `.ver-banner.done` —
    // walked a 1.39:1 light edge straight past a check that calls itself
    // "anywhere".
    //
    // It also asserted nothing when it passed: the old `expect.unreachable`
    // sat inside an `if`, so the intended state ran the body to completion
    // having called no matcher. It was the only case in the repository that
    // did. `toEqual([])` records the assertion, prints the offenders when
    // there are any, and lets the guard below tell "found nothing" apart from
    // "looked nowhere".

    // The premise, measured rather than quoted, so the case carries its own
    // reason and stops being true the day the token stops being faint. An edge
    // composites over the fill and this token's own wash is the fill it is
    // usually drawn on, so the panel is the honest bed for it.
    const dimOnPanel = (theme: Theme) => {
      const panel = parseColor(TOK[theme]["--panel"]);
      return contrastRatio(over(resolve("var(--accent-dim)", theme), panel), panel);
    };
    const ratios = themes.map(t => `${t} ${dimOnPanel(t).toFixed(2)}:1`).join(", ");
    for (const theme of themes) {
      expect(dimOnPanel(theme), `--accent-dim is ${ratios} — if it now clears ${NON_TEXT}:1 as a boundary, this case has outlived its reason`)
        .toBeLessThan(NON_TEXT);
    }

    const offenders = EDGE_DECLS
      .filter(d => /--accent-dim/.test(d.raw))
      .map(d => `${d.selector} { ${d.prop}: ${d.raw} }`);
    expect(offenders, `--accent-dim as a control boundary reads ${ratios}, under the ${NON_TEXT}:1 of 1.4.11`)
      .toEqual([]);

    // Anti-vacuity. An empty input set passes the line above for the wrong
    // reason, and every way of emptying it is a plausible edit: a parser that
    // stops finding rules, a property list somebody trims, a `declIn` whose
    // regex stops matching. Floors with slack in them rather than counts —
    // 191 and 37 today, so the sheet can lose most of its borders without
    // failing this and cannot lose the sweep.
    expect(EDGE_DECLS.length, "the --accent-dim sweep read no border declarations at all")
      .toBeGreaterThan(120);
    const widened = EDGE_DECLS.filter(d => d.prop !== "border" && d.prop !== "border-color");
    expect(widened.length,
      "the sweep is back to reading `border` and `border-color` only, which is what #629 was")
      .toBeGreaterThan(15);
  });
});

describe("the two status hues, on the canvas as well as on the panels", () => {
  it("reads --ok and --warn at 4.5:1 on every opaque surface in the sheet", () => {
    // They were 4.43:1 and 4.44:1 on --bg and 5.02:1 on --panel, so they failed
    // exactly where they are read most: a tool burst's ✓ and a node's cost.
    for (const theme of themes) {
      // The same floor, on the file's other text-bed sweep.
      expect(textBeds(theme).map(([n]) => n), `${theme}: the beds this sweep measures against`).toEqual(TEXT_BEDS);
      for (const token of ["--ok", "--warn"]) {
        const fg = parseColor(TOK[theme][token]);
        for (const [name, bed] of textBeds(theme)) {
          expect(contrastRatio(fg, bed), `${theme} ${token} on ${name}`).toBeGreaterThanOrEqual(BODY);
        }
      }
    }
  });

  it("reads each status pill's own word at 4.5:1, and its state edge at 3:1, on the topbar", () => {
    // V4's stream chip is an outline pill: no fill, the word in --text, and the
    // state in the 1px edge (--ok, --warn, --err) and the dot. The tints this
    // sweep used to composite the word over — a wash on the topbar's gradient,
    // opaque in light so the word had one ratio wherever it landed — went with
    // the fill, and the bar is one flat bed, so the word is measured on it
    // directly. The edge is the state's whole signal now, so it is held to the
    // 3:1 a boundary owes (1.4.11), against the same bed.
    for (const theme of themes) {
      const beds = surfaces(theme);
      bedFloor(beds, theme);
      expect(decl(".topbar .status .pill", "background"), "the pill has a fill again").toBe("transparent");
      const word = resolve(decl(".topbar .status .pill", "color")!, theme);
      // V4 draws Live without a chip, so only the two drawn states owe an edge.
      for (const [state, token] of [["paused", "--warn"], ["dead", "--err"]] as const) {
        const edge = parseColor(TOK[theme][token]);
        expect(borderColour(`.topbar .status .pill.${state}`), state).toBe(`var(${token})`);
        for (const bedName of TOPBAR) {
          expect(contrastRatio(word, beds[bedName]), `${theme} the word on ${bedName}`).toBeGreaterThanOrEqual(BODY);
          expect(contrastRatio(edge, beds[bedName]), `${theme} .pill.${state} edge on ${bedName}`).toBeGreaterThanOrEqual(NON_TEXT);
        }
      }
    }
  });

  it("reads the chip words at 4.5:1: --text on the accent wash of a newer version, --warn on the bar for the count", () => {
    // The version chip has no edge to sweep, so its word carries it: --text on
    // --accent-16 over the bar, and on the stronger 24% under the pointer. The
    // count's word is --warn on the bare bar, like the pill's edge.
    for (const theme of themes) {
      const beds = surfaces(theme);
      const text = resolve("var(--text)", theme);
      for (const bedName of TOPBAR) {
        const wash = (pct: number) => {
          const [r, g, b] = resolve("var(--accent)", theme);
          return over([r, g, b, pct / 100], beds[bedName]);
        };
        for (const pct of [16, 24]) {
          expect(contrastRatio(text, wash(pct)), `${theme} --text on the accent at ${pct}% over ${bedName}`).toBeGreaterThanOrEqual(BODY);
        }
        expect(contrastRatio(resolve("var(--warn)", theme), beds[bedName]), `${theme} the count on ${bedName}`).toBeGreaterThanOrEqual(BODY);
      }
    }
  });
});
