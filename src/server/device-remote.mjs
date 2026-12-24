// What the deck asks ccdeck on another machine, and how it reads the answer.
//
// NO NEW DOOR ON THE DEVICE. A device's sessions are read by running
// `ccdeck sessions --json` there, over SSH: the command a person types after
// `ssh` today. It finds the deck running on that machine through the registry
// record only that user can read (deck-client.mjs), asks its loopback port
// with the deck's own token, prints one JSON object and exits. So the token
// never leaves the device, the deck there opens nothing to the network, and
// what this deck may do there is exactly what that command does — read.
// Shipped since 3.44.0, with the same row shape since.
//
// THE REMOTE COMMAND IS A CONSTANT. ssh hands it to the device's login shell
// as one string, which is unavoidable, so it is built from the words below
// and nothing else: no host, no path, no id, nothing a request carried. Two
// spellings, because a non-interactive SSH session often lacks the PATH a
// terminal has (npm's global folder, nvm, Homebrew):
//
//   plain   `ccdeck …`, which works on any shell — cmd and PowerShell on a
//           Windows device too — when ccdeck is on that PATH
//   posix   the same through `sh -c` with the usual install folders added,
//           and nvm loaded when nothing else found it
//
// The one that worked is remembered on the device's record (device-store.mjs).
//
// WHAT COMES BACK IS READ AS DATA FROM ANOTHER MACHINE: one JSON object on the
// last line, every field checked for its type and cut to a length, so a
// device that answers nonsense shows nothing rather than something huge.
import { providerOf } from "./provider-ids.mjs";
import { isOlder } from "./version-order.mjs";

/** The oldest ccdeck whose `sessions --json` this reads. */
export const REMOTE_MIN_VERSION = "3.44.0";

/** The oldest ccdeck whose `workspace-ssh` takes a picture (action `image`).
 *  An older one is told to update before any bytes are sent. */
export const REMOTE_IMAGE_MIN_VERSION = "4.24.45";

/** Whether a device's ccdeck is too old to take a pasted picture. */
export const tooOldForImage = (version) => isOlder(version, REMOTE_IMAGE_MIN_VERSION);

/** The arguments of each thing the deck asks. Fixed words only. `start` is
 *  the deck there started the way a person starts it: it puts itself in the
 *  background and the command returns once it is up (detach.mjs), so the SSH
 *  session it ran in can end. */
export const REMOTE_VERBS = Object.freeze({
  version: Object.freeze(["--version"]),
  sessions: Object.freeze(["sessions", "--json"]),
  workspace: Object.freeze(["workspace-ssh"]),
  start: Object.freeze(["--no-open"]),
});

// No single quote anywhere in it: it travels inside one.
export const POSIX_FIND = [
  'for d in "$HOME/.local/bin" "$HOME/.npm-global/bin" "$HOME/.volta/bin" "$HOME/.bun/bin" /opt/homebrew/bin /usr/local/bin; do [ -d "$d" ] && PATH="$PATH:$d"; done',
  'command -v ccdeck >/dev/null 2>&1 || { [ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1; }',
  'command -v ccdeck >/dev/null 2>&1 || exit 127',
  'exec ccdeck "$@"',
].join("; ");

/** The launchers, in the order they are tried on a device that has none. */
export const LAUNCH_ORDER = Object.freeze(["plain", "posix"]);

/** The remote command for `verb` through `launcher`. */
export function remoteCommand(launcher, verb) {
  const args = REMOTE_VERBS[verb];
  if (!args) throw new Error(`unknown remote verb ${verb}`);
  if (launcher === "plain") return ["ccdeck", ...args].join(" ");
  if (launcher === "posix") return `sh -c '${POSIX_FIND}' ccdeck ${args.join(" ")}`;
  throw new Error(`unknown launcher ${launcher}`);
}

