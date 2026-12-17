// Which machine's sessions the Sessions list shows (sessions-scope.ts): the
// pure rules, then the list itself under fake-react, as sessions-by-device.test.ts
// runs it. A scope narrows the list and nothing else: this machine's rows, one
// device's rows and line, or all of it as it was.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);

const store = vi.hoisted(() => ({
  state: { loaded: true, devices: [] as unknown[], sessions: {} as Record<string, unknown>, reading: [] as string[], settingUp: {} as Record<string, string>, setUpFailed: {} as Record<string, unknown> },
  connect: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../use-devices", () => ({
  useDevices: () => store.state,
  devicesStore: () => ({ connect: store.connect, refresh: store.refresh }),
}));

import { all, mount, type Drawn } from "./fake-react";
import SessionList, { RAIL_NEW_SESSION_ID, type Row } from "../components/SessionList";
import SessionsScopeMenu from "../components/SessionsScopeMenu";
import AnchoredPopover from "../components/AnchoredPopover";
import { DeviceLine, DevicesHead, GroupHead, HiddenLine, RailRow, ShellRow } from "../components/RailParts";
import { applyEvent, initialState, type GraphState } from "../reducer";
import type { HookEnvelope, HookPayload } from "../types";
import { resetSessionsSeen } from "../session-seen";
import type { DeviceInfo, RemoteSession } from "../device-groups";
import { SESSIONS_SCOPE_KEY, deviceScope, loadScope, resolveScope, rowInScope, saveScope, scopeDevice } from "../sessions-scope";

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

const link = (state: DeviceInfo["link"]["state"], last: string | null = null, paused = false): DeviceInfo["link"] => ({ state, last, paused });
const dev = (id: string, l: DeviceInfo["link"]): DeviceInfo => ({ id, name: `Host ${id}`, alias: id, link: l });
const remote = (deviceId: string, id: string, over: Partial<RemoteSession> = {}): RemoteSession => ({
  key: `${deviceId}:${id}`, id, device: { id: deviceId, name: `Host ${deviceId}` }, provider: "claude", cwd: "/srv/app", project: "app",
  name: "Fix the login", model: null, state: "working", since: null, startedAt: null, lastEventAt: null, waiting: null, ...over,
});
const read = (...rows: RemoteSession[]) => ({ rows, remoteNow: null, error: null });

/** A localStorage that remembers, so a choice survives a second mount. */
let kept: Map<string, string>;
/** Every list mounted, taken away after the test: the terminals' poll listens on the window. */
let live: { unmount(): void }[] = [];

function deck(opts: { groups?: boolean; newSession?: boolean; removed?: string[]; always?: boolean } = {}) {
  vi.stubGlobal("document", { activeElement: null, hidden: false, visibilityState: "visible", documentElement: {}, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("window", {
    localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } },
    setTimeout, clearTimeout, setInterval, clearInterval, addEventListener: () => {}, removeEventListener: () => {},
  });
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  vi.stubGlobal("CSS", { escape: (s: string) => s });
  const onOpenDevices = vi.fn();
  const onNewSession = vi.fn();
  const props = {
    state: local(), now: NOW, historyReady: true, selectedIds: new Set<string>(), onSelect: vi.fn(), onClose: () => {},
    removedIds: new Set<string>(opts.removed), landed: null, deviceGroups: opts.groups ?? true, onOpenRemote: vi.fn(), onOpenDevices,
    onNewSession: opts.newSession === false ? undefined : onNewSession,
    onBringBackAll: vi.fn(),
    shells: { open: [{ key: "sh1", cwd: "/tmp" }], activeKey: null as string | null, onPress: vi.fn() },
    activeRemote: null as string | null,
    scopeAlways: opts.always,
  };
  const m = mount(SessionList as (p: typeof props) => unknown, props);
  live.push(m);
  const nodes = () => ([] as unknown[]).concat(all(m.tree, e => e.props.className === "sl-rows")[0].props.children as unknown[]).flat()
    .filter((n): n is Drawn => !!n && typeof n === "object");
  const menu = () => all(m.tree, e => e.type === SessionsScopeMenu)[0] as Drawn | undefined;
  const pick = (scope: string) => (menu()!.props.onPick as (s: string) => void)(scope);
  const rowIds = () => nodes().filter(n => n.type === RailRow).map(n => (n.props.row as Row).sessionId);
  const kinds = (type: unknown) => nodes().filter(n => n.type === type);
  const plus = () => all(m.tree, e => e.props.id === RAIL_NEW_SESSION_ID)[0];
  const count = () => all(m.tree, e => e.props.className === "sl-count")[0].props.children;
  const shape = () => nodes().map(n => `${typeof n.type === "function" ? n.type.name : String(n.type)}:${String(n.key)}`);
  const header = () => all(m.tree, e => e.props.className === "sl-header")[0];
  const foot = () => all(m.tree, e => e.props.className === "sl-foot");
  return { props, onOpenDevices, onNewSession, nodes, menu, pick, rowIds, kinds, plus, count, shape, header, foot, tree: () => m.tree };
}

