// The terminal stage as drawn: its header, its state cards, its keys bar.
//
// Rendered to markup the way the deck's other views are pinned here
// (renderToStaticMarkup, no DOM), and pressed by calling a component and
// walking the element tree it returns (fake-react's tree helpers — react
// itself is the real one in this file). What is pinned is what v3 drew and
// DESIGN.md promised: ✕ named "Close — the session keeps running", the face's
// own sentence in the header, a card for every state that has no pane, a keys
// bar that always says who has the keyboard, and the pane's attribute on the
// terminal's host alone, so the board's keys still work from the header.
import { describe, it, expect, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { all, one, textOf, type Drawn } from "./fake-react";
import { withoutComments } from "./tsx-scan";
import { sheetText } from "./sheet-source";
import TerminalStage, { endPlacement, endView, stageName, subjectOf, type StageShow, type TerminalStageProps } from "../components/terminal/TerminalStage";
import StageHeader, { BACK_EMPTY_LABEL_MSG, BACK_LABEL_MSG, CLOSE_EMPTY_LABEL_MSG, CLOSE_LABEL_MSG, FULL_LABEL_MSG, FULL_LEAVE_LABEL_MSG, type StageHeaderProps } from "../components/terminal/StageHeader";
import StageBody, { EMPTY_NEW_SESSION_ID, HANDOFF_LOOK_AGAIN_MSG, HANDOFF_MANUAL_MSG, HANDOFF_REASON_MSG, StateCard, downloadNote, handoffReason, setupLine, setupShare, tmuxFact, type HandoffReason, type StageBodyProps } from "../components/terminal/StageBody";
import EngineCard from "../components/terminal/EngineCard";
import FullSessions from "../components/terminal/FullSessions";
import { en } from "../i18n/en";
import KeysBar, { ArrivalNote, AsksTrack, type KeysBarProps } from "../components/terminal/KeysBar";
import { ASSUMED_CELL, stageGeometry } from "../stage-geometry";
import { POPOVER_MARGIN } from "../popover-place";
import { LAUNCHED_UNREACHABLE_MSG, PROVENANCE_UNKNOWN_MSG, launchedUnreachable, provenanceUnknown, type StagePhase, type StageStatus } from "../components/terminal/stage-model";
import { subjectKey } from "../use-terminal-session";
import { paneCommandsOf } from "../pane-commands";

// CHANGED ON PURPOSE (the UI in every language): these words are read through
// their keys now, and the English catalog holds them; each literal check below
// still compares them with the sentence as it was written.
const BACK_EMPTY_LABEL = en[BACK_EMPTY_LABEL_MSG], BACK_LABEL = en[BACK_LABEL_MSG], CLOSE_EMPTY_LABEL = en[CLOSE_EMPTY_LABEL_MSG];
const CLOSE_LABEL = en[CLOSE_LABEL_MSG], FULL_LABEL = en[FULL_LABEL_MSG], FULL_LEAVE_LABEL = en[FULL_LEAVE_LABEL_MSG];
const LAUNCHED_UNREACHABLE = en[LAUNCHED_UNREACHABLE_MSG], PROVENANCE_UNKNOWN = en[PROVENANCE_UNKNOWN_MSG];

const html = (el: ReactElement) => renderToStaticMarkup(el);
const press = (el: Drawn | null, event: Record<string, unknown> = {}) => {
  expect(el, "the control is drawn").not.toBeNull();
  (el!.props.onClick as (e: unknown) => void)({ preventDefault() {}, ...event });
};
const button = (tree: unknown, name: string) =>
  one(tree, el => el.type === "button" && (el.props["aria-label"] === name || textOf(el).trim() === name));

/** The engine's own refusals of a launch, in its own words: the Windows
 *  console's (agent-missing, full, stopping, host-generations), and for
 *  `exists`, which only an attach is ever answered, the tmux backend's. */
const ENGINE_SAID = {
  "agent-missing": "Claude Code is not installed here as a program the deck can start. Install it with the standalone installer or WinGet.",
  exists: "The deck is already attached to that session.",
  full: "The deck is running as many sessions as it can; end one to start another.",
  stopping: "The deck is stopping, so it starts nothing new.",
  "host-generations": "Sessions still run on two older session hosts. End or restart them to start new sessions.",
} as const;

const working: StageStatus = { state: "working", phrase: "working", tool: "Task", arg: "3 subagents running", seconds: "7m 38s" };

function headerProps(over: Partial<StageHeaderProps> = {}): StageHeaderProps {
  return {
    identity: "session:a", name: "paycore", provider: "claude", status: working,
    keysOwner: "board", chordLabel: "Ctrl+Shift+X", canType: true, expanded: false, takeover: false,
    onKeys: vi.fn(), onExpand: vi.fn(), onClose: vi.fn(), ...over,
  };
}

function bodyProps(phase: StagePhase, over: Partial<StageBodyProps> = {}): StageBodyProps {
  return {
    hostRef: { current: null }, phase,
    context: { prompt: "Refactor mailbox controller", fact: "3 subagents working · running in another terminal since 08:12" },
    onAdopt: vi.fn(), onNotNow: vi.fn(), onRetry: vi.fn(), onNewSession: vi.fn(), ...over,
  };
}

function barProps(over: Partial<KeysBarProps> = {}): KeysBarProps {
  return {
    owner: "board", name: "paycore", chordLabel: "Ctrl+Shift+X", canType: true, asksWaiting: true,
    firstRun: false, onFirstRunDone: vi.fn(), onTypeHere: vi.fn(), ...over,
  };
}

// ---------------------------------------------------------------------------

describe("the header", () => {
  it("names ✕ by the promise it keeps, never stop, end or quit", () => {
    const tree = StageHeader(headerProps());
    const close = button(tree, CLOSE_LABEL);
    expect(CLOSE_LABEL).toBe("Close — the session keeps running");
    expect(close!.props.title).toBe(CLOSE_LABEL);
    expect(html(createElement(StageHeader, headerProps()))).not.toMatch(/\b(stop|quit)\b|aria-label="End/i);
    const onClose = vi.fn();
    press(button(StageHeader(headerProps({ onClose })), CLOSE_LABEL));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // CHANGED ON PURPOSE (V4 top-10 #7): "working · Task · 3 subagents …" drawn →
  // no word for working, the whole sentence for a screen reader, because working
  // is the normal state the terminal already shows and the name needed the room.
  it("keeps the face's sentence for a screen reader, the state, the tool, its argument and its live seconds", () => {
    const out = html(createElement(StageHeader, headerProps()));
    expect(out).toContain('<h2 class="ts-name">paycore</h2>');
    expect(out).not.toContain("ts-meta");
    expect(out).toContain('<span class="vis-hidden">working · Task · 3 subagents running · 7m 38s</span>');
  });

  it("says waiting with how long, beside the rail's alert glyph and no ping", () => {
    const out = html(createElement(StageHeader, headerProps({ status: { state: "waiting", phrase: "waiting", emphasis: "6m", tool: "Bash", arg: "git push" } })));
    // CHANGED ON PURPOSE: V4's Figma (Term header) draws "waiting 6m" in
    // one regular weight, the state colour doing the work; it was bold.
    expect(out).toContain("waiting 6m");
    expect(out).not.toContain("<b>");
    expect(out).toContain('data-glyph="waiting"');
    expect(out).not.toContain("ap-pulse");
    expect(out).not.toMatch(/blocked/i);
  });

  it("draws an ended session's way back after its state word, one button with the end bar's sentence as its tooltip", () => {
    // The keys bar that carried it is out in the window's status bar beside a
    // mouse, far from the pane, and a split's other pane has none: a frozen
    // Codex frame ("Please restart Codex") read as a pane nothing could be done with.
    const ended: StageStatus = { state: "ended", phrase: "ended", emphasis: "14m ago" };
    const onAction = vi.fn();
    const end = { sentence: "The session ended 14m ago. This is its last frame.", action: "Reopen here", onAction };
    const out = html(createElement(StageHeader, headerProps({ status: ended, canType: false, end })));
    expect(out).toMatch(/<span class="ts-meta-state">ended 14m ago<\/span><\/div><button type="button" class="btn ts-end-act" data-stage-land="true" title="The session ended 14m ago. This is its last frame.">Reopen here<\/button><\/div>/);
    expect(out, "never disabled: busy is said, not a dead control").not.toContain("disabled");
    press(button(StageHeader(headerProps({ status: ended, end })), "Reopen here"));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(html(createElement(StageHeader, headerProps({ status: ended, end: { ...end, busy: true } })))).toContain('aria-busy="true"');
    for (const none of [undefined, null]) {
      const plain = html(createElement(StageHeader, headerProps({ status: ended, end: none })));
      expect(plain, "no end handed in: nothing drawn").not.toContain("ts-end-act");
      expect(plain).not.toContain("data-stage-land");
    }
  });

  it("names the provider in words for a screen reader, where the model chip used to say it", () => {
    // V4's Term header has no model chip (the rail's row and the agent card
    // carry the model); the provider is still said, hidden from the eye.
    const out = html(createElement(StageHeader, headerProps()));
    expect(out).toContain('<span class="vis-hidden">Claude Code</span>');
    expect(html(createElement(StageHeader, headerProps({ provider: "codex" })))).toContain('<span class="vis-hidden">Codex</span>');
    expect(out).not.toContain("model-chip");
  });

  it("offers ⌨ only for a pane that takes keys, pressed while the pane has them", () => {
    const free = StageHeader(headerProps({ canType: false }));
    expect(button(free, "Type into the session")).toBeNull();
    const board = button(StageHeader(headerProps()), "Type into the session")!;
    expect(board.props["aria-pressed"]).toBe(false);
    const pane = button(StageHeader(headerProps({ keysOwner: "pane" })), "Type into the session")!;
    expect(pane.props["aria-pressed"]).toBe(true);
    expect(pane.props.title).toBe("Give the keys back to the board (Ctrl+Shift+X)");
  });

  it("keeps focus where it is when ⌨ is pressed, so the click still reads who had the keys", () => {
    // A mousedown that moved focus would blur the pane's textarea, hand the
    // keys to the board, and the click would then put them straight back.
    const keys = button(StageHeader(headerProps({ keysOwner: "pane" })), "Type into the session")!;
    const down = { preventDefault: vi.fn() };
    (keys.props.onMouseDown as (e: unknown) => void)(down);
    expect(down.preventDefault).toHaveBeenCalled();
  });

  it("promises nothing about a session when there is none behind the stage", () => {
    expect(button(StageHeader(headerProps({ nothingRunning: true })), CLOSE_EMPTY_LABEL)).not.toBeNull();
    expect(button(StageHeader(headerProps({ nothingRunning: true, takeover: true })), BACK_EMPTY_LABEL)).not.toBeNull();
    expect(CLOSE_EMPTY_LABEL + BACK_EMPTY_LABEL).not.toMatch(/keeps running/);
    const empty = html(createElement(TerminalStage, {
      show: { kind: "empty" }, geometry: stageGeometry({ appW: 1440, bodyH: 848, cellW: 8, cellH: 18, expanded: false, narrow: false, storedCols: null }),
      cell: ASSUMED_CELL, readToken: () => "", expanded: false, firstRun: false, asksWaiting: false,
      onClose: vi.fn(), onToggleExpand: vi.fn(), onFirstRunDone: vi.fn(), onNewSession: vi.fn(), onCols: vi.fn(), onColsReset: vi.fn(),
    } as TerminalStageProps));
    expect(empty).toContain(`aria-label="${CLOSE_EMPTY_LABEL}"`);
  });

  it("marks ✕ as the release chord's last landing, drawn in every state", () => {
    for (const over of [{}, { canType: false }, { takeover: true }, { expanded: true }]) {
      const close = one(StageHeader(headerProps(over)), el => el.type === "button" && el.props["data-stage-close"] === true);
      expect(close, JSON.stringify(over)).not.toBeNull();
    }
  });

  it("leads with ‹ Board in the takeover, with the same promise as ✕, and drops ⤢", () => {
    const tree = StageHeader(headerProps({ takeover: true }));
    expect(button(tree, BACK_LABEL)).not.toBeNull();
    expect(BACK_LABEL).toMatch(/keeps running/);
    expect(button(tree, "Give the Command Panel the width")).toBeNull();
    expect(button(StageHeader(headerProps()), "Give the Command Panel the width")).not.toBeNull();
    expect(button(StageHeader(headerProps({ expanded: true })), "Give the board its room back")).not.toBeNull();
  });

  it("names ⤢ full screen where it is — in the takeover too — and ⤡ by what it does", () => {
    expect(button(StageHeader(headerProps({ canFull: true })), FULL_LABEL)).not.toBeNull();
    expect(FULL_LABEL).toMatch(/Ctrl\+W/);
    expect(button(StageHeader(headerProps({ canFull: true, expanded: true, full: true })), FULL_LEAVE_LABEL)).not.toBeNull();
    // In the takeover there is no width to give, but full screen still helps.
    expect(button(StageHeader(headerProps({ takeover: true, canFull: true })), FULL_LABEL)).not.toBeNull();
    // Refused by the browser: the stage is only wide, and ⤡ says so.
    expect(button(StageHeader(headerProps({ canFull: true, expanded: true, full: false })), "Give the board its room back")).not.toBeNull();
  });

  it("keeps the pane's keys across ⤢, so typing carries on in the wider stage", () => {
    const expand = button(StageHeader(headerProps({ keysOwner: "pane" })), "Give the Command Panel the width")!;
    const down = { preventDefault: vi.fn() };
    (expand.props.onMouseDown as (e: unknown) => void)(down);
    expect(down.preventDefault).toHaveBeenCalled();
  });
});

describe("the body's state cards, each at the terminal's origin", () => {
  it("keeps the terminal's host drawn in every state, and marks it — and only it — as the pane", () => {
    for (const phase of [{ kind: "empty" }, { kind: "live", sizeOwner: "dock", readOnly: false }, { kind: "error", message: "x" }] as StagePhase[]) {
      const out = html(createElement(StageBody, bodyProps(phase)));
      expect(out, phase.kind).toMatch(/<div class="ts-host" data-terminal-panel=""/);
    }
    expect(html(createElement(StageBody, bodyProps({ kind: "live", sizeOwner: "dock", readOnly: false })))).toContain("data-shown");
    expect(html(createElement(StageBody, bodyProps({ kind: "attaching", reconnect: false })))).not.toContain("data-shown");
  });

  it("shows only the status line while attaching, and nothing over a reconnect's frozen frame", () => {
    // CHANGED ON PURPOSE: V4's Attaching state draws the glyph and "attaching…"
    // alone; the last line the board knew (the ghost prompt line) is gone.
    const attaching = html(createElement(StateCard, bodyProps({ kind: "attaching", reconnect: false })));
    expect(attaching).toContain("attaching…");
    expect(attaching).not.toContain("ts-ctx");
    expect(html(createElement(StateCard, bodyProps({ kind: "attaching", reconnect: true })))).toBe("");
  });

  it("draws a folder-gone line over an ended pane's kept frame: one line, the path on hover, a live region", () => {
    const gone = { kind: "folder-gone", cwd: "/w/paycore", code: "folder-missing", agent: "claude", sessionId: "s1", frame: true } as StagePhase;
    const note = { lead: "paycore is not there any more.", next: "Choose folder… starts a new session elsewhere; this conversation stays with its folder.", where: "/w/paycore" };
    const out = html(createElement(StageBody, bodyProps(gone, { frameNote: note })));
    expect(out).toContain('<p class="ts-frame-note" role="status" title="/w/paycore"><span class="ts-frame-note-lead">paycore is not there any more.</span> Choose folder… starts a new session elsewhere; this conversation stays with its folder.</p>');
    expect(out, "no card over the frame: the line and the end bar speak").not.toContain("ts-card");
    expect(html(createElement(StageBody, bodyProps(gone))), "no line unless the stage hands one (a phone's bar says it)").not.toContain("ts-frame-note");
    const css = sheetText().replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = /\.ts-frame-note \{([^}]*)\}/.exec(css)?.[1] ?? "";
    for (const decl of ["position: absolute", "top: 0", "white-space: nowrap", "overflow: hidden", "text-overflow: ellipsis"]) {
      expect(rule, decl).toContain(decl);
    }
  });

  it("says where a new session is starting", () => {
    expect(html(createElement(StateCard, bodyProps({ kind: "starting", agent: "claude", cwd: "/home/u/personal/ccdeck" }))))
      .toContain("Starting Claude Code in /home/u/personal/ccdeck");
  });

  it("prints no fact line on a card that cannot attach: the prompt, one paragraph, the actions", () => {
    // CHANGED ON PURPOSE (replaces the test that held the fact line's
    // ellipsis): V4's not-attachable states draw no such line, so the stage
    // does not print the board's fact, long or short.
    const target = { kind: "C" as const, label: "Ended.", adoptable: true };
    const fact = "Claude Code · /home/u/scratch/layout/ws/data-pipeline-with-a-long-name";
    const out = html(createElement(StateCard, bodyProps({ kind: "not-attachable", target, stillRunning: false, busy: false }, { context: { prompt: "Add rate limiting", fact } })));
    expect(out).not.toContain(fact);
    expect(out).not.toContain("ts-fact");
    expect(out).toContain("Add rate limiting");
    const css = sheetText();
    expect(css).not.toMatch(/\.ts-fact/);
  });

  it("offers Reopen here for case C with the deck's own sentence, and answers its 409 in place", () => {
    const target = { kind: "C" as const, label: "This session was started outside the deck, so there is no pane to attach to.", adoptable: true };
    const props = bodyProps({ kind: "not-attachable", target, stillRunning: false, busy: false });
    const out = html(createElement(StateCard, props));
    expect(out).toContain(target.label);
    expect(out).toContain("Refactor mailbox controller");
    // CHANGED ON PURPOSE: no fact line ("... running in another terminal").
    expect(out).not.toContain("running in another terminal");
    expect(out).toContain('class="btn primary"');
    const tree = StateCard(props);
    press(button(tree, "Reopen here"));
    expect(props.onAdopt).toHaveBeenCalled();
    press(button(tree, "Not now"));
    expect(props.onNotNow).toHaveBeenCalled();

    const refused = html(createElement(StateCard, bodyProps({ kind: "not-attachable", target, stillRunning: true, busy: false })));
    expect(refused).toContain(en["board.stage.elsewhere.running"]);
    // One paragraph, not the case's label with a note stacked under it.
    expect(refused).not.toContain(target.label);
    expect(refused).not.toContain("ts-note");
    expect(refused).not.toContain("btn primary");
    // CHANGED ON PURPOSE (#97): no Check again. The stage looks again on its
    // own while the card is up, and a press could only ask the same question.
    expect(refused).not.toContain("Check again");
    const refusedTree = StateCard(bodyProps({ kind: "not-attachable", target, stillRunning: true, busy: false }));
    // The sentence names Reopen here as what follows; no such button yet.
    expect(button(refusedTree, "Reopen here")).toBeNull();
    expect(button(refusedTree, "Not now")?.props["data-stage-land"]).toBe(true);
    expect(html(createElement(StateCard, bodyProps({ kind: "not-attachable", target: { ...target, adoptable: false }, stillRunning: false, busy: false }))))
      .not.toContain("Reopen here");
  });

  it("says a conversation held after this pane's Reopen here is held, with a new session beside Not now", () => {
    const target = { kind: "C" as const, label: "Running in another terminal.", adoptable: true };
    const onStartNew = vi.fn();
    for (const [agent, key] of [["codex", "board.stage.held.codex"], ["claude", "board.stage.held.claude"]] as const) {
      const props = bodyProps({ kind: "not-attachable", target, stillRunning: true, busy: false, held: agent }, { onStartNew, startNewTip: "tip" });
      const out = html(createElement(StateCard, props));
      expect(out, agent).toContain(en[key]);
      expect(out, `${agent}: not "quit it in that terminal"`).not.toContain(en["board.stage.elsewhere.running"]);
      expect(out, agent).not.toContain("btn primary");
      const tree = StateCard(props);
      expect(button(tree, "Reopen here"), agent).toBeNull();
      expect(button(tree, "Not now")?.props["data-stage-land"], `${agent}: the safe button takes focus`).toBe(true);
      press(button(tree, "Start new session here"));
    }
    expect(onStartNew, "a new session only on its press").toHaveBeenCalledTimes(2);
    // A card this pane's Reopen here did not lead to keeps its words and buttons.
    const plain = bodyProps({ kind: "not-attachable", target, stillRunning: true, busy: false }, { onStartNew });
    expect(button(StateCard(plain), "Start new session here")).toBeNull();
    expect(html(createElement(StateCard, plain))).toContain(en["board.stage.elsewhere.running"]);
  });

  it("guides a Claude handoff and keeps waiting when the old process exits", () => {
    const toggle = vi.fn();
    const target = { kind: "C" as const, label: "External session", adoptable: true };
    const external = { kind: "not-attachable" as const, target, stillRunning: true, busy: false };
    const offer = StateCard(bodyProps(external, { handoff: { moving: false, toggle } }));
    press(button(offer, "Move session here"));
    expect(toggle).toHaveBeenCalledOnce();

    const ended = { ...external, target: { ...target, kind: "gone" as const }, stillRunning: false };
    const pending = bodyProps(ended, { handoff: { moving: true, toggle } });
    expect(html(createElement(StateCard, pending))).toContain(en["board.stage.handoff.waiting"]);
    const waiting = StateCard(pending);
    expect(button(waiting, "Reopen here")).toBeNull();
    press(button(waiting, "Cancel"));
    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it("offers the Claude handoff only where the server said the move can be made", () => {
    // Without a handoff prop the card has no move button: the stage passes one
    // only after its check (POST /api/terminal/background with check: true,
    // terminal-background-check.test.ts) answered movable for this session.
    const target = { kind: "C" as const, label: "External session", adoptable: true };
    const external = { kind: "not-attachable" as const, target, stillRunning: true, busy: false };
    expect(button(StateCard(bodyProps(external)), "Move session here")).toBeNull();
    // With the move offered, the card says ccdeck can move it, not "quit it
    // there and Reopen here"; without it, the card keeps that instruction.
    const offered = html(createElement(StateCard, bodyProps(external, { handoff: { moving: false, toggle: vi.fn() } })));
    expect(offered).toContain(en["board.stage.handoff.offer"]);
    expect(offered).not.toContain(en["board.stage.elsewhere.running"]);
    const plain = html(createElement(StateCard, bodyProps(external)));
    expect(plain).toContain(en["board.stage.elsewhere.running"]);
    expect(plain).not.toContain(en["board.stage.handoff.offer"]);
    const stage = withoutComments(readFileSync(fileURLToPath(new URL("../components/terminal/TerminalStage.tsx", import.meta.url)), "utf8"));
    expect(stage).toMatch(/cwd: handoffCwd, check: true \}/);
    expect(stage).toMatch(/if \(movable === true\) setMovableFor\(claudeSource\);/);
    // A later no takes back an earlier yes.
    expect(stage).toMatch(/else setMovableFor\(was => was === claudeSource \? null : was\);/);
    expect(stage).toMatch(/const handoffShown = couldMove && \(movableFor === claudeSource \|\| moving \|\| handoffStopped !== undefined\);/);
    expect(stage).toMatch(/handoff=\{handoffShown \? \{/);
  });

  it("says a Ghostty too old to hand over is the limit as soon as the check answers, before any press", () => {
    // Ghostty 1.3 lists terminals but not their pid and tty: the check answers
    // movable false with that reason, and the card shows the limit and the way
    // by hand with no Move button, instead of a button that can only fail.
    const stage = withoutComments(readFileSync(fileURLToPath(new URL("../components/terminal/TerminalStage.tsx", import.meta.url)), "utf8"));
    expect(stage).toMatch(/const \{ movable, reason \} = await response\.json\(\)/);
    expect(stage).toMatch(/if \(movable !== true && reason === "ghostty-unsupported"\) \{\s*setHandoffIssue\(was => was\?\.source === claudeSource \? was : \{ source: claudeSource, reason: "ghostty-unsupported" \}\);/);
    const target = { kind: "C" as const, label: "External session", adoptable: true };
    const external = { kind: "not-attachable" as const, target, stillRunning: true, busy: false };
    const props = bodyProps(external, { handoff: { moving: false, reason: "ghostty-unsupported", toggle: vi.fn(), lookAgain: vi.fn() } });
    const out = html(createElement(StateCard, props));
    expect(out).toContain(en["board.stage.handoff.unsupported"]);
    expect(out).toContain(en[HANDOFF_MANUAL_MSG]);
    expect(button(StateCard(props), "Move session here")).toBeNull();
  });

  it("says why a move did not happen, in one sentence per reason, with the way by hand", () => {
    const target = { kind: "C" as const, label: "External session", adoptable: true };
    const external = { kind: "not-attachable" as const, target, stillRunning: true, busy: false };
    const reasons = Object.keys(HANDOFF_REASON_MSG) as HandoffReason[];
    expect(reasons.sort()).toEqual(["already-sent", "automation-denied", "claude-not-ready", "continuation-timeout", "failed", "ghostty-unsupported", "surface-changed"]);
    for (const reason of reasons.filter(r => r !== "already-sent")) {
      const props = bodyProps(external, { handoff: { moving: false, reason, toggle: vi.fn(), lookAgain: vi.fn() } });
      const out = html(createElement(StateCard, props));
      // As markup: "Privacy & Security" is drawn "&amp;".
      expect(out, reason).toContain(en[HANDOFF_REASON_MSG[reason]].replace(/&/g, "&amp;"));
      expect(out, reason).toContain(en[HANDOFF_MANUAL_MSG]);
      expect(out, `${reason}: not the offer`).not.toContain(en["board.stage.handoff.offer"]);
      const tree = StateCard(props);
      // Press again where it can help; never where this Ghostty cannot do it,
      // or after the move went and only its arrival is missing.
      const again = reason !== "ghostty-unsupported" && reason !== "continuation-timeout";
      expect(button(tree, "Move session here") !== null, reason).toBe(again);
      expect(button(tree, en[HANDOFF_LOOK_AGAIN_MSG]) !== null, reason).toBe(reason === "continuation-timeout");
    }
    expect(en[HANDOFF_REASON_MSG["ghostty-unsupported"]]).toMatch(/Ghostty 1\.4 or later/);
    expect(en[HANDOFF_REASON_MSG["automation-denied"]]).toMatch(/Privacy & Security → Automation/);
    // The server's reasons, and anything else, read as the card's.
    expect(handoffReason("automation-denied")).toBe("automation-denied");
    for (const other of ["not-mac", "not-ghostty", "toString", undefined, 7]) expect(handoffReason(other)).toBe("failed");
  });

  it("looks again for a move that was sent, and only waits, never sends, while one already went", () => {
    const toggle = vi.fn(), lookAgain = vi.fn();
    const target = { kind: "C" as const, label: "External session", adoptable: true };
    const external = { kind: "not-attachable" as const, target, stillRunning: true, busy: false };
    const late = StateCard(bodyProps(external, { handoff: { moving: false, reason: "continuation-timeout", toggle, lookAgain } }));
    press(button(late, en[HANDOFF_LOOK_AGAIN_MSG]));
    expect(lookAgain).toHaveBeenCalledOnce();
    expect(toggle).not.toHaveBeenCalled();
    // Claude has left Ghostty: Reopen here leads, Look again stays beside it.
    const gone = { ...external, target: { ...target, kind: "gone" as const }, stillRunning: false };
    const left = StateCard(bodyProps(gone, { handoff: { moving: false, reason: "continuation-timeout", toggle, lookAgain } }));
    expect(button(left, "Reopen here")?.props.className).toBe("btn primary");
    expect(button(left, en[HANDOFF_LOOK_AGAIN_MSG])?.props.className).toBe("btn");
    // Already sent, from another press or tab: the card waits, with Cancel.
    const sent = bodyProps(external, { handoff: { moving: true, reason: "already-sent", toggle, lookAgain } });
    const out = html(createElement(StateCard, sent));
    expect(out).toContain(en[HANDOFF_REASON_MSG["already-sent"]]);
    expect(out).not.toContain(en["board.stage.handoff.waiting"]);
    expect(button(StateCard(sent), "Cancel")).not.toBeNull();
    expect(button(StateCard(sent), en[HANDOFF_LOOK_AGAIN_MSG])).toBeNull();
  });

  it("asks the server why, waits again without sending again, and tells a slow arrival from a failure", () => {
    const stage = withoutComments(readFileSync(fileURLToPath(new URL("../components/terminal/TerminalStage.tsx", import.meta.url)), "utf8"));
    expect(stage).toMatch(/const reason = handoffReason\(said\);/);
    expect(stage).toMatch(/reason: handoffSent\.current === claudeSource \? "continuation-timeout" : "failed"/);
    // Look again restarts the wait for the continued session and posts nothing.
    const look = stage.slice(stage.indexOf("const lookAgain = () => {"), stage.indexOf("};", stage.indexOf("const lookAgain = () => {")));
    expect(look).toContain("setHandoffFrom(claudeSource);");
    expect(look).not.toContain("fetch(");
  });

  it("says what a session outside the deck is doing there and how to bring it here, by the board's state (#97)", () => {
    const target = { kind: "C" as const, label: "This session was started outside the deck, so there is no pane to attach to.", adoptable: true };
    const phase: StagePhase = { kind: "not-attachable", target, stillRunning: true, busy: false };
    const said = (boardState: StageBodyProps["boardState"]) => html(createElement(StateCard, bodyProps(phase, { boardState })));
    // The list says Done / your turn: the card agrees, and says it has not ended.
    expect(said("idle")).toContain(en["board.stage.elsewhere.idle"]);
    expect(en["board.stage.elsewhere.idle"]).toMatch(/^Its reply is done, but the session is still open: it is waiting for you in a terminal outside ccdeck\. /);
    expect(said("ready")).toContain(en["board.stage.elsewhere.idle"]);
    expect(said("waiting")).toContain(en["board.stage.elsewhere.waiting"]);
    expect(said("working")).toContain(en["board.stage.elsewhere.working"]);
    expect(said(null)).toContain(en["board.stage.elsewhere.running"]);
    for (const key of ["idle", "waiting", "working", "running"]) {
      // Every one says how: quit it there, and Reopen here follows on its own.
      expect(en[`board.stage.elsewhere.${key}`]).toContain("To continue it here, quit it in that terminal. ccdeck sees that on its own and offers Reopen here, with the same conversation.");
      expect(en[`board.stage.elsewhere.${key}`]).not.toMatch(/check again/i);
    }
    expect(said("idle")).toContain('role="status"');
    expect(said("idle")).toContain("Refactor mailbox controller");
  });

  it("on Windows, a session the deck cannot reach keeps its own sentence even while it still runs (#97)", () => {
    const target = { kind: "C" as const, label: "x", adoptable: true, provenance: "panel" as const };
    const out = html(createElement(StateCard, bodyProps({ kind: "not-attachable", target, stillRunning: true, busy: false }, { windows: true, boardState: "idle" })));
    expect(out).toContain(LAUNCHED_UNREACHABLE);
    expect(out).not.toContain(en["board.stage.elsewhere.idle"]);
    const unsure = html(createElement(StateCard, bodyProps({ kind: "not-attachable", target: { ...target, provenance: "unknown" }, stillRunning: true, busy: false }, { windows: true })));
    expect(unsure).toContain(PROVENANCE_UNKNOWN);
    expect(unsure).not.toContain("Reopen here");
  });

  it("on Windows, says a session this deck launched and cannot reach is its own launch, not ended, with no Reopen here", () => {
    const target = { kind: "C" as const, label: "This session was started outside the deck, so there is no pane to attach to.", adoptable: true };
    const phase: StagePhase = { kind: "not-attachable", target, stillRunning: false, busy: false };
    const ours = bodyProps(phase, { windows: true, launched: true });
    const out = html(createElement(StateCard, ours));
    expect(out).toContain(LAUNCHED_UNREACHABLE);
    expect(LAUNCHED_UNREACHABLE).toBe("This session was started from the Command Panel, but this deck cannot reach it: it may be running under another Windows sign-in, or its owner cannot be verified from here. It has not been ended.");
    expect(out).not.toContain(target.label);
    expect(out).not.toContain("Reopen here");
    expect(out).not.toMatch(/has ended|tmux/);
    const tree = StateCard(ours);
    press(button(tree, "Not now"));
    expect(ours.onNotNow).toHaveBeenCalled();
    expect(launchedUnreachable(target, { windows: true, launched: true })).toBe(true);

    // No launch record, or not Windows: the deck's own sentence and Reopen here, as before.
    for (const over of [{ windows: true }, { windows: true, launched: false }, { launched: true }, {}]) {
      const said = html(createElement(StateCard, bodyProps(phase, over)));
      expect(said, JSON.stringify(over)).toContain(target.label);
      expect(said, JSON.stringify(over)).toContain("Reopen here");
      expect(said, JSON.stringify(over)).not.toContain(LAUNCHED_UNREACHABLE);
    }
    // Only case C: a launched session that has gone is still said to be gone.
    const gone = { kind: "gone" as const, label: "This session has ended.", adoptable: true };
    expect(launchedUnreachable(gone, { windows: true, launched: true })).toBe(false);
  });

  it("after a reload, tells the three cases apart from the deck's record: its launch, outside the deck, or cannot tell (F6-R)", () => {
    const label = "This session was started outside the deck, so there is no pane to attach to.";
    const card = (provenance: "panel" | "external" | "unknown" | undefined, over: Record<string, unknown> = { windows: true }) => {
      const target = { kind: "C" as const, label, adoptable: true, ...(provenance ? { provenance } : {}) };
      const phase: StagePhase = { kind: "not-attachable", target, stillRunning: false, busy: false };
      return { target, out: html(createElement(StateCard, bodyProps(phase, over))) };
    };

    // The tab that launched it is gone (no `launched`): the deck's record says it was the panel's.
    const panel = card("panel");
    expect(panel.out).toContain(LAUNCHED_UNREACHABLE);
    expect(panel.out).not.toContain(label);
    expect(panel.out).not.toContain("Reopen here");
    expect(launchedUnreachable(panel.target, { windows: true })).toBe(true);
    expect(provenanceUnknown(panel.target, { windows: true })).toBe(false);

    // Genuinely outside the deck: its own sentence, and Reopen here as before.
    const external = card("external");
    expect(external.out).toContain(label);
    expect(external.out).toContain("Reopen here");
    expect(external.out).not.toContain(LAUNCHED_UNREACHABLE);
    expect(external.out).not.toContain(PROVENANCE_UNKNOWN);

    // The deck cannot tell: neither claim, nothing ended, and no Reopen here (it fails closed).
    const unknown = card("unknown");
    expect(unknown.out).toContain(PROVENANCE_UNKNOWN);
    expect(PROVENANCE_UNKNOWN).toBe("This deck cannot reach this session, and cannot tell whether it was started from the Command Panel: it may be running under another Windows sign-in or in a terminal outside the deck. It has not been ended.");
    expect(unknown.out).not.toContain(label);
    expect(unknown.out).not.toContain(LAUNCHED_UNREACHABLE);
    expect(unknown.out).not.toContain("Reopen here");
    expect(unknown.out).not.toMatch(/has ended/);
    expect(provenanceUnknown(unknown.target, { windows: true })).toBe(true);

    // This tab's own launch outranks a record that cannot tell.
    const launchedHere = card("unknown", { windows: true, launched: true });
    expect(launchedHere.out).toContain(LAUNCHED_UNREACHABLE);
    expect(provenanceUnknown(launchedHere.target, { windows: true, launched: true })).toBe(false);

    // Off Windows the deck's own sentence stands whatever the record says; and a
    // target with no provenance (an older answer) reads as before.
    for (const provenance of ["panel", "external", "unknown", undefined] as const) {
      const off = card(provenance, {});
      expect(off.out, String(provenance)).toContain(label);
      expect(off.out, String(provenance)).toContain("Reopen here");
    }
    expect(card(undefined).out).toContain(label);
    expect(card(undefined).out).toContain("Reopen here");

    // Only case C.
    for (const provenance of ["panel", "unknown"] as const) {
      const gone = { kind: "gone" as const, label: "This session has ended.", adoptable: true, provenance };
      expect(launchedUnreachable(gone, { windows: true })).toBe(false);
      expect(provenanceUnknown(gone, { windows: true })).toBe(false);
    }
  });

  it("states tmux missing as a fact with the line that installs it, and checks again on request", () => {
    const props = bodyProps({ kind: "tmux-missing", reason: "missing", install: "sudo apt install tmux", busy: false });
    const out = html(createElement(StateCard, props));
    expect(out).toContain("tmux · not found on this machine");
    // CHANGED ON PURPOSE: V4's command box has no "$ " in front of the line.
    expect(out).toMatch(/<code title="sudo apt install tmux">sudo apt install tmux<\/code>/);
    expect(out).not.toContain("ts-prompt");
    expect(out).not.toContain("btn primary");
    expect(out).toContain('aria-label="Copy the command"');
    press(button(StateCard(props), "Check again"));
    expect(props.onRetry).toHaveBeenCalled();
    // Busy, not disabled: a press never disables its own control (#620), so
    // focus stays on it; it says so, and the hook refuses the second press.
    const busy = button(StateCard(bodyProps({ kind: "tmux-missing", reason: "missing", busy: true })), "Checking…")!;
    expect(busy.props["aria-busy"]).toBe(true);
    expect(busy.props.disabled).toBeUndefined();
    expect(tmuxFact("too-old")).toMatch(/older than 3\.2/);
  });

  it("draws the engine's state with its sentence, checking again in place, and only Not now where there is nothing to check", () => {
    // CHANGED ON PURPOSE (V4's engine install card):
    // a state the engine names is drawn by the EngineCard, which reads the
    // deck's install status and offers Install, progress and its fixes. The
    // card it drew before is handed to it as `plain`, and it still stands
    // wherever the deck cannot say (an older deck, the status route off), so
    // that card's words and buttons are checked here unchanged.
    const sentence = "The Command Panel's engine is not installed on this machine.";
    const props = bodyProps({ kind: "error", message: sentence, code: "not-installed", busy: false });
    const card = StateCard(props) as unknown as Drawn;
    expect(card.type, "the engine's own card").toBe(EngineCard);
    expect(card.props.code).toBe("not-installed");
    expect(card.props.onRetry).toBe(props.onRetry);
    expect(card.props.onNotNow).toBe(props.onNotNow);
    const plain = card.props.plain;
    expect(textOf(plain)).toContain(sentence);
    expect(all(plain, el => el.type === "button").map(b => textOf(b))).toEqual(["Check again", "Not now"]);
    press(button(plain, "Check again"));
    expect(props.onRetry).toHaveBeenCalled();
    const busyCard = StateCard(bodyProps({ kind: "error", message: sentence, code: "not-installed", busy: true })) as unknown as Drawn;
    expect(busyCard.props.busy).toBe(true);
    const busy = button(busyCard.props.plain, "Checking…")!;
    expect(busy.props["aria-busy"]).toBe(true);
    expect(busy.props.disabled, "busy, never disabled (#620)").toBeUndefined();

    const elsewhere = (StateCard(bodyProps({ kind: "error", message: "The Command Panel is not available on this platform yet.", code: "unsupported", busy: false })) as unknown as Drawn).props.plain;
    const buttons = all(elsewhere, el => el.type === "button");
    expect(buttons.map(b => textOf(b)), "nothing to check on a platform with no panel").toEqual(["Not now"]);
    expect(buttons[0].props["data-stage-land"], "and the keys land on it").toBe(true);

    // Any other failure keeps FP-01's Try again.
    expect(all(StateCard(bodyProps({ kind: "error", message: "The deck did not answer." })), el => el.type === "button").map(b => textOf(b)))
      .toEqual(["Try again", "Not now"]);
  });

  it("draws a launch the engine refused as the engine's sentence with Try again, nothing of tmux", () => {
    for (const sentence of Object.values(ENGINE_SAID)) {
      const card = StateCard(bodyProps({ kind: "error", message: sentence }));
      expect(textOf(card)).toContain(sentence);
      expect(all(card, el => el.type === "button").map(b => textOf(b)), "a way back, and no Check again that loops").toEqual(["Try again", "Not now"]);
      // Nothing but the engine's own words: no tmux card, no install line of the card's own.
      const rest = html(createElement(StateCard, bodyProps({ kind: "error", message: sentence }))).split(sentence).join("");
      for (const word of ["tmux", "Install", "Check again"]) expect(rest, `${word}: ${sentence}`).not.toContain(word);
    }
  });

  it("CCD-42: a start refused `full` draws the sessions screen, for a new session and for a Reopen here alike, with Try again and Not now", () => {
    for (const reopen of [false, true]) {
      const props = bodyProps({ kind: "error", message: ENGINE_SAID.full, full: true, ...(reopen ? { reopen: true } : {}) }, { sessionFacts: () => null });
      const card = StateCard(props) as unknown as Drawn;
      const screen = one(card, el => el.type === FullSessions);
      expect(screen, `reopen=${reopen}: the sessions screen`).not.toBeNull();
      expect(screen!.props.onRetry, "the stage's Try again is the one retry an End asks for").toBe(props.onRetry);
      expect(screen!.props.facts).toBe(props.sessionFacts);
      expect(all(screen, el => el.type === "button").map(b => textOf(b)), "Try again and Not now stay").toEqual(["Try again", "Not now"]);
      // Not the engine's sentence twice, and none of the Reopen card's own words: one calm screen.
      expect(textOf(card)).not.toContain(ENGINE_SAID.full);
      expect(textOf(card)).not.toContain(en["board.stage.reopenFailed"] ?? "\u0000");
      press(button(screen, "Try again"));
      expect(props.onRetry).toHaveBeenCalledTimes(1);
      press(button(screen, "Not now"));
      expect(props.onNotNow).toHaveBeenCalledTimes(1);
    }
  });

  it("CCD-42: a busy retry keeps the screen, says it is working, and hands that down", () => {
    const card = StateCard(bodyProps({ kind: "error", message: ENGINE_SAID.full, full: true, busy: true })) as unknown as Drawn;
    expect(one(card, el => el.type === FullSessions)!.props.busy).toBe(true);
  });

  it("says the deck is fetching its own tmux, what that means, and lets the stage be left meanwhile", () => {
    const props = bodyProps({ kind: "tmux-installing" });
    const out = html(createElement(StateCard, props));
    expect(out).toContain("tmux · setting up");
    expect(out).toContain("nothing is installed on the system");
    const buttons = all(StateCard(props), el => el.type === "button");
    expect(buttons.map(b => textOf(b))).toEqual(["Not now"]);
    press(buttons[0]);
    expect(props.onNotNow).toHaveBeenCalled();
  });

  it("shows how far the download has got: a bar that fills, then the check", () => {
    const bar = (progress?: Parameters<typeof setupShare>[0]) => {
      const el = all(StateCard(bodyProps({ kind: "tmux-installing", ...(progress ? { progress } : {}) })), e => e.props?.role === "progressbar")[0];
      const fill = all(el, e => e.type === "i")[0];
      return { el, fill };
    };
    // Before the deck has said: a segment that travels, and no number to read.
    const first = bar();
    expect(first.el.props["aria-label"]).toBe("Fetching tmux");
    expect(first.el.props["data-unknown"]).toBe(true);
    expect(first.el.props["aria-valuenow"]).toBeUndefined();
    expect(first.el.props["aria-valuetext"]).toBe("Starting the download…");
    expect(first.fill.props.style).toBeUndefined();

    const half = bar({ stage: "downloading", received: 550_000, total: 1_100_000 });
    expect(half.el.props["data-unknown"]).toBeUndefined();
    expect(half.el.props["aria-valuenow"]).toBe(50);
    expect(half.el.props["aria-valuetext"]).toBe("0.6 of 1.1 MB");
    expect(half.fill.props.style).toEqual({ transform: "scaleX(0.5)" });
    expect(html(createElement(StateCard, bodyProps({ kind: "tmux-installing", progress: { stage: "downloading", received: 550_000, total: 1_100_000 } }))))
      .toContain("0.6 of 1.1 MB");

    const checking = bar({ stage: "checking" });
    expect(checking.el.props["aria-valuenow"]).toBe(100);
    expect(checking.el.props["aria-valuetext"]).toBe("Checking the build…");

    // No size given: the bytes, and the travelling segment.
    expect(setupShare({ stage: "downloading", received: 300_000, total: null })).toBeNull();
    expect(setupLine({ stage: "downloading", received: 300_000, total: null })).toBe("0.3 MB");
    expect(setupShare({ stage: "downloading", received: 2_000, total: 1_000 }), "never past full").toBe(1);
  });

  it("says why the deck's own tmux is not there before the install line, when it tried", () => {
    const out = html(createElement(StateCard, bodyProps({
      kind: "tmux-missing", reason: "missing", install: "sudo apt install tmux", download: "download_failed", busy: false,
    })));
    expect(out).toContain(downloadNote("download_failed"));
    expect(out.indexOf("could not download"), "the why comes first").toBeLessThan(out.indexOf("sudo apt install tmux"));
    expect(html(createElement(StateCard, bodyProps({ kind: "tmux-missing", reason: "missing", busy: false }))))
      .not.toContain('class="ts-note"');
    expect(downloadNote("checksum_mismatch")).toMatch(/not the build this deck trusts/);
    expect(downloadNote("does_not_run")).toMatch(/would not run/);
    expect(downloadNote("something new")).toBe("The deck could not set up its own tmux.");
    // Its build is in place and the engine still finds no tmux it can use (terminal-routes.mjs' withOwnTmux).
    expect(downloadNote("not_used")).toBe("The deck could not set up its own tmux.");
  });

  it("gives the empty stage New session as its only action", () => {
    const props = bodyProps({ kind: "empty" });
    const tree = StateCard(props);
    const buttons = all(tree, el => el.type === "button");
    expect(buttons.map(b => textOf(b))).toEqual(["New session"]);
    press(buttons[0]);
    expect(props.onNewSession).toHaveBeenCalledWith(EMPTY_NEW_SESSION_ID);
    expect(html(createElement(StateCard, props))).toContain("Click a session on the board to watch it here, or start a new one.");
  });

  it("never draws an empty black box: every state without a frame says something", () => {
    const phases: StagePhase[] = [
      { kind: "empty" }, { kind: "attaching", reconnect: false }, { kind: "starting", agent: "codex", cwd: "/w" },
      { kind: "not-attachable", target: { kind: "gone", label: "This session has ended.", adoptable: true }, stillRunning: false, busy: false },
      { kind: "tmux-installing" }, { kind: "tmux-missing", reason: "too-old", busy: false },
      { kind: "error", message: "The deck did not answer." },
      { kind: "error", message: "The Command Panel's engine is not installed on this machine.", code: "not-installed", busy: false },
      { kind: "error", message: "The Command Panel is not available on this platform yet.", code: "unsupported", busy: false },
    ];
    // CHANGED ON PURPOSE (V4's engine install card): an engine state is the EngineCard,
    // whose own words come from the deck's status; the card it falls back to
    // must still say something.
    const words = (el: unknown) => {
      const d = el as Drawn;
      return d && d.type === EngineCard ? textOf(d.props.plain) : textOf(el);
    };
    for (const phase of phases) expect(words(StateCard(bodyProps(phase))).trim(), phase.kind).not.toBe("");
  });
});

describe("the keys bar", () => {
  it("says the board has the keys, with its keys, and offers to type here", () => {
    const out = html(createElement(KeysBar, barProps()));
    expect(out).toContain('data-owner="board"');
    expect(out).toContain("Keys on the board");
    // CHANGED ON PURPOSE: V4's Figma (keys bar) draws one key cap "j k",
    // not two.
    expect(out).toMatch(/<kbd class="kbd">j k<\/kbd> sessions/);
    expect(out).toContain("next ask");
    const props = barProps();
    press(button(KeysBar(props), "type here"));
    expect(props.onTypeHere).toHaveBeenCalled();
    expect(html(createElement(KeysBar, barProps({ canType: false, asksWaiting: false })))).not.toMatch(/type here|next ask/);
  });

  it("does not claim the keys reach the session while the pane reconnects", () => {
    const out = html(createElement(KeysBar, barProps({ owner: "pane", reconnecting: true })));
    // CHANGED ON PURPOSE: the sentence is V4's Figma (the keys bar),
    // with a full stop and a capital, not "— nothing typed now is sent".
    expect(out).toContain("Reconnecting to paycore. Nothing typed now is sent.");
    expect(out).not.toContain("Typing into");
  });

  it("leaves out j k in the takeover, where there is no navigator to step through", () => {
    expect(html(createElement(KeysBar, barProps({ takeover: true })))).not.toMatch(/sessions<\/span>/);
    expect(html(createElement(KeysBar, barProps({ takeover: true })))).toContain("Keys on the board");
  });

  it("says what the pane refused, in place of the hints, until it is cleared", () => {
    const out = html(createElement(KeysBar, barProps({ owner: "pane", notice: "That paste is over 1 MB." })));
    expect(out).toContain("That paste is over 1 MB.");
    expect(out).not.toContain("Typing into");
    expect(html(createElement(KeysBar, barProps({ owner: "pane", notice: null })))).toContain("Typing into");
  });

  it("says who is being typed into and how to give the keys back, and leaves Esc out of the hints", () => {
    const out = html(createElement(KeysBar, barProps({ owner: "pane" })));
    expect(out).toContain('data-owner="pane"');
    // CHANGED ON PURPOSE: the label is one phrase in --text (V4's Figma); the
    // name is no longer set apart in a span of its own.
    expect(out).toContain('<span class="ts-label" data-strong="true">Typing into paycore</span>');
    expect(out).not.toContain("Esc");
    expect(out).not.toContain("goes to the session");
    expect(out).toMatch(/<kbd class="kbd" aria-hidden="true">Ctrl\+Shift\+X<\/kbd><span class="kbd-spoken">Control Shift X<\/span> back to the board/);
  });

  it("carries the first-run line, so it never costs the terminal a row", () => {
    const props = barProps({ firstRun: true });
    const out = html(createElement(KeysBar, props));
    expect(out).toContain("Typing goes to the session");
    expect(out).toContain("closes the Command Panel; the session keeps running");
    press(button(KeysBar(props), "Got it"));
    expect(props.onFirstRunDone).toHaveBeenCalled();
  });

  it("says the first-run line whole without its key names, for a fingertip", () => {
    // On a phone the coarse-pointer sheet drops the bar's key chips, and the
    // line read "Typing goes to the session, included. closes the Command
    // Panel…". The clause that names Esc is its own element, so it goes
    // whole (the sheet's side is "the keys bar under a fingertip"); ✕, the
    // header's control, is plain text in the sentence.
    // CHANGED ON PURPOSE: the line is V4's Figma (keys bar): ", Esc
    // included" with a comma where it had a dash.
    const out = html(createElement(KeysBar, barProps({ owner: "pane", firstRun: true })));
    // CHANGED ON PURPOSE: the sentence carries its whole text as a title (the
    // status bar cuts it with an ellipsis on a narrow window).
    const line = out.match(/<span class="ts-first"[^>]*>([\s\S]*?)<\/span><button/)?.[1];
    expect(line, "the sentence is its own element, before Got it").toBeTruthy();
    const words = (s: string) => s.replace(/<[^>]+>/g, "");
    // CHANGED ON PURPOSE (first use of the terminal pane): the clause names the
    // release chord too. While the line is up the bar's "Typing into …" and
    // its chord are not drawn, and the status bar's hints are hidden behind
    // the keys bar, so a newcomer told that Esc goes to the session read no
    // way back. Under a fingertip it goes whole with Esc, as before.
    expect(words(line!)).toBe("Typing goes to the session — Ctrl+Shift+X gives the keys back. ✕ closes the Command Panel; the session keeps running.");
    const keys = line!.match(/<span class="ts-first-keys">([\s\S]*?)<\/span>/)?.[0];
    expect(keys && words(keys)).toBe(" — Ctrl+Shift+X gives the keys back");
    expect(words(line!.replace(keys!, ""))).toBe("Typing goes to the session. ✕ closes the Command Panel; the session keeps running.");
    // CHANGED ON PURPOSE: V4's first-run line is one plain sentence, no key chips.
    expect(line).not.toContain("<kbd");
    expect(out.indexOf(">Got it</button>"), "Got it follows the sentence").toBeGreaterThan(out.indexOf("keeps running."));
  });

  it("titles the first-run line with the whole sentence, which the status bar may cut with an ellipsis", () => {
    // At 641 px the status bar has room for part of the line on one line; the
    // rest is cut with "…" (status-bar.css), so the whole sentence is the
    // title, the Esc clause and the ✕ clause of the place included.
    const title = (props: Partial<KeysBarProps>) => {
      const out = html(createElement(KeysBar, barProps({ owner: "pane", firstRun: true, ...props })));
      const m = out.match(/<span class="ts-first" title="([^"]*)">([\s\S]*?)<\/span><button/);
      expect(m, "the sentence has a title").toBeTruthy();
      // The title says exactly what the line says.
      expect(m![1].replace(/&amp;/g, "&")).toBe(m![2].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&"));
      return m![1];
    };
    expect(title({})).toBe("Typing goes to the session — Ctrl+Shift+X gives the keys back. ✕ closes the Command Panel; the session keeps running.");
    expect(title({ workspace: true })).toBe("Typing goes to the session — Ctrl+Shift+X gives the keys back. ✕ empties the pane; the session keeps running.");
    expect(title({ workspace: true, tabbed: true })).toBe("Typing goes to the session — Ctrl+Shift+X gives the keys back. ✕ closes the tab; the session keeps running.");
  });

  it("turns into the end bar for a finished session, with Reopen here", () => {
    const onAction = vi.fn();
    const props = barProps({ end: { sentence: "The session ended 14m ago. This is its last frame.", action: "Reopen here", onAction } });
    const out = html(createElement(KeysBar, props));
    expect(out).toContain("The session ended 14m ago. This is its last frame.");
    // CHANGED ON PURPOSE: Figma V4 draws no square mark before the sentence.
    expect(out).not.toContain("ts-end-mark");
    expect(out).not.toContain("Keys on the board");
    press(button(KeysBar(props), "Reopen here"));
    expect(onAction).toHaveBeenCalled();
  });

  it("runs the asks: where the stage is in them, then Next ask, then no more", () => {
    const now = html(createElement(KeysBar, barProps({ asks: { position: { index: 0, total: 2 } } })));
    // CHANGED ON PURPOSE: V4's Figma (keys bar) says "Asks  1 of 2" with
    // no segment track between the words.
    expect(now).toMatch(/Asks<\/span><span class="ts-count">1 of 2<\/span>/);
    expect(now).not.toContain("ts-track");

    const onNextAsk = vi.fn();
    const props = barProps({ asks: { resumed: "paycore", next: { name: "travel-portal", waited: "2m", tool: "Edit" } }, onNextAsk });
    const out = html(createElement(KeysBar, props));
    // CHANGED ON PURPOSE: V4's Figma (keys bar) leads with the Done glyph,
    // not a "✓" character in --ok.
    expect(out).toMatch(/data-glyph="done"[\s\S]*paycore resumed/);
    expect(out).not.toContain("✓");
    expect(out).toContain('aria-label="Next ask: travel-portal, waiting 2m on Edit"');
    press(button(AsksTrack({ asks: props.asks!, onNextAsk }), "Next ask: travel-portal, waiting 2m on Edit"));
    expect(onNextAsk).toHaveBeenCalled();

    // CHANGED ON PURPOSE: Done glyph and "No more asks" (V4's Figma), no "✓"
    // character; and the segments, with their fresh one, are no longer drawn.
    const clear = html(createElement(KeysBar, barProps({ asks: { clear: true } })));
    expect(clear).toMatch(/data-glyph="done"[\s\S]*No more asks/);
    expect(clear).not.toContain("✓");
    expect(html(createElement(KeysBar, barProps({ asks: { position: { index: 0, total: 3 } } }))))
      .not.toContain("<i ");
  });

  it("says once, quietly, that another session asks — and answering is a press, never automatic", () => {
    const onAnswerArrival = vi.fn();
    const props = barProps({ owner: "pane", arrival: { name: "boom-next-gen", tool: "Bash" }, onAnswerArrival });
    const out = html(createElement(KeysBar, props));
    // CHANGED ON PURPOSE: V4's Figma (keys bar) leads with the Waiting
    // glyph (not the pulse dot), says "name asks · tool" with the name not bold,
    // then the key cap n and the word Answer, in that order.
    expect(out).toMatch(/data-glyph="waiting"[\s\S]*boom-next-gen asks · Bash/);
    expect(out).not.toMatch(/ap-pulse|<b>/);
    expect(out).toMatch(/<kbd class="kbd">n<\/kbd> Answer/);
    expect(onAnswerArrival).not.toHaveBeenCalled();
    press(button(ArrivalNote({ arrival: props.arrival!, onAnswer: onAnswerArrival }), "Answer boom-next-gen"));
    expect(onAnswerArrival).toHaveBeenCalled();
  });
});

describe("the stage as a whole", () => {
  const geometry = stageGeometry({ appW: 1440, bodyH: 848, cellW: 8, cellH: 18, expanded: false, narrow: false, storedCols: null });
  const stageProps = (show: StageShow, over: Partial<TerminalStageProps> = {}): TerminalStageProps => ({
    show, geometry, cell: ASSUMED_CELL, readToken: () => "", expanded: false, firstRun: false, asksWaiting: false,
    onClose: vi.fn(), onToggleExpand: vi.fn(), onFirstRunDone: vi.fn(), onNewSession: vi.fn(),
    onCols: vi.fn(), onColsReset: vi.fn(), ...over,
  });
  const session: StageShow = {
    kind: "session",
    session: { ref: { sessionId: "s1", provider: "claude", cwd: "/w/paycore" }, name: "paycore", hue: 270, status: working },
  };

  it("is a region named for its session, with no hue of its own, sized from the geometry", () => {
    const out = html(createElement(TerminalStage, stageProps(session)));
    expect(out).toMatch(/^<section class="ts-stage" role="region" aria-label="Command Panel — paycore" data-kind="empty"/);
    // CHANGED ON PURPOSE (V4 top-10 #1): the stage wrote `--session-hue:270`
    // for the spine and the header dot. The spine went earlier (below) and the
    // dot is neutral now, because no surface mirroring the board wears an
    // identity colour; the session's data still carries the hue, unpainted.
    expect(out).not.toContain("--session-hue");
    expect(out).toContain("--ts-term-top:8px");
    expect(out, "the header is drawn at its token, so the stage hands it no height").not.toContain("--ts-head-h");
    expect(out, "the divider is a separator with a value").toMatch(/role="separator" aria-orientation="vertical" aria-label="Command Panel width" aria-valuemin="80" aria-valuemax="134" aria-valuenow="120" aria-valuetext="120 columns"/);
  });

  it("calls the empty stage what it is, with nothing on the spine", () => {
    const out = html(createElement(TerminalStage, stageProps({ kind: "empty" })));
    expect(out).toContain('aria-label="Command Panel — No session open"');
    expect(out).toContain("data-empty");
    expect(stageName({ kind: "empty" })).toBe("No session open");
  });

  it("draws no divider in the takeover, where there is no board to divide from", () => {
    const narrow = stageGeometry({ appW: 760, bodyH: 650, cellW: 8, cellH: 18, expanded: false, narrow: true, storedCols: null });
    const out = html(createElement(TerminalStage, stageProps(session, { geometry: narrow })));
    expect(out).toContain("data-takeover");
    expect(out).not.toContain('role="separator"');
  });

  it("draws no divider while expanded: the stage is as wide as it goes, and ⤢ is the way back", () => {
    const out = html(createElement(TerminalStage, stageProps(session, { expanded: true })));
    expect(out).not.toContain('role="separator"');
  });

  it("offers to start a launch's agent again when it exits before the board has its session, and to reopen a session", () => {
    // Codex updating itself at its first screen ("Please restart Codex")
    // exits as a launch: there is no conversation, and for a Codex no id, to
    // reopen, so Reopen here did nothing.
    const act = { reopen: vi.fn(), launchAgain: vi.fn(), attachAgain: vi.fn() };
    const codex: StageShow = { kind: "launch", agent: "codex", cwd: "/w/ccdeck", name: "ccdeck", hue: 3, key: "n1" };
    const ended = endView({ kind: "ended" }, codex, act);
    expect(ended).toMatchObject({ sentence: "Codex exited. This is its last frame.", action: "Start Codex again" });
    ended?.onAction();
    expect(act.launchAgain).toHaveBeenCalledTimes(1);
    expect(act.reopen).not.toHaveBeenCalled();
    expect(endView({ kind: "ended" }, { ...codex, agent: "claude" }, act)).toMatchObject({ action: "Start Claude Code again" });
    expect(endView({ kind: "ended" }, codex, { ...act, launchAgain: undefined }), "with nothing to start it, the old answer").toMatchObject({ action: "Reopen here" });

    const gone: StageShow = { ...session, session: { ...(session as Extract<StageShow, { kind: "session" }>).session, endedAgo: "14m ago" } } as StageShow;
    const reopen = endView({ kind: "ended" }, gone, act);
    expect(reopen).toMatchObject({ sentence: "The session ended 14m ago. This is its last frame.", action: "Reopen here" });
    reopen?.onAction();
    expect(act.reopen).toHaveBeenCalledTimes(1);
    expect(endView({ kind: "detached" }, session, act)).toMatchObject({ action: "Attach again" });
    expect(endView({ kind: "live", sizeOwner: "panel", readOnly: false } as StagePhase, session, act)).toBeNull();
  });

  it("offers Choose folder… and Check again on the ended frame of a pane whose folder is gone, naming the folder", () => {
    const act = { reopen: vi.fn(), launchAgain: vi.fn(), attachAgain: vi.fn(), startNew: vi.fn(), chooseFolder: vi.fn(), chooseId: "ts-choose-1", checkAgain: vi.fn() };
    const cwd = "/home/u/code/worktrees/paycore-fix-login";
    const gone = { kind: "folder-gone", cwd, code: "folder-missing", agent: "codex", sessionId: "s1", frame: true } as StagePhase;
    const end = endView(gone, session, act)!;
    // One line: what is gone, by name (the path on hover), then what Choose
    // folder… does; a live region, as it changes after a Check again.
    expect(end).toMatchObject({
      sentence: "paycore-fix-login is not there any more. Choose folder… starts a new session elsewhere; this conversation stays with its folder.",
      where: cwd, live: true, action: "Choose folder…", id: "ts-choose-1",
      title: en["board.stage.folderGone.body"], alt: { action: "Check again" },
    });
    end.onAction();
    expect(act.chooseFolder, "a new session elsewhere, only on this press").toHaveBeenCalledTimes(1);
    end.alt!.onAction();
    expect(act.checkAgain).toHaveBeenCalledTimes(1);
    expect(act.reopen, "never a reopen, nor a launch, from here").not.toHaveBeenCalled();
    expect(act.launchAgain).not.toHaveBeenCalled();
    const launch: StageShow = { kind: "launch", agent: "codex", cwd, name: "paycore", hue: 3, key: "n1" };
    const launched = endView({ ...gone, sessionId: undefined } as StagePhase, launch, act);
    expect(launched?.title, "a launch has no conversation to keep").toBe("Choose another folder to start Codex there.");
    expect(launched?.sentence).toBe("paycore-fix-login is not there any more. Choose folder… starts Codex in another folder.");
    expect(endView({ ...gone, code: "folder-denied" } as StagePhase, session, act)?.sentence)
      .toBe("This account may not open paycore-fix-login. Choose folder… starts a new session elsewhere; this conversation stays with its folder.");
    expect(endView({ ...gone, busy: true } as StagePhase, session, act)?.alt).toMatchObject({ action: "Checking…", busy: true });
    expect(endView({ ...gone, checked: true } as StagePhase, session, act)?.sentence, "asked again, still gone: the line changes")
      .toBe("The folder is still not there. Choose folder… starts a new session elsewhere; this conversation stays with its folder.");
    const alone = endView(gone, session, { ...act, chooseFolder: undefined });
    expect(alone?.action, "nothing to choose with: Check again alone").toBe("Check again");
    expect(alone?.alt).toBeUndefined();
    expect(endView({ ...gone, frame: undefined } as StagePhase, session, act), "no frame: the card says it, not the bar").toBeNull();
  });

  it("hands New session the folder that is gone when Choose folder… opens it, so that folder is never chosen first", () => {
    const shell = withoutComments(readFileSync(fileURLToPath(new URL("../components/terminal/StageShell.tsx", import.meta.url)), "utf8"));
    expect(shell).toContain("onNewSession={(anchor, elsewhere) => { keysHere(); setNewWith(elsewhere ? { anchor, ...elsewhere } : null); stage.openPopover(anchor); }}");
    expect(shell).toContain("initialAgent={newWith?.anchor === shell.popover ? newWith.agent : undefined}");
    expect(shell).toContain("gone={newWith?.anchor === shell.popover ? newWith.gone : undefined}");
  });

  it("draws the end action in the pane's header where the keys bar is out in the status bar, in the bar on a phone, never both", () => {
    const end = { sentence: "The session ended.", action: "Reopen here", onAction: vi.fn() };
    expect(endPlacement(true, end), "beside a mouse: the status bar is far from the pane").toEqual({ header: end, bar: null });
    expect(endPlacement(false, end), "a phone: the bar is in the pane").toEqual({ header: null, bar: end });
    expect(endPlacement(true, null)).toEqual({ header: null, bar: null });
    expect(endPlacement(false, null)).toEqual({ header: null, bar: null });
    // And the stage wires it so: the slot the keys bar is portalled into decides.
    const stage = withoutComments(readFileSync(fileURLToPath(new URL("../components/terminal/TerminalStage.tsx", import.meta.url)), "utf8"));
    expect(stage).toMatch(/const statusSlot = useStageStatusSlot\(\);\s*const endAt = endPlacement\(statusSlot !== null, end\);/);
    expect(stage).toContain("end={endAt.header}");
    expect(stage).toContain("end={endAt.bar}");
    expect(stage).not.toMatch(/\bend=\{end\}/);
  });

  it("hands the session hook a subject that names the session, or the launch, and nothing else", () => {
    expect(subjectOf(session)).toEqual({ kind: "session", ref: { sessionId: "s1", provider: "claude", cwd: "/w/paycore" } });
    expect(subjectOf({ kind: "launch", agent: "codex", cwd: "/w", name: "w", hue: 3, key: "n1" })).toEqual({ kind: "launch", agent: "codex", cwd: "/w", key: "n1" });
    expect(subjectOf({ kind: "empty" })).toEqual({ kind: "empty" });
    expect(subjectOf({ ...session, launch: "n1" } as StageShow), "and the launch a session came from, so its pane is kept")
      .toEqual({ kind: "session", ref: { sessionId: "s1", provider: "claude", cwd: "/w/paycore" }, launch: "n1" });
  });
});

describe("the keys typed before the pane could take them", () => {
  const web = (path: string) => withoutComments(readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8"));

  it("go to the pane that met their request, after the focus, and are let go by any other end of it", () => {
    // The hold itself is use-stage.test.ts's; the request's ends are
    // use-focus-request.test.ts's. This is the wire between them, which needs
    // a real xterm to run.
    const stage = web("components/terminal/TerminalStage.tsx");
    // CHANGED ON PURPOSE (internal #99): the request goes through intoPane, which
    // shows Term first when Chat covers the pane; the keys still follow the focus,
    // in givePane, and a request the stage left on the way lets them go.
    expect(stage).toMatch(/focus: request => \{ intoPane\(request\); \}/);
    expect(stage).toMatch(/const givePane = \(request\?: FocusRequest\["request"\]\) => \{\s*session\.focus\(\);\s*if \(request === undefined\) return;\s*const ahead = p\.takeTypeAhead\?\.\(request\);\s*if \(ahead\) session\.type\(ahead\);\s*\};/);
    expect(stage).toMatch(/if \(want\.key === key\) givePane\(want\.request\);\s*else if \(want\.request !== undefined\) p\.takeTypeAhead\?\.\(want\.request\);/);
    expect(stage).toMatch(/unmet: request => \{ p\.takeTypeAhead\?\.\(request\); \}/);
    expect(web("components/terminal/StageShell.tsx")).toContain("takeTypeAhead={stage.takeTypeAhead}");
  });

  it("stay with a launch the board names before its pane is live: the session goes on from the launch's key", () => {
    // SessionStart can reach the board before the launch's pane takes keys (a
    // slow page, a quick agent). The stage then shows the session on the same
    // pane, and the launch's request, with the keys it holds, goes on with it
    // (the hook's side is use-focus-request.test.ts's).
    const launch: StageShow = { kind: "launch", agent: "claude", cwd: "/w/paycore", name: "paycore", hue: 3, key: "n1" };
    expect(subjectKey(subjectOf(launch)), "the key the launch's request was made under").toBe("launch:n1");
    const stage = web("components/terminal/TerminalStage.tsx");
    expect(stage).toMatch(/from: subject\.kind === "session" && subject\.launch \? `launch:\$\{subject\.launch\}` : null,/);
  });

  it("meet a request only on the shown subject's own pane or card, never the last one's", () => {
    // In the render that moves the stage the session hook's snapshot is still
    // the last subject's: a live pane there spent the next session's request,
    // and its typed keys, on a pane about to attach elsewhere.
    const stage = web("components/terminal/TerminalStage.tsx");
    expect(stage).toMatch(/const current = session\.subject === key;/);
    expect(stage).toMatch(/typing: current && typing && !away,/);
    expect(stage).toMatch(/settled: current && settlesFocus\(phase\)/);
  });
});

describe("asking for the session again from the stage", () => {
  const web = (path: string) => withoutComments(readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8"));

  it("asks for the keys too, as a card click does, so they are in the pane it comes back with", () => {
    // Try again after tmux stalled brought the pane back with the keys left on
    // the board ("↵ type here"): the button had gone, and the focus with it.
    // The request is the shell's own (use-focus-request.ts): met by the pane,
    // or landed on the card's action again if the retry fails.
    const stage = web("components/terminal/TerminalStage.tsx");
    // CHANGED ON PURPOSE (ended-pane restart): a refused Reopen here's Try again
    // is refused the same way while it reopens (busy), as a running check is.
    // CHANGED ON PURPOSE (missing folder): and a folder-gone Check again while
    // it asks about the folder.
    expect(stage).toMatch(/const retry = \(\) => \{\s*if \(\(phase\.kind === "tmux-missing" \|\| phase\.kind === "folder-gone" \|\| \(phase\.kind === "error" && phase\.reopen\)\) && phase\.busy\) return;\s*session\.retry\(\);\s*p\.onWantKeys\?\.\(\);\s*\};/);
    expect(stage).toContain("onRetry={retry}");
    // CHANGED ON PURPOSE (the UI in every language): the button's words are a catalog key now.
    expect(stage).toMatch(/action: tNow\("board\.stage\.attachAgain"\), onAction: act\.attachAgain \}/);
    expect(en["board.stage.attachAgain"]).toBe("Attach again");
    expect(stage).toMatch(/endView\(phase, p\.show, \{[^}]*attachAgain: retry \}\)/);
    expect(stage).not.toContain("session.retry}");
    // CHANGED ON PURPOSE (internal #102): the pane with the keys asks as before;
    // another pane side by side asks for its own pane, with the keys.
    expect(web("components/terminal/StageShell.tsx")).toContain("onWantKeys={own ? stage.focusPane : () => stage.focusPaneId(id, { keys: true })}");
  });

  it("starts an exited launch again as a new launch, in its folder with its options", () => {
    // A new key, so the deck starts an agent rather than finding the one that exited.
    // CHANGED ON PURPOSE (internal #102): per pane, and that pane takes the keys first.
    expect(web("components/terminal/StageShell.tsx"))
      // CHANGED ON PURPOSE (pane tabs): in its tab's place in the strip.
      .toContain('onLaunchAgain={ps.kind === "launch" ? () => { keysHere(); stage.launch(ps.agent, ps.cwd, ps.options, held ? { replace: held } : undefined); } : undefined}');
    // CHANGED ON PURPOSE (missing folder): the same press, once the deck says
    // its folder is still there (startIfFolder); else the folder-gone choices.
    const stage = web("components/terminal/TerminalStage.tsx");
    expect(stage).toContain("const launchAgain = p.onLaunchAgain;");
    expect(stage).toContain("() => session.startIfFolder(show.cwd, { agent: show.agent }, launchAgain)");
    expect(stage).toContain("launchAgain: startAgain");
  });

  it("reports a recognised Codex with the launch it was recognised for", () => {
    // The stage takes it only while that launch is still the one on it (use-stage's onLaunched).
    // CHANGED ON PURPOSE (internal #102): each pane watches its own target.
    const shell = web("components/terminal/StageShell.tsx");
    expect(shell).toContain("useCodexLaunch(p.target, p.agents, p.onFound);");
    expect(shell).toContain("const onFound = useCallback((sessionId: string, key: string) => stage.onLaunched({ sessionId, key }), [stage]);");
  });

  it("lands a request still holding keys with a catch, so a sentence mid-way never presses the card", () => {
    // Try again with tmux still stalled: the retry failed, a new Try again took
    // the focus plainly, and the rest of the sentence pressed it or took the
    // next ask (landFocus's own rule is stage-focus-landing.test.ts's).
    const stage = web("components/terminal/TerminalStage.tsx");
    expect(stage).toContain("land: request => landFocus(rootRef.current, p.holdsTypeAhead?.(request) ?? null),");
    expect(web("components/terminal/StageShell.tsx")).toContain("holdsTypeAhead={stage.holdsTypeAhead}");
  });
});

describe("what the stage costs the page that never opens it", () => {
  const web = (path: string) => withoutComments(readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8"));

  it("loads xterm, and its stylesheet with it, only through dynamic imports inside the session hook", () => {
    const hook = web("use-terminal-session.ts");
    const statics = [...hook.matchAll(/^\s*import\s+(?!type\b)[^;]*from\s+"(@xterm\/[^"]+)"/gm)].map(m => m[1]);
    expect(statics, "a static xterm import would put it in whatever chunk imports the hook").toEqual([]);
    expect(hook).toMatch(/import\("@xterm\/xterm"\)/);
    expect(hook).toMatch(/import\("@xterm\/addon-webgl"\)/);
    expect(hook).toMatch(/import\("@xterm\/addon-unicode-graphemes"\)/);
    expect(hook).toMatch(/import\("@xterm\/addon-web-links"\)/);
    // The sheet rides xterm's own import (xterm-sheet.ts): imported by the
    // stage, it made the lazy chunk one with a CSS dependency, and the entry
    // chunk every visit loads had to carry Vite's dependency map for it.
    expect(hook).toMatch(/import\("\.\/xterm-sheet"\)/);
    expect(web("xterm-sheet.ts")).toContain('import "@xterm/xterm/css/xterm.css";');
    expect(web("components/terminal/TerminalStage.tsx")).not.toMatch(/@xterm\//);
    for (const f of ["components/terminal/StageHeader.tsx", "components/terminal/StageBody.tsx", "components/terminal/KeysBar.tsx",
      "components/terminal/Divider.tsx", "components/terminal/NewSessionPopover.tsx", "stage-geometry.ts"]) {
      expect(web(f), f).not.toMatch(/@xterm\//);
    }
  });
});

describe("the keys bar under a fingertip", () => {
  it("drops the keys it names under a coarse pointer, and keeps type here as its button", () => {
    const css = sheetText().replace(/\/\*[\s\S]*?\*\//g, "");
    const coarse = [...css.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/g)].map(m => m[1]).join("\n");
    expect(coarse).toContain(".ts-keys .ts-hint:not(:has(button)) { display: none; }");
    expect(coarse).toContain(".ts-keys .kbd { display: none; }");
  });

  it("drops the first-run line's Esc clause whole", () => {
    const css = sheetText().replace(/\/\*[\s\S]*?\*\//g, "");
    const coarse = [...css.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/g)].map(m => m[1]).join("\n");
    expect(coarse).toContain(".ts-keys .ts-first-keys { display: none; }");
    // CHANGED ON PURPOSE: ✕ is plain text in the sentence now, so the rule
    // that kept its chip (.kbd[data-control]) is gone.
    expect(coarse).not.toContain("data-control");
  });

  it("wraps the first-run line on a narrow stage, so Got it is never pushed off the end", () => {
    // The bar is nowrap, and the sentence kept its one line's width: at 390px
    // it ran past the bar, and Got it was drawn off screen, out of reach.
    const css = sheetText().replace(/\/\*[\s\S]*?\*\//g, "");
    const at = css.indexOf(".ts-first {");
    expect(at, ".ts-first has a rule").toBeGreaterThan(-1);
    const first = css.slice(at, css.indexOf("}", at));
    expect(first).toContain("min-width: 0");
    expect(first).toContain("white-space: normal");
    // In the takeover two lines of 15px fit the bar's 32px; past that the bar
    // grows rather than spilling the line over the terminal. Beside the board
    // the one line keeps the type it had.
    expect(first).not.toContain("line-height");
    expect(css).toContain(".ts-stage[data-takeover] .ts-first { line-height: 15px; }");
    expect(css).toMatch(/\.ts-bar:has\(\.ts-first\) \{ height: auto; min-height: 32px;/);
  });
});

describe("the Command Panel under a fingertip (#884)", () => {
  // Under a coarse pointer the deck's floor is 32px (touch-targets-884). The
  // keys bar's buttons were 26px tall, the cards' and New session's 30px, the
  // popover's strips and rows 19–20px, the header's glyphs 24px boxes whose
  // drawn reach was 28px wide, and the divider 12px wide.
  const css = sheetText().replace(/\/\*[\s\S]*?\*\//g, "");
  /** Every `@media (pointer: coarse)` block's rules, by brace depth. */
  const coarseRules = (() => {
    const open = "@media (pointer: coarse) {";
    const out: { sels: string[]; body: string }[] = [];
    for (let at = css.indexOf(open); at > -1; at = css.indexOf(open, at + open.length)) {
      let depth = 0, i = at + open.length - 1;
      for (; i < css.length; i++) {
        if (css[i] === "{") depth++;
        else if (css[i] === "}" && --depth === 0) break;
      }
      for (const m of css.slice(at + open.length, i).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        out.push({ sels: m[1].split(",").map(s => s.trim().replace(/\s+/g, " ")).filter(Boolean), body: m[2] });
      }
    }
    return out;
  })();
  const coarse = (sel: string) => coarseRules.filter(r => r.sels.includes(sel)).map(r => r.body).join("\n");
  /** A property's px value in a rule's body, signed; NaN when it has none. */
  const px = (body: string, prop: string) => Number(new RegExp(`(?:^|[;\\s])${prop}:\\s*(-?\\d+)px`).exec(body)?.[1] ?? NaN);
  /** The rule outside every @media block for `sel`, as the desktop draws it. */
  const plain = (sel: string) => {
    const at = css.indexOf(`\n${sel} {`);
    expect(at, `${sel} has a rule`).toBeGreaterThan(-1);
    return css.slice(at, css.indexOf("}", at));
  };

  it("stands every button of the panel's bars, cards and New session at 32px", () => {
    for (const sel of [
      ".ts-keys .btn", // Got it, type here, Reopen here, Attach again, Start … again
      ".ts-asks .ts-next", // Next ask, Answer
      ".ts-acts .btn", // the cards: New session, Reopen here, Check again, Try again, Not now
      ".ns-pop .uh-range-btn", // New session's agent, model and permission strips
      ".ns-pop .ns-option", // its projects
      ".ns-pop .ns-field", // its folder field
      ".ns-pop .ns-acts .btn", // Cancel, Start
      ".board-nav button.btn.nav-new", // the navigator's New session
    ]) {
      expect(px(coarse(sel), "min-height"), sel).toBeGreaterThanOrEqual(32);
    }
    // The rail's New session is a square, as wide as it is tall.
    expect(px(coarse('.board-nav[data-density="rail"] button.btn.nav-new'), "width")).toBeGreaterThanOrEqual(32);
  });

  it("gives the header's glyphs a 32px square each, whose reach never overlaps a neighbour's", () => {
    // ✕, ⤢, ⌨, ‹ and the install line's copy: the deck's .glyph-btn, a 24px
    // box whose drawn target reached 4px above and below and 2px aside — 28px
    // wide, and ⤢'s and ✕'s overlapping in their 2px gap.
    const glyph = coarse(".ts-stage .glyph-btn");
    expect(px(glyph, "min-width"), "min-width").toBeGreaterThanOrEqual(32);
    expect(px(glyph, "min-height"), "min-height").toBeGreaterThanOrEqual(32);
    expect(coarse(".ts-stage .glyph-btn::after")).toMatch(/inset:\s*-4px 0;/);
    // And they fit the header: 32px squares inside V4's 36px pane header.
    expect(px(coarse(".ts-stage .glyph-btn"), "min-height")).toBeLessThanOrEqual(36);
    // (The takeover's spine, which moved with the name past a wider ‹, left
    // with the spine: the row's gap does that on its own now.)
    expect(css).not.toContain(".ts-spine");
  });

  it("widens the divider to 32px over the stage's own inset, its line still on the edge", () => {
    // 8px over the navigator and 24px over the stage, which is the stage's
    // inset before its first column (INSET_LEFT): no cell is covered.
    const div = coarse(".ts-divider");
    const left = px(div, "left");
    expect(px(div, "width")).toBe(32);
    expect(left + 32, "no further into the stage than its inset").toBeLessThanOrEqual(24);
    // The hairline and the grip stay centred on the stage's edge, as they
    // are drawn beside a mouse (-6px + 5px; -6px + 2px).
    expect(left + px(coarse(".ts-divider::before"), "left")).toBe(-6 + 5);
    expect(left + px(coarse(".ts-grip"), "left")).toBe(-6 + 2);
  });

  it("keeps the grown buttons inside the keys bar's own height, the first-run line's included", () => {
    // The bar is drawn at 32px beside a mouse (V4) and at 36px under a
    // fingertip — the height its buttons need, with a 1px rule on top — and
    // with the first-run line as tall as its content plus 1px above and
    // below: a button that needed more would grow the bar under every
    // fingertip.
    expect(px(plain(".ts-bar"), "height")).toBe(32);
    const barH = px(coarse(".ts-bar"), "height");
    expect(barH).toBe(36);
    expect(css).toMatch(/\.ts-bar:has\(\.ts-first\) \{ height: auto; min-height: 32px; padding-block: 1px; \}/);
    for (const sel of [".ts-keys .btn", ".ts-asks .ts-next"]) {
      expect(px(coarse(sel), "min-height") + 1 + 2, sel).toBeLessThanOrEqual(barH);
    }
  });

  it("leaves the panel as a mouse draws it", () => {
    expect(plain(".ts-keys .btn")).toContain("min-height: 28px");
    // CHANGED ON PURPOSE: Next ask / Answer / type here read as the bar's text
    // (16 high) beside a mouse; the 32px floor is the coarse pointer's.
    expect(css).toMatch(/@media not \(pointer: coarse\) \{\s*\.ts-bar button\.btn\.ts-plain \{[^}]*min-height: 16px/);
    expect(plain(".ts-divider")).toMatch(/left: -6px;[\s\S]*width: 12px;/);
    // The floors above are the coarse pointer's alone: no rule a mouse reads
    // gives these a size of their own.
    for (const sel of [".ts-stage .glyph-btn", ".ts-acts .btn", ".ns-pop .uh-range-btn", ".ns-pop .ns-option", ".ns-pop .ns-field", ".board-nav button.btn.nav-new"]) {
      const at = css.indexOf(`\n${sel} {`);
      if (at > -1) expect(css.slice(at, css.indexOf("}", at)), sel).not.toMatch(/min-(height|width)/);
    }
  });
});

describe("the stage's place in the phone's grid", () => {
  it("stays in the one track a phone has, with a left panel open over the canvas", () => {
    // Beside a left panel the stage moves to the canvas's second track; under
    // 641px the panel lies over the canvas and the grid has one track, so a
    // stage left in a second one would add it back and the canvas would fall
    // to nothing on every other measure.
    const css = sheetText().replace(/\/\*[\s\S]*?\*\//g, "");
    const phone = [...css.matchAll(/@media \(max-width: 640px\) \{([\s\S]*?)\n\}/g)].map(m => m[1]).join("\n");
    expect(phone).toMatch(/\.app:has\(\.session-list\) \.stage-dock,\s*\.app:has\(\.accounts-panel\) \.stage-dock \{ grid-column: 1; \}/);
  });
});

describe("the stage's sheet", () => {
  const css = sheetText().replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (sel: string) => {
    const at = css.indexOf(`${sel} {`);
    expect(at, `${sel} has a rule`).toBeGreaterThan(-1);
    return css.slice(at, css.indexOf("}", at));
  };

  it("draws the header at V4's pane header height, one row, and the keys bar at 32px", () => {
    expect(rule(".ts-head")).toContain("height: var(--pane-head-h)");
    expect(rule(".ts-bar")).toContain("height: 32px");
  });

  it("has no spine and no light travelling down it: the hue left the header, so there is none to take away", () => {
    expect(css).not.toMatch(/\.ts-spine|ts-spine-flow/);
    expect(css).not.toContain("@keyframes ts-spine-flow");
  });

  it("keeps the stage's marks under a Contrast theme, in the deck's one forced-colours block", () => {
    const forced = css.slice(css.indexOf("@media (forced-colors: active) {"));
    // The state glyphs draw in currentColor and need nothing here; the marks
    // that are fills do (the context chip's bar).
    // CHANGED ON PURPOSE: the ended bar's square is gone (Figma V4 draws none),
    // the card's fact mark went with the fact line, and the header's context
    // bar is a fill that needs its own track and fill.
    expect(forced).not.toContain("ts-fact-mark");
    expect(forced).not.toContain("ts-end-mark");
    // CHANGED ON PURPOSE (V4 top-10 #7): the bar's track and fill redrawn here →
    // no rule for the chip, because the header draws the cards' ring where the
    // bar was: strokes, not the backgrounds a Contrast theme repaints, answered
    // no more than the card's ring is, with the figure beside it as text.
    expect(forced).not.toContain("ts-ctxbar");
    expect(forced).not.toContain("ts-ctxchip");
    expect(forced).not.toContain("ctx-donut");
    expect(forced).not.toMatch(/\.ts-lamp|\.ts-spine/);
    expect(css.split("@media (forced-colors: active) {").length - 1, "one block, as #871 holds").toBe(1);
  });

  it("keeps New session inside a phone's width, and at its 440px wherever that fits", () => {
    // CHANGED ON PURPOSE (V4's Figma): the popover is wider (480, not 368) to sit with the kit's
    // 12px-radius box; it is still held to what the window leaves.
    // At 320px the popover kept its 368px and ran 56px past the screen's
    // edge (16px at 360): Codex, Haiku, Plan, the worktree switch and Start
    // were cut or out of reach. Placed with the window's margin on each side
    // (popover-place.ts), it takes no more than the window leaves.
    expect(rule(".anchored-popover.ns-pop")).toContain(`width: min(440px, calc(100vw - ${2 * POPOVER_MARGIN}px));`);
  });

  it("opens the popover opaque from its first frame: it scales, it does not fade", () => {
    const pop = css.slice(css.indexOf("@keyframes ns-pop-in"), css.indexOf("}", css.indexOf("@keyframes ns-pop-in")) + 1);
    expect(pop).toContain("scale(0.97)");
    expect(pop).not.toContain("opacity");
  });
});

// CCD-26: Redraw in the pane's ⋯ menu. The terminal attaches again for a
// fresh screen from tmux (use-terminal-session.ts redraw); the header only
// offers it for a live terminal and calls what the stage hands it.
describe("Redraw in the pane's ⋯ menu", () => {
  const rows = (tree: unknown) => {
    const more = one(tree, el => Array.isArray(el.props.items) && el.props.items.some((item: { id: string }) => item.id === "expand" || item.id === "close"));
    return (more?.props.items ?? []) as Array<{ id: string; label: string; run(): void; always?: true }>;
  };
  /** The commands Quick open lists for this header, as its ref registers them. */
  const quick = (tree: unknown) => {
    const header = one(tree, el => el.type === "header")!;
    const stage = {};
    const ref = ((header as unknown as { ref?: unknown }).ref ?? header.props.ref) as (el: unknown) => void;
    ref({ closest: () => stage, isConnected: true });
    return paneCommandsOf(stage as Element);
  };

  it("is a row named Redraw in the menu, at every width, and in Quick open, for a live terminal", () => {
    const onRedraw = vi.fn();
    const tree = StageHeader(headerProps({ workspace: "pane", onRedraw }));
    const row = rows(tree).find(item => item.id === "redraw");
    expect(row, "the ⋯ menu's row").toBeDefined();
    expect(row!.label).toBe("Redraw");
    expect(row!.label).toBe(en["board.stage.redraw"]);
    expect(row!.always, "drawn at every width, not only where the header's own buttons are hidden").toBe(true);
    const command = quick(tree).find(c => c.id === "redraw");
    expect(command, "Quick open's list").toBeDefined();
    expect(command!.label).toBe("Redraw");
    expect(command!.run).toBe(onRedraw);
  });

  it("is also in the menu of the Board's stage (the takeover), where the header's controls are drawn", () => {
    const tree = StageHeader(headerProps({ takeover: true, onRedraw: vi.fn() }));
    expect(rows(tree).some(item => item.id === "redraw")).toBe(true);
  });

  it("calls only the handler it was given, and nothing else", () => {
    const onRedraw = vi.fn(), onClose = vi.fn(), onKeys = vi.fn();
    const tree = StageHeader(headerProps({ workspace: "pane", onRedraw, onClose, onKeys }));
    rows(tree).find(item => item.id === "redraw")!.run();
    expect(onRedraw).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(onKeys).not.toHaveBeenCalled();
  });

  it("is not offered for an ended pane or any pane without a live terminal (no handler, no row)", () => {
    const tree = StageHeader(headerProps({ workspace: "pane", nothingRunning: true }));
    expect(rows(tree).some(item => item.id === "redraw")).toBe(false);
    expect(quick(tree).some(c => c.id === "redraw")).toBe(false);
  });

  it("is handed to the header by the stage for a live pane only, and never for Chat", () => {
    const stage = withoutComments(readFileSync(fileURLToPath(new URL("../components/terminal/TerminalStage.tsx", import.meta.url)), "utf8"));
    expect(stage).toContain('onRedraw={phase.kind === "live" && !chatOn && p.show.kind !== "empty" ? session.redraw : undefined}');
  });

  it("has its words in every language of the board", () => {
    const words: Record<string, string> = {
      en: "Redraw", ro: "Redesenează", de: "Neu zeichnen", es: "Redibujar", fr: "Redessiner",
      "pt-BR": "Redesenhar", ja: "再描画", ko: "다시 그리기", "zh-CN": "重绘", "zh-TW": "重繪",
    };
    for (const [locale, word] of Object.entries(words)) {
      const file = readFileSync(fileURLToPath(new URL(`../i18n/areas/board/${locale}.ts`, import.meta.url)), "utf8");
      expect(file, locale).toContain(`"board.stage.redraw": "${word}",`);
    }
  });
});
