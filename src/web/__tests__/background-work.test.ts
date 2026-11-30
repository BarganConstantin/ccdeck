// A dynamic workflow a session runs in the background: how the board comes to
// know it (the Workflow call's launch, a task notice, a Stop's background_tasks
// snapshot, the stale sweep), that the same events in any order and any number
// of times land at one end state, that sessions never mix, and what the tab's
// mark and the header's status say while work runs on once the turn is over.
// Claude Code gives no step count: nothing here ever has one.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_WORKFLOWS, backgroundWorkflows } from "../background-work";
import { rowGlyphOf, rank, buildRows } from "../components/SessionList";
import { stageStatusFrom } from "../components/terminal/stage-model";
import { boardFactsFor } from "../components/terminal/stage-board";
import { glyphForStatus } from "../components/terminal/stage-icons";
import { stateSentence, stateWord, tabWords } from "../components/terminal/StageHeader";
import { backgroundCount, backgroundWorkflowRows, chatLive } from "../live-activity";
import { setLanguage } from "../i18n";
import { STALE_SESSION_MS, applyEvent, initialState, sweepStaleSessions } from "../reducer";
import type { GraphState } from "../reducer";
import { taskNotice } from "../injected-prompt";
import type { HookEnvelope, HookPayload } from "../types";

beforeEach(() => setLanguage("en"));
afterEach(() => setLanguage("en"));

let seq = 0;
function send(state: GraphState, session: string, at: number, payload: HookPayload): GraphState {
  const env: HookEnvelope = { seq: ++seq, receivedAt: at, source: "hook", payload: { session_id: session, ...payload } };
  return applyEvent(state, env);
}
const A = "s-a";
const B = "s-b";
const notice = (id: string, status: string) => `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>x</summary>\n</task-notification>`;
const launchOf = (id: string, name = "spec") => ({
  hook_event_name: "PostToolUse", tool_name: "Workflow", tool_use_id: `tu-${id}`,
  tool_response: { status: "async_launched", taskId: id, workflowName: name, runId: `run-${id}`, taskType: "local_workflow" },
}) as HookPayload;
const stop = (tasks?: unknown[]): HookPayload => ({ hook_event_name: "Stop", ...(tasks ? { background_tasks: tasks } : {}) }) as HookPayload;
const wf = (s: GraphState, session = A) => s.agents.get(session)!.workflows ?? [];
const root = (s: GraphState, session = A) => s.agents.get(session)!;
const subs = (s: GraphState, session = A) => [...s.agents.values()].filter(a => a.sessionId === session && a.kind === "subagent");

/** A turn that launched one background agent and one workflow, then replied. */
function foregroundReplied(): GraphState {
  let s = send(initialState(), A, 1_000, { hook_event_name: "SessionStart", cwd: "/repo" });
  s = send(s, A, 1_100, { hook_event_name: "UserPromptSubmit", prompt: "review it" });
  s = send(s, A, 1_200, { hook_event_name: "SubagentStart", agent_id: "ag1", agent_type: "code-reviewer" });
  s = send(s, A, 1_300, launchOf("w1"));
  return send(s, A, 2_000, stop([
    { id: "ag1", type: "subagent", status: "running", description: "review", agent_type: "code-reviewer" },
    { id: "w1", type: "workflow", status: "running", description: "spec", name: "spec" },
  ]));
}

