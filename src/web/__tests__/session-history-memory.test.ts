// The history reader remembers what it found in each transcript, answers the
// first page before the scan ends, and never lets a pile of probes hide sessions.
import { afterEach, describe, expect, it } from "vitest";
import { appendFile, mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSessionHistoryReader, handleSessionHistory } from "../../server/session-history.mjs";

const temp: string[] = [];
afterEach(async () => { await Promise.all(temp.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

const uuid = (kind: number, n: number) => `${kind.toString(16).padStart(2, "0")}${n.toString(16).padStart(6, "0")}-31a3-4b01-8a90-16c4015729bc`;
const user = (id: string, cwd: string, content: string, extra: object = {}) =>
  ({ type: "user", sessionId: id, cwd, message: { role: "user", content }, ...extra });
const lines = (...rows: object[]) => rows.map(r => JSON.stringify(r)).join("\n") + "\n";
const probeBody = (id: string, cwd: string) => lines(
  user(id, cwd, "<command-name>/usage</command-name>\n<command-message>usage</command-message>\n<command-args></command-args>", { entrypoint: "sdk-cli" }),
  user(id, cwd, "<local-command-stdout>Current session: 3% used</local-command-stdout>", { entrypoint: "sdk-cli" }));

async function world(realCount: number, extra: { onOpen?: (path: string) => Promise<void> | void; maxProbes?: number } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ccdeck-memory-")));
  temp.push(root);
  const claudeRoot = join(root, "projects"), dir = join(claudeRoot, "-work-shop"), cwd = join(root, "work", "shop");
  await mkdir(dir, { recursive: true }); await mkdir(cwd, { recursive: true });
  const base = 2_000_000;
  const put = async (id: string, body: string, mtime: number) => {
    const path = join(dir, `${id}.jsonl`);
    await writeFile(path, body); await utimes(path, mtime, mtime);
    return path;
  };
  const real: string[] = [], paths: string[] = [];
  for (let n = 0; n < realCount; n++) {
    const id = uuid(2, n);
    real.push(id);
    paths.push(await put(id, lines(user(id, cwd, `Chore number ${n}`, { entrypoint: "cli" })), base - n * 10));
  }
  const opened: string[] = [];
  let clock = 0;
  const read = createSessionHistoryReader({
    selection: async () => null, claudeRoots: () => [claudeRoot], activeClaude: () => claudeRoot,
    now: () => clock, maxProbes: extra.maxProbes,
    onOpen: async (path: string) => { opened.push(path); await extra.onOpen?.(path); },
  });
  const expire = () => { clock += 60_000; };
  return { read, real, paths, opened, expire, put, dir, cwd, base };
}

async function list(read: any, query = "") {
  const res = { status: 0, body: undefined as any, writeHead(s: number) { this.status = s; }, end(raw: string) { this.body = JSON.parse(raw); } };
  await handleSessionHistory({ socket: { remoteAddress: "127.0.0.1" } }, res, new URL(`http://localhost/?${query}`), { read, check: async () => ({ isDirectory: () => true }) });
  return res.body;
}
async function pages(read: any, query = "") {
  const ids: string[] = [];
  let page = await list(read, query);
  for (let guard = 0; guard < 50; guard++) {
    ids.push(...page.rows.map((r: { id: string }) => r.id));
    if (!page.next) break;
    page = await list(read, `${query}${query ? "&" : ""}after=${encodeURIComponent(page.next)}`);
  }
  return ids;
}

describe("session history memory", () => {
  it("does not open unchanged files on the next scan", async () => {
    const w = await world(40);
    const a = await w.read();
    expect(a.rows).toHaveLength(40);
    expect(w.opened).toHaveLength(40);
    w.expire();
    const b = await w.read();
    expect(w.opened).toHaveLength(40);
    expect(b.rows).toEqual(a.rows);
  });

  it("reads a file again when its size or its mtime changed, and only that file", async () => {
    const w = await world(10);
    await w.read();
    await appendFile(w.paths[2], lines({ type: "ai-title", sessionId: w.real[2], aiTitle: "Renamed by size" }));
    await utimes(w.paths[2], w.base - 20, w.base - 20);
    await utimes(w.paths[5], w.base + 77, w.base + 77);
    w.opened.length = 0; w.expire();
    const b = await w.read();
    expect(w.opened.sort()).toEqual([w.paths[2], w.paths[5]].sort());
    expect(b.rows.find((r: { id: string }) => r.id === w.real[2])?.title).toBe("Renamed by size");
    expect(b.rows[0].id).toBe(w.real[5]);
    expect(b.rows[0].updatedAt).toBe((w.base + 77) * 1000);
  });

  it("reads a new file and forgets a deleted one", async () => {
    const w = await world(10);
    await w.read();
    await rm(w.paths[3]);
    const fresh = uuid(4, 1);
    const freshPath = await w.put(fresh, lines(user(fresh, w.cwd, "Brand new", { entrypoint: "cli" })), w.base + 500);
    w.opened.length = 0; w.expire();
    const b = await w.read();
    expect(w.opened).toEqual([freshPath]);
    expect(b.rows).toHaveLength(10);
    expect(b.rows.some((r: { id: string }) => r.id === w.real[3])).toBe(false);
    expect(b.rows[0].id).toBe(fresh);
  });

  it("never opens a known probe again", async () => {
    const w = await world(5);
    const probes: string[] = [];
    for (let n = 0; n < 30; n++) probes.push(await w.put(uuid(1, n), probeBody(uuid(1, n), w.cwd), w.base + 1000 + n));
    const a = await w.read();
    expect(a.rows).toHaveLength(5);
    expect(probes.every(p => w.opened.includes(p))).toBe(true);
    w.opened.length = 0; w.expire();
    const b = await w.read();
    expect(w.opened).toEqual([]);
    expect(b.rows).toEqual(a.rows);
  });

  it("still lists real sessions on a cold scan under 10,000 newer probes", async () => {
    const w = await world(40);
    for (let n = 0; n < 10_000; n++) await w.put(uuid(1, n), probeBody(uuid(1, n), w.cwd), w.base + 1000 + n);
    const a = await w.read();
    expect(a.limited).toBe(false);
    expect(a.rows.map((r: { id: string }) => r.id)).toEqual(w.real);
    w.opened.length = 0; w.expire();
    expect((await w.read()).rows).toHaveLength(40);
    expect(w.opened).toEqual([]);
  }, 60_000);

  it("answers the first page while the scan is still running, but a search waits for all of it", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let count = 0;
    const w = await world(120, { onOpen: async () => { if (++count > 60) await gate; } });
    const early = await list(w.read);
    expect(early.rows.map((r: { id: string }) => r.id)).toEqual(w.real.slice(0, 30));
    expect(early.next).not.toBeNull();
    expect(count).toBeLessThan(120);
    let searched = false;
    const search = list(w.read, "q=chore").then(body => { searched = true; return body; });
    const older = list(w.read, `after=${encodeURIComponent(early.next)}`).then(body => { searched = true; return body; });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(searched).toBe(false);
    release();
    expect((await search).rows).toHaveLength(30);
    expect((await older).rows.map((r: { id: string }) => r.id)).toEqual(w.real.slice(30, 60));
    // One scan served all three requests.
    expect(w.opened).toHaveLength(120);
  });

  it("gives the same pages with and without the early first page", async () => {
    const w = await world(95);
    const plain = Object.assign(() => w.read(), {});
    const withEarly = await pages(w.read);
    w.expire();
    const withoutEarly = await pages(plain);
    expect(withEarly).toEqual(w.real);
    expect(withoutEarly).toEqual(w.real);
    expect(await pages(w.read, "q=number%201")).toEqual(await pages(plain, "q=number%201"));
  });
});
