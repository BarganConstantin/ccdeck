// Claude Code holds a message another Claude session sent until it is
// delivered or denied. Its two rows carry no numbers and the pointer starts on
// Deny, so an answer walks the pointer to the row named by its first word, a
// key at a time, each only once the screen shows where the pointer is. A
// prompt the deck does not know is opened, never answered blind.
import { describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);

import { HELD_QUESTION, heldWord, promptSteps, readScreenPrompt } from "../screen-prompt";
import { DOWN_ARROW } from "../ask-keys";
import { alertFor, knownPermission } from "../alert-model";
import { planAnswer } from "../alert-answer";
import { allowable, notifiedIntent } from "../use-chat-alerts";
import { isHeldMessage, waitingHeadline, waitingSubject } from "../waiting-subject";
import { promptDecision } from "../prompt-decision";
import { intentTarget, intentStep } from "../use-intent-press";
import { answerIntents } from "../answer-intent";
import { stageStatusFrom } from "../components/terminal/stage-model";
import { t } from "../i18n";
import type { BlockedSession } from "../ambient-counts";

const T0 = 1_700_000_000_000;
const NOTICE = "A message from another session needs your approval";

const screen = (pointerOnDeliver = false) => [
  " Held message from another session",
  "",
  " Another Claude session sent a message: from uds:/tmp/peer.sock (peer claims name \"builder\")",
  " ┌──────────────────────────────────────┐",
  " │ Please run the tests and tell me.     │",
  " └──────────────────────────────────────┘",
  "",
  " Deliver by default: /config → Messaging → Messages from your other sessions",
  "",
  `${pointerOnDeliver ? "  " : " ❯"} Deny — drop it and tell the sender it was declined`,
  `${pointerOnDeliver ? " ❯" : "  "} Deliver this message to Claude`,
  "",
  " ctrl+x a to always deliver › · esc to cancel",
].join("\n");

const BASH = [
  " Bash command", "", "   npm test", "", " Do you want to proceed?",
  " ❯ 1. Yes", "   2. Yes, and don't ask again for npm test commands", "   3. No",
].join("\n");

const held = (over: Partial<BlockedSession["waiting"]> = {}): BlockedSession => ({
  id: "s1", label: "s1",
  waiting: { kind: "permission", message: NOTICE, since: T0, ...over },
} as BlockedSession);

describe("the held message, read off the screen", () => {
  it("is a message prompt with its two rows in screen order, the pointer on Deny", () => {
    const p = readScreenPrompt(screen());
    expect(p).toMatchObject({ kind: "message", question: HELD_QUESTION, pointer: 0, mark: "❯ " });
    expect(p?.options.map(heldWord)).toEqual(["Deny", "Deliver"]);
  });
  it("knows the pointer moved to Deliver", () => {
    expect(readScreenPrompt(screen(true))).toMatchObject({ kind: "message", pointer: 1 });
  });
  it("does not take the 'Deliver by default' hint for a row", () => {
    const p = readScreenPrompt(screen());
    expect(p?.options.some(label => /by default/.test(label))).toBe(false);
  });
  it("is not read where the held header is missing", () => {
    expect(readScreenPrompt([" ❯ Deny it", "   Deliver it"].join("\n"))).toBeNull();
  });
  it("leaves the permission prompt to its own reader", () => {
    expect(readScreenPrompt(BASH)).toMatchObject({ kind: "permission" });
  });
});

describe("the keys that answer it", () => {
  const p = readScreenPrompt(screen())!;
  it("Deny with the pointer on it is Enter, once the screen shows the pointer there", () => {
    expect(promptSteps(p, 0)).toEqual([{ expect: ["❯ Deny — drop it and tell the"], keys: [{ input: "\r" }] }]);
  });
  it("Deliver walks the pointer down one row, then Enter once it sits on Deliver", () => {
    expect(promptSteps(p, 1)).toEqual([
      { expect: ["❯ Deny — drop it and tell the", "Deliver this message to Claude"], keys: [{ input: DOWN_ARROW }] },
      { expect: ["❯ Deliver this message to Claude"], keys: [{ input: "\r" }] },
    ]);
  });
  it("Deny from Deliver walks up", () => {
    const moved = readScreenPrompt(screen(true))!;
    expect(promptSteps(moved, 0)?.[0].keys).toEqual([{ input: "\x1b[A" }]);
  });
  it("takes no words", () => {
    expect(promptSteps(p, 1, "hello")).toBeNull();
  });
});

describe("what every surface says for it", () => {
  it("is a message, not a permission for a tool", () => {
    expect(isHeldMessage(NOTICE)).toBe(true);
    expect(waitingSubject(held().waiting)).toEqual({ kind: "message" });
    expect(waitingHeadline(held().waiting, t)).toBe(t("board.decision.title.message"));
  });
  it("is a message even beside a tool the deck guessed", () => {
    expect(waitingSubject(held({ tool: { name: "Bash", preview: "npm test" } }).waiting)).toEqual({ kind: "message" });
  });
});

