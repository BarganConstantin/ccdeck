// Devices over SSH, against a stand-in `ssh`: the test a device passes, the
// host-key confirmation, the connection kept open and reused, each failure the
// page has to word, and that nothing but the two read-only questions is ever
// asked of a device.
//
// The stand-in is fixtures/fake-ssh.mjs. On macOS and Linux it is found on
// PATH under the name `ssh`, through a two-line shim, exactly the way the deck
// finds the real one; on Windows, which runs no shebang script, the deck is
// handed node and the script instead. It reaches no network and reads no key:
// each machine is a line in scenario.json, and every run is written down.
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHmac, generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rmTempDir } from "./rm-temp-dir";
// @ts-expect-error — plain .mjs server module, no types
import { TRUST_TTL_MS, appendKnownHosts, createDeviceLinks, entryIsOnlyFor, privateControlDir, replaceKnownHostsLine } from "../../server/device-link.mjs";
// @ts-expect-error — plain .mjs server module, no types
import { createDeviceStore } from "../../server/device-store.mjs";
// @ts-expect-error — plain .mjs server module, no types
import { fingerprintOf, terminalCommand } from "../../server/device-ssh.mjs";
// @ts-expect-error — plain .mjs server module, no types
import { POSIX_FIND, REMOTE_IMAGE_MIN_VERSION, REMOTE_MIN_VERSION } from "../../server/device-remote.mjs";

const WIN = process.platform === "win32";
// A real permission refusal needs POSIX modes and a user who is not root; root writes through 0500.
const permissionChecks = !WIN && process.getuid?.() !== 0;
// @ts-expect-error — plain .mjs server module, no types
import { createDeviceIdentities } from "../../server/device-identity.mjs";
import { INSTALL_DEVICE_KEY, REMOVE_DEVICE_KEY } from "../../server/device-password.mjs";
const FAKE = fileURLToPath(new URL("./fixtures/fake-ssh.mjs", import.meta.url));
const ROOT = mkdtempSync(join(tmpdir(), "ccdeck-device-link-"));
// Control folders live straight under the temp folder, where a socket path is
// short enough; each is removed with the rest.
const CONTROL_DIRS: string[] = [];
afterAll(() => {
  for (const dir of CONTROL_DIRS) rmTempDir(dir);
  rmTempDir(ROOT);
});

function hostKeyBlob(): string {
  const { publicKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x as string, "base64url");
  const type = Buffer.from("ssh-ed25519");
  const len = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  return Buffer.concat([len(type.length), type, len(raw.length), raw]).toString("base64");
}
const K1 = hostKeyBlob();
const K2 = hostKeyBlob();

const ROW = { id: "sess-1", provider: "claude", cwd: "/home/ana/app", project: "app", name: "Fix login", model: "opus", state: "working", since: 1, startedAt: 1, lastEventAt: 2, waiting: null };
const deck = (extra = {}) => ({ version: "4.5.0", path: "plain", deck: true, sessions: [ROW], ...extra });
const SCENARIO = {
  hosts: {
    "mac.home": { key: K1, ccdeck: deck() },
    "posixbox": { key: K1, ccdeck: deck({ path: "posix" }) },
    "nocc": { key: K1, ccdeck: null },
    "nodeck": { key: K1, ccdeck: deck({ deck: false }) },
    "norename": { key: K1, ccdeck: deck({ renames: false }) },
    "nohistory": { key: K1, ccdeck: deck({ history: false }) },
    "hist": { key: K1, ccdeck: deck({
      historyNext: "1765000000000.5:codex:0b9a2f7e-1c3d-4e5f-8a9b-0c1d2e3f4a5b",
      historyRows: [
        { provider: "claude", id: "0b9a2f7e-1c3d-4e5f-8a9b-0c1d2e3f4a5c", cwd: "/home/ana/app", title: "Fix\u202e login\u0007", updatedAt: 5, unavailable: null, path: "/home/ana/.claude/x.jsonl" },
        { provider: "codex", id: "0b9a2f7e-1c3d-4e5f-8a9b-0c1d2e3f4a5d", cwd: "C:\\Users\\ana\\app", title: "", updatedAt: 4, unavailable: "folder", profile: "work" },
        { provider: "claude", id: "bad", cwd: "relative", title: "dropped", updatedAt: 3, unavailable: null },
        { provider: "opencode", id: "x", cwd: "/x", title: "dropped", updatedAt: 2, unavailable: null },
      ],
    }) },
    "oldie": { key: K1, ccdeck: deck({ version: "3.40.0" }) },
    "garbled": { key: K1, ccdeck: deck({ raw: "Segmentation fault\n", rawCode: 0 }) },
    "img-ok": { key: K1, ccdeck: deck({ version: REMOTE_IMAGE_MIN_VERSION }) },
    "img-old": { key: K1, ccdeck: deck({ version: "4.24.41" }) },
    "img-badreq": { key: K1, ccdeck: deck({ version: REMOTE_IMAGE_MIN_VERSION, image: "old" }) },
    "img-early": { key: K1, ccdeck: deck({ version: REMOTE_IMAGE_MIN_VERSION, image: "early" }) },
    "img-badpath": { key: K1, ccdeck: deck({ version: REMOTE_IMAGE_MIN_VERSION, image: "badpath" }) },
    "img-windows": { key: K1, ccdeck: deck({ version: REMOTE_IMAGE_MIN_VERSION, image: "windows" }) },
    "refused": { net: "refused" },
    "nowhere": { net: "dns" },
    "noroute": { net: "noroute" },
    "slow": { net: "hang" },
    "locked": { key: K1, auth: "denied", ccdeck: deck() },
    "tail-check": { key: K1, approval: "https://login.tailscale.com/a/Example_123", ccdeck: deck() },
    "tail-impostor": { key: K1, approval: "https://login.tailscale.com.example.test/a/Example_123", ccdeck: deck() },
    "password-host": { key: K1, auth: "password", ccdeck: deck() },
    "rekeyed": { key: K2, fingerprint: fingerprintOf(K2), ccdeck: deck() },
    "rekeyed-elsewhere": { key: K2, fingerprint: fingerprintOf(K2), offendingFile: "/etc/ssh/ssh_known_hosts", ccdeck: deck() },
    "rekeyed-lie": { key: K2, fingerprint: fingerprintOf(K1), ccdeck: deck() },
    "twin-a": { key: K1, ccdeck: deck() },
    "twin-b": { key: K1, ccdeck: deck() },
    "fresh": { key: K1, ccdeck: null, npm: "ok" },
    "no-npm": { key: K1, ccdeck: null },
    "old-node": { key: K1, ccdeck: null, npm: "old-node" },
    "root-npm": { key: K1, ccdeck: null, npm: "eacces" },
    "stuck": { key: K1, ccdeck: deck({ deck: false, startFails: true }) },
    "named": { key: K1, ccdeck: deck(), hostName: "build-box\n" },
    "named-nocc": { key: K1, ccdeck: null, hostName: "build-box\n" },
    "named-old": { key: K1, ccdeck: deck({ version: "3.40.0" }), hostName: "build-box\n" },
    "named-bidi": { key: K1, ccdeck: deck(), hostName: "a‮b\n" },
    "named-lines": { key: K1, ccdeck: deck(), hostName: "one\ntwo\n" },
    "named-long": { key: K1, ccdeck: deck(), hostName: `${"x".repeat(65)}\n` },
    "named-max": { key: K1, ccdeck: deck(), hostName: `${"y".repeat(64)}\n` },
    "named-blank": { key: K1, ccdeck: deck(), hostName: "  \n" },
  },
};

type Call = { argv: string[]; env: { LC_ALL: string | null; SSH_ASKPASS_REQUIRE: string | null } };

