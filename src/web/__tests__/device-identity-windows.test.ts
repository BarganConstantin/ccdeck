// The Windows branch of the device identities. The privacy helpers are fakes
// here, so these cases run on every OS; the last describe uses the real ones
// and runs only on Windows.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
// @ts-expect-error — plain .mjs server module, no types
import { createDeviceIdentities } from "../../server/device-identity.mjs";
// @ts-expect-error — plain .mjs server module, no types
import { assertWindowsPrivatePath } from "../../server/codex-windows-private.mjs";

const runFile = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

const DEVICE = { alias: "box", host: "box.example", user: "me", port: 22 };
const LINE = "ssh-ed25519 " + Buffer.alloc(51, 7).toString("base64") + " ccdeck-device";
const KEY_BYTES = Buffer.from("fictional-private-key-bytes");
const exists = (path: string) => stat(path).then(() => true, () => false);

async function setup(over: { ensure?: (p: string) => Promise<unknown>; check?: (p: string, o: unknown) => Promise<unknown>; protectFile?: (p: string) => Promise<unknown> } = {}) {
  const home = await mkdtemp(join(tmpdir(), "ccdeck-identity-win-")); roots.push(home);
  const events: string[] = [];
  const clock = { t: 1_000_000 };
  const windows = {
    ensure: vi.fn(over.ensure ?? (async (path: string) => { await mkdir(path, { recursive: true }); })),
    check: vi.fn(over.check ?? (async () => "ok")),
    protectFile: vi.fn(over.protectFile ?? (async () => "ok")),
  };
  const keygen = vi.fn(async (args: string[]) => {
    const file = args[args.length - 1];
    await writeFile(file, KEY_BYTES);
    await writeFile(file + ".pub", LINE + "\n");
  });
  const identities = createDeviceIdentities({ home: () => home, platform: "win32", keygen, windows, now: () => clock.t });
  const root = join(home, "device-identities");
  const place = async () => {
    const [name] = (await readdir(root)).filter(n => !n.startsWith("new-"));
    return join(root, name);
  };
  return { home, root, identities, windows, keygen, clock, events, place };
}

