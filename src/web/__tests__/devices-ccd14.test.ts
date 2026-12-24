// CCD-14: Remove also takes ccdeck's own key off the device, when the person
// leaves that ticked. Server half (identities.remove, links.removeKey,
// POST /api/devices/remove) with a stand-in ssh that logs what it was given;
// page half (the checkbox and the manual-removal notice) at the bottom.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { rmTempDir } from "./rm-temp-dir";
import { mount, all, flush, textOf } from "./fake-react";
// @ts-expect-error — plain .mjs module, no types
import { createDeviceIdentities } from "../../server/device-identity.mjs";
// @ts-expect-error — plain .mjs module, no types
import { createDeviceLinks } from "../../server/device-link.mjs";
// @ts-expect-error — plain .mjs module, no types
import { createDeviceStore } from "../../server/device-store.mjs";
// @ts-expect-error — plain .mjs module, no types
import { REMOVE_DEVICE_KEY } from "../../server/device-password.mjs";
// @ts-expect-error — plain .mjs module, no types
import { handleDeviceList, handleDeviceRemove } from "../../server/device-routes.mjs";

const stand = vi.hoisted(() => ({ field: { value: "", focus: () => {}, select: () => {} }, made: 0 }));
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
const pageState = vi.hoisted(() => ({ managed: true }));
vi.mock("../use-devices", () => ({
  useDevices: () => ({
    loaded: true, reading: [], settingUp: {}, setUpFailed: {}, sessions: {},
    devices: [{ id: "d1", name: "studio", ...(pageState.managed ? { managedKey: true } : {}), link: { state: "offline", checkedAt: 1, last: null } }],
  }),
  devicesStore: () => ({ refresh: async () => {}, setUp: async () => ({}) }),
}));
const { default: DevicesDialog } = await import("../components/DevicesDialog");

const WIN = process.platform === "win32";
const ROOT = mkdtempSync(join(tmpdir(), "ccdeck-ccd14-"));
const LINE = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeFakeFakeFakeFakeFakeFakeFakeFakeFake0 ccdeck-device";
afterEach(() => { vi.useRealTimers(); });

const hash = (device: object) => createHash("sha256")
  .update((device as { alias?: string }).alias ? `alias:${(device as { alias: string }).alias}` : "").digest("hex");

/** A key folder as ssh-keygen would leave it: ours, private. */
function keyFolder(data: string, alias: string) {
  const root = join(data, "device-identities");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  const dir = join(root, hash({ alias }));
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, "key"), "not a real key\n", { mode: 0o600 });
  writeFileSync(join(dir, "key.pub"), LINE + "\n", { mode: 0o644 });
  return dir;
}

/** A stand-in ssh: logs its arguments and stdin, exits with `code`, or sleeps. */
function rig(opts: { code?: number; stderr?: string; sleep?: number; connectMs?: number } = {}) {
  const dir = mkdtempSync(join(ROOT, "rig-"));
  const data = join(dir, "data");
  mkdirSync(data);
  const bin = join(dir, "ssh");
  writeFileSync(bin, `#!/bin/sh
echo run >> "${dir}/runs"
printf '%s\\n' "$@" > "${dir}/argv"
${opts.sleep ? `sleep ${opts.sleep}` : `cat > "${dir}/stdin"`}
${opts.stderr ? `echo "${opts.stderr}" >&2` : ""}
exit ${opts.code ?? 0}
`, { mode: 0o755 });
  const store = createDeviceStore({ dir: () => data });
  const identities = createDeviceIdentities({ home: () => data });
  const links = createDeviceLinks({
    store, bin, identities, env: process.env, controlDir: () => null, namespace: () => "abcdef",
    connectMs: opts.connectMs ?? 4_000, execMs: 4_000,
  });
  const runs = () => (existsSync(join(dir, "runs")) ? readFileSync(join(dir, "runs"), "utf8").split("\n").filter(Boolean).length : 0);
  return { dir, data, store, identities, links, runs, argv: () => readFileSync(join(dir, "argv"), "utf8").split("\n"), stdin: () => readFileSync(join(dir, "stdin"), "utf8") };
}

