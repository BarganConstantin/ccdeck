// The Sessions list with the machines added over SSH. A remote session is a
// row of the same groups as this machine's — one that needs you is in Needs
// you, in the order of its wait — carrying its device; the devices are lines
// at the foot of the list, each with its state in words and the one thing it
// offers; and a session of another machine stays its own row, opens on its own
// device and never on this one.
//
// Run, not read: SessionList is called under fake-react on sessions the real
// reducer built, with the devices store stubbed, as list-collapsed.test.ts
// does. What a browser does with the buttons is the browser check's.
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
import SessionList, { type Row } from "../components/SessionList";
import { DeviceLine, DevicesHead, GroupHead, RailRow } from "../components/RailParts";
import { applyEvent, initialState, type GraphState } from "../reducer";
import type { HookEnvelope, HookPayload } from "../types";
import { resetSessionsSeen } from "../session-seen";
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

const link = (state: DeviceInfo["link"]["state"], last: string | null = null, paused = false): DeviceInfo["link"] => ({ state, last, paused });
const dev = (id: string, l: DeviceInfo["link"]): DeviceInfo => ({ id, name: `Host ${id}`, alias: id, link: l });
const remote = (deviceId: string, id: string, over: Partial<RemoteSession> = {}): RemoteSession => ({
  key: `${deviceId}:${id}`, id, device: { id: deviceId, name: `Host ${deviceId}` }, provider: "claude", cwd: "/srv/app", project: "app",
  name: "Fix the login", model: null, state: "working", since: null, startedAt: null, lastEventAt: null, waiting: null, ...over,
});
const asking = (deviceId: string, id: string, since: number) => remote(deviceId, id, {
  name: `Ask ${id}`, state: "waiting", waiting: { kind: "asked", message: "Which one?", since, tool: "AskUserQuestion" }, lastEventAt: since,
});
const read = (...rows: RemoteSession[]) => ({ rows, remoteNow: null, error: null });

function deck(opts: { groups?: boolean } = {}) {
  vi.stubGlobal("document", { activeElement: null, hidden: false, documentElement: {}, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("window", { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, setTimeout, clearTimeout });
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
  const lines = () => nodes().filter(n => n.type === DeviceLine);
  const line = (id: string) => lines().find(n => n.props.id === id)!;
  const rows = () => nodes().filter(n => n.type === RailRow);
  const row = (id: string) => rows().find(n => (n.props.row as Row).sessionId === id)!;
  /** Each row's id under the group header it is drawn after. */
  const grouped = () => {
    const out: string[] = [];
    let group = "";
    for (const n of nodes()) {
      if (n.type === GroupHead) group = String(n.props.group);
      else if (n.type === RailRow) out.push(`${group}:${(n.props.row as Row).sessionId}`);
    }
    return out;
  };
  const shape = () => nodes().map(n => `${typeof n.type === "function" ? n.type.name : String(n.type)}:${String(n.key)}`);
  return { props, onSelect, onOpenRemote, onOpenDevices, nodes, lines, line, rows, row, grouped, shape, tree: () => m.tree, rerender: (x: Partial<typeof props> = {}) => m.rerender({ ...props, ...x }) };
}

beforeEach(() => {
  seq = 0;
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetSessionsSeen();
  store.state = { loaded: true, devices: [], sessions: {}, reading: [], settingUp: {}, setUpFailed: {} };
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
    expect(none.some(s => s.startsWith("DevicesHead") || s.startsWith("DeviceLine"))).toBe(false);
  });

  it("draws exactly today's tree with devices saved while Workspace is off", () => {
    const off = deck({ groups: false }).shape();
    store.state = { ...store.state, devices: [dev("a", link("connected"))], sessions: { a: read(remote("a", "1")) } };
    expect(deck({ groups: false }).shape()).toEqual(off);
  });
});

