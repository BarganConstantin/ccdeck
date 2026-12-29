// #369: two fixed-width panels could be scrolled sideways. One did it on every
// render, the other needed a name somebody typed.
//
// The usage panel is 280px wide with `overflow-y: auto`, which computes
// `overflow-x` to `auto` as well — a box cannot scroll one axis and let the
// other spill visibly. Inside it, `.cost-bar` declares `width: 100%`, which
// resolves against the panel's 278px content box, and `.usage-panel .cost-bar`
// then adds 14px of margin on each side OUTSIDE that width. Measured live in
// Chrome, in both themes: the panel reported clientWidth 278 and scrollWidth
// 306, the bar ran 1775 → 2053 against a content edge at 2039, and it was the
// only element in the whole app whose own box overflowed on an axis it had not
// been told to clip. The 28px is pure margin, so it is the same 28px at any
// content width — 265px of panel (280 less a classic 15px scrollbar, which is
// what Windows and Linux render) measured 263/291, also 28. After the fix the
// bar measures 250px and lands on 2025 with `.qb-track` and `.up-table`, and
// the panel reports 278/278.
//
// The accounts panel is the same failure with a different cause. `.ap-email`
// carried the full `min-width: 0` + `overflow: hidden` + ellipsis set;
// `.ap-alias`, its sibling in the same flex row and the one string here a
// person types, carried none of it, so `min-width: auto` floored it at the
// width of the name. Measured: the 288px panel began scrolling at a
// SIXTEEN-character unbroken alias — not the ~120px the report estimated, the
// row has more slack than that — and reached 22148px of scrollable width at
// 2000 characters, carrying `⋯` and the active badge out of the panel with it.
//
// The report's proposed CSS stops the scrolling and costs the email instead:
// with the ellipsis set but no cap, the alias took the entire 156.7px text
// budget and `.ap-email` — `flex: 1`, so a zero flex base size and therefore no
// share of the shrinkage — rendered at 0.0px from sixteen characters onward,
// present in the DOM and invisible on screen. The `max-width` is what keeps
// both: the alias freezes at 103.6px, the email keeps 53.1px, and the row is
// flat from 12 characters to 2000.
//
// None of that can be measured here. This suite runs in plain node with no DOM
// and no layout engine, so it reads styles.css the way manage-block.test.ts and
// dead-css.test.ts do and pins the RULES that make the overflow impossible: the
// width arithmetic, done in full, and the containment set on the alias. The
// second half pins the markup those rules depend on, because a rule that
// matches nothing protects nothing — which is how `.sl-dot` spent #373 scoped
// to a panel it was never inside.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { accountsSurface } from "./accounts-surface";
import { clientText } from "./client-source";
import { defaultReadingSheetText as sheetText } from "./sheet-source";

const css = sheetText();
const usageSrc = readFileSync(fileURLToPath(new URL("../components/UsagePanel.tsx", import.meta.url)), "utf8");
// The stacked cost bar, which this panel drew inline until #374 merged the
// three copies of it into one component. The panel still renders it inside its
// own subtree, which is what the descendant rule below depends on.
const costBarSrc = readFileSync(fileURLToPath(new URL("../components/CostBar.tsx", import.meta.url)), "utf8");
const accountsSrc = readFileSync(fileURLToPath(new URL("../components/AccountsPanel.tsx", import.meta.url)), "utf8");
const aliasSaveSrc = readFileSync(fileURLToPath(new URL("../alias-save.ts", import.meta.url)), "utf8");
const cswapSrc = readFileSync(fileURLToPath(new URL("../../server/cswap-admin.mjs", import.meta.url)), "utf8");

/** Comments explain the defects these files fix, in the defects' own words —
 *  `width: 100%` and `min-width: auto` are both quoted a few lines above the
 *  declarations that retired them. Everything below reads the stripped text. */
