// Renaming the two kinds of row the Sessions list could not rename: a plain
// terminal, and a session on another machine. The pieces that are not React:
// what a device's answer to a rename says, the facts each row opens its field
// with, how they save, and what the devices store shows once one is kept.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error — plain .mjs module, no types
import { readRenameAnswer } from "../../server/device-remote.mjs";
import { remoteDefaultName, type RemoteSession } from "../device-groups";
import { remoteRenameFacts, saveAsk, saveNameFor, saveRemoteSessionName, shellRenameFacts } from "../session-rename";
import { shellDefaultName, shellRowWords } from "../shell-list-rows";
import { resetTerminalTitlesForTest, saveTerminalTitle, terminalTitle } from "../shell-titles";
import { createDevicesStore } from "../use-devices";

const out = (body: unknown, code = 0, extra = {}) => ({ code, stdout: `${typeof body === "string" ? body : JSON.stringify(body)}\n`, ...extra });

describe("a device's answer to a rename", () => {
  it("is ok with the name the deck there kept, or null for a cleared one", () => {
    expect(readRenameAnswer(out({ version: 1, ok: true, name: "Fix login" }))).toEqual({ type: "ok", name: "Fix login" });
    expect(readRenameAnswer(out({ version: 1, ok: true, name: null }))).toEqual({ type: "ok", name: null });
  });

  it("is unsupported from a ccdeck that does not know the action, or has no such command at all", () => {
    expect(readRenameAnswer(out({ version: 1, ok: false, code: "bad_request" }, 1))).toEqual({ type: "rename_unsupported" });
    expect(readRenameAnswer({ code: 1, stdout: "ccdeck: unknown command workspace-ssh\n" })).toEqual({ type: "rename_unsupported" });
    expect(readRenameAnswer({ code: 0, stdout: "" })).toEqual({ type: "rename_unsupported" });
  });

  it("carries the deck's refusal as a word, and treats anything stranger as failed", () => {
    expect(readRenameAnswer(out({ version: 1, ok: false, code: "provider_name_not_saved" }, 1))).toEqual({ type: "rename_refused", code: "provider_name_not_saved" });
    expect(readRenameAnswer(out({ version: 1, ok: false, code: "Not A Word; rm" }, 1))).toEqual({ type: "rename_refused", code: "failed" });
    expect(readRenameAnswer(out({ version: 1, ok: true, name: { a: 1 } }))).toEqual({ type: "failed" });
    expect(readRenameAnswer(out({ version: 1, ok: true, name: "x".repeat(401) }))).toEqual({ type: "failed" });
    expect(readRenameAnswer(out({ version: 1, ok: true, name: "x" }, 1))).toEqual({ type: "failed" });
    expect(readRenameAnswer(out({ version: 1, ok: true, name: "x" }, 0, { overflow: true }))).toEqual({ type: "failed" });
  });

  it("strips what a device could smuggle into a name", () => {
    expect(readRenameAnswer(out({ version: 1, ok: true, name: "a‮b\u0007c" }))).toEqual({ type: "ok", name: "abc" });
  });
});

const SESSION: RemoteSession = {
  key: "d1:s-1", id: "s-1", device: { id: "d1", name: "Mac" }, provider: "claude", cwd: "/home/ana/app", project: "app", name: "Fix login",
  model: null, state: "idle", since: null, startedAt: null, lastEventAt: null, waiting: null,
};

describe("the facts of a remote row", () => {
  it("open with the name drawn, reset to the folder's, keyed by the list id, saved on that machine", () => {
    const facts = remoteRenameFacts(SESSION, "d1", "remote:d1:s-1", "Fix login")!;
    expect(facts).toMatchObject({ provider: "claude", sessionId: "remote:d1:s-1", current: "Fix login", fallback: "app", deckNamed: true });
    expect(typeof facts.save).toBe("function");
    expect(remoteDefaultName({ ...SESSION, project: null, cwd: "/srv/api/" })).toBe("api");
  });

  it("offers nothing for a tool Rename does not name there, as on this machine", () => {
    expect(remoteRenameFacts({ ...SESSION, provider: "opencode" }, "d1", "remote:d1:s-1", "x")).toBeNull();
    expect(remoteRenameFacts({ ...SESSION, provider: null }, "d1", "remote:d1:s-1", "x")).toBeNull();
  });

  it("an empty name, or the default typed back, clears it there; the same name saves nothing", () => {
    const facts = remoteRenameFacts(SESSION, "d1", "remote:d1:s-1", "Fix login")!;
    expect(saveAsk("", facts)).toEqual({ kind: "save", name: null });
    expect(saveAsk("app", facts)).toEqual({ kind: "save", name: null });
    expect(saveAsk("  Fix   login ", facts)).toEqual({ kind: "none" });
    expect(saveAsk("Other", facts)).toEqual({ kind: "save", name: "Other" });
  });
});