async function post(deps: unknown, body: object) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: {} });
  const out: { status: number; body: any; headersSent: boolean; writeHead(s: number): void; end(b: string): void } = {
    status: 0, body: null, headersSent: false,
    writeHead(s: number) { out.status = s; out.headersSent = true; },
    end(b: string) { out.body = JSON.parse(b); },
  };
  await handleDeviceRemove(req, out, deps);
  return out;
}
async function saved(r: ReturnType<typeof rig>, alias = "studio") {
  const add = await r.store.add({ name: "Studio", alias });
  return add.device;
}

describe.skipIf(WIN)("identities.remove", () => {
  it("deletes only that destination's folder", async () => {
    const r = rig();
    const one = keyFolder(r.data, "one");
    const two = keyFolder(r.data, "two");
    expect(await r.identities.remove({ alias: "one" })).toBe(true);
    expect(existsSync(one)).toBe(false);
    expect(existsSync(two)).toBe(true);
    expect(existsSync(join(r.data, "device-identities"))).toBe(true);
    expect(await r.identities.remove({ alias: "one" })).toBe(false);
  });
});

describe.skipIf(WIN)("links.removeKey", () => {
  it("runs the removal with ccdeck's key only, never a prompt, and sends the line on stdin", async () => {
    const r = rig();
    keyFolder(r.data, "studio");
    expect(await r.links.removeKey({ name: "Studio", alias: "studio" })).toEqual({ type: "removed" });
    const argv = r.argv();
    expect(argv).toContain("BatchMode=yes");
    expect(argv).toContain("IdentitiesOnly=yes");
    expect(argv).toContain("IdentityAgent=none");
    expect(argv).toContain("PreferredAuthentications=publickey");
    expect(argv[argv.indexOf("-i") + 1]).toBe(join(r.data, "device-identities", hash({ alias: "studio" }), "key"));
    expect(argv.join("\n")).toContain("grep -Fvx");
    expect(r.stdin()).toBe(LINE + "\n");
  });

  it("answers none, without ssh, when there is no key", async () => {
    const r = rig();
    expect(await r.links.removeKey({ name: "Studio", alias: "studio" })).toEqual({ type: "none" });
    expect(r.runs()).toBe(0);
  });

  it("is bounded: a device that never answers is unreachable, with the line", async () => {
    const r = rig({ sleep: 30, connectMs: 400 });
    keyFolder(r.data, "studio");
    const started = Date.now();
    expect(await r.links.removeKey({ name: "Studio", alias: "studio" })).toMatchObject({ type: "unreachable", publicKey: LINE });
    expect(Date.now() - started).toBeLessThan(4_000);
  });
});

