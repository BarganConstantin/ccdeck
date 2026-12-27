// "Always deliver for this session" on the cards: the tick on the board's
// alert card and on Chat's Decision card, what the alerts hook does for a
// remembered session's held message (no card, one press by itself, the card
// back when that press fails), and the Chat hook's side of the same.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);
vi.mock("../alert-answer", async importOriginal => ({ ...(await importOriginal<typeof import("../alert-answer")>()), deliverAnswer: vi.fn() }));
vi.mock("../held-deliver", async importOriginal => ({
  ...(await importOriginal<typeof import("../held-deliver")>()),
  claimHeldDeliver: vi.fn(),
  setHeldDeliver: vi.fn(),
}));

import { all, flush, mount, one, textOf, type Drawn } from "./fake-react";
import AlertStack, { type AlertStackProps } from "../components/alerts/AlertStack";
import { alertFor, type AlertModel } from "../alert-model";
import { deliverAnswer } from "../alert-answer";
import { claimHeldDeliver, loadHeldDeliver, resetHeldDeliverForTest, setHeldDeliver } from "../held-deliver";
import { SENT_STANDS_MS, useChatAlerts, type ChatAlertsDeps } from "../use-chat-alerts";
import { usePromptDecision, type PromptDecisionOptions } from "../use-prompt-decision";
import { readScreenPrompt } from "../screen-prompt";
import { resetChatViews } from "../chat-view-memory";
import { answerIntents } from "../answer-intent";
import type { BlockedSession } from "../ambient-counts";
import type { GraphState } from "../graph-state";
import { t } from "../i18n";

const T0 = 1_700_000_000_000;
const HELD = "A message from another session needs your approval";
const held = (id: string, since = T0, name?: string): BlockedSession => ({
  id, label: id, ...(name ? { name } : null), waiting: { kind: "permission", message: HELD, since },
} as BlockedSession);
const perm = (id: string, since = T0): BlockedSession => ({
  id, label: id, waiting: { kind: "permission", message: "Claude needs your permission to use Bash", since, tool: { name: "Bash", preview: "npm test" } },
} as BlockedSession);

const cls = (name: string) => (el: Drawn) => typeof el.props.className === "string" && el.props.className.split(" ").includes(name);
const deliverMock = vi.mocked(deliverAnswer);
const claimMock = vi.mocked(claimHeldDeliver);
const setMock = vi.mocked(setHeldDeliver);

beforeEach(() => {
  resetHeldDeliverForTest();
  deliverMock.mockReset();
  claimMock.mockReset();
  setMock.mockReset();
});

describe("the alert card's tick", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("window", globalThis); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  const message = alertFor(held("m1", T0, "peer"), { provider: "claude" });
  const permission = alertFor(perm("p1"), { provider: "claude" });

  function stack(over: Partial<AlertStackProps> = {}) {
    const props: AlertStackProps = {
      alerts: [message, permission], canChat: true, said: "",
      onAnswer: vi.fn(), onOpen: vi.fn(), onDismiss: vi.fn(), onMore: vi.fn(), ...over,
    };
    return { m: mount(AlertStack, props), props };
  }
  const cards = (tree: unknown) => all(tree, cls("ca-card"));
  const tick = (card: Drawn) => all(card, el => el.type === "input" && el.props.type === "checkbox")[0];

  it("is on the message card only, with its words, and off by default", () => {
    const { m } = stack();
    const [msg, prm] = cards(m.tree);
    expect(tick(msg)).toBeDefined();
    expect(tick(msg).props.checked).toBe(false);
    expect(all(msg, cls("ca-pick-label")).map(textOf)).toEqual([t("board.chat.alert.alwaysDeliver")]);
    expect(tick(prm)).toBeUndefined();
  });

  it("is on at first when the session is remembered", () => {
    const { m } = stack({ heldAlways: new Set(["m1"]) });
    expect(tick(cards(m.tree)[0]).props.checked).toBe(true);
  });

  it("is not drawn where the card has no answers (Chat cannot be had)", () => {
    const { m } = stack({ canChat: false });
    expect(tick(cards(m.tree)[0])).toBeUndefined();
  });

  it("Deliver with the tick on says always, with it off says not", () => {
    const { m, props } = stack();
    const deliver = () => all(cards(m.tree)[0], cls("ca-answer"))[0];
    (deliver().props.onClick as () => void)();
    expect(props.onAnswer).toHaveBeenLastCalledWith(message, message.choices[0], { always: false });
    (tick(cards(m.tree)[0]).props.onChange as () => void)();
    expect(tick(cards(m.tree)[0]).props.checked).toBe(true);
    (deliver().props.onClick as () => void)();
    expect(props.onAnswer).toHaveBeenLastCalledWith(message, message.choices[0], { always: true });
  });

  it("Deny never carries it, ticked or not", () => {
    const { m, props } = stack();
    (tick(cards(m.tree)[0]).props.onChange as () => void)();
    const deny = all(cards(m.tree)[0], cls("ca-answer"))[1];
    (deny.props.onClick as () => void)();
    expect(props.onAnswer).toHaveBeenLastCalledWith(message, message.choices[1]);
    expect(props.onAnswer.mock.calls.at(-1)).toHaveLength(2);
  });

  it("a permission card's answer is as it was", () => {
    const { m, props } = stack();
    (all(cards(m.tree)[1], cls("ca-answer"))[0].props.onClick as () => void)();
    expect(props.onAnswer).toHaveBeenLastCalledWith(permission, permission.choices[0]);
    expect(props.onAnswer.mock.calls.at(-1)).toHaveLength(2);
  });
});

