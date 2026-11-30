// The Sessions list with the machines added over SSH: This device first with
// the groups it always had, one header per device, what each says for how its
// connection stands, the open set kept across reloads, the arrow keys on a
// header, and that a session of another machine stays its own row, opens on
// its own device and never on this one.
//
// Run, not read: SessionList is called under fake-react on sessions the real
// reducer built, with the devices store stubbed, as list-collapsed.test.ts
// does. What a browser does with the buttons is the browser check's.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);

const store = vi.hoisted(() => ({
  state: { loaded: true, devices: [] as unknown[], sessions: {} as Record<string, unknown>, reading: [] as string[] },
  connect: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../use-devices", () => ({
  useDevices: () => store.state,
  devicesStore: () => ({ connect: store.connect, refresh: store.refresh }),
}));

import { all, mount, textOf, type Drawn } from "./fake-react";
import SessionList from "../components/SessionList";
import { DeviceAction, DeviceHead, DeviceNote, GroupHead, RailRow } from "../components/RailParts";
import { applyEvent, initialState, type GraphState } from "../reducer";
import type { HookEnvelope, HookPayload } from "../types";
import { resetSessionsSeen } from "../session-seen";
import { LIST_DEVICES_KEY, loadDevicesOpen, withDeviceOpen, withLocalShut, NONE_OPEN } from "../list-devices";
import type { DeviceInfo, RemoteSession } from "../device-groups";

const T0 = 1_700_000_000_000;
const NOW = T0 + 120_000;
let seq = 0;
const send = (s: GraphState, sid: string, payload: Record<string, unknown>, at: number) =>
  applyEvent(s, { seq: ++seq, receivedAt: T0 + at, source: "hook", payload: { session_id: sid, ...payload } as HookPayload } as HookEnvelope);
function local(): GraphState {
  let s = initialState();
  s = send(s, "busy", { hook_event_name: "SessionStart", cwd: "/code/busy" }, 0);
  s = send(s, "busy", { hook_event_name: "UserPromptSubmit", prompt: "Refactor the parser" }, 1);
  s = send(s, "done", { hook_event_name: "SessionStart", cwd: "/code/done" }, 0);
  s = send(s, "done", { hook_event_name: "UserPromptSubmit", prompt: "Write docs" }, 1);
  return send(s, "done", { hook_event_name: "Stop" }, 5000);
}

const link = (state: DeviceInfo["link"]["state"], last: string | null = null): DeviceInfo["link"] => ({ state, last });
const dev = (id: string, l: DeviceInfo["link"]): DeviceInfo => ({ id, name: `Host ${id}`, alias: id, link: l });
const remote = (deviceId: string, id: string, over: Partial<RemoteSession> = {}): RemoteSession => ({
  key: `${deviceId}:${id}`, id, device: { id: deviceId, name: `Host ${deviceId}` }, provider: "claude", cwd: "/srv/app", project: "app",
  name: "Fix the login", model: null, state: "working", since: null, startedAt: null, lastEventAt: null, waiting: null, ...over,
});
const read = (...rows: RemoteSession[]) => ({ rows, remoteNow: null, error: null });

function fakeStore(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    setItem: (k: string, v: string) => { data.set(k, String(v)); },
    removeItem: (k: string) => { data.delete(k); },
  };
}

