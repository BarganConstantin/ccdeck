// Closing a row from the Sessions list. A plain terminal's row has an End
// terminal ×, which stops the shell through the route the pane's own End
// terminal uses, and the row leaves at once. A device's row has Hide from
// list and Show in list, as this machine's have, kept on this machine.
// Run under fake-react as sessions-scope.test.ts runs the list.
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
const api = vi.hoisted(() => ({
  listShells: vi.fn(),
  endTerminal: vi.fn(),
}));
vi.mock("../terminal-api", async importOriginal => ({ ...(await importOriginal<typeof import("../terminal-api")>()), listShells: api.listShells, endTerminal: api.endTerminal }));

import { all, flush, mount, type Drawn } from "./fake-react";
import SessionList, { type Row } from "../components/SessionList";
import { HiddenLine, RailRow, ShellRow, hideOnDelete, type RowAct } from "../components/RailParts";
import { initialState } from "../reducer";
import { resetSessionsSeen } from "../session-seen";
import { LIST_HIDDEN_KEY, canHideRow, hiddenLifted, prunedHidden } from "../list-hidden";
import type { DeviceInfo, RemoteSession } from "../device-groups";

const T0 = 1_700_000_000_000;
const NOW = T0 + 120_000;
const link = (): DeviceInfo["link"] => ({ state: "connected", last: "ok", paused: false });
const dev = (id: string): DeviceInfo => ({ id, name: `Host ${id}`, alias: id, link: link() });
const remote = (deviceId: string, id: string, state: RemoteSession["state"]): RemoteSession => ({
  key: `${deviceId}:${id}`, id, device: { id: deviceId, name: `Host ${deviceId}` }, provider: "claude", cwd: "/srv/app", project: "app",
  name: id, model: null, state, since: null, startedAt: null, lastEventAt: null, waiting: null,
});
const read = (...rows: RemoteSession[]) => ({ rows, remoteNow: null, error: null });

let kept: Map<string, string>;
let live: { unmount(): void }[] = [];

function deck(opts: { shells?: boolean } = {}) {
  vi.stubGlobal("document", { activeElement: null, hidden: false, visibilityState: "visible", documentElement: {}, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("window", {
    localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } },
    setTimeout, clearTimeout, setInterval, clearInterval, addEventListener: () => {}, removeEventListener: () => {},
  });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  vi.stubGlobal("CSS", { escape: (s: string) => s });
  const onClose = vi.fn();
  const props = {
    state: initialState(), now: NOW, historyReady: true, selectedIds: new Set<string>(), onSelect: vi.fn(), onClose: () => {},
    removedIds: new Set<string>(), landed: null, deviceGroups: true, onOpenRemote: vi.fn(), onOpenDevices: vi.fn(), onBringBackAll: vi.fn(),
    shells: opts.shells ? { open: [{ key: "sh1", cwd: "/tmp/a" }, { key: "sh2", cwd: "/tmp/b" }], activeKey: null as string | null, onPress: vi.fn(), onClose } : undefined,
    activeRemote: null as string | null,
  };
  const m = mount(SessionList as (p: typeof props) => unknown, props);
  live.push(m);
  const rows = () => all(m.tree, e => e.type === RailRow);
  const ids = () => rows().filter(e => !e.props.leaving).map(e => (e.props.row as Row).sessionId);
  const rowOf = (id: string) => rows().filter(e => !e.props.leaving).find(e => (e.props.row as Row).sessionId === id);
  const act = (id: string) => rowOf(id)?.props.act as RowAct | undefined;
  const from = { closest: () => null } as unknown as HTMLElement;
  const line = () => all(m.tree, e => e.type === HiddenLine)[0];
  const shellRows = () => all(m.tree, e => e.type === ShellRow);
  return { props, onClose, m, ids, act, from, line, shellRows, rowOf };
}

beforeEach(() => {
  kept = new Map();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  resetSessionsSeen();
  api.listShells.mockReset();
  api.endTerminal.mockReset();
  store.state = { loaded: true, devices: [], sessions: {}, reading: [], settingUp: {}, setUpFailed: {} };
});
afterEach(() => {
  for (const m of live) m.unmount();
  live = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetSessionsSeen();
});

