// What a waiting session is waiting FOR, in one rule every surface shares: the
// alert card, the waiting card on the stage, the queue, the Sessions row, the
// desktop notification and the Decision card.
//
// Claude Code raises the same notification for a tool permission, for a
// multiple-choice question (AskUserQuestion) and for a plan to approve
// (ExitPlanMode), and the deck infers the call from the stream. So a question
// or a plan often arrives as a "permission" block whose tool is the question
// tool, and a surface that reads the kind alone says "Allow AskUserQuestion?"
// where the person has to choose an answer.
//
//   permission - a real tool permission: "Allow this command?", "Allow this
//                edit?", "Allow {tool}?", "Allow this step?"
//   question   - a choice to make: "Choose an answer" and the question
//   plan       - a plan to approve
//   idle       - nothing is asked: the turn ended, or an empty prompt: "Your turn"
import { t as tNow, type TFunction } from "./i18n";
import type { BlockedTool, ToolCall, WaitingBlock } from "./types";
import { CODEX_SHELL_TOOLS } from "./tool-taxonomy";

export const ASK_TOOL = "AskUserQuestion";
export const PLAN_TOOL = "ExitPlanMode";

/** The most options a question card offers as buttons. */
export const MAX_ALERT_OPTIONS = 4;

/** A question the call asked, as the card offers it: its words and, when it
 *  is one single-choice question, its options. */
export interface AlertQuestion {
  question: string;
  options: string[];
}

/** One question of an AskUserQuestion call, as the card can answer it. */
export interface AlertAsk {
  question: string;
  options: string[];
  /** Its options carry a preview (single choice only: the card cannot draw it beside several picks). */
  preview?: boolean;
  /** It takes several answers, offered as tick boxes. */
  multi?: boolean;
}

/** THE rule for one question, shared by a one-question call and each question
 *  of a several-question call: its words, and its options when the card can
 *  answer it (2 to MAX_ALERT_OPTIONS, every label non-empty; a several-answer
 *  question with option previews is not). Null for a question with no words. */
function askedQuestion(q: unknown): { question: string; options: string[] | null; preview?: boolean; multi?: boolean } | null {
  const first = (q && typeof q === "object" ? q : {}) as { question?: unknown; options?: unknown; multiSelect?: unknown };
  const question = typeof first.question === "string" ? first.question.trim() : "";
  if (!question) return null;
  if (!Array.isArray(first.options)) return { question, options: null };
  const options = first.options.map(o => (o && typeof o === "object" && typeof (o as { label?: unknown }).label === "string" ? (o as { label: string }).label.trim() : ""));
  if (options.length < 2 || options.length > MAX_ALERT_OPTIONS || options.some(o => !o)) return { question, options: null };
  const preview = first.options.some(o => !!o && typeof o === "object" && typeof (o as { preview?: unknown }).preview === "string" && (o as { preview: string }).preview.length > 0);
  if (first.multiSelect === true) return preview ? { question, options: null } : { question, options, multi: true };
  return { question, options, ...(preview ? { preview } : null) };
}

const questionsOf = (input: unknown): unknown[] | null => {
  if (!input || typeof input !== "object") return null;
  const questions = (input as { questions?: unknown }).questions;
  return Array.isArray(questions) && questions.length > 0 ? questions : null;
};

/** The one question of an AskUserQuestion call's input that can be answered
 *  from an alert, or null: several questions, no options, or more than the
 *  card offers. `question` is set whenever the input has one. A question that
 *  takes several answers is offered as tick boxes (`multi`), unless its
 *  options carry a preview, a layout the alert does not draw. */
export function alertQuestion(input: unknown): { question: string; options: string[] | null; preview?: boolean; multi?: boolean } | null {
  const questions = questionsOf(input);
  if (!questions) return null;
  const first = askedQuestion(questions[0]);
  if (!first) return null;
  return questions.length !== 1 ? { question: first.question, options: null } : first;
}

/** The questions of a call that asks two or more, when the card can answer
 *  every one of them (askedQuestion's rule for each), stepping through them;
 *  otherwise null: one failing question leaves the whole call to Chat. */
export function alertQuestions(input: unknown): AlertAsk[] | null {
  const questions = questionsOf(input);
  if (!questions || questions.length < 2) return null;
  const out: AlertAsk[] = [];
  for (const q of questions) {
    const asked = askedQuestion(q);
    if (!asked?.options) return null;
    out.push({ question: asked.question, options: asked.options, ...(asked.preview ? { preview: true } : null), ...(asked.multi ? { multi: true } : null) });
  }
  return out;
}

/** Whether an AskUserQuestion input lets you pick more than one answer. */
export function questionIsMulti(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  const questions = (input as { questions?: unknown }).questions;
  return Array.isArray(questions) && questions.some(q => !!q && typeof q === "object" && (q as { multiSelect?: unknown }).multiSelect === true);
}

/** The most characters of a question a one-line surface keeps. */
const QUESTION_MAX = 160;

/** The words a blocked tool keeps of an AskUserQuestion input: the first
 *  question, one line. Null for an input with none. */
export function questionPreview(input: unknown): string | null {
  const asked = alertQuestion(input);
  if (!asked) return null;
  const line = asked.question.replace(/\s+/g, " ");
  return line.length > QUESTION_MAX ? `${line.slice(0, QUESTION_MAX - 1)}…` : line;
}

