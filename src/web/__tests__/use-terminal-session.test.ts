// The stage's terminal session, driven through a fake WebSocket, a fake xterm
// and a fake deck API.
//
// The real protocol code (terminal-protocol.ts) sits between the fake socket
// and the controller, so each case plays the deck's frames exactly as the
// socket would carry them and reads back what the terminal was told to do and
// what went up the wire. The fake terminal keeps xterm's one ordering promise
// — a write's callback runs after everything queued before it is parsed, and
// before anything queued after it — and nothing more, so a case cannot pass by
// leaning on behaviour the real terminal lacks.
//
// The hook itself is a thin wrapper; its own cases at the end run it under
// fake-react and check only that it starts, switches and disposes the
// controller with the component.
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

vi.mock("react", async () => (await import("./fake-react")).react);

import { mount as mountComponent, flush } from "./fake-react";
import { forgetTerminalTextStep, setTerminalTextStep, setTerminalTextStepFor, terminalTextStep, terminalTextStepFor } from "../terminal-text-size";
import { MAX_MESSAGE_BYTES, connectTerminal, type TerminalConnection } from "../terminal-protocol";
import { CLEAN_END_MIN_LIVE_MS } from "../components/terminal/stage-model";
import { endView } from "../components/terminal/TerminalStage";
import { adoptTerminal, launchTerminal, type ApiFailure, type NotAttachable, type SessionRef, type TerminalStatus, type Ticketed, type Launched } from "../terminal-api";
import { askSteps, chatSteps, SUBMIT_WORDS } from "../ask-keys";
import { IMAGE_TAKE_WAIT_MS } from "../chat-images";
import type { ChatQuestion } from "../components/chat/chat-model";
import { holdFirstMessage } from "../terminal-task";
import { TASK_QUIET_MS, TASK_WAIT_MS } from "../use-terminal-session";
import {
  ACK_EVERY_BYTES,
  ASK_KEY_GAP_MS,
  ASK_SCREEN_POLL_MS,
  ASK_SCREEN_WAIT_MS,
  CTRL_V,
  ECHO_WINDOW_MS,
  ELSEWHERE_POLL_MS,
  EXIT_WATCH_POLL_MS,
  ENGINE_NO_RETURN_MSG,
  ENGINE_NO_RETURN_WINDOWS_MSG,
  NO_RETURN_MSG,
  NO_RETURN_WINDOWS_MSG,
  PASTE_TOO_LARGE_MSG,
  RECONNECT_DELAYS_MS,
  RECONNECT_GIVE_UP_MS,
  RESTART_FAST_MS,
  RESTART_POLL_MS,
  RESIZE_SETTLE_MS,
  SKIP_UNSUPPORTED_MSG,
  STOP_SLOW_MS,
  STREAM_QUIET_MS,
  TMUX_SETUP_GIVE_UP_MS,
  TMUX_SETUP_POLL_MS,
  agentCwdGone,
  agentFolderFailure,
  createTerminalSession,
  DECK_ACK_WINDOW_BYTES,
  RESEED_WAIT_MS,
  EVENTS_ONLY_MSG,
  eventsOnlyPhase,
  forgetKeyInFlight,
  pasteHoldsImage,
  showCursorFromTheStart,
  subjectKey,
  useTerminalSession,
  type SessionDeps,
  type SessionSnapshot,
  type StageTerminal,
  type StageTerminalEvents,
  type StageSubject,
  type LaunchedSession,
  type UseTerminalSessionOptions,
} from "../use-terminal-session";
import type { TerminalKey } from "../terminal-keys";
import { en } from "../i18n/en";
import { rememberRemotePane } from "../remote-panes";
import { IMAGE_SENDING_NOTE_MS } from "../remote-image";
import { nameTerminal } from "../terminal-typed";
import { devicesStore } from "../use-devices";
import { pasteOnCtrlV } from "../ctrl-v-paste";

// CHANGED ON PURPOSE (the UI in every language): the sentences are keys in the
// source; these read the English the catalog gives them, and the tests below
// still pin the words.
const ENGINE_NO_RETURN = en[ENGINE_NO_RETURN_MSG];
const ENGINE_NO_RETURN_WINDOWS = en[ENGINE_NO_RETURN_WINDOWS_MSG];
const NO_RETURN = en[NO_RETURN_MSG];
const NO_RETURN_WINDOWS = en[NO_RETURN_WINDOWS_MSG];
const PASTE_TOO_LARGE = en[PASTE_TOO_LARGE_MSG];

// ---------------------------------------------------------------------------
// The fakes.

/** A WebSocket the case drives (the SocketLike surface, nothing more). */
class FakeSocket {
  binaryType = "blob";
  readyState = 0;
  sent: Array<string | Uint8Array> = [];
  closedWith: Array<number | undefined> = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string | Uint8Array) {
    if (this.readyState !== 1) throw new Error(`send() while readyState is ${this.readyState}`);
    this.sent.push(typeof data === "string" ? data : new Uint8Array(data));
  }
  close(code?: number) { this.closedWith.push(code); this.readyState = 2; }
  open() { this.readyState = 1; this.onopen?.({}); }
  text(msg: unknown) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  binary(bytes: Uint8Array) { this.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }); }
  drop(code = 1006) { this.onerror?.({}); this.readyState = 3; this.onclose?.({ code }); }
  sentText() { return this.sent.filter((f): f is string => typeof f === "string").map(f => JSON.parse(f)); }
  sentBytes() { return this.sent.filter((f): f is Uint8Array => typeof f !== "string").map(b => new TextDecoder().decode(b)); }
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (d: Uint8Array | string) => (typeof d === "string" ? d : new TextDecoder().decode(d));

/** A terminal that records what it was told, in order, and parses only when
 *  the case says so — which is how a case sees what happens before reveal. */
class FakeTerminal implements StageTerminal {
  cols: number;
  rows: number;
  log: string[] = [];
  queue: Array<{ data: string; done?: () => void }> = [];
  theme: unknown = null;
  disposed = false;
  constructor(cols: number, rows: number) { this.cols = cols; this.rows = rows; }
  write(data: Uint8Array | string, done?: () => void) { this.queue.push({ data: dec(data), done }); }
  /** Parse everything queued, in order, running each write's callback after
   *  its own bytes — the promise xterm's write queue makes. */
  parse() {
    while (this.queue.length) {
      const { data, done } = this.queue.shift()!;
      if (data) this.log.push(`write ${JSON.stringify(data)}`);
      done?.();
    }
  }
  reset() { this.log.push("reset"); }
  resize(cols: number, rows: number) { this.cols = cols; this.rows = rows; this.log.push(`resize ${cols}x${rows}`); }
  setTheme(theme: unknown) { this.theme = theme; }
  versions: unknown[] = [];
  tmuxVersion(v: unknown) { this.versions.push(v); }
  answers: unknown[] = [];
  viewAnswers(kinds: unknown) { this.answers.push(kinds); }
  focus() { this.log.push("focus"); }
  blur() { this.log.push("blur"); }
  /** The terminal's input holds the focus, and the program asked for
   *  application cursor keys: set by the case. */
  focused = false;
  appKeys = false;
  hasFocus() { return this.focused; }
  applicationCursorKeys() { return this.appKeys; }
  scrollForInput() { this.log.push("scroll-for-input"); }
  /** The sizes the pane's text was set to, and the cell they draw: 8 × 18 at
   *  the stage's 13.3px, scaled with the text. */
  fontSizes: number[] = [];
  fontSize = 13.3;
  setFontSize(px: number) { this.fontSizes.push(px); this.fontSize = px; }
  /** What the pane told the terminal about being seen, in order. */
  seen: boolean[] = [];
  setVisible(on: boolean) { this.seen.push(on); }
  /** What the pane told the terminal about the page being hidden, in order. */
  aways: boolean[] = [];
  setAway(on: boolean) { this.aways.push(on); }
  cell() { return { w: 8 * this.fontSize / 13.3, h: 18 * this.fontSize / 13.3 }; }
  dispose() { this.disposed = true; }
}

const REF: SessionRef = { sessionId: "6f1c2d3e-0000-4000-8000-000000000001", provider: "claude", cwd: "/home/u/code/paycore" };
const OTHER: SessionRef = { sessionId: "6f1c2d3e-0000-4000-8000-000000000002", provider: "claude", cwd: "/home/u/personal/ccdeck" };
const REF_SUBJECT = subjectKey({ kind: "session", ref: REF });
const OTHER_SUBJECT = subjectKey({ kind: "session", ref: OTHER });
const ticketed = (ticket: string): Ticketed => ({ ok: true, ticket, target: { kind: "A", label: "attaches directly" } });
const failure = (status: number | null, error = "The deck did not answer."): ApiFailure => ({ ok: false, status, error });

interface Rig {
  deps: SessionDeps;
  sockets: FakeSocket[];
  terminal: () => FakeTerminal;
  events: () => StageTerminalEvents;
  mounts: number;
  clock: { now: number };
  open: ReturnType<typeof vi.fn>;
  adopt: ReturnType<typeof vi.fn>;
  launch: ReturnType<typeof vi.fn>;
  status: ReturnType<typeof vi.fn>;
  snaps: SessionSnapshot[];
  last: () => SessionSnapshot;
  cells: unknown[];
  launched: LaunchedSession[];
  notices: string[];
  resolveMount: () => void;
}

/** A controller wired to the fakes. `lazyMount` keeps xterm "loading" until
 *  the case resolves it, the way the dynamic import does in a browser.
 *  `windows`: the deck's sessions run in the Windows session host.
 *  `onLaunchAgain`: the stage's way to start the launch on show again. */
function rig({ lazyMount = false, windows = false, onLaunchAgain }: { lazyMount?: boolean; windows?: boolean; onLaunchAgain?: () => void } = {}) {
  const sockets: FakeSocket[] = [];
  let term: FakeTerminal | null = null;
  let events: StageTerminalEvents | null = null;
  let resolveMount = () => {};
  const clock = { now: 1_000_000 };
  const r = {
    sockets, clock, mounts: 0, snaps: [] as SessionSnapshot[], cells: [] as unknown[],
    launched: [] as LaunchedSession[], notices: [] as string[],
    open: vi.fn(async (_ref: SessionRef) => ticketed(`t${sockets.length + 1}`) as Ticketed | NotAttachable | ApiFailure),
    adopt: vi.fn(async (_ref: SessionRef) => ticketed("adopted") as Ticketed | ApiFailure),
    launch: vi.fn(async (_a: { agent: string; cwd: string }) =>
      ({ ok: true, sessionId: OTHER.sessionId, name: "ccdeck-claude-1a2b3c4d", ticket: "launched" }) as Launched | ApiFailure),
    status: vi.fn(async () => ({ ok: true, platform: "linux", tmux: { ok: true } }) as TerminalStatus | ApiFailure),
  } as unknown as Rig;
  r.terminal = () => { if (!term) throw new Error("no terminal yet"); return term; };
  r.events = () => { if (!events) throw new Error("not mounted"); return events; };
  r.last = () => r.snaps[r.snaps.length - 1];
  r.resolveMount = () => resolveMount();
  r.deps = {
    api: { status: r.status, open: r.open, adopt: r.adopt, launch: r.launch } as unknown as SessionDeps["api"],
    connect: options => connectTerminal({
      ...options,
      base: "http://127.0.0.1:4317/",
      createSocket: url => { const s = new FakeSocket(url); sockets.push(s); return s; },
    }),
    mount: (_host, init, ev) => {
      r.mounts += 1;
      events = ev;
      const made = new FakeTerminal(init.cols, init.rows);
      if (!lazyMount) { term = made; return Promise.resolve(made); }
      return new Promise<StageTerminal>(res => { resolveMount = () => { term = made; res(made); }; });
    },
    now: () => clock.now,
  };
  const ctl = createTerminalSession(r.deps, {
    onChange: s => r.snaps.push(s),
    onCell: c => r.cells.push(c),
    onLaunched: l => r.launched.push(l),
    onNotice: n => r.notices.push(n),
    ...(onLaunchAgain ? { onLaunchAgain } : {}),
  }, { windows });
  return { r, ctl };
}

const HOST = {} as HTMLElement;
const THEME = { background: "#14161b" };
const key = (over: Partial<TerminalKey>): TerminalKey =>
  ({ type: "keydown", key: "a", ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...over });

/** Show `ref` and play the deck through to a seeded, revealed pane. */
async function attach(r: Rig, ctl: ReturnType<typeof rig>["ctl"], ref = REF, seed = "SEED") {
  ctl.show({ kind: "session", ref });
  await flush();
  const s = r.sockets[r.sockets.length - 1];
  s.open();
  s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
  s.text({ t: "reset", cols: 120, rows: 40 });
  s.binary(enc(seed));
  r.terminal().parse();
  return s;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

// ---------------------------------------------------------------------------

describe("opening a session: write before reveal", () => {
  it("keeps Codex's cached RGB prompt bands theme-aware in seeds and output without reopening", async () => {
    const { r, ctl } = rig();
    ctl.resize(120, 40, false);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const native = "\x1b[48;2;54;55;57mPrompt\x1b[49m";
    const themed = "\x1b[48;5;237mPrompt\x1b[49m";
    const socket = await attach(r, ctl, { ...REF, provider: "codex" }, native);
    expect(r.terminal().log).toContain(`write ${JSON.stringify(themed)}`);
    expect(socket.sentText()).toContainEqual({ t: "ack", bytes: enc(native).byteLength });
    r.terminal().log.length = 0;
    socket.binary(enc(native.slice(0, 12)));
    socket.binary(enc(native.slice(12)));
    r.terminal().parse();
    expect(r.terminal().log).toEqual([`write ${JSON.stringify(themed)}`]);
    ctl.setTheme({ foreground: "#1f2328", background: "#fafaf8" });
    expect(r.open).toHaveBeenCalledTimes(1);
    expect(socket.sentBytes()).toEqual([]);
    ctl.dispose();
  });

  it("leaves Claude's RGB output untouched when the pane switches providers", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const native = "\x1b[48;2;54;55;57mPrompt\x1b[49m";
    await attach(r, ctl, { ...REF, provider: "codex" }, native);
    r.terminal().log.length = 0;
    await attach(r, ctl, OTHER, native);
    expect(r.terminal().log).toContain(`write ${JSON.stringify(native)}`);
    ctl.dispose();
  });

  it("asks for a ticket, sends its size first, and reveals the pane only once the seed is parsed", async () => {
    const { r, ctl } = rig();
    ctl.resize(120, 40, false);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "session", ref: REF });
    expect(r.last().phase).toEqual({ kind: "attaching", reconnect: false });
    await flush();
    // CHANGED ON PURPOSE: open sends size and colours like adopt (managed Codex attach)
    expect(r.open).toHaveBeenCalledWith(REF, {}, { cols: 120, rows: 40 }, undefined);
    const s = r.sockets[0];
    expect(s.url).toBe("ws://127.0.0.1:4317/api/terminal/attach?ticket=t1");
    s.open();
    expect(s.sentText()[0], "the first frame is the size, which starts the stream").toEqual({ t: "size", cols: 120, rows: 40 });

    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("\x1b[?1049hSEED"));
    expect(r.last().phase.kind, "nothing is revealed before the seed is parsed").toBe("attaching");
    r.terminal().parse();
    expect(r.terminal().log).toEqual(["reset", 'write "\\u001b[?1049hSEED"']);
    expect(r.last().phase).toEqual({ kind: "live", sizeOwner: "dock", readOnly: false });
    expect(r.cells, "the cell is measured once the pane has drawn").toEqual([{ w: 8, h: 18 }]);
  });

  it("writes the output that follows the seed after it, in the order it arrived", async () => {
    const { r, ctl } = rig();
    ctl.resize(100, 30, false);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "session", ref: REF });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "reset", cols: 100, rows: 30 });
    s.binary(enc("SEED"));
    s.binary(enc("one"));
    s.binary(enc("two"));
    r.terminal().parse();
    expect(r.terminal().log).toEqual(["reset", 'write "SEED"', 'write "one"', 'write "two"']);
  });

  it("applies a size asked for while the seed was on its way the moment the pane is revealed", async () => {
    // The first size seeds the pane; a later one only resizes it, and the TUI
    // redraws at the new size. A divider that moved during the attach must not
    // leave the terminal drawing that redraw at the size it was seeded at.
    const { r, ctl } = rig();
    ctl.resize(120, 40, false);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "session", ref: REF });
    await flush();
    const s = r.sockets[0];
    s.open();
    ctl.resize(100, 40, false);
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("SEED"));
    s.binary(enc("redrawn at 100"));
    r.terminal().parse();
    expect(r.terminal().log).toEqual(["reset", 'write "SEED"', "resize 100x40", 'write "redrawn at 100"']);
    expect(s.sentText().filter(m => m.t === "size").at(-1)).toEqual({ t: "size", cols: 100, rows: 40 });
  });

  it("holds everything the deck sent until xterm has loaded, then replays it in order", async () => {
    const { r, ctl } = rig({ lazyMount: true });
    ctl.resize(120, 40, false);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("SEED"));
    s.binary(enc("after"));
    expect(() => r.terminal(), "xterm is still on its way").toThrow();
    r.resolveMount();
    await flush();
    r.terminal().parse();
    expect(r.terminal().log).toEqual(["reset", 'write "SEED"', 'write "after"']);
    expect(r.last().phase.kind).toBe("live");
  });

  it("is a state card, not an error, when the session has no pane to attach to", async () => {
    const { r, ctl } = rig();
    const target = { kind: "C" as const, label: "This session was started outside the deck…", adoptable: true };
    r.open.mockResolvedValueOnce({ ok: false, target });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.last().phase).toEqual({ kind: "not-attachable", target, stillRunning: true, busy: false });
    expect(r.sockets, "no socket for a session that has no pane").toHaveLength(0);
  });

  it("resumes a saved conversation only after checking that it is closed", async () => {
    const { r, ctl } = rig();
    const resumeSaved = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const ref = { ...REF, saved: true as const };
    r.open.mockResolvedValueOnce({ ok: false, target: { kind: "gone", label: "ended", adoptable: true } });
    ctl.show({ kind: "session", ref, resumeSaved });
    await flush();
    expect(r.open.mock.invocationCallOrder[0]).toBeLessThan(r.adopt.mock.invocationCallOrder[0]!);
    expect(r.adopt).toHaveBeenCalledTimes(1);
    expect(r.adopt.mock.calls[0]?.[0]).toEqual(ref);
  });

  it("never auto-adopts a saved conversation held by another terminal", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValueOnce({ ok: false, target: { kind: "C", label: "held", adoptable: true } });
    ctl.show({ kind: "session", ref: { ...REF, saved: true }, resumeSaved: () => true });
    await flush();
    expect(r.adopt).not.toHaveBeenCalled();
    expect(r.last().phase).toMatchObject({ kind: "not-attachable", stillRunning: true });
    ctl.dispose();
  });

  describe("an ownership refusal on a saved conversation", () => {
    const unsure = { kind: "unsupported" as const, label: "The deck cannot tell whether this session is still running in another terminal.", reason: "may-be-running" };
    const ended = { kind: "gone" as const, label: "ended", adoptable: true };
    const saved = () => ({ ...REF, saved: true as const });

    it("starts nothing, keeps the card, and Try again looks again in place and resumes what has closed", async () => {
      const { r, ctl } = rig();
      const resumeSaved = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
      r.open.mockResolvedValueOnce({ ok: false, target: unsure }).mockResolvedValueOnce({ ok: false, target: ended });
      ctl.show({ kind: "session", ref: saved(), resumeSaved });
      await flush();
      expect(r.last().phase).toEqual({ kind: "error", message: unsure.label, ownership: true });
      expect(r.adopt, "refused: nothing is started").not.toHaveBeenCalled();
      const subject = r.last().subject;
      ctl.retry();
      await flush();
      expect(r.last().subject, "the same stage subject, so the same tab").toBe(subject);
      expect(r.open, "asked again for the same session").toHaveBeenCalledTimes(2);
      expect(r.open.mock.calls[1]?.[0]).toEqual(saved());
      expect(r.adopt, "found closed: resumed once, as the press would have").toHaveBeenCalledTimes(1);
      ctl.dispose();
    });

    it("keeps refusing for as long as the deck cannot tell, and still resumes once it can", async () => {
      const { r, ctl } = rig();
      r.open.mockResolvedValueOnce({ ok: false, target: unsure }).mockResolvedValueOnce({ ok: false, target: unsure })
        .mockResolvedValueOnce({ ok: false, target: ended });
      ctl.show({ kind: "session", ref: saved(), resumeSaved: vi.fn().mockReturnValueOnce(true).mockReturnValue(false) });
      await flush();
      ctl.retry();
      await flush();
      expect(r.last().phase).toMatchObject({ kind: "error", ownership: true });
      expect(r.adopt).not.toHaveBeenCalled();
      ctl.retry();
      await flush();
      expect(r.adopt).toHaveBeenCalledTimes(1);
      ctl.dispose();
    });

    it("never resumes on Try again a conversation that is held by a positively matched process", async () => {
      const { r, ctl } = rig();
      const held = { kind: "C" as const, label: "held", adoptable: true };
      r.open.mockResolvedValueOnce({ ok: false, target: unsure }).mockResolvedValueOnce({ ok: false, target: held });
      ctl.show({ kind: "session", ref: saved(), resumeSaved: vi.fn().mockReturnValueOnce(true).mockReturnValue(false) });
      await flush();
      ctl.retry();
      await flush();
      expect(r.adopt).not.toHaveBeenCalled();
      expect(r.last().phase).toMatchObject({ kind: "not-attachable", stillRunning: true });
      ctl.dispose();
    });

    it("does not resume on Try again a session that was not chosen from history", async () => {
      const { r, ctl } = rig();
      r.open.mockResolvedValueOnce({ ok: false, target: unsure }).mockResolvedValueOnce({ ok: false, target: ended });
      ctl.show({ kind: "session", ref: REF });
      await flush();
      expect(r.last().phase).toMatchObject({ kind: "error", ownership: true });
      ctl.retry();
      await flush();
      expect(r.adopt).not.toHaveBeenCalled();
      expect(r.last().phase).toMatchObject({ kind: "not-attachable", stillRunning: false });
      ctl.dispose();
    });

    it("forgets the wish when the stage moves to another session", async () => {
      const { r, ctl } = rig();
      r.open.mockResolvedValueOnce({ ok: false, target: unsure });
      ctl.show({ kind: "session", ref: saved(), resumeSaved: vi.fn().mockReturnValueOnce(true).mockReturnValue(false) });
      await flush();
      r.open.mockResolvedValueOnce({ ok: false, target: ended });
      ctl.show({ kind: "session", ref: OTHER });
      await flush();
      expect(r.adopt).not.toHaveBeenCalled();
      ctl.dispose();
    });

    it("marks only the ownership refusals: tmux not answering is no ownership card", async () => {
      const { r, ctl } = rig();
      r.open.mockResolvedValueOnce({ ok: false, target: { kind: "unsupported", label: "tmux is not answering right now.", reason: "not-answering" } });
      ctl.show({ kind: "session", ref: saved(), resumeSaved: () => true });
      await flush();
      expect(r.last().phase).toEqual({ kind: "error", message: "tmux is not answering right now." });
      ctl.dispose();
    });
  });

  it("says tmux is missing as a fact, with its install line, and keeps saying it while it checks again", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValue({ ok: false, target: { kind: "unsupported", label: "The terminal runs on tmux…", reason: "missing" } });
    r.status.mockResolvedValue({ ok: true, platform: "linux", tmux: { ok: false, reason: "missing", install: "sudo apt install tmux" } });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.last().phase).toEqual({ kind: "tmux-missing", reason: "missing", install: "sudo apt install tmux", busy: false });
    ctl.retry();
    expect(r.last().phase, "Check again keeps the fact up").toMatchObject({ kind: "tmux-missing", busy: true });
    await flush();
    expect(r.last().phase).toMatchObject({ kind: "tmux-missing", busy: false });
    expect(r.open).toHaveBeenCalledTimes(2);
  });

  it("draws a refusal as a sentence the deck wrote", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValueOnce(failure(404, "The Command Panel is not switched on for this deck."));
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.last().phase).toEqual({ kind: "error", message: "The Command Panel is not switched on for this deck." });
  });
});

describe("switching sessions on the one terminal", () => {
  it("resets and seeds the same terminal for the next session, and drops the last one's socket", async () => {
    const { r, ctl } = rig();
    ctl.resize(120, 40, false);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const first = await attach(r, ctl, REF, "A");
    ctl.show({ kind: "session", ref: OTHER });
    expect(first.closedWith, "the old view leaves; its tmux session keeps running").toEqual([1000]);
    expect(r.last().phase).toEqual({ kind: "attaching", reconnect: false });
    expect(r.last().subject, "a snapshot names the subject it describes, from the switch's first one on")
      .toBe(subjectKey({ kind: "session", ref: OTHER }));
    first.binary(enc("late output from A"));
    await flush();
    const second = r.sockets[1];
    second.open();
    second.text({ t: "reset", cols: 120, rows: 40 });
    second.binary(enc("B"));
    r.terminal().parse();
    expect(r.mounts, "one terminal for the stage's whole life").toBe(1);
    expect(r.terminal().log).toEqual(["reset", 'write "A"', "reset", 'write "B"']);
    expect(r.last().phase.kind).toBe("live");
  });

  it("treats the same subject handed again as no switch at all", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    await attach(r, ctl);
    ctl.show({ kind: "session", ref: { ...REF } });
    await flush();
    expect(r.open).toHaveBeenCalledTimes(1);
    expect(subjectKey({ kind: "session", ref: REF })).toBe(subjectKey({ kind: "session", ref: { ...REF, cwd: "/elsewhere" } }));
  });

  it("goes quiet for the empty stage", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    ctl.show({ kind: "empty" });
    expect(s.closedWith).toEqual([1000]);
    expect(r.last().phase).toEqual({ kind: "empty" });
  });
});

describe("telling the deck what the terminal has parsed", () => {
  it("acknowledges the seed at once, then every 64 KiB parsed, and never for a connection it has left", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl); // seed "SEED", already parsed by attach
    const acks = () => s.sentText().filter(m => m.t === "ack").map(m => m.bytes);
    expect(acks(), "the seed: how the deck learns this panel acknowledges").toEqual([4]);
    const big = new Uint8Array(ACK_EVERY_BYTES / 2).fill(0x61);
    s.binary(big);
    r.terminal().parse();
    expect(acks(), "half a step parsed: nothing yet").toEqual([4]);
    s.binary(big);
    expect(acks(), "received is not parsed").toEqual([4]);
    r.terminal().parse();
    expect(acks()).toEqual([4, 4 + ACK_EVERY_BYTES]);
    // Bytes still in the write queue when the panel moves on are not counted
    // against the next connection.
    s.binary(new Uint8Array(ACK_EVERY_BYTES).fill(0x62));
    s.drop();
    r.terminal().parse();
    expect(acks()).toEqual([4, 4 + ACK_EVERY_BYTES]);
  });
});

describe("a hidden page: the pane holds what the deck sends and catches up in its turn", () => {
  const frame = () => vi.advanceTimersByTimeAsync(17);
  async function away() {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    const acks = () => s.sentText().filter(m => m.t === "ack").map(m => m.bytes);
    const writes = () => r.terminal().log.filter(l => l.startsWith("write "));
    return { r, ctl, s, acks, writes };
  }
  const WINDOW_CHUNKS = DECK_ACK_WINDOW_BYTES / ACK_EVERY_BYTES;
  const chunk = () => new Uint8Array(ACK_EVERY_BYTES).fill(0x61);

  it("parses nothing while away, and writes all of it, in order, in its own turn once back", async () => {
    const { r, ctl, s, writes } = await away();
    ctl.setAway(true);
    s.binary(enc("one"));
    s.binary(enc("two"));
    expect(r.terminal().queue, "nothing reaches xterm while the page is hidden").toEqual([]);
    ctl.setAway(false);
    expect(r.terminal().queue, "not in the instant the page came back").toEqual([]);
    await frame();
    r.terminal().parse();
    expect(writes().slice(-2)).toEqual(['write "one"', 'write "two"']);
    s.binary(enc("three"));
    r.terminal().parse();
    expect(writes().slice(-1), "after its turn, output goes straight through again").toEqual(['write "three"']);
  });

  it("output that comes between the page's return and the pane's turn waits behind what was held", async () => {
    const { r, ctl, s, writes } = await away();
    ctl.setAway(true);
    s.binary(enc("held"));
    ctl.setAway(false);
    s.binary(enc("between"));
    expect(r.terminal().queue).toEqual([]);
    await frame();
    r.terminal().parse();
    expect(writes().slice(-2)).toEqual(['write "held"', 'write "between"']);
  });

  it("held up to the deck's window, it is written: the deck has not let anything go", async () => {
    const { r, ctl, s, acks, writes } = await away();
    ctl.setAway(true);
    for (let i = 0; i < WINDOW_CHUNKS; i++) s.binary(chunk());
    ctl.setAway(false);
    await frame();
    r.terminal().parse();
    expect(writes()).toHaveLength(1 + WINDOW_CHUNKS);
    expect(acks().at(-1)).toBe(4 + DECK_ACK_WINDOW_BYTES);
  });

  it("behind by more than the window, it says it took it all and waits for the deck's new seed instead of writing it", async () => {
    const { r, ctl, s, acks, writes } = await away();
    ctl.setAway(true);
    for (let i = 0; i <= WINDOW_CHUNKS; i++) s.binary(chunk());
    expect(acks(), "nothing acknowledged while away").toEqual([4]);
    ctl.setAway(false);
    await frame();
    expect(acks(), "all of it, at once: the deck seeds again on hearing it").toEqual([4, 4 + DECK_ACK_WINDOW_BYTES + ACK_EVERY_BYTES]);
    expect(r.terminal().queue, "and none of it is parsed").toEqual([]);
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("FRESH"));
    r.terminal().parse();
    await vi.advanceTimersByTimeAsync(RESEED_WAIT_MS);
    r.terminal().parse();
    expect(writes().slice(1), "only the seed is drawn").toEqual(['write "FRESH"']);
  });

  it("when no seed comes after all, what was held is written late, then what came meanwhile, and none of it is acknowledged twice", async () => {
    const { r, ctl, s, acks, writes } = await away();
    ctl.setAway(true);
    for (let i = 0; i <= WINDOW_CHUNKS; i++) s.binary(chunk());
    ctl.setAway(false);
    await frame();
    s.binary(enc("late"));
    await vi.advanceTimersByTimeAsync(RESEED_WAIT_MS / 2);
    expect(r.terminal().queue, "still waiting for the seed").toEqual([]);
    await vi.advanceTimersByTimeAsync(RESEED_WAIT_MS / 2);
    r.terminal().parse();
    expect(writes()).toHaveLength(1 + WINDOW_CHUNKS + 2);
    expect(writes().at(-1)).toBe('write "late"');
    expect(acks(), "the held bytes were acknowledged once, on return").toEqual([4, 4 + DECK_ACK_WINDOW_BYTES + ACK_EVERY_BYTES]);
  });

  it("a seed that lands while away makes what was held before it moot", async () => {
    const { r, ctl, s, writes } = await away();
    ctl.setAway(true);
    s.binary(enc("stale"));
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("SEED2"));
    s.binary(enc("after"));
    ctl.setAway(false);
    await frame();
    r.terminal().parse();
    expect(writes().slice(1)).toEqual(['write "SEED2"', 'write "after"']);
  });

  it("a connection left while away drops what it held", async () => {
    const { r, ctl, s, writes } = await away();
    ctl.setAway(true);
    s.binary(enc("gone"));
    ctl.show({ kind: "empty" });
    ctl.setAway(false);
    await frame();
    r.terminal().parse();
    expect(writes().slice(1)).toEqual([]);
  });

  it("a session disposed before its turn takes the turn back", async () => {
    const { ctl, s } = await away();
    ctl.setAway(true);
    s.binary(enc("held"));
    ctl.setAway(false);
    ctl.dispose();
    await frame();
    const { paneTurnsWaiting } = await import("../pane-return");
    expect(paneTurnsWaiting()).toBe(0);
  });
});

describe("a deck restart under a live pane (scenario S3)", () => {
  it("keeps the frame, reconnects with a fresh ticket, and asks every 250 ms while a restarting deck is down", async () => {
    const { r, ctl } = rig();
    ctl.resize(120, 40, false);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    s.text({ t: "exit", reason: "server-shutdown" });
    expect(r.last().phase, "the frozen frame stays up").toEqual({ kind: "attaching", reconnect: true });
    expect(r.terminal().log.filter(l => l === "reset"), "nothing is cleared yet").toHaveLength(1);

    r.open.mockResolvedValueOnce(failure(null));
    await vi.advanceTimersByTimeAsync(RESTART_POLL_MS);
    expect(r.open).toHaveBeenCalledTimes(2);
    expect(r.last().phase).toEqual({ kind: "attaching", reconnect: true });

    await vi.advanceTimersByTimeAsync(RESTART_POLL_MS - 1);
    expect(r.open, "a deck on its way back is asked at the same pace, not backed off").toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.open).toHaveBeenCalledTimes(3);
    const back = r.sockets[1];
    expect(back.url, "a fresh ticket, never the spent one").toMatch(/ticket=t2$/);
    back.open();
    back.text({ t: "reset", cols: 120, rows: 40 });
    back.binary(enc("AGAIN"));
    r.terminal().parse();
    expect(r.last().phase.kind).toBe("live");
  });

  it("backs off as before once a restart has taken longer than a restart takes", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    r.open.mockResolvedValue(failure(null));
    s.text({ t: "exit", reason: "server-shutdown" });
    const before = r.open.mock.calls.length;
    // The first ask was set going in the fast window; by the time it fails,
    // the restart has outlasted the window.
    r.clock.now += RESTART_FAST_MS + 1;
    await vi.advanceTimersByTimeAsync(RESTART_POLL_MS);
    expect(r.open.mock.calls.length, "the first ask, set going in the fast window").toBe(before + 1);
    await vi.advanceTimersByTimeAsync(RESTART_POLL_MS);
    expect(r.open.mock.calls.length, "past the fast window the ladder applies").toBe(before + 1);
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAYS_MS[1] - RESTART_POLL_MS);
    expect(r.open.mock.calls.length).toBe(before + 2);
  });

  it("treats a socket that simply drops the same way, on the backoff ladder", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    s.drop();
    expect(r.last().phase).toEqual({ kind: "attaching", reconnect: true });
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAYS_MS[0]);
    expect(r.open).toHaveBeenCalledTimes(2);
  });

  it("gives up with a sentence once the deck has been gone for two minutes", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    r.open.mockResolvedValue(failure(null));
    s.text({ t: "exit", reason: "server-shutdown" });
    for (let i = 0; i < 40 && r.last().phase.kind === "attaching"; i++) {
      r.clock.now += 5000;
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(r.clock.now - 1_000_000).toBeGreaterThan(RECONNECT_GIVE_UP_MS);
    expect(r.last().phase.kind).toBe("error");
    expect((r.last().phase as { message: string }).message).toMatch(/still running in tmux/);
    expect(r.last().phase).toEqual({ kind: "error", message: NO_RETURN });
  });

  it("on Windows, says the session is still running in the session host when the deck does not come back", async () => {
    const { r, ctl } = rig({ windows: true });
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    r.open.mockResolvedValue(failure(null));
    s.text({ t: "exit", reason: "server-shutdown" });
    for (let i = 0; i < 40 && r.last().phase.kind === "attaching"; i++) {
      r.clock.now += 5000;
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(r.last().phase).toEqual({ kind: "error", message: NO_RETURN_WINDOWS });
    expect(NO_RETURN_WINDOWS).toBe("The deck did not come back. The session is still running in the session host; try again once the deck is up.");
    expect(NO_RETURN_WINDOWS).not.toMatch(/tmux/);
  });
});

