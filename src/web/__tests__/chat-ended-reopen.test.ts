// Chat never looks live over a session that is not running.
//
// A session killed mid-turn sends no Stop, so the board went on saying
// "working", and in Chat — where the pane's state card is not drawn — nothing
// said the session was gone but a line under the box: "Not connected. Open
// Term." Now Chat tells the same truth as Term: the header says ended and
// offers Reopen here (Reopening… while it works), the box says the session is
// not running and that Send reopens it, and Send does: the session comes back
// as Reopen here brings it, and the message goes once it has settled. One
// that does not come back sends nothing, keeps the draft, and the pane says
// why.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { all, mount, one, textOf } from "./fake-react";
import { ASSUMED_CELL, stageGeometry } from "../stage-geometry";
import TerminalStage, { type TerminalStageProps } from "../components/terminal/TerminalStage";
import StageHeader from "../components/terminal/StageHeader";
import KeysBar from "../components/terminal/KeysBar";
import ChatComposer, { type ChatComposerProps, type ChatSendResult } from "../components/chat/ChatComposer";
import { ChatComposerSlot } from "../use-screens";
import type { StagePhase } from "../components/terminal/stage-model";
import { forgetDraftsForTest } from "../chat-drafts";
import { setLanguage } from "../i18n";
import { en } from "../i18n/en";

const held = vi.hoisted(() => ({
  subject: "session:a", phase: { kind: "live", sizeOwner: "dock", readOnly: false } as StagePhase,
  sendPrompt: vi.fn(() => "sent"), sendAsk: vi.fn(async () => "sent"), adopt: vi.fn(),
  reopenToSend: vi.fn(async () => true),
  focus: vi.fn(), release: vi.fn(),
  transcript: [] as { working: boolean }[],
}));
vi.mock("react", async () => (await import("./fake-react")).react);
vi.mock("../use-terminal-session", async importOriginal => ({
  ...await importOriginal<typeof import("../use-terminal-session")>(),
  useTerminalSession: () => ({
    subject: held.subject, phase: held.phase, keysOwner: "board", streaming: false,
    hostRef: { current: null }, sendPrompt: held.sendPrompt, sendAsk: held.sendAsk, focus: held.focus,
    release: held.release, adopt: held.adopt, retry: vi.fn(), type: vi.fn(), press: vi.fn(), holdsFocus: () => false,
    reopenToSend: held.reopenToSend,
  }),
}));
vi.mock("../use-screens", async importOriginal => ({
  ...await importOriginal<typeof import("../use-screens")>(),
  useScreenFlags: () => ({ chat: true, decision: false }),
}));
vi.mock("../use-session-transcript", async importOriginal => ({
  ...await importOriginal<typeof import("../use-session-transcript")>(),
  useSessionTranscript: (input: { working: boolean }) => { held.transcript.push(input); return { state: "ready", turns: [] }; },
}));

const GONE: StagePhase = { kind: "not-attachable", target: { kind: "gone", label: "This session has ended.", adoptable: true }, stillRunning: false, busy: false };

beforeEach(() => {
  setLanguage("en");
  held.subject = "session:a";
  held.phase = { kind: "live", sizeOwner: "dock", readOnly: false };
  held.sendPrompt.mockReset().mockReturnValue("sent");
  held.adopt.mockReset();
  held.reopenToSend.mockReset().mockResolvedValue(true);
  held.transcript = [];
  forgetDraftsForTest();
});
afterEach(() => { delete (globalThis as Record<string, unknown>).document; });

/** The stage for session `a`, which the board last heard working. */
function props(state: "working" | "idle" = "working"): TerminalStageProps {
  return {
    show: { kind: "session", session: {
      ref: { sessionId: "a", provider: "claude", cwd: "/demo" }, name: "a",
      status: { state, phrase: state, emphasis: "", tool: state === "working" ? "Bash" : null, arg: null },
      context: null, hue: 1,
    } },
    geometry: stageGeometry({ appW: 1200, bodyH: 700, cellW: 8, cellH: 18, expanded: false, narrow: false, storedCols: null, fill: true }),
    cell: ASSUMED_CELL, readToken: () => "", expanded: false, firstRun: false, asksWaiting: false,
    onClose: vi.fn(), onToggleExpand: vi.fn(), onFirstRunDone: vi.fn(), onNewSession: vi.fn(), onCols: vi.fn(), onColsReset: vi.fn(),
    onWantKeys: vi.fn(),
  } as TerminalStageProps;
}
/** A desktop page: the keys bar is out in the window's status bar, so the
 *  end action is drawn in the pane's header. */
