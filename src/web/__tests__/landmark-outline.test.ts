// #381: five regions, one landmark, no <h1>, and five aria-labels the
// accessibility tree was throwing on the floor.
//
// Measured on the shipped bundle, the deck answered a landmark query with one
// entry — HEADER.topbar — for an application that has a toolbar, a canvas and
// three panels. Everything else was a <div>. A screen-reader user could not
// jump to the canvas, could not jump to a panel, and could not tell one panel
// from another once they got there; the only route between them was Tab,
// through roughly a hundred and sixty-six stops.
//
// The heading outline was the same story one level down. There was no <h1> at
// all, so the document's first heading was the usage panel's <h3>Usage</h3> and
// every level under it was a skip. The only <h2> in the app was the detail
// panel's hero title, which appears when an agent is selected and not before.
//
// And the third finding, which is the one worth stating precisely because it
// looks like a non-bug in the source: `aria-label` on an element whose role
// resolves to `generic` — a <div> or a <span> with no role attribute — is
// DROPPED. It is not weakened, not a fallback; the name is discarded and the
// element stays anonymous. `.usage-panel` and `.accounts-panel` had carried one
// since they were written and neither had ever produced a name. #373 saw the
// shape and correctly called it a naming defect rather than a state one, which
// is how it arrived here.
//
// The issue counted two. A sweep of every aria-label in the bundle — the last
// test in the first block below, which is the part of this file that will
// still be doing work in a year — found five: the two panel roots and the
// three copies of the cost bar.
//
// Plain node, no DOM, so this reads the components as text the way
// manage-block.test.ts and toggle-state.test.ts do. Comments are stripped
// before any "appears nowhere" assertion, because this repo's comments quote
// the markup they replaced and a search for a retired shape would otherwise
// find the sentence explaining why it is retired.
import { en } from "../i18n/en";
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { quotaRefreshLabel } from "../usage-panel-rules";
import { versionNoticeLabel } from "../version-chip";
import { openTags, withoutComments } from "./tsx-scan";
import { usageSurface } from "./usage-surface";
import { usageHistorySurface } from "./usage-history-surface";
import { defaultReadingSheetText as sheetText } from "./sheet-source";

const web = fileURLToPath(new URL("..", import.meta.url));
const css = sheetText();

