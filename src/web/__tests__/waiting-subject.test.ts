// What a waiting session is waiting FOR: one rule (waiting-subject.ts), and
// every surface that words it. A question or a plan that arrives as a
// "permission" block, with the question tool as its tool, must never read
// "Allow AskUserQuestion?" or show Claude Code's raw permission sentence.
import { describe, expect, it } from "vitest";
import { applyEvent, initialState, type GraphState } from "../reducer";
import { messageTool, waitingHeadline, waitingSubject, subjectSentence } from "../waiting-subject";
import { alertFor } from "../alert-model";
import { askSentence, waitingCardFor } from "../components/terminal/stage-board";
import { queueEntryDetail, queueEntryName, waitWhat } from "../waiting-queue";
import { blockedToolTooltip, waitingSentence } from "../agent-copy";
import { railLine, rowSpoken, rowTooltip } from "../rail-row-copy";
import { guessLine, noticeBody, noticesFor } from "../notify";
import { promptDecision } from "../prompt-decision";
import { readScreenPrompt } from "../screen-prompt";
import type { BlockedSession } from "../ambient-counts";
import type { HookEnvelope, HookPayload, ToolCall, WaitingBlock } from "../types";
import type { ChatTurn } from "../components/chat/chat-model";
import type { Row } from "../components/SessionList";

const T0 = 1_700_000_000_000;
const RAW_ASK = "Claude needs your permission to use AskUserQuestion";
const RAW_PLAN = "Claude needs your permission to use ExitPlanMode";
const QUESTIONS = { questions: [{ question: "Which database?", options: [{ label: "Postgres" }, { label: "SQLite" }] }] };
const MULTI = { questions: [{ question: "Which checks?", multiSelect: true, options: [{ label: "Lint" }, { label: "Types" }] }] };

// Claude Code's sentence names the call it asks about, as it does for real.
const block = (over: Partial<WaitingBlock> = {}): WaitingBlock => {
  const tool = "tool" in over ? over.tool : { name: "Bash", preview: "npm test" };
  const message = tool ? `Claude needs your permission to use ${tool.name}` : "Claude needs your permission";
  return { kind: "permission", message, since: T0, tool, ...over } as WaitingBlock;
};
const ASK = (over: Partial<WaitingBlock> = {}) => block({ message: RAW_ASK, tool: { name: "AskUserQuestion", preview: "Which database?" }, ...over });
const ASK_MULTI = () => ASK({ tool: { name: "AskUserQuestion", preview: "Which checks?", multi: true } });
const PLAN = () => block({ message: RAW_PLAN, tool: { name: "ExitPlanMode", preview: "" } });
const SUB_ASK = () => ASK({ subagentId: "s1::sub1" });
const IDLE = () => block({ kind: "idle", message: "Claude is waiting for your input", tool: undefined });
const ASKED = () => block({ kind: "asked", message: "web-api needs your input: merge both branches, or just one?", tool: undefined });
const ASKED_BARE = () => block({ kind: "asked", message: "", tool: undefined });
const call = (name: string, input: unknown): ToolCall => ({ id: "c", name, input, inputPreview: "", startedAt: T0 - 100, agentId: "s1" }) as ToolCall;
const session = (waiting: WaitingBlock): BlockedSession => ({ id: "s1", label: "web-api", waiting });

const NAMES = /AskUserQuestion|ExitPlanMode/;

