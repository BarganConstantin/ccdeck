// ccdeck's own status line for the Claude Code sessions the deck starts.
//
// WHAT IT IS. One `--settings <json>` flag on a Claude the deck launches or
// reopens, carrying `{"statusLine":{"type":"command","command":"<node> <script>"}}`.
// Claude Code 2.1.351 documents `--settings <file-or-json>` ("JSON settings file
// for new sessions"), and `statusLine` of type `command` is its status line
// setting. The script (hook/status-line.cjs, copied to the deck's own data
// folder) prints one short line from what Claude passes on stdin and from a
// snapshot of the active account's use that THIS module keeps current.
//
// WHAT IT NEVER DOES.
//   - It never writes or edits the user's settings.json, nor a project's
//     .claude/settings*.json. The flag carries the setting; nothing is stored.
//   - It never replaces a status line the user has. `--settings` outranks user,
//     project and local settings, so passing ours would silence theirs; so
//     statusLineFor passes nothing when any of those files (or an
//     administrator's managed-settings.json) names one, or cannot be read.
//   - It never runs ccusage or reads a transcript, and the script makes no
//     network call.
//
// OFF BY DEFAULT: the `statusLine` preference (deck-prefs.mjs), a switch in
// Settings › General › Sessions.
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileAtomic } from "./atomic-write.mjs";
import { hookRuntime } from "./app-host.mjs";
import { claudeConfigDir } from "./claude-dir.mjs";
import { deckDataDir } from "./deck-home.mjs";
import { shellQuoteArg } from "./exec-spec.mjs";
import { heldPrefs } from "./prefs-state.mjs";
import { managedSettingsPath, readBoundedJson } from "./traffic-radar-config.mjs";

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The preference's key in prefs.json. */
export const STATUS_LINE_PREF = "statusLine";
/** The folder in the deck's data directory the script and the snapshot live in. */
export const STATUS_LINE_DIR = "status-line";
export const SCRIPT_NAME = "status-line.cjs";
export const SNAPSHOT_NAME = "quota.json";

/** Where the script and the snapshot are kept. */
export function statusLineDir(platform = process.platform, env = process.env, home = homedir()) {
  return (platform === "win32" ? win32 : posix).join(deckDataDir(platform, env, home), STATUS_LINE_DIR);
}

/**
 * The command Claude Code runs for the status line: the node the deck runs on
 * and the script's absolute path, each quoted for the shell of `platform`
 * (shellQuoteArg: POSIX single quotes, cmd.exe doubled double quotes, a
 * trailing backslash doubled). Pure; the node and the platform are parameters
 * so both rules are tested whichever machine runs the suite.
 */
export function statusLineCommand(scriptPath, node = process.execPath, platform = process.platform) {
  return `${shellQuoteArg(node, platform)} ${shellQuoteArg(scriptPath, platform)}`;
}

/** The JSON text of the one `--settings` argument. Lives here, not in
 *  terminal-sessions.mjs: that file is the JS backend's, off the product's path
 *  (terminal-js-offpath.test.ts), and this one is on it. */
export function statusLineSettingsJson(command) {
  return JSON.stringify({ statusLine: { type: "command", command } });
}

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Whether Claude Code would already show a status line of the user's own in a
 * session started in `cwd`: user settings (under CLAUDE_CONFIG_DIR or ~/.claude),
 * the folder's .claude/settings.json and .claude/settings.local.json, and an
 * administrator's managed settings. A key that is present and not null counts.
 * A file that is not there, or is not valid JSON (Claude skips those), counts
 * for nothing; one that exists and cannot be read counts as a status line,
 * because the deck cannot vouch that it has none.
 */
