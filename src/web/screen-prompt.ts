// Claude Code's permission prompt and its plan approval, read off the live
// screen, as the Decision card draws them and as the keys that answer them.
// Pure: a screen's text in, a prompt out; a prompt and a pick in, keys out.
//
// WHY THE SCREEN AND NOT THE TRANSCRIPT. The transcript says a tool call is
// waiting, never what the prompt offers: the options change with the tool,
// the folder, the session's mode and the version (2.1 builds the plan's rows
// from its settings: "Yes, clear context… and auto-accept edits", "Yes,
// auto-accept edits", "Yes, manually approve edits", sometimes Ultraplan, and
// "No, keep planning"). So the rows are the screen's own, word for word, and a
// screen this file cannot read draws no card at all.
//
// WHAT CHAT MAY ANSWER (the Decision card's design: a row that changes the
// session's rules or mode is shown and locked, "only in the terminal"):
// - permission: "Yes" runs the call once; "No…" refuses it, and Claude stops
//   for your next message. "Yes, and don't ask again…", "Yes, allow…" and
//   "Yes, and always allow…" change the rules: locked.
// - plan: "Yes, manually approve edits" starts the plan and every edit still
//   asks; "No, keep planning" takes your words. Every other row changes the
//   mode or clears the context: locked.
//
// - message (a message another session sent, held for you): "Deliver" hands
//   it to Claude, "Deny" drops it and tells the sender. Both are answers.
//
// THE KEYS ARE THE PROMPT'S OWN (Claude Code 2.1's select, as in ask-keys.ts):
// a row's digit picks it; on a row that takes words ("No, keep planning") the
// digit opens the box, the words go in, then Enter once they show. Each step
// waits until the screen shows what it answers (use-terminal-session.ts).
//
// A HELD MESSAGE HAS NO NUMBERS. Claude Code (2.1.355) holds a message from a
// session whose permission mode differs and asks under the message's body:
//
//   Deliver by default: /config → Messaging → Messages from your other sessions
//   ❯ Deny — drop it and tell the sender it was declined
//     Deliver this message to Claude
//   ctrl+x a to always deliver › · esc to cancel
//
// A digit picks nothing there, so the pointer is moved with the arrows from
// the row it is on as the screen shows it, and Enter goes only once the
// pointer stands on the row chosen. The rows are read from the foot of the
// screen, under the body, whatever the body says.
import { DOWN_ARROW, flatScreen, lead, MAX_ASK_TEXT, type AskStep } from "./ask-keys";

export type PromptKind = "permission" | "plan" | "message";

export interface ScreenPrompt {
  kind: PromptKind;
  /** The prompt's question, the last sentence above its rows: "Do you want to proceed?". */
  question: string;
  /** The rows in order, as the screen draws them; row i is picked with digit i + 1. */
  options: string[];
  /** A held message's rows carry no digit: the row the pointer is on. */
  pointer?: number;
  /** And the pointer as drawn, with the space after it: "❯ ". */
  mark?: string;
}

/** A held message's question: the header Claude Code draws over it. */
export const HELD_QUESTION = "Held message from another session";
/** What tells a held message's prompt from any other rows that read "Deny":
 *  its header, its first line, or its help line, one of them on screen. */
const HELD_MARKS = [/Held message from another session/, /Another Claude session sent a message/, /\bto always deliver\b/];
/** A held message's row: an optional pointer, then "Deny…" or "Deliver…". */
const HELD_ROW = /^([❯›>]\s*)?((Deny|Deliver)\b.*?)\s*$/;
/** The hint over the rows, which reads like one. */
const HELD_HINT = /^Deliver by default\b/;
const UP_ARROW = "\x1b[A";

/** What Chat may do with a row. */
export type RowRole = "answer" | "words" | "locked";

/** The question at the end of the text over the rows: a permission prompt's
 *  ("Do you want to proceed?", "Do you want to make this edit to a.ts?") and
 *  the plan's ("Claude has written up a plan and is ready to execute. Would you
 *  like to proceed?"). The last one on the text wins, a path's dots included. */
const PERMISSION_QUESTION = /.*(Do you want to [^?]*\?)$/;
const PLAN_QUESTION = /.*(Would you like to proceed\?)$/;
/** The rows only a question prompt draws, under its own options. */
const QUESTION_ROW = /^(Type something\b|Chat about this\b)/;
/** A row: an optional pointer, its number, then its label. The prompt's
 *  pointer sits on exactly one row; a list in the assistant's own text has none. */
