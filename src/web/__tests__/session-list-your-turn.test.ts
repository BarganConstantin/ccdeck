// The session list's "waiting" word and the number beside it are one set.
//
// The list once counted the sessions blocked on a decision in its header — a
// permission prompt or a question, the set isAlarming names, which is also what
// the topbar pill and the tab title count — and a row printed "waiting 50m" for
// any waiting block, the idle one included: a turn that simply ended, which the
// same session's card and peek call "Your turn". So the word and the number
// disagreed.
//
// V4's Attention rail says it with groups instead: Needs you holds exactly the
// alarming blocks and its header counts them; a row there is read as "waiting"
// and its clock is the wait. A turn that ended is a row of Done · unseen or
// Idle, read as "your turn, ended" with the time it ended. Rendered, not read:
// the sessions are built by the reducer and the list is drawn by
// react-dom/server.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import SessionList from "../components/SessionList";
import { applyEvent, initialState, type GraphState } from "../reducer";
import type { HookEnvelope, HookPayload } from "../types";

const T0 = 1_700_000_000_000;
let seq = 0;
const send = (state: GraphState, sid: string, payload: HookPayload) =>
  applyEvent(state, { seq: ++seq, receivedAt: T0 + seq * 1_000, source: "hook", payload: { session_id: sid, ...payload } } as HookEnvelope);

function board(): GraphState {
  let s = initialState();
  s = send(s, "blocked", { hook_event_name: "SessionStart", cwd: "/home/dev/blocked" });
  s = send(s, "blocked", { hook_event_name: "UserPromptSubmit", prompt: "build" });
  s = send(s, "blocked", { hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "b1", tool_input: { command: "rm -rf build" } });
  s = send(s, "blocked", { hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" } as HookPayload);
  s = send(s, "ended", { hook_event_name: "SessionStart", cwd: "/home/dev/ended" });
  s = send(s, "ended", { hook_event_name: "UserPromptSubmit", prompt: "fix it" });
  s = send(s, "ended", { hook_event_name: "Stop" } as HookPayload);
  s = send(s, "ended", { hook_event_name: "Notification", notification_type: "idle_prompt", message: "Claude is waiting for your input" } as HookPayload);
  return s;
}

/** Each row's clock by the session's label: the word a screen reader hears
 *  first, and the figure. */
function clocks(html: string): Record<string, { spoken: string; text: string }> {
  const out: Record<string, { spoken: string; text: string }> = {};
  for (const row of html.split('<li class="sl-row-item"').slice(1)) {
    const label = /class="sl-label">([^<]*)</.exec(row)?.[1] ?? "?";
    const m = /<span class="sl-time (?:warn|quiet)"><span class="vis-hidden">([^<]*)<\/span>([^<]*)<\/span>/.exec(row);
    if (m) out[label] = { spoken: m[1], text: m[2] };
  }
  return out;
}

describe("the session list's waiting word", () => {
  const s = board();
  const now = T0 + 60 * 60_000;
  const html = renderToStaticMarkup(createElement(SessionList, {
    state: s, now, selectedIds: new Set<string>(), onSelect: () => {}, onClose: () => {},
  }));

  it("means the set the Needs you group counts", () => {
    expect(html).toMatch(/<span class="sl-group-label">Needs you<\/span><span class="sl-group-count">1<\/span>/);
    const rows = clocks(html);
    expect(rows.blocked.spoken).toBe("waiting ");
    // CHANGED ON PURPOSE: the wait reads to the second under an hour, as V4
    // draws it ("6m 42s"); it was whole minutes before.
    // CHANGED ON PURPOSE (V4 top-10, inbox): "59m 56s" → "59m", because the
    // row says one age to the minute, as an inbox does; the pane's header
    // keeps the seconds.
    expect(rows.blocked.text).toMatch(/^\d+m$/);
    expect(Object.values(rows).filter(r => r.spoken.startsWith("waiting")).length).toBe(1);
    // The tool is no longer drawn under the name (the list is one line a row):
    // it is spoken, with what it was asked to run, and in the tooltip.
    const blocked = html.split('<li class="sl-row-item"').find(r => r.includes('class="sl-label">blocked<'))!;
    expect(blocked).not.toContain("sl-line2");
    expect(blocked).toMatch(/class="vis-hidden">[^<]*Bash · rm -rf build</);
  });

  it("calls an ended turn what the card calls it", () => {
    const ended = clocks(html).ended;
    expect(ended.spoken).toBe("your turn, ended ");
    // CHANGED ON PURPOSE (V4 top-10, inbox): "59m ago" → "59m", because every
    // row says its age the same way and "ended" is the screen reader's word.
    expect(ended.text).toMatch(/^\d+m$/);
  });
});

describe("hook execution state handling for external hooks", () => {
  it("handles session state and waiting queue correctly when a Stop event is received", () => {
    let state = initialState();
    state = send(state, "active-session", { hook_event_name: "SessionStart", cwd: "/home/dev/active" });
    state = send(state, "active-session", { hook_event_name: "UserPromptSubmit", prompt: "run hook" });
    state = send(state, "active-session", { hook_event_name: "Stop" });
    const agent = state.agents.get("active-session");
    expect(agent).toBeDefined();
    expect(agent?.status).toBe("idle");
    expect(agent?.isAlarming).toBe(false);

    const now = T0 + 60_000;
    const html = renderToStaticMarkup(createElement(SessionList, {
      state, now, selectedIds: new Set<string>(), onSelect: () => {},
      onClose: () => {},
    }));
    expect(html).not.toContain("Needs you");
    const row = clocks(html)["active-session"];
    expect(row).toBeDefined();
    expect(row.spoken).toMatch(/^your turn/);
  });
});
