// A deck pane's Claude goes on as another conversation (/resume, /branch,
// /clear), and the deck asks the local engine to move the pane's label after
// it (terminal-follow.mjs, the engine's `terminal.relabel`). The pairing is
// the page's (cleared-session.ts); the engine proves the move itself, so a
// wrong pair costs one `not-moved`. Only an engine whose hello offers it is
// asked: with an older one the deck does what it did before, and says nothing.
//
// The engine is a fixture throughout, and so is the clock.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commandPanelEngine } from "../../server/command-panel-engine.mjs";
import {
  FOLLOW_SETTLE_MS, MAX_MARKS, PAIR_MS, heldMarksForTest, maybeFollowTerminal, setTerminalFollowForTest,
} from "../../server/terminal-follow.mjs";

const A = "6d1f0c3e-2a4b-4c5d-8e9f-00000000a001";
const B = "6d1f0c3e-2a4b-4c5d-8e9f-00000000b002";
const C = "6d1f0c3e-2a4b-4c5d-8e9f-00000000c003";
const D = "6d1f0c3e-2a4b-4c5d-8e9f-00000000d004";
const P1 = "9a8b7c6d-0000-4000-8000-000000000001";
const P2 = "9a8b7c6d-0000-4000-8000-000000000002";
const CWD = "/w/ledger";

type Answer = { status: number; body: Record<string, unknown>; log?: string } | null;
let asked: Array<[string, string]> = [];
let answers: Answer[] = [];
let clock = 1_800_000_000_000;

const answer = (body: Record<string, unknown>, status = 200): Answer => ({ status, body });
const moved = answer({ ok: true, relabelled: true });
const notMoved = answer({ ok: true, relabelled: false, reason: "not-moved" });

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  answers = [];
  setTerminalFollowForTest({
    ask: async (from: string, to: string) => { asked.push([from, to]); return answers.shift() ?? moved; },
    clock: () => clock,
  });
});

