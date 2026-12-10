// The Sessions tab in the terminal groups a session where the desktop list does.
// The same hook events go through the board's reducer (rank() in SessionList.tsx)
// and through the deck's summary, the tab's source (/api/sessions, groupOf in
// tui-rail.mjs). A resumed session was the gap: the board reads its
// SessionStart as at work until the turn ends or an idle notice comes, where
// the summary called it idle and the tab drew it under Done.
import { describe, expect, it } from "vitest";
import { rank } from "../components/SessionList";
import type { Row } from "../components/SessionList";
import { drawnState, neverPrompted } from "../node-face";
import { applyEvent, initialState } from "../reducer";
import type { HookEnvelope, HookPayload } from "../types";
// @ts-expect-error — plain .mjs module, no types
import { summarizeSessions } from "../../server/session-summary.mjs";
// @ts-expect-error — plain .mjs module, no types
const sess = await import("../../server/tui-sessions.mjs");
// @ts-expect-error — plain .mjs module, no types
const rail = await import("../../server/tui-rail.mjs");

const T0 = 2_000_000;
const SID = "s-resume";
type Ev = Partial<HookPayload> & { hook_event_name: string };
const envs = (events: Ev[]): HookEnvelope[] => events.map((p, i) => ({
  seq: i + 1, receivedAt: T0 + (i + 1) * 1000, source: "hook", payload: { session_id: SID, provider: "claude", cwd: "/w/x", ...p },
}) as HookEnvelope);

/** The desktop list's group: Needs you, Working, Done (seen or not) or Ready. */
function boardGroup(events: Ev[]): string {
  let s = initialState();
  for (const e of envs(events)) s = applyEvent(s, e);
  const a = s.agents.get(SID)!;
  const r = { state: drawnState(a), waiting: a.waiting, job: a.job ?? null, neverPrompted: neverPrompted(a) } as Row;
  return ({ 0: "needs", 1: "done", 2: "working", 3: "done", 4: "ready" } as Record<number, string>)[rank(r)];
}

/** The terminal tab's group for the same events, read from the deck's row. */
function tabGroup(events: Ev[]): string {
  const now = T0 + (events.length + 1) * 1000;
  const apiRows = summarizeSessions(envs(events), { now });
  const state = { sessions: apiRows, deckSessions: { ok: true, sessions: [] }, shells: [], shellNames: {}, listMarks: { unsupported: true } };
  const row = sess.sessionRows(state, now).find((r: { id?: string }) => r.id === SID);
  const g = row?.section ?? rail.groupOf(row, new Map());
  return g === "doneNew" ? "done" : g;
}

const prompted: Ev[] = [
  { hook_event_name: "SessionStart", source: "startup" },
  { hook_event_name: "UserPromptSubmit", prompt: "go" },
  { hook_event_name: "Stop" },
];

describe("the terminal's Sessions tab groups a session as the desktop list does", () => {
  const cases: Array<[string, Ev[]]> = [
    ["a fresh start, never prompted", [{ hook_event_name: "SessionStart", source: "startup" }]],
    ["a finished turn", prompted],
    ["a resume of a finished session", [...prompted, { hook_event_name: "SessionStart", source: "resume" }]],
    ["a resume, then its idle notice", [...prompted, { hook_event_name: "SessionStart", source: "resume" }, { hook_event_name: "Notification", notification_type: "idle_prompt", message: "waiting" }]],
    ["a resume, then a new turn that ends", [...prompted, { hook_event_name: "SessionStart", source: "resume" }, { hook_event_name: "UserPromptSubmit", prompt: "more" }, { hook_event_name: "Stop" }]],
    ["a resume, then a tool call", [...prompted, { hook_event_name: "SessionStart", source: "resume" }, { hook_event_name: "PreToolUse", tool_use_id: "t1", tool_name: "Bash" }]],
    ["a compaction after a finished turn", [...prompted, { hook_event_name: "SessionStart", source: "compact" }]],
    ["a permission prompt", [...prompted.slice(0, 2), { hook_event_name: "Notification", notification_type: "permission_prompt", message: "allow?" }]],
  ];
  for (const [name, events] of cases) {
    it(name, () => {
      expect(tabGroup(events)).toBe(boardGroup(events));
    });
  }

  it("says Working for a resume, where it said Done before", () => {
    expect(tabGroup([...prompted, { hook_event_name: "SessionStart", source: "resume" }])).toBe("working");
  });
});

describe("the row the deck sends for it", () => {
  const rowOf = (events: Ev[]) => summarizeSessions(envs(events), { now: T0 + 60_000 })[0];
  it("carries openedAt only while a start is open: not after a prompt, a tool call, a turn end, a notice or a compaction", () => {
    const resumed = [...prompted, { hook_event_name: "SessionStart", source: "resume" }];
    expect(rowOf(resumed)).toMatchObject({ state: "idle", openedAt: T0 + 4000 });
    expect(rowOf([...resumed, { hook_event_name: "UserPromptSubmit", prompt: "x" }]).openedAt).toBeUndefined();
    expect(rowOf([...resumed, { hook_event_name: "Stop" }]).openedAt).toBeUndefined();
    expect(rowOf([...resumed, { hook_event_name: "Notification", notification_type: "idle_prompt", message: "" }]).openedAt).toBeUndefined();
    expect(rowOf([...prompted, { hook_event_name: "SessionStart", source: "compact" }]).openedAt).toBeUndefined();
  });

  it("keeps state idle, as older clients read it", () => {
    expect(rowOf([...prompted, { hook_event_name: "SessionStart", source: "resume" }]).state).toBe("idle");
  });

  it("opens nothing for a start heard late, behind the turn end after it", () => {
    const late: HookEnvelope[] = [
      ...envs(prompted),
      { seq: 9, receivedAt: T0 + 500, source: "hook", payload: { session_id: SID, provider: "claude", hook_event_name: "SessionStart", source: "resume" } } as HookEnvelope,
    ];
    expect(summarizeSessions(late, { now: T0 + 60_000 })[0].openedAt).toBeUndefined();
  });
});
