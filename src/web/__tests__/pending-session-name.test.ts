// A name given in the deck to a Claude session that Claude is running. Claude
// writes its own name back over one appended from outside, so the deck holds
// the name and answers the session's next prompt with it, once, in a header
// hook.js turns into Claude Code's `sessionTitle` (claude-pending-name.mjs).
// Claude Code 2.1.336, driven by such a hook, appended both name records and
// printed the new name under its prompt, and the old one never came back.
//
// The first half is the rule, on the module. The second is the deck: the
// header on the hook's POST, the name drawn meanwhile, and the rename of a
// session nothing runs, which still writes both records itself. The fixtures
// are built in a temporary config dir; no real transcript is read.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-pending-name-"));
const prevEnv = { ...process.env };
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.CODEX_HOME = join(DIR, "codex");

// @ts-expect-error — .mjs server module, no types
const { hookToken, startServer } = await import("../../server/index.mjs");
// @ts-expect-error — .mjs server module, no types
const pending = await import("../../server/claude-pending-name.mjs");
// @ts-expect-error — .mjs server module, no types
const { HOLDERS_SETTLE_MS } = await import("../../server/session-holders.mjs");

const SID = "3f6a1c20-8b4d-4e5f-9a0b-1c2d3e4f5a61";
const OLD = "ledger import";
const NEW = "ledger import v2";
const prompt = (extra: Record<string, unknown> = {}) =>
  ({ hook_event_name: "UserPromptSubmit", session_id: SID, provider: "claude", prompt: "go", ...extra });

afterEach(() => {
  pending.setPendingNameWriterForTest(null);
  vi.useRealTimers();
});

describe("a name held for a running Claude", () => {
  it("answers the session's next prompt with it, once, and is let go when Claude says it took it", () => {
    pending.holdPendingName(SID, NEW);
    expect(pending.answerPendingName(prompt({ session_title: OLD }))).toBe(NEW);
    expect(pending.pendingName(SID)).toBe(NEW);
    expect(pending.answerPendingName(prompt({ session_title: NEW }))).toBeUndefined();
    expect(pending.pendingName(SID)).toBeUndefined();
    expect(pending.answerPendingName(prompt({ session_title: NEW }))).toBeUndefined();
  });

  it("is not asked again when the prompt after the answer shows Claude kept its old name", () => {
    pending.holdPendingName(SID, NEW);
    expect(pending.answerPendingName(prompt({ session_title: OLD }))).toBe(NEW);
    expect(pending.answerPendingName(prompt({ session_title: OLD }))).toBeUndefined();
    expect(pending.pendingName(SID)).toBeUndefined();
  });

  it("answers nothing when nothing is held", () => {
    for (const p of [prompt(), prompt({ session_title: OLD }), { ...prompt(), hook_event_name: "SessionStart", source: "resume" }]) {
      expect(pending.answerPendingName(p)).toBeUndefined();
    }
  });

  it("answers only an event Claude takes a title on, of that Claude session", () => {
    pending.holdPendingName(SID, NEW);
    for (const p of [
      { ...prompt(), hook_event_name: "PreToolUse", tool_name: "Bash" },
      { ...prompt(), hook_event_name: "Stop" },
      { ...prompt(), hook_event_name: "SessionStart", source: "compact" },
      { ...prompt(), hook_event_name: "SessionStart", source: "clear" },
      prompt({ provider: "codex" }),
      prompt({ agent_id: "a1" }),
      prompt({ session_id: "7c2e4a10-5b3d-4e6f-8a9b-0c1d2e3f4a01" }),
    ]) {
      expect(pending.answerPendingName(p), JSON.stringify(p)).toBeUndefined();
    }
    expect(pending.answerPendingName({ ...prompt(), hook_event_name: "SessionStart", source: "resume" })).toBe(NEW);
  });

  it("lets go of a name Claude already holds without asking for it", () => {
    pending.holdPendingName(SID, NEW);
    expect(pending.answerPendingName(prompt({ session_title: NEW }))).toBeUndefined();
    expect(pending.pendingName(SID)).toBeUndefined();
  });

  it("names a session that ended before its next prompt the way a stopped session is named", async () => {
    vi.useFakeTimers();
    const wrote: unknown[] = [];
    pending.setPendingNameWriterForTest(async (...args: unknown[]) => { wrote.push(args); });
    pending.holdPendingName(SID, NEW);
    pending.answerPendingName({ ...prompt(), hook_event_name: "SessionEnd", reason: "prompt_input_exit" });
    expect(wrote).toEqual([]);
    await vi.advanceTimersByTimeAsync(HOLDERS_SETTLE_MS);
    expect(wrote).toEqual([[SID, NEW]]);
    expect(pending.pendingName(SID)).toBeUndefined();
  });

  it("keeps the name for the session's next resume when it cannot be written after the end", async () => {
    vi.useFakeTimers();
    pending.setPendingNameWriterForTest(async () => { throw Object.assign(new Error("live"), { code: "provider_session_live" }); });
    pending.holdPendingName(SID, NEW);
    pending.answerPendingName({ ...prompt(), hook_event_name: "SessionEnd", reason: "other" });
    await vi.advanceTimersByTimeAsync(HOLDERS_SETTLE_MS);
    expect(pending.pendingName(SID)).toBe(NEW);
    expect(pending.answerPendingName({ ...prompt(), hook_event_name: "SessionStart", source: "resume" })).toBe(NEW);
  });

  it("lets an asked name go at the session's end, and writes nothing", async () => {
    vi.useFakeTimers();
    const wrote: unknown[] = [];
    pending.setPendingNameWriterForTest(async (...args: unknown[]) => { wrote.push(args); });
    pending.holdPendingName(SID, NEW);
    expect(pending.answerPendingName(prompt())).toBe(NEW);
    pending.answerPendingName({ ...prompt(), hook_event_name: "SessionEnd", reason: "prompt_input_exit" });
    await vi.advanceTimersByTimeAsync(HOLDERS_SETTLE_MS);
    expect(wrote).toEqual([]);
    expect(pending.pendingName(SID)).toBeUndefined();
  });
});

