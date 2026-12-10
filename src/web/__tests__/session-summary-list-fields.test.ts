// What /api/sessions rows carry for the Sessions list's groups (rank() in
// SessionList.tsx): turnEndedAt, neverPrompted, toolErrorCount, stopFailure, job, background.
import { describe, expect, it } from "vitest";
import type { HookEnvelope, HookPayload } from "../types";
// @ts-expect-error — plain .mjs module, no types
import { summarizeSessions } from "../../server/session-summary.mjs";

const T0 = 2_000_000;
const ev = (seq: number, payload: Partial<HookPayload>): HookEnvelope => ({
  seq, receivedAt: T0 + seq * 1000, source: "hook", payload: { session_id: "s", provider: "claude", ...payload },
} as HookEnvelope);
const row = (events: HookEnvelope[]) => summarizeSessions(events, { now: T0 + 60_000 })[0];

describe("the list fields of a session row", () => {
  it("is neverPrompted until a prompt or a tool call, with no turn end", () => {
    const r = row([ev(1, { hook_event_name: "SessionStart" })]);
    expect(r).toMatchObject({ neverPrompted: true, turnEndedAt: T0 + 1000, toolErrorCount: 0, stopFailure: false, job: null, background: 0 });
    expect(row([ev(1, { hook_event_name: "SessionStart" }), ev(2, { hook_event_name: "UserPromptSubmit", prompt: "go" })])).toMatchObject({ neverPrompted: false, turnEndedAt: null });
  });
  it("gives the turn's end, a failed stop and failed calls", () => {
    const r = row([
      ev(1, { hook_event_name: "UserPromptSubmit", prompt: "go" }),
      ev(2, { hook_event_name: "PreToolUse", tool_use_id: "t1", tool_name: "Bash" }),
      ev(3, { hook_event_name: "PostToolUseFailure", tool_use_id: "t1" }),
      ev(4, { hook_event_name: "StopFailure" }),
    ]);
    expect(r).toMatchObject({ state: "idle", turnEndedAt: T0 + 4000, toolErrorCount: 1, stopFailure: true, neverPrompted: false });
    const again = row([ev(1, { hook_event_name: "StopFailure" }), ev(2, { hook_event_name: "UserPromptSubmit", prompt: "go again" })]);
    expect(again.stopFailure).toBe(false);
  });
  it("carries a background job's state", () => {
    const r = row([ev(1, { hook_event_name: "UserPromptSubmit", prompt: "go" }), ev(2, { hook_event_name: "JobObserved", job: { state: "working" } as never })]);
    expect(r.job).toEqual({ state: "working" });
  });

  it("keeps the job's own words on one line, cut as the task is, and only the ones it has", () => {
    const long = "x".repeat(400);
    const r = row([ev(1, { hook_event_name: "UserPromptSubmit", prompt: "go" }), ev(2, { hook_event_name: "JobObserved", job: { state: "blocked", detail: "  Running\n the   tests ", needs: "Which branch?", result: "", suggestedReply: "main", extra: 1 } as never })]);
    expect(r.job).toEqual({ state: "blocked", detail: "Running the tests", needs: "Which branch?" });
    const cut = row([ev(1, { hook_event_name: "UserPromptSubmit", prompt: "go" }), ev(2, { hook_event_name: "JobObserved", job: { state: "done", result: long } as never })]);
    expect(cut.job.result).toHaveLength(160);
    expect(cut.job.result.endsWith("…")).toBe(true);
  });
});

describe("the name of a row follows a rename in the deck", () => {
  it("reads the deck's own name, the provider's over it, and clears back to the title", () => {
    const base = [ev(1, { hook_event_name: "UserPromptSubmit", prompt: "go" }), ev(2, { hook_event_name: "SessionNamed", sessionTitle: "Auto title" })];
    expect(row(base).name).toBe("Auto title");
    const deck = [...base, ev(3, { hook_event_name: "SessionNamed", deckName: "mine" } as never)];
    expect(row(deck).name).toBe("mine");
    expect(row([...deck, ev(4, { hook_event_name: "SessionNamed", sessionName: "claude's" })]).name).toBe("claude's");
    expect(row([...deck, ev(4, { hook_event_name: "SessionNamed", deckName: null } as never)]).name).toBe("Auto title");
  });
});

describe("turnStartedAt and closed", () => {
  it("turnStartedAt is the last prompt's time, startedAt before any prompt", () => {
    const start = ev(1, { hook_event_name: "SessionStart" });
    expect(row([start]).turnStartedAt).toBe(row([start]).startedAt);
    const r = row([start, ev(5, { hook_event_name: "UserPromptSubmit", prompt: "later" })]);
    expect(r.turnStartedAt).toBe(T0 + 5000);
    expect(r.turnStartedAt).toBeGreaterThan(r.startedAt);
  });
  it("closed only after a SessionEnd", () => {
    const go = ev(1, { hook_event_name: "UserPromptSubmit", prompt: "go" });
    expect(row([go]).closed).toBe(false);
    expect(row([go, ev(2, { hook_event_name: "SessionEnd" })])).toMatchObject({ closed: true, state: "ended" });
  });
});
