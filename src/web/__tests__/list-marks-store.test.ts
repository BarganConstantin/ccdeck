// The Sessions list's marks, kept by the deck (list-marks.mjs): the store's
// merge rules, and GET and POST /api/list-marks on a real deck behind the same
// gates as /api/prefs.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-list-marks-"));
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
const store = await import("../../server/list-marks.mjs");

const PIN = "agent-dag.listPinned";
const HIDE = "agent-dag.listHidden";
const SEEN = "agent-dag.sessionsSeen";
const UNPIN = "agent-dag.listUnpinned";
let n = 0;
const fresh = () => ({ path: join(DIR, `case-${++n}`, "list-marks.json") });

beforeEach(() => store.resetListMarksForTest());
afterAll(() => rmTempDir(DIR));

describe("the store", () => {
  it("holds nothing until written: every key null, rev 0", async () => {
    const o = fresh();
    expect(await store.readListMarks(o)).toEqual({ rev: 0, epoch: expect.stringMatching(/^[0-9a-f]{16}$/), marks: { [PIN]: null, [UNPIN]: null, [HIDE]: null, [SEEN]: null, "agent-dag.listPinnedRemote": null } });
  });

  it("materializes each key in the shape the page stores, pins oldest first", async () => {
    const o = fresh();
    await store.writeListMarks(PIN, [{ id: "b", on: true, at: 20 }, { id: "a", on: true, at: 10 }], o);
    await store.writeListMarks(HIDE, [{ id: "h", on: true, at: 5, data: 7 }], o);
    await store.writeListMarks(SEEN, [{ id: "s", on: true, at: 9, data: 1234 }], o);
    await store.writeListMarks(UNPIN, [{ id: "u", on: true, at: 3 }], o);
    const { marks, rev } = await store.readListMarks(o);
    expect(rev).toBe(4);
    expect(marks).toEqual({ [PIN]: ["a", "b"], [HIDE]: [["h", 7]], [SEEN]: { s: 1234 }, [UNPIN]: { u: 3 }, "agent-dag.listPinnedRemote": null });
  });

  it("keeps the newer change per id, and a tie goes to off", async () => {
    const o = fresh();
    await store.writeListMarks(PIN, [{ id: "a", on: true, at: 10 }], o);
    // Older than what is held: not kept, rev stays.
    const stale = await store.writeListMarks(PIN, [{ id: "a", on: false, at: 5 }], o);
    expect(stale).toMatchObject({ rev: 1, changed: false, value: ["a"] });
    // A tie: off wins.
    expect((await store.writeListMarks(PIN, [{ id: "a", on: false, at: 10 }], o)).value).toEqual([]);
    // ...and on does not win a tie against off.
    expect((await store.writeListMarks(PIN, [{ id: "a", on: true, at: 10 }], o)).changed).toBe(false);
  });

  it("stamps its own clock when `at` is left out, never behind the entry's last stamp, and cuts an explicit one to now", async () => {
    const o = fresh();
    await store.writeListMarks(PIN, [{ id: "a", on: true }], { ...o, now: 100 });
    // Same millisecond: still an unpin that lands.
    expect((await store.writeListMarks(PIN, [{ id: "a", on: false }], { ...o, now: 100 })).value).toEqual([]);
    await store.writeListMarks(PIN, [{ id: "z", on: true, at: 9e15 }], { ...o, now: 500 });
    const raw = JSON.parse(readFileSync(o.path, "utf8"));
    expect(raw.entries[PIN].z.at).toBe(500);
  });

  it("a legacy pin seeded late does not undo an unpin, and a browser's pins are added to the deck's (union)", async () => {
    const o = fresh();
    await store.writeListMarks(PIN, [{ id: "x", on: true }], { ...o, now: 1000 });
    await store.writeListMarks(PIN, [{ id: "x", on: false }], { ...o, now: 2000 });
    // A browser still holding pin x seeds it with its list place as the time.
    const seeded = await store.writeListMarks(PIN, [{ id: "x", on: true, at: 0 }, { id: "y", on: true, at: 1 }], { ...o, now: 3000 });
    expect(seeded.value).toEqual(["y"]);
  });

  it("seen keeps the larger time per id, never lowers it and has no tombstones", async () => {
    const o = fresh();
    await store.writeListMarks(SEEN, [{ id: "s", data: 500 }], { ...o, now: 9000 });
    expect((await store.writeListMarks(SEEN, [{ id: "s", data: 300 }], o)).changed).toBe(false);
    expect((await store.writeListMarks(SEEN, [{ id: "s", on: false }], o)).changed).toBe(false);
    expect((await store.writeListMarks(SEEN, [{ id: "s", value: 800 }, { id: "t", on: true, data: 1 }], { ...o, now: 9000 })).value).toEqual({ s: 800, t: 1 });
  });

  it("a hide takes its since from data (number or { since }) or the deck's now", async () => {
    const o = fresh();
    const v = (await store.writeListMarks(HIDE, [{ id: "a", on: true, data: { since: 40 } }, { id: "b", on: true, data: 41 }, { id: "c", on: true }], { ...o, now: 1000 })).value;
    expect(v).toEqual([["a", 40], ["b", 41], ["c", 1000]]);
  });

  it("an unpin through the deck gives the session the page's grace entry at the deck's time", async () => {
    const o = fresh();
    await store.writeListMarks(PIN, [{ id: "a", on: true }, { id: "b", on: true }], { ...o, now: 100 });
    const r = await store.writeListMarks(PIN, [{ id: "a", on: false }], { ...o, now: 200 });
    expect(r.also).toEqual([{ key: UNPIN, value: { a: 200 } }]);
    expect((await store.readListMarks(o)).marks[UNPIN]).toEqual({ a: 200 });
  });

  it("persists and reloads, and reads a damaged file as no marks", async () => {
    const o = fresh();
    await store.writeListMarks(PIN, [{ id: "a", on: true, at: 1 }], o);
    store.resetListMarksForTest();
    expect(await store.readListMarks(o)).toMatchObject({ rev: 1, marks: { [PIN]: ["a"] } });
    expect(JSON.parse(readFileSync(o.path, "utf8")).version).toBe(2);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(o.path, "{ not json");
    store.resetListMarksForTest();
    expect((await store.readListMarks(o)).rev).toBe(0);
  });

  it("refuses a bad key, a bad change and too many bytes", async () => {
    const o = fresh();
    const bad = async (key: unknown, changes: unknown) => store.writeListMarks(key, changes, o).catch((e: any) => e.reason);
    expect(await bad("agent-dag.other", [{ id: "a", on: true }])).toBe("bad_key");
    expect(await bad(PIN, "a")).toBe("bad_value");
    expect(await bad(PIN, [])).toBe("bad_value");
    expect(await bad(PIN, [{ id: "", on: true }])).toBe("bad_value");
    expect(await bad(PIN, [{ id: "a", on: "yes" }])).toBe("bad_value");
    expect(await bad(PIN, [{ id: "a", on: true, at: "1" }])).toBe("bad_value");
    expect(await bad(PIN, [{ id: "a", on: true, data: NaN }])).toBe("bad_value");
    expect(await bad(PIN, [{ id: "x".repeat(70_000), on: true }])).toBe("too_large");
    expect((await store.readListMarks(o)).rev).toBe(0);
  });

  it("refuses an id every object already has (__proto__, constructor…) and skips one found in the file", async () => {
    const o = fresh();
    const bad = async (changes: unknown) => store.writeListMarks(PIN, changes, o).catch((e: any) => e.reason);
    for (const id of ["__proto__", "constructor", "toString", "hasOwnProperty"]) expect(await bad([{ id, on: true }])).toBe("bad_value");
    expect((await store.readListMarks(o)).rev).toBe(0);
    // Straight through the merge, too: the map has no prototype to reach.
    const next = store.applyChanges({}, [{ id: "__proto__", on: true, at: 1 }, { id: "a", on: true, at: 2 }], 10).entries;
    expect(Object.keys(next)).toEqual(["a"]);
    expect(Object.getPrototypeOf(next)).toBeNull();
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const { dirname } = await import("node:path");
    mkdirSync(dirname(o.path), { recursive: true });
    writeFileSync(o.path, `{"version":2,"rev":3,"entries":{"${PIN}":{"__proto__":{"on":true,"at":1},"constructor":{"on":true,"at":2},"a":{"on":true,"at":3}}}}`);
    store.resetListMarksForTest();
    expect((await store.readListMarks(o)).marks[PIN]).toEqual(["a"]);
    expect(({} as any).on).toBeUndefined();
  });

  it("names its file with an epoch kept across writes and reloads; a file that is gone starts rev 0 under a new one", async () => {
    const o = fresh();
    const first = await store.readListMarks(o);
    await store.writeListMarks(PIN, [{ id: "a", on: true, at: 1 }], o);
    expect((await store.readListMarks(o)).epoch).toBe(first.epoch);
    store.resetListMarksForTest();
    expect(await store.readListMarks(o)).toMatchObject({ rev: 1, epoch: first.epoch });
    const { rmSync } = await import("node:fs");
    rmSync(o.path);
    store.resetListMarksForTest();
    const lost = await store.readListMarks(o);
    expect(lost.rev).toBe(0);
    expect(lost.epoch).not.toBe(first.epoch);
  });

  it("keeps a bounded map: the oldest tombstones go first", async () => {
    const changes = Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, on: false, at: i + 1 }));
    const next = store.applyChanges({ keep: { on: true, at: 1 } }, changes, 100).entries;
    expect(Object.keys(next)).toHaveLength(11);
    const many: Record<string, { on: boolean; at: number }> = {};
    for (let i = 0; i < store.LIST_MARKS_ENTRY_CAP; i++) many[`m${i}`] = { on: true, at: 50 + i };
    const trimmed = store.applyChanges(many, [{ id: "gone", on: false, at: 1 }, { id: "newest", on: true, at: 99 }], 100).entries;
    expect(Object.keys(trimmed)).toHaveLength(store.LIST_MARKS_ENTRY_CAP);
    expect(trimmed.gone).toBeUndefined();
    expect(trimmed.newest).toBeDefined();
  });

  it("changes nothing in memory when the write fails", async () => {
    const o = fresh();
    await store.writeListMarks(PIN, [{ id: "a", on: true, at: 1 }], o);
    await expect(store.writeListMarks(PIN, [{ id: "b", on: true, at: 2 }], { ...o, writeFile: async () => { throw new Error("x"); } })).rejects.toThrow();
    expect(await store.readListMarks(o)).toMatchObject({ rev: 1, marks: { [PIN]: ["a"] } });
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
  afterAll(async () => { await new Promise<void>(done => { server.closeAllConnections?.(); server.close(() => done()); }); });

  const token = () => ({ "x-ccdeck-token": hookToken() as string });
  const page = () => ({ host: `127.0.0.1:${port}`, "sec-fetch-site": "same-origin" });
  const pagePost = () => ({ ...page(), origin: `http://127.0.0.1:${port}`, "content-type": "application/json" });
  const post = (b: unknown, h = pagePost()) => ask(port, "POST", "/api/list-marks", h, typeof b === "string" ? b : JSON.stringify(b));

  it("is a guarded read, like /api/prefs", () => {
    expect(GUARDED_READS.has("/api/list-marks")).toBe(true);
    expect(GUARDED_READS.has("/api/prefs")).toBe(true);
  });

  it("answers the deck's page and a caller with the token, and no stranger", async () => {
    expect((await ask(port, "GET", "/api/list-marks", page())).body).toMatchObject({ ok: true, marks: { [PIN]: null } });
    expect((await ask(port, "GET", "/api/list-marks", token())).status).toBe(200);
    expect((await ask(port, "GET", "/api/list-marks", { host: `127.0.0.1:${port}` })).status).toBe(401);
    expect((await ask(port, "POST", "/api/list-marks", { host: `127.0.0.1:${port}` }, "{}")).status).toBe(401);
  });

  it("refuses a foreign Origin, as /api/prefs does", async () => {
    const foreign = { host: `127.0.0.1:${port}`, origin: "https://evil.example", "sec-fetch-site": "cross-site", "content-type": "application/json" };
    expect((await post({ key: PIN, changes: [{ id: "evil", on: true }] }, foreign)).status).toBe(403);
    expect((await ask(port, "GET", "/api/list-marks", { host: `127.0.0.1:${port}`, origin: "https://evil.example", "sec-fetch-site": "cross-site" })).status).toBe(401);
    expect((await ask(port, "GET", "/api/list-marks", page())).body.marks[PIN]).toBeNull();
  });

  it("writes and reads back, from the page and from the token, moving rev", async () => {
    const a = await post({ key: PIN, changes: [{ id: "s1", on: true }] });
    expect(a).toMatchObject({ status: 200, body: { ok: true, rev: 1, value: ["s1"] } });
    const b = await post({ key: PIN, changes: [{ id: "s2", on: true }] }, { ...token(), "content-type": "application/json" } as any);
    expect(b.body).toMatchObject({ ok: true, rev: 2, value: ["s1", "s2"] });
    expect((await ask(port, "GET", "/api/list-marks", token())).body).toMatchObject({ rev: 2, marks: { [PIN]: ["s1", "s2"] } });
    const c = await post({ key: PIN, changes: [{ id: "s1", on: false }] });
    expect(c.body).toMatchObject({ rev: 3, value: ["s2"] });
    // Every answer names the file, the same one each time.
    expect(a.body.epoch).toMatch(/^[0-9a-f]{16}$/);
    expect([b.body.epoch, c.body.epoch, (await ask(port, "GET", "/api/list-marks", token())).body.epoch]).toEqual([a.body.epoch, a.body.epoch, a.body.epoch]);
  });

  it("answers 400 for a bad key, a bad shape and a body that is not JSON", async () => {
    expect(await post({ key: "agent-dag.tourSeen", changes: [{ id: "a", on: true }] })).toEqual({ status: 400, body: { ok: false, reason: "bad_key" } });
    expect(await post({ key: PIN, changes: { a: true } })).toEqual({ status: 400, body: { ok: false, reason: "bad_value" } });
    expect(await post({ key: HIDE, changes: [{ id: "a", on: true, data: "x" }] })).toEqual({ status: 400, body: { ok: false, reason: "bad_value" } });
    expect((await post("{ nope")).status).toBe(400);
    expect((await post("[1]")).status).toBe(400);
  });

  it("answers 413 for more than 64 KB", async () => {
    const r = await post({ key: PIN, changes: [{ id: "x".repeat(70_000), on: true }] });
    expect(r.status).toBe(413);
  });
});
