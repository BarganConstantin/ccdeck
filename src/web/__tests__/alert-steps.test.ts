// An AskUserQuestion call with several questions, answered from the alert
// card: the rule that says which calls the card may step through, the model,
// the keys one Send plans, and the card that steps.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);

import { all, mount, one, textOf, type Drawn } from "./fake-react";
import AlertStack, { ALERT_EXIT_MS, answerKey, type AlertStackProps } from "../components/alerts/AlertStack";
import { alertFor, stepsChoice, type AlertModel } from "../alert-model";
import { planAnswer } from "../alert-answer";
import { askSteps, SUBMIT_WORDS } from "../ask-keys";
import { alertQuestion, alertQuestions } from "../waiting-subject";
import type { BlockedSession } from "../ambient-counts";
import type { ToolCall } from "../types";
import { t } from "../i18n";
import { sheetText } from "./sheet-source";

const T0 = 1_700_000_000_000;
const opts = (n: number, p = "o") => Array.from({ length: n }, (_, i) => ({ label: `${p}${i}` }));
const Q = (question: string, over: Record<string, unknown> = {}) => ({ question, options: opts(2, question), ...over });

describe("waiting-subject: alertQuestions", () => {
  it("2, 3 and 4 questions: single, several-answer and single with a preview", () => {
    const two = alertQuestions({ questions: [Q("A"), Q("B", { multiSelect: true })] });
    expect(two).toEqual([{ question: "A", options: ["A0", "A1"] }, { question: "B", options: ["B0", "B1"], multi: true }]);
    const three = alertQuestions({ questions: [Q("A"), Q("B", { options: [{ label: "x", preview: "p" }, { label: "y" }] }), Q("C", { options: opts(4) })] });
    expect(three).toHaveLength(3);
    expect(three?.[1]).toEqual({ question: "B", options: ["x", "y"], preview: true });
    expect(three?.[2].options).toHaveLength(4);
    expect(alertQuestions({ questions: [Q("A"), Q("B"), Q("C"), Q("D", { multiSelect: true })] })).toHaveLength(4);
  });

  it("null when any question cannot be answered from the card", () => {
    const bad: Record<string, unknown>[] = [
      { options: opts(1) }, { options: opts(5) }, { options: [{ label: "a" }, { label: " " }] },
      { multiSelect: true, options: [{ label: "a", preview: "p" }, { label: "b" }] }, { options: undefined }, { options: [] },
    ];
    for (const over of bad) expect(alertQuestions({ questions: [Q("A"), Q("B", over)] })).toBeNull();
    expect(alertQuestions({ questions: [Q("A"), Q("B"), Q("C", { options: opts(5) })] })).toBeNull();
    expect(alertQuestions({ questions: [Q("A"), { question: "  ", options: opts(2) }] })).toBeNull();
  });

  it("null for one question, no questions and no input", () => {
    expect(alertQuestions({ questions: [Q("A")] })).toBeNull();
    expect(alertQuestions({ questions: [] })).toBeNull();
    expect(alertQuestions(null)).toBeNull();
    expect(alertQuestions({})).toBeNull();
  });

  it("the one-question answer is what it was", () => {
    expect(alertQuestion({ questions: [Q("A")] })).toEqual({ question: "A", options: ["A0", "A1"] });
    expect(alertQuestion({ questions: [Q("A", { multiSelect: true })] })).toEqual({ question: "A", options: ["A0", "A1"], multi: true });
    expect(alertQuestion({ questions: [Q("A", { options: [{ label: "x", preview: "p" }, { label: "y" }] })] })).toEqual({ question: "A", options: ["x", "y"], preview: true });
    expect(alertQuestion({ questions: [Q("A"), Q("B")] })).toEqual({ question: "A", options: null });
  });
});

