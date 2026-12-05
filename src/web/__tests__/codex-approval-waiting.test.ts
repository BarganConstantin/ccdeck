// A Codex session the deck's own bridge relays lights the same waiting surfaces
// a Claude session does, from the bridge's exact signal and nothing inferred.
//
// The wrapper side is in codex-approval-signal.test.ts and
// codex-interactive-engine.test.ts. This file starts where the deck reads the
// wrappers' files (codex-approval-watch.mjs) and runs the events it pushes
// through the real reducer and the predicates every surface renders from: the
// card and the sidebar (waiting, waitingSentence), the top bar's count, the
// tab title and the favicon (blockedSessions, ambientSignal), the tab's
// notification and chime (noticesFor, chimeFor), and the closed deck's desktop
// notification (block-notify.mjs). No DOM, no Codex, no deck.
import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyEvent, initialState, type GraphState } from "../reducer";
import { blockedSessions, runningSessionCount } from "../ambient-counts";
import { ambientSignal } from "../ambient";
import { codexApprovalTell } from "../codex-approval";
import { waitingSentence } from "../agent-copy";
import { noticesFor } from "../notify";
import { chimeFor } from "../sound";
import { t } from "../i18n";
import type { HookPayload } from "../types";
// @ts-expect-error server ES module
import { codexObjToPayload } from "../../server/codex-translate.mjs";
// @ts-expect-error server ES module
import { createCodexApprovalWatch } from "../../server/codex-approval-watch.mjs";
// @ts-expect-error server ES module
import { createCodexApprovalSignal, createCodexApprovalTracker } from "../../server/codex-approval-signal.mjs";
// @ts-expect-error server ES module
import { shouldNotify, blockNotice } from "../../server/block-notify.mjs";

const SESSION = "019ff475-79c7-7783-97e6-414efa702b67";
const ELSEWHERE = "019ff475-79c7-7783-97e6-414efa702b99";
const LATE = "019ff475-79c7-7783-97e6-414efa702baa";
const CLAUDE_SESSION = "c0ffee00-0000-4000-8000-000000000001";
const CWD = "/repo";
const T0 = 1_700_000_000_000;

type Rollout = { type: string; payload: Record<string, unknown> };
const turnContext = (approvalPolicy: string | null): Rollout => ({
  type: "turn_context",
  payload: { turn_id: "turn-1", cwd: CWD, ...(approvalPolicy === null ? {} : { approval_policy: approvalPolicy }), model: "gpt-5-codex" },
});
const userMessage: Rollout = { type: "event_msg", payload: { type: "user_message", message: "run the build", images: null } };
const functionCall = (callId: string): Rollout => ({
  type: "response_item",
  payload: { type: "function_call", id: `fc_${callId}`, name: "shell", arguments: '{"command":["npm","test"]}', call_id: callId },
});
const functionOutput = (callId: string): Rollout => ({
  type: "response_item",
  payload: { type: "function_call_output", call_id: callId, output: '{"output":"ok","metadata":{"exit_code":0}}' },
});
const taskComplete: Rollout = { type: "event_msg", payload: { type: "task_complete", turn_id: "turn-1", last_agent_message: "done" } };

let seq = 0;
function apply(state: GraphState, at: number, payload: HookPayload, source = "codex"): GraphState {
  seq++;
  return applyEvent(state, { seq, receivedAt: at, source, payload });
}
function feed(state: GraphState, at: number, obj: Rollout): GraphState {
  const payload = codexObjToPayload(obj, SESSION, CWD) as HookPayload | null;
  return payload ? apply(state, at, payload) : state;
}

/** A live Codex session at a policy that can ask, with a call in flight —
 *  on disk, the same whether it is blocked or busy. */
function codexBoard(): GraphState {
  seq = 0;
  codexObjToPayload(turnContext(null), SESSION, CWD);
  let s = apply(initialState(), T0, { session_id: SESSION, cwd: CWD, provider: "codex", hook_event_name: "SessionStart" });
  s = feed(s, T0 + 1_000, turnContext("on-request"));
  s = feed(s, T0 + 2_000, userMessage);
  s = feed(s, T0 + 3_000, functionCall("call_1"));
  return s;
}

