// Opening an ended session reopens it.
//
// "If I opened it, it means I want to work in it." A session the reader opens
// on purpose — a click in Sessions, Quick open, a card, Open in Workspace, a
// move to a window of its own — that the pane finds ended is reopened by
// itself, exactly as its Reopen here would be (the same adopt, the same
// folder check). What only shows a session — a reload's or a deck restart's
// pane, a tab, j and k — waits for the reader's first key in Term or message
// from Chat. Rules kept here:
//
//   - an ask is taken once, by the pane that shows the session, whatever it
//     finds: a live session spends it on nothing;
//   - an ending this pane watched (a crash, the reader's own Ctrl+C) is never
//     reopened by an ask or a key; Reopen here stays the way back;
//   - an agent that ends at once after a reopen "could not resume", and
//     nothing reopens it again by itself (no loop);
//   - a missing folder, a refusal and the terminal cap end where a pressed
//     Reopen here would: the folder card, or "Could not reopen" with why;
//   - opencode and Copilot never reopen; a plain terminal is unchanged.
//
// The stage runs under fake-react with a fake deck API, connection and
// terminal (use-terminal-session's seam), as stage-ended-restart.test.ts runs it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);

import { flush, mount, one, type Drawn } from "./fake-react";
import TerminalStage, { type StageShow, type TerminalStageProps } from "../components/terminal/TerminalStage";
import KeysBar, { type KeysBarProps } from "../components/terminal/KeysBar";
import StageHeader, { type StageHeaderProps } from "../components/terminal/StageHeader";
import StageBody, { type StageBodyProps } from "../components/terminal/StageBody";
import { foundEnded, headerStatus, reopening, reopensToSend, type StagePhase } from "../components/terminal/stage-model";
import { ASSUMED_CELL, stageGeometry } from "../stage-geometry";
import type { ConnectOptions, TerminalConnection } from "../terminal-protocol";
import { createTerminalSession, DEFAULT_DEPS, REOPEN_INPUT_WAIT_MS, subjectKey, TASK_QUIET_MS, terminalReport, wakes, type SessionDeps, type StageTerminal, type StageTerminalEvents } from "../use-terminal-session";
import { askReopen, forgetReopenAsks, REOPEN_ASK_MS } from "../reopen-intent";
import { en } from "../i18n/en";

const geometry = stageGeometry({ appW: 1440, bodyH: 848, cellW: 8, cellH: 18, expanded: false, narrow: false, storedCols: null });
type Ref = { sessionId: string; provider: "claude" | "codex" | "opencode"; cwd: string };
const CLAUDE: Ref = { sessionId: "6f1d2c3b-4a5e-4f60-8a9b-0c1d2e3f4a5b", provider: "claude", cwd: "/w/paycore" };
const CODEX: Ref = { sessionId: "019a1b2c-3d4e-7f50-8a9b-0c1d2e3f4a5b", provider: "codex", cwd: "/w/ledger" };
const sessionShow = (ref: Ref, name = "paycore", state = "idle"): StageShow => ({
  kind: "session",
  session: { ref: ref as never, name, hue: 270, status: { state, phrase: state } as never },
});
const OPENED = { ok: true, ticket: "t-open", target: { kind: "A", label: "" } };
const GONE = { ok: false, target: { kind: "gone", label: "This session has ended.", adoptable: true } };
/** The clock every case starts at; asks are made at it. */
const T0 = 1_000_000;

type Doc = { body: unknown; activeElement: unknown };
const doc = () => (globalThis as unknown as { document: Doc }).document;
beforeEach(() => {
  vi.useFakeTimers();
  forgetReopenAsks();
});
afterEach(() => {
  vi.useRealTimers();
  forgetReopenAsks();
  delete (globalThis as Record<string, unknown>).document;
});

/** The stage on a fake deck, showing `show`. `open`: what each open answers
 *  (attached when left out). */
