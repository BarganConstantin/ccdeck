// A plain terminal at the deck's routes: who may open one, what a launch for
// it may carry, which names an end may take, who may read the list of the
// ones still there, and what an engine older than plain terminals is said to
// have answered.
//
// The routes (terminal-routes.mjs) run in front of an engine stand-in that
// records what it is asked, and a request is handed to the handler from a
// socket whose peer is any address, as skip-permission-checks-routes.test.ts
// does. A shell is direct command execution: only this computer's own page,
// or a local client holding the deck's token, may ask for one (403
// `shell-local-only`), and nothing reaches the engine for any other.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync } from "node:fs";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-plain-terminal-"));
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

// @ts-expect-error — plain .mjs server module, no types
const routes = await import("../../server/terminal-routes.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { createTicketStore } = await import("../../server/terminal-socket.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { HOOK_TOKEN } = await import("../../server/request-gates.mjs");

const NAME = "ccdeck-shell-0a1b2c3d";
const HOST = "127.0.0.1:4999";
const page = () => ({ host: HOST, origin: `http://${HOST}`, "sec-fetch-site": "same-origin" });

afterAll(() => { rmTempDir(DIR); });

/** What the engine stand-in is asked, and what it answers next. */
const engine = { enabled: true, route: vi.fn(async (_method: string, _body: unknown): Promise<any> => ({ status: 200, body: { ok: true } })) };
let enabled = true;
const deps = () => ({
  enabled: () => enabled, engine, provenance: null, tickets: createTicketStore(),
  checkFolder: async (cwd: string) => ({ ok: true, cwd }),
});
beforeEach(() => { engine.route.mockReset(); engine.route.mockImplementation(async () => ({ status: 200, body: { ok: true } })); enabled = true; });

type Handler = "handleTerminalLaunch" | "handleTerminalEnd" | "handleTerminalShells";
async function send(handler: Handler, remoteAddress: string, body: unknown, headers: Record<string, string> = page()) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers, socket: { remoteAddress }, method: "POST", url: "/x" });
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
const launch = (body: unknown, from = "127.0.0.1", headers?: Record<string, string>) => send("handleTerminalLaunch", from, body, headers);
const end = (body: unknown, from = "127.0.0.1", headers?: Record<string, string>) => send("handleTerminalEnd", from, body, headers);
const list = (from = "127.0.0.1", headers?: Record<string, string>) => send("handleTerminalShells", from, null, headers);
const SHELL = { agent: "shell", cwd: PROJECT, key: "launch-k1" };

describe("who may open a plain terminal", () => {
  it("is this computer's own page, and a local client holding the deck's token", async () => {
    for (const from of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
      expect((await launch(SHELL, from)).status, from).toBe(200);
    }
    const withToken = await launch(SHELL, "127.0.0.1", { host: HOST, "x-ccdeck-token": HOOK_TOKEN });
    expect(withToken.status, "a client that read the deck's token").toBe(200);
    expect(engine.route).toHaveBeenCalledTimes(4);
  });

  it("is never a viewer on the LAN, whatever it sends: 403 in one plain sentence, and the engine is never asked", async () => {
    for (const from of ["192.168.1.20", "::ffff:192.168.1.20", "fe80::1", "100.101.102.103"]) {
      const got = await launch(SHELL, from);
      expect([got.status, got.body], from).toEqual([403, { ok: false, error: routes.SHELL_LOCAL_ONLY, code: "shell-local-only" }]);
      const withToken = await launch(SHELL, from, { host: HOST, "x-ccdeck-token": HOOK_TOKEN });
      expect(withToken.status, `${from}, even with the token`).toBe(403);
    }
    expect(routes.SHELL_LOCAL_ONLY).toBe("A plain terminal can be opened from this computer only.");
    expect(engine.route).not.toHaveBeenCalled();
  });

  it("is never a request the deck's page did not send, even from this machine", async () => {
    const shapes: Array<[string, Record<string, string>]> = [
      ["no Origin, no token", { host: HOST }],
      ["another site's page", { host: HOST, origin: "http://evil.example", "sec-fetch-site": "cross-site" }],
      ["a wrong token", { host: HOST, "x-ccdeck-token": "0".repeat(64) }],
    ];
    for (const [what, headers] of shapes) {
      const got = await launch(SHELL, "127.0.0.1", headers);
      expect([got.status, got.body?.code], what).toEqual([403, "shell-local-only"]);
    }
    expect(engine.route).not.toHaveBeenCalled();
  });

  it("is a gate only a shell meets: an agent's launch from another machine is the router's to hold, as it was", async () => {
    const got = await launch({ agent: "claude", cwd: PROJECT }, "192.168.1.20");
    expect(got.status).toBe(200);
  });
});

