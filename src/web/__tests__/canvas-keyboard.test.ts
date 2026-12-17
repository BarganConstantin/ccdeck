// #367: the canvas could not be operated without a mouse, in three ways that
// each hid the next.
//
// The first Tab killed every shortcut. App.tsx's window handler refuses to
// claim a keystroke aimed at a focused control, which is right — a bare "c"
// from a <select> truncates the event log — but every control on this deck is
// a <button> or a role="button", and Escape released focus only when the user
// was TYPING, which a button never is. Tabbing off the end of the document
// wraps to the first control rather than to <body>, so once focus left the
// body all thirteen single-key shortcuts were dead for the rest of the
// session, with no keyboard route back at all.
//
// The cards themselves were inert. React Flow makes every node a tabbable
// role="button" and answers Enter/Space itself — but its handler routes
// through updateNodesAndEdgesSelections, which only writes when the store owns
// the node array (`hasDefaultNodes`). This deck passes `nodes` as a controlled
// prop with no onNodesChange, so that write is skipped, the app's onNodeClick
// is never reached from the keyboard, and Enter on a focused card did nothing
// whatsoever: no selection, no ribbon, no detail panel, not even React Flow's
// own `.selected` class. And because the card wore role="button", the gate
// above killed j/k while it held focus, so the traversal shortcut could not
// rescue it either.
//
// And two thirds of the tab order announced as nothing: every clickable tool
// bubble was a role="button" tabIndex={0} inside the aria-hidden
// .tool-bursts-layer — 105 of a live deck's 166 focusables, each one a stop
// the accessibility tree says does not exist.
//
// Plain node here, no DOM and no renderer, so the decisions were moved into
// canvas-keys.ts and are checked directly; the parts that need a canvas are
// pinned by reading the source, the way manage-block.test.ts does.
import { describe, it, expect } from "vitest";
import { KEY_HELP } from "../key-help";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  canvasKeyIntent,
  canvasOrder,
  shouldReleaseFocusOnEscape,
  stepTarget,
  type CanvasNode,
} from "../canvas-keys";
import { ownsKeystroke, type FocusTarget } from "../shortcuts";
import { escapeOutcome } from "../modal-dismiss";
import { sheetText } from "./sheet-source";

const web = fileURLToPath(new URL("..", import.meta.url));
// The keydown handler moved to use-deck-shortcuts.ts; the keys and the rest of the deck are read as one.
// The detail panel moved to components/Detail.tsx (the selected ribbon that was
// in components/SelectedRibbon.tsx is gone, V4's top bar), and focusing and stepping between cards to
// use-agent-focus.ts, and the <ReactFlow> element to components/BoardFlow.tsx;
// App.tsx and they are read as one.
const app = readFileSync(join(web, "App.tsx"), "utf8") + "\n" + readFileSync(join(web, "use-deck-shortcuts.ts"), "utf8")
  + "\n" + readFileSync(join(web, "components/Detail.tsx"), "utf8")
  + "\n" + readFileSync(join(web, "use-agent-focus.ts"), "utf8")
  + "\n" + readFileSync(join(web, "use-canvas-clicks.ts"), "utf8")
  + "\n" + readFileSync(join(web, "components/BoardFlow.tsx"), "utf8");
// Which element is a card's wrapper is canvas-node-element.ts's now.
const nodeElement = readFileSync(join(web, "canvas-node-element.ts"), "utf8");
const bursts = readFileSync(join(web, "components/ToolBursts.tsx"), "utf8");
const css = sheetText();

/** The same source with its comments gone, for the assertions that say a
 *  pattern appears NOWHERE. This repo explains every non-obvious decision in
 *  prose above the code, and the prose for these three findings necessarily
 *  quotes the markup it retired — `tabIndex`, `role="button"` — so a search for
 *  retired markup has to read the markup only. The same trick, for the same
 *  reason, as manage-block.test.ts's panelCode. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n").filter(line => !/^\s*\/\//.test(line)).join("\n");
}

/** Shapes a target the way App.tsx reads one off a real KeyboardEvent. */
const el = (tagName: string, over: Partial<FocusTarget> = {}): FocusTarget =>
  ({ tagName, isContentEditable: false, role: null, type: null, ...over });

/** A card, laid out. Only the position matters to traversal. */
const at = (id: string, x: number, y: number): CanvasNode => ({ id, x, y });