describe("a deck whose sessions run in the Windows session host", () => {
  it("offers an ended Claude console its Reopen here, and adopts it like on Linux", async () => {
    const { r, ctl } = rig({ windows: true });
    r.open.mockResolvedValue({ ok: false, target: { kind: "gone", label: "ended", adoptable: true } });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.last().phase).toMatchObject({ kind: "not-attachable", stillRunning: false });
    expect(r.last().phase).not.toHaveProperty("noReopen");
    ctl.adopt();
    await flush();
    expect(r.adopt).toHaveBeenCalledTimes(1);
  });

  it("says a session the engine does not know cannot be reopened, never 'quit it there'", async () => {
    const { r, ctl } = rig({ windows: true });
    r.open.mockResolvedValue({ ok: false, target: { kind: "C", label: "x", adoptable: false } });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.last().phase).toMatchObject({ kind: "not-attachable", noReopen: "claude" });
    const codex = rig({ windows: true });
    (codex.r.deps.api as unknown as Record<string, unknown>).checkFolder = async (cwd: string) => ({ ok: true, cwd });
    codex.r.open.mockResolvedValue({ ok: false, target: { kind: "gone", label: "x", adoptable: false } });
    codex.ctl.show({ kind: "session", ref: { ...REF, provider: "codex" } });
    await flush();
    expect(codex.r.last().phase).toMatchObject({ kind: "not-attachable", noReopen: "codex" });
    // Elsewhere nothing changes: the card is the deck's own.
    const linux = rig();
    linux.r.open.mockResolvedValue({ ok: false, target: { kind: "C", label: "x", adoptable: false } });
    linux.ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(linux.r.last().phase).not.toHaveProperty("noReopen");
  });

  it("says a refusal that would have been tmux missing elsewhere as the deck wrote it, and asks nothing about tmux", async () => {
    const { r, ctl } = rig({ windows: true });
    r.open.mockResolvedValue({ ok: false, target: { kind: "unsupported", label: "The Command Panel cannot open this session here." } });
    r.status.mockResolvedValue({ ok: true, platform: "win32", tmux: { ok: false, reason: "unsupported-platform" } });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.last().phase).toEqual({ kind: "error", message: "The Command Panel cannot open this session here." });
    expect(r.status, "no tmux to ask about").not.toHaveBeenCalled();

    const linux = rig();
    linux.r.open.mockResolvedValue({ ok: false, target: { kind: "unsupported", label: "The terminal runs on tmux…", reason: "missing" } });
    linux.r.status.mockResolvedValue({ ok: true, platform: "linux", tmux: { ok: false, reason: "missing", install: "sudo apt install tmux" } });
    linux.ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(linux.r.status, "elsewhere tmux is asked about, as before").toHaveBeenCalledTimes(1);
    expect(linux.r.last().phase.kind).toBe("tmux-missing");
  });
});

describe("checking an external terminal", () => {
  it("checks whether the original stopped before offering to resume", async () => {
    const { r, ctl } = rig();
    const external = { kind: "C" as const, label: "running elsewhere", adoptable: true };
    r.open.mockResolvedValueOnce({ ok: false, target: external });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.last().phase).toMatchObject({ kind: "not-attachable", stillRunning: true });
    r.open.mockResolvedValueOnce({ ok: false, target: { kind: "gone", label: "ended", adoptable: true } });
    ctl.adopt();
    await flush();
    expect(r.adopt).not.toHaveBeenCalled();
    expect(r.last().phase).toMatchObject({ kind: "not-attachable", target: { kind: "gone" }, stillRunning: false });
    ctl.adopt();
    await flush();
    expect(r.adopt).toHaveBeenCalledTimes(1);
    expect(r.sockets[0].url).toMatch(/ticket=adopted$/);
  });

  // #97: quitting the session in its own terminal turns the card into Reopen
  // here without a press. The look is a read; it never adopts or stops.
  it("looks again on its own while the session runs elsewhere, and offers Reopen here once it stopped", async () => {
    const { r, ctl } = rig();
    const external = { kind: "C" as const, label: "running elsewhere", adoptable: true };
    r.open.mockResolvedValue({ ok: false, target: external });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.open).toHaveBeenCalledTimes(1);
    const shown = r.snaps.length;
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.open, "one look per interval").toHaveBeenCalledTimes(2);
    expect(r.open.mock.calls[1][0]).toEqual(REF);
    expect(r.snaps.length, "still running: the card is left as it is").toBe(shown);
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.open).toHaveBeenCalledTimes(3);

    r.open.mockResolvedValue({ ok: false, target: { kind: "gone", label: "ended", adoptable: true } });
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.last().phase).toEqual({ kind: "not-attachable", target: { kind: "gone", label: "ended", adoptable: true }, stillRunning: false, busy: false });
    expect(r.adopt, "Reopen here waits for the press").not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS * 3);
    expect(r.open, "nothing more to look for once it can be reopened").toHaveBeenCalledTimes(4);
    ctl.adopt();
    await flush();
    expect(r.adopt).toHaveBeenCalledTimes(1);
  });

  // An open the engine answers by starting a client (a Codex conversation
  // loaded in the local Codex app server) starts it in the pane: the first
  // open and every look carry the pane's size and colours, as an adopt does.
  it("opens, and looks again, at the pane's size and in its colours as they are then", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValue({ ok: false, target: { kind: "C", label: "running elsewhere", adoptable: true } });
    ctl.resize(132, 41, false);
    ctl.setTheme({ foreground: "#E6E6E6", background: "rgb(250, 250, 248)" });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.open).toHaveBeenCalledTimes(1);
    expect(r.open.mock.calls[0], "the first open").toEqual([REF, {}, { cols: 132, rows: 41 }, { fg: "#e6e6e6", bg: "#fafaf8" }]);
    ctl.resize(100, 30, false);
    ctl.setTheme({ foreground: "#e6e6e6", background: "#14161b" });
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.open).toHaveBeenCalledTimes(2);
    expect(r.open.mock.calls[1], "the look while it runs elsewhere").toEqual([REF, {}, { cols: 100, rows: 30 }, { fg: "#e6e6e6", bg: "#14161b" }]);
  });

  it("keeps the card through a failed look, and attaches when the session has a pane again", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValueOnce({ ok: false, target: { kind: "C", label: "running elsewhere", adoptable: true } });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    r.open.mockResolvedValueOnce(failure(null));
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.last().phase, "a deck that blinked is not news").toMatchObject({ kind: "not-attachable", stillRunning: true, busy: false });
    // Reopened from another tab: it is the deck's pane now, and the stage shows it.
    r.open.mockResolvedValueOnce(ticketed("t9"));
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.sockets).toHaveLength(1);
    expect(r.sockets[0].url).toMatch(/ticket=t9$/);
  });

  it("does not look while the page is hidden, and stops when the stage shows something else", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValue({ ok: false, target: { kind: "C", label: "running elsewhere", adoptable: true } });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    const g = globalThis as { document?: unknown };
    const had = "document" in g;
    const before = g.document;
    g.document = { visibilityState: "hidden" };
    try {
      await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS * 3);
      expect(r.open, "a hidden tab asks nothing").toHaveBeenCalledTimes(1);
    } finally {
      if (had) g.document = before; else delete g.document;
    }
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.open, "shown again, it looks again").toHaveBeenCalledTimes(2);

    r.open.mockResolvedValue(ticketed("other"));
    ctl.show({ kind: "session", ref: OTHER });
    await flush();
    const calls = r.open.mock.calls.length;
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS * 3);
    expect(r.open.mock.calls.slice(calls).map(c => c[0]), "nothing more about the session that left").not.toContainEqual(REF);
  });

  it("looks again after a refused Reopen here says it is still running", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValueOnce({ ok: false, target: { kind: "gone", label: "ended", adoptable: true } });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    r.adopt.mockResolvedValueOnce(failure(409, "still-running"));
    ctl.adopt();
    await flush();
    // Held after this pane's own press: its card says so (StageBody).
    expect(r.last().phase).toMatchObject({ kind: "not-attachable", stillRunning: true, busy: false, held: "claude" });
    r.open.mockResolvedValueOnce({ ok: false, target: { kind: "gone", label: "ended", adoptable: true } });
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.last().phase).toMatchObject({ kind: "not-attachable", target: { kind: "gone" }, stillRunning: false });
    expect(r.last().phase, "freed, the plain card again").not.toHaveProperty("held");
    expect(r.adopt).toHaveBeenCalledTimes(1);
  });
});

// Resume here after exit: armed on the card of a Claude session running in a
// terminal outside the deck, the stage looks closely at that exact session
// and, once nothing holds it any more, reopens it here by itself — the adopt
// Reopen here would have made, never a new conversation. Cancel puts the card
// back as it was. Only the session on show is ever asked about or adopted.
describe("resume here after exit", () => {
  const external = { kind: "C" as const, label: "running elsewhere", adoptable: true };
  const gone = { kind: "gone" as const, label: "ended", adoptable: true };
  const elsewhere = { kind: "not-attachable", target: external, stillRunning: true, busy: false } as const;

  async function runningElsewhere(opts: Parameters<typeof rig>[0] = {}, ref = REF) {
    const made = rig(opts);
    made.r.open.mockResolvedValue({ ok: false, target: external });
    made.ctl.show({ kind: "session", ref });
    await flush();
    expect(made.r.last().phase).toEqual(elsewhere);
    return made;
  }

  it("arms only on the card of a Claude session still running elsewhere, and only once", async () => {
    const { r, ctl } = await runningElsewhere();
    const opens = r.open.mock.calls.length;
    ctl.resumeAfterExit();
    expect(r.last().phase).toEqual({ ...elsewhere, awaitingExit: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(r.open, "a first look at once: it may have been quit since the last one").toHaveBeenCalledTimes(opens + 1);
    const snaps = r.snaps.length;
    ctl.resumeAfterExit();
    ctl.resumeAfterExit();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.snaps.length, "a second press changes nothing").toBe(snaps);
    expect(r.open, "and asks nothing more").toHaveBeenCalledTimes(opens + 1);

    // Not for Codex, whose idle session outside the deck holds nothing the
    // deck can see; not on Windows; not on a card for a session that ended.
    const codex = await runningElsewhere({}, { ...REF, provider: "codex" });
    codex.ctl.resumeAfterExit();
    expect(codex.r.last().phase).toEqual(elsewhere);
    const win = await runningElsewhere({ windows: true });
    win.ctl.resumeAfterExit();
    expect(win.r.last().phase).toEqual(elsewhere);
    const ended = rig();
    ended.r.open.mockResolvedValue({ ok: false, target: gone });
    ended.ctl.show({ kind: "session", ref: REF });
    await flush();
    ended.ctl.resumeAfterExit();
    expect(ended.r.last().phase).not.toHaveProperty("awaitingExit");
    expect(ended.r.adopt).not.toHaveBeenCalled();
  });

  it("keeps waiting while the session is busy there, looking closely even with the page hidden", async () => {
    const { r, ctl } = await runningElsewhere();
    ctl.resumeAfterExit();
    await vi.advanceTimersByTimeAsync(0);
    const opens = r.open.mock.calls.length;
    const g = globalThis as { document?: unknown };
    const had = "document" in g;
    const before = g.document;
    g.document = { visibilityState: "hidden" };
    try {
      await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS * 4);
    } finally {
      if (had) g.document = before; else delete g.document;
    }
    expect(r.open.mock.calls.length - opens, "one look per short interval, the page hidden or not").toBe(4);
    expect(r.open.mock.calls.every(c => c[0] === REF), "only the session on show is asked about").toBe(true);
    expect(r.adopt, "a session still running is never reopened beside itself").not.toHaveBeenCalled();
    expect(r.last().phase).toEqual({ ...elsewhere, awaitingExit: true });
  });

  it("reopens the same conversation here by itself once the session stopped there", async () => {
    const { r, ctl } = await runningElsewhere();
    ctl.resumeAfterExit();
    await vi.advanceTimersByTimeAsync(0);
    r.open.mockResolvedValue({ ok: false, target: gone });
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
    expect(r.adopt, "no press").toHaveBeenCalledTimes(1);
    expect(r.adopt.mock.calls[0][0], "the same session, by its id, in its own folder").toEqual(REF);
    expect(r.launch, "never a new conversation").not.toHaveBeenCalled();
    expect(r.sockets.map(x => x.url).at(-1)).toMatch(/ticket=adopted$/);
    // Once its pane is up the wait is over: nothing more is looked at.
    const opens = r.open.mock.calls.length;
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS * 3);
    expect(r.open).toHaveBeenCalledTimes(opens);
    expect(r.adopt).toHaveBeenCalledTimes(1);
  });

  it("asks about the folder first, as Reopen here does, and names a folder that went away", async () => {
    const { r, ctl } = await runningElsewhere();
    const checkFolder = vi.fn(async () => ({ ok: false, code: "missing" }) as const);
    (r.deps.api as { checkFolder?: unknown }).checkFolder = checkFolder;
    ctl.resumeAfterExit();
    await vi.advanceTimersByTimeAsync(0);
    r.open.mockResolvedValue({ ok: false, target: gone });
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
    expect(checkFolder).toHaveBeenCalledWith(REF.cwd);
    expect(r.adopt, "never resumed anywhere else").not.toHaveBeenCalled();
    expect(r.last().phase).toMatchObject({ kind: "folder-gone", cwd: REF.cwd });
  });

  it("adopts past an ended deck pane of its own instead of showing that pane's last frame", async () => {
    const { r, ctl } = await runningElsewhere();
    ctl.resumeAfterExit();
    await vi.advanceTimersByTimeAsync(0);
    const sockets = r.sockets.length;
    r.open.mockResolvedValue({ ok: true, ticket: "dead-frame", target: gone });
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
    expect(r.adopt).toHaveBeenCalledTimes(1);
    expect(r.sockets.slice(sockets).map(x => x.url), "the dead frame's ticket is never used").not.toContainEqual(expect.stringMatching(/dead-frame/));
  });

  it("shows the pane another tab already reopened it in, and starts nothing", async () => {
    const { r, ctl } = await runningElsewhere();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.resumeAfterExit();
    await vi.advanceTimersByTimeAsync(0);
    r.open.mockResolvedValue(ticketed("other-tab"));
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
    expect(r.adopt).not.toHaveBeenCalled();
    const s = r.sockets.at(-1)!;
    expect(s.url).toMatch(/ticket=other-tab$/);
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("RESUMED"));
    r.terminal().parse();
    expect(r.last().phase).toEqual({ kind: "live", sizeOwner: "dock", readOnly: false });
    // The wait ended with the card: a later card for this session is plain.
    const opens = r.open.mock.calls.length;
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS * 3);
    expect(r.open).toHaveBeenCalledTimes(opens);
  });

  it("keeps waiting when the deck says something took the session first", async () => {
    const { r, ctl } = await runningElsewhere();
    ctl.resumeAfterExit();
    await vi.advanceTimersByTimeAsync(0);
    r.open.mockResolvedValueOnce({ ok: false, target: gone });
    r.adopt.mockResolvedValueOnce(failure(409, "still-running"));
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
    expect(r.adopt).toHaveBeenCalledTimes(1);
    expect(r.last().phase).toMatchObject({ kind: "not-attachable", stillRunning: true, busy: false, awaitingExit: true });
    // Free again: reopened then.
    r.open.mockResolvedValue({ ok: false, target: gone });
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
    expect(r.adopt).toHaveBeenCalledTimes(2);
    expect(r.sockets.at(-1)?.url).toMatch(/ticket=adopted$/);
  });

  it("ends the wait on a refused reopen, whose card offers Try again", async () => {
    const { r, ctl } = await runningElsewhere();
    ctl.resumeAfterExit();
    await vi.advanceTimersByTimeAsync(0);
    r.open.mockResolvedValue({ ok: false, target: gone });
    r.adopt.mockResolvedValueOnce(failure(500, "The deck could not start Claude Code here."));
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
    expect(r.last().phase).toEqual({ kind: "error", message: "The deck could not start Claude Code here.", reopen: true });
    const opens = r.open.mock.calls.length;
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS * 3);
    expect(r.open, "no more looks once it has said why").toHaveBeenCalledTimes(opens);
    expect(r.adopt).toHaveBeenCalledTimes(1);
    ctl.retry();
    await flush();
    expect(r.adopt, "Try again reopens the same session").toHaveBeenCalledTimes(2);
    expect(r.adopt.mock.calls[1][0]).toEqual(REF);
  });

  it("Cancel stops waiting and leaves the card and the session as they were", async () => {
    const { r, ctl } = await runningElsewhere();
    ctl.resumeAfterExit();
    await vi.advanceTimersByTimeAsync(0);
    ctl.stopWaitingForExit();
    expect(r.last().phase, "the card as before arming").toEqual(elsewhere);
    const opens = r.open.mock.calls.length;
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
    expect(r.open, "back to the quiet look").toHaveBeenCalledTimes(opens);
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS - EXIT_WATCH_POLL_MS);
    expect(r.open).toHaveBeenCalledTimes(opens + 1);
    r.open.mockResolvedValue({ ok: false, target: gone });
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.last().phase, "stopped there: Reopen here, on its press").toEqual({ kind: "not-attachable", target: gone, stillRunning: false, busy: false });
    expect(r.adopt).not.toHaveBeenCalled();
    ctl.stopWaitingForExit();
    expect(r.adopt).not.toHaveBeenCalled();
  });

  it("ends the wait when the stage shows another session", async () => {
    const { r, ctl } = await runningElsewhere();
    ctl.resumeAfterExit();
    await vi.advanceTimersByTimeAsync(0);
    ctl.show({ kind: "session", ref: OTHER });
    await flush();
    expect(r.last().phase).toEqual(elsewhere);
    r.open.mockResolvedValue({ ok: false, target: gone });
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS * 2);
    expect(r.adopt, "the other session is never reopened by the first one's wait").not.toHaveBeenCalled();
    expect(r.open.mock.calls.at(-1)?.[0]).toEqual(OTHER);
  });
});

// Stop there and resume here: the deck checks which process holds the session
// where it runs, the reader confirms, and the same wait as Resume here after
// exit is armed before the stop is sent, so it is that wait that reopens the
// conversation here once Claude has ended there.
describe("stop there and resume here", () => {
  const external = { kind: "C" as const, label: "running elsewhere", adoptable: true };
  const gone = { kind: "gone" as const, label: "ended", adoptable: true };
  const elsewhere = { kind: "not-attachable", target: external, stillRunning: true, busy: false } as const;
  const TOKEN = "0123456789abcdef0123456789abcdef";

  type Checked = { ok: true; token: string } | { ok: true; gone: true } | { ok: false; reason: string };
  type Sent = { ok: true; stopping: true } | { ok: true; gone: true } | { ok: false; reason: string };

  /** The card of a Claude session running elsewhere, with the stop's two
   *  questions to the deck: by default the check finds it, and the stop is sent. */
  async function runningElsewhere(opts: Parameters<typeof rig>[0] = {}, ref = REF) {
    const made = rig(opts);
    const check = vi.fn(async (_ref: SessionRef): Promise<Checked> => ({ ok: true, token: TOKEN }));
    const stop = vi.fn(async (_ref: SessionRef, _token: string): Promise<Sent> => ({ ok: true, stopping: true }));
    Object.assign(made.r.deps.api, { stopElsewhereCheck: check, stopElsewhere: stop });
    made.r.open.mockResolvedValue({ ok: false, target: external });
    made.ctl.show({ kind: "session", ref });
    await flush();
    expect(made.r.last().phase).toEqual(elsewhere);
    return { ...made, check, stop };
  }

  function deferred<T>() {
    let resolve_!: (v: T) => void;
    const promise = new Promise<T>(r => { resolve_ = r; });
    return { promise, resolve: resolve_ };
  }

  it("checks, signalling nothing, then arms the wait and sends the stop once; the wait reopens it here", async () => {
    const { r, ctl, check, stop } = await runningElsewhere();
    expect(await ctl.checkStopElsewhere()).toEqual({ ok: true });
    expect(check).toHaveBeenCalledWith(REF);
    expect(stop, "the check alone stops nothing").not.toHaveBeenCalled();
    expect(r.last().phase, "nothing armed yet").toEqual(elsewhere);

    ctl.confirmStopElsewhere();
    expect(r.last().phase).toEqual({ ...elsewhere, awaitingExit: true, stopping: true });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith(REF, TOKEN);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.last().phase, "still running there: the wait goes on").toEqual({ ...elsewhere, awaitingExit: true, stopping: true });

    // Claude ended there on the signal: the wait reopens the same conversation.
    r.open.mockResolvedValue({ ok: false, target: gone });
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
    expect(r.adopt).toHaveBeenCalledTimes(1);
    expect(r.adopt.mock.calls[0][0]).toEqual(REF);
    expect(r.launch, "never a new conversation").not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("sends one stop however often it is confirmed, and asks one check at a time", async () => {
    const { r, ctl, check, stop } = await runningElsewhere();
    const asked = deferred<Checked>();
    check.mockReturnValueOnce(asked.promise);
    const first = ctl.checkStopElsewhere();
    const second = ctl.checkStopElsewhere();
    expect(check, "one question in flight").toHaveBeenCalledTimes(1);
    ctl.confirmStopElsewhere();
    expect(stop, "no token yet: nothing to confirm").not.toHaveBeenCalled();
    asked.resolve({ ok: true, token: TOKEN });
    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });

    const sent = deferred<Sent>();
    stop.mockReturnValueOnce(sent.promise);
    ctl.confirmStopElsewhere();
    ctl.confirmStopElsewhere();
    ctl.confirmStopElsewhere();
    expect(stop, "a second confirm while one is asked does nothing").toHaveBeenCalledTimes(1);
    sent.resolve({ ok: true, stopping: true });
    await flush();
    ctl.confirmStopElsewhere();
    expect(stop, "nor after: the token went with the first").toHaveBeenCalledTimes(1);
    expect(await ctl.checkStopElsewhere(), "armed: no new check").toEqual({ ok: false, reason: "unsupported" });
    expect(check).toHaveBeenCalledTimes(1);
    expect(r.last().phase).toEqual({ ...elsewhere, awaitingExit: true, stopping: true });
  });

  it("says why a check found nothing to stop, and keeps Resume here after exit on offer", async () => {
    const { r, ctl, check, stop } = await runningElsewhere();
    check.mockResolvedValueOnce({ ok: false, reason: "unverifiable" });
    expect(await ctl.checkStopElsewhere()).toEqual({ ok: false, reason: "unverifiable" });
    expect(r.last().phase).toEqual({ ...elsewhere, stopIssue: "unverifiable" });
    ctl.confirmStopElsewhere();
    expect(stop).not.toHaveBeenCalled();
    expect(r.last().phase, "not armed").not.toHaveProperty("awaitingExit");
    // The quiet look goes on, and keeps the reason on the card.
    const opens = r.open.mock.calls.length;
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.open).toHaveBeenCalledTimes(opens + 1);
    expect(r.last().phase).toEqual({ ...elsewhere, stopIssue: "unverifiable" });
    // Resume here after exit arms as it always did, and the reason goes.
    ctl.resumeAfterExit();
    expect(r.last().phase).toEqual({ ...elsewhere, awaitingExit: true });
    // A deck that did not answer is the plain failure.
    const offline = await runningElsewhere();
    offline.check.mockRejectedValueOnce(new Error("offline"));
    expect(await offline.ctl.checkStopElsewhere()).toEqual({ ok: false, reason: "network" });
    expect(offline.r.last().phase).toEqual({ ...elsewhere, stopIssue: "network" });
  });

  it("disarms a stop the deck refused, says why, and goes back to the quiet look", async () => {
    const { r, ctl, stop } = await runningElsewhere();
    await ctl.checkStopElsewhere();
    stop.mockResolvedValueOnce({ ok: false, reason: "changed" });
    ctl.confirmStopElsewhere();
    await flush();
    expect(r.last().phase).toEqual({ ...elsewhere, stopIssue: "changed" });
    const opens = r.open.mock.calls.length;
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
    expect(r.open, "no longer the armed look").toHaveBeenCalledTimes(opens);
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS - EXIT_WATCH_POLL_MS);
    expect(r.open).toHaveBeenCalledTimes(opens + 1);
    r.open.mockResolvedValue({ ok: false, target: gone });
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.adopt, "nothing armed: no reopen by itself").not.toHaveBeenCalled();
  });

  it("resumes a session that had ended there already through the same wait", async () => {
    const { r, ctl, check, stop } = await runningElsewhere();
    check.mockResolvedValueOnce({ ok: true, gone: true });
    r.open.mockResolvedValue({ ok: false, target: gone });
    expect(await ctl.checkStopElsewhere()).toEqual({ ok: true, gone: true });
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(r.adopt).toHaveBeenCalledTimes(1);
    expect(r.adopt.mock.calls[0][0]).toEqual(REF);
  });

  it("says Claude has not stopped yet 15 s after the stop, and keeps waiting", async () => {
    const { r, ctl } = await runningElsewhere();
    await ctl.checkStopElsewhere();
    ctl.confirmStopElsewhere();
    await vi.advanceTimersByTimeAsync(STOP_SLOW_MS - 1);
    expect(r.last().phase).toEqual({ ...elsewhere, awaitingExit: true, stopping: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(r.last().phase).toEqual({ ...elsewhere, awaitingExit: true, stopping: true, slowStop: true });
    const opens = r.open.mock.calls.length;
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
    expect(r.open, "still the close look").toHaveBeenCalledTimes(opens + 1);
    // It ends there after all: reopened here.
    r.open.mockResolvedValue({ ok: false, target: gone });
    await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
    expect(r.adopt).toHaveBeenCalledTimes(1);
  });

  it("lets it all go on the wait's Cancel: the stop's answer and its timer are no one's", async () => {
    const { r, ctl, stop } = await runningElsewhere();
    await ctl.checkStopElsewhere();
    const sent = deferred<Sent>();
    stop.mockReturnValueOnce(sent.promise);
    ctl.confirmStopElsewhere();
    ctl.stopWaitingForExit();
    expect(r.last().phase).toEqual(elsewhere);
    sent.resolve({ ok: false, reason: "signal-failed" });
    await flush();
    expect(r.last().phase, "no reason said for a stop let go").toEqual(elsewhere);
    // A stop that was sent before the Cancel never says it is slow.
    await ctl.checkStopElsewhere();
    ctl.confirmStopElsewhere();
    await flush();
    ctl.stopWaitingForExit();
    await vi.advanceTimersByTimeAsync(STOP_SLOW_MS * 2);
    expect(r.snaps.some(s => s.phase.kind === "not-attachable" && s.phase.slowStop && !s.phase.awaitingExit)).toBe(false);
    expect(r.last().phase).toEqual(elsewhere);
  });

  // One press: the check and the stop, with no second step for the reader.
  describe("one press", () => {
    it("checks, arms the wait and sends one stop, then the wait reopens the same conversation", async () => {
      const { r, ctl, check, stop } = await runningElsewhere();
      expect(await ctl.stopAndResumeHere()).toEqual({ ok: true });
      expect(check).toHaveBeenCalledTimes(1);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(stop).toHaveBeenCalledWith(REF, TOKEN);
      expect(r.last().phase).toEqual({ ...elsewhere, awaitingExit: true, stopping: true });
      // Resumed only once its original process is gone.
      expect(r.adopt).not.toHaveBeenCalled();
      r.open.mockResolvedValue({ ok: false, target: gone });
      await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
      expect(r.adopt).toHaveBeenCalledTimes(1);
      expect(r.adopt.mock.calls[0][0]).toEqual(REF);
      expect(r.launch, "never a new conversation").not.toHaveBeenCalled();
    });

    it("ignores repeat presses while the check or the stop is in flight, and after", async () => {
      const { r, ctl, check, stop } = await runningElsewhere();
      const asked = deferred<Checked>();
      check.mockReturnValueOnce(asked.promise);
      const first = ctl.stopAndResumeHere();
      const second = ctl.stopAndResumeHere();
      const third = ctl.stopAndResumeHere();
      expect(check, "one check in flight").toHaveBeenCalledTimes(1);
      const sent = deferred<Sent>();
      stop.mockReturnValueOnce(sent.promise);
      asked.resolve({ ok: true, token: TOKEN });
      await Promise.all([first, second, third]);
      await ctl.stopAndResumeHere();
      expect(stop, "one stop in flight").toHaveBeenCalledTimes(1);
      sent.resolve({ ok: true, stopping: true });
      await flush();
      await ctl.stopAndResumeHere();
      expect(check).toHaveBeenCalledTimes(1);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(r.last().phase).toEqual({ ...elsewhere, awaitingExit: true, stopping: true });
    });

    it("sends no stop for a source that cannot be verified, and says why", async () => {
      const { r, ctl, check, stop } = await runningElsewhere();
      check.mockResolvedValueOnce({ ok: false, reason: "unverifiable" });
      expect(await ctl.stopAndResumeHere()).toEqual({ ok: false, reason: "unverifiable" });
      expect(stop).not.toHaveBeenCalled();
      expect(r.last().phase).toEqual({ ...elsewhere, stopIssue: "unverifiable" });
      // The manual way is still there, and arms as it always did.
      ctl.resumeAfterExit();
      expect(r.last().phase).toEqual({ ...elsewhere, awaitingExit: true });
      expect(stop).not.toHaveBeenCalled();
    });

    it("goes back to the card with the reason when the stop fails or the deck does not answer, and Resume here after exit works", async () => {
      const { r, ctl, stop } = await runningElsewhere();
      stop.mockResolvedValueOnce({ ok: false, reason: "signal-failed" });
      await ctl.stopAndResumeHere();
      await flush();
      expect(r.last().phase).toEqual({ ...elsewhere, stopIssue: "signal-failed" });
      stop.mockRejectedValueOnce(new Error("offline"));
      await ctl.stopAndResumeHere();
      await flush();
      expect(r.last().phase, "the press can be made again").toEqual({ ...elsewhere, stopIssue: "network" });
      expect(stop).toHaveBeenCalledTimes(2);
      ctl.resumeAfterExit();
      expect(r.last().phase).toEqual({ ...elsewhere, awaitingExit: true });
      r.open.mockResolvedValue({ ok: false, target: gone });
      await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
      expect(r.adopt).toHaveBeenCalledTimes(1);
    });

    it("shows progress for a slow exit and still resumes when the process ends", async () => {
      const { r, ctl } = await runningElsewhere();
      await ctl.stopAndResumeHere();
      await vi.advanceTimersByTimeAsync(STOP_SLOW_MS);
      expect(r.last().phase).toEqual({ ...elsewhere, awaitingExit: true, stopping: true, slowStop: true });
      expect(r.adopt, "not resumed while it still runs there").not.toHaveBeenCalled();
      r.open.mockResolvedValue({ ok: false, target: gone });
      await vi.advanceTimersByTimeAsync(EXIT_WATCH_POLL_MS);
      expect(r.adopt).toHaveBeenCalledTimes(1);
    });
  });

  it("lets it all go with another subject on the stage", async () => {
    const { r, ctl, check, stop } = await runningElsewhere();
    // A check answered after the switch is no one's.
    const asked = deferred<Checked>();
    check.mockReturnValueOnce(asked.promise);
    const answer = ctl.checkStopElsewhere();
    ctl.show({ kind: "session", ref: OTHER });
    await flush();
    asked.resolve({ ok: true, token: TOKEN });
    expect(await answer).toEqual({ ok: false, reason: "changed" });
    ctl.confirmStopElsewhere();
    expect(stop).not.toHaveBeenCalled();

    // Armed for one session, then another on show: no slow line on its card.
    ctl.show({ kind: "session", ref: REF });
    await flush();
    await ctl.checkStopElsewhere();
    ctl.confirmStopElsewhere();
    await flush();
    expect(stop).toHaveBeenCalledTimes(1);
    ctl.show({ kind: "session", ref: OTHER });
    await flush();
    expect(r.last().phase).toEqual(elsewhere);
    await vi.advanceTimersByTimeAsync(STOP_SLOW_MS);
    expect(r.last().phase).toEqual(elsewhere);
    // A refusal said on one card is not said on the next.
    check.mockResolvedValueOnce({ ok: false, reason: "background" });
    await ctl.checkStopElsewhere();
    expect(r.last().phase).toMatchObject({ stopIssue: "background" });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.last().phase).toEqual(elsewhere);
  });

  it("is asked only where Resume here after exit could be armed", async () => {
    const no = { ok: false, reason: "unsupported" };
    const codex = await runningElsewhere({}, { ...REF, provider: "codex" });
    expect(await codex.ctl.checkStopElsewhere()).toEqual(no);
    const win = await runningElsewhere({ windows: true });
    expect(await win.ctl.checkStopElsewhere()).toEqual(no);
    for (const made of [codex, win]) {
      made.ctl.confirmStopElsewhere();
      expect(made.check).not.toHaveBeenCalled();
      expect(made.stop).not.toHaveBeenCalled();
    }
    // An API without the stop (an older page's deps) offers none.
    const bare = rig();
    bare.r.open.mockResolvedValue({ ok: false, target: external });
    bare.ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(await bare.ctl.checkStopElsewhere()).toEqual(no);
    // A card for a session that ended there: Reopen here, no stop.
    const ended = await runningElsewhere();
    ended.r.open.mockResolvedValue({ ok: false, target: gone });
    ended.ctl.show({ kind: "session", ref: OTHER });
    await flush();
    expect(await ended.ctl.checkStopElsewhere()).toEqual(no);
    expect(ended.check).not.toHaveBeenCalled();
  });
});