const ROW = /^([❯›]\s*)?(\d{1,2})\.\s+(\S.*?)\s*$/;
/** A frame's sides, which some prompts draw. */
const SIDES = /^[│┃|]\s?|\s?[│┃|]$/g;
/** Lines between two rows that are not rows (a description under its row). */
const MAX_GAP = 2;
/** Lines over the rows that may hold the question, a wrapped one included. */
const MAX_QUESTION_LINES = 4;

const clean = (line: string) => line.replace(SIDES, "").trim();

/** The rows of the last numbered list on screen that starts at 1, with the line it starts on. */
function lastRows(lines: string[]): { start: number; end: number; options: string[] } | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const first = ROW.exec(lines[i]);
    if (!first || first[2] !== "1") continue;
    const options = [first[3]];
    let pointers = first[1] ? 1 : 0;
    let end = i;
    let gap = 0;
    for (let j = i + 1; j < lines.length; j++) {
      const row = ROW.exec(lines[j]);
      if (row && Number(row[2]) === options.length + 1) {
        options.push(row[3]);
        if (row[1]) pointers++;
        end = j;
        gap = 0;
        continue;
      }
      if (row || !lines[j] || ++gap > MAX_GAP) break;
    }
    if (options.length >= 2 && pointers === 1) return { start: i, end, options };
  }
  return null;
}

/** The lines just over the rows, as one line: the question, wrapped or not, and what leads to it. */
function textOver(lines: string[], start: number): string {
  const above: string[] = [];
  let i = start - 1;
  while (i >= 0 && !lines[i]) i--;
  for (; i >= 0 && lines[i] && above.length < MAX_QUESTION_LINES; i--) above.unshift(lines[i]);
  return above.join(" ").replace(/\s+/g, " ").trim();
}

/** The selection list at the foot of the screen, read from its lines (each
 *  without a frame's sides): the last list that starts at 1 with the pointer
 *  on exactly one row, followed by nothing but its notes and help line. A
 *  list higher up is an old frame the program has moved on from, and a list
 *  with no pointer is text, not a choice. Null for anything else. */
export function bottomRows(lines: string[]): { start: number; end: number; options: string[] } | null {
  const rows = lastRows(lines);
  if (!rows) return null;
  const after = lines.slice(rows.end + 1).filter(Boolean);
  return after.length > MAX_GAP + 3 ? null : rows;
}

/** A screen's lines as bottomRows reads them. */
export function cleanLines(screen: string): string[] {
  return screen.split("\n").map(clean);
}

/** A held message's row, or null for any other line. */
function heldRow(line: string): { mark: string; label: string; word: string } | null {
  const m = HELD_ROW.exec(line);
  if (!m || HELD_HINT.test(m[2])) return null;
  return { mark: m[1] ?? "", label: m[2], word: m[3] };
}

/** The held message's prompt at the foot of the screen: its two rows, Deny
 *  and Deliver, one under the other, the pointer on exactly one, with no
 *  more than its help line under them. Null for anything else. */
export function readHeldPrompt(lines: string[], flat: string): ScreenPrompt | null {
  if (!HELD_MARKS.some(mark => mark.test(flat))) return null;
  let after = 0;
  for (let i = lines.length - 1; i >= 1; i--) {
    if (!lines[i]) continue;
    const second = heldRow(lines[i]);
    const first = second ? heldRow(lines[i - 1]) : null;
    if (first && second) {
      if (first.word === second.word || !!first.mark === !!second.mark) return null;
      const pointer = first.mark ? 0 : 1;
      const mark = (first.mark || second.mark).trim();
      // The space after the pointer as drawn: the screen is read whole, so it
      // is matched as it stands.
      const spaced = /\s$/.test(first.mark || second.mark) ? `${mark} ` : mark;
      return { kind: "message", question: HELD_QUESTION, options: [first.label, second.label], pointer, mark: spaced };
    }
    if (++after > MAX_GAP + 1) return null;
  }
  return null;
}

/** The permission prompt, plan approval or held message the screen shows, or null for anything else. */
export function readScreenPrompt(screen: string): ScreenPrompt | null {
  const lines = cleanLines(screen);
  const held = readHeldPrompt(lines, flatScreen(screen));
  if (held) return held;
  const rows = bottomRows(lines);
  if (!rows) return null;
  const text = textOver(lines, rows.start);
  const permission = PERMISSION_QUESTION.exec(text);
  // A question's own words may begin "Do you want to"; its rows give it away:
  // a permission prompt never offers your own words or a chat.
  if (permission && rows.options.some(label => QUESTION_ROW.test(label))) return null;
  if (permission) return { kind: "permission", question: permission[1], options: rows.options };
  const plan = PLAN_QUESTION.exec(text);
  if (plan && /\bplan\b/i.test(text)) return { kind: "plan", question: plan[1], options: rows.options };
  return null;
}

