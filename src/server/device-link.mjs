// The deck's connections to its devices: one SSH connection kept open per
// device and reused, the test a device has to pass, its sessions, and the
// host-key confirmation.
//
// ONE CONNECTION, MANY QUESTIONS. On macOS and Linux each device gets an ssh
// master (`-M -N`) on a control socket in a private folder, and every command
// after it rides that connection: one handshake, then each question costs a
// channel. The master is a child of this deck, not a ControlPersist daemon —
// so it dies with the deck, a Disconnect is a kill, and "connected" is simply
// "its socket is there and it has not exited". It is dropped after LINK_IDLE_MS
// unused. Windows' OpenSSH has no connection sharing, so there every command
// connects on its own and the device's state is its last answer.
//
// THE CONTROL FOLDER IS THIS USER'S ALONE: the runtime folder, else one under
// the temporary folder, made 0700 and refused unless it is a real directory
// owned by this uid with no bits for anyone else. A folder somebody else made
// first is not used — the deck goes without connection sharing rather than put
// a socket that carries an authenticated session where another account can
// reach it. Socket names carry this deck's own prefix, so a second deck with
// another data folder never sweeps or reuses this one's.
//
// A HOST KEY IS NEVER TRUSTED ON THE QUIET. Every connection runs with strict
// checking. An unknown key ends the test with the key's fingerprint, read by
// letting ssh connect once into a throwaway known_hosts file with every way
// of authenticating switched off — through the user's own configuration, so a
// jump host or a HostKeyAlias is honoured exactly as it will be later. Only
// when the page sends back the single-use `confirm` it was handed is that very
// key (not a fresh scan) appended to the known_hosts file ssh itself writes
// to. A changed key is a hard stop: nothing here removes or replaces a key.
//
// Connection probes use fixed remote commands. The password setup is a
// separate opt-in which writes one public key to the remote account.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { appendFile, chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { deckDataDir } from "./deck-home.mjs";
import { destinationKey } from "./device-input.mjs";
import {
  HOST_NAME_COMMAND, LAUNCH_ORDER, REMOTE_IMAGE_MIN_VERSION, REMOTE_MIN_VERSION, installCommand, installFailure, parseHostName, parseRemoteVersion, HISTORY_CURSOR, readHistoryAnswer, readImageAnswer, readRenameAnswer, readSessionsAnswer, readWorkspaceAnswer, remoteCommand,
  remoteMissing, remoteSessions, tooOld, tooOldForImage,
} from "./device-remote.mjs";
import {
  CONNECT_TIMEOUT_S, classifySsh, parseHostKeys, parseSshConfig, runSsh, spawnSsh, sshArgs, sshConfigArgs, sshDetail, terminalCommand,
} from "./device-ssh.mjs";
import { createDeviceIdentities } from "./device-identity.mjs";
import { INSTALL_DEVICE_KEY, passwordLoginReady, REMOVE_DEVICE_KEY, runDevicePassword, validDevicePassword } from "./device-password.mjs";
import { deviceStore } from "./device-store.mjs";
import { cleanDeckName, deckNameKey } from "./session-deck-names.mjs";
import { killTree } from "./exec.mjs";

/** How long a pasted picture may take over the link: 27 MB of base64 on a slow
 *  connection, where the other commands get EXEC_MS. */
export const IMAGE_MS = 120_000;
/** How long a connection nobody uses stays open. */
export const LINK_IDLE_MS = 10 * 60_000;
/** The same, for a device that was only tested and never saved. */
export const DRAFT_IDLE_MS = 60_000;
/** How long a connection may take to come up: ssh's own connect timeout, and
 *  room for a jump host and the handshake. */
const APPROVAL_MS = 2 * 60_000;
const TAILSCALE_APPROVAL = /(?:^|\n)[ \t]*(https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9_-]{6,128})[ \t]*\r?\n/;
export const CONNECT_MS = (CONNECT_TIMEOUT_S + 7) * 1000;
/** How long one remote command may run: node starting on a small machine, and
 *  nvm loading before it. */
export const EXEC_MS = 20_000;
/** What the Workspace asks of a device's deck: open a session, launch one,
 *  or continue (adopt) one that has ended there. */
const WORKSPACE_ACTIONS = new Set(["open", "launch", "adopt"]);
/** How long a fingerprint the page was shown can still be confirmed. */
export const TRUST_TTL_MS = 5 * 60_000;
/** The most confirmations waiting at once; the oldest goes first. */
export const MAX_PENDING_TRUST = 16;
/** The most ssh processes running at once, across every device. */
export const MAX_SSH = 6;
/** The most bytes a sessions answer may be. */
export const SESSIONS_MAX_BYTES = 2 << 20;
/** How long installing ccdeck on a device may take: npm fetching it and what
 *  it needs, over whatever link that machine has. */
export const INSTALL_MS = 6 * 60_000;
/** How long starting ccdeck there may take: a first start sets itself up. */
export const START_MS = 90_000;
/** The waits between reads after a start, while the deck that just came up
 *  is not yet one its own `ccdeck sessions` can find. */
export const START_SETTLE_MS = Object.freeze([1_000, 2_000, 4_000]);

// The shorter of the two socket-path limits (macOS: 104 bytes with the NUL),
// and what ssh adds while it binds: `<path>.<16 random characters>`.
const SUN_PATH_MAX = 103;
const SSH_BIND_SUFFIX = 17;
const SOCKET = /^[0-9a-f]{16}$/;

const hex = (text) => createHash("sha256").update(text).digest("hex");

/** Whether a path names something, without following or throwing. */
const exists = (path) => lstat(path).then(() => true, () => false);

/**
 * The folder this deck keeps its control sockets in, or null when there is no
 * folder it can trust (and so no connection sharing). Never on Windows.
 */