/** A sandbox: the stand-in's folder, the user's known_hosts, a store, links. */
function rig({ shared, ...opts }: {
  shared: boolean; now?: () => number; connectMs?: number; execMs?: number; bin?: string;
  fakeEnroll?: boolean; idleMs?: number;
  /** The computer the deck says it runs on, to try another's answers. */
  platform?: NodeJS.Platform;
  /** Stands in for the ssh version check a Windows computer makes (OpenSSH 8.4+). */
  passwordReady?: () => Promise<boolean>;
  /** Stands in for the password attempt: sees the remote command and the input. */
  attempt?: (command: string, input: string) => { type: string; result?: { code: number; stderr?: string } } | Promise<never>;
}) {
  const dir = mkdtempSync(join(ROOT, "rig-"));
  writeFileSync(join(dir, "scenario.json"), JSON.stringify(SCENARIO));
  writeFileSync(join(dir, "calls.jsonl"), "");
  const env: NodeJS.ProcessEnv = { ...process.env, FAKE_SSH_DIR: dir };
  let bin = opts.bin ?? "ssh";
  let prefix: string[] = [];
  if (WIN) {
    bin = opts.bin ?? process.execPath;
    prefix = opts.bin ? [] : [FAKE];
  } else {
    const shimDir = join(dir, "bin");
    mkdirSync(shimDir);
    writeFileSync(join(shimDir, "ssh"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`);
    chmodSync(join(shimDir, "ssh"), 0o755);
    env.PATH = `${shimDir}${delimiter}${process.env.PATH ?? ""}`;
  }
  let ctl: string | null = null;
  if (shared) {
    ctl = mkdtempSync(join(tmpdir(), "cc-ctl-"));
    CONTROL_DIRS.push(ctl);
    chmodSync(ctl, 0o700);
  }
  const dataDir = join(dir, "data");
  mkdirSync(dataDir);
  const store = createDeviceStore({ dir: () => dataDir });
  const identities = createDeviceIdentities({ home: () => dataDir });
  const attempts: string[] = [];
  const commands: string[] = [];
  const links = createDeviceLinks({
    store, bin, prefix, env, identities, ...(opts.platform ? { platform: opts.platform } : {}),
    ...(opts.passwordReady ? { passwordReady: opts.passwordReady } : {}),
    ...(opts.fakeEnroll ? { passwordAttempt: async (device: { alias: string }, password: string, { input }: { input: string }) => {
      attempts.push(input);
      if (password === "test more") return { type: "attempted", extraPrompt: true, result: { code: 255, stderr: "user@example: Permission denied (keyboard-interactive)." } };
      if (password !== "test correct") return { type: "attempted", result: { code: 255, stderr: "user@example: Permission denied (password)." } };
      const scenario = structuredClone(SCENARIO);
      Object.assign(scenario.hosts["password-host"], { authorizedIdentity: await identities.lookup(device) });
      writeFileSync(join(dir, "scenario.json"), JSON.stringify(scenario));
      return { type: "attempted", result: { code: 0 } };
    } } : {}),
    ...(opts.attempt ? { passwordAttempt: async (_device: unknown, _password: string, { command, input }: { command: string; input: string }) => {
      commands.push(command);
      attempts.push(input);
      return opts.attempt!(command, input);
    } } : {}),
    controlDir: () => ctl, namespace: () => "abcdef", home: () => join(dir, "home"),
    connectMs: opts.connectMs ?? 4_000, execMs: opts.execMs ?? 4_000, ...(opts.now ? { now: opts.now } : {}),
    ...(opts.idleMs ? { idleMs: opts.idleMs } : {}),
    settleMs: [20, 20],
  });
  const knownHosts = join(dir, "home", ".ssh", "known_hosts");
  const calls = (): Call[] => readFileSync(join(dir, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
  const trustHost = (name: string, key = K1) => appendKnownHosts(knownHosts, [`${name} ssh-ed25519 ${key}`]);
  return { dir, ctl, store, links, knownHosts, calls, trustHost, attempts, commands };
}

/** The remote command of every run that carried one. */
const remoteCommands = (calls: Call[]) => calls
  .filter(c => !c.argv.includes("-G") && !c.argv.includes("-O") && !c.argv.includes("-M"))
  .map(c => c.argv[c.argv.indexOf("--") + 2])
  .filter(Boolean);

const ALLOWED = new Set([
  "ccdeck --version", "ccdeck sessions --json",
  `sh -c '${POSIX_FIND}' ccdeck --version`, `sh -c '${POSIX_FIND}' ccdeck sessions --json`,
  "exit", "uname -n",
]);

const waitFor = async (cond: () => boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise(r => setTimeout(r, 25));
  return cond();
};

let open: Array<{ links: { closeAll(): void } }> = [];
beforeEach(() => { open = []; });
afterEach(async () => {
  for (const r of open) r.links.closeAll();
  await new Promise(r => setTimeout(r, 100));
});
const make = (o: Parameters<typeof rig>[0]) => { const r = rig(o); open.push(r); return r; };

it("keeps the trusted Tailscale connection waiting for browser approval", async () => {
  if (WIN) return;
  const rig = make({ shared: true, connectMs: 4_000 });
  const draft = { name: "Check mode", alias: "tail-check" };
  await rig.trustHost(draft.alias);
  const expected = { type: "tailscale_approval", url: "https://login.tailscale.com/a/Example_123" };
  expect(await rig.links.check(draft)).toEqual(expected);
  expect(await rig.links.check(draft)).toEqual(expected);
  writeFileSync(join(rig.dir, "approved"), "");
  expect(await waitFor(() => readdirSync(rig.ctl!).length > 0)).toBe(true);
  expect(await rig.links.check(draft)).toMatchObject({ type: "ok", sessions: 1 });
  expect(rig.calls().filter(c => c.argv.includes("-M") && c.argv.includes("tail-check"))).toHaveLength(1);
  rmSync(join(rig.dir, "approved"));
  await rig.trustHost("tail-impostor");
  expect(await rig.links.check({ name: "Other", alias: "tail-impostor" }))
    .toEqual({ type: "unreachable", detail: "timeout" });
}, 15_000);

// CCD-13/CCD-21: on a Windows computer whose ssh is older than OpenSSH 8.4 the
// password step does not exist, so a host that would have offered it answers
// auth_failed with keyNeeded (the page says how to make a key by hand), and
// setting a key up with a password says password_unsupported. With 8.4 or
// later it works as on the other computers. The platform is named, never faked
// on the process, so this runs on every OS.
describe("a Windows computer, which cannot set up a key with a password", () => {
  it("tells the page a key is needed where it would have asked for the password", async () => {
    const r = make({ shared: false, connectMs: 1_500, execMs: 1_500, platform: "win32", passwordReady: async () => false });
    for (const name of ["password-host", "locked"]) await r.trustHost(name);
    const check = (alias: string) => r.links.check({ name: alias, alias });
    expect(await check("password-host")).toEqual({ type: "auth_failed", keyNeeded: true });
    // A host that never offered a password is the plain answer, as ever.
    expect(await check("locked")).toEqual({ type: "auth_failed" });
  });

  it("says password_unsupported to a password sent for a key, and asks the host for nothing", async () => {
    const r = make({ shared: false, connectMs: 1_500, execMs: 1_500, platform: "win32", passwordReady: async () => false });
    await r.trustHost("password-host");
    const before = r.calls().length;
    expect(await r.links.enroll({ name: "password-host", alias: "password-host" }, "test correct")).toEqual({ type: "password_unsupported" });
    expect(r.calls().length).toBe(before);
  });

  it("keeps the password step when ssh is OpenSSH 8.4 or later, and asks for that once", async () => {
    let asked = 0;
    const passwordReady = async () => { asked++; return true; };
    const r = make({
      shared: false, connectMs: 1_500, execMs: 1_500, platform: "win32", passwordReady,
      attempt: () => ({ type: "attempted", result: { code: 255, stderr: "ana@example: Permission denied (password)." } }),
    });
    await r.trustHost("password-host");
    const device = { name: "password-host", alias: "password-host" };
    expect(await r.links.check(device)).toEqual({ type: "auth_failed", passwordAvailable: true });
    // enroll goes on to prepare a key and make the password attempt.
    expect(await r.links.enroll(device, "test wrong")).toEqual({ type: "password_rejected" });
    expect(r.commands).toEqual([INSTALL_DEVICE_KEY]);
    expect(r.attempts).toHaveLength(1);
    expect(asked).toBe(1);
  });

  it("asks again after a no, so an updated ssh counts without a restart; a check that throws is a no", async () => {
    let asked = 0;
    let answer: () => Promise<boolean> = async () => { throw new Error("boom"); };
    const r = make({ shared: false, connectMs: 1_500, execMs: 1_500, platform: "win32", passwordReady: () => { asked++; return answer(); } });
    await r.trustHost("password-host");
    const device = { name: "password-host", alias: "password-host" };
    expect(await r.links.check(device)).toEqual({ type: "auth_failed", keyNeeded: true });
    expect(await r.links.enroll(device, "test correct")).toEqual({ type: "password_unsupported" });
    expect(asked).toBe(2);
    answer = async () => true;
    expect(await r.links.check(device)).toEqual({ type: "auth_failed", passwordAvailable: true });
    expect(await r.links.check(device)).toEqual({ type: "auth_failed", passwordAvailable: true });
    expect(asked).toBe(3);
  });

  it("keeps the password step on the other computers", async () => {
    const r = make({ shared: false, connectMs: 1_500, execMs: 1_500, platform: "linux" });
    await r.trustHost("password-host");
    expect(await r.links.check({ name: "password-host", alias: "password-host" })).toEqual({ type: "auth_failed", passwordAvailable: true });
  });
});

describe("replacing a known_hosts line", () => {
  it("reads which entries are for exactly one host", () => {
    const salt = Buffer.from("0123456789abcdefghij");
    const hash = createHmac("sha1", salt).update("[h]:22").digest("base64");
    expect(entryIsOnlyFor(`[h]:22 ssh-ed25519 ${K1}`, "[h]:22")).toBe(true);
    expect(entryIsOnlyFor(`|1|${salt.toString("base64")}|${hash} ssh-ed25519 ${K1}`, "[h]:22")).toBe(true);
    expect(entryIsOnlyFor(`|1|${salt.toString("base64")}|${hash} ssh-ed25519 ${K1}`, "[h]:23")).toBe(false);
    for (const line of [
      `h,1.2.3.4 ssh-ed25519 ${K1}`, `*.lan ssh-ed25519 ${K1}`, `!h ssh-ed25519 ${K1}`, `h? ssh-ed25519 ${K1}`,
      `@cert-authority h ssh-ed25519 ${K1}`, `@revoked h ssh-ed25519 ${K1}`, `other ssh-ed25519 ${K1}`, "",
    ]) expect(entryIsOnlyFor(line, "h"), line).toBe(false);
  });

  it("keeps every other byte, and refuses a link or a line that moved", async () => {
    const dir = mkdtempSync(join(ROOT, "replace-"));
    const file = join(dir, "known_hosts");
    writeFileSync(file, "a 1\r\nb 2\r\n\nc 3");
    expect(await replaceKnownHostsLine(file, 2, "b 2", "B 9")).toBeNull();
    expect(readFileSync(file, "utf8")).toBe("a 1\r\nB 9\r\n\nc 3");
    expect(await replaceKnownHostsLine(file, 4, "c 3", "C 9")).toBeNull();
    expect(readFileSync(file, "utf8")).toBe("a 1\r\nB 9\r\n\nC 9");
    expect(await replaceKnownHostsLine(file, 2, "b 2", "x")).toEqual({ type: "failed", detail: "known_hosts_changed" });
    expect(await replaceKnownHostsLine(file, 9, "b 2", "x")).toEqual({ type: "failed", detail: "known_hosts_changed" });
    expect(await replaceKnownHostsLine(join(dir, "missing"), 1, "a", "x")).toEqual({ type: "failed", detail: "known_hosts_unavailable" });
    if (!WIN) {
      const link = join(dir, "link");
      symlinkSync(file, link);
      expect(await replaceKnownHostsLine(link, 1, "a 1", "x")).toEqual({ type: "failed", detail: "known_hosts_unavailable" });
      expect(readFileSync(file, "utf8")).toBe("a 1\r\nB 9\r\n\nC 9");
    }
  });
});

const MODES = [
  { name: "through one kept connection", shared: true, skip: WIN },
  { name: "with a connection per command", shared: false, skip: false },
];

for (const mode of MODES) {
  describe.skipIf(mode.skip)(`a device reached ${mode.name}`, () => {
    it("enrolls a dedicated identity only after trust, retries password, and reconnects without it", async () => {
      const rig = make({ shared: mode.shared, fakeEnroll: true });
      const draft = { name: "Password device", alias: "password-host" };
      if (WIN) {
        expect(await rig.links.enroll(draft, "test correct")).toEqual({ type: "password_unsupported" });
        return;
      }
      expect(await rig.links.enroll(draft, "test correct")).toMatchObject({ type: "host_key_unknown" });
      expect(rig.attempts).toHaveLength(0);
      await rig.trustHost(draft.alias);
      expect(await rig.links.enroll(draft, "test wrong")).toEqual({ type: "password_rejected" });
      expect(await rig.links.enroll(draft, "test more")).toEqual({ type: "password_more_needed" });
      expect(await rig.links.enroll(draft, "test correct")).toMatchObject({ type: "ok", sessions: 1 });
      expect(rig.attempts[0]).toMatch(/^ssh-ed25519 [A-Za-z0-9+/]+ ccdeck-device\n$/);
      expect(rig.attempts[1]).toBe(rig.attempts[0]);
      expect(rig.attempts[2]).toBe(rig.attempts[0]);
      const { device } = await rig.store.add(draft);
      rig.links.disconnect(device);
      expect(await rig.links.sessions(device)).toMatchObject({ type: "ok", sessions: [{ id: ROW.id }] });
      expect(rig.calls().some(c => c.argv.includes("-i") && c.argv.includes("BatchMode=yes"))).toBe(true);
      expect(rig.attempts).toHaveLength(3);
    }, 15_000);

    it("says why a key could not be added, and hands the public key over", async () => {
      if (WIN) return;
      for (const [code, reason] of [[65, "not_plain_file"], [1, "write_failed"], [64, "write_failed"]] as const) {
        const rig = make({ shared: mode.shared, attempt: () => ({ type: "attempted", result: { code } }) });
        const draft = { name: "Password device", alias: "password-host" };
        await rig.trustHost(draft.alias);
        const answer = await rig.links.enroll(draft, "test correct");
        expect(answer, String(code)).toEqual({ type: "key_install_failed", reason, publicKey: rig.attempts[0].trimEnd() });
        expect(answer.publicKey).toMatch(/^ssh-ed25519 [A-Za-z0-9+/]+ ccdeck-device$/);
        expect(rig.commands).toHaveLength(1);
      }
    }, 15_000);

    it("takes a refused key back out, and says whether it could", async () => {
      if (WIN) return;
      const undo: Array<(() => { type: string; result?: { code: number; stderr?: string } }) | "throw"> = [
        () => ({ type: "attempted", result: { code: 0 } }),
        () => ({ type: "attempted", result: { code: 66 } }),
        () => ({ type: "attempted", result: { code: 255, stderr: "user@example: Permission denied (password)." } }),
        () => ({ type: "password_busy" }),
        "throw",
      ];
      const expected = [true, false, false, false, false];
      for (const [i, step] of undo.entries()) {
        const rig = make({ shared: mode.shared, attempt: command => {
          if (command === INSTALL_DEVICE_KEY) return { type: "attempted", result: { code: 0 } };
          if (step === "throw") throw new Error("boom");
          return step();
        } });
        const draft = { name: "Password device", alias: "password-host" };
        await rig.trustHost(draft.alias);
        const answer = await rig.links.enroll(draft, "test correct");
        expect(answer, String(i)).toEqual({ type: "key_verify_failed", publicKey: rig.attempts[0].trimEnd(), removed: expected[i] });
        expect(rig.commands).toEqual([INSTALL_DEVICE_KEY, REMOVE_DEVICE_KEY]);
        expect(rig.attempts[1]).toBe(rig.attempts[0]);
      }
    }, 30_000);

    it("reaches a device whose user name is an e-mail address, as `-l <user>` and a host after `--`", async () => {
      const r = make({ shared: mode.shared });
      const draft = { name: "Mac", host: "mac.home", user: "name@outlook.com", port: 2222, launcher: null };
      await r.trustHost("[mac.home]:2222");
      expect(await r.links.check(draft)).toMatchObject({ type: "ok", sessions: 1 });
      const runs = r.calls().filter(c => !c.argv.includes("-O"));
      expect(runs.length).toBeGreaterThan(0);
      for (const { argv } of runs) {
        const dash = argv.indexOf("--");
        expect(argv[argv.indexOf("-l") + 1]).toBe("name@outlook.com");
        expect(argv[argv.indexOf("-p") + 1]).toBe("2222");
        expect(argv[dash + 1]).toBe("mac.home");
        expect(argv.indexOf("-l")).toBeLessThan(dash);
        expect(argv.filter(a => a.includes("@"))).toEqual(["name@outlook.com"]);
      }
    }, 15_000);

    it("shows an unknown host key's fingerprint, writes nothing until it is confirmed, then passes", async () => {
      const r = make({ shared: mode.shared });
      const draft = { name: "Mac", host: "mac.home", user: "ana", port: null, launcher: null };
      const first = await r.links.check(draft);
      expect(first).toMatchObject({ type: "host_key_unknown", keys: [{ keyType: "ssh-ed25519", fingerprint: fingerprintOf(K1) }] });
      expect(typeof first.confirm).toBe("string");
      expect(existsSync(r.knownHosts)).toBe(false);
      // The key was read into a throwaway file, with signing in switched off.
      const learn = r.calls().find(c => c.argv.includes("StrictHostKeyChecking=accept-new"))!;
      expect(learn.argv).toContain("PubkeyAuthentication=no");
      expect(learn.argv.find(a => a.startsWith("UserKnownHostsFile="))).not.toContain(r.knownHosts);

      const trusted = await r.links.trust(first.confirm);
      expect(trusted).toEqual({ type: "ok", version: "4.5.0", deckVersion: "4.5.0", sessions: 1 });
      expect(readFileSync(r.knownHosts, "utf8")).toBe(`mac.home ssh-ed25519 ${K1}\n`);
      // Single use.
      expect(await r.links.trust(first.confirm)).toEqual({ type: "trust_expired" });
      expect(await r.links.trust("made-up")).toEqual({ type: "trust_expired" });
      // A draft is tested, never saved.
      expect(await r.store.list()).toEqual([]);
    });

    it.skipIf(!permissionChecks)("answers known_hosts_denied, not a crash, when the .ssh folder cannot be made (CCD-28)", async () => {
      const r = make({ shared: mode.shared });
      const home = join(r.dir, "home");
      mkdirSync(home, { recursive: true });
      const draft = { name: "Mac", host: "mac.home", user: "ana", port: null, launcher: null };
      const first = await r.links.check(draft);
      expect(first).toMatchObject({ type: "host_key_unknown" });
      expect(typeof first.confirm).toBe("string");
      chmodSync(home, 0o500);
      try {
        expect(await r.links.trust(first.confirm)).toEqual({ type: "failed", detail: "known_hosts_denied" });
        expect(existsSync(join(home, ".ssh"))).toBe(false);
      } finally {
        chmodSync(home, 0o700);
      }
    });

    it.skipIf(!permissionChecks)("answers known_hosts_denied when known_hosts is a read-only file (CCD-28)", async () => {
      const r = make({ shared: mode.shared });
      const other = "other.host ssh-ed25519 AAAAother\n";
      mkdirSync(join(r.dir, "home", ".ssh"), { recursive: true });
      writeFileSync(r.knownHosts, other);
      chmodSync(r.knownHosts, 0o400);
      try {
        const draft = { name: "Mac", host: "mac.home", user: "ana", port: null, launcher: null };
        const first = await r.links.check(draft);
        expect(first).toMatchObject({ type: "host_key_unknown" });
        expect(await r.links.trust(first.confirm)).toEqual({ type: "failed", detail: "known_hosts_denied" });
        expect(readFileSync(r.knownHosts, "utf8")).toBe(other);
      } finally {
        chmodSync(r.knownHosts, 0o600);
      }
    });

    describe("a changed host key", () => {
      const device = { name: "Gone", alias: "rekeyed" };
      const hashed = (host: string) => {
        const salt = randomBytes(20);
        return `|1|${salt.toString("base64")}|${createHmac("sha1", salt).update(host).digest("base64")}`;
      };
      const put = (r: { knownHosts: string }, text: string) => { mkdirSync(join(r.knownHosts, ".."), { recursive: true }); writeFileSync(r.knownHosts, text); };

      it("replaces only its own line, once, and then passes", async () => {
        const r = make({ shared: mode.shared });
        const before = `# mine\nother.host ssh-ed25519 ${K1}\r\nrekeyed ssh-ed25519 ${K1}\n\nlast.host ssh-ed25519 ${K1}`;
        put(r, before);
        chmodSync(r.knownHosts, 0o640);
        const first = await r.links.check(device);
        expect(first).toMatchObject({
          type: "host_key_changed", fingerprint: fingerprintOf(K2), hostEntry: "rekeyed", knownHosts: { file: r.knownHosts, line: 3 },
          keys: [{ keyType: "ssh-ed25519", fingerprint: fingerprintOf(K2) }],
        });
        expect(typeof first.confirm).toBe("string");
        expect(readFileSync(r.knownHosts, "utf8")).toBe(before);
        expect(await r.links.trust(first.confirm)).toMatchObject({ type: "ok" });
        expect(readFileSync(r.knownHosts, "utf8")).toBe(before.replace(`rekeyed ssh-ed25519 ${K1}`, `rekeyed ssh-ed25519 ${K2}`));
        if (!WIN) expect(statSync(r.knownHosts).mode & 0o777).toBe(0o640);
        expect(readdirSync(join(r.knownHosts, ".."))).toEqual(["known_hosts"]);
        expect(await r.links.trust(first.confirm)).toEqual({ type: "trust_expired" });
      });

      it("replaces a hashed entry for the same host", async () => {
        const r = make({ shared: mode.shared });
        put(r, `${hashed("rekeyed")} ssh-ed25519 ${K1}\n`);
        const first = await r.links.check(device);
        expect(typeof first.confirm).toBe("string");
        expect(await r.links.trust(first.confirm)).toMatchObject({ type: "ok" });
        expect(readFileSync(r.knownHosts, "utf8")).toBe(`rekeyed ssh-ed25519 ${K2}\n`);
      });

      it("writes nothing when the file changed after it was read", async () => {
        const r = make({ shared: mode.shared });
        put(r, `rekeyed ssh-ed25519 ${K1}\n`);
        const first = await r.links.check(device);
        expect(typeof first.confirm).toBe("string");
        const moved = `new.host ssh-ed25519 ${K1}\nrekeyed ssh-ed25519 ${K1}\n`;
        put(r, moved);
        expect(await r.links.trust(first.confirm)).toEqual({ type: "failed", detail: "known_hosts_changed" });
        expect(readFileSync(r.knownHosts, "utf8")).toBe(moved);
      });

      it("offers no confirmation it could not stand behind", async () => {
        const r = make({ shared: mode.shared });
        // An entry that also names another host.
        put(r, `rekeyed,1.2.3.4 ssh-ed25519 ${K1}\n`);
        expect(await r.links.check(device)).toMatchObject({ type: "host_key_changed", confirm: null, keys: [] });
        // A file other than the one this deck writes keys to.
        put(r, `rekeyed-elsewhere ssh-ed25519 ${K1}\n`);
        expect(await r.links.check({ name: "E", alias: "rekeyed-elsewhere" })).toMatchObject({ type: "host_key_changed", confirm: null });
        // A key that is not the one ssh reported.
        put(r, `rekeyed-lie ssh-ed25519 ${K1}\n`);
        expect(await r.links.check({ name: "L", alias: "rekeyed-lie" })).toMatchObject({ type: "host_key_changed", fingerprint: fingerprintOf(K1), confirm: null });
        expect(readFileSync(r.knownHosts, "utf8")).toBe(`rekeyed-lie ssh-ed25519 ${K1}\n`);
      });

      it.skipIf(WIN)("offers none for a known_hosts that is a link", async () => {
        const r = make({ shared: mode.shared });
        const real = join(r.dir, "real_known_hosts");
        writeFileSync(real, `rekeyed ssh-ed25519 ${K1}\n`);
        mkdirSync(join(r.knownHosts, ".."), { recursive: true });
        symlinkSync(real, r.knownHosts);
        expect(await r.links.check(device)).toMatchObject({ type: "host_key_changed", confirm: null });
        expect(readFileSync(real, "utf8")).toBe(`rekeyed ssh-ed25519 ${K1}\n`);
      });
    });

    it("pins batch mode and strict keys on every run, and asks the device nothing but the two reads", async () => {
      const r = make({ shared: mode.shared });
      await r.trustHost("mac.home");
      await r.trustHost("posixbox");
      await r.links.check({ name: "Mac", alias: "mac.home" });
      await r.links.sessions({ id: "dev-posix-1", name: "Box", alias: "posixbox" });
      await r.links.check({ name: "Gone", alias: "rekeyed" });
      const calls = r.calls();
      expect(calls.length).toBeGreaterThan(3);
      for (const c of calls) {
        expect(c.env).toEqual({ LC_ALL: "C", SSH_ASKPASS_REQUIRE: "never" });
        if (c.argv.includes("-O")) continue;
        const dash = c.argv.indexOf("--");
        expect(dash, c.argv.join(" ")).toBeGreaterThan(0);
        expect(["mac.home", "posixbox", "rekeyed"]).toContain(c.argv[dash + 1]);
        if (c.argv.includes("-G")) continue;
        expect(c.argv).toContain("BatchMode=yes");
        expect(c.argv).toContain("ClearAllForwardings=yes");
        expect(c.argv).toContain("ForwardAgent=no");
        if (!c.argv.includes("StrictHostKeyChecking=accept-new")) expect(c.argv).toContain("StrictHostKeyChecking=yes");
        // Never a ControlPersist master the user's config could fork away.
        expect(c.argv).not.toContain("ControlPersist=yes");
      }
      for (const cmd of remoteCommands(calls)) expect(ALLOWED.has(cmd), cmd).toBe(true);
    });

    it("reads each failure as the type the page words", async () => {
      const r = make({ shared: mode.shared, connectMs: 1_500, execMs: 1_500 });
      for (const name of ["locked", "password-host", "nocc", "nodeck", "oldie", "garbled"]) await r.trustHost(name);
      await r.trustHost("rekeyed", K1);
      const before = readFileSync(r.knownHosts, "utf8");
      const check = (alias: string) => r.links.check({ name: alias, alias });
      expect(await check("refused")).toEqual({ type: "unreachable", detail: "refused" });
      expect(await check("nowhere")).toEqual({ type: "unreachable", detail: "dns" });
      expect(await check("noroute")).toEqual({ type: "unreachable", detail: "network" });
      expect(await check("slow")).toEqual({ type: "unreachable", detail: "timeout" });
      expect(await check("locked")).toEqual({ type: "auth_failed" });
      expect(await check("password-host")).toEqual(WIN ? { type: "auth_failed", keyNeeded: true } : { type: "auth_failed", passwordAvailable: true });
      expect(await check("rekeyed")).toMatchObject({ type: "host_key_changed", fingerprint: fingerprintOf(K2) });
      expect(await check("nocc")).toEqual({ type: "no_remote_ccdeck", detail: "not_installed" });
      expect(await check("nodeck")).toEqual({ type: "no_remote_ccdeck", detail: "not_running", version: "4.5.0" });
      expect(await check("oldie")).toEqual({ type: "version_too_old", version: "3.40.0", minimum: REMOTE_MIN_VERSION });
      expect(await check("garbled")).toEqual({ type: "failed", detail: "sessions_unreadable" });
      // A changed key is a hard stop: nothing was added, replaced or removed.
      expect(readFileSync(r.knownHosts, "utf8")).toBe(before);
      // Both launchers were tried before ccdeck was called missing.
      const tried = remoteCommands(r.calls()).filter(c => c.endsWith("--version"));
      expect(tried).toContain("ccdeck --version");
      expect(tried).toContain(`sh -c '${POSIX_FIND}' ccdeck --version`);
    });

    it("answers ssh_missing when this machine has no ssh", async () => {
      const r = make({ shared: mode.shared, bin: join(ROOT, "no-such-ssh") });
      expect(await r.links.check({ name: "Mac", alias: "mac.home" })).toEqual({ type: "ssh_missing" });
    });

    it("remembers which launcher worked, and starts with it next time", async () => {
      const r = make({ shared: mode.shared });
      await r.trustHost("posixbox");
      const { device } = await r.store.add({ name: "Box", alias: "posixbox" });
      expect(await r.links.check(device)).toMatchObject({ type: "ok" });
      const saved = await r.store.get(device.id);
      expect(saved.launcher).toBe("posix");
      r.links.disconnect(saved);
      const before = r.calls().length;
      expect(await r.links.check(saved)).toMatchObject({ type: "ok" });
      const next = remoteCommands(r.calls().slice(before));
      expect(next[0]).toBe(`sh -c '${POSIX_FIND}' ccdeck --version`);
    });

    it("keeps the same session on two devices as two rows, each tied to its device", async () => {
      const r = make({ shared: mode.shared });
      await r.trustHost("twin-a");
      await r.trustHost("twin-b");
      const a = await r.links.sessions({ id: "dev-a-0001", name: "Laptop", alias: "twin-a" });
      const b = await r.links.sessions({ id: "dev-b-0002", name: "Desktop", alias: "twin-b" });
      expect(a).toMatchObject({ type: "ok", device: { id: "dev-a-0001", name: "Laptop" } });
      expect(a.sessions[0]).toMatchObject({ key: "dev-a-0001:sess-1", name: "Fix login", device: { name: "Laptop" } });
      expect(b.sessions[0]).toMatchObject({ key: "dev-b-0002:sess-1", name: "Fix login", device: { name: "Desktop" } });
    });

    it("lets a confirmation lapse after its time", async () => {
      let t = 1_000_000;
      const r = make({ shared: mode.shared, now: () => t });
      const first = await r.links.check({ name: "Mac", alias: "mac.home" });
      expect(first.type).toBe("host_key_unknown");
      t += TRUST_TTL_MS + 1;
      expect(await r.links.trust(first.confirm)).toEqual({ type: "trust_expired" });
      expect(existsSync(r.knownHosts)).toBe(false);
    });
  });
}

