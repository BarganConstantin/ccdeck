// The Codex bridge's approval signal, from the messages the bridge relays to
// the file the deck reads (src/server/codex-approval-signal.mjs).
//
// Stand-ins only: the messages are the app-server protocol's own shapes
// (codex-rs/app-server-protocol), handed to the tracker directly; no Codex runs.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm, stat, unlink, utimes, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CODEX_APPROVAL_DIR, LEFTOVER_MS, codexApprovalKind, createCodexApprovalSignal, createCodexApprovalTracker, readCodexApprovalSignals,
  sweepCodexApprovalLeftovers,
  // @ts-expect-error server ES module
} from "../../server/codex-approval-signal.mjs";

const THREAD = "019ff475-79c7-7783-97e6-414efa702b67";
const OTHER = "019ff475-79c7-7783-97e6-414efa702b68";
type Entry = { id: string; pending: null | { kind: string; since: number } };

function tracker(start = 1_000) {
  let clock = start;
  const seen: Entry[][] = [];
  const t = createCodexApprovalTracker((list: Entry[]) => seen.push(list), { now: () => clock });
  return { t, seen, last: () => seen.at(-1) ?? [], tick: (ms: number) => { clock += ms; } };
}
const approval = (id: unknown, method = "item/commandExecution/requestApproval", params: Record<string, unknown> = {}) =>
  ({ id, method, params: { threadId: THREAD, turnId: "turn-1", itemId: "call_1", startedAtMs: 0, ...params } });

describe("which server requests are a person's turn", () => {
  it("names the approvals and the questions from the protocol", () => {
    for (const m of ["item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval", "execCommandApproval", "applyPatchApproval"]) {
      expect(codexApprovalKind(m, {})).toBe("permission");
    }
    expect(codexApprovalKind("item/tool/requestUserInput", { isBlocking: true })).toBe("asked");
    expect(codexApprovalKind("mcpServer/elicitation/request", {})).toBe("asked");
  });

  it("leaves out what the client answers by itself, and a question that does not block", () => {
    for (const m of ["item/tool/call", "account/chatgptAuthTokens/refresh", "attestation/generate", "turn/started", "anything/else"]) {
      expect(codexApprovalKind(m, {})).toBeNull();
    }
    expect(codexApprovalKind("item/tool/requestUserInput", { isBlocking: false })).toBeNull();
  });
});

