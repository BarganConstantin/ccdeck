// A notice held for the wait (#2050) is dropped only by what answers its prompt.
//
// A subagent's tool call carries the ROOT's session_id, so a notifier that took
// "any PostToolUse" as the answer dropped the notice of a prompt the root raised
// the moment a sibling Task finished a call — while the prompt still stood and
// the board still showed it (#361) — and it never dropped the Codex bridge's
// held prompt on the bridge's own word, CodexApprovalState. The notifier now
// weighs each event against the block as the board folds it, through the
// server mirror (session-summary.mjs `answersBlock` over `withBlock` rows).
//
// Pinned here: that mirror agrees with the real reducer on which event clears a
// block, over the same streams the mirror test uses; and the notifier, fed the
// ring the way event-pipeline.mjs feeds it, keeps or drops a held notice by it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBlockNotifier } from "../../server/block-notify.mjs";
import { applyEvent, initialState } from "../reducer";
import { subagentIdFor } from "../graph-state";
import type { HookEnvelope, HookPayload } from "../types";
// @ts-expect-error — plain .mjs module, no types
const { answersBlock, summarizeSessions } = await import("../../server/session-summary.mjs");

const SID = "sess-who-answered";
const ALONE = { clients: 0, replay: false };
type Step = Partial<HookPayload> & { hook_event_name: string };