export async function userHasStatusLine({
  cwd, env = process.env, home = homedir(), platform = process.platform, readJson = readBoundedJson,
} = {}) {
  const { join: j } = platform === "win32" ? win32 : posix;
  const paths = [
    j(claudeConfigDir(env, home, platform), "settings.json"),
    managedSettingsPath(platform, env),
  ];
  if (typeof cwd === "string" && cwd) paths.push(j(cwd, ".claude", "settings.json"), j(cwd, ".claude", "settings.local.json"));
  for (const path of paths) {
    try {
      const settings = await readJson(path);
      if (isObject(settings) && settings.statusLine !== undefined && settings.statusLine !== null) return true;
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR" || error instanceof SyntaxError) continue;
      return true;
    }
  }
  return false;
}

/** Copy the packaged script into the deck's data folder, atomically, and say where. */
export async function installStatusLineScript(dir = statusLineDir()) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const dst = join(dir, SCRIPT_NAME);
  const text = await readFile(join(PKG_ROOT, "hook", SCRIPT_NAME), "utf8");
  if ((await readFile(dst, "utf8").catch(() => null)) !== text) await writeFileAtomic(dst, text);
  return dst;
}

/**
 * The status line command to give a Claude the deck is about to start or
 * reopen in `cwd`, or null for none: the switch is off, the agent is not
 * Claude, the user has a status line of their own, or the script could not be
 * put in place. Never throws.
 */
export async function statusLineFor({
  agent = "claude", cwd, prefs = heldPrefs.current(), env = process.env, home = homedir(), platform = process.platform,
  node = undefined, install = installStatusLineScript, readJson = readBoundedJson,
} = {}) {
  try {
    if (agent !== "claude" || prefs?.[STATUS_LINE_PREF] !== true) return null;
    if (await userHasStatusLine({ cwd, env, home, platform, readJson })) return null;
    const script = await install(statusLineDir(platform, env, home));
    return statusLineCommand(script, node ?? hookRuntime(env), platform);
  } catch {
    return null;
  }
}

/** What the deck's quota reading says, cut down to what the script shows. */
export function snapshotOf(reading, now = Date.now()) {
  if (!reading || reading.ok !== true) return null;
  const pct = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null);
  const at = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  // The age of the DATA when the reading says it (a claude-swap row can be
  // minutes old), else now: the script drops a snapshot older than 20 minutes.
  const taken = typeof reading.fetchedAt === "number" && reading.fetchedAt > 1e12 && reading.fetchedAt <= now ? reading.fetchedAt : now;
  const out = {
    v: 1, at: taken,
    fiveHourPct: pct(reading.session5hPct), fiveHourResetAt: at(reading.session5hResetAt),
    weekPct: pct(reading.week7dPct), weekResetAt: at(reading.week7dResetAt),
  };
  return out.fiveHourPct === null && out.weekPct === null ? null : out;
}

let lastWritten = "";
let lastWrittenAt = 0;
/** At most this often when nothing changed: the script drops a snapshot after 20 minutes. */
export const REWRITE_MS = 5 * 60 * 1000;

/**
 * Keep the snapshot current. Called with each good quota reading; does
 * nothing while the switch is off, writes only when a number changed (or every
 * REWRITE_MS to show the deck is alive), atomically, and never throws.
 */
export async function noteStatusLineQuota(reading, {
  prefs = heldPrefs.current(), dir = statusLineDir(), now = Date.now(), write = writeFileAtomic,
} = {}) {
  try {
    if (prefs?.[STATUS_LINE_PREF] !== true) return false;
    const snap = snapshotOf(reading, now);
    if (!snap) return false;
    const { at, ...numbers } = snap;
    const key = JSON.stringify(numbers);
    if (key === lastWritten && now - lastWrittenAt < REWRITE_MS) return false;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await write(join(dir, SNAPSHOT_NAME), JSON.stringify(snap) + "\n");
    lastWritten = key; lastWrittenAt = now;
    return true;
  } catch {
    return false;
  }
}

/** For tests: forget what was last written. */
export function resetStatusLineSnapshot() { lastWritten = ""; lastWrittenAt = 0; }