describe("the tracker", () => {
  it("turns waiting on for an outstanding approval and off when the client answers it", () => {
    const { t, last, tick } = tracker();
    t.noteThread(THREAD);
    expect(last()).toEqual([{ id: THREAD, pending: null }]);
    t.fromServer(approval(7));
    expect(last()).toEqual([{ id: THREAD, pending: { kind: "permission", since: 1_000 } }]);
    tick(5_000);
    t.fromClient({ id: 7, result: { decision: "accept" } });
    expect(last()).toEqual([{ id: THREAD, pending: null }]);
  });

  it("matches the answer by id and type: \"7\" does not answer 7", () => {
    const { t, last } = tracker();
    t.fromServer(approval(7));
    t.fromClient({ id: "7", result: {} });
    expect(last()[0].pending?.kind).toBe("permission");
    t.fromClient({ id: 7, error: { code: -1, message: "declined" } });
    // A thread the bridge never saw start is named only while it waits.
    expect(last()).toEqual([]);
  });

  it("drops the request when the server resolves it, the turn ends, the thread closes or goes idle", () => {
    const cases: Array<Record<string, unknown>> = [
      { method: "serverRequest/resolved", params: { threadId: THREAD, requestId: 7 } },
      { method: "turn/completed", params: { threadId: THREAD, turn: { id: "turn-1", status: "interrupted" } } },
      { method: "thread/closed", params: { threadId: THREAD } },
      { method: "thread/status/changed", params: { threadId: THREAD, status: { type: "idle" } } },
      { method: "turn/started", params: { threadId: THREAD, turn: { id: "turn-2" } } },
    ];
    for (const message of cases) {
      const { t, last } = tracker();
      t.fromServer(approval(7));
      t.fromServer(message);
      expect(last().find(e => e.id === THREAD)?.pending ?? null, String(message.method)).toBeNull();
    }
  });

  it("keeps it through what does not answer it", () => {
    const { t, seen, last } = tracker();
    t.fromServer(approval(7));
    const before = seen.length;
    for (const message of [
      { method: "item/started", params: { threadId: THREAD, item: { id: "call_2", type: "commandExecution" } } },
      { method: "thread/status/changed", params: { threadId: THREAD, status: { type: "active", activeFlags: [] } } },
      { method: "turn/started", params: { threadId: THREAD, turn: { id: "turn-1" } } },
      { method: "turn/completed", params: { threadId: OTHER, turn: { id: "x", status: "completed" } } },
      { method: "serverRequest/resolved", params: { threadId: THREAD, requestId: 8 } },
      { id: "client-req", method: "turn/start", params: { threadId: THREAD } },
    ]) {
      t.fromServer(message);
      t.fromClient(message);
    }
    expect(seen.length).toBe(before);
    expect(last()[0].pending?.kind).toBe("permission");
  });

  it("does nothing for a server request that is not a person's turn", () => {
    const { t, seen } = tracker();
    t.fromServer({ id: 9, method: "item/tool/call", params: { threadId: THREAD, turnId: "turn-1", callId: "c", tool: "x", arguments: {} } });
    t.fromServer({ id: 10, method: "item/tool/requestUserInput", params: { threadId: THREAD, turnId: "turn-1", itemId: "i", questions: [], isBlocking: false } });
    t.fromServer({ id: 11, method: "account/chatgptAuthTokens/refresh", params: {} });
    expect(seen).toEqual([]);
  });

  it("reads the legacy thread field and refuses a request naming no thread", () => {
    const { t, last, seen } = tracker();
    t.fromServer({ id: 1, method: "execCommandApproval", params: { conversationId: THREAD, callId: "c", command: ["ls"], cwd: "/" } });
    expect(last()).toEqual([{ id: THREAD, pending: { kind: "permission", since: 1_000 } }]);
    const count = seen.length;
    t.fromServer({ id: 2, method: "item/fileChange/requestApproval", params: { threadId: "not-a-thread" } });
    expect(seen.length).toBe(count);
  });

  it("folds two requests on one thread into the earliest, approval over question", () => {
    const { t, last, tick } = tracker();
    t.fromServer(approval(1, "mcpServer/elicitation/request", { serverName: "s" }));
    expect(last()[0].pending).toEqual({ kind: "asked", since: 1_000 });
    tick(2_000);
    t.fromServer(approval(2));
    expect(last()[0].pending).toEqual({ kind: "permission", since: 1_000 });
    t.fromClient({ id: 2, result: {} });
    expect(last()[0].pending).toEqual({ kind: "asked", since: 1_000 });
  });

  it("never throws into the relay when whatever hears it throws", () => {
    const t = createCodexApprovalTracker(() => { throw new Error("listener broke"); });
    expect(() => { t.noteThread(THREAD); t.fromServer(approval(7)); t.fromClient({ id: 7, result: {} }); t.close(); }).not.toThrow();
  });

  it("past the cap of 64 threads, leaves out a quiet thread before one that waits", () => {
    const { t, last } = tracker();
    const ids = Array.from({ length: 70 }, (_, i) => `019ff475-79c7-7783-97e6-${String(i).padStart(12, "0")}`);
    for (const id of ids) t.noteThread(id);
    t.fromServer({ id: 1, method: "item/fileChange/requestApproval", params: { threadId: ids[69], turnId: "t", itemId: "i" } });
    expect(last()).toHaveLength(64);
    expect(last()[0]).toEqual({ id: ids[69], pending: { kind: "permission", since: 1_000 } });
    expect(last().filter(e => e.pending)).toHaveLength(1);
  });

  it("forgets every request when the backend goes away, and everything when the session closes", () => {
    const { t, last } = tracker();
    t.noteThread(THREAD);
    t.fromServer(approval(7));
    t.clear();
    expect(last()).toEqual([{ id: THREAD, pending: null }]);
    t.fromServer(approval(8));
    t.close();
    expect(last()).toEqual([]);
  });
});