const blocked = (id: string, over: Partial<BlockedSession["waiting"]> = {}): BlockedSession => ({
  id, label: id, name: id,
  waiting: { kind: "asked", message: "needs your input", since: T0, tool: { name: "AskUserQuestion", preview: "" }, ...over },
} as BlockedSession);
const ask = (id: string, questions: unknown[]): ToolCall =>
  ({ id: "c", name: "AskUserQuestion", inputPreview: "", startedAt: T0 - 100, agentId: id, input: { questions } }) as ToolCall;
const make = (id: string, questions: unknown[], provider = "claude") => alertFor(blocked(id), { provider, pending: ask(id, questions) });
const THREE = [Q("Port?"), Q("Checks?", { multiSelect: true, options: opts(3, "c") }), Q("Env?")];

describe("alert-model: several questions", () => {
  it("a Claude call of three questions: steps and choices, so not Open in Chat alone", () => {
    const a = make("s1", THREE);
    expect(a.steps?.map(s => [s.question, s.options.length, !!s.multi])).toEqual([["Port?", 2, false], ["Checks?", 3, true], ["Env?", 2, false]]);
    expect(a.choices.length).toBeGreaterThan(0);
    expect(a.ask).toBeUndefined();
  });

  it("each step words its own question as the headline does", () => {
    const a = make("s1", THREE);
    expect(a.steps?.[0].what).toBe(t("board.waiting.withQuestion", { lead: t("board.waiting.choose"), question: "Port?" }));
    expect(a.steps?.[1].what).toBe(t("board.waiting.withQuestion", { lead: t("board.chat.ask.multi"), question: "Checks?" }));
  });

  it("Open in Chat alone for another provider and for a question that fails the rule", () => {
    expect(make("s1", THREE, "codex")).toMatchObject({ choices: [] });
    expect(make("s1", THREE, "codex").steps).toBeUndefined();
    const failing = make("s1", [Q("A"), Q("B", { options: opts(5) })]);
    expect(failing.choices).toEqual([]);
    expect(failing.steps).toBeUndefined();
  });

  it("stepsChoice: null until every question has a valid pick, then the picks", () => {
    const a = make("s1", THREE);
    expect(stepsChoice(a, [], "Send")).toBeNull();
    expect(stepsChoice(a, [[0], [1]], "Send")).toBeNull();
    expect(stepsChoice(a, [[0], [], [1]], "Send")).toBeNull();
    expect(stepsChoice(a, [[0, 1], [1], [1]], "Send")).toBeNull();
    expect(stepsChoice(a, [[2], [1], [1]], "Send")).toBeNull();
    expect(stepsChoice(a, [[0], [2, 0, 2], [1]], "Send")).toMatchObject({ text: "Send", intent: "question", index: null, answers: [[0], [0, 2], [1]] });
    expect(stepsChoice(make("s2", [Q("A")]), [[0]], "Send")).toBeNull();
  });
});

const SCREEN_A = [" Port?", "", " ❯ 1. Port?0", "   2. Port?1", "   3. Type something."].join("\n");
const questionsOf = (a: AlertModel) => a.steps!.map(s => ({
  header: "", question: s.question, multi: !!s.multi, ...(s.preview && !s.multi ? { preview: true } : null),
  options: s.options.map(label => ({ label, description: "" })),
}));

