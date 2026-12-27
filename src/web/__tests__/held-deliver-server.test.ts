// "Always deliver for this session" on the deck's side (held-deliver.mjs): the
// sessions the person asked for, kept in memory only; GET and POST
// /api/held-deliver and the claim that lets one window press; and a SessionEnd
// that forgets. Nothing here may reach the disk.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-held-deliver-"));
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
const held = await import("../../server/held-deliver.mjs");
// @ts-expect-error — plain .mjs module, no types
const { sseClients, trayClients } = await import("../../server/sse-clients.mjs");
// @ts-expect-error — plain .mjs module, no types
const { pushEvent } = await import("../../server/event-pipeline.mjs");

afterAll(() => rmTempDir(DIR));

/** A page's connection that keeps the frames written to it. */
function fakeClient() {
  const frames: string[] = [];
  return { frames, res: { write: (f: string) => { frames.push(f); return true; }, writableLength: 0, destroy() {}, end() {} } };
}

describe("the module", () => {
  beforeEach(() => held.resetHeldDeliverForTest());
  afterEach(() => { vi.useRealTimers(); sseClients.clear(); trayClients.clear(); });

  it("tells the pages, not the app's tray, with one frame per change", () => {
    const page = fakeClient();
    const tray = fakeClient();
    sseClients.add(page.res);
    sseClients.add(tray.res);
    trayClients.add(tray.res);
    expect(held.setHeldDeliver("s1", true)).toBe(true);
    expect(page.frames).toEqual([`event: held-deliver\ndata: ${JSON.stringify({ sessions: ["s1"] })}\n\n`]);
    expect(tray.frames).toEqual([]);
    // Nothing changed: nothing said.
    expect(held.setHeldDeliver("s1", true)).toBe(false);
    expect(held.setHeldDeliver("gone", false)).toBe(false);
    expect(page.frames).toHaveLength(1);
    held.setHeldDeliver("s1", false);
    expect(page.frames[1]).toBe(`event: held-deliver\ndata: ${JSON.stringify({ sessions: [] })}\n\n`);
  });

  it("keeps a non-empty id of 200 characters at most, and 500 sessions", () => {
    expect(held.setHeldDeliver("", true)).toBe(false);
    expect(held.setHeldDeliver("x".repeat(201), true)).toBe(false);
    expect(held.setHeldDeliver(7 as unknown as string, true)).toBe(false);
    expect(held.heldDeliverSessions()).toEqual([]);
    for (let i = 0; i < 520; i++) held.setHeldDeliver(`s${i}`, true);
    const list = held.heldDeliverSessions();
    expect(list).toHaveLength(500);
    expect(list.at(-1)).toBe("s519");
    expect(list).not.toContain("s0");
  });

  it("a claim is granted once per block while the session is remembered", () => {
    expect(held.claimHeldDeliver("s1", 10)).toEqual({ ok: false, reason: "off" });
    held.setHeldDeliver("s1", true, 0);
    expect(held.claimHeldDeliver("s1", 10)).toEqual({ ok: true });
    expect(held.claimHeldDeliver("s1", 10)).toEqual({ ok: false, reason: "taken" });
    // The next block of the same session is its own claim.
    expect(held.claimHeldDeliver("s1", 11)).toEqual({ ok: true });
    held.setHeldDeliver("s1", false);
    expect(held.claimHeldDeliver("s1", 12)).toEqual({ ok: false, reason: "off" });
  });

  it("never claims the block that stood when the tick was set: only later held messages are pressed", () => {
    // The card that set the tick is answering that block itself. A claim for it
    // would let another window, or the board after Chat's Deliver, press it twice.
    held.setHeldDeliver("s1", true, 1_000);
    expect(held.claimHeldDeliver("s1", 999, 1_001)).toEqual({ ok: false, reason: "before" });
    expect(held.claimHeldDeliver("s1", 1_000, 1_001)).toEqual({ ok: false, reason: "before" });
    expect(held.claimHeldDeliver("s1", 1_002, 1_003)).toEqual({ ok: true });
    // Off and on again: the tick's time is the new one.
    held.setHeldDeliver("s1", false, 2_000);
    held.setHeldDeliver("s1", true, 3_000);
    expect(held.claimHeldDeliver("s1", 2_500, 3_001)).toEqual({ ok: false, reason: "before" });
    expect(held.claimHeldDeliver("s1", 3_500, 3_501)).toEqual({ ok: true });
  });

  it("a claim lapses after CLAIM_MS, so a window that died does not block for ever", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    held.setHeldDeliver("s1", true, 0);
    expect(held.claimHeldDeliver("s1", 5).ok).toBe(true);
    vi.setSystemTime(1_000_000 + held.CLAIM_MS - 1);
    expect(held.claimHeldDeliver("s1", 5)).toEqual({ ok: false, reason: "taken" });
    vi.setSystemTime(1_000_000 + held.CLAIM_MS + 1);
    expect(held.claimHeldDeliver("s1", 5).ok).toBe(true);
  });

  it("forgets the claims with the session, and keeps the map bounded", () => {
    held.setHeldDeliver("s1", true, 0);
    held.claimHeldDeliver("s1", 1);
    held.setHeldDeliver("s1", false, 0);
    held.setHeldDeliver("s1", true, 0);
    expect(held.claimHeldDeliver("s1", 1).ok).toBe(true);
    for (let i = 0; i < 2000; i++) held.claimHeldDeliver("s1", 100 + i);
    expect(held.claimCount()).toBeLessThanOrEqual(500);
  });

  it("forgetHeldDeliver forgets one session, tells the pages, and is silent for an unknown one", () => {
    const page = fakeClient();
    sseClients.add(page.res);
    held.setHeldDeliver("a", true);
    held.setHeldDeliver("b", true);
    page.frames.length = 0;
    held.forgetHeldDeliver("nope");
    expect(page.frames).toEqual([]);
    held.forgetHeldDeliver("a");
    expect(held.heldDeliverSessions()).toEqual(["b"]);
    expect(page.frames).toEqual([`event: held-deliver\ndata: ${JSON.stringify({ sessions: ["b"] })}\n\n`]);
  });

  it("a SessionEnd forgets that session, a replayed one does not, other events do not", () => {
    held.setHeldDeliver("end-me", true);
    held.setHeldDeliver("other", true);
    pushEvent({ hook_event_name: "Stop", session_id: "end-me" }, "hook");
    expect(held.heldDeliverSessions()).toEqual(["end-me", "other"]);
    pushEvent({ hook_event_name: "SessionEnd", session_id: "end-me" }, "hook", { replay: true });
    expect(held.heldDeliverSessions()).toEqual(["end-me", "other"]);
    pushEvent({ hook_event_name: "SessionEnd", session_id: "end-me" }, "hook");
    expect(held.heldDeliverSessions()).toEqual(["other"]);
  });

  it("writes nothing to disk: no file module, and a data folder that stays as it was", () => {
    const source = readFileSync(join(__dirname, "../../server/held-deliver.mjs"), "utf8");
    expect(source).not.toMatch(/from\s+["'](node:)?(fs|fs\/promises)["']/);
    expect(source).not.toMatch(/deck-prefs|list-marks|writeFile|appendFile|localStorage/);
    const list = () => readdirSync(DIR, { recursive: true }).map(String).sort();
    const before = list();
    held.setHeldDeliver("s1", true);
    held.claimHeldDeliver("s1", 1);
    held.forgetHeldDeliver("s1");
    expect(list()).toEqual(before);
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

describe("the routes, on a real deck", () => {
  let server: Server;
  let port = 0;
  beforeAll(async () => {
    server = await startServer({ port: 0, host: "127.0.0.1", persist: null, codex: false });
    port = (server.address() as AddressInfo).port;
  });
  beforeEach(() => held.resetHeldDeliverForTest());
  afterAll(async () => { await new Promise<void>(done => { server.closeAllConnections?.(); server.close(() => done()); }); });

  const token = () => ({ "x-ccdeck-token": hookToken() as string });
  const page = () => ({ host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" });
  const pagePost = () => ({ ...page(), origin: `http://127.0.0.1:${port}`, "content-type": "application/json" });
  const post = (path: string, b: unknown, h: Record<string, string> = pagePost()) =>
    ask(port, "POST", path, h, typeof b === "string" ? b : JSON.stringify(b));

  it("is a guarded read", () => {
    expect(GUARDED_READS.has("/api/held-deliver")).toBe(true);
  });

  it("answers the deck's page and a caller with the token, and no stranger", async () => {
    expect((await ask(port, "GET", "/api/held-deliver", page())).body).toEqual({ ok: true, sessions: [] });
    expect((await ask(port, "GET", "/api/held-deliver", token())).status).toBe(200);
    expect((await ask(port, "GET", "/api/held-deliver", { host: `127.0.0.1:${port}` })).status).toBe(401);
  });

  it("turns a session on and off, and reads it back", async () => {
    expect((await post("/api/held-deliver", { sessionId: "s1", on: true })).body).toEqual({ ok: true, sessions: ["s1"] });
    expect((await ask(port, "GET", "/api/held-deliver", page())).body.sessions).toEqual(["s1"]);
    expect((await post("/api/held-deliver", { sessionId: "s1", on: false })).body).toEqual({ ok: true, sessions: [] });
  });

  it("refuses a foreign Origin and a stranger, and changes nothing", async () => {
    const foreign = { host: `127.0.0.1:${port}`, origin: "https://evil.example", "sec-fetch-site": "cross-site", "content-type": "application/json" };
    expect((await post("/api/held-deliver", { sessionId: "evil", on: true }, foreign)).status).toBe(403);
    expect((await post("/api/held-deliver/claim", { sessionId: "evil", since: 1 }, foreign)).status).toBe(403);
    expect((await post("/api/held-deliver", { sessionId: "evil", on: true }, { host: `127.0.0.1:${port}` })).status).toBe(401);
    expect(held.heldDeliverSessions()).toEqual([]);
  });

  it("answers 400 for a bad body", async () => {
    for (const b of [{ sessionId: "", on: true }, { sessionId: "s", on: "yes" }, { on: true }, { sessionId: "x".repeat(201), on: true }, "{ nope", "[1]"]) {
      expect((await post("/api/held-deliver", b)).status).toBe(400);
    }
    for (const b of [{ sessionId: "s" }, { sessionId: "s", since: "1" }, { since: 1 }, "{ nope"]) {
      expect((await post("/api/held-deliver/claim", b)).status).toBe(400);
    }
  });

  it("409 before for the block that stood when the tick was set", async () => {
    const standing = Date.now() - 1;
    await post("/api/held-deliver", { sessionId: "s1", on: true });
    expect(await post("/api/held-deliver/claim", { sessionId: "s1", since: standing })).toEqual({ status: 409, body: { ok: false, reason: "before" } });
  });

  it("grants a claim once (200), then 409 taken; 409 off when the session is not remembered", async () => {
    // A block that came after the tick (its time is the deck's receipt of it).
    const later = Date.now() + 60_000;
    const claim = (since = later) => post("/api/held-deliver/claim", { sessionId: "s1", since });
    expect(await claim()).toEqual({ status: 409, body: { ok: false, reason: "off" } });
    await post("/api/held-deliver", { sessionId: "s1", on: true });
    expect(await claim()).toEqual({ status: 200, body: { ok: true } });
    expect(await claim()).toEqual({ status: 409, body: { ok: false, reason: "taken" } });
    expect((await claim(later + 1)).status).toBe(200);
  });
});