describe("the file between the wrapper and the deck", () => {
  const roots: string[] = [];
  afterEach(async () => { for (const r of roots.splice(0)) await rm(r, { recursive: true, force: true }); });
  const store = async () => { const r = await mkdtemp(join(tmpdir(), "ccdeck-approvals-")); roots.push(r); return r; };
  const settle = async (signal: { update(x: unknown): void }) => { await new Promise(r => setTimeout(r, 30)); return signal; };
  // What a write or a heartbeat should bring about is waited for, not timed: a
  // loaded runner can hold a 25 ms timer back well past a fixed pause.
  const eventually = (check: () => Promise<unknown>) => vi.waitFor(check, { timeout: 5_000, interval: 20 });
  const PERMISSION = new Map([[THREAD, { pending: { kind: "permission", since: 5 } }]]);

  it("carries the newest answer, and is gone once the wrapper closes", async () => {
    const dir = await store();
    const signal = createCodexApprovalSignal(dir, { pid: process.pid });
    signal.update([{ id: THREAD, pending: null }]);
    signal.update([{ id: THREAD, pending: { kind: "permission", since: 5 } }]);
    await eventually(async () => expect(await readCodexApprovalSignals(dir)).toEqual(PERMISSION));
    await signal.close();
    expect(await readdir(join(dir, CODEX_APPROVAL_DIR))).toEqual([]);
    expect((await readCodexApprovalSignals(dir)).size).toBe(0);
  });

  it("ignores a wrapper that is gone or whose heartbeat stopped", async () => {
    const dir = await store();
    const signal = createCodexApprovalSignal(dir, { pid: process.pid });
    signal.update([{ id: THREAD, pending: { kind: "permission", since: 5 } }]);
    await eventually(async () => expect(await readCodexApprovalSignals(dir)).toEqual(PERMISSION));
    expect((await readCodexApprovalSignals(dir, { isAlive: () => false })).size).toBe(0);
    const old = new Date(Date.now() - 120_000);
    await utimes(signal.file, old, old);
    expect((await readCodexApprovalSignals(dir)).size).toBe(0);
    await signal.close();
  });

  it("refuses a file whose name and pid disagree, or whose shape is not its own", async () => {
    const dir = await store();
    const folder = join(dir, CODEX_APPROVAL_DIR);
    await mkdir(folder, { recursive: true });
    const threads = [{ id: THREAD, pending: { kind: "permission", since: 1 } }];
    await writeFile(join(folder, `${process.pid}.json`), JSON.stringify({ version: 1, pid: process.pid + 1, threads }));
    await writeFile(join(folder, "notes.json"), JSON.stringify({ version: 1, pid: process.pid, threads }));
    await writeFile(join(folder, "1.json"), JSON.stringify({ version: 1, pid: 1, threads }));
    expect((await readCodexApprovalSignals(dir, { isAlive: () => true })).size).toBe(0);
    await writeFile(join(folder, `${process.pid}.json`), JSON.stringify({ version: 1, pid: process.pid, threads: [{ id: THREAD, pending: { kind: "idle", since: 1 } }, { id: "x", pending: null }] }));
    expect(await readCodexApprovalSignals(dir)).toEqual(new Map([[THREAD, { pending: null }]]));
  });

  it("calls a thread waiting when either of two live wrappers says so", async () => {
    const dir = await store();
    const folder = join(dir, CODEX_APPROVAL_DIR);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "4001.json"), JSON.stringify({ version: 1, pid: 4001, threads: [{ id: THREAD, pending: null }] }));
    await writeFile(join(folder, "4002.json"), JSON.stringify({ version: 1, pid: 4002, threads: [{ id: THREAD, pending: { kind: "asked", since: 9 } }] }));
    expect(await readCodexApprovalSignals(dir, { isAlive: () => true })).toEqual(new Map([[THREAD, { pending: { kind: "asked", since: 9 } }]]));
  });

  it("writes a clear that failed on the next heartbeat, and keeps the old answer from looking fresh meanwhile", async () => {
    const dir = await store();
    let failing = false;
    const write = async (file: string, text: string) => {
      if (failing) throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
      await writeFile(file, text);
    };
    const signal = createCodexApprovalSignal(dir, { pid: process.pid, heartbeatMs: 25, write });
    signal.update([{ id: THREAD, pending: { kind: "permission", since: 5 } }]);
    await eventually(async () => expect(await readCodexApprovalSignals(dir)).toEqual(PERMISSION));
    failing = true;
    signal.update([{ id: THREAD, pending: null }]);
    await settle(signal);
    const old = new Date(Date.now() - 30_000);
    await utimes(signal.file, old, old);
    await new Promise(r => setTimeout(r, 120));
    // Every heartbeat since tried the write again and touched nothing.
    expect(Math.abs((await stat(signal.file)).mtimeMs - old.getTime())).toBeLessThan(1_000);
    expect(JSON.parse(await readFile(signal.file, "utf8")).threads[0].pending).toEqual({ kind: "permission", since: 5 });
    failing = false;
    await eventually(async () => expect(await readCodexApprovalSignals(dir)).toEqual(new Map([[THREAD, { pending: null }]])));
    await signal.close();
  });

  it("writes its file again when somebody removed it", async () => {
    const dir = await store();
    const signal = createCodexApprovalSignal(dir, { pid: process.pid, heartbeatMs: 25 });
    const asked = new Map([[THREAD, { pending: { kind: "asked", since: 9 } }]]);
    signal.update([{ id: THREAD, pending: { kind: "asked", since: 9 } }]);
    await eventually(async () => expect(await readCodexApprovalSignals(dir)).toEqual(asked));
    await unlink(signal.file);
    await eventually(async () => expect(await readCodexApprovalSignals(dir)).toEqual(asked));
    await signal.close();
  });

  it("is readable by its owner only", async () => {
    const dir = await store();
    const signal = createCodexApprovalSignal(dir, { pid: process.pid });
    signal.update([{ id: THREAD, pending: null }]);
    const mode = (await eventually(() => stat(signal.file))).mode & 0o777;
    // Windows keeps no such bits; the file is still written there.
    if (process.platform !== "win32") expect(mode).toBe(0o600);
    await signal.close();
  });

  it("is cleared away by the deck once its wrapper is gone, as is a temp file a killed write left", async () => {
    const dir = await store();
    const folder = join(dir, CODEX_APPROVAL_DIR);
    await mkdir(folder, { recursive: true });
    const now = Date.now();
    const body = JSON.stringify({ version: 1, pid: 1, threads: [] });
    const names = {
      live: `${process.pid}.json`,
      dead: "4001.json",
      untouched: "4002.json",
      deadTemp: `${process.pid}.json.agent-dag-4003-0.tmp`,
      liveTemp: `${process.pid}.json.agent-dag-${process.pid}-1.tmp`,
      other: "notes.txt",
    };
    for (const name of Object.values(names)) await writeFile(join(folder, name), body);
    const long = new Date(now - LEFTOVER_MS - 60_000);
    await utimes(join(folder, names.untouched), long, long);
    const alive = (pid: number) => pid === process.pid || pid === 4002;
    expect(await sweepCodexApprovalLeftovers(dir, { now, isAlive: alive })).toBe(3);
    expect((await readdir(folder)).sort()).toEqual([names.live, names.liveTemp, names.other].sort());
  });

  it("never throws into Codex when the folder cannot be written", async () => {
    const dir = await store();
    await writeFile(join(dir, CODEX_APPROVAL_DIR), "a file where the folder should be");
    const signal = createCodexApprovalSignal(dir, { pid: process.pid });
    signal.update([{ id: THREAD, pending: { kind: "permission", since: 5 } }]);
    await settle(signal);
    await expect(signal.close()).resolves.toBeUndefined();
    expect((await readCodexApprovalSignals(dir)).size).toBe(0);
  });
});
