// The deck's own `claude --print /usage` polls leave one tiny transcript each.
// They must not show up as rows, must not push real sessions out of the scan,
// and must never be touched on disk.
import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { createSessionHistoryReader, handleSessionHistory, isQuotaProbe } from "../../server/session-history.mjs";

const temp: string[] = [];
afterEach(async () => { await Promise.all(temp.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

const uuid = (kind: number, n: number) => `${kind.toString(16).padStart(2, "0")}${n.toString(16).padStart(6, "0")}-31a3-4b01-8a90-16c4015729bc`;
const WRAPPER = "<command-name>/usage</command-name>\n<command-message>usage</command-message>\n<command-args></command-args>";
const OUTPUT = "<local-command-stdout>Current session: 3% used</local-command-stdout>";
const user = (id: string, cwd: string, content: string, extra: object = {}) =>
  ({ type: "user", sessionId: id, cwd, message: { role: "user", content }, ...extra });
const lines = (...rows: object[]) => rows.map(r => JSON.stringify(r)).join("\n") + "\n";
const probeRows = (id: string, cwd: string) => [
  user(id, cwd, "<local-command-caveat>Caveat</local-command-caveat>", { isMeta: true, entrypoint: "sdk-cli" }),
  user(id, cwd, WRAPPER, { entrypoint: "sdk-cli" }),
  user(id, cwd, OUTPUT, { entrypoint: "sdk-cli" }),
];

// Small bounds keep these tests fast on every OS; the shipped bounds are 2000 rows and 8000 probes.
const MAX_FILES = 60, PROBES = 120;

async function world() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ccdeck-probes-")));
  temp.push(root);
  const claudeRoot = join(root, "claude", "projects");
  const deckDir = join(claudeRoot, "-app-deck");
  const otherDir = join(claudeRoot, "-work-shop");
  const deckCwd = join(root, "app", "deck"), shopCwd = join(root, "work", "shop");
  for (const d of [deckDir, otherDir, deckCwd, shopCwd]) await mkdir(d, { recursive: true });
  const old = 1_000_000; // probes are newer than every real session
  const put = async (dir: string, id: string, body: string, mtime: number) => {
    const path = join(dir, `${id}.jsonl`);
    await writeFile(path, body);
    await utimes(path, mtime, mtime);
    return path;
  };
  const probes: string[] = [];
  for (let n = 0; n < PROBES; n++) probes.push(await put(deckDir, uuid(1, n), lines(...probeRows(uuid(1, n), deckCwd)), old + 10_000 + n));
  const real = {
    deckTyped: uuid(2, 1), shopTyped: uuid(2, 2), interactive: uuid(2, 3), printWithAnswer: uuid(2, 4),
  };
  await put(deckDir, real.deckTyped, lines(user(real.deckTyped, deckCwd, "Fix the bundled app icon", { entrypoint: "cli" })), old + 500);
  await put(otherDir, real.shopTyped, lines(user(real.shopTyped, shopCwd, "Order more printer paper", { entrypoint: "cli" })), old + 400);
  // A person's own /usage in an interactive session is theirs to find.
  await put(deckDir, real.interactive, lines(...probeRows(real.interactive, deckCwd).map(r => ({ ...r, entrypoint: "cli" }))), old + 300);
  // A print run that also got an answer is a conversation.
  await put(deckDir, real.printWithAnswer, lines(...probeRows(real.printWithAnswer, deckCwd),
    { type: "assistant", sessionId: real.printWithAnswer, cwd: deckCwd, entrypoint: "sdk-cli", message: { role: "assistant", content: "hi" } }), old + 200);
  const bulk: string[] = [];
  for (let n = 0; n < 40; n++) {
    const id = uuid(3, n);
    bulk.push(id);
    await put(otherDir, id, lines(user(id, shopCwd, `Chore number ${n}`, { entrypoint: "cli" })), old + 100 + n);
  }
  const read = createSessionHistoryReader({
    selection: async () => null, claudeRoots: () => [claudeRoot], activeClaude: () => claudeRoot, maxFiles: MAX_FILES,
  });
  return { read, probes, real, bulk, deckDir };
}

async function list(read: any, query = "") {
  const res = { status: 0, body: undefined as any, writeHead(s: number) { this.status = s; }, end(raw: string) { this.body = JSON.parse(raw); } };
  await handleSessionHistory({ socket: { remoteAddress: "127.0.0.1" } }, res, new URL(`http://localhost/?${query}`), { read, check: async () => ({ isDirectory: () => true }) });
  return res.body;
}

async function digest(dir: string) {
  const h = createHash("sha256");
  for (const name of (await readdir(dir)).sort()) {
    h.update(name).update(await readFile(join(dir, name))).update(String((await stat(join(dir, name))).mtimeMs));
  }
  return h.digest("hex");
}

describe("internal quota probes in session history", () => {
  it("shows only real sessions among more old probes than the file bound, with search and Load older intact", async () => {
    const w = await world();
    const before = await digest(w.deckDir);
    const first = await list(w.read);
    expect(first.ok).toBe(true);
    expect(first.limited).toBe(false);
    const ids: string[] = [];
    let page = first;
    for (let guard = 0; guard < 10; guard++) {
      ids.push(...page.rows.map((r: { id: string }) => r.id));
      if (!page.next) break;
      expect(page.rows).toHaveLength(30);
      page = await list(w.read, `after=${encodeURIComponent(page.next)}`);
    }
    // 4 named real sessions + 40 bulk, newest first, no repeats, no probes.
    expect(ids).toHaveLength(44);
    expect(new Set(ids).size).toBe(44);
    expect(ids.slice(0, 4)).toEqual([w.real.deckTyped, w.real.shopTyped, w.real.interactive, w.real.printWithAnswer]);
    expect(ids.some(id => id.startsWith("01"))).toBe(false);
    const titles = first.rows.map((r: { title: string }) => r.title);
    expect(titles.slice(0, 2)).toEqual(["Fix the bundled app icon", "Order more printer paper"]);
    // The user-run /usage and the answered print run fall back to the folder name.
    expect(titles.slice(2, 4)).toEqual(["deck", "deck"]);
    // Search sees them too, and nothing else called "deck".
    const found = await list(w.read, "q=deck");
    expect(found.rows.map((r: { id: string }) => r.id)).toEqual([w.real.deckTyped, w.real.interactive, w.real.printWithAnswer]);
    expect((await list(w.read, "q=printer")).rows).toHaveLength(1);
    // Files stay exactly as they were.
    expect(await digest(w.deckDir)).toBe(before);
    expect(await readdir(w.deckDir)).toHaveLength(PROBES + 3);
  });

  it("reports a limited scan once the probe bound is hit, and still returns what it found", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "ccdeck-probes-")));
    temp.push(root);
    const dir = join(root, "projects", "-x"), cwd = join(root, "x");
    await mkdir(dir, { recursive: true }); await mkdir(cwd, { recursive: true });
    const body = (id: string) => lines(...probeRows(id, cwd));
    for (let n = 0; n < 50; n++) {
      const path = join(dir, `${uuid(1, n)}.jsonl`);
      await writeFile(path, body(uuid(1, n)));
      await utimes(path, 1_000_000 + n, 1_000_000 + n);
    }
    const realId = uuid(2, 1), realPath = join(dir, `${realId}.jsonl`);
    await writeFile(realPath, lines(user(realId, cwd, "Fix the bundled app icon", { entrypoint: "cli" })));
    await utimes(realPath, 2_000_000, 2_000_000);
    const reader = (maxProbes: number) => createSessionHistoryReader({ selection: async () => null, claudeRoots: () => [join(root, "projects")], activeClaude: () => join(root, "projects"), maxProbes });
    const result = await reader(40)();
    expect(result.rows.map((r: { id: string }) => r.id)).toEqual([realId]);
    expect(result.limited).toBe(true);
    // A bound above the pile reads it all and is not limited.
    const all = await reader(51)();
    expect(all.rows.map((r: { id: string }) => r.id)).toEqual([realId]);
    expect(all.limited).toBe(false);
  });
});

describe("isQuotaProbe", () => {
  const id = uuid(1, 1), cwd = "/a/deck";
  it("accepts only a print-run /usage with no answer, name or title", () => {
    expect(isQuotaProbe(probeRows(id, cwd), id)).toBe(true);
    expect(isQuotaProbe([...probeRows(id, cwd), { type: "assistant", sessionId: id }], id)).toBe(false);
    expect(isQuotaProbe([...probeRows(id, cwd), { type: "custom-title", sessionId: id, customTitle: "Mine" }], id)).toBe(false);
    expect(isQuotaProbe([...probeRows(id, cwd), user(id, cwd, "and then something", { entrypoint: "sdk-cli" })], id)).toBe(false);
    expect(isQuotaProbe(probeRows(id, cwd).map(r => ({ ...r, entrypoint: undefined })), id)).toBe(false);
    expect(isQuotaProbe([user(id, cwd, "<command-name>/clear</command-name>", { entrypoint: "sdk-cli" })], id)).toBe(false);
    expect(isQuotaProbe([], id)).toBe(false);
  });
});