function stageOn(show: StageShow, { open, adopt, folder }: {
  open?: () => Promise<unknown>;
  adopt?: () => Promise<unknown>;
  folder?: (cwd: string) => Promise<unknown>;
} = {}) {
  const body = { id: "body" };
  const slot = { id: "ccdeck-stage-status" };
  (globalThis as Record<string, unknown>).document = { body, activeElement: body, getElementById: (id: string) => (id === slot.id ? slot : null) };
  const clock = { now: T0 };
  const pressed = { tagName: "BUTTON", focus: vi.fn(() => { doc().activeElement = pressed; }) };
  const rootEl = { contains: (n: unknown) => n === pressed, querySelector: (sel: string) => (sel === "[data-stage-land]" ? pressed : null) };
  let events: StageTerminalEvents | null = null;
  const textarea = { id: "pane" };
  const screen = { text: "" };
  const term: StageTerminal & { focus: ReturnType<typeof vi.fn> } = {
    cols: 80, rows: 24,
    write: (_data, done) => { done?.(); },
    reset() {}, resize(cols, rows) { term.cols = cols; term.rows = rows; }, setTheme() {}, tmuxVersion() {}, viewAnswers() {},
    focus: vi.fn(() => { doc().activeElement = textarea; events?.onFocusChange(true); }),
    blur: () => { events?.onFocusChange(false); },
    hasFocus: () => doc().activeElement === textarea,
    applicationCursorKeys: () => false,
    scrollForInput() {},
    setFontSize() {},
    cell: () => null,
    screen: () => screen.text,
    dispose() {},
  };
  const conns: ConnectOptions[] = [];
  /** What went up each connection: keys and pastes, in order. */
  const sent: string[][] = [];
  const api = {
    status: vi.fn(),
    open: vi.fn(open ?? (async () => OPENED)),
    adopt: vi.fn(adopt ?? (async () => ({ ok: true, ticket: `t-adopt-${conns.length}`, target: { kind: "A", label: "" } }))),
    launch: vi.fn(async () => ({ ok: true, sessionId: "", name: "ccdeck-shell-1", ticket: "t-launch" })),
    codexUpdated: vi.fn(async () => false),
    checkFolder: folder ? vi.fn(folder) : undefined,
  };
  const deps: Partial<SessionDeps> = {
    api: api as never,
    connect: o => {
      const i = conns.push(o) - 1;
      sent.push([]);
      const connection: TerminalConnection = {
        sendInput: d => { sent[i].push(typeof d === "string" ? d : "<bytes>"); return true; },
        sendPaste: d => { sent[i].push(`<paste>${d}`); return true; },
        sendSize: () => true, sendColours: () => true, sendClaim: () => true, sendAck: () => true,
        close() {},
      };
      return connection;
    },
    mount: (_host, _init, ev) => { events = ev; return Promise.resolve(term); },
    now: () => clock.now,
  };
  const onWantKeys = vi.fn();
  const props: TerminalStageProps = {
    show, geometry, cell: ASSUMED_CELL, readToken: () => "", expanded: false, firstRun: false, asksWaiting: false,
    onClose: vi.fn(), onToggleExpand: vi.fn(), onFirstRunDone: vi.fn(), onNewSession: vi.fn(),
    onCols: vi.fn(), onColsReset: vi.fn(), onWantKeys, takeTypeAhead: () => "", holdsTypeAhead: () => null,
    onStartNew: vi.fn(), onStartIn: vi.fn(), onLaunched: vi.fn(),
    ...(show.kind === "launch" ? { onLaunchAgain: vi.fn() } : {}),
    sessionDeps: deps,
  };
  const view = mount(TerminalStage, props, {
    commit: tree => {
      const section = one(tree, el => el.type === "section") as Drawn | null;
      const ref = section?.ref as { current: unknown } | undefined;
      if (ref && !ref.current) ref.current = rootEl;
      const stageBody = one(tree, el => el.type === StageBody) as Drawn | null;
      const host = (stageBody?.props as unknown as StageBodyProps | undefined)?.hostRef;
      if (host && !host.current) host.current = {} as HTMLDivElement;
    },
  });
  const header = () => one(view.tree, el => el.type === StageHeader)!.props as unknown as StageHeaderProps;
  const bar = () => one(view.tree, el => el.type === KeysBar)!.props as unknown as KeysBarProps;
  const phase = () => (one(view.tree, el => el.type === StageBody)!.props as unknown as StageBodyProps).phase;
  /** Connection `i` draws its first frame: the pane is live. */
  const live = (i: number) => conns[i].onReset?.({ cols: 80, rows: 24, seed: new Uint8Array(0) });
  /** The deck says connection `i` is a dead pane, opened for its last frame. */
  const deadAtOpen = (i: number) => conns[i].onExit?.({ reason: "ended", atOpen: true });
  /** Time goes by on the stage's clock and its timers alike. */
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      clock.now += Math.min(100, left);
      await vi.advanceTimersByTimeAsync(Math.min(100, left));
    }
    await flush();
  };
  const ev = () => events!;
  return { view, props, api, conns, sent, clock, term, screen, header, bar, phase, live, deadAtOpen, pass, ev, onWantKeys };
}

