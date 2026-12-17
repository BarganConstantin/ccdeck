// A per-agent version beside the board's revision: an event for session A moves
// A's version and leaves B's where it was, so what is memoized on B's version —
// the card's data copy, the Inspector's rows, the session summary — is not made
// again. Anything that may have touched every session moves every version.
import { describe, expect, it } from "vitest";
import { agentVersion, bumpAll } from "../graph-state";
import { applyEvent, initialState, sweepStaleSessions } from "../reducer";
import { nodeDataFor } from "../canvas-flow";
import type { GraphState, HookEnvelope, HookPayload } from "../types";

let seq = 0;
const send = (state: GraphState, sid: string, payload: Partial<HookPayload>, at = 1_000 + seq) =>
  applyEvent(state, { seq: ++seq, receivedAt: at, payload: { session_id: sid, ...payload } as HookPayload } as HookEnvelope);

function twoSessions(): GraphState {
  seq = 0;
  const state = initialState();
  for (const sid of ["a", "b"]) {
    send(state, sid, { hook_event_name: "SessionStart", cwd: `/w/${sid}` });
    send(state, sid, { hook_event_name: "UserPromptSubmit", prompt: `work on ${sid}` });
  }
  return state;
}

describe("agentVersion", () => {
  it("moves for the session an event names and for no other", () => {
    const state = twoSessions();
    const [a0, b0, rev0] = [agentVersion(state, "a"), agentVersion(state, "b"), state.revision];
    send(state, "a", { hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "ls" } });
    expect(agentVersion(state, "a")).toBeGreaterThan(a0);
    expect(agentVersion(state, "b")).toBe(b0);
    expect(state.revision).toBeGreaterThan(rev0);
  });

  it("moves for a session's usage and context events too, which are its own", () => {
    const state = twoSessions();
    const b0 = agentVersion(state, "b");
    const a0 = agentVersion(state, "a");
    send(state, "a", { hook_event_name: "UsageObserved", usage: { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as Partial<HookPayload>);
    expect(agentVersion(state, "a")).toBeGreaterThan(a0);
    expect(agentVersion(state, "b")).toBe(b0);
  });

  it("moves every session's version for a change that may touch any of them", () => {
    const state = twoSessions();
    const before = [agentVersion(state, "a"), agentVersion(state, "b")];
    bumpAll(state);
    expect(agentVersion(state, "a")).toBeGreaterThan(before[0]);
    expect(agentVersion(state, "b")).toBeGreaterThan(before[1]);
    const mid = [agentVersion(state, "a"), agentVersion(state, "b")];
    // A sweep that settles something is one of them.
    expect(sweepStaleSessions(state, 1_000 + 3 * 60 * 60_000, 90 * 60_000)).toBe(true);
    expect(agentVersion(state, "a")).toBeGreaterThan(mid[0]);
    expect(agentVersion(state, "b")).toBeGreaterThan(mid[1]);
  });

  it("moves every version on a Clear, and an unknown session reads as the epoch", () => {
    let state = twoSessions();
    const a0 = agentVersion(state, "a");
    state = send(state, "a", { hook_event_name: "__clear" });
    expect(agentVersion(state, "a")).toBeGreaterThan(a0);
    expect(agentVersion(state, "never-seen")).toBe(state.epoch);
  });
});

describe("the card's data copy", () => {
  it("keeps B's object when only A had an event, and makes A's again", () => {
    const state = twoSessions();
    const open = () => {};
    const rootA = () => state.agents.get("a")!;
    const rootB = () => state.agents.get("b")!;
    const first = nodeDataFor(state, open);
    const a1 = first(rootA());
    const b1 = first(rootB());
    send(state, "a", { hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "t2", tool_input: { file_path: "/x" } });
    const second = nodeDataFor(state, open);
    const a2 = second(rootA());
    const b2 = second(rootB());
    expect(b2).toBe(b1);
    expect(a2).not.toBe(a1);
    expect(a2.toolCount).toBe(a1.toolCount + 1);
  });

  it("makes every card again after a change that may touch any of them", () => {
    const state = twoSessions();
    const open = () => {};
    const first = nodeDataFor(state, open);
    const b1 = first(state.agents.get("b")!);
    bumpAll(state);
    expect(nodeDataFor(state, open)(state.agents.get("b")!)).not.toBe(b1);
  });

  it("makes every card again for a new open handler", () => {
    const state = twoSessions();
    const b1 = nodeDataFor(state, () => {})(state.agents.get("b")!);
    const b2 = nodeDataFor(state, () => {})(state.agents.get("b")!);
    expect(b2).not.toBe(b1);
  });
});