function deck(opts: { seed?: Record<string, string>; groups?: boolean } = {}) {
  const storage = fakeStore(opts.seed);
  vi.stubGlobal("document", { activeElement: null, hidden: false, documentElement: {}, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("window", { localStorage: storage, setTimeout, clearTimeout });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  vi.stubGlobal("CSS", { escape: (s: string) => s });
  const onSelect = vi.fn();
  const onOpenRemote = vi.fn();
  const onOpenDevices = vi.fn();
  const props = {
    state: local(), now: NOW, historyReady: true, selectedIds: new Set<string>(), onSelect, onClose: () => {},
    removedIds: new Set<string>(), landed: null, deviceGroups: opts.groups ?? true, onOpenRemote, onOpenDevices,
    activeRemote: null as string | null,
  };
  const m = mount(SessionList as (p: typeof props) => unknown, props);
  const nodes = () => ([] as unknown[]).concat(all(m.tree, e => e.props.className === "sl-rows")[0].props.children as unknown[]).flat()
    .filter((n): n is Drawn => !!n && typeof n === "object");
  const heads = () => nodes().filter(n => n.type === DeviceHead);
  const head = (id: string) => heads().find(n => n.props.id === id)!;
  const body = (id: string) => nodes().find(n => n.key === `body-${id}`);
  const rows = (id: string) => (body(id) ? all(body(id), e => e.type === RailRow) : []);
  const press = (id: string) => (head(id).props.onToggle as () => void)();
  const key = (id: string, k: string) => {
    let prevented = false;
    (head(id).props.onKeyDown as (e: object) => void)({ key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  const shape = () => nodes().map(n => `${typeof n.type === "function" ? n.type.name : String(n.type)}:${String(n.key)}`);
  return { storage, props, onSelect, onOpenRemote, onOpenDevices, nodes, heads, head, body, rows, press, key, shape, rerender: (x: Partial<typeof props> = {}) => m.rerender({ ...props, ...x }) };
}

beforeEach(() => {
  seq = 0;
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetSessionsSeen();
  store.state = { loaded: true, devices: [], sessions: {}, reading: [] };
  store.connect.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetSessionsSeen();
});

describe("the list as it was", () => {
  it("draws exactly today's tree while no device is saved", () => {
    const off = deck({ groups: false }).shape();
    const none = deck({ groups: true }).shape();
    expect(none).toEqual(off);
    expect(none.some(s => s.startsWith("DeviceHead") || s.startsWith("DeviceAction"))).toBe(false);
  });

  it("draws exactly today's tree with devices saved while Workspace is off", () => {
    const off = deck({ groups: false }).shape();
    store.state = { ...store.state, devices: [dev("a", link("connected"))], sessions: { a: read(remote("a", "1")) } };
    expect(deck({ groups: false }).shape()).toEqual(off);
  });
});

describe("with devices", () => {
  beforeEach(() => {
    store.state = { ...store.state, devices: [dev("a", link("connected")), dev("b", link("offline"))], sessions: { a: read(remote("a", "1")) } };
  });

  it("puts This device first, the local groups unchanged inside it, then each device and the Add device line", () => {
    const plain = deck({ groups: false }).shape();
    const d = deck();
    const shape = d.shape();
    expect(shape[0]).toBe("DeviceHead:device-local");
    expect(shape.slice(1, 1 + plain.length)).toEqual(plain);
    expect(shape.slice(1 + plain.length)).toEqual(["DeviceHead:device-a", "DeviceHead:device-b", "DeviceAction:add-device"]);
    expect(d.head("local").props).toMatchObject({ name: "This device", open: true });
  });

  it("starts every device shut and opens the Devices dialog from the Add device line", () => {
    const d = deck();
    expect(d.heads().map(h => [h.props.id, h.props.open])).toEqual([["local", true], ["a", false], ["b", false]]);
    expect(d.body("a")).toBeUndefined();
    const add = d.nodes().find(n => n.type === DeviceAction)!;
    (add.props.onPress as () => void)();
    expect(d.onOpenDevices).toHaveBeenCalledWith();
  });

  it("opens a device by a press and keeps the open set across a reload", () => {
    const d = deck();
    d.press("a");
    expect(d.head("a").props.open).toBe(true);
    expect(JSON.parse(d.storage.data.get(LIST_DEVICES_KEY)!)).toEqual({ open: ["a"], localShut: false });
    const saved = d.storage.data.get(LIST_DEVICES_KEY)!;
    d.press("a");
    expect(JSON.parse(d.storage.data.get(LIST_DEVICES_KEY)!).open).toEqual([]);
    const again = deck({ seed: { [LIST_DEVICES_KEY]: saved } });
    expect(again.head("a").props.open).toBe(true);
    expect(again.head("b").props.open).toBe(false);
  });

  it("shuts This device away with its groups and remembers it", () => {
    const d = deck();
    d.press("local");
    expect(d.shape()).toEqual(["DeviceHead:device-local", "DeviceHead:device-a", "DeviceHead:device-b", "DeviceAction:add-device"]);
    expect(JSON.parse(d.storage.data.get(LIST_DEVICES_KEY)!).localShut).toBe(true);
  });

  it("opens with ArrowRight and shuts with ArrowLeft on a header, and leaves other keys alone", () => {
    const d = deck();
    expect(d.key("a", "ArrowLeft")).toBe(false);
    expect(d.key("a", "ArrowRight")).toBe(true);
    expect(d.head("a").props.open).toBe(true);
    expect(d.key("a", "ArrowRight")).toBe(false);
    expect(d.key("a", "x")).toBe(false);
    expect(d.key("a", "ArrowLeft")).toBe(true);
    expect(d.head("a").props.open).toBe(false);
  });

  it("names the count for a connected device and the state for the others", () => {
    const d = deck();
    expect(d.head("a").props.summary).toBe("1");
    expect(d.head("b").props.summary).toBe("Offline");
  });
});

describe("a device's body", () => {
  const open = (...ids: string[]) => ({ [LIST_DEVICES_KEY]: JSON.stringify({ open: ids, localShut: false }) });
  const notes = (d: ReturnType<typeof deck>, id: string) => all(d.body(id), e => e.type === DeviceNote).map(textOf);
  const actions = (d: ReturnType<typeof deck>, id: string) => all(d.body(id), e => e.type === DeviceAction).map(e => String(e.props.label));

  it("lists a connected device's sessions by group, each a RailRow with its device", () => {
    store.state = { ...store.state, devices: [dev("a", link("connected", "ok"))], sessions: { a: read(
      remote("a", "1", { name: "Working one" }),
      remote("a", "2", { name: "Finished one", state: "idle" }),
      remote("a", "3", { name: "Asking", state: "waiting", waiting: { kind: "permission", message: "m", since: T0, tool: null } }),
    ) } };
    const d = deck({ seed: open("a") });
    expect(all(d.body("a"), e => e.type === GroupHead).map(e => e.props.group)).toEqual([0, 2, 3]);
    expect(d.rows("a").map(r => (r.props.row as { label: string }).label)).toEqual(["Asking", "Working one", "Finished one"]);
    expect(d.rows("a").every(r => (r.props.row as { device: { id: string } }).device.id === "a")).toBe(true);
    // No pin, hide or rename on a session of another machine.
    expect(d.rows("a").every(r => r.props.pin === undefined && r.props.act === undefined && r.props.rename === undefined)).toBe(true);
    expect(actions(d, "a")).toEqual(["Device settings"]);
  });

  it("says a connected device has none, and does not list a finished session", () => {
    store.state = { ...store.state, devices: [dev("a", link("connected", "ok"))], sessions: { a: read(remote("a", "1", { state: "ended" })) } };
    const d = deck({ seed: open("a") });
    expect(d.rows("a")).toHaveLength(0);
    expect(notes(d, "a")).toEqual(["No sessions on this device."]);
  });

  it("shows a loader while a connected device is being read", () => {
    store.state = { ...store.state, devices: [dev("a", link("connected"))], sessions: {}, reading: ["a"] };
    const d = deck({ seed: open("a") });
    expect(notes(d, "a")).toEqual(["Connecting…"]);
  });

  it("offers Connect on an offline device, and Connect asks the store for that device alone", () => {
    store.state = { ...store.state, devices: [dev("b", link("offline", "unreachable"))] };
    const d = deck({ seed: open("b") });
    expect(d.head("b").props.summary).toBe("Unreachable");
    expect(notes(d, "b")[0]).toMatch(/could not be reached/);
    expect(actions(d, "b")).toEqual(["Connect"]);
    (all(d.body("b"), e => e.type === DeviceAction)[0].props.onPress as () => void)();
    expect(store.connect).toHaveBeenCalledTimes(1);
    expect(store.connect).toHaveBeenCalledWith("b");
  });

  it("holds Connect while it is being asked", () => {
    store.state = { ...store.state, devices: [dev("b", link("offline"))], reading: ["b"] };
    const d = deck({ seed: open("b") });
    expect(all(d.body("b"), e => e.type === DeviceAction)[0].props.busy).toBe(true);
    expect(notes(d, "b")).toEqual(["Connecting…"]);
  });

  it("says what needs setting up and offers Devices, on that device", () => {
    store.state = { ...store.state, devices: [dev("c", link("offline", "version_too_old"))] };
    const d = deck({ seed: open("c") });
    expect(d.head("c").props.summary).toBe("Needs setup");
    expect(notes(d, "c")[0]).toMatch(/Update ccdeck/);
    expect(actions(d, "c")).toEqual(["Devices"]);
    (all(d.body("c"), e => e.type === DeviceAction)[0].props.onPress as () => void)();
    expect(d.onOpenDevices).toHaveBeenCalledWith({ id: "c" });
  });

  it("offers Retry on a device that failed", () => {
    store.state = { ...store.state, devices: [dev("e", link("offline", "failed"))] };
    const d = deck({ seed: open("e") });
    expect(actions(d, "e")).toEqual(["Retry"]);
  });

  it("shows a connecting device as connecting", () => {
    store.state = { ...store.state, devices: [dev("f", link("connecting"))] };
    const d = deck({ seed: open("f") });
    expect(d.head("f").props.summary).toBe("Connecting…");
    expect(notes(d, "f")).toEqual(["Connecting…"]);
  });
});

describe("a session of another machine", () => {
  beforeEach(() => {
    store.state = { ...store.state,
      devices: [dev("a", link("connected", "ok")), dev("b", link("connected", "ok"))],
      sessions: { a: read(remote("a", "s1")), b: read(remote("b", "s1")) } };
  });
  const open = { [LIST_DEVICES_KEY]: JSON.stringify({ open: ["a", "b"], localShut: false }) };

  it("stays its own row when the id and the title are the same on two devices", () => {
    const d = deck({ seed: open });
    const ids = [...d.rows("a"), ...d.rows("b")].map(r => (r.props.row as { sessionId: string }).sessionId);
    expect(ids).toEqual(["remote:a:s1", "remote:b:s1"]);
    expect(new Set(ids).size).toBe(2);
    expect(ids.some(id => id === "s1")).toBe(false);
  });

  it("opens in Workspace on its own device, with that device's id, and never selects a local session", () => {
    const d = deck({ seed: open });
    (d.rows("b")[0].props.onSelect as (id: string) => void)("remote:b:s1");
    expect(d.onOpenRemote).toHaveBeenCalledTimes(1);
    expect(d.onOpenRemote).toHaveBeenCalledWith({
      id: "b", device: "Host b", title: "Fix the login", action: "open", sessionId: "s1", provider: "claude",
    });
    (d.rows("a")[0].props.onSelect as (id: string) => void)("remote:a:s1");
    expect(d.onOpenRemote).toHaveBeenLastCalledWith(expect.objectContaining({ id: "a", sessionId: "s1" }));
    expect(d.onSelect).not.toHaveBeenCalled();
  });

  it("does nothing, and never falls back to this machine, where Workspace cannot open it", () => {
    const d = deck({ seed: open });
    d.rerender({ onOpenRemote: undefined } as never);
    (d.rows("a")[0].props.onSelect as (id: string) => void)("remote:a:s1");
    expect(d.onSelect).not.toHaveBeenCalled();
  });

  it("marks the one Workspace has open", () => {
    const d = deck({ seed: open });
    d.rerender({ activeRemote: "remote:b:s1" });
    expect(d.rows("a")[0].props.selected).toBe(false);
    expect(d.rows("b")[0].props.selected).toBe(true);
  });

  it("starts a new session on the device whose header's icon was pressed", () => {
    const d = deck();
    const plus = d.head("a").props.newSession as { label: string; run: () => void };
    expect(plus.label).toBe("New session on Host a");
    plus.run();
    expect(d.onOpenDevices).toHaveBeenCalledTimes(1);
    expect(d.onOpenDevices).toHaveBeenCalledWith({ id: "a", startNew: true });
  });

  it("offers no new session on a device that is not connected", () => {
    store.state = { ...store.state, devices: [dev("a", link("offline"))] };
    expect(deck().head("a").props.newSession).toBeUndefined();
  });
});

describe("the stored open set (list-devices.ts)", () => {
  it("reads nothing, garbage and a blocked store as none open and This device open", () => {
    vi.stubGlobal("window", { localStorage: fakeStore() });
    expect(loadDevicesOpen()).toEqual(NONE_OPEN);
    vi.stubGlobal("window", { localStorage: fakeStore({ [LIST_DEVICES_KEY]: "{nope" }) });
    expect(loadDevicesOpen()).toEqual(NONE_OPEN);
    vi.stubGlobal("window", { localStorage: fakeStore({ [LIST_DEVICES_KEY]: JSON.stringify({ open: ["a", 3, null], localShut: "yes" }) }) });
    expect(loadDevicesOpen()).toEqual({ open: new Set(["a"]), localShut: false });
  });
  it("returns the same object when nothing changes", () => {
    expect(withDeviceOpen(NONE_OPEN, "a", false)).toBe(NONE_OPEN);
    expect(withLocalShut(NONE_OPEN, false)).toBe(NONE_OPEN);
    expect(withDeviceOpen(NONE_OPEN, "a", true).open.has("a")).toBe(true);
  });
});