// INSTALLING IS npm's GLOBAL INSTALL, the one README names for a machine
// without the desktop app. Into npm's own global folder when this user can
// write it (nvm, Volta, a prefix they set), and otherwise into ~/.local, whose
// bin is the first folder POSIX_FIND looks in, so the deck finds what it
// installed without anybody's PATH changing. Never sudo. Exit 127 is no npm at
// all, 3 a Node older than ccdeck runs on; npm's own failure is its own code.
// No single quote anywhere in it: it travels inside one.
export const POSIX_INSTALL = [
  'for d in "$HOME/.local/bin" "$HOME/.npm-global/bin" "$HOME/.volta/bin" "$HOME/.bun/bin" /opt/homebrew/bin /usr/local/bin; do [ -d "$d" ] && PATH="$PATH:$d"; done',
  'command -v npm >/dev/null 2>&1 || { [ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1; }',
  'command -v npm >/dev/null 2>&1 && command -v node >/dev/null 2>&1 || exit 127',
  'node -e "process.exit(Number(process.versions.node.split(String.fromCharCode(46))[0]) < 18 ? 3 : 0)" || exit 3',
  'p=$(npm prefix -g 2>/dev/null)',
  'if [ -n "$p" ] && [ -w "$p" ] && { [ ! -e "$p/lib/node_modules" ] || [ -w "$p/lib/node_modules" ]; }; then exec npm install -g --no-fund --no-audit ccdeck@latest; fi',
  'mkdir -p "$HOME/.local" && exec npm install -g --no-fund --no-audit --prefix "$HOME/.local" ccdeck@latest',
].join("; ");

/** The remote command that installs ccdeck through `launcher`: the POSIX
 *  script above, or npm as it is on a shell that has no `sh` (Windows). */
export function installCommand(launcher) {
  if (launcher === "plain") return "npm install -g --no-fund --no-audit ccdeck@latest";
  if (launcher === "posix") return `sh -c '${POSIX_INSTALL}'`;
  throw new Error(`unknown launcher ${launcher}`);
}

/** Why an install did not finish, from its exit: no npm or Node there, a
 *  Node too old for ccdeck, or npm's own failure. */
export function installFailure({ code, stdout, stderr }) {
  if (code === 127 || remoteMissing({ code, stdout, stderr })) return "npm_missing";
  if (code === 3) return "node_too_old";
  if (/EACCES|permission denied/i.test(`${stderr ?? ""}`)) return "no_permission";
  return "npm_failed";
}

/** Whether a finished remote command says ccdeck is not there to run: a POSIX
 *  shell's 127, or cmd's and PowerShell's own sentence. */
export function remoteMissing({ code, stdout, stderr }) {
  if (code === 127) return true;
  if (code === 0) return false;
  return /command not found|not recognized as an internal or external command|is not recognized as the name of a cmdlet|ccdeck: not found/i
    .test(`${stderr ?? ""}\n${stdout ?? ""}`);
}

/** The version `ccdeck --version` printed — its last non-empty line — or null. */
export function parseRemoteVersion(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const m = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(lines.at(-1) ?? "");
  return m ? m[1] : null;
}

/** What a POSIX device is asked for its host name: a fixed word, nothing a
 *  request carried. A device without it (Windows) simply has none. */
export const HOST_NAME_COMMAND = "uname -n";

/** The longest host name kept, as long as a device's name may be. */
const MAX_HOST_NAME = 64;

/**
 * The host name `uname -n` printed, or null: one line, trimmed, at most 64
 * characters, printable characters only. Anything else (an error sentence from
 * a shell without `uname`, several lines, control or bidi characters) is no
 * host name rather than something odd to show as a device's name.
 */
export function parseHostName({ code, stdout }) {
  if (code !== 0) return null;
  const lines = String(stdout ?? "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length !== 1) return null;
  const name = lines[0];
  if ([...name].length > MAX_HOST_NAME || name.replace(UNSHOWABLE, "") !== name || /\s/.test(name)) return null;
  return name;
}

/** Whether a device's ccdeck is too old for what the deck reads from it. */
export const tooOld = (version) => isOlder(version, REMOTE_MIN_VERSION);

/** The last line of `stdout` that parses as a JSON object, or null. */
export function lastJsonObject(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith("{")) continue;
    try {
      const value = JSON.parse(line);
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch { /* not this line */ }
  }
  return null;
}