describe("the shared rule", () => {
  it("reads the call from Claude Code's own sentence, over a guess that disagrees", () => {
    expect(messageTool("Claude needs your permission to use Bash")).toBe("Bash");
    expect(messageTool("Claude needs your permission to use mcp__github__create_issue")).toBe("mcp__github__create_issue");
    expect(messageTool("opencode needs your permission")).toBeUndefined();
    expect(messageTool("")).toBeUndefined();
    expect(waitingHeadline(block({ tool: undefined, message: "Claude needs your permission to use Edit" }))).toBe("Allow this edit?");
    // The guess keeps its preview only when it is the call the sentence names.
    const wrong = block({ message: "Claude needs your permission to use Edit", tool: { name: "Bash", preview: "rm -rf build" } });
    expect(waitingSubject(wrong)).toEqual({ kind: "permission", tool: { name: "Edit", preview: "" } });
    expect(waitingHeadline(wrong)).toBe("Allow this edit?");
    expect(waitingHeadline(block({ tool: undefined, message: RAW_ASK }))).toBe("Choose an answer");
    expect(waitingHeadline(block({ tool: undefined, message: RAW_PLAN }))).toBe("Approve the plan?");
  });

  it("a real permission stays a permission, with its tool", () => {
    expect(waitingSubject(block())).toEqual({ kind: "permission", tool: { name: "Bash", preview: "npm test" } });
    expect(waitingSubject(block({ tool: { name: "Edit", preview: "a.ts" } })).kind).toBe("permission");
    expect(waitingSubject(block({ tool: { name: "WebFetch", preview: "" } })).kind).toBe("permission");
    expect(waitingSubject(block({ tool: undefined }))).toEqual({ kind: "permission" });
  });

  it("AskUserQuestion is a question, with its words", () => {
    expect(waitingSubject(ASK())).toEqual({ kind: "question", question: "Which database?" });
    expect(waitingSubject(block({ tool: undefined }), call("AskUserQuestion", QUESTIONS))).toEqual({ kind: "question", question: "Which database?" });
  });

  it("a multi-select question says so, from the call or the block's tool", () => {
    expect(waitingSubject(ASK_MULTI())).toMatchObject({ kind: "question", multi: true });
    expect(waitingSubject(ASK(), call("AskUserQuestion", MULTI))).toMatchObject({ kind: "question", multi: true, question: "Which checks?" });
  });

  it("ExitPlanMode is a plan", () => {
    expect(waitingSubject(PLAN())).toEqual({ kind: "plan" });
    expect(waitingSubject(block({ tool: undefined }), call("ExitPlanMode", {}))).toEqual({ kind: "plan" });
  });

  it("an asked block with no tool is a question, its message the words", () => {
    expect(waitingSubject(ASKED())).toMatchObject({ kind: "question", question: ASKED().message });
    expect(waitingSubject(ASKED_BARE())).toEqual({ kind: "question" });
  });

  it("an asked block stays its question beside a call the stream guessed", () => {
    const beside = block({ kind: "asked", message: ASKED().message, tool: { name: "Bash", preview: "git merge" } });
    expect(waitingSubject(beside)).toMatchObject({ kind: "question", question: ASKED().message });
    expect(waitingHeadline(beside)).toBe(ASKED().message);
  });

  it("an idle block is idle", () => {
    expect(waitingSubject(IDLE())).toEqual({ kind: "idle" });
  });

  it("a sub-agent's pending question is a question", () => {
    expect(waitingSubject(SUB_ASK())).toMatchObject({ kind: "question", question: "Which database?" });
  });
});

describe("the blocked tool the reducer keeps for a question", () => {
  const send = (state: GraphState, seq: number, payload: HookPayload, at: number): GraphState =>
    applyEvent(state, { seq, receivedAt: at, source: "hook", payload: { session_id: "sess-q", ...payload } } as HookEnvelope);

  it("carries the question's words, and whether it takes several answers", () => {
    for (const [input, multi, words] of [[QUESTIONS, false, "Which database?"], [MULTI, true, "Which checks?"]] as const) {
      let state = send(initialState(), 1, { hook_event_name: "SessionStart", cwd: "/repo" }, T0);
      state = send(state, 2, { hook_event_name: "UserPromptSubmit", prompt: "go" }, T0 + 1);
      state = send(state, 3, { hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_use_id: "t1", tool_input: input }, T0 + 10);
      state = send(state, 4, { hook_event_name: "Notification", notification_type: "permission_prompt", message: RAW_ASK }, T0 + 12);
      const w = state.agents.get("sess-q")!.waiting!;
      expect(w.tool).toMatchObject({ name: "AskUserQuestion", preview: words });
      expect(w.tool?.multi === true).toBe(multi);
      expect(waitingSubject(w)).toMatchObject({ kind: "question", question: words });
    }
  });
});

describe("the alert card", () => {
  it("every case, by the same rule", () => {
    expect(alertFor(session(block())).kind).toBe("permission");
    expect(alertFor(session(ASK())).kind).toBe("question");
    expect(alertFor(session(ASK()), { pending: call("AskUserQuestion", QUESTIONS) })).toMatchObject({ kind: "question", what: "Choose an answer: Which database?" });
    expect(alertFor(session(ASK()), { pending: call("AskUserQuestion", QUESTIONS) }).choices.map(c => c.text)).toEqual(["Postgres", "SQLite"]);
    const multi = alertFor(session(ASK()), { pending: call("AskUserQuestion", MULTI) });
    expect(multi.ask).toMatchObject({ question: "Which checks?", options: ["Lint", "Types"], multi: true });
    expect(multi.choices.map(c => c.text)).toEqual(["Lint", "Types"]);
    expect(alertFor(session(PLAN())).kind).toBe("plan");
    expect(alertFor(session(ASKED())).kind).toBe("question");
    expect(alertFor(session(SUB_ASK()), { pending: call("AskUserQuestion", QUESTIONS) }).kind).toBe("question");
    expect(alertFor(session(IDLE()))).toMatchObject({ kind: "other", what: "Your turn" });
    expect(alertFor(session(PLAN())).what).toBe("Approve the plan?");
    expect(alertFor(session(block())).what).toBe("Allow this command?");
  });

  it("never prints the raw permission sentence for a question", () => {
    expect(alertFor(session(ASK({ tool: { name: "AskUserQuestion", preview: "" } }))).what).toBe("Choose an answer");
  });
});