describe("how a session ends", () => {
  it("freezes the last frame when the session itself ends, and reopens it here on request", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    s.text({ t: "exit", reason: "ended" });
    expect(r.last().phase).toEqual({ kind: "ended" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(r.open, "an ended session is not reconnected to").toHaveBeenCalledTimes(1);
    ctl.adopt();
    await flush();
    // THEME has no foreground: no colours to start the session in.
    expect(r.adopt).toHaveBeenCalledWith(REF, {}, { cols: 80, rows: 24 }, undefined);
    expect(r.sockets[1].url).toMatch(/ticket=adopted$/);
  });

  it("does not say 'just now' for a pane the deck says had already ended when it attached", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    expect(r.last().phase.kind).toBe("live");
    s.text({ t: "exit", reason: "ended", atOpen: true });
    expect(r.last().phase).toEqual({ kind: "ended", atOpen: true });
  });

  // Internal #104: an agent that ended itself — status 0, while the pane
  // watched it run — is a clean ending, which the stage closes the pane on.
  it("calls an ending clean only for status 0, no signal, after the pane was live a while", async () => {
    for (const [exit, liveMs, phase] of [
      [{ exitStatus: 0 }, CLEAN_END_MIN_LIVE_MS, { kind: "ended", clean: true }],
      [{ exitStatus: 0 }, CLEAN_END_MIN_LIVE_MS - 1, { kind: "ended" }],
      [{ exitStatus: 1 }, 60_000, { kind: "ended" }],
      [{ exitSignal: 9 }, 60_000, { kind: "ended" }],
      [{ exitStatus: 0, exitSignal: 9 }, 60_000, { kind: "ended" }],
      [{}, 60_000, { kind: "ended" }],
    ] as const) {
      const { r, ctl } = rig();
      ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
      await flush();
      const s = await attach(r, ctl);
      r.clock.now += liveMs;
      s.text({ t: "exit", reason: "ended", ...exit });
      expect(r.last().phase, `${JSON.stringify(exit)} after ${liveMs} ms`).toEqual(phase);
    }
  });

  it("never calls clean an ending it did not watch, whatever the status", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    r.clock.now += 60_000;
    s.text({ t: "exit", reason: "ended", atOpen: true, exitStatus: 0 });
    expect(r.last().phase).toEqual({ kind: "ended", atOpen: true });
  });

  it("refuses a second Reopen here while the first is still asking — the button stays enabled (#620)", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValueOnce({ ok: false, target: { kind: "gone", label: "ended", adoptable: true } });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    ctl.adopt();
    ctl.adopt();
    await flush();
    expect(r.adopt).toHaveBeenCalledTimes(1);
  });

  it("keeps an ending that arrives before the seed is parsed, rather than revealing the pane over it, and knows it did not see it end", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "session", ref: REF });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("LAST FRAME"));
    s.text({ t: "exit", reason: "ended" });
    r.terminal().parse();
    expect(r.last().phase).toEqual({ kind: "ended", atOpen: true });
    expect(r.terminal().log, "the frame is still drawn, frozen").toContain('write "LAST FRAME"');
  });

  it("says someone else took the pane, and leaves it at that", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    s.text({ t: "exit", reason: "detached" });
    expect(r.last().phase).toEqual({ kind: "detached" });
  });

  it("rechecks a refusal caused by the original restarting before adopt", async () => {
    const { r, ctl } = rig();
    const target = { kind: "gone" as const, label: "ended", adoptable: true };
    r.open.mockResolvedValueOnce({ ok: false, target });
    ctl.show({ kind: "session", ref: REF });
    await flush();
    r.adopt.mockResolvedValueOnce(failure(409, "still-running"));
    ctl.adopt();
    await flush();
    expect(r.last().phase).toMatchObject({ kind: "not-attachable", stillRunning: true, busy: false });
    r.open.mockResolvedValueOnce({ ok: false, target: { kind: "C", label: "running elsewhere", adoptable: true } });
    ctl.adopt();
    await flush();
    expect(r.adopt).toHaveBeenCalledTimes(1);
    expect(r.open).toHaveBeenCalledTimes(2);
    expect(r.sockets).toHaveLength(0);
  });
});

// Reopen here on an ended pane: the same conversation, in the same pane and
// folder (the deck's adopt). The frame stays while it works, a second press
// starts nothing, a refusal is said with Try again reopening again, and an
// agent that ends as soon as it is reopened could not resume the conversation.
describe("reopening an ended pane", () => {
  /** A live pane whose agent then crashed: the ended frame, Reopen here on offer. */
  async function endedPane(ref = REF) {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl, ref);
    r.clock.now += 60_000;
    s.text({ t: "exit", reason: "ended", exitStatus: 1 });
    expect(r.last().phase).toEqual({ kind: "ended" });
    return { r, ctl };
  }
  /** The reopened pane's socket says hello and its seed is drawn. */
  const reveal = (r: Rig, s: FakeSocket, seed = "RESUMED") => {
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc(seed));
    r.terminal().parse();
  };

  it("keeps the frame and says it is reopening, and a second press starts nothing", async () => {
    const { r, ctl } = await endedPane();
    let answer!: (a: Ticketed | ApiFailure) => void;
    r.adopt.mockImplementationOnce(() => new Promise(res => { answer = res; }));
    ctl.adopt();
    expect(r.last().phase, "the last frame stays, busy").toEqual({ kind: "ended", busy: true });
    ctl.adopt();
    ctl.adopt();
    await flush();
    expect(r.adopt, "one reopen in flight").toHaveBeenCalledTimes(1);
    answer(ticketed("adopted"));
    await flush();
    expect(r.sockets, "one connection for the one reopen").toHaveLength(2);
    ctl.adopt();
    await flush();
    expect(r.adopt, "still busy until the pane is live").toHaveBeenCalledTimes(1);
  });

  it("reopens the same conversation, in its own folder, and the pane goes live", async () => {
    const { r, ctl } = await endedPane();
    ctl.adopt();
    await flush();
    expect(r.adopt).toHaveBeenCalledTimes(1);
    expect(r.adopt.mock.calls[0][0], "the same session id and folder").toEqual(REF);
    expect(r.open, "no open in its place").toHaveBeenCalledTimes(1);
    reveal(r, r.sockets[1]);
    expect(r.last().phase).toEqual({ kind: "live", sizeOwner: "dock", readOnly: false });
    expect(r.last().subject, "the pane still shows the same session").toBe(REF_SUBJECT);
  });

  it("CCD-42: a Reopen here refused `full` keeps that beside `reopen`, and Try again reopens again", async () => {
    const { r, ctl } = await endedPane();
    const said = "The deck is running as many sessions as it can; end one to start another.";
    r.adopt.mockResolvedValueOnce({ ok: false, status: 409, error: said, code: "full" } as ApiFailure);
    ctl.adopt();
    await flush();
    expect(r.last().phase).toEqual({ kind: "error", message: said, reopen: true, full: true });
    ctl.retry();
    await flush();
    expect(r.adopt, "the stage's one retry after an End").toHaveBeenCalledTimes(2);
    expect(r.open, "never an open in its place").toHaveBeenCalledTimes(1);
  });

  it("says a refused reopen in the deck's words, and Try again reopens again rather than opening", async () => {
    const { r, ctl } = await endedPane();
    r.adopt.mockResolvedValueOnce(failure(500, "tmux could not start the session."));
    ctl.adopt();
    await flush();
    expect(r.last().phase).toEqual({ kind: "error", message: "tmux could not start the session.", reopen: true });
    let answer!: (a: Ticketed | ApiFailure) => void;
    r.adopt.mockImplementationOnce(() => new Promise(res => { answer = res; }));
    ctl.retry();
    expect(r.last().phase, "Try again says it is reopening").toEqual({ kind: "error", message: "tmux could not start the session.", reopen: true, busy: true });
    ctl.retry();
    ctl.adopt();
    await flush();
    expect(r.adopt, "the first press, the Try again; a second press while it works starts nothing").toHaveBeenCalledTimes(2);
    expect(r.open, "never an open in its place").toHaveBeenCalledTimes(1);
    answer(ticketed("adopted-again"));
    await flush();
    reveal(r, r.sockets[1]);
    expect(r.last().phase.kind).toBe("live");
    expect(r.sockets[1].url).toMatch(/ticket=adopted-again$/);
  });

  it("keeps a refusal that is a state of this machine on its own card, with no reopen of its own", async () => {
    const { r, ctl } = await endedPane();
    r.adopt.mockResolvedValueOnce({ ok: false, status: 409, error: "The engine is not installed.", code: "not-installed" });
    ctl.adopt();
    await flush();
    expect(r.last().phase).toEqual({ kind: "error", message: "The engine is not installed.", code: "not-installed", busy: false });
  });

  it("shows a session that already runs again (another tab reopened it) instead of starting it twice", async () => {
    const { r, ctl } = await endedPane();
    r.adopt.mockResolvedValueOnce(failure(409, "still-running"));
    r.open.mockResolvedValueOnce(ticketed("running"));
    ctl.adopt();
    await flush();
    expect(r.adopt).toHaveBeenCalledTimes(1);
    expect(r.open, "opened where it runs").toHaveBeenCalledTimes(2);
    expect(r.sockets[1].url).toMatch(/ticket=running$/);
    reveal(r, r.sockets[1]);
    expect(r.last().phase.kind).toBe("live");
  });

  // A Codex whose TUI ended in the pane while its background service keeps
  // the conversation: the deck says still running, and the open cannot show
  // it anywhere. The card says it is held, the stage keeps looking, and
  // nothing is started without a press.
  it("keeps a conversation still held elsewhere on a held card, then offers Reopen here again once it is free", async () => {
    const codex: SessionRef = { ...REF, provider: "codex" };
    const { r, ctl } = await endedPane(codex);
    const held = { kind: "C" as const, label: "Running in another terminal." };
    r.adopt.mockResolvedValueOnce(failure(409, "still-running"));
    r.open.mockResolvedValueOnce({ ok: false, target: held });
    ctl.adopt();
    await flush();
    expect(r.last().phase).toEqual({ kind: "not-attachable", target: held, stillRunning: true, busy: false, held: "codex" });
    r.open.mockResolvedValueOnce({ ok: false, target: held });
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.last().phase, "still held at the next look").toMatchObject({ stillRunning: true, held: "codex" });
    const gone = { kind: "gone" as const, label: "ended", adoptable: true };
    r.open.mockResolvedValueOnce({ ok: false, target: gone });
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    expect(r.last().phase, "freed: the plain card, Reopen here on offer").toEqual({ kind: "not-attachable", target: gone, stillRunning: false, busy: false });
    expect(r.adopt, "never reopened by itself").toHaveBeenCalledTimes(1);
    expect(r.launch, "never a new session by itself").not.toHaveBeenCalled();
  });

  it("says the session could not be resumed when its agent ends before, or just after, the reopened pane is live", async () => {
    for (const [when, exit] of [
      ["before the seed", { reason: "ended", exitStatus: 1 }],
      ["as the deck opened it", { reason: "ended", atOpen: true }],
      ["just after", { reason: "ended", exitStatus: 0 }],
    ] as const) {
      const { r, ctl } = await endedPane();
      ctl.adopt();
      await flush();
      const s = r.sockets[1];
      if (when === "just after") {
        reveal(r, s);
        expect(r.last().phase.kind, when).toBe("live");
        r.clock.now += CLEAN_END_MIN_LIVE_MS - 1;
      } else s.open();
      s.text({ t: "exit", ...exit });
      await flush();
      expect(r.last().phase, when).toEqual({ kind: "ended", unresumed: true });
      expect(r.adopt, `${when}: never reopened again by itself`).toHaveBeenCalledTimes(1);
      expect(r.launch, `${when}: never a new session by itself`).not.toHaveBeenCalled();
      // Try again is a reopen, pressed.
      ctl.adopt();
      await flush();
      expect(r.adopt, when).toHaveBeenCalledTimes(2);
    }
  });

  it("ends as any other session does once the reopened pane has run a while", async () => {
    const { r, ctl } = await endedPane();
    ctl.adopt();
    await flush();
    reveal(r, r.sockets[1]);
    r.clock.now += CLEAN_END_MIN_LIVE_MS;
    r.sockets[1].text({ t: "exit", reason: "ended", exitStatus: 0 });
    expect(r.last().phase, "the agent ending itself after a real run: a clean ending").toEqual({ kind: "ended", clean: true });
  });

  it("drops a reopen's answer that comes after the pane moved on", async () => {
    const { r, ctl } = await endedPane();
    let answer!: (a: Ticketed | ApiFailure) => void;
    r.adopt.mockImplementationOnce(() => new Promise(res => { answer = res; }));
    ctl.adopt();
    ctl.show({ kind: "empty" });
    await flush();
    answer(ticketed("late"));
    await flush();
    expect(r.last().phase).toEqual({ kind: "empty" });
    expect(r.sockets.map(s => s.url), "nothing attached for the pane that was closed").not.toContainEqual(expect.stringMatching(/ticket=late$/));
  });
});

// Codex's own "Update now" installs the new version, says "Please restart
// Codex." and exits 0, exactly as /exit does. The deck tells the two apart by
// the codex on disk (codex-update.mjs); the stage restarts an updated one.
describe("a Codex that updated itself", () => {
  const CODEX: SessionRef = { ...REF, provider: "codex" };

  /** A rig whose deck answers "did it update itself?" as `answer` does. */
  function codexRig(answer: (liveForMs: number) => Promise<boolean>) {
    const { r, ctl } = rig();
    const asked = vi.fn(answer);
    r.deps.api.codexUpdated = asked;
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    return { r, ctl, asked };
  }

  it("asks how long the pane was live, keeps the pane plainly ended while it asks, and says updated on a yes", async () => {
    const { r, ctl, asked } = codexRig(async () => true);
    await flush();
    const s = await attach(r, ctl, CODEX);
    r.clock.now += 60_000;
    s.text({ t: "exit", reason: "ended", exitStatus: 0 });
    expect(r.last().phase, "never clean while it asks, so the stage does not close the pane first").toEqual({ kind: "ended" });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked).toHaveBeenCalledWith(60_000);
    await flush();
    expect(r.last().phase).toEqual({ kind: "ended", updated: true });
    expect(r.adopt, "the stage restarts it, not the session").not.toHaveBeenCalled();
  });

  it("takes a no as the ending it would have been: clean after status 0, plain when tmux gave no status", async () => {
    for (const [exit, phase] of [
      [{ exitStatus: 0 }, { kind: "ended", clean: true }],
      [{}, { kind: "ended" }],
    ] as const) {
      const { r, ctl, asked } = codexRig(async () => false);
      await flush();
      const s = await attach(r, ctl, CODEX);
      r.clock.now += 60_000;
      s.text({ t: "exit", reason: "ended", ...exit });
      await flush();
      expect(asked, JSON.stringify(exit)).toHaveBeenCalledTimes(1);
      expect(r.last().phase, JSON.stringify(exit)).toEqual(phase);
    }
  });

  it("takes a question that failed as a no", async () => {
    const { r, ctl, asked } = codexRig(async () => { throw new Error("offline"); });
    await flush();
    const s = await attach(r, ctl, CODEX);
    r.clock.now += 60_000;
    s.text({ t: "exit", reason: "ended", exitStatus: 0 });
    await flush();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(r.last().phase).toEqual({ kind: "ended", clean: true });
  });

  it("asks nothing for a crash, a kill, an ending it never watched, or an agent that is not Codex", async () => {
    for (const [ref, exit, phase] of [
      [CODEX, { exitStatus: 1 }, { kind: "ended" }],
      [CODEX, { exitSignal: 9 }, { kind: "ended" }],
      [CODEX, { exitStatus: 0, exitSignal: 15 }, { kind: "ended" }],
      [CODEX, { exitStatus: 0, atOpen: true }, { kind: "ended", atOpen: true }],
      [REF, { exitStatus: 0 }, { kind: "ended", clean: true }],
      [REF, {}, { kind: "ended" }],
    ] as const) {
      const { r, ctl, asked } = codexRig(async () => true);
      await flush();
      const s = await attach(r, ctl, ref);
      r.clock.now += 60_000;
      s.text({ t: "exit", reason: "ended", ...exit });
      await flush();
      const label = `${ref.provider} ${JSON.stringify(exit)}`;
      expect(asked, label).not.toHaveBeenCalled();
      expect(r.last().phase, label).toEqual(phase);
    }
  });

  it("asks nothing for a Codex that ended before its first frame was drawn", async () => {
    const { r, ctl, asked } = codexRig(async () => true);
    await flush();
    ctl.show({ kind: "session", ref: CODEX });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("LAST FRAME"));
    s.text({ t: "exit", reason: "ended", exitStatus: 0 });
    r.terminal().parse();
    await flush();
    expect(asked).not.toHaveBeenCalled();
    expect(r.last().phase).toEqual({ kind: "ended", atOpen: true });
  });

  it("asks for a Codex the stage launched, which has no session id yet", async () => {
    const { r, ctl, asked } = codexRig(async () => true);
    r.launch.mockResolvedValueOnce({ ok: true, sessionId: "", name: "ccdeck-codex-9f8e7d6c", ticket: "launched" } as Launched);
    await flush();
    ctl.show({ kind: "launch", agent: "codex", cwd: "/w", key: "n20" });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("Update available!"));
    r.terminal().parse();
    expect(r.last().phase.kind).toBe("live");
    r.clock.now += 20_000;
    s.text({ t: "exit", reason: "ended", exitStatus: 0 });
    await flush();
    expect(asked).toHaveBeenCalledWith(20_000);
    expect(r.last().phase).toEqual({ kind: "ended", updated: true });
    expect(r.launch, "launched once: the stage starts the next one").toHaveBeenCalledTimes(1);
  });

  it("drops an answer that comes after the stage moved on: Reopen here pressed, or another session shown", async () => {
    for (const moveOn of ["reopen", "switch"] as const) {
      let answer!: (updated: boolean) => void;
      const { r, ctl, asked } = codexRig(() => new Promise<boolean>(res => { answer = res; }));
      await flush();
      const s = await attach(r, ctl, CODEX);
      r.clock.now += 60_000;
      s.text({ t: "exit", reason: "ended", exitStatus: 0 });
      expect(asked, moveOn).toHaveBeenCalledTimes(1);
      if (moveOn === "reopen") ctl.adopt();
      else ctl.show({ kind: "session", ref: OTHER });
      await flush();
      const moved = r.last().phase;
      // CHANGED ON PURPOSE (ended-pane restart): Reopen here keeps the ended
      // frame, busy, while it reopens; a switch attaches as before.
      expect(moved, moveOn).toEqual(moveOn === "reopen" ? { kind: "ended", busy: true } : { kind: "attaching", reconnect: false });
      answer(true);
      await flush();
      expect(r.last().phase, moveOn).toEqual(moved);
    }
  });
});

describe("sending a Chat prompt on the current terminal connection", () => {
  async function promptRig(readOnly = false) {
    const { r, ctl } = rig();
    let connection: TerminalConnection;
    const connect = r.deps.connect;
    r.deps.connect = options => (connection = connect(options));
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    if (readOnly) s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: true });
    s.sent.length = 0;
    r.terminal().log.length = 0;
    return { r, ctl, s, connection: connection! };
  }

  it("records one intact multiline Unicode paste then Enter, without changing focus or key ownership", async () => {
    const { r, ctl, s } = await promptRig();
    const text = "  Bună 👨‍👩‍👧\n日本語\r\n\"quoted\"\\path  ";
    expect(ctl.sendPrompt(text, REF_SUBJECT)).toBe("sent");
    expect(s.sent).toEqual([JSON.stringify({ t: "paste", text }), enc("\r")]);
    expect(r.terminal().log).toEqual([]);
    expect(ctl.snapshot().keysOwner).toBe("board");
    s.binary(enc("echo"));
    expect(ctl.snapshot().streaming).toBe(false);
    ctl.dispose();
  });

  it.each(["", " \t\r\n", "\u2003\u00a0"])("refuses blank text %j before any transport call", async text => {
    const { ctl, s, connection } = await promptRig();
    const paste = vi.spyOn(connection, "sendPaste");
    const enter = vi.spyOn(connection, "sendInput");
    expect(ctl.sendPrompt(text, REF_SUBJECT)).toBe("empty");
    expect(paste).not.toHaveBeenCalled();
    expect(enter).not.toHaveBeenCalled();
    expect(s.sent).toEqual([]);
    ctl.dispose();
  });

  it("checks the encoded paste cap before sending, including Unicode bytes and JSON escaping", async () => {
    const { ctl, s, connection } = await promptRig();
    const paste = vi.spyOn(connection, "sendPaste");
    const enter = vi.spyOn(connection, "sendInput");
    for (const text of ["x".repeat(MAX_MESSAGE_BYTES), "😀".repeat(MAX_MESSAGE_BYTES / 4), `x${"\n".repeat(MAX_MESSAGE_BYTES / 2)}`]) {
      expect(ctl.sendPrompt(text, REF_SUBJECT)).toBe("too-large");
    }
    expect(paste).not.toHaveBeenCalled();
    expect(enter).not.toHaveBeenCalled();
    expect(s.sent).toEqual([]);
    ctl.dispose();
  });

  it("refuses read-only before calling either send method", async () => {
    const { ctl, s, connection } = await promptRig(true);
    const paste = vi.spyOn(connection, "sendPaste");
    const enter = vi.spyOn(connection, "sendInput");
    expect(ctl.sendPrompt("unsent", REF_SUBJECT)).toBe("unavailable");
    expect(paste).not.toHaveBeenCalled();
    expect(enter).not.toHaveBeenCalled();
    expect(s.sent).toEqual([]);
    ctl.dispose();
  });

  it("refuses before attachment, during reconnect and after disposal, without retaining text", async () => {
    const { ctl } = rig();
    expect(ctl.sendPrompt("before mount", REF_SUBJECT)).toBe("unavailable");
    ctl.dispose();
    const { r, ctl: live, s, connection } = await promptRig();
    const paste = vi.spyOn(connection, "sendPaste");
    s.drop();
    expect(live.sendPrompt("while disconnected", REF_SUBJECT)).toBe("unavailable");
    expect(paste).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
    await flush();
    const next = r.sockets[1];
    next.open();
    next.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    next.text({ t: "reset", cols: 120, rows: 40 });
    next.binary(enc("fresh"));
    r.terminal().parse();
    expect(next.sentText().filter(frame => frame.t === "paste")).toEqual([]);
    expect(next.sentBytes()).toEqual([]);
    live.dispose();
    expect(live.sendPrompt("after disposal", REF_SUBJECT)).toBe("unavailable");
  });

  it.each([false, true])("leaves the text unsent when paste is refused or throws (throws=%s)", async throws => {
    const { ctl, s, connection } = await promptRig();
    vi.spyOn(connection, "sendPaste").mockImplementation(() => {
      if (throws) throw new Error("paste failed");
      return false;
    });
    const enter = vi.spyOn(connection, "sendInput");
    expect(ctl.sendPrompt("unsent", REF_SUBJECT)).toBe("unavailable");
    expect(enter).not.toHaveBeenCalled();
    expect(s.sent).toEqual([]);
    ctl.dispose();
  });

  it.each([false, true])("returns partial when Enter is refused or throws, without retry (throws=%s)", async throws => {
    const { ctl, s, connection } = await promptRig();
    const enter = vi.spyOn(connection, "sendInput").mockImplementation(() => {
      if (throws) throw new Error("Enter failed");
      return false;
    });
    expect(ctl.sendPrompt("already pasted", REF_SUBJECT)).toBe("partial");
    expect(s.sent).toEqual([JSON.stringify({ t: "paste", text: "already pasted" })]);
    expect(enter).toHaveBeenCalledTimes(1);
    expect(enter).toHaveBeenCalledWith("\r");
    vi.advanceTimersByTime(10_000);
    expect(s.sent).toHaveLength(1);
    ctl.dispose();
  });

  it("catches actual socket send errors both before paste and after a recorded paste", async () => {
    const { ctl, s } = await promptRig();
    const send = s.send.bind(s);
    vi.spyOn(s, "send").mockImplementation(() => { throw new Error("socket lost"); });
    expect(ctl.sendPrompt("unsent", REF_SUBJECT)).toBe("unavailable");
    expect(s.sent).toEqual([]);
    vi.mocked(s.send).mockImplementation(frame => {
      if (typeof frame !== "string") throw new Error("Enter lost");
      send(frame);
    });
    expect(ctl.sendPrompt("pasted", REF_SUBJECT)).toBe("partial");
    expect(s.sent).toEqual([JSON.stringify({ t: "paste", text: "pasted" })]);
    ctl.dispose();
  });

  it("refuses a target change before paste", async () => {
    const { r, ctl, s, connection } = await promptRig();
    const paste = vi.spyOn(connection, "sendPaste");
    r.deps.now = () => { ctl.show({ kind: "session", ref: OTHER }); return r.clock.now; };
    expect(ctl.sendPrompt("unsent", REF_SUBJECT)).toBe("unavailable");
    expect(paste).not.toHaveBeenCalled();
    expect(s.sent).toEqual([]);
    ctl.dispose();
    await flush();
  });

  it("rejects a stale expected subject after the controller is fully live on another target", async () => {
    const { r, ctl, s } = await promptRig();
    const retainedSend = () => ctl.sendPrompt("session A draft", REF_SUBJECT);
    const next = await attach(r, ctl, OTHER);
    next.sent.length = 0;
    expect(retainedSend()).toBe("unavailable");
    expect(ctl.sendPrompt("wrong key", "empty")).toBe("unavailable");
    expect(s.sent).toEqual([]);
    expect(next.sent).toEqual([]);
    expect(ctl.sendPrompt("session B draft", OTHER_SUBJECT)).toBe("sent");
    expect(next.sent).toEqual([JSON.stringify({ t: "paste", text: "session B draft" }), enc("\r")]);
    ctl.dispose();
  });

  it.each(["target", "generation", "disconnect", "read-only", "dispose"])("stops after paste when %s changes, never sending Enter or replaying the prompt", async change => {
    const { r, ctl, s, connection } = await promptRig();
    const paste = connection.sendPaste.bind(connection);
    vi.spyOn(connection, "sendPaste").mockImplementation(text => {
      const accepted = paste(text);
      if (change === "target") ctl.show({ kind: "session", ref: OTHER });
      if (change === "generation") {
        ctl.show({ kind: "empty" });
        ctl.show({ kind: "session", ref: REF });
      }
      if (change === "disconnect") s.drop();
      if (change === "read-only") s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: true });
      if (change === "dispose") ctl.dispose();
      return accepted;
    });
    const enter = vi.spyOn(connection, "sendInput");
    expect(ctl.sendPrompt("original target only", REF_SUBJECT)).toBe("partial");
    expect(enter).not.toHaveBeenCalled();
    expect(s.sent).toEqual([JSON.stringify({ t: "paste", text: "original target only" })]);
    if (change === "disconnect") vi.advanceTimersByTime(RECONNECT_DELAYS_MS[0]);
    await flush();
    const next = r.sockets[1];
    if (next) {
      next.open();
      next.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
      next.text({ t: "reset", cols: 120, rows: 40 });
      next.binary(enc("replacement"));
      r.terminal().parse();
      expect(next.sentText().filter(frame => frame.t === "paste")).toEqual([]);
      expect(next.sentBytes()).toEqual([]);
    }
    ctl.dispose();
  });
});

describe("answering Claude Code's question from Chat (sendAsk)", () => {
  const question = (text: string, labels: string[], extra: Partial<ChatQuestion> = {}): ChatQuestion =>
    ({ header: "", question: text, multi: false, options: labels.map(label => ({ label, description: "" })), ...extra });
  const DB = question("Which database should the service use?", ["Postgres", "SQLite", "DynamoDB"]);
  const FEATURES = question("Which features should ship first?", ["Search", "Export", "Sharing"], { multi: true });
  const DB_SCREEN = " ☐ Database\n\n Which database should the service use?\n\n ❯ 1. Postgres\n   2. SQLite\n   3. DynamoDB\n   4. Type something.";
  const FEATURES_SCREEN = " Which features should ship first?\n\n   1. [ ] Search\n   2. [ ] Export\n   3. [ ] Sharing";
  const REVIEW_SCREEN = " Review your answers\n\n Ready to submit your answers?\n ❯ 1. Submit answers\n   2. Cancel";

  async function askRig({ screen = DB_SCREEN as string | null, readOnly = false } = {}) {
    const { r, ctl } = rig();
    let connection: TerminalConnection;
    const connect = r.deps.connect;
    r.deps.connect = options => (connection = connect(options));
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    if (readOnly) s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: true });
    const view = { text: screen ?? "" };
    if (screen !== null) Object.assign(r.terminal(), { screen: () => view.text });
    s.sent.length = 0;
    return { r, ctl, s, view, connection: connection! };
  }
  /** One poll of the screen: the deck's clock and the timers move together. */
  const poll = async (r: Rig, ms = ASK_SCREEN_POLL_MS) => { r.clock.now += ms; await vi.advanceTimersByTimeAsync(ms); };

  it("one choice: the digit alone, at once, when the screen shows the question", async () => {
    const { ctl, s } = await askRig();
    expect(await ctl.sendAsk(askSteps([DB], [{ options: [1] }])!, REF_SUBJECT)).toBe("sent");
    expect(s.sent).toEqual([enc("2")]);
    ctl.dispose();
  });

  it("each step waits for the program to draw what it answers, then the review screen's submit", async () => {
    const { r, ctl, s, view } = await askRig();
    const steps = askSteps([DB, FEATURES], [{ options: [0] }, { options: [0, 2] }])!;
    const done = ctl.sendAsk(steps, REF_SUBJECT);
    await flush();
    expect(s.sent, "the second question is not on screen yet").toEqual([enc("1")]);
    await poll(r, ASK_KEY_GAP_MS + ASK_SCREEN_POLL_MS);
    expect(s.sent).toHaveLength(1);
    view.text = FEATURES_SCREEN;
    await poll(r);
    expect(s.sent, "the step's first key goes as its question shows").toEqual([enc("1"), enc("1")]);
    await poll(r, ASK_KEY_GAP_MS);
    expect(s.sent).toEqual([enc("1"), enc("1"), enc("3")]);
    await poll(r, ASK_KEY_GAP_MS);
    expect(s.sent).toEqual([enc("1"), enc("1"), enc("3"), enc("\t")]);
    view.text = REVIEW_SCREEN;
    await poll(r, ASK_KEY_GAP_MS);
    expect(await done).toBe("sent");
    expect(s.sent).toEqual([enc("1"), enc("1"), enc("3"), enc("\t"), enc("1")]);
    expect(REVIEW_SCREEN).toContain(SUBMIT_WORDS);
    ctl.dispose();
  });

  // A prompt that reads "13" in one go does not see two presses, and words
  // pasted before "Type something" opens miss the box: keys come apart, as a
  // person's do.
  it("keys go apart: the next one only after the program had time to read the last", async () => {
    const { r, ctl, s } = await askRig({ screen: FEATURES_SCREEN });
    const done = ctl.sendAsk([{ expect: [], keys: [{ input: "1" }, { input: "3" }, { input: "\t" }] }], REF_SUBJECT);
    await flush();
    expect(s.sent).toEqual([enc("1")]);
    await poll(r, ASK_KEY_GAP_MS - 1);
    expect(s.sent, "not before the gap").toEqual([enc("1")]);
    await poll(r, 1);
    expect(s.sent).toEqual([enc("1"), enc("3")]);
    await poll(r, ASK_KEY_GAP_MS);
    expect(await done).toBe("sent");
    expect(s.sent).toEqual([enc("1"), enc("3"), enc("\t")]);
    ctl.dispose();
  });

  it("the session going away between two keys of a step stops the rest", async () => {
    const { r, ctl, s } = await askRig({ screen: FEATURES_SCREEN });
    const done = ctl.sendAsk(askSteps([FEATURES], [{ options: [0, 1] }])!, REF_SUBJECT);
    await flush();
    expect(s.sent).toEqual([enc("1")]);
    ctl.show({ kind: "session", ref: OTHER });
    await poll(r, ASK_KEY_GAP_MS);
    expect(await done).toBe("partial");
    expect(s.sent).toEqual([enc("1")]);
    ctl.dispose();
  });

  it("your own words: the box's digit, the words as one paste once the box had time to open, Enter only once they show", async () => {
    const { r, ctl, s, view } = await askRig();
    const done = ctl.sendAsk(askSteps([DB], [{ options: [], text: "MySQL, please" }])!, REF_SUBJECT);
    await flush();
    expect(s.sent, "the words wait for the box").toEqual([enc("4")]);
    await poll(r, ASK_KEY_GAP_MS);
    expect(s.sent).toEqual([enc("4"), JSON.stringify({ t: "paste", text: "MySQL, please" })]);
    await poll(r, ASK_KEY_GAP_MS + ASK_SCREEN_POLL_MS);
    expect(s.sent, "Enter waits until the words show").toHaveLength(2);
    view.text = `${DB_SCREEN}\n   > MySQL, please`;
    await poll(r);
    expect(await done).toBe("sent");
    expect(s.sent.at(-1)).toEqual(enc("\r"));
    ctl.dispose();
  });

  // Claude Code 2.1.331 draws "Chat about this" under a line after "Type
  // something", numbered after it; its digit picks it from anywhere in the list.
  const CHAT_SCREEN = `${DB_SCREEN}\n ─────────────────────────────────\n   5. Chat about this\n\n Enter to select · ↑/↓ to navigate · Esc to cancel`;

  it("Chat about this: its digit alone, once the question, its options and the row show", async () => {
    const { ctl, s } = await askRig({ screen: CHAT_SCREEN });
    expect(await ctl.sendAsk(chatSteps([DB, FEATURES])!, REF_SUBJECT)).toBe("sent");
    expect(s.sent).toEqual([enc("5")]);
    ctl.dispose();
  });

  it("Chat about this on a prompt that does not draw the row: nothing goes", async () => {
    const { r, ctl, s } = await askRig();
    const done = ctl.sendAsk(chatSteps([DB])!, REF_SUBJECT);
    await poll(r, ASK_SCREEN_WAIT_MS);
    expect(await done).toBe("changed");
    expect(s.sent).toEqual([]);
    ctl.dispose();
  });

  it("Chat about this beside a preview: the last option's digit, then Down as the terminal sends it, then Enter", async () => {
    const LAYOUT = question("Which layout reads best?", ["Cards", "Table"], { preview: true });
    const screen = " Which layout reads best?\n\n ❯ 1. Cards    ┌──────┐\n   2. Table    │ card │\n\n Notes: press n to add notes\n ──────────\n   Chat about this";
    for (const appKeys of [false, true]) {
      const { r, ctl, s } = await askRig({ screen });
      r.terminal().appKeys = appKeys;
      const done = ctl.sendAsk(chatSteps([LAYOUT])!, REF_SUBJECT);
      await poll(r, ASK_KEY_GAP_MS);
      await poll(r, ASK_KEY_GAP_MS);
      expect(await done).toBe("sent");
      expect(s.sent).toEqual([enc("2"), enc(appKeys ? "\x1bOB" : "\x1b[B"), enc("\r")]);
      ctl.dispose();
    }
  });

  it("a screen that never shows the question sends nothing and says it changed", async () => {
    const { r, ctl, s } = await askRig({ screen: "$ " });
    const done = ctl.sendAsk(askSteps([DB], [{ options: [1] }])!, REF_SUBJECT);
    await poll(r, ASK_SCREEN_WAIT_MS - ASK_SCREEN_POLL_MS);
    expect(s.sent).toEqual([]);
    await poll(r);
    expect(await done).toBe("changed");
    expect(s.sent).toEqual([]);
    ctl.dispose();
  });

  it("a later step that never shows: what went stays, and the rest is left to Term", async () => {
    const { r, ctl, s } = await askRig();
    const done = ctl.sendAsk(askSteps([DB, FEATURES], [{ options: [2] }, { options: [1] }])!, REF_SUBJECT);
    await poll(r, ASK_KEY_GAP_MS);
    await poll(r, ASK_SCREEN_WAIT_MS);
    expect(await done).toBe("partial");
    expect(s.sent).toEqual([enc("3")]);
    ctl.dispose();
  });

  it("the session going away while a step waits stops the keys", async () => {
    const { r, ctl, s } = await askRig();
    const done = ctl.sendAsk(askSteps([DB, FEATURES], [{ options: [0] }, { options: [1] }])!, REF_SUBJECT);
    await flush();
    ctl.show({ kind: "session", ref: OTHER });
    await poll(r, ASK_KEY_GAP_MS);
    expect(await done).toBe("partial");
    expect(s.sent).toEqual([enc("1")]);
    const next = r.sockets.at(-1)!;
    expect(next === s || next.sent.length === 0).toBe(true);
    ctl.dispose();
  });

  it("refuses with nothing sent: read only, another session, no screen to read, no steps", async () => {
    const steps = askSteps([DB], [{ options: [0] }])!;
    const readOnly = await askRig({ readOnly: true });
    expect(await readOnly.ctl.sendAsk(steps, REF_SUBJECT)).toBe("unavailable");
    expect(readOnly.s.sent).toEqual([]);
    readOnly.ctl.dispose();
    const other = await askRig();
    expect(await other.ctl.sendAsk(steps, OTHER_SUBJECT)).toBe("unavailable");
    expect(await other.ctl.sendAsk([], REF_SUBJECT)).toBe("unavailable");
    expect(other.s.sent).toEqual([]);
    other.ctl.dispose();
    const blind = await askRig({ screen: null });
    expect(await blind.ctl.sendAsk(steps, REF_SUBJECT)).toBe("unavailable");
    expect(blind.s.sent).toEqual([]);
    blind.ctl.dispose();
    const { ctl } = rig();
    expect(await ctl.sendAsk(steps, REF_SUBJECT)).toBe("unavailable");
    ctl.dispose();
  });

  it("a key the connection refuses: nothing went is unavailable, after one went is partial", async () => {
    const first = await askRig();
    vi.spyOn(first.connection, "sendInput").mockReturnValue(false);
    expect(await first.ctl.sendAsk(askSteps([DB], [{ options: [0] }])!, REF_SUBJECT)).toBe("unavailable");
    first.ctl.dispose();
    const later = await askRig({ screen: `${DB_SCREEN}\n${FEATURES_SCREEN}` });
    const send = later.connection.sendInput.bind(later.connection);
    vi.spyOn(later.connection, "sendInput").mockImplementation(data => data === "1" && send(data));
    const done = later.ctl.sendAsk(askSteps([DB, FEATURES], [{ options: [0] }, { options: [1] }])!, REF_SUBJECT);
    await poll(later.r, ASK_KEY_GAP_MS);
    expect(await done).toBe("partial");
    expect(later.s.sent).toEqual([enc("1")]);
    later.ctl.dispose();
  });
});