const PERMISSION = { hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" };
const ASKED = { hook_event_name: "Notification", notification_type: "agent_needs_input", message: "Claude needs your input: which one?" };
const IDLE = { hook_event_name: "Notification", notification_type: "idle_prompt", message: "Claude is waiting for your input" };
const CODEX = { provider: "codex" as const };
const HELD = { ...CODEX, hook_event_name: "Notification", notification_type: "permission_prompt", message: "", waiting_held: true, approvals_relayed: true };

const ROOT_PROMPT_WITH_SIBLINGS: Step[] = [
  { hook_event_name: "UserPromptSubmit", prompt: "fan out" },
  { hook_event_name: "PreToolUse", tool_name: "Task", tool_use_id: "task-a" },
  { hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "a-1", agent_id: "agent-a" },
  { hook_event_name: "PostToolUse", tool_name: "Read", tool_use_id: "a-1", agent_id: "agent-a" },
  { hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "t1" },
  PERMISSION,
  { hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "a-2", agent_id: "agent-a" },
  { hook_event_name: "PostToolUse", tool_name: "Read", tool_use_id: "a-2", agent_id: "agent-a" },
  { hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "t1" },
];

const SUBAGENT_PROMPT: Step[] = [
  { hook_event_name: "UserPromptSubmit", prompt: "fan out" },
  { hook_event_name: "PreToolUse", tool_name: "Task", tool_use_id: "task-a" },
  { hook_event_name: "PreToolUse", tool_name: "Task", tool_use_id: "task-b" },
  { hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "a-1", agent_id: "agent-a" },
  PERMISSION,
  { hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "b-1", agent_id: "agent-b" },
  { hook_event_name: "PostToolUse", tool_name: "Read", tool_use_id: "b-1", agent_id: "agent-b" },
  { hook_event_name: "PostToolUse", tool_name: "Bash", tool_use_id: "a-1", agent_id: "agent-a" },
];

const ASKED_THEN_SCANS: Step[] = [
  { hook_event_name: "UserPromptSubmit", prompt: "plan it" },
  ASKED,
  { hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "s-1", agent_id: "agent-s" },
  { hook_event_name: "PostToolUse", tool_name: "Read", tool_use_id: "s-1", agent_id: "agent-s" },
  { hook_event_name: "UserPromptSubmit", prompt: "the second one" },
];

const IDLE_THEN_SUBAGENT: Step[] = [
  { hook_event_name: "Stop" },
  IDLE,
  { hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "late", agent_id: "late-agent" },
];

const CODEX_HELD: Step[] = [
  { ...CODEX, hook_event_name: "UserPromptSubmit", prompt: "run the build" },
  { ...CODEX, hook_event_name: "PreToolUse", tool_name: "shell", tool_use_id: "call_1" },
  HELD,
  { ...CODEX, hook_event_name: "PreToolUse", tool_name: "shell", tool_use_id: "call_2" },
  { ...CODEX, hook_event_name: "PostToolUse", tool_name: "shell", tool_use_id: "call_2" },
  { ...CODEX, hook_event_name: "UserPromptSubmit", prompt: "steer" },
  { ...CODEX, hook_event_name: "CodexApprovalState", approvals_relayed: true, approval_pending: true },
  { ...CODEX, hook_event_name: "CodexApprovalState", approvals_relayed: true, approval_pending: null },
];

const CODEX_HELD_TO_STOP: Step[] = [
  { ...CODEX, hook_event_name: "UserPromptSubmit", prompt: "run the build" },
  HELD,
  { ...CODEX, hook_event_name: "PostToolUse", tool_name: "shell", tool_use_id: "call_9" },
  { ...CODEX, hook_event_name: "Stop" },
];

const STREAMS: Record<string, Step[]> = {
  "a root prompt with a sibling subagent working": ROOT_PROMPT_WITH_SIBLINGS,
  "a subagent's prompt, a sibling, then the subagent itself": SUBAGENT_PROMPT,
  "a question through a subagent's scan and the next prompt": ASKED_THEN_SCANS,
  "idle, falsified by any traffic": IDLE_THEN_SUBAGENT,
  "the Codex bridge's held prompt, lowered by the bridge": CODEX_HELD,
  "the Codex bridge's held prompt, lowered by the turn's end": CODEX_HELD_TO_STOP,
};

const T0 = 3_000_000;
const envOf = (step: Step, i: number, at = T0 + i * 1000) =>
  ({ seq: i + 1, receivedAt: at, source: "hook", payload: { session_id: SID, cwd: "/r/proj", ...step } }) as HookEnvelope;

describe("the held block is the board's, and so is what answers it", () => {
  for (const [name, steps] of Object.entries(STREAMS)) {
    it(name, () => {
      let state = initialState();
      const envs: HookEnvelope[] = [];
      let weighed = 0;
      steps.forEach((step, i) => {
        const env = envOf(step, i);
        const before = summarizeSessions(envs, { now: env.receivedAt, withBlock: true }).find((r: { id: string }) => r.id === SID)?.block ?? null;
        const boardBefore = state.agents.get(SID)?.waiting ?? null;
        envs.push(env);
        state = applyEvent(state, env);
        const boardAfter = state.agents.get(SID)?.waiting ?? null;

        // The block the notifier would hold is the board's block: same kind,
        // same asker, same Codex hold.
        const row = summarizeSessions(envs, { now: env.receivedAt, withBlock: true }).find((r: { id: string }) => r.id === SID);
        const block = row?.block ?? null;
        const label = `after #${i + 1} ${step.hook_event_name}`;
        expect(block?.kind ?? null, label).toBe(boardAfter?.kind ?? null);
        if (block && boardAfter) {
          expect(block.subagent == null ? undefined : subagentIdFor(SID, block.subagent), label).toBe(boardAfter.subagentId);
          expect(!!block.held, label).toBe(!!boardAfter.held);
        }

        // A notification raises or restates a block; every other event either
        // answers the one standing or leaves it, exactly as the board does.
        if (before && boardBefore && step.hook_event_name !== "Notification") {
          weighed++;
          expect(answersBlock(before, env.payload), `${label} answers?`).toBe(boardAfter == null);
        }
      });
      expect(weighed).toBeGreaterThan(0);
    });
  }

  it("rows carry the block only when asked, so the sessions route is unchanged", () => {
    const envs = [PERMISSION].map((s, i) => envOf(s, i));
    const plain = summarizeSessions(envs, { now: T0 });
    expect(plain[0]).not.toHaveProperty("block");
    const withBlock = summarizeSessions(envs, { now: T0, withBlock: true });
    expect(withBlock[0].block).toMatchObject({ kind: "permission", subagent: null });
    expect(withBlock[0].waiting).toEqual(plain[0].waiting);
  });

  it("an event that is not one answers nothing", () => {
    const block = { kind: "permission", subagent: null };
    for (const bad of [null, undefined, "PostToolUse", 7]) expect(answersBlock(block, bad)).toBe(false);
    expect(answersBlock(null, { hook_event_name: "PostToolUse" })).toBe(false);
  });
});

describe("closed window: the notifier keeps a notice its prompt still stands for", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); });
  afterEach(() => { vi.useRealTimers(); });

  /** A notifier fed the way event-pipeline.mjs feeds it: each event goes into
   *  the ring first, and `blockOf` folds the ring. */
  function piped(waitSec = 30) {
    const ring: HookEnvelope[] = [];
    const notify = vi.fn(async () => {});
    const blockOf = vi.fn((sid: string) => summarizeSessions(ring, { withBlock: true }).find((r: { id: string }) => r.id === sid)?.block ?? null);
    const n = createBlockNotifier({ notify, product: "ccdeck", now: () => Date.now(), pages: () => 0, wait: () => waitSec * 1000, blockOf });
    const send = (step: Step) => {
      ring.push(envOf(step, ring.length, Date.now()));
      vi.advanceTimersByTime(1000);
      return n.consider({ session_id: SID, cwd: "/r/proj", ...step }, ALONE);
    };
    return { send, notify, blockOf };
  }

  it("a sibling subagent's call does not drop the root's prompt", () => {
    const { send, notify, blockOf } = piped();
    for (const s of ROOT_PROMPT_WITH_SIBLINGS.slice(0, 5)) send(s);
    expect(send(PERMISSION)).toBe("waiting");
    expect(blockOf).toHaveBeenCalledWith(SID);
    send(ROOT_PROMPT_WITH_SIBLINGS[6]);
    send(ROOT_PROMPT_WITH_SIBLINGS[7]);
    vi.advanceTimersByTime(30_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][2]).toMatchObject({ chime: "needs-input", session: SID });
  });

  it("the root's own answer drops it", () => {
    const { send, notify } = piped();
    for (const s of ROOT_PROMPT_WITH_SIBLINGS) send(s);
    vi.advanceTimersByTime(60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("a subagent's prompt survives a sibling and is dropped by the subagent itself", () => {
    const kept = piped();
    for (const s of SUBAGENT_PROMPT.slice(0, 7)) kept.send(s);
    vi.advanceTimersByTime(30_000);
    expect(kept.notify).toHaveBeenCalledTimes(1);

    const answered = piped();
    for (const s of SUBAGENT_PROMPT) answered.send(s);
    vi.advanceTimersByTime(60_000);
    expect(answered.notify).not.toHaveBeenCalled();
  });

  it("the Codex bridge's held prompt is kept through the session's traffic and dropped on the bridge's word", () => {
    const kept = piped();
    for (const s of CODEX_HELD.slice(0, 7)) kept.send(s);
    vi.advanceTimersByTime(30_000);
    expect(kept.notify).toHaveBeenCalledTimes(1);

    const lowered = piped();
    for (const s of CODEX_HELD) lowered.send(s);
    vi.advanceTimersByTime(60_000);
    expect(lowered.notify).not.toHaveBeenCalled();
  });

  it("a block nobody could read is taken as the root's", () => {
    const notify = vi.fn(async () => {});
    const n = createBlockNotifier({
      notify, product: "ccdeck", now: () => Date.now(), wait: () => 30_000,
      blockOf: () => { throw new Error("ring unreadable"); },
    });
    const at = (sid: string, step: Step) => n.consider({ session_id: sid, ...step }, ALONE);
    // A subagent's call does not answer it…
    expect(at("kept", PERMISSION)).toBe("waiting");
    at("kept", { hook_event_name: "PostToolUse", tool_use_id: "x", agent_id: "agent-x" });
    // …the root's own does.
    expect(at("answered", PERMISSION)).toBe("waiting");
    at("answered", { hook_event_name: "PostToolUse", tool_use_id: "y" });
    vi.advanceTimersByTime(30_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][2]).toMatchObject({ session: "kept" });
  });
});