afterEach(() => {
  setTerminalFollowForTest();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const hook = (p: Record<string, unknown>, after = 0) => {
  clock += after;
  maybeFollowTerminal({ provider: "claude", cwd: CWD, ...p });
};
const end = (sid: string, reason: string, prompt_id?: string) =>
  ({ hook_event_name: "SessionEnd", session_id: sid, reason, ...(prompt_id ? { prompt_id } : {}) });
const start = (sid: string, source: string, prompt_id?: string) =>
  ({ hook_event_name: "SessionStart", session_id: sid, source, ...(prompt_id ? { prompt_id } : {}) });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("a /resume or a /branch typed in a deck pane", () => {
  it("asks the engine once, a settle after the session it opened began", async () => {
    hook(end(A, "resume", P1));
    hook(start(B, "resume", P1), 30);
    await pass(FOLLOW_SETTLE_MS - 1);
    expect(asked).toEqual([]);
    await pass(1);
    expect(asked).toEqual([[A, B]]);
    await pass(FOLLOW_SETTLE_MS * 4);
    expect(asked).toHaveLength(1);
  });

  it("pairs the two hooks the other way round too", async () => {
    hook(start(B, "resume", P1));
    hook(end(A, "resume", P1), 20);
    await pass(FOLLOW_SETTLE_MS);
    expect(asked).toEqual([[A, B]]);
  });

  it("follows a /branch to the fork", async () => {
    hook(end(A, "resume", P1));
    hook(start(C, "fork", P1), 30);
    await pass(FOLLOW_SETTLE_MS);
    expect(asked).toEqual([[A, C]]);
  });

  it("asks once more after not-moved or uncertain, and never a third time", async () => {
    for (const reason of ["not-moved", "uncertain"]) {
      asked = [];
      answers = [answer({ ok: true, relabelled: false, reason }), answer({ ok: true, relabelled: false, reason })];
      hook(end(A, "resume", P1));
      hook(start(B, "resume", P1), 30);
      await pass(FOLLOW_SETTLE_MS);
      expect(asked, reason).toEqual([[A, B]]);
      await pass(FOLLOW_SETTLE_MS);
      expect(asked, reason).toEqual([[A, B], [A, B]]);
      await pass(FOLLOW_SETTLE_MS * 4);
      expect(asked, reason).toHaveLength(2);
    }
  });

  it("stops at any other answer", async () => {
    for (const body of [{ ok: true, relabelled: true }, { ok: true, relabelled: false, reason: "already" }, { ok: true, relabelled: false, reason: "not-found" }]) {
      asked = [];
      answers = [answer(body)];
      hook(end(A, "resume", P1));
      hook(start(B, "resume", P1), 30);
      await pass(FOLLOW_SETTLE_MS * 4);
      expect(asked, JSON.stringify(body)).toEqual([[A, B]]);
    }
  });
});

describe("a /clear typed in a deck pane", () => {
  it("is paired by its folder and its moment, the way the page pairs it", async () => {
    hook(end(A, "clear"));
    hook(start(B, "clear"), 40);
    await pass(FOLLOW_SETTLE_MS);
    expect(asked).toEqual([[A, B]]);
  });

  it("is not paired across folders, too far apart, or when two clears in one folder cannot be told apart", async () => {
    hook(end(A, "clear"));
    hook({ ...start(B, "clear"), cwd: "/w/other" }, 40);
    hook(end(C, "clear"), PAIR_MS * 3);
    hook(start(D, "clear"), PAIR_MS + 1);
    hook(end(A, "clear"), PAIR_MS * 3);
    hook(end(C, "clear"), 10);
    hook(start(B, "clear"), 10);
    hook(start(D, "clear"), 10);
    await pass(FOLLOW_SETTLE_MS * 4);
    expect(asked).toEqual([]);
  });
});

describe("what the engine is not asked about", () => {
  it("events that are not one move", async () => {
    hook(end(A, "resume", P1));
    hook(start(B, "resume", P2), 30);
    hook(end(C, "prompt_input_exit"), PAIR_MS * 3);
    hook(start(D, "resume"), 30);
    hook(start(A, "startup"), PAIR_MS * 3);
    hook(start(B, "compact"), 10);
    hook({ ...end(C, "resume", P1), provider: "codex" }, PAIR_MS * 3);
    hook({ ...start(D, "resume", P1), provider: "codex" }, 10);
    hook({ ...end(A, "resume", P2), agent_id: "a1" }, PAIR_MS * 3);
    hook({ ...start(B, "resume", P2), agent_id: "a1" }, 10);
    hook(end("../not-an-id", "resume", P1), PAIR_MS * 3);
    hook(start(B, "resume", P1), 10);
    await pass(FOLLOW_SETTLE_MS * 4);
    expect(asked).toEqual([]);
  });

  it("a session that goes on as itself", async () => {
    hook(end(A, "resume", P1));
    hook(start(A, "resume", P1), 30);
    await pass(FOLLOW_SETTLE_MS * 4);
    expect(asked).toEqual([]);
  });
});

describe("what goes wrong on the way", () => {
  it("is swallowed: a throw, an engine error, a 500, and an engine that was not asked", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    setTerminalFollowForTest({ ask: async () => { throw Object.assign(new Error("gone"), { code: "internal" }); }, clock: () => clock });
    hook(end(A, "resume", P1));
    hook(start(B, "resume", P1), 30);
    await pass(FOLLOW_SETTLE_MS * 2);
    for (const reply of [
      { status: 500, body: { ok: false, code: "tmux-failed", error: "x" }, log: "tmux said no" },
      { status: 503, body: { ok: false, code: "busy", error: "x" } },
      { status: 400, body: { ok: false, code: "bad-session-id", error: "x" } },
    ]) {
      setTerminalFollowForTest({ ask: async () => reply, clock: () => clock });
      hook(end(A, "resume", P1), PAIR_MS * 3);
      hook(start(B, "resume", P1), 30);
      await pass(FOLLOW_SETTLE_MS * 4);
    }
    expect(said.mock.calls.map(c => String(c[0]))).toEqual([
      expect.stringContaining("relabel failed (internal)"),
      expect.stringContaining("relabel tmux said no"),
      expect.stringContaining("relabel busy"),
      expect.stringContaining("relabel bad-session-id"),
    ]);

    said.mockClear();
    const calls: unknown[] = [];
    setTerminalFollowForTest({ ask: async (...args: unknown[]) => { calls.push(args); return null; }, clock: () => clock });
    hook(end(A, "resume", P1), PAIR_MS * 3);
    hook(start(B, "resume", P1), 30);
    await pass(FOLLOW_SETTLE_MS * 4);
    expect(calls).toHaveLength(1);
    expect(said).not.toHaveBeenCalled();
  });

  it("never throws into the pipeline, whatever it is handed", () => {
    for (const raw of [null, undefined, 7, "SessionEnd", [], { hook_event_name: "SessionEnd" }, { hook_event_name: "SessionStart", session_id: A, source: "resume", cwd: 3 }]) {
      expect(() => maybeFollowTerminal(raw)).not.toThrow();
    }
  });

  it("keeps a bounded number of unpaired ends, and none past the pairing window", () => {
    for (let i = 0; i < MAX_MARKS * 3; i++) {
      hook(end(`6d1f0c3e-2a4b-4c5d-8e9f-${String(i).padStart(12, "0")}`, "resume", `p-${i}`), 1);
    }
    expect(heldMarksForTest().ends).toBe(MAX_MARKS);
    hook(start(B, "startup"), PAIR_MS + 1);
    hook(end(A, "resume", P1));
    expect(heldMarksForTest()).toEqual({ ends: 1, starts: 0 });
  });
});

// ── the adapter: commandPanelEngine's relabel ──────────────────────────────

function fakeClient(terminal: Record<string, unknown>) {
  const requests: unknown[] = [];
  const client = {
    enabled: true, running: false,
    options: { timeoutMs: 10_000 },
    capabilities: { terminal },
    start: async () => { client.running = true; },
    request: async (...args: unknown[]) => { requests.push(args); return { status: 200, body: { ok: true, relabelled: true } }; },
    close: () => { client.running = false; return Promise.resolve(); },
  };
  return { client, requests };
}

async function panelWith(terminal: Record<string, unknown>) {
  const { client, requests } = fakeClient(terminal);
  const createClient = vi.fn(() => client);
  const panel = commandPanelEngine({
    platform: "linux", env: { CCDECK_HOME: "/x/deck" }, keys: ["K"], lstat: async () => ({}),
    importPackage: async () => ({ status: "absent" }), createClient,
  });
  return { panel, requests, createClient };
}

describe("the engine asked to move a label", () => {
  it("is asked terminal.relabel with the two conversations in the body and nothing else", async () => {
    const { panel, requests } = await panelWith({ backend: "tmux", relabel: true });
    await panel.route("status", null);
    requests.length = 0;
    await expect(panel.relabel(A, B)).resolves.toEqual({ status: 200, body: { ok: true, relabelled: true } });
    expect(requests).toEqual([["terminal.relabel", { body: { from: A, to: B } }, {}]]);
  });

  it("is not asked when its hello does not offer it, as an engine before 0.1.15 does not", async () => {
    for (const terminal of [{ backend: "tmux" }, { backend: "tmux", relabel: false }, { backend: "tmux", relabel: "true" }, { backend: "conpty", relabel: false }]) {
      const { panel, requests } = await panelWith(terminal);
      await panel.route("status", null);
      requests.length = 0;
      await expect(panel.relabel(A, B), JSON.stringify(terminal)).resolves.toBeNull();
      expect(requests, JSON.stringify(terminal)).toEqual([]);
    }
  });

  it("starts nothing for it: no engine running, no question", async () => {
    const { panel, requests, createClient } = await panelWith({ backend: "tmux", relabel: true });
    await expect(panel.relabel(A, B)).resolves.toBeNull();
    expect(createClient).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
  });
});
