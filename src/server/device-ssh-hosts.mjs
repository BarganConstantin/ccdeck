// The Host aliases a person already keeps in their own ssh configuration, so
// adding a device can be one press on a name they recognise (the way VS Code's
// Remote-SSH, Zed and the Codex app offer them).
//
// ONLY CONCRETE NAMES, ONLY NAMES. A `Host` line can list several names and
// patterns; a pattern (`*`, `?`, `!`) is no machine anybody can pick, and every
// name is held to the alias shape a device record accepts (device-input.mjs),
// so what the page gets can be saved as it is. Nothing else in a block — the
// host it points at, the user, a key or a proxy — leaves this file: ssh reads
// those itself when the deck connects.
//
// `Include` is followed the way ssh does for the user's own file: a relative
// path is under ~/.ssh, `~` is the home folder, and a `*` or `?` in the last
// part of a path matches file names in that folder. Bounded in depth, in files
// and in bytes, and a file that cannot be read is skipped.
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { validAlias } from "./device-input.mjs";

export const MAX_HOSTS = 200;
const MAX_DEPTH = 4;
const MAX_FILES = 32;
const MAX_BYTES = 256 * 1024;

const PATTERN = /[*?!]/;

/** The words of one config line after its keyword, quotes honoured. */
function words(rest) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m; (m = re.exec(rest));) out.push(m[1] ?? m[2]);
  return out;
}

/** A shell-style match of `*` and `?` against a whole name. */
function globMatch(pattern, name) {
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
  return re.test(name);
}

/** The Host names in one config text, and the paths its Include lines name. */
export function parseHostLines(text) {
  const hosts = [];
  const includes = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.replace(/^\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const m = /^(\S+?)(?:\s*=\s*|\s+)(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === "host") {
      for (const name of words(m[2])) {
        if (PATTERN.test(name)) continue;
        const alias = validAlias(name);
        if (alias) hosts.push(alias);
      }
    } else if (key === "include") {
      includes.push(...words(m[2]));
    }
  }
  return { hosts, includes };
}

/** The concrete Host aliases of the ssh config under `home`, in file order,
 *  each once. Never throws: an unreadable file reads as no hosts. */
export async function sshConfigHosts({ home = homedir(), read = readFile, list = readdir } = {}) {
  const sshDir = join(home, ".ssh");
  const seen = new Set();
  const visited = new Set();
  let files = 0;

  async function expand(path) {
    const full = path.startsWith("~/") ? join(home, path.slice(2)) : isAbsolute(path) ? path : join(sshDir, path);
    const name = basename(full);
    if (!/[*?]/.test(name)) return [full];
    const dir = dirname(full);
    if (/[*?]/.test(dir)) return [];
    try {
      const entries = await list(dir);
      return entries.filter(entry => !entry.startsWith(".") && globMatch(name, entry)).sort().map(entry => join(dir, entry));
    } catch { return []; }
  }

  async function walk(path, depth) {
    if (depth > MAX_DEPTH || files >= MAX_FILES || visited.has(path) || seen.size >= MAX_HOSTS) return;
    visited.add(path);
    files++;
    let text;
    try {
      text = String(await read(path, "utf8"));
    } catch { return; }
    if (text.length > MAX_BYTES) text = text.slice(0, MAX_BYTES);
    const { hosts, includes } = parseHostLines(text);
    for (const alias of hosts) {
      if (seen.size >= MAX_HOSTS) break;
      seen.add(alias);
    }
    for (const include of includes) {
      for (const file of await expand(include)) await walk(file, depth + 1);
    }
  }

  await walk(join(sshDir, "config"), 0);
  return [...seen];
}