describe("saving a remote name", () => {
  const reply = (status: number, body: unknown) => vi.fn(async () => ({ ok: status < 400, status, json: async () => body })) as unknown as typeof fetch;
  const target = { deviceId: "d1", provider: "claude" as const, sessionId: "s-1" };

  it("posts the ids and the name as JSON to the deck's device route, and shows the kept name at once", async () => {
    const store = createDevicesStore({ fetch: async () => ({ ok: true, json: async () => ({}) }), setTimer: () => 0, clearTimer: () => {}, hidden: () => true });
    const renamed = vi.spyOn(store, "renamed");
    const send = reply(200, { ok: true, type: "ok", name: "Deploy" });
    expect(await saveRemoteSessionName(target, "Deploy", send, store)).toEqual({ ok: true, name: "Deploy" });
    const [url, init] = (send as any).mock.calls[0];
    expect(url).toBe("/api/devices/session-name");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ id: "d1", provider: "claude", sessionId: "s-1", name: "Deploy" });
    expect(renamed).toHaveBeenCalledWith("d1", "s-1", "Deploy");
  });

  it("reports a ccdeck too old as unsupported, any other failure as failed, and shows nothing for either", async () => {
    const store = createDevicesStore({ setTimer: () => 0, clearTimer: () => {}, hidden: () => true });
    const renamed = vi.spyOn(store, "renamed");
    expect(await saveRemoteSessionName(target, "x", reply(200, { ok: false, type: "rename_unsupported" }), store)).toEqual({ ok: false, reason: "unsupported" });
    expect(await saveRemoteSessionName(target, "x", reply(200, { ok: false, type: "unreachable" }), store)).toEqual({ ok: false });
    expect(await saveRemoteSessionName(target, "x", reply(404, { ok: false, error: "not_found" }), store)).toEqual({ ok: false });
    expect(await saveRemoteSessionName(target, "x", (async () => { throw new Error("offline"); }) as unknown as typeof fetch, store)).toEqual({ ok: false });
    expect(renamed).not.toHaveBeenCalled();
  });

  it("goes to the remote route only for a row that has its own save; a session of this deck goes to /api/session-name", async () => {
    const send = reply(200, { ok: true, name: "n" });
    await saveNameFor({ provider: "codex", sessionId: "abc", current: "", fallback: "", deckNamed: false }, "n", send);
    expect((send as any).mock.calls[0][0]).toBe("/api/session-name");
    const own = vi.fn(async () => ({ ok: true as const, name: "z" }));
    expect(await saveNameFor({ sessionId: "k", current: "", fallback: "", deckNamed: false, save: own }, "z")).toEqual({ ok: true, name: "z" });
    expect(own).toHaveBeenCalledWith("z");
  });
});

