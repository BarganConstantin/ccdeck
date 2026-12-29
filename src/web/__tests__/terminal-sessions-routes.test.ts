// CCD-42: a full session host lists its sessions, and the deck ends one.
//
// GET /api/terminal/sessions lists the Claude and Codex sessions the deck
// started that run in this computer's session host, for the stage's full
// screen. It is held to this computer's own page as the plain-terminal list is
// (loopback + isAuthorizedDataRead), answers an empty list wherever there is no
// such host or the engine cannot say, and passes the engine's documented
// fields on, nothing more.
//
// POST /api/terminal/end also takes those sessions' names, but only where the
// engine's backend is the Windows session host AND the request is this
// computer's own page or a local client holding the deck's token. Everywhere
// else those names are the 400 `bad-name` they always were; shell names behave
// as they did.
//
// Same arrangement as plain-terminal-routes.test.ts: the routes in front of an
// engine stand-in that records what it is asked.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-terminal-sessions-"));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.CODEX_HOME = join(DIR, "codex");
process.env.CCDECK_HOME = join(DIR, "deck");
process.env.XDG_CONFIG_HOME = join(DIR, "config");
process.env.XDG_DATA_HOME = join(DIR, "data");
process.env.XDG_STATE_HOME = join(DIR, "state");
if (!resolve(process.env.CLAUDE_CONFIG_DIR).startsWith(resolve(DIR))) throw new Error("sandbox escaped");

// @ts-expect-error — plain .mjs server module, no types
const routes = await import("../../server/terminal-routes.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { createTicketStore } = await import("../../server/terminal-socket.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { HOOK_TOKEN } = await import("../../server/request-gates.mjs");

const HOST = "127.0.0.1:4999";
const page = () => ({ host: HOST, origin: `http://${HOST}`, "sec-fetch-site": "same-origin" });
const CLAUDE_NAME = "ccdeck-claude-0a1b2c3d";
const CODEX_NAME = "ccdeck-codex-1b2c3d4e";
const ATT_NAME = "ccdeck-att-2c3d4e5f";
const SHELL_NAME = "ccdeck-shell-0a1b2c3d";
const EMPTY = { ok: true, sessions: [], others: 0 };

afterAll(() => { rmTempDir(DIR); });

let backend: string | null = "conpty";
const engine = {
  enabled: true,
  route: vi.fn(async (_method: string, _body: unknown): Promise<any> => ({ status: 200, body: { ok: true } })),
  backend: vi.fn(async () => backend),
};
let enabled = true;
const deps = () => ({ enabled: () => enabled, engine, provenance: null, tickets: createTicketStore() });
beforeEach(() => {
  backend = "conpty";
  enabled = true;
  engine.enabled = true;
  engine.route.mockReset();
  engine.route.mockImplementation(async () => ({ status: 200, body: { ok: true } }));
  engine.backend.mockClear();
});

type Handler = "handleTerminalEnd" | "handleTerminalSessions";
async function send(handler: Handler, remoteAddress: string, body: unknown, headers: Record<string, string> = page()) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers, socket: { remoteAddress }, method: handler === "handleTerminalEnd" ? "POST" : "GET", url: "/x" });
  let status = 0;
  let raw = "";
  const res = {
    headersSent: false,
    writeHead(s: number) { status = s; this.headersSent = true; },
    end(b?: string) { raw = b ?? ""; },
    setHeader() {},
  };
  await routes[handler](req, res, deps());
  return { status, body: raw ? JSON.parse(raw) : null };
}
const list = (from = "127.0.0.1", headers?: Record<string, string>) => send("handleTerminalSessions", from, null, headers);
const end = (body: unknown, from = "127.0.0.1", headers?: Record<string, string>) => send("handleTerminalEnd", from, body, headers);

const HOSTED = {
  ok: true,
  sessions: [
    { name: CLAUDE_NAME, agent: "claude", sessionId: "6f1c2d3e-0000-4000-8000-000000000001", cwd: "C:\\work\\api", created: 1_760_000_000_000, pid: 4242 },
    { name: CODEX_NAME, agent: "codex", sessionId: "", cwd: "C:\\work\\web", created: 1_759_000_000_000 },
  ],
  others: 3,
  secret: "never passed on",
};

