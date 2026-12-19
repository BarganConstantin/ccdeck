// A plain terminal's name (shell-names.mjs): the deck keeps it by the
// terminal's launch key. The store, the two routes on a running deck behind
// the same gates as every route, and what the page's copy of the names does.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-shell-names-"));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.CODEX_HOME = join(DIR, "codex");
process.env.CCDECK_HOME = join(DIR, "deck");
process.env.XDG_DATA_HOME = join(DIR, "data");
process.env.AGENTS_DECK_NO_INSTALL = "1";
for (const p of [process.env.HOME, process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME, process.env.CCDECK_HOME]) {
  if (!resolve(p!).startsWith(resolve(DIR))) throw new Error(`sandbox escaped: ${p}`);
}

// @ts-expect-error — plain .mjs module, no types
const { startServer, hookToken } = await import("../../server/index.mjs");
// @ts-expect-error — plain .mjs module, no types
const { GUARDED_READS } = await import("../../server/request-gates.mjs");
// @ts-expect-error — plain .mjs module, no types
const names = await import("../../server/shell-names.mjs");
const titles = await import("../shell-titles");

const KEY = "d6a7a663-175e-402f-a6d9-bf46b5551795";
let n = 0;
const fresh = () => join(DIR, `case-${++n}`, "shell-names.json");

beforeEach(() => { names.resetShellNamesForTest(); titles.resetTerminalTitlesForTest(); });
afterAll(() => rmTempDir(DIR));

describe("the store", () => {
  it("keeps a name as a session's is kept: one line, 120 characters, written atomically, and reread", async () => {
    const path = fresh();
    expect(await names.writeShellName(KEY, "  api\n  server ", { path })).toBe("api server");
    expect(await names.writeShellName("other", "x".repeat(500), { path })).toHaveLength(120);
    expect(await names.shellNames({ path })).toMatchObject({ [KEY]: "api server" });
    names.resetShellNamesForTest();
    expect((await names.shellNames({ path }))[KEY]).toBe("api server");
    expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(1);
  });

  it("drops a name for an empty one or null, so the terminal reads by its default again", async () => {
    const path = fresh();
    await names.writeShellName(KEY, "build", { path });
    expect(await names.writeShellName(KEY, "   ", { path })).toBeNull();
    expect(await names.shellNames({ path })).toEqual({});
    await names.writeShellName(KEY, "build", { path });
    expect(await names.writeShellName(KEY, null, { path })).toBeNull();
    expect(await names.shellNames({ path })).toEqual({});
  });

  it("refuses a key that is not a launch key and a value that is not a name", async () => {
    const path = fresh();
    for (const key of ["", "../x", "a b", "a/b", "x".repeat(97), 5, null]) await expect(names.writeShellName(key, "n", { path })).rejects.toThrow();
    await expect(names.writeShellName(KEY, 5, { path })).rejects.toThrow();
  });

  it("keeps the newest few, and reads a damaged file as no names", async () => {
    // Past the cap takes 205 writes. Each real one is an fsync'd temp file
    // renamed over the target, which on a Windows runner (scanner, indexer)
    // costs ~100 ms: 205 of them ran past the 20 s limit. The cap is decided
    // before the write, so the writes go to memory here and only the last
    // text reaches the disk; the first test keeps the real atomic write.
    const path = fresh();
    let last = "";
    const writeFile = async (_p: string, text: string) => { last = text; };
    for (let i = 0; i < names.SHELL_NAMES_CAP + 5; i++) await names.writeShellName(`k${i}`, `n${i}`, { path, now: i, writeFile });
    const all = await names.shellNames({ path });
    expect(Object.keys(all)).toHaveLength(names.SHELL_NAMES_CAP);
    expect(all.k0).toBeUndefined();
    expect(all[`k${names.SHELL_NAMES_CAP + 4}`]).toBeDefined();
    expect(Object.keys(JSON.parse(last).names)).toHaveLength(names.SHELL_NAMES_CAP);
    writeFileSync(path, last);
    names.resetShellNamesForTest();
    const reread = await names.shellNames({ path });
    expect(Object.keys(reread)).toHaveLength(names.SHELL_NAMES_CAP);
    expect(reread.k0).toBeUndefined();
    expect(reread[`k${names.SHELL_NAMES_CAP + 4}`]).toBe(`n${names.SHELL_NAMES_CAP + 4}`);
    const bad = fresh();
    await names.writeShellName(KEY, "x", { path: bad });
    writeFileSync(bad, "{ not json");
    names.resetShellNamesForTest();
    expect(await names.shellNames({ path: bad })).toEqual({});
  });

  it("changes nothing in memory when the write fails", async () => {
    const path = fresh();
    await names.writeShellName(KEY, "keep", { path });
    await expect(names.writeShellName(KEY, "lost", { path, writeFile: async () => { throw Object.assign(new Error("x"), { code: "EACCES" }); } })).rejects.toThrow();
    expect((await names.shellNames({ path }))[KEY]).toBe("keep");
  });
});

