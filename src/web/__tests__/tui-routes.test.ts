// The deck routes behind `ccdeck tui`'s Sessions tab (tui-routes.mjs): the
// gates, the answer's shapes, and a real tmux on a private socket.
//
// NO SKIP GATE, ON PURPOSE: the real-tmux case returns early without tmux, as
// in tmux-control-tmux.test.ts. It runs on `-S <fresh temp dir>/sock`, never on
// the deck's `-L ccdeck` and never on the user's default server.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { rmTempDir } from "./rm-temp-dir";
// @ts-expect-error — plain .mjs server module, no types
import { handleTuiSessions, handleTuiEnd, parseTuiPanes } from "../../server/tui-routes.mjs";
// @ts-expect-error — plain .mjs server module, no types
import { GUARDED_READS, HOOK_TOKEN } from "../../server/request-gates.mjs";

interface Answer { status: number; body: any }

/** A request as the router hands it over: headers, a peer address, a body. */
function ask(handler: Function, opts: { headers?: Record<string, string>; peer?: string; body?: unknown; token?: boolean } = {}, options: object = {}): Promise<Answer> {
  const req: any = Readable.from(opts.body === undefined ? [] : [JSON.stringify(opts.body)]);
  req.headers = { ...(opts.token === false ? {} : { "x-ccdeck-token": HOOK_TOKEN }), ...opts.headers };
  req.socket = { remoteAddress: opts.peer ?? "127.0.0.1" };
  return new Promise((resolve) => {
    const res: any = {
      headersSent: false,
      writeHead(status: number) { this.status = status; this.headersSent = true; },
      end(text: string) { resolve({ status: this.status, body: JSON.parse(text) }); },
    };
    handler(req, res, options);
  });
}

const noRun = async () => { throw new Error("tmux must not be asked"); };
const FOUND = async () => ({ ok: true, path: "/fake/tmux" });
const HEX = "0123abcd";

describe("the gates", () => {
  it("refuses a caller without the deck's token", async () => {
    for (const h of [ask(handleTuiSessions, { token: false }, { run: noRun }), ask(handleTuiEnd, { token: false, body: { name: `ccdeck-claude-${HEX}` } }, { run: noRun })]) {
      const r = await h;
      expect(r.status).toBe(403);
      expect(r.body).toMatchObject({ ok: false, code: "tui-local-only" });
    }
  });
  it("refuses a browser, token or not", async () => {
    for (const headers of [{ origin: "http://127.0.0.1:4317" }, { "sec-fetch-site": "same-origin" }]) {
      expect((await ask(handleTuiSessions, { headers }, { run: noRun })).status).toBe(403);
      expect((await ask(handleTuiEnd, { headers, body: { name: `ccdeck-claude-${HEX}` } }, { run: noRun })).status).toBe(403);
    }
  });
  it("refuses a peer that is not this computer, token or not", async () => {
    expect((await ask(handleTuiSessions, { peer: "192.168.1.20" }, { run: noRun })).status).toBe(403);
    expect((await ask(handleTuiEnd, { peer: "192.168.1.20", body: { name: `ccdeck-claude-${HEX}` } }, { run: noRun })).status).toBe(403);
  });
  it("accepts every loopback spelling with the token", async () => {
    for (const peer of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
      expect((await ask(handleTuiSessions, { peer }, { platform: "win32" })).status).toBe(200);
    }
  });
  it("lists the read among the guarded ones", () => {
    expect(GUARDED_READS.has("/api/tui/sessions")).toBe(true);
  });
});