describe("the states it reads", () => {
  const gone = { kind: "gone" as const, label: "This session has ended.", adoptable: true };
  it("finds a session ended only where nothing is under way and this pane did not watch it end", () => {
    expect(foundEnded({ kind: "ended", atOpen: true })).toBe(true);
    expect(foundEnded({ kind: "not-attachable", target: gone, stillRunning: false, busy: false })).toBe(true);
    expect(foundEnded({ kind: "ended" }), "an ending this pane watched").toBe(false);
    expect(foundEnded({ kind: "ended", atOpen: true, busy: true }), "already reopening").toBe(false);
    expect(foundEnded({ kind: "ended", unresumed: true }), "a reopen that could not resume").toBe(false);
    expect(foundEnded({ kind: "ended", updated: true }), "a Codex that updated itself").toBe(false);
    expect(foundEnded({ kind: "not-attachable", target: { ...gone, adoptable: false }, stillRunning: false, busy: false })).toBe(false);
    expect(foundEnded({ kind: "not-attachable", target: { kind: "C", label: "elsewhere", adoptable: true }, stillRunning: true, busy: false })).toBe(false);
    expect(foundEnded({ kind: "live", sizeOwner: "dock", readOnly: false })).toBe(false);
  });

  it("lets a message reopen a watched ending too, but never a reopen that could not resume", () => {
    expect(reopensToSend({ kind: "ended" })).toBe(true);
    expect(reopensToSend({ kind: "ended", atOpen: true })).toBe(true);
    expect(reopensToSend({ kind: "ended", unresumed: true })).toBe(false);
    expect(reopensToSend({ kind: "ended", clean: true })).toBe(false);
    expect(reopensToSend({ kind: "ended", busy: true })).toBe(false);
    expect(reopening({ kind: "ended", busy: true })).toBe(true);
    expect(reopening({ kind: "not-attachable", target: gone, stillRunning: false, busy: true })).toBe(true);
    expect(reopening({ kind: "not-attachable", target: { kind: "C", label: "x" }, stillRunning: true, busy: true }), "a Check again is not a reopen").toBe(false);
  });

  it("says ended over a session that runs nowhere, whatever the board last heard", () => {
    const working = { state: "working" as const, phrase: "working", tool: "Bash" };
    expect(headerStatus(working, { kind: "not-attachable", target: gone, stillRunning: false, busy: false })).toEqual({ state: "ended", phrase: "ended" });
    expect(headerStatus(working, { kind: "error", message: "refused", reopen: true })).toEqual({ state: "ended", phrase: "ended" });
    expect(headerStatus({ state: "ended", phrase: "ended 2m ago" }, { kind: "not-attachable", target: gone, stillRunning: false, busy: false }))
      .toEqual({ state: "ended", phrase: "ended 2m ago" });
  });

  it("wakes on text and Enter, never on a control key, an arrow or the terminal's own reports", () => {
    for (const key of ["h", "hello", "\r", "ă", "é"]) expect(wakes(key), JSON.stringify(key)).toBe(true);
    for (const key of ["\x03", "\x04", "\x1a", "\x1b", "\t", "\x7f", "\x1b[A", "\x1b[I", "\x1b[O", "\x1b[12;3R", "\x1b[<0;10;5M", ""]) {
      expect(wakes(key), JSON.stringify(key)).toBe(false);
    }
  });

  it("tells the terminal's own answers and reports from the reader's keys", () => {
    const reports = [
      "\x1b[?62;22c", "\x1b[>0;276;0c", "\x1b[12;40R", "\x1b[0n", "\x1b[?2026;2$y", "\x1b[?0u", "\x1b[8;24;80t",
      "\x1b[I", "\x1b[O", "\x1b[<0;10;5M", "\x1b]10;rgb:ffff/ffff/ffff\x07", "\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\",
      "\x1bP1$r0m\x1b\\", "\x1b_Gi=1;OK\x1b\\",
    ];
    for (const data of reports) expect(terminalReport(data), JSON.stringify(data)).toBe(true);
    const keys = [
      "a", "hello", "\r", "\x03", "\x1b", "\x1b\r", "\x1bx", "\x1b[", "\x1bP", "\x1b[A", "\x1bOA", "\x1b[1;5C", "\x1b[3~", "\x1b[15~",
      "\x1b[Z", "\x1bOR", "\x1b[H", "\x1b[97;5u", "\x1b[200~",
    ];
    for (const data of keys) expect(terminalReport(data), JSON.stringify(data)).toBe(false);
  });
});