describe("a workflow launched in the background", () => {
  it("is known from the Workflow call: its task id, name and run id, running, from the launch's stamp", () => {
    const s = foregroundReplied();
    expect(wf(s)).toEqual([{ id: "w1", name: "spec", runId: "run-w1", state: "running", startedAt: 1_300 }]);
  });

  it("is not made by a Workflow call that ran in the foreground, nor by another tool", () => {
    let s = send(initialState(), A, 1_000, { hook_event_name: "SessionStart" });
    s = send(s, A, 1_100, { hook_event_name: "PostToolUse", tool_name: "Workflow", tool_response: { status: "completed", taskId: "w9" } } as HookPayload);
    s = send(s, A, 1_200, { hook_event_name: "PostToolUse", tool_name: "Bash", tool_response: { status: "async_launched", taskId: "b1" } } as HookPayload);
    expect(wf(s)).toEqual([]);
  });

  it("reads a tool_response that arrived as JSON text", () => {
    let s = send(initialState(), A, 1_000, { hook_event_name: "SessionStart" });
    s = send(s, A, 1_100, { hook_event_name: "PostToolUse", tool_name: "Workflow", tool_response: JSON.stringify({ status: "async_launched", taskId: "w1", workflowName: "x" }) } as HookPayload);
    expect(wf(s).map(w => [w.id, w.name, w.state])).toEqual([["w1", "x", "running"]]);
  });

  it("is added by a Stop's background_tasks when the launch was never heard (a reconnect)", () => {
    let s = send(initialState(), A, 1_000, { hook_event_name: "SessionStart" });
    s = send(s, A, 1_100, { hook_event_name: "UserPromptSubmit", prompt: "go" });
    s = send(s, A, 2_000, stop([{ id: "w7", type: "workflow", status: "running", description: "d", name: "deep" }, { id: "b1", type: "shell", status: "running", description: "sleep" }]));
    expect(wf(s).map(w => [w.id, w.name, w.state])).toEqual([["w7", "deep", "running"]]);
  });
});

describe("what the board says while it runs on", () => {
  it("counts the agent and the workflow once the turn is over, and the status and the tab say Running in background", () => {
    const s = foregroundReplied();
    const r = root(s);
    expect(backgroundCount(r, subs(s))).toBe(2);
    const facts = boardFactsFor(r, subs(s));
    expect(facts.background).toBe(1);
    expect(facts.backgroundWorkflows).toBe(1);
    const status = stageStatusFrom(facts, 3_000);
    expect(status).toMatchObject({ state: "idle", background: true, arg: "1 background agent running · 1 background workflow running" });
    expect(stateWord(status)).toBe("Running in background");
    expect(stateSentence(status)).toBe("Running in background · 1 background agent running · 1 background workflow running");
    expect(glyphForStatus(status)).toBe("working");
    expect(tabWords(status)).toMatchObject({ glyph: "working", word: "Running in background" });
    // The tab's mark is its Sessions row's, and that row is Working, not Done's tick.
    expect(rowGlyphOf(r, 2)).toBe("working");
    expect(rowGlyphOf(r, 0)).toBe("done");
    expect(buildRows(s, 3_000).find(x => x.sessionId === A)!.background).toBe(2);
    expect(rank(buildRows(s, 3_000).find(x => x.sessionId === A)!)).toBe(2);
  });

  it("keeps a pending question visible: the Waiting mark outranks the live one", () => {
    let s = foregroundReplied();
    s = send(s, A, 2_500, { hook_event_name: "Notification", notification_type: "permission_prompt", message: "needs you" } as HookPayload);
    const row = buildRows(s, 3_000).find(x => x.sessionId === A)!;
    expect(row.background).toBe(2);
    expect(rank(row)).toBe(0);
    expect(boardFactsFor(root(s), subs(s)).waiting).not.toBeNull();
    expect(stageStatusFrom(boardFactsFor(root(s), subs(s)), 3_000).state).toBe("waiting");
  });

  it("does not count the turn's own work while a turn runs", () => {
    let s = foregroundReplied();
    s = send(s, A, 2_100, { hook_event_name: "UserPromptSubmit", prompt: "and one more thing" });
    s = send(s, A, 2_200, launchOf("w2", "fresh"));
    // w2 launched in the running turn: the working row speaks for it. w1 outlived the earlier turn.
    expect(backgroundWorkflows(root(s)).map(w => w.id)).toEqual(["w1"]);
  });

  it("has Chat's live row carry the workflow, and no clock-free key change on a tick", () => {
    const s = foregroundReplied();
    const live = chatLive({ workflows: backgroundWorkflowRows(root(s)), working: false });
    expect(live?.workflows).toEqual([{ id: "w1", name: "spec", since: 1_300 }]);
    expect(chatLive({ workflows: backgroundWorkflowRows(root(s)), working: true })).toBeUndefined();
  });
});