describe("End terminal on a terminal's row", () => {
  const shells = [
    { name: "ccdeck-shell-aaaaaaaa", key: "sh1", cwd: "/tmp/a", live: true, created: 1 },
    { name: "ccdeck-shell-bbbbbbbb", key: "sh2", cwd: "/tmp/b", live: true, created: 2 },
  ];

  it("draws the × with the pane's own label, and shares the eye's slot and class", () => {
    vi.stubGlobal("document", { activeElement: null });
    const draw = (end?: () => void) => mount(ShellRow as (p: object) => unknown, { shellKey: "k", name: "zsh", path: "~", state: "open", active: false, onPress: () => {}, end });
    const withEnd = draw(() => {});
    live.push(withEnd);
    const x = all(withEnd.tree, e => e.type === "button" && e.props["aria-label"] === "End terminal")[0];
    expect(x.props["aria-label"]).toBe("End terminal");
    expect(x.props.title).toContain("End terminal");
    expect(x.props.className).toBe("sl-row-act sl-row-hide");
    const without = draw();
    live.push(without);
    expect(all(without.tree, e => String(e.props.className).includes("sl-row-act"))).toHaveLength(0);
  });

  it("calls the end route with the shell's name, closes its tab and drops the row at once", async () => {
    api.listShells.mockResolvedValue({ ok: true, shells });
    api.endTerminal.mockResolvedValue({ ok: true, ended: true });
    const d = deck({ shells: true });
    await flush();
    expect(d.shellRows()).toHaveLength(2);
    const end = d.shellRows()[0].props.end as (from: HTMLElement) => void;
    end(d.from);
    expect(d.shellRows().map(r => r.props.shellKey)).toEqual(["sh2"]);
    expect(api.endTerminal).toHaveBeenCalledWith("ccdeck-shell-aaaaaaaa");
    await flush();
    expect(d.onClose).toHaveBeenCalledWith("sh1");
    expect(d.shellRows().map(r => r.props.shellKey)).toEqual(["sh2"]);
  });

  it("brings the row back, and closes no tab, when the deck refuses", async () => {
    api.listShells.mockResolvedValue({ ok: true, shells });
    api.endTerminal.mockResolvedValue({ ok: false, reason: "network" });
    const d = deck({ shells: true });
    await flush();
    (d.shellRows()[0].props.end as (from: HTMLElement) => void)(d.from);
    await flush();
    expect(d.onClose).not.toHaveBeenCalled();
    expect(d.shellRows()).toHaveLength(2);
  });

  it("offers no × for a terminal the deck has not named yet", async () => {
    api.listShells.mockResolvedValue({ ok: true, shells: [shells[1]] });
    const d = deck({ shells: true });
    await flush();
    const by = Object.fromEntries(d.shellRows().map(r => [r.props.shellKey as string, r.props.end]));
    expect(by.sh1).toBeUndefined();
    expect(by.sh2).toBeTypeOf("function");
  });

  it("is what Delete does on a row the keyboard is on, and only then", () => {
    const end = vi.fn();
    const key = hideOnDelete("sh1", (_id, from) => end(from), () => true)!;
    const e = { key: "Delete", repeat: false, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, target: {}, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(key(e)).toBe(true);
    expect(end).toHaveBeenCalledTimes(1);
    expect(hideOnDelete("sh1", end, () => false)!(e)).toBe(false);
  });
});

describe("Hide from list on a device's row", () => {
  beforeEach(() => {
    store.state = { ...store.state, devices: [dev("a")], sessions: { a: read(remote("a", "idle1", "idle"), remote("a", "busy1", "working")) } };
  });

  it("offers the eye on a finished row and not on a working one", () => {
    const d = deck();
    expect(d.act("remote:a:idle1")?.kind).toBe("hide");
    expect(d.act("remote:a:busy1")).toBeUndefined();
  });

  it("hides into Hidden · 1 under a key with the device in it, and Show in list brings it back", () => {
    const d = deck();
    d.act("remote:a:idle1")!.run("remote:a:idle1", d.from);
    expect(d.ids()).not.toContain("remote:a:idle1");
    expect(d.ids()).toContain("remote:a:busy1");
    expect(d.line().props).toMatchObject({ count: 1, open: false });
    const marks = JSON.parse(kept.get(LIST_HIDDEN_KEY)!) as [string, number][];
    expect(marks.map(m => m[0])).toEqual(["remote:a:idle1"]);
    (d.line().props.onToggle as () => void)();
    expect(d.ids()).toContain("remote:a:idle1");
    expect(d.act("remote:a:idle1")?.kind).toBe("show");
    d.act("remote:a:idle1")!.run("remote:a:idle1", d.from);
    expect(all(d.m.tree, e => e.type === HiddenLine)).toHaveLength(0);
    expect(d.ids()).toContain("remote:a:idle1");
    expect(d.act("remote:a:idle1")?.kind).toBe("hide");
  });

  it("comes back by itself when the session works again, and survives the pruning", () => {
    const d = deck();
    d.act("remote:a:idle1")!.run("remote:a:idle1", d.from);
    expect(d.ids()).not.toContain("remote:a:idle1");
    store.state = { ...store.state, sessions: { a: read(remote("a", "idle1", "working"), remote("a", "busy1", "working")) } };
    d.m.rerender();
    expect(d.ids()).toContain("remote:a:idle1");
    expect(kept.get(LIST_HIDDEN_KEY)).toBe("[]");
  });

  it("follows the same rank rule as a session of this machine", () => {
    expect(canHideRow(0)).toBe(false);
    expect(canHideRow(2)).toBe(false);
    expect(canHideRow(3)).toBe(true);
    const marks = new Map([["remote:a:x", 1]]);
    expect(hiddenLifted(marks, () => 2, [])).toEqual(["remote:a:x"]);
    expect(hiddenLifted(marks, () => 3, [])).toEqual([]);
    expect(prunedHidden(marks, () => true)).toBe(marks);
  });
});