describe("device identities on Windows (fake helpers)", () => {
  it("returns null without calling the helper when the key file is missing", async () => {
    const { identities, windows } = await setup();
    expect(await identities.lookup(DEVICE)).toBeNull();
    expect(windows.check).not.toHaveBeenCalled();
  });

  it("checks once, then trusts unchanged files for 60 s, and checks again after a rewrite or the wait", async () => {
    const { identities, windows, clock, place } = await setup();
    await identities.prepare(DEVICE);
    const dir = await place(), key = join(dir, "key");
    clock.t += 120_000; // prepare already verified the key once
    windows.check.mockClear();
    expect(await identities.lookup(DEVICE)).toBe(key);
    expect(windows.check).toHaveBeenCalledTimes(1);
    expect(windows.check).toHaveBeenCalledWith(key, { kind: "file" });
    clock.t += 59_000;
    expect(await identities.lookup(DEVICE)).toBe(key);
    expect(windows.check).toHaveBeenCalledTimes(1);
    await writeFile(key, Buffer.concat([KEY_BYTES, Buffer.from("-longer")]));
    expect(await identities.lookup(DEVICE)).toBe(key);
    expect(windows.check).toHaveBeenCalledTimes(2);
    clock.t += 61_000;
    expect(await identities.lookup(DEVICE)).toBe(key);
    expect(windows.check).toHaveBeenCalledTimes(3);
  });

  it("returns null when the check rejects and asks again the next time", async () => {
    const { identities, windows, clock, place } = await setup();
    await identities.prepare(DEVICE);
    const key = join(await place(), "key");
    clock.t += 120_000;
    windows.check.mockClear();
    windows.check.mockRejectedValueOnce(new Error("windows_private_path_unsafe"));
    expect(await identities.lookup(DEVICE)).toBeNull();
    expect(await identities.lookup(DEVICE)).toBe(key);
    expect(windows.check).toHaveBeenCalledTimes(2);
  });

  it("shares one check between lookups of the same key that overlap", async () => {
    const { identities, windows, clock, place } = await setup();
    await identities.prepare(DEVICE);
    clock.t += 120_000;
    windows.check.mockClear();
    let release!: () => void;
    windows.check.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve("ok"); }));
    const first = identities.lookup(DEVICE), second = identities.lookup(DEVICE);
    await new Promise(r => setTimeout(r, 20));
    release();
    expect(await first).toBe(await second);
    expect(windows.check).toHaveBeenCalledTimes(1);
    expect(await first).toBe(join(await place(), "key"));
  });

  it("prepares in order: root, staging, ssh-keygen, protect the key, then check the final key", async () => {
    const { root, identities, windows, keygen, events, place } = await setup();
    windows.ensure.mockImplementation(async (path: string) => { events.push("ensure " + path); await mkdir(path, { recursive: true }); });
    keygen.mockImplementation(async (args: string[]) => {
      events.push("keygen");
      await writeFile(args[args.length - 1], KEY_BYTES);
      await writeFile(args[args.length - 1] + ".pub", LINE + "\n");
    });
    windows.protectFile.mockImplementation(async (path: string) => { events.push("protect " + path); });
    windows.check.mockImplementation(async (path: string, options: unknown) => { events.push("check " + path + " " + JSON.stringify(options)); });
    const result = await identities.prepare(DEVICE);
    const dir = await place();
    expect(result).toEqual({ key: join(dir, "key"), line: LINE });
    const staging = windows.ensure.mock.calls[1][0] as string;
    expect(staging.startsWith(join(root, "new-"))).toBe(true);
    expect(windows.ensure.mock.calls[0][0]).toBe(root);
    // lookup runs before keygen but finds nothing, so it never reaches the helper.
    expect(events).toEqual([
      "ensure " + root, "ensure " + staging, "keygen", "protect " + join(staging, "key"),
      "check " + join(dir, "key") + ' {"kind":"file"}',
    ]);
    expect(keygen).toHaveBeenCalledWith(["-q", "-t", "ed25519", "-N", "", "-C", "ccdeck-device", "-f", join(staging, "key")]);
    expect(await readFile(join(dir, "key"))).toEqual(KEY_BYTES);
    expect((await readdir(root)).filter(n => n.startsWith("new-"))).toEqual([]);
  });

  it("returns null and never runs ssh-keygen when the root cannot be made private", async () => {
    const { identities, keygen } = await setup({ ensure: async () => { throw new Error("windows_private_path_unsafe"); } });
    expect(await identities.prepare(DEVICE)).toBeNull();
    expect(keygen).not.toHaveBeenCalled();
  });

  it("reuses an existing valid key without running ssh-keygen", async () => {
    const { identities, keygen, place } = await setup();
    const first = await identities.prepare(DEVICE);
    const again = await identities.prepare(DEVICE);
    expect(again).toEqual(first);
    expect(first!.key).toBe(join(await place(), "key"));
    expect(keygen).toHaveBeenCalledTimes(1);
  });

  it("rejects and leaves no staging folder when protecting the key fails", async () => {
    const { root, identities } = await setup({ protectFile: async () => { throw new Error("windows_private_path_unsafe"); } });
    await expect(identities.prepare(DEVICE)).rejects.toThrow("windows_private_path_unsafe");
    expect(await readdir(root)).toEqual([]);
  });

  it("removes a checked folder, and leaves it alone when the check fails", async () => {
    const { identities, windows, place } = await setup();
    await identities.prepare(DEVICE);
    const dir = await place();
    windows.check.mockClear();
    expect(await identities.remove(DEVICE)).toBe(true);
    expect(windows.check).toHaveBeenCalledWith(dir, { kind: "directory" });
    expect(await exists(dir)).toBe(false);

    await identities.prepare(DEVICE);
    windows.check.mockRejectedValueOnce(new Error("windows_private_path_unsafe"));
    expect(await identities.remove(DEVICE)).toBe(false);
    expect(await exists(dir)).toBe(true);
  });
});

describe.skipIf(process.platform !== 'win32')("device identities on Windows (real helpers)", () => {
  it("makes a key only the user can read, that ssh-keygen still accepts", async () => {
    const home = await mkdtemp(join(tmpdir(), "ccdeck-identity-native-")); roots.push(home);
    const identities = createDeviceIdentities({ home: () => home });
    const made = await identities.prepare(DEVICE);
    expect(made).not.toBeNull();
    const { key, line } = made!;
    expect(line).toMatch(/^ssh-ed25519 \S+ ccdeck-device$/);
    expect(await identities.lookup(DEVICE)).toBe(key);
    expect(await assertWindowsPrivatePath(key, { kind: "file" })).toBe(win32.toNamespacedPath(await realpath(key)));
    const { stdout } = await runFile("ssh-keygen", ["-y", "-f", key], { windowsHide: true, timeout: 10_000 });
    expect(stdout.trim().split(" ").slice(0, 2).join(" ")).toBe(line.split(" ").slice(0, 2).join(" "));
    const dir = join(key, "..");
    expect(await identities.remove(DEVICE)).toBe(true);
    expect(await exists(dir)).toBe(false);
  }, 60_000);
});