describe("GET /api/tui/sessions shapes", () => {
  it("says windows on win32 and asks nothing", async () => {
    const r = await ask(handleTuiSessions, {}, { platform: "win32", findTmux: noRun, run: noRun });
    expect(r.body).toEqual({ ok: true, platform: "win32", tmux: null, reason: "windows", sessions: [] });
  });
  it("passes on why there is no usable tmux", async () => {
    const r = await ask(handleTuiSessions, {}, { platform: "linux", findTmux: async () => ({ ok: false, reason: "too-old" }), run: noRun });
    expect(r.body).toEqual({ ok: true, platform: "linux", tmux: null, reason: "too-old", sessions: [] });
  });
  it("says no-server when tmux has none running", async () => {
    const run = async () => ({ ok: false, stdout: "", stderr: "no server running on /tmp/x" });
    const r = await ask(handleTuiSessions, {}, { platform: "linux", findTmux: FOUND, run });
    expect(r.body).toEqual({ ok: true, platform: "linux", tmux: null, reason: "no-server", sessions: [] });
  });
  it("keeps only the deck's claude, codex, shell and att names, in the contract's shape", async () => {
    const lines = [
      ["ccdeck-claude-89abcdef", "1700000000", "2", "0", "claude", "sess-1", "/tmp/s/sock", "4242", "/work/app"],
      ["ccdeck-codex-00000001", "1700000100", "0", "1", "codex", "", "/tmp/s/sock", "4243", "/work/x\ty"],
      ["ccdeck-shell-0123abcd", "1700000200", "0", "0", "shell", "", "/tmp/s/sock", "4244", "/tmp"],
      ["ccdeck-att-0123abcd", "1700000300", "0", "0", "", "", "/tmp/s/sock", "4245", "/tmp"],
      ["ccdeck-claude-ABCDEF01", "1", "0", "0", "", "", "/tmp/s/sock", "1", "/"],
      ["mine", "1", "0", "0", "", "", "/tmp/s/sock", "1", "/"],
    ].map(f => f.join("\t")).join("\n");
    const seen: string[][] = [];
    const run = async (_b: string, _s: unknown, args: string[]) => { seen.push(args); return { ok: true, stdout: lines + "\n", stderr: "" }; };
    const r = await ask(handleTuiSessions, {}, { platform: "linux", findTmux: FOUND, run, holds: async () => new Map() });
    expect(seen[0].slice(0, 3)).toEqual(["list-panes", "-a", "-F"]);
    expect(r.body.tmux).toEqual({ path: "/fake/tmux", socket: "/tmp/s/sock" });
    expect(r.body.sessions).toEqual([
      { name: "ccdeck-claude-89abcdef", agent: "claude", sessionId: "sess-1", cwd: "/work/app", created: 1700000000000, dead: false, attached: 2 },
      { name: "ccdeck-codex-00000001", agent: "codex", sessionId: "", cwd: "/work/x\ty", created: 1700000100000, dead: true, attached: 0 },
      { name: "ccdeck-shell-0123abcd", agent: "shell", sessionId: "", cwd: "/tmp", created: 1700000200000, dead: false, attached: 0 },
      // A Claude background session's wrapper: listed as an attach, to be found, never ended here.
      { name: "ccdeck-att-0123abcd", agent: "", sessionId: "", kind: "attach", cwd: "/tmp", created: 1700000300000, dead: false, attached: 0 },
    ]);
  });
  it("says unread, not no-server, when tmux answers lines it cannot read", async () => {
    // What tmux 3.8 wrote under LC_ALL=C without -u: the tabs as "_".
    const run = async () => ({ ok: true, stdout: "ccdeck-claude-89abcdef_1700000000_0_0_claude_sess-1_/tmp/s/sock_4242_/work\n", stderr: "" });
    const r = await ask(handleTuiSessions, {}, { platform: "linux", findTmux: FOUND, run });
    expect(r.body).toEqual({ ok: true, platform: "linux", tmux: null, reason: "unread", sessions: [] });
  });
  it("parseTuiPanes reads a session once and ignores short lines", () => {
    const l = "ccdeck-shell-0123abcd\t5\t0\t0\tshell\t\t/s\t77\t/a";
    expect(parseTuiPanes(`${l}\n${l}\nnoise\n`).sessions).toHaveLength(1);
    expect(parseTuiPanes(`${l}\n`).sessions[0]).toMatchObject({ panePid: 77, cwd: "/a" });
  });

  // After a /clear the pane goes on as a new session while the tag the deck
  // set still names the old one: the list says which it holds now.
  it("adds the session a live Claude pane holds now, where that is not its tag, and never sends a pid", async () => {
    const lines = [
      ["ccdeck-claude-89abcdef", "1700000000", "0", "0", "claude", "old-id", "/tmp/s/sock", "4242", "/work/app"],
      ["ccdeck-claude-11111111", "1700000000", "0", "0", "claude", "same-id", "/tmp/s/sock", "4243", "/work/app"],
      ["ccdeck-claude-22222222", "1700000000", "0", "1", "claude", "dead-id", "/tmp/s/sock", "4244", "/work/app"],
      ["ccdeck-codex-00000001", "1700000100", "0", "0", "codex", "cx", "/tmp/s/sock", "4245", "/work/x"],
    ].map(f => f.join("\t")).join("\n");
    const run = async () => ({ ok: true, stdout: lines + "\n", stderr: "" });
    const asked: any[] = [];
    const holds = async (panes: any[]) => {
      asked.push(...panes);
      return new Map([["ccdeck-claude-89abcdef", "new-id"], ["ccdeck-claude-11111111", "SAME-ID"]]);
    };
    const r = await ask(handleTuiSessions, {}, { platform: "linux", findTmux: FOUND, run, holds });
    const byName = Object.fromEntries(r.body.sessions.map((s: any) => [s.name, s]));
    expect(byName["ccdeck-claude-89abcdef"]).toMatchObject({ sessionId: "old-id", holds: "new-id" });
    expect(byName["ccdeck-claude-11111111"].holds).toBeUndefined();
    expect(byName["ccdeck-codex-00000001"].holds).toBeUndefined();
    // Only Claude panes are looked into, with their pids; no pid leaves the deck.
    expect(asked.map(p => p.panePid)).toEqual([4242, 4243, 4244]);
    expect(JSON.stringify(r.body)).not.toMatch(/panePid|4242/);
  });

  // Off Linux `holds` reads `ps`; a slow one must not hold the list past the
  // 5 s a client gives each reading while it opens a session.
  it("sends the list without holds when reading them takes longer than its budget", async () => {
    const line = ["ccdeck-claude-89abcdef", "1700000000", "0", "0", "claude", "old-id", "/tmp/s/sock", "4242", "/work/app"].join("\t");
    const run = async () => ({ ok: true, stdout: line + "\n", stderr: "" });
    const holds = () => new Promise<Map<string, string>>(() => {});
    const t0 = Date.now();
    const r = await ask(handleTuiSessions, {}, { platform: "darwin", findTmux: FOUND, run, holds, holdsBudgetMs: 30 });
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(r.body.ok).toBe(true);
    expect(r.body.sessions).toHaveLength(1);
    expect(r.body.sessions[0].holds).toBeUndefined();
  });

  it("still sends the list when the reading of what the panes hold fails", async () => {
    const line = ["ccdeck-claude-89abcdef", "1700000000", "0", "0", "claude", "old-id", "/tmp/s/sock", "4242", "/work/app"].join("\t");
    const run = async () => ({ ok: true, stdout: line + "\n", stderr: "" });
    const holds = async () => { throw new Error("no /proc"); };
    const r = await ask(handleTuiSessions, {}, { platform: "linux", findTmux: FOUND, run, holds });
    expect(r.body.sessions).toEqual([{ name: "ccdeck-claude-89abcdef", agent: "claude", sessionId: "old-id", cwd: "/work/app", created: 1700000000000, dead: false, attached: 0 }]);
  });
});

