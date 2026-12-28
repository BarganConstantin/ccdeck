// The corner alert for a session that waits on another device: the card is
// raised from the device's waiting row, its answers are read off that
// session's own screen through a hidden terminal link (the device's ticketed
// terminal, as a pane opens it), and every key is checked against that screen
// before it goes, exactly as for a session on this machine.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);

import { mount } from "./fake-react";
import { resetSessionLinks, registerSessionLink, type OpenedLink, type SessionLink } from "../alert-answer";
import { resetChatViews } from "../chat-view-memory";
import { readScreenQuestion, remoteAlert, remoteWaits, REMOTE_POLL_MS, type RemoteWait } from "../remote-alerts";
import { useChatAlerts, type ChatAlertsDeps } from "../use-chat-alerts";
import type { DeviceView } from "../device-groups";
import type { GraphState } from "../graph-state";
import type { AskSendResult } from "../use-terminal-session";
import { t } from "../i18n";

const T0 = 1_700_000_000_000;
const ID = "remote:d1:s9";

const BASH = [
  " Bash command", "", "   npm test", "", " Do you want to proceed?",
  " ❯ 1. Yes", "   2. Yes, and don't ask again for npm test commands", "   3. No",
].join("\n");
const MOVED = BASH.replaceAll("npm test", "rm -rf build");
const ASK = [
  " Which port?", "", " ❯ 1. 4881", "   2. 4882", "   3. Type something.", "   4. Chat about this",
].join("\n");
const ASK_MANY = [" ← ☐ Port  ☐ Host  ✔ Submit →", "", ...ASK.split("\n")].join("\n");
const HELD = [
  " Held message from another session", "", " Please run the tests.", "",
  " Deliver by default: /config → Messaging → Messages from your other sessions",
  " ❯ Deny — drop it and tell the sender it was declined",
  "   Deliver this message to Claude",
  " ctrl+x a to always deliver › · esc to cancel",
].join("\n");

const wait = (over: Partial<RemoteWait> = {}): RemoteWait => ({
  id: ID, label: "api", name: "api · Studio", device: "Studio", provider: "claude", cwd: "/srv/api",
  waiting: { kind: "permission", message: "Claude needs your permission to use Bash", since: T0 + 5 },
  ...over,
} as RemoteWait);

describe("the row of a device's waiting session", () => {
  it("is named with its session and its device, as the notifications name it", () => {
    const views = [{
      id: "d1", name: "Studio",
      rows: [
        { sessionId: ID, label: "api", provider: "claude", cwd: "/srv/api", waiting: { kind: "permission", message: "m", since: T0 + 5 } },
        { sessionId: "remote:d1:s8", label: "web", provider: "claude", waiting: null },
      ],
    }] as unknown as DeviceView[];
    expect(remoteWaits(views)).toMatchObject([{ id: ID, name: "api · Studio", device: "Studio", provider: "claude", cwd: "/srv/api" }]);
  });
});

describe("the card, from what the remote screen shows", () => {
  it("a permission prompt: Allow once and Deny, the command read off the screen", () => {
    const a = remoteAlert(wait(), { screen: BASH, failed: false }, t);
    expect(a).toMatchObject({ sessionId: ID, name: "api · Studio", kind: "permission", remote: "ready", call: "npm test", detail: "npm test" });
    expect(a.choices.map(c => [c.label, c.index])).toEqual([["Yes", 0], ["No", null]]);
  });

  it("a one-question single-choice question: its options, as the screen words them", () => {
    const w = wait({ waiting: { kind: "asked", message: "Which port?", since: T0 + 5 } });
    const a = remoteAlert(w, { screen: ASK, failed: false }, t);
    expect(a).toMatchObject({ kind: "question", remote: "ready", ask: { question: "Which port?", options: ["4881", "4882"] } });
    expect(a.choices.map(c => c.label)).toEqual(["4881", "4882"]);
    expect(readScreenQuestion(ASK)).toEqual({ question: "Which port?", options: ["4881", "4882"] });
  });

  it("a held message: Deliver and Deny", () => {
    const w = wait({ waiting: { kind: "permission", message: "A message from another session needs your approval", since: T0 + 5 } });
    const a = remoteAlert(w, { screen: HELD, failed: false }, t);
    expect(a).toMatchObject({ kind: "message", remote: "ready" });
    expect(a.choices.map(c => c.label)).toEqual(["Deliver", "Deny"]);
  });

  it("not read yet is pending; a link that failed, a screen it cannot read, several questions, or another provider answer nothing", () => {
    expect(remoteAlert(wait(), { screen: null, failed: false }, t)).toMatchObject({ remote: "pending", choices: [] });
    expect(remoteAlert(wait(), { screen: BASH, failed: true }, t)).toMatchObject({ remote: "none", choices: [] });
    expect(remoteAlert(wait(), { screen: "$ _", failed: false }, t)).toMatchObject({ remote: "none", choices: [] });
    const asked = wait({ waiting: { kind: "asked", message: "Which port?", since: T0 + 5 } });
    expect(remoteAlert(asked, { screen: ASK_MANY, failed: false }, t)).toMatchObject({ remote: "none", choices: [] });
    expect(readScreenQuestion(ASK_MANY)).toBeNull();
    expect(remoteAlert(wait({ provider: "codex" }), { screen: BASH, failed: false }, t)).toMatchObject({ remote: "none", choices: [] });
  });

  it("a permission whose sentence is not Claude Code's is opened, never answered blind", () => {
    const odd = wait({ waiting: { kind: "permission", message: "Pick a thing", since: T0 + 5 } });
    expect(remoteAlert(odd, { screen: BASH, failed: false }, t)).toMatchObject({ remote: "none", choices: [] });
  });
});

