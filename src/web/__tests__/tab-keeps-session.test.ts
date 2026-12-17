// A session open in a Workspace tab stays on the board for as long as the tab
// holds it. The board keeps six finished sessions and lets the rest go two
// minutes after they end (board-sweeps.ts); a tab whose session had gone
// could no longer find its name and showed the first eight characters of the
// session id instead. A window of its own shows it within a second, since it
// hears the day's whole history at once and the sweep runs on all of it.
import { describe, it, expect } from "vitest";
import { applyEvent, initialState, pruneOldAgents, type GraphState } from "../reducer";
import { sweepTick } from "../prune";
import { tabKeeps } from "../canvas-session";
import { stageShowFor } from "../components/terminal/stage-board";
import { DONE_SESSION_CAP, DONE_SESSION_GRACE_MS } from "../board-limits";
import type { HookPayload } from "../types";

const MIN = 60_000;
const T0 = 1_800_000_000_000;
const CWD = "/w/ledger";
const P1 = "9a8b7c6d-0000-4000-8000-000000000001";
const id = (n: number) => `6d1f0c3e-2a4b-4c5d-8e9f-${String(n).padStart(12, "0")}`;

function board(events: Array<[number, HookPayload]>): GraphState {
  let state = initialState();
  events.forEach(([at, payload], i) => {
    state = applyEvent(state, { seq: i + 1, receivedAt: at, source: "hook", payload: { provider: "claude", cwd: CWD, ...payload } });
  });
  return state;
}

const start = (sid: string, source = "startup", promptId?: string): HookPayload =>
  ({ hook_event_name: "SessionStart", session_id: sid, source, ...(promptId ? { prompt_id: promptId } : {}) });
const named = (sid: string, name: string): HookPayload => ({ hook_event_name: "SessionNamed", session_id: sid, sessionName: name });
const stop = (sid: string): HookPayload => ({ hook_event_name: "Stop", session_id: sid });
const end = (sid: string, reason: string, promptId?: string): HookPayload =>
  ({ hook_event_name: "SessionEnd", session_id: sid, reason, ...(promptId ? { prompt_id: promptId } : {}) });

/** `n` named sessions, the first oldest, each started, named and finished. */
function finished(n: number): Array<[number, HookPayload]> {
  const out: Array<[number, HookPayload]> = [];
  for (let i = 1; i <= n; i++) {
    const at = T0 + i * 1_000;
    out.push([at, start(id(i))], [at + 10, named(id(i), `task ${i}`)], [at + 500, stop(id(i))]);
  }
  return out;
}

const LATER = T0 + 100_000 + DONE_SESSION_GRACE_MS + 10 * MIN;
const tabName = (state: GraphState, sid: string) => {
  const show = stageShowFor({ kind: "session", id: sid }, state.agents, LATER);
  return show.kind === "session" ? show.session.name : null;
};

describe("a session a Workspace tab holds and the cap on finished sessions", () => {
  it("is evicted when no tab holds it, and the tab is left with the id's first eight characters", () => {
    const state = board(finished(DONE_SESSION_CAP + 3));
    sweepTick(state, LATER);
    expect(state.agents.has(id(1))).toBe(false);
    expect(tabName(state, id(1))).toBe(id(1).slice(0, 8));
  });

  it("stays while a tab holds it, so the tab keeps the session's name", () => {
    const state = board(finished(DONE_SESSION_CAP + 3));
    const { forgotten } = sweepTick(state, LATER, tabKeeps(state.agents, [id(1)]));
    expect(state.agents.has(id(1))).toBe(true);
    expect(tabName(state, id(1))).toBe("task 1");
    // It takes no room from the others, as a pin does not: six finished
    // sessions stay beside it.
    expect(forgotten).toEqual([id(2), id(3)]);
  });

  it("keeps every session the tab's terminal went through, so a /clear's name holds too", () => {
    const state = board([
      ...finished(DONE_SESSION_CAP + 3),
      [T0 + 20_000, start(id(50))], [T0 + 20_010, named(id(50), "before the clear")],
      [T0 + 30_000, end(id(50), "clear", P1)], [T0 + 30_020, start(id(51), "clear", P1)],
      [T0 + 30_030, named(id(51), "after the clear")], [T0 + 31_000, stop(id(51))],
    ]);
    expect(tabName(state, id(50))).toBe("after the clear");
    const keep = tabKeeps(state.agents, [id(50)]);
    expect([...keep].sort()).toEqual([id(50), id(51)]);
    sweepTick(state, LATER, keep);
    expect(state.agents.has(id(50))).toBe(true);
    expect(state.agents.has(id(51))).toBe(true);
    expect(tabName(state, id(50))).toBe("after the clear");
  });

  it("holds a session the board has never heard of as itself", () => {
    expect([...tabKeeps(new Map(), [id(7)])]).toEqual([id(7)]);
  });
});

describe("a session a Workspace tab holds and the cap on agents", () => {
  it("keeps the held session's root when the board is over the cap", () => {
    const state = board(finished(5));
    // Over a cap of three, the two oldest roots would go: the held one stays,
    // and the next oldest goes in its place.
    pruneOldAgents(state, LATER, 3, 5 * MIN, undefined, tabKeeps(state.agents, [id(1)]));
    expect(state.agents.has(id(1))).toBe(true);
    expect([...state.agents.keys()].filter(k => !k.includes("::")).sort()).toEqual([id(1), id(4), id(5)]);
  });
});