describe("the stage's waiting card", () => {
  it("permission: command, edit, another tool, no tool", () => {
    expect(askSentence(block())).toBe("Allow this command?");
    expect(askSentence(block({ tool: { name: "Edit", preview: "a.ts" } }))).toBe("Allow this edit?");
    expect(askSentence(block({ tool: { name: "WebFetch", preview: "" } }))).toBe("Allow WebFetch?");
    expect(askSentence(block({ tool: undefined }))).toBe("Allow this step?");
  });

  it("a Codex call asks what the same Claude call asks", () => {
    expect(askSentence(block({ tool: { name: "shell", preview: "ls" } }))).toBe("Allow this command?");
    expect(askSentence(block({ tool: { name: "exec_command", preview: "ls" } }))).toBe("Allow this command?");
    expect(askSentence(block({ tool: { name: "apply_patch", preview: "a.ts" } }))).toBe("Allow this edit?");
  });

  it("a question says to choose, with its words; no command line", () => {
    expect(askSentence(ASK())).toBe("Choose an answer: Which database?");
    expect(askSentence(ASK_MULTI())).toBe("Choose any: Which checks?");
    expect(askSentence(SUB_ASK())).toBe("Choose an answer: Which database?");
    expect(askSentence(ASKED_BARE())).toBe("Choose an answer");
    expect(waitingCardFor([session(ASK())], T0 + 5000)).toMatchObject({ ask: "Choose an answer: Which database?", command: null });
    expect(waitingCardFor([session(block())], T0 + 5000)).toMatchObject({ command: "npm test" });
  });

  it("a plan is approved; idle says whose turn it is", () => {
    expect(askSentence(PLAN())).toBe("Approve the plan?");
    expect(askSentence(IDLE())).toBe("Your turn");
  });
});

describe("the waiting queue", () => {
  const entry = (w: WaitingBlock) => queueEntryName("web-api", w, 6 * 60_000);

  it("a real permission names its tool; a bare one asks for permission", () => {
    expect(waitWhat(block())).toBe("Bash");
    expect(entry(block())).toBe("web-api, waiting 6 minutes on Bash; go to session");
    expect(entry(block({ tool: undefined }))).toBe("web-api, waiting 6 minutes for permission; go to session");
  });

  it("a question, a multi-select, a sub-agent's and a bare asked say answer, never the tool", () => {
    for (const w of [ASK(), ASK_MULTI(), SUB_ASK(), ASKED(), ASKED_BARE()]) {
      expect(waitWhat(w)).toBe("question");
      expect(entry(w)).toBe("web-api, waiting 6 minutes for an answer; go to session");
      expect(queueEntryDetail(w)).not.toMatch(NAMES);
    }
  });

  it("a plan is a plan", () => {
    expect(waitWhat(PLAN())).toBe("plan");
    expect(entry(PLAN())).toBe("web-api, waiting 6 minutes for an answer; go to session");
    expect(queueEntryDetail(PLAN())).not.toMatch(NAMES);
  });
});

