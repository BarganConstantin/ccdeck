// One rule for what a waiting session is waiting FOR, written twice: the app's
// (waiting-subject.ts, bundled for the browser) and the one `ccdeck tui`, the
// CLI and the closed-deck notification read (waiting-words.mjs, bare node).
// This runs both over the same blocks and fails the day they disagree.
import { describe, expect, it } from "vitest";
import { waitingHeadline } from "../waiting-subject";
import type { WaitingBlock } from "../types";

// @ts-expect-error — plain .mjs module, no types
const words = await import("../../server/waiting-words.mjs");
// @ts-expect-error — plain .mjs module, no types
const { sessionLines, textWidth } = await import("../../server/cli-lines.mjs");
// @ts-expect-error — plain .mjs module, no types
const { glyphs, palette } = await import("../../server/term.mjs");

const T0 = 1_800_000_000_000;

/** The summary's block, as the server hands it to the TUI and the CLI. */
type ServerBlock = { kind: "permission" | "asked" | "idle"; message: string; tool: string | null };

/** The same block as the app's reducer holds it: the guessed call is a name
 *  with no preview, which is all the summary carries. */
const asApp = (w: ServerBlock): WaitingBlock =>
  ({ kind: w.kind, message: w.message, since: T0, ...(w.tool ? { tool: { name: w.tool, preview: "" } } : null) }) as WaitingBlock;

/** Claude Code's sentence for a message another session sent, held for you. */
const HELD = "A message from another session needs your approval";

const RAW = (tool?: string) => (tool ? `Claude needs your permission to use ${tool}` : "Claude needs your permission");

const CASES: Array<[string, ServerBlock, string]> = [
  ["Claude names Bash", { kind: "permission", message: RAW("Bash"), tool: "Bash" }, "Allow this command?"],
  ["Claude names Bash, nothing guessed", { kind: "permission", message: RAW("Bash"), tool: null }, "Allow this command?"],
  ["Claude names no tool, Bash guessed", { kind: "permission", message: RAW(), tool: "Bash" }, "Allow this command?"],
  ["Claude names Edit over a guessed Bash", { kind: "permission", message: RAW("Edit"), tool: "Bash" }, "Allow this edit?"],
  ["Write", { kind: "permission", message: RAW("Write"), tool: "Write" }, "Allow this edit?"],
  ["MultiEdit", { kind: "permission", message: RAW("MultiEdit"), tool: null }, "Allow this edit?"],
  ["NotebookEdit", { kind: "permission", message: RAW("NotebookEdit"), tool: null }, "Allow this edit?"],
  ["an MCP tool", { kind: "permission", message: RAW("mcp__github__create_pr"), tool: null }, "Allow mcp__github__create_pr?"],
  ["WebFetch", { kind: "permission", message: RAW("WebFetch"), tool: "WebFetch" }, "Allow WebFetch?"],
  ["Codex shell, no sentence", { kind: "permission", message: "", tool: "exec_command" }, "Allow this command?"],
  ["Codex patch, no sentence", { kind: "permission", message: "", tool: "apply_patch" }, "Allow this edit?"],
  ["Codex, nothing at all", { kind: "permission", message: "", tool: null }, "Allow this step?"],
  ["opencode, no tool named", { kind: "permission", message: "opencode needs your permission", tool: null }, "Allow this step?"],
  ["a question raised as a permission", { kind: "permission", message: RAW("AskUserQuestion"), tool: "AskUserQuestion" }, "Choose an answer"],
  ["a question the sentence names over a guessed Bash", { kind: "permission", message: RAW("AskUserQuestion"), tool: "Bash" }, "Choose an answer"],
  ["a plan raised as a permission", { kind: "permission", message: RAW("ExitPlanMode"), tool: null }, "Approve the plan?"],
  ["a plan guessed, the sentence silent", { kind: "permission", message: RAW(), tool: "ExitPlanMode" }, "Approve the plan?"],
  ["a plain question", { kind: "asked", message: "Which branch should I use?", tool: null }, "Which branch should I use?"],
  ["a plain question beside a guessed call", { kind: "asked", message: "Which branch?", tool: "Bash" }, "Which branch?"],
  ["a question tool asking", { kind: "asked", message: "Which database?", tool: "AskUserQuestion" }, "Choose an answer: Which database?"],
  ["an empty question", { kind: "asked", message: "", tool: null }, "Choose an answer"],
  ["the turn ended", { kind: "idle", message: "Claude is waiting for your input", tool: null }, "Your turn"],
  ["a held message from another session", { kind: "permission", message: HELD, tool: null }, "Deliver a message from another session?"],
  ["a held message beside a guessed Bash", { kind: "permission", message: HELD, tool: "Bash" }, "Deliver a message from another session?"],
  ["the held message's words as a plain question", { kind: "asked", message: HELD, tool: null }, HELD],
];

describe("the TUI and the CLI say what the app says", () => {
  for (const [name, block, want] of CASES) {
    it(name, () => {
      expect(waitingHeadline(asApp(block))).toBe(want);
      expect(words.waitingLine(block)).toBe(want);
    });
  }

  it("says nothing for no block", () => {
    expect(words.waitingLine(null)).toBe("");
    expect(words.waitingLine(undefined)).toBe("");
  });

  it("reads the tool out of Claude Code's sentence the way the app does", () => {
    for (const tool of ["Bash", "Edit", "mcp__github__create_pr", "Task"]) {
      expect(words.messageTool(RAW(tool))).toBe(tool);
    }
    expect(words.messageTool(RAW())).toBeUndefined();
    expect(words.messageTool("")).toBeUndefined();
  });
});

describe("the line on a terminal", () => {
  // Windows CI reads ASCII unless told otherwise; the glyphs are pinned here.
  const plain = { tone: palette("none"), g: glyphs(true), unicode: true, now: T0 };
  const waiting = (w: ServerBlock) => [{
    id: "s1", provider: "claude", cwd: "/r/x", project: "x", name: "日本語のセッション", model: null,
    state: "waiting", since: T0 - 60_000, lastEventAt: T0, waiting: { ...w, since: T0 - 60_000 },
  }];

  it("keeps a question in its own script, whole when it fits and cut by columns when not", () => {
    const question = "Какую ветку взять — main или développement? 日本語で答えて";
    const wide = sessionLines(waiting({ kind: "asked", message: question, tool: null }), { ...plain, columns: 120 });
    expect(wide[1].trim()).toBe(question);
    for (const columns of [40, 60, 80]) {
      const lines = sessionLines(waiting({ kind: "asked", message: question, tool: null }), { ...plain, columns });
      for (const line of lines) expect(textWidth(line), `${columns}: ${line}`).toBeLessThanOrEqual(columns);
      if (textWidth(question) + 6 > columns) expect(lines[1]).toMatch(/…$/);
      else expect(lines[1].trim()).toBe(question);
    }
  });

  it("never passes on a byte the terminal acts on, from the message or from the tool name", () => {
    const line = words.waitingLine({ kind: "asked", message: "one\ntwo \x1b[2J\x1b]0;t\x07 three \u009b31m", tool: null });
    expect(line).not.toMatch(/[\x00-\x1f\x7f-\x9f]/);
    expect(line).toBe("one two [2J ]0;t three 31m");
    expect(words.waitingLine({ kind: "permission", message: "", tool: "Bash\r" })).toBe("Allow this command?");
  });
});