/** The session's newest call still in flight, as the stream shows it; the alert
 *  passes it so the question's own words can be read from the call. */
export type WaitingSubject =
  | { kind: "permission"; tool?: BlockedTool }
  | { kind: "question"; question?: string; multi?: boolean }
  | { kind: "plan" }
  | { kind: "message" }
  | { kind: "idle" };

/** Whether Claude Code's sentence is about a message another session sent
 *  and Claude Code holds for you to deliver or deny: "A message from another
 *  session needs your approval". It comes as a permission with no tool. */
export function isHeldMessage(message: string | undefined): boolean {
  return /\bmessage from another session\b/i.test(message ?? "");
}

/** The tool Claude Code's own permission sentence names, "Claude needs your
 *  permission to use Bash", or undefined. Codex sends no sentence and opencode
 *  names no tool. */
export function messageTool(message: string | undefined): string | undefined {
  return /\bpermission to use ([A-Za-z_][\w-]*)/.exec(message ?? "")?.[1];
}

/** What the block waits for. `pending` is the call in flight when the caller
 *  has it (the alert does); the block's own tool is read otherwise. A tool
 *  Claude Code's sentence names wins over both: they are the deck's guess from
 *  the stream, the sentence is what Claude Code asks about. */
export function waitingSubject(w: WaitingBlock, pending?: ToolCall | null): WaitingSubject {
  // A held message is not a tool's call, whatever call the stream guessed.
  if (w.kind === "permission" && isHeldMessage(w.message)) return { kind: "message" };
  const said = w.kind === "permission" ? messageTool(w.message) : undefined;
  const callName = said ?? pending?.name ?? w.tool?.name;
  if (callName === PLAN_TOOL) return { kind: "plan" };
  // An asked block is a question whatever call the stream guessed beside it.
  if (callName === ASK_TOOL || w.kind === "asked") {
    const call = pending?.name === ASK_TOOL ? pending : null;
    const question = (call ? alertQuestion(call.input)?.question : "")
      || (w.tool?.name === ASK_TOOL ? w.tool.preview : "")
      || (w.kind === "asked" ? w.message : "");
    const multi = (call ? questionIsMulti(call.input) : false) || (w.tool?.name === ASK_TOOL && w.tool.multi === true);
    return { kind: "question", ...(question ? { question } : null), ...(multi ? { multi: true as const } : null) };
  }
  if (w.kind === "permission") {
    // The guess keeps its preview only when it is the call the sentence names.
    const tool = w.tool && (!said || w.tool.name === said) ? w.tool : said ? { name: said, preview: "" } : undefined;
    return { kind: "permission", ...(tool ? { tool } : null) };
  }
  return { kind: "idle" };
}

/** Whether a tool name is one that asks a question or a plan, never a
 *  permission: it must not be worded as "Allow {tool}?". */
export function isAskingTool(name: string | undefined): boolean {
  return name === ASK_TOOL || name === PLAN_TOOL;
}

/** The tools whose permission is an edit to a file. */
export const EDIT_TOOLS: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"]);

/** Whether a tool runs a command: Claude's Bash, or a Codex shell tool. */
export function isCommandTool(name: string): boolean {
  return name === "Bash" || CODEX_SHELL_TOOLS.has(name);
}

/** What a permission asks, by the call it is about: "Allow this command?",
 *  "Allow this edit?", "Allow {tool}?", or "Allow this step?" when no one call
 *  can be named. The Decision card asks the same. */
export function permissionTitle(toolName: string | undefined, tr: TFunction = tNow): string {
  if (!toolName) return tr("board.decision.title.step");
  if (isCommandTool(toolName)) return tr("board.decision.title.command");
  if (EDIT_TOOLS.has(toolName)) return tr("board.decision.title.edit");
  return tr("board.decision.title.tool", { tool: toolName });
}

/** The one line every surface says for a waiting block: "Allow…" for a
 *  permission, "Choose an answer" and the question, "Approve the plan?", or
 *  "Your turn" when nothing is asked. */
export function waitingHeadline(w: WaitingBlock, tr: TFunction = tNow, pending?: ToolCall | null): string {
  const asks = subjectSentence(w, tr, pending);
  if (asks) return asks;
  const subject = waitingSubject(w, pending);
  if (subject.kind === "permission") return permissionTitle(subject.tool?.name, tr);
  return tr("board.yourTurn");
}

/** The sentence for a question, a plan or a held message, or null for a permission or an idle
 *  block, which keep their own wording. A block that came as a plain question
 *  already carries the question as its message, which stays. */
export function subjectSentence(w: WaitingBlock, tr: TFunction = tNow, pending?: ToolCall | null): string | null {
  const subject = waitingSubject(w, pending);
  if (subject.kind === "plan") return tr("board.decision.title.plan");
  if (subject.kind === "message") return tr("board.decision.title.message");
  if (subject.kind !== "question") return null;
  if (w.kind === "asked" && w.tool?.name !== ASK_TOOL && w.message) return w.message;
  const lead = subject.multi ? tr("board.chat.ask.multi") : tr("board.waiting.choose");
  return subject.question ? tr("board.waiting.withQuestion", { lead, question: subject.question }) : lead;
}