type Answer = { status: number; body: any };
function ask(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Answer> {
  return new Promise((done, fail) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, res => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", c => { raw += c; });
      res.on("end", () => { let b: any = null; try { b = JSON.parse(raw); } catch { /* not JSON */ } done({ status: res.statusCode ?? 0, body: b }); });
    });
    req.on("error", fail);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

describe("the routes, answered by the deck's own handlers with the terminal switched on or off", () => {
  let server: Server;
  let port = 0;
  let on = true;
  const kept: [string, string | null][] = [];
  beforeAll(async () => {
    const opts = { enabled: () => on };
    server = createServer((req, res) => {
      if (req.method === "GET") void names.handleShellNames(req, res, opts, async () => ({ [KEY]: "build box" }));
      else void names.handleShellNameWrite(req, res, opts, async (key: string, name: string | null) => { kept.push([key, name]); return name === null ? null : name; });
    });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => { await new Promise(r => server.close(r)); });

  const token = () => ({ "x-ccdeck-token": hookToken() as string });
  const page = () => ({ host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" });
  const pagePost = () => ({ ...page(), origin: `http://127.0.0.1:${port}`, "content-type": "application/json" });

  it("lists the read among the guarded ones", () => {
    expect(GUARDED_READS.has("/api/terminal/shell-names")).toBe(true);
  });

  it("answers no stranger, and turns a page on another site away", async () => {
    kept.length = 0;
    expect((await ask(port, "GET", "/")).status).toBe(403);
    expect((await ask(port, "POST", "/", {}, JSON.stringify({ key: KEY, name: "x" }))).status).toBe(403);
    expect((await ask(port, "POST", "/", { host: `127.0.0.1:${port}`, origin: "https://evil.example", "sec-fetch-site": "cross-site" }, JSON.stringify({ key: KEY, name: "x" }))).status).toBe(403);
    expect((await ask(port, "POST", "/", { host: "attacker.example:4317", origin: "http://attacker.example:4317", "sec-fetch-site": "same-origin" }, JSON.stringify({ key: KEY, name: "x" }))).status).toBe(403);
    expect(kept).toEqual([]);
  });

  it("names and reads back, for the deck's page and for the token", async () => {
    kept.length = 0;
    expect(await ask(port, "POST", "/", pagePost(), JSON.stringify({ key: KEY, name: "build box" }))).toEqual({ status: 200, body: { ok: true, name: "build box" } });
    expect(await ask(port, "POST", "/", { ...token(), "content-type": "application/json" }, JSON.stringify({ key: KEY, name: "" }))).toEqual({ status: 200, body: { ok: true, name: null } });
    expect(kept).toEqual([[KEY, "build box"], [KEY, null]]);
    expect((await ask(port, "GET", "/", page())).body).toEqual({ ok: true, names: { [KEY]: "build box" } });
    expect((await ask(port, "GET", "/", token())).status).toBe(200);
  });

  it("is not there while the terminal is off", async () => {
    on = false;
    expect((await ask(port, "GET", "/", token())).status).toBe(404);
    expect((await ask(port, "POST", "/", pagePost(), JSON.stringify({ key: KEY, name: "x" }))).status).toBe(404);
    on = true;
  });

  it("refuses a body that is not a name for a launch key, before writing", async () => {
    kept.length = 0;
    for (const bad of ["{ nope", "[1]", "null", JSON.stringify({ key: "../x", name: "n" }), JSON.stringify({ key: KEY, name: 5 }), JSON.stringify({ key: KEY, name: "x".repeat(3000) }), JSON.stringify({ name: "n" })]) {
      expect(await ask(port, "POST", "/", pagePost(), bad), bad.slice(0, 30)).toEqual({ status: 400, body: { ok: false, reason: "bad_request" } });
    }
    expect(kept).toEqual([]);
  });

  it("says not_saved, and nothing of the path, when the file cannot be written", async () => {
    const failing = createServer((req, res) => {
      void names.handleShellNameWrite(req, res, { enabled: () => true }, async () => { throw Object.assign(new Error("EACCES /home/x/secret/shell-names.json"), { code: "EACCES" }); });
    });
    await new Promise<void>(r => failing.listen(0, "127.0.0.1", r));
    const p = (failing.address() as AddressInfo).port;
    const r = await ask(p, "POST", "/", { host: `127.0.0.1:${p}`, "sec-fetch-site": "same-origin", origin: `http://127.0.0.1:${p}` }, JSON.stringify({ key: KEY, name: "x" }));
    await new Promise(done => failing.close(done));
    expect(r).toEqual({ status: 500, body: { ok: false, reason: "not_saved" } });
  });
});

describe("the page's copy of the names", () => {
  it("answers the name given, and none for a terminal nobody named", async () => {
    expect(titles.terminalTitle(KEY)).toBeNull();
    const send = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, names: { [KEY]: "build", bad: 5, empty: "" } }) })) as unknown as typeof fetch;
    await titles.loadTerminalTitles(send);
    expect(titles.terminalTitle(KEY)).toBe("build");
    expect(titles.terminalTitle("bad")).toBeNull();
    expect(titles.terminalTitle("empty")).toBeNull();
  });

  it("two reads asked at once are one request", async () => {
    let asked = 0;
    let finish: (() => void) | undefined;
    vi.stubGlobal("fetch", () => {
      asked++;
      return new Promise(done => { finish = () => done({ ok: true, json: async () => ({ ok: true, names: {} }) }); });
    });
    try {
      const a = titles.loadTerminalTitles();
      const b = titles.loadTerminalTitles();
      expect(asked).toBe(1);
      finish?.();
      await Promise.all([a, b]);
      void titles.loadTerminalTitles();
      expect(asked).toBe(2);
      finish?.();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the names it had when the deck does not answer", async () => {
    await titles.loadTerminalTitles((async () => ({ ok: true, json: async () => ({ ok: true, names: { [KEY]: "build" } }) })) as unknown as typeof fetch);
    await titles.loadTerminalTitles((async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch);
    await titles.loadTerminalTitles((async () => { throw new Error("offline"); }) as unknown as typeof fetch);
    expect(titles.terminalTitle(KEY)).toBe("build");
  });

  it("saves through the deck, then shows the name; a refusal changes nothing", async () => {
    const post = vi.fn(async (_url: string, init: RequestInit) => ({ ok: true, json: async () => ({ ok: true, name: JSON.parse(String(init.body)).name }) })) as unknown as typeof fetch;
    expect(await titles.saveTerminalTitle(KEY, "deploy", post)).toEqual({ ok: true, name: "deploy" });
    expect(titles.terminalTitle(KEY)).toBe("deploy");
    expect((post as any).mock.calls[0][0]).toBe("/api/terminal/shell-name");
    expect(JSON.parse((post as any).mock.calls[0][1].body)).toEqual({ key: KEY, name: "deploy" });
    expect(await titles.saveTerminalTitle(KEY, null, post)).toEqual({ ok: true, name: null });
    expect(titles.terminalTitle(KEY)).toBeNull();
    const no = (async () => ({ ok: false, json: async () => ({ ok: false }) })) as unknown as typeof fetch;
    await titles.saveTerminalTitle(KEY, "x", post);
    expect(await titles.saveTerminalTitle(KEY, "y", no)).toEqual({ ok: false });
    expect(titles.terminalTitle(KEY)).toBe("x");
    expect(await titles.saveTerminalTitle(KEY, "z", (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toEqual({ ok: false });
  });
});