describe("POST /api/tui/end", () => {
  it("answers 400 bad-name for anything but a claude or codex name, before tmux is asked", async () => {
    for (const name of ["ccdeck-shell-0123abcd", "ccdeck-att-0123abcd", "ccdeck-claude-0123ABCD", "ccdeck-claude-0123abcd; x", "mine", 5, undefined]) {
      const r = await ask(handleTuiEnd, { body: { name } }, { platform: "linux", findTmux: noRun, run: noRun });
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ ok: false, code: "bad-name" });
    }
  });
  it("kills by exact name and says ended:true", async () => {
    const seen: string[][] = [];
    const run = async (_b: string, _s: unknown, args: string[]) => { seen.push(args); return { ok: true, stdout: "", stderr: "" }; };
    const r = await ask(handleTuiEnd, { body: { name: `ccdeck-codex-${HEX}` } }, { platform: "linux", findTmux: FOUND, run });
    expect(r.body).toEqual({ ok: true, ended: true });
    expect(seen).toEqual([["kill-session", "-t", `=ccdeck-codex-${HEX}`]]);
  });
  it("says ended:false when the session or the server is gone", async () => {
    for (const stderr of ["can't find session: ccdeck-claude-0123abcd", "no server running on /tmp/x"]) {
      const run = async () => ({ ok: false, stdout: "", stderr });
      const r = await ask(handleTuiEnd, { body: { name: `ccdeck-claude-${HEX}` } }, { platform: "linux", findTmux: FOUND, run });
      expect(r.body).toEqual({ ok: true, ended: false });
    }
  });
});