describe.skipIf(WIN)("one kept connection per device", () => {
  it("connects once, reuses it, disconnects, and reconnects to the same sessions", async () => {
    const r = make({ shared: true });
    await r.trustHost("mac.home");
    const device = { id: "dev-mac-0001", name: "Mac", alias: "mac.home" };
    const first = await r.links.sessions(device);
    const second = await r.links.sessions(device);
    expect(first.sessions.map((s: { key: string }) => s.key)).toEqual(["dev-mac-0001:sess-1"]);
    expect(second.sessions).toEqual(first.sessions);
    const masters = () => r.calls().filter(c => c.argv.includes("-M"));
    expect(masters()).toHaveLength(1);
    const socket = masters()[0].argv[masters()[0].argv.indexOf("-S") + 1];
    expect(socket.startsWith(`${r.ctl}`)).toBe(true);
    expect(socket.endsWith(`/abcdef${socket.slice(-10)}`)).toBe(true);
    // Every command after the master rode it.
    for (const c of r.calls().filter(c => !c.argv.includes("-M"))) expect(c.argv).toContain(socket);
    expect(r.links.status(device)).toMatchObject({ state: "connected", last: "ok" });

    r.links.disconnect(device);
    expect(await waitFor(() => !existsSync(socket))).toBe(true);
    // A person disconnected it: the page leaves it alone until Connect.
    expect(r.links.status(device)).toMatchObject({ state: "offline", paused: true });

    const again = await r.links.sessions(device);
    expect(r.links.status(device).paused).toBe(false);
    expect(masters()).toHaveLength(2);
    // The same session, not a second one: nothing was started on the device.
    expect(again.sessions.map((s: { key: string }) => s.key)).toEqual(["dev-mac-0001:sess-1"]);
    for (const cmd of remoteCommands(r.calls())) expect(ALLOWED.has(cmd), cmd).toBe(true);
  });

  it("sweeps a socket an earlier run of this deck left, and leaves another deck's alone", async () => {
    const r = make({ shared: true });
    writeFileSync(join(r.ctl!, "abcdef0123456789"), "");
    writeFileSync(join(r.ctl!, "fedcba0123456789"), "");
    await r.trustHost("mac.home");
    await r.links.check({ name: "Mac", alias: "mac.home" });
    expect(existsSync(join(r.ctl!, "abcdef0123456789"))).toBe(false);
    expect(existsSync(join(r.ctl!, "fedcba0123456789"))).toBe(true);
  });

  it("keeps nothing open for a draft that failed, and keeps what a passing draft learned once it is saved", async () => {
    const r = make({ shared: true });
    await r.trustHost("nocc");
    await r.trustHost("posixbox");
    expect(await r.links.check({ name: "No", alias: "nocc" })).toMatchObject({ type: "no_remote_ccdeck" });
    const master = r.calls().find(c => c.argv.includes("-M"))!;
    const socket = master.argv[master.argv.indexOf("-S") + 1];
    expect(await waitFor(() => !existsSync(socket))).toBe(true);

    expect(await r.links.check({ name: "Box", alias: "posixbox", launcher: null })).toMatchObject({ type: "ok" });
    const { device } = await r.store.add({ name: "Box", alias: "posixbox" });
    expect(await r.links.sessions(device)).toMatchObject({ type: "ok" });
    // Asked through the connection the draft opened, and its launcher kept.
    expect(r.calls().filter(c => c.argv.includes("-M"))).toHaveLength(2);
    expect((await r.store.get(device.id)).launcher).toBe("posix");
  });

  it("removes the device's state with it", async () => {
    const r = make({ shared: true });
    await r.trustHost("mac.home");
    const device = { id: "dev-mac-0001", name: "Mac", alias: "mac.home" };
    await r.links.sessions(device);
    r.links.forget(device);
    expect(r.links.status(device)).toEqual({ state: "offline", checkedAt: null, last: null, paused: false, autoStart: null });
  });
});

