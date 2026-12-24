// CCD-13: a device that is already saved and stops accepting its key gets the
// same password step a new device gets, and the password goes to the deck as
// `{ id, password, enrollKey: true }`. The server half is devices-routes.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, all, flush, textOf } from "./fake-react";

// The fake React attaches no refs, so every DOM ref the dialog asks for (the
// password field's among them) is handed the test's stand-in field. The first
// null ref the dialog makes is its `operation` slot, which is no element.
const stand = vi.hoisted(() => ({ field: { value: "", focus: () => {}, select: () => {} }, made: 0 }));
const field = stand.field;
vi.mock("react", async () => {
  const { react } = await import("./fake-react");
  return {
    ...react,
    useRef: (init: unknown) => {
      const ref = react.useRef(init) as { current: unknown; seen?: boolean };
      if (!ref.seen) {
        ref.seen = true;
        if (init === null && stand.made++ > 0) ref.current = stand.field;
      }
      return ref;
    },
  };
});
vi.mock("react-dom", async orig => ({ ...(await orig<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));
vi.mock("../components/use-modal-dismiss", async orig => ({
  ...(await orig<typeof import("../components/use-modal-dismiss")>()),
  useModalDismiss: () => ({ current: null }),
}));
vi.mock("../use-shell-available", () => ({ useShellAvailable: () => false }));
vi.mock("../remote-panes", () => ({ rememberRemotePane: vi.fn(), remotePaneFacts: vi.fn(() => null) }));

const device = { id: "d1", name: "studio", link: { state: "offline", checkedAt: 1, last: null } };
const state = { loaded: true, devices: [device], reading: [], settingUp: {}, setUpFailed: {}, sessions: {} };
vi.mock("../use-devices", () => ({
  useDevices: () => state,
  devicesStore: () => ({ refresh: async () => {}, setUp: async () => ({}) }),
}));

const { default: DevicesDialog } = await import("../components/DevicesDialog");

interface Call { url: string; body: Record<string, unknown> | null }
let calls: Call[];
let answers: Record<string, unknown[]>;

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  stand.made = 0;
  field.value = "";
  answers = {
    "/sessions": [{ ok: false, type: "auth_failed", passwordAvailable: true }, { ok: true, type: "ok", sessions: [] }],
    "/test": [{ ok: true, type: "ok", sessions: 0 }],
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
    const path = url.replace("/api/devices", "").split("?")[0];
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
    const body = path === "" ? { ok: true, devices: [device] }
      : path === "/ssh-hosts" ? { ok: true, hosts: [] }
      : (answers[path]?.shift() ?? { ok: true });
    return { ok: true, json: async () => body };
  }));
  vi.stubGlobal("window", Object.assign(Object.create(globalThis), { addEventListener() {}, removeEventListener() {}, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }));
  vi.stubGlobal("document", { createElement: () => ({}), body: { appendChild() {} } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const call = (fn: unknown, e: unknown) => (fn as (e: unknown) => unknown)(e);
const passwordForm = (view: { tree: unknown }) => all(view.tree, el => el.type === "form" && el.props.name !== "x" && all(el, i => i.props.name === "password").length > 0);
const retry = (view: { tree: unknown }) => {
  const found = all(view.tree, el => el.type === "button" && /^retry$/i.test(textOf(el)));
  if (!found[0]) throw new Error(all(view.tree, el => el.type === "button").map(textOf).join(" | "));
  return found[0];
};
async function open() {
  const view = mount(DevicesDialog as never, { onClose: vi.fn(), initialDeviceId: "d1" } as never);
  await vi.advanceTimersByTimeAsync(10);
  await flush();
  return view;
}

describe("a saved device whose key stopped working", () => {
  it("shows the password step when its read says a password is available", async () => {
    const view = await open();
    expect(passwordForm(view)).toHaveLength(0);
    await call(retry(view).props.onClick, undefined);
    await flush();
    expect(passwordForm(view)).toHaveLength(1);
    view.unmount();
  });

  it("sends the password with the device's id, then reads the device again", async () => {
    const view = await open();
    await call(retry(view).props.onClick, undefined);
    await flush();
    field.value = "sample pw";
    await call(passwordForm(view)[0].props.onSubmit, { preventDefault() {} });
    await flush();
    const test = calls.find(c => c.url.endsWith("/test"));
    expect(test?.body).toEqual({ id: "d1", password: "sample pw", enrollKey: true });
    expect(field.value, "the field is emptied").toBe("");
    expect(calls.filter(c => c.url.includes("/sessions"))).toHaveLength(2);
    expect(calls.some(c => c.url.endsWith("/add"))).toBe(false);
    expect(passwordForm(view)).toHaveLength(0);
    view.unmount();
  });

  it("keeps the step open when the password is rejected", async () => {
    answers["/test"] = [{ ok: false, type: "password_rejected" }];
    const view = await open();
    await call(retry(view).props.onClick, undefined);
    await flush();
    field.value = "wrong";
    await call(passwordForm(view)[0].props.onSubmit, { preventDefault() {} });
    await flush();
    expect(passwordForm(view)).toHaveLength(1);
    expect(calls.filter(c => c.url.includes("/sessions"))).toHaveLength(1);
    view.unmount();
  });
});