const strip = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter(l => !/^\s*\/\//.test(l)).join("\n");

const bare = strip(css);
const accounts = strip(accountsSrc);
/** The row the panel draws, from the file that draws it — for a slice of its
 *  markup — and the panel with every file lifted out of it, for a negative. */
const accountRow = strip(readFileSync(fileURLToPath(new URL("../components/AccountRow.tsx", import.meta.url)), "utf8"));
const accountsFeature = strip(accountsSurface());
const usage = strip(usageSrc);
const costBar = strip(costBarSrc);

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

/** Top-level rules only, in source order. A @media body is a different cascade
 *  and none of the geometry here is declared inside one. */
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

const RULES = topLevel(bare);
const selectors = (list: string) => list.split(",").map(s => s.replace(/\s+/g, " ").trim());

/** Every top-level rule naming this exact selector, concatenated in source
 *  order — `.ap-more` is declared twice, once for its box and once for its
 *  transition, and both are the same element's cascade. */
function bodyOf(selector: string): string {
  const hit = RULES.filter(r => selectors(r.selector).includes(selector));
  if (!hit.length) throw new Error(`no rule for ${selector}`);
  return hit.map(r => r.body).join(";");
}

/** The last declaration of `prop` in a body, which is the one that wins. */
function declIn(body: string, prop: string): string | null {
  const all = [...body.matchAll(new RegExp(`(?:^|[;{])\\s*${prop}\\s*:([^;]*)`, "g"))];
  return all.length ? all[all.length - 1][1].replace(/\s+/g, " ").trim() : null;
}

const decl = (selector: string, prop: string) => declIn(bodyOf(selector), prop);

/** The left and right of a margin, from the shorthand plus any longhand that
 *  came after it. The sheet uses no logical properties — `margin-inline` and
 *  friends appear zero times — so the physical sides are the whole story. */
function horizontalMargin(body: string): [string, string] {
  const short = declIn(body, "margin");
  const sides = short ? short.split(/\s+/) : null;
  let left: string | null = null;
  let right: string | null = null;
  if (sides) {
    if (sides.length === 1) [left, right] = [sides[0], sides[0]];
    else if (sides.length === 4) [left, right] = [sides[3], sides[1]];
    else [left, right] = [sides[1], sides[1]];
  }
  return [declIn(body, "margin-left") ?? left ?? "0", declIn(body, "margin-right") ?? right ?? "0"];
}

/** A CSS length in px, or NaN for anything else — `auto`, a keyword, a calc.
 *  A bare `0` is a length too, and the panel's own padding is written that way. */
const px = (value: string | null) => {
  const m = /^(-?[\d.]+)(px)?$/.exec((value ?? "").trim());
  return m && (m[2] || +m[1] === 0) ? +m[1] : NaN;
};

/** A CSS percentage as a number, or NaN. */
const pct = (value: string | null) => {
  const m = /^([\d.]+)%$/.exec((value ?? "").trim());
  return m ? +m[1] : NaN;
};

const isZero = (value: string) => value === "0" || value === "0px" || value === "auto";

// ── 1. the usage panel's cost bar ───────────────────────────────────────────

describe("the cost bar inside the usage panel", () => {
  /** The panel's content box, derived the way the browser derives it. */
  const panelWidth = px(decl(".usage-panel", "width"));
  const border = px(/(-?[\d.]+px)/.exec(decl(".usage-panel", "border") ?? "")?.[1] ?? null);
  const padding = decl(".usage-panel", "padding")!.split(/\s+/);
  const padSides = padding.length === 1
    ? [px(padding[0]), px(padding[0])]
    : [px(padding[padding.length === 4 ? 3 : 1]), px(padding[1])];
  const contentWidth = panelWidth - 2 * border - padSides[0] - padSides[1];

  /** What `.cost-bar` inside this panel actually resolves to. Both rules can
   *  match the same element and the scoped one is both later and more specific,
   *  so it wins whichever of the two declares the width. */
  const scoped = bodyOf(".usage-panel .cost-bar");
  const effectiveWidth = declIn(scoped, "width") ?? decl(".cost-bar", "width");
  const [ml, mr] = horizontalMargin(scoped);

  it("is measured against a border-box, which is what makes 320px a 318px panel", () => {
    // Every number below assumes the declared width IS the border box. The
    // sheet says so once, globally, and the arithmetic is wrong without it.
    expect(bodyOf("*")).toMatch(/box-sizing\s*:\s*border-box/);
    expect(contentWidth).toBe(318);
  });

  it("declares a scroll on one axis, which is why an overflow on the other one shows", () => {
    // Not a thing to fix — it is the reason the defect was reachable rather
    // than merely present, and the reason the fix has to be arithmetic and not
    // an `overflow-x: hidden` laid over the top of it.
    expect(decl(".usage-panel", "overflow-y")).toBe("auto");
    expect(decl(".usage-panel", "overflow-x")).toBeNull();
    expect(Number.isNaN(panelWidth)).toBe(false);
  });

  // CHANGED ON PURPOSE (V4's Figma): the Usage panel's body pads 12 on every side and the bar
  // carries no margin of its own, so there is nothing to add to its width. The claim is the
  // same: the bar never overhangs the panel's content box.
  it("keeps the bar inside the panel: no margin of its own, the body's padding is its inset", () => {
    expect(isZero(ml)).toBe(true);
    expect(isZero(mr)).toBe(true);
    const inset = px(decl(".up-body", "padding")!);
    const used = effectiveWidth === "auto"
      ? contentWidth - 2 * inset
      : Number.isNaN(pct(effectiveWidth)) ? px(effectiveWidth) : ((contentWidth - 2 * inset) * pct(effectiveWidth)) / 100;
    expect(Number.isNaN(used)).toBe(false);
    expect(inset).toBe(12);
    expect(used).toBeLessThanOrEqual(contentWidth - 2 * inset);
    expect(used).toBe(294);
  });

  it("lines up with the two rows it sits between, which is what 294px is", () => {
    // The tables and the quota tracks fill the body's padding box like the bar, so all three
    // measure the body's 294.
    expect(decl(".up-section", "padding")).toBe("0");
    expect(decl(".up-body", "padding")).toBe("12px");
    expect(decl(".up-table", "width")).toBe("100%");
  });

  it("is the panel's own descendant, so the scoped rule is the one that runs", () => {
    // #373 found every `.sl-dot` rule scoped to a panel its element was a
    // sibling of, so the rules matched nothing. The same class of mistake here
    // would put the width back where it was without touching this stylesheet.
    expect(usage).toMatch(/className=(?:"usage-panel"|\{`usage-panel\$\{[^`]*\}`\})/);
    // The role between the class and the label arrived with #381, which is what
    // makes that label reach the accessibility tree at all — a <div> with no
    // role resolves to `generic` and a generic element cannot be named.
    //
    // The bar itself left this file with #374, which merged the three copies of
    // it into components/CostBar.tsx. Nothing this test is about changed —
    // `.usage-panel .cost-bar` is a DESCENDANT selector, and the panel still
    // renders the bar inside its own subtree, which is the whole claim. What
    // moved is where the assertion has to look: this file for the element being
    // drawn under the panel's root, and the component for the class that rule
    // matches on.
    expect(usage).toMatch(/<CostBar cost=\{totalCost\} \/>/);
    expect(costBar).toMatch(/className=\{large \? "cost-bar cost-bar-lg" : "cost-bar"\} role="img" aria-label=\{t\("insights\.cost\.breakdown"\)\}>/);
    // The last segment is the one an overhanging bar clips, and it is the
    // priciest token class in the panel.
    const segments = [...costBar.matchAll(/"cb-(input|output|cache-r|cache-w)"/g)].map(m => m[1]);
    expect(segments).toEqual(["input", "output", "cache-r", "cache-w"]);
    // Segment widths are percentages OF THE BAR, so the bar's right edge is the
    // last segment's right edge — there is no slack inside to absorb an
    // overhang.
    expect(costBar).toMatch(/style=\{\{ width: `\$\{pct\}%` \}\}/);
  });
});

// ── 2. the same arithmetic, everywhere it could recur ───────────────────────

describe("a percentage width under a horizontal margin", () => {
  it("never gets one added outside it by a rule further down the sheet", () => {
    // The defect was invisible to a per-rule reading: `.cost-bar` declared the
    // width and `.usage-panel .cost-bar`, three hundred lines away, declared
    // the margin. So this pairs them — every class a bare-class rule gives a
    // percentage width, against every scoped rule that adds a margin to an
    // element carrying that class without also restating the width.
    const percentWidth = new Set<string>();
    for (const rule of RULES) {
      for (const sel of selectors(rule.selector)) {
        const solo = /^\.([\w-]+)$/.exec(sel);
        if (solo && !Number.isNaN(pct(declIn(rule.body, "width")))) percentWidth.add(solo[1]);
      }
    }
    // `bw-ep-head` is a <button> laid out as a grid, which shrinks to its
    // content without the declaration — the host and the meta would sit
    // together on the left instead of at the two ends. It is named here rather
    // than written another way so it enters the margin check below, which is
    // what this list is for.
    expect([...percentWidth].sort()).toEqual([
      // Settings › Account (hidden): the join preview's table, filling its
      // row. No rule gives it a margin; named so it enters the check below.
      "account-diff",
      // The Projects report's per-day chart: a column and its stacked segments,
      // each filling the fixed-width day slot the flex plot hands them. Named
      // here so they enter the margin check below; no rule gives them a margin.
      "ap-proj-col", "ap-proj-colseg",
      // CHANGED ON PURPOSE (V4's Figma): the Account capacity table is not on this
      // list any more. It is four columns of 678px in all, as the frame draws
      // them, so it has no percentage width to check; on a phone it is
      // `width: auto`.
      // Each reset-day hit area fills its grid cell, with no outer margins.
      "ap-reset-day-button",
      "bw-ep-head", "bw-radar", "cost-bar",
      // The guides' drawings: an SVG with a viewBox and no width of its own,
      // which the browser would otherwise size to its 300x150 default. Named
      // here so it enters the margin check below, which is what the list is
      // for; no rule in the sheet gives it a margin.
      "guide-art",
      // The thermal chart, which is an SVG sized by its container and reading
      // its own width back through a ResizeObserver. It enters the margin check
      // below by being named here, which is the point of the list.
      "hist-chart",
      // Settings › Integrations' connect form's inputs, which fill the form's
      // column (#2178), and three rows that are one button across their list —
      // a board in the picker, a sub-task in an issue's detail, an item in an
      // issue's actions menu. Named so they enter the margin check below; no
      // rule gives any of them a margin.
      "ig-input", "jr-action-item", "jr-board-item", "jr-detail-sub",
      // The process modal's name cell, which fills whatever the six fixed
      // columns leave and ellipsises the command line inside it. `max-width: 0`
      // with `width: 100%` is the table-cell idiom for that — the panel's own
      // `.sd-proc-name` does the same thing, and only misses this list because
      // its rule is scoped rather than bare.
      // Quota history SVG fills its grid track without outer margins.
      "pl-name", "qh-chart", "radio-daily", "radio-filter-option", "radio-filter-trigger", "radio-map-canvas",
      // History buttons occupy their whole list row with no outer margin.
      "session-history-row",
      "tool-bursts-svg", "tr-event-bottom", "tr-event-top", "tr-message", "tr-search",
      // The full deck's list of the sessions that take the places, as wide as
      // its card so its rows line up; its own rule sets `margin: 0`.
      "ts-full-list",
      // Tool activity's Where the time went: a lane, one button across its row
      // of the ring's legend, and a part, one button across its list row. No
      // rule gives either a margin.
      "tt-lane", "tt-part",
      // CHANGED ON PURPOSE (V4's Figma): a day's bar is a fixed 24 wide now, inside a
      // plot that fills its column (uh-bar-plot), and a day's detail is a table
      // that fills the dialog (uh-day-table). No rule gives either a margin.
      "uh-bar-plot", "uh-bar-seg", "uh-day-table", "up-session-open", "up-table",
    ]);

    const violations: string[] = [];
    for (const rule of RULES) {
      for (const sel of selectors(rule.selector)) {
        if (/^\.[\w-]+$/.test(sel)) continue;            // the bare rule itself
        const subject = sel.split(/[\s>]+/).filter(Boolean).pop() ?? "";
        const classes = [...subject.matchAll(/\.([\w-]+)/g)].map(m => m[1]);
        if (!classes.some(c => percentWidth.has(c))) continue;
        const [left, right] = horizontalMargin(rule.body);
        if (isZero(left) && isZero(right)) continue;
        const own = declIn(rule.body, "width");
        if (own !== null && Number.isNaN(pct(own))) continue;
        violations.push(`${sel} { margin: ${left} / ${right}; width: ${own ?? "inherited %"} }`);
      }
    }
    expect(violations).toEqual([]);
  });
});

// ── 3. the account alias ────────────────────────────────────────────────────

describe("the account alias in the accounts panel row", () => {
  it("is contained the way the email span beside it always was", () => {
    // Four properties, and the row needs all four: without `min-width: 0` a
    // flex item is floored at its min-content width, and without `nowrap` an
    // unbroken name has no min-content width worth the name.
    // CHANGED ON PURPOSE (narrow cards): the name's box is gone from the line —
    // `display: contents` — and its two parts, the name before the @ and the
    // domain, stand in the head's row themselves, so each is the flex item
    // and each carries all four.
    expect(decl(".ap-alias", "display")).toBe("contents");
    for (const part of [".ap-alias-local", ".ap-alias-domain"]) {
      expect(decl(part, "min-width")).toBe("0");
      expect(decl(part, "overflow")).toBe("hidden");
      expect(decl(part, "text-overflow")).toBe("ellipsis");
      expect(decl(part, "white-space")).toBe("nowrap");
    }
    // CHANGED ON PURPOSE (V4's Figma): the row draws one name, so there is no
    // email span beside it to contain; the address is on the door's title.
  });

  it("is capped below the row, so an absurd name cannot squeeze the email to nothing", () => {
    // `.ap-email` is `flex: 1` — flex base size zero, so the shrink algorithm,
    // which shares shrinkage in proportion to base size, gives it none. An
    // uncapped alias therefore takes the whole text budget and leaves the email
    // rendering at 0.0px. The cap freezes the alias at its maximum and the
    // remaining free space goes to the email, measured at 103.6px / 53.1px.
    //
    // The number itself, not a range around it (#618). This asked only for a
    // percentage strictly between 0 and 100, which is every percentage anybody
    // would type — including `95%`, which hands the alias almost the whole
    // budget and puts the email back at the 0.0px this file's header opens by
    // describing, and `1%`, which truncates the alias to an ellipsis at every
    // length. The two measurements above are arithmetic done against 40, so
    // 40 is what the assertion says; the comments and the sheet cannot drift
    // apart while it does.
    //
    // CHANGED ON PURPOSE (V4's Figma): the row draws one name, so there is no
    // second span to squeeze and no cap to hold; the name shrinks to what the
    // plan, the tag and the figure leave it.
    // CHANGED ON PURPOSE (narrow cards): the parts are the flex items now.
    expect(decl(".ap-alias-local", "flex")).toBe("0 1 auto");
    for (const part of [".ap-alias", ".ap-alias-local", ".ap-alias-domain"]) {
      expect(decl(part, "max-width")).toBeNull();
    }
  });

  it("is never pinned unshrinkable, which would undo all of it", () => {
    // `flex-shrink: 0` or `flex: none` on this span puts it back at its
    // min-content width and the cap stops mattering.
    // CHANGED ON PURPOSE (narrow cards): the parts, which are the flex items.
    for (const part of [".ap-alias-local", ".ap-alias-domain"]) {
      const body = bodyOf(part);
      expect(declIn(body, "flex-shrink")).not.toBe("0");
      // `?? ""` because absent is the resting state and the right one: the
      // initial `flex: 0 1 auto` is exactly what this row wants.
      expect(declIn(body, "flex") ?? "").not.toBe("none");
      expect(declIn(body, "flex") ?? "").not.toMatch(/^0\s+0\b/);
    }
    // And the row it sits in is still the flex row the whole analysis assumes.
    expect(decl(".ap-account-head", "display")).toBe("flex");
  });

  it("raises only the small age labels above the inactive row's door (#1115)", () => {
    // The age labels are a few words wide and their titles explain them, so
    // they sit above the door and answer the pointer themselves.
    const match = /\.ap-account :is\(([^)]+)\)\s*\{([^}]+)\}/g;
    const raised = [...bare.matchAll(match)].find(([, selectors]) => selectors.includes(".ap-age"));
    expect(raised).toBeDefined();
    for (const selector of [".ap-q-age", ".ap-issue-age", ".ap-age", ".ap-swap-note"]) {
      expect(raised![1]).toContain(selector);
    }
    expect(raised![2]).toMatch(/position:\s*relative\s*;/);
    expect(raised![2]).toMatch(/z-index:\s*1\s*;/);
    // The names are not. `.ap-email` is `flex: 1` and measured about 152px of
    // the 272px head, so raising it handed most of the row to the text: a press
    // there hit the email, not the door, while the hover tint still said the
    // row would open. No rule may lift either name above the door.
    for (const [, selectors, body] of bare.matchAll(match)) {
      if (!/z-index/.test(body)) continue;
      expect(selectors, "a name is raised above the row's door").not.toMatch(/\.ap-(alias|email)\b/);
    }
    expect(clientText()).toMatch(/className="ap-row-open"/);
  });

  it("puts the whole identity on the door, which lies over the clipped names (#1115)", () => {
    // The door covers the head, so it is what a pointer rests on: its title is
    // the full alias and email, not the one the row is called by.
    expect(clientText()).toMatch(/const identity = a\.alias && a\.email \? `\$\{a\.alias\} · \$\{a\.email\}` : name;/);
    const door = /<button type="button" className="ap-row-open"[^>]*>/.exec(accountRow)?.[0] ?? "";
    expect(door, "the door button was not found").not.toBe("");
    // CHANGED ON PURPOSE (compact accounts, #2539): the title is the identity
    // alone again. Every window, its reset and the age of the reading are drawn
    // in the open row now, so the title no longer stands in for them.
    //
    // CHANGED ON PURPOSE (narrow cards): a short row cuts the plan tag's
    // organization first and can cut the plan too, so the title carries the
    // plan, organization and all, on a second line under the identity.
    expect(door).toMatch(/title=\{doorTitle\}/);
    expect(clientText()).toMatch(/const doorTitle = planTitle \? `\$\{identity\}\\n\$\{planTitle\}` : identity;/);
    expect(clientText()).not.toMatch(/detailTitle/);
    // A title reaches neither a keyboard nor a screen reader (WCAG 1.4.13), and
    // the door is NAMED by the alias when there is one — so the email rides in
    // its description, pointed at by the id the (screen-reader-only) email span
    // carries.
    expect(door).toMatch(/aria-describedby=\{\[\s*a\.alias && a\.email \? `ap-\$\{ids\}email-\$\{a\.num\}` : null,/);
    expect(clientText()).toMatch(/<span className="ap-email vis-hidden" id=\{`ap-\$\{ids\}email-\$\{a\.num\}`\}>\{a\.email\}<\/span>/);
  });

  it("carries the whole name in a title, because the row may be showing part of it", () => {
    // Truncation without a title is deletion, and it was deletion here: the
    // rule above was written for both spans and only the alias followed it.
    // `.ap-email` passed `a.org`, so the string that says WHICH ACCOUNT this is
    // had no recovery path at all, and `undefined` for the accounts with no
    // organisation meant most rows had no tooltip on it either (#517).
    //
    // The measurement is what makes it a bug rather than a tidiness: with an
    // 18-character alias engaging the 40% clamp, which the case two above now
    // pins by value instead of allowing the whole 0–100 interval, the email box
    // is 31.98px — about four characters and an ellipsis of a 55-character
    // address. Both spans carry their own whole value now.
    // CHANGED ON PURPOSE (V4's Figma): one name, titled with the whole identity
    // (alias · address), so neither half of it is lost to the ellipsis.
    // The name is drawn in two parts, an address's domain quieter than the
    // name before it and cut first, and the title is on the whole of it.
    expect(clientText()).toMatch(/<span className="ap-alias" title=\{identity\}>\s*<span className="ap-alias-local">\{local\}<\/span>\s*\{domain && <span className="ap-alias-domain">\{domain\}<\/span>\}\s*<\/span>/);
    // And the org is not quietly promoted into the same attribute: two values
    // in one tooltip is how the identifier lost it in the first place.
    expect(accountsFeature).not.toMatch(/className="ap-email"[^>]*a\.org/);
  });

  it("bounds the rename field at the store's own limit, not at a smaller round number", () => {
    // The field had no bound, so the only way to find the limit was to type
    // past it and read a `bad_value` back. This states it where the typing
    // happens — and states the SERVER's number, so the field never refuses a
    // name the store would have taken.
    const server = /\{\s*1\s*,\s*(\d+)\s*\}/.exec(/const ALIAS_OK = (\/.+\/);/.exec(cswapSrc)![1])![1];
    expect(aliasSaveSrc).toMatch(new RegExp(`export const ALIAS_MAX_LENGTH = ${server};`));
    // The field is drawn in the ⋯ popover.
    const popover = strip(readFileSync(fileURLToPath(new URL("../components/AccountMenuPopover.tsx", import.meta.url)), "utf8"));
    expect(popover).toMatch(/maxLength=\{ALIAS_MAX_LENGTH\}/);
    // The bound and the save it guards come from the one module: the field is
    // the popover's, the save is the ⋯ menu's hook's.
    expect(popover).toMatch(/import \{ ALIAS_MAX_LENGTH \} from "\.\.\/alias-save";/);
    expect(readFileSync(fileURLToPath(new URL("../use-account-menu.ts", import.meta.url)), "utf8"))
      .toMatch(/import \{ aliasSave \} from "\.\/alias-save";/);
  });

  it("does not lean on that bound for the panel's width", () => {
    // `cswap alias` writes the same store from a terminal and never passes
    // through this deck, so the field's maximum is a courtesy and the CSS is
    // the guard. Sixty-four W's measured 705px — two and a half times the
    // panel — before the ellipsis went on.
    expect(clientText()).toMatch(/className="ap-alias"/);
    // CHANGED ON PURPOSE (V4's Figma): contained by overflow and the ellipsis,
    // not by a cap — on each of the name's two parts (narrow cards).
    expect(decl(".ap-alias-local", "overflow")).toBe("hidden");
    expect(decl(".ap-alias-domain", "overflow")).toBe("hidden");
  });
});