describe("a remote session in the groups", () => {
  it("joins its state's group beside this machine's, and is counted with them", () => {
    store.state = { ...store.state, devices: [dev("a", link("connected", "ok"))], sessions: { a: read(remote("a", "w1")) } };
    const d = deck();
    // Working (group 2) holds the local busy session and the remote one; Done
    // (group 3) the local finished one. No group of its own for the device.
    expect(d.grouped()).toContain("2:remote:a:w1");
    expect(d.grouped()).toContain("2:busy");
    expect(d.grouped()).toContain("3:done");
    const heading = all(d.tree(), e => e.props.className === "sl-count")[0];
    expect(heading.props.children).toBe(3);
  });

  it("puts a remote session that needs you in Needs you, in the order of its wait among this machine's", () => {
    store.state = { ...store.state,
      devices: [dev("a", link("connected", "ok")), dev("b", link("connected", "ok"))],
      sessions: { a: read(asking("a", "later", NOW - 10_000)), b: read(asking("b", "first", NOW - 60_000)) } };
    const d = deck();
    const waiting = d.grouped().filter(g => g.startsWith("0:"));
    expect(waiting).toEqual(["0:remote:b:first", "0:remote:a:later"]);
    expect(d.grouped()[0]).toBe("0:remote:b:first");
  });

  it("carries its device, so the row can name it", () => {
    store.state = { ...store.state, devices: [dev("a", link("connected", "ok"))], sessions: { a: read(remote("a", "w1")) } };
    const r = deck().row("remote:a:w1");
    expect((r.props.row as Row).device).toEqual({ id: "a", name: "Host a" });
    expect(r.props.showContext).toBe(true);
  });

  it("lists neither a finished session nor a tool Workspace cannot open", () => {
    store.state = { ...store.state, devices: [dev("a", link("connected", "ok"))],
      sessions: { a: read(remote("a", "gone", { state: "ended" }), remote("a", "other", { provider: "gemini" })) } };
    expect(deck().rows().some(r => String((r.props.row as Row).sessionId).startsWith("remote:"))).toBe(false);
  });

  it("is not listed for a device that is not connected", () => {
    store.state = { ...store.state, devices: [dev("a", link("offline", "unreachable"))], sessions: { a: read(remote("a", "w1")) } };
    expect(deck().rows().some(r => String((r.props.row as Row).sessionId).startsWith("remote:"))).toBe(false);
  });
});

describe("the devices at the foot", () => {
  it("follow the groups: a header with Add, then one line per device in order", () => {
    store.state = { ...store.state, devices: [dev("a", link("connected", "ok")), dev("b", link("offline"))], sessions: { a: read() } };
    const d = deck();
    const shape = d.shape();
    const at = shape.indexOf("DevicesHead:devices-head");
    expect(at).toBeGreaterThan(0);
    expect(shape.slice(at)).toEqual(["DevicesHead:devices-head", "DeviceLine:device-a", "DeviceLine:device-b"]);
    const add = d.nodes()[at].props.add as { label: string; run: () => void };
    expect(add.label).toBe("Add device");
    add.run();
    expect(d.onOpenDevices).toHaveBeenCalledWith({ add: true });
  });

  it("say what each holds or what is the matter, in words", () => {
    store.state = { ...store.state,
      devices: [
        dev("a", link("connected", "ok")), dev("w", link("connected", "ok")), dev("n", link("connected")),
        dev("c", link("connecting")), dev("o", link("offline", "unreachable")), dev("p", link("offline", null, true)),
        dev("s", link("offline", "version_too_old")), dev("e", link("offline", "failed")),
      ],
      sessions: { a: read(remote("a", "1"), remote("a", "2")), w: read(asking("w", "q", NOW - 5_000)) } };
    const d = deck();
    const said = Object.fromEntries(d.lines().map(l => [l.props.id, [l.props.status, l.props.summary]]));
    expect(said).toEqual({
      a: ["connected", "2 sessions"],
      w: ["connected", "1 waiting"],
      n: ["connected", "Connected"],
      c: ["connecting", "Connecting…"],
      o: ["offline", "Unreachable"],
      p: ["paused", "Disconnected"],
      s: ["needs-setup", "Needs setup"],
      e: ["error", "Sessions could not be read"],
    });
    expect(d.line("w").props.attention).toBe(true);
    expect(d.line("a").props.attention).toBe(false);
    // The same word and tone as the Devices dialog draws the device in.
    const tones = Object.fromEntries(d.lines().map(l => [l.props.id, l.props.tone]));
    expect(tones).toEqual({ a: "ok", w: "ok", n: "ok", c: "active", o: "err", p: "idle", s: "warn", e: "err" });
  });

  it("name the state in a connected line's accessible name, and say a changed host key in words", () => {
    store.state = { ...store.state,
      devices: [dev("a", link("connected", "ok")), dev("n", link("connected")), dev("k", link("offline", "host_key_changed")), dev("o", link("offline", "unreachable"))],
      sessions: { a: read(remote("a", "1")) } };
    const d = deck();
    const nameOf = (id: string) => {
      const props = d.line(id).props as Parameters<typeof DeviceLine>[0];
      return all(mount(DeviceLine as (p: typeof props) => unknown, props).tree, e => e.props.className === "sl-device-main")[0].props["aria-label"];
    };
    expect(nameOf("a")).toBe("Host a, Connected, 1 session");
    // The summary already is the state word: no repeat.
    expect(nameOf("n")).toBe("Host n, Connected");
    expect(nameOf("o")).toBe("Host o, Unreachable");
    expect(d.line("k").props.summary).toBe("Host key changed");
    expect(d.line("k").props.tone).toBe("warn");
    expect(nameOf("k")).toBe("Host k, Host key changed");
  });

  it("offer one action each: + on a connected one, Connect on a disconnected one, Retry on one that failed, nothing while it needs a person", () => {
    store.state = { ...store.state,
      devices: [dev("a", link("connected", "ok")), dev("p", link("offline", null, true)), dev("o", link("offline", "unreachable")), dev("s", link("offline", "auth_failed"))],
      sessions: { a: read() } };
    const d = deck();
    const act = (id: string) => d.line(id).props.act as { kind: string; label: string; run: () => void } | undefined;
    expect(act("a")).toMatchObject({ kind: "new", label: "New session on Host a" });
    act("a")!.run();
    expect(d.onOpenDevices).toHaveBeenCalledWith({ id: "a", startNew: true });
    expect(act("p")).toMatchObject({ kind: "text", label: "Connect" });
    act("p")!.run();
    expect(store.connect).toHaveBeenCalledWith("p");
    expect(act("o")).toMatchObject({ kind: "text", label: "Retry" });
    expect(act("s")).toBeUndefined();
  });

  it("open their device in the Devices dialog when the line is pressed", () => {
    store.state = { ...store.state, devices: [dev("s", link("offline", "auth_failed"))] };
    const d = deck();
    const open = d.line("s").props.open as { label: string; run: () => void };
    expect(open.label).toBe("Manage Host s");
    open.run();
    expect(d.onOpenDevices).toHaveBeenCalledWith({ id: "s" });
  });

  it("open the device in the Devices dialog, selected, from every needs-setup line (CCD-13)", () => {
    // The line itself is the direct action for a device that needs a person:
    // its problem and its fix are on the dialog's page for that device.
    const reasons = ["no_remote_ccdeck", "version_too_old", "ssh_missing", "host_key_unknown", "host_key_changed", "auth_failed"];
    store.state = { ...store.state, devices: reasons.map(r => dev(r, link("offline", r))) };
    const d = deck();
    for (const r of reasons) {
      const line = d.line(r);
      expect(line.props.status, r).toBe("needs-setup");
      const open = line.props.open as { label: string; run: () => void };
      expect(open, r).toBeTruthy();
      open.run();
      expect(d.onOpenDevices).toHaveBeenLastCalledWith({ id: r });
    }
  });

  it("show a device whose read is running as connecting, and hold its action", () => {
    store.state = { ...store.state, devices: [dev("o", link("offline"))], reading: ["o"] };
    const d = deck();
    expect(d.line("o").props).toMatchObject({ status: "connecting", summary: "Connecting…" });
    expect(d.line("o").props.act).toBeUndefined();
  });
});