describe("alert-answer: one Send for every question", () => {
  const two = make("s1", [Q("Port?"), Q("Checks?", { multiSelect: true, options: opts(3, "c") })]);
  let choice!: NonNullable<ReturnType<typeof stepsChoice>>;
  beforeEach(() => { choice = stepsChoice(two, [[1], [0, 2]], "Send")!; });

  it("plans exactly Chat's keys, review step included", () => {
    const plan = planAnswer(two, choice, SCREEN_A);
    const expected = askSteps(questionsOf(two), [{ options: [1] }, { options: [0, 2] }]);
    expect(plan).toEqual({ ok: true, steps: expected });
    expect(expected?.at(-1)).toEqual({ expect: [SUBMIT_WORDS], keys: [{ input: "1" }] });
    expect(expected).toHaveLength(3);
  });

  it("changed when the screen does not show the first question", () => {
    expect(planAnswer(two, choice, " Something else\n 1. Yes")).toEqual({ ok: false, reason: "changed" });
  });

  it("unsupported when the answers do not fit the steps", () => {
    const bad = (answers: number[][] | undefined) => planAnswer(two, { ...choice, answers }, SCREEN_A);
    const no = { ok: false, reason: "unsupported" };
    expect(bad(undefined)).toEqual(no);
    expect(bad([[1]])).toEqual(no);
    expect(bad([[1], [0], [0]])).toEqual(no);
    expect(bad([[5], [0]])).toEqual(no);
    expect(bad([[0, 1], [0]])).toEqual(no);
    expect(bad([[1], []])).toEqual(no);
    expect(bad([[1], [0, 0]])).toEqual(no);
    expect(bad([[1], [3]])).toEqual(no);
  });
});

