// When the page asks about devices, run against fake timers and a stubbed
// fetch: the cheap list on its cadence; every saved device read on its own,
// connected or not, so a remote session that needs you reaches the list; none
// a person disconnected or whose last answer waits for a person; the backoff
// on an unreachable one; a stop on an answer that needs a person; one read at
// a time; a pause while the tab is hidden; and one store for every reader.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKOFF_FIRST_MS, BACKOFF_MAX_MS, LIST_CONNECTING_MS, LIST_MS, READ_MS, READ_SLOW_MS, createDevicesStore, type DevicesEnv,
} from "../use-devices";
import type { DeviceInfo } from "../device-groups";

type Link = DeviceInfo["link"];
const dev = (id: string, link: Link): DeviceInfo => ({ id, name: id, alias: id, link });
const rowOf = (key: string) => ({ key, id: key.split(":")[1], provider: "claude", cwd: null, project: null, name: "n", model: null, state: "idle", since: null, startedAt: null, lastEventAt: null, waiting: null });

function harness(options: { slow?: boolean } = {}) {
  let devices: DeviceInfo[] = [];
  let hidden = false;
  const reply: Record<string, () => unknown> = {};
  /** What a POST to /api/devices/<verb> answers, and when (`gate`). */
  const posted: Record<string, () => unknown> = {};
  let gate: Promise<void> | null = null;
  const calls: string[] = [];
  const pending: { resolve: () => void }[] = [];
  let hold = false;
  const fetchStub: DevicesEnv["fetch"] = async (url, init) => {
    calls.push(init.method === "POST" ? `POST ${url} ${init.body}` : url);
    if (init.method === "POST") {
      if (gate) await gate;
      const verb = url.split("/").at(-1)!;
      return { ok: true, json: async () => posted[verb]?.() ?? { ok: false, type: "failed" } };
    }
    if (hold && url.includes("/sessions")) await new Promise<void>((resolve, reject) => {
      pending.push({ resolve });
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
    const body = url.includes("/sessions") ? reply[new URL(url, "http://x").searchParams.get("id")!]?.() : { ok: true, devices };
    return { ok: true, json: async () => body };
  };
  const store = createDevicesStore({ fetch: fetchStub, hidden: () => hidden, slow: options.slow ?? false });
  return {
    store, calls, reply, pending, posted,
    gate: (p: Promise<void> | null) => { gate = p; },
    setDevices: (next: DeviceInfo[]) => { devices = next; },
    setHidden: (v: boolean) => { hidden = v; },
    hold: (v: boolean) => { hold = v; },
    count: (part: string) => calls.filter(c => c.includes(part)).length,
  };
}
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("the device list", () => {
  it("is read when the list is drawn, then every 15 s, and not before", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "offline", paused: true })]);
    await flush();
    expect(h.calls).toEqual([]);
    h.store.setActive(true);
    await flush();
    expect(h.calls).toEqual(["/api/devices"]);
    expect(h.store.getSnapshot().devices).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(LIST_MS - 1);
    expect(h.count("/api/devices")).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.count("/api/devices")).toBe(2);
    h.store.stop();
  });
  it("is read every 5 s while a device is connecting", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "connecting" })]);
    // Its own read stays out (held), so only the list's cadence is counted.
    h.hold(true);
    h.store.setActive(true);
    await flush();
    await vi.advanceTimersByTimeAsync(LIST_CONNECTING_MS);
    expect(h.calls.filter(c => c === "/api/devices")).toHaveLength(2);
    h.store.stop();
  });
  it("stops when the list is not drawn and reads again on wake", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "offline", paused: true })]);
    h.store.setActive(true);
    await flush();
    h.store.setActive(false);
    await vi.advanceTimersByTimeAsync(LIST_MS * 3);
    expect(h.count("/api/devices")).toBe(1);
    h.store.setActive(true);
    await flush();
    expect(h.count("/api/devices")).toBe(2);
    h.store.stop();
  });
  it("pauses while the tab is hidden and resumes when it is seen", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "offline", paused: true })]);
    h.store.setActive(true);
    await flush();
    h.setHidden(true);
    await vi.advanceTimersByTimeAsync(LIST_MS * 4);
    expect(h.count("/api/devices")).toBe(1);
    h.setHidden(false);
    h.store.wake();
    await flush();
    expect(h.count("/api/devices")).toBe(2);
    h.store.stop();
  });
  it("forgets the sessions of a device that was removed", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "connected" })]);
    h.reply.a = () => ({ ok: true, sessions: [rowOf("a:1")], remoteNow: 5 });
    h.store.setActive(true);
    await flush();
    expect(h.store.getSnapshot().sessions.a?.rows).toHaveLength(1);
    h.setDevices([]);
    await h.store.refresh();
    expect(h.store.getSnapshot().sessions).toEqual({});
    h.store.stop();
  });
});