describe("how it ends", () => {
  it("completes: the notice settles its entry, and nothing tracked remains once the agent stops too", () => {
    let s = foregroundReplied();
    s = send(s, A, 5_000, { hook_event_name: "SubagentStop", agent_id: "ag1", agent_type: "code-reviewer" });
    expect(backgroundCount(root(s), subs(s))).toBe(1);
    s = send(s, A, 6_000, { hook_event_name: "UserPromptSubmit", prompt: notice("w1", "completed") });
    expect(wf(s)[0]).toMatchObject({ state: "done", endedAt: 6_000 });
    s = send(s, A, 6_100, stop([]));
    expect(backgroundCount(root(s), subs(s))).toBe(0);
    expect(boardFactsFor(root(s), subs(s)).backgroundWorkflows).toBe(0);
    const status = stageStatusFrom(boardFactsFor(root(s), subs(s)), 7_000);
    expect(status.background).toBeUndefined();
    expect(glyphForStatus(status)).toBe("idle");
    expect(rowGlyphOf(root(s), backgroundCount(root(s), subs(s)))).toBe("done");
  });

  it("fails, or is cancelled: each says so and clears the live state", () => {
    for (const [status, end] of [["failed", "failed"], ["stopped", "stopped"], ["killed", "stopped"]] as const) {
      let s = foregroundReplied();
      s = send(s, A, 6_000, { hook_event_name: "UserPromptSubmit", prompt: notice("w1", status) });
      expect(wf(s)[0]!.state).toBe(end);
      expect(backgroundWorkflows(root(s))).toEqual([]);
    }
  });

  it("is settled by the next Stop that no longer lists it (a notice that never came)", () => {
    let s = foregroundReplied();
    s = send(s, A, 8_000, stop([{ id: "ag1", type: "subagent", status: "running", description: "r" }]));
    expect(wf(s)[0]).toMatchObject({ state: "done", endedAt: 8_000 });
    // ...but a Stop with no such field (an older Claude Code) says nothing.
    let t = foregroundReplied();
    t = send(t, A, 8_000, stop());
    expect(wf(t)[0]!.state).toBe("running");
  });

  it("is settled by the stale-session sweep with the agents, on the existing 90 minute rule", () => {
    const s = foregroundReplied();
    expect(sweepStaleSessions(s, 2_000 + STALE_SESSION_MS, STALE_SESSION_MS)).toBe(false);
    expect(wf(s)[0]!.state).toBe("running");
    expect(sweepStaleSessions(s, 2_000 + STALE_SESSION_MS + 1, STALE_SESSION_MS)).toBe(true);
    expect(wf(s)[0]).toMatchObject({ state: "stopped" });
    expect(backgroundCount(root(s), subs(s))).toBe(0);
  });

  it("is over with the session: a closed session runs nothing", () => {
    let s = foregroundReplied();
    s = send(s, A, 3_000, { hook_event_name: "SessionEnd", reason: "other" } as HookPayload);
    expect(backgroundCount(root(s), subs(s))).toBe(0);
  });
});

