// /api/devices: behind the same gates as every other route, local to this
// deck, and answering a typed result rather than a sentence.
//
// Two halves. The first boots a real deck in a temporary home and asks it as a
// stranger, as the deck's own page and as a client holding the token — only
// saving and removing, so no ssh is ever started. The second runs the handlers
// with a stand-in for the connections, to pin what a test hands the
// connection layer and how its answer comes back.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-device-routes-"));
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
const {
  handleDeviceAdd, handleDeviceDisconnect, handleDeviceHistory, handleDeviceInstall, handleDeviceList, handleDeviceRename, handleDeviceSessionName, handleDeviceSessions, handleDeviceSshHosts, handleDeviceStart,
  handleDeviceTerminal, handleDeviceTest, handleDeviceTrust, handleDeviceWorkspace, handleDeviceImage, DEVICE_BODY_LIMIT,
// @ts-expect-error — plain .mjs module, no types
} = await import("../../server/device-routes.mjs");
// @ts-expect-error — plain .mjs module, no types
const { createDeviceStore } = await import("../../server/device-store.mjs");

type Answer = { status: number; body: any };
function ask(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Answer> {
  return new Promise((resolve_, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, res => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", c => { raw += c; });
      res.on("end", () => {
        let parsed: any = null;
        try { parsed = JSON.parse(raw); } catch { /* not JSON */ }
        resolve_({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    req.on("error", reject);
    req.setTimeout(15_000, () => { req.destroy(); resolve_({ status: 0, body: null }); });
    if (body !== undefined) req.write(body);
    req.end();
  });
}

describe("the device routes on a running deck", () => {
  let server: Server;
  let port = 0;
  beforeAll(async () => {
    server = await startServer({ port: 0, persist: false, open: false, claude: false, codex: false });
    port = (server.address() as AddressInfo).port;
  }, 30_000);
  afterAll(async () => {
    await new Promise(r => server.close(r));
    rmTempDir(DIR);
  });

  const token = () => ({ "x-ccdeck-token": hookToken() as string });
  const page = () => ({ host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" });
  const pagePost = () => ({ ...page(), origin: `http://127.0.0.1:${port}`, "content-type": "application/json" });

  it("lists both reads with the guarded ones", () => {
    expect(GUARDED_READS.has("/api/devices")).toBe(true);
    expect(GUARDED_READS.has("/api/devices/sessions")).toBe(true);
    expect(GUARDED_READS.has("/api/devices/history")).toBe(true);
    expect(GUARDED_READS.has("/api/devices/ssh-hosts")).toBe(true);
  });

  it("answers no read to a caller that presents nothing", async () => {
    expect((await ask(port, "GET", "/api/devices")).status).toBe(401);
    expect((await ask(port, "GET", "/api/devices/sessions?id=x")).status).toBe(401);
    expect((await ask(port, "GET", "/api/devices/history?id=x")).status).toBe(401);
    expect((await ask(port, "GET", "/api/devices/ssh-hosts")).status).toBe(401);
  });

  it("answers the deck's own page and the token", async () => {
    const r = await ask(port, "GET", "/api/devices", page());
    expect(r).toEqual({ status: 200, body: { ok: true, minimumVersion: "3.44.0", devices: [] } });
    expect((await ask(port, "GET", "/api/devices", token())).status).toBe(200);
    expect((await ask(port, "GET", "/api/devices/sessions?id=nope", token())).status).toBe(404);
    expect((await ask(port, "GET", "/api/devices/history?id=nope", token())).status).toBe(404);
  });

  it("acts for no stranger, and turns a page on another site away as a page", async () => {
    for (const path of ["/api/devices/add", "/api/devices/remove", "/api/devices/rename", "/api/devices/test", "/api/devices/trust", "/api/devices/disconnect", "/api/devices/workspace",
      "/api/devices/install", "/api/devices/start", "/api/devices/terminal", "/api/devices/session-name"]) {
      expect((await ask(port, "POST", path, {}, "{\"alias\":\"studio\"}")).status, path).toBe(401);
      expect((await ask(port, "POST", path, { host: `127.0.0.1:${port}`, origin: "https://evil.example", "sec-fetch-site": "cross-site" }, "{}")).status, path).toBe(403);
      expect((await ask(port, "POST", path, { host: "attacker.example:4317", origin: "http://attacker.example:4317", "sec-fetch-site": "same-origin" }, "{}")).status, path).toBe(403);
    }
  });

  it("saves, refuses a twin and a hostile alias, and removes", async () => {
    const added = await ask(port, "POST", "/api/devices/add", pagePost(), JSON.stringify({ name: "Studio", alias: "studio", password: "hunter2" }));
    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({ ok: true, device: { name: "Studio", alias: "studio", link: { state: "offline" } } });
    expect(added.body.device).not.toHaveProperty("password");
    expect(added.body.device).not.toHaveProperty("launcher");

    expect(await ask(port, "POST", "/api/devices/add", token(), JSON.stringify({ alias: "studio" })))
      .toEqual({ status: 409, body: { ok: false, error: "duplicate", field: "alias" } });
    expect(await ask(port, "POST", "/api/devices/add", token(), JSON.stringify({ alias: "-oProxyCommand=touch /tmp/x" })))
      .toEqual({ status: 400, body: { ok: false, error: "invalid", field: "alias" } });
    expect(await ask(port, "POST", "/api/devices/test", token(), JSON.stringify({ draft: { host: "-oProxyCommand=x", user: "ana" } })))
      .toEqual({ status: 400, body: { ok: false, error: "invalid", field: "host" } });

    const file = join(DIR, "deck", "devices.json");
    expect(existsSync(file)).toBe(true);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain("hunter2");

    const list = await ask(port, "GET", "/api/devices", token());
    expect(list.body.devices.map((d: { name: string }) => d.name)).toEqual(["Studio"]);
    const id = list.body.devices[0].id;
    const renamed = await ask(port, "POST", "/api/devices/rename", token(), JSON.stringify({ id, name: "Studio Mac" }));
    expect(renamed).toMatchObject({ status: 200, body: { ok: true, device: { id, name: "Studio Mac", alias: "studio" } } });
    expect((await ask(port, "POST", "/api/devices/rename", token(), JSON.stringify({ id, name: "bad\u202ename" }))).status).toBe(400);
    expect((await ask(port, "POST", "/api/devices/rename", token(), JSON.stringify({ id: "nope-nope", name: "x" }))).status).toBe(404);
    expect((await ask(port, "GET", "/api/devices", token())).body.devices[0].name).toBe("Studio Mac");
    expect(await ask(port, "POST", "/api/devices/remove", token(), JSON.stringify({ id }))).toEqual({ status: 200, body: { ok: true, key: "none" } });
    expect((await ask(port, "POST", "/api/devices/remove", token(), JSON.stringify({ id }))).status).toBe(404);
    expect((await ask(port, "POST", "/api/devices/test", token(), JSON.stringify({ id }))).status).toBe(404);
    expect((await ask(port, "POST", "/api/devices/disconnect", token(), JSON.stringify({ id }))).status).toBe(404);
  });

  it("refuses a body it cannot read, and one too big", async () => {
    expect(await ask(port, "POST", "/api/devices/add", token(), "{ nope")).toEqual({ status: 400, body: { ok: false, error: "bad_body" } });
    expect(await ask(port, "POST", "/api/devices/add", token(), "[1]")).toEqual({ status: 400, body: { ok: false, error: "bad_body" } });
    expect((await ask(port, "POST", "/api/devices/add", token(), JSON.stringify({ alias: "x".repeat(DEVICE_BODY_LIMIT) }))).status).toBe(413);
  });
});

describe("the device handlers, with a stand-in for the connections", () => {
  const STORE_DIR = mkdtempSync(join(tmpdir(), "ccdeck-device-handlers-"));
  afterAll(() => rmTempDir(STORE_DIR));
  const store = createDeviceStore({ dir: () => STORE_DIR });
  const seen: any[] = [];
  let answer: any = { type: "ok", version: "4.5.0", deckVersion: "4.5.0", sessions: 0 };
  const links = {
    check: async (device: any) => { seen.push(["check", device]); return answer; },
    enroll: async (device: any, password: string) => { seen.push(["enroll", device, password.length]); return answer; },
    sessions: async (device: any) => { seen.push(["sessions", device]); return answer; },
    trust: async (confirm: string) => { seen.push(["trust", confirm]); return answer; },
    disconnect: (device: any) => { seen.push(["disconnect", device]); },
    forget: () => {},
    status: () => ({ state: "offline", checkedAt: null, last: null }),
    renameSession: async (id: string, body: object) => { seen.push(["rename", id, body]); return answer; },
    workspace: async (id: string, body: object) => { seen.push(["workspace", id, body]); return answer; },
    history: async (id: string, question: object) => { seen.push(["history", id, question]); return id === "nope-nope" ? { type: "not_found" } : answer; },
    image: async (id: string, bytes: Buffer) => { seen.push(["image", id, bytes.length]); return answer; },
    workspaceStream: async (id: string, port: number) => { seen.push(["stream", id, port]); },
    install: async (device: any) => { seen.push(["install", device]); return answer; },
    start: async (device: any) => { seen.push(["start", device]); return answer; },
    terminalCommand: async (device: any) => (device.alias === "unsayable" ? null : `ssh ${device.alias}`),
  };
  const deps = { store, links };
  let binding: any;
  const terminal = { enabled: () => true, tickets: { mint(value: unknown) { binding = value; return "local-ticket"; } } };
  let server: Server;
  let port = 0;
  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const routes: Record<string, () => Promise<unknown>> = {
        "/list": () => handleDeviceList(req, res, deps),
        "/add": () => handleDeviceAdd(req, res, deps),
        "/test": () => handleDeviceTest(req, res, deps),
        "/trust": () => handleDeviceTrust(req, res, deps),
        "/disconnect": () => handleDeviceDisconnect(req, res, deps),
        "/rename": () => handleDeviceRename(req, res, deps),
        "/ssh-hosts": () => handleDeviceSshHosts(req, res, deps, async () => ["saved-box", "fresh-box", "nas"]),
        "/ssh-hosts-broken": () => handleDeviceSshHosts(req, res, deps, async () => { throw new Error("EACCES"); }),
        "/sessions": () => handleDeviceSessions(req, res, url, deps),
        "/history": () => handleDeviceHistory(req, res, url, deps),
        "/session-name": () => handleDeviceSessionName(req, res, deps),
        "/workspace": () => handleDeviceWorkspace(req, res, terminal, deps),
        "/workspace-off": () => handleDeviceWorkspace(req, res, { ...terminal, enabled: () => false }, deps),
        "/image": () => handleDeviceImage(req, res, url, deps),
        "/install": () => handleDeviceInstall(req, res, deps),
        "/start": () => handleDeviceStart(req, res, deps),
        "/terminal": () => handleDeviceTerminal(req, res, deps, () => "/home/me"),
      };
      routes[url.pathname]?.();
    });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => { await new Promise(r => server.close(r)); });

  it("hands a draft to the connections as the validator reduced it, never with extra fields", async () => {
    seen.length = 0;
    const r = await ask(port, "POST", "/test", {}, JSON.stringify({ draft: { host: "Mac.Home", user: "ana", port: "2222", identityFile: "~/.ssh/id", proxyCommand: "nc" } }));
    expect(r).toEqual({ status: 200, body: { ok: true, type: "ok", version: "4.5.0", deckVersion: "4.5.0", sessions: 0 } });
    expect(seen).toEqual([["check", { name: "mac.home", host: "mac.home", user: "ana", port: 2222, launcher: null }]]);
    expect(await store.list()).toEqual([]);
  });

  it("requires explicit enrollment consent and keeps the password outside the device record", async () => {
    const draft = { alias: "studio-password" };
    expect((await ask(port, "POST", "/test", {}, JSON.stringify({ draft, password: "test value" }))).status).toBe(400);
    const result = await ask(port, "POST", "/test", {}, JSON.stringify({ draft, password: "test value", enrollKey: true }));
    expect(result.status).toBe(200);
    expect(seen.at(-1)).toEqual(["enroll", { name: draft.alias, alias: draft.alias, launcher: null }, 10]);
    expect(JSON.stringify(result.body)).not.toContain("test value");
    expect(await store.list()).toEqual([]);
  });

  it("enrolls the key of a saved device named by id, with the same consent rule (CCD-13)", async () => {
    answer = { type: "ok", version: "4.5.0", deckVersion: "4.5.0", sessions: 0 };
    const { device } = await store.add({ alias: "studio-saved" });
    expect((await ask(port, "POST", "/test", {}, JSON.stringify({ id: device.id, password: "test value" }))).status).toBe(400);
    seen.length = 0;
    const result = await ask(port, "POST", "/test", {}, JSON.stringify({ id: device.id, password: "test value", enrollKey: true }));
    expect(result.status).toBe(200);
    expect(seen).toEqual([["enroll", expect.objectContaining({ id: device.id, alias: "studio-saved" }), 10]]);
    expect(JSON.stringify(result.body)).not.toContain("test value");
    const unknown = await ask(port, "POST", "/test", {}, JSON.stringify({ id: "nope-nope", password: "test value", enrollKey: true }));
    expect(unknown.status).toBe(404);
  });

  it("answers every outcome as 200 with its type, ok only for ok", async () => {
    const { device } = await store.add({ alias: "studio" });
    for (const outcome of [
      { type: "host_key_unknown", keys: [{ keyType: "ssh-ed25519", fingerprint: "SHA256:x" }], confirm: "c" },
      { type: "host_key_changed", fingerprint: "SHA256:y", knownHosts: { file: "/home/u/.ssh/known_hosts", line: 3 }, hostEntry: "[127.0.0.1]:4476" },
      { type: "auth_failed" },
      { type: "auth_failed", passwordAvailable: true },
      { type: "auth_failed", keyNeeded: true },
      { type: "unreachable", detail: "refused" },
      { type: "no_remote_ccdeck", detail: "not_installed" },
      { type: "version_too_old", version: "3.0.0", minimum: "3.44.0" },
    ]) {
      answer = outcome;
      expect(await ask(port, "POST", "/test", {}, JSON.stringify({ id: device.id }))).toEqual({ status: 200, body: { ...outcome, ok: false } });
      expect(await ask(port, "GET", `/sessions?id=${device.id}`)).toEqual({ status: 200, body: { ...outcome, ok: false } });
    }
    answer = { type: "trust_expired" };
    expect(await ask(port, "POST", "/trust", {}, JSON.stringify({ confirm: 42 }))).toEqual({ status: 200, body: { type: "trust_expired", ok: false } });
    expect(seen.at(-1)).toEqual(["trust", ""]);
  });

  it("keeps the remote ticket server-side and binds the local ticket to the device", async () => {
    answer = { type: "ok", sessionId: "sess", port: 4317, ticket: "remote-ticket" };
    const id = "device";
    const body = { id, action: "open", sessionId: "sess", provider: "codex" };
    const origin = `http://127.0.0.1:${port}`;
    seen.length = 0;
    expect(await ask(port, "POST", "/workspace-off", { origin }, JSON.stringify(body))).toEqual({
      status: 404, body: { ok: false, error: "not_found" },
    });
    expect(seen).toEqual([]);
    expect(await ask(port, "POST", "/workspace", { origin }, JSON.stringify(body))).toEqual({
      status: 200, body: { ok: true, type: "ok", sessionId: "sess", ticket: "local-ticket" },
    });
    expect(binding).toMatchObject({ origin, remote: { port: 4317, ticket: "remote-ticket" } });
    await binding.remote.connect();
    expect(seen).toEqual([["workspace", id, body], ["stream", id, 4317]]);
  });

  it("asks the device for one page of its History, typed as every device answer", async () => {
    const cursor = "1765000000000:claude:0b9a2f7e-1c3d-4e5f-8a9b-0c1d2e3f4a5b";
    answer = { type: "ok", rows: [], next: null, limited: false };
    seen.length = 0;
    expect(await ask(port, "GET", `/history?id=box&provider=codex&q=fix%20login&after=${encodeURIComponent(cursor)}`))
      .toEqual({ status: 200, body: { type: "ok", rows: [], next: null, limited: false, ok: true } });
    expect(await ask(port, "GET", "/history?id=box")).toMatchObject({ status: 200, body: { ok: true } });
    expect(seen).toEqual([
      ["history", "box", { provider: "codex", q: "fix login", after: cursor }],
      ["history", "box", { provider: "all", q: "", after: null }],
    ]);
    answer = { type: "version_too_old" };
    expect(await ask(port, "GET", "/history?id=box")).toEqual({ status: 200, body: { type: "version_too_old", ok: false } });
    answer = { type: "bad_request" };
    expect((await ask(port, "GET", "/history?id=box&after=nope")).status).toBe(400);
    expect((await ask(port, "GET", "/history?id=nope-nope")).status).toBe(404);
    seen.length = 0;
    expect((await ask(port, "GET", "/history")).status).toBe(404);
    expect(seen).toEqual([]);
  });

  it("continues an ended session on the device, and passes on that the device can", async () => {
    const origin = `http://127.0.0.1:${port}`;
    answer = { type: "ok", sessionId: "sess", port: 4321, ticket: "remote-ticket" };
    seen.length = 0;
    const adopt = { id: "device", action: "adopt", sessionId: "sess", provider: "claude" };
    expect(await ask(port, "POST", "/workspace", { origin }, JSON.stringify(adopt))).toEqual({
      status: 200, body: { ok: true, type: "ok", sessionId: "sess", ticket: "local-ticket" },
    });
    expect(seen).toEqual([["workspace", "device", adopt]]);
    answer = { type: "workspace_refused", code: "not_attachable", target: { kind: "gone", adoptable: true } };
    expect(await ask(port, "POST", "/workspace", { origin }, JSON.stringify({ ...adopt, action: "open" }))).toEqual({
      status: 200, body: { ...answer, ok: false },
    });
    expect((await ask(port, "POST", "/workspace", { origin }, JSON.stringify({ ...adopt, action: "kill" }))).status).toBe(400);
  });

  it("names a session through the connection layer, with the ids and name as the page sent them", async () => {
    const { device } = await store.add({ alias: "rename-box" });
    const sid = "0b9a2f7e-1c3d-4e5f-8a9b-0c1d2e3f4a5b";
    seen.length = 0;
    answer = { type: "ok", name: "Fix login" };
    expect(await ask(port, "POST", "/session-name", {}, JSON.stringify({ id: device.id, provider: "claude", sessionId: sid, name: "Fix login", extra: "x" })))
      .toEqual({ status: 200, body: { type: "ok", name: "Fix login", ok: true } });
    expect(seen).toEqual([["rename", device.id, { provider: "claude", sessionId: sid, name: "Fix login" }]]);
    answer = { type: "rename_unsupported" };
    expect(await ask(port, "POST", "/session-name", {}, JSON.stringify({ id: device.id, provider: "codex", sessionId: sid, name: null })))
      .toEqual({ status: 200, body: { type: "rename_unsupported", ok: false } });
    // A body that is not a rename is refused before any connection is asked.
    seen.length = 0;
    for (const bad of [{}, { id: device.id }, { id: device.id, sessionId: 5, name: "x" }, { id: device.id, sessionId: sid, name: 5 },
      { id: device.id, sessionId: sid, name: "x".repeat(5000) }, { id: "", sessionId: sid, name: "x" }]) {
      expect((await ask(port, "POST", "/session-name", {}, JSON.stringify(bad))).status, JSON.stringify(bad).slice(0, 40)).toBe(400);
    }
    expect(await ask(port, "POST", "/session-name", {}, "{ nope")).toEqual({ status: 400, body: { ok: false, error: "bad_body" } });
    expect(seen).toEqual([]);
  });

  it("answers 404 for a device it does not have and 400 for an id the link refuses", async () => {
    answer = { type: "not_found" };
    expect((await ask(port, "POST", "/session-name", {}, JSON.stringify({ id: "nope-nope", provider: "claude", sessionId: "s1", name: "x" }))).status).toBe(404);
    answer = { type: "bad_request" };
    expect((await ask(port, "POST", "/session-name", {}, JSON.stringify({ id: "d", provider: "claude", sessionId: "s1", name: "x" }))).status).toBe(400);
  });

  describe("a picture for a device", () => {
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 1)]);
    const post = (path: string, bytes: Buffer): Promise<Answer> => new Promise((resolve_, reject) => {
      const req = request({ host: "127.0.0.1", port, path, method: "POST", headers: { "content-type": "application/octet-stream", "content-length": String(bytes.length) } }, res => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", c => { raw += c; });
        res.on("end", () => { let parsed: any = null; try { parsed = JSON.parse(raw); } catch { /* */ } resolve_({ status: res.statusCode ?? 0, body: parsed }); });
      });
      req.on("error", err => (bytes.length > 20 * 1024 * 1024 ? resolve_({ status: -1, body: String(err) } as any) : reject(err)));
      req.end(bytes);
    });

    it("answers a path with its platform", async () => {
      seen.length = 0;
      answer = { type: "ok", path: "/home/ana/.ccdeck/chat-images/a.png", platform: "linux" };
      expect(await post("/image?id=dev1", PNG)).toEqual({ status: 200, body: { ok: true, path: "/home/ana/.ccdeck/chat-images/a.png", platform: "linux" } });
      expect(seen).toEqual([["image", "dev1", PNG.length]]);
    });

    it("refuses a non-picture (415) and an oversized body (413) without asking the connections", async () => {
      seen.length = 0;
      expect(await post("/image?id=dev1", Buffer.from("not a picture at all"))).toEqual({ status: 415, body: { ok: false, code: "not-image" } });
      const big = Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024)]);
      const r = await post("/image?id=dev1", big);
      expect([413, -1]).toContain(r.status);
      if (r.status === 413) expect(r.body).toEqual({ ok: false, code: "too-large" });
      expect(seen).toEqual([]);
    });

    it("answers an unknown device 404, an old ccdeck 409, and the refusals of the deck there", async () => {
      answer = { type: "not_found" };
      expect(await post("/image?id=nope", PNG)).toEqual({ status: 404, body: { ok: false, code: "not_found" } });
      expect(await post("/image", PNG)).toEqual({ status: 404, body: { ok: false, code: "not_found" } });
      answer = { type: "version_too_old", version: "4.24.41", minimum: "4.24.42" };
      expect(await post("/image?id=d", PNG)).toEqual({ status: 409, body: { type: "version_too_old", version: "4.24.41", minimum: "4.24.42", ok: false, code: "version_too_old" } });
      for (const [code, status] of [["terminal_unavailable", 409], ["engine-unavailable", 409], ["not-image", 415], ["too-large", 413], ["whatever", 502]] as const) {
        answer = { type: "image_refused", code };
        expect(await post("/image?id=d", PNG)).toEqual({ status, body: { ok: false, code: code === "whatever" ? "failed" : code } });
      }
      answer = { type: "image_refused", code: "no_deck" };
      expect(await post("/image?id=d", PNG)).toEqual({ status: 200, body: { ok: false, type: "no_deck", code: "no_deck" } });
      answer = { type: "failed" };
      expect(await post("/image?id=d", PNG)).toEqual({ status: 502, body: { ok: false, code: "failed" } });
    });

    it("answers link failures as 200 with the type, like the workspace route", async () => {
      for (const type of ["unreachable", "auth_failed", "host_key_changed", "no_remote_ccdeck"]) {
        answer = { type };
        expect(await post("/image?id=d", PNG)).toEqual({ status: 200, body: { type, ok: false, code: type } });
      }
      answer = { type: "ok", version: "4.5.0", deckVersion: "4.5.0", sessions: 0 };
    });
  });

  it("installs and starts only a saved device it is named, answering with the type and the link", async () => {
    const { device } = await store.add({ alias: "setup-box" });
    for (const verb of ["install", "start"]) {
      seen.length = 0;
      answer = { type: "install_failed", detail: "npm_missing" };
      expect(await ask(port, "POST", `/${verb}`, {}, JSON.stringify({ id: device.id }))).toEqual({
        status: 200, body: { ok: false, type: "install_failed", detail: "npm_missing", link: { state: "offline", checkedAt: null, last: null } },
      });
      answer = { type: "ok", device: { id: device.id, name: device.name }, sessions: [] };
      expect((await ask(port, "POST", `/${verb}`, {}, JSON.stringify({ id: device.id }))).body).toMatchObject({ ok: true, type: "ok" });
      expect(seen).toEqual([[verb, device], [verb, device]]);
      expect((await ask(port, "POST", `/${verb}`, {}, JSON.stringify({ id: "nobody" }))).status).toBe(404);
      expect((await ask(port, "POST", `/${verb}`, {}, "not json")).status).toBe(400);
    }
    answer = { type: "ok", version: "4.5.0", deckVersion: "4.5.0", sessions: 0 };
  });

  it("hands the page the ssh command and the home folder for a terminal, and nothing it cannot say", async () => {
    const { device } = await store.add({ alias: "term-box" });
    expect(await ask(port, "POST", "/terminal", {}, JSON.stringify({ id: device.id })))
      .toEqual({ status: 200, body: { ok: true, type: "ok", command: "ssh term-box", cwd: "/home/me" } });
    const { device: odd } = await store.add({ alias: "unsayable" });
    expect((await ask(port, "POST", "/terminal", {}, JSON.stringify({ id: odd.id }))).body)
      .toEqual({ ok: false, type: "failed", detail: "terminal_command" });
    expect((await ask(port, "POST", "/terminal", {}, JSON.stringify({ id: "nobody" }))).status).toBe(404);
  });

  it("disconnects a saved device and nothing else", async () => {
    const { device } = await store.add({ alias: "other" });
    seen.length = 0;
    expect(await ask(port, "POST", "/disconnect", {}, JSON.stringify({ id: device.id })))
      .toEqual({ status: 200, body: { ok: true, link: { state: "offline", checkedAt: null, last: null } } });
    expect(seen).toEqual([["disconnect", device]]);
    expect((await ask(port, "POST", "/disconnect", {}, JSON.stringify({ id: "x".repeat(100) }))).status).toBe(404);
  });

  it("offers the ssh config's aliases that no saved device uses, and nothing when it cannot read them", async () => {
    await store.add({ alias: "saved-box" });
    expect(await ask(port, "GET", "/ssh-hosts")).toEqual({ status: 200, body: { ok: true, hosts: ["fresh-box", "nas"] } });
    expect(await ask(port, "GET", "/ssh-hosts-broken")).toEqual({ status: 200, body: { ok: true, hosts: [] } });
  });
});
