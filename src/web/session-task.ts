// A new session that starts on a tracker task: what the agent is first told,
// and what the session is called. Pure, so the rules are tested without a page.
//
// The agent is told in words only: the task's key, title, kind, status, link
// and description as plain text. It is never handed the tracker's token or a
// way to write to the tracker; the deck reads the task, the agent works on it.

/** The task a new session starts on, as the picker holds it. */
export interface TaskRef {
  /** The deck's connection the task was read through. */
  connectionId: string;
  key: string;
  summary: string;
  /** The task's own address in the tracker. */
  url: string;
  type?: string;
  status?: string;
}

/** The task as the picker keeps it, from an issue the deck read. */
export function taskOf(
  connectionId: string,
  issue: { key: string; summary: string; url: string; type?: { name: string } | null; status?: { name: string } | null },
): TaskRef {
  return { connectionId, key: issue.key, summary: issue.summary, url: issue.url, type: issue.type?.name, status: issue.status?.name };
}

/** What a session started on a task carries: its first message and its name. */
export interface TaskStart {
  prompt: string;
  name: string;
}

/** The longest description sent, in characters. */
export const TASK_DESCRIPTION_MAX = 4000;
/** The longest session name made of a task. */
export const TASK_NAME_MAX = 80;

/** Every character a terminal reads as a key or a command rather than as
 *  text: C0 but the line break and the tab, DEL, and C1. A task is written by
 *  other people and its words are pasted into the agent, so an escape in them
 *  must neither end the paste nor press a key (a mode switch, a submit). */
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** `text` with no character a terminal would act on; line breaks and tabs stay. */
export const withoutControls = (text: string) => text.replace(/\r\n?/g, "\n").replace(CONTROLS, "");

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The plain text of a tracker's rendered description: block ends become line
 *  breaks, list items get a dash, tags go, entities are read. */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  const text = String(html)
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    // A line break between two tags is the source's layout, not the text's.
    .replace(/>[ \t]*\r?\n\s*</g, "><")
    .replace(/<br\s*\/?>/gi, "\n")
    // Jira wraps each list item and table cell in a paragraph: its end is
    // the item's or the cell's, not a line of its own.
    .replace(/<\/p>\s*(<\/(li|td|th)>)/gi, "$1")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|h[1-6]|ul|ol|pre|blockquote|table)>/gi, "\n\n")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<\/(td|th)>/gi, "  ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] === "#") {
        const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      }
      return ENTITIES[name.toLowerCase()] ?? whole;
    });
  return text
    .replace(/\r\n?/g, "\n")
    .replace(CONTROLS, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** `text` cut to `max` characters at a word end where it can, with an ellipsis. */
export function trimText(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const cut = chars.slice(0, max).join("");
  const space = cut.lastIndexOf(" ");
  const nl = cut.lastIndexOf("\n");
  const at = Math.max(space, nl);
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

/** One line: runs of space made one, controls taken out, cut to `max`. */
const oneLine = (text: string, max: number) => trimText(withoutControls(text.replace(/\s+/g, " ")).trim(), max);

/** The first message of a session on `task`. `description` is plain text. */
export function taskPrompt(task: Pick<TaskRef, "key" | "summary" | "url" | "type" | "status">, description = ""): string {
  const lines = [`Work on Jira task ${oneLine(task.key, 60)}: ${oneLine(task.summary, 300)}`];
  const facts = [task.type ? `Type: ${oneLine(task.type, 60)}` : "", task.status ? `Status: ${oneLine(task.status, 60)}` : ""].filter(Boolean);
  if (facts.length) lines.push("", facts.join(" · "));
  if (task.url) lines.push(oneLine(task.url, 500));
  const body = trimText(withoutControls(description).trim(), TASK_DESCRIPTION_MAX);
  if (body) lines.push("", "Description:", body);
  return withoutControls(lines.join("\n"));
}

/** The session's name: "PAY-123 Fix the checkout total". */
export function taskName(task: Pick<TaskRef, "key" | "summary">): string {
  return oneLine(`${task.key} ${task.summary}`, TASK_NAME_MAX);
}

/** What a start on `task` carries: null for no task, or an agent that takes
 *  no first message (a plain terminal). */
export function taskStart(agent: string, task: TaskRef | null, description = ""): TaskStart | null {
  if (!task || (agent !== "claude" && agent !== "codex")) return null;
  return { prompt: taskPrompt(task, description), name: taskName(task) };
}

/** Whether an agent's screen is ready to be told something: it has drawn, and
 *  it is not asking a question first (the folder trust choice, a permission). */
export function readyForFirstMessage(screen: string): boolean {
  const flat = screen.replace(/\s+/g, " ").trim();
  if (!flat) return false;
  if (/\b1\.\s/.test(flat) && /\b2\.\s/.test(flat)) return false;
  if (/\b(do you trust|trust the contents|trust this folder|press enter to continue)\b/i.test(flat)) return false;
  return true;
}