describe("same events, same end state", () => {
  it("a notice that overtakes its launch leaves the workflow settled the same way", () => {
    let s = send(initialState(), A, 1_000, { hook_event_name: "SessionStart" });
    s = send(s, A, 1_100, { hook_event_name: "UserPromptSubmit", prompt: "go" });
    s = send(s, A, 1_500, { hook_event_name: "UserPromptSubmit", prompt: notice("w1", "completed") });
    expect(wf(s)).toEqual([]);
    s = send(s, A, 1_600, launchOf("w1"));
    expect(wf(s)).toEqual([{ id: "w1", name: "spec", runId: "run-w1", state: "done", startedAt: 1_500, endedAt: 1_500 }]);
  });

  it("repeats and replays change nothing: launch twice, notice twice, Stop twice", () => {
    let s = foregroundReplied();
    const once = JSON.stringify(wf(s));
    s = send(s, A, 1_300, launchOf("w1"));
    s = send(s, A, 2_000, stop([{ id: "w1", type: "workflow", status: "running", description: "spec", name: "spec" }]));
    expect(JSON.stringify(wf(s))).toBe(once);
    s = send(s, A, 6_000, { hook_event_name: "UserPromptSubmit", prompt: notice("w1", "completed") });
    const ended = JSON.stringify(wf(s));
    s = send(s, A, 9_000, { hook_event_name: "UserPromptSubmit", prompt: notice("w1", "completed") });
    s = send(s, A, 9_100, launchOf("w1"));
    expect(JSON.stringify(wf(s))).toBe(ended);
  });

  it("an ending is never undone, and the first one stands", () => {
    let s = foregroundReplied();
    s = send(s, A, 6_000, { hook_event_name: "UserPromptSubmit", prompt: notice("w1", "failed") });
    s = send(s, A, 6_500, { hook_event_name: "UserPromptSubmit", prompt: notice("w1", "completed") });
    s = send(s, A, 7_000, stop([{ id: "w1", type: "workflow", status: "running", description: "spec", name: "spec" }]));
    expect(wf(s)[0]).toMatchObject({ state: "failed", endedAt: 6_000 });
  });

  it("a Stop older than a launch cannot settle it", () => {
    let s = send(initialState(), A, 1_000, { hook_event_name: "SessionStart" });
    s = send(s, A, 4_000, launchOf("w1"));
    s = send(s, A, 3_000, stop([]));
    expect(wf(s)[0]!.state).toBe("running");
  });

  it("keeps only the newest runs, settled ones leaving first", () => {
    let s = send(initialState(), A, 1_000, { hook_event_name: "SessionStart" });
    for (let i = 0; i < MAX_WORKFLOWS + 5; i++) s = send(s, A, 2_000 + i, launchOf(`w${i}`));
    expect(wf(s)).toHaveLength(MAX_WORKFLOWS);
  });
});

describe("two sessions", () => {
  it("never mix: A's workflow and notice touch only A", () => {
    let s = foregroundReplied();
    s = send(s, B, 1_000, { hook_event_name: "SessionStart", cwd: "/other" });
    s = send(s, B, 1_100, { hook_event_name: "UserPromptSubmit", prompt: "other" });
    s = send(s, B, 1_200, launchOf("w2", "other"));
    s = send(s, B, 2_000, stop([{ id: "w2", type: "workflow", status: "running", description: "o", name: "other" }]));
    s = send(s, A, 6_000, { hook_event_name: "UserPromptSubmit", prompt: notice("w2", "completed") });
    expect(wf(s, B)[0]!.state).toBe("running");
    expect(wf(s, A).map(w => [w.id, w.state])).toEqual([["w1", "running"]]);
    // A notice for a task A never launched is only remembered for A.
    expect(backgroundCount(root(s, B), subs(s, B))).toBe(1);
    expect(backgroundCount(root(s, A), subs(s, A))).toBe(2);
  });
});

describe("the notice", () => {
  it("is read by task id and how it ended", () => {
    expect(taskNotice(notice("abc", "completed"))).toEqual({ taskId: "abc", state: "done" });
    expect(taskNotice(notice("abc", "failed"))).toEqual({ taskId: "abc", state: "failed" });
    expect(taskNotice(notice("abc", "killed"))).toEqual({ taskId: "abc", state: "stopped" });
    expect(taskNotice("a human typed <task-notification> in a sentence")).toBeNull();
    expect(taskNotice("<task-notification><status>completed</status></task-notification>")).toBeNull();
  });
});

describe("the Inspector's title", () => {
  it("wears the live mark and says Running in background, then the plain state once it is over", async () => {
    const { paneStatus } = await import("../inspector-status-pane");
    let s = foregroundReplied();
    expect(paneStatus(root(s), s.agents, 3_000)).toEqual({ glyph: "working", phrase: "Running in background" });
    s = send(s, A, 4_000, { hook_event_name: "SubagentStop", agent_id: "ag1", agent_type: "code-reviewer" });
    s = send(s, A, 4_100, { hook_event_name: "UserPromptSubmit", prompt: notice("w1", "completed") });
    s = send(s, A, 4_900, stop([]));
    expect(paneStatus(root(s), s.agents, 5_000).glyph).toBe("done");
  });
});