// ── the deck ────────────────────────────────────────────────────────────────

const PROJECTS = join(DIR, "claude", "projects", "-tmp-pending-name");
const LIVE = join(PROJECTS, `${SID}.jsonl`);
const STOPPED_SID = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const STOPPED = join(PROJECTS, `${STOPPED_SID}.jsonl`);
const rec = (type: string, key: string, value: string, sid = SID) => JSON.stringify({ type, [key]: value, sessionId: sid });

let server: Server;
let port = 0;
let token = "";

beforeAll(async () => {
  mkdirSync(PROJECTS, { recursive: true });
  writeFileSync(LIVE, [rec("ai-title", "aiTitle", "Import the ledger"), rec("custom-title", "customTitle", OLD), rec("agent-name", "agentName", OLD)].join("\n") + "\n");
  writeFileSync(STOPPED, [rec("custom-title", "customTitle", "release notes", STOPPED_SID), rec("agent-name", "agentName", "release notes", STOPPED_SID)].join("\n") + "\n");
  const started = await startServer({ port: 0, workspace: "", codex: false });
  server = started.server ?? started;
  token = hookToken();
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>(done => server.close(() => done()));
  for (const k of ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) {
    if (prevEnv[k] === undefined) delete process.env[k];
    else process.env[k] = prevEnv[k];
  }
  rmTempDir(DIR);
});

type Reply = { status: number; title: string | undefined; text: string };

function call(method: "GET" | "POST", path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? "" : JSON.stringify(body);
    const req = request(
      { host: "127.0.0.1", port, path, method, agent: false,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data), ...headers } },
      res => {
        let text = "";
        res.setEncoding("utf8").on("data", c => { text += c; });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, title: res.headers["x-ccdeck-session-title"] as string | undefined, text }));
      },
    );
    req.on("error", reject);
    req.end(data);
  });
}

const hook = (payload: Record<string, unknown>) =>
  call("POST", "/api/event", { cwd: DIR, transcript_path: LIVE, ...payload });
