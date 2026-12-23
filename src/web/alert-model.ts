// What an alert card says about a session that waits on you, and which
// answers it offers. Pure: the board's facts in, the card's model out.
//
// THE ANSWERS ARE FEW ON PURPOSE. A permission prompt offers "Allow once"
// (the prompt's row 1, "Yes", nothing more) and "Deny" (its "No" row); a
// question with one single-choice question offers its options, four at most.
// A message another session sent, which Claude Code holds for you, offers
// "Deliver" and "Deny", its two rows by their words. A plan, a question with
// several parts or several picks, a session the deck cannot answer from Chat
// (Codex, opencode, Copilot): "Open in Chat" alone. So does a prompt the deck
// does not know: a permission whose sentence is not Claude Code's "needs your
// permission", or that names no call at all, is opened, never answered blind.
// Every answer is an intent (answer-intent.ts) that the prompt's own card
// presses once its words are checked, never a key sent from here.
import type { BlockedSession } from "./ambient-counts";
import type { IntentKind } from "./answer-intent";
import { t as tNow, type TFunction } from "./i18n";
import type { ToolCall } from "./types";
import { alertQuestion, ASK_TOOL, waitingHeadline, waitingSubject } from "./waiting-subject";

export { alertQuestion, MAX_ALERT_OPTIONS, type AlertQuestion } from "./waiting-subject";

export type AlertKind = "permission" | "question" | "plan" | "message" | "other";

/** One answer button. */
export interface AlertChoice {
  /** The button's words. */
  text: string;
  /** The words of the prompt's row it picks. */
  label: string;
  /** The row's place, from 0; null for a row found by its words (Deny, Deliver). */
  index: number | null;
  intent: IntentKind;
  /** The rows ticked, by place, for a question that takes several answers:
   *  the card's Send carries them (multiChoice). */
  picks?: number[];
}

export interface AlertModel {
  sessionId: string;
  /** The session's name, as the waiting queue says it. */
  name: string;
  kind: AlertKind;
  /** What it asks, as every surface says it: "Allow this command?",
   *  "Choose an answer: …", "Approve the plan?", "Your turn". */
  what: string;
  /** The call a permission is about, under `what`: the command, the file. */
  call?: string;
  /** The call the alert names, compared against the card's (answer-intent.ts sameCall). */
  detail?: string;
  /** The block's start: another block is another alert. */
  since: number;
  /** The answer buttons, or for a question that takes several answers its
   *  tick boxes; none means "Open in Chat" alone. */
  choices: AlertChoice[];
  /** The one question the choices answer, as the prompt on screen words it:
   *  what an answer is checked against before any key goes (alert-answer.ts).
   *  `multi`: it takes several answers, ticked and sent together. */
  ask?: { question: string; options: string[]; preview?: boolean; multi?: boolean };
}

/** The answer a several-answer question's Send gives: the rows ticked, in
 *  their order on the prompt. Null when the alert takes no such answer or
 *  nothing it offers is ticked. */
export function multiChoice(alert: AlertModel, ticked: readonly number[], text: string): AlertChoice | null {
  const ask = alert.ask;
  if (!ask?.multi) return null;
  const picks = [...new Set(ticked)].filter(n => Number.isInteger(n) && n >= 0 && n < ask.options.length).sort((a, b) => a - b);
  if (!picks.length) return null;
  return { text, label: picks.map(n => ask.options[n]).join(", "), index: null, intent: "question", picks };
}

/** The session's newest call still in flight, which is the one a prompt that
 *  just went up is about (waiting-block.ts blockedCall). */
export function pendingCall(calls: Iterable<ToolCall>, owner: (agentId: string | undefined) => string | undefined, sessionId: string, since: number): ToolCall | null {
  let newest: ToolCall | null = null;
  for (const call of calls) {
    if (call.endedAt != null || owner(call.agentId) !== sessionId) continue;
    // A call that began after the block cannot be what it is about.
    if (call.startedAt > since + 1000) continue;
    if (!newest || call.startedAt > newest.startedAt) newest = call;
  }
  return newest;
}

export interface AlertFacts {
  /** The session's provider: only Claude's prompts are answered from Chat. */
  provider?: string;
  /** The session's newest call in flight (pendingCall). */
  pending?: ToolCall | null;
}

/** Claude Code's own sentence for a tool's permission, "Claude needs your
 *  permission to use Bash", or none at all. */
const PERMISSION_SENTENCE = /\bneeds\b.*\bpermission\b/i;

/** Whether a Claude permission is one the alert may answer: about a call it
 *  can name, in Claude Code's own words for a permission (or no words). Any
 *  other dialog Claude Code raises as a permission is opened, not answered. */
export function knownPermission(message: string | undefined, toolName: string | undefined): boolean {
  if (!toolName) return false;
  return !message || PERMISSION_SENTENCE.test(message);
}

/** The card for a waiting session. */
export function alertFor(b: BlockedSession, facts: AlertFacts = {}, tr: TFunction = tNow): AlertModel {
  const name = b.name ?? b.label;
  const base = { sessionId: b.id, name, since: b.waiting.since };
  const claude = (facts.provider ?? "claude") === "claude";
  const subject = waitingSubject(b.waiting, facts.pending);
  // The one line every surface says for this block.
  const what = waitingHeadline(b.waiting, tr, facts.pending);
  if (subject.kind === "plan") {
    return { ...base, kind: "plan", what, choices: [] };
  }
  if (subject.kind === "question") {
    const asked = facts.pending?.name === ASK_TOOL ? alertQuestion(facts.pending.input) : null;
    const choices: AlertChoice[] = claude && asked?.options
      ? asked.options.map((label, index) => ({ text: label, label, index, intent: "question" as const }))
      : [];
    return { ...base, kind: "question", what, choices,
      ...(choices.length && asked?.options ? { ask: { question: asked.question, options: asked.options, ...(asked.preview ? { preview: true } : null), ...(asked.multi ? { multi: true } : null) } } : null) };
  }
  if (subject.kind === "message") {
    // Deliver first: it is what the person came for; Deny is one press away.
    const choices: AlertChoice[] = claude ? [
      { text: tr("board.chat.alert.deliver"), label: "Deliver", index: null, intent: "message" },
      { text: tr("board.chat.alert.deny"), label: "Deny", index: null, intent: "message" },
    ] : [];
    return { ...base, kind: "message", what, choices };
  }
  if (subject.kind === "permission") {
    const tool = subject.tool;
    const choices: AlertChoice[] = claude && knownPermission(b.waiting.message, tool?.name) ? [
      { text: tr("board.chat.alert.allowOnce"), label: "Yes", index: 0, intent: "permission" },
      { text: tr("board.chat.alert.deny"), label: "No", index: null, intent: "permission" },
    ] : [];
    // A command is compared with the card's own line; a path may be spelled
    // another way there, and its prompt's words are checked all the same.
    // "Allow this command?" names the kind of call; the line under it says which.
    return { ...base, kind: "permission", what, ...(tool?.preview ? { call: tool.preview } : null),
      ...(tool?.name === "Bash" && tool.preview ? { detail: tool.preview } : null), choices };
  }
  // Nothing asked: the turn ended. Claude Code's own sentence for it says no
  // more than whose move it is, so the card says that, as every surface does.
  return { ...base, kind: "other", what, choices: [] };
}