describe("sending a Chat prompt with pictures (sendPromptWithImages)", () => {
  const SHOT = "/home/u/.local/share/ccdeck/chat-images/0123456789abcdef0123456789abcdef.png";
  const SECOND = "/home/u/.local/share/ccdeck/chat-images/fedcba9876543210fedcba9876543210.jpg";
  const INPUT = "> [Image #1] earlier\n\n╭────────╮\n│ >      │\n╰────────╯";

  async function imagesRig({ windows = false, screen = INPUT as string | null } = {}) {
    const { r, ctl } = rig({ windows });
    let connection: TerminalConnection;
    const connect = r.deps.connect;
    r.deps.connect = options => (connection = connect(options));
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    const view = { text: screen ?? "" };
    if (screen !== null) Object.assign(r.terminal(), { screen: () => view.text });
    s.sent.length = 0;
    return { r, ctl, s, view, connection: connection! };
  }
  const poll = async (r: Rig, ms = ASK_SCREEN_POLL_MS) => { r.clock.now += ms; await vi.advanceTimersByTimeAsync(ms); };
  const paste = (text: string) => JSON.stringify({ t: "paste", text });

  it("pastes each picture as Term pastes a dropped file, the next only once the program took it, then the words and Enter", async () => {
    const { r, ctl, s, view } = await imagesRig();
    const done = ctl.sendPromptWithImages("what differs?", [SHOT, SECOND], REF_SUBJECT);
    await flush();
    expect(s.sent, "the first path, and nothing until the screen shows it taken").toEqual([paste(`'${SHOT}' `)]);
    await poll(r);
    expect(s.sent).toHaveLength(1);
    view.text = INPUT.replace("│ >      │", "│ > [Image #2] │");
    await poll(r);
    expect(s.sent).toEqual([paste(`'${SHOT}' `), paste(`'${SECOND}' `)]);
    view.text = INPUT.replace("│ >      │", "│ > [Image #2] [Image #3] │");
    await poll(r);
    expect(await done).toBe("sent");
    expect(s.sent).toEqual([paste(`'${SHOT}' `), paste(`'${SECOND}' `), paste("what differs?"), enc("\r")]);
    ctl.dispose();
  });

  it("a program that kept the path as words has it on screen: that is taken too", async () => {
    const { r, ctl, s, view } = await imagesRig();
    const done = ctl.sendPromptWithImages("", [SHOT], REF_SUBJECT);
    await flush();
    view.text = `${INPUT}\n> '${SHOT.slice(0, 40)}\n${SHOT.slice(40)}'`;
    await poll(r);
    expect(await done).toBe("sent");
    expect(s.sent, "a picture alone: no words, then Enter").toEqual([paste(`'${SHOT}' `), enc("\r")]);
    ctl.dispose();
  });

  it("a picture the screen never shows taken is partial: no words and no Enter after it", async () => {
    const { r, ctl, s } = await imagesRig();
    const done = ctl.sendPromptWithImages("words", [SHOT, SECOND], REF_SUBJECT);
    await flush();
    await poll(r, IMAGE_TAKE_WAIT_MS + ASK_SCREEN_POLL_MS);
    expect(await done).toBe("partial");
    expect(s.sent).toEqual([paste(`'${SHOT}' `)]);
    ctl.dispose();
  });

  it("quotes for the Windows session host as Term's drop does there", async () => {
    const path = "C:\\Users\\o'neil\\AppData\\Local\\ccdeck\\Data\\chat-images\\0123456789abcdef0123456789abcdef.png";
    const { r, ctl, s, view } = await imagesRig({ windows: true });
    const done = ctl.sendPromptWithImages("x", [path], REF_SUBJECT);
    await flush();
    expect(s.sent).toEqual([paste(`'${path.replace("'", "''")}' `)]);
    view.text = INPUT.replace("│ >      │", "│ > [Image #2] │");
    await poll(r);
    expect(await done).toBe("sent");
    ctl.dispose();
  });

  it("refuses with nothing sent: another session, no screen to read, a path that cannot be pasted, too much text", async () => {
    const other = await imagesRig();
    expect(await other.ctl.sendPromptWithImages("x", [SHOT], OTHER_SUBJECT)).toBe("unavailable");
    expect(await other.ctl.sendPromptWithImages("x", ["relative.png"], REF_SUBJECT)).toBe("unavailable");
    expect(await other.ctl.sendPromptWithImages("x".repeat(MAX_MESSAGE_BYTES), [SHOT], REF_SUBJECT)).toBe("too-large");
    expect(await other.ctl.sendPromptWithImages("  ", [], REF_SUBJECT)).toBe("empty");
    expect(other.s.sent).toEqual([]);
    other.ctl.dispose();
    const blind = await imagesRig({ screen: null });
    expect(await blind.ctl.sendPromptWithImages("x", [SHOT], REF_SUBJECT)).toBe("unavailable");
    expect(blind.s.sent).toEqual([]);
    blind.ctl.dispose();
    const { ctl } = rig();
    expect(await ctl.sendPromptWithImages("x", [SHOT], REF_SUBJECT)).toBe("unavailable");
    ctl.dispose();
  });

  it("the pane switched to another session while the program reads the picture: nothing more goes", async () => {
    const { r, ctl, s } = await imagesRig();
    const done = ctl.sendPromptWithImages("words", [SHOT], REF_SUBJECT);
    await flush();
    ctl.show({ kind: "session", ref: OTHER });
    await poll(r);
    expect(await done).toBe("partial");
    expect(s.sent).toEqual([paste(`'${SHOT}' `)]);
    ctl.dispose();
  });
});

describe("keys, paste and the pane's size", () => {
  async function liveRig() {
    const { r, ctl } = rig();
    ctl.resize(120, 40, false);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    return { r, ctl, s };
  }

  it("does not light the spine for the echo of what was typed, only for output of the program's own", async () => {
    const { r, s } = await liveRig();
    const lit = () => r.last().streaming;
    s.binary(enc("x"));
    expect(lit(), "output with no input before it is the program's").toBe(true);
    r.clock.now += STREAM_QUIET_MS + 1;
    vi.advanceTimersByTime(STREAM_QUIET_MS + 1);
    expect(lit()).toBe(false);
    r.events().onInput("a");
    s.binary(enc("a"));
    expect(lit(), "the echo of a key").toBe(false);
    r.clock.now += ECHO_WINDOW_MS;
    s.binary(enc("thinking…"));
    expect(lit(), "output that goes on after the key").toBe(true);
  });

  it("sends typed input as bytes and a paste whole, so the pane sees one bracketed paste", async () => {
    const { r, s } = await liveRig();
    r.events().onInput("ls -la\r");
    r.events().onPaste("line one\nline two");
    expect(s.sentBytes()).toEqual(["ls -la\r"]);
    expect(s.sentText().at(-1)).toEqual({ t: "paste", text: "line one\nline two" });
  });

  describe("the phone's key row (press)", () => {
    it("sends an arrow as the terminal itself would: ESC [ A normally, ESC O A in application cursor-key mode", async () => {
      const { r, ctl, s } = await liveRig();
      ctl.press("\x1b[A");
      ctl.press("\x1b[B");
      r.terminal().appKeys = true;
      ctl.press("\x1b[A");
      ctl.press("\x1b[B");
      expect(s.sentBytes()).toEqual(["\x1b[A", "\x1b[B", "\x1bOA", "\x1bOB"]);
    });

    it("leaves the other keys' bytes alone in either mode", async () => {
      const { r, ctl, s } = await liveRig();
      r.terminal().appKeys = true;
      for (const bytes of ["\x1b", "\t", "\x03", "\r"]) ctl.press(bytes);
      expect(s.sentBytes()).toEqual(["\x1b", "\t", "\x03", "\r"]);
    });

    it("brings a view scrolled back to the bottom, as a typed key does", async () => {
      const { r, ctl } = await liveRig();
      r.terminal().log.length = 0;
      ctl.press("\r");
      expect(r.terminal().log).toContain("scroll-for-input");
    });

    // CHANGED ON PURPOSE (the phone layout): the test used to set the focus on
    // the terminal at press time. In the case the refocus exists for, the focus
    // has already left the terminal when the click lands, so the press is sent
    // with what was noted when it BEGAN (pointerdown), in that order.
    it("gives the focus back when the terminal held it as the press began, even though it left before the click", async () => {
      const { r, ctl } = await liveRig();
      r.terminal().log.length = 0;
      // Pointerdown: the terminal holds the focus.
      r.terminal().focused = true;
      const heldAtStart = ctl.holdsFocus();
      expect(heldAtStart).toBe(true);
      // The browser takes the focus off it before the click.
      r.terminal().focused = false;
      ctl.press("\t", heldAtStart);
      expect(r.terminal().log, "it held the focus when the press began").toContain("focus");
    });

    it("takes no focus when the terminal did not hold it as the press began", async () => {
      const { r, ctl } = await liveRig();
      r.terminal().log.length = 0;
      expect(ctl.holdsFocus()).toBe(false);
      ctl.press("\t", false);
      expect(r.terminal().log).not.toContain("focus");
      // Held at the click but not at the start: the start decides.
      r.terminal().focused = true;
      ctl.press("\t", false);
      expect(r.terminal().log).not.toContain("focus");
    });

    it("with no start noted, the focus held at the click is used", async () => {
      const { r, ctl } = await liveRig();
      r.terminal().log.length = 0;
      ctl.press("\t");
      expect(r.terminal().log).not.toContain("focus");
      r.terminal().focused = true;
      ctl.press("\t");
      expect(r.terminal().log).toContain("focus");
    });
  });

  it("sends keys typed before the pane was ready one at a time, as they were typed, and only to a live pane", async () => {
    const { r, ctl, s } = await liveRig();
    ctl.type("hé😀\x1b\r\r");
    expect(s.sentBytes(), "a fast typist's keys, Shift+Enter's two bytes as one").toEqual(["h", "é", "😀", "\x1b\r", "\r"]);
    s.text({ t: "exit", reason: "ended" });
    ctl.type("x");
    expect(s.sentBytes()).toHaveLength(5);
    expect(r.last().phase.kind).toBe("ended");
  });

  it("knows a pasted screenshot from pasted text, files that are not images, and nothing at all", () => {
    const items = (...list: Array<{ kind: string; type: string }>) => ({ items: Object.assign(list, { length: list.length }) as unknown as DataTransferItemList });
    expect(pasteHoldsImage(items({ kind: "file", type: "image/png" }))).toBe(true);
    expect(pasteHoldsImage(items({ kind: "string", type: "text/plain" }))).toBe(false);
    expect(pasteHoldsImage(items({ kind: "file", type: "application/pdf" }))).toBe(false);
    expect(pasteHoldsImage(null)).toBe(false);
    expect(CTRL_V).toBe("\x16");
  });

  it("pastes nothing on a middle click the program has the mouse for, and still on Shift+middle, as a native terminal does", () => {
    // mountXterm's listeners (source-pinned: they need a real xterm). Linux
    // pastes the primary selection on a middle click; a program with mouse
    // tracking is sent that click by xterm, and pasting as well put the old
    // selection into its prompt.
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../use-terminal-session.ts"), "utf8");
    expect(src).toMatch(/const onMouseDown = \(e: MouseEvent\) => \{ if \(e\.button === 1 && !e\.shiftKey\) middleAt = performance\.now\(\); \};/);
    const paste = src.slice(src.indexOf("const onPaste = (e: ClipboardEvent) => {"), src.indexOf('host.addEventListener("paste", onPaste, true);'));
    expect(paste).toMatch(/const fromMiddle = performance\.now\(\) - middleAt < MIDDLE_PASTE_MS;[\s\S]*if \(fromMiddle && programHasMouse\(\)\) return;[\s\S]*if \(!text\)/);
    expect(src).toMatch(/host\.removeEventListener\("mousedown", onMouseDown, true\);/);
  });

  it("hands the program Ctrl+V for a screenshot pasted with no text, as a terminal would", () => {
    // mountXterm's paste listener (source-pinned: it needs a real xterm): no
    // text and an image means the key itself, so the program reads the image.
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../use-terminal-session.ts"), "utf8");
    const paste = src.slice(src.indexOf("const onPaste = (e: ClipboardEvent) => {"), src.indexOf('host.addEventListener("paste", onPaste, true);'));
    expect(paste).toMatch(/if \(!text\) \{[\s\S]*if \(pasteHoldsImage\(e\.clipboardData\)\) \{[\s\S]*events\.onInput\(CTRL_V\);/);
  });

  it("pastes on Ctrl+V before the pane's own key rules: the browser's paste on Windows and Linux, the pane's own on a Mac", () => {
    // mountXterm's key handler (source-pinned: it needs a real xterm). A false
    // answer leaves the keydown to the browser, which pastes on Windows and
    // Linux; the paste listener above sends the text up. Measured in headless
    // Chromium: the agent got ^V alone in 9 ms on Ctrl+V, the text in 6 ms on
    // Ctrl+Shift+V. A Mac's browser pastes on Cmd+V only, so there the keydown
    // is prevented and the pane makes the paste (ctrl-v-paste.ts): the text, or
    // ^V for a clipboard with none.
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../use-terminal-session.ts"), "utf8");
    const handler = src.slice(src.indexOf("term.attachCustomKeyEventHandler(e => {"), src.indexOf("let scrolledBack = false;"));
    expect(handler).toMatch(/if \(isPasteChord\(e\)\) \{\s*if \(pasteWay\(apple\) === "read" && e\.type === "keydown"\) \{\s*e\.preventDefault\(\);\s*void ctrlVPaste\(/);
    expect(handler).toMatch(/text => \{ term\.scrollToBottom\(\); events\.onPaste\(text\); \},\s*\(\) => \{ term\.scrollToBottom\(\); events\.onInput\(CTRL_V\); \},/);
    expect(handler).toMatch(/\}\s*return false;\s*\}\s*if \(copyKeys\(e\)\) return false;\s*const pass = events\.onKey\(e\);/);
    // The copy keys come before the pane's own rule, so a device terminal
    // (onKey: () => true) copies too, and the pane copies once, not twice.
    expect(src).toMatch(/copyKeyGate\(\{ hasSelection: \(\) => term\.hasSelection\(\), copy: \(\) => copySelection\(term\) \}\)/);
    expect(handler.match(/copySelection\(/g) ?? []).toHaveLength(0);
  });

  it("says a paste is too big to send, rather than losing it without a word", async () => {
    const { r, s } = await liveRig();
    const before = s.sentText().length;
    r.events().onPaste("x".repeat(MAX_MESSAGE_BYTES));
    expect(s.sentText().length, "nothing went out").toBe(before);
    expect(r.notices).toEqual([PASTE_TOO_LARGE]);
    r.events().onPaste("small");
    expect(r.notices, "an ordinary paste says nothing").toHaveLength(1);
  });

  it("sends Shift+Enter as ESC CR, once, and keeps it from the pane's own Enter", async () => {
    const { r, s } = await liveRig();
    expect(r.events().onKey(key({ key: "Enter", shiftKey: true }))).toBe(false);
    expect(r.events().onKey(key({ type: "keypress", key: "Enter", shiftKey: true }))).toBe(false);
    expect(s.sentBytes()).toEqual(["\x1b\r"]);
  });

  it("keeps Ctrl+Shift+C from the session (the pane copies it), and sends ESC + letter for a Mac's Option chords", async () => {
    const { r, s } = await liveRig();
    expect(r.events().onKey(key({ key: "C", code: "KeyC", ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(s.sentBytes(), "copying types nothing").toEqual([]);
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    try {
      expect(r.events().onKey(key({ key: "π", code: "KeyP", altKey: true }))).toBe(false);
      expect(r.events().onKey(key({ type: "keypress", key: "π", code: "KeyP", altKey: true })), "once, on the keydown").toBe(false);
      expect(s.sentBytes()).toEqual(["\x1bp"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("wires xterm the way the pane needs: tmux's widths and replies, Ctrl/Cmd links, Option-drag, a paste brings the view down", () => {
    // mountXterm runs only in a browser; what it sets up is pinned here as
    // source, and was measured in headless Chrome against tmux 3.8 (see the
    // header comments it carries and terminal-replies.ts).
    const src = readFileSync(fileURLToPath(new URL("../use-terminal-session.ts", import.meta.url)), "utf8");
    const mount = src.slice(src.indexOf("export const mountXterm"), src.indexOf("// The controller."));
    expect(mount).toContain("new UnicodeGraphemesAddon()");
    expect(mount, "Unicode 11 widths split 👍🏽 and 👨‍👩‍👧 where tmux and Claude Code do not").not.toMatch(/Unicode11Addon|activeVersion = "11"/);
    expect(mount).toMatch(/leaveRepliesToTmux\(term\.parser\)/);
    expect(mount).toMatch(/linkHandler: \{ activate: follow, hover, leave, allowNonHttpProtocols: false \}/);
    expect(mount).toContain("new WebLinksAddon(follow, { hover, leave, urlRegex: URL_IN_OUTPUT })");
    // A link opens here whether or not the program has the mouse; the press
    // on one is kept from the program, on the screen, where xterm's link
    // detection has already seen it, so it never reaches xterm's report.
    expect(mount).toMatch(/const follow = \(e: MouseEvent, uri: string\) => \{\s*if \(isLinkGesture\(e, apple\)\) \{ plainOpener\.cancel\(\); openLink\(e, uri, \{ apple \}\); return; \}/);
    // A plain click opens only as a click: the mouse not held by the program,
    // no drag, no selection, a single click; every press cancels a waiting open.
    expect(mount).toMatch(/isPlainClick\(e, pressedAt, \{ hasSelection: termRef\?\.hasSelection\(\) \?\? false, programHasMouse: programHasMouse\(\) \}\)/);
    expect(mount).toContain('screenElement?.addEventListener("mousedown", onAnyPress, true);');
    expect(mount).toMatch(/screenElement = term\.element\?\.querySelector<HTMLElement>\("\.xterm-screen"\)/);
    expect(mount).toMatch(/if \(!keepsPressFromProgram\(e, \{ apple, overLink: overLink !== null, programHasMouse: programHasMouse\(\) \}\)\) return;\s*e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*term\.focus\(\);/);
    expect(mount).toContain('screenElement?.addEventListener("mousedown", onLinkPress);');
    expect(mount).toContain('screenElement?.removeEventListener("mousedown", onLinkPress);');
    expect(mount.indexOf('screenElement?.addEventListener("mousedown", onLinkPress);'), "after xterm's own listeners are in place").toBeGreaterThan(mount.indexOf("term.open(host);"));
    expect(mount).toContain("macOptionClickForcesSelection: true");
    expect(mount).toMatch(/term\.scrollToBottom\(\);\s*events\.onPaste\(text\)/);
    expect(mount).toMatch(/replies\.dispose\(\)/);
  });

  it("keeps 3,000 lines of scrollback in the pane, above what a reattach seeds and below what the deck's tmux keeps", () => {
    // mountXterm's options (source-pinned: they need a real xterm). Every line
    // held here is memory in every kept terminal, so the pane keeps 3,000; the
    // deck's tmux keeps its own, longer history (PANE_HISTORY, set as
    // history-limit on its server). A reattach seeds only the last
    // SEED_HISTORY lines, which must stay below what the pane keeps.
    const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
    const src = read("../use-terminal-session.ts");
    const mount = src.slice(src.indexOf("export const mountXterm"), src.indexOf("// The controller."));
    const lines = (text: string, re: RegExp) => Number((re.exec(text)?.[1] ?? "NaN").replaceAll("_", ""));
    const kept = lines(mount, /\n\s*scrollback: ([\d_]+),/);
    expect(kept, "the pane's scrollback").toBe(3_000);
    expect(mount.match(/\bscrollback:/g), "set once, in the one Terminal the stage makes").toHaveLength(1);
    const sessions = read("../../server/terminal-sessions.mjs");
    expect(lines(sessions, /export const PANE_HISTORY = ([\d_]+);/), "the deck's tmux history-limit").toBeGreaterThanOrEqual(kept);
    expect(sessions).toMatch(/\["set-option", "-g", "history-limit", String\(PANE_HISTORY\)\]/);
    const socket = read("../../server/terminal-bridge.mjs");
    expect(lines(socket, /export const SEED_HISTORY = ([\d_]+);/), "a reattach's seed fits in what the pane keeps").toBeLessThan(kept);
  });

  it("keeps the release chord from the pane without acting on it, and lets Escape through to the TUI", async () => {
    // The release itself is the deck's window listener's (terminal-keys.ts):
    // answering it here too would release twice.
    const { r, s } = await liveRig();
    r.events().onFocusChange(true);
    expect(r.last().keysOwner).toBe("pane");
    expect(r.events().onKey(key({ key: "X", code: "KeyX", ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(s.sentBytes(), "nothing of the chord reaches the session").toEqual([]);
    expect(r.terminal().log).not.toContain("blur");
    r.events().onFocusChange(false);
    expect(r.last().keysOwner, "the owner follows the textarea's focus").toBe("board");
    expect(r.events().onKey(key({ key: "Escape" })), "Escape always belongs to the session").toBe(true);
    expect(r.events().onKey(key({ key: "x", ctrlKey: true })), "plain Ctrl+X too").toBe(true);
  });

  it("asks for the pane's size back once per focus gained on a pane that can type, and never on a read-only one (CCD-23)", async () => {
    const { r, s } = await liveRig();
    const claims = () => s.sentText().filter((m: { t: string }) => m.t === "claim");
    r.events().onFocusChange(true);
    expect(claims()).toEqual([{ t: "claim" }]);
    r.events().onFocusChange(false);
    expect(claims(), "losing focus asks nothing").toHaveLength(1);
    r.events().onFocusChange(true);
    expect(claims()).toHaveLength(2);

    const ro = await liveRig();
    ro.s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: true });
    ro.r.events().onFocusChange(true);
    expect(ro.s.sentText().filter((m: { t: string }) => m.t === "claim")).toEqual([]);
  });

  it("says when the view is scrolled back from the live screen, and when it is at the bottom again", async () => {
    const { r } = await liveRig();
    expect(r.last().scrolledBack).toBeFalsy();
    r.events().onScrollBack?.(true);
    expect(r.last().scrolledBack).toBe(true);
    r.events().onScrollBack?.(false);
    expect(r.last().scrolledBack).toBe(false);
    // xterm: read after a scroll and a render, said on change only (source-pinned).
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../use-terminal-session.ts"), "utf8");
    expect(src).toMatch(/const back = buffer\.viewportY < buffer\.baseY;/);
    expect(src).toMatch(/term\.onScroll\(checkScrollBack\)/);
  });

  it("resizes the pane once, 120ms after the divider settles, never while it is held", async () => {
    const { r, ctl, s } = await liveRig();
    const sizes = () => s.sentText().filter(m => m.t === "size");
    expect(sizes()).toHaveLength(1);
    ctl.resize(100, 40, true);
    ctl.resize(104, 40, true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sizes(), "nothing while the divider is held").toHaveLength(1);
    ctl.resize(100, 40, false);
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS - 1);
    expect(sizes()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sizes().at(-1)).toEqual({ t: "size", cols: 100, rows: 40 });
    expect(r.terminal().log.at(-1)).toBe("resize 100x40");
    ctl.resize(101, 40, false);
    ctl.resize(102, 40, false);
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(sizes(), "a burst of changes is one resize").toHaveLength(3);
  });

  it("follows a pane that owns its size (case B), and never resizes it", async () => {
    const { r, ctl } = rig();
    ctl.resize(120, 40, false);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "session", ref: REF });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "B", sizeOwner: "pane", readOnly: false });
    s.text({ t: "reset", cols: 90, rows: 30 });
    s.binary(enc("S"));
    s.text({ t: "size", cols: 96, rows: 30 });
    r.terminal().parse();
    expect(r.terminal().log).toEqual(["reset", "resize 90x30", 'write "S"', "resize 96x30"]);
    expect(r.last().phase).toEqual({ kind: "live", sizeOwner: "pane", readOnly: false });
    ctl.resize(100, 40, false);
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(s.sentText().filter(m => m.t === "size"), "only the first, which starts the stream").toHaveLength(1);
  });

  it("lights the spine while output streams, and lets it go out when the output stops", async () => {
    const { r, s } = await liveRig();
    s.binary(enc("tick"));
    expect(r.last().streaming).toBe(true);
    await vi.advanceTimersByTimeAsync(STREAM_QUIET_MS);
    expect(r.last().streaming).toBe(false);
  });

  it("sends nothing from a pane that is not live", async () => {
    const { r, s } = await liveRig();
    s.text({ t: "exit", reason: "ended" });
    r.events().onInput("x");
    r.events().onPaste("y");
    expect(s.sentBytes()).toEqual([]);
  });

  it("fits an ended pane's kept frame to the rows it is given at once, columns as drawn, telling nothing", async () => {
    const { r, ctl, s } = await liveRig();
    const sizes = () => s.sentText().filter(m => m.t === "size");
    r.clock.now += 60_000;
    s.text({ t: "exit", reason: "ended", exitStatus: 1 });
    expect(r.last().phase.kind).toBe("ended");
    const term = r.terminal();
    const drawn = term.cols;
    ctl.resize(100, 38, false);
    expect(term.log.at(-1), "at once, no settle to wait for").toBe(`resize ${drawn}x38`);
    expect(term.cols, "nothing rewrapped").toBe(drawn);
    ctl.resize(100, 40, false);
    expect(term.log.at(-1), "the rows back").toBe(`resize ${drawn}x40`);
    const at = term.log.length;
    ctl.resize(100, 40, false);
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(term.log.length, "the same rows: nothing").toBe(at);
    expect(sizes(), "only the first, from when it was live").toHaveLength(1);
  });
});

describe("the theme's colours, for tmux to answer a program's colour question with", () => {
  const DARK = { background: "#14161b", foreground: "#e6e6e6" };
  const LIGHT = { background: "rgb(250, 250, 248)", foreground: "#1F2328" };

  it("go up with the first size, again when the theme changes, and never twice the same", async () => {
    const { r, ctl } = rig();
    ctl.resize(120, 40, false);
    ctl.mount(HOST, { theme: DARK, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    expect(r.open).toHaveBeenCalledWith(REF, {}, { cols: 120, rows: 40 }, { fg: "#e6e6e6", bg: "#14161b" });
    expect(s.sentText().slice(0, 2)).toEqual([
      { t: "size", cols: 120, rows: 40 },
      { t: "colours", fg: "#e6e6e6", bg: "#14161b" },
    ]);
    ctl.setTheme(LIGHT);
    expect(s.sentText().at(-1), "normalised to #rrggbb").toEqual({ t: "colours", fg: "#1f2328", bg: "#fafaf8" });
    const sent = s.sentText().length;
    ctl.setTheme({ ...LIGHT, cursor: "#ff0000" });
    expect(s.sentText(), "the same two colours send nothing").toHaveLength(sent);
  });

  it("go up again on a new connection, with the theme as it is by then", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: DARK, fontFamily: "monospace" });
    await flush();
    ctl.setTheme(LIGHT);
    await attach(r, ctl);
    await attach(r, ctl, OTHER);
    expect(r.sockets[1].sentText().filter(m => m.t === "colours")).toEqual([{ t: "colours", fg: "#1f2328", bg: "#fafaf8" }]);
  });
});

describe("the tmux the pane lives in, for the questions xterm leaves to it", () => {
  it("is unknown on every new connection until the deck says, then the deck's, in the order of the bytes", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "session", ref: REF });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "tmux", version: "3.4" });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("SEED"));
    expect(r.terminal().versions, "applied as xterm parses up to it, not before").toEqual([]);
    r.terminal().parse();
    expect(r.terminal().versions).toEqual([null, [3, 4]]);

    // Another session — maybe the user's own tmux — starts unknown again.
    ctl.show({ kind: "session", ref: OTHER });
    await flush();
    const t = r.sockets[1];
    t.open();
    t.text({ t: "hello", kind: "B", sizeOwner: "pane", readOnly: false });
    r.terminal().parse();
    expect(r.terminal().versions.at(-1)).toBeNull();
    t.text({ t: "tmux", version: "3.8" });
    s.text({ t: "tmux", version: "3.2" });
    r.terminal().parse();
    expect(r.terminal().versions.at(-1), "and never from a socket that is no longer the one speaking").toEqual([3, 8]);
  });
});

describe("a session with no tmux, which says instead what xterm answers itself", () => {
  it("hands the deck's list to the terminal in the order of the bytes, and never a list from a socket that is no longer speaking", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "session", ref: REF });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "replies", v: 1, view: ["osc11", "decrqm-dec", "xtversion"] });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("SEED"));
    expect(r.terminal().answers, "applied as xterm parses up to it, not before").toEqual([]);
    r.terminal().parse();
    expect(r.terminal().versions, "the connection starts unknown, which also clears any list").toEqual([null]);
    expect(r.terminal().answers).toEqual([["decrqm-dec", "osc11"]]);

    ctl.show({ kind: "session", ref: OTHER });
    await flush();
    const t = r.sockets[1];
    t.open();
    t.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "replies", v: 1, view: ["da"] });
    t.text({ t: "replies", v: 2, view: ["da"] });
    r.terminal().parse();
    expect(r.terminal().versions.at(-1), "the new connection starts unknown again").toBeNull();
    expect(r.terminal().answers, "nothing from the old socket, nothing from a frame this bundle cannot read").toEqual([["decrqm-dec", "osc11"]]);
  });
});