describe("GET /api/terminal/sessions", () => {
  it("asks the engine on the session host and passes on the documented fields only", async () => {
    engine.route.mockImplementation(async () => ({ status: 200, body: HOSTED }));
    const got = await list();
    expect(got.status).toBe(200);
    expect(engine.route).toHaveBeenCalledWith("sessions", null);
    expect(got.body).toEqual({
      ok: true,
      sessions: [
        { name: CLAUDE_NAME, agent: "claude", sessionId: "6f1c2d3e-0000-4000-8000-000000000001", cwd: "C:\\work\\api", created: 1_760_000_000_000 },
        { name: CODEX_NAME, agent: "codex", sessionId: "", cwd: "C:\\work\\web", created: 1_759_000_000_000 },
      ],
      others: 3,
    });
  });

  it("is this computer's own page's to read, and a local client's holding the token: the shells' gate, same refusal", async () => {
    engine.route.mockImplementation(async () => ({ status: 200, body: HOSTED }));
    for (const from of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) expect((await list(from)).status, from).toBe(200);
    expect((await list("127.0.0.1", { host: HOST, "x-ccdeck-token": HOOK_TOKEN })).status, "a client holding the token").toBe(200);
    engine.route.mockClear();
    for (const from of ["192.168.1.20", "::ffff:192.168.1.20", "fe80::1", "100.101.102.103"]) {
      const got = await list(from);
      expect([got.status, got.body], from).toEqual([403, { ok: false, error: routes.SHELL_LOCAL_ONLY, code: "shell-local-only" }]);
    }
    for (const headers of [{ host: HOST }, { host: HOST, origin: "http://evil.example", "sec-fetch-site": "cross-site" }, { host: HOST, "x-ccdeck-token": "0".repeat(64) }]) {
      const got = await list("127.0.0.1", headers);
      expect([got.status, got.body?.code], JSON.stringify(headers)).toEqual([403, "shell-local-only"]);
    }
    expect(engine.route, "nothing is asked for a refused reader").not.toHaveBeenCalled();
  });

  it("answers an empty list, and asks nothing of the engine, where the backend is not the Windows session host", async () => {
    for (const b of ["tmux", "unavailable", null]) {
      backend = b;
      const got = await list();
      expect([got.status, got.body], String(b)).toEqual([200, EMPTY]);
    }
    expect(engine.route).not.toHaveBeenCalled();
  });

  it("answers an empty list, never a failure, for an engine that is missing, switched off, old or says `unavailable`", async () => {
    engine.enabled = false;
    expect((await list()).body, "no engine").toEqual(EMPTY);
    engine.enabled = true;
    engine.route.mockImplementation(async () => ({ status: 409, body: { ok: false, error: "no", code: "no-terminal" } }));
    expect((await list()).body, "the engine's refusal").toEqual(EMPTY);
    engine.route.mockImplementation(async () => { throw Object.assign(new Error("unknown method"), { code: "method_not_found" }); });
    expect((await list()).body, "an engine older than the question").toEqual(EMPTY);
    engine.route.mockImplementation(async () => ({ status: 200, body: { ok: true, sessions: "no" } }));
    expect((await list()).body, "an answer that is not a list").toEqual(EMPTY);
  });

  it("leaves out a row the deck could not end, and takes `others` only as a whole number", async () => {
    engine.route.mockImplementation(async () => ({
      status: 200,
      body: { ok: true, others: -2, sessions: [{ name: "ccdeck-shell-0a1b2c3d", agent: "claude", sessionId: "", cwd: "C:\\x", created: 1 }, { name: CLAUDE_NAME, agent: "claude", cwd: "C:\\y" }] },
    }));
    const got = await list();
    expect(got.body.others).toBe(0);
    expect(got.body.sessions.map((s: { name: string }) => s.name)).toEqual([CLAUDE_NAME]);
  });

  it("is not there with the panel switched off", async () => {
    enabled = false;
    expect((await list()).status).toBe(404);
    expect(engine.route).not.toHaveBeenCalled();
  });
});