export async function privateControlDir({
  platform = process.platform, env = process.env, tmp = tmpdir(), uid = process.getuid?.(),
} = {}) {
  if (platform === "win32" || !Number.isInteger(uid)) return null;
  const candidates = [];
  if (env.XDG_RUNTIME_DIR && isAbsolute(env.XDG_RUNTIME_DIR)) candidates.push(join(env.XDG_RUNTIME_DIR, "ccdeck-ssh"));
  candidates.push(join(tmp, `ccdeck-ssh-${uid}`));
  for (const dir of candidates) {
    // ssh splits option values on whitespace; and the socket path has to fit.
    if (/\s/.test(dir) || dir.length + 1 + 16 + SSH_BIND_SUFFIX > SUN_PATH_MAX) continue;
    try { await mkdir(dir, { mode: 0o700 }); }
    catch (err) { if (err?.code !== "EEXIST") continue; }
    const st = await lstat(dir).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isDirectory() || st.uid !== uid || (st.mode & 0o077) !== 0) continue;
    return dir;
  }
  return null;
}

/**
 * Append host keys to a known_hosts file the way ssh does when somebody
 * answers its "yes": the folder made 0700 when missing, the file 0600 when
 * new, a line already there not written twice.
 */
export async function appendKnownHosts(file, lines) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  let existing = "";
  try { existing = await readFile(file, "utf8"); }
  catch (err) { if (err?.code !== "ENOENT") throw err; }
  const have = new Set(existing.split(/\r?\n/).map(l => l.trim()));
  const fresh = lines.filter(line => !have.has(line));
  if (!fresh.length) return 0;
  const lead = existing !== "" && !existing.endsWith("\n") ? "\n" : "";
  await appendFile(file, `${lead}${fresh.join("\n")}\n`, { mode: 0o600 });
  return fresh.length;
}

/**
 * Replace line `line` (1-based) of a known_hosts file with `newLine`, only if
 * that line still reads exactly `old` (without its line ending). Every other
 * byte stays, the line's own ending too; the file is rewritten through a temp
 * file beside it with the same permission bits, then renamed over it.
 * Returns null when done, else a typed failure, and writes nothing.
 */
export async function replaceKnownHostsLine(file, line, old, newLine) {
  const unavailable = { type: "failed", detail: "known_hosts_unavailable" };
  let st;
  try { st = await lstat(file); } catch { return unavailable; }
  if (!st.isFile() || st.isSymbolicLink()) return unavailable;
  let text;
  try { text = await readFile(file, "utf8"); } catch { return unavailable; }
  const parts = text.split("\n");
  const segment = parts[line - 1];
  if (!Number.isInteger(line) || line < 1 || segment === undefined || segment.replace(/\r$/, "") !== old) {
    return { type: "failed", detail: "known_hosts_changed" };
  }
  parts[line - 1] = newLine + (segment.endsWith("\r") ? "\r" : "");
  const temp = join(dirname(file), `.${randomBytes(6).toString("hex")}.ccdeck-known_hosts`);
  try {
    await writeFile(temp, parts.join("\n"), { flag: "wx", mode: st.mode & 0o777 });
    await chmod(temp, st.mode & 0o777);
    await rename(temp, file);
  } catch {
    await unlink(temp).catch(() => {});
    return unavailable;
  }
  return null;
}

/** Whether a known_hosts line is a plain entry for exactly this one host: not a
 *  marker line, not a pattern or a list, and either the host itself or its
 *  salted hash. */
export function entryIsOnlyFor(lineText, hostEntry) {
  const hosts = String(lineText).trim().split(/\s+/)[0] ?? "";
  if (!hosts || !hostEntry || hosts.startsWith("@")) return false;
  if (hosts === hostEntry) return !/[,*?!]/.test(hosts);
  const hashed = /^\|1\|([A-Za-z0-9+/]+={0,2})\|([A-Za-z0-9+/]+={0,2})$/.exec(hosts);
  if (!hashed) return false;
  const digest = createHmac("sha1", Buffer.from(hashed[1], "base64")).update(hostEntry).digest("base64");
  return digest === hashed[2];
}

