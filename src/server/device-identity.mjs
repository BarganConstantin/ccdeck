import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { assertWindowsPrivatePath, ensureWindowsPrivateDirectory, protectWindowsPrivateFile } from "./codex-windows-private.mjs";
import { deckDataDir } from "./deck-home.mjs";
import { destinationKey } from "./device-input.mjs";

const run = promisify(execFile);
const own = async (path, isDir) => {
  const stat = await lstat(path).catch(() => null);
  return stat && (isDir ? stat.isDirectory() : stat.isFile())
    && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0;
};
const VERIFIED_MS = 60_000;

export function createDeviceIdentities({
  home = deckDataDir,
  platform = process.platform,
  keygen = (args) => run("ssh-keygen", args, { timeout: 5_000, windowsHide: true }),
  windows = { ensure: ensureWindowsPrivateDirectory, check: assertWindowsPrivatePath, protectFile: protectWindowsPrivateFile },
  now = Date.now,
} = {}) {
  const win = platform === "win32";
  const root = () => join(home(), "device-identities");
  const location = (device) => join(root(), createHash("sha256").update(destinationKey(device)).digest("hex"));
  const KEYGEN_ARGS = (file) => ["-q", "-t", "ed25519", "-N", "", "-C", "ccdeck-device", "-f", file];

  // Windows: the device list asks for every device on every refresh, and each
  // check starts PowerShell. An ACL or owner change moves the change time, so a
  // changed file is checked again.
  const verified = new Map();
  const inflight = new Map();
  async function lookupWindows(device) {
    const dir = location(device);
    const key = join(dir, "key");
    const [keyStat, dirStat] = await Promise.all([key, dir].map(path => lstat(path, { bigint: true }).catch(() => null)));
    if (!keyStat?.isFile() || !dirStat?.isDirectory()) return null;
    const mark = [dirStat.ino, dirStat.ctimeNs, keyStat.ino, keyStat.ctimeNs, keyStat.size].join(":");
    const seen = verified.get(key);
    if (seen && seen.mark === mark && now() - seen.at < VERIFIED_MS) return key;
    if (inflight.has(key)) return inflight.get(key);
    const pending = windows.check(key, { kind: "file" }).then(
      () => { verified.set(key, { mark, at: now() }); return key; },
      () => { verified.delete(key); return null; },
    ).finally(() => inflight.delete(key));
    inflight.set(key, pending);
    return pending;
  }
  async function lookup(device) {
    if (win) return lookupWindows(device);
    if (!await own(root(), true)) return null;
    const dir = location(device);
    const key = join(dir, "key");
    return await own(dir, true) && await own(key, false) ? key : null;
  }

  async function generateWindows(device) {
    const staging = join(root(), "new-" + randomBytes(8).toString("hex"));
    await windows.ensure(staging);
    try {
      const file = join(staging, "key");
      await keygen(KEYGEN_ARGS(file));
      // ssh-keygen gives its private key its own ACL (Administrators and the
      // user with Modify only), which the privacy check refuses and the user
      // cannot repair. A file Node writes inside the private folder inherits
      // the folder's user-only access instead.
      const bytes = await readFile(file);
      try {
        await unlink(file);
        await writeFile(file, bytes, { flag: "wx" });
      } finally { bytes.fill(0); }
      await windows.protectFile(file);
      await rename(staging, location(device)).catch(async err => {
        // Another prepare won the race: Windows reports EPERM/EEXIST/ENOTEMPTY.
        if (!(await lstat(location(device)).catch(() => null))?.isDirectory()) throw err;
      });
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  return {
    lookup,
    /** Delete this destination's key folder, and only that one: the same
     *  ownership checks as lookup, never the root. True when it was removed. */
    async remove(device) {
      const dir = location(device);
      if (win) {
        try { await windows.check(dir, { kind: "directory" }); } catch { return false; }
        verified.delete(join(dir, "key"));
        await rm(dir, { recursive: true, force: true });
        return true;
      }
      if (!await own(root(), true)) return false;
      if (!await own(dir, true)) return false;
      await rm(dir, { recursive: true, force: true });
      return true;
    },
    async prepare(device) {
      if (win) {
        try { await windows.ensure(root()); } catch { return null; }
      } else {
        await mkdir(root(), { mode: 0o700 }).catch(err => { if (err.code !== "EEXIST") throw err; });
        if (!await own(root(), true)) return null;
      }
      let key = await lookup(device);
      if (!key) {
        if (win) await generateWindows(device);
        else {
          const staging = await mkdtemp(join(root(), "new-"));
          try {
            await keygen(KEYGEN_ARGS(join(staging, "key")));
            await rename(staging, location(device)).catch(err => {
              if (!["EEXIST", "ENOTEMPTY"].includes(err.code)) throw err;
            });
          } finally {
            await rm(staging, { recursive: true, force: true });
          }
        }
        key = await lookup(device);
      }
      if (!key) return null;
      const line = (await readFile(key + ".pub", "utf8")).trim();
      return /^ssh-ed25519 [A-Za-z0-9+/]+={0,2} ccdeck-device$/.test(line) ? { key, line } : null;
    },
  };
}