describe("a device's sessions", () => {
  it("are read for every saved device on its own, connected or not", async () => {
    const h = harness();
    h.setDevices([dev("on", { state: "connected" }), dev("off", { state: "offline" })]);
    h.reply.on = () => ({ ok: true, sessions: [rowOf("on:1")], remoteNow: 7 });
    h.reply.off = () => ({ ok: true, sessions: [] });
    h.store.setActive(true);
    await flush();
    expect(h.calls.filter(c => c.includes("/sessions")).sort()).toEqual(["/api/devices/sessions?id=off", "/api/devices/sessions?id=on"]);
    expect(h.store.getSnapshot().sessions.on).toMatchObject({ remoteNow: 7, error: null });
    h.store.stop();
  });
  it("leave alone a device a person disconnected, or whose last answer waits for a person", async () => {
    const h = harness();
    h.setDevices([dev("paused", { state: "offline", paused: true }), dev("setup", { state: "offline", last: "no_remote_ccdeck" })]);
    h.store.setActive(true);
    await vi.advanceTimersByTimeAsync(LIST_MS * 4);
    expect(h.count("/sessions")).toBe(0);
    h.store.stop();
  });
  it("repeat every 15 s, every 30 s on Windows", async () => {
    for (const [slow, ms] of [[false, READ_MS], [true, READ_SLOW_MS]] as const) {
      const h = harness({ slow });
      h.setDevices([dev("a", { state: "connected" })]);
      h.reply.a = () => ({ ok: true, sessions: [] });
      h.store.setActive(true);
      await flush();
      expect(h.count("/sessions")).toBe(1);
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(h.count("/sessions")).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.count("/sessions")).toBe(2);
      h.store.stop();
    }
  });
  it("back off from 5 s, doubling to two minutes, while the device is unreachable", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "offline" })]);
    h.reply.a = () => ({ ok: false, type: "unreachable" });
    h.store.setActive(true);
    await flush();
    const waits = [5_000, 10_000, 20_000, 40_000, 80_000, BACKOFF_MAX_MS, BACKOFF_MAX_MS];
    expect(BACKOFF_FIRST_MS).toBe(5_000);
    expect(BACKOFF_MAX_MS).toBe(120_000);
    let seen = h.count("/sessions");
    expect(seen).toBe(1);
    for (const wait of waits) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(h.count("/sessions")).toBe(seen);
      await vi.advanceTimersByTimeAsync(1);
      seen += 1;
      expect(h.count("/sessions")).toBe(seen);
    }
    expect(h.store.getSnapshot().sessions.a?.error).toBe("unreachable");
    h.store.stop();
  });
  it("stop on an answer that needs a person and start again on Connect", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "connected" })]);
    h.reply.a = () => ({ ok: false, type: "auth_failed" });
    h.store.setActive(true);
    await flush();
    h.setDevices([dev("a", { state: "offline", last: "auth_failed" })]);
    await vi.advanceTimersByTimeAsync(READ_MS * 4);
    expect(h.count("/sessions")).toBe(1);
    expect(h.store.getSnapshot().sessions.a?.error).toBe("auth_failed");
    h.reply.a = () => ({ ok: true, sessions: [rowOf("a:1")] });
    await h.store.connect("a");
    expect(h.count("/sessions")).toBe(2);
    expect(h.store.getSnapshot().sessions.a?.error).toBeNull();
    h.store.stop();
  });
  it("ask a disconnected device once on Connect, then on their own once it is no longer paused", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "offline", paused: true })]);
    h.reply.a = () => ({ ok: true, sessions: [] });
    h.store.setActive(true);
    await vi.advanceTimersByTimeAsync(LIST_MS * 2);
    expect(h.count("/sessions")).toBe(0);
    // The server clears the pause on the read Connect makes.
    h.setDevices([dev("a", { state: "connected" })]);
    await h.store.connect("a");
    expect(h.count("/sessions")).toBe(1);
    await vi.advanceTimersByTimeAsync(READ_MS);
    expect(h.count("/sessions")).toBe(2);
    h.store.stop();
  });
  it("run one at a time and are aborted when nothing draws the devices", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "connected" })]);
    h.reply.a = () => ({ ok: true, sessions: [] });
    h.hold(true);
    h.store.setActive(true);
    await flush();
    h.store.wake();
    await flush();
    expect(h.count("/sessions")).toBe(1);
    expect(h.store.getSnapshot().reading).toEqual(["a"]);
    h.store.setActive(false);
    await flush();
    expect(h.store.getSnapshot().reading).toEqual([]);
    await vi.advanceTimersByTimeAsync(READ_MS * 3);
    expect(h.count("/sessions")).toBe(1);
    expect(h.store.getSnapshot().sessions.a).toBeUndefined();
    h.store.stop();
  });
  it("pause while the tab is hidden and are read again on wake", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "connected" })]);
    h.reply.a = () => ({ ok: true, sessions: [] });
    h.store.setActive(true);
    await flush();
    h.setHidden(true);
    await vi.advanceTimersByTimeAsync(READ_MS * 4);
    expect(h.count("/sessions")).toBe(1);
    h.setHidden(false);
    h.store.wake();
    await flush();
    expect(h.count("/sessions")).toBe(2);
    h.store.stop();
  });
});

