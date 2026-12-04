// A /resume or a /branch typed in Claude Code goes on in the same terminal as
// another session, the way /clear does: a SessionEnd for the session it left,
// with `reason: "resume"`, and a SessionStart for the one it opened, with
// `source: "resume"` or `"fork"`, both from the one process and both carrying
// the same `prompt_id` (Claude Code 2.1.336, read off its own hooks). The tab
// that showed the session it left follows the terminal to the new one, so its
// name is the new session's, Chat reads the new transcript and a Reopen here
// resumes the conversation the terminal held last.
import { describe, expect, it } from "vitest";
import { applyEvent, initialState, type GraphState } from "../reducer";
import type { HookPayload } from "../types";
import { terminalSessionId } from "../canvas-session";
import { stageShowFor } from "../components/terminal/stage-board";

const A = "6d1f0c3e-2a4b-4c5d-8e9f-00000000a001";
const B = "6d1f0c3e-2a4b-4c5d-8e9f-00000000b002";
const C = "6d1f0c3e-2a4b-4c5d-8e9f-00000000c003";
const D = "6d1f0c3e-2a4b-4c5d-8e9f-00000000d004";
const P1 = "9a8b7c6d-0000-4000-8000-000000000001";
const P2 = "9a8b7c6d-0000-4000-8000-000000000002";
const CWD = "/w/ledger";
const T0 = 1_800_000_000_000;

function board(events: Array<[number, HookPayload]>): GraphState {
  let state = initialState();
  events.forEach(([at, payload], i) => {
    state = applyEvent(state, { seq: i + 1, receivedAt: at, source: "hook", payload: { provider: "claude", cwd: CWD, ...payload } });
  });
  return state;
}

const start = (id: string, source: string, promptId?: string): HookPayload =>
  ({ hook_event_name: "SessionStart", session_id: id, source, ...(promptId ? { prompt_id: promptId } : {}) });
const end = (id: string, reason: string, promptId?: string): HookPayload =>
  ({ hook_event_name: "SessionEnd", session_id: id, reason, ...(promptId ? { prompt_id: promptId } : {}) });
const named = (id: string, name: string): HookPayload =>
  ({ hook_event_name: "SessionNamed", session_id: id, sessionName: name });

describe("a /resume typed in the terminal", () => {
  it("takes the tab to the session it resumed: its name and its conversation", () => {
    const state = board([
      [T0, start(A, "startup")], [T0 + 10, named(A, "llm token cost")], [T0 + 20, start(B, "startup")], [T0 + 30, named(B, "Designer and Architect")],
      [T0 + 60_000, end(A, "resume", P1)], [T0 + 60_030, start(B, "resume", P1)],
    ]);
    expect(terminalSessionId(state.agents, A)).toBe(B);
    const show = stageShowFor({ kind: "session", id: A }, state.agents, T0 + 61_000);
    expect(show.kind === "session" && show.session.ref.sessionId).toBe(B);
    expect(show.kind === "session" && show.session.name).toBe("Designer and Architect");
  });

  it("holds when the two hooks arrive the other way round", () => {
    const state = board([[T0, start(A, "startup")], [T0 + 60_000, start(B, "resume", P1)], [T0 + 60_020, end(A, "resume", P1)]]);
    expect(terminalSessionId(state.agents, A)).toBe(B);
  });

  it("picks the session its own prompt opened, while another terminal in the folder resumes one at the same moment", () => {
    const state = board([
      [T0, start(A, "startup")],
      [T0 + 60_000, end(A, "resume", P1)], [T0 + 60_010, start(D, "resume")], [T0 + 60_030, start(B, "resume", P1)],
    ]);
    expect(terminalSessionId(state.agents, A)).toBe(B);
  });

  it("goes back with a second /resume to the first session, which is then its terminal's own again", () => {
    const state = board([
      [T0, start(A, "startup")],
      [T0 + 60_000, end(A, "resume", P1)], [T0 + 60_030, start(B, "resume", P1)],
      [T0 + 90_000, end(B, "resume", P2)], [T0 + 90_030, start(A, "resume", P2)],
    ]);
    expect(terminalSessionId(state.agents, A)).toBe(A);
    expect(terminalSessionId(state.agents, B)).toBe(A);
  });
});

describe("a /branch typed in the terminal", () => {
  it("takes the tab to the fork", () => {
    const state = board([[T0, start(A, "startup")], [T0 + 60_000, end(A, "resume", P1)], [T0 + 60_030, start(C, "fork", P1)]]);
    expect(terminalSessionId(state.agents, A)).toBe(C);
  });
});

describe("what does not move a tab", () => {
  it("a session resumed in a new terminal while another one exits in the same folder", () => {
    const state = board([[T0, start(A, "startup")], [T0 + 60_000, end(A, "prompt_input_exit")], [T0 + 60_030, start(B, "resume")]]);
    expect(terminalSessionId(state.agents, A)).toBe(A);
  });

  it("a /resume whose two hooks carry different prompts", () => {
    const state = board([[T0, start(A, "startup")], [T0 + 60_000, end(A, "resume", P1)], [T0 + 60_030, start(B, "resume", P2)]]);
    expect(terminalSessionId(state.agents, A)).toBe(A);
  });
});
