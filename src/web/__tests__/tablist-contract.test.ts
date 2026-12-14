// #581: the sign-in dialog announced a tab widget and implemented none of it.
//
// `<span className="aa-tabs" role="tablist">` held two `<button role="tab"
// aria-selected>` — Sign in, Paste a share — and that was the entire widget.
// A screen-reader user opening the accounts panel and pressing + heard "tab
// list, Sign in, tab, selected, 1 of 2", pressed Left or Right because that is
// the one gesture the role exists to advertise, and nothing happened: the only
// onKeyDown anywhere in the file were the two Enter handlers on the code field
// and the share field. There was no aria-controls on either tab and no
// role="tabpanel" anywhere, so each tab announced as controlling nothing and
// there was no way to get from the selected tab to the region it had selected.
// And neither button carried a tabIndex, so both were ordinary tab stops and
// Tab walked into the strip and then through it, which is precisely the thing
// a tablist is defined not to do. A sighted keyboard user was fine only by
// accident, because both members were still real <button>s: the role was doing
// nothing at all except mis-describing them.
//
// The deck had already answered this question once, on the other side of the
// app, and answered it the other way. UsageHistoryModal's range strip (#381)
// wrote the contract out in full — one tab stop for the set, arrows between the
// members, a tabpanel each — found it kept none of the three, and deleted the
// role in favour of role="group" + aria-pressed. That was right there and is
// wrong here, and the difference is the third clause rather than the keyboard
// one: the range strip controls no panel at all, only the same chart redrawn
// over a different number of days, so no amount of arrow-key code could have
// made role="tab" true of it. These two swap two genuinely different journeys
// through one dialog — a conversation with Anthropic, and a one-shot paste from
// another deck — which is the thing a tab widget is the name for. A role that
// can never be honoured is a role to delete; a role that fits and is unpaid for
// is a bill. So this strip kept the role and paid it.
//
// Why the suite did not catch the original. It is not that nothing looked.
// landmark-outline.test.ts looked straight at it and asserted role="tablist"
// was present in this file and in no other, under a comment calling the absent
// arrow keys, aria-controls and tabpanels "a change to make deliberately and
// not as the tail of a landmarks issue. Pinned so the scope-out stays a
// decision." That assertion asked WHERE the role was and never whether it was
// honoured, which left a green test sitting on top of the defect for as long as
// nobody opened the issue. That test has been rewritten to hand the question
// here, and this file is shaped so the same thing cannot happen again: nothing
// below pins today's markup. The sweep says that ANY file in this client
// carrying role="tab" must carry the whole keyboard model beside it, so a
// second strip written next year fails the moment it announces more than it
// does — and a file that carries none of the three roles passes, because
// dropping the role is the other honest end and the suite must not forbid it.
//
// What it turned out the shape DID forbid was noticing (#627). Every case in
// the first describe is quantified over the collection the sweep returns, so
// the moment that collection was empty the whole contract reported green
// having run nothing, and the test written to prevent that was itself a loop
// over the same collection. Two lines outside the loop now hold it up: the
// collection is non-empty, and no file carries a tablist or a tabpanel without
// a tab in it. The second is the one that matters, because the edit that gets
// made is not the clean retirement the paragraph above protects — it is half
// of it, which leaves a tablist with nothing in it and used to be indistinct
// from having kept the contract by never making the promise.
//
// Plain node, no DOM — nothing in this suite renders React — so the markup half
// reads the components as text the way landmark-outline.test.ts and
// modal-focus-trap.test.ts do, and the behaviour half is a real unit test of a
// real function, because the arrow rule was written as one for exactly that
// reason (see tablist-keys.ts, and shortcuts.ts and canvas-keys.ts before it).
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tabStripManualMove, tabStripMove } from "../tablist-keys";

const web = fileURLToPath(new URL("..", import.meta.url));