describe("setting ccdeck up on a device, on a press", () => {
  const lines = (dir: string, file: string) => existsSync(join(dir, file))
    ? readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean) : [];

  it("installs ccdeck where it is missing, starts it, and reads its sessions", async () => {
    const r = make({ shared: true });
    await r.trustHost("fresh");
    const { device } = await r.store.add({ name: "Fresh", alias: "fresh" });
    expect(await r.links.check(device)).toEqual({ type: "no_remote_ccdeck", detail: "not_installed" });
    const pressed = r.links.install(device);
    // A second press while the first runs is the same install.
    const again = r.links.install(device);
    expect(r.links.status(device).busy).toBe("installing");
    const [result, twin] = await Promise.all([pressed, again]);
    expect(result).toMatchObject({ type: "ok", device: { id: device.id, name: "Fresh" }, version: "4.8.0", sessions: [] });
    expect(twin).toBe(result);
    expect(lines(r.dir, "installs.jsonl")).toHaveLength(1);
    expect(lines(r.dir, "starts.jsonl")).toHaveLength(1);
    expect(r.links.status(device)).not.toHaveProperty("busy");
    // npm's global install, never sudo, then the deck started its own way.
    const cmds = remoteCommands(r.calls());
    expect(cmds.some(c => c.startsWith("sh -c '") && c.includes("npm install -g --no-fund --no-audit") && !c.includes("sudo"))).toBe(true);
    expect(cmds).toContain(`sh -c '${POSIX_FIND}' ccdeck --no-open`);
  });

  it("says why an install could not run, and starts nothing", async () => {
    const r = make({ shared: true });
    for (const name of ["no-npm", "old-node", "root-npm"]) await r.trustHost(name);
    const install = (alias: string) => r.links.install({ id: `dev-${alias}`, name: alias, alias });
    expect(await install("no-npm")).toMatchObject({ type: "install_failed", detail: "npm_missing" });
    expect(await install("old-node")).toMatchObject({ type: "install_failed", detail: "node_too_old" });
    expect(await install("root-npm")).toMatchObject({ type: "install_failed", detail: "no_permission" });
    expect(lines(r.dir, "starts.jsonl")).toHaveLength(0);
  });

  it("only starts a ccdeck that is installed, and says when it would not come up", async () => {
    const r = make({ shared: true });
    for (const name of ["nodeck", "nocc", "stuck"]) await r.trustHost(name);
    const nodeck = { id: "dev-nodeck", name: "Box", alias: "nodeck" };
    expect(await r.links.check(nodeck)).toMatchObject({ type: "no_remote_ccdeck", detail: "not_running" });
    expect(await r.links.start(nodeck)).toMatchObject({ type: "ok", device: { name: "Box" }, sessions: [{ name: "Fix login" }] });
    expect(r.links.status(nodeck)).toMatchObject({ last: "ok" });
    expect(await r.links.start({ id: "dev-nocc", name: "Bare", alias: "nocc" })).toEqual({ type: "no_remote_ccdeck", detail: "not_installed" });
    expect(await r.links.start({ id: "dev-stuck", name: "Stuck", alias: "stuck" })).toEqual({ type: "start_failed", detail: "exited" });
    expect(lines(r.dir, "installs.jsonl")).toHaveLength(0);
  });

  it("never installs or starts anything on a read", async () => {
    const r = make({ shared: true });
    for (const name of ["fresh", "nodeck"]) await r.trustHost(name);
    await r.links.check({ name: "Fresh", alias: "fresh" });
    await r.links.sessions({ id: "dev-nodeck", name: "Box", alias: "nodeck" });
    expect(lines(r.dir, "installs.jsonl")).toHaveLength(0);
    expect(lines(r.dir, "starts.jsonl")).toHaveLength(0);
  });
});