/** Two devices, one with sessions; a hidden local session is not needed: the
 *  Hidden line is asserted by its absence, which holds either way. */
function devices() {
  store.state = { ...store.state,
    devices: [dev("a", link("connected", "ok")), dev("b", link("connected", "ok"))],
    sessions: { a: read(remote("a", "a1"), remote("a", "a2")), b: read(remote("b", "b1")) } };
}

beforeEach(() => {
  seq = 0;
  kept = new Map();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetSessionsSeen();
  store.state = { loaded: true, devices: [], sessions: {}, reading: [], settingUp: {}, setUpFailed: {} };
  store.connect.mockReset();
});
afterEach(() => {
  for (const m of live) m.unmount();
  live = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetSessionsSeen();
});

describe("the scope rules", () => {
  it("names a device's scope apart from all and local", () => {
    expect(scopeDevice(deviceScope("all"))).toBe("all");
    expect(deviceScope("all")).not.toBe("all");
    expect(scopeDevice("all")).toBeNull();
    expect(scopeDevice("local")).toBeNull();
  });

  it("keeps a device's scope while it is saved and falls back to all when it is not", () => {
    expect(resolveScope(deviceScope("a"), [{ id: "a" }])).toBe(deviceScope("a"));
    expect(resolveScope(deviceScope("gone"), [{ id: "a" }])).toBe("all");
    expect(resolveScope("local", [])).toBe("local");
    expect(resolveScope("all", [])).toBe("all");
  });

  it("filters rows: this machine's carry no device", () => {
    const mine = {};
    const theirs = { device: { id: "a" } };
    const other = { device: { id: "b" } };
    expect([mine, theirs, other].map(r => rowInScope(r, "all"))).toEqual([true, true, true]);
    expect([mine, theirs, other].map(r => rowInScope(r, "local"))).toEqual([true, false, false]);
    expect([mine, theirs, other].map(r => rowInScope(r, deviceScope("a")))).toEqual([false, true, false]);
  });

  it("stores the choice, and reads anything else as all", () => {
    kept = new Map();
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } } });
    expect(loadScope()).toBe("all");
    saveScope(deviceScope("a"));
    expect(kept.get(SESSIONS_SCOPE_KEY)).toBe("device:a");
    expect(loadScope()).toBe("device:a");
    saveScope("local");
    expect(loadScope()).toBe("local");
    kept.set(SESSIONS_SCOPE_KEY, "device:");
    expect(loadScope()).toBe("all");
    kept.set(SESSIONS_SCOPE_KEY, "nonsense");
    expect(loadScope()).toBe("all");
  });

  it("reads all where the store throws", () => {
    vi.stubGlobal("window", { localStorage: { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } } });
    expect(loadScope()).toBe("all");
    expect(() => saveScope("local")).not.toThrow();
  });
});

describe("the list without devices", () => {
  it("draws no scope button, and the same tree as with Workspace off", () => {
    const off = deck({ groups: false });
    const none = deck({ groups: true });
    expect(none.menu()).toBeUndefined();
    expect(off.menu()).toBeUndefined();
    expect(none.shape()).toEqual(off.shape());
  });

  it("ignores a stored device scope", () => {
    kept.set(SESSIONS_SCOPE_KEY, "device:a");
    const d = deck();
    expect(d.menu()).toBeUndefined();
    expect(d.rowIds()).toEqual(expect.arrayContaining(["busy", "done"]));
  });
});