// Skip permission checks (New session): the launch carries the one option,
// and when Claude Code refuses the flag — run as root, or bypass mode turned
// off by an organization's managed settings — it says so and ends at once.
// That ending is the launch's ordinary one: the pane keeps Claude's own words
// under "Claude Code exited. This is its last frame.", with Start Claude Code again on
// the reader's press, never by itself. An engine from before the option is
// refused by the deck, and said in the language on show, never as tmux.
describe("a new Claude that skips permission checks", () => {
  const LAUNCH = { kind: "launch", agent: "claude", cwd: "/w", key: "skip-1", options: { skipPermissions: true } } as const;
  /** Claude Code's own words when it will not skip permission checks as root. */
  const AS_ROOT = "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons\r\n";

  it("is launched with the option New session turned on, and nothing else of it", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show(LAUNCH);
    await flush();
    expect(r.launch).toHaveBeenCalledWith({ agent: "claude", cwd: "/w", key: "skip-1", size: { cols: 80, rows: 24 }, launch: { skipPermissions: true } });
    ctl.dispose();
  });

  it("keeps Claude's own refusal on screen when it ends at once, and starts nothing by itself", async () => {
    const again = vi.fn();
    const { r, ctl } = rig({ onLaunchAgain: again });
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show(LAUNCH);
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols: 80, rows: 24 });
    s.binary(enc(AS_ROOT));
    r.terminal().parse();
    s.text({ t: "exit", reason: "ended", exitStatus: 1, atOpen: true });
    await flush();
    const phase = r.last().phase;
    expect(phase.kind, "an ending, not an error card over it").toBe("ended");
    expect((phase as { clean?: boolean }).clean, "never a clean end, which would close the pane").toBeUndefined();
    const log = r.terminal().log;
    const said = log.lastIndexOf(`write ${JSON.stringify(AS_ROOT)}`);
    expect(said, "Claude's words were drawn").toBeGreaterThanOrEqual(0);
    expect(log.slice(said).includes("reset"), "and nothing cleared them after").toBe(false);
    const show = { kind: "launch", agent: "claude", cwd: "/w", name: "w", hue: 0, key: "skip-1", options: { skipPermissions: true } } as const;
    const end = endView(phase, show, { reopen: vi.fn(), attachAgain: vi.fn(), launchAgain: again });
    expect(end).toMatchObject({ sentence: "Claude Code exited. This is its last frame.", action: "Start Claude Code again" });
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.launch, "launched once").toHaveBeenCalledTimes(1);
    expect(again, "Start Claude Code again waits for the press").not.toHaveBeenCalled();
    ctl.dispose();
  });

  it("says an engine that cannot skip them yet in the language on show, never as tmux, and never launches again by itself", async () => {
    const { r, ctl } = rig();
    r.launch.mockImplementationOnce(req => launchTerminal(req as Parameters<typeof launchTerminal>[0], {
      fetchFn: async () => ({
        ok: false, status: 409,
        json: async () => ({ ok: false, error: "The Command Panel's engine here cannot start Claude without permission checks yet. Nothing was started.", code: "skip-permissions-unsupported" }),
      }) as unknown as Response,
    }));
    ctl.show(LAUNCH);
    await flush();
    await flush();
    expect(r.last().phase).toEqual({ kind: "error", message: en[SKIP_UNSUPPORTED_MSG] });
    expect(r.status, "a 409 the deck named is not tmux missing").not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.launch).toHaveBeenCalledTimes(1);
    ctl.dispose();
  });
});

describe("a new session started from the stage", () => {
  it("starts it at the stage's own size, with the options New session chose", async () => {
    const { r, ctl } = rig();
    ctl.resize(132, 41, false);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "launch", agent: "claude", cwd: "/w", key: "n9", options: { model: "haiku", permissionMode: "plan" } });
    await flush();
    expect(r.launch).toHaveBeenCalledWith({ agent: "claude", cwd: "/w", key: "n9", size: { cols: 132, rows: 41 }, launch: { model: "haiku", permissionMode: "plan" } });
  });

  it("starts it in the stage's colours, so a program asking at its first frame is told the deck's", async () => {
    const { r, ctl } = rig();
    ctl.setTheme({ foreground: "#E6E6E6", background: "rgb(250, 250, 248)" });
    ctl.mount(HOST, { theme: { foreground: "#E6E6E6", background: "rgb(250, 250, 248)" }, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "launch", agent: "codex", cwd: "/w", key: "n10" });
    await flush();
    expect(r.launch.mock.calls[0][0]).toMatchObject({ agent: "codex", colours: { fg: "#e6e6e6", bg: "#fafaf8" } });
  });

  it("never starts a second agent on Try again once the launch has started one", async () => {
    // A Codex launch answers no session id, so the stage can only reach it
    // by the launch's own ticket. Try again after its connection was lost
    // ran the launch again: a second Codex in the same folder, one press
    // (or a stray Space) away.
    const { r, ctl } = rig();
    r.launch.mockResolvedValueOnce({ ok: true, sessionId: "", name: "ccdeck-codex-9f8e7d6c", ticket: "launched" } as Launched);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "launch", agent: "codex", cwd: "/w", key: "n11" });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "exit", reason: "error", message: "The deck lost its connection to tmux." });
    expect(r.last().phase).toMatchObject({ kind: "error" });
    ctl.retry();
    await flush();
    expect(r.launch, "launched once").toHaveBeenCalledTimes(1);
    expect(r.last().phase).toEqual({ kind: "error", message: "This session started without a name the deck can find it by yet. Open it from the board." });

    // A launch the deck refused started nothing, and Try again asks again.
    r.launch.mockResolvedValueOnce(failure(500, "tmux could not start the session."));
    ctl.show({ kind: "launch", agent: "codex", cwd: "/w", key: "n12" });
    await flush();
    expect(r.last().phase).toEqual({ kind: "error", message: "tmux could not start the session." });
    ctl.retry();
    await flush();
    expect(r.launch).toHaveBeenCalledTimes(3);
    // By the same key, which is how the deck tells a launch asked again whose
    // first answer never came (it started an agent) from a new one.
    expect(r.launch.mock.calls[1][0].key).toBe("n12");
    expect(r.launch.mock.calls[2][0].key).toBe("n12");
  });

  it("says starting, reports the launched session, and attaches with the launch's own ticket", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "launch", agent: "claude", cwd: "/home/u/personal/ccdeck", key: "n1" });
    expect(r.last().phase).toEqual({ kind: "starting", agent: "claude", cwd: "/home/u/personal/ccdeck" });
    await flush();
    expect(r.launch, "at the size the pane will show it at").toHaveBeenCalledWith({ agent: "claude", cwd: "/home/u/personal/ccdeck", key: "n1", size: { cols: 80, rows: 24 } });
    expect(r.launched).toEqual([{ agent: "claude", cwd: "/home/u/personal/ccdeck", sessionId: OTHER.sessionId, name: "ccdeck-claude-1a2b3c4d" }]);
    expect(r.sockets[0].url).toMatch(/ticket=launched$/);
  });

  it("keeps the connection when the board's session for the launch takes over as the subject", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "launch", agent: "claude", cwd: OTHER.cwd, key: "n1" });
    await flush();
    ctl.show({ kind: "session", ref: OTHER });
    await flush();
    expect(r.sockets[0].closedWith, "the same view, now named after its session").toEqual([]);
    expect(r.open).not.toHaveBeenCalled();
    expect(r.last().subject, "and says so, for the stage to match it against what it shows").toBe(subjectKey({ kind: "session", ref: OTHER }));
  });

  it("keeps a Codex launch's connection for the session the stage says it became, and only that one", async () => {
    // Codex is answered no id, so the launch's own answer cannot name the
    // session; the stage, which asked the deck, says which launch it came from.
    const codexRef = { sessionId: "019a1b2c-3d4e-7f50-8a9b-0c1d2e3f4a5b", provider: "codex" as const, cwd: OTHER.cwd };
    for (const [next, kept] of [
      [{ kind: "session", ref: codexRef, launch: "n1" }, true],
      [{ kind: "session", ref: codexRef }, false],
      [{ kind: "session", ref: codexRef, launch: "n0" }, false],
    ] as const) {
      const { r, ctl } = rig();
      r.launch.mockResolvedValueOnce({ ok: true, sessionId: "", name: "ccdeck-codex-9f8e7d6c", ticket: "launched" } as Launched);
      ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
      await flush();
      ctl.show({ kind: "launch", agent: "codex", cwd: OTHER.cwd, key: "n1" });
      await flush();
      ctl.show(next);
      await flush();
      const label = JSON.stringify(next);
      if (kept) {
        expect(r.sockets[0].closedWith, label).toEqual([]);
        expect(r.open, label).not.toHaveBeenCalled();
      } else {
        expect(r.open, `${label}: a switch, attached afresh`).toHaveBeenCalled();
      }
    }
  });

  it("says tmux is missing when the launch is refused for want of it", async () => {
    const { r, ctl } = rig();
    r.launch.mockResolvedValueOnce(failure(409, "The terminal runs on tmux, which is not installed on this machine."));
    r.status.mockResolvedValueOnce({ ok: true, platform: "darwin", tmux: { ok: false, reason: "missing", install: "brew install tmux" } });
    ctl.show({ kind: "launch", agent: "codex", cwd: "/w", key: "n2" });
    await flush();
    expect(r.last().phase).toEqual({ kind: "tmux-missing", reason: "missing", install: "brew install tmux", busy: false });
  });
});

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

describe("the Command Panel's engine refusing (pro-engine-host-v1.md, Refusals)", () => {
  const NOT_INSTALLED = "The Command Panel's engine is not installed on this machine.";
  const refusal = (status: number, code: string, error: string): ApiFailure => ({ ok: false, status, error, code } as ApiFailure);
  const restarting = () => refusal(503, "restarting", "The Command Panel's engine is restarting.");

  it("shows a state of this machine as it is, without asking about tmux, and checks again in place", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValueOnce(refusal(409, "not-installed", NOT_INSTALLED)).mockResolvedValueOnce(refusal(409, "not-installed", NOT_INSTALLED));
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.last().phase).toEqual({ kind: "error", message: NOT_INSTALLED, code: "not-installed", busy: false });
    expect(r.status, "an engine's state is not tmux's").not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.open, "a state is not waited out: asked once").toHaveBeenCalledTimes(1);

    ctl.retry();
    expect(r.last().phase, "Check again keeps the sentence up").toEqual({ kind: "error", message: NOT_INSTALLED, code: "not-installed", busy: true });
    ctl.retry();
    await flush();
    expect(r.open, "a second press while it checks is refused").toHaveBeenCalledTimes(2);
    expect(r.last().phase).toEqual({ kind: "error", message: NOT_INSTALLED, code: "not-installed", busy: false });

    // Installed since: the same press attaches.
    ctl.retry();
    await flush();
    expect(r.open).toHaveBeenCalledTimes(3);
    expect(r.sockets).toHaveLength(1);
  });

  it("keeps a card up when a check finds the engine starting, and attaches once it answers", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValueOnce(refusal(409, "failed", "The Command Panel's engine would not start.")).mockResolvedValueOnce(restarting());
    ctl.show({ kind: "session", ref: REF });
    await flush();
    ctl.retry();
    await flush();
    expect(r.last().phase, "a card, never reconnecting over an empty box").toEqual({ kind: "attaching", reconnect: false });
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAYS_MS[0]);
    expect(r.open).toHaveBeenCalledTimes(3);
    expect(r.sockets).toHaveLength(1);
  });

  it("says a launch's refusal as the engine's state, and never launches again by itself", async () => {
    const { r, ctl } = rig();
    r.launch.mockResolvedValueOnce(refusal(409, "not-verified", "The Command Panel's engine could not be verified, so it was not started."));
    ctl.show({ kind: "launch", agent: "claude", cwd: "/w", key: "n7" });
    await flush();
    expect(r.last().phase).toMatchObject({ kind: "error", code: "not-verified", busy: false });
    expect(r.status, "a 409 of the engine's own is not tmux missing").not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.launch).toHaveBeenCalledTimes(1);
  });

  /** The deck's 409 answer to a launch, read by the page's own terminal-api, as the stage reads it. */
  const answered = (r: Rig, body: Record<string, unknown>) =>
    r.launch.mockImplementationOnce(req => launchTerminal(req as Parameters<typeof launchTerminal>[0], {
      fetchFn: async () => ({ ok: false, status: 409, json: async () => body }) as unknown as Response,
    }));

  it("says the engine's own refusal of a launch in its words, never the tmux card, even where there is no tmux", async () => {
    for (const [code, said] of Object.entries(ENGINE_SAID)) {
      const { r, ctl } = rig();
      answered(r, { ok: false, error: said, code });
      // A deck with no tmux at all (Windows), had it been asked.
      r.status.mockResolvedValue({ ok: true, platform: "win32", tmux: { ok: false, reason: "unsupported" } });
      ctl.show({ kind: "launch", agent: "claude", cwd: "C:\\lab\\home\\projects\\demo", key: "n9" });
      await flush();
      await flush();
      // A Claude session refused for want of Claude Code is marked so, and its
      // card offers to install it (ClaudeInstall.tsx); the sentence is kept.
      // `full` also says so (CCD-42): the stage lists what takes the places.
      expect(r.last().phase, `${code}: the engine's sentence, with Try again and Not now`)
        .toEqual(code === "agent-missing" ? { kind: "error", message: said, missing: "claude" }
          : code === "full" ? { kind: "error", message: said, full: true } : { kind: "error", message: said });
      expect(r.status, `${code}: the engine's 409 is not tmux missing`).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
      expect(r.launch, `${code}: never launched again by itself`).toHaveBeenCalledTimes(1);

      // Try again is the reader's press: the same launch, by its key, once.
      ctl.retry();
      await flush();
      expect(r.launch, code).toHaveBeenCalledTimes(2);
      expect(r.launch.mock.calls[1][0], code).toMatchObject({ agent: "claude", key: "n9" });
      ctl.dispose();
    }
  });

  it("CCD-42: a launch refused `full` keeps that on its phase, and Try again asks the launch once more by its key", async () => {
    const { r, ctl } = rig();
    answered(r, { ok: false, error: ENGINE_SAID.full, code: "full" });
    ctl.show({ kind: "launch", agent: "claude", cwd: "/w", key: "n11" });
    await flush();
    await flush();
    expect(r.last().phase).toEqual({ kind: "error", message: ENGINE_SAID.full, full: true });
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.launch, "never again by itself, no timer retry").toHaveBeenCalledTimes(1);
    // The stage ends a session and presses what Try again presses: once.
    // Refused `full` again: the same phase, so the stage lists afresh.
    answered(r, { ok: false, error: ENGINE_SAID.full, code: "full" });
    ctl.retry();
    await flush();
    await flush();
    expect(r.launch).toHaveBeenCalledTimes(2);
    expect(r.launch.mock.calls[1][0]).toMatchObject({ agent: "claude", key: "n11" });
    expect(r.last().phase).toEqual({ kind: "error", message: ENGINE_SAID.full, full: true });
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.launch, "nothing asks a third time by itself").toHaveBeenCalledTimes(2);
  });

  it("CCD-42: every other engine refusal keeps its phase exactly as before (no `full`)", async () => {
    for (const code of ["exists", "stopping", "host-generations"] as const) {
      const { r, ctl } = rig();
      answered(r, { ok: false, error: ENGINE_SAID[code], code });
      ctl.show({ kind: "launch", agent: "claude", cwd: "/w", key: `o-${code}` });
      await flush();
      await flush();
      expect(r.last().phase, code).toEqual({ kind: "error", message: ENGINE_SAID[code] });
      ctl.dispose();
    }
  });

  it("on Linux, keeps the code of a launch refused for want of Claude, so the card can offer to install it", async () => {
    const said = "Claude Code is not installed on this machine.";
    const { r, ctl } = rig();
    answered(r, { ok: false, error: said, code: "agent-missing" });
    ctl.show({ kind: "launch", agent: "claude", cwd: "/w", key: "n10" });
    await flush();
    await flush();
    expect(r.last().phase).toEqual({ kind: "error", message: said, missing: "claude" });
    expect(r.status, "not tmux's").not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.launch, "never launched again by itself").toHaveBeenCalledTimes(1);

    // Installed: the card asks once (its onInstalled is the stage's retry),
    // and that is the same launch, by its key, once.
    ctl.retry();
    await flush();
    expect(r.launch).toHaveBeenCalledTimes(2);
    expect(r.launch.mock.calls[1][0]).toMatchObject({ agent: "claude", key: "n10" });
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.launch, "and no more").toHaveBeenCalledTimes(2);
  });

  it("marks a Codex launch refused for want of Codex, so the card can offer to install it, and asks for that launch again once", async () => {
    const said = "Codex is not installed on this machine.";
    const { r, ctl } = rig();
    answered(r, { ok: false, error: said, code: "agent-missing" });
    ctl.show({ kind: "launch", agent: "codex", cwd: "/w", key: "n11" });
    await flush();
    await flush();
    // CHANGED ON PURPOSE (Install Codex): a Codex launch kept only the
    // engine's sentence, with Try again and Not now, and no way to install
    // Codex from the card. It is marked as Claude's is, and the card offers
    // Install Codex; the sentence is kept.
    expect(r.last().phase).toEqual({ kind: "error", message: said, missing: "codex" });
    expect(r.status, "not tmux's").not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.launch, "never launched again by itself").toHaveBeenCalledTimes(1);

    // Installed: the card asks once (its onInstalled is the stage's retry),
    // and that is the same launch, by its key, once.
    ctl.retry();
    await flush();
    expect(r.launch).toHaveBeenCalledTimes(2);
    expect(r.launch.mock.calls[1][0]).toMatchObject({ agent: "codex", key: "n11" });
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.launch, "and no more").toHaveBeenCalledTimes(2);
  });

  it("marks a Claude or a Codex session's open refused for want of its CLI, and opens it again once asked", async () => {
    for (const provider of ["claude", "codex"] as const) {
      const { r, ctl } = rig();
      r.open.mockResolvedValueOnce(refusal(409, "agent-missing", "not installed"));
      ctl.show({ kind: "session", ref: { ...REF, provider } });
      await flush();
      // CHANGED ON PURPOSE (Install Codex): a Codex session's open was left
      // unmarked, its card with no install. Both are marked by their CLI.
      expect(r.last().phase, provider).toEqual({ kind: "error", message: "not installed", missing: provider });
      expect(r.open, provider).toHaveBeenCalledTimes(1);
      // Installed: the card's retry opens the same session again, once.
      ctl.retry();
      await flush();
      expect(r.open, provider).toHaveBeenCalledTimes(2);
      expect(r.open.mock.calls[1][0], provider).toMatchObject({ provider });
      ctl.dispose();
    }
  });

  it("offers a launch the engine refused for a moment again, by its key, only when pressed", async () => {
    const { r, ctl } = rig();
    r.launch.mockResolvedValueOnce(restarting());
    ctl.show({ kind: "launch", agent: "codex", cwd: "/w", key: "n8" });
    await flush();
    expect(r.last().phase, "a moment is not a state of the machine").toEqual({ kind: "error", message: "The Command Panel's engine is restarting." });
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.launch, "not asked again by itself: nothing starts that was not pressed for").toHaveBeenCalledTimes(1);
    ctl.retry();
    await flush();
    expect(r.launch).toHaveBeenCalledTimes(2);
    expect(r.launch.mock.calls[1][0].key, "the same launch, which the deck keeps to one agent").toBe("n8");
    expect(r.launched).toHaveLength(1);
  });

  it("waits out a moment's refusal on a first open, its card kept up, and attaches once the engine is back", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValueOnce(restarting());
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.last().phase, "the card, not an empty box").toEqual({ kind: "attaching", reconnect: false });
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAYS_MS[0]);
    expect(r.open).toHaveBeenCalledTimes(2);
    expect(r.sockets).toHaveLength(1);
    expect(r.last().phase).toEqual({ kind: "attaching", reconnect: false });
  });

  it("reconnects while the engine restarts under a live pane, and gives up naming the engine, not the deck", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    r.open.mockResolvedValue(restarting());
    // The deck closes a relayed socket 1011 when its engine goes.
    s.drop(1011);
    expect(r.last().phase, "the frozen frame stays up").toEqual({ kind: "attaching", reconnect: true });
    for (let i = 0; i < 40 && r.last().phase.kind === "attaching"; i++) {
      r.clock.now += 5000;
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(r.open.mock.calls.length).toBeGreaterThan(3);
    expect(r.last().phase).toEqual({ kind: "error", message: "The Command Panel's engine did not come back. The session is still running in tmux; try again in a moment." });
  });

  it("on Windows, gives up naming the session host, never the deck's tmux", async () => {
    const { r, ctl } = rig({ windows: true });
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    r.open.mockResolvedValue(restarting());
    s.drop(1011);
    for (let i = 0; i < 40 && r.last().phase.kind === "attaching"; i++) {
      r.clock.now += 5000;
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(r.last().phase).toEqual({ kind: "error", message: ENGINE_NO_RETURN_WINDOWS });
    expect(ENGINE_NO_RETURN_WINDOWS).toBe("The Command Panel's engine did not come back. The session is still running in the session host; try again in a moment.");
    expect(ENGINE_NO_RETURN).toBe("The Command Panel's engine did not come back. The session is still running in tmux; try again in a moment.");
  });

  it("answers a state of the machine met while reconnecting at once", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    r.open.mockResolvedValueOnce(refusal(409, "failed", "The Command Panel's engine would not start."));
    s.drop(1011);
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAYS_MS[0]);
    expect(r.last().phase).toEqual({ kind: "error", message: "The Command Panel's engine would not start.", code: "failed", busy: false });
  });
});

describe("while the deck sets up its own tmux", () => {
  const INSTALLING = { ok: true, platform: "linux", tmux: { ok: false, reason: "installing" } } as TerminalStatus;
  const READY = { ok: true, platform: "linux", tmux: { ok: true } } as TerminalStatus;
  const refused = () => failure(409, "The terminal runs on tmux, which is not installed on this machine.");

  it("says so, asks again until it lands, then starts the session it was asked for", async () => {
    const { r, ctl } = rig();
    r.launch.mockResolvedValueOnce(refused());
    r.status.mockResolvedValueOnce(INSTALLING).mockResolvedValueOnce(INSTALLING).mockResolvedValueOnce(READY);
    ctl.show({ kind: "launch", agent: "claude", cwd: "/w", key: "n3" });
    await flush();
    expect(r.last().phase).toEqual({ kind: "tmux-installing" });
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    expect(r.last().phase, "still setting up").toEqual({ kind: "tmux-installing" });
    expect(r.launch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    await flush();
    expect(r.status).toHaveBeenCalledTimes(3);
    expect(r.launch, "asked once more, now that tmux is there").toHaveBeenCalledTimes(2);
    expect(r.launch.mock.calls[1][0]).toEqual({ agent: "claude", cwd: "/w", key: "n3", size: { cols: 80, rows: 24 } });
    expect(r.sockets).toHaveLength(1);
  });

  it("carries how far the download has got to the card, drawing only what changed", async () => {
    const at = (progress: unknown) => ({ ok: true, platform: "linux", tmux: { ok: false, reason: "installing", progress } }) as TerminalStatus;
    const half = { stage: "downloading", received: 550_000, total: 1_100_000 };
    const { r, ctl } = rig();
    r.launch.mockResolvedValueOnce(refused());
    r.status.mockResolvedValueOnce(INSTALLING).mockResolvedValueOnce(at(half)).mockResolvedValueOnce(at(half))
      .mockResolvedValueOnce(failure(null)).mockResolvedValueOnce(at({ stage: "checking" })).mockResolvedValueOnce(READY);
    ctl.show({ kind: "launch", agent: "codex", cwd: "/w", key: "n7" });
    await flush();
    expect(r.last().phase, "the deck has not said yet").toEqual({ kind: "tmux-installing" });
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    expect(r.last().phase).toEqual({ kind: "tmux-installing", progress: half });
    const drawn = r.snaps.length;
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    expect(r.snaps.length, "the same answer draws nothing").toBe(drawn);
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    expect(r.last().phase, "a deck that blinks leaves the bar where it was").toEqual({ kind: "tmux-installing", progress: half });
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    expect(r.last().phase).toEqual({ kind: "tmux-installing", progress: { stage: "checking" } });
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    await flush();
    expect(r.launch).toHaveBeenCalledTimes(2);
  });

  it("reopens a board session the same way", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValueOnce({ ok: false, target: { kind: "unsupported", label: "The terminal runs on tmux…", reason: "missing" } });
    r.status.mockResolvedValueOnce(INSTALLING).mockResolvedValueOnce(READY);
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(r.last().phase).toEqual({ kind: "tmux-installing" });
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    await flush();
    expect(r.open).toHaveBeenCalledTimes(2);
    expect(r.sockets).toHaveLength(1);
  });

  it("falls back to the install line, saying why, when the download fails", async () => {
    const { r, ctl } = rig();
    r.launch.mockResolvedValueOnce(refused());
    r.status.mockResolvedValueOnce(INSTALLING).mockResolvedValueOnce({
      ok: true, platform: "linux", tmux: { ok: false, reason: "missing", install: "sudo apt install tmux", download: "download_failed" },
    });
    ctl.show({ kind: "launch", agent: "claude", cwd: "/w", key: "n4" });
    await flush();
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    expect(r.last().phase).toEqual({
      kind: "tmux-missing", reason: "missing", install: "sudo apt install tmux", download: "download_failed", busy: false,
    });
  });

  it("keeps waiting through a deck that blinks, and gives up in a sentence after a few minutes", async () => {
    const { r, ctl } = rig();
    r.launch.mockResolvedValueOnce(refused());
    r.status.mockResolvedValueOnce(INSTALLING).mockResolvedValueOnce(failure(null)).mockResolvedValue(INSTALLING);
    ctl.show({ kind: "launch", agent: "claude", cwd: "/w", key: "n5" });
    await flush();
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    expect(r.last().phase, "no answer is not a verdict").toEqual({ kind: "tmux-installing" });
    r.clock.now += TMUX_SETUP_GIVE_UP_MS + 1;
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    expect(r.last().phase).toEqual({ kind: "error", message: "The deck is still setting up tmux. Try again in a minute." });
    const asked = r.status.mock.calls.length;
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS * 4);
    expect(r.status.mock.calls.length, "and stops asking").toBe(asked);
  });

  it("stops asking once the stage shows something else", async () => {
    const { r, ctl } = rig();
    r.launch.mockResolvedValueOnce(refused());
    r.status.mockResolvedValue(INSTALLING);
    ctl.show({ kind: "launch", agent: "claude", cwd: "/w", key: "n6" });
    await flush();
    ctl.show({ kind: "empty" });
    const asked = r.status.mock.calls.length;
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS * 3);
    expect(r.status.mock.calls.length).toBe(asked);
    expect(r.last().phase).toEqual({ kind: "empty" });
  });
});

// THE EMPTY BOARD'S NEW SESSION ON A MACHINE WITH NO TMUX IT CAN USE (V4
// onboarding). The button stays, and asks nothing first: its form's Start is a
// launch like any other (use-stage.test.ts, "stays on the launch a Start
// made"). The engine refuses that launch for want of tmux, 409
// `tmux-unavailable`, which the page keeps no code for (terminal-api.test.ts),
// so the stage asks the status — the route that, where the engine calls the
// machine fixable, fetches ccdeck's own tmux for a missing one or one older
// than 3.2 alike (terminal-routes.mjs withOwnTmux, pro-engine-routes.test.ts)
// — shows the fetch with its progress, and starts the session once tmux is
// there. Each case starts from the deck's real 409, read by terminal-api.
describe("New session from the empty board, on a machine with no tmux it can use", () => {
  const LAUNCH: StageSubject = { kind: "launch", agent: "claude", cwd: "/home/u/code/paycore", key: "hero-1" };
  /** The deck's 409 for a launch, read by the page's own terminal-api. */
  const refusedWith = (r: Rig, body: Record<string, unknown>) =>
    r.launch.mockImplementationOnce(req => launchTerminal(req as Parameters<typeof launchTerminal>[0], {
      fetchFn: async () => ({ ok: false, status: 409, json: async () => body }) as unknown as Response,
    }));
  const noTmux = (r: Rig) => refusedWith(r, { ok: false, error: "tmux is not available on this machine.", code: "tmux-unavailable" });
  const status = (tmux: TerminalStatus["tmux"], platform = "linux") => ({ ok: true, platform, tmux }) as TerminalStatus;

  it("with a tmux it can use, starts the session at once and asks nothing about tmux", async () => {
    const { r, ctl } = rig();
    ctl.show(LAUNCH);
    expect(r.last().phase).toEqual({ kind: "starting", agent: "claude", cwd: "/home/u/code/paycore" });
    await flush();
    expect(r.launch).toHaveBeenCalledTimes(1);
    expect(r.status, "no question before the launch: the press waits on nothing").not.toHaveBeenCalled();
    expect(r.launched).toHaveLength(1);
    expect(r.sockets).toHaveLength(1);
  });

  it("with none, or one too old, that the deck can fetch: shows the fetch and how far it has got, then starts the session it was asked for, once", async () => {
    const half = { stage: "downloading", received: 550_000, total: 1_100_000 } as const;
    const { r, ctl } = rig();
    noTmux(r);
    r.status.mockResolvedValueOnce(status({ ok: false, reason: "installing" }))
      .mockResolvedValueOnce(status({ ok: false, reason: "installing", progress: half }))
      .mockResolvedValueOnce(status({ ok: true, version: "3.8" }));
    ctl.show(LAUNCH);
    await flush();
    await flush();
    expect(r.last().phase, "the deck's own tmux on its way, before it has said how far").toEqual({ kind: "tmux-installing" });
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    expect(r.last().phase).toEqual({ kind: "tmux-installing", progress: half });
    expect(r.launch, "nothing started while it is on its way").toHaveBeenCalledTimes(1);
    expect(r.launched).toEqual([]);
    await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS);
    await flush();
    expect(r.status).toHaveBeenCalledTimes(3);
    expect(r.launch).toHaveBeenCalledTimes(2);
    expect(r.launch.mock.calls[1][0], "the same launch, by its key: one agent").toMatchObject({ agent: "claude", cwd: "/home/u/code/paycore", key: "hero-1" });
    const kinds = r.snaps.map(s => s.phase.kind);
    expect(kinds.slice(kinds.lastIndexOf("tmux-installing")), "starting again once tmux is there").toContain("starting");
    expect(r.launched, "one session started").toHaveLength(1);
    expect(r.sockets).toHaveLength(1);
  });

  it("where the fetch failed, or the deck cannot fetch one here, says the tmux message it always has, and starts nothing by itself", async () => {
    const cases: Array<[TerminalStatus[], unknown]> = [
      // Offline, or a build that was not the pinned one: the plain fact, why, and the install line.
      [[status({ ok: false, reason: "installing" }), status({ ok: false, reason: "missing", install: "brew install tmux", download: "download_failed" })],
        { kind: "tmux-missing", reason: "missing", install: "brew install tmux", download: "download_failed", busy: false }],
      // No fetch here (downloads switched off, no build for this machine): the engine's answer as it is.
      [[status({ ok: false, reason: "too-old", version: "3.1", install: "sudo apt install tmux" })],
        { kind: "tmux-missing", reason: "too-old", install: "sudo apt install tmux", busy: false }],
    ];
    for (const [answers, card] of cases) {
      const { r, ctl } = rig();
      noTmux(r);
      for (const answer of answers) r.status.mockResolvedValueOnce(answer);
      ctl.show(LAUNCH);
      await flush();
      await flush();
      await vi.advanceTimersByTimeAsync(TMUX_SETUP_POLL_MS * (answers.length - 1));
      expect(r.last().phase).toEqual(card);
      await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
      expect(r.status, "asked no more once it is a fact").toHaveBeenCalledTimes(answers.length);
      expect(r.launch, "the launch is not asked again by itself").toHaveBeenCalledTimes(1);
      expect(r.launched).toEqual([]);
      ctl.dispose();
    }
  });

  it("on Windows, which needs no tmux, is as it was: a launch goes through, a refusal is said as it is, and tmux is never asked about", async () => {
    const started = rig({ windows: true });
    started.ctl.show({ kind: "launch", agent: "claude", cwd: "C:\\lab\\paycore", key: "hero-2" });
    await flush();
    expect(started.r.launched).toHaveLength(1);
    expect(started.r.status).not.toHaveBeenCalled();

    const { r, ctl } = rig({ windows: true });
    refusedWith(r, { ok: false, error: "The session host could not start the session." });
    ctl.show({ kind: "launch", agent: "claude", cwd: "C:\\lab\\paycore", key: "hero-3" });
    await flush();
    await flush();
    expect(r.last().phase).toEqual({ kind: "error", message: "The session host could not start the session." });
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.status, "no tmux to ask about").not.toHaveBeenCalled();
    expect(r.launch).toHaveBeenCalledTimes(1);
  });
});

describe("the controller's own life", () => {
  it("closes the socket and the terminal on dispose, and ignores answers that come back after", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl);
    const count = r.snaps.length;
    ctl.dispose();
    expect(s.closedWith).toEqual([1000]);
    expect(r.terminal().disposed).toBe(true);
    s.binary(enc("late"));
    ctl.show({ kind: "session", ref: OTHER });
    await flush();
    expect(r.snaps.length, "nothing is drawn after dispose").toBe(count);
  });

  it("hands a theme to the terminal whenever the palette changes, even before it has loaded", async () => {
    const { r, ctl } = rig({ lazyMount: true });
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    ctl.setTheme({ background: "#ffffff" });
    r.resolveMount();
    await flush();
    expect(r.terminal().theme).toEqual({ background: "#ffffff" });
  });
});

// ---------------------------------------------------------------------------