describe("the command a terminal here types to reach a device", () => {
  it("is the person's own ssh, with the deck's key when it enrolled one", () => {
    expect(terminalCommand({ alias: "home" }, { platform: "linux" })).toBe("ssh home");
    expect(terminalCommand({ host: "10.0.0.5", user: "ana", port: 2222 }, { platform: "linux" })).toBe("ssh -p 2222 ana@10.0.0.5");
    expect(terminalCommand({ host: "box.lan", user: "ana", port: 22 }, { platform: "linux" })).toBe("ssh ana@box.lan");
    expect(terminalCommand({ alias: "home" }, { key: "/Users/ana/.ccdeck/devices/id_ed25519", platform: "darwin" }))
      .toBe("ssh -i /Users/ana/.ccdeck/devices/id_ed25519 home");
    expect(terminalCommand({ alias: "home" }, { key: "/Users/Ana Pop/.ccdeck/key", platform: "darwin" }))
      .toBe('ssh -i "/Users/Ana Pop/.ccdeck/key" home');
    expect(terminalCommand({ alias: "home" }, { key: "C:\\Users\\Ana Pop\\key", platform: "win32" }))
      .toBe('ssh -i "C:\\Users\\Ana Pop\\key" home');
  });

  it("says nothing rather than a word a shell would read differently", () => {
    expect(terminalCommand({ alias: "home" }, { key: "/tmp/$(id)/key", platform: "linux" })).toBeNull();
    expect(terminalCommand({ alias: "home" }, { key: "/tmp/a`b`/key", platform: "linux" })).toBeNull();
    expect(terminalCommand({ alias: "-oProxyCommand=x" }, { platform: "linux" })).toBeNull();
    expect(terminalCommand({ host: "box", user: "a$b" }, { platform: "linux" })).toBeNull();
  });

  it("says an e-mail user with -l, the same on every platform", () => {
    const device = { host: "10.0.0.5", user: "name@outlook.com", port: 2222 };
    for (const platform of ["linux", "darwin", "win32"] as const) {
      expect(terminalCommand(device, { platform })).toBe("ssh -p 2222 -l name@outlook.com 10.0.0.5");
    }
    expect(terminalCommand({ ...device, port: null }, { platform: "win32", key: "C:\\Users\\Ana Pop\\key" }))
      .toBe('ssh -i "C:\\Users\\Ana Pop\\key" -l name@outlook.com 10.0.0.5');
  });
});

describe("remote Workspace over the saved SSH connection", () => {
  it("sends the selected device only the pinned command and request data", async () => {
    const r = make({ shared: false });
    const { device } = await r.store.add({ name: "Mac", alias: "mac.home" });
    await r.trustHost("mac.home");
    await expect(r.links.workspace("unknown-device", { action: "open" })).resolves.toEqual({ type: "not_found" });
    const sessionId = "session-1";
    await expect(r.links.workspace(device.id, { action: "open", sessionId, provider: "claude", cwd: "ignored" })).resolves.toEqual({
      type: "ok", port: 4317, ticket: "A".repeat(43), sessionId,
    });
    expect(JSON.parse(readFileSync(join(r.dir, "workspace.jsonl"), "utf8"))).toEqual({
      version: 1, action: "open", sessionId, provider: "claude",
    });
    expect(r.calls().at(-1)?.argv.slice(-3)).toEqual(["--", "mac.home", "ccdeck workspace-ssh"]);
  });
});