// ── Escape gets the keyboard back to the shortcuts ──────────────────────────

describe("Escape releases focus (#367, finding 1)", () => {
  it("releases every control that is not text, which is what a button is", () => {
    expect(shouldReleaseFocusOnEscape(el("BUTTON", { type: "button" }))).toBe(true);
    expect(shouldReleaseFocusOnEscape(el("SELECT"))).toBe(true);
    expect(shouldReleaseFocusOnEscape(el("A"))).toBe(true);
    expect(shouldReleaseFocusOnEscape(el("SUMMARY"))).toBe(true);
    expect(shouldReleaseFocusOnEscape(el("SPAN", { role: "button" }))).toBe(true);
    expect(shouldReleaseFocusOnEscape(el("INPUT", { type: "checkbox" }))).toBe(true);
    // The measured case: the Re-layout button, where `j` used to die.
    expect(shouldReleaseFocusOnEscape(el("BUTTON"))).toBe(true);
  });

  it("releases a focused agent card, so the canvas is not a one-way door", () => {
    // React Flow renders the wrapper as a <div>; the card inside it is one too.
    expect(shouldReleaseFocusOnEscape(el("DIV", { role: "button" }))).toBe(true);
  });

  it("leaves the search box alone, because escapeOutcome already blurred it", () => {
    // Two blurs of the same element is only a redundancy, but the precedence is
    // the point: a typing target is escapeOutcome's "blur" branch and never
    // reaches this one, so this rule must not claim to own it.
    for (const t of [el("INPUT", { type: "text" }), el("TEXTAREA"), el("DIV", { isContentEditable: true })]) {
      expect(escapeOutcome({ overlayOpen: false, typing: true })).toBe("blur");
      expect(shouldReleaseFocusOnEscape(t)).toBe(false);
    }
  });

  it("does not blur the floor, which is where focus already is", () => {
    // Escape on an unfocused page is the mouse user's deselect. It cleared the
    // selection before this change and clears exactly the same selection now.
    expect(shouldReleaseFocusOnEscape(el("BODY"))).toBe(false);
    expect(shouldReleaseFocusOnEscape(el("HTML"))).toBe(false);
    expect(shouldReleaseFocusOnEscape({})).toBe(false);
    expect(shouldReleaseFocusOnEscape(null)).toBe(false);
    expect(shouldReleaseFocusOnEscape(undefined)).toBe(false);
    expect(escapeOutcome({ overlayOpen: false, typing: false })).toBe("clear-selection");
  });

  it("never fires while a modal is up — that press belongs to the modal", () => {
    for (const typing of [true, false]) {
      expect(escapeOutcome({ overlayOpen: true, typing })).toBe("dismiss");
    }
  });

  it("is asked in App.tsx's clear-selection branch, and still clears", () => {
    // The release is additive: the selection clears on the same press it always
    // did, so nothing about the mouse's Escape changes.
    expect(app).toMatch(/if \(shouldReleaseFocusOnEscape\(target\)\) el\?\.blur\(\);\s*\n\s*clearSelection\(\);/);
  });
});

// ── a focused card answers Enter, and leaves every other key to the deck ────