/** Every .tsx that ends up in the bundle. The suite's own files are not markup. */
function components(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : components(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

/** The same text with its comments gone. This repo's comments quote the markup
 *  they replaced, so a sweep that read them would find the sentence explaining
 *  why a shape is retired and count it as the shape. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n").filter(line => !/^\s*\/\//.test(line)).join("\n");
}

/** Every opening tag in a component, whole, as written.
 *
 *  Brace-aware rather than a single regex, because a JSX attribute value is
 *  arbitrary JavaScript and this widget's attributes contain both `=>` and
 *  nested braces — `ref={el => { … }}` would end a naive tag match at the arrow
 *  and hand back half an element. Depth counts the braces; only a `>` outside
 *  them closes the tag. */
function openingTags(src: string): string[] {
  const tags: string[] = [];
  for (let i = 0; i < src.length; i++) {
    if (src[i] !== "<" || !/[a-zA-Z]/.test(src[i + 1] ?? "")) continue;
    let depth = 0;
    let end = -1;
    for (let j = i + 1; j < src.length; j++) {
      const c = src[j];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (depth === 0 && (c === ">" || c === "<")) { if (c === ">") end = j; break; }
    }
    if (end === -1) continue;
    tags.push(src.slice(i, end + 1));
    i = end;
  }
  return tags;
}

const FILES = components(web);
/** [name, comment-stripped text] for the whole client. The separator is
 *  normalised because the names below name files inside components/, and
 *  join() spells that with a backslash on Windows. */
const SOURCES: Array<[string, string]> = FILES.map(p =>
  [p.slice(web.length).replace(/\\/g, "/"), code(readFileSync(p, "utf8"))]);

// Radio composes its toolbar and controlled results panel across two modules.
// Verify their complete contract together, including the actual import.
const radio = SOURCES.find(([name]) => name === "components/RadioPanel.tsx")!;
const toolbar = SOURCES.find(([name]) => name === "components/RadioDiscoveryToolbar.tsx")!;
// A Workspace pane's strip is drawn in the header of the pane's one stage, and
// each of its tabs names that stage: the strip in PaneTabs.tsx, the stage, the
// panel, in TerminalStage.tsx. StageShell.tsx hands both their ids (paneTabId,
// panePanelId; pinned in workspace-split-wiring.test.ts).
const paneTabs = SOURCES.find(([name]) => name === "components/terminal/PaneTabs.tsx")!;
const paneStage = SOURCES.find(([name]) => name === "components/terminal/TerminalStage.tsx")!;
const BUNDLE: Array<[string, string]> = SOURCES
  .filter(([name]) => name !== toolbar[0])
  .map(([name, src]) => [name, name === radio[0] ? `${src}\n${toolbar[1]}` : name === paneTabs[0] ? `${src}\n${paneStage[1]}` : src]);

/** `role="tab"` and not `role="tablist"` or `role="tabpanel"` — the closing
 *  quote is what separates the three. */
const IS_TAB = /\brole="tab"/;
const IS_TABLIST = /\brole="tablist"/;
const IS_TABPANEL = /\brole="tabpanel"/;
/** The one panel whose role is chosen as it draws: a pane's stage is a tab's
 *  panel only once its pane holds two tabs, and a region otherwise. */
const IS_PANE_STAGE = /\brole=\{p\.tabbedBy \? "tabpanel" : "region"\}/;

/** Every file that announces a tab widget, and every tag in it that is a tab.
 *  Dropping the role everywhere is the other honest end — the range strip did
 *  exactly that — but an empty answer is not something this file can quietly
 *  accept, because every case below is quantified over it. See the floor in the
 *  first test. */
const STRIPS = BUNDLE
  .filter(([, src]) => IS_TAB.test(src))
  .map(([name, src]) => ({ name, src, tabs: openingTags(src).filter(t => IS_TAB.test(t)) }));

/** Files announcing half a widget: a tablist or a tabpanel with no role="tab"
 *  anywhere in them. Empty is the only correct answer this one can have. */
const HALF_WIDGETS = BUNDLE
  .filter(([, src]) => (IS_TABLIST.test(src) || IS_TABPANEL.test(src)) && !IS_TAB.test(src))
  .map(([name]) => name);

// ── the promise and the behaviour have to agree, wherever the role appears ──

describe("a role=\"tab\" in this client comes with the keyboard model it promises (#581)", () => {
  it("finds the tab strips by their role rather than by a file name", () => {
    // The guard on everything below: a sweep that silently matched nothing
    // would pass forever. That sentence was already here and the body under it
    // was a `for (… of STRIPS)`, so the guard was vacuous in precisely the case
    // it named (#627) — a floor has to sit OUTSIDE the quantification it is the
    // floor for, or it is one more assertion that runs zero times.
    expect(STRIPS.length, 'no role="tab" anywhere in this client — every case in this describe is quantified over STRIPS and would assert nothing').toBeGreaterThan(0);

    // The inverse, which is what makes a half-removal tell itself apart from a
    // clean one. Retiring the role everywhere is legal and this file should be
    // deleted the day that happens; what is never legal is keeping half — a
    // role="tablist" holding no tabs, or a role="tabpanel" whose aria-labelledby
    // points at an element that no longer announces itself. That is #581 back,
    // and it is a broken widget rather than an absent one. Before this line the
    // half-removal simply emptied STRIPS, and five cases here plus the delegate
    // in landmark-outline.test.ts went green having run nothing.
    expect(HALF_WIDGETS).toEqual([]);
    expect(radio[1]).toContain('from "./RadioDiscoveryToolbar"');

    // What the sweep found is still allowed to change — a strip added, a strip
    // dropped — without anything below needing to name a file.
    for (const { name, src, tabs } of STRIPS) {
      // The tag parser has to recover every announcement the search found, or
      // the sweep below would quietly skip a tab it could not read.
      expect([name, tabs.length]).toEqual([name, [...src.matchAll(/\brole="tab"/g)].length]);
    }
  });

  it("gives every tab a panel to control, and the panel a tab to be named by", () => {
    // The clause the sign-in dialog broke most quietly. Its two tabs carried no
    // aria-controls and the body they swapped was an unroled <section>, so each
    // tab announced as controlling nothing and a screen-reader user who heard
    // "selected" had no route to the thing that had been selected.
    for (const { name, src, tabs } of STRIPS) {
      for (const tab of tabs) expect(`${name} ${tab}`).toMatch(/aria-controls=/);
      const paneStrip = name === paneTabs[0];
      const isPanel = (t: string) => IS_TABPANEL.test(t) || (paneStrip && IS_PANE_STAGE.test(t));
      expect(`${name}: ${src}`).toMatch(paneStrip ? IS_PANE_STAGE : IS_TABPANEL);
      const panels = openingTags(src).filter(isPanel);
      const pairs = panels.map(panel => {
        expect(`${name} ${panel}`).toMatch(/aria-labelledby=/);
        return {
          id: /\bid=(\{[^}]*\}|"[^"]*")/.exec(panel)?.[1],
          labelledBy: /aria-labelledby=(\{[^}]*\}|"[^"]*")/.exec(panel)?.[1],
        };
      });
      for (const { id, labelledBy } of pairs) {
        expect(id, `${name}: tabpanel without a readable id`).toBeDefined();
        expect(labelledBy, `${name}: tabpanel without a readable aria-labelledby`).toBeDefined();
        const namesTab = tabs.some(tab => /\bid=(\{[^}]*\}|"[^"]*")/.exec(tab)?.[1] === labelledBy)
          // Add a Codex account draws Claude's strip, so it is named the same way.
          || (/(?:^|\/)Add(?:Codex)?AccountDialog\.tsx$/.test(name) && labelledBy === "{tabDomId(tab)}" && tabs.some(tab => /id=\{tabDomId\(tb\.id\)\}/.test(tab)))
          || (name.endsWith("SettingsModal.tsx") && /aria-labelledby=\{`settings-tab-\$\{section\}`\}/.test(src) && tabs.some(tab => /id=\{`settings-tab-\$\{choice\.id\}`\}/.test(tab)));
        const radioPair = name.endsWith("RadioPanel.tsx")
          && /aria-labelledby=\{`radio-tab-\$\{collection\}`\}/.test(src)
          && tabs.some(tab => /id=\{`radio-tab-\$\{tab.value\}`\}/.test(tab));
        // The pane's stage is named by the tab StageShell says it is (tabbedBy).
        const panePair = paneStrip && labelledBy === "{p.tabbedBy}" && tabs.some(tab => /\bid=\{x\.id\}/.test(tab));
        expect(namesTab || radioPair || panePair, `${name}: panel label must name a tab`).toBe(true);
      }
      for (const tab of tabs) {
        const controls = /aria-controls=(\{[^}]*\}|"[^"]*")/.exec(tab)?.[1];
        // Radar's two tabs were mapped from a list and excused here by a pattern
        // that still named the File panel after it went; they are written out
        // now, so they are held to the same literal pairing as every other tab.
        // A pane's tab points at its pane's stage (`panel`), which is the
        // stage's own id (panelId, or the Workspace pane's).
        const paneControls = paneStrip && controls === "{x.panel}"
          && pairs.some(pair => pair.id === "{away ? undefined : workspace && (p.split?.primary ?? true) ? WORKSPACE_PANE_ID : p.panelId}");
        expect(pairs.some(pair => pair.id === controls) || paneControls, `${name}: each tab must point to a real panel`).toBe(true);
      }
    }
  });

  it("makes the whole strip one tab stop instead of one stop per member", () => {
    // Neither button had a tabIndex, so Tab walked into the strip and then
    // through it. A roving tab stop is half of what the role means, and the
    // focus trap in modal-dismiss.ts already skips a negative tabIndex, so
    // saying it here is all it takes for Tab to go strip → panel and back.
    for (const { name, tabs } of STRIPS) {
      for (const tab of tabs) expect(`${name} ${tab}`).toMatch(/tabIndex=\{/);
    }
  });

  it("listens for the arrow keys the role told the user to press", () => {
    // The whole of the bug in one line: the role advertises Left and Right and
    // nothing in the file was listening. The listener goes on the tablist, not
    // on each tab, because the strip is the widget.
    for (const { name, src } of STRIPS) {
      const strip = openingTags(src).find(t => IS_TABLIST.test(t));
      // The miss, asserted first, separately, and with the message in the place
      // a message goes (#653). This line used to read
      //
      //   expect(strip ?? `${name}: tabs with no role="tablist" around them`)
      //     .toMatch(IS_TABLIST)
      //
      // and IS_TABLIST is /\brole="tablist"/ — the exact string the fallback
      // spells out. So on a hit it re-tested what `find` had just tested, and on
      // the miss the error text BECAME the subject and matched itself. There is
      // no input on which it can fail. Dropping role="tablist" off the strip was
      // then reported one line down as `'components/AddAccountDialog.tsx undef…'
      // to match /onKeyDown=/`, which blames the listener for the absence of the
      // element that was supposed to carry it.
      expect(strip, `${name}: a role="tab" with no role="tablist" tag around it`).toBeDefined();
      // And the listener goes on that strip. `strip` rather than an interpolated
      // subject for the same reason as above: what a failure should print is not
      // something the matcher can be handed instead.
      expect(strip!, `${name}: the tablist is listening for no keys`).toMatch(/onKeyDown=/);
    }
  });

  it("routes that listener through the one shared rule, not a second spelling", () => {
    // Same reason shortcuts.ts, canvas-keys.ts and modal-dismiss.ts exist: a
    // keyboard decision written inline in a component is a keyboard decision
    // no plain-node test can read, which is how this one went unwritten for as
    // long as it did.
    // A strip whose panels are drawn when shown (a Workspace pane's tabs, one
    // terminal that attaches what it shows) takes the same rule's manual
    // variant: the arrows move the focus, and Space shows.
    for (const { name, src } of STRIPS) {
      expect(`${name}: ${src}`).toMatch(/tabStripMove\(|tabStripManualMove\(/);
      expect(`${name}: ${src}`).toMatch(/from "\.\.?\/(\.\.\/)?tablist-keys"/);
    }
    expect(paneTabs[1]).toMatch(/tabStripManualMove\(/);
    expect(paneTabs[1], "the pane's strip shows nothing on an arrow").not.toMatch(/tabStripMove\(/);
    // Its stop follows the keyboard, not aria-selected.
    expect(paneTabs[1]).toContain("tabIndex={x.key === stop ? 0 : -1}");
    expect(paneTabs[1]).toContain("aria-selected={x.on}");
  });
});

// ── the rule itself ─────────────────────────────────────────────────────────

describe("tabStripMove decides where an arrow lands", () => {
  const key = (k: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey", boolean>> = {}) =>
    ({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods });

  it("walks right and left through the members", () => {
    expect(tabStripMove(key("ArrowRight"), 0, 2)).toEqual({ kind: "select", index: 1 });
    expect(tabStripMove(key("ArrowLeft"), 1, 2)).toEqual({ kind: "select", index: 0 });
    expect(tabStripMove(key("ArrowRight"), 1, 3)).toEqual({ kind: "select", index: 2 });
  });

  it("wraps at both ends, so two members are never a dead end", () => {
    // With two tabs Left and Right are the same gesture, and a user who has to
    // find Home to get back to the first tab has been given a dead end.
    expect(tabStripMove(key("ArrowRight"), 1, 2)).toEqual({ kind: "select", index: 0 });
    expect(tabStripMove(key("ArrowLeft"), 0, 2)).toEqual({ kind: "select", index: 1 });
  });

  it("sends Home and End to the ends of the strip", () => {
    expect(tabStripMove(key("Home"), 1, 2)).toEqual({ kind: "select", index: 0 });
    expect(tabStripMove(key("End"), 0, 2)).toEqual({ kind: "select", index: 1 });
    // Home while already first still belongs to the strip: it means "the first
    // tab", and answering it is not the same as doing nothing.
    expect(tabStripMove(key("Home"), 0, 2)).toEqual({ kind: "select", index: 0 });
  });

  it("starts from an end when nothing is selected yet", () => {
    expect(tabStripMove(key("ArrowRight"), -1, 2)).toEqual({ kind: "select", index: 0 });
    expect(tabStripMove(key("ArrowLeft"), -1, 2)).toEqual({ kind: "select", index: 1 });
    // An index the strip does not have is the same situation, not a crash.
    expect(tabStripMove(key("ArrowRight"), 9, 2)).toEqual({ kind: "select", index: 0 });
  });

  it("leaves Tab and Escape alone, because the dialog owns both", () => {
    // Tab is how focus LEAVES the strip for the panel, and Escape belongs to
    // the dismiss stack in modal-dismiss.ts, which closes the dialog from
    // anywhere inside it. A widget that preventDefaults either one has trapped
    // the user in a header.
    expect(tabStripMove(key("Tab"), 0, 2)).toEqual({ kind: "pass" });
    expect(tabStripMove(key("Escape"), 0, 2)).toEqual({ kind: "pass" });
    expect(tabStripMove(key("Enter"), 0, 2)).toEqual({ kind: "pass" });
  });

  it("leaves the vertical arrows to the browser, which scrolls the dialog with them", () => {
    // A horizontal tablist owns the horizontal arrows and no others. Taking Up
    // and Down would cost a keyboard user the only way to read a panel taller
    // than the modal.
    expect(tabStripMove(key("ArrowDown"), 0, 2)).toEqual({ kind: "pass" });
    expect(tabStripMove(key("ArrowUp"), 0, 2)).toEqual({ kind: "pass" });
  });

  it("stands aside for the browser's own chords on all three platforms", () => {
    // Ctrl+Right jumps a word on Linux and Windows, Cmd+Left goes back a page
    // on macOS, Alt+Home is the browser's home. One rule for all of them —
    // isBrowserChord, the same one the focus trap and the canvas shortcuts ask.
    expect(tabStripMove(key("ArrowRight", { ctrlKey: true }), 0, 2)).toEqual({ kind: "pass" });
    expect(tabStripMove(key("ArrowRight", { metaKey: true }), 0, 2)).toEqual({ kind: "pass" });
    expect(tabStripMove(key("Home", { altKey: true }), 0, 2)).toEqual({ kind: "pass" });
    // Shift is deliberately not one of them, so Shift+Arrow is still ours.
    expect(tabStripMove(key("ArrowRight"), 0, 2)).toEqual({ kind: "select", index: 1 });
  });

  it("has nowhere to go in an empty strip and says so rather than dividing by zero", () => {
    expect(tabStripMove(key("ArrowRight"), 0, 0)).toEqual({ kind: "pass" });
    expect(tabStripMove(key("End"), -1, 0)).toEqual({ kind: "pass" });
  });
});

describe("tabStripManualMove: the same keys, for tabs that take a moment to show", () => {
  const key = (k: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey", boolean>> = {}) =>
    ({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods });

  it("moves the focus where tabStripMove would select, and selects nothing", () => {
    expect(tabStripManualMove(key("ArrowRight"), 0, 3)).toEqual({ kind: "focus", index: 1 });
    expect(tabStripManualMove(key("ArrowLeft"), 0, 3)).toEqual({ kind: "focus", index: 2 });
    expect(tabStripManualMove(key("Home"), 2, 3)).toEqual({ kind: "focus", index: 0 });
    expect(tabStripManualMove(key("End"), 0, 3)).toEqual({ kind: "focus", index: 2 });
  });

  it("shows the focused tab on Space, and leaves Enter to the tab's own press", () => {
    expect(tabStripManualMove(key(" "), 1, 3)).toEqual({ kind: "activate", index: 1 });
    expect(tabStripManualMove(key("Enter"), 1, 3)).toEqual({ kind: "pass" });
    expect(tabStripManualMove(key(" "), -1, 3), "no tab focused").toEqual({ kind: "pass" });
  });

  it("stands aside for the browser's chords and the keys the dialog owns, as tabStripMove does", () => {
    expect(tabStripManualMove(key(" ", { ctrlKey: true }), 0, 2)).toEqual({ kind: "pass" });
    expect(tabStripManualMove(key("ArrowRight", { metaKey: true }), 0, 2)).toEqual({ kind: "pass" });
    expect(tabStripManualMove(key("Tab"), 0, 2)).toEqual({ kind: "pass" });
    expect(tabStripManualMove(key("Escape"), 0, 2)).toEqual({ kind: "pass" });
    expect(tabStripManualMove(key("ArrowDown"), 0, 2)).toEqual({ kind: "pass" });
    expect(tabStripManualMove(key("ArrowRight"), 0, 0)).toEqual({ kind: "pass" });
  });
});

// ── the one place the widget meets code that was written before it ──────────

describe("the sign-in dialog's arrow keys do not fight its own autofocus", () => {
  const dialog = BUNDLE.find(([name]) => name.endsWith("AddAccountDialog.tsx"))![1];

  it("keeps focus on the tab an arrow selected, and only on it", () => {
    // The share tab focuses its field on arrival, which is right for a pointer
    // user — they are past the choosing and the field is where they were going
    // — and ruinous for the keyboard model: arrowing to that tab would throw
    // focus straight into the panel, the roving stop would be somewhere the
    // user is not, and the arrows could be used exactly once. So the switch
    // records how it happened and the effect reads it.
    expect(dialog).toMatch(/arrowedRef\.current = true;/);
    expect(dialog).toMatch(/tab === "paste" && !arrowedRef\.current/);
    // And the arrow puts focus on the member it selected, because the browser
    // will not: the tab focus just left is the one about to go tabIndex={-1}.
    expect(dialog).toMatch(/tabRefs\.current\[move\.index\]\?\.focus\(\)/);
  });
});