/** A tmux this file may use, or null: CCDECK_TMUX, else `tmux` on PATH, 3.2+. */
function realTmux(): string | null {
  if (process.platform === "win32") return null;
  for (const bin of [process.env.CCDECK_TMUX, "tmux"]) {
    if (!bin) continue;
    const r = spawnSync(bin, ["-V"], { encoding: "utf8", timeout: 5000 });
    const m = /^tmux (?:next-)?(\d+)\.(\d+)/.exec(r.stdout ?? "");
    if (r.status === 0 && m && (Number(m[1]) > 3 || (Number(m[1]) === 3 && Number(m[2]) >= 2))) return bin;
  }
  return null;
}

const TMUX = realTmux();
const DIR = mkdtempSync(join(tmpdir(), "ccdeck-tui-"));
const SOCK = join(DIR, "sock");
const tmux = (...args: string[]) => spawnSync(TMUX!, ["-S", SOCK, ...args], { encoding: "utf8", timeout: 5000, env: { ...process.env, TMUX: "" } });
afterAll(() => {
  if (TMUX) tmux("kill-server");
  rmTempDir(DIR);
});

describe("on a real tmux, private socket", () => {
  it("lists two sessions with their tags and the socket's absolute path, then ends one", async () => {
    if (!TMUX) return;
    const shell = "ccdeck-shell-0123abcd", claude = "ccdeck-claude-89abcdef";
    expect(tmux("-f", "/dev/null", "new-session", "-d", "-s", shell, "-c", DIR, "cat").status).toBe(0);
    expect(tmux("new-session", "-d", "-s", claude, "-c", DIR, "cat").status).toBe(0);
    tmux("new-session", "-d", "-s", "not-ours", "cat");
    tmux("set-option", "-t", `=${shell}:`, "@ccdeck-agent", "shell");
    tmux("set-option", "-t", `=${shell}:`, "@ccdeck-cwd", DIR);
    tmux("set-option", "-t", `=${claude}:`, "@ccdeck-agent", "claude");
    tmux("set-option", "-t", `=${claude}:`, "@ccdeck-session", "11111111-2222-3333-4444-555555555555");
    tmux("set-option", "-t", `=${claude}:`, "@ccdeck-cwd", DIR);

    // What the panes hold is read from this computer's Claude records: not here.
    const options = { platform: "linux", findTmux: async () => ({ ok: true, path: TMUX }), socket: { path: SOCK }, holds: async () => new Map() };
    const r = await ask(handleTuiSessions, {}, options);
    expect(r.status).toBe(200);
    expect(r.body.tmux.path).toBe(TMUX);
    expect(isAbsolute(r.body.tmux.socket)).toBe(true);
    expect(r.body.tmux.socket).toBe(SOCK);
    const byName = Object.fromEntries(r.body.sessions.map((s: any) => [s.name, s]));
    expect(Object.keys(byName).sort()).toEqual([claude, shell]);
    expect(byName[claude]).toMatchObject({ agent: "claude", sessionId: "11111111-2222-3333-4444-555555555555", cwd: DIR, dead: false, attached: 0 });
    expect(byName[shell]).toMatchObject({ agent: "shell", sessionId: "", cwd: DIR, dead: false });
    expect(Math.abs(byName[claude].created - Date.now())).toBeLessThan(60_000);

    const ended = await ask(handleTuiEnd, { body: { name: claude } }, options);
    expect(ended.body).toEqual({ ok: true, ended: true });
    const after = await ask(handleTuiSessions, {}, options);
    expect(after.body.sessions.map((s: any) => s.name)).toEqual([shell]);
    const again = await ask(handleTuiEnd, { body: { name: claude } }, options);
    expect(again.body).toEqual({ ok: true, ended: false });
  });

  // A deck started with LC_ALL=C (cron, Docker, an SSH that sends C): tmux
  // without -u writes every tab of the list as "_", so no line parsed and the
  // list said "no-server" with the server up.
  it("lists the sessions when the deck runs with LC_ALL=C", async () => {
    if (!TMUX) return;
    const name = "ccdeck-claude-0c0c0c0c";
    expect(tmux("-f", "/dev/null", "new-session", "-d", "-s", name, "-c", DIR, "cat").status).toBe(0);
    tmux("set-option", "-t", `=${name}:`, "@ccdeck-agent", "claude");
    tmux("set-option", "-t", `=${name}:`, "@ccdeck-session", "0c0c0c0c-2222-3333-4444-555555555555");
    tmux("set-option", "-t", `=${name}:`, "@ccdeck-cwd", DIR);
    try {
      const { LANG: _l, LC_CTYPE: _c, ...rest } = process.env;
      const options = { platform: "linux", findTmux: async () => ({ ok: true, path: TMUX }), socket: { path: SOCK }, env: { ...rest, LC_ALL: "C" }, holds: async () => new Map() };
      const r = await ask(handleTuiSessions, {}, options);
      expect(r.body.reason).toBeUndefined();
      expect(r.body.tmux).toEqual({ path: TMUX, socket: SOCK });
      expect(r.body.sessions.find((s: any) => s.name === name)).toMatchObject({ agent: "claude", sessionId: "0c0c0c0c-2222-3333-4444-555555555555", cwd: DIR });
    } finally {
      tmux("kill-session", "-t", `=${name}`);
    }
  });
});