type Signals = Map<string, { pending: null | { kind: string; since: number | null } }>;
/** The deck's watch over a stand-in folder: `set` says what the wrappers'
 *  files hold, `tick` reads it at a time and hands back what was pushed. */
function watch() {
  let signals: Signals = new Map();
  const pushed: HookPayload[] = [];
  const tick = createCodexApprovalWatch({
    store: () => "/unused",
    push: (p: HookPayload) => pushed.push(p),
    sessionCwd: (sid: string) => (sid === SESSION || sid === LATE ? CWD : null),
    read: async () => signals,
  });
  return {
    set(next: Signals) { signals = next; },
    async tick(state: GraphState, at: number): Promise<{ state: GraphState; pushed: HookPayload[] }> {
      const from = pushed.length;
      await tick(at);
      const fresh = pushed.slice(from);
      for (const p of fresh) state = apply(state, at, p);
      return { state, pushed: fresh };
    },
  };
}
const waiting = (kind: string, since: number | null = T0 + 3_100): Signals => new Map([[SESSION, { pending: { kind, since } }]]);
const relayed: Signals = new Map([[SESSION, { pending: null }]]);
const root = (s: GraphState, id = SESSION) => s.agents.get(id)!;
const ambient = (s: GraphState) => ambientSignal({ waiting: blockedSessions(s.agents.values()).length, running: runningSessionCount(s.agents.values()) });

