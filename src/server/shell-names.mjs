// The names a reader gives plain terminals in the deck.
//
// A plain terminal has no provider conversation to rename, only the launch key
// the page started it with (the `key` of POST /api/terminal/launch), so its
// name is the deck's alone: kept in shell-names.json in the deck's data
// folder, key to name. The deck keeps them, not one browser, so every window
// and every browser on this computer names the terminal the same way: the
// Sessions row, its tab and pane header, quick open and a detached window's
// title all read the one list (GET /api/terminal/shell-names).
//
//   POST /api/terminal/shell-name   { key, name: string | null }
//   GET  /api/terminal/shell-names  → { ok: true, names: { <key>: <name> } }
//
// An empty name, or null, drops the name: the terminal is drawn by its default
// again (its folder, or "SSH · device"). A name is cleaned as a session's is
// (session-deck-names.mjs cleanDeckName: one line, 120 characters).
//
// HELD TO THIS COMPUTER, as a shell's launch and its list are (terminal-routes
// shellRefusal): the loopback socket and this deck's own page or its token.
// Nothing here is offered to a paired device.
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "./atomic-write.mjs";
import { deckDataDir } from "./deck-home.mjs";
import { readBody, send } from "./http-io.mjs";
import { isAuthorizedDataRead, isAuthorizedMutation } from "./request-gates.mjs";
import { cleanDeckName } from "./session-deck-names.mjs";
import { terminalDeps } from "./terminal-routes.mjs";

/** A launch key as the terminal sessions hold it (terminal-sessions.mjs). */
const LAUNCH_KEY = /^[A-Za-z0-9_-]{1,96}$/;
/** The most names kept; past it the oldest goes. */
export const SHELL_NAMES_CAP = 200;
const LOOPBACK = Object.freeze(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export const shellNamesPath = (home = deckDataDir()) => join(home, "shell-names.json");

/** Whatever is on disk, as a Map of key to { name, at }. A file this version
 *  cannot read is no names, not an error. */
export function normaliseShellNames(raw) {
  const out = new Map();
  const names = raw && typeof raw === "object" && raw.names && typeof raw.names === "object" ? raw.names : {};
  for (const [key, entry] of Object.entries(names)) {
    if (!LAUNCH_KEY.test(key)) continue;
    const name = cleanDeckName(entry && typeof entry === "object" ? entry.name : undefined);
    if (typeof name !== "string") continue;
    out.set(key, { name, at: Number.isFinite(entry.at) ? entry.at : 0 });
  }
  return cap(out);
}

function cap(names) {
  if (names.size <= SHELL_NAMES_CAP) return names;
  return new Map([...names].sort((a, b) => b[1].at - a[1].at).slice(0, SHELL_NAMES_CAP));
}

// This process is the file's only writer: after the first read, memory answers.
let held = null;
let heldPath = null;
let writes = Promise.resolve();

async function load(path) {
  if (held && heldPath === path) return held;
  heldPath = path;
  try { held = normaliseShellNames(JSON.parse(await readFile(path, "utf8"))); } catch { held = new Map(); }
  return held;
}

/** Every name held, as a plain object of key to name. */
export async function shellNames({ path = shellNamesPath() } = {}) {
  const all = await load(path);
  return Object.fromEntries([...all].map(([key, { name }]) => [key, name]));
}

/** Keep a terminal's name, or drop it with null, one write at a time. The file
 *  is written whole and atomically before memory changes, so a failed write
 *  leaves both as they were. Answers the name kept (null when dropped). */
export function writeShellName(key, name, { path = shellNamesPath(), now = Date.now(), writeFile = writeFileAtomic } = {}) {
  if (typeof key !== "string" || !LAUNCH_KEY.test(key)) return Promise.reject(new TypeError("not a terminal key"));
  const clean = cleanDeckName(name);
  if (clean === undefined) return Promise.reject(new TypeError("not a name"));
  const done = writes.then(async () => {
    const next = new Map(await load(path));
    if (clean === null) next.delete(key); else next.set(key, { name: clean, at: now });
    const kept = cap(next);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, `${JSON.stringify({ version: 1, names: Object.fromEntries(kept) })}\n`);
    held = kept;
    return clean;
  });
  writes = done.catch(() => {});
  return done;
}

/** Tests only: forget what is held, as a new process would. */
export function resetShellNamesForTest() {
  held = null;
  heldPath = null;
  writes = Promise.resolve();
}

const local = req => LOOPBACK.includes(req?.socket?.remoteAddress);
const refused = res => send(res, 403, { ok: false, code: "shell-local-only" });

/** GET /api/terminal/shell-names. */
export async function handleShellNames(req, res, options = {}, read = shellNames) {
  if (!terminalDeps(options).enabled()) return send(res, 404, { ok: false, error: "not_found" });
  if (!local(req) || !isAuthorizedDataRead(req)) return refused(res);
  return send(res, 200, { ok: true, names: await read() });
}

/** POST /api/terminal/shell-name `{ key, name }` → `{ ok: true, name }`; 400
 *  `bad_request` for a key or name that is not one; 500 `not_saved` when the
 *  file could not be written (the code only: never the path or the name). */
export async function handleShellNameWrite(req, res, options = {}, write = writeShellName) {
  if (!terminalDeps(options).enabled()) return send(res, 404, { ok: false, error: "not_found" });
  if (!local(req) || !isAuthorizedMutation(req)) return refused(res);
  const raw = await readBody(req, res, 4096).catch(() => null);
  let body = null;
  try { body = JSON.parse(raw ?? ""); } catch { /* answered below */ }
  if (!body || typeof body !== "object" || Array.isArray(body)) return send(res, 400, { ok: false, reason: "bad_request" });
  const name = body.name === "" ? null : body.name;
  if (typeof body.key !== "string" || !LAUNCH_KEY.test(body.key) || cleanDeckName(name) === undefined ||
      (typeof name === "string" && name.length > 2048)) {
    return send(res, 400, { ok: false, reason: "bad_request" });
  }
  try {
    return send(res, 200, { ok: true, name: await write(body.key, name) });
  } catch (err) {
    console.error(`ccdeck: a terminal name was not saved (${err?.code ?? "error"})`);
    return send(res, 500, { ok: false, reason: "not_saved" });
  }
}