describe("the scope button", () => {
  it("is in the header, before its end, with all and this device and one item per device", () => {
    devices();
    const d = deck();
    const kids = d.header().props.children as unknown[];
    const at = kids.findIndex(k => !!k && (k as Drawn).type === SessionsScopeMenu);
    const end = kids.findIndex(k => !!k && (k as Drawn).props?.className === "sl-header-end");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(end);
    const items = d.menu()!.props.items as { scope: string; label: string; status?: string }[];
    expect(items.map(i => i.scope)).toEqual(["all", "local", "device:a", "device:b"]);
    expect(items.map(i => i.label)).toEqual(["All devices", "This device", "Host a", "Host b"]);
    expect(items[2].status).toBe("connected");
    expect(d.menu()!.props.current).toBe("all");
  });

  it("opens an anchored menu of radio items, the current one checked, and picking closes it", () => {
    devices();
    let current = "device:a";
    const items = [
      { scope: "all", label: "All devices" }, { scope: "local", label: "This device" }, { scope: "device:a", label: "Host a", status: "connected" },
    ];
    const onPick = vi.fn((s: string) => { current = s; });
    const m = mount(SessionsScopeMenu as (p: unknown) => unknown, { current, items, onPick });
    live.push(m);
    const button = all(m.tree, e => e.props.id === "sl-scope")[0];
    expect(button.props["aria-haspopup"]).toBe("menu");
    expect(button.props["aria-expanded"]).toBe(false);
    expect(button.props["aria-label"]).toBe("Show sessions from: Host a");
    expect(all(m.tree, e => e.type === AnchoredPopover)).toHaveLength(0);
    (button.props.onClick as () => void)();
    const popover = all(m.tree, e => e.type === AnchoredPopover)[0];
    expect(popover.props.role).toBe("menu");
    const radios = all(m.tree, e => e.props.role === "menuitemradio");
    expect(radios.map(r => r.props["aria-checked"])).toEqual([false, false, true]);
    (radios[1].props.onClick as () => void)();
    expect(onPick).toHaveBeenCalledWith("local");
    expect(all(m.tree, e => e.type === AnchoredPopover)).toHaveLength(0);
    expect(current).toBe("local");
  });
});

describe("scope: this device", () => {
  it("draws this machine's rows and plain terminals, and no remote row, Devices head or device line", () => {
    devices();
    const d = deck();
    expect(d.rowIds()).toEqual(expect.arrayContaining(["busy", "done", "remote:a:a1", "remote:b:b1"]));
    d.pick("local");
    expect(d.rowIds().sort()).toEqual(["busy", "done"]);
    expect(d.kinds(DevicesHead)).toHaveLength(0);
    expect(d.kinds(DeviceLine)).toHaveLength(0);
    expect(d.kinds(ShellRow).length).toBe(1);
    expect(d.count()).toBe(2);
    expect(d.menu()!.props.current).toBe("local");
  });

  it("is kept for the next mount", () => {
    devices();
    deck().pick("local");
    const again = deck();
    expect(again.menu()!.props.current).toBe("local");
    expect(again.rowIds().sort()).toEqual(["busy", "done"]);
  });

  it("keeps the Plus as the new-session launch", () => {
    devices();
    const d = deck();
    d.pick("local");
    (d.plus().props.onClick as (e: unknown) => void)({ currentTarget: "anchor" });
    expect(d.onNewSession).toHaveBeenCalledWith("anchor");
    expect(d.onOpenDevices).not.toHaveBeenCalled();
  });
});

describe("scope: one device", () => {
  it("draws that device's rows and its line alone, with no local row, terminals or Bring back", () => {
    devices();
    const d = deck({ removed: ["busy"] });
    expect(d.foot()).toHaveLength(1);
    d.pick("device:a");
    expect(d.foot()).toHaveLength(0);
    expect(d.rowIds().sort()).toEqual(["remote:a:a1", "remote:a:a2"]);
    expect(d.kinds(DevicesHead)).toHaveLength(1);
    expect(d.kinds(DeviceLine).map(n => n.props.id)).toEqual(["a"]);
    expect(d.kinds(ShellRow)).toHaveLength(0);
    expect(d.kinds(HiddenLine)).toHaveLength(0);
    expect(d.kinds(GroupHead).every(n => n.props.group !== "terminals")).toBe(true);
    expect(d.count()).toBe(2);
    expect(d.menu()!.props.current).toBe("device:a");
  });

  it("starts a session on the device from the Plus, named for it", () => {
    devices();
    const d = deck();
    d.pick("device:b");
    const plus = d.plus();
    expect(plus.props["aria-label"]).toBe("New session on Host b");
    expect(plus.props.title).toBe("New session on Host b");
    (plus.props.onClick as (e: unknown) => void)({ currentTarget: "anchor" });
    expect(d.onOpenDevices).toHaveBeenCalledWith({ id: "b", startNew: true });
    expect(d.onNewSession).not.toHaveBeenCalled();
  });

  it("keeps the Plus as it is when nothing opens a device", () => {
    devices();
    const d = deck();
    d.props.onOpenDevices = undefined as never;
    // Same mount, so rebuild it without the handler.
    const bare = (() => {
      const props = { ...d.props };
      const m = mount(SessionList as (p: typeof props) => unknown, props);
      live.push(m);
      return m;
    })();
    const menu = all(bare.tree, e => e.type === SessionsScopeMenu)[0];
    (menu.props.onPick as (s: string) => void)("device:a");
    const plus = all(bare.tree, e => e.props.id === RAIL_NEW_SESSION_ID)[0];
    (plus.props.onClick as (e: unknown) => void)({ currentTarget: "anchor" });
    expect(d.onNewSession).toHaveBeenCalledWith("anchor");
  });

  it("falls back to all for a device that is no longer saved", () => {
    devices();
    kept.set(SESSIONS_SCOPE_KEY, "device:gone");
    const d = deck();
    expect(d.menu()!.props.current).toBe("all");
    expect(d.rowIds()).toEqual(expect.arrayContaining(["busy", "done", "remote:a:a1", "remote:b:b1"]));
    expect(d.kinds(DeviceLine)).toHaveLength(2);
    expect(d.count()).toBe(5);
  });

  it("draws no empty notice and still draws the line when the device has no rows yet", () => {
    store.state = { ...store.state, devices: [dev("a", link("offline", null))], sessions: {} };
    const d = deck();
    d.pick("device:a");
    expect(d.rowIds()).toEqual([]);
    expect(d.kinds(DeviceLine)).toHaveLength(1);
    expect(d.nodes().some(n => n.props.className === "sl-empty")).toBe(false);
    expect(d.count()).toBe(0);
  });
});