describe("a session of another machine", () => {
  beforeEach(() => {
    store.state = { ...store.state,
      devices: [dev("a", link("connected", "ok")), dev("b", link("connected", "ok"))],
      sessions: { a: read(remote("a", "s1")), b: read(remote("b", "s1")) } };
  });

  it("stays its own row when the id and the title are the same on two devices", () => {
    const ids = deck().rows().map(r => (r.props.row as Row).sessionId).filter(id => id.startsWith("remote:")).sort();
    expect(ids).toEqual(["remote:a:s1", "remote:b:s1"]);
  });

  it("opens in Workspace on its own device, with that device's id, and never selects a local session", () => {
    const d = deck();
    (d.row("remote:b:s1").props.onSelect as (id: string) => void)("remote:b:s1");
    expect(d.onOpenRemote).toHaveBeenCalledTimes(1);
    expect(d.onOpenRemote).toHaveBeenCalledWith({
      id: "b", device: "Host b", title: "Fix the login", action: "open", sessionId: "s1", provider: "claude",
    });
    (d.row("remote:a:s1").props.onSelect as (id: string) => void)("remote:a:s1");
    expect(d.onOpenRemote).toHaveBeenLastCalledWith(expect.objectContaining({ id: "a", sessionId: "s1" }));
    expect(d.onSelect).not.toHaveBeenCalled();
  });

  it("does nothing, and never falls back to this machine, where Workspace cannot open it", () => {
    const d = deck();
    d.rerender({ onOpenRemote: undefined } as never);
    (d.row("remote:a:s1").props.onSelect as (id: string) => void)("remote:a:s1");
    expect(d.onSelect).not.toHaveBeenCalled();
  });

  it("marks the one Workspace has open", () => {
    const d = deck();
    d.rerender({ activeRemote: "remote:b:s1" });
    expect(d.row("remote:a:s1").props.selected).toBe(false);
    expect(d.row("remote:b:s1").props.selected).toBe(true);
  });

  it("has a pin (list-pinned-remote.test.ts) and no hide while it works, and renames on its own device", () => {
    const r = deck().row("remote:a:s1");
    expect((r.props.pin as { pinned: boolean }).pinned).toBe(false);
    expect(r.props.act).toBeUndefined();
    // Keyed by the list id, saved by its own route, not /api/session-name.
    expect(r.props.rename).toMatchObject({ sessionId: "remote:a:s1", provider: "claude" });
    expect(typeof r.props.rename.save).toBe("function");
  });
});