/** Every .tsx that ends up in the bundle. The suite's own files are not markup. */
function components(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : components(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

const FILES = components(web);

/** A path from the walk, relative to src/web and with forward slashes. join()
 *  spells `components/Detail.tsx` with a backslash on Windows, so every name
 *  this file compares a path against goes through here first. */
const rel = (path: string) => path.slice(web.length).replace(/\\/g, "/");

/**
 * One .tsx, raw, by its name or by its path under src/web
 * (`"App.tsx"`, `"components/Detail.tsx"`).
 *
 * It matches whole path segments, and it throws on a miss: a `find` that comes
 * back empty used to reach readFileSync as `undefined`, which is how the Windows
 * leg reported the missing backslash — as a TypeError about the path argument,
 * with nothing to say which file was being looked for.
 */
function source(name: string): string {
  const hit = FILES.find(p => rel(p) === name || rel(p).endsWith(`/${name}`));
  if (!hit) throw new Error(`no .tsx at ${name} under src/web`);
  return readFileSync(hit, "utf8");
}

/** The same text with its comments gone — the only form an "appears nowhere"
 *  assertion may read. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n").filter(line => !/^\s*\/\//.test(line)).join("\n");
}

const app = source("App.tsx");
/** The canvas's <main>, out of App.tsx's markup. */
const canvasMain = source("components/CanvasMain.tsx");
/** The detail panel, which moved out of App.tsx into its own component. */
const detail = source("components/Detail.tsx");
/** The version chip beside the wordmark, out of App.tsx's topbar. */
const versionChip = source("components/VersionChip.tsx");
/** The topbar's readout group, the wordmark among it, out of App.tsx's topbar. */
const readouts = source("components/TopbarReadouts.tsx");
const usage = source("UsagePanel.tsx");
/** The usage panel and every file lifted out of it, for negatives and counts. */
const usageAll = usageSurface();
const accounts = source("AccountsPanel.tsx");
/** The accounts panel's header, lifted out of it: the title and the + live here. */
const accountsHeader = source("AccountsHeader.tsx");
const sessions = source("SessionList.tsx");
const history = source("UsageHistoryModal.tsx");
/** The history modal and every file lifted out of it, for negatives. */
const historyAll = usageHistorySurface();
const summary = source("SessionSummary.tsx");
// The stacked cost bar, which was written out in three of the files above until
// #374 gave it a file of its own.
const costBar = source("CostBar.tsx");

/** Every file in the bundle, as [name, comment-stripped text]. The name goes
 *  through `rel` because two of the assertions below name a file inside
 *  components/. */
const BUNDLE: Array<[string, string]> = FILES.map(p =>
  [rel(p), code(readFileSync(p, "utf8"))]);

/**
 * Every file in the bundle again, comment-free the way `./tsx-scan` means it —
 * the form the two tag sweeps below read.
 *
 * `code` above drops a whole line that begins with `//` and every `/* *\/`
 * block, which is enough for the "appears nowhere" assertions it was written
 * for. It is not enough for a scanner: a comment written after code on the same
 * line survives it, and #513 is the whole story of what a stray apostrophe in
 * one of those does to a tag scan. `withoutComments` is quote-aware and takes
 * both kinds, and it is what `openTags` runs on internally — so passing it in
 * first also makes each tag's `end` an index into a string this file holds.
 */
const BARE: Array<[string, string]> = FILES.map(p =>
  [rel(p), withoutComments(readFileSync(p, "utf8"))]);

// ── how the two tag sweeps read markup (#655) ───────────────────────────────
//
// They used to share an anchored regex — `<(tag)((?:[^<>]|\{[^{}]*\})*?)\/?>` —
// and the `[^<>]` in it is the defect: it refuses a `>` anywhere in an
// attribute, so the FIRST `>` inside a brace ends the tag. `\{[^{}]*\}` covers
// one flat braced value, which is why `{cond ? "a" : "b"}` worked and gave the
// pattern its reputation, but an arrow function nests — `onClick={() => f({…})}`
// — and that alternative cannot match a brace pair with a brace pair inside it.
// The scan falls back to `[^<>]`, meets the `>` of the `=>`, and stops there.
//
// Measured on the bundle: of 68 `<button` openings the paired form of that
// pattern matched 43, and 79 tags of all kinds came back with their attributes
// cut short at an arrow. Both are silent — a sweep over the survivors reports
// green, and a truncated attribute list simply does not contain the attribute
// being looked for.
//
// So both sweeps take their tags from `openTags` now, rather than from a third
// tokenizer written here: it counts braces, tracks quotes, and says when a scan
// ran off the end instead of handing back something that looks like a short
// tag. That is the same scanner control-edges.test.ts and
// control-appearance.test.ts read the app's controls with.

/** The HTML elements whose implicit role is `generic`, which is the role that
 *  cannot be named. Not a complete list of such elements — a complete list is
 *  not the point — but every one of them this deck actually renders. */
const GENERIC = [
  "div", "span", "p", "b", "i", "strong", "em", "small", "code", "pre",
  "li", "ul", "ol", "table", "tr", "td", "th", "tbody", "thead",
];

// ── the regions ─────────────────────────────────────────────────────────────

describe("the deck's five regions are five landmarks (#381)", () => {
  it("puts the canvas in the one <main> a document is allowed", () => {
    // <main> is components/CanvasMain.tsx's, which App.tsx mounts.
    expect(code(app)).toMatch(/<CanvasMain\b/);
    expect(code(canvasMain)).toMatch(/<main\n\s+id="canvas"\n\s+tabIndex=\{-1\}\n\s+className=\{`canvas-wrap/);
    const mains = BUNDLE.flatMap(([name, src]) =>
      [...src.matchAll(/<main[\s>]/g)].map(() => name));
    expect(mains).toEqual(["components/CanvasMain.tsx"]);
    // The shape it replaced, gone rather than merely outnumbered.
    expect(code(app) + "\n" + code(canvasMain)).not.toMatch(/<div\s*\n?\s*className=\{`canvas-wrap/);
  });

  it("keeps the topbar the banner it already was", () => {
    // A <header> that is not inside an article or a section IS the banner
    // landmark, with no role attribute needed. This one is a direct child of
    // .app, which is a plain grid <div>, so it always has been.
    expect(code(app)).toMatch(/<header className="topbar">/);
  });

  it("makes every panel an <aside>, and every <aside> carry its own name", () => {
    // complementary is what all four of these are: content beside the canvas
    // that can be closed without changing what the canvas shows. The name is
    // what makes the rotor's four entries tellable apart — "complementary,
    // complementary, complementary" is a list nobody can navigate.
    const named: Array<[string, string, string]> = [
      ["UsagePanel.tsx", "usage-panel", '\\{t\\("usage\\.title"\\)\\}'],
      ["AccountsPanel.tsx", "accounts-panel", '\\{t\\("accounts\\.panel\\.label"\\)\\}'],
      ["SessionList.tsx", "session-list", '\\{t\\("board\\.list\\.title"\\)\\}'],
    ];
    for (const [file, cls, label] of named) {
      // The class may carry a state alongside its name — the accounts panel
      // wears `leaving` while it animates out — so the className is allowed to
      // be a template built on the class. What is NOT allowed to move is the
      // rest of it: the tag, the id and the label are what the rotor reads.
      const className = `(?:"${cls}"|\\{\`${cls}\\$\\{[^\`]*\\}\`\\})`;
      // What follows the label is not the rotor's: the accounts panel listens
      // for focus on the whole column (#1497), and handlers render nothing;
      // Usage spreads the place its header moves it to (panel-place.ts), a
      // ref, a data attribute and a style; the rail keeps a ref to ask whether
      // focus is inside it, which renders nothing either. The accounts panel also says which
      // side of the Claude/Codex switch it is (hidden, data-side): the hidden
      // side stays mounted but leaves the tree.
      // CHANGED ON PURPOSE (the phone layout): it also marks a side the switch
      // showed again (data-switched), so a phone's sheet does not rise again
      // for it; a data attribute, nothing the rotor reads.
      expect(code(source(file)), file)
        .toMatch(new RegExp(`<aside className=${className} id="${cls}" aria-label=${label}(?:\\s+on[A-Z]\\w*=\\{[\\w.]+\\}|\\s+ref=\\{\\w+\\}|\\s+\\{\\.\\.\\.place\\.panel\\}|\\s+hidden=\\{side === "hidden"\\}|\\s+data-side=\\{side\\}|\\s+data-switched=\\{wasHidden\\.current && side !== "hidden" \\? "" : undefined\\})*>`));
    }
    // The detail panel was already an <aside> and was the unnamed one. Its
    // frame is components/DetailAside.tsx, which App.tsx mounts.
    expect(code(app)).toMatch(/<DetailAside\b/);
    // CHANGED ON PURPOSE (the phone layout): on a phone the Inspector sheet is
    // held for its slide down the bottom edge and wears `leaving` while it goes
    // (like the other three sheets); the landmark and its name are the same.
    // CHANGED ON PURPOSE (V4's motion spec): the sheet's entry and exit state rides on the same aside (a ref and data-sheet); the name is unchanged.
    // CHANGED ON PURPOSE (V4's Figma): the aside carries the id the Inspector's door on the right stripe controls.
    expect(code(source("components/DetailAside.tsx"))).toMatch(/<aside ref=\{asideRef\} id=\{INSPECTOR_REGION_ID\} className=\{leaving \? "detail leaving" : "detail"\} data-sheet=\{sheetState\} aria-label=\{t\("board\.detailPanel\.title"\)\}>/);
  });

  it("has no <div> left wearing one of those class names", () => {
    // The exact two shapes the issue measured, which is the assertion that
    // fails if somebody re-opens one of these files and reaches for a <div>.
    expect(code(usageAll)).not.toMatch(/<div className="usage-panel"/);
    expect(code(accounts)).not.toMatch(/<div className="accounts-panel"/);
  });

  it("invents no landmark for a region the deck does not have", () => {
    // The failure mode on the other side of this issue: a rotor padded out
    // with regions nobody would ever navigate to is no more usable than an
    // empty one. There is no navigation on this deck — the session list moves
    // the camera, it does not move the user between documents — and the filter
    // box is a single input the rotor already lists by its own aria-label.
    for (const [name, src] of BUNDLE) {
      expect(src, name).not.toMatch(/<nav[\s>]/);
      expect(src, name).not.toMatch(/role="(navigation|search|banner|main|complementary|contentinfo)"/);
    }
  });

  it("leaves no aria-label on an element whose role is generic", () => {
    // The sweep, and the general form of the issue's third finding. A name on
    // a roleless <div> or <span> is not a weak name, it is no name: the
    // accessibility tree drops it. Five of these shipped — the two panel roots
    // and the three copies of the cost bar — and every one of them read, in
    // source, exactly like a labelled element.
    const offenders: string[] = [];
    const runaways: string[] = [];
    let seen = 0;
    for (const [name, src] of BARE) {
      for (const tag of openTags(src, GENERIC)) {
        seen++;
        // A tag whose attributes the scan never finished is not a tag this
        // sweep may report on either way — see #513. Named rather than skipped.
        if (tag.ranAway) { runaways.push(`${name}:${tag.line} <${tag.name}`); continue; }
        if (!/\baria-label(?:ledby)?=/.test(tag.attrs)) continue;
        if (/\brole=/.test(tag.attrs)) continue;
        offenders.push(`${name}:${tag.line} <${tag.name} ${tag.attrs.trim().split(/\s+/)[0]}>`);
      }
    }
    expect(runaways, "a tag scan ran away — its attributes belong to something else").toEqual([]);
    expect(offenders).toEqual([]);
    // #655's floor for this sweep. The old regex reached the tag NAME of all
    // 592 of these and then cut 14 of their attribute lists short at the `>` of
    // an arrow function, so a name declared after a handler was invisible to
    // the filter above and the sweep passed by not looking. A count taken
    // straight out of the source is what says the scan is still reaching them.
    const openings = BARE.reduce((n, [, src]) =>
      n + [...src.matchAll(new RegExp(`<(?:${GENERIC.join("|")})\\b`, "g"))].length, 0);
    expect(seen, "the generic-tag scan is seeing fewer tags than the bundle opens").toBe(openings);
    expect(openings).toBeGreaterThan(400);
  });

  it("gave the cost bar the role that makes its label exist", () => {
    // It was three copies of one component in three files when #381 landed, so
    // the fix had to be made three times and this assertion had to name three
    // files. #374 removed the duplication: the bar is components/CostBar.tsx
    // now, both of its class spellings carry the role, and the three panels
    // import it. The assertion got stronger rather than narrower — it is no
    // longer possible for one surface to have the role and another not.
    expect(code(costBar)).toMatch(/className=\{large \? "cost-bar cost-bar-lg" : "cost-bar"\} role="img" aria-label=\{t\("insights\.cost\.breakdown"\)\}/);
    for (const [file, src] of [["components/Detail.tsx", detail], ["UsagePanel.tsx", usage], ["SessionSummary.tsx", summary]] as const) {
      expect(code(src), `${file} imports the bar`).toMatch(/import CostBar from "\.(\/components)?\/CostBar";/);
      expect(code(src), `${file} draws no bar of its own`).not.toMatch(/className="cost-bar/);
    }
    // Nor does any file lifted out of the usage panel.
    expect(code(usageAll), "the usage panel's files draw no bar of their own").not.toMatch(/className="cost-bar/);
    // App.tsx no longer imports the bar at all, and must not grow one of its own.
    expect(code(app), "App.tsx draws no bar of its own").not.toMatch(/className="cost-bar/);
  });
});

// ── the outline ─────────────────────────────────────────────────────────────

describe("the heading outline starts at level 1 and skips nothing (#381)", () => {
  it("has exactly one <h1>, and it is the wordmark already on the page", () => {
    // In the readout group, which App.tsx mounts at the head of the topbar.
    const h1s = BUNDLE.flatMap(([name, src]) => [...src.matchAll(/<h1[\s>]/g)].map(() => name));
    expect(h1s).toEqual(["components/TopbarReadouts.tsx"]);
    expect(code(readouts)).toMatch(/<h1 className="brand-name">\{PRODUCT\}<\/h1>/);
    // The desktop menu precedes the readout; the wordmark stays the sole h1.
    expect(code(app)).toMatch(/<header className="topbar">[\s{}]*(?:<DesktopTitlebar\s*\/>[\s{}]*)?<ReadoutGroup\b/);
  });

  it("did not hide it, because the name it carries is already visible", () => {
    // A .vis-hidden <h1> was the other option and would have made a screen
    // reader say "ccdeck" twice — once as the heading, once as the wordmark two
    // pixels to its right. The class exists (#373) and is deliberately not used
    // here; marking up the text that is already on screen is what 1.3.1 asks.
    // The heading is the readout group's now; the negatives read it and App.tsx.
    expect(code(readouts)).toMatch(/<h1[\s>]/);
    expect(code(app) + "\n" + code(readouts)).not.toMatch(/<h1 className="vis-hidden"/);
    expect(code(app) + "\n" + code(readouts)).not.toMatch(/<h1[^>]*aria-hidden/);
  });

  it("keeps the <h1> out of the version chip's accessible name", () => {
    // The chip is a sibling of the heading and not a child of it. Inside, its
    // whole sentence about npm would become part of the heading's name — the
    // rotor's entry for this page would be a paragraph.
    // The brand is in the readout group (components/TopbarReadouts.tsx) now.
    const brand = code(readouts).slice(code(readouts).indexOf('<div className="brand">'));
    expect(brand).toContain("<h1 ");
    // The chip is VersionChip now: drawn after the heading, and outside it.
    expect(brand.indexOf("<VersionChip")).toBeGreaterThan(-1);
    expect(brand.indexOf("<h1 ")).toBeLessThan(brand.indexOf("<VersionChip"));
    expect(brand).not.toMatch(/<h1[\s>][\s\S]*?<VersionChip[\s\S]*?<\/h1>/);
    expect(brand).not.toMatch(/<h1[\s>][\s\S]*?<button[\s\S]*?<\/h1>/);
    // Its branches open with the desktop app's ready update (#1187), then the
    // deck's own notice.
    const chip = code(versionChip);
    expect(chip.indexOf("{readyAppUpdate ?")).toBeGreaterThan(-1);
    expect(chip.indexOf("{readyAppUpdate ?")).toBeLessThan(chip.indexOf(") : notice ?"));
  });

  it("heads every persistent region with an <h2>", () => {
    expect(code(usage)).toMatch(/<h2 className="up-title">\{t\("usage\.title"\)\}<\/h2>/);
    // `Claude accounts`, and the same string as the landmark name below: this
    // side holds Claude logins only, on a deck that also draws Codex. With the
    // Claude/Codex switch in the header the <h2> stays for the outline and is
    // visually hidden (the switch is the title).
    expect(code(accountsHeader)).toMatch(/<h2 className=\{switcher \? "vis-hidden" : undefined\}>\{t\("accounts\.header\.title"\)\}<\/h2>/);
    // The list's heading also takes focus when Hide from list takes the last
    // row from under the keyboard, so it carries a ref and tabIndex -1.
    expect(code(sessions)).toMatch(/<h2 ref=\{heading\} tabIndex=\{-1\}>\{t\("board\.list\.title"\)\} \{historyReady && <span className="sl-count">/);
    // The detail panel has one state left. It used to draw a second one — a
    // "Detail" h2 over "Click an agent to see its tools" and a shortcut list —
    // and that whole empty state is gone: the panel is about an agent, and with
    // none selected it does not render at all. So the heading it must carry is
    // the agent's name, and there is no longer a second h2 to check.
    expect(code(detail)).toMatch(/<h2 className="hero-title"/);
    expect(code(detail)).not.toMatch(/<h2>Detail<\/h2>/);
    expect(code(app)).not.toMatch(/<h2>Detail<\/h2>/);
  });

  it("steps the usage panel's sections from h4 to h3, under that h2", () => {
    // Five in the source, four on screen: "By session" is written twice — once
    // with the rows, once with the line that says why there are none in the
    // hour after local midnight, when ccusage's UTC-dated sessions have not
    // caught up with a locally-dated total. Only one of the two ever renders.
    // One of the five holds a <button> now — the session list opens and shuts,
    // and the ARIA disclosure pattern puts the control inside the heading
    // rather than instead of it, precisely so this outline keeps all five.
    // Which is why the heading's WORDS can no longer be read straight off the
    // opening tag: a JSX attribute holds `onClick={() => …}`, and any pattern
    // that ends a tag at the first `>` ends it inside that arrow — #655's
    // defect, in a regex written before there was a tag here to trip on. Braces
    // come out first, innermost outwards, and only then do the tags, so the
    // text that remains is the text a reader sees.
    const stripBraces = (src: string) => {
      let out = src, prev;
      do { prev = out; out = out.replace(/\{[^{}]*\}/g, " "); } while (out !== prev);
      return out;
    };
    // CHANGED ON PURPOSE (V4's Figma): the two quota titles carry a `data-down`
    // hook for the quota-down state, so the opening tag may hold that one
    // attribute (brace-free inside, so no arrow can end the match early).
    const heads = [...code(usageAll).replace(/\{t\("([\w.]+)"\)\}/g, (_m, key: string) => (en as Record<string, string>)[key] ?? "").matchAll(/<h3 className="up-section-title"(?: data-down=\{[^{}]*\})?>([\s\S]*?)<\/h3>/g)]
      .map(m => stripBraces(m[1]).replace(/<[^>]*>/g, " ").match(/[A-Za-z][A-Za-z ]*/)?.[0].trim() ?? "");
    expect(heads).toHaveLength(5);
    expect(new Set(heads).size, `two sections share a heading: ${heads.join(", ")}`).toBe(4);
    expect(code(usageAll)).not.toMatch(/<h4/);
  });

  it("keeps <h4> to dialogs and panel sections with subsections", () => {
    // aria-modal="true" prunes everything outside the dialog from the tree, and
    // all of these dialogs name themselves with aria-label or aria-labelledby
    // rather than with a heading — so their internal levels are a separate
    // question from the page's outline, and re-levelling them is not this
    // issue's change. Pinned so the scope-out is a decision on the record
    // rather than something that was missed.
    //
    // LanSyncSection is the one file here that is NOT a dialog, and it is on
    // the list on purpose. It is an <h3> section of the accounts panel that
    // divides into two named parts — which accounts this deck offers, and which
    // decks are in the group — and both were <div>s, so the part of the panel
    // that most needs landmarks had none. h3 -> h4 skips nothing; the outline
    // assertions above are what enforce that, and they still run.
    const withH4 = BUNDLE.filter(([, src]) => /<h4[\s>]/.test(src)).map(([name]) => name).sort();
    expect(withH4).toEqual([
      // Weekly resets is an h3 within Account capacity; its day groups are h4.
      "components/AccountResetCalendar.tsx",
      "components/AddAccountDialog.tsx",
      "components/AddCodexAccountDialog.tsx",
      // Browser Watch's sections, lifted out of BrowserWatchModal.tsx and still
      // rendered inside its dialog: their <h4>s are the dialog's, and the
      // dialog's own file has none left.
      "components/BrowserWatchFeed.tsx",
      "components/BrowserWatchFindings.tsx",
      "components/BrowserWatchOverview.tsx",
      "components/BrowserWatchProfiles.tsx",
      // Add a Codex account's Paste a share tab, lifted out of that dialog's
      // file and only ever rendered inside it, as Claude's paste tab's <h4> is.
      "components/CodexImportPane.tsx",
      // A device is an <h3> in the Devices dialog, divided into its two ways
      // to it: Sessions through ccdeck there, and a Terminal over SSH.
      "components/DevicesDialog.tsx",
      "components/RemoteControl.tsx",
      "components/SessionSummary.tsx",
      "components/ShareAccountsDialog.tsx",
      // Skill activity's details, the same shape as Tool activity's below: an
      // <h3> naming the skill, divided into its projects and latest uses (#2181).
      "components/SkillInspector.tsx",
      "components/TelemetryCapture.tsx",
      "components/TelemetryFile.tsx",
      // Tool activity's details: an <h3> naming the tool, divided into calls
      // per day and its calls. A dialog on phones, a side panel beside the
      // report's own <h3> sections elsewhere.
      "components/ToolAuditHistory.tsx",
      "components/ToolAuditInspector.tsx",
      "components/ToolModal.tsx",
      "components/TrafficRadar.tsx",
    ]);
  });
});

describe("promoting the headings changed no pixels (#381)", () => {
  /** The last declaration of `prop` in the rule for `selector`. */
  function decl(selector: string, prop: string): string | null {
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(m => m[1].split(",").some(s => s.replace(/\s+/g, " ").trim() === selector));
    if (!rules.length) return null;
    const body = rules.map(m => m[2]).join(";");
    const all = [...body.matchAll(new RegExp(`(?:^|[;{])\\s*${prop}\\s*:([^;]*)`, "g"))];
    return all.length ? all[all.length - 1][1].replace(/\s+/g, " ").trim() : null;
  }

  it("keeps every panel caption off the UA sheet's default", () => {
    // An <h2> arrives from the UA sheet at 1.5em where an <h3> arrives at
    // 1.17em, so a caption with no font-size of its own would have grown by a
    // third. That is what this issue was guarding and it still holds; what
    // changed is that all three now say the same thing rather than 13px, 12px
    // and the 1.17em below. #380 reconciled them — see panel-rhythm.test.ts,
    // which is where the "all three agree" assertion lives now.
    expect(decl(".up-header h2", "font-size")).toBe("13px");
    expect(decl(".ap-header h2", "font-size")).toBe("13px");
    expect(decl(".up-header h3", "font-size")).toBeNull();
    expect(decl(".ap-header h3", "font-size")).toBeNull();
  });

  it("no longer leaves the one that did depend on it at the UA sheet's number", () => {
    // This was pinned at 1.17em — the UA sheet's h3 written down — precisely so
    // that #381 changed no pixels, with a comment saying reconciling the three
    // captions was #380's change. It is that value now: a declared 13px, not a
    // multiple of whatever <body> happens to be set at.
    expect(decl(".session-list .sl-header h2", "font-size")).toBe("13px");
    expect(decl(".session-list .sl-header h2", "font-size")).not.toMatch(/em$/);
    expect(decl(".session-list .sl-header h3", "margin")).toBeNull();
  });

  it("styles the detail panel's h2 without catching the agent's name in it", () => {
    // `.detail-hero .hero-title` is an <h2> too, and it is a title rather than
    // a caption. A bare `.detail h2` would set it in 11px uppercase grey.
    //
    // The hero title was pinned at 17px here; #379 moved it to 18px, joining
    // `.empty-hero h2` rather than sitting one pixel under it. What this test is
    // guarding is unchanged and is the reason the number is still asserted at
    // all: the two selectors must not converge. The child combinator on
    // `.detail > h2` is what keeps the caption rule off the agent's name, and it
    // would still be doing that if the title were any size — so the assertion
    // below is that the title is a title, several steps clear of the 11px
    // caption, not that it is one particular number.
    // CHANGED ON PURPOSE (V4's Figma): the caption is 12px 600 in sentence case and the
    // agent's name 14px 600 (was 11px uppercase and 18px); the relation is the same, the
    // child combinator keeps the caption rule off the name, and the name is the larger.
    expect(decl(".detail > h2", "font-size")).toBe("12px");
    expect(decl(".detail > h2", "text-transform")).toBe("none");
    // CHANGED ON PURPOSE (owner 2026-11-10 critique: type scale 11/12/13/16/22, radii 4/8/pill): the Inspector's title is a title, at 16.
    expect(decl(".detail-hero .hero-title", "font-size")).toBe("16px");
    expect(css.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/(^|[,\s])\.detail h2\b/);
  });

  it("holds the wordmark at the scale's 13px against the UA sheet's 2em", () => {
    // 14px, then 16px under the brand kit, and 14px again under V4, whose
    // card title is 14/20 Semibold beside the 16px mark (topbar-mark.test.ts
    // holds the relation); what this case is for is unchanged — the heading
    // inherits the bar's size and never the UA sheet's 2em.
    expect(decl(".topbar .brand h1", "font")).toBe("inherit");
    expect(decl(".topbar .brand h1", "margin")).toBe("0");
    // CHANGED ON PURPOSE (owner 2026-11-10 critique: type scale 11/12/13/16/22, radii 4/8/pill): the scale has no 14; the wordmark is a name, at 13.
    expect(decl(".topbar .brand", "font-size")).toBe("13px");
  });
});

// ── the skip link ───────────────────────────────────────────────────────────

describe("the route past a hundred and sixty-six tab stops (#381)", () => {
  function decl(selector: string, prop: string): string | null {
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(m => m[1].split(",").some(s => s.replace(/\s+/g, " ").trim() === selector));
    if (!rules.length) return null;
    const body = rules.map(m => m[2]).join(";");
    const all = [...body.matchAll(new RegExp(`(?:^|[;{])\\s*${prop}\\s*:([^;]*)`, "g"))];
    return all.length ? all[all.length - 1][1].replace(/\s+/g, " ").trim() : null;
  }

  it("is the first thing in the document and points at the canvas", () => {
    const bare = code(app);
    const start = bare.indexOf('<div className="app">');
    const link = bare.indexOf('<a className="skip-link" href="#canvas">', start);
    const topbar = bare.indexOf('<header className="topbar">', start);
    expect(link).toBeGreaterThan(start);
    expect(link).toBeLessThan(topbar);
    // Workspace (V4): the canvas is mounted but out of sight there, so the link
    // reads "Skip to the pane" and moves the focus to the pane (workspace-pane.ts).
    // The Board's link above is the link it was, verbatim; this is the other form,
    // also ahead of the topbar and chosen only by the view.
    const pane = bare.indexOf('<a className="skip-link" href={`#${WORKSPACE_PANE_ID}`}', start);
    expect(pane).toBeGreaterThan(start);
    expect(pane).toBeLessThan(topbar);
    // CHANGED ON PURPOSE (the UI in every language): the link reads its key.
    expect(bare.slice(pane, topbar)).toContain('>{t(SKIP_TO_PANE_MSG)}</a>');
    expect(bare.slice(Math.max(0, pane - 40), pane)).toMatch(/\{inWorkspace\s*\?/);
    // The href and the id are the same word, and the element that carries the
    // id is the element the link means to reach: CanvasMain's <main>, which
    // App.tsx mounts after the topbar.
    expect(bare.indexOf("<CanvasMain", start)).toBeGreaterThan(topbar);
    expect(code(canvasMain)).toMatch(/<main\n\s+id="canvas"/);
  });

  it("gives that target a negative tabIndex, because a fragment must be focusable to be focused", () => {
    // Without it the browser scrolls to the element and leaves focus where it
    // was, which for a skip link is the whole failure.
    expect(code(canvasMain)).toMatch(/<main\n\s+id="canvas"\n\s+tabIndex=\{-1\}/);
  });

  it("is out of flow, or it would take the topbar's grid cell", () => {
    // .app auto-places its children. An in-flow first child claims row 1
    // column 1 and pushes the 52px bar into row 2.
    expect(decl(".skip-link", "position")).toBe("fixed");
    expect(decl(".app", "display")).toBe("grid");
  });

  it("hides without leaving the tab order, and comes back on focus", () => {
    // display:none and visibility:hidden both remove an element from the tab
    // order and the accessibility tree — a skip link nothing can focus is the
    // one thing it must never be. And it is not .vis-hidden either: that class
    // is a 1px clipped box, and this has to become readable.
    expect(decl(".skip-link", "display")).toBeNull();
    expect(decl(".skip-link", "visibility")).toBeNull();
    expect(decl(".skip-link", "transform")).toMatch(/translateY/);
    expect(decl(".skip-link:focus", "transform")).toBe("none");
    expect(code(app)).not.toMatch(/className="skip-link vis-hidden"/);
  });

  it("shows the reader where they landed", () => {
    // A programmatic focus target with no ring is a jump to nowhere. V4's
    // Figma: the one ring is inside the box (1.5px, negative offset), so
    // .canvas-wrap, which runs to the window edge, needs no offset of its own.
    expect(decl(":focus-visible", "outline")).toMatch(/var\(--focus-w\) solid var\(--accent\)/);
    expect(decl(":focus-visible", "outline-offset")).toBe("calc(-1 * var(--focus-w))");
    expect(decl(".canvas-wrap:focus-visible", "outline-offset")).toBeNull();
  });
});

// ── the names that were only ever tooltips ──────────────────────────────────

describe("no control is named by its title attribute alone (#381)", () => {
  /** Every string a button body can render, or null when the body is not
   *  purely text — an <svg> child is a different question and `aria-hidden`
   *  answers it. */
  function rendered(body: string): string[] | null {
    if (!body.includes("{")) return [body.trim()];
    const literals = [...body.matchAll(/"([^"]*)"/g)].map(m => m[1].trim());
    const syntax = body.replace(/"[^"]*"/g, "").replace(/[?:{}\s]/g, "");
    // Anything left is an identifier being rendered, whose length nothing here
    // can know.
    if (/[A-Za-z0-9_]/.test(syntax)) return null;
    return literals;
  }

  /**
   * Every `<button>` in a file, with the text between its tags.
   *
   * The body is the run from the tag's own `>` up to the next `<`. When that
   * next `<` is not `</button>` the button has element children — an `<svg>`,
   * a `<span>` — and `rendered` is not the question to ask of it, so the body
   * comes back null and the caller skips it. That is the same line the paired
   * regex drew with `([^<>]*)`, drawn where the tokenizer can see it.
   */
  function buttons(src: string): Array<{ attrs: string; body: string | null; line: number }> {
    return openTags(src, ["button"]).map(tag => {
      if (tag.ranAway) return { attrs: "", body: null, line: tag.line };
      // `<button … />` has no body at all, and the text after it belongs to
      // whatever comes next.
      if (/\/\s*$/.test(tag.attrs)) return { attrs: tag.attrs, body: null, line: tag.line };
      const after = src.slice(tag.end + 1);
      const next = after.indexOf("<");
      const body = next < 0 ? null : after.slice(0, next);
      return {
        attrs: tag.attrs,
        body: after.slice(next).startsWith("</button>") ? body : null,
        line: tag.line,
      };
    });
  }

  it("leaves no glyph-only button whose only name is a tooltip", () => {
    // `title` is a valid last-resort name source, so 4.1.2 was technically
    // met — and a touch user never sees a tooltip, and a screen reader can be
    // configured never to read one. Two of the app's sixty-odd icon buttons
    // were in this state: the usage panel's ↻ and the accounts panel's +.
    //
    // "Sixty-odd" is what the comment claimed and 43 is what the regex under it
    // reached (#655). The 25 it missed were every button whose attribute list
    // holds a `>` inside nested braces — `onClick={() => f({…})}`, the ordinary
    // spelling — because the pattern's `[^<>]` ended the tag at the arrow.
    //
    // Read with the tokenizer all 68 are examined and all 68 pass, so what the
    // hole was hiding was the absence of a check and not a defect behind it:
    // the short-bodied buttons among the 25 are named already — the accounts
    // row's `⋯` and the version chip by an `aria-label`, the history modal's
    // `{p}d` range chips and the dialog's `{t.label}` tabs by the text they
    // render, which is a name.
    const offenders: string[] = [];
    for (const [name, src] of BARE) {
      for (const { attrs, body, line } of buttons(src)) {
        if (body === null) continue;
        const texts = rendered(body);
        if (texts === null || texts.length === 0) continue;
        if (texts.some(t => t.length > 2)) continue;
        if (/\baria-label(?:ledby)?=/.test(attrs)) continue;
        offenders.push(`${name}:${line} ${body.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("reaches every button the bundle opens, which is what it used to claim (#655)", () => {
    // The floor, taken from the bundle rather than written down. `<button` is
    // a string the source cannot hide: count it, and the sweep above has to
    // have examined that many. A pattern that goes back to ending a tag at the
    // first `>` fails here with both numbers instead of quietly sweeping the
    // survivors.
    //
    // First, the assumption the bodies rest on. Each tag's `end` indexes the
    // string `openTags` scanned, which is `withoutComments(source)` — so `BARE`
    // has to be a fixed point of that function, or every body is sliced from
    // the wrong offset and the count below would not notice.
    for (const [name, src] of BARE) expect(withoutComments(src), name).toBe(src);
    const openings = BARE.reduce((n, [, src]) => n + [...src.matchAll(/<button\b/g)].length, 0);
    const scanned = BARE.flatMap(([, src]) => buttons(src));
    expect(scanned.length, `the bundle opens ${openings} buttons; the scan reached ${scanned.length}`)
      .toBe(openings);
    // And not vacuously: this deck really does have sixty-odd of them.
    expect(openings).toBeGreaterThan(60);
    // Of those, the ones with a plain text body are the sweep's actual input —
    // floored too, because a `buttons()` that started returning null for
    // everything would satisfy the count above and examine nothing.
    expect(scanned.filter(b => b.body !== null).length).toBeGreaterThan(40);
    // The shape the old pattern could not read, asserted directly rather than
    // only through the totals. Both of these end at the wrong `>` under
    // `[^<>]`, and both are real spellings from the bundle.
    const fixture = [
      '<button onClick={() => setOpen({ id: 1 })} aria-label="Open">×</button>',
      '<button title="x" onClick={e => f(e as React.MouseEvent<HTMLButtonElement>)}>ok</button>',
    ].join("\n");
    expect(buttons(fixture).map(b => b.body)).toEqual(["×", "ok"]);
    expect(buttons(fixture)[0].attrs).toContain('aria-label="Open"');
  });

  it("names the ↻ with the same sentence its tooltip shows", () => {
    // One string for both, which keeps 2.5.3 satisfied by construction: the
    // words a voice-control user says are the words on screen. It is per
    // provider, so it never promises a section the panel is not rendering.
    expect(code(usage)).toMatch(/aria-label=\{refreshLabel\}\n\s+title=\{refreshLabel\}/);
    // The sentence is usage-panel-rules.ts's since it left the render, so it is
    // asked for rather than matched, and the panel is checked to use it.
    expect(code(usage)).toContain("const refreshLabel = quotaRefreshLabel({ ...providers, claude: sections.claude, codex: sections.codex }, t);");
    expect(quotaRefreshLabel({ kind: "reported", claude: true, codex: true })).toBe("Refresh Claude + Codex quota and usage");
  });

  it("names the + and keeps its longer tooltip as the hint", () => {
    expect(code(accountsHeader)).toMatch(/aria-label=\{t\("accounts\.header\.add"\)\}/);
    expect(code(accountsHeader)).toMatch(/title=\{t\("accounts\.header\.addTip"\)\}/);
  });
});

// ── the chip that had news and said less than the one that did not ──────────

describe("the version chip's drift branch says what drifted (#381)", () => {
  it("named itself with its own text, which was the healthy chip's text", () => {
    // The regression this guards: the notice branch renders `v{notice.from}`
    // and an aria-hidden dot, so with no aria-label its accessible name was
    // the version string — byte for byte what the healthy chip announces. The
    // branch carrying the news was the quieter of the two.
    expect(code(versionChip)).toMatch(/aria-label=\{versionNoticeLabel\(\{ \.\.\.notice, open: noticeOpen \}\)\}/);
  });

  it("says which way the drift goes, in both kinds", () => {
    // CHANGED ON PURPOSE: the name starts with the chip's words, and a
    // release on npm says what its notice says ("is out") rather than "is ready".
    expect(versionNoticeLabel({ kind: "upgrade", from: "1.35.2", to: "1.36.0", open: false }))
      .toBe("1.36.0 is out. Running v1.35.2; v1.36.0 is available on npm — show what's new and the notice");
    expect(versionNoticeLabel({ kind: "restart", from: "1.35.2", to: "1.36.0", open: false }))
      .toBe("1.36.0 is ready. Running v1.35.2; v1.36.0 is installed and waiting for a restart — show what's new and the notice");
  });

  it("describes the next click rather than the current state", () => {
    // #715 turned this from a toggle into a reveal, and the lesson survives the
    // change: the name is still what the next press DOES. What moved is that
    // the notice is promised only while it is not already there — promising to
    // show something the reader can see is how a name stops being trusted — and
    // the release notes, which the press opens either way, are named in both.
    const open = versionNoticeLabel({ kind: "upgrade", from: "1.0.0", to: "1.1.0", open: true });
    expect(open).toMatch(/show what's new$/);
    expect(open).not.toMatch(/and the notice/);
    // Never "hide": this chip cannot put the banner away any more, and a name
    // offering that would be describing the × further down the page.
    expect(open).not.toMatch(/hide/);
  });

  it("is a way into the release notes in the state that lasts longest (#715)", () => {
    // The amber chip is drawn for as long as the deck is behind, which can be
    // weeks. #712's dialog is safe to dismiss only because it is reachable
    // again, so this branch has to offer it too or that reachability lapses for
    // exactly as long as the drift does.
    for (const open of [true, false]) {
      expect(versionNoticeLabel({ kind: "restart", from: "1.35.2", to: "1.36.0", open }), String(open))
        .toContain("show what's new");
    }
  });

  it("carries the visible text inside the accessible name (2.5.3)", () => {
    // The chip reads `1.36.0 is out` on screen (V4); a name that did not
    // contain that string would leave a voice-control user with nothing to say.
    // The running version stays in the name, after it.
    for (const open of [true, false]) {
      const name = versionNoticeLabel({ kind: "upgrade", from: "1.35.2", to: "1.36.0", open });
      expect(name).toContain("1.36.0 is out");
      expect(name).toContain("v1.35.2");
    }
  });
});

// ── the chart that hid its own buttons ──────────────────────────────────────

describe("the usage-history chart stopped hiding the days inside it (#381)", () => {
  it("is a group, not an image", () => {
    // role="img" makes the whole subtree presentational — and does nothing at
    // all to the tab order, so what it produced was up to ninety focusable
    // buttons that announced nothing when they took focus. Same shape as the
    // tool-bubble finding in #367: reachable and silent.
    // The `ref` in front of the class list is #539's — the chart is a scroller
    // now and something has to park it on today — so the match allows the
    // attributes before `className` while still pinning the role and the name.
    expect(code(history)).toMatch(/<div [^>]*className="uh-chart" role="group" aria-label=\{t\("insights\.usage\.daily"\)\}>/);
    expect(code(historyAll)).not.toMatch(/role="img"/);
  });

  it("names each day with the figure its tooltip already carried", () => {
    expect(code(history)).toMatch(/const dayLabel = `\$\{d\.period\}, \$\{reportedCost\(d\.totalCost,/);
    expect(code(history)).toMatch(/aria-label=\{dayLabel\}/);
    expect(code(history)).toMatch(/aria-pressed=\{isSel\}/);
  });

  it("stopped promising a tab widget's keyboard on the range strip", () => {
    // role="tab" means one tab stop for the set, arrows between the members,
    // and a tabpanel each. The strip has none of the three. A radiogroup —
    // which is what the issue proposed — carries exactly the same unmet
    // contract, so the swap is to group + aria-pressed, which is the shape the
    // canvas category chips already use.
    expect(code(history)).toMatch(/<div className="uh-range" role="group" aria-label=\{t\("insights\.usage\.range"\)\}>/);
    expect(code(historyAll)).not.toMatch(/role="tab(list)?"/);
    expect(code(historyAll)).not.toMatch(/aria-selected/);
  });

  it("hands the one real tab set over to the test that can hold it (#581)", () => {
    // This used to assert role="tablist" was present here and nowhere else,
    // under a comment scoping the missing arrow keys, aria-controls and
    // tabpanels out of a landmarks issue — "pinned so the scope-out stays a
    // decision." It asked WHERE the role was and never whether it was
    // honoured, so a green assertion sat on top of the defect until #581 went
    // and looked. The scope-out has been taken back out: the dialog now
    // implements the widget, and tablist-contract.test.ts holds the whole
    // contract for any file that carries the role, so nothing here needs to
    // name a file or pin the role's presence again.
    //
    // What stays is the landmarks question, which is the one this file is
    // about: a tab in this deck belongs inside a tablist and nowhere else,
    // because a stray role="tab" is an orphan in the accessibility tree
    // whatever its keyboard does.
    const strips = BUNDLE.filter(([, src]) => /\brole="tab"/.test(src));
    // The floor, and it sits outside the loop on purpose (#627). This was a
    // `continue` inside the loop, which meant a client with no role="tab" left
    // ran the assertion zero times and reported green — so half-removing the
    // role from the one file that has it silenced this case along with the five
    // in tablist-contract.test.ts, which had the identical hole. That file now
    // also holds the inverse, that nothing carries a tablist or a tabpanel with
    // no tab inside it, which is the shape a half-removal actually leaves.
    expect(strips.length, 'no role="tab" anywhere — the assertion below would run zero times').toBeGreaterThan(0);
    for (const [name, src] of strips) {
      expect(`${name} ${src.includes('role="tablist"')}`).toMatch(/true$/);
    }
  });
});