describe("a relayed Codex session parked on an approval", () => {
  it("lights the card, the sidebar, the top bar, the tab title, the favicon and the notification", async () => {
    const w = watch();
    let s = codexBoard();
    expect(blockedSessions(s.agents.values())).toEqual([]);
    w.set(waiting("permission"));
    s = (await w.tick(s, T0 + 4_000)).state;

    const r = root(s);
    expect(r.waiting).toMatchObject({ kind: "permission", message: "", since: T0 + 3_100, held: true });
    // The call in flight is named, as a Claude prompt names its PreToolUse.
    expect(r.waiting?.tool?.name).toBe("shell");
    expect(waitingSentence(r.waiting!)).toBe(t("board.waiting.permission"));
    expect(blockedSessions(s.agents.values()).map(b => b.id)).toEqual([SESSION]);
    const signal = ambient(s);
    expect(signal.icon).toBe("waiting");
    expect(signal.title.startsWith("(1) ")).toBe(true);
    const notices = noticesFor(blockedSessions(s.agents.values()), new Set(), false);
    expect(notices.map(n => n.sessionId)).toEqual([SESSION]);
    expect(notices[0].body.startsWith(t("board.waiting.permission"))).toBe(true);
    // The caveat that approvals are invisible would now be false.
    expect(codexApprovalTell(r)).toBeNull();
  });

  it("arrives as the event the chime and the closed deck's desktop notification already hear", async () => {
    const w = watch();
    w.set(waiting("permission"));
    const { pushed } = await w.tick(codexBoard(), T0 + 4_000);
    const raised = pushed.filter(p => p.hook_event_name === "Notification");
    expect(raised).toEqual([expect.objectContaining({ notification_type: "permission_prompt", message: "", waiting_held: true, provider: "codex" })]);
    expect(chimeFor({ payload: raised[0] }, false)).toBe("needs-input");
    expect(shouldNotify(raised[0], { clients: 0, replay: false, lastAt: null, now: T0 })).toBe(true);
    expect(blockNotice(raised[0], "ccdeck").title.startsWith("repo")).toBe(true);
    // Lowering it plays nothing.
    w.set(relayed);
    const lowered = (await w.tick(codexBoard(), T0 + 5_000)).pushed;
    expect(lowered.map(p => chimeFor({ payload: p }, false))).toEqual([null]);
  });

  it("makes a second prompt right after the first a block of its own, notified again", async () => {
    const w = watch();
    w.set(waiting("permission", T0 + 3_100));
    let s = (await w.tick(codexBoard(), T0 + 4_000)).state;
    const first = noticesFor(blockedSessions(s.agents.values()), new Set(), false);
    w.set(waiting("permission", T0 + 4_200));
    s = (await w.tick(s, T0 + 5_500)).state;
    expect(root(s).waiting?.since).toBe(T0 + 4_200);
    const second = noticesFor(blockedSessions(s.agents.values()), new Set(first.map(n => n.key)), false);
    expect(second).toHaveLength(1);
    expect(second[0].key).not.toBe(first[0].key);
  });

  it("raises a question as `asked`, which alarms the same way", async () => {
    const w = watch();
    w.set(waiting("asked"));
    const s = (await w.tick(codexBoard(), T0 + 4_000)).state;
    expect(root(s).waiting).toMatchObject({ kind: "asked", held: true });
    expect(blockedSessions(s.agents.values())).toHaveLength(1);
  });

  it("is not taken down by the session's other traffic, only by the bridge's answer", async () => {
    const w = watch();
    w.set(waiting("permission"));
    let s = (await w.tick(codexBoard(), T0 + 4_000)).state;
    // The approved call's line a tick late, a parallel call starting and
    // finishing beside it: none of them is the person answering.
    s = feed(s, T0 + 4_500, functionCall("call_1"));
    s = feed(s, T0 + 5_000, functionCall("call_2"));
    s = feed(s, T0 + 6_000, functionOutput("call_2"));
    expect(root(s).waiting?.kind).toBe("permission");

    w.set(relayed);
    const step = await w.tick(s, T0 + 9_000);
    expect(step.pushed).toEqual([expect.objectContaining({ approval_pending: null, approvals_relayed: true })]);
    s = step.state;
    expect(root(s).waiting ?? null).toBeNull();
    expect(blockedSessions(s.agents.values())).toEqual([]);
    expect(ambient(s).icon).not.toBe("waiting");
    expect(codexApprovalTell(root(s))).toBeNull();
  });

  it("is taken down by the turn ending, even before the bridge says so", async () => {
    const w = watch();
    w.set(waiting("permission"));
    let s = (await w.tick(codexBoard(), T0 + 4_000)).state;
    s = feed(s, T0 + 7_000, taskComplete);
    expect(root(s).waiting ?? null).toBeNull();
  });

  it("is taken down when its wrapper is gone, and the caveat comes back", async () => {
    const w = watch();
    w.set(waiting("permission"));
    let s = (await w.tick(codexBoard(), T0 + 4_000)).state;
    w.set(new Map());
    const step = await w.tick(s, T0 + 70_000);
    expect(step.pushed).toEqual([expect.objectContaining({ approval_pending: null, approvals_relayed: false })]);
    s = step.state;
    expect(root(s).waiting ?? null).toBeNull();
    expect(root(s).approvalsRelayed).toBeUndefined();
    expect(codexApprovalTell(root(s))).not.toBeNull();
  });

  it("pushes once per change, and nothing for a session this deck does not draw", async () => {
    const w = watch();
    w.set(new Map([...waiting("permission"), [ELSEWHERE, { pending: { kind: "permission", since: T0 } }]]));
    let step = await w.tick(codexBoard(), T0 + 4_000);
    expect(step.pushed.map(p => [p.session_id, p.hook_event_name])).toEqual([[SESSION, "CodexApprovalState"], [SESSION, "Notification"]]);
    step = await w.tick(step.state, T0 + 5_500);
    expect(step.pushed).toEqual([]);
    expect(step.state.agents.has(ELSEWHERE)).toBe(false);
  });

  it("keeps the wrapper's clock for how long it has waited, unless it is in the future", async () => {
    const w = watch();
    w.set(waiting("permission", T0 - 60_000));
    let s = (await w.tick(codexBoard(), T0 + 4_000)).state;
    expect(root(s).waiting?.since).toBe(T0 - 60_000);
    w.set(relayed);
    s = (await w.tick(s, T0 + 5_000)).state;
    w.set(waiting("permission", T0 + 99_000));
    s = (await w.tick(s, T0 + 6_000)).state;
    expect(root(s).waiting?.since).toBe(T0 + 6_000);
  });

  it("draws a waiting session the deck has not seen move yet, and no card for one that is only relayed", async () => {
    const w = watch();
    w.set(new Map([[LATE, { pending: { kind: "permission", since: T0 } }]]));
    let s = (await w.tick(initialState(), T0 + 1_000)).state;
    expect(root(s, LATE)).toMatchObject({ provider: "codex", approvalsRelayed: true, waiting: { kind: "permission", held: true } });
    const quiet = watch();
    quiet.set(new Map([[LATE, { pending: null }]]));
    s = (await quiet.tick(initialState(), T0 + 1_000)).state;
    expect(s.agents.size).toBe(0);
  });
});

