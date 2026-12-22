// What a waiting session is waiting FOR, in the words `ccdeck tui`, the CLI and
// the closed-deck notification say it: the rule src/web/waiting-subject.ts
// gives every surface of the app, read off the summary's waiting block.
//
// WRITTEN TWICE BECAUSE IT HAS TO BE. waiting-subject.ts is TypeScript bundled
// for the browser and this runs in bare node, so neither can import the other.
// waiting-words-mirror.test.ts runs both over the same blocks and fails the
// day they disagree.
//
// The summary's block is smaller than the app's: `tool` is a name or null (the
// call the stream guessed, session-summary.mjs), with no input, so a question
// raised as a permission has no words of its own here and says the lead alone.
//
//   permission - "Allow this command?", "Allow this edit?", "Allow {tool}?",
//                "Allow this step?"
//   question   - "Choose an answer", with the question when the block carries it
//   plan       - "Approve the plan?"
//   message    - "Deliver a message from another session?", Claude Code's
//                prompt for a message another session sent and it holds
//   idle       - "Your turn"
//
// English only, as the rest of the TUI and the CLI.

export const ASK_TOOL = "AskUserQuestion";
export const PLAN_TOOL = "ExitPlanMode";

/** The tools whose permission is an edit to a file. */
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"]);
/** Claude's Bash and the Codex tools that run a command (CODEX_SHELL_TOOLS in
 *  tool-taxonomy.ts). */
const COMMAND_TOOLS = new Set(["Bash", "exec", "shell", "exec_command", "shell_command", "write_stdin", "wait"]);

/** The tool Claude Code's own permission sentence names, "Claude needs your
 *  permission to use Bash", or undefined. Codex sends no sentence and opencode
 *  names no tool. */
export function messageTool(message) {
  return /\bpermission to use ([A-Za-z_][\w-]*)/.exec(typeof message === "string" ? message : "")?.[1];
}

/** Whether Claude Code's sentence is about a message another session sent
 *  and Claude Code holds: "A message from another session needs your approval". */
export function isHeldMessage(message) {
  return /\bmessage from another session\b/i.test(typeof message === "string" ? message : "");
}

/** What a permission asks, by the call it is about. */
export function permissionLine(toolName) {
  if (!toolName) return "Allow this step?";
  if (COMMAND_TOOLS.has(toolName)) return "Allow this command?";
  if (EDIT_TOOLS.has(toolName)) return "Allow this edit?";
  return `Allow ${toolName}?`;
}

/** On one line and without the bytes a terminal acts on, as `oneLine` in
 *  cli-lines.mjs: the message and the tool name came from somewhere else. */
const clean = (s) => (typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim() : "");

/** The one line a waiting block says, or "" for no block. A tool Claude
 *  Code's sentence names wins over the stream's guess; an asked block is a
 *  question whatever call was guessed beside it, and a plain question keeps
 *  its own words. */
export function waitingLine(w) {
  if (!w || typeof w !== "object") return "";
  const message = clean(w.message);
  if (w.kind === "permission" && isHeldMessage(message)) return "Deliver a message from another session?";
  const guess = clean(w.tool) || undefined;
  const said = w.kind === "permission" ? messageTool(message) : undefined;
  const name = said ?? guess;
  if (name === PLAN_TOOL) return "Approve the plan?";
  if (name === ASK_TOOL || w.kind === "asked") {
    if (w.kind === "asked" && guess !== ASK_TOOL && message) return message;
    const question = w.kind === "asked" ? message : "";
    return question ? `Choose an answer: ${question}` : "Choose an answer";
  }
  if (w.kind === "permission") return permissionLine(name);
  return "Your turn";
}
