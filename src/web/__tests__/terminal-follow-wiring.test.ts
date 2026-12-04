// The deck's own hook route reaches terminal-follow.mjs: a /resume's two
// hooks, posted as hook.js posts them, end in one question to the engine
// about the two conversations. The engine is a fixture; the deck is real, in
// a temporary config dir.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-terminal-follow-"));
const prevEnv = { ...process.env };
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.CODEX_HOME = join(DIR, "codex");

// @ts-expect-error — .mjs server module, no types
const { startServer } = await import("../../server/index.mjs");
// @ts-expect-error — .mjs server module, no types
const follow = await import("../../server/terminal-follow.mjs");

const A = "6d1f0c3e-2a4b-4c5d-8e9f-00000000a001";
const B = "6d1f0c3e-2a4b-4c5d-8e9f-00000000b002";
const P1 = "9a8b7c6d-0000-4000-8000-000000000001";

let server: Server;
let port = 0;
const asked: Array<[string, string]> = [];

beforeAll(async () => {
  follow.setTerminalFollowForTest({ ask: async (from: string, to: string) => { asked.push([from, to]); return { status: 200, body: { ok: true, relabelled: true } }; } });
  const started = await startServer({ port: 0, workspace: "", codex: false });
  server = started.server ?? started;
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  follow.setTerminalFollowForTest();
  await new Promise<void>(done => server.close(() => done()));
  for (const k of ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) {
    if (prevEnv[k] === undefined) delete process.env[k];
    else process.env[k] = prevEnv[k];
  }
  rmTempDir(DIR);
});

function post(body: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = request(
      { host: "127.0.0.1", port, path: "/api/event", method: "POST", agent: false,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data) } },
      res => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); },
    );
    req.on("error", reject);
    req.end(data);
  });
}

describe("a /resume's hooks reaching the deck", () => {
  it("ask the engine once to move the pane from the conversation it left to the one it opened", async () => {
    expect(await post({ hook_event_name: "SessionEnd", session_id: A, reason: "resume", prompt_id: P1, provider: "claude", cwd: DIR })).toBe(200);
    expect(await post({ hook_event_name: "SessionStart", session_id: B, source: "resume", prompt_id: P1, provider: "claude", cwd: DIR })).toBe(200);
    expect(asked).toEqual([]);
    for (let i = 0; i < 120 && asked.length === 0; i++) await new Promise(r => setTimeout(r, 25));
    expect(asked).toEqual([[A, B]]);
  }, 10_000);
});