describe("POST /api/terminal/end for the sessions the deck started", () => {
  it("passes an agent session's name to the engine on the session host, from this computer's own page", async () => {
    for (const name of [CLAUDE_NAME, CODEX_NAME, ATT_NAME]) {
      engine.route.mockClear();
      engine.route.mockImplementation(async () => ({ status: 200, body: { ok: true, ended: true } }));
      const got = await end({ name });
      expect([got.status, got.body], name).toEqual([200, { ok: true, ended: true }]);
      expect(engine.route).toHaveBeenCalledWith("end", { name });
    }
    const withToken = await end({ name: CLAUDE_NAME }, "127.0.0.1", { host: HOST, "x-ccdeck-token": HOOK_TOKEN });
    expect(withToken.status, "a local client holding the token").toBe(200);
  });

  it("is the 400 bad-name it was, and asks nothing, where the backend is not the Windows session host", async () => {
    for (const b of ["tmux", "unavailable", null]) {
      backend = b;
      const got = await end({ name: CLAUDE_NAME });
      expect([got.status, got.body?.code], String(b)).toEqual([400, "bad-name"]);
    }
    expect(engine.route).not.toHaveBeenCalled();
  });

  it("is the 400 bad-name it was from any other machine, and from a request the deck's page did not send", async () => {
    for (const from of ["192.168.1.20", "::ffff:192.168.1.20", "fe80::1", "100.101.102.103"]) {
      const got = await end({ name: CLAUDE_NAME }, from, { host: HOST, "x-ccdeck-token": HOOK_TOKEN });
      expect([got.status, got.body?.code], from).toEqual([400, "bad-name"]);
    }
    const shapes: Array<Record<string, string>> = [
      { host: HOST },
      { host: HOST, origin: "http://evil.example", "sec-fetch-site": "cross-site" },
      { host: HOST, "x-ccdeck-token": "0".repeat(64) },
    ];
    for (const headers of shapes) {
      const got = await end({ name: CODEX_NAME }, "127.0.0.1", headers);
      expect([got.status, got.body?.code], JSON.stringify(headers)).toEqual([400, "bad-name"]);
    }
    expect(engine.route).not.toHaveBeenCalled();
  });

  it("is the 400 bad-name it was for an engine that cannot say its backend", async () => {
    const was = engine.backend.getMockImplementation();
    engine.backend.mockImplementation(async () => { throw new Error("no answer"); });
    expect((await end({ name: CLAUDE_NAME })).body?.code).toBe("bad-name");
    engine.backend.mockImplementation(was!);
    expect(engine.route).not.toHaveBeenCalled();
  });

  it("takes no other name: eight lowercase hex after ccdeck-claude, -codex or -att, and ccdeck-shell as before", async () => {
    const bad = [
      "ccdeck-foo-0a1b2c3d", "ccdeck-claude-0A1B2C3D", "ccdeck-claude-0a1b2c3", "ccdeck-claude-0a1b2c3d4", "ccdeck-claude-",
      "xccdeck-claude-0a1b2c3d", "ccdeck-claude-0a1b2c3d\n", "ccdeck-claude-0a1b2c3d ", "claude-0a1b2c3d", "ccdeck-shell-xyz", "", "ccdeck-claude-0a1b2c3d-x",
    ];
    for (const name of bad) {
      const got = await end({ name });
      expect([got.status, got.body?.code], JSON.stringify(name)).toEqual([400, "bad-name"]);
    }
    for (const name of [null, 7, {}, [], true]) expect((await end({ name })).body?.code).toBe("bad-name");
    expect((await end({})).body?.code).toBe("bad-name");
    expect(engine.route).not.toHaveBeenCalled();
  });

  it("leaves a shell's end exactly as it was, whatever the backend and wherever it comes from", async () => {
    for (const b of ["conpty", "tmux", null]) {
      backend = b;
      engine.route.mockClear();
      const got = await end({ name: SHELL_NAME }, "192.168.1.20", { host: HOST });
      expect(got.status, String(b)).toBe(200);
      expect(engine.route).toHaveBeenCalledWith("end", { name: SHELL_NAME });
    }
  });
});