describe("a device's History, over the saved SSH connection", () => {
  const asked = (r: ReturnType<typeof rig>) => readFileSync(join(r.dir, "workspace.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));

  it("asks for one page as JSON on stdin and keeps only what a row shows, cleaned", async () => {
    const r = rig({ shared: false });
    const { device } = await r.store.add({ name: "Mac", alias: "hist" });
    await r.trustHost("hist");
    const reply = await r.links.history(device.id, { provider: "claude", q: " fix\u0000 login ", after: null });
    expect(asked(r)).toEqual([{ version: 1, action: "history", provider: "claude", q: "fix  login", after: null }]);
    expect(r.calls().at(-1)?.argv.slice(-3)).toEqual(["--", "hist", "ccdeck workspace-ssh"]);
    expect(reply).toEqual({
      type: "ok", limited: false, next: "1765000000000.5:codex:0b9a2f7e-1c3d-4e5f-8a9b-0c1d2e3f4a5b",
      rows: [
        { provider: "claude", id: "0b9a2f7e-1c3d-4e5f-8a9b-0c1d2e3f4a5c", cwd: "/home/ana/app", title: "Fix login", updatedAt: 5, unavailable: null },
        { provider: "codex", id: "0b9a2f7e-1c3d-4e5f-8a9b-0c1d2e3f4a5d", cwd: "C:\\Users\\ana\\app", title: "", updatedAt: 4, unavailable: "folder", profile: "work" },
      ],
    });
  });

  it("refuses a question it would not send, before any ssh, and says when the device is too old", async () => {
    const r = rig({ shared: false });
    const { device } = await r.store.add({ name: "Mac", alias: "hist" });
    await r.trustHost("hist");
    const before = r.calls().length;
    for (const q of [{ provider: "opencode" }, { after: "../x" }, { after: 5 }, { after: "1:claude:$(id)" }]) {
      await expect(r.links.history(device.id, q)).resolves.toEqual({ type: "bad_request" });
    }
    expect(r.calls().length).toBe(before);
    await expect(r.links.history("nope", {})).resolves.toEqual({ type: "not_found" });
    const old = await r.store.add({ name: "Old", alias: "nohistory" });
    await r.trustHost("nohistory");
    await expect(r.links.history(old.device.id, {})).resolves.toEqual({ type: "version_too_old" });
  });

  it("continues an ended session there with the Workspace's own command", async () => {
    const r = rig({ shared: false });
    const { device } = await r.store.add({ name: "Mac", alias: "mac.home" });
    await r.trustHost("mac.home");
    const sessionId = "0b9a2f7e-1c3d-4e5f-8a9b-0c1d2e3f4a5c";
    await expect(r.links.workspace(device.id, { action: "adopt", sessionId, provider: "claude", cwd: "ignored", saved: true }))
      .resolves.toEqual({ type: "ok", port: 4317, ticket: "A".repeat(43), sessionId });
    expect(asked(r).at(-1)).toEqual({ version: 1, action: "adopt", sessionId, provider: "claude" });
    await expect(r.links.workspace(device.id, { action: "kill", sessionId, provider: "claude" })).resolves.toEqual({ type: "bad_request" });
  });
});

describe("naming a session on a device, over the saved SSH connection", () => {
  const SID = "0b9a2f7e-1c3d-4e5f-8a9b-0c1d2e3f4a5b";
  const asked = (r: ReturnType<typeof rig>) => readFileSync(join(r.dir, "workspace.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));

  it("sends the name as JSON on stdin, with the one fixed command", async () => {
    const r = rig({ shared: false });
    const { device } = await r.store.add({ name: "Mac", alias: "mac.home" });
    await r.trustHost("mac.home");
    await expect(r.links.renameSession(device.id, { provider: "claude", sessionId: SID, name: "  Fix   login " }))
      .resolves.toEqual({ type: "ok", name: "Fix login" });
    expect(asked(r)).toEqual([{ version: 1, action: "rename", provider: "claude", sessionId: SID, name: "Fix login" }]);
    expect(r.calls().at(-1)?.argv.slice(-3)).toEqual(["--", "mac.home", "ccdeck workspace-ssh"]);
    await expect(r.links.renameSession(device.id, { provider: "codex", sessionId: SID, name: "" }))
      .resolves.toEqual({ type: "ok", name: null });
    expect(asked(r).at(-1)).toMatchObject({ provider: "codex", name: null });
  });

  it("never puts a hostile name or id on the command line", async () => {
    const r = rig({ shared: false });
    const { device } = await r.store.add({ name: "Mac", alias: "mac.home" });
    await r.trustHost("mac.home");
    const hostile = ["'; touch /tmp/x; '", "$(id)", "`id`", "a\nb\r\nc", "\u202eevil", "x".repeat(10_000), "\"; rm -rf ~ #"];
    for (const name of hostile) {
      const reply = await r.links.renameSession(device.id, { provider: "claude", sessionId: SID, name });
      expect(reply.type).toBe("ok");
    }
    for (const call of r.calls().filter(c => c.argv.includes("--"))) {
      const rest = call.argv.slice(call.argv.indexOf("--") + 1).join(" ");
      expect(rest).not.toMatch(/touch|\$\(|`|rm -rf|evil/);
    }
    for (const sent of asked(r)) {
      expect(sent.name).not.toMatch(/[\u0000-\u001f\u202e]/);
      expect([...sent.name].length).toBeLessThanOrEqual(120);
    }
    // An id that is not a session id is refused here, and nothing is run for it.
    const before = r.calls().length;
    for (const sessionId of ["../x", "a b", "$(id)", "x;y", "", "a".repeat(300)]) {
      await expect(r.links.renameSession(device.id, { provider: "claude", sessionId, name: "n" })).resolves.toEqual({ type: "bad_request" });
    }
    await expect(r.links.renameSession(device.id, { provider: "opencode", sessionId: SID, name: "n" })).resolves.toEqual({ type: "bad_request" });
    await expect(r.links.renameSession(device.id, { provider: "claude", sessionId: SID, name: 5 })).resolves.toEqual({ type: "bad_request" });
    expect(r.calls().length).toBe(before);
  });

  it("says plainly that a ccdeck from before rename cannot, and a device it does not have is not_found", async () => {
    const r = rig({ shared: false });
    const { device } = await r.store.add({ name: "Old", alias: "norename" });
    await r.trustHost("norename");
    await expect(r.links.renameSession(device.id, { provider: "claude", sessionId: SID, name: "n" })).resolves.toEqual({ type: "rename_unsupported" });
    await expect(r.links.renameSession("nope", { provider: "claude", sessionId: SID, name: "n" })).resolves.toEqual({ type: "not_found" });
  });
});

describe("sending a picture to a device, over the saved SSH connection", () => {
  const asked = (r: ReturnType<typeof rig>) => {
    const file = join(r.dir, "workspace.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : [];
  };
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2 * 1024 * 1024, 7)]);
  const setup = async (alias: string) => {
    const r = rig({ shared: false });
    const { device } = await r.store.add({ name: alias, alias });
    await r.trustHost(alias);
    return { r, id: device.id as string };
  };

  it("sends the bytes as base64 on stdin to the fixed command and reads back the path and platform", async () => {
    const { r, id } = await setup("img-ok");
    await expect(r.links.image(id, PNG)).resolves.toEqual({ type: "ok", path: "/home/ana/.ccdeck/chat-images/a.png", platform: "linux" });
    expect(asked(r)).toEqual([{ action: "image", length: PNG.toString("base64").length }]);
    expect(r.calls().at(-1)?.argv.slice(-3)).toEqual(["--", "img-ok", "ccdeck workspace-ssh"]);
  });

  it("accepts a Windows path from a Windows device", async () => {
    const { r, id } = await setup("img-windows");
    await expect(r.links.image(id, PNG)).resolves.toEqual({ type: "ok", path: "C:\\Users\\ana\\a.png", platform: "win32" });
  });

  it("tells a ccdeck older than the image action to update, and sends no bytes", async () => {
    const { r, id } = await setup("img-old");
    await expect(r.links.image(id, PNG)).resolves.toEqual({ type: "version_too_old", version: "4.24.41", minimum: REMOTE_IMAGE_MIN_VERSION });
    expect(asked(r)).toEqual([]);
  });

  it("reads a bad_request to the image question as a ccdeck too old", async () => {
    const { r, id } = await setup("img-badreq");
    await expect(r.links.image(id, PNG)).resolves.toEqual({ type: "version_too_old", version: REMOTE_IMAGE_MIN_VERSION, minimum: REMOTE_IMAGE_MIN_VERSION });
  });

  it("still reads the answer of a device that closes stdin without reading it", async () => {
    const { r, id } = await setup("img-early");
    await expect(r.links.image(id, PNG)).resolves.toEqual({ type: "ok", path: "/home/ana/.ccdeck/chat-images/a.png", platform: "linux" });
  });

  it("refuses a path that is not absolute", async () => {
    const { r, id } = await setup("img-badpath");
    await expect(r.links.image(id, PNG)).resolves.toEqual({ type: "failed" });
  });

  it("maps link failures as the workspace does, and an unknown device is not_found", async () => {
    const r = rig({ shared: false });
    for (const [alias, expected] of [["refused", "unreachable"], ["locked", "auth_failed"], ["rekeyed", "host_key_changed"]] as const) {
      const { device } = await r.store.add({ name: alias, alias });
      await r.trustHost(alias);
      const viaImage = await r.links.image(device.id, PNG);
      expect(viaImage.type).toBe(expected);
      const viaWorkspace = await r.links.workspace(device.id, { action: "launch", agent: "claude", cwd: "/x", key: "d6a7a663-175e-402f-a6d9-bf46b5551795" });
      expect(viaImage.type).toBe(viaWorkspace.type);
    }
    await expect(r.links.image("nope", PNG)).resolves.toEqual({ type: "not_found" });
    await expect(r.links.image("nope", Buffer.alloc(0))).resolves.toEqual({ type: "not_found" });
  });
});

describe.skipIf(WIN)("the control folder", () => {
  it("is this user's alone, or not used at all", async () => {
    // macOS's TMPDIR is deep enough that a nested fixture exceeds the socket
    // budget before we get to exercise its ownership and permissions.
    const base = mkdtempSync("/tmp/ccl-");
    CONTROL_DIRS.push(base);
    const uid = process.getuid!();
    const dir = await privateControlDir({ env: { XDG_RUNTIME_DIR: base }, tmp: base, uid });
    expect(dir).toBe(join(base, "ccdeck-ssh"));
    expect((await import("node:fs")).statSync(dir!).mode & 0o777).toBe(0o700);
    // Somebody else's folder, or a loosened one, is refused: no runtime dir,
    // and the temp candidate made group-writable before the deck got there.
    const loose = join(base, `ccdeck-ssh-${uid}`);
    mkdirSync(loose);
    chmodSync(loose, 0o775);
    expect(await privateControlDir({ env: {}, tmp: base, uid })).toBeNull();
    expect(await privateControlDir({ env: {}, tmp: base, uid: uid + 1 })).toBeNull();
    expect(await privateControlDir({ platform: "win32", env: {}, tmp: base, uid })).toBeNull();
    // A path with a space, or one too long for a socket, is not used.
    expect(await privateControlDir({ env: {}, tmp: join(base, "a b"), uid })).toBeNull();
    expect(await privateControlDir({ env: {}, tmp: join(base, "x".repeat(90)), uid })).toBeNull();
  });
});

describe.skipIf(WIN)("the host name a device reports (CCD-13)", () => {
  const draft = (alias: string) => ({ name: alias, alias });

  it("comes back on a test that reached the device, over the connection it already has", async () => {
    const r = make({ shared: true });
    for (const name of ["named", "named-nocc", "named-old"]) await r.trustHost(name);
    expect(await r.links.check(draft("named"))).toMatchObject({ type: "ok", hostName: "build-box" });
    expect(await r.links.check(draft("named-nocc"))).toEqual({ type: "no_remote_ccdeck", detail: "not_installed", hostName: "build-box" });
    expect(await r.links.check(draft("named-old"))).toMatchObject({ type: "version_too_old", hostName: "build-box" });
    // One ssh master per device: the question rode the kept connection.
    expect(r.calls().filter(c => c.argv.includes("-M"))).toHaveLength(3);
    expect(remoteCommands(r.calls()).filter(c => c === "uname -n")).toHaveLength(3);
  });

  it("is absent when it cannot be read, or is not a name", async () => {
    const r = make({ shared: true });
    for (const name of ["mac.home", "named-bidi", "named-lines", "named-long", "named-blank"]) await r.trustHost(name);
    // No uname there: the test answers as before, with no host name.
    expect(await r.links.check(draft("mac.home"))).toEqual({ type: "ok", version: "4.5.0", deckVersion: "4.5.0", sessions: 1 });
    for (const alias of ["named-bidi", "named-lines", "named-long", "named-blank"]) {
      expect(await r.links.check(draft(alias)), alias).not.toHaveProperty("hostName");
    }
  });

  it("keeps a name of the longest length the device name allows", async () => {
    const r = make({ shared: true });
    await r.trustHost("named-max");
    expect(await r.links.check(draft("named-max"))).toMatchObject({ hostName: "y".repeat(64) });
  });

  it("is not asked of a device that is already saved, nor over a connection per command", async () => {
    const r = make({ shared: true });
    await r.trustHost("named");
    const { device } = await r.store.add({ name: "Mine", alias: "named" });
    expect(await r.links.check(device)).not.toHaveProperty("hostName");
    expect(remoteCommands(r.calls())).not.toContain("uname -n");
    const alone = make({ shared: false });
    await alone.trustHost("named");
    expect(await alone.links.check(draft("named"))).not.toHaveProperty("hostName");
  });
});

describe("ccdeck installed or started on a device by hand, after the deck said it was not there (CCD-13)", () => {
  it("is found by the next read, for a draft and for a saved device", async () => {
    const r = make({ shared: true });
    for (const alias of ["nocc", "nodeck"]) await r.trustHost(alias);
    const saved = (await r.store.add({ name: "Bare", alias: "nocc" })).device;
    const stopped = (await r.store.add({ name: "Idle", alias: "nodeck" })).device;
    expect(await r.links.check(saved)).toEqual({ type: "no_remote_ccdeck", detail: "not_installed" });
    expect(r.links.status(saved)).toMatchObject({ last: "no_remote_ccdeck", detail: "not_installed" });
    expect(await r.links.check(stopped)).toMatchObject({ type: "no_remote_ccdeck", detail: "not_running" });
    // A person installs ccdeck there, and starts the one that was stopped.
    const file = join(r.dir, "scenario.json");
    const scenario = JSON.parse(readFileSync(file, "utf8"));
    scenario.hosts.nocc.ccdeck = deck();
    scenario.hosts.nodeck.ccdeck = deck();
    writeFileSync(file, JSON.stringify(scenario));
    expect(await r.links.sessions(saved)).toMatchObject({ type: "ok", sessions: [{ id: ROW.id }] });
    expect(r.links.status(saved)).toMatchObject({ state: "connected", last: "ok" });
    expect(r.links.status(saved)).not.toHaveProperty("detail");
    expect(await r.links.sessions(stopped)).toMatchObject({ type: "ok" });
    expect(r.links.status(stopped)).not.toHaveProperty("detail");
  });
});

describe("a device a person disconnected stays disconnected after a restart (CCD-13)", () => {
  it("keeps paused with the saved record, clears it where Connect clears it, and forgets it on removal", async () => {
    const r = make({ shared: true });
    await r.trustHost("mac.home");
    const { device } = await r.store.add({ name: "Mac", alias: "mac.home" });
    expect(device.paused).toBeUndefined();
    await r.links.sessions(device);
    await r.links.disconnect(device);
    expect(r.links.status(device)).toMatchObject({ paused: true });
    // The deck restarts: a new store and new links over the same data folder.
    const dataDir = join(r.dir, "data");
    const again = createDeviceLinks({ store: createDeviceStore({ dir: () => dataDir }), bin: "ssh" });
    const reread = await createDeviceStore({ dir: () => dataDir }).get(device.id);
    expect(reread.paused).toBe(true);
    expect(again.status(reread)).toEqual({ state: "offline", checkedAt: null, last: null, paused: true, autoStart: null });
    // Pressing Connect (a read) un-pauses it, in memory and on disk.
    expect(await r.links.sessions(reread)).toMatchObject({ type: "ok" });
    expect(r.links.status(reread).paused).toBe(false);
    expect((await r.store.get(device.id)).paused).toBeUndefined();
    // Install and Start clear it too.
    await r.links.disconnect(await r.store.get(device.id));
    expect((await r.store.get(device.id)).paused).toBe(true);
    await r.links.start(await r.store.get(device.id));
    expect((await r.store.get(device.id)).paused).toBeUndefined();
    // Removed: the record, and with it the flag, is gone.
    await r.links.disconnect(await r.store.get(device.id));
    const removed = await r.store.remove(device.id);
    r.links.forget(removed);
    expect(await r.store.get(device.id)).toBeNull();
    // Added again, it starts as a new device: not paused.
    const second = await r.store.add({ name: "Mac", alias: "mac.home" });
    expect(second.device.paused).toBeUndefined();
    expect(r.links.status(second.device).paused).toBe(false);
  });
});

describe("ccdeck started again on its own when a device comes back (CCD-13)", () => {
  type Rig = ReturnType<typeof make>;
  const starts = (r: Rig) => existsSync(join(r.dir, "starts.jsonl"))
    ? readFileSync(join(r.dir, "starts.jsonl"), "utf8").split("\n").filter(Boolean).length : 0;
  const installs = (r: Rig) => existsSync(join(r.dir, "installs.jsonl"))
    ? readFileSync(join(r.dir, "installs.jsonl"), "utf8").split("\n").filter(Boolean).length : 0;
  /** Change what a host is, as a restart or a power cut would. */
  const edit = (r: Rig, alias: string, change: (host: Record<string, any>) => void) => {
    const file = join(r.dir, "scenario.json");
    const scenario = JSON.parse(readFileSync(file, "utf8"));
    change(scenario.hosts[alias]);
    writeFileSync(file, JSON.stringify(scenario));
  };
  const reboot = (r: Rig, alias: string) => edit(r, alias, h => { h.ccdeck.deck = false; });
  const down = (r: Rig, alias: string) => edit(r, alias, h => { h.net = "refused"; h.ccdeck.deck = false; });
  const up = (r: Rig, alias: string) => edit(r, alias, h => { delete h.net; });
  const saved = async (r: Rig, alias: string, startedHere = false) => {
    await r.trustHost(alias);
    const { device } = await r.store.add({ name: alias, alias });
    if (startedHere) await r.store.setStartedHere(device.id);
    return device.id as string;
  };

  it("keeps startedHere after a pressed Start or Install that ends ok, and nothing else sets it", async () => {
    const r = make({ shared: false });
    const idle = await saved(r, "nodeck");
    const stuck = await saved(r, "stuck");
    const fresh = await saved(r, "fresh");
    const noCc = await saved(r, "nocc");
    expect((await r.store.get(idle)).startedHere).toBeUndefined();
    // Reads, checks and a refused Start leave it alone.
    await r.links.sessions(await r.store.get(idle));
    await r.links.check(await r.store.get(idle));
    expect(await r.links.start(await r.store.get(stuck))).toMatchObject({ type: "start_failed" });
    expect(await r.links.start(await r.store.get(noCc))).toMatchObject({ type: "no_remote_ccdeck" });
    for (const id of [idle, stuck, noCc]) expect((await r.store.get(id)).startedHere).toBeUndefined();
    // A Start that ends with ccdeck running, and an Install that does.
    expect(await r.links.start(await r.store.get(idle))).toMatchObject({ type: "ok" });
    expect((await r.store.get(idle)).startedHere).toBe(true);
    expect(await r.links.install(await r.store.get(fresh))).toMatchObject({ type: "ok" });
    expect((await r.store.get(fresh)).startedHere).toBe(true);
    // Renaming keeps it; removing drops it with the record.
    await r.store.rename(idle, "Renamed");
    expect((await r.store.get(idle)).startedHere).toBe(true);
    await r.store.remove(idle);
    expect(await r.store.get(idle)).toBeNull();
    const again = await r.store.add({ name: "nodeck", alias: "nodeck" });
    expect(again.device.startedHere).toBeUndefined();
  });

  it("starts it when the device comes back, once per connection, and leaves a stop on a live connection alone", async () => {
    const r = make({ shared: false });
    const id = await saved(r, "nodeck");
    expect(await r.links.start(await r.store.get(id))).toMatchObject({ type: "ok" });
    expect(starts(r)).toBe(1);
    expect(r.links.status(await r.store.get(id))).toMatchObject({ autoStart: null });

    // Stopped there while the connection stayed up (a person, an update, a
    // crash): this connection saw it running, so the deck leaves it stopped.
    reboot(r, "nodeck");
    expect(await r.links.sessions(await r.store.get(id))).toEqual({ type: "no_remote_ccdeck", detail: "not_running", version: "4.5.0" });
    expect(starts(r)).toBe(1);
    expect(r.links.status(await r.store.get(id)).autoStart).toBeNull();

    // The device is lost, and when it comes back without ccdeck the next read
    // starts it, as a press would.
    down(r, "nodeck");
    expect(await r.links.sessions(await r.store.get(id))).toMatchObject({ type: "unreachable" });
    up(r, "nodeck");
    const pending = r.links.sessions(await r.store.get(id));
    await waitFor(() => r.links.status({ id, name: "nodeck", alias: "nodeck" }).busy === "starting");
    expect(r.links.status({ id, name: "nodeck", alias: "nodeck" }).busy).toBe("starting");
    expect(await pending).toMatchObject({ type: "ok", device: { id }, sessions: [{ id: ROW.id }] });
    expect(starts(r)).toBe(2);
    const status = r.links.status(await r.store.get(id));
    expect(status).toMatchObject({ last: "ok", autoStart: { ok: true } });
    expect(status).not.toHaveProperty("busy");
    expect(typeof status.autoStart.at).toBe("number");

    // Stopped again on the same connection: the deck does not loop, and
    // "started it again" is no longer what happened last.
    reboot(r, "nodeck");
    expect(await r.links.sessions(await r.store.get(id))).toEqual({ type: "no_remote_ccdeck", detail: "not_running", version: "4.5.0" });
    expect(r.links.status(await r.store.get(id)).autoStart).toBeNull();
    expect(await r.links.sessions(await r.store.get(id))).toMatchObject({ type: "no_remote_ccdeck", detail: "not_running" });
    expect(starts(r)).toBe(2);

    // Lost and back once more: one more start.
    down(r, "nodeck");
    expect(await r.links.sessions(await r.store.get(id))).toMatchObject({ type: "unreachable" });
    expect(r.links.status(await r.store.get(id)).autoStart).toBeNull();
    up(r, "nodeck");
    expect(await r.links.sessions(await r.store.get(id))).toMatchObject({ type: "ok" });
    expect(starts(r)).toBe(3);
    expect(r.links.status(await r.store.get(id)).autoStart).toMatchObject({ ok: true });
    for (const cmd of remoteCommands(r.calls())) expect(cmd).not.toMatch(/npm install|sudo/);
  });

  it("says when it could not, tries only once, and lets a person's press clear what it said", async () => {
    const r = make({ shared: false });
    const id = await saved(r, "stuck", true);
    const first = await r.links.sessions(await r.store.get(id));
    expect(first).toEqual({ type: "start_failed", detail: "exited" });
    expect(starts(r)).toBe(1);
    expect(r.links.status(await r.store.get(id))).toMatchObject({ autoStart: { ok: false }, last: "no_remote_ccdeck", detail: "not_running" });
    // Still "ccdeck stopped" with its Start: a read is not a second try.
    expect(await r.links.sessions(await r.store.get(id))).toMatchObject({ type: "no_remote_ccdeck", detail: "not_running" });
    expect(starts(r)).toBe(1);
    // A person's Start is their own, and clears the old words.
    expect(await r.links.start(await r.store.get(id))).toEqual({ type: "start_failed", detail: "exited" });
    expect(starts(r)).toBe(2);
    expect(r.links.status(await r.store.get(id)).autoStart).toBeNull();
    // Lost and back: one more try.
    edit(r, "stuck", h => { h.net = "refused"; });
    expect(await r.links.sessions(await r.store.get(id))).toMatchObject({ type: "unreachable" });
    up(r, "stuck");
    await r.links.sessions(await r.store.get(id));
    expect(starts(r)).toBe(3);
    expect(r.links.status(await r.store.get(id)).autoStart).toMatchObject({ ok: false });
    // Started there by hand: "tried and could not" is over.
    edit(r, "stuck", h => { h.ccdeck.deck = true; });
    expect(await r.links.sessions(await r.store.get(id))).toMatchObject({ type: "ok" });
    expect(starts(r)).toBe(3);
    expect(r.links.status(await r.store.get(id)).autoStart).toBeNull();
  });

  // A kept connection closes on its own when the page stops asking (idle), and
  // the device may restart before the next one opens: that read cannot tell a
  // restart from a stop nobody watched, so it starts it once. A stop the deck
  // did see stays stopped across idle connections, and a lost connection
  // forgets "ccdeck stopped" so the page asks again.
  it.skipIf(WIN)("over a kept connection: starts it after an idle connection, not after a stop it saw, and asks again when the connection is lost", async () => {
    // Idle long enough that one command on a slow, busy runner never outlasts
    // it: the idle timer starts again after each command, not during one.
    const r = make({ shared: true, idleMs: 4_000 });
    const id = await saved(r, "nodeck");
    const status = () => r.links.status({ id, name: "nodeck", alias: "nodeck" });
    const idled = async () => expect(await waitFor(() => status().state === "offline", 15_000)).toBe(true);
    expect(await r.links.start(await r.store.get(id))).toMatchObject({ type: "ok" });
    expect(starts(r)).toBe(1);
    expect(status().state).toBe("connected");

    // Restarted while the connection was idle: started on the next one.
    await idled();
    reboot(r, "nodeck");
    expect(await r.links.sessions(await r.store.get(id))).toMatchObject({ type: "ok" });
    expect(starts(r)).toBe(2);
    expect(status()).toMatchObject({ last: "ok", autoStart: { ok: true } });

    // And again after the next idle one: a start that worked is not a
    // pending try.
    await idled();
    reboot(r, "nodeck");
    expect(await r.links.sessions(await r.store.get(id))).toMatchObject({ type: "ok" });
    expect(starts(r)).toBe(3);

    // Stopped there on a live connection: left stopped, and the old words go.
    reboot(r, "nodeck");
    expect(await r.links.sessions(await r.store.get(id))).toEqual({ type: "no_remote_ccdeck", detail: "not_running", version: "4.5.0" });
    expect(starts(r)).toBe(3);
    expect(status().autoStart).toBeNull();
    // Still stopped once that connection idles and a new one opens.
    await idled();
    expect(await r.links.sessions(await r.store.get(id))).toMatchObject({ type: "no_remote_ccdeck", detail: "not_running" });
    expect(starts(r)).toBe(3);
    expect(status()).toMatchObject({ state: "connected", last: "no_remote_ccdeck", detail: "not_running" });

    // The connection is cut: "ccdeck stopped" is forgotten, so the device
    // reads as offline and the page asks it again.
    edit(r, "nodeck", h => { h.net = "lost"; });
    expect(await waitFor(() => status().state === "offline", 8_000)).toBe(true);
    expect(status().last).toBeNull();
    expect(status()).not.toHaveProperty("detail");
    // Back, with ccdeck still stopped: the next read starts it.
    up(r, "nodeck");
    expect(await r.links.sessions(await r.store.get(id))).toMatchObject({ type: "ok" });
    expect(starts(r)).toBe(4);
    expect(status().autoStart).toMatchObject({ ok: true });
    for (const cmd of remoteCommands(r.calls())) expect(cmd).not.toMatch(/npm install|sudo/);
  }, 60_000);

  it("never starts a device that was not started from here, a paused one, a missing one or a draft", async () => {
    const r = make({ shared: false });
    // Not started from here.
    const plain = await saved(r, "nodeck");
    expect(await r.links.sessions(await r.store.get(plain))).toMatchObject({ type: "no_remote_ccdeck", detail: "not_running" });
    expect(r.links.status(await r.store.get(plain)).autoStart).toBeNull();
    // Started from here, but a person disconnected it: its Connect is a read, not a start.
    const stuckOff = await saved(r, "mac.home", true);
    edit(r, "mac.home", h => { h.ccdeck.deck = false; });
    await r.links.disconnect(await r.store.get(stuckOff));
    expect((await r.store.get(stuckOff)).paused).toBe(true);
    expect(await r.links.sessions(await r.store.get(stuckOff))).toMatchObject({ type: "no_remote_ccdeck", detail: "not_running" });
    // ccdeck is not installed there at all.
    const bare = await saved(r, "nocc", true);
    expect(await r.links.sessions(await r.store.get(bare))).toEqual({ type: "no_remote_ccdeck", detail: "not_installed" });
    // Too old, or a draft with nothing saved.
    const old = await saved(r, "oldie", true);
    expect(await r.links.sessions(await r.store.get(old))).toMatchObject({ type: "version_too_old" });
    await r.trustHost("posixbox");
    edit(r, "posixbox", h => { h.ccdeck.deck = false; });
    expect(await r.links.sessions({ name: "Draft", alias: "posixbox", startedHere: true })).toMatchObject({ type: "no_remote_ccdeck", detail: "not_running" });
    expect(starts(r)).toBe(0);
    expect(installs(r)).toBe(0);
  });
});
