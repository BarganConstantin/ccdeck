// When the Sessions list asks about devices, run against fake timers and a
// stubbed fetch: the cheap list on its cadence, a device's sessions only while
// it is open AND connected, the backoff on an unreachable one, a stop on an
// answer that needs a person, one read at a time, and a pause while the tab is
// hidden. Nothing connects on its own.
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
  const calls: string[] = [];
  const pending: { resolve: () => void }[] = [];
  let hold = false;
  const fetchStub: DevicesEnv["fetch"] = async (url, init) => {
    calls.push(url);
    if (hold && url.includes("/sessions")) await new Promise<void>((resolve, reject) => {
      pending.push({ resolve });
      init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
    const body = url.includes("/sessions") ? reply[new URL(url, "http://x").searchParams.get("id")!]?.() : { ok: true, devices };
    return { ok: true, json: async () => body };
  };
  const store = createDevicesStore({ fetch: fetchStub, hidden: () => hidden, slow: options.slow ?? false });
  return {
    store, calls, reply, pending,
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
    h.setDevices([dev("a", { state: "offline" })]);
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
    h.store.setActive(true);
    await flush();
    await vi.advanceTimersByTimeAsync(LIST_CONNECTING_MS);
    expect(h.count("/api/devices")).toBe(2);
    h.store.stop();
  });
  it("stops when the list is not drawn and reads again on wake", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "offline" })]);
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
    h.setDevices([dev("a", { state: "offline" })]);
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
    h.store.setExpanded(new Set(["a"]));
    await flush();
    expect(h.store.getSnapshot().sessions.a?.rows).toHaveLength(1);
    h.setDevices([]);
    await h.store.refresh();
    expect(h.store.getSnapshot().sessions).toEqual({});
    h.store.stop();
  });
});

describe("a device's sessions", () => {
  it("are read only for a device that is open and connected", async () => {
    const h = harness();
    h.setDevices([dev("on", { state: "connected" }), dev("off", { state: "offline" }), dev("shut", { state: "connected" })]);
    h.reply.on = () => ({ ok: true, sessions: [rowOf("on:1")], remoteNow: 7 });
    h.store.setActive(true);
    h.store.setExpanded(new Set(["on", "off"]));
    await flush();
    expect(h.calls.filter(c => c.includes("/sessions"))).toEqual(["/api/devices/sessions?id=on"]);
    expect(h.store.getSnapshot().sessions.on).toMatchObject({ remoteNow: 7, error: null });
    h.store.stop();
  });
  it("repeat every 15 s, every 30 s on Windows", async () => {
    for (const [slow, ms] of [[false, READ_MS], [true, READ_SLOW_MS]] as const) {
      const h = harness({ slow });
      h.setDevices([dev("a", { state: "connected" })]);
      h.reply.a = () => ({ ok: true, sessions: [] });
      h.store.setActive(true);
      h.store.setExpanded(new Set(["a"]));
      await flush();
      expect(h.count("/sessions")).toBe(1);
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(h.count("/sessions")).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.count("/sessions")).toBe(2);
      h.store.stop();
    }
  });
  it("back off from 5 s, doubling to 30 s, while the device is unreachable", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "connected" })]);
    h.reply.a = () => ({ ok: false, type: "unreachable" });
    h.store.setActive(true);
    h.store.setExpanded(new Set(["a"]));
    await flush();
    const waits = [BACKOFF_FIRST_MS, BACKOFF_FIRST_MS * 2, BACKOFF_FIRST_MS * 4, BACKOFF_MAX_MS, BACKOFF_MAX_MS];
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
    h.setDevices([dev("a", { state: "connected", last: "auth_failed" })]);
    h.reply.a = () => ({ ok: false, type: "auth_failed" });
    h.store.setActive(true);
    h.store.setExpanded(new Set(["a"]));
    await flush();
    await vi.advanceTimersByTimeAsync(READ_MS * 4);
    expect(h.count("/sessions")).toBe(1);
    expect(h.store.getSnapshot().sessions.a?.error).toBe("auth_failed");
    h.reply.a = () => ({ ok: true, sessions: [rowOf("a:1")] });
    await h.store.connect("a");
    expect(h.count("/sessions")).toBe(2);
    expect(h.store.getSnapshot().sessions.a?.error).toBeNull();
    h.store.stop();
  });
  it("never ask an offline device on their own, and ask once on Connect", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "offline", last: "unreachable" })]);
    h.reply.a = () => ({ ok: false, type: "unreachable" });
    h.store.setActive(true);
    h.store.setExpanded(new Set(["a"]));
    await vi.advanceTimersByTimeAsync(LIST_MS * 4);
    expect(h.count("/sessions")).toBe(0);
    await h.store.connect("a");
    expect(h.count("/sessions")).toBe(1);
    await vi.advanceTimersByTimeAsync(LIST_MS * 4);
    expect(h.count("/sessions")).toBe(1);
    h.store.stop();
  });
  it("run one at a time and are aborted when the device is collapsed", async () => {
    const h = harness();
    h.setDevices([dev("a", { state: "connected" })]);
    h.reply.a = () => ({ ok: true, sessions: [] });
    h.hold(true);
    h.store.setActive(true);
    h.store.setExpanded(new Set(["a"]));
    await flush();
    h.store.wake();
    h.store.setExpanded(new Set(["a"]));
    await flush();
    expect(h.count("/sessions")).toBe(1);
    expect(h.store.getSnapshot().reading).toEqual(["a"]);
    h.store.setExpanded(new Set());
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
    h.store.setExpanded(new Set(["a"]));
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
