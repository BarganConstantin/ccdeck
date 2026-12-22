// A session row in the Devices dialog dragged onto a Workspace pane: the drag it
// makes (the page's own session drag, by the remote row id a click opens), the
// dialog stepping aside while it is carried and leaving once a pane took it.
// Read-only rows (no Workspace, or a provider the pane cannot draw) stay as they were.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentDrag, endDrag, SESSION_DRAG } from "../split-drag";
import { mount, all, one, flush } from "./fake-react";

vi.mock("react", async () => (await import("./fake-react")).react);
vi.mock("react-dom", async orig => ({ ...(await orig<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));
vi.mock("../components/use-modal-dismiss", async orig => ({
  ...(await orig<typeof import("../components/use-modal-dismiss")>()),
  useModalDismiss: () => ({ current: null }),
}));
vi.mock("../use-shell-available", () => ({ useShellAvailable: () => false }));
vi.mock("../remote-panes", () => ({ rememberRemotePane: vi.fn(), remotePaneFacts: vi.fn(() => null) }));

const device = { id: "d1", name: "studio", link: { state: "connected", checkedAt: 1, last: "ok" } };
const session = (over: Record<string, unknown> = {}) => ({
  key: "d1:s1", id: "s1", provider: "claude", cwd: "/work/api", project: "api", name: "Fix login", task: null,
  model: null, state: "idle", since: null, startedAt: null, lastEventAt: 2, ...over,
});
const state = {
  loaded: true, devices: [device], reading: [], settingUp: {}, setUpFailed: {},
  sessions: { d1: { rows: [session(), session({ key: "d1:s2", id: "s2", name: "Other", lastEventAt: 1 })] } },
};
vi.mock("../use-devices", () => ({
  useDevices: () => state,
  devicesStore: () => ({ refresh: async () => {}, setUp: async () => ({}) }),
}));

const { default: DevicesDialog } = await import("../components/DevicesDialog");
const panes = await import("../remote-panes");

function transfer() {
  const data: Record<string, string> = {};
  return { data, dt: { setData: (k: string, v: string) => { data[k] = v; }, effectAllowed: "", dropEffect: "none" } };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
    ok: true, json: async () => (url.includes("ssh-hosts") ? { ok: true, hosts: [] } : { ok: true, devices: [device], sessions: [] }),
  })));
  vi.stubGlobal("window", Object.assign(Object.create(globalThis), { addEventListener() {}, removeEventListener() {}, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }));
  vi.stubGlobal("document", { createElement: () => ({}), body: { appendChild() {} } });
});
afterEach(() => { endDrag(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

async function open(props: { onWorkspace?: (s: unknown) => void; onClose?: () => void } = {}) {
  const onClose = props.onClose ?? vi.fn();
  const view = mount(DevicesDialog as never, { onClose, onWorkspace: props.onWorkspace, initialDeviceId: "d1" } as never);
  await vi.advanceTimersByTimeAsync(10);
  await flush();
  return { view, onClose };
}
const items = (view: { tree: unknown }) => all(view.tree, el => el.type === "li"
  && all(el, b => String(b.props.className).includes("devices-session-main")).length > 0);
const backdrop = (view: { tree: unknown }) => one(view.tree, el => (el.props.className as string | undefined)?.startsWith("modal-backdrop") === true)!;
const call = (fn: unknown, e: unknown) => (fn as (e: unknown) => void)(e);

describe("a device's session row", () => {
  it("is draggable when a click opens it, and its drag is the session drag of the remote row id", async () => {
    const { view } = await open({ onWorkspace: vi.fn() });
    const rows = items(view);
    expect(rows).toHaveLength(2);
    expect(rows.every(li => li.props.draggable === true)).toBe(true);
    const { data, dt } = transfer();
    call(rows[0].props.onDragStart, { dataTransfer: dt });
    expect(data[SESSION_DRAG]).toBe("remote:d1:s1");
    expect(currentDrag()).toMatchObject({ kind: "session", id: "remote:d1:s1", name: "Fix login" });
    // What a pane needs to reopen it is kept, as a press keeps it.
    expect(panes.rememberRemotePane).toHaveBeenCalledWith("remote:d1:s1", { device: "studio", provider: "claude", name: "Fix login", cwd: "/work/api" });
    view.unmount();
  });

  it("is not draggable where a click does nothing", async () => {
    const { view } = await open();
    const rows = items(view);
    expect(rows).toHaveLength(2);
    expect(rows.every(li => li.props.draggable === undefined && li.props.onDragStart === undefined && li.props.onDragEnd === undefined)).toBe(true);
    view.unmount();
  });

  it("still opens on a click with the subject it always had", async () => {
    const onWorkspace = vi.fn();
    const { view } = await open({ onWorkspace });
    const button = all(view.tree, el => String(el.props.className).includes("devices-session-main"))[0];
    call(button.props.onClick, undefined);
    expect(onWorkspace).toHaveBeenCalledWith({ id: "d1", device: "studio", title: "Fix login", action: "open", sessionId: "s1", provider: "claude" });
    view.unmount();
  });
});

describe("the dialog while a row is carried", () => {
  it("steps aside one frame after pick-up and returns on a cancelled drag", async () => {
    const { view, onClose } = await open({ onWorkspace: vi.fn() });
    const { dt } = transfer();
    call(items(view)[0].props.onDragStart, { dataTransfer: dt });
    expect(backdrop(view).props["data-carrying"], "not inside dragstart").toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(backdrop(view).props["data-carrying"]).toBe(true);
    expect(items(view), "still mounted").toHaveLength(2);
    dt.dropEffect = "none";
    call(items(view)[0].props.onDragEnd, { dataTransfer: dt });
    expect(backdrop(view).props["data-carrying"]).toBeUndefined();
    expect(currentDrag()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    view.unmount();
  });

  it("closes like a click does once a pane took the row", async () => {
    const { view, onClose } = await open({ onWorkspace: vi.fn() });
    const { dt } = transfer();
    call(items(view)[0].props.onDragStart, { dataTransfer: dt });
    await vi.advanceTimersByTimeAsync(1);
    dt.dropEffect = "move";
    call(items(view)[0].props.onDragEnd, { dataTransfer: dt });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(currentDrag()).toBeNull();
    view.unmount();
  });
});
