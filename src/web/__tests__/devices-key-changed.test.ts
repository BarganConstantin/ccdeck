// The Devices dialog when a device's SSH host key changed: the new key, the old
// entry and the command to remove it are shown; "Trust the new key" is offered
// only when the deck gave a confirmation for it, posts that confirmation, and on
// success reads the device again. The server half is devices-link.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, all, flush, textOf } from "./fake-react";

vi.mock("react", async () => (await import("./fake-react")).react);
vi.mock("react-dom", async orig => ({ ...(await orig<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));
vi.mock("../components/use-modal-dismiss", async orig => ({
  ...(await orig<typeof import("../components/use-modal-dismiss")>()),
  useModalDismiss: () => ({ current: null }),
}));
vi.mock("../use-shell-available", () => ({ useShellAvailable: () => false }));
vi.mock("../remote-panes", () => ({ rememberRemotePane: vi.fn(), remotePaneFacts: vi.fn(() => null) }));

const device = { id: "d1", name: "studio", link: { state: "offline", checkedAt: 1, last: "host_key_changed" } };
const state = { loaded: true, devices: [device], reading: [], settingUp: {}, setUpFailed: {}, sessions: {} };
vi.mock("../use-devices", () => ({
  useDevices: () => state,
  devicesStore: () => ({ refresh: async () => {}, setUp: async () => ({}) }),
}));

const { default: DevicesDialog } = await import("../components/DevicesDialog");

const CHANGED = {
  ok: false, type: "host_key_changed", fingerprint: "SHA256:Np2fPC7/KsRa7Ua2SKI7RcUzgBAa6aB/8EufST7mfUw",
  knownHosts: { file: "/home/u/.ssh/known_hosts", line: 3 }, hostEntry: "[127.0.0.1]:4476",
};
let sessionReplies: Array<Record<string, unknown>> = [];
let calls: Array<{ url: string; body: unknown }> = [];

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    const body = url.includes("ssh-hosts") ? { ok: true, hosts: [] }
      : url.includes("/sessions") ? (sessionReplies.shift() ?? { ok: true, type: "ok", sessions: [] })
      : url.includes("/trust") ? { ok: true, type: "ok", sessions: [] }
      : { ok: true, devices: [device] };
    return { ok: true, json: async () => body };
  }));
  vi.stubGlobal("window", Object.assign(Object.create(globalThis), { addEventListener() {}, removeEventListener() {}, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }));
  vi.stubGlobal("document", { createElement: () => ({}), body: { appendChild() {} } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const buttons = (view: { tree: unknown }) => all(view.tree, el => el.type === "button");
const named = (view: { tree: unknown }, text: string) => buttons(view).find(b => textOf(b).trim() === text);
const press = async (button: { props: Record<string, unknown> } | undefined) => {
  (button!.props.onClick as () => void)();
  await vi.advanceTimersByTimeAsync(10);
  await flush();
};

async function openAndRetry() {
  const view = mount(DevicesDialog as never, { onClose: vi.fn(), initialDeviceId: "d1" } as never);
  await vi.advanceTimersByTimeAsync(10);
  await flush();
  await press(named(view, "Retry"));
  return view;
}

describe("a changed host key in the Devices dialog", () => {
  it("is worded short on the device row", async () => {
    const view = mount(DevicesDialog as never, { onClose: vi.fn(), initialDeviceId: "d1" } as never);
    await vi.advanceTimersByTimeAsync(10);
    await flush();
    expect(textOf(view.tree)).toContain("Host key changed");
    expect(textOf(view.tree)).not.toContain("Needs setup");
    view.unmount();
  });

  it("shows the new key, the old entry and the command, and no Trust without a confirmation", async () => {
    sessionReplies = [CHANGED];
    const view = await openAndRetry();
    const text = textOf(view.tree);
    expect(text).toContain(CHANGED.fingerprint);
    expect(text).toContain("Old entry: /home/u/.ssh/known_hosts, line 3");
    // The copyable line is a component of its own, which takes the text as a prop.
    expect(all(view.tree, el => el.props.text === "ssh-keygen -R '[127.0.0.1]:4476' -f '/home/u/.ssh/known_hosts'")).toHaveLength(1);
    expect(text).toContain("remove the old entry on this computer, then press Retry");
    expect(named(view, "Trust the new key")).toBeUndefined();
    expect(named(view, "Retry")).toBeDefined();
    view.unmount();
  });

  it("offers Trust with a confirmation, posts it, and reads the device again", async () => {
    sessionReplies = [{ ...CHANGED, keys: [{ keyType: "ssh-ed25519", fingerprint: CHANGED.fingerprint }], confirm: "c1" }];
    const view = await openAndRetry();
    expect(textOf(view.tree)).toContain("press Trust the new key, or remove the old entry yourself");
    expect(named(view, "Retry")).toBeDefined();
    const before = calls.length;
    await press(named(view, "Trust the new key"));
    const after = calls.slice(before);
    expect(after[0]).toEqual({ url: "/api/devices/trust", body: { confirm: "c1" } });
    expect(after.some(c => c.url.includes("/sessions?id=d1"))).toBe(true);
    expect(named(view, "Trust the new key")).toBeUndefined();
    expect(textOf(view.tree)).not.toContain("SHA256:");
    view.unmount();
  });

  it("says when the known_hosts file moved under it", async () => {
    sessionReplies = [{ ...CHANGED, confirm: "c1" }];
    const view = mount(DevicesDialog as never, { onClose: vi.fn(), initialDeviceId: "d1" } as never);
    await vi.advanceTimersByTimeAsync(10);
    await flush();
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => (url.includes("/trust")
      ? { ok: true, json: async () => ({ ok: false, type: "failed", detail: "known_hosts_changed" }) }
      : real(url, init as never))));
    await press(named(view, "Retry"));
    await press(named(view, "Trust the new key"));
    expect(textOf(view.tree)).toContain("The known_hosts file changed after ccdeck read it. Press Retry to read it again.");
    view.unmount();
  });

  it("scrolls the problem into sight when it comes, since it shows under the pane", async () => {
    sessionReplies = [CHANGED];
    const scrolled: unknown[] = [];
    const node = { scrollIntoView: (opts: unknown) => { scrolled.push(opts); } };
    const view = mount(DevicesDialog as never, { onClose: vi.fn(), initialDeviceId: "d1" } as never, {
      commit: tree => {
        for (const el of all(tree, e => e.props.className === "devices-error")) {
          const ref = (el.ref ?? el.props.ref) as { current: unknown } | undefined;
          if (ref) ref.current = node;
        }
      },
    });
    await vi.advanceTimersByTimeAsync(10);
    await flush();
    expect(scrolled).toEqual([]);
    await press(named(view, "Retry"));
    expect(textOf(view.tree)).toContain(CHANGED.fingerprint);
    expect(scrolled).toEqual([{ block: "nearest" }]);
    view.unmount();
  });
});

// The pane fills the column but may not shrink below what it holds: with
// min-height: 0 a problem shown under it (the changed key with its steps is
// tall) squeezed the pane, and its sections were drawn over the problem.
describe("the Devices pane's height", () => {
  it("never shrinks below its content, so a problem under it scrolls instead of overlapping", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../styles/devices.css", import.meta.url), "utf8");
    const rule = /\n\.devices-pane \{([^}]*)\}/.exec(css);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/flex: 1;/);
    expect(rule![1]).not.toMatch(/min-height:\s*0/);
  });
});
