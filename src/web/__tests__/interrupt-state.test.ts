// A turn cut short, on the board.
//
// Claude Code fires no Stop for an interrupt (Esc, Ctrl+C); it fires
// `Interrupt` (2.1.335 and later). Before it was read, the session went on
// reading "Working" until the idle prompt a minute later, or for the 90 minutes
// before the stale sweep. These cases drive the real reducer with the payload
// the hooks reference gives, then read the result the way the card, the
// Sessions list, the notifier, the server's rows and `ccdeck tui` do.
import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReactFlowProvider } from "reactflow";
import { applyEvent, initialState, type GraphState } from "../reducer";
import type { AgentNodeData, HookEnvelope, HookPayload } from "../types";
import { buildRows, rank } from "../components/SessionList";
import { railFailed, railGlyph, railInterrupted } from "../rail-row-copy";
import { cardState, faceStatus, sessionMark } from "../node-face";
import { finishedTurns } from "../notify-finished";
import { chimeFor } from "../sound";
import AgentNode from "../components/AgentNode";
import { INTERRUPT, INTERRUPT_SINCE, interruptOf } from "../../server/interrupt.mjs";
// @ts-expect-error — plain .mjs module, no types
import { createActivity } from "../../server/activity.mjs";
// @ts-expect-error — plain .mjs module, no types
import { isChimeEvent, shouldNotify } from "../../server/block-notify.mjs";
// @ts-expect-error — plain .mjs module, no types
import { summarizeSessions } from "../../server/session-summary.mjs";
// @ts-expect-error — plain .mjs module, no types
import { createSessionCounts } from "../../server/session-counts.mjs";
// @ts-expect-error — plain .mjs module, no types
const view = await import("../../server/tui-view.mjs");
// @ts-expect-error — plain .mjs module, no types
const sess = await import("../../server/tui-sessions.mjs");
// @ts-expect-error — plain .mjs module, no types
const { glyphs, palette, stripAnsi } = await import("../../server/term.mjs");

const SID = "s-interrupt";
const T0 = 1_800_000_000_000;
let seq = 0;
let t = T0;

function send(state: GraphState, payload: Partial<HookPayload>, at = (t += 1_000)): void {
  applyEvent(state, { seq: ++seq, receivedAt: at, source: "hook", payload: { session_id: SID, provider: "claude", ...payload } as HookPayload } as HookEnvelope);
}

/** What Claude Code sends after Esc while it is answering (the hooks reference's example). */
const esc = (over: Record<string, unknown> = {}): Partial<HookPayload> => ({
  hook_event_name: "Interrupt", cwd: "/work/repo", source: "user", reason: "stop", via: "terminal", ...over,
} as Partial<HookPayload>);