describe("the hook", () => {
  function hookRig() {
    const { r } = rig();
    const seen: Array<ReturnType<typeof useTerminalSession>> = [];
    const Probe = (o: UseTerminalSessionOptions) => { seen.push(useTerminalSession(o)); return null; };
    const props = (subject: StageSubject): UseTerminalSessionOptions =>
      ({ subject, cols: 120, rows: 40, theme: THEME, fontFamily: "monospace", deps: r.deps });
    return { r, seen, Probe, props };
  }

  it("exposes synchronous prompt sending and blocks the render-to-effect target gap and unmount", async () => {
    const { r, seen, Probe, props } = hookRig();
    let duringCommit: (() => void) | undefined;
    const m = mountComponent(Probe, props({ kind: "session", ref: REF }), {
      commit: () => {
        seen.at(-1)!.hostRef.current = HOST as HTMLDivElement;
        duringCommit?.();
      },
    });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("seed"));
    r.terminal().parse();
    s.sent.length = 0;
    const send = seen.at(-1)!.sendPrompt;
    expect(send("Bună\n世界", REF_SUBJECT)).toBe("sent");
    expect(s.sent).toEqual([JSON.stringify({ t: "paste", text: "Bună\n世界" }), enc("\r")]);
    s.sent.length = 0;
    duringCommit = () => { expect(send("wrong target", REF_SUBJECT)).toBe("unavailable"); };
    m.rerender(props({ kind: "session", ref: OTHER }));
    duringCommit = undefined;
    await flush();
    expect(seen.at(-1)!.sendPrompt).toBe(send);
    expect(s.sent).toEqual([]);
    const next = r.sockets[1];
    next.open();
    next.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    next.text({ t: "reset", cols: 120, rows: 40 });
    next.binary(enc("new target"));
    r.terminal().parse();
    expect(next.sentBytes()).toEqual([]);
    expect(next.sentText().filter(frame => frame.t === "paste")).toEqual([]);
    expect(send("stale draft", REF_SUBJECT)).toBe("unavailable");
    expect(next.sentBytes()).toEqual([]);
    expect(next.sentText().filter(frame => frame.t === "paste")).toEqual([]);
    expect(send("new prompt", OTHER_SUBJECT)).toBe("sent");
    m.unmount();
    expect(send("after unmount", OTHER_SUBJECT)).toBe("unavailable");
  });

  it("opens the subject it is given, switches when it changes, and leaves when the stage unmounts", async () => {
    const { r, seen, Probe, props } = hookRig();
    const m = mountComponent(Probe, props({ kind: "session", ref: REF }));
    await flush();
    // CHANGED ON PURPOSE: open sends size and colours like adopt (managed Codex attach)
    expect(r.open).toHaveBeenCalledWith(REF, {}, { cols: 120, rows: 40 }, undefined);
    expect(seen.at(-1)!.phase).toEqual({ kind: "attaching", reconnect: false });
    r.sockets[0].open();
    m.rerender(props({ kind: "session", ref: OTHER }));
    await flush();
    expect(r.sockets[0].closedWith).toEqual([1000]);
    // CHANGED ON PURPOSE: open sends size and colours like adopt (managed Codex attach)
    expect(r.open).toHaveBeenLastCalledWith(OTHER, {}, { cols: 120, rows: 40 }, undefined);
    m.unmount();
    expect(r.sockets[1].closedWith, "the stage's socket goes with it; the tmux session does not").toEqual([1000]);
  });

  it("a hidden page reaches the terminal as away, not as out of sight, and the return waits for the pane's turn", async () => {
    const { r, seen, Probe, props } = hookRig();
    const g = globalThis as { document?: unknown };
    const had = "document" in g;
    const before = g.document;
    const heard = new Set<() => void>();
    const page = {
      visibilityState: "visible",
      addEventListener: (_: string, fn: () => void) => { heard.add(fn); },
      removeEventListener: (_: string, fn: () => void) => { heard.delete(fn); },
    };
    g.document = page;
    try {
      const m = mountComponent(Probe, props({ kind: "session", ref: REF }), {
        commit: () => { seen.at(-1)!.hostRef.current = HOST as HTMLDivElement; },
      });
      await flush();
      const t = r.terminal();
      expect(t.aways, "a shown page says nothing").toEqual([]);
      page.visibilityState = "hidden";
      heard.forEach(fn => fn());
      expect(t.aways).toEqual([true]);
      expect(t.seen, "the pane is not told it is out of sight").toEqual([]);
      page.visibilityState = "visible";
      heard.forEach(fn => fn());
      expect(t.aways, "not in the instant the page came back").toEqual([true]);
      await vi.advanceTimersByTimeAsync(17);
      expect(t.aways).toEqual([true, false]);
      m.unmount();
      expect(heard.size, "the listener goes with the pane").toBe(0);
    } finally {
      if (had) g.document = before; else delete g.document;
    }
  });

  it("does not switch for a re-render that hands the same session again", async () => {
    const { r, Probe, props } = hookRig();
    const m = mountComponent(Probe, props({ kind: "session", ref: REF }));
    await flush();
    m.rerender(props({ kind: "session", ref: { ...REF } }));
    await flush();
    expect(r.open).toHaveBeenCalledTimes(1);
    m.unmount();
  });
});

// ---------------------------------------------------------------------------

describe("the cursor of a pane nobody has focused yet", () => {
  it("is drawn from the first frame: xterm's hold-until-focus flag is lifted", () => {
    const term = { _core: { coreService: { isCursorInitialized: false } } };
    showCursorFromTheStart(term);
    expect(term._core.coreService.isCursorInitialized).toBe(true);
  });

  it("leaves a terminal without that flag as it is, rather than inventing one", () => {
    const term = { _core: { coreService: {} as Record<string, unknown> } };
    showCursorFromTheStart(term);
    expect(term._core.coreService).toEqual({});
    expect(() => showCursorFromTheStart(null)).not.toThrow();
    expect(() => showCursorFromTheStart({})).not.toThrow();
  });

  it("blinks as a native terminal's does, except for a reader who asked the OS for less motion", () => {
    // mountXterm's options (source-pinned: they need a real xterm).
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../use-terminal-session.ts"), "utf8");
    const mount = src.slice(src.indexOf("export const mountXterm"), src.indexOf("// The controller."));
    expect(mount).toMatch(/\n\s*cursorBlink: !prefersReducedMotion\(\),/);
    expect(mount.match(/\bcursorBlink:/g), "set once, in the one Terminal the stage makes").toHaveLength(1);
    expect(src).toMatch(/import \{ prefersReducedMotion \} from "\.\/viewport-motion";/);
  });

  it("still finds the flag where the installed xterm keeps it, so an upgrade that moves it fails here and not silently", () => {
    const xterm = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "node_modules", "@xterm", "xterm", "src");
    const pub = readFileSync(resolve(xterm, "browser/public/Terminal.ts"), "utf8");
    expect(pub).toMatch(/private _core: ITerminal/);
    const core = readFileSync(resolve(xterm, "common/services/CoreService.ts"), "utf8");
    expect(core).toMatch(/public isCursorInitialized: boolean = false/);
  });
});

describe("a key let go outside the pane", () => {
  it("is forgotten, so the text an emoji panel or dictation sends next is not dropped", () => {
    const term = { _core: { _keyDownSeen: true, _keyPressHandled: true, other: 1 } };
    forgetKeyInFlight(term);
    expect(term._core).toEqual({ _keyDownSeen: false, _keyPressHandled: false, other: 1 });
  });

  it("leaves a terminal without those flags as it is, rather than inventing them", () => {
    const term = { _core: {} as Record<string, unknown> };
    forgetKeyInFlight(term);
    expect(term._core).toEqual({});
    expect(() => forgetKeyInFlight(null)).not.toThrow();
    expect(() => forgetKeyInFlight({})).not.toThrow();
  });

  it("is forgotten each time the pane loses the keys, before the stage hears of it", () => {
    // mountXterm's blur (source-pinned: it needs a real xterm).
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../use-terminal-session.ts"), "utf8");
    const mount = src.slice(src.indexOf("export const mountXterm"), src.indexOf("// The controller."));
    expect(mount).toMatch(/const onBlur = \(\) => \{\s*forgetKeyInFlight\(term\);\s*events\.onFocusChange\(false\);\s*\};/);
    expect(mount).toMatch(/textarea\?\.addEventListener\("blur", onBlur\);/);
    expect(mount).toMatch(/textarea\?\.removeEventListener\("blur", onBlur\);/);
  });

  it("still finds xterm keeping that mark until a keyup of its own, so an upgrade that changes it fails here", () => {
    const xterm = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "node_modules", "@xterm", "xterm");
    const core = readFileSync(resolve(xterm, "src/browser/CoreBrowserTerminal.ts"), "utf8");
    expect(core).toMatch(/private _keyDownSeen: boolean = false;/);
    expect(core).toMatch(/private _keyPressHandled: boolean = false;/);
    // Text with no key is dropped while either is set …
    expect(core).toMatch(/if \(ev\.data && ev\.inputType === 'insertText' && \(!ev\.composed \|\| !this\._keyDownSeen\)[^\n]*\{\s*if \(this\._keyPressHandled\) \{\s*return false;/);
    // … and only a keyup in its textarea clears the first: its blur does not.
    expect(core.match(/this\._keyDownSeen = false;/g)).toHaveLength(1);
    const keyUp = core.slice(core.indexOf("protected _keyUp(ev: KeyboardEvent): void {"));
    expect(keyUp).toMatch(/^protected _keyUp\(ev: KeyboardEvent\): void \{\s*this\._keyDownSeen = false;/);
    const blur = core.slice(core.indexOf("private _handleTextAreaBlur(): void {"), core.indexOf("private _syncTextArea(): void {"));
    expect(blur).not.toMatch(/_keyDownSeen|_keyPressHandled/);
    // The bundle the deck loads keeps the names the fix sets.
    const bundle = readFileSync(resolve(xterm, "lib/xterm.mjs"), "utf8");
    expect(bundle).toMatch(/\._keyDownSeen=/);
    expect(bundle).toMatch(/\._keyPressHandled=/);
  });
});

describe("the pane's own text size (terminal-text-size.ts)", () => {
  // The chord follows the platform (⌘ on a Mac, Ctrl elsewhere), and Node
  // reports the runner's own: pinned here, so a macOS runner reads these
  // Ctrl cases as Linux does. The Mac case below pins a Mac.
  beforeEach(() => { vi.stubGlobal("navigator", { platform: "Linux x86_64" }); forgetTerminalTextStep(); setTerminalTextStep(100); setTerminalTextStepFor(REF_SUBJECT, 100); });
  afterEach(() => { setTerminalTextStep(100); setTerminalTextStepFor(REF_SUBJECT, 100); forgetTerminalTextStep(); vi.unstubAllGlobals(); });

  it("a chord sizes only the terminal it is typed in, not the shared size", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await attach(r, ctl);
    r.events().onKey(key({ key: "=", ctrlKey: true }));
    expect(terminalTextStepFor(REF_SUBJECT)).toBe(110);
    expect(terminalTextStep()).toBe(100);
    expect(terminalTextStepFor(OTHER_SUBJECT)).toBe(100);
  });

  it("Ctrl+= and Ctrl+- zoom the pane's text on the keydown, kept from xterm and from the browser", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await attach(r, ctl);
    const s = r.sockets[r.sockets.length - 1];
    const sent = s.sentBytes().length;
    expect(r.events().onKey(key({ key: "=", ctrlKey: true }))).toBe(false);
    expect(terminalTextStepFor(REF_SUBJECT)).toBe(110);
    expect(r.events().onKey(key({ type: "keyup", key: "=", ctrlKey: true })), "kept on the keyup too").toBe(false);
    expect(terminalTextStepFor(REF_SUBJECT), "and stepped once, on the keydown").toBe(110);
    expect(r.events().onKey(key({ key: "-", ctrlKey: true }))).toBe(false);
    expect(r.events().onKey(key({ key: "-", ctrlKey: true }))).toBe(false);
    expect(terminalTextStepFor(REF_SUBJECT)).toBe(90);
    expect(r.events().onKey(key({ key: "0", ctrlKey: true }))).toBe(false);
    expect(terminalTextStepFor(REF_SUBJECT)).toBe(100);
    expect(s.sentBytes().length, "nothing of it reached the session").toBe(sent);
    expect(r.events().onKey(key({ key: "_", ctrlKey: true, shiftKey: true })), "Ctrl+_ is the session's undo").toBe(true);
  });

  it("on a Mac only ⌘ zooms; Ctrl+= stays the session's", async () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await attach(r, ctl);
    expect(r.events().onKey(key({ key: "=", ctrlKey: true })), "Ctrl+= goes on to xterm").toBe(true);
    expect(terminalTextStepFor(REF_SUBJECT)).toBe(100);
    expect(r.events().onKey(key({ key: "=", metaKey: true }))).toBe(false);
    expect(terminalTextStepFor(REF_SUBJECT)).toBe(110);
    expect(r.events().onKey(key({ key: "0", metaKey: true }))).toBe(false);
    expect(terminalTextStepFor(REF_SUBJECT)).toBe(100);
  });

  it("a new size goes to the terminal and the cell is measured again, so the stage refits its columns", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace", fontSize: 13.3 });
    await attach(r, ctl);
    expect(r.cells).toEqual([{ w: 8, h: 18 }]);
    ctl.setFontSize(26.6);
    expect(r.terminal().fontSizes).toEqual([26.6]);
    expect(r.cells[r.cells.length - 1]).toEqual({ w: 16, h: 36 });
    expect(r.last().cell).toEqual({ w: 16, h: 36 });
    ctl.setFontSize(13.3);
    expect(r.cells[r.cells.length - 1]).toEqual({ w: 8, h: 18 });
  });

  it("a size set before xterm has loaded is the one it opens at", async () => {
    const { r, ctl } = rig({ lazyMount: true });
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace", fontSize: 13.3 });
    ctl.setFontSize(19.95);
    r.resolveMount();
    await flush();
    expect(r.terminal().fontSizes).toEqual([19.95]);
    expect(r.cells[r.cells.length - 1].w).toBeCloseTo(12, 5);
  });

  it("whether the pane can be seen goes to the terminal, and one told before xterm loaded hears it as it opens", async () => {
    const { r, ctl } = rig({ lazyMount: true });
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    ctl.setVisible(false);
    r.resolveMount();
    await flush();
    expect(r.terminal().seen).toEqual([false]);
    ctl.setVisible(true);
    expect(r.terminal().seen).toEqual([false, true]);
  });

  it("a disposed session sizes nothing", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await attach(r, ctl);
    ctl.dispose();
    ctl.setFontSize(20);
    expect(r.terminal().fontSizes).toEqual([]);
  });
});

describe("an opencode or Copilot session on the stage", () => {
  // Each runs in a terminal of its own the deck did not start and cannot
  // reach, and the engine knows no such provider: asked as Claude's, a Copilot
  // UUID could reopen Claude Code on another CLI's conversation.
  const OC: SessionRef = { sessionId: "ses_4b2f9c1a7e3dXk2mQp8R", provider: "opencode", cwd: "/home/u/billing" };
  const CP: SessionRef = { sessionId: "9a8b7c6d-1111-4222-8333-444455556666", provider: "copilot", cwd: "/home/u/docs" };

  it("asks the engine nothing and shows the card at once, with nothing to reopen", async () => {
    for (const [ref, name] of [[OC, "OpenCode"], [CP, "GitHub Copilot"]] as const) {
      const { r, ctl } = rig();
      ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
      ctl.show({ kind: "session", ref });
      await flush();
      expect(r.open, name).not.toHaveBeenCalled();
      expect(r.sockets).toHaveLength(0);
      expect(r.snaps.some(s => s.phase.kind === "attaching"), "no attaching before the card").toBe(false);
      expect(r.last().phase).toEqual({
        kind: "not-attachable",
        target: { kind: "unsupported", label: en[EVENTS_ONLY_MSG].replace("{agent}", name), adoptable: false },
        stillRunning: false,
        busy: false,
      });
      expect(eventsOnlyPhase(ref.provider)).toEqual(r.last().phase);
      ctl.dispose();
    }
  });

  it("neither Reopen here nor Check again reaches the engine", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    ctl.show({ kind: "session", ref: CP });
    await flush();
    ctl.adopt();
    ctl.retry();
    await flush();
    expect(r.adopt).not.toHaveBeenCalled();
    expect(r.open).not.toHaveBeenCalled();
    expect(r.launch).not.toHaveBeenCalled();
    expect(r.last().phase.kind).toBe("not-attachable");
    ctl.dispose();
  });

  it("a Claude session shown after it attaches as before", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    ctl.show({ kind: "session", ref: OC });
    await flush();
    await attach(r, ctl, REF);
    expect(r.open).toHaveBeenCalledTimes(1);
    expect(r.open.mock.calls[0][0]).toEqual(REF);
    expect(r.last().phase.kind).toBe("live");
    ctl.dispose();
  });
});

// A folder that is gone: a git worktree removed, a project moved or renamed.
// A launch or a Reopen here there is never started anywhere else and never
// asked again by itself: the folder-gone phase names it, keeps the ended
// frame it came from, and Check again runs the press it stopped once the
// folder is back — once.
describe("a pane whose folder is gone", () => {
  const GONE = "/home/u/code/paycore-worktree";
  type Answer = { ok: true; cwd: string } | { ok: false; code: string };
  /** The rig's API with the deck's folder question, answering `answers` in
   *  turn (the last one again once they run out). */
  const asksFolder = (r: Rig, ...answers: Answer[]) => {
    const said = [...answers];
    const checkFolder = vi.fn(async (cwd: string) => (said.length > 1 ? said.shift()! : said[0]) ?? { ok: true, cwd });
    (r.deps.api as unknown as Record<string, unknown>).checkFolder = checkFolder;
    return checkFolder;
  };
  const MISSING: Answer = { ok: false, code: "missing" };
  const THERE: Answer = { ok: true, cwd: GONE };
  /** The deck's answer to a launch, read by the page's own terminal-api. */
  const answered = (r: Rig, status: number, body: Record<string, unknown>) =>
    r.launch.mockImplementationOnce(req => launchTerminal(req as Parameters<typeof launchTerminal>[0], {
      fetchFn: async () => ({ ok: false, status, json: async () => body }) as unknown as Response,
    }));
  async function endedPane(ref: SessionRef) {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl, ref);
    r.clock.now += 60_000;
    s.text({ t: "exit", reason: "ended", exitStatus: 1 });
    expect(r.last().phase).toEqual({ kind: "ended" });
    return { r, ctl };
  }

  it("names the folder a launch was refused for, asks nothing about tmux, and never launches again by itself", async () => {
    for (const code of ["folder-missing", "bad-cwd"]) {
      const { r, ctl } = rig();
      answered(r, code === "bad-cwd" ? 400 : 409, { ok: false, code, cwd: GONE });
      ctl.show({ kind: "launch", agent: "codex", cwd: GONE, key: "n1" });
      await flush();
      await flush();
      expect(r.last().phase, code).toEqual({ kind: "folder-gone", cwd: GONE, code: "folder-missing", agent: "codex" });
      expect(r.status, code).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
      expect(r.launch, `${code}: asked once`).toHaveBeenCalledTimes(1);
      ctl.dispose();
    }
  });

  it("says a folder this account may not open as such", async () => {
    const { r, ctl } = rig();
    answered(r, 409, { ok: false, code: "folder-denied", cwd: GONE });
    ctl.show({ kind: "launch", agent: "claude", cwd: GONE, key: "n2" });
    await flush();
    await flush();
    expect(r.last().phase).toEqual({ kind: "folder-gone", cwd: GONE, code: "folder-denied", agent: "claude" });
    ctl.dispose();
  });

  it("launches the same launch, by its key, once Check again finds the folder back", async () => {
    const { r, ctl } = rig();
    const check = asksFolder(r, MISSING, THERE);
    answered(r, 409, { ok: false, code: "folder-missing", cwd: GONE });
    ctl.show({ kind: "launch", agent: "claude", cwd: GONE, key: "n3" });
    await flush();
    await flush();
    ctl.retry();
    expect(r.last().phase, "busy while it asks").toMatchObject({ kind: "folder-gone", busy: true });
    ctl.retry();
    await flush();
    expect(check, "one question for two presses").toHaveBeenCalledTimes(1);
    expect(r.last().phase, "still gone: said so").toEqual({ kind: "folder-gone", cwd: GONE, code: "folder-missing", agent: "claude", busy: false, checked: true });
    expect(r.launch).toHaveBeenCalledTimes(1);
    ctl.retry();
    await flush();
    expect(check).toHaveBeenCalledTimes(2);
    expect(r.launch, "launched once more").toHaveBeenCalledTimes(2);
    expect(r.launch.mock.calls[1][0]).toMatchObject({ agent: "claude", cwd: GONE, key: "n3" });
    ctl.dispose();
  });

  it("asks about the folder before a Reopen here, and keeps the ended frame without reopening when it is gone", async () => {
    const { r, ctl } = await endedPane({ ...REF, cwd: GONE });
    const check = asksFolder(r, MISSING);
    ctl.adopt();
    expect(r.last().phase, "the frame stays, busy, while it asks").toEqual({ kind: "ended", busy: true });
    await flush();
    expect(check).toHaveBeenCalledWith(GONE);
    expect(r.last().phase).toEqual({ kind: "folder-gone", cwd: GONE, code: "folder-missing", agent: "claude", sessionId: REF.sessionId, frame: true });
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.adopt, "never resumed, here or anywhere else").not.toHaveBeenCalled();
    expect(r.launch).not.toHaveBeenCalled();
    expect(r.sockets, "no new connection").toHaveLength(1);
    ctl.dispose();
  });

  it("reopens the conversation here, once, when Check again finds the folder back", async () => {
    const { r, ctl } = await endedPane({ ...REF, cwd: GONE });
    const check = asksFolder(r, MISSING, { ok: false, code: "denied" }, THERE);
    ctl.adopt();
    await flush();
    ctl.retry();
    await flush();
    expect(r.last().phase, "now refused for its access").toMatchObject({ kind: "folder-gone", code: "folder-denied", checked: true, frame: true });
    expect(r.adopt).not.toHaveBeenCalled();
    ctl.retry();
    await flush();
    expect(check).toHaveBeenCalledTimes(3);
    expect(r.adopt, "the Reopen here it stopped, once").toHaveBeenCalledTimes(1);
    expect(r.adopt.mock.calls[0][0]).toEqual({ ...REF, cwd: GONE });
    expect(r.last().phase, "the frame, reopening").toEqual({ kind: "ended", busy: true });
    ctl.dispose();
  });

  it("goes ahead when the deck cannot say, and names the folder when the deck's adopt finds it gone after all", async () => {
    const { r, ctl } = await endedPane({ ...REF, cwd: GONE });
    asksFolder(r, { ok: false, code: "offline" });
    r.adopt.mockResolvedValueOnce({ ok: false, status: 409, error: "gone", code: "folder-missing", cwd: GONE } as ApiFailure);
    ctl.adopt();
    await flush();
    await flush();
    expect(r.adopt).toHaveBeenCalledTimes(1);
    expect(r.last().phase).toEqual({ kind: "folder-gone", cwd: GONE, code: "folder-missing", agent: "claude", sessionId: REF.sessionId, frame: true });
    ctl.dispose();
  });

  /** The deck's answer to an open of an ended session it cannot reopen for want of its folder. */
  const goneOpen = (adoptable = false) => ({
    ok: false as const,
    target: { kind: "gone" as const, label: adoptable ? "ended" : "This session has ended, and its project folder is no longer there to reopen it in.", adoptable },
  });

  it("names the folder of an ended session opened after its folder went, and opens it again once Check again finds it back", async () => {
    const { r, ctl } = rig();
    const check = asksFolder(r, { ok: false, code: "denied" }, THERE);
    r.open.mockResolvedValueOnce(goneOpen()).mockResolvedValueOnce(goneOpen(true));
    ctl.show({ kind: "session", ref: { ...REF, cwd: GONE } });
    await flush();
    await flush();
    expect(check).toHaveBeenCalledWith(GONE);
    expect(r.last().phase, "no frame to keep: the card").toEqual({ kind: "folder-gone", cwd: GONE, code: "folder-denied", agent: "claude", sessionId: REF.sessionId });
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.open, "never asked again by itself").toHaveBeenCalledTimes(1);
    ctl.retry();
    await flush();
    await flush();
    expect(r.open, "Check again: an open, as before").toHaveBeenCalledTimes(2);
    expect(r.last().phase).toMatchObject({ kind: "not-attachable", target: { kind: "gone", adoptable: true }, stillRunning: false });
    expect(r.adopt, "Reopen here stays a press").not.toHaveBeenCalled();
    ctl.dispose();
  });

  it("says the folder is missing on a deck it cannot ask, and keeps the deck's card for an agent it does not start", async () => {
    const { r, ctl } = rig();
    r.open.mockResolvedValueOnce(goneOpen());
    ctl.show({ kind: "session", ref: { ...REF, cwd: GONE } });
    await flush();
    await flush();
    expect(r.last().phase).toMatchObject({ kind: "folder-gone", code: "folder-missing", cwd: GONE });
    ctl.dispose();
    const other = rig();
    asksFolder(other.r, MISSING);
    other.r.open.mockResolvedValueOnce(goneOpen());
    other.ctl.show({ kind: "session", ref: { ...REF, cwd: "" } });
    await flush();
    await flush();
    expect(other.r.last().phase, "no folder to name").toMatchObject({ kind: "not-attachable", target: { kind: "gone", adoptable: false } });
    other.ctl.dispose();
  });

  it("runs a press made through startIfFolder only in a folder that is there, and one at a time", async () => {
    const { r, ctl } = await endedPane({ ...REF, cwd: GONE });
    const check = asksFolder(r, MISSING, THERE);
    const run = vi.fn();
    ctl.startIfFolder(GONE, { agent: "codex" }, run);
    ctl.startIfFolder(GONE, { agent: "codex" }, run);
    await flush();
    expect(check, "a second press while it asks starts nothing").toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(r.last().phase).toEqual({ kind: "folder-gone", cwd: GONE, code: "folder-missing", agent: "codex", frame: true });
    ctl.retry();
    await flush();
    expect(run, "the press it stopped, once the folder is back").toHaveBeenCalledTimes(1);
    expect(r.last().phase, "back to the frame it came from").toEqual({ kind: "ended" });
    ctl.startIfFolder(GONE, { agent: "codex" }, run);
    await flush();
    expect(run).toHaveBeenCalledTimes(2);
    expect(r.adopt).not.toHaveBeenCalled();
    ctl.dispose();
  });
});