describe("what a keystroke means on a focused card (#367, finding 2)", () => {
  const NODE = "agent-7";

  it("makes Enter and Space the click the card never answered", () => {
    expect(canvasKeyIntent({ key: "Enter", shiftKey: false }, NODE))
      .toEqual({ kind: "activate", nodeId: NODE, additive: false });
    expect(canvasKeyIntent({ key: " ", shiftKey: false }, NODE))
      .toEqual({ kind: "activate", nodeId: NODE, additive: false });
  });

  it("extends the selection on Shift, the way Shift+click already does", () => {
    // Shift, and deliberately not React Flow's own multi-select chord, which is
    // Meta on macOS and Control everywhere else — one modifier that means the
    // same thing on Linux, macOS and Windows.
    expect(canvasKeyIntent({ key: "Enter", shiftKey: true }, NODE))
      .toEqual({ kind: "activate", nodeId: NODE, additive: true });
    expect(app).toMatch(/selectAgent\(intent\.nodeId, intent\.additive\)/);
    // The click handler is use-canvas-clicks.ts's; App.tsx hands the hook's
    // return to BoardFlow, which hands the handler to <ReactFlow>.
    expect(app).toMatch(/const clicks = useCanvasClicks\(\{/);
    expect(app).toMatch(/<BoardFlow\b[^>]*\bclicks=\{clicks\}/);
    expect(app).toMatch(/onNodeClick=\{onNodeClick\}/);
    expect(app).toMatch(/const onNodeClick = \(e: React\.MouseEvent, n: Node\) => \{[\s\S]*?selectAgent\(id, e\.shiftKey, false\)/);
  });

  it("leaves the card the keys the card owns", () => {
    for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Backspace", "Escape"]) {
      expect(canvasKeyIntent({ key, shiftKey: false }, NODE)).toEqual({ kind: "node", nodeId: NODE });
    }
  });

  it("hands Delete to the deck, which removes the card a click just selected (#1668)", () => {
    // A click on a card selects it and puts focus on it, so a Delete left to
    // the card was dead exactly where the shortcut is pressed.
    expect(canvasKeyIntent({ key: "Delete", shiftKey: false }, NODE)).toEqual({ kind: "deck", nodeId: NODE });
    // Backspace is not the shortcut, and a stray one must not take a card away.
    expect(canvasKeyIntent({ key: "Backspace", shiftKey: false }, NODE)).toEqual({ kind: "node", nodeId: NODE });
  });

  it("hands every other key straight back to the deck's shortcuts", () => {
    // The compounding half of the bug: with a card focused, ownsKeystroke() is
    // true for all of these, so the only two routes to another agent — j/k and
    // the session list, which is closed by default — were both shut.
    for (const key of ["j", "k", "/", "c", "r", "f", "l", "u", "a", "h", "t"]) {
      expect(canvasKeyIntent({ key, shiftKey: false }, NODE)).toEqual({ kind: "deck", nodeId: NODE });
      expect(ownsKeystroke(el("DIV", { role: "button" }))).toBe(true);   // …and this is why they were shut
    }
  });

  it("says nothing at all about a keystroke that did not come from a card", () => {
    for (const key of ["Enter", " ", "ArrowUp", "j"]) {
      expect(canvasKeyIntent({ key, shiftKey: false }, null)).toEqual({ kind: "deck", nodeId: null });
      expect(canvasKeyIntent({ key, shiftKey: false }, undefined)).toEqual({ kind: "deck", nodeId: null });
    }
  });

  it("exempts a card from the focused-control gate, and nothing else", () => {
    // The gate stays as it was for the toolbar buttons and the panel <select>s —
    // a bare "c" from a dropdown must still not reach Clear. Since #851 it is
    // also told the key, so a button the mouse pressed hands the letters back
    // (keys-after-click-851.test.ts); that is ownsKeystroke's rule, not this
    // exemption's.
    expect(app).toMatch(/if \(intent\.nodeId == null && ownsKeystroke\(target, e\.key\)\) return;/);
  });

  it("asks the browser's chords first, so Cmd+Enter on a card stays the browser's", () => {
    // Cmd on macOS, Ctrl on Linux and Windows — isBrowserChord covers both, and
    // it has to be consulted before the card branch or the card would answer
    // half the OS's chords.
    const chord = app.indexOf("if (isBrowserChord(e)) return;");
    const card = app.indexOf("const intent = canvasKeyIntent(e,");
    const gate = app.indexOf("if (intent.nodeId == null && ownsKeystroke(target, e.key)) return;");
    expect(chord).toBeGreaterThan(-1);
    expect(card).toBeGreaterThan(chord);
    expect(gate).toBeGreaterThan(card);
  });

  it("keeps Space as card activation without a global pause action", () => {
    expect(canvasKeyIntent({ key: " ", shiftKey: false }, null)).toEqual({ kind: "deck", nodeId: null });
    expect(canvasKeyIntent({ key: " ", shiftKey: false }, "main")).toEqual({ kind: "activate", nodeId: "main", additive: false });
    expect(app).not.toMatch(/if \(e\.key === " "\).*togglePause/);
  });

  it("reads the id off the wrapper React Flow focuses, not off the card inside it", () => {
    // The reason this cannot live in AgentNode.tsx at all: the focusable
    // element is React Flow's .react-flow__node wrapper, and a keydown on it
    // bubbles UP — an onKeyDown on the card AgentNode renders inside would
    // never fire. And matching an ancestor instead would have answered the
    // context donut's Enter, since the donut is a real <button> in the card.
    expect(nodeElement).toMatch(/const RF_NODE_CLASS = "react-flow__node";/);
    expect(nodeElement).toMatch(/el\.classList\?\.contains\?\.\(RF_NODE_CLASS\)/);
    expect(app).not.toMatch(/closest\(["'`]\.react-flow__node/);
    expect(nodeElement).not.toMatch(/closest\(["'`]\.react-flow__node/);
    expect(readFileSync(join(web, "components/AgentNode.tsx"), "utf8")).not.toMatch(/onKeyDown/);
  });

  it("refuses an id that is not an agent on the canvas", () => {
    // The invisible per-session drag handles are .react-flow__node wrappers too.
    expect(app).toMatch(/nodesRef\.current\.some\(n => n\.id === focusedId\)/);
  });
});

// ── j and k, and the focus that follows them ────────────────────────────────

describe("traversal order", () => {
  it("reads down the column first, then across", () => {
    const nodes = [at("c", 0, 200), at("a", 0, 0), at("b", 300, 0)];
    expect(canvasOrder(nodes).map(n => n.id)).toEqual(["a", "b", "c"]);
  });

  it("starts at the top for j and at the bottom for k when nothing is selected", () => {
    const nodes = [at("a", 0, 0), at("b", 0, 100), at("c", 0, 200)];
    expect(stepTarget(nodes, null, 1)).toBe("a");
    expect(stepTarget(nodes, null, -1)).toBe("c");
    expect(stepTarget(nodes, undefined, 1)).toBe("a");
  });

  it("wraps at both ends", () => {
    const nodes = [at("a", 0, 0), at("b", 0, 100), at("c", 0, 200)];
    expect(stepTarget(nodes, "c", 1)).toBe("a");
    expect(stepTarget(nodes, "a", -1)).toBe("c");
  });

  it("steps one at a time, in order", () => {
    const nodes = [at("a", 0, 0), at("b", 0, 100), at("c", 0, 200)];
    expect(stepTarget(nodes, "a", 1)).toBe("b");
    expect(stepTarget(nodes, "b", 1)).toBe("c");
    expect(stepTarget(nodes, "c", -1)).toBe("b");
  });

  it("starts over when the selected agent has left the canvas", () => {
    const nodes = [at("a", 0, 0), at("b", 0, 100)];
    expect(stepTarget(nodes, "gone", 1)).toBe("a");
    expect(stepTarget(nodes, "gone", -1)).toBe("b");
  });

  it("has nothing to say about an empty canvas", () => {
    expect(stepTarget([], null, 1)).toBeNull();
    expect(stepTarget([], "a", -1)).toBeNull();
  });

  it("does not disturb the array it was handed", () => {
    const nodes = [at("c", 0, 200), at("a", 0, 0)];
    canvasOrder(nodes);
    stepTarget(nodes, null, 1);
    expect(nodes.map(n => n.id)).toEqual(["c", "a"]);
  });

  it("is the order App.tsx traverses in", () => {
    expect(app).toMatch(/stepTarget\(\s*\n\s*current\.map\(n => \(\{ id: n\.id, x: n\.position\.x, y: n\.position\.y \}\)\),/);
  });

  it("moves the keyboard with the selection, but only when it was already on a card", () => {
    // j from <body> stays a pure shortcut: focus stays off, so every other
    // single-key shortcut — space included — keeps working. j from a card is
    // navigation, and the focus has to come along or the next Enter would
    // re-select the card the user just stepped off.
    expect(app).toMatch(/const follow = isCanvasNodeElement\(document\.activeElement\);/);
    expect(app).toMatch(/if \(follow\) focusCanvasNode\(target\.id\);/);
    // preventScroll: the canvas is a transformed plane in a fixed box, and the
    // browser's own scroll-into-view would shove the whole layer behind the
    // panels. focusAgent is what brings the node on screen.
    expect(nodeElement).toMatch(/\.focus\(\{ preventScroll: true \}\)/);
  });
});

// ── the 105 focusables that announced as nothing ────────────────────────────

describe("the tool bubbles are decoration, and now say so (#367, finding 3)", () => {
  it("keeps the layer hidden from the accessibility tree", () => {
    expect(bursts).toMatch(/className="tool-bursts-layer" aria-hidden/);
  });

  it("puts no focus stop anywhere inside it", () => {
    const markup = code(bursts);
    expect(markup).not.toMatch(/tabIndex/);
    expect(markup).not.toMatch(/role=/);
    expect(markup).not.toMatch(/onKeyDown/);
    // The label was the sharpest part of the finding: carefully written, and
    // read by nothing, because aria-hidden had already removed the element it
    // was on. A label on a hidden node is worse than no label — it reads as
    // coverage that is not there.
    expect(markup).not.toMatch(/aria-label/);
  });

  it("leaves the mouse exactly where it was", () => {
    expect(bursts).toMatch(/onClick=\{clickable \? \(\) => onOpenTool!\(b\.agentId, b\.toolId\) : undefined\}/);
    expect(bursts).toMatch(/\$\{clickable \? " clickable" : ""\}/);
    expect(css).toMatch(/\.tool-burst\.clickable:hover \{/);
  });

  it("drops the focus ring a bubble can no longer receive", () => {
    expect(css).not.toMatch(/\.tool-burst\.clickable:focus-visible/);
  });

  it("still reaches the same modal from the detail panel, with a real button", () => {
    // This is what makes decoration the right answer rather than the other one:
    // the tools are already a keyboard-reachable, ordered, announced list.
    expect(app).toMatch(/<button className="tool clickable"/);
    expect(app).toMatch(/<ToolRow key=\{call\.id\}[^>]*onClick=\{\(\) => onOpenTool\(agent\.id, call\.id\)\}/);
  });
});

describe("nothing else in the deck invents a focus stop", () => {
  /** Every .tsx that ends up in the bundle. The suite's own files are not markup. */
  function components(dir: string): string[] {
    return readdirSync(dir).flatMap(name => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === "__tests__" ? [] : components(path);
      return path.endsWith(".tsx") ? [path] : [];
    });
  }

  it("adds no tab stop of its own, so every focus stop is a real control", () => {
    // The deck's focusables are <button>, <input>, <select> and the wrappers
    // React Flow builds for the canvas — all of which the browser and the
    // library put in the tab order themselves, in the right place, announced.
    // The one hand-rolled tabIndex in the app was the burst bubble, inside
    // aria-hidden. If a later feature needs a roving tabindex on the canvas
    // this line is the thing to revisit deliberately, which is the point of it.
    //
    // Revisited once, by #381, and narrowed rather than widened: what this
    // guard is about is INVENTED TAB STOPS, and a negative tabIndex invents
    // none — it is the opposite, an element the browser will never tab to and
    // that script can still focus. The skip link needs exactly that on <main>,
    // because a fragment target has to be focusable for focus to actually
    // land there. So zero and above stay banned outright, and the one negative
    // value in the app is pinned to the element that earns it, below.
    // `tabIndex={0}`, `tabIndex="0"`, `tabIndex={2}` — anything whose value
    // starts with a digit. A leading `-` is not a digit, which is the whole
    // distinction this regex is drawn to make.
    //
    // Revisited a second time, by the terminal stage's divider, and allowed
    // once more by name rather than by widening the rule. A window splitter
    // (the WAI-ARIA pattern) is a focusable separator: ← and → resize the
    // stage a detent at a time, Home and End run to the ends, and its value is
    // read out in columns. No native element is one, so it has to be given
    // its stop — and only the element with role="separator" gets it.
    const SPLITTER = "components/terminal/Divider.tsx";
    const offenders = components(web)
      .filter(p => /tabIndex=\{?["']?\d/.test(code(readFileSync(p, "utf8"))))
      .map(p => p.slice(web.length).replaceAll("\\", "/"))
      .filter(p => p !== SPLITTER);
    // Radio results is a focusable tabpanel, allowing keyboard scrolling.
    // Tool activity's details splitter is the ARIA window splitter: a focusable
    // separator whose value is the panel's width, moved with the arrow keys.
    // Radar's activity list splitter is the same widget, its value the list's
    // share of the workspace.
    // The integrations modal's splitter, between a tracker's list and its
    // detail (#2178), is the same widget, its value the list's width.
    // A Jira issue's code block and wide table, the GitHub and GitLab panel's
    // job log and a description's code block (#2178, #2179) scroll sideways
    // inside their own frame, as Radio's results scroll, so each is a stop
    // the keyboard can reach and scroll (WCAG 2.1.1; axe's
    // scrollable-region-focusable); the log and the table are named regions.
    // What's new's body is the same: the one scroller of a reading sheet, mostly
    // prose between its few controls, a named region the keyboard can scroll.
    // Chat's conversation scrolls inside its own frame, the same way: a named
    // region the keyboard can reach and scroll (WCAG 2.1.1).
    // The card's cost chip is the one stop of V4's cost tooltip: the tooltip
    // opens on keyboard focus, so the chip it explains has to be reachable (the
    // native title it replaces was not).
    // Workspace's side column has two window splitters: its left edge, whose
    // value is the column's width, and the split between Usage and This
    // machine, whose value is Usage's share; the arrow keys move each.
    // CHANGED ON PURPOSE (internal #103): the Sessions list's right edge is the
    // same widget, a window splitter whose value is the list's width.
    // CHANGED ON PURPOSE (internal #102): the line between two panes of a split
    // Workspace is the same widget too, its value the first pane's share; the
    // arrow keys move it, Home and End run it to the ends.
    // CHANGED ON PURPOSE (2026-11-24): the line between Sessions and Accounts
    // in the left column is the same widget, a window splitter whose value is
    // Sessions' share of the column's height; the arrow keys move it.
    // CHANGED ON PURPOSE: a wide table in a Chat message scrolls sideways inside
    // its own frame, as a Jira issue's wide table does: a named region the
    // keyboard can reach and scroll.
    // Sorted, so the order is the paths' and not the file system's.
    expect([...offenders].sort()).toEqual([
      "components/CostTip.tsx", "components/ForgeHtml.tsx", "components/IntegrationSplit.tsx", "components/RadarSplitter.tsx", "components/RadioMap.tsx",
      "components/RadioPanel.tsx", "components/RailEdge.tsx", "components/ReleaseNotesModal.tsx", "components/SideColumn.tsx", "components/StackSplit.tsx", "components/ToolAuditSplitter.tsx",
      "components/chat/ChatMarkdown.tsx", "components/chat/ChatView.tsx", "components/forge/DetailJobs.tsx", "components/terminal/SplitDivider.tsx", "jira-html.tsx",
    ]);
    const paneLine = code(readFileSync(`${web}components/terminal/SplitDivider.tsx`, "utf8"));
    expect([...paneLine.matchAll(/tabIndex=/g)], "one stop, on the separator").toHaveLength(1);
    expect(paneLine).toMatch(/role="separator"\s+tabIndex=\{0\}/);
    const side = code(readFileSync(`${web}components/SideColumn.tsx`, "utf8"));
    expect([...side.matchAll(/tabIndex=/g)], "two stops, one on each separator").toHaveLength(2);
    expect([...side.matchAll(/role="separator" tabIndex=\{0\}/g)]).toHaveLength(2);
    // CHANGED ON PURPOSE: the region's name now comes from the catalog (board.chat.conversation), not a literal.
    expect(code(readFileSync(`${web}components/chat/ChatView.tsx`, "utf8"))).toMatch(/className="chat-body"\s+role="region"\s+aria-label=\{t\("board\.chat\.conversation"\)\}\s+tabIndex=\{0\}/);
    expect(code(readFileSync(`${web}components/ReleaseNotesModal.tsx`, "utf8"))).toMatch(/<section className="modal-body" role="region" aria-label=\{t\("shell\.notes\.region"\)\} tabIndex=\{0\}>/);
    expect(code(readFileSync(`${web}jira-html.tsx`, "utf8"))).toMatch(/tabIndex=\{0\} role="region" aria-label=\{translateNow\("integrations\.html\.table"\)\}/);
    expect(code(readFileSync(`${web}components/forge/DetailJobs.tsx`, "utf8"))).toMatch(/<pre[^>]*className="fd-log" tabIndex=\{0\} role="region" aria-label=/);
    expect(code(readFileSync(`${web}components/ForgeHtml.tsx`, "utf8"))).toMatch(/<pre key=\{i\} tabIndex=\{0\}/);
    expect(code(readFileSync(`${web}components/IntegrationSplit.tsx`, "utf8"))).toMatch(/role="separator"[\s\S]*?tabIndex=\{0\}/);
    expect(code(readFileSync(`${web}components/RadioPanel.tsx`, "utf8"))).toMatch(/role="tabpanel"[^>]*tabIndex=\{0\}/);
    const map = code(readFileSync(`${web}components/RadioMap.tsx`, "utf8"));
    expect(map).toContain("tabIndex={0}");
    expect(map).not.toMatch(/tabIndex=\{[1-9]/);
    const splitter = code(readFileSync(join(web, SPLITTER), "utf8"));
    expect([...splitter.matchAll(/tabIndex=/g)], "one stop, on the separator").toHaveLength(1);
    expect(splitter).toMatch(/role="separator"[^>]*?tabIndex=\{0\}/);
  });

  it("keeps negative tabIndex only on deliberate programmatic focus targets", () => {
    // A tabindex="-1" is cheap to add and easy to leave behind, and the shape
    // it leaves behind is a mouse-focusable div nobody can reach by keyboard.
    // The skip link's <main> and Radar's mobile inspector are deliberate
    // destinations, not extra tab stops. Selecting an export on a phone
    // moves focus to its contents, so the newly revealed details are announced.
    // Sorted: readdir answers in the file system's order, and NTFS lists the
    // forge/ folder among the capitals where ext4 and APFS list it after them.
    const negatives = components(web)
      .flatMap(p => [...code(readFileSync(p, "utf8")).matchAll(/tabIndex=\{-\d+\}/g)]
        .map(() => p.slice(web.length).replaceAll("\\", "/")))
      .sort();
    // Combobox options use aria-activedescendant; focus stays on the input.
    // Tool activity's details heading takes focus when a tool is opened from
    // the keyboard, so the panel that appeared is announced by its name.
    // Settings' search results are the same combobox shape (SettingsSearch.tsx).
    // So is quick open, whose list is a scrolling box with no control in it,
    // which Chrome would otherwise make a Tab stop of its own (QuickOpen.tsx).
    // Skill activity's details heading does what Tool activity's does (#2181).
    // The Jira backlog (#2178) is one tab stop, its rows a roving tabindex
    // moved with the arrow keys, and each row's disclosure triangle is the
    // pointer's twin of ArrowRight/ArrowLeft on the row itself, so it is not
    // a second stop; an issue's heading takes focus when its detail opens in
    // place of the list on a narrow window, the way Tool activity's does.
    // The GitHub and GitLab lists (#2179) are one tab stop too, but the stop
    // is moved from script on the rows as drawn (useRovingRows in
    // forge/ForgeParts.tsx), so their markup carries no tabIndex at all.
    // The GitHub and GitLab panel's project picker (#2179) is the same
    // combobox shape again: focus stays in its search field and the options
    // are reached through aria-activedescendant (forge/RepoPicker.tsx). Its
    // item page takes focus when the row that opened it goes out of sight —
    // behind the drill-in screen, or on the page a link replaced
    // (forge/DetailParts.tsx).
    // CHANGED ON PURPOSE: the picker's organization list is a listbox that
    // takes focus when it opens (forge/RepoPicker.tsx OrgList), so the arrows
    // reach it; it is never a Tab stop, and Escape or Tab closes it.
    // CHANGED ON PURPOSE: a tracker dialog's keyboard resize band
    // (DialogResize.tsx) is a destination too. The Size menu's "Resize with the
    // keyboard" moves focus onto it so the arrows reach it; it is never a Tab
    // stop, and leaving it ends the mode.
    // CHANGED ON PURPOSE: the Sessions list's heading is where focus goes when
    // Hide from list takes the list's last row from under the keyboard
    // (list-hidden.ts focusAfterLeaving). It is never a Tab stop.
    // CHANGED ON PURPOSE: Chat's question card moves focus onto its status
    // line when Send answer or Chat about this is pressed, because the control
    // pressed is disabled or gone a moment later and focus would fall to the
    // page; the line then announces what happened. It is never a Tab stop.
    // CHANGED ON PURPOSE: each row of a Workspace pane's tab menu carries a
    // close × beside it (terminal/PaneTabs.tsx). The × is reached with
    // ArrowRight from its row and Delete closes from either, so it is never a
    // Tab stop of its own: one stop per row, as in every other menu.
    // CHANGED ON PURPOSE: each tab of that strip carries a close × of its own,
    // drawn under the pointer (PaneTabs.tsx StripTab). Delete on the tab is
    // its keyboard's way, so the × is never a Tab stop either: the strip keeps
    // its one stop. Hence PaneTabs.tsx twice.
    expect(negatives).toEqual(["components/CanvasMain.tsx", "components/DialogResize.tsx", "components/IntegrationConnectionDetails.tsx", "components/IntegrationsSection.tsx", "components/JiraBacklog.tsx", "components/JiraIssueDetail.tsx", "components/QuickOpen.tsx", "components/RadioFilter.tsx", "components/SessionList.tsx", "components/SettingsSearch.tsx", "components/SkillInspector.tsx", "components/TelemetryCapture.tsx", "components/ToolAuditInspector.tsx", "components/chat/ChatTurn.tsx", "components/forge/DetailParts.tsx", "components/forge/RepoPicker.tsx", "components/forge/RepoPicker.tsx", "components/terminal/PaneTabs.tsx", "components/terminal/PaneTabs.tsx"]);
    expect(code(readFileSync(join(web, "components/forge/RepoPicker.tsx"), "utf8"))).toMatch(/role="option"[^>]*tabIndex=\{-1\}/);
    expect(code(readFileSync(join(web, "components/forge/DetailParts.tsx"), "utf8"))).toMatch(/<article ref=\{ref\} className="fd"[^>]*tabIndex=\{-1\}/);
    expect(code(readFileSync(join(web, "components/JiraIssueDetail.tsx"), "utf8"))).toMatch(/<h2 id="jira-detail-title" tabIndex=\{-1\}/);
    expect(code(readFileSync(join(web, "components/RadioFilter.tsx"), "utf8"))).toMatch(/role="option" tabIndex=\{-1\}/);
    expect(code(readFileSync(join(web, "components/SettingsSearch.tsx"), "utf8"))).toMatch(/role="option"[^>]*tabIndex=\{-1\}/);
    expect(code(readFileSync(join(web, "components/QuickOpen.tsx"), "utf8"))).toMatch(/role="listbox"[^>]*tabIndex=\{-1\}/);
    expect(code(readFileSync(join(web, "components/chat/ChatTurn.tsx"), "utf8"))).toMatch(/className="chat-ask-status" role="status"[^>]*tabIndex=\{-1\}|tabIndex=\{-1\} className="chat-ask-status" role="status"/);
    expect(code(readFileSync(join(web, "components/CanvasMain.tsx"), "utf8"))).toMatch(/<main\n\s+id="canvas"\n\s+tabIndex=\{-1\}/);
    expect(code(readFileSync(join(web, "components/TelemetryCapture.tsx"), "utf8"))).toMatch(/<section className="tr-inspector"[^>]*tabIndex=\{-1\}/);
    expect(code(readFileSync(join(web, "components/DialogResize.tsx"), "utf8"))).toMatch(/className="ig-rs-keys"[^>]*tabIndex=\{-1\}/);
    expect(code(readFileSync(join(web, "components/SessionList.tsx"), "utf8"))).toMatch(/<h2 ref=\{heading\} tabIndex=\{-1\}>/);
    expect(code(readFileSync(join(web, "components/terminal/PaneTabs.tsx"), "utf8"))).toMatch(/tabIndex=\{-1\}\n\s+className="glyph-btn ts-tab-x"/);
  });

  it("has no role=\"button\" left that a keyboard cannot operate", () => {
    // The ribbon's × was one (a role="button" nested in a button, with no
    // tabIndex). The ribbon is gone with its × (V4's Figma);
    // Escape carries the same verb from anywhere.
    // The topbar's readout group moved out of App.tsx, so the sweep reads it too.
    expect(code(app) + "\n" + code(readFileSync(join(web, "components/TopbarReadouts.tsx"), "utf8"))).not.toMatch(/role="button"/);
  });
});

describe("the shortcut list tells the truth about the keyboard", () => {
  // Read from the table rather than from the detail rail that used to render a
  // second, shorter copy of it. The rail is gone with the panel's empty state;
  // the guarantee was never about which of the two lists said it, only that the
  // deck says it somewhere a user can find — and the sheet behind `?` is that
  // place, with a control of its own in the canvas stack.
  const ROWS = KEY_HELP.flatMap(g => g.rows);
  const says = (cap: string) => ROWS.find(r => r.cap === cap)?.action ?? "";

  it("names the two keys that reach and open a card", () => {
    expect(says("Tab")).toMatch(/reach the agent cards/);
    expect(says("Enter")).toMatch(/select the focused card/);
  });

  it("says what Escape now also does", () => {
    expect(says("Esc")).toMatch(/deselect/);
    expect(says("Esc")).toMatch(/release focus/);
  });
});