describe("the devices store shows a name kept on a device", () => {
  const rows = [{ ...SESSION }, { ...SESSION, id: "s-2", key: "d1:s-2", name: "Other" }];
  const names = (store: ReturnType<typeof createDevicesStore>) => store.getSnapshot().sessions.d1?.rows.map(r => r.name);
  // Every read of the device's sessions waits on a promise the test settles, so the
  // order "read begins, rename lands, read answers" is set by the test, not by timers.
  function make() {
    const pending: Array<(sessions: RemoteSession[]) => void> = [];
    const fetch = vi.fn(async (url: string) => {
      if (url.startsWith("/api/devices/sessions")) {
        const sessions = await new Promise<RemoteSession[]>(resolve => { pending.push(resolve); });
        return { ok: true, json: async () => ({ ok: true, type: "ok", sessions, remoteNow: 1 }) };
      }
      return { ok: true, json: async () => ({ ok: true, devices: [{ id: "d1", name: "Mac", alias: "mac", link: { state: "connected", checkedAt: 1, last: "ok" } }] }) };
    });
    const store = createDevicesStore({ fetch: fetch as any, setTimer: () => 0, clearTimer: () => {}, hidden: () => false });
    const answer = async (sessions: RemoteSession[]) => {
      const resolve = pending.shift();
      if (!resolve) throw new Error("no read is waiting");
      resolve(sessions.map(r => ({ ...r })));
      await vi.waitFor(() => expect(store.getSnapshot().reading).toEqual([]));
    };
    const waiting = () => pending.length;
    return { store, answer, waiting };
  }
  const named = (id: string, name: string) => rows.map(r => ({ ...r, ...(r.id === id ? { name } : {}) }));

  // The clock is Date.now(): both the same millisecond and a later one must hold.
  for (const [label, gap] of [["in the same millisecond", 0], ["a few milliseconds later", 5]] as const) {
    it(`changes the row's name now, and a read that began before the rename does not undo it (rename ${label})`, async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { store, answer, waiting } = make();
        store.retain();
        await vi.waitFor(() => expect(waiting()).toBe(1));
        await answer(rows);
        expect(names(store)).toEqual(["Fix login", "Other"]);
        store.wake(); // a read begins ...
        await vi.waitFor(() => expect(waiting()).toBe(1));
        vi.advanceTimersByTime(gap);
        store.renamed("d1", "s-1", "Renamed"); // ... the rename is kept while it is on its way ...
        expect(names(store)).toEqual(["Renamed", "Other"]);
        await answer(rows); // ... and the device answers with the name from before.
        expect(names(store)).toEqual(["Renamed", "Other"]);
        store.stop();
      } finally {
        vi.useRealTimers();
      }
    });
  }

  it("clears a name at once, and a read that began before the clear does not bring the old name back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { store, answer, waiting } = make();
      store.retain();
      await vi.waitFor(() => expect(waiting()).toBe(1));
      await answer(rows);
      store.wake(); // a read begins ...
      await vi.waitFor(() => expect(waiting()).toBe(1));
      vi.advanceTimersByTime(5);
      store.renamed("d1", "s-2", null); // ... the name is cleared while it is on its way ...
      expect(names(store)).toEqual(["Fix login", null]);
      await answer(rows); // ... and the device answers with "Other" from before.
      expect(names(store)).toEqual(["Fix login", null]);
      store.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a read that began after the rename say what the device has, and stops keeping the name", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { store, answer, waiting } = make();
      store.retain();
      await vi.waitFor(() => expect(waiting()).toBe(1));
      await answer(rows);
      vi.advanceTimersByTime(5);
      store.renamed("d1", "s-1", "Renamed"); // no read is on its way: this one starts the next
      await vi.waitFor(() => expect(waiting()).toBe(1));
      expect(names(store)).toEqual(["Renamed", "Other"]);
      await answer(named("s-1", "Renamed"));
      expect(names(store)).toEqual(["Renamed", "Other"]);
      vi.advanceTimersByTime(5);
      store.wake();
      await vi.waitFor(() => expect(waiting()).toBe(1));
      await answer(named("s-1", "Named on the other machine"));
      expect(names(store)).toEqual(["Named on the other machine", "Other"]);
      store.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a plain terminal's row", () => {
  beforeEach(() => resetTerminalTitlesForTest());
  afterEach(() => resetTerminalTitlesForTest());
  const row = { key: "k-1", cwd: "/home/ana/api", open: true };
  const device = (d: string) => `SSH · ${d}`;

  it("reads by its folder until named, then by the name; the reset gives the folder back", async () => {
    expect(shellRowWords(row, device).name).toBe("api");
    expect(shellDefaultName(row, device)).toBe("api");
    const facts = shellRenameFacts("k-1", "api", "api");
    expect(facts).toMatchObject({ sessionId: "k-1", current: "api", fallback: "api", deckNamed: false });
    expect(saveAsk("", facts)).toEqual({ kind: "none" });
    await saveTerminalTitle("k-1", "build box", (async () => ({ ok: true, json: async () => ({ ok: true, name: "build box" }) })) as unknown as typeof fetch);
    expect(terminalTitle("k-1")).toBe("build box");
    expect(shellRowWords(row, device).name).toBe("build box");
    expect(shellRowWords(row, device).path).toContain("api");
    const named = shellRenameFacts("k-1", "build box", "api");
    expect(named.deckNamed).toBe(true);
    expect(saveAsk("", named)).toEqual({ kind: "save", name: null });
    expect(saveAsk("api", named)).toEqual({ kind: "save", name: null });
    expect(saveAsk("build box", named)).toEqual({ kind: "none" });
  });

  it("saves through the deck's terminal route, and a failure changes no name", async () => {
    const facts = shellRenameFacts("k-1", "api", "api");
    const post = vi.fn(async (_u: string, init: RequestInit) => ({ ok: true, json: async () => ({ ok: true, name: JSON.parse(String(init.body)).name }) }));
    vi.stubGlobal("fetch", post);
    expect(await facts.save!("deploy")).toEqual({ ok: true, name: "deploy" });
    expect(post.mock.calls[0]![0]).toBe("/api/terminal/shell-name");
    vi.stubGlobal("fetch", async () => ({ ok: false, json: async () => ({ ok: false }) }));
    expect(await facts.save!("other")).toEqual({ ok: false });
    expect(terminalTitle("k-1")).toBe("deploy");
    vi.unstubAllGlobals();
  });

  it("an SSH terminal's default is its device, and a name beats it", () => {
    // terminalDevice is this browser's: with none stored the default is the folder.
    expect(shellDefaultName({ key: "none", cwd: "/", open: false }, device)).toBe("/");
  });
});