describe("the alerts hook with a remembered session", () => {
  type Listener = (e: { data: unknown }) => void;
  const state = (ids: string[]): GraphState =>
    ({ agents: new Map(ids.map(id => [id, { sessionId: id, provider: "claude" }])), toolIndex: new Map() }) as unknown as GraphState;

  beforeEach(() => {
    resetChatViews();
    answerIntents.drop("s1");
    vi.stubGlobal("window", {
      location: { hash: "", pathname: "/", search: "" }, history: { replaceState: vi.fn() },
      addEventListener: () => {}, removeEventListener: () => {}, setTimeout, clearTimeout,
    });
    vi.stubGlobal("navigator", { serviceWorker: { addEventListener: (_: string, _l: Listener) => {}, removeEventListener: () => {} } });
    // No deck to ask: the copy the page holds is what the tests set.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("no deck")));
  });
  // A mount left up would keep listening to the list and press for a later test.
  const mounted: Array<{ unmount(): void }> = [];
  afterEach(() => { for (const m of mounted.splice(0)) m.unmount(); vi.unstubAllGlobals(); });

  function deck(over: Partial<ChatAlertsDeps> = {}) {
    const props: ChatAlertsDeps = {
      waitingSessions: [], stateRef: { current: state(["s1", "s2"]) }, liveSince: T0,
      openInChat: vi.fn(), openSession: vi.fn(), focusSession: vi.fn(), ...over,
    };
    const m = mount((p: ChatAlertsDeps) => useChatAlerts(p), props);
    mounted.push(m);
    const api = () => m.tree as ReturnType<typeof useChatAlerts>;
    return { m, props, api };
  }

  it("gives no card for its held message, presses Deliver once after a claim, and says nothing else", async () => {
    loadHeldDeliver({ sessions: ["s1"] });
    claimMock.mockResolvedValue(true);
    deliverMock.mockResolvedValue({ kind: "sent" });
    const { m, props, api } = deck();
    m.rerender({ ...props, waitingSessions: [held("s1", T0 + 1)] });
    expect(api().alerts).toEqual([]);
    await flush();
    expect(claimMock).toHaveBeenCalledTimes(1);
    expect(claimMock).toHaveBeenCalledWith("s1", T0 + 1);
    expect(deliverMock).toHaveBeenCalledTimes(1);
    expect(deliverMock.mock.calls[0][1]).toMatchObject({ label: "Deliver", intent: "message" });
    // Rendered again: no second press, still no card.
    m.rerender();
    await flush();
    expect(deliverMock).toHaveBeenCalledTimes(1);
    expect(api().alerts).toEqual([]);
  });

  it("presses nothing when another window holds the claim", async () => {
    loadHeldDeliver({ sessions: ["s1"] });
    claimMock.mockResolvedValue(false);
    const { m, props, api } = deck();
    m.rerender({ ...props, waitingSessions: [held("s1", T0 + 1)] });
    await flush();
    expect(deliverMock).not.toHaveBeenCalled();
    expect(api().alerts).toEqual([]);
  });

  it("brings the card back, once, when the press fails; a claim that errors brings it back too", async () => {
    loadHeldDeliver({ sessions: ["s1", "s2"] });
    claimMock.mockImplementation(async id => { if (id === "s2") throw new Error("deck down"); return true; });
    deliverMock.mockResolvedValue({ kind: "failed", reason: "changed" });
    const { m, props, api } = deck();
    m.rerender({ ...props, waitingSessions: [held("s1", T0 + 1), held("s2", T0 + 2)] });
    await flush();
    expect(api().alerts.map(a => a.sessionId)).toEqual(["s1", "s2"]);
    expect(deliverMock).toHaveBeenCalledTimes(1);
    expect(api().answers.get(`s1@${T0 + 1}`)).toEqual({ kind: "failed", reason: "changed" });
    // Never tried again by itself.
    m.rerender();
    await flush();
    expect(claimMock).toHaveBeenCalledTimes(2);
    expect(deliverMock).toHaveBeenCalledTimes(1);
  });

  it("brings the card back when its press was sent but the message still stands, and presses no more", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      loadHeldDeliver({ sessions: ["s1"] });
      claimMock.mockResolvedValue(true);
      deliverMock.mockResolvedValue({ kind: "sent" });
      const { m, props, api } = deck();
      const standing = { ...props, waitingSessions: [held("s1", T0 + 1)] };
      m.rerender(standing);
      await flush();
      expect(deliverMock).toHaveBeenCalledTimes(1);
      expect(api().alerts).toEqual([]);
      // The program did not take the keys: the same message is still there.
      vi.advanceTimersByTime(SENT_STANDS_MS);
      m.rerender(standing);
      await flush();
      expect(api().alerts.map(a => a.sessionId)).toEqual(["s1"]);
      expect(api().answers.has(`s1@${T0 + 1}`)).toBe(false);
      expect(deliverMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives no card when its sent press did take, and the message is gone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      loadHeldDeliver({ sessions: ["s1"] });
      claimMock.mockResolvedValue(true);
      deliverMock.mockResolvedValue({ kind: "sent" });
      const { m, props, api } = deck();
      m.rerender({ ...props, waitingSessions: [held("s1", T0 + 1)] });
      await flush();
      m.rerender({ ...props, waitingSessions: [] });
      vi.advanceTimersByTime(SENT_STANDS_MS);
      await flush();
      expect(api().alerts).toEqual([]);
      expect(deliverMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a permission prompt of the same session still has its card and is not pressed", async () => {
    loadHeldDeliver({ sessions: ["s1"] });
    const { m, props, api } = deck();
    m.rerender({ ...props, waitingSessions: [perm("s1", T0 + 1)] });
    await flush();
    expect(api().alerts.map(a => a.kind)).toEqual(["permission"]);
    expect(claimMock).not.toHaveBeenCalled();
    expect(deliverMock).not.toHaveBeenCalled();
  });

  it("a session that is not remembered keeps its card and is not pressed", async () => {
    const { m, props, api } = deck();
    m.rerender({ ...props, waitingSessions: [held("s1", T0 + 1)] });
    await flush();
    expect(api().alerts.map(a => a.kind)).toEqual(["message"]);
    expect(claimMock).not.toHaveBeenCalled();
  });

  it("an answer from a card remembers or forgets only when asked and only when that changes it", async () => {
    deliverMock.mockResolvedValue({ kind: "sent" });
    const { m, props, api } = deck();
    m.rerender({ ...props, waitingSessions: [held("s1", T0 + 1), held("s2", T0 + 2)] });
    const [one1, two] = api().alerts;
    api().answer(one1, one1.choices[0]);
    expect(setMock).not.toHaveBeenCalled();
    api().answer(two, two.choices[0], { always: true });
    expect(setMock).toHaveBeenCalledTimes(1);
    expect(setMock).toHaveBeenCalledWith("s2", true);
    // Off, on a session that is not on: nothing to change.
    m.rerender({ ...props, waitingSessions: [held("s1", T0 + 3)] });
    const [again] = api().alerts;
    api().answer(again, again.choices[0], { always: false });
    expect(setMock).toHaveBeenCalledTimes(1);
  });

  it("Deliver with the tick off on a remembered session's card forgets it, before the answer goes", async () => {
    loadHeldDeliver({ sessions: ["s1"] });
    claimMock.mockResolvedValue(true);
    deliverMock.mockResolvedValue({ kind: "failed", reason: "changed" });
    const { m, props, api } = deck();
    m.rerender({ ...props, waitingSessions: [held("s1", T0 + 1)] });
    await flush();
    const [card] = api().alerts;
    deliverMock.mockClear();
    deliverMock.mockImplementation(async () => { expect(setMock).toHaveBeenCalledWith("s1", false); return { kind: "sent" }; });
    api().answer(card, card.choices[0], { always: false });
    expect(setMock).toHaveBeenCalledWith("s1", false);
    await flush();
    expect(deliverMock).toHaveBeenCalledTimes(1);
  });
});

describe("Chat's Decision card", () => {
  const SCREEN = [
    " Held message from another session", "",
    " Another Claude session sent a message: from uds:/tmp/peer.sock (peer claims name \"builder\")",
    " ┌──────────────────────────────────────┐", " │ Please run the tests and tell me.     │", " └──────────────────────────────────────┘", "",
    " Deliver by default: /config → Messaging → Messages from your other sessions", "",
    " ❯ Deny — drop it and tell the sender it was declined",
    "   Deliver this message to Claude", "",
    " ctrl+x a to always deliver › · esc to cancel",
  ].join("\n");
  const BASH = [" Bash command", "", "   npm test", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. Yes, and don't ask again for npm test commands", "   3. No"].join("\n");

  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("window", globalThis); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  function chat(over: Partial<PromptDecisionOptions> = {}, screen = SCREEN) {
    const props: PromptDecisionOptions = {
      on: true, turns: [], held: true, session: "peer", subject: "s1",
      readScreen: () => screen, sendAsk: vi.fn().mockResolvedValue("sent"), onSent: vi.fn(), onShowTerm: vi.fn(), boardId: "s1", ...over,
    };
    const m = mount((p: PromptDecisionOptions) => ({ card: usePromptDecision(p) }), props);
    const card = () => (m.tree as { card: ReturnType<typeof usePromptDecision> }).card;
    return { m, props, card };
  }

  it("draws a card for a held message, with the tick off", () => {
    const { card } = chat();
    expect(card()?.model.kind).toBe("message");
    expect(card()?.always).toMatchObject({ checked: false });
  });

  it("draws no card for a held message of a remembered session", () => {
    const { card } = chat({ autoDeliver: true, remembered: true });
    expect(card()).toBeUndefined();
  });

  it("a permission prompt of a remembered session still has its card, and no tick", () => {
    const { card } = chat({ autoDeliver: true, remembered: true, held: false, turns: [{ kind: "tool", name: "Bash", arg: "npm test", running: true }] }, BASH);
    expect(card()?.model.kind).toBe("permission");
    expect(card()?.always).toBeUndefined();
  });

  it("starts the tick on when the session is remembered but the press failed", () => {
    const { card } = chat({ remembered: true });
    expect(card()?.always?.checked).toBe(true);
  });

  it("Deliver with the tick on remembers the session, once", async () => {
    const { m, card } = chat();
    card()!.always!.onChange(true);
    expect(card()!.always!.checked).toBe(true);
    const prompt = readScreenPrompt(SCREEN)!;
    const deliver = prompt.options.findIndex(o => o.startsWith("Deliver"));
    card()!.onAnswer!({ kind: "option", index: deliver });
    expect(setMock).toHaveBeenCalledTimes(1);
    expect(setMock).toHaveBeenCalledWith("s1", true);
    await flush();
    void m;
  });

  it("Deny never turns it on, and Deliver with the tick off remembers nothing", () => {
    const { card } = chat();
    const prompt = readScreenPrompt(SCREEN)!;
    card()!.always!.onChange(true);
    card()!.onAnswer!({ kind: "option", index: prompt.options.findIndex(o => o.startsWith("Deny")) });
    expect(setMock).not.toHaveBeenCalled();
    const other = chat();
    other.card()!.onAnswer!({ kind: "option", index: prompt.options.findIndex(o => o.startsWith("Deliver")) });
    expect(setMock).not.toHaveBeenCalled();
  });

  it("Deliver with the tick off on a remembered session forgets it", () => {
    const { card } = chat({ remembered: true });
    card()!.always!.onChange(false);
    const prompt = readScreenPrompt(SCREEN)!;
    card()!.onAnswer!({ kind: "option", index: prompt.options.findIndex(o => o.startsWith("Deliver")) });
    expect(setMock).toHaveBeenCalledTimes(1);
    expect(setMock).toHaveBeenCalledWith("s1", false);
  });
});