// A folder that is not reachable right now: a drive or a network folder that
// is disconnected (a FUSE or sshfs mount whose helper went away, ENOTCONN).
// It is there, and comes back with its drive, so it is never "not there any
// more". Found before the press (the deck's question), between that question
// and the start (the deck's own refusal), or only once the agent ran and said
// so itself — Claude Code's "Can't read the current directory (ENOTCONN)" —
// each lands in the same folder-gone phase: the folder named, Check again
// starting the same conversation once the folder is back, Choose folder… for
// a new session elsewhere, Cancel back to the ended pane. Never a new session
// in the same folder, and never a start the reader did not press.
describe("a pane whose folder is not reachable", () => {
  const NAS = "/mnt/nas/code/paycore";
  const ON_NAS: SessionRef = { ...REF, cwd: NAS };
  type Answer = { ok: true; cwd: string } | { ok: false; code: string };
  const UNREACHABLE: Answer = { ok: false, code: "unreachable" };
  const THERE: Answer = { ok: true, cwd: NAS };
  /** Claude Code's own words when it cannot read its folder, as it ends. */
  const CANT_READ = "Can't read the current directory (ENOTCONN). Start Claude Code from a different directory.\r\n";
  const asksFolder = (r: Rig, ...answers: Answer[]) => {
    const said = [...answers];
    const checkFolder = vi.fn(async (cwd: string) => (said.length > 1 ? said.shift()! : said[0]) ?? { ok: true, cwd });
    (r.deps.api as unknown as Record<string, unknown>).checkFolder = checkFolder;
    return checkFolder;
  };
  /** The fake terminal's screen as xterm gives it: what was drawn since its
   *  last reset, in rows of its width, so a long line wraps as in a pane. */
  const readable = (r: Rig) => {
    const t = r.terminal() as FakeTerminal & { screen?: () => string };
    t.screen = () => {
      const from = t.log.lastIndexOf("reset");
      const text = t.log.slice(from + 1).filter(l => l.startsWith("write ")).map(l => JSON.parse(l.slice(6)) as string).join("");
      const rows: string[] = [];
      for (const line of text.split(/\r?\n/)) for (let i = 0; i < Math.max(1, line.length); i += t.cols) rows.push(line.slice(i, i + t.cols));
      return rows.join("\n");
    };
    return t;
  };
  async function endedPane(ref = ON_NAS, opts: Parameters<typeof rig>[0] = {}) {
    const { r, ctl } = rig(opts);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl, ref);
    readable(r);
    r.clock.now += 60_000;
    s.text({ t: "exit", reason: "ended", exitStatus: 1 });
    expect(r.last().phase).toEqual({ kind: "ended" });
    return { r, ctl };
  }
  /** The agent the deck started draws its last words and ends at once. */
  const diesSaying = (r: Rig, s: FakeSocket, words: string, cols = 120) => {
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols, rows: 24 });
    s.binary(enc(words));
    s.text({ t: "exit", reason: "ended", exitStatus: 1 });
  };
  /** The reopened agent's pane says hello and its seed is drawn: live. */
  const reveal = (r: Rig, s: FakeSocket) => {
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("RESUMED"));
    r.terminal().parse();
  };
  /** The deck's answer to a launch in that folder, read by the page's own terminal-api. */
  const answeredLaunch = (r: Rig) =>
    r.launch.mockImplementationOnce(req => launchTerminal(req as Parameters<typeof launchTerminal>[0], {
      fetchFn: async () => ({ ok: false, status: 409, json: async () => ({ ok: false, code: "folder-unreachable", cwd: NAS }) }) as unknown as Response,
    }));
  const goneOnNas = { kind: "folder-gone", cwd: NAS, code: "folder-unreachable", agent: "claude", sessionId: ON_NAS.sessionId, frame: true };

  it("reads the agent's own words for a folder it could not read, wrapped or not, and nothing else", () => {
    expect(agentFolderFailure(CANT_READ)).toBe("folder-unreachable");
    // A narrow pane wraps the sentence across rows, mid-word or at a space.
    expect(agentFolderFailure("Can't read the current direc\ntory (ENOTCONN). Start Claude Code from a\ndifferent directory.")).toBe("folder-unreachable");
    expect(agentFolderFailure("Can’t read the\ncurrent directory (ESTALE).")).toBe("folder-unreachable");
    for (const code of ["EIO", "EHOSTDOWN", "ETIMEDOUT"]) expect(agentFolderFailure(`Can't read the current directory (${code}).`), code).toBe("folder-unreachable");
    expect(agentFolderFailure("Can't read the current directory (ENOENT).")).toBe("folder-missing");
    expect(agentFolderFailure("Can't read the current directory (EACCES).")).toBe("folder-denied");
    expect(agentFolderFailure("Can't read the current directory (EWHATEVER)."), "a folder it could not read").toBe("folder-unreachable");
    // Another program's words about its current directory: the code, or the system's sentence.
    expect(agentFolderFailure("Error: ENOENT: no such file or directory, uv_cwd")).toBe("folder-missing");
    expect(agentFolderFailure("Error: failed to read current directory: Transport endpoint is not connected (os error 107)")).toBe("folder-unreachable");
    expect(agentFolderFailure("cwd: Stale file handle (os error 116)")).toBe("folder-unreachable");
    // Nothing about its folder: an ending like any other.
    expect(agentFolderFailure("No conversation found with session ID: 6f1c2d3e")).toBeNull();
    expect(agentFolderFailure("API Error: Connection error. EHOSTDOWN: host is down")).toBeNull();
    expect(agentFolderFailure("Error: ENOTCONN: socket is not connected")).toBeNull();
    // A folder whose name looks like a code, on Claude Code's own cwd line.
    expect(agentFolderFailure("│ cwd: /home/u/EIO-project │")).toBeNull();
    expect(agentFolderFailure("")).toBeNull();
  });

  it("names the folder as not reachable when the deck's question says so, and reopens nothing", async () => {
    const { r, ctl } = await endedPane();
    const check = asksFolder(r, UNREACHABLE);
    ctl.adopt();
    await flush();
    expect(check).toHaveBeenCalledWith(NAS);
    expect(r.last().phase).toEqual(goneOnNas);
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.adopt, "never resumed, here or anywhere else").not.toHaveBeenCalled();
    expect(r.launch, "never a new session in the same folder").not.toHaveBeenCalled();
    expect(r.sockets).toHaveLength(1);
    ctl.dispose();
  });

  it("names it when the folder went between the question and the start: the deck's adopt refuses it", async () => {
    const { r, ctl } = await endedPane();
    asksFolder(r, THERE);
    r.adopt.mockImplementationOnce(ref => adoptTerminal(ref as SessionRef, {
      fetchFn: async () => ({ ok: false, status: 409, json: async () => ({ ok: false, code: "folder-unreachable", cwd: NAS }) }) as unknown as Response,
    }));
    ctl.adopt();
    await flush();
    await flush();
    expect(r.adopt).toHaveBeenCalledTimes(1);
    expect(r.last().phase).toEqual(goneOnNas);
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.adopt, "asked once").toHaveBeenCalledTimes(1);
    expect(r.launch).not.toHaveBeenCalled();
    ctl.dispose();
  });

  it("names it when the reopened agent itself says it cannot read its folder, never 'could not resume' with a new session offered", async () => {
    for (const cols of [120, 40]) {
      const { r, ctl } = await endedPane();
      // There when asked before the reopen; asked again once the agent says so, not reachable.
      const check = asksFolder(r, THERE, UNREACHABLE);
      ctl.adopt();
      await flush();
      expect(r.last().phase, "reopening, the frame kept").toEqual({ kind: "ended", busy: true });
      diesSaying(r, r.sockets[1], CANT_READ, cols);
      r.terminal().parse();
      await flush();
      expect(check, "asked again once the agent said so").toHaveBeenCalledTimes(2);
      expect(r.last().phase, `${cols} columns`).toEqual(goneOnNas);
      await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
      expect(r.adopt, "started once, for the press").toHaveBeenCalledTimes(1);
      expect(r.launch, "never a new session by itself").not.toHaveBeenCalled();
      expect(r.sockets, "nothing asked again").toHaveLength(2);
      ctl.dispose();
    }
  });

  it("ends as before when the reopened agent says nothing about its folder", async () => {
    const { r, ctl } = await endedPane();
    asksFolder(r, THERE);
    ctl.adopt();
    await flush();
    diesSaying(r, r.sockets[1], "No conversation found with session ID: 6f1c2d3e\r\n");
    r.terminal().parse();
    expect(r.last().phase).toEqual({ kind: "ended", unresumed: true });
    ctl.dispose();
  });

  it("resumes the same conversation once the drive is back, and only on Check again", async () => {
    const { r, ctl } = await endedPane();
    const check = asksFolder(r, THERE, UNREACHABLE, UNREACHABLE, UNREACHABLE, THERE);
    ctl.adopt();
    await flush();
    diesSaying(r, r.sockets[1], CANT_READ);
    r.terminal().parse();
    await flush();
    expect(r.last().phase).toEqual(goneOnNas);
    // Still disconnected: said so, nothing started — press after press.
    for (let press = 1; press <= 2; press++) {
      ctl.retry();
      expect(r.last().phase, "busy while it asks").toMatchObject({ kind: "folder-gone", busy: true });
      ctl.retry();
      await flush();
      expect(r.last().phase, `press ${press}: still not reachable`).toEqual({ ...goneOnNas, busy: false, checked: true });
      await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    }
    expect(check, "one question a press, the first before the reopen and one as the agent said so").toHaveBeenCalledTimes(4);
    expect(r.adopt, "no process started while it is unreachable").toHaveBeenCalledTimes(1);
    expect(r.sockets).toHaveLength(2);
    // Remounted: the same conversation, by its id, in its own folder.
    ctl.retry();
    await flush();
    expect(check).toHaveBeenCalledTimes(5);
    expect(r.adopt).toHaveBeenCalledTimes(2);
    expect(r.adopt.mock.calls[1][0], "the same session id and folder").toEqual(ON_NAS);
    expect(r.launch, "never a new session").not.toHaveBeenCalled();
    reveal(r, r.sockets[2]);
    expect(r.last().phase.kind).toBe("live");
    ctl.dispose();
  });

  it("starts the agent once a press when the deck's question passes but the agent still cannot read the folder", async () => {
    const { r, ctl } = await endedPane();
    asksFolder(r, THERE);
    ctl.adopt();
    await flush();
    diesSaying(r, r.sockets[1], CANT_READ);
    r.terminal().parse();
    await flush();
    // The deck finds the folder there: the agent could not open it, the folder is not called gone.
    expect(r.last().phase).toEqual({ ...goneOnNas, there: true });
    for (let press = 1; press <= 3; press++) {
      ctl.retry();
      await flush();
      expect(r.adopt, `press ${press}: one start`).toHaveBeenCalledTimes(press + 1);
      diesSaying(r, r.sockets[press + 1], CANT_READ);
      r.terminal().parse();
      await flush();
      expect(r.last().phase, `press ${press}: still could not, said so`).toEqual({ ...goneOnNas, checked: true, there: true });
      await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
      expect(r.adopt, `press ${press}: nothing by itself`).toHaveBeenCalledTimes(press + 1);
    }
    expect(r.launch).not.toHaveBeenCalled();
    ctl.dispose();
  });

  it("goes back to the ended pane on Cancel, asking and starting nothing, and a check still out answers nothing", async () => {
    const { r, ctl } = await endedPane();
    let answer!: (a: Answer) => void;
    const check = asksFolder(r, UNREACHABLE);
    ctl.adopt();
    await flush();
    expect(r.last().phase).toEqual(goneOnNas);
    check.mockImplementationOnce(() => new Promise<Answer>(res => { answer = res; }));
    ctl.retry();
    expect(r.last().phase).toMatchObject({ kind: "folder-gone", busy: true });
    ctl.cancelFolder();
    expect(r.last().phase, "the ended pane, as it was").toEqual({ kind: "ended" });
    answer(THERE);
    await flush();
    expect(r.last().phase, "the late answer starts nothing").toEqual({ kind: "ended" });
    expect(r.adopt).not.toHaveBeenCalled();
    ctl.cancelFolder();
    expect(r.last().phase, "nothing to cancel now").toEqual({ kind: "ended" });
    // Reopen here is a press again, asked about again.
    ctl.adopt();
    await flush();
    expect(check).toHaveBeenCalledTimes(3);
    expect(r.last().phase).toEqual(goneOnNas);
    ctl.dispose();
  });

  it("keeps a card's way out to Not now: Cancel is only for a kept frame", async () => {
    const { r, ctl } = rig();
    answeredLaunch(r);
    ctl.show({ kind: "launch", agent: "claude", cwd: NAS, key: "nas-1" });
    await flush();
    await flush();
    expect(r.last().phase).toEqual({ kind: "folder-gone", cwd: NAS, code: "folder-unreachable", agent: "claude" });
    ctl.cancelFolder();
    expect(r.last().phase.kind).toBe("folder-gone");
    ctl.dispose();
  });

  it("names it for a launch whose agent ends saying so, starting it again once the folder is back and only on Check again", async () => {
    const again = vi.fn();
    const { r, ctl } = rig({ onLaunchAgain: again });
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const check = asksFolder(r, UNREACHABLE, UNREACHABLE, THERE);
    ctl.show({ kind: "launch", agent: "claude", cwd: NAS, key: "nas-2" });
    await flush();
    readable(r);
    diesSaying(r, r.sockets[0], CANT_READ);
    r.terminal().parse();
    await flush();
    const launchGone = { kind: "folder-gone", cwd: NAS, code: "folder-unreachable", agent: "claude", frame: true };
    expect(r.last().phase, "no conversation to keep: a launch's").toEqual(launchGone);
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(r.launch, "launched once, for the press").toHaveBeenCalledTimes(1);
    ctl.retry();
    await flush();
    expect(r.last().phase).toEqual({ ...launchGone, busy: false, checked: true });
    expect(again).not.toHaveBeenCalled();
    ctl.retry();
    await flush();
    expect(check, "once as the agent said so, once a press").toHaveBeenCalledTimes(3);
    expect(again, "started again, once, under a new key").toHaveBeenCalledTimes(1);
    expect(r.launch, "never the same key's dead agent again").toHaveBeenCalledTimes(1);
    expect(r.last().phase, "the ended pane until the stage starts it").toEqual({ kind: "ended", atOpen: true });
    ctl.dispose();
  });

  it("goes back to a launch's ended pane on Cancel, its own Start again a press", async () => {
    const again = vi.fn();
    const { r, ctl } = rig({ onLaunchAgain: again });
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "launch", agent: "codex", cwd: NAS, key: "nas-3" });
    await flush();
    readable(r);
    diesSaying(r, r.sockets[0], "Error: failed to read current directory: Transport endpoint is not connected (os error 107)\r\n");
    r.terminal().parse();
    expect(r.last().phase).toEqual({ kind: "folder-gone", cwd: NAS, code: "folder-unreachable", agent: "codex", frame: true });
    ctl.cancelFolder();
    expect(r.last().phase).toEqual({ kind: "ended", atOpen: true });
    expect(again).not.toHaveBeenCalled();
    ctl.dispose();
  });

  // A Codex whose working folder could not be read as it started: what the
  // shell that starts it and Codex itself print then, on macOS (bash as
  // /bin/sh) and on Linux (dash says it first). The line is longer than many
  // panes are wide, and a pane hands it over in rows.
  const SHELL_INIT = "shell-init: error retrieving current directory: getcwd: cannot access parent directories: No such file or directory";
  const CODEX_NO_CWD = `${SHELL_INIT}\r\nError: No such file or directory (os error 2)\r\n`;
  const DASH_NO_CWD = `sh: 0: getcwd() failed: No such file or directory\r\n${CODEX_NO_CWD}`;
  /** `text` as xterm reads it back from a pane `cols` wide: one row per
   *  width, each trimmed of its trailing blanks. */
  const rowsOf = (text: string, cols: number) => {
    const rows: string[] = [];
    for (const line of text.split(/\r?\n/)) for (let i = 0; i < Math.max(1, line.length); i += cols) rows.push(line.slice(i, i + cols).trimEnd());
    return rows.join("\n");
  };
  const PROJECT = "/Users/u/code/paycore";
  const HERE: Answer = { ok: true, cwd: PROJECT };
  const launchDies = async (words: string, cols: number, ...answers: Answer[]) => {
    const again = vi.fn();
    const { r, ctl } = rig({ onLaunchAgain: again });
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const check = answers.length ? asksFolder(r, ...answers) : null;
    ctl.show({ kind: "launch", agent: "codex", cwd: PROJECT, key: `cwd-${cols}` });
    await flush();
    readable(r);
    diesSaying(r, r.sockets[0], words, cols);
    r.terminal().parse();
    await flush();
    return { r, ctl, again, check };
  };

  it("reads the shell's and Codex's words for a working folder it could not read, at any pane width", () => {
    for (const words of [CODEX_NO_CWD, DASH_NO_CWD]) {
      for (let cols = 12; cols <= 140; cols++) {
        expect(agentFolderFailure(rowsOf(words, cols), cols), `${cols} columns`).toBe("folder-missing");
      }
    }
    // Read row by row with no width, only a line that fits one row is read.
    expect(agentFolderFailure(rowsOf(CODEX_NO_CWD, 132))).toBe("folder-missing");
    // Codex's own line alone does not say which file: no folder in it.
    expect(agentFolderFailure("Error: No such file or directory (os error 2)", 80)).toBeNull();
    // A short row ends its line: two lines are never read as one.
    expect(agentFolderFailure("│ cwd: /home/u/paycore │\nError: ENOENT: no such file or directory, open 'x'", 80)).toBeNull();
  });

  it("names the folder for a Codex that ends at once saying so in a narrow pane, never 'Start Codex again' alone", async () => {
    for (const cols of [40, 64, 80, 100]) {
      const { r, ctl, again } = await launchDies(CODEX_NO_CWD, cols);
      expect(r.last().phase, `${cols} columns`).toEqual({ kind: "folder-gone", cwd: PROJECT, code: "folder-missing", agent: "codex", frame: true });
      await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
      expect(r.launch, "started once, for the press").toHaveBeenCalledTimes(1);
      expect(again, "never started again by itself").not.toHaveBeenCalled();
      ctl.dispose();
    }
  });

  it("asks the deck about the folder and says what it finds: gone, not this account's, not reachable", async () => {
    for (const [answer, code] of [[{ ok: false, code: "missing" }, "folder-missing"], [{ ok: false, code: "denied" }, "folder-denied"], [UNREACHABLE, "folder-unreachable"]] as const) {
      const { r, ctl, check } = await launchDies(CODEX_NO_CWD, 80, answer);
      expect(check).toHaveBeenCalledWith(PROJECT);
      expect(r.last().phase, code).toEqual({ kind: "folder-gone", cwd: PROJECT, code, agent: "codex", frame: true });
      ctl.dispose();
    }
  });

  it("never says a folder the deck finds is gone: the agent could not open its working folder, though the folder is there", async () => {
    const { r, ctl, again, check } = await launchDies(CODEX_NO_CWD, 80, HERE);
    expect(check).toHaveBeenCalledTimes(1);
    const there = { kind: "folder-gone", cwd: PROJECT, code: "folder-missing", agent: "codex", frame: true, there: true };
    expect(r.last().phase).toEqual(there);
    await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
    expect(again, "nothing started by itself").not.toHaveBeenCalled();
    // Check again: one question and one start a press, never a loop.
    ctl.retry();
    await flush();
    expect(check).toHaveBeenCalledTimes(2);
    expect(again, "started again once, for the press").toHaveBeenCalledTimes(1);
    expect(r.launch, "never the same key's dead agent again").toHaveBeenCalledTimes(1);
    ctl.dispose();
  });

  it("keeps the agent's word when the deck cannot say", async () => {
    const { r, ctl } = await launchDies(CODEX_NO_CWD, 80, { ok: false, code: "offline" } as unknown as Answer);
    expect(r.last().phase).toEqual({ kind: "folder-gone", cwd: PROJECT, code: "folder-missing", agent: "codex", frame: true });
    ctl.dispose();
  });

  it("resumes the same conversation on Check again when its folder is there, and says so again when it still fails", async () => {
    const { r, ctl } = await endedPane();
    const check = asksFolder(r, THERE);
    ctl.adopt();
    await flush();
    diesSaying(r, r.sockets[1], CODEX_NO_CWD, 80);
    r.terminal().parse();
    await flush();
    const there = { ...goneOnNas, code: "folder-missing", there: true };
    expect(r.last().phase).toEqual(there);
    ctl.retry();
    await flush();
    expect(r.adopt, "the same conversation, once").toHaveBeenCalledTimes(2);
    expect(r.adopt.mock.calls[1][0]).toEqual(ON_NAS);
    expect(r.launch, "never a new session").not.toHaveBeenCalled();
    diesSaying(r, r.sockets[2], CODEX_NO_CWD, 80);
    r.terminal().parse();
    await flush();
    expect(r.last().phase).toEqual({ ...there, checked: true });
    // The folder went meanwhile: Check again says so in the deck's words.
    check.mockImplementation(async () => ({ ok: false, code: "missing" }));
    ctl.retry();
    await flush();
    expect(r.last().phase).toEqual({ ...goneOnNas, code: "folder-missing", checked: true, busy: false });
    expect(r.adopt).toHaveBeenCalledTimes(2);
    ctl.dispose();
  });

  // Claude Code's sentence for a folder that was deleted or moved: no system
  // code in it, so it is read by its own words, at the end of the screen only.
  const CLAUDE_GONE_LINE = "The current directory no longer exists (it was deleted or moved). Start Claude Code from an existing directory.";
  const CLAUDE_GONE = `${CLAUDE_GONE_LINE}\r\n`;

  it("reads Claude Code's words for a folder that no longer exists, wrapped at any width, and nothing like them", () => {
    expect(agentFolderFailure(CLAUDE_GONE_LINE)).toBe("folder-missing");
    for (let cols = 12; cols <= 140; cols++) {
      expect(agentFolderFailure(rowsOf(CLAUDE_GONE, cols), cols), `${cols} columns, with its width`).toBe("folder-missing");
      expect(agentFolderFailure(rowsOf(CLAUDE_GONE, cols)), `${cols} columns, rows as they are`).toBe("folder-missing");
    }
    expect(agentCwdGone(`> run it\n${CLAUDE_GONE_LINE}`)).toBe(true);
    // Other things that no longer exist, and a conversation that only talks about it.
    expect(agentFolderFailure("The branch no longer exists")).toBeNull();
    expect(agentFolderFailure("The file src/a.ts no longer exists. The directory was deleted.")).toBeNull();
    expect(agentFolderFailure("Error: the remote directory no longer exists")).toBeNull();
    expect(agentFolderFailure(`${CLAUDE_GONE_LINE}\n${"The agent went on with the conversation. ".repeat(12)}`)).toBeNull();
    expect(agentCwdGone("Goodbye!")).toBe(false);
    expect(agentCwdGone("")).toBe(false);
  });

  it("names the folder for a Claude that ends at once saying so, in a wide and a narrow pane, never 'Start Claude Code again'", async () => {
    for (const cols of [40, 120]) {
      const again = vi.fn();
      const { r, ctl } = rig({ onLaunchAgain: again });
      ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
      await flush();
      ctl.show({ kind: "launch", agent: "claude", cwd: PROJECT, key: `gone-${cols}` });
      await flush();
      readable(r);
      diesSaying(r, r.sockets[0], CLAUDE_GONE, cols);
      r.terminal().parse();
      await flush();
      expect(r.last().phase, `${cols} columns`).toEqual({ kind: "folder-gone", cwd: PROJECT, code: "folder-missing", agent: "claude", frame: true });
      await vi.advanceTimersByTimeAsync(RECONNECT_GIVE_UP_MS);
      expect(again, "never started again by itself").not.toHaveBeenCalled();
      ctl.dispose();
    }
  });

  it("names it for a resumed Claude, keeps the conversation, and resumes it only on Check again once the folder is back", async () => {
    const { r, ctl } = await endedPane();
    const check = asksFolder(r, THERE, { ok: false, code: "missing" }, { ok: false, code: "missing" }, THERE);
    ctl.adopt();
    await flush();
    diesSaying(r, r.sockets[1], CLAUDE_GONE, 40);
    r.terminal().parse();
    await flush();
    const gone = { ...goneOnNas, code: "folder-missing" };
    expect(r.last().phase).toEqual(gone);
    ctl.retry();
    await flush();
    expect(r.last().phase, "still not there").toEqual({ ...gone, busy: false, checked: true });
    expect(r.adopt).toHaveBeenCalledTimes(1);
    ctl.retry();
    await flush();
    expect(check).toHaveBeenCalledTimes(4);
    expect(r.adopt, "the same conversation, once the folder is back").toHaveBeenCalledTimes(2);
    expect(r.adopt.mock.calls[1][0]).toEqual(ON_NAS);
    expect(r.launch, "never a new session in the folder that is gone").not.toHaveBeenCalled();
    ctl.dispose();
  });

  /** A pane opened for the last frame of a session that was already dead. */
  const reattached = async (words: string, exit: Record<string, unknown> = { atOpen: true }) => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "session", ref: ON_NAS });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols: 60, rows: 24 });
    readable(r);
    s.binary(enc(words));
    r.terminal().parse();
    return { r, ctl, s, exit: () => { s.text({ t: "exit", reason: "ended", ...exit }); r.terminal().parse(); } };
  };

  it("names the folder on a dead pane reopened for its last frame, and keeps Reopen here for the folder's return", async () => {
    const { r, ctl, exit } = await reattached(CLAUDE_GONE);
    const check = asksFolder(r, { ok: false, code: "missing" }, THERE);
    exit();
    await flush();
    const gone = { ...goneOnNas, code: "folder-missing" };
    expect(r.last().phase).toEqual(gone);
    expect(r.adopt, "nothing started").not.toHaveBeenCalled();
    ctl.cancelFolder();
    expect(r.last().phase, "Not now: the ended pane, its frame kept").toEqual({ kind: "ended", atOpen: true });
    ctl.dispose();
    expect(check).toHaveBeenCalledWith(NAS);
  });

  it("resumes a reopened dead pane on Check again only when its folder is back", async () => {
    const { r, ctl, exit } = await reattached(CLAUDE_GONE);
    asksFolder(r, { ok: false, code: "missing" }, { ok: false, code: "missing" }, THERE);
    exit();
    await flush();
    ctl.retry();
    await flush();
    expect(r.adopt, "still gone: nothing started").not.toHaveBeenCalled();
    ctl.retry();
    await flush();
    expect(r.adopt, "back: the same conversation").toHaveBeenCalledTimes(1);
    expect(r.adopt.mock.calls[0][0]).toEqual(ON_NAS);
    expect(r.launch).not.toHaveBeenCalled();
    ctl.dispose();
  });

  it("ends as before for normal endings and for words about other things that no longer exist", async () => {
    for (const words of ["Goodbye!\r\n", "The branch no longer exists\r\n", `${CLAUDE_GONE_LINE}\r\n${"The conversation goes on after it. ".repeat(10)}`]) {
      const dead = await reattached(words);
      asksFolder(dead.r, { ok: false, code: "missing" });
      dead.exit();
      await flush();
      expect(dead.r.last().phase, words.slice(0, 20)).toEqual({ kind: "ended", atOpen: true });
      dead.ctl.dispose();
    }
    const { r, ctl } = await endedPane();
    r.sockets[0].text({ t: "reset", cols: 60, rows: 24 });
    r.sockets[0].binary(enc("The branch no longer exists\r\n"));
    r.terminal().parse();
    r.sockets[0].text({ t: "exit", reason: "ended", exitStatus: 1 });
    await flush();
    expect(r.last().phase).toEqual({ kind: "ended" });
    ctl.dispose();
  });
});

// ---------------------------------------------------------------------------
// A deck that would not give the page a terminal, and said why. It answers the
// upgrade with a 101 and an `exit` carrying a code (terminal-socket.mjs), so
// the card names the cause and the next step instead of a bare "refused", and
// Try again asks for a new ticket for the SAME session: never a second agent.

describe("a deck that gives the page no terminal and says why", () => {
  const REFUSALS: Array<[string, RegExp]> = [
    ["busy", /most terminals it allows open.*Try again/],
    ["ticket", /lost track of this connection.*Try again/],
    ["unavailable", /engine is not answering.*Try again/],
    ["failed", /could not open this terminal.*Try again/],
  ];

  for (const [code, words] of REFUSALS) {
    it(`says ${code} in words with the next step, and Try again attaches the same session with a new ticket`, async () => {
      const { r, ctl } = rig();
      ctl.resize(120, 40, false);
      ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
      await flush();
      ctl.show({ kind: "session", ref: REF });
      await flush();
      const refused = r.sockets[0];
      refused.open();
      refused.text({ t: "exit", reason: "error", code, message: "english fallback" });
      const phase = r.last().phase;
      expect(phase.kind).toBe("error");
      expect((phase as { message: string }).message).toMatch(words);
      expect((phase as { message: string }).message, "the deck's own sentence is only a fallback").not.toBe("english fallback");

      ctl.retry();
      await flush();
      expect(r.open, "the same session is asked for again").toHaveBeenCalledTimes(2);
      expect(r.open.mock.calls[1][0]).toEqual(REF);
      expect(r.adopt, "nothing is adopted or started").not.toHaveBeenCalled();
      expect(r.launch).not.toHaveBeenCalled();
      const again = r.sockets[1];
      expect(again.url, "a new ticket, never the spent one").toMatch(/ticket=t2$/);
      again.open();
      again.text({ t: "reset", cols: 120, rows: 40 });
      again.binary(enc("BACK"));
      r.terminal().parse();
      expect(r.last().phase.kind).toBe("live");
      ctl.dispose();
    });
  }

  it("reattaches the session a launch started, and never launches again, when Try again follows a refusal", async () => {
    const { r, ctl } = rig();
    ctl.resize(120, 40, false);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "launch", agent: "claude", cwd: "/w", key: "n1" });
    await flush();
    expect(r.launch).toHaveBeenCalledTimes(1);
    const first = r.sockets[0];
    expect(first.url).toMatch(/ticket=launched$/);
    first.open();
    first.text({ t: "exit", reason: "error", code: "ticket" });
    expect(r.last().phase.kind).toBe("error");

    ctl.retry();
    await flush();
    expect(r.launch, "one agent, however many presses").toHaveBeenCalledTimes(1);
    expect(r.open).toHaveBeenCalledTimes(1);
    expect(r.open.mock.calls[0][0]).toMatchObject({ sessionId: OTHER.sessionId, provider: "claude", cwd: "/w" });
    expect(r.sockets[1].url).toMatch(/ticket=t2$/);
    ctl.dispose();
  });

  it("asks again by itself for a spent ticket while it is reconnecting, as it does for a deck that restarted", async () => {
    const { r, ctl } = rig();
    ctl.resize(120, 40, false);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const live = await attach(r, ctl);
    live.text({ t: "exit", reason: "server-shutdown" });
    await vi.advanceTimersByTimeAsync(RESTART_POLL_MS);
    const stale = r.sockets[1];
    stale.open();
    stale.text({ t: "exit", reason: "error", code: "ticket" });
    expect(r.last().phase, "the frame stays up and the card does not turn into an error").toEqual({ kind: "attaching", reconnect: true });
    await vi.advanceTimersByTimeAsync(RESTART_POLL_MS);
    expect(r.sockets[2].url).toMatch(/ticket=t3$/);
    ctl.dispose();
  });

  it("keeps the plain wording, and says it plainly, for a socket that closed with no reason at all", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "session", ref: REF });
    await flush();
    r.sockets[0].drop(1006);
    expect(r.last().phase).toEqual({ kind: "error", message: "The connection to the Command Panel could not be opened, and the deck gave no reason." });
    ctl.dispose();
  });
});

describe("a session started on a task", () => {
  const TASK = { prompt: "Work on Jira task PAY-1: Fix \"the\" $(total)\n\nDescription:\nline `two`; && done", name: "PAY-1 Fix the total" };
  async function started(agent: "claude" | "codex", keyName: string, hold = true) {
    const { r, ctl } = rig();
    if (hold) holdFirstMessage(keyName, TASK);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "launch", agent, cwd: "/w", key: keyName });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("starting"));
    r.terminal().parse();
    s.sent.length = 0;
    return { r, ctl, s };
  }
  /** The pane's live screen, as the case says it reads. */
  const reads = (r: Rig, text: string) => { (r.terminal() as unknown as { screen: () => string }).screen = () => text; };
  const wait = async (r: Rig, ms: number) => { r.clock.now += ms; await vi.advanceTimersByTimeAsync(ms); };

  it("is told its first message as one paste and Enter, once the agent has drawn its screen and gone quiet", async () => {
    const { r, ctl, s } = await started("claude", "task-a");
    reads(r, "Claude Code\n> ");
    await wait(r, 300);
    expect(s.sent).toEqual([]);
    await wait(r, TASK_QUIET_MS);
    expect(s.sent).toEqual([JSON.stringify({ t: "paste", text: TASK.prompt }), enc("\r")]);
    await wait(r, 5000);
    expect(s.sent).toHaveLength(2);
    ctl.dispose();
  });

  it("waits while the agent asks a question first, and tells it after the answer", async () => {
    const { r, ctl, s } = await started("codex", "task-b");
    reads(r, "Do you trust the contents of this directory?\n› 1. Yes, continue\n  2. No, quit");
    await wait(r, 10_000);
    expect(s.sent).toEqual([]);
    reads(r, "OpenAI Codex\n› ");
    await wait(r, 400);
    expect(s.sent).toEqual([JSON.stringify({ t: "paste", text: TASK.prompt }), enc("\r")]);
    ctl.dispose();
  });

  it("says so, and sends nothing, when the agent never comes to a prompt", async () => {
    const { r, ctl, s } = await started("claude", "task-c");
    reads(r, "");
    await wait(r, TASK_WAIT_MS + 1000);
    expect(s.sent).toEqual([]);
    expect(r.notices.join(" ")).toMatch(/The task was not sent/);
    ctl.dispose();
  });

  it("sends nothing to a session that was not started on a task", async () => {
    const { r, ctl, s } = await started("claude", "task-d", false);
    reads(r, "Claude Code\n> ");
    await wait(r, 10_000);
    expect(s.sent).toEqual([]);
    ctl.dispose();
  });

  it("names a Claude session for its task after it sends", async () => {
    const fetched: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
      fetched.push({ url, body: JSON.parse(init?.body ?? "null") });
      return new Response(JSON.stringify({ ok: true, name: TASK.name }), { status: 200 });
    }));
    const { r, ctl } = await started("claude", "task-e");
    reads(r, "Claude Code\n> ");
    await wait(r, 2000);
    expect(fetched).toEqual([{ url: "/api/session-name", body: { provider: "claude", sessionId: OTHER.sessionId, name: TASK.name, syncProvider: true } }]);
    vi.unstubAllGlobals();
    ctl.dispose();
  });

  /** Records each name the deck is asked to save. */
  const names = () => {
    const fetched: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: { body?: string }) => {
      fetched.push(JSON.parse(init?.body ?? "null"));
      return new Response(JSON.stringify({ ok: true, name: TASK.name }), { status: 200 });
    }));
    return fetched;
  };

  it("still names it when the session reached the board before the agent went quiet", async () => {
    const fetched = names();
    const { r, ctl, s } = await started("claude", "task-f");
    ctl.show({ kind: "session", ref: OTHER, launch: "task-f" });
    reads(r, "Claude Code\n> ");
    await wait(r, 2000);
    expect(s.sent).toEqual([JSON.stringify({ t: "paste", text: TASK.prompt }), enc("\r")]);
    expect(fetched).toEqual([{ provider: "claude", sessionId: OTHER.sessionId, name: TASK.name, syncProvider: true }]);
    vi.unstubAllGlobals();
    ctl.dispose();
  });

  it("names a Codex session, whose launch has no id yet, once it arrives, and only once", async () => {
    const fetched = names();
    const { r, ctl } = rig();
    r.launch.mockResolvedValueOnce({ ok: true, sessionId: "", name: "ccdeck-codex-9f8e7d6c", ticket: "launched" } as Launched);
    holdFirstMessage("task-g", TASK);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "launch", agent: "codex", cwd: "/w", key: "task-g" });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("starting"));
    r.terminal().parse();
    reads(r, "OpenAI Codex\n› ");
    await wait(r, 2000);
    expect(fetched, "no id to name yet").toEqual([]);
    const codex: SessionRef = { sessionId: "019a0000-0000-7000-8000-00000000c0de", provider: "codex", cwd: "/w" };
    ctl.show({ kind: "session", ref: codex, launch: "task-g" });
    await flush();
    expect(fetched).toEqual([{ provider: "codex", sessionId: codex.sessionId, name: TASK.name, syncProvider: true }]);
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(fetched).toHaveLength(1);
    vi.unstubAllGlobals();
    ctl.dispose();
  });

  it("drops a name not yet given when the stage moves to another session", async () => {
    const fetched = names();
    const { r, ctl } = rig();
    r.launch.mockResolvedValueOnce({ ok: true, sessionId: "", name: "ccdeck-codex-1a1a1a1a", ticket: "launched" } as Launched);
    holdFirstMessage("task-h", TASK);
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "launch", agent: "codex", cwd: "/w", key: "task-h" });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("starting"));
    r.terminal().parse();
    reads(r, "OpenAI Codex\n› ");
    await wait(r, 2000);
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(fetched).toEqual([]);
    vi.unstubAllGlobals();
    ctl.dispose();
  });
});