/** What Chat may do with row `label` of a `kind` prompt. */
export function rowRole(kind: PromptKind, label: string): RowRole {
  if (kind === "message") return heldWord(label) ? "answer" : "locked";
  if (kind === "permission") return /^Yes$/.test(label) || /^No\b/.test(label) ? "answer" : "locked";
  if (/^Yes, manually approve edits$/.test(label)) return "answer";
  return /^No, keep planning\b/.test(label) ? "words" : "locked";
}

/** A held message's row by its first word, "Deliver" or "Deny"; null for any other row. */
export function heldWord(label: string): "Deliver" | "Deny" | null {
  const m = /^(Deliver|Deny)\b/.exec(label);
  return m && !HELD_HINT.test(label) ? (m[1] as "Deliver" | "Deny") : null;
}

/** The words a row takes: one line, bounded. */
export function promptText(text: string | undefined): string {
  return (text ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, MAX_ASK_TEXT);
}

/** Whether two reads show the same prompt: the same kind, question and rows. */
export function samePrompt(a: ScreenPrompt | null, b: ScreenPrompt | null): boolean {
  return !!a && !!b && a.kind === b.kind && a.question === b.question
    && a.options.length === b.options.length && a.options.every((label, i) => label === b.options[i]);
}

/** Whether `b` is prompt `a` as it reads while an answer goes in: the same
 *  question and rows, but for a row that takes words, which then shows them. */
export function sameAsAnswered(a: ScreenPrompt, b: ScreenPrompt): boolean {
  return a.kind === b.kind && a.question === b.question && a.options.length === b.options.length
    && a.options.every((label, i) => label === b.options[i] || rowRole(a.kind, label) === "words");
}

/** A key that names the prompt: a different one starts the card over. */
export function promptId(prompt: ScreenPrompt): string {
  return `${prompt.kind}\n${prompt.question}\n${prompt.options.join("\n")}`;
}

/** Whether the screen shows `prompt`, read again. */
export function screenShowsPrompt(screen: string, prompt: ScreenPrompt): boolean {
  return samePrompt(readScreenPrompt(screen), prompt);
}

/** The steps that pick row `index` of a held message: the arrows from the
 *  row the pointer is on, while it is on that row, then Enter once it stands
 *  on the row chosen. Never a digit: the rows have none. */
export function heldSteps(prompt: ScreenPrompt, index: number): AskStep[] | null {
  const label = prompt.options[index];
  const from = prompt.pointer;
  if (prompt.kind !== "message" || label === undefined || from === undefined || !heldWord(label)) return null;
  const on = (i: number) => `${prompt.mark ?? "❯ "}${lead(prompt.options[i])}`;
  const enter: AskStep = { expect: [on(index)], keys: [{ input: "\r" }] };
  if (from === index) return [enter];
  const arrow = index > from ? DOWN_ARROW : UP_ARROW;
  const keys = Array.from({ length: Math.abs(index - from) }, () => ({ input: arrow }));
  return [{ expect: [on(from), lead(label)], keys }, enter];
}

/** The steps that pick row `index`, with `text` for a row that takes words; null when Chat may not. */
export function promptSteps(prompt: ScreenPrompt, index: number, text?: string): AskStep[] | null {
  const label = prompt.options[index];
  if (label === undefined) return null;
  if (prompt.kind === "message") return text === undefined ? heldSteps(prompt, index) : null;
  const role = rowRole(prompt.kind, label);
  const shows = [lead(prompt.question), ...prompt.options.map(option => lead(option))];
  const digit = { input: String(index + 1) };
  if (role === "answer") return text === undefined ? [{ expect: shows, keys: [digit] }] : null;
  if (role !== "words") return null;
  const words = promptText(text);
  if (!words) return null;
  return [
    { expect: shows, keys: [digit] },
    { expect: [], keys: [{ paste: words }] },
    { expect: [lead(words)], keys: [{ input: "\r" }] },
  ];
}

/** The screen as one line: for a test or a check that reads it whole. */
export { flatScreen };