describe("a session the reader opens, found ended", () => {
  it("reopens a dead pane at once, as its Reopen here would, and once", async () => {
    askReopen(CLAUDE.sessionId, T0);
    const s = stageOn(sessionShow(CLAUDE));
    await flush();
    expect(s.api.open).toHaveBeenCalledTimes(1);
    s.deadAtOpen(0);
    await flush();
    expect(s.api.adopt, "the same adopt Reopen here makes").toHaveBeenCalledTimes(1);
    expect((s.api.adopt.mock.calls as unknown[][])[0][0]).toEqual(CLAUDE);
    expect(s.conns).toHaveLength(2);
    s.live(1);
    expect(s.phase().kind).toBe("live");
    expect(s.header().end ?? null, "nothing to press: it runs").toBeNull();
    s.view.unmount();
  });

  it("reopens a session with no pane left, whose card would have offered Reopen here", async () => {
    askReopen(CODEX.sessionId, T0);
    const s = stageOn(sessionShow(CODEX, "ledger"), { open: async () => GONE });
    await flush();
    expect(s.api.adopt).toHaveBeenCalledTimes(1);
    expect((s.api.adopt.mock.calls as unknown[][])[0][0], "Codex the same as Claude Code").toEqual(CODEX);
    s.live(0);
    expect(s.phase().kind).toBe("live");
    s.view.unmount();
  });

  it("does not reopen it again when the reopened agent ends at once: could not resume, and Try again is a press", async () => {
    askReopen(CLAUDE.sessionId, T0);
    const s = stageOn(sessionShow(CLAUDE));
    await flush();
    s.deadAtOpen(0);
    await flush();
    s.live(1);
    await s.pass(500);
    s.conns[1].onExit?.({ reason: "ended", exitStatus: 1 });
    await flush();
    expect(s.phase()).toEqual({ kind: "ended", unresumed: true });
    expect(s.header().end?.action).toBe("Try again");
    // Asked again, and keys typed: still nothing by itself.
    askReopen(CLAUDE.sessionId, s.clock.now);
    s.ev().onInput("h");
    await s.pass(2_000);
    expect(s.api.adopt, "one reopen, never a loop").toHaveBeenCalledTimes(1);
    s.view.unmount();
  });

  it("names the folder when it is gone, and reopens nothing", async () => {
    askReopen(CLAUDE.sessionId, T0);
    const s = stageOn(sessionShow(CLAUDE), { folder: async () => ({ ok: false, code: "missing" }) });
    await flush();
    s.deadAtOpen(0);
    await flush();
    await flush();
    expect(s.phase().kind).toBe("folder-gone");
    expect(s.api.adopt).not.toHaveBeenCalled();
    s.view.unmount();
  });

  it("says why when the deck refuses, the terminal cap included, with Try again a press", async () => {
    askReopen(CLAUDE.sessionId, T0);
    const s = stageOn(sessionShow(CLAUDE), { adopt: async () => ({ ok: false, status: 409, error: "The deck already runs 24 sessions.", code: "full" }) });
    await flush();
    s.deadAtOpen(0);
    await flush();
    // CHANGED ON PURPOSE (CCD-42): the cap is `full`, which the stage lists the sessions for.
    expect(s.phase()).toEqual({ kind: "error", message: "The deck already runs 24 sessions.", reopen: true, full: true });
    expect(s.header().status).toEqual({ state: "ended", phrase: "ended" });
    await s.pass(2_000);
    expect(s.api.adopt).toHaveBeenCalledTimes(1);
    s.view.unmount();
  });

  it("spends the ask on a live session: an ending later is not reopened by it", async () => {
    askReopen(CLAUDE.sessionId, T0);
    const s = stageOn(sessionShow(CLAUDE));
    await flush();
    s.live(0);
    await s.pass(60_000);
    s.conns[0].onExit?.({ reason: "ended", exitStatus: 1 });
    await flush();
    expect(s.phase()).toEqual({ kind: "ended" });
    expect(s.api.adopt).not.toHaveBeenCalled();
    s.view.unmount();
  });

  it("reopens the session a pane already shows ended when the reader opens it again", async () => {
    const s = stageOn(sessionShow(CLAUDE));
    await flush();
    s.deadAtOpen(0);
    await flush();
    expect(s.phase()).toEqual({ kind: "ended", atOpen: true });
    expect(s.api.adopt, "brought back, not asked: it waits").not.toHaveBeenCalled();
    askReopen(CODEX.sessionId, s.clock.now);
    expect(s.api.adopt, "another session's ask is not this pane's").not.toHaveBeenCalled();
    askReopen(CLAUDE.sessionId, s.clock.now);
    await flush();
    expect(s.api.adopt).toHaveBeenCalledTimes(1);
    s.view.unmount();
  });

  it("never reopens an ending this pane watched, by an ask or a key: Reopen here stays", async () => {
    const s = stageOn(sessionShow(CLAUDE));
    await flush();
    s.live(0);
    await s.pass(60_000);
    // The reader's own Ctrl+C, twice, as Claude Code asks; then a stray key.
    s.ev().onInput("\x03");
    s.ev().onInput("\x03");
    s.conns[0].onExit?.({ reason: "ended", exitSignal: 2 });
    await flush();
    expect(s.phase()).toEqual({ kind: "ended" });
    askReopen(CLAUDE.sessionId, s.clock.now);
    s.ev().onInput("y");
    s.ev().onInput("\r");
    await s.pass(2_000);
    expect(s.api.adopt).not.toHaveBeenCalled();
    expect(s.header().end?.action).toBe("Reopen here");
    s.view.unmount();
  });

  it("lets an ask go once its time is over", async () => {
    askReopen(CLAUDE.sessionId, T0 - REOPEN_ASK_MS - 1);
    const s = stageOn(sessionShow(CLAUDE));
    await flush();
    s.deadAtOpen(0);
    await flush();
    expect(s.phase()).toEqual({ kind: "ended", atOpen: true });
    expect(s.api.adopt).not.toHaveBeenCalled();
    s.view.unmount();
  });

  it("never reopens opencode or Copilot: their card, and nothing asked of the engine", async () => {
    const ref: Ref = { sessionId: "ses_0a1b2c", provider: "opencode", cwd: "/w/x" };
    askReopen(ref.sessionId, T0);
    const s = stageOn(sessionShow(ref));
    await flush();
    s.ev().onInput("h");
    await s.pass(1_000);
    expect(s.api.open).not.toHaveBeenCalled();
    expect(s.api.adopt).not.toHaveBeenCalled();
    s.view.unmount();
  });

  it("leaves a plain terminal as it was: Start again stays a press", async () => {
    const s = stageOn({ kind: "launch", agent: "shell", cwd: "/w", name: "Terminal · w", hue: 1, key: "launch-1" } as StageShow);
    await flush();
    s.live(0);
    await s.pass(60_000);
    s.conns[0].onExit?.({ reason: "ended", exitStatus: 0 });
    await flush();
    s.ev().onInput("l");
    await s.pass(1_000);
    expect(s.api.adopt).not.toHaveBeenCalled();
    expect(s.api.launch).toHaveBeenCalledTimes(1);
    s.view.unmount();
  });
});

