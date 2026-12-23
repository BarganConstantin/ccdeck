// An answer chosen on an alert goes to the session that asked and moves
// nothing in the reader's view: the keys are checked against that session's
// screen, sent once, and the card says what became of them. Open brings the
// session up in the view it is kept in.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

vi.mock("react", async () => (await import("./fake-react")).react);

import { flush, mount } from "./fake-react";
import { alertFor, multiChoice, type AlertModel } from "../alert-model";
import {
  deliverAnswer, planAnswer, registerSessionLink, resetSessionLinks, sessionLinkFor, ANSWER_READ_MS,
  type AnswerDeps, type SessionLink,
} from "../alert-answer";
import { useChatAlerts, type ChatAlertsDeps } from "../use-chat-alerts";
import { onChatViewRequest, resetChatViews } from "../chat-view-memory";
import { answerIntents } from "../answer-intent";
import type { BlockedSession } from "../ambient-counts";
import type { GraphState } from "../graph-state";
import type { ToolCall } from "../types";
import type { AskSendResult } from "../use-terminal-session";

const T0 = 1_700_000_000_000;

const BASH = [
  " Bash command", "", "   npm test", "", " Do you want to proceed?",
  " ❯ 1. Yes", "   2. Yes, and don't ask again for npm test commands", "   3. No",
].join("\n");
const ASK = [
  " Which port?", "", " ❯ 1. 4881", "   2. 4882", "   3. Type something.", "   4. Chat about this",
].join("\n");

const blocked = (id: string, over: Partial<BlockedSession["waiting"]> = {}): BlockedSession => ({
  id, label: id,
  waiting: { kind: "permission", message: "needs permission", since: T0, tool: { name: "Bash", preview: "npm test" }, ...over },
} as BlockedSession);
const permission = alertFor(blocked("b"), { provider: "claude" });
const call = (over: Partial<ToolCall>): ToolCall => ({ id: "c", name: "AskUserQuestion", inputPreview: "", startedAt: T0 - 100, agentId: "b", ...over });
const question = alertFor(blocked("b", { kind: "asked", tool: { name: "AskUserQuestion", preview: "" } }), {
  provider: "claude",
  pending: call({ input: { questions: [{ question: "Which port?", options: [{ label: "4881" }, { label: "4882" }] }] } }),
});

/** A session's link: its screen, and a recorder for what was sent. */
function link(screen: string | null, result: AskSendResult = "sent") {
  const sendAsk = vi.fn<SessionLink["sendAsk"]>(() => Promise.resolve(result));
  const l: SessionLink = { readScreen: () => screen, sendAsk };
  return { l, sendAsk };
}
const deps = (over: Partial<AnswerDeps> = {}): AnswerDeps => ({
  link: () => null, waiting: () => true, sleep: () => Promise.resolve(), now: (() => { let n = 0; return () => (n += 1000); })(), ...over,
});