describe("the deck's side: a remote session's alert and its hidden link", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetChatViews();
    resetSessionLinks();
    vi.stubGlobal("window", {
      location: { hash: "", pathname: "/", search: "" }, history: { replaceState: vi.fn() },
      addEventListener: () => {}, removeEventListener: () => {}, setTimeout, clearTimeout,
    });
    vi.stubGlobal("navigator", { serviceWorker: { addEventListener: () => {}, removeEventListener: () => {} } });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); resetSessionLinks(); resetChatViews(); });

  function setup(over: Partial<ChatAlertsDeps> = {}, screen: { text: string | null } = { text: BASH }, result: AskSendResult = "sent") {
    const sendAsk = vi.fn<SessionLink["sendAsk"]>(() => Promise.resolve(result));
    const close = vi.fn();
    const openRemoteLink = vi.fn<NonNullable<ChatAlertsDeps["openRemoteLink"]>>((): Promise<OpenedLink | null> =>
      Promise.resolve({ link: { readScreen: () => screen.text, sendAsk }, close }));
    const props: ChatAlertsDeps = {
      waitingSessions: [], remote: [wait()], openRemoteLink,
      stateRef: { current: { agents: new Map(), toolIndex: new Map() } as unknown as GraphState }, liveSince: T0,
      openInChat: vi.fn(), openSession: vi.fn(), focusSession: vi.fn(), ...over,
    };
    const m = mount((p: ChatAlertsDeps) => useChatAlerts(p), props);
    const api = () => m.tree as ReturnType<typeof useChatAlerts>;
    return { m, props, api, sendAsk, close, openRemoteLink, screen };
  }
  const settle = () => vi.advanceTimersByTimeAsync(REMOTE_POLL_MS + 10);

  it("a waiting row raises the card, named with its device, with its answers once the screen is read", async () => {
    const { api, openRemoteLink } = setup();
    expect(api().alerts).toMatchObject([{ sessionId: ID, name: "api · Studio", remote: "pending", choices: [] }]);
    await settle();
    expect(api().alerts).toMatchObject([{ sessionId: ID, remote: "ready", call: "npm test" }]);
    expect(api().alerts[0].choices.map(c => c.label)).toEqual(["Yes", "No"]);
    expect(openRemoteLink).toHaveBeenCalledTimes(1);
    expect(openRemoteLink).toHaveBeenCalledWith(ID, "/srv/api");
    // One link, however long it waits.
    await vi.advanceTimersByTimeAsync(REMOTE_POLL_MS * 6);
    expect(openRemoteLink).toHaveBeenCalledTimes(1);
  });

  it("an answer goes through the remote link once the screen shows the prompt, then the link closes", async () => {
    const { api, sendAsk, close } = setup();
    await settle();
    const alert = api().alerts[0];
    api().answer(alert, alert.choices[0]);
    await vi.advanceTimersByTimeAsync(0);
    expect(sendAsk).toHaveBeenCalledTimes(1);
    expect(sendAsk.mock.calls[0][0][0].keys).toEqual([{ input: "1" }]);
    expect(api().answers.get(`${ID}@${T0 + 5}`)).toEqual({ kind: "sent" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("a prompt that moved since the card is not answered", async () => {
    const { api, sendAsk, screen } = setup();
    await settle();
    const alert = api().alerts[0];
    screen.text = MOVED;
    api().answer(alert, alert.choices[0]);
    await vi.advanceTimersByTimeAsync(6000);
    expect(sendAsk).not.toHaveBeenCalled();
    expect(api().answers.get(`${ID}@${T0 + 5}`)).toEqual({ kind: "failed", reason: "changed" });
  });

  it("a new prompt right after an answer is read afresh: its card never wears the answered one's command", async () => {
    const { m, props, api, openRemoteLink, screen } = setup();
    await settle();
    const first = api().alerts[0];
    api().answer(first, first.choices[0]);
    await vi.advanceTimersByTimeAsync(0);
    expect(api().answers.get(`${ID}@${T0 + 5}`)).toEqual({ kind: "sent" });
    // The session asks again before the device's next look shows it free.
    screen.text = MOVED;
    m.rerender({ ...props, remote: [wait({ waiting: { kind: "permission", message: "Claude needs your permission to use Bash", since: T0 + 9 } })] });
    const next = api().alerts[0];
    expect(next).toMatchObject({ since: T0 + 9, remote: "pending", choices: [] });
    expect(next.call).toBeUndefined();
    await settle();
    expect(openRemoteLink).toHaveBeenCalledTimes(2);
    expect(api().alerts[0]).toMatchObject({ since: T0 + 9, remote: "ready", call: "rm -rf build" });
  });

  it("a deck that cannot be attached gives an Open-only card, and is tried once", async () => {
    const attempts = vi.fn(() => Promise.resolve(null));
    const { api } = setup({ openRemoteLink: attempts });
    await vi.advanceTimersByTimeAsync(REMOTE_POLL_MS * 8);
    expect(api().alerts).toMatchObject([{ sessionId: ID, name: "api · Studio", remote: "none", choices: [] }]);
    expect(attempts).toHaveBeenCalledTimes(1);
  });

  it("closes the link when the row stops waiting, and keeps none for a session that does not wait", async () => {
    const { m, props, api, close, openRemoteLink } = setup();
    await settle();
    m.rerender({ ...props, remote: [] });
    expect(close).toHaveBeenCalledTimes(1);
    expect(api().alerts).toEqual([]);
    await vi.advanceTimersByTimeAsync(REMOTE_POLL_MS * 4);
    expect(openRemoteLink).toHaveBeenCalledTimes(1);
  });

  it("closes the link when the card is dismissed", async () => {
    const { api, close } = setup();
    await settle();
    api().dismiss(api().alerts[0]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(api().alerts).toEqual([]);
  });

  it("raises nothing for what was already waiting when the deck went live, and opens no link", async () => {
    const { api, openRemoteLink } = setup({ remote: [wait({ waiting: { kind: "permission", message: "x", since: T0 - 10 } })] });
    await settle();
    expect(api().alerts).toEqual([]);
    expect(openRemoteLink).not.toHaveBeenCalled();
  });

  it("uses the link a pane holds for that session instead of opening one", async () => {
    const sendAsk = vi.fn<SessionLink["sendAsk"]>(() => Promise.resolve("sent"));
    const off = registerSessionLink(ID, { readScreen: () => BASH, sendAsk });
    const { api, openRemoteLink } = setup();
    await settle();
    expect(openRemoteLink).not.toHaveBeenCalled();
    const alert = api().alerts[0];
    expect(alert.remote).toBe("ready");
    api().answer(alert, alert.choices[1]);
    await vi.advanceTimersByTimeAsync(0);
    expect(sendAsk.mock.calls[0][0][0].keys).toEqual([{ input: "3" }]);
    off();
  });

  it("a session on this machine is carded as before, with no remote link", async () => {
    const local = {
      id: "s1", label: "s1",
      waiting: { kind: "permission", message: "Claude needs your permission to use Bash", since: T0 + 5, tool: { name: "Bash", preview: "npm test" } },
    };
    const stateRef = { current: { agents: new Map([["s1", { sessionId: "s1", provider: "claude" }]]), toolIndex: new Map() } as unknown as GraphState };
    const { api, openRemoteLink } = setup({ remote: [], waitingSessions: [], stateRef });
    expect(api().alerts).toEqual([]);
    const { m, props, api: api2 } = setup({ remote: [], stateRef });
    m.rerender({ ...props, waitingSessions: [local] as never });
    expect(api2().alerts).toMatchObject([{ sessionId: "s1", kind: "permission", call: "npm test" }]);
    expect(api2().alerts[0].remote).toBeUndefined();
    expect(openRemoteLink).not.toHaveBeenCalled();
  });
});