const STATES = new Set(["waiting", "working", "idle", "ended"]);
const UNSHOWABLE = /[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
/** The most sessions one device's answer is read for. */
export const MAX_REMOTE_SESSIONS = 500;

const text = (v, max) => (typeof v === "string" && v !== "" ? v.replace(UNSHOWABLE, "").slice(0, max) : null);
const time = (v) => (Number.isFinite(v) ? v : null);

/**
 * One device's session rows, each kept with its device: `key` is the device's
 * id and the session's together, so the same session id, project or title on
 * two machines stays two rows everywhere the page keys a list.
 */
export function remoteSessions(rows, device) {
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== "object") continue;
    const id = text(row.id, 200);
    if (!id || id !== row.id) continue;
    const state = STATES.has(row.state) ? row.state : null;
    if (!state) continue;
    const w = row.waiting && typeof row.waiting === "object" ? row.waiting : null;
    out.push({
      key: `${device.id}:${id}`,
      id,
      device: { id: device.id, name: device.name },
      provider: providerOf(row.provider),
      cwd: text(row.cwd, 4096),
      project: text(row.project, 256),
      name: text(row.name, 256),
      // From a ccdeck that sends none (older than this field): null, as before.
      task: text(row.task, 300),
      model: text(row.model, 128),
      state,
      since: time(row.since),
      startedAt: time(row.startedAt),
      lastEventAt: time(row.lastEventAt),
      waiting: w && typeof w.kind === "string" && /^[a-z_]{1,32}$/.test(w.kind)
        ? { kind: w.kind, message: text(w.message, 2000) ?? "", since: time(w.since), tool: text(w.tool, 128) }
        : null,
    });
    if (out.length >= MAX_REMOTE_SESSIONS) break;
  }
  return out;
}

/**
 * What `ccdeck sessions --json` answered, read:
 *
 *   { ok: true, deckVersion, remoteNow, rows }   the deck there answered
 *   { ok: false, reason: "no_deck" }             ccdeck is there, no deck runs
 *   { ok: false, reason: "unreadable" }          anything else
 *
 * `remoteNow` is the device's clock, for ages: two machines' clocks differ.
 */
export function readSessionsAnswer({ code, stdout }) {
  const doc = lastJsonObject(stdout);
  if (code === 3 || doc?.error?.code === "no_deck") return { ok: false, reason: "no_deck" };
  if (code !== 0 || !doc || doc.ok !== true || !Array.isArray(doc.sessions)) return { ok: false, reason: "unreadable" };
  return {
    ok: true,
    deckVersion: typeof doc.deck?.version === "string" ? doc.deck.version.slice(0, 64) : null,
    remoteNow: time(doc.now),
    rows: doc.sessions,
  };
}


export function readWorkspaceAnswer(result, question) {
  if (result.overflow) return { type: "failed" };
  const body = lastJsonObject(result.stdout);
  if (body?.version !== 1 || typeof body.ok !== "boolean") return { type: "workspace_unsupported" };
  if (!body.ok) {
    const code = typeof body.code === "string" && /^[a-z_-]{1,40}$/.test(body.code) ? body.code : "failed";
    // Ended there and the deck there can continue it: only that is kept, for
    // this deck's pane to offer Reopen here. No words or paths from the device.
    const resumable = question.action === "open" && code === "not_attachable" &&
      body.target?.kind === "gone" && body.target.adoptable === true;
    return { type: "workspace_refused", code, ...(resumable ? { target: { kind: "gone", adoptable: true } } : {}) };
  }
  if (result.code !== 0 || !Number.isInteger(body.port) || body.port < 1 || body.port > 65535 ||
      typeof body.ticket !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.ticket) ||
      !(body.sessionId === null || typeof body.sessionId === "string" && body.sessionId.length <= 200 &&
        body.sessionId.replace(UNSHOWABLE, "") === body.sessionId)) return { type: "failed" };
  if (question.action !== "launch" && body.sessionId !== question.sessionId) return { type: "failed" };
  if (question.action === "launch" && body.launchKey !== question.key) return { type: "failed" };
  return {
    type: "ok", port: body.port, ticket: body.ticket, sessionId: body.sessionId,
    ...(question.action === "launch" ? { launchKey: question.key } : {}),
  };
}

/** Where a device's history page starts, as its deck's own route writes it. */
export const HISTORY_CURSOR = /^\d{1,16}(?:\.\d{1,9})?:(?:claude|codex):[a-f0-9-]{36}$/;
/** A folder on the device, as a history row names it: POSIX or Windows. */
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/])/;

/**
 * What `ccdeck workspace-ssh` answered to a history page, read:
 *
 *   { type: "ok", rows, next, limited }  one page of the device's History,
 *                                        each row held to SavedSession's shape
 *   { type: "version_too_old" }          a ccdeck that does not know the action
 *   { type: "history_refused", code }    the deck there said no
 *   { type: "failed" }                   anything else
 *
 * The rows come from another machine and are shown in a list, so every text
 * is cut and cleaned of what could change how a line reads.
 */