/** A session in the middle of a turn, with a tool call open. */
function working(): GraphState {
  seq = 0; t = T0;
  const state = initialState();
  send(state, { hook_event_name: "SessionStart", cwd: "/work/repo" });
  send(state, { hook_event_name: "UserPromptSubmit", prompt: "fix the build" });
  send(state, { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm test" }, tool_use_id: "t1" });
  return state;
}

const root = (s: GraphState): AgentNodeData => s.agents.get(SID)!;
const row = (s: GraphState, now = t + 1) => buildRows(s, now).find(r => r.sessionId === SID)!;
const card = (a: AgentNodeData) => renderToStaticMarkup(createElement(ReactFlowProvider, null,
  createElement(AgentNode as never, { id: a.id, data: a, selected: false })));

describe("what the payload says", () => {
  it("is the event Claude Code 2.1.335 added, with a source and a reason", () => {
    expect(INTERRUPT).toBe("Interrupt");
    expect(INTERRUPT_SINCE).toBe("2.1.335");
    expect(interruptOf(esc(), 5)).toEqual({ source: "user", reason: "stop", at: 5 });
    expect(interruptOf(esc({ source: "session", reason: "permission_denied" }), 5)).toEqual({ source: "session", reason: "permission_denied", at: 5 });
    expect(interruptOf(esc({ source: "system", reason: "rewind" }), 5)).toMatchObject({ source: "system", reason: "rewind" });
  });
  it("keeps only values from its fixed sets, and reads no other event", () => {
    expect(interruptOf(esc({ source: "<b>x</b>", reason: "constructor" }), 5)).toEqual({ source: "user", reason: "other", at: 5 });
    expect(interruptOf({ hook_event_name: "Stop" }, 5)).toBeNull();
    expect(interruptOf(null, 5)).toBeNull();
  });
});

describe("the card after an interrupt", () => {
  it("is a session that stopped working: done, with the facts of the interrupt", () => {
    const s = working();
    expect(root(s).state).toBe("active");
    send(s, esc());
    expect(root(s).state).toBe("done");
    expect(root(s).interrupted).toMatchObject({ source: "user", reason: "stop" });
    expect(root(s).stopFailure ?? null).toBeNull();
    // The call the interrupt cut off is not left pulsing.
    expect(root(s).tools.every(c => c.endedAt != null)).toBe(true);
  });

  it("says Interrupted, in the card's own state word, and in no new column", () => {
    const s = working();
    expect(cardState(root(s)).word).toBe("Working");
    send(s, esc());
    expect(cardState(root(s))).toMatchObject({ tone: "done", word: "Interrupted", interrupted: true });
    expect(faceStatus(root(s))).toMatchObject({ word: "Interrupted" });
    const html = card(root(s));
    expect(html).toContain("Interrupted");
    expect(html).toContain("data-interrupted");
  });

  it("sorts with the finished turns of the list, not with the working ones", () => {
    const s = working();
    expect(rank(row(s))).toBe(2);
    send(s, esc());
    const r = row(s);
    expect(r.interrupted).toBe(true);
    // Done · new: the group a finished turn you have not looked at sits in.
    expect(rank(r)).toBe(1);
    expect(railInterrupted(r, 1)).toBe("Interrupted");
    expect(railInterrupted(r, 3)).toBe("Interrupted");
    expect(railInterrupted(r, 2)).toBeNull();
  });

  it("wears done's mark, not the partial one the call it aborted would give", () => {
    const s = working();
    send(s, esc());
    expect(root(s).toolErrorCount).toBeGreaterThan(0);
    expect(sessionMark(root(s))).toBe("done");
    expect(railGlyph(row(s), 1)).toBe("done");
    expect(railFailed(row(s), 1)).toBeNull();
    expect(faceStatus(root(s)).mark).toBe("done");
  });

  it("a source other than the person who pressed Esc is an interrupt too", () => {
    for (const source of ["session", "system"]) {
      const s = working();
      send(s, esc({ source, reason: "other" }));
      expect(cardState(root(s)).word, source).toBe("Interrupted");
    }
  });

  it("is cleared by the next prompt", () => {
    const s = working();
    send(s, esc());
    send(s, { hook_event_name: "UserPromptSubmit", prompt: "try again" });
    expect(root(s).interrupted ?? null).toBeNull();
    expect(root(s).state).toBe("active");
    expect(cardState(root(s)).word).toBe("Working");
    expect(row(s).interrupted).toBeUndefined();
  });

  it("is cleared by the session's own activity, and by a new start", () => {
    for (const next of [
      { hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {}, tool_use_id: "t2" },
      { hook_event_name: "PostToolUse", tool_name: "Read", tool_input: {}, tool_use_id: "t2", tool_response: {} },
      { hook_event_name: "SessionStart", source: "resume" },
    ] as Partial<HookPayload>[]) {
      const s = working();
      send(s, esc());
      send(s, next);
      expect(root(s).interrupted ?? null, String(next.hook_event_name)).toBeNull();
    }
  });

  it("is cleared by a turn that then ends some other way", () => {
    const s = working();
    send(s, esc());
    send(s, { hook_event_name: "UserPromptSubmit", prompt: "again" });
    send(s, { hook_event_name: "Stop" }, (t += 10_000));
    expect(root(s).interrupted ?? null).toBeNull();
    expect(cardState(root(s)).word).toBe("Done");
  });

  it("is not cleared by the abort of the call the interrupt itself cut, nor by the idle prompt", () => {
    const s = working();
    send(s, esc());
    send(s, { hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: {}, tool_use_id: "t1", is_interrupt: true } as Partial<HookPayload>);
    send(s, { hook_event_name: "Notification", notification_type: "idle_prompt", message: "Claude is waiting for your input" });
    expect(root(s).interrupted).toMatchObject({ reason: "stop" });
    expect(cardState(root(s)).word).toBe("Interrupted");
  });

  it("is not cleared by a copy of an older event arriving late", () => {
    const s = working();
    const prompt = root(s).prompts.at(-1)!.at;
    send(s, esc());
    send(s, { hook_event_name: "UserPromptSubmit", prompt: "fix the build" }, prompt);
    expect(root(s).interrupted).not.toBeNull();
  });
});

describe("no notice and no sound for it", () => {
  it("is not a finished turn: the notifier says nothing, before or after the idle prompt", () => {
    const s = working();
    send(s, { hook_event_name: "Stop" });
    expect(finishedTurns(s.agents.values())).toHaveLength(1);

    const cut = working();
    send(cut, esc());
    expect(finishedTurns(cut.agents.values())).toHaveLength(0);
    send(cut, { hook_event_name: "Notification", notification_type: "idle_prompt", message: "waiting" });
    expect(finishedTurns(cut.agents.values())).toHaveLength(0);
    // And the turn after it, ending properly, is said again.
    send(cut, { hook_event_name: "UserPromptSubmit", prompt: "again" });
    send(cut, { hook_event_name: "Stop" }, (t += 10_000));
    expect(finishedTurns(cut.agents.values())).toHaveLength(1);
  });

  it("plays no tone in an open deck, and raises no desktop notice from a closed one", () => {
    const env = { payload: esc({ session_id: SID }) as never };
    expect(chimeFor(env, false)).toBeNull();
    const raw = { hook_event_name: "Interrupt", session_id: SID, source: "user", reason: "stop" };
    expect(isChimeEvent(raw)).toBe(false);
    expect(shouldNotify(raw, { clients: 0, replay: false, lastAt: null, now: T0 })).toBe(false);
    // The tone a finished turn does play, so the two checks above can fail.
    expect(chimeFor({ payload: { hook_event_name: "Stop", session_id: SID } as never }, false)).not.toBeNull();
  });
});

describe("the server's own reading", () => {
  const ev = (n: number, payload: Partial<HookPayload>): HookEnvelope => ({
    seq: n, receivedAt: T0 + n * 1000, source: "hook", payload: { session_id: "s", provider: "claude", ...payload },
  } as HookEnvelope);
  const rowOf = (events: HookEnvelope[]) => summarizeSessions(events, { now: T0 + 60_000 })[0];
  const turn = [ev(1, { hook_event_name: "UserPromptSubmit", prompt: "go" }), ev(2, { hook_event_name: "PreToolUse", tool_use_id: "t1", tool_name: "Bash" })];

  it("ends the turn and says it was interrupted, until the session does something", () => {
    expect(rowOf(turn)).toMatchObject({ state: "working" });
    const cut = rowOf([...turn, ev(3, esc())]);
    expect(cut).toMatchObject({ state: "idle", turnEndedAt: T0 + 3000, interrupted: true });
    expect(rowOf([...turn, ev(3, esc()), ev(4, { hook_event_name: "UserPromptSubmit", prompt: "again" })]).interrupted).toBeUndefined();
    expect(rowOf([...turn, ev(3, esc()), ev(4, { hook_event_name: "PreToolUse", tool_use_id: "t2", tool_name: "Read" })]).interrupted).toBeUndefined();
    expect(rowOf([...turn, ev(3, esc()), ev(4, { hook_event_name: "UserPromptSubmit", prompt: "x" }), ev(5, { hook_event_name: "Stop" })]).interrupted).toBeUndefined();
  });

  it("is not a busy turn for the away-update, and not a running one for the counts", () => {
    const activity = createActivity();
    activity.note({ hook_event_name: "UserPromptSubmit", session_id: "s" }, 1000);
    expect(activity.busy(1500)).toBe(true);
    activity.note(esc({ session_id: "s" }), 2000);
    expect(activity.busy(2500)).toBe(false);

    const counts = createSessionCounts();
    counts.markReady();
    counts.note({ hook_event_name: "UserPromptSubmit", session_id: "s", provider: "claude" }, 1000);
    expect(counts.reading(1500)).toMatchObject({ running: 1 });
    counts.note(esc({ session_id: "s", provider: "claude" }), 2000);
    expect(counts.reading(2500)).toMatchObject({ running: 0 });
  });

  it("is said in `ccdeck tui`'s row, where Done · 1 failed would be", () => {
    const NOW = 1_800_000_000_000;
    const api = (over: Record<string, unknown>) => ({
      id: "s-cut", provider: "claude", cwd: "/work/api", project: "api", name: null, task: "do the thing", model: null, state: "idle",
      since: NOW - 300_000, startedAt: NOW - 3_600_000, lastEventAt: NOW - 300_000, waiting: null, turnEndedAt: NOW - 300_000, ...over,
    });
    const text = (over: Record<string, unknown>) => {
      const st = { ...view.initialState(), deck: { port: 4317, version: "4.24.0" }, source: "deck", readAt: NOW - 2000, platform: "linux", sessions: [api(over)], shells: [], deckSessions: { ok: true, platform: "linux", tmux: { path: "/usr/bin/tmux", socket: "/tmp/x" }, sessions: [] } };
      const look = { tone: palette("none"), g: glyphs(true), unicode: true, now: NOW };
      return sess.sessionsLines(st, 60, look).lines.map((l: string) => stripAnsi(l)).join("\n");
    };
    expect(text({ interrupted: true })).toContain("Interrupted");
    expect(text({})).not.toContain("Interrupted");
  });
});
