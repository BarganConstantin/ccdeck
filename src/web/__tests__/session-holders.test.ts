// Two live Claude Code processes on one conversation: the deck counts the
// processes that hold a session after its first event, its SessionStart and
// its SessionEnd, and tells the page when the session becomes shared, stops
// being shared, or its count moves. The counter and the clock are fixtures.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectEventSink } from "../../server/event-sink.mjs";
import {
  HOLDERS_RECHECK_MS, HOLDERS_SETTLE_MS, maybeCountHolders, setHolderCounterForTest,
} from "../../server/session-holders.mjs";

const SID = "7c2e4a10-5b3d-4e6f-8a9b-0c1d2e3f4a01";
type Told = { raw: { hook_event_name: string; session_id: string; holders: number }; source: string; opts: { persist?: boolean } };

let told: Told[] = [];
let holders = 1;
let counted = 0;

beforeEach(() => {
  vi.useFakeTimers();
  told = [];
  holders = 1;
  counted = 0;
  connectEventSink((raw: Told["raw"], source: string, opts: Told["opts"]) => { told.push({ raw, source, opts }); });
  setHolderCounterForTest(async () => { counted++; return holders; });
});

afterEach(() => {
  setHolderCounterForTest(null);
  vi.useRealTimers();
});

const hook = (hook_event_name: string, extra: Record<string, unknown> = {}) =>
  maybeCountHolders({ hook_event_name, session_id: SID, ...extra });
const settle = (ms = HOLDERS_SETTLE_MS) => vi.advanceTimersByTimeAsync(ms);

describe("the live processes that hold one conversation", () => {
  it("tells the page, unlogged, once a second process holds the session", async () => {
    holders = 2;
    hook("SessionStart");
    await settle();
    expect(told).toEqual([{ raw: { hook_event_name: "SessionHolders", session_id: SID, holders: 2 }, source: "internal", opts: { persist: false } }]);
  });

  it("says nothing about a session one process holds", async () => {
    hook("SessionStart");
    await settle();
    expect(counted).toBe(1);
    expect(told).toEqual([]);
  });

  it("says when the second process has gone, on the SessionEnd and on the recheck alike", async () => {
    holders = 2;
    hook("SessionStart");
    await settle();
    holders = 1;
    hook("SessionEnd");
    await settle();
    expect(told.map(t => t.raw.holders)).toEqual([2, 1]);

    holders = 3;
    hook("SessionStart");
    await settle();
    holders = 1;
    await settle(HOLDERS_RECHECK_MS);
    expect(told.map(t => t.raw.holders)).toEqual([2, 1, 3, 1]);
  });

  it("counts on the first event of a run, then only on a SessionStart or a SessionEnd", async () => {
    hook("UserPromptSubmit");
    await settle();
    for (let i = 0; i < 5; i++) hook("PreToolUse");
    await settle();
    expect(counted).toBe(1);
    hook("SessionEnd");
    await settle();
    expect(counted).toBe(2);
  });

  it("ignores a subagent's events and an id that is not a session's", async () => {
    maybeCountHolders({ hook_event_name: "SessionStart", session_id: SID, agent_id: "a1" });
    maybeCountHolders({ hook_event_name: "SessionStart", session_id: "../not-an-id" });
    await settle();
    expect(counted).toBe(0);
  });
});

describe("the session the page is told is shared", () => {
  it("marks its root with the count while two or more hold it, and clears it after", async () => {
    const { applyEvent, initialState } = await import("../reducer");
    let seq = 0;
    const send = (state: ReturnType<typeof initialState>, payload: Record<string, unknown>) =>
      applyEvent(state, { seq: ++seq, receivedAt: 1_800_000_000_000 + seq, source: seq === 1 ? "hook" : "internal", payload: { session_id: SID, ...payload } as never });
    let s = send(initialState(), { hook_event_name: "SessionStart", cwd: "/w/ledger" });
    s = send(s, { hook_event_name: "SessionHolders", holders: 2 });
    expect(s.agents.get(SID)?.sharedBy).toBe(2);
    s = send(s, { hook_event_name: "SessionHolders", holders: 1 });
    expect(s.agents.get(SID)?.sharedBy).toBeUndefined();
  });

  it("never draws a session the board has not heard of", async () => {
    const { applyEvent, initialState } = await import("../reducer");
    const s = applyEvent(initialState(), { seq: 1, receivedAt: 1, source: "internal", payload: { hook_event_name: "SessionHolders", session_id: SID, holders: 2 } as never });
    expect(s.agents.size).toBe(0);
  });
});