export function readHistoryAnswer(result) {
  if (result.overflow) return { type: "failed" };
  const body = lastJsonObject(result.stdout);
  if (body?.version !== 1 || typeof body.ok !== "boolean") return { type: "version_too_old" };
  if (!body.ok) {
    if (body.code === "bad_request") return { type: "version_too_old" };
    return { type: "history_refused", code: typeof body.code === "string" && /^[a-z_-]{1,40}$/.test(body.code) ? body.code : "failed" };
  }
  if (result.code !== 0 || !Array.isArray(body.rows)) return { type: "failed" };
  const rows = body.rows.slice(0, 30).flatMap(row => {
    const id = text(row?.id, 200);
    const cwd = text(row?.cwd, 4096);
    if ((row?.provider !== "claude" && row?.provider !== "codex") || !id || id !== row.id || !cwd || !ABSOLUTE.test(cwd)) return [];
    const profile = text(row.profile, 120);
    // The Codex account a locked row was saved under (session-history.mjs).
    const account = row.unavailable === "profile" ? text(row.account, 160) : null;
    return [{
      provider: row.provider, id, cwd,
      title: text(row.title, 300) ?? "",
      updatedAt: time(row.updatedAt) ?? 0,
      unavailable: row.unavailable === "folder" || row.unavailable === "profile" ? row.unavailable : null,
      ...(profile ? { profile } : {}),
      ...(account ? { account } : {}),
    }];
  });
  const next = typeof body.next === "string" && HISTORY_CURSOR.test(body.next) ? body.next : null;
  return { type: "ok", rows, next, limited: body.limited === true };
}

/**
 * What `ccdeck workspace-ssh` answered to a rename, read:
 *
 *   { type: "ok", name }                 the deck there kept it (null: cleared)
 *   { type: "rename_unsupported" }       a ccdeck that does not know the action
 *   { type: "rename_refused", code }     the deck there said no
 *   { type: "failed" }                   anything else
 *
 * A ccdeck older than the rename answers `bad_request` to an action it does
 * not know — or has no `workspace-ssh` at all, and prints no JSON — and the
 * request sent is already checked, so both mean "too old to rename".
 */
export function readRenameAnswer(result) {
  if (result.overflow) return { type: "failed" };
  const body = lastJsonObject(result.stdout);
  if (body?.version !== 1 || typeof body.ok !== "boolean") return { type: "rename_unsupported" };
  if (body.ok) {
    if (result.code !== 0 || !(body.name === null || typeof body.name === "string" && body.name.length <= 400)) return { type: "failed" };
    return { type: "ok", name: body.name === null ? null : body.name.replace(UNSHOWABLE, "") };
  }
  if (body.code === "bad_request") return { type: "rename_unsupported" };
  return { type: "rename_refused", code: typeof body.code === "string" && /^[a-z_-]{1,40}$/.test(body.code) ? body.code : "failed" };
}

/** A path on the device that can be pasted into its session: POSIX `/…` or
 *  Windows `C:\…` (or `C:/…`), one line, at most 4096 characters. */
const DEVICE_PATH = /^(?:\/|[A-Za-z]:[\\/])[^\u0000-\u001f\u007f]*$/;
const PLATFORMS = new Set(["win32", "darwin", "linux"]);

/**
 * What `ccdeck workspace-ssh` answered to a picture, read:
 *
 *   { type: "ok", path, platform }      the deck there kept it; `platform` is
 *                                       win32, darwin, linux or null
 *   { type: "version_too_old" }         a ccdeck that does not know the action
 *   { type: "image_refused", code }     the deck there said no
 *   { type: "failed" }                  anything else, a bad path included
 *
 * The path comes from another machine and is pasted into a terminal, so it is
 * held to the shape above before anything uses it.
 */
export function readImageAnswer(result) {
  if (result.overflow) return { type: "failed" };
  const body = lastJsonObject(result.stdout);
  if (body?.version !== 1 || typeof body.ok !== "boolean") return { type: "version_too_old" };
  if (body.ok) {
    if (result.code !== 0 || typeof body.path !== "string" || body.path.length > 4096 || !DEVICE_PATH.test(body.path)) return { type: "failed" };
    return { type: "ok", path: body.path, platform: PLATFORMS.has(body.platform) ? body.platform : null };
  }
  if (body.code === "bad_request") return { type: "version_too_old" };
  return { type: "image_refused", code: typeof body.code === "string" && /^[a-z_-]{1,40}$/.test(body.code) ? body.code : "failed" };
}
