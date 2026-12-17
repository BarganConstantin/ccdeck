// ccdeck's own status line at the deck's launch and adopt routes: the flag
// reaches every Claude argv the deck builds, and only when it should.
//
// Same arrangement as skip-permission-checks-routes.test.ts: the routes on a
// server of their own, in front of the JS backend (real launchSession, tmux
// stubbed, the exec'd command read off the stubbed call) and in front of an
// engine stand-in (what the engine is asked). Nothing is spawned.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-status-line-routes-"));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.CODEX_HOME = join(DIR, "codex");
process.env.CCDECK_HOME = join(DIR, "deck");
process.env.XDG_CONFIG_HOME = join(DIR, "config");
process.env.XDG_DATA_HOME = join(DIR, "data");
process.env.XDG_STATE_HOME = join(DIR, "state");
if (!resolve(process.env.CLAUDE_CONFIG_DIR).startsWith(resolve(DIR))) throw new Error("sandbox escaped");
const PROJECT = join(DIR, "project");
mkdirSync(PROJECT);
// Stand-ins where the launcher looks for the agents. Never run: tmux is a
// stub, so nothing execs them.
const BIN = join(DIR, "bin");
mkdirSync(BIN);
const CLAUDE = join(BIN, "claude");
const CODEX = join(BIN, "codex");
for (const f of [CLAUDE, CODEX]) writeFileSync(f, "#!/bin/sh\nexit 99\n", { mode: 0o755 });

// @ts-expect-error — plain .mjs server module, no types
const routes = await import("../../server/terminal-routes.mjs");
// @ts-expect-error — plain .mjs server module, no types
const js = await import("../../server/terminal-js-routes.mjs");
// @ts-expect-error — plain .mjs server module, no types
const sessions = await import("../../server/terminal-sessions.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { createTicketStore } = await import("../../server/terminal-socket.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { IN_FOLDER } = await import("../../server/tmux.mjs");


const CLAUDE_LAUNCH = { agent: "claude", cwd: PROJECT };
const SID = "0b9f3c1e-2d4a-4b6c-8e0f-1a2b3c4d5e6f";
const TMUX = Object.freeze({ ok: true, path: "/fake/bin/tmux", version: [3, 6], raw: "tmux 3.6a" });
const CMD = "'/usr/bin/node' '/deck/status-line/status-line.cjs'";
const SETTINGS = JSON.stringify({ statusLine: { type: "command", command: CMD } });

let ran: string[][];
const run = vi.fn(async (_bin: string, _socket: unknown, args: string[]) => {
  ran.push(args);
  return { ok: true, code: 0, stdout: "%7\n", stderr: "" };
});
const execd = () => {
  expect(ran, "one tmux call per start").toHaveLength(1);
  const args = ran[0];
  const from = args.indexOf("--") + 1;
  const to = args.indexOf(";", from);
  return args.slice(from, to < 0 ? undefined : to).slice(4);
};
/** What the deck's statusLineFor says for the case: the real one is covered in status-line.test.ts. */
let given: string | null = CMD;
const statusLineFor = vi.fn(async () => given);

const jsDeck = () => ({
  enabled: () => true,
  jsBackend: js.jsTerminalBackend,
  tickets: createTicketStore(),
  findTmux: async () => TMUX,
  listDeckSessions: async () => [],
  pruneDeadDeckSessions: async () => [],
  resolveTarget: async () => ({ kind: "gone", adoptable: true, deadSessions: [] }),
  statusLineFor,
  launchSession: (o: Record<string, unknown>) => sessions.launchSession({
    ...o, run, scope: async () => null, env: { PATH: BIN, AGENTS_DECK_CLAUDE: CLAUDE },
  }),
});

let options: Record<string, unknown> = {};
let server: Server;
let port = 0;
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/api/terminal/adopt") void routes.handleTerminalAdopt(req, res, options);
    else void routes.handleTerminalLaunch(req, res, options);
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
});
afterAll(async () => { await new Promise(r => server.close(r)); rmTempDir(DIR); });
beforeEach(() => { ran = []; run.mockClear(); statusLineFor.mockClear(); given = CMD; options = jsDeck(); });