describe.skipIf(WIN)("POST /api/devices/remove", () => {
  const deps = (r: ReturnType<typeof rig>) => ({ store: r.store, links: r.links, identities: r.identities });

  it("removed: the record and the key folder are gone", async () => {
    const r = rig({ code: 0 });
    const device = await saved(r);
    const dir = keyFolder(r.data, "studio");
    const out = await post(deps(r), { id: device.id, removeKey: true });
    expect(out).toMatchObject({ status: 200, body: { ok: true, key: "removed" } });
    expect(out.body.publicKey).toBeUndefined();
    expect(await r.store.get(device.id)).toBeFalsy();
    expect(existsSync(dir)).toBe(false);
    expect(r.runs()).toBe(1);
  });

  it("unreachable: answers the line, and still removes the record and the folder", async () => {
    const r = rig({ code: 255, stderr: "ssh: connect to host studio port 22: Connection refused" });
    const device = await saved(r);
    const dir = keyFolder(r.data, "studio");
    const out = await post(deps(r), { id: device.id, removeKey: true });
    expect(out.body).toEqual({ ok: true, key: "unreachable", publicKey: LINE });
    expect(await r.store.get(device.id)).toBeFalsy();
    expect(existsSync(dir)).toBe(false);
  });

  it.each([65, 66])("script exit %i: failed, with the line, device still removed", async (code) => {
    const r = rig({ code });
    const device = await saved(r);
    const dir = keyFolder(r.data, "studio");
    const out = await post(deps(r), { id: device.id, removeKey: true });
    expect(out.body).toEqual({ ok: true, key: "failed", publicKey: LINE });
    expect(await r.store.get(device.id)).toBeFalsy();
    expect(existsSync(dir)).toBe(false);
  });

  it("no key: none, and no ssh call at all", async () => {
    const r = rig();
    const device = await saved(r);
    const out = await post(deps(r), { id: device.id, removeKey: true });
    expect(out.body).toEqual({ ok: true, key: "none" });
    expect(r.runs()).toBe(0);
    expect(await r.store.get(device.id)).toBeFalsy();
  });

  it("removeKey false: no ssh call, the folder is still deleted", async () => {
    const r = rig();
    const device = await saved(r);
    const dir = keyFolder(r.data, "studio");
    const out = await post(deps(r), { id: device.id, removeKey: false });
    expect(out.body).toEqual({ ok: true, key: "none" });
    expect(r.runs()).toBe(0);
    expect(existsSync(dir)).toBe(false);
  });

  it("a hung device does not hold the dialog: the answer comes within the ssh bound", async () => {
    const r = rig({ sleep: 30, connectMs: 400 });
    const device = await saved(r);
    keyFolder(r.data, "studio");
    const started = Date.now();
    const out = await post(deps(r), { id: device.id, removeKey: true });
    expect(out.body).toMatchObject({ key: "unreachable", publicKey: LINE });
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(await r.store.get(device.id)).toBeFalsy();
  });

  it("guard: another record with the same destination keeps the key, the folder and the device untouched", async () => {
    const r = rig();
    const device = await saved(r);
    const dir = keyFolder(r.data, "studio");
    const twin = { ...device, id: "twin-0001" };
    const listed = vi.spyOn(r.store, "list").mockResolvedValue([device, twin]);
    const out = await post(deps(r), { id: device.id, removeKey: true });
    listed.mockRestore();
    expect(out.body).toEqual({ ok: true, key: "none" });
    expect(r.runs()).toBe(0);
    expect(existsSync(dir)).toBe(true);
  });

  it("the list says managedKey only for a device ccdeck made a key for", async () => {
    const r = rig();
    await saved(r, "studio");
    await saved(r, "plain");
    keyFolder(r.data, "studio");
    const req = Object.assign(Readable.from([]), { headers: {} });
    const out: any = { headersSent: false, writeHead() {}, end(b: string) { out.body = JSON.parse(b); } };
    await handleDeviceList(req, out, deps(r));
    const by = Object.fromEntries(out.body.devices.map((d: any) => [d.alias, d.managedKey]));
    expect(by).toEqual({ studio: true, plain: undefined });
  });
});

// ── the page ────────────────────────────────────────────────────────────────
interface Call { url: string; body: Record<string, unknown> | null }
let calls: Call[];
let removeAnswer: Record<string, unknown>;

const call = (fn: unknown, e: unknown) => (fn as (e: unknown) => unknown)(e);
const button = (view: { tree: unknown }, name: RegExp) => {
  const found = all(view.tree, el => el.type === "button" && name.test(textOf(el)));
  if (!found[0]) throw new Error(all(view.tree, el => el.type === "button").map(textOf).join(" | "));
  return found[0];
};
const checkbox = (view: { tree: unknown }) => all(view.tree, el => el.type === "input" && el.props.type === "checkbox");
async function open() {
  const view = mount(DevicesDialog as never, { onClose: vi.fn(), initialDeviceId: "d1" } as never);
  await vi.advanceTimersByTimeAsync(10);
  await flush();
  return view;
}
async function askToRemove(view: { tree: unknown }) {
  await call(button(view, /^remove$/i).props.onClick, undefined);
  await flush();
}
async function pressRemove(view: { tree: unknown }) {
  const confirm = all(view.tree, el => el.type === "button" && /^remove$/i.test(textOf(el)));
  await call(confirm[confirm.length - 1].props.onClick, undefined);
  await flush();
}
const removeCall = () => calls.find(c => c.url.endsWith("/remove"));