describe("scope: all", () => {
  it("is exactly the list with devices as it was", () => {
    devices();
    const d = deck();
    expect(d.rowIds()).toHaveLength(5);
    expect(d.kinds(DeviceLine)).toHaveLength(2);
    expect(d.kinds(DevicesHead)).toHaveLength(1);
    d.pick("device:a");
    d.pick("all");
    expect(d.rowIds()).toHaveLength(5);
    expect(d.kinds(DeviceLine)).toHaveLength(2);
  });
});

describe("the scope button where it is always there (desktop)", () => {
  it("reads This device with no device saved, and its menu ends with a rule and Add device…", () => {
    const d = deck({ always: true });
    const menu = d.menu()!;
    expect(menu).toBeDefined();
    const items = menu.props.items as { scope: string; label: string }[];
    expect(items.map(i => i.label)).toEqual(["This device"]);
    expect(menu.props.current).toBe("all");
    expect(menu.props.action).toMatchObject({ label: "Add device…" });
    (menu.props.action as { run: () => void }).run();
    expect(d.onOpenDevices).toHaveBeenCalledWith({ add: true });
  });

  it("ends the menu with Manage devices… once a device is saved, and that opens the Devices dialog", () => {
    devices();
    const d = deck({ always: true });
    const menu = d.menu()!;
    expect((menu.props.items as { scope: string }[]).map(i => i.scope)).toEqual(["all", "local", "device:a", "device:b"]);
    expect(menu.props.action).toMatchObject({ label: "Manage devices…" });
    (menu.props.action as { run: () => void }).run();
    expect(d.onOpenDevices).toHaveBeenCalledWith();
  });

  it("is not drawn without the flag (phone), nor without Workspace", () => {
    expect(deck({ always: false }).menu()).toBeUndefined();
    expect(deck({ always: true, groups: false }).menu()).toBeUndefined();
  });

  it("draws the action after a separator that is not a keyboard stop, and Enter-press closes the menu", () => {
    const onAct = vi.fn();
    const m = mount(SessionsScopeMenu as (p: unknown) => unknown, {
      current: "all", items: [{ scope: "all", label: "This device" }], onPick: vi.fn(), action: { label: "Add device…", run: onAct },
    });
    live.push(m);
    (all(m.tree, e => e.props.id === "sl-scope")[0].props.onClick as () => void)();
    const pop = all(m.tree, e => e.type === AnchoredPopover)[0];
    const kids = ([] as Drawn[]).concat(pop.props.children as Drawn[]).flat().filter(Boolean) as Drawn[];
    const sep = kids.findIndex(k => k.props.role === "separator");
    expect(sep).toBeGreaterThan(0);
    expect(kids[sep].props.tabIndex).toBeUndefined();
    const act = kids[sep + 1];
    expect(act.props.role).toBe("menuitem");
    (act.props.onClick as () => void)();
    expect(onAct).toHaveBeenCalledTimes(1);
    expect(all(m.tree, e => e.type === AnchoredPopover)).toHaveLength(0);
  });
});