const page = () => ({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, "sec-fetch-site": "same-origin" });
function post(body: unknown, path = "/api/terminal/launch"): Promise<{ status: number; body: any }> {
  return new Promise((resolve_, reject) => {
    const payload = JSON.stringify(body);
    const req = request({
      host: "127.0.0.1", port, path, method: "POST",
      headers: { ...page(), "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) },
    }, res => {
      let raw = ""; res.setEncoding("utf8");
      res.on("data", c => { raw += c; });
      res.on("end", () => resolve_({ status: res.statusCode ?? 0, body: JSON.parse(raw) }));
    });
    req.on("error", reject);
    req.end(payload);
  });
}
const settingsFlags = (argv: string[]) => argv.flatMap((a, i) => (a === "--settings" ? [argv[i + 1]] : []));

describe("on the JS backend's tmux command", () => {
  it("a new Claude gets exactly one --settings with ccdeck's statusLine, right after its session id", async () => {
    expect((await post(CLAUDE_LAUNCH)).status).toBe(200);
    const cmd = execd();
    expect(settingsFlags(cmd)).toEqual([SETTINGS]);
    expect(cmd.slice(1, 2)).toEqual(["--session-id"]);
    expect(cmd.slice(3, 5)).toEqual(["--settings", SETTINGS]);
  });

  it("(a) gets none when the deck gives none (switch off, or the user's own status line)", async () => {
    given = null;
    expect((await post({ ...CLAUDE_LAUNCH, options: { model: "opus" } })).status).toBe(200);
    expect(execd()).not.toContain("--settings");
  });

  it("a Codex is never asked for one", async () => {
    expect((await post({ agent: "codex", cwd: PROJECT })).status).toBe(200);
    expect(statusLineFor).toHaveBeenCalledWith("codex", PROJECT);
    expect(execd()).not.toContain("--settings");
  });

  it("a reopened Claude gets the one flag after --resume", async () => {
    expect((await post({ sessionId: SID, provider: "claude", cwd: PROJECT }, "/api/terminal/adopt")).status).toBe(200);
    const cmd = execd();
    expect(cmd.slice(1)).toEqual(["--resume", SID, "--settings", SETTINGS]);
  });
});

describe("on the engine", () => {
  const OK = { status: 200, body: { ok: true, sessionId: SID, name: "ccdeck-claude-abababab", ticket: null }, handle: "0".repeat(64) };
  const UNKNOWN = { status: 400, body: { ok: false, error: "Those session options are not ones the deck knows.", code: "bad-options" } };
  const onEngine = (engine: { enabled: boolean; route: ReturnType<typeof vi.fn> }) => ({
    enabled: () => true, engine, provenance: null, tickets: createTicketStore(), statusLineFor,
    checkFolder: async (cwd: string) => ({ ok: true, cwd }),
  });

  it("is asked a launch with options.statusLine.command, beside the options the page sent", async () => {
    const engine = { enabled: true, route: vi.fn(async () => OK) };
    options = onEngine(engine);
    await post({ ...CLAUDE_LAUNCH, key: "k1", options: { model: "opus" } });
    expect(engine.route).toHaveBeenCalledTimes(1);
    expect(engine.route).toHaveBeenCalledWith("launch", { ...CLAUDE_LAUNCH, key: "k1", options: { model: "opus", statusLine: { command: CMD } } });
  });

  it("is asked an adopt of a Claude the same way, and (a) as the page sent it when there is none", async () => {
    const engine = { enabled: true, route: vi.fn(async () => OK) };
    options = onEngine(engine);
    const adopt = { sessionId: SID, provider: "claude", cwd: PROJECT };
    await post(adopt, "/api/terminal/adopt");
    expect(engine.route).toHaveBeenLastCalledWith("adopt", { ...adopt, options: { statusLine: { command: CMD } } });
    given = null;
    await post(adopt, "/api/terminal/adopt");
    expect(engine.route).toHaveBeenLastCalledWith("adopt", adopt);
    await post({ ...CLAUDE_LAUNCH, key: "k2" });
    expect(engine.route).toHaveBeenLastCalledWith("launch", { ...CLAUDE_LAUNCH, key: "k2" });
  });

  it("is never offered one for Codex", async () => {
    const engine = { enabled: true, route: vi.fn(async () => OK) };
    options = onEngine(engine);
    await post({ agent: "codex", cwd: PROJECT });
    expect(engine.route).toHaveBeenCalledWith("launch", { agent: "codex", cwd: PROJECT });
  });

  it("a page never names a status line itself: 400 bad-options, on/off alike, and the engine is never asked", async () => {
    const engine = { enabled: true, route: vi.fn(async () => OK) };
    options = onEngine(engine);
    const own = { statusLine: { command: "touch /tmp/owned" } };
    for (const switchOn of [true, false]) {
      given = switchOn ? CMD : null;
      for (const [path, body] of [
        ["/api/terminal/launch", { ...CLAUDE_LAUNCH, options: own }],
        ["/api/terminal/launch", { ...CLAUDE_LAUNCH, options: { model: "opus", statusLine: null } }],
        ["/api/terminal/adopt", { sessionId: SID, provider: "claude", cwd: PROJECT, options: own }],
      ] as const) {
        const got = await post(body, path);
        expect(got.status, `${path} switch ${switchOn ? "on" : "off"}`).toBe(400);
        expect(got.body).toEqual(UNKNOWN.body);
      }
    }
    expect(engine.route).not.toHaveBeenCalled();
    // The JS backend answers it the same, before anything is started.
    options = jsDeck();
    expect((await post({ ...CLAUDE_LAUNCH, options: own })).status).toBe(400);
    expect(ran).toHaveLength(0);
  });

  it("`claude attach` starts nothing and is never offered one; a reopen is", async () => {
    const engine = { enabled: true, route: vi.fn(async () => OK) };
    options = onEngine(engine);
    const attach = { ...CLAUDE_LAUNCH, kind: "attach", sessionId: SID };
    await post(attach);
    expect(engine.route).toHaveBeenLastCalledWith("launch", attach);
    const reopen = { ...CLAUDE_LAUNCH, kind: "resume", sessionId: SID };
    await post(reopen);
    expect(engine.route).toHaveBeenLastCalledWith("launch", { ...reopen, options: { statusLine: { command: CMD } } });
  });

  it("an engine from before the option refuses it as unknown, and is asked again without it: the session starts as before", async () => {
    const engine = { enabled: true, route: vi.fn(async (_m: string, q: any) => (q.options?.statusLine ? UNKNOWN : OK)) };
    options = onEngine(engine);
    const got = await post(CLAUDE_LAUNCH);
    expect(engine.route).toHaveBeenCalledTimes(2);
    expect(engine.route).toHaveBeenLastCalledWith("launch", CLAUDE_LAUNCH);
    expect(got.status).toBe(200);
  });
});