describe("the alert", () => {
  it("offers Deliver first, then Deny, each found by its words", () => {
    const a = alertFor(held(), { provider: "claude" });
    expect(a.kind).toBe("message");
    expect(a.choices.map(c => [c.label, c.index, c.intent])).toEqual([["Deliver", null, "message"], ["Deny", null, "message"]]);
  });
  it("presses the matching row of the screen as it is now", () => {
    const a = alertFor(held(), { provider: "claude" });
    expect(planAnswer(a, a.choices[0], screen())).toMatchObject({ ok: true, steps: [{ keys: [{ input: DOWN_ARROW }] }, { keys: [{ input: "\r" }] }] });
    expect(planAnswer(a, a.choices[1], screen())).toMatchObject({ ok: true, steps: [{ keys: [{ input: "\r" }] }] });
    expect(planAnswer(a, a.choices[0], screen(true))).toMatchObject({ ok: true, steps: [{ keys: [{ input: "\r" }] }] });
  });
  it("sends nothing when the screen shows another prompt", () => {
    const a = alertFor(held(), { provider: "claude" });
    expect(planAnswer(a, a.choices[0], BASH)).toEqual({ ok: false, reason: "changed" });
  });
  it("offers no answer for another provider", () => {
    expect(alertFor(held(), { provider: "codex" }).choices).toEqual([]);
  });
});

describe("a prompt the deck does not know is opened, never answered", () => {
  it("a permission with no tool has no Allow or Deny", () => {
    expect(alertFor(held({ message: "Claude needs your permission" }), { provider: "claude" }).choices).toEqual([]);
  });
  it("a permission in words Claude Code does not use for a tool has no Allow or Deny", () => {
    const b = held({ message: "Something else needs a decision", tool: { name: "Bash", preview: "npm test" } });
    expect(alertFor(b, { provider: "claude" }).choices).toEqual([]);
  });
  it("Claude Code's own permission still gets Allow once and Deny", () => {
    const b = held({ message: "Claude needs your permission to use Bash", tool: { name: "Bash", preview: "npm test" } });
    expect(alertFor(b, { provider: "claude" }).choices.map(c => c.label)).toEqual(["Yes", "No"]);
    expect(knownPermission(undefined, "Bash")).toBe(true);
    expect(knownPermission("Claude needs your permission to use Bash", undefined)).toBe(false);
  });
});

describe("Deliver from the notification", () => {
  it("becomes a message intent for Deliver", () => {
    expect(notifiedIntent(held())).toEqual({ sessionId: "s1", kind: "message", choiceLabel: "Deliver", choiceIndex: null, since: T0 });
  });
  it("a permission's Allow once stays the Yes row", () => {
    const b = held({ message: "Claude needs your permission to use Bash", tool: { name: "Bash", preview: "npm test" } });
    expect(notifiedIntent(b)).toMatchObject({ kind: "permission", choiceLabel: "Yes", choiceIndex: 0, detail: "npm test" });
  });
  it("is dropped when the notification was for another kind of prompt", () => {
    expect(allowable({ sessionId: "s1", action: "allow", kind: "message", since: T0 }, [held()])).not.toBeNull();
    expect(allowable({ sessionId: "s1", action: "allow", kind: "permission", since: T0 }, [held()])).toBeNull();
    const b = held({ message: "Claude needs your permission to use Bash", tool: { name: "Bash", preview: "" } });
    expect(allowable({ sessionId: "s1", action: "allow", kind: "message", since: T0 }, [b])).toBeNull();
  });
});

describe("the Chat card", () => {
  const card = promptDecision(readScreenPrompt(screen())!, [], "builder", t);
  it("asks whether to deliver, and says the message is read in Term", () => {
    expect(card).toMatchObject({ kind: "message", title: t("board.decision.title.message"), caption: t("board.decision.messageInTerm") });
  });
  it("names the rows by their word, Deny as the card's No", () => {
    expect(card.options).toEqual([
      { label: "Deny", sub: t("board.decision.sub.decline"), cancel: true },
      { label: "Deliver", sub: t("board.decision.sub.deliver") },
    ]);
  });
  it("an alert's Deliver presses the Deliver row of this card", () => {
    const target = intentTarget(card, []);
    expect(target?.kind).toBe("message");
    const intent = answerIntents.put({ sessionId: "s9", kind: "message", choiceLabel: "Deliver", choiceIndex: null, since: T0 }, T0);
    expect(intentStep(intent, target, T0 + 1)).toEqual({ kind: "arm", index: 1 });
    answerIntents.drop("s9");
  });
  it("a permission intent meeting it is given up", () => {
    const intent = answerIntents.put({ sessionId: "s9", kind: "permission", choiceLabel: "Yes", choiceIndex: 0, since: T0 }, T0);
    expect(intentStep(intent, intentTarget(card, []), T0 + 1)).toEqual({ kind: "drop", reason: "changed" });
    answerIntents.drop("s9");
  });
});

describe("the stage reads the screen for it", () => {
  it("says the wait is a held message", () => {
    expect(stageStatusFrom({ active: false, waiting: { since: T0, held: true } }, T0 + 5000)).toMatchObject({ state: "waiting", held: true });
    expect(stageStatusFrom({ active: false, waiting: { since: T0 } }, T0 + 5000).held).toBeUndefined();
  });
});