describe("one store for every reader", () => {
  it("stays active while any reader holds it, and stops when the last lets go", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "offline", paused: true })]);
    const list = h.store.retain();
    const bar = h.store.retain();
    await flush();
    expect(h.count("/api/devices")).toBe(1);
    list();
    list();
    await vi.advanceTimersByTimeAsync(LIST_MS);
    expect(h.count("/api/devices")).toBe(2);
    bar();
    await vi.advanceTimersByTimeAsync(LIST_MS * 3);
    expect(h.count("/api/devices")).toBe(2);
    h.store.stop();
  });
});

describe("a press on Install or Start", () => {
  it("says Installing… from the press until the answer, and reads the device again when it came up", async () => {
    const h = harness();
    h.setDevices([dev("box", { state: "connected", last: "no_remote_ccdeck", detail: "not_installed" })]);
    h.store.setActive(true);
    await flush();
    let open!: () => void;
    h.gate(new Promise<void>(resolve => { open = resolve; }));
    h.posted.install = () => ({ ok: true, type: "ok", sessions: [] });
    h.reply.box = () => ({ ok: true, sessions: [rowOf("box:s1")], remoteNow: null });
    const pressed = h.store.setUp("box", "install");
    expect(h.store.getSnapshot().settingUp).toEqual({ box: "installing" });
    // A second press while the first runs asks nothing more.
    expect(await h.store.setUp("box", "install")).toEqual({ ok: false, type: "busy" });
    open();
    expect(await pressed).toMatchObject({ ok: true });
    await flush();
    expect(h.store.getSnapshot().settingUp).toEqual({});
    expect(h.calls.filter(c => c.startsWith("POST"))).toEqual(['POST /api/devices/install {"id":"box"}']);
    // Read again as after Connect, although its last answer needed a person.
    expect(h.count("/sessions?id=box")).toBe(1);
    expect(h.store.getSnapshot().sessions.box?.rows).toHaveLength(1);
    h.store.stop();
  });

  it("keeps why it did not come up for the dialog, until the next press", async () => {
    const h = harness();
    h.setDevices([dev("box", { state: "connected", last: "no_remote_ccdeck", detail: "not_running" })]);
    h.store.setActive(true);
    await flush();
    h.posted.start = () => ({ ok: false, type: "start_failed", detail: "exited" });
    expect(await h.store.setUp("box", "start")).toEqual({ ok: false, type: "start_failed", detail: "exited" });
    expect(h.store.getSnapshot().setUpFailed).toEqual({ box: { ok: false, type: "start_failed", detail: "exited" } });
    expect(h.count("/sessions?id=box")).toBe(0);
    h.posted.start = () => ({ ok: true, type: "ok", sessions: [] });
    const again = h.store.setUp("box", "start");
    expect(h.store.getSnapshot().setUpFailed).toEqual({});
    await again;
    h.store.stop();
  });

  it("is never asked for by the store itself", async () => {
    const h = harness();
    h.setDevices([
      dev("missing", { state: "connected", last: "no_remote_ccdeck", detail: "not_installed" }),
      dev("stopped", { state: "connected", last: "no_remote_ccdeck", detail: "not_running" }),
    ]);
    h.store.setActive(true);
    await vi.advanceTimersByTimeAsync(LIST_MS * 4);
    expect(h.calls.filter(c => c.startsWith("POST"))).toEqual([]);
    h.store.stop();
  });
});