describe("the Remove question", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    stand.made = 0;
    pageState.managed = true;
    removeAnswer = { ok: true, key: "removed" };
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { body?: string }) => {
      const path = url.replace("/api/devices", "").split("?")[0];
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
      const device = { id: "d1", name: "studio", ...(pageState.managed ? { managedKey: true } : {}), link: { state: "offline", checkedAt: 1, last: null } };
      const body = path === "" ? { ok: true, devices: [device] }
        : path === "/ssh-hosts" ? { ok: true, hosts: [] }
        : path === "/sessions" ? { ok: true, type: "ok", sessions: [] }
        : path === "/remove" ? removeAnswer : { ok: true };
      return { ok: true, json: async () => body };
    }));
    vi.stubGlobal("window", Object.assign(Object.create(globalThis), { addEventListener() {}, removeEventListener() {}, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }));
    vi.stubGlobal("document", { createElement: () => ({}), body: { appendChild() {} } });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it("shows the checkbox only for a device with a ccdeck key, ticked", async () => {
    const view = await open();
    await askToRemove(view);
    expect(checkbox(view)).toHaveLength(1);
    expect(checkbox(view)[0].props.checked).toBe(true);
    expect(textOf(view.tree as never)).toContain("Also remove ccdeck’s key from studio");
    view.unmount();
    pageState.managed = false;
    const plain = await open();
    await askToRemove(plain);
    expect(checkbox(plain)).toHaveLength(0);
    await pressRemove(plain);
    expect(removeCall()?.body).toEqual({ id: "d1" });
    plain.unmount();
  });

  it("sends removeKey: true as it is, and false once unticked", async () => {
    const first = await open();
    await askToRemove(first);
    await pressRemove(first);
    expect(removeCall()?.body).toEqual({ id: "d1", removeKey: true });
    first.unmount();
    calls = [];
    const second = await open();
    await askToRemove(second);
    await call(checkbox(second)[0].props.onChange, { currentTarget: { checked: false } });
    await flush();
    expect(checkbox(second)[0].props.checked).toBe(false);
    await pressRemove(second);
    expect(removeCall()?.body).toEqual({ id: "d1", removeKey: false });
    second.unmount();
  });

  it("says nothing extra when the key was removed", async () => {
    const view = await open();
    await askToRemove(view);
    await pressRemove(view);
    expect(textOf(view.tree as never)).not.toContain("authorized_keys");
    view.unmount();
  });

  it("shows the exact line to delete by hand, and the notice can be dismissed", async () => {
    removeAnswer = { ok: true, key: "unreachable", publicKey: LINE };
    const view = await open();
    await askToRemove(view);
    await pressRemove(view);
    const text = textOf(view.tree as never);
    expect(text).toContain("On studio, delete this line from ~/.ssh/authorized_keys:");
    // The line sits in the dialog's copyable block (KeyLine: the text and a Copy button).
    expect(all(view.tree, el => el.props.text === LINE)).toHaveLength(1);
    // First in the content column: Remove has already moved on to the next device,
    // whose details would otherwise push the note and its line out of view.
    const content = all(view.tree, el => el.props.className === "devices-content")[0];
    const shown = [content.props.children].flat(Infinity).filter(c => c && typeof c === "object") as { props: { className?: string } }[];
    expect(shown[0].props.className).toBe("devices-key-notice");
    await call(button(view, /^dismiss$/i).props.onClick, undefined);
    await flush();
    expect(all(view.tree, el => el.props.text === LINE)).toHaveLength(0);
    view.unmount();
  });
});

process.on("exit", () => { try { rmTempDir(ROOT); } catch { /* best effort */ } });