// A picture pasted, dropped or read for Ctrl+V on a pane whose session runs on
// another device (remote-image.ts): its bytes go to the device, the path there
// is pasted through the pane's own onPaste, quoted for that device; a refusal
// is said and pastes nothing; nothing is pasted after the pane closes or
// shows another session. mountXterm hands these over (source-pinned below:
// it needs a real xterm); the controller carries them out.
describe("a picture for a session on another device", () => {
  const DEVICE = "dev-7";
  const REMOTE: SessionRef = { sessionId: `remote:${DEVICE}:019a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8`, provider: "claude", cwd: "/home/ana/app" };
  const REMOTE_TWO: SessionRef = { sessionId: `remote:${DEVICE}:019a2b3c-4d5e-6f70-8192-a3b4c5d6e7f9`, provider: "codex", cwd: "/home/ana/api" };
  const POSIX = "/home/ana/.local/share/ccdeck/chat-images/0123456789abcdef0123456789abcdef.png";
  const SECOND = "/home/ana/.local/share/ccdeck/chat-images/fedcba9876543210fedcba9876543210.png";
  const WINDOWS = "C:\\Users\\o'neil\\AppData\\Local\\ccdeck\\Data\\chat-images\\0123456789abcdef0123456789abcdef.png";
  const shot = (name = "shot.png", type = "image/png") => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, { type });

  interface Call { url: string; init: RequestInit; answer(body: unknown, status?: number): void }
  /** The device route behind the page's fetch: each answer waits until the case gives it.
   *  `abortRejects`: an abort rejects the request, as a browser's fetch does. */
  function deviceRoute({ abortRejects = true } = {}) {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => new Promise((resolve, reject) => {
      calls.push({
        url, init,
        answer: (body, status = 200) => resolve({ ok: status < 300, status, json: async () => body } as unknown as Response),
      });
      if (abortRejects) init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })));
    return calls;
  }
  const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };
  const pastes = (s: FakeSocket) => s.sentText().filter(f => f.t === "paste").map(f => f.text as string);

  async function remoteRig(ref = REMOTE) {
    rememberRemotePane(ref.sessionId, { device: "studio", provider: ref.provider === "codex" ? "codex" : "claude", name: "app", cwd: ref.cwd ?? "" });
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl, ref);
    s.sent.length = 0;
    return { r, ctl, s, pictures: () => r.events().imagesElsewhere!()! };
  }
  afterEach(() => { vi.unstubAllGlobals(); });

  it("a local pane has none: its pictures go its own way (imagesHere), or as ^V and the dropped file's path", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    await attach(r, ctl);
    expect(r.events().imagesElsewhere?.()).toBeNull();
    ctl.dispose();
    // mountXterm (source-pinned: it needs a real xterm): ^V and the dropped
    // path are what a pane with no elsewhere does, as before.
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../use-terminal-session.ts"), "utf8");
    const pasteListener = src.slice(src.indexOf("const onPaste = (e: ClipboardEvent) => {"), src.indexOf('host.addEventListener("paste", onPaste, true);'));
    expect(pasteListener).toMatch(/const elsewhere = events\.imagesElsewhere\?\.\(\);\s*if \(elsewhere && !elsewhere\.shell\) \{ elsewhere\.send\(pastedImages\(e\.clipboardData\)\); return; \}/);
    const drop = src.slice(src.indexOf("const onDrop = (event: DragEvent) => {"), src.indexOf('host.addEventListener("dragover", onDragOver, true);'));
    expect(drop).toMatch(/const elsewhere = events\.imagesElsewhere\?\.\(\);\s*if \(elsewhere && \(!elsewhere\.shell \|\| picturesOnly\(Array\.from\(event\.dataTransfer\?\.files \?\? \[\]\)\)\)\) \{[\s\S]*?elsewhere\.send\(Array\.from\(event\.dataTransfer\?\.files \?\? \[\]\)\);\s*return;\s*\}\s*const text = event\.dataTransfer && fileDropText\(event\.dataTransfer\);/);
    const handler = src.slice(src.indexOf("term.attachCustomKeyEventHandler(e => {"), src.indexOf("let scrolledBack = false;"));
    expect(handler, "the Mac's Ctrl+V hands a remote pane's picture over, never ^V").toMatch(/\(\) => \{ term\.scrollToBottom\(\); events\.onInput\(CTRL_V\); \},\s*ctrlVElsewhere\(\),\s*\);/);
  });

  it("sends a pasted picture's bytes to the device and pastes the path there, POSIX-quoted, never ^V", async () => {
    const calls = deviceRoute();
    const { r, ctl, s, pictures } = await remoteRig();
    const picture = shot();
    pictures().send([picture]);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`/api/devices/image?id=${DEVICE}`);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers).toEqual({ "Content-Type": "application/octet-stream" });
    expect(calls[0].init.body).toBe(picture);
    expect(pastes(s), "nothing until the device kept it").toEqual([]);
    calls[0].answer({ ok: true, path: POSIX, platform: "linux" });
    await settle();
    expect(pastes(s)).toEqual([`'${POSIX}' `]);
    expect(s.sentBytes(), "no ^V: the program there would read the other machine's clipboard").toEqual([]);
    expect(r.terminal().log).toContain("scroll-for-input");
    expect(r.notices).toEqual([]);
    ctl.dispose();
  });

  it("quotes a Windows device's path the PowerShell way", async () => {
    const calls = deviceRoute();
    const { ctl, s, pictures } = await remoteRig();
    pictures().send([shot()]);
    await settle();
    calls[0].answer({ ok: true, path: WINDOWS, platform: "win32" });
    await settle();
    expect(pastes(s)).toEqual([`'${WINDOWS.replace("'", "''")}' `]);
    ctl.dispose();
  });

  it("several pictures in one paste go one after another and are pasted together, as a drop of several files is", async () => {
    const calls = deviceRoute();
    const { ctl, s, pictures } = await remoteRig();
    pictures().send([shot("a.png"), shot("b.png")]);
    await settle();
    expect(calls).toHaveLength(1);
    calls[0].answer({ ok: true, path: POSIX, platform: "linux" });
    await settle();
    expect(calls).toHaveLength(2);
    expect(pastes(s)).toEqual([]);
    calls[1].answer({ ok: true, path: SECOND, platform: "linux" });
    await settle();
    expect(pastes(s)).toEqual([`'${POSIX}' '${SECOND}' `]);
    ctl.dispose();
  });

  it("a dropped picture is sent like a pasted one; a dropped document is refused in words, and nothing is sent", async () => {
    const calls = deviceRoute();
    const { r, ctl, s, pictures } = await remoteRig();
    pictures().send([new File(["%PDF-1.7"], "plan.pdf", { type: "application/pdf" })]);
    await settle();
    expect(r.notices).toEqual(["Only PNG, JPEG, GIF and WebP images can be sent to a session on studio."]);
    expect(calls, "its path would mean nothing there, and its bytes are not a picture").toHaveLength(0);
    pictures().send([shot("screen.jpg", "image/jpeg")]);
    await settle();
    calls[0].answer({ ok: true, path: POSIX, platform: "darwin" });
    await settle();
    expect(pastes(s)).toEqual([`'${POSIX}' `]);
    ctl.dispose();
  });

  it("a refusal pastes nothing and says why, in the pane's notice line", async () => {
    const calls = deviceRoute();
    const { r, ctl, s, pictures } = await remoteRig();
    pictures().send([shot()]);
    await settle();
    calls[0].answer({ ok: false, code: "version_too_old", version: "4.24.30", minimum: "4.24.42" }, 409);
    await settle();
    expect(r.notices).toEqual(["Update ccdeck on studio to paste images there."]);
    expect(pastes(s)).toEqual([]);
    expect(s.sentBytes()).toEqual([]);
    pictures().send([shot()]);
    await settle();
    calls[1].answer({ ok: false, code: "unreachable", type: "unreachable" });
    await settle();
    expect(r.notices[1]).toBe("The device could not be reached. Check the address and network, then retry.");
    expect(pastes(s)).toEqual([]);
    ctl.dispose();
  });

  it("says Sending image only once a picture has been on its way a moment, and clears it when done", async () => {
    const calls = deviceRoute();
    const { r, ctl, pictures } = await remoteRig();
    const shown = () => r.snaps.filter(snap => (snap.sendingImages ?? 0) > 0).length;
    pictures().send([shot()]);
    await settle();
    await vi.advanceTimersByTimeAsync(IMAGE_SENDING_NOTE_MS - 1);
    expect(shown(), "a quick picture is never announced").toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(r.last().sendingImages).toBe(1);
    calls[0].answer({ ok: true, path: POSIX, platform: "linux" });
    await settle();
    expect(r.last().sendingImages).toBe(0);
    // One the device answers sooner says nothing at all.
    const before = shown();
    pictures().send([shot()]);
    await settle();
    calls[1].answer({ ok: true, path: POSIX, platform: "linux" });
    await settle();
    await vi.advanceTimersByTimeAsync(IMAGE_SENDING_NOTE_MS * 2);
    expect(shown()).toBe(before);
    // A refusal clears it too, and its sentence takes the line.
    pictures().send([shot()]);
    await settle();
    await vi.advanceTimersByTimeAsync(IMAGE_SENDING_NOTE_MS);
    expect(r.last().sendingImages).toBe(1);
    calls[2].answer({ ok: false, code: "failed" }, 502);
    await settle();
    expect(r.last().sendingImages).toBe(0);
    expect(r.notices).toEqual(["The image couldn’t be sent to studio. Try again."]);
    ctl.dispose();
  });

  it("typing goes on while a picture is on its way, and later pastes wait their turn", async () => {
    const calls = deviceRoute();
    const { r, ctl, s, pictures } = await remoteRig();
    pictures().send([shot("first.png")]);
    pictures().send([shot("second.png")]);
    await settle();
    r.events().onInput("a");
    expect(s.sentBytes(), "nothing is held behind the upload").toEqual(["a"]);
    expect(calls, "one at a time").toHaveLength(1);
    calls[0].answer({ ok: true, path: POSIX, platform: "linux" });
    await settle();
    expect(calls).toHaveLength(2);
    calls[1].answer({ ok: true, path: SECOND, platform: "linux" });
    await settle();
    expect(pastes(s), "in the order they were pasted").toEqual([`'${POSIX}' `, `'${SECOND}' `]);
    ctl.dispose();
  });

  it("closing the pane calls the upload off: nothing is pasted or said after", async () => {
    const calls = deviceRoute({ abortRejects: false });
    const { r, ctl, s, pictures } = await remoteRig();
    pictures().send([shot()]);
    pictures().send([shot()]);
    await settle();
    ctl.dispose();
    expect(calls[0].init.signal?.aborted).toBe(true);
    calls[0].answer({ ok: true, path: POSIX, platform: "linux" });
    await settle();
    await vi.advanceTimersByTimeAsync(IMAGE_SENDING_NOTE_MS);
    expect(calls, "the one queued behind it never goes").toHaveLength(1);
    expect(pastes(s)).toEqual([]);
    expect(r.notices).toEqual([]);
  });

  it("showing another session calls it off: nothing reaches either session, and nothing is said", async () => {
    const calls = deviceRoute({ abortRejects: false });
    const { r, ctl, s, pictures } = await remoteRig();
    pictures().send([shot()]);
    await settle();
    await vi.advanceTimersByTimeAsync(IMAGE_SENDING_NOTE_MS);
    expect(r.last().sendingImages).toBe(1);
    const next = await attach(r, ctl, REMOTE_TWO);
    next.sent.length = 0;
    expect(calls[0].init.signal?.aborted).toBe(true);
    expect(r.last().sendingImages ?? 0, "the note goes with it").toBe(0);
    calls[0].answer({ ok: true, path: POSIX, platform: "linux" });
    await settle();
    expect(pastes(s)).toEqual([]);
    expect(pastes(next), "never into the session shown now").toEqual([]);
    expect(r.notices).toEqual([]);
    ctl.dispose();
  });

  it("pastes only into the pane it was pasted in, whichever pane has the keys by then", async () => {
    const calls = deviceRoute();
    const one = await remoteRig();
    const two = await remoteRig(REMOTE_TWO);
    one.pictures().send([shot()]);
    await settle();
    two.r.terminal().focused = true;
    calls[0].answer({ ok: true, path: POSIX, platform: "linux" });
    await settle();
    expect(pastes(one.s)).toEqual([`'${POSIX}' `]);
    expect(pastes(two.s)).toEqual([]);
    one.ctl.dispose();
    two.ctl.dispose();
  });

  it("Ctrl+V on a Mac with a clipboard the page may not read says to press Cmd+V, and sends the program nothing", async () => {
    deviceRoute();
    const { r, ctl, s, pictures } = await remoteRig();
    pictures().unreadable();
    expect(r.notices).toEqual(["To paste into a session on studio, press ⌘V."]);
    expect(s.sent).toEqual([]);
    ctl.dispose();
  });

  it("a path that arrives while the pane reconnects pastes nothing and says so, with the device's name", async () => {
    const calls = deviceRoute();
    const { r, ctl, s, pictures } = await remoteRig();
    pictures().send([shot()]);
    await settle();
    s.text({ t: "exit", reason: "server-shutdown" });
    expect(r.last().phase).toEqual({ kind: "attaching", reconnect: true });
    calls[0].answer({ ok: true, path: POSIX, platform: "linux" });
    await settle();
    expect(pastes(s)).toEqual([]);
    expect(r.notices).toEqual(["The image reached studio, but this pane wasn’t connected, so nothing was pasted. Paste it again."]);
    ctl.dispose();
  });

  it("a path that arrives after the session ended reopens it and is pasted once it runs", async () => {
    const calls = deviceRoute();
    const { r, ctl, s, pictures } = await remoteRig();
    pictures().send([shot()]);
    await settle();
    s.text({ t: "exit", reason: "ended", atOpen: true });
    expect(r.last().phase).toEqual({ kind: "ended", atOpen: true });
    r.adopt.mockResolvedValueOnce(ticketed("adopted"));
    calls[0].answer({ ok: true, path: POSIX, platform: "linux" });
    await settle();
    expect(r.adopt, "the paste says they mean to work in it").toHaveBeenCalledTimes(1);
    expect(r.notices).toEqual([]);
    const back = r.sockets[1];
    back.open();
    back.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    back.text({ t: "reset", cols: 120, rows: 40 });
    back.binary(enc("RESUMED"));
    r.terminal().parse();
    r.clock.now += 5_000;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pastes(back)).toEqual([`'${POSIX}' `]);
    expect(r.notices).toEqual([]);
    ctl.dispose();
  });

  it("a pane that only watches says it is read-only and sends nothing", async () => {
    const calls = deviceRoute();
    rememberRemotePane(REMOTE.sessionId, { device: "studio", provider: "claude", name: "app", cwd: "/home/ana/app" });
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "session", ref: REMOTE });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: true });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("SEED"));
    r.terminal().parse();
    r.events().imagesElsewhere!()!.send([shot()]);
    await settle();
    expect(r.notices).toEqual(["This session is read-only."]);
    expect(calls).toHaveLength(0);
    expect(pastes(s)).toEqual([]);
    ctl.dispose();
  });

  it("a pane that only watches sends no picture", async () => {
    const calls = deviceRoute();
    rememberRemotePane(REMOTE.sessionId, { device: "studio", provider: "claude", name: "app", cwd: "/home/ana/app" });
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "session", ref: REMOTE });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: true });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("SEED"));
    r.terminal().parse();
    r.events().imagesElsewhere!()!.send([shot()]);
    await settle();
    expect(calls).toHaveLength(0);
    ctl.dispose();
  });
});

// A picture pasted, dropped or read for Ctrl+V on a Claude Code or Codex pane
// on this machine (pane-images.ts): its bytes go to this deck, which keeps
// them, and the path it answers is pasted through the pane's own onPaste,
// quoted for the shell the deck runs its sessions in, never ^V. A refusal is
// said and pastes nothing. A plain shell, opencode and Copilot keep the
// terminal's own ways. mountXterm hands these over (source-pinned below: it
// needs a real xterm); the controller carries them out.
describe("a picture for Claude Code or Codex on this machine", () => {
  const KEPT = "/home/u/.local/share/ccdeck/chat-images/0123456789abcdef0123456789abcdef.png";
  const SECOND = "/home/u/.local/share/ccdeck/chat-images/fedcba9876543210fedcba9876543210.png";
  const WINDOWS = "C:\\Users\\o'neil\\AppData\\Local\\ccdeck\\Data\\chat-images\\0123456789abcdef0123456789abcdef.png";
  const CODEX: SessionRef = { sessionId: "019a2b3c-4d5e-6f70-8192-a3b4c5d6e7aa", provider: "codex", cwd: "/home/u/code/api" };
  const OC: SessionRef = { sessionId: "ses_4b2f9c1a7e3dXk2mQp8R", provider: "opencode", cwd: "/home/u/billing" };
  const shot = (name = "shot.png", type = "image/png") => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, { type });

  interface Call { url: string; init: RequestInit; answer(body: unknown, status?: number): void }
  /** This deck's picture route behind the page's fetch: each answer waits
   *  until the case gives it, and an abort rejects, as a browser's fetch does. */
  function deckRoute() {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit) => new Promise((resolve, reject) => {
      calls.push({
        url, init,
        answer: (body, status = 200) => resolve({ ok: status < 300, status, json: async () => body } as unknown as Response),
      });
      init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })));
    return calls;
  }
  const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };
  const pastes = (s: FakeSocket) => s.sentText().filter(f => f.t === "paste").map(f => f.text as string);

  async function hereRig({ windows = false, ref = REF }: { windows?: boolean; ref?: SessionRef } = {}) {
    const { r, ctl } = rig({ windows });
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const s = await attach(r, ctl, ref);
    s.sent.length = 0;
    return { r, ctl, s, pictures: () => r.events().imagesHere!()! };
  }
  afterEach(() => { vi.unstubAllGlobals(); });

  it("keeps a pasted picture on this deck and pastes its path, POSIX-quoted, never ^V", async () => {
    const calls = deckRoute();
    const { r, ctl, s, pictures } = await hereRig();
    expect(r.events().imagesElsewhere?.(), "not a remote pane").toBeNull();
    const picture = shot();
    pictures().send([picture]);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/terminal/image");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers).toEqual({ "Content-Type": "image/png" });
    expect(calls[0].init.body).toBe(picture);
    expect(pastes(s), "nothing until the deck kept it").toEqual([]);
    calls[0].answer({ ok: true, path: KEPT });
    await settle();
    expect(pastes(s)).toEqual([`'${KEPT}' `]);
    expect(s.sentBytes(), "no ^V: the program may not reach the clipboard holding it").toEqual([]);
    expect(r.terminal().log).toContain("scroll-for-input");
    expect(r.notices).toEqual([]);
    ctl.dispose();
  });

  it("quotes the path the PowerShell way when the deck runs its sessions on Windows, wherever the page is", async () => {
    const calls = deckRoute();
    const { ctl, s, pictures } = await hereRig({ windows: true });
    pictures().send([shot()]);
    await settle();
    calls[0].answer({ ok: true, path: WINDOWS });
    await settle();
    expect(pastes(s)).toEqual([`'${WINDOWS.replace("'", "''")}' `]);
    ctl.dispose();
  });

  it("several pictures go one after another and are pasted together, as a drop of several files is", async () => {
    const calls = deckRoute();
    const { ctl, s, pictures } = await hereRig();
    pictures().send([shot("a.png"), shot("b.png")]);
    await settle();
    expect(calls).toHaveLength(1);
    calls[0].answer({ ok: true, path: KEPT });
    await settle();
    expect(calls).toHaveLength(2);
    expect(pastes(s)).toEqual([]);
    calls[1].answer({ ok: true, path: SECOND });
    await settle();
    expect(pastes(s)).toEqual([`'${KEPT}' '${SECOND}' `]);
    ctl.dispose();
  });

  it("Claude Code and Codex here take pictures, sessions and new launches alike; a plain shell, opencode and Copilot do not", async () => {
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    const takes = () => r.events().imagesHere?.() != null;
    ctl.show({ kind: "session", ref: REF });
    await flush();
    expect(takes(), "a Claude Code session").toBe(true);
    ctl.show({ kind: "session", ref: CODEX });
    await flush();
    expect(takes(), "a Codex session").toBe(true);
    ctl.show({ kind: "launch", agent: "claude", cwd: "/w", key: "pic-1" });
    await flush();
    expect(takes(), "a new Claude Code").toBe(true);
    ctl.show({ kind: "launch", agent: "codex", cwd: "/w", key: "pic-2" });
    await flush();
    expect(takes(), "a new Codex").toBe(true);
    ctl.show({ kind: "launch", agent: "shell", cwd: "/w", key: "pic-3" });
    await flush();
    expect(takes(), "a plain shell keeps ^V and the dropped path").toBe(false);
    ctl.show({ kind: "session", ref: OC });
    await flush();
    expect(takes(), "opencode").toBe(false);
    ctl.dispose();
  });

  it("a refusal says why in this machine's words, and sends nothing", async () => {
    const calls = deckRoute();
    const { r, ctl, s, pictures } = await hereRig();
    pictures().send([shot("notes.pdf", "application/pdf")]);
    pictures().send(Array.from({ length: 11 }, (_, i) => shot(`${i}.png`)));
    await settle();
    expect(r.notices).toEqual([
      "Only PNG, JPEG, GIF and WebP images can be pasted into a session.",
      "Up to 10 images can be pasted at once.",
    ]);
    expect(calls).toHaveLength(0);
    expect(pastes(s)).toEqual([]);
    expect(s.sentBytes()).toEqual([]);
    ctl.dispose();
  });

  it("a picture the deck could not keep pastes nothing and says so", async () => {
    const calls = deckRoute();
    const { r, ctl, s, pictures } = await hereRig();
    pictures().send([shot()]);
    await settle();
    calls[0].answer({ ok: false, code: "failed" }, 500);
    await settle();
    expect(r.notices).toEqual(["The image couldn’t be saved for the session. Try again."]);
    expect(pastes(s)).toEqual([]);
    expect(s.sentBytes()).toEqual([]);
    ctl.dispose();
  });

  it("a path that arrives while the pane reconnects pastes nothing and says so", async () => {
    const calls = deckRoute();
    const { r, ctl, s, pictures } = await hereRig();
    pictures().send([shot()]);
    await settle();
    s.text({ t: "exit", reason: "server-shutdown" });
    expect(r.last().phase).toEqual({ kind: "attaching", reconnect: true });
    calls[0].answer({ ok: true, path: KEPT });
    await settle();
    expect(pastes(s)).toEqual([]);
    expect(r.notices).toEqual(["The image was saved, but this pane wasn’t connected, so nothing was pasted. Paste it again."]);
    ctl.dispose();
  });

  it("showing another session calls it off: nothing reaches either session, and nothing is said", async () => {
    const calls = deckRoute();
    const { r, ctl, s, pictures } = await hereRig();
    pictures().send([shot()]);
    await settle();
    ctl.show({ kind: "session", ref: OTHER });
    await settle();
    expect(calls[0].init.signal?.aborted, "the upload is called off").toBe(true);
    calls[0].answer({ ok: true, path: KEPT });
    await settle();
    for (const socket of r.sockets) expect(pastes(socket)).toEqual([]);
    expect(pastes(s)).toEqual([]);
    expect(r.notices).toEqual([]);
    ctl.dispose();
  });

  it("a pane that only watches says it is read-only and sends nothing", async () => {
    const calls = deckRoute();
    const { r, ctl } = rig();
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "session", ref: REF });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: true });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("SEED"));
    r.terminal().parse();
    r.events().imagesHere!()!.send([shot()]);
    await settle();
    expect(r.notices).toEqual(["This session is read-only."]);
    expect(calls).toHaveLength(0);
    expect(pastes(s)).toEqual([]);
    ctl.dispose();
  });

  it("mountXterm hands a Claude Code or Codex pane its pictures, and keeps ^V and the dropped path for the rest", () => {
    // Source-pinned: these listeners need a real xterm.
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../use-terminal-session.ts"), "utf8");
    const pasteListener = src.slice(src.indexOf("const onPaste = (e: ClipboardEvent) => {"), src.indexOf('host.addEventListener("paste", onPaste, true);'));
    expect(pasteListener, "a paste of pictures the deck keeps goes up; anything else is ^V, as before")
      .toMatch(/const here = events\.imagesHere\?\.\(\);\s*const pictures = here \|\| elsewhere \? pastedImages\(e\.clipboardData\) : \[\];[\s\S]*?if \(elsewhere && picturesOnly\(pictures\)\) elsewhere\.send\(pictures\);\s*else if \(here && picturesOnly\(pictures\)\) here\.send\(pictures\);\s*else events\.onInput\(CTRL_V\);/);
    const drop = src.slice(src.indexOf("const onDrop = (event: DragEvent) => {"), src.indexOf('host.addEventListener("dragover", onDragOver, true);'));
    expect(drop, "the desktop app's real paths first, then pictures the deck keeps, then the notice")
      .toMatch(/const text = event\.dataTransfer && fileDropText\(event\.dataTransfer\);\s*if \(text\) \{[\s\S]*?events\.onPaste\(text\);\s*return;\s*\}[\s\S]*?const here = events\.imagesHere\?\.\(\);[\s\S]*?if \(here && picturesOnly\(files\)\) \{[\s\S]*?here\.send\(files\);\s*return;\s*\}\s*events\.onFileDropUnavailable\?\.\(\);/);
    const ctrlV = src.slice(src.indexOf("const ctrlVElsewhere = () => {"), src.indexOf("term.attachCustomKeyEventHandler(e => {"));
    expect(ctrlV, "Ctrl+V on a Mac: a picture read off the clipboard is kept, an unreadable clipboard is still ^V")
      .toMatch(/const here = events\.imagesHere\?\.\(\);\s*if \(!here\) return undefined;\s*return \{\s*sendImages: \(images: Blob\[\]\) => \{ term\.scrollToBottom\(\); here\.send\(images\); \},\s*unreadable: \(\) => \{ term\.scrollToBottom\(\); events\.onInput\(CTRL_V\); \},\s*\};/);
  });
});

// A plain terminal into which ccdeck typed `ssh <device>` (terminal-typed.ts):
// the program in it runs on that device and would read ITS clipboard, so a
// picture pasted, read for Ctrl+V on a Mac or dropped goes to the device as a
// remote session's does (remote-image.ts), and the path it answers is pasted.
// Text, other files and a terminal that reaches no device stay as they were.
describe("a picture for a terminal that reaches a device over ssh", () => {
  const POSIX = "/home/ana/.local/share/ccdeck/chat-images/0123456789abcdef0123456789abcdef.png";
  const shot = (name = "shot.png", type = "image/png") => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, { type });
  const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };
  const pastes = (s: FakeSocket) => s.sentText().filter(f => f.t === "paste").map(f => f.text as string);
  const listed = (loaded: boolean, devices: { id: string; name: string }[]) => {
    const real = devicesStore().getSnapshot();
    vi.spyOn(devicesStore(), "getSnapshot").mockReturnValue({ ...real, loaded, devices: devices as never });
  };
  afterEach(() => { vi.restoreAllMocks(); });

  async function shellRig(key: string) {
    const toDevice = vi.fn(async (_id: string, _images: readonly Blob[], _o?: unknown) => ({ ok: true as const, paste: `'${POSIX}' ` }));
    const { r, ctl } = rig();
    (r.deps.api as { imagesToDevice?: unknown }).imagesToDevice = toDevice;
    ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
    await flush();
    ctl.show({ kind: "launch", agent: "shell", cwd: "/home/u", key });
    await flush();
    const s = r.sockets[0];
    s.open();
    s.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    s.text({ t: "reset", cols: 120, rows: 40 });
    s.binary(enc("$ "));
    r.terminal().parse();
    s.sent.length = 0;
    return { r, ctl, s, toDevice };
  }

  it("a pasted picture goes to the device the terminal reaches, by its id, and the answered path is pasted, never ^V", async () => {
    nameTerminal("ssh-1", "studio", "dev-9");
    listed(true, [{ id: "dev-9", name: "studio" }]);
    const { r, ctl, s, toDevice } = await shellRig("ssh-1");
    const picture = shot();
    const way = r.events().imagesElsewhere!()!;
    expect(way.shell, "a plain shell for anything but a picture").toBe(true);
    way.send([picture]);
    await settle();
    expect(toDevice).toHaveBeenCalledTimes(1);
    expect(toDevice.mock.calls[0][0]).toBe("dev-9");
    expect(toDevice.mock.calls[0][1]).toEqual([picture]);
    expect(toDevice.mock.calls[0][2]).toMatchObject({ device: "studio" });
    expect(pastes(s)).toEqual([`'${POSIX}' `]);
    expect(s.sentBytes()).toEqual([]);
    expect(r.notices).toEqual([]);
    ctl.dispose();
  });

  it("a picture read for Ctrl+V on a Mac, and a dropped picture, take the same way; an unreadable clipboard is said, not ^V", async () => {
    nameTerminal("ssh-2", "studio", "dev-9");
    listed(true, [{ id: "dev-9", name: "studio" }]);
    const { r, ctl, s, toDevice } = await shellRig("ssh-2");
    const way = r.events().imagesElsewhere!()!;
    const picture = shot("cmdv.png");
    const sendCtrlV = vi.fn();
    const sendText = vi.fn();
    const done = await pasteOnCtrlV({
      desktopPaste: async () => false,
      readClipboard: async () => ({ text: "", image: true, images: [picture] }),
      sendText, sendCtrlV,
      elsewhere: { sendImages: images => way.send(images), unreadable: () => way.unreadable() },
    });
    await settle();
    expect(done).toBe("image");
    expect(toDevice).toHaveBeenCalledTimes(1);
    expect(toDevice.mock.calls[0][0]).toBe("dev-9");
    expect(pastes(s)).toEqual([`'${POSIX}' `]);
    const dropped = shot("drop.png");
    way.send([dropped]);
    await settle();
    expect(toDevice).toHaveBeenCalledTimes(2);
    expect(toDevice.mock.calls[1][1]).toEqual([dropped]);
    const unreadable = await pasteOnCtrlV({
      desktopPaste: async () => false, readClipboard: async () => null, sendText, sendCtrlV,
      elsewhere: { sendImages: images => way.send(images), unreadable: () => way.unreadable() },
    });
    expect(unreadable).toBe("unreadable");
    expect(sendCtrlV).not.toHaveBeenCalled();
    expect(r.notices).toEqual(["To paste into a session on studio, press ⌘V."]);
    ctl.dispose();
  });

  it("a refusal there is said in the pane's notice line, as a remote session's is, and nothing is pasted", async () => {
    nameTerminal("ssh-3", "studio", "dev-9");
    listed(true, [{ id: "dev-9", name: "studio" }]);
    const { r, ctl, s } = await shellRig("ssh-3");
    (r.deps.api as { imagesToDevice?: unknown }).imagesToDevice = async () => ({ ok: false, code: "version_too_old", message: "Update ccdeck on studio to paste images there." });
    r.events().imagesElsewhere!()!.send([shot()]);
    await settle();
    expect(r.notices).toEqual(["Update ccdeck on studio to paste images there."]);
    expect(pastes(s)).toEqual([]);
    ctl.dispose();
  });

  it("an entry saved before the id was kept finds its device by name", async () => {
    nameTerminal("ssh-4", "studio");
    listed(true, [{ id: "dev-3", name: "other" }, { id: "dev-9", name: "studio" }]);
    const { r, ctl, toDevice } = await shellRig("ssh-4");
    r.events().imagesElsewhere!()!.send([shot()]);
    await settle();
    expect(toDevice.mock.calls[0][0]).toBe("dev-9");
    ctl.dispose();
  });

  it("a terminal whose device left the Devices list says so, sends nothing and pastes nothing", async () => {
    nameTerminal("ssh-5", "studio", "dev-9");
    nameTerminal("ssh-6", "studio");
    listed(true, [{ id: "dev-3", name: "other" }]);
    for (const key of ["ssh-5", "ssh-6"]) {
      const { r, ctl, s, toDevice } = await shellRig(key);
      const way = r.events().imagesElsewhere!()!;
      expect(way.shell).toBe(true);
      way.send([shot()]);
      way.unreadable();
      await settle();
      expect(toDevice).not.toHaveBeenCalled();
      expect(r.notices).toEqual(Array(2).fill("studio is no longer in your Devices list, so the image wasn’t sent. Nothing was pasted."));
      expect(pastes(s)).toEqual([]);
      expect(s.sentBytes()).toEqual([]);
      ctl.dispose();
    }
  });

  it("a terminal that reaches no device keeps ^V: it has no way for pictures, here or elsewhere", async () => {
    const { r, ctl } = await shellRig("plain-1");
    expect(r.events().imagesElsewhere?.()).toBeNull();
    expect(r.events().imagesHere?.()).toBeNull();
    ctl.dispose();
  });

  // CCD-26: Redraw, in the pane's ⋯ menu.
  describe("redraw: one terminal attaches again for a fresh screen", () => {
    it("attaches again with a new ticket, keeps the frame until the seed, and sends the program nothing", async () => {
      const { r, ctl } = rig();
      ctl.resize(120, 40, false);
      ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
      await flush();
      const first = await attach(r, ctl);
      expect(r.last().phase.kind).toBe("live");
      const resets = r.terminal().log.filter(l => l === "reset").length;
      const sentBefore = first.sent.length;

      ctl.redraw();
      expect(r.last().phase, "the frame stays up while it attaches").toEqual({ kind: "attaching", reconnect: true });
      expect(first.closedWith, "the old view is let go").toEqual([1000]);
      await flush();
      expect(r.open).toHaveBeenCalledTimes(2);
      const second = r.sockets[1];
      expect(second.url, "a fresh ticket").toMatch(/ticket=t2$/);
      expect(r.terminal().log.filter(l => l === "reset"), "nothing is cleared before the seed").toHaveLength(resets);

      second.open();
      second.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
      second.text({ t: "reset", cols: 120, rows: 40 });
      second.binary(enc("FRESH"));
      r.terminal().parse();
      expect(r.terminal().log.filter(l => l === "reset"), "the seed resets xterm and draws the screen tmux holds").toHaveLength(resets + 1);
      expect(r.terminal().log).toContain(`write ${JSON.stringify("FRESH")}`);
      expect(r.last().phase.kind).toBe("live");

      // No key, paste or byte went to the program on either connection, no claim either.
      expect(first.sent.length).toBe(sentBefore);
      for (const s of [first, second]) {
        expect(s.sentBytes()).toEqual([]);
        expect(s.sentText().filter(m => m.t !== "size" && m.t !== "colours" && m.t !== "ack")).toEqual([]);
      }
      ctl.dispose();
    });

    it("works for a plain terminal too: the same shell is reached again by its key, never a second one", async () => {
      const { r, ctl, s } = await shellRig("plain-redraw");
      const launches = r.launch.mock.calls.length;
      ctl.redraw();
      await flush();
      expect(r.launch.mock.calls.length, "asks for the shell its key started").toBe(launches + 1);
      expect(r.launch.mock.calls[launches]![0]).toMatchObject({ agent: "shell", key: "plain-redraw" });
      expect(s.sentBytes()).toEqual([]);
      ctl.dispose();
    });

    it("does nothing for a pane that is not live: an ended one, an empty one, or one still attaching", async () => {
      const { r, ctl } = rig();
      ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
      await flush();
      ctl.redraw();
      await flush();
      expect(r.open, "empty").not.toHaveBeenCalled();
      const s = await attach(r, ctl);
      s.text({ t: "exit", reason: "ended" });
      expect(r.last().phase).toEqual({ kind: "ended" });
      ctl.redraw();
      await flush();
      expect(r.open, "an ended session is not attached again").toHaveBeenCalledTimes(1);
      expect(r.last().phase).toEqual({ kind: "ended" });
      ctl.dispose();
    });

    it("touches that terminal only: another pane's connection is not closed, reopened or written to", async () => {
      const a = rig();
      const b = rig();
      for (const x of [a, b]) { x.ctl.resize(120, 40, false); x.ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" }); await flush(); }
      const sa = await attach(a.r, a.ctl);
      const sb = await attach(b.r, b.ctl, OTHER);
      const bSent = sb.sent.length;
      a.ctl.redraw();
      await flush();
      expect(a.r.open).toHaveBeenCalledTimes(2);
      expect(b.r.open).toHaveBeenCalledTimes(1);
      expect(sb.closedWith).toEqual([]);
      expect(sb.sent.length).toBe(bSent);
      expect(b.r.last().phase.kind).toBe("live");
      expect(sa.closedWith).toEqual([1000]);
      a.ctl.dispose();
      b.ctl.dispose();
    });

    it("is also on the hook's view, so the pane's menu can call it", () => {
      const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../use-terminal-session.ts"), "utf8");
      expect(src).toContain("const redraw = useCallback(() => controller.current?.redraw(), []);");
      expect(src).toMatch(/\.\.\.snapshot, hostRef, adopt, restartWith, retry, redraw,/);
    });
  });

  // CCD-26: two views of one session. The deck takes the pane's size for the
  // view that sends input, so an automatic focus-out report from the view the
  // pane is NOT fitted to (its window lost focus; nobody typed in it) tugged
  // the size away from the view in use, one flip per window switch.
  describe("an idle view's focus-out report never takes the pane's size back", () => {
    const FOCUS_OUT = "\x1b[O";
    const FOCUS_IN = "\x1b[I";
    async function twoViews() {
      const { r, ctl } = rig();
      ctl.resize(120, 40, false);
      ctl.mount(HOST, { theme: THEME, fontFamily: "monospace" });
      await flush();
      const s = await attach(r, ctl);
      s.sent.length = 0;
      return { r, ctl, s };
    }
    const asBytes = (s: FakeSocket) => s.sentBytes();

    it("drops the report while the pane is at another view's size, and sends it again once the pane is this view's", async () => {
      const { r, ctl, s } = await twoViews();
      // The other view took the pane: this view is told its size.
      s.text({ t: "size", cols: 132, rows: 43 });
      r.terminal().parse();
      expect(r.terminal().cols).toBe(132);
      r.events().onInput(FOCUS_OUT);
      expect(asBytes(s), "an automatic report from the idle view is not input").toEqual([]);
      // The pane comes back to this view's size (it was typed in, or claimed).
      s.text({ t: "size", cols: 120, rows: 40 });
      r.terminal().parse();
      r.events().onInput(FOCUS_OUT);
      expect(asBytes(s)).toEqual([FOCUS_OUT]);
      ctl.dispose();
    });

    it("still sends what is typed or pasted from an idle view, and the focus-in that comes with its claim", async () => {
      const { r, ctl, s } = await twoViews();
      s.text({ t: "size", cols: 132, rows: 43 });
      r.terminal().parse();
      r.events().onInput("a");
      r.events().onInput(FOCUS_IN);
      expect(asBytes(s)).toEqual(["a", FOCUS_IN]);
      ctl.dispose();
    });

    it("a view that owns the pane keeps sending its focus-out report to the program", async () => {
      const { r, ctl, s } = await twoViews();
      r.events().onInput(FOCUS_OUT);
      expect(asBytes(s)).toEqual([FOCUS_OUT]);
      ctl.dispose();
    });
  });

  it("mountXterm sends only pictures to the device; text and other files go the terminal's own way", () => {
    // Source-pinned: these listeners need a real xterm.
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../use-terminal-session.ts"), "utf8");
    const pasteListener = src.slice(src.indexOf("const onPaste = (e: ClipboardEvent) => {"), src.indexOf('host.addEventListener("paste", onPaste, true);'));
    // A text paste never reaches the pictures: they are asked for only when the clipboard has no text.
    expect(pasteListener).toMatch(/if \(!text\) \{[\s\S]*?if \(elsewhere && picturesOnly\(pictures\)\) elsewhere\.send\(pictures\);[\s\S]*?else events\.onInput\(CTRL_V\);[\s\S]*?\}\s*return;\s*\}\s*\/\/ Back to where the paste lands[\s\S]*?events\.onPaste\(text\);/);
    const drop = src.slice(src.indexOf("const onDrop = (event: DragEvent) => {"), src.indexOf('host.addEventListener("dragover", onDragOver, true);'));
    expect(drop, "a picture before the desktop app's local paths; other files fall through to them").toMatch(/!elsewhere\.shell \|\| picturesOnly\([\s\S]*?const text = event\.dataTransfer && fileDropText/);
  });
});