export function createDeviceLinks({
  store = deviceStore,
  bin = "ssh",
  prefix = [],
  extra = [],
  env = process.env,
  spawnImpl,
  controlDir = () => privateControlDir(),
  namespace = () => hex(deckDataDir()).slice(0, 6),
  home = homedir,
  now = Date.now,
  idleMs = LINK_IDLE_MS,
  connectMs = CONNECT_MS,
  execMs = EXEC_MS,
  identities = createDeviceIdentities(),
  passwordAttempt = runDevicePassword,
  /** The computer ccdeck runs on; a test names another to try its answers. */
  platform = process.platform,
  /** Whether ssh here can hand ccdeck a password prompt (Windows: OpenSSH 8.4+). */
  passwordReady = () => passwordLoginReady({ platform, bin, prefix, env, ...(spawnImpl ? { spawnImpl } : {}) }),
  installMs = INSTALL_MS,
  startMs = START_MS,
  settleMs = START_SETTLE_MS,
  wait = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  const sshOpts = { bin, prefix, env, ...(spawnImpl ? { spawnImpl } : {}) };
  // A yes is kept for the deck run (one `ssh -V`). A no is asked again the
  // next time, so "update OpenSSH, then try again" works without a restart.
  let readyAnswer = null;
  const ready = () => (readyAnswer ??= Promise.resolve().then(passwordReady).then(Boolean, () => false)
    .then((yes) => { if (!yes) readyAnswer = null; return yes; }));
  const links = new Map();
  const trusts = new Map();
  const inflight = new Map();
  const enrollments = new Map();
  let ns = null;
  let dirReady = null;

  // ── ssh, bounded ──────────────────────────────────────────────────────────
  let running = 0;
  const queue = [];
  async function ssh(args, opts) {
    while (running >= MAX_SSH) await new Promise(r => queue.push(r));
    running++;
    try { return await runSsh(args, { ...sshOpts, ...opts }); }
    finally { running--; queue.shift()?.(); }
  }

  /** The control folder, resolved once; its leftovers swept the first time. */
  function control() {
    dirReady ??= (async () => {
      ns = namespace();
      const dir = await controlDir();
      if (dir) await sweep(dir);
      return dir;
    })().catch(() => null);
    return dirReady;
  }

  /** Sockets of this deck's that an earlier run left: a master orphaned by a
   *  deck that was killed is told to exit, and the name is removed. */
  async function sweep(dir) {
    const names = await readdir(dir).catch(() => []);
    for (const name of names) {
      if (!SOCKET.test(name) || !name.startsWith(ns)) continue;
      const path = join(dir, name);
      await ssh(["-S", path, "-O", "exit", "--", "ccdeck-sweep"], { timeoutMs: 3_000, maxOut: 1024 });
      await unlink(path).catch(() => {});
    }
  }

  // ── one link per destination ──────────────────────────────────────────────
  function linkOf(device) {
    const key = hex(destinationKey(device)).slice(0, 10);
    let link = links.get(key);
    if (!link) {
      link = { key, state: "offline", master: null, path: null, opening: null, approval: null, approvalTimer: null, idle: null, idleMs, last: null, checkedAt: null, version: null, launcher: null, paused: device.paused === true, busy: null, autoTried: false, seenRunning: false, stopSeen: false, autoStart: null };
      links.set(key, link);
    }
    return link;
  }

  /** The connection was lost: the next time the device is there, this deck may
   *  start ccdeck on it once more (startAgain), and what the last try said, or
   *  saw running or stopped, is no longer about the device. */
  function connectionLost(link) {
    link.autoTried = false;
    link.seenRunning = false;
    link.stopSeen = false;
    link.autoStart = null;
  }

  function touch(link) {
    clearTimeout(link.idle);
    link.idle = setTimeout(() => drop(link), link.idleMs);
    link.idle.unref?.();
  }

  function drop(link) {
    clearTimeout(link.idle);
    link.idle = null;
    clearTimeout(link.approvalTimer);
    link.approvalTimer = null;
    link.approval = null;
    const master = link.master;
    link.master = null;
    link.version = null;
    link.launcher = null;
    if (master) killTree(master, "SIGTERM");
    if (link.state !== "offline") link.state = "offline";
    // What this connection saw running is its own: the device may restart
    // before the next one opens. A stop it saw is kept (stopSeen), and so is
    // a failed try (autoTried).
    link.seenRunning = false;
  }

  /** `{ type: "ok", shared }` once there is a way to reach the device, or the
   *  typed failure of the master that could not come up. */
  async function connect(device) {
    const link = linkOf(device);
    const dir = await control();
    const path = dir ? join(dir, `${ns}${link.key}`) : null;
    if (!path || path.length + SSH_BIND_SUFFIX > SUN_PATH_MAX) return { type: "ok", shared: false };
    if (link.master && (link.state === "connected" || link.approval) && await exists(path)) {
      clearTimeout(link.approvalTimer);
      link.approvalTimer = null;
      link.approval = null;
      link.state = "connected";
      touch(link);
      return { type: "ok", shared: true };
    }
    if (link.master && link.approval) return { type: "tailscale_approval", url: link.approval };
    link.opening ??= openMaster(device, link, path).finally(() => { link.opening = null; });
    return link.opening;
  }

  async function identityOptions(device) {
    const key = await identities.lookup(device);
    return key ? [...extra, "-i", key] : extra;
  }

  async function openMaster(device, link, path) {
    if (link.master) drop(link);
    // A socket a killed master left behind would read as ready; the folder is
    // this user's alone, so whatever is at this name is ours to remove.
    await unlink(path).catch(() => {});
    link.state = "connecting";
    let child;
    try {
      child = spawnSsh(sshArgs(device, { mode: "master", control: path, extra: await identityOptions(device) }), { ...sshOpts, stdio: ["ignore", "ignore", "pipe"] });
    } catch (err) {
      link.state = "offline";
      return err?.code === "ENOENT" ? { type: "ssh_missing" } : { type: "failed", detail: sshDetail(err?.message) };
    }
    link.master = child;
    link.path = path;
    let stderr = "";
    return new Promise(resolve => {
      let settled = false, looking = false;
      const settle = (result) => {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        clearTimeout(deadline);
        resolve(result);
      };
      child.stderr?.on("data", chunk => {
        if (stderr.length >= 16_384) return;
        stderr += chunk;
        if (settled || link.master !== child) return;
        const url = TAILSCALE_APPROVAL.exec(stderr)?.[1];
        if (!url) return;
        link.approval = url;
        link.approvalTimer = setTimeout(() => { if (link.master === child) drop(link); }, APPROVAL_MS);
        link.approvalTimer.unref?.();
        settle({ type: "tailscale_approval", url });
      });
      const poll = setInterval(async () => {
        if (looking || settled) return;
        looking = true;
        const up = await exists(path);
        looking = false;
        if (!up || settled || link.master !== child) return;
        link.state = "connected";
        touch(link);
        settle({ type: "ok", shared: true });
      }, 50);
      poll.unref?.();
      const deadline = setTimeout(() => {
        if (link.master === child) drop(link);
        settle({ type: "unreachable", detail: "timeout" });
      }, connectMs);
      deadline.unref?.();
      child.on("error", err => {
        if (link.master === child) drop(link);
        settle(err?.code === "ENOENT" ? { type: "ssh_missing" } : { type: "failed", detail: sshDetail(err?.message) });
      });
      child.on("close", code => {
        if (link.master === child) {
          link.master = null;
          link.version = null;
          link.launcher = null;
          link.state = "offline";
          connectionLost(link);
          // "ccdeck stopped" was what this connection saw: the device may be
          // back with it stopped, or started, or not back yet. The page asks
          // again, and a device that comes back may be started (startAgain).
          if (link.last === "no_remote_ccdeck" && link.lastDetail === "not_running") {
            link.last = null;
            link.lastDetail = null;
          }
          clearTimeout(link.idle);
          clearTimeout(link.approvalTimer);
          link.approvalTimer = null;
          link.approval = null;
        }
        settle(classifySsh({ code: code ?? 255, stderr }) ?? { type: "unreachable", detail: "closed" });
      });
    });
  }

  /** Run one remote command, through the device's master when it has one. */
  async function exec(device, command, { maxOut = 4096, input, timeoutMs = execMs } = {}) {
    const link = linkOf(device);
    const shared = link.master && link.state === "connected" ? link.path : null;
    const result = await ssh(sshArgs(device, { mode: "exec", control: shared, command, extra: await identityOptions(device) }), { timeoutMs, maxOut, input });
    if (shared && link.master) touch(link);
    return result;
  }

  // ── host keys ─────────────────────────────────────────────────────────────

  function sweepTrusts() {
    const t = now();
    for (const [confirm, entry] of trusts) if (entry.expires <= t) trusts.delete(confirm);
  }

  /** The key the device presents, read without authenticating, and a
   *  single-use confirmation for it — or the failure that stopped the read. */
  async function learn(device) {
    const unknown = { type: "host_key_unknown", keys: [], confirm: null };
    const { keys, result } = await presentedKeys(device);
    if (!keys.length) {
      if (!result) return unknown;
      // Refused authentication is how a learning run is meant to end.
      const failure = classifySsh(result);
      return failure && failure.type !== "auth_failed" ? failure : unknown;
    }
    const confirm = pendTrust({ device: { ...device }, keys });
    return { type: "host_key_unknown", keys: keys.map(({ keyType, fingerprint }) => ({ keyType, fingerprint })), confirm };
  }

  /** The keys the device presents, read without authenticating into a scratch
   *  known_hosts: `{ keys, result }`, `result` being ssh's run (null when ssh
   *  could not be asked). */
  async function presentedKeys(device) {
    let dir = null;
    try {
      dir = await mkdtemp(join(tmpdir(), "ccdeck-hostkey-"));
      const file = join(dir, "known_hosts");
      let args;
      try { args = sshArgs(device, { mode: "learn", knownHosts: file, extra }); }
      catch { return { keys: [], result: null }; }
      const result = await ssh(args, { timeoutMs: connectMs, maxOut: 4096 });
      return { keys: parseHostKeys(await readFile(file, "utf8").catch(() => "")), result };
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Keep what a press on Trust will do; the single-use confirmation for it. */
  function pendTrust(entry) {
    sweepTrusts();
    while (trusts.size >= MAX_PENDING_TRUST) trusts.delete(trusts.keys().next().value);
    const confirm = randomBytes(24).toString("base64url");
    trusts.set(confirm, { ...entry, expires: now() + TRUST_TTL_MS });
    return confirm;
  }

  /** A changed host key, with a confirmation to replace the old entry only
   *  when it is the key the page shows, in the one file this deck writes keys
   *  to, on one plain line for exactly this host. Otherwise `confirm` is null
   *  and the person removes the old entry themselves. */
  async function learnChanged(device, failure) {
    const plain = { ...failure, keys: [], confirm: null };
    try {
      const { fingerprint, knownHosts, hostEntry } = failure;
      if (!fingerprint || !knownHosts || !hostEntry) return plain;
      const { keys } = await presentedKeys(device);
      const key = keys.find(k => k.fingerprint === fingerprint);
      if (!key) return plain;
      const ours = await knownHostsFile(device);
      if (!ours) return plain;
      for (const path of [ours, knownHosts.file]) {
        const st = await lstat(path);
        if (!st.isFile() || st.isSymbolicLink()) return plain;
      }
      if ((await realpath(ours)) !== (await realpath(knownHosts.file))) return plain;
      const text = (await readFile(ours, "utf8")).split("\n")[knownHosts.line - 1];
      if (text === undefined) return plain;
      const old = text.replace(/\r$/, "");
      if (!entryIsOnlyFor(old, hostEntry)) return plain;
      const confirm = pendTrust({ device: { ...device }, keys: [key], replace: { file: ours, line: knownHosts.line, old } });
      return { ...failure, keys: [{ keyType: key.keyType, fingerprint: key.fingerprint }], confirm };
    } catch {
      return plain;
    }
  }

  /** A failure, with the fingerprint attached when it is an unknown host key,
   *  and what Trust would replace when it is a changed one. */
  const withHostKey = (failure, device) => (failure.type === "host_key_unknown" ? learn(device)
    : failure.type === "host_key_changed" ? learnChanged(device, failure) : failure);

  /** The known_hosts file ssh adds keys to for this device, from `ssh -G`. */
  async function knownHostsFile(device) {
    const r = await ssh(sshConfigArgs(device, { extra }), { timeoutMs: 5_000, maxOut: 64 << 10 });
    if (r.code !== 0) return null;
    let file = parseSshConfig(r.stdout).knownHosts;
    if (!file || file === "none") return null;
    if (file === "~" || file.startsWith("~/") || file.startsWith("~\\")) file = join(home(), file.slice(2));
    return isAbsolute(file) && !/[\r\n]/.test(file) ? file : null;
  }

  // ── what a device answers ─────────────────────────────────────────────────

  /** Which ccdeck the device has and how it is started there. */
  async function remoteVersion(device, link) {
    if (link.master && link.version && link.launcher) {
      // Learned while the device was a draft, before it had a record to keep it on.
      if (device.id && device.launcher !== link.launcher) await store.setLauncher(device.id, link.launcher).catch(() => {});
      return { type: "ok", version: link.version, launcher: link.launcher };
    }
    const order = device.launcher ? [device.launcher, ...LAUNCH_ORDER.filter(l => l !== device.launcher)] : LAUNCH_ORDER;
    for (const launcher of order) {
      const r = await exec(device, remoteCommand(launcher, "version"));
      const failure = classifySsh(r);
      if (failure) return withHostKey(failure, device);
      if (remoteMissing(r)) continue;
      const version = parseRemoteVersion(r.stdout);
      if (!version) return { type: "no_remote_ccdeck", detail: "unrecognised" };
      if (tooOld(version)) return { type: "version_too_old", version, minimum: REMOTE_MIN_VERSION };
      if (link.master) { link.version = version; link.launcher = launcher; }
      if (device.id && device.launcher !== launcher) await store.setLauncher(device.id, launcher).catch(() => {});
      return { type: "ok", version, launcher };
    }
    return { type: "no_remote_ccdeck", detail: "not_installed" };
  }

  /** Connect, check the version, read the sessions: the typed failure of the
   *  first step that fails, or `{ type: "ok", version, deckVersion, remoteNow,
   *  sessions }` with the rows already read as another machine's. */
  async function readDevice(device) {
    const link = linkOf(device);
    // A device only being tested keeps its connection a minute, not ten: it is
    // either saved now, and asked again under its id, or not at all.
    link.idleMs = device.id ? idleMs : Math.min(idleMs, DRAFT_IDLE_MS);
    if (link.state !== "connected") link.state = "connecting";
    let hostName = null;
    const result = await (async () => {
      const conn = await connect(device);
      if (conn.type !== "ok") return withHostKey(conn, device);
      hostName = await readHostName(device, link);
      const v = await remoteVersion(device, link);
      if (v.type !== "ok") return v;
      const r = await exec(device, remoteCommand(v.launcher, "sessions"), { maxOut: SESSIONS_MAX_BYTES });
      const failure = classifySsh(r);
      if (failure) return withHostKey(failure, device);
      const answer = readSessionsAnswer(r);
      if (!answer.ok) {
        return answer.reason === "no_deck"
          ? { type: "no_remote_ccdeck", detail: "not_running", version: v.version }
          : { type: "failed", detail: r.overflow ? "sessions_too_large" : "sessions_unreadable" };
      }
      return {
        type: "ok", version: v.version, deckVersion: answer.deckVersion, remoteNow: answer.remoteNow,
        sessions: remoteSessions(answer.rows, device),
      };
    })();
    link.last = result.type;
    if (result.type === "ok") {
      link.seenRunning = true;
      link.stopSeen = false;
      // Running there now: a try is no longer pending, and "tried and could
      // not" is over.
      link.autoTried = false;
      if (link.autoStart && !link.autoStart.ok) link.autoStart = null;
    } else if (result.type === "no_remote_ccdeck" && result.detail === "not_running" && link.seenRunning) {
      // Stopped there while this deck watched it run: a person, an update or
      // a crash. It stays "ccdeck stopped" with its Start, also once the
      // connection idles and opens again, and "started it again" is over.
      link.seenRunning = false;
      link.stopSeen = true;
      if (link.autoStart?.ok) link.autoStart = null;
    }
    // Which of the two ways ccdeck is missing there, so the page can say
    // "install it" or "start it". Fixed words only (readDevice).
    link.lastDetail = result.type === "no_remote_ccdeck" && (result.detail === "not_installed" || result.detail === "not_running") ? result.detail : null;
    link.checkedAt = now();
    if (result.type === "unreachable") connectionLost(link);
    if (!link.master) link.state = result.type === "ok" ? "connected" : "offline";
    // Only a read that reached the device carries its name (a failure before
    // that, or one that says nothing about the device, has none to give).
    const reached = result.type === "ok" || result.type === "no_remote_ccdeck" || result.type === "version_too_old";
    return hostName && reached ? { ...result, hostName } : result;
  }

  /** The device's host name, asked on the connection the test already has: a
   *  device only being tested is named after it when its person left the name
   *  blank. A saved device already has its name, so is not asked. */
  async function readHostName(device, link) {
    if (device.id || !link.master || link.state !== "connected") return null;
    try {
      const r = await exec(device, HOST_NAME_COMMAND, { maxOut: 512 });
      return classifySsh(r) ? null : parseHostName(r);
    } catch {
      return null;
    }
  }

  /** One read per device at a time: a second caller shares the first's. Keyed
   *  by the record too, since the rows of a read carry the id they were read
   *  under, and a draft tested beside its saved twin has none. */
  function once(device, job) {
    const key = `${linkOf(device).key}:${device.id ?? ""}`;
    let p = inflight.get(key);
    if (!p) {
      p = job().finally(() => inflight.delete(key));
      inflight.set(key, p);
    }
    return p;
  }

  /** The test a device passes before it is saved, and again on demand. */
  async function check(device) {
    const r = await once(device, () => readDevice(device));
    // A draft that failed is not going to be saved as it is: nothing is kept open for it.
    if (r.type !== "ok" && r.type !== "tailscale_approval" && !device.id) drop(linkOf(device));
    // On Windows, ccdeck can take the password prompt from ssh only when ssh is
    // OpenSSH 8.4 or later: older ones cannot be forced to use the helper, and
    // do not mark the prompt in a way that keeps it from being read as an
    // option. With an older ssh the page is not told to ask for a password it
    // could not use. It is told a key is what is needed (keyNeeded, still
    // auth_failed), and the page says how to make one by hand.
    if (r.type === "auth_failed" && r.passwordAvailable && platform === "win32" && !(await ready())) return { type: "auth_failed", keyNeeded: true };
    if (r.type !== "ok") return r;
    return {
      type: "ok", version: r.version, deckVersion: r.deckVersion, sessions: r.sessions.length,
      ...(r.hostName ? { hostName: r.hostName } : {}),
    };
  }

  async function enroll(device, password) {
    if (!validDevicePassword(password)) return { type: "password_invalid" };
    if (platform === "win32" && !(await ready())) return { type: "password_unsupported" };
    const target = destinationKey(device);
    if (enrollments.has(target) || enrollments.size >= MAX_SSH) return { type: "password_busy" };
    enrollments.set(target, true);
    try {
      const first = await check(device);
      if (first.type !== "auth_failed" || !first.passwordAvailable) return first;
      const identity = await identities.prepare(device);
      if (!identity) return { type: "password_unavailable" };
      const exchange = await passwordAttempt(device, password, {
        ...sshOpts, command: INSTALL_DEVICE_KEY, input: identity.line + "\n",
      });
      if (exchange.type !== "attempted") return exchange;
      const result = exchange.result;
      const classified = classifySsh(result);
      if (classified) {
        if (classified.type === "auth_failed") {
          return { type: exchange.extraPrompt ? "password_more_needed" : "password_rejected" };
        }
        if (classified.type === "failed") return { type: "password_unavailable" };
        return withHostKey(classified, device);
      }
      if (result.code !== 0) {
        return {
          type: "key_install_failed",
          reason: result.code === 65 ? "not_plain_file" : "write_failed",
          publicKey: identity.line,
        };
      }
      // Prove a fresh key-only login without reusing a control socket or agent.
      const probe = await ssh(sshArgs(device, {
        command: "exit",
        extra: [...extra, "-i", identity.key, "-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none", "-o", "PreferredAuthentications=publickey"],
      }), { timeoutMs: connectMs });
      const failure = classifySsh(probe);
      if (failure && failure.type !== "auth_failed") return withHostKey(failure, device);
      if (probe.code !== 0) {
        // The server reads keys from elsewhere: take our line out again.
        let removed = false;
        try {
          const undo = await passwordAttempt(device, password, {
            ...sshOpts, command: REMOVE_DEVICE_KEY, input: identity.line + "\n",
          });
          removed = undo.type === "attempted" && !classifySsh(undo.result) && undo.result.code === 0;
        } catch {
          removed = false;
        }
        return { type: "key_verify_failed", publicKey: identity.line, removed };
      }
      return check(device);
    } catch {
      return { type: "password_unavailable" };
    } finally {
      enrollments.delete(target);
    }
  }

  // ── taking ccdeck's key out again ─────────────────────────────────────────
  const KEY_LINE = /^ssh-ed25519 [A-Za-z0-9+/]+={0,2} ccdeck-device$/;
  async function removeKeyOnDevice(device) {
    const key = await identities.lookup(device);
    if (!key) return { type: "none" };
    let line;
    try { line = (await readFile(key + ".pub", "utf8")).trim(); } catch { return { type: "failed", detail: "key_unreadable" }; }
    if (!KEY_LINE.test(line)) return { type: "failed", detail: "key_unreadable" };
    // Key only, never a prompt: ccdeck's own key for this device, no agent.
    const result = await ssh(sshArgs(device, {
      command: REMOVE_DEVICE_KEY,
      extra: [...extra, "-i", key, "-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none", "-o", "PreferredAuthentications=publickey"],
    }), { timeoutMs: connectMs, maxOut: 4096, input: line + "\n" });
    const failure = classifySsh(result);
    if (!failure && result.code === 0) return { type: "removed" };
    const kind = failure?.type === "unreachable" ? "unreachable" : "failed";
    return { type: kind, publicKey: line };
  }

  // ── setting ccdeck up there ───────────────────────────────────────────────
  //
  // INSTALLING IS A PERSON'S PRESS, NOTHING ELSE; STARTING IS A PRESS OR ONE
  // TRY. Installing changes the device, so the deck never does it on its own:
  // only when somebody pressed Install. Starting is what somebody pressed
  // Start for, or one try on the deck's own when a device this deck started
  // comes back with ccdeck stopped (startAgain, below). Both are the commands
  // a person would type after `ssh` (device-remote.mjs), fixed words, never sudo.

  /** One install or start per device at a time: a second press shares the
   *  first's, and the page can say what is under way (status().busy). */
  const acting = new Map();
  function act(device, busy, job) {
    const link = linkOf(device);
    let p = acting.get(link.key);
    if (!p) {
      link.busy = busy;
      p = job().finally(() => { acting.delete(link.key); link.busy = null; });
      acting.set(link.key, p);
    }
    return p;
  }

  /** Read the device after a start, again a few times while the deck there is
   *  still coming up for its own CLI to find. */
  async function readAfterStart(device) {
    let r = await once(device, () => readDevice(device));
    for (const ms of settleMs) {
      if (r.type !== "no_remote_ccdeck" || r.detail !== "not_running") break;
      await wait(ms);
      r = await once(device, () => readDevice(device));
    }
    return r;
  }

  /** Start the deck there through `launcher`: null once it is up, or why not. */
  async function startThrough(device, launcher) {
    const r = await exec(device, remoteCommand(launcher, "start"), { timeoutMs: startMs, maxOut: 16 << 10 });
    if (r.timedOut) return { type: "start_failed", detail: "timeout" };
    const failure = classifySsh(r);
    if (failure) return withHostKey(failure, device);
    return r.code === 0 ? null : { type: "start_failed", detail: "exited" };
  }

  /** What a read after an install or a start says, as `sessions()` says it. */
  function asSessions(device, r) {
    if (r.type !== "ok") return r;
    return {
      type: "ok", device: { id: device.id ?? null, name: device.name },
      version: r.version, deckVersion: r.deckVersion, remoteNow: r.remoteNow, sessions: r.sessions,
    };
  }

  async function startDevice(device) {
    const link = linkOf(device);
    const conn = await connect(device);
    if (conn.type !== "ok") return withHostKey(conn, device);
    const v = await remoteVersion(device, link);
    if (v.type !== "ok") return v;
    const failed = await startThrough(device, v.launcher);
    return failed ?? asSessions(device, await readAfterStart(device));
  }

  /** A person's Start or Install that ended with ccdeck running there: kept in
   *  the device's record, which is what allows startAgain() later. Nothing
   *  else sets it. A draft has no record to keep it on. */
  async function startedHere(device, result) {
    if (result.type === "ok" && device.id) await store.setStartedHere(device.id).catch(() => {});
    return result;
  }

  /** STARTING IT AGAIN, ON ITS OWN, is for one case only: the device came
   *  back, ccdeck is installed there and not running, and THIS deck started it
   *  there before (a person's Start or Install). "Came back" is a new
   *  connection that finds ccdeck stopped: after the connection was lost, or
   *  after it idled while the device restarted. A stop this deck saw happen,
   *  ccdeck running on one read and stopped on the next (stopSeen), was a
   *  person, an update or a crash there, and is left "ccdeck stopped" with its
   *  Start until a person presses it, ccdeck is seen running again, or the
   *  connection is lost. One try until ccdeck is seen running: after a try
   *  that failed, the device stays "ccdeck stopped" until one of those three.
   *  Never for a device a person disconnected, never one that was not started
   *  from here, and never an install. It is the same start a press runs,
   *  shown as the same "starting". `null`: not tried. */
  function startAgain(device, link, read, { paused }) {
    if (read.type !== "no_remote_ccdeck" || read.detail !== "not_running") return null;
    if (!device.id || device.startedHere !== true || paused || link.autoTried || link.stopSeen || acting.has(link.key)) return null;
    link.autoTried = true;
    return act(device, "starting", async () => {
      const result = await startDevice(device);
      if (result.type === "unreachable") connectionLost(link);
      else link.autoStart = { at: now(), ok: result.type === "ok" };
      return result;
    });
  }

  async function installDevice(device) {
    const link = linkOf(device);
    const conn = await connect(device);
    if (conn.type !== "ok") return withHostKey(conn, device);
    const found = await remoteVersion(device, link);
    // Installed already (by hand, meanwhile): what is left is starting it.
    if (found.type === "ok") return startDevice(device);
    if (found.type !== "no_remote_ccdeck" || found.detail !== "not_installed") return found;
    let missing = null;
    // POSIX first, which finds npm where a non-interactive shell would not;
    // npm as it is where there is no `sh` (a Windows device).
    for (const launcher of ["posix", "plain"]) {
      const r = await exec(device, installCommand(launcher), { timeoutMs: installMs, maxOut: 64 << 10 });
      if (r.timedOut) return { type: "install_failed", detail: "timeout" };
      const failure = classifySsh(r);
      if (failure) return withHostKey(failure, device);
      if (r.code === 0) {
        link.version = null;
        link.launcher = null;
        return startDevice(device);
      }
      const why = installFailure(r);
      if (why !== "npm_missing") return { type: "install_failed", detail: why };
      missing = why;
    }
    return { type: "install_failed", detail: missing };
  }

  const workspaceStreams = new Map();
  function dropStreams(id) {
    const streams = workspaceStreams.get(id);
    workspaceStreams.delete(id);
    for (const child of streams ?? []) killTree(child, "SIGTERM");
  }
  function dropDevice(device) {
    dropStreams(device.id);
    drop(linkOf(device));
  }

  /** A person asked the device something: it is no longer one they
   *  disconnected, here and in its record (which a restart reads back). */
  function unpause(device) {
    const link = linkOf(device);
    const was = link.paused || device.paused === true;
    link.paused = false;
    return was && device.id ? store.setPaused(device.id, false).catch(() => {}) : undefined;
  }

  return {
    check,
    enroll,

    /** Take ccdeck's own key line out of the device's authorized_keys, with
     *  that key and no prompt. Answers `{ type: "none" | "removed" |
     *  "unreachable" | "failed", publicKey? }`, and never waits longer than
     *  the connect bound (plus a little for the queue). */
    async removeKey(device) {
      let timer;
      const late = new Promise(resolve => {
        timer = setTimeout(() => resolve({ type: "unreachable", detail: "timeout" }), connectMs + 2_000);
        timer.unref?.();
      });
      try {
        const settled = await Promise.race([removeKeyOnDevice(device).catch(() => ({ type: "failed" })), late]);
        if (settled.type === "unreachable" && !settled.publicKey) {
          const key = await identities.lookup(device);
          const line = key ? (await readFile(key + ".pub", "utf8").catch(() => "")).trim() : "";
          return KEY_LINE.test(line) ? { ...settled, publicKey: line } : settled;
        }
        return settled;
      } finally {
        clearTimeout(timer);
      }
    },

    /** The device's live sessions, each tied to it. Asking is a person's
     *  Connect or a page that reads on its own; either way the device is no
     *  longer one a person disconnected. */
    async sessions(device) {
      const link = linkOf(device);
      // A Connect on a device a person disconnected is a person's ask, not the
      // page's own refresh: what an automatic start said is no longer news,
      // and nothing is started on this read.
      const paused = link.paused || device.paused === true;
      if (paused) link.autoStart = null;
      await unpause(device);
      const r = await once(device, () => readDevice(device));
      const again = startAgain(device, link, r, { paused });
      if (again) return again;
      if (r.type !== "ok") return r;
      return {
        type: "ok", device: { id: device.id ?? null, name: device.name },
        version: r.version, deckVersion: r.deckVersion, remoteNow: r.remoteNow, sessions: r.sessions,
      };
    },

    /** Workspace actions always select a saved SSH destination. A refusal
     *  or lost connection must never reroute an action to this machine. */
    async workspace(id, question) {
      const device = await store.get(id);
      if (!device) return { type: "not_found" };
      if (!WORKSPACE_ACTIONS.has(question?.action)) return { type: "bad_request" };
      const fields = question.action !== "launch"
        ? { sessionId: question.sessionId, provider: question.provider }
        : { agent: question.agent, cwd: question.cwd, key: question.key };
      const input = JSON.stringify({ version: 1, action: question.action, ...fields });
      if (Buffer.byteLength(input) > 8192) return { type: "bad_request" };
      const link = linkOf(device);
      const conn = await connect(device);
      if (conn.type !== "ok") return withHostKey(conn, device);
      const version = await remoteVersion(device, link);
      if (version.type !== "ok") return version;
      const reply = await exec(device, remoteCommand(version.launcher, "workspace"), { input });
      const failure = classifySsh(reply);
      return failure ? withHostKey(failure, device) : readWorkspaceAnswer(reply, question);
    },

    /** One page of the device's session history (its deck's History), read
     *  through the same SSH command the Workspace uses. The question is data
     *  checked here and goes as JSON on stdin; the answer is held to the row
     *  shape before anything shows it. A device whose ccdeck does not know
     *  the question is told to update (`version_too_old`). */
    async history(id, question) {
      const device = await store.get(id);
      if (!device) return { type: "not_found" };
      const provider = question?.provider ?? "all";
      const q = typeof question?.q === "string" ? question.q.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 160) : "";
      const after = question?.after ?? null;
      if (!["all", "claude", "codex"].includes(provider) || !(after === null || typeof after === "string" && HISTORY_CURSOR.test(after))) {
        return { type: "bad_request" };
      }
      const input = JSON.stringify({ version: 1, action: "history", provider, q, after });
      const link = linkOf(device);
      const conn = await connect(device);
      if (conn.type !== "ok") return withHostKey(conn, device);
      const version = await remoteVersion(device, link);
      if (version.type !== "ok") return version;
      const reply = await exec(device, remoteCommand(version.launcher, "workspace"), { input, maxOut: 256 << 10, timeoutMs: 40_000 });
      const failure = classifySsh(reply);
      return failure ? withHostKey(failure, device) : readHistoryAnswer(reply);
    },

    /** Name a session on the device, through the same SSH command the
     *  Workspace uses. The request is data checked here (the provider, the id
     *  by the deck's own pattern, the name cleaned as the deck cleans it) and
     *  goes as JSON on stdin: never into the command line. */
    async renameSession(id, question) {
      const device = await store.get(id);
      if (!device) return { type: "not_found" };
      const provider = question?.provider;
      const name = cleanDeckName(question?.name === "" ? null : question?.name);
      if ((provider !== "claude" && provider !== "codex") || !deckNameKey(provider, question?.sessionId) || name === undefined) {
        return { type: "bad_request" };
      }
      const input = JSON.stringify({ version: 1, action: "rename", provider, sessionId: question.sessionId, name });
      const link = linkOf(device);
      const conn = await connect(device);
      if (conn.type !== "ok") return withHostKey(conn, device);
      const version = await remoteVersion(device, link);
      if (version.type !== "ok") return version;
      const reply = await exec(device, remoteCommand(version.launcher, "workspace"), { input, maxOut: 4096 });
      const failure = classifySsh(reply);
      return failure ? withHostKey(failure, device) : readRenameAnswer(reply);
    },

    /** Send a picture's bytes to the device, over the link it already has,
     *  and read where its deck kept it. The caller has checked the bytes are a
     *  picture within the cap. A device whose ccdeck is older than
     *  REMOTE_IMAGE_MIN_VERSION is told to update before a byte is sent; one
     *  that answers `bad_request` to the question is read the same way. The
     *  device may close its stdin early (an old one does): that is not an
     *  error, its answer is still read (runSsh ignores the broken pipe). */
    async image(id, bytes) {
      const device = await store.get(id);
      if (!device) return { type: "not_found" };
      if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { type: "bad_request" };
      const link = linkOf(device);
      const conn = await connect(device);
      if (conn.type !== "ok") return withHostKey(conn, device);
      const version = await remoteVersion(device, link);
      if (version.type !== "ok") return version;
      if (tooOldForImage(version.version)) {
        return { type: "version_too_old", version: version.version, minimum: REMOTE_IMAGE_MIN_VERSION };
      }
      const input = JSON.stringify({ version: 1, action: "image", data: bytes.toString("base64") });
      const reply = await exec(device, remoteCommand(version.launcher, "workspace"), { input, maxOut: 4096, timeoutMs: IMAGE_MS });
      const failure = classifySsh(reply);
      if (failure) return withHostKey(failure, device);
      const read = readImageAnswer(reply);
      return read.type === "version_too_old" ? { type: "version_too_old", version: version.version, minimum: REMOTE_IMAGE_MIN_VERSION } : read;
    },

    /** Install ccdeck on the device with npm, start it, and read it. A press. */
    async install(device) {
      const saved = unpause(device);
      linkOf(device).autoStart = null;
      return act(device, "installing", async () => { await saved; return startedHere(device, await installDevice(device)); });
    },

    /** Start the ccdeck installed on the device, and read it. A press. */
    async start(device) {
      const saved = unpause(device);
      linkOf(device).autoStart = null;
      return act(device, "starting", async () => { await saved; return startedHere(device, await startDevice(device)); });
    },

    /** What a terminal on this computer types to reach the device, or null. */
    async terminalCommand(device) {
      return terminalCommand(device, { key: await identities.lookup(device) });
    },

    async workspaceStream(id, port) {
      const device = await store.get(id);
      if (!device) return null;
      const child = spawnSsh(sshArgs(device, { mode: "stream", streamPort: port, extra: await identityOptions(device) }), {
        ...sshOpts, stdio: ["pipe", "pipe", "pipe"],
      });
      const streams = workspaceStreams.get(id) ?? new Set();
      workspaceStreams.set(id, streams);
      streams.add(child);
      child.once("close", () => {
        streams.delete(child);
        if (!streams.size && workspaceStreams.get(id) === streams) workspaceStreams.delete(id);
      });
      return child;
    },

    /** Trust the key a `host_key_unknown` answer showed, then test again. */
    async trust(confirm) {
      sweepTrusts();
      const entry = typeof confirm === "string" ? trusts.get(confirm) : null;
      if (!entry) return { type: "trust_expired" };
      trusts.delete(confirm);
      if (entry.replace) {
        const { file, line, old } = entry.replace;
        const failed = await replaceKnownHostsLine(file, line, old, entry.keys[0].line);
        return failed ?? check(entry.device);
      }
      const file = await knownHostsFile(entry.device);
      if (!file) return { type: "failed", detail: "known_hosts_unavailable" };
      // A person who may not make the folder or write the file gets a plain answer, not a crash.
      try {
        await appendKnownHosts(file, entry.keys.map(k => k.line));
      } catch (error) {
        if (["EPERM", "EACCES", "EROFS"].includes(error?.code)) return { type: "failed", detail: "known_hosts_denied" };
        throw error;
      }
      return check(entry.device);
    },

    /** Close the device's connection. Nothing runs on the device because of it. */
    disconnect(device) {
      dropDevice(device);
      // A person closed it: the page does not open it again on its own until
      // they press Connect (status().paused). Kept in the device's record, so
      // a restart of the deck does not open it again either.
      linkOf(device).paused = true;
      return device.id ? store.setPaused(device.id, true).catch(() => {}) : undefined;
    },

    /** Close it and forget everything kept for it: on removal. */
    forget(device) {
      const link = linkOf(device);
      dropDevice(device);
      links.delete(link.key);
      const key = destinationKey(device);
      for (const [confirm, entry] of trusts) if (destinationKey(entry.device) === key) trusts.delete(confirm);
    },

    /** What the page shows next to a device. */
    status(device) {
      const link = links.get(hex(destinationKey(device)).slice(0, 10));
      if (!link) return { state: "offline", checkedAt: null, last: null, paused: device.paused === true, autoStart: null };
      const state = link.opening ? "connecting" : link.master && link.state === "connected" ? "connected" : link.state;
      return {
        state, checkedAt: link.checkedAt, last: link.last, paused: link.paused,
        // The last time this deck started ccdeck there on its own, on this connection.
        autoStart: link.autoStart,
        ...(link.lastDetail ? { detail: link.lastDetail } : {}), ...(link.busy ? { busy: link.busy } : {}),
      };
    },

    /** Close every connection: the deck is stopping. */
    closeAll() {
      for (const id of workspaceStreams.keys()) dropStreams(id);
      for (const link of links.values()) drop(link);
    },
  };
}