describe("the card steps through the questions", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("window", globalThis); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  const cls = (name: string) => (el: Drawn) => typeof el.props.className === "string" && el.props.className.split(" ").includes(name);
  const alert3 = make("s1", THREE);
  const alert3Choice = (picks: number[][]) => stepsChoice(alert3, picks, t("board.chat.ask.send"));
  function stack(over: Partial<AlertStackProps> = {}, alert = alert3) {
    const props: AlertStackProps = { alerts: [alert], canChat: true, said: "", onAnswer: vi.fn(), onOpen: vi.fn(), onDismiss: vi.fn(), onMore: vi.fn(), ...over };
    const m = mount(AlertStack, props);
    const card = () => all(m.tree, cls("ca-card"))[0];
    const buttons = () => all(card(), el => el.type === "button").map(textOf);
    const click = (label: string) => {
      const b = all(card(), el => el.type === "button" && textOf(el) === label)[0];
      (b.props.onClick as () => void)();
    };
    const boxes = () => all(card(), el => el.type === "input" && el.props.type === "checkbox");
    const what = () => all(card(), cls("ca-what")).map(textOf);
    return { m, props, card, buttons, click, boxes, what, step: () => textOf(one(card(), cls("ca-step"))) };
  }

  it("shows the step label and the first question; an option press sends nothing and moves on", () => {
    const s = stack();
    expect(s.step()).toBe(t("board.chat.alert.step", { index: 1, total: 3 }));
    expect(s.what()).toEqual([alert3.steps![0].what]);
    // Every question single: step 1 is the headline as it is today.
    const plain = make("s5", [Q("A"), Q("B")]);
    expect(plain.steps![0].what).toBe(plain.what);
    expect(s.buttons()).toContain("Port?0");
    expect(s.buttons()).not.toContain(t("board.chat.alert.back"));
    s.click("Port?1");
    expect(s.props.onAnswer).not.toHaveBeenCalled();
    expect(s.step()).toBe(t("board.chat.alert.step", { index: 2, total: 3 }));
    expect(s.what()).toEqual([alert3.steps![1].what]);
  });

  it("a several-answer step: tick boxes and Next once something is ticked", () => {
    const s = stack();
    s.click("Port?0");
    expect(s.boxes().map(b => b.props.checked)).toEqual([false, false, false]);
    expect(all(s.card(), cls("ca-pick-label")).map(textOf)).toEqual(["c0", "c1", "c2"]);
    const next = () => all(s.card(), el => el.type === "button" && textOf(el) === t("board.chat.alert.next"))[0];
    expect(next().props["aria-disabled"]).toBe(true);
    (next().props.onClick as () => void)();
    expect(s.step()).toBe(t("board.chat.alert.step", { index: 2, total: 3 }));
    (s.boxes()[1].props.onChange as () => void)();
    expect(next().props["aria-disabled"]).toBeUndefined();
    (next().props.onClick as () => void)();
    expect(s.step()).toBe(t("board.chat.alert.step", { index: 3, total: 3 }));
  });

  it("Back returns with the pick kept, in the actions row", () => {
    const s = stack();
    s.click("Port?1");
    const back = all(s.card(), el => el.type === "button" && textOf(el) === t("board.chat.alert.back"))[0];
    expect(all(one(s.card(), cls("ca-actions")), el => el === back)).toHaveLength(1);
    (back.props.onClick as () => void)();
    expect(s.step()).toBe(t("board.chat.alert.step", { index: 1, total: 3 }));
    const kept = all(s.card(), el => el.type === "button" && textOf(el) === "Port?1")[0];
    expect(kept.props["aria-pressed"]).toBe(true);
    expect(s.props.onAnswer).not.toHaveBeenCalled();
  });

  it("on the last step Send calls onAnswer once with every pick", () => {
    const s = stack();
    s.click("Port?1");
    (s.boxes()[2].props.onChange as () => void)();
    (s.boxes()[0].props.onChange as () => void)();
    s.click(t("board.chat.alert.next"));
    const send = () => all(s.card(), el => el.type === "button" && textOf(el) === t("board.chat.ask.send"))[0];
    expect(send().props["aria-disabled"]).toBe(true);
    (send().props.onClick as () => void)();
    expect(s.props.onAnswer).not.toHaveBeenCalled();
    s.click("Env?1");
    expect(s.props.onAnswer).not.toHaveBeenCalled();
    expect(send().props["aria-disabled"]).toBeUndefined();
    (send().props.onClick as () => void)();
    expect(s.props.onAnswer).toHaveBeenCalledTimes(1);
    expect(s.props.onAnswer).toHaveBeenCalledWith(alert3, alert3Choice([[1], [0, 2], [1]]));
  });

  it("Open in Chat stays on every step", () => {
    const s = stack();
    expect(s.buttons()).toContain(t("board.chat.alert.open"));
    s.click("Port?0");
    expect(s.buttons()).toContain(t("board.chat.alert.open"));
  });

  it("a busy card freezes the steps", () => {
    const s = stack({ answers: new Map([[answerKey(alert3), { kind: "pending" }]]) });
    for (const b of all(s.card(), cls("ca-answer"))) expect(b.props["aria-disabled"]).toBe(true);
    s.click("Port?0");
    expect(s.step()).toBe(t("board.chat.alert.step", { index: 1, total: 3 }));
  });

  it("a new block of the session starts again at step 1", () => {
    const s = stack();
    s.click("Port?0");
    s.m.rerender({ ...s.props, alerts: [{ ...alert3, since: alert3.since + 1 }] });
    vi.advanceTimersByTime(ALERT_EXIT_MS);
    expect(s.step()).toBe(t("board.chat.alert.step", { index: 1, total: 3 }));
  });

  it("a one-question card has no steps: an option press answers at once", () => {
    const one1 = make("s2", [Q("Port?")]);
    const s = stack({}, one1);
    expect(all(s.card(), cls("ca-step"))).toEqual([]);
    s.click("Port?1");
    expect(s.props.onAnswer).toHaveBeenCalledWith(one1, one1.choices[1]);
  });
});

describe("the kept pick shows on the card", () => {
  const css = sheetText().replace(/\/\*[\s\S]*?\*\//g, "");

  it("a chosen option carries Chat's accent edge, so Back shows what was picked", () => {
    expect(css).toMatch(/button\.btn\.ca-answer\[aria-pressed="true"\]\s*\{[^}]*border-color:\s*var\(--accent\)/);
  });

  it("with forced colours the chosen option keeps a system outline", () => {
    const forced = [...css.matchAll(/@media \(forced-colors: active\)\s*\{([\s\S]*?)\n\}/g)].map(m => m[1]).join("\n");
    expect(forced).toMatch(/button\.btn\.ca-answer\[aria-pressed="true"\][^{]*\{[^}]*outline:\s*2px solid Highlight/);
  });
});