function desktop() {
  const slot = { id: "ccdeck-stage-status" };
  (globalThis as Record<string, unknown>).document = { body: {}, activeElement: null, getElementById: (id: string) => (id === slot.id ? slot : null) };
}
type View = ReturnType<typeof mount<TerminalStageProps>>;
const header = (view: View) => one(view.tree, el => el.type === StageHeader)!.props as Record<string, any>;
const toChat = (view: View) => (header(view).view as { onChange(next: string): void }).onChange("chat");
function composer(view: View): ChatComposerProps {
  const bar = one(view.tree, el => el.type === KeysBar)!;
  const input = bar.props.composer as ReactElement<ChatComposerProps>;
  expect(input.type).toBe(ChatComposerSlot);
  return input.props;
}

describe("Chat over a session that runs nowhere", () => {
  it("says ended in the header, whatever the board last heard, and offers Reopen here there", () => {
    desktop();
    held.phase = GONE;
    const p = props("working");
    const view = mount(TerminalStage, p); toChat(view);
    expect(header(view).status).toEqual({ state: "ended", phrase: "ended" });
    expect(header(view).end).toMatchObject({ action: "Reopen here" });
    header(view).end.onAction();
    expect(held.adopt, "the same Reopen here").toHaveBeenCalledTimes(1);
    expect(p.onWantKeys, "it stays Chat: asking for the keys would bring Term").not.toHaveBeenCalled();
    expect((header(view).view as { current: string }).current).toBe("chat");
    view.unmount();
  });

  it("offers it only in Chat: in Term the card has the button", () => {
    desktop();
    held.phase = GONE;
    const view = mount(TerminalStage, props("working"));
    expect(header(view).end ?? null).toBeNull();
    view.unmount();
  });

  it("says Reopening… in the header and under the box while it comes back", () => {
    desktop();
    held.phase = { ...GONE, busy: true } as StagePhase;
    const view = mount(TerminalStage, props("working")); toChat(view);
    expect(header(view).end).toMatchObject({ action: "Reopening…", busy: true });
    expect(composer(view).unavailable).toBe("Reopening…");
    expect(composer(view).reopen).toBeUndefined();
    view.unmount();
  });

  it("lets Send reopen it, saying so under the box, then sends once it is back", async () => {
    held.phase = GONE;
    const view = mount(TerminalStage, props("working")); toChat(view);
    const c = composer(view);
    expect(c.unavailable, "Send is not blocked").toBeUndefined();
    expect(c.reopen?.note).toBe(en["board.chat.reopen.note"]);
    expect(c.reopen?.busy).toBe("Reopening…");
    expect(await c.reopen!.send("carry on", [])).toBe("sent");
    expect(held.reopenToSend).toHaveBeenCalledWith("session:a");
    expect(held.sendPrompt).toHaveBeenCalledWith("carry on", "session:a");
    view.unmount();
  });

  it("sends nothing when it did not come back: the draft stays", async () => {
    held.phase = GONE;
    held.reopenToSend.mockResolvedValue(false);
    const view = mount(TerminalStage, props("working")); toChat(view);
    expect(await composer(view).reopen!.send("carry on", [])).toBe("unavailable");
    expect(held.sendPrompt).not.toHaveBeenCalled();
    view.unmount();
  });

  it.each<[string, StagePhase]>([
    ["a dead pane opened for its last frame", { kind: "ended", atOpen: true }],
    ["an ending this pane watched", { kind: "ended" }],
  ])("lets Send reopen %s too", (_name, phase) => {
    held.phase = phase;
    const view = mount(TerminalStage, props("idle")); toChat(view);
    expect(composer(view).reopen).toBeDefined();
    view.unmount();
  });

  it.each<[string, StagePhase]>([
    ["a reopen that could not resume", { kind: "ended", unresumed: true }],
    ["a folder that is gone", { kind: "folder-gone", code: "folder-missing", cwd: "/demo", agent: "claude" } as StagePhase],
    ["a refused reopen", { kind: "error", message: "refused", reopen: true }],
    ["a session running elsewhere", { kind: "not-attachable", target: { kind: "C", label: "elsewhere", adoptable: true }, stillRunning: true, busy: false }],
  ])("leaves Send blocked over %s: Term says why", (_name, phase) => {
    held.phase = phase;
    const view = mount(TerminalStage, props("idle")); toChat(view);
    expect(composer(view).reopen).toBeUndefined();
    expect(composer(view).unavailable).toBeTruthy();
    view.unmount();
  });

  it.each<[string, StagePhase]>([
    ["gone", GONE],
    ["ended in the pane", { kind: "ended" }],
    ["refused on a reopen", { kind: "error", message: "refused", reopen: true }],
    ["without its folder", { kind: "folder-gone", code: "folder-missing", cwd: "/demo", agent: "claude" } as StagePhase],
  ])("never reads the conversation as still working when the session is %s", (_name, phase) => {
    held.phase = phase;
    const view = mount(TerminalStage, props("working")); toChat(view);
    expect(held.transcript.at(-1)?.working, "no \"still working\" divider, no working-pace polling").toBe(false);
    view.unmount();
  });

  it("reads it as working while the session runs and the board says so", () => {
    const view = mount(TerminalStage, props("working")); toChat(view);
    expect(held.transcript.at(-1)?.working).toBe(true);
    view.unmount();
  });

  it("keeps the live session's composer exactly as it was", () => {
    const view = mount(TerminalStage, props("idle")); toChat(view);
    expect(composer(view).reopen).toBeUndefined();
    expect(composer(view).unavailable).toBeUndefined();
    view.unmount();
  });
});