describe("which tmux the route asks", () => {
  it("tries CCDECK_TMUX, ccdeck's own, PATH's, then the usual folders, each once and only if it is there", async () => {
    const { tuiTmuxCandidates } = await import("../../server/tui-routes.mjs");
    const env = { CCDECK_TMUX: "/opt/x/tmux", PATH: "/usr/bin:/home/u/bin", CCDECK_HOME: "/home/u/.ccdeck" };
    const there = new Set(["/opt/x/tmux", "/home/u/bin/tmux", "/usr/bin/tmux"]);
    const list = tuiTmuxCandidates({ env, platform: "linux", exists: (p: string) => there.has(p) });
    expect(list[0]).toBe("/opt/x/tmux");
    expect(list).toContain("/usr/bin/tmux");
    expect(new Set(list).size).toBe(list.length);
    expect(list.every((p: string) => there.has(p))).toBe(true);
    expect(tuiTmuxCandidates({ env: {}, platform: "linux", exists: () => false })).toEqual([]);
  });
});


// ── no tmux: the engine's end (Windows, or a client whose panes are the engine's) ──

describe("POST /api/tui/end where there is no tmux", () => {
  const CL = `ccdeck-claude-${HEX}`;
  /** An engine that records what it is asked and answers `answer(method, body)`. */
  function engine(answer: (m: string, b: any) => { status: number; body: any }) {
    const asked: [string, any][] = [];
    return { asked, terminal: { enabled: () => true, engine: { enabled: true, route: async (m: string, b: any) => { asked.push([m, b]); return answer(m, b); } } } };
  }
  const ended = () => ({ status: 200, body: { ok: true, ended: true } });
  const win = (terminal: object) => ({ platform: "win32", findTmux: noRun, run: noRun, terminal });

  it("forwards an agent's console name to the engine's end, never to tmux", async () => {
    const e = engine(ended);
    const r = await ask(handleTuiEnd, { body: { name: CL } }, win(e.terminal));
    expect(r).toEqual({ status: 200, body: { ok: true, ended: true } });
    expect(e.asked).toEqual([["end", { name: CL }]]);
    const cx = await ask(handleTuiEnd, { body: { name: `ccdeck-codex-${HEX}` } }, win(e.terminal));
    expect(cx.body.ended).toBe(true);
  });

  it("does it on any platform when the client says its panes are the engine's", async () => {
    const e = engine(ended);
    const r = await ask(handleTuiEnd, { body: { name: CL, via: "engine" } }, { platform: "linux", findTmux: noRun, run: noRun, terminal: e.terminal });
    expect(r.body).toEqual({ ok: true, ended: true });
    expect(e.asked).toHaveLength(1);
  });

  it("still refuses a name that is not a Claude or Codex console's, and a shell's", async () => {
    const e = engine(ended);
    for (const name of ["ccdeck-shell-0123abcd", "ccdeck-att-0123abcd", "../x", "ccdeck-claude-XYZ", 7, null]) {
      const r = await ask(handleTuiEnd, { body: { name, via: "engine" } }, win(e.terminal));
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("bad-name");
    }
    expect(e.asked).toEqual([]);
  });

  it("says its own code when the engine does not know the console (an engine before 0.1.17 answers bad-name)", async () => {
    const e = engine(() => ({ status: 400, body: { ok: false, error: "The deck ends only the terminals it started.", code: "bad-name" } }));
    const r = await ask(handleTuiEnd, { body: { name: CL } }, win(e.terminal));
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ ok: false, code: "engine-cannot-end" });
  });

  it("passes another refusal of the engine on, and answers the panel being off as a missing route", async () => {
    const e = engine(() => ({ status: 503, body: { ok: false, error: "The Command Panel's engine is restarting.", code: "restarting" } }));
    const r = await ask(handleTuiEnd, { body: { name: CL } }, win(e.terminal));
    expect(r.status).toBe(503);
    expect(r.body.code).toBe("restarting");
    const off = await ask(handleTuiEnd, { body: { name: CL } }, win({ enabled: () => false }));
    expect(off.status).toBe(404);
    const none = await ask(handleTuiEnd, { body: { name: CL } }, win({ enabled: () => true, engine: null }));
    expect(none.body.code).toBe("not-installed");
  });

  const SID = "7a1b2c3d-0000-4000-8000-000000000001";

  it("forwards a session id to the engine's end, lower-cased, whatever the row's own name says, and never asks tmux", async () => {
    const e = engine(ended);
    const r = await ask(handleTuiEnd, { body: { sessionId: SID.toUpperCase(), provider: "claude", via: "engine" } }, win(e.terminal));
    expect(r).toEqual({ status: 200, body: { ok: true, ended: true } });
    expect(e.asked).toEqual([["end", { sessionId: SID }]]);
    // On Windows with no `via` too; with a name beside it the id is what goes.
    const w = await ask(handleTuiEnd, { body: { name: CL, sessionId: SID } }, win(e.terminal));
    expect(w.body.ended).toBe(true);
    expect(e.asked.at(-1)).toEqual(["end", { sessionId: SID }]);
  });

  it("refuses an id that is not a uuid before the engine is asked", async () => {
    const e = engine(ended);
    for (const sessionId of ["", "abc", "7a1b2c3d-0000-4000-8000-00000000000g", 5, ["x"], `${SID}\n`]) {
      const r = await ask(handleTuiEnd, { body: { sessionId, via: "engine" } }, win(e.terminal));
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("bad-session-id");
    }
    expect(e.asked).toEqual([]);
  });

  it("answers no-console when no live console of the deck holds the session, and keeps engine-cannot-end for an engine that wants a name", async () => {
    const none = engine(() => ({ status: 409, body: { ok: false, code: "no-console" } }));
    const a = await ask(handleTuiEnd, { body: { sessionId: SID, via: "engine" } }, win(none.terminal));
    expect(a.status).toBe(409);
    expect(a.body).toMatchObject({ ok: false, code: "no-console" });
    const old = engine(() => ({ status: 400, body: { ok: false, code: "bad-name", error: "The deck ends only the terminals it started." } }));
    const b = await ask(handleTuiEnd, { body: { sessionId: SID, via: "engine" } }, win(old.terminal));
    expect(b.status).toBe(409);
    expect(b.body).toMatchObject({ ok: false, code: "engine-cannot-end" });
  });

  it("learns no names of its own: an id with nothing else is all it sends", async () => {
    const e = engine(ended);
    await ask(handleTuiEnd, { body: { sessionId: SID, provider: "codex", via: "engine" } }, win(e.terminal));
    expect(e.asked).toEqual([["end", { sessionId: SID }]]);
  });
});