describe("what a launch for a shell may carry", () => {
  it("takes no options: 400 bad-options before anything is asked, for anything but none or null", async () => {
    for (const options of [{ model: "opus" }, { skipPermissions: true }, {}, [], "x", 0, false, true]) {
      const got = await launch({ ...SHELL, options });
      expect([got.status, got.body.code], JSON.stringify(options)).toEqual([400, "bad-options"]);
    }
    expect(engine.route).not.toHaveBeenCalled();
    expect((await launch({ ...SHELL, options: null })).status).toBe(200);
    expect((await launch(SHELL)).status).toBe(200);
    expect(engine.route.mock.calls.map(c => c[1]), "asked as the page sent it").toEqual([{ ...SHELL, options: null }, SHELL]);
  });

  it("is told about its options before its place: from another machine the 403 is not what says bad-options", async () => {
    const got = await launch({ ...SHELL, options: { model: "opus" } }, "192.168.1.20");
    expect(got.status).toBe(400);
  });
});

describe("what an engine older than plain terminals answers", () => {
  const BAD_AGENT = { status: 400, body: { ok: false, error: "The deck can start Claude or Codex sessions only.", code: "bad-agent" } };

  it("is said as 409 shell-unsupported, in one plain sentence", async () => {
    engine.route.mockImplementation(async () => BAD_AGENT);
    const got = await launch(SHELL);
    expect([got.status, got.body]).toEqual([409, { ok: false, error: "This version of the terminal engine cannot open a plain terminal yet.", code: "shell-unsupported" }]);
    expect(routes.SHELL_UNSUPPORTED).toBe(got.body.error);
  });

  it("is said only for a shell: any other launch keeps the engine's own refusal", async () => {
    engine.route.mockImplementation(async () => BAD_AGENT);
    const got = await launch({ agent: "claude", cwd: PROJECT });
    expect([got.status, got.body.code]).toEqual([400, "bad-agent"]);
  });

  it("leaves the engine's other refusals of a shell as they are", async () => {
    const missing = { status: 409, body: { ok: false, error: "No shell could be started on this computer.", code: "shell-missing" } };
    engine.route.mockImplementation(async () => missing);
    expect(await launch(SHELL)).toEqual({ status: 409, body: missing.body });
  });
});