describe("the box, when Send reopens the session", () => {
  function rig(send: (text: string, images: readonly unknown[]) => Promise<ChatSendResult>) {
    const onSend = vi.fn<ChatComposerProps["onSend"]>(() => "sent");
    const onChange = vi.fn((value: string) => { p = { ...p, value }; view.rerender(p); });
    const reopen = { note: en["board.chat.reopen.note"], busy: "Reopening…", send: vi.fn(send) };
    let p: ChatComposerProps = { value: "carry on", onSend, onChange, reopen };
    const view = mount(ChatComposer, p);
    const el = (type: string) => one(view.tree, e => e.type === type)!;
    return {
      view, onSend, onChange, reopen,
      submit() { (el("form").props.onSubmit as (e: unknown) => void)({ preventDefault: vi.fn() }); },
      status: () => one(view.tree, e => e.props.role === "status")!,
      textarea: () => el("textarea"),
      send: () => one(view.tree, e => e.props.type === "submit")!,
    };
  }

  it("says the session is not running, with Send enabled and no Show Term", () => {
    const r = rig(async () => "sent");
    expect(textOf(r.status())).toBe(en["board.chat.reopen.note"]);
    expect(r.status().props["data-result"]).toBe("not-running");
    expect(r.send().props.disabled).toBe(false);
    expect(all(r.view.tree, e => e.props.className === "chat-composer-term")).toHaveLength(0);
    r.view.unmount();
  });

  it("holds the box, saying Reopening…, until the message went; then clears it", async () => {
    let done!: (r: ChatSendResult) => void;
    const r = rig(() => new Promise(res => { done = res; }));
    r.submit();
    r.submit();
    expect(r.reopen.send, "one send at a time").toHaveBeenCalledTimes(1);
    expect(r.onSend, "never the plain send").not.toHaveBeenCalled();
    expect(textOf(r.status())).toBe("Reopening…");
    expect(r.status().props["data-result"]).toBe("reopening");
    expect(r.textarea().props.readOnly).toBe(true);
    expect(r.textarea().props["aria-busy"]).toBe(true);
    expect(r.send().props.disabled, "busy is aria-busy, never disabled").toBe(false);
    done("sent");
    await Promise.resolve(); await Promise.resolve();
    expect(r.onChange).toHaveBeenCalledWith("");
    r.view.unmount();
  });

  it("keeps the draft when it did not come back, and says check Term", async () => {
    const r = rig(async () => "unavailable");
    r.submit();
    await Promise.resolve(); await Promise.resolve();
    expect(r.onChange).not.toHaveBeenCalled();
    expect(r.textarea().props.value).toBe("carry on");
    expect(textOf(r.status())).toBe(en["board.chat.composer.unavailable"]);
    r.view.unmount();
  });
});