/** A session with no transcript, so nothing but the answer is in play. */
const BARE = "5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a";
const bare = (payload: Record<string, unknown>) =>
  call("POST", "/api/event", { cwd: DIR, ...prompt(), session_id: BARE, ...payload });

async function names(sid: string): Promise<Array<string | null | undefined>> {
  const got = await call("GET", "/api/events", undefined, { "x-ccdeck-token": token });
  const all = (JSON.parse(got.text).events ?? JSON.parse(got.text)) as { payload: { hook_event_name?: string; session_id?: string; sessionName?: string | null } }[];
  return all.map(e => e.payload)
    .filter(p => p?.hook_event_name === "SessionNamed" && p.session_id === sid && p.sessionName !== undefined)
    .map(p => p.sessionName);
}

async function until(check: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error(`never: ${what}`);
}

describe("the deck, for a session Claude runs", () => {
  it("answers the hook's POST of the next prompt with the name, once, and no other POST", async () => {
    expect((await bare({ session_title: OLD })).title, "nothing held").toBeUndefined();
    pending.holdPendingName(BARE, NEW);
    expect((await bare({ hook_event_name: "PreToolUse", tool_name: "Bash" })).title).toBeUndefined();
    const asked = await bare({ session_title: OLD });
    expect(asked.status).toBe(200);
    expect(asked.title).toBe(encodeURIComponent(NEW));
    expect((await bare({ session_title: NEW })).title).toBeUndefined();
    expect(pending.pendingName(BARE)).toBeUndefined();
  });

  it("draws the waiting name over the old one the transcript holds, through a change in it, until Claude takes it", async () => {
    pending.holdPendingName(SID, NEW);
    await hook(prompt({ hook_event_name: "Stop" }));
    await until(async () => (await names(SID)).includes(NEW), "the waiting name drawn");
    // Claude titles the conversation anew while the name still waits: the
    // name said with that title is still the waiting one.
    appendFileSync(LIVE, rec("ai-title", "aiTitle", "Import the ledger, again") + "\n");
    await new Promise(r => setTimeout(r, 2_700));
    await hook(prompt({ hook_event_name: "Stop" }));
    await until(async () => (await names(SID)).length >= 2, "the second naming");
    // The prompt that carries it, and Claude's own two records after it.
    expect((await hook(prompt({ session_title: OLD }))).title).toBe(encodeURIComponent(NEW));
    appendFileSync(LIVE, rec("custom-title", "customTitle", NEW) + "\n" + rec("agent-name", "agentName", NEW) + "\n");
    await hook(prompt({ session_title: NEW }));
    expect(pending.pendingName(SID)).toBeUndefined();
    // Read again once the throttle lets go, with one more change to say.
    appendFileSync(LIVE, rec("ai-title", "aiTitle", "Import the ledger, done") + "\n");
    await new Promise(r => setTimeout(r, 2_700));
    await hook(prompt({ hook_event_name: "Stop" }));
    await until(async () => (await names(SID)).length >= 3, "the naming after Claude took it");
    const drawn = await names(SID);
    expect(drawn.at(-1)).toBe(NEW);
    expect(drawn).not.toContain(OLD);
  }, 20_000);
});

describe("the deck, for a session nothing runs", () => {
  it("still writes both of Claude's name records itself, and holds nothing for a prompt", async () => {
    const answer = await call("POST", "/api/session-name",
      { provider: "claude", sessionId: STOPPED_SID, name: "release notes v2", syncProvider: true },
      { "x-ccdeck-token": token });
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text)).toEqual({ ok: true, name: "release notes v2" });
    const tail = readFileSync(STOPPED, "utf8").trim().split("\n").slice(-2).map(l => JSON.parse(l));
    expect(tail).toEqual([
      { type: "custom-title", customTitle: "release notes v2", sessionId: STOPPED_SID },
      { type: "agent-name", agentName: "release notes v2", sessionId: STOPPED_SID },
    ]);
    expect(pending.pendingName(STOPPED_SID)).toBeUndefined();
  });
});