describe("a pane brought back by a reload or a deck restart", () => {
  it("stays ended until the first key, then reopens and types what was typed once it has settled", async () => {
    const s = stageOn(sessionShow(CLAUDE));
    await flush();
    s.deadAtOpen(0);
    await flush();
    expect(s.phase()).toEqual({ kind: "ended", atOpen: true });
    expect(s.header().end?.action).toBe("Reopen here");
    expect(s.api.adopt, "no mass respawn on a reload").not.toHaveBeenCalled();

    s.ev().onInput("\x1b[I");
    s.ev().onInput("\x03");
    expect(s.api.adopt, "a focus report and Ctrl+C wake nothing").not.toHaveBeenCalled();

    s.ev().onInput("f");
    s.ev().onInput("i");
    expect(s.api.adopt).toHaveBeenCalledTimes(1);
    s.ev().onInput("x");
    s.ev().onInput("\x7f");
    s.ev().onInput("x");
    await flush();
    s.live(1);
    s.screen.text = "Resumed\n\n> \n";
    s.ev().onInput("\r");
    expect(s.sent[1], "nothing typed while it draws").toEqual([]);
    await s.pass(TASK_QUIET_MS + 300);
    expect(s.sent[1], "in order, once").toEqual(["f", "i", "x", "\x7f", "x", "\r"]);
    // Live and delivered: the next key goes straight in.
    s.ev().onInput("!");
    expect(s.sent[1].at(-1)).toBe("!");
    expect(s.api.adopt).toHaveBeenCalledTimes(1);
    s.view.unmount();
  });

  it("passes the terminal's answers to the program coming back at once, never held behind the keys", async () => {
    const s = stageOn(sessionShow(CLAUDE));
    await flush();
    s.deadAtOpen(0);
    await flush();
    s.ev().onInput("a");
    expect(s.api.adopt).toHaveBeenCalledTimes(1);
    // Before it is live there is no program to answer: nothing goes anywhere.
    s.ev().onInput("\x1b[?1;2c");
    await flush();
    s.live(1);
    // Starting, the program asks what the terminal is, where the cursor is
    // and its colours; the terminal answers, between the first frame and the
    // quiet the held keys wait for. The reader types on meanwhile.
    const answers = ["\x1b[?62;22c", "\x1b[12;1R", "\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\"];
    for (const data of answers) s.ev().onInput(data);
    s.ev().onBinary("\x1b[M !!");
    s.ev().onInput("b");
    expect(s.sent[1], "the answers at once, in the order the terminal said them; the keys held").toEqual([...answers, "<bytes>"]);
    await s.pass(TASK_QUIET_MS + 300);
    expect(s.sent[1], "the keys once, in order, after them").toEqual([...answers, "<bytes>", "a", "b"]);
    expect(s.sent[0], "nothing to the dead pane").toEqual([]);
    expect(s.api.adopt).toHaveBeenCalledTimes(1);
    s.view.unmount();
  });

  it("reopens on a paste too, pasted as a paste", async () => {
    const s = stageOn(sessionShow(CODEX, "ledger"));
    await flush();
    s.deadAtOpen(0);
    await flush();
    s.ev().onPaste("fix the tests");
    expect(s.api.adopt).toHaveBeenCalledTimes(1);
    await flush();
    s.live(1);
    await s.pass(TASK_QUIET_MS + 300);
    expect(s.sent[1]).toEqual(["<paste>fix the tests"]);
    s.view.unmount();
  });

  it("lets the keys go, and says so, when the session comes back asking something", async () => {
    const s = stageOn(sessionShow(CLAUDE));
    await flush();
    s.deadAtOpen(0);
    await flush();
    s.ev().onInput("y");
    await flush();
    s.live(1);
    s.screen.text = "Do you trust the files in this folder?\n\n❯ 1. Yes, proceed\n  2. No, exit\n\nEnter to confirm · Esc to exit\n";
    await s.pass(TASK_QUIET_MS + 300);
    expect(s.sent[1], "a key must not answer a question it never saw").toEqual([]);
    expect(s.bar().notice).toBe(en["board.stage.keysNotSent"]);
    s.view.unmount();
  });

  it("lets the keys go, and says so, when the reopen is refused", async () => {
    const s = stageOn(sessionShow(CLAUDE), { adopt: async () => ({ ok: false, status: 500, error: "tmux could not start the session." }) });
    await flush();
    s.deadAtOpen(0);
    await flush();
    s.ev().onInput("h");
    await s.pass(400);
    expect(s.phase()).toEqual({ kind: "error", message: "tmux could not start the session.", reopen: true });
    expect(s.bar().notice).toBe(en["board.stage.keysNotSent"]);
    s.view.unmount();
  });

  it("gives up on keys it could not type within the wait", async () => {
    const s = stageOn(sessionShow(CLAUDE));
    await flush();
    s.deadAtOpen(0);
    await flush();
    s.ev().onInput("h");
    await flush();
    s.live(1);
    // Output that never goes quiet.
    for (let at = 0; at < REOPEN_INPUT_WAIT_MS + 1_000; at += 500) {
      s.conns[1].onData?.(new Uint8Array([46]));
      await s.pass(500);
    }
    expect(s.sent[1]).toEqual([]);
    expect(s.bar().notice).toBe(en["board.stage.keysNotSent"]);
    s.view.unmount();
  });
});

/** The controller alone, as the stage makes it, on the same fake deck. */
function controllerOn(ref: Ref, { adopt, open }: { adopt?: () => Promise<unknown>; open?: () => Promise<unknown> } = {}) {
  const s = { phase: { kind: "empty" } as StagePhase };
  const clock = { now: T0 };
  const conns: ConnectOptions[] = [];
  const sent: string[][] = [];
  const screen = { text: "" };
  const api = {
    status: vi.fn(), open: vi.fn(open ?? (async () => OPENED)), codexUpdated: vi.fn(async () => false),
    adopt: vi.fn(adopt ?? (async () => ({ ok: true, ticket: `t-adopt-${conns.length}`, target: { kind: "A", label: "" } }))),
  };
  const term = {
    cols: 80, rows: 24, write: (_d: unknown, done?: () => void) => { done?.(); }, reset() {}, resize() {}, setTheme() {},
    tmuxVersion() {}, viewAnswers() {}, focus() {}, blur() {}, hasFocus: () => false, applicationCursorKeys: () => false,
    scrollForInput() {}, setFontSize() {}, cell: () => null, screen: () => screen.text, dispose() {},
  } as unknown as StageTerminal;
  const ctl = createTerminalSession({
    ...DEFAULT_DEPS,
    api: api as never,
    connect: o => {
      const i = conns.push(o) - 1;
      sent.push([]);
      return {
        sendInput: (d: string | Uint8Array) => { sent[i].push(typeof d === "string" ? d : "<bytes>"); return true; },
        sendPaste: (d: string) => { sent[i].push(`<paste>${d}`); return true; },
        sendSize: () => true, sendColours: () => true, sendClaim: () => true, sendAck: () => true, close() {},
      } as unknown as TerminalConnection;
    },
    mount: () => Promise.resolve(term),
    now: () => clock.now,
  }, { onChange: snap => { s.phase = snap.phase; } }, { asks: true });
  ctl.mount({} as HTMLElement, { theme: {}, fontFamily: "mono" });
  const subject = { kind: "session" as const, ref: ref as never };
  ctl.show(subject);
  const key = subjectKey(subject);
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 100) {
      clock.now += Math.min(100, left);
      await vi.advanceTimersByTimeAsync(Math.min(100, left));
    }
    await flush();
  };
  return { ctl, s, api, conns, sent, screen, key, pass, clock };
}