describe("what an answer presses, read off the screen", () => {
  it("Allow once is the Yes row, Deny the No row", () => {
    expect(planAnswer(permission, permission.choices[0], BASH)).toMatchObject({ ok: true, steps: [{ keys: [{ input: "1" }] }] });
    expect(planAnswer(permission, permission.choices[1], BASH)).toMatchObject({ ok: true, steps: [{ keys: [{ input: "3" }] }] });
  });

  it("a question's option is its digit, once the screen shows the question and its options", () => {
    expect(planAnswer(question, question.choices[1], ASK)).toMatchObject({ ok: true, steps: [{ keys: [{ input: "2" }] }] });
    expect(planAnswer(question, question.choices[1], BASH)).toEqual({ ok: false, reason: "changed" });
  });

  it("a prompt that is not the alert's, a rule-changing row and no screen are all refused", () => {
    expect(planAnswer(permission, permission.choices[0], ASK)).toEqual({ ok: false, reason: "changed" });
    const moved = BASH.replaceAll("npm test", "rm -rf build");
    expect(planAnswer(permission, permission.choices[0], moved)).toEqual({ ok: false, reason: "changed" });
    const reordered = BASH.replace("1. Yes", "1. Yes, and don't ask again").replace("2. Yes, and don't ask again for npm test commands", "2. Yes");
    expect(planAnswer(permission, permission.choices[0], reordered)).toEqual({ ok: false, reason: "changed" });
    expect(planAnswer(permission, permission.choices[0], null)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("a question that takes several answers", () => {
  const checks = alertFor(blocked("b", { kind: "asked", tool: { name: "AskUserQuestion", preview: "" } }), {
    provider: "claude",
    pending: call({ input: { questions: [{ question: "Which checks?", multiSelect: true, options: [{ label: "Lint" }, { label: "Types" }, { label: "Tests" }] }] } }),
  });
  const CHECKS = " Which checks?\n\n ❯ 1. [ ] Lint\n   2. [ ] Types\n   3. [ ] Tests";
  const send = multiChoice(checks, [2, 0], "Send answer")!;

  it("ticks each box by its digit, moves on, then submits on the review screen, as Chat does", () => {
    const plan = planAnswer(checks, send, CHECKS);
    expect(plan).toMatchObject({ ok: true, steps: [{ expect: ["Which checks?", "Lint", "Types", "Tests"] }, { expect: ["Submit answers"], keys: [{ input: "1" }] }] });
    expect(plan.ok && plan.steps[0].keys.map(k => k.input)).toEqual(["1", "3", "\t"]);
  });

  it("nothing ticked, a tick past the options, one option's button or another prompt on screen: nothing sent", () => {
    expect(planAnswer(checks, { ...send, picks: [] }, CHECKS)).toEqual({ ok: false, reason: "unsupported" });
    expect(planAnswer(checks, { ...send, picks: [3] }, CHECKS)).toEqual({ ok: false, reason: "unsupported" });
    expect(planAnswer(checks, checks.choices[0], CHECKS)).toEqual({ ok: false, reason: "unsupported" });
    expect(planAnswer(checks, send, ASK)).toEqual({ ok: false, reason: "changed" });
  });
});

describe("delivery", () => {
  beforeEach(() => resetSessionLinks());

  it("goes through the link of the session that asked, once, and says sent", async () => {
    const other = link(BASH);
    const asker = link(BASH);
    const status = await deliverAnswer(permission, permission.choices[0], deps({ link: id => (id === "b" ? asker.l : other.l) }));
    expect(status).toEqual({ kind: "sent" });
    expect(asker.sendAsk).toHaveBeenCalledTimes(1);
    expect(other.sendAsk).not.toHaveBeenCalled();
  });

  it("a session no pane holds gets a connection of its own, closed after the answer", async () => {
    const opened = link(ASK);
    const close = vi.fn();
    const open = vi.fn(() => Promise.resolve({ link: opened.l, close }));
    const status = await deliverAnswer(question, question.choices[0], deps({ open }));
    expect(status).toEqual({ kind: "sent" });
    expect(open).toHaveBeenCalledWith("b");
    expect(opened.sendAsk).toHaveBeenCalledWith([{ expect: expect.any(Array), keys: [{ input: "1" }] }]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("no connection to be had: unavailable, nothing sent", async () => {
    expect(await deliverAnswer(permission, permission.choices[0], deps({ open: () => Promise.resolve(null) })))
      .toEqual({ kind: "failed", reason: "unavailable" });
    expect(await deliverAnswer(permission, permission.choices[0], deps())).toEqual({ kind: "failed", reason: "unavailable" });
  });

  it("a prompt that closed before delivery is not answered", async () => {
    const asker = link(BASH);
    const gone = await deliverAnswer(permission, permission.choices[0], deps({ link: () => asker.l, waiting: () => false }));
    expect(gone).toEqual({ kind: "failed", reason: "gone" });
    // Closed while the screen was still being read.
    let calls = 0;
    const late = await deliverAnswer(permission, permission.choices[0], deps({ link: () => asker.l, waiting: () => ++calls < 2 }));
    expect(late).toEqual({ kind: "failed", reason: "gone" });
    expect(asker.sendAsk).not.toHaveBeenCalled();
  });

  it("a screen that never shows the prompt gives up after the read time, sending nothing", async () => {
    const asker = link("just a shell prompt");
    let now = 0;
    const status = await deliverAnswer(permission, permission.choices[0], deps({ link: () => asker.l, now: () => now, sleep: async ms => { now += ms; } }));
    expect(status).toEqual({ kind: "failed", reason: "changed" });
    expect(now).toBeGreaterThanOrEqual(ANSWER_READ_MS);
    expect(asker.sendAsk).not.toHaveBeenCalled();
  });

  it("waits for a connection still drawing: the prompt appears on a later look", async () => {
    let looks = 0;
    const sendAsk = vi.fn<SessionLink["sendAsk"]>(() => Promise.resolve("sent"));
    const l: SessionLink = { readScreen: () => (++looks < 3 ? "" : BASH), sendAsk };
    expect(await deliverAnswer(permission, permission.choices[0], deps({ link: () => l }))).toEqual({ kind: "sent" });
    expect(looks).toBe(3);
  });

  it("what the terminal says becomes the card's status", async () => {
    const run = (r: AskSendResult) => deliverAnswer(permission, permission.choices[0], deps({ link: () => link(BASH, r).l }));
    expect(await run("changed")).toEqual({ kind: "failed", reason: "changed" });
    expect(await run("partial")).toEqual({ kind: "failed", reason: "partial" });
    expect(await run("unavailable")).toEqual({ kind: "failed", reason: "unavailable" });
  });

  it("a pane's link is the session's until the pane takes it back", () => {
    const a = link(BASH).l;
    const b = link(BASH).l;
    const dropA = registerSessionLink("s", a);
    const dropB = registerSessionLink("s", b);
    expect(sessionLinkFor("s")).toBe(b);
    dropB();
    expect(sessionLinkFor("s")).toBe(a);
    dropA();
    expect(sessionLinkFor("s")).toBeNull();
  });
});

function agents(ids: string[]) {
  return new Map(ids.map(id => [id, { id, sessionId: id, label: id, provider: "claude", cwd: "/w" }]));
}

describe("an alert's buttons, in the deck", () => {
  beforeEach(() => { resetSessionLinks(); resetChatViews(); vi.stubGlobal("window", {}); vi.stubGlobal("navigator", {}); });
  afterEach(() => { vi.unstubAllGlobals(); resetChatViews(); resetSessionLinks(); });

  function deck(over: Partial<ChatAlertsDeps> = {}) {
    const props: ChatAlertsDeps = {
      waitingSessions: [], stateRef: { current: { agents: agents(["a", "b"]), toolIndex: new Map() } as unknown as GraphState },
      liveSince: T0, openInChat: vi.fn(), openSession: vi.fn(), focusSession: vi.fn(), ...over,
    };
    const m = mount((p: ChatAlertsDeps) => useChatAlerts(p), props);
    m.rerender({ ...props, waitingSessions: [blocked("b", { since: T0 + 1 })] });
    return { m, props, api: () => m.tree as ReturnType<typeof useChatAlerts> };
  }

  it("answering while the reader works in another session moves nothing and sends once", async () => {
    resetSessionLinks();
    const typing = link(BASH);
    const asker = link(BASH);
    registerSessionLink("a", typing.l);
    registerSessionLink("b", asker.l);
    const asks = vi.fn();
    onChatViewRequest(asks);
    const { props, api } = deck();
    const alert = api().alerts[0] as AlertModel;
    api().answer(alert, alert.choices[0]);
    await flush();
    await flush();
    expect(asker.sendAsk).toHaveBeenCalledTimes(1);
    expect(typing.sendAsk).not.toHaveBeenCalled();
    expect(props.openInChat).not.toHaveBeenCalled();
    expect(props.openSession).not.toHaveBeenCalled();
    expect(props.focusSession).not.toHaveBeenCalled();
    expect(asks).not.toHaveBeenCalled();
    expect(answerIntents.peek("b")).toBeNull();
    expect(api().answers.get(`b@${T0 + 1}`)).toEqual({ kind: "sent" });
  });

  it("a rapid double click sends once, and the card says it is on its way", async () => {
    const asker = link(BASH);
    registerSessionLink("b", asker.l);
    const { api } = deck();
    const alert = api().alerts[0] as AlertModel;
    api().answer(alert, alert.choices[0]);
    api().answer(alert, alert.choices[0]);
    api().answer(alert, alert.choices[1]);
    expect(api().answers.get(`b@${T0 + 1}`)).toEqual({ kind: "pending" });
    await flush();
    await flush();
    expect(asker.sendAsk).toHaveBeenCalledTimes(1);
  });

  it("a failure can be tried again and says why", async () => {
    const asker = link("a shell", "sent");
    registerSessionLink("b", asker.l);
    const { api } = deck({ openLink: undefined });
    vi.useFakeTimers();
    try {
      const alert = api().alerts[0] as AlertModel;
      api().answer(alert, alert.choices[0]);
      await vi.advanceTimersByTimeAsync(ANSWER_READ_MS + 500);
      expect(api().answers.get(`b@${T0 + 1}`)).toEqual({ kind: "failed", reason: "changed" });
      expect(api().said).toContain("b:");
      api().answer(alert, alert.choices[0]);
      expect(api().answers.get(`b@${T0 + 1}`)).toEqual({ kind: "pending" });
      await vi.advanceTimersByTimeAsync(ANSWER_READ_MS + 500);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an asking session without a pane is answered over a connection of its own", async () => {
    const opened = link(BASH);
    const close = vi.fn();
    const openLink = vi.fn(() => Promise.resolve({ link: opened.l, close }));
    const { props, api } = deck({ openLink });
    const alert = api().alerts[0] as AlertModel;
    api().answer(alert, alert.choices[1]);
    await flush();
    await flush();
    expect(openLink).toHaveBeenCalledWith("b");
    expect(opened.sendAsk).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(props.openInChat).not.toHaveBeenCalled();
    expect(props.openSession).not.toHaveBeenCalled();
  });

  it("a prompt that closes before delivery is told, not sent", async () => {
    const asker = link(BASH);
    registerSessionLink("b", asker.l);
    const { m, props, api } = deck();
    const alert = api().alerts[0] as AlertModel;
    m.rerender({ ...props, waitingSessions: [] });
    api().answer(alert, alert.choices[0]);
    await flush();
    await flush();
    expect(asker.sendAsk).not.toHaveBeenCalled();
  });
});

describe("Open keeps the session's view", () => {
  beforeEach(() => { resetChatViews(); vi.stubGlobal("window", {}); vi.stubGlobal("navigator", {}); });
  afterEach(() => { vi.unstubAllGlobals(); resetChatViews(); });

  const src = (file: string) => readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");

  it("Open and Open in Chat go to different openers", () => {
    const openers = { openInChat: vi.fn(), openSession: vi.fn() };
    const props: ChatAlertsDeps = {
      waitingSessions: [blocked("b", { since: T0 + 1 })], stateRef: { current: { agents: agents(["b"]), toolIndex: new Map() } as unknown as GraphState },
      liveSince: T0, focusSession: vi.fn(), ...openers,
    };
    const m = mount((p: ChatAlertsDeps) => useChatAlerts(p), props);
    m.rerender({ ...props });
    const api = () => m.tree as ReturnType<typeof useChatAlerts>;
    const alert = permission;
    api().open(alert);
    expect(openers.openSession).toHaveBeenCalledWith("b");
    expect(openers.openInChat).not.toHaveBeenCalled();
    api().open(alert, true);
    expect(openers.openInChat).toHaveBeenCalledWith("b");
  });

  it("Open never asks a pane for Chat, so Term stays Term and Chat stays Chat", () => {
    // Open does not ask a pane for Chat; only openInChat does (App.tsx).
    const app = src("App.tsx");
    const keeping = app.slice(app.indexOf("const openKeepingView"), app.indexOf("const openInChat"));
    expect(keeping.length).toBeGreaterThan(100);
    expect(keeping).not.toContain("requestChatView");
    const chat = app.slice(app.indexOf("const openInChat"), app.indexOf("const openAlertLink"));
    expect(chat).toContain("requestChatView(sessionId)");
  });
});

describe("the card's status", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("window", globalThis); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  async function card(status: import("../alert-answer").AnswerStatus | undefined) {
    const { default: AlertStack, answerKey } = await import("../components/alerts/AlertStack");
    const { all, one, textOf } = await import("./fake-react");
    const onAnswer = vi.fn();
    const answers = status ? new Map([[answerKey(permission), status]]) : undefined;
    const m = mount(AlertStack, { alerts: [permission], canChat: true, said: "", answers, onAnswer, onOpen: vi.fn(), onDismiss: vi.fn(), onMore: vi.fn() });
    const cls = (name: string) => (el: { props: Record<string, unknown> }) => typeof el.props.className === "string" && el.props.className.split(" ").includes(name);
    return { onAnswer, answers: all(m.tree, cls("ca-answer")), status: one(m.tree, cls("ca-status")), textOf };
  }

  it("shows nothing before an answer, then pending, sent, or why not", async () => {
    expect((await card(undefined)).status).toBeNull();
    const pending = await card({ kind: "pending" });
    expect(pending.textOf(pending.status!)).toBe("Sending…");
    const failed = await card({ kind: "failed", reason: "gone" });
    expect(failed.textOf(failed.status!)).toContain("already closed");
  });

  it("a busy card takes no second answer, and says so with aria-disabled, never disabled", async () => {
    for (const status of [{ kind: "pending" }, { kind: "sent" }] as const) {
      const c = await card(status);
      for (const b of c.answers) {
        expect(b.props["aria-disabled"]).toBe(true);
        expect(b.props.disabled).toBeUndefined();
        (b.props.onClick as () => void)();
      }
      expect(c.onAnswer).not.toHaveBeenCalled();
    }
    const free = await card({ kind: "failed", reason: "changed" });
    expect(free.answers[0].props["aria-disabled"]).toBeUndefined();
    (free.answers[0].props.onClick as () => void)();
    expect(free.onAnswer).toHaveBeenCalledTimes(1);
  });
});
