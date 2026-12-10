// The decisions of `ccdeck tui`'s one open flow, the GUI's (tui-open.mjs).
import { describe, expect, it } from "vitest";

// @ts-expect-error — plain .mjs module, no types
const open = await import("../../server/tui-open.mjs");
// @ts-expect-error — plain .mjs module, no types
const { glyphs } = await import("../../server/term.mjs");

const g = glyphs(true);
const ans = (body: unknown, status = 200) => ({ ok: status < 400, status, body });
const ID = "8f3a1c2d-0000-4000-8000-000000000000";

describe("openPlan", () => {
  it("names the switch when the deck's terminal routes are off (their 404 is a missing path's)", () => {
    const plan = open.openPlan(ans({ error: "not found" }, 404), { g });
    expect(plan.say).toMatch(/Command Panel/);
    expect(plan.say).toMatch(/Settings, under Experimental/);
    expect(plan.say).not.toMatch(/not found/);
  });
  it("finds a session live in a deck pane", () => {
    expect(open.openPlan(ans({ ok: true, ticket: "t", target: { kind: "A" } }), { g })).toEqual({ find: "agent" });
  });
  it("finds the attach wrapper of a Claude background session (D)", () => {
    expect(open.openPlan(ans({ ok: true, ticket: "t", target: { kind: "D" } }), { g })).toEqual({ find: "attach" });
  });
  it("adopts what ended, whether the route said ok (a frozen frame) or not", () => {
    const gone = { kind: "gone", adoptable: true };
    expect(open.openPlan(ans({ ok: false, target: gone }), { g })).toEqual({ adopt: true });
    expect(open.openPlan(ans({ ok: true, ticket: "t", target: gone }), { g })).toEqual({ adopt: true });
  });
  it("says the GUI's label when an ended session cannot be reopened", () => {
    const label = "This session has ended, and its project folder is no longer there to reopen it in.";
    expect(open.openPlan(ans({ ok: false, target: { kind: "gone", adoptable: false, label } }), { g })).toEqual({ say: label });
  });
  it("never adopts one running in another terminal (C), or in the person's own tmux (B)", () => {
    expect(open.openPlan(ans({ ok: false, target: { kind: "C", adoptable: false, label: "x" } }), { g }).say).toMatch(/own terminal/);
    expect(open.openPlan(ans({ ok: true, target: { kind: "B" } }), { g }).say).toMatch(/own tmux/);
  });
  it("says the label of unsupported or uncertain, and the route's own error otherwise", () => {
    expect(open.openPlan(ans({ ok: false, target: { kind: "unsupported", label: "No tmux." } }), { g })).toEqual({ say: "No tmux." });
    expect(open.openPlan(ans({ ok: false, error: "Claude Code is not installed on this machine." }, 500), { g }))
      .toEqual({ say: "Claude Code is not installed on this machine." });
  });
});

describe("adoptRefusal", () => {
  it("is empty when it went through", () => {
    expect(open.adoptRefusal(ans({ ok: true }))).toBe("");
  });
  it("names the folder problems and the 409 sentences", () => {
    expect(open.adoptRefusal(ans({ ok: false, code: "folder-missing" }, 409))).toBe("Project folder unavailable");
    expect(open.adoptRefusal(ans({ ok: false, error: "The saved session or its provider profile is unavailable. Open Session history again to refresh it." }, 409)))
      .toMatch(/provider profile is unavailable/);
  });
});

describe("findOpened", () => {
  const body = { sessions: [
    { name: "ccdeck-claude-aaaaaaaa", agent: "claude", sessionId: ID.toUpperCase(), dead: false },
    { name: "ccdeck-claude-bbbbbbbb", agent: "claude", sessionId: ID, dead: true },
    { name: "ccdeck-codex-cccccccc", agent: "codex", sessionId: ID, dead: false },
    { name: "ccdeck-att-8f3a1c2d", agent: "", kind: "attach", sessionId: "", dead: false },
  ] };
  it("matches the live session of the provider by id, case apart", () => {
    expect(open.findOpened(body, { sessionId: ID, provider: "claude" }, "agent")).toBe("ccdeck-claude-aaaaaaaa");
    expect(open.findOpened(body, { sessionId: ID, provider: "codex" }, "agent")).toBe("ccdeck-codex-cccccccc");
  });
  it("matches an attach wrapper by the name the deck derives", () => {
    expect(open.attNameOf(ID)).toBe("ccdeck-att-8f3a1c2d");
    expect(open.findOpened(body, { sessionId: ID, provider: "claude" }, "attach")).toBe("ccdeck-att-8f3a1c2d");
  });
  it("is null before it shows, and never a dead pane", () => {
    expect(open.findOpened({ sessions: [body.sessions[1]] }, { sessionId: ID, provider: "claude" }, "agent")).toBeNull();
    expect(open.findOpened(null, { sessionId: ID, provider: "claude" }, "attach")).toBeNull();
  });
});

describe("tmuxLine", () => {
  it("says no tmux only when the deck found none", () => {
    expect(open.tmuxLine({ reason: "missing" }, g)).toBe("tmux is not available here.");
    expect(open.tmuxLine({ reason: "no-server" }, g)).not.toMatch(/not available/);
    expect(open.tmuxLine({ reason: "tmux-failed" }, g)).not.toMatch(/not available/);
    expect(open.tmuxLine(null, g)).not.toMatch(/not available/);
  });
});

describe("tmux missing, said once", () => {
  it("openPlan says it for an unsupported target whose reason is missing, and not for too-old", () => {
    expect(open.openPlan(ans({ ok: false, target: { kind: "unsupported", reason: "missing", label: "The terminal runs on tmux, which is not installed on this machine." } }), { g })).toEqual({ say: "tmux is not available here." });
    expect(open.openPlan(ans({ ok: false, target: { kind: "unsupported", reason: "too-old", label: "needs 3.2" } }), { g })).toEqual({ say: "needs 3.2" });
  });
  it("adoptRefusal says it when the adopt error says tmux is not installed", () => {
    expect(open.adoptRefusal(ans({ ok: false, error: "tmux is not installed on this machine." }, 409))).toBe("tmux is not available here.");
    expect(open.adoptRefusal(ans({ ok: false, error: "Something else broke." }, 409))).toBe("Something else broke.");
  });
});