describe("Send from Chat to a session that is not running (the controller)", () => {
  it("reopens a found-ended session, then answers ready once it has settled, and the message goes", async () => {
    const c = controllerOn(CLAUDE);
    await flush();
    c.conns[0].onExit?.({ reason: "ended", atOpen: true });
    await flush();
    expect(c.s.phase).toEqual({ kind: "ended", atOpen: true });
    const ready = c.ctl.reopenToSend(c.key);
    expect(c.api.adopt).toHaveBeenCalledTimes(1);
    await flush();
    c.conns[1].onReset?.({ cols: 80, rows: 24, seed: new Uint8Array(0) });
    let answered: boolean | null = null;
    void ready.then(v => { answered = v; });
    await c.pass(TASK_QUIET_MS / 2);
    expect(answered, "live, but still drawing: not yet").toBeNull();
    await c.pass(TASK_QUIET_MS);
    expect(await ready).toBe(true);
    expect(c.ctl.sendPrompt("carry on", c.key)).toBe("sent");
    expect(c.sent[1]).toEqual(["<paste>carry on", "\r"]);
    c.ctl.dispose();
  });

  it("reopens an ending the pane watched too: a message is a deliberate press", async () => {
    const c = controllerOn(CODEX);
    await flush();
    c.conns[0].onReset?.({ cols: 80, rows: 24, seed: new Uint8Array(0) });
    await c.pass(60_000);
    c.conns[0].onExit?.({ reason: "ended", exitStatus: 1 });
    await flush();
    expect(c.s.phase).toEqual({ kind: "ended" });
    const ready = c.ctl.reopenToSend(c.key);
    await flush();
    c.conns[1].onReset?.({ cols: 80, rows: 24, seed: new Uint8Array(0) });
    await c.pass(TASK_QUIET_MS + 300);
    expect(await ready).toBe(true);
    expect(c.api.adopt).toHaveBeenCalledTimes(1);
    c.ctl.dispose();
  });

  it("answers false, and reopens nothing more, when the reopened agent ends at once", async () => {
    const c = controllerOn(CLAUDE);
    await flush();
    c.conns[0].onExit?.({ reason: "ended", atOpen: true });
    await flush();
    const ready = c.ctl.reopenToSend(c.key);
    await flush();
    c.conns[1].onReset?.({ cols: 80, rows: 24, seed: new Uint8Array(0) });
    await c.pass(300);
    c.conns[1].onExit?.({ reason: "ended", exitStatus: 1 });
    await c.pass(300);
    expect(await ready).toBe(false);
    expect(c.s.phase).toEqual({ kind: "ended", unresumed: true });
    expect(await c.ctl.reopenToSend(c.key), "not resumed: Try again is a press").toBe(false);
    expect(c.api.adopt).toHaveBeenCalledTimes(1);
    c.ctl.dispose();
  });

  it("answers false for another subject, and while a session runs", async () => {
    const c = controllerOn(CLAUDE);
    await flush();
    c.conns[0].onReset?.({ cols: 80, rows: 24, seed: new Uint8Array(0) });
    expect(await c.ctl.reopenToSend("session:someone-else")).toBe(false);
    expect(await c.ctl.reopenToSend(c.key)).toBe(false);
    expect(c.api.adopt).not.toHaveBeenCalled();
    c.ctl.dispose();
  });
});