describe("the Sessions row, its tooltip and its spoken text", () => {
  const row = (waiting: WaitingBlock): Row => ({ id: "s1", label: "web-api", waiting, toolCount: 0, cost: 0, startedAt: T0, sessionId: "s1" }) as unknown as Row;

  it("a real tool is a tool line", () => {
    expect(railLine(row(block()), 0)).toEqual({ kind: "tool", name: "Bash", rest: "npm test" });
    expect(railLine(row(block({ tool: { name: "Edit", preview: "a.ts", path: true } })), 0)).toMatchObject({ kind: "tool", name: "Edit" });
  });

  it("a question or a plan is words, never the tool", () => {
    expect(railLine(row(ASK()), 0)).toEqual({ kind: "words", text: "Choose an answer: Which database?" });
    expect(railLine(row(ASK_MULTI()), 0)).toEqual({ kind: "words", text: "Choose any: Which checks?" });
    expect(railLine(row(SUB_ASK()), 0)).toEqual({ kind: "words", text: "Choose an answer: Which database?" });
    expect(railLine(row(PLAN()), 0)).toEqual({ kind: "words", text: "Approve the plan?" });
    expect(railLine(row(ASKED()), 0)).toEqual({ kind: "words", text: `Asks · ${ASKED().message}` });
    for (const w of [ASK(), ASK_MULTI(), PLAN(), SUB_ASK(), ASKED(), ASKED_BARE()]) {
      expect(rowTooltip(row(w))).not.toMatch(NAMES);
      expect(rowSpoken(row(w))).not.toMatch(NAMES);
    }
  });

  it("the sentence and its tooltip guess", () => {
    expect(waitingSentence(block())).toBe("Allow this command?");
    expect(waitingSentence(ASK())).toBe("Choose an answer: Which database?");
    expect(waitingSentence(PLAN())).toBe("Approve the plan?");
    expect(waitingSentence(IDLE())).toBe("Your turn");
    expect(waitingSentence(ASKED())).toBe(ASKED().message);
    expect(blockedToolTooltip(block(), waitingSentence(block()))).toBe("Likely on: npm test");
    expect(blockedToolTooltip(block({ tool: { name: "WebFetch", preview: "https://x" } }), "Allow WebFetch?")).toBe("Likely on: https://x");
    expect(blockedToolTooltip(ASK(), waitingSentence(ASK()))).toBeNull();
    expect(blockedToolTooltip(PLAN(), waitingSentence(PLAN()))).toBeNull();
  });
});

describe("the desktop notification", () => {
  it("a real permission asks to allow it, with the guess under it", () => {
    expect(noticeBody(block())).toBe("Allow this command?\nLikely on: npm test");
  });

  it("a question or a plan says what to do, not the tool", () => {
    expect(noticeBody(ASK())).toBe("Choose an answer: Which database?");
    expect(noticeBody(ASK_MULTI())).toBe("Choose any: Which checks?");
    expect(noticeBody(SUB_ASK())).toBe("Choose an answer: Which database?");
    expect(noticeBody(PLAN())).toBe("Approve the plan?");
    expect(noticeBody(ASKED())).toBe(ASKED().message);
    expect(noticeBody(ASKED_BARE())).toBe("Choose an answer");
    expect(guessLine(ASK(), "x")).toBeNull();
    expect(guessLine(PLAN(), "x")).toBeNull();
  });

  it("raises one for a question block with no tool name in its body", () => {
    const out = noticesFor([session(ASK())], new Set(), false, true, new Set(), 0, T0 + 1);
    expect(out).toHaveLength(1);
    expect(out[0].body).not.toMatch(NAMES);
  });

  it("an idle block is not raised", () => {
    expect(noticesFor([session(IDLE())], new Set(), false, true, new Set(), 0, T0 + 1)).toHaveLength(0);
  });
});

describe("the Decision card", () => {
  const BASH = { kind: "permission" as const, question: "Do you want to proceed?", options: ["Yes", "No"] };
  const tool = (name: string, arg: string): ChatTurn => ({ kind: "tool", name, arg, running: true });

  it("a real call keeps its Allow title", () => {
    expect(promptDecision(BASH, [tool("Bash", "npm test")], "s").title).toBe("Allow this command?");
    expect(promptDecision(BASH, [tool("Edit", "a.ts")], "s").title).toBe("Allow this edit?");
    expect(promptDecision(BASH, [tool("WebFetch", "u")], "s").title).toBe("Allow WebFetch?");
  });

  it("a pending question or plan call is never Allow AskUserQuestion / ExitPlanMode", () => {
    const ask = promptDecision(BASH, [tool("AskUserQuestion", "Which database?")], "s");
    expect(ask.title).toBe("Choose an answer");
    expect(ask.command).toBeUndefined();
    const plan = promptDecision(BASH, [tool("ExitPlanMode", "")], "s");
    expect(plan.title).toBe("Approve the plan?");
    expect(`${ask.title}${plan.title}`).not.toMatch(NAMES);
  });

  it("a question prompt on the screen is not read as a permission, even when it starts Do you want to", () => {
    const screen = [
      " ☐ Database", "", " Do you want to use Postgres or SQLite?", "",
      " ❯ 1. Postgres", "   2. SQLite", "   3. Type something.",
      " ─────────────────────────────────", "   4. Chat about this", "",
      " Enter to select · ↑/↓ to navigate · Esc to cancel",
    ].join("\n");
    expect(readScreenPrompt(screen)).toBeNull();
    // A real permission prompt with the same words still reads.
    expect(readScreenPrompt(" Do you want to proceed?\n ❯ 1. Yes\n   2. No")?.kind).toBe("permission");
  });
});

describe("the sentence helper", () => {
  it("is null for a permission and an idle block", () => {
    expect(subjectSentence(block())).toBeNull();
    expect(subjectSentence(IDLE())).toBeNull();
  });
});