describe("the end of a plain terminal", () => {
  it("takes the name of a shell the deck started, and passes it to the engine as it is", async () => {
    engine.route.mockImplementation(async () => ({ status: 200, body: { ok: true, ended: true } }));
    const got = await end({ name: NAME });
    expect([got.status, got.body]).toEqual([200, { ok: true, ended: true }]);
    expect(engine.route).toHaveBeenCalledWith("end", { name: NAME });
  });

  it("answers 400 bad-name itself for any name that is not `ccdeck-shell-` and eight lowercase hex digits", async () => {
    for (const name of ["ccdeck-claude-0a1b2c3d", "ccdeck-codex-0a1b2c3d", "ccdeck-shell-0A1B2C3D", "ccdeck-shell-0a1b2c3", "ccdeck-shell-0a1b2c3d0", "ccdeck-shell-0a1b2c3g",
      " ccdeck-shell-0a1b2c3d", "ccdeck-shell-0a1b2c3d\n", "../ccdeck-shell-0a1b2c3d", "", 7, null, undefined, { name: NAME }]) {
      const got = await end({ name });
      expect([got.status, got.body.ok, got.body.code], JSON.stringify(name)).toEqual([400, false, "bad-name"]);
    }
    expect((await end({})).body.code).toBe("bad-name");
    expect(engine.route).not.toHaveBeenCalled();
  });

  it("is a route that is not there with the panel off, the same bytes an unknown /api path gets", async () => {
    enabled = false;
    const got = await end({ name: NAME });
    expect([got.status, got.body]).toEqual([404, { error: "not found" }]);
    const bad = await end({ name: "nope" });
    expect([bad.status, bad.body], "not even a bad-name answer: nothing is there").toEqual([404, { error: "not found" }]);
    const shell = await launch({ ...SHELL, options: { model: "opus" } });
    expect([shell.status, shell.body]).toEqual([404, { error: "not found" }]);
    expect(engine.route).not.toHaveBeenCalled();
  });

  it("is told, when the panel is switched off while the engine works, that it was ended and the panel is off", async () => {
    engine.route.mockImplementation(async () => { enabled = false; return { status: 200, body: { ok: true, ended: true } }; });
    const got = await end({ name: NAME });
    expect([got.status, got.body]).toEqual([409, { ok: false, error: routes.TERMINAL_ENDED_TURNED_OFF, code: "turned-off" }]);
  });

  it("answers no-terminal for the tests' JS backend, which has no shell to end", async () => {
    const jsBackend = Object.freeze({});
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ name: NAME }))]), { headers: page(), socket: { remoteAddress: "127.0.0.1" }, method: "POST" });
    let status = 0, raw = "";
    const res = { headersSent: false, writeHead(s: number) { status = s; this.headersSent = true; }, end(b?: string) { raw = b ?? ""; }, setHeader() {} };
    await routes.handleTerminalEnd(req, res, { ...deps(), jsBackend });
    expect([status, JSON.parse(raw).code]).toEqual([409, "no-terminal"]);
  });
});

describe("the list of the plain terminals the deck started", () => {
  const ROWS = { ok: true, shells: [{ name: NAME, key: "launch-k1", cwd: PROJECT, live: true, created: 1_700_000_000_000 }] };

  it("is the engine's answer as it is, for this computer's own page and a local client holding the deck's token", async () => {
    engine.route.mockImplementation(async () => ({ status: 200, body: ROWS }));
    for (const from of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
      expect(await list(from), from).toEqual({ status: 200, body: ROWS });
    }
    expect((await list("127.0.0.1", { host: HOST, "x-ccdeck-token": HOOK_TOKEN })).status, "a client that read the deck's token").toBe(200);
    expect(engine.route.mock.calls).toEqual(Array(4).fill(["shells", null]));
  });

  it("names folders, so a viewer on the LAN, or a page the deck did not send, gets 403 and the engine is never asked", async () => {
    for (const from of ["192.168.1.20", "::ffff:192.168.1.20", "fe80::1", "100.101.102.103"]) {
      expect(await list(from), from).toEqual({ status: 403, body: { ok: false, error: routes.SHELL_LOCAL_ONLY, code: "shell-local-only" } });
      expect((await list(from, { host: HOST, "x-ccdeck-token": HOOK_TOKEN })).status, `${from}, even with the token`).toBe(403);
    }
    for (const headers of [{ host: HOST }, { host: HOST, origin: "http://evil.example", "sec-fetch-site": "cross-site" }, { host: HOST, "x-ccdeck-token": "0".repeat(64) }]) {
      expect((await list("127.0.0.1", headers)).body?.code, JSON.stringify(headers)).toBe("shell-local-only");
    }
    expect(engine.route).not.toHaveBeenCalled();
  });

  it("is a route that is not there with the panel off, the same bytes an unknown /api path gets", async () => {
    enabled = false;
    expect(await list()).toEqual({ status: 404, body: { error: "not found" } });
    expect(await list("192.168.1.20"), "not even the 403: nothing is there").toEqual({ status: 404, body: { error: "not found" } });
    expect(engine.route).not.toHaveBeenCalled();
  });

  it("answers no-terminal for the tests' JS backend, which starts no shell", async () => {
    const req = Object.assign(Readable.from([]), { headers: page(), socket: { remoteAddress: "127.0.0.1" }, method: "GET" });
    let status = 0, raw = "";
    const res = { headersSent: false, writeHead(s: number) { status = s; this.headersSent = true; }, end(b?: string) { raw = b ?? ""; }, setHeader() {} };
    await routes.handleTerminalShells(req, res, { ...deps(), jsBackend: Object.freeze({}) });
    expect([status, JSON.parse(raw).code]).toEqual([409, "no-terminal"]);
  });
});
