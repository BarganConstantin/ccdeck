import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { deckDataDir } from "./deck-home.mjs";
import { destinationKey } from "./device-input.mjs";

const run = promisify(execFile);
const own = async (path, isDir) => {
  const stat = await lstat(path).catch(() => null);
  return stat && (isDir ? stat.isDirectory() : stat.isFile())
    && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0;
};

export function createDeviceIdentities({ home = deckDataDir } = {}) {
  const root = () => join(home(), "device-identities");
  const location = (device) => join(root(), createHash("sha256").update(destinationKey(device)).digest("hex"));
  async function lookup(device) {
    if (process.platform === "win32" || !await own(root(), true)) return null;
    const dir = location(device);
    const key = join(dir, "key");
    return await own(dir, true) && await own(key, false) ? key : null;
  }

  return {
    lookup,
    /** Delete this destination's key folder, and only that one: the same
     *  ownership checks as lookup, never the root. True when it was removed. */
    async remove(device) {
      if (process.platform === "win32" || !await own(root(), true)) return false;
      const dir = location(device);
      if (!await own(dir, true)) return false;
      await rm(dir, { recursive: true, force: true });
      return true;
    },
    async prepare(device) {
      if (process.platform === "win32") return null;
      await mkdir(root(), { mode: 0o700 }).catch(err => { if (err.code !== "EEXIST") throw err; });
      if (!await own(root(), true)) return null;
      let key = await lookup(device);
      if (!key) {
        const staging = await mkdtemp(join(root(), "new-"));
        try {
          await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "ccdeck-device", "-f", join(staging, "key")], { timeout: 5_000 });
          await rename(staging, location(device)).catch(err => {
            if (!["EEXIST", "ENOTEMPTY"].includes(err.code)) throw err;
          });
        } finally {
          await rm(staging, { recursive: true, force: true });
        }
        key = await lookup(device);
      }
      if (!key) return null;
      const line = (await readFile(key + ".pub", "utf8")).trim();
      return /^ssh-ed25519 [A-Za-z0-9+/]+={0,2} ccdeck-device$/.test(line) ? { key, line } : null;
    },
  };
}