describe("a Claude session beside it", () => {
  it("is unaffected: its hook block stands, clears on its own traffic, and the bridge never touches it", async () => {
    const w = watch();
    let s = codexBoard();
    s = apply(s, T0 + 3_500, { session_id: CLAUDE_SESSION, cwd: CWD, hook_event_name: "SessionStart" }, "test");
    s = apply(s, T0 + 3_600, { session_id: CLAUDE_SESSION, cwd: CWD, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rm -rf dist" }, tool_use_id: "tu_1" }, "test");
    s = apply(s, T0 + 3_700, { session_id: CLAUDE_SESSION, cwd: CWD, hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" }, "test");
    w.set(waiting("permission"));
    s = (await w.tick(s, T0 + 4_000)).state;
    const claude = root(s, CLAUDE_SESSION);
    expect(claude.waiting).toMatchObject({ kind: "permission", message: "Claude needs your permission to use Bash" });
    expect(claude.waiting?.held).toBeUndefined();
    expect(claude.approvalsRelayed).toBeUndefined();
    expect(blockedSessions(s.agents.values()).map(b => b.id).sort()).toEqual([CLAUDE_SESSION, SESSION].sort());

    // The bridge answering its own session leaves the Claude block alone…
    w.set(relayed);
    s = (await w.tick(s, T0 + 5_000)).state;
    expect(root(s, CLAUDE_SESSION).waiting?.kind).toBe("permission");
    // …and the Claude block still clears the way it always has.
    s = apply(s, T0 + 6_000, { session_id: CLAUDE_SESSION, cwd: CWD, hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "tu_1", tool_response: {} }, "test");
    expect(root(s, CLAUDE_SESSION).waiting ?? null).toBeNull();
  });
});

describe("from the bridge's messages to the board, through a real file", () => {
  const roots: string[] = [];
  afterEach(async () => { for (const r of roots.splice(0)) await rm(r, { recursive: true, force: true }); });

  it("turns waiting on with the request and off with the answer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ccdeck-approval-board-")); roots.push(dir);
    const signal = createCodexApprovalSignal(dir, { pid: process.pid });
    const tracker = createCodexApprovalTracker((list: unknown) => signal.update(list));
    const pushed: HookPayload[] = [];
    const tick = createCodexApprovalWatch({ store: () => dir, push: (p: HookPayload) => pushed.push(p), sessionCwd: (sid: string) => (sid === SESSION ? CWD : null) });
    const settle = () => new Promise(r => setTimeout(r, 30));
    let s = codexBoard();
    const deliver = async (at: number) => { const from = pushed.length; await tick(); for (const p of pushed.slice(from)) s = apply(s, at, p); };

    tracker.noteThread(SESSION);
    tracker.fromServer({ id: 3, method: "item/commandExecution/requestApproval", params: { threadId: SESSION, turnId: "turn-1", itemId: "call_1", startedAtMs: 0 } });
    await settle();
    await deliver(Date.now());
    expect(root(s).waiting).toMatchObject({ kind: "permission", held: true });
    expect(blockedSessions(s.agents.values()).map(b => b.id)).toEqual([SESSION]);

    tracker.fromClient({ id: 3, result: { decision: "accept" } });
    await settle();
    await deliver(Date.now());
    expect(root(s).waiting ?? null).toBeNull();
    expect(root(s).approvalsRelayed).toBe(true);

    await signal.close();
    await deliver(Date.now());
    expect(root(s).approvalsRelayed).toBeUndefined();
  });
});