describe("an ask never outlives its moment", () => {
  const LIVE = { cols: 80, rows: 24, seed: new Uint8Array(0) };

  it("ends with any connection the pane makes: a later reconnect that finds the session gone resumes nothing", async () => {
    let answer: unknown = OPENED;
    const c = controllerOn(CLAUDE, { open: async () => answer });
    await flush();
    c.conns[0].onReset?.(LIVE);
    await c.pass(60_000);
    c.conns[0].onExit?.({ reason: "detached" });
    await flush();
    expect(c.s.phase).toEqual({ kind: "detached" });
    // A reopen from here attaches; the reader opens the session again meanwhile.
    let adopted!: (v: unknown) => void;
    c.api.adopt.mockImplementationOnce(() => new Promise(res => { adopted = res; }));
    c.ctl.adopt();
    expect(c.s.phase.kind).toBe("attaching");
    askReopen(CLAUDE.sessionId, c.clock.now);
    adopted({ ok: true, ticket: "t-adopt-1", target: { kind: "A", label: "" } });
    await flush();
    c.conns[1].onReset?.(LIVE);
    await c.pass(2_000);
    // Well within the ask's time, the deck restarts, and the agent did not
    // survive it: the reconnect finds the session gone.
    answer = GONE;
    c.conns[1].onExit?.({ reason: "server-shutdown" });
    await c.pass(5_000);
    expect(c.api.open).toHaveBeenCalledTimes(2);
    expect(c.api.adopt, "the one reopen pressed, nothing started by itself").toHaveBeenCalledTimes(1);
    expect(c.s.phase).toMatchObject({ kind: "not-attachable", target: { kind: "gone" }, busy: false });
    c.ctl.dispose();
  });

  it("is honoured by a reconnect that lands within its time", async () => {
    let answer: unknown = OPENED;
    const c = controllerOn(CLAUDE, { open: async () => answer });
    await flush();
    c.conns[0].onReset?.(LIVE);
    await c.pass(60_000);
    answer = { ok: false, status: 503, error: "The deck is restarting." };
    c.conns[0].onExit?.({ reason: "server-shutdown" });
    await flush();
    expect(c.s.phase.kind).toBe("attaching");
    askReopen(CLAUDE.sessionId, c.clock.now);
    await c.pass(3_000);
    answer = GONE;
    await c.pass(3_000);
    expect(c.api.adopt, "asked just now: reopened as Reopen here would be").toHaveBeenCalledTimes(1);
    c.ctl.dispose();
  });

  it("is let go by a reconnect that lands after its time", async () => {
    let answer: unknown = OPENED;
    const c = controllerOn(CLAUDE, { open: async () => answer });
    await flush();
    c.conns[0].onReset?.(LIVE);
    await c.pass(60_000);
    answer = { ok: false, status: 503, error: "The deck is restarting." };
    c.conns[0].onExit?.({ reason: "server-shutdown" });
    await flush();
    expect(c.s.phase.kind).toBe("attaching");
    askReopen(CLAUDE.sessionId, c.clock.now);
    await c.pass(REOPEN_ASK_MS + 5_000);
    answer = GONE;
    await c.pass(6_000);
    expect(c.api.adopt, "the deck came back too late for the ask").not.toHaveBeenCalled();
    expect(c.s.phase).toMatchObject({ kind: "not-attachable", target: { kind: "gone" } });
    c.ctl.dispose();
  });
});
