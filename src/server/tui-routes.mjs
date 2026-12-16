// The two routes `ccdeck tui`'s Sessions tab asks the deck: which deck
// sessions run on this machine, and end one.
//
// WHY THE DECK ANSWERS. The terminal TUI attaches to a session with the
// tmux client itself, so it needs two facts only the deck knows: which tmux
// binary the deck runs (findTmux: the user's, or ccdeck's own build) and the
// absolute path of the socket behind `-L ccdeck`. Guessing either would
// attach to the wrong server or to none. The socket path is read from tmux
// itself (`#{socket_path}`), never composed from a uid and a temp dir.
//
// WHICH TMUX, WITHOUT THE JS BACKEND. The engine runs the deck's tmux and its
// status names only the version, and tmux.mjs is the JS backend's, off the
// product's path (terminal-js-offpath.test.ts). So the places a tmux can be
// are looked at here: CCDECK_TMUX, ccdeck's own download (tmux-download.mjs,
// the one file of that path the product reaches), PATH and the usual
// folders. The first one that the deck's server answers is the one: a client
// the server talks to can attach to it too.
//
// LOCAL ONLY, AND NOT A PAGE'S. The rows name folders and the end route
// stops somebody's work, so both are held to what a plain shell's routes are
// (terminal-routes.mjs shellRefusal): a loopback peer that holds the deck's
// token. A browser is refused even with the token: the TUI sends no Origin
// and no Sec-Fetch-Site, and a page has no business here.
import { readBody, send } from "./http-io.mjs";
import { presentsDeckToken } from "./request-gates.mjs";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { deckDataDir } from "./deck-home.mjs";
import { pathLookup } from "./exec-spec.mjs";
import { managedTmuxPath } from "./tmux-download.mjs";
import { heldSessions } from "./tui-holds.mjs";
import { endConsoleThroughEngine } from "./terminal-routes.mjs";

const LOOPBACK = Object.freeze(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
/** The sessions the TUI lists: Claude, Codex and plain terminals, and the
 *  `att` wrappers the deck runs `claude attach` in for a Claude background
 *  session, so the TUI can find the one it just opened (kind "attach"). */
const LISTED = /^ccdeck-(?:claude|codex|shell|att)-[0-9a-f]{8}$/;
/** The sessions the TUI may end. Shells keep /api/terminal/end. An `att`
 *  wrapper is not ended here: the background session behind it is the
 *  person's, and the GUI has no end on it either — its wrapper closes itself
 *  once no view shows it (terminal-js-routes.mjs closeWrapperIn). */
const ENDABLE = /^ccdeck-(?:claude|codex)-[0-9a-f]{8}$/;
const BODY_LIMIT = 4_000;
/** The deck's tmux server: `-L ccdeck`, as the engine starts it. */
const DECK_SOCKET = Object.freeze({ name: "ccdeck" });
const TMUX_ENV = "CCDECK_TMUX";
const KNOWN_PLACES = ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"];
const NO_SERVER = /no server running|error connecting to|^no sessions/im;
const GONE = /can't find session|no such session/i;

/** Free text (the folder) goes last so a tab inside it cannot shift a column.
 *  The pane's pid is read for tui-holds.mjs and never sent. */
const FORMAT = [
  "#{session_name}", "#{session_created}", "#{session_attached}", "#{pane_dead}",
  "#{@ccdeck-agent}", "#{@ccdeck-session}", "#{socket_path}", "#{pane_pid}", "#{@ccdeck-cwd}",
].join("\t");

const LOCAL_ONLY = "Sessions are listed to this computer's own ccdeck tui only.";

/** Null when the caller may go on, else `{ status, body }` to answer. */
export function tuiRefusal(req) {
  const h = req?.headers ?? {};
  const local = LOOPBACK.includes(req?.socket?.remoteAddress);
  const browser = h.origin !== undefined || h["sec-fetch-site"] !== undefined;
  if (local && !browser && presentsDeckToken(h)) return null;
  return { status: 403, body: { ok: false, error: LOCAL_ONLY, code: "tui-local-only" } };
}

/** The tmux binaries there are, in the order to try them. Pure but for `exists`. */
export function tuiTmuxCandidates({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const out = [];
  const add = (p) => { if (typeof p === "string" && p && !out.includes(p) && exists(p)) out.push(p); };
  add(env[TMUX_ENV]);
  add(managedTmuxPath(deckDataDir(platform, env)));
  add(pathLookup("tmux", platform, { pathEnv: env.PATH ?? env.Path ?? "", exists }));
  for (const p of KNOWN_PLACES) add(p);
  return out;
}

async function findDeckTmux({ env, platform }) {
  const paths = tuiTmuxCandidates({ env, platform });
  return paths.length ? { ok: true, paths } : { ok: false, reason: "missing" };
}

/** The tmux binaries to try, or why there is none. */
async function resolveTmux({ find, platform, socket, env }) {
  if (platform === "win32") return { ok: false, reason: "windows" };
  const found = await find({ env, platform, socket });
  if (!found?.ok) return { ok: false, reason: found?.reason ?? "missing" };
  const paths = Array.isArray(found.paths) ? found.paths : [found.path];
  return { ok: true, paths: paths.filter(Boolean) };
}

/** tmux's own environment, without the marks of a tmux this deck may run in. */
function tmuxEnv(env) {
  const out = { ...env };
  delete out.TMUX;
  delete out.TMUX_PANE;
  return out;
}

/** One tmux command against the deck's server: `{ ok, stdout, stderr }`.
 *  -u, as every other tmux the deck runs (tmux.mjs tmuxCommand): without it a
 *  deck started with LC_ALL=C or no locale at all (cron, Docker, an SSH that
 *  sends C) gets every tab of a -F list written as "_", and no line parses. */
function runDeckTmux(path, socket, args, { env = process.env, timeoutMs = 3000 } = {}) {
  const flags = ["-u", ...(socket?.path ? ["-S", socket.path] : ["-L", socket?.name ?? DECK_SOCKET.name])];
  return new Promise((done) => {
    execFile(path, [...flags, ...args], { env: tmuxEnv(env), timeout: timeoutMs, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      done({ ok: !err, stdout: String(stdout ?? ""), stderr: String(stderr ?? err?.message ?? "") });
    });
  });
}

const noServer = (stderr) => NO_SERVER.test(String(stderr ?? ""));

/**
 * The rows of a `list-panes -a -F FORMAT` listing, and the socket path tmux
 * reported. Pure. A session with several panes is its first.
 */
export function parseTuiPanes(stdout) {
  const sessions = [];
  const seen = new Set();
  let socket = null;
  for (const line of String(stdout ?? "").split("\n")) {
    const f = line.split("\t");
    if (f.length < 9) continue;
    const [name, created, attached, dead, agent, sessionId, sock, pid] = f;
    if (!socket && sock) socket = sock;
    if (!LISTED.test(name) || seen.has(name)) continue;
    seen.add(name);
    const made = Number(created);
    sessions.push({
      name, agent, sessionId,
      ...(name.startsWith("ccdeck-att-") ? { kind: "attach" } : {}),
      cwd: f.slice(8).join("\t"),
      created: created !== "" && Number.isFinite(made) ? made * 1000 : null,
      dead: dead === "1",
      attached: Number(attached) || 0,
      panePid: /^\d+$/.test(pid) ? Number(pid) : null,
    });
  }
  return { sessions, socket };
}

function deps(options = {}) {
  return {
    find: options.findTmux ?? findDeckTmux,
    run: options.run ?? runDeckTmux,
    platform: options.platform ?? process.platform,
    socket: options.socket ?? DECK_SOCKET,
    env: options.env ?? process.env,
    holds: options.holds ?? heldSessions,
    holdsBudgetMs: options.holdsBudgetMs ?? HOLDS_BUDGET_MS,
  };
}

/** GET /api/tui/sessions → `{ ok, platform, tmux: { path, socket } | null,
 *  reason?, sessions: [{ name, agent, sessionId, holds?, cwd, created, dead, attached }] }`.
 *  `holds` is the Claude session a live pane's process holds now, where that
 *  is known and is not the pane's own label: after a /clear (tui-holds.mjs). */
export async function handleTuiSessions(req, res, options) {
  const refused = tuiRefusal(req);
  if (refused) return send(res, refused.status, refused.body);
  const d = deps(options);
  const base = { ok: true, platform: d.platform };
  const t = await resolveTmux(d);
  if (!t.ok) return send(res, 200, { ...base, tmux: null, reason: t.reason, sessions: [] });
  // The first tmux the server answers; "no server" from one is the same from all.
  let failed = false;
  for (const path of t.paths) {
    const r = await d.run(path, d.socket, ["list-panes", "-a", "-F", FORMAT], { env: d.env });
    if (!r.ok && noServer(r.stderr)) return send(res, 200, { ...base, tmux: null, reason: "no-server", sessions: [] });
    if (!r.ok) { failed = true; continue; }
    const { sessions, socket } = parseTuiPanes(r.stdout);
    // Lines that do not read as the list are not "no server": a server that
    // answered is up, and saying so apart keeps the cause findable.
    if (!socket) return send(res, 200, { ...base, tmux: null, reason: r.stdout.trim() ? "unread" : "no-server", sessions: [] });
    return send(res, 200, { ...base, tmux: { path, socket }, sessions: await withHolds(sessions, d) });
  }
  return send(res, 200, { ...base, tmux: null, reason: failed ? "tmux-failed" : "missing", sessions: [] });
}

/** How long the list waits for `holds`. Off Linux it reads the process table
 *  with `ps` (3 s at most); a client asks the list every 400 ms while it opens
 *  a session and gives each reading 5 s, so a slow `ps` must cost the field,
 *  never the reading. */
export const HOLDS_BUDGET_MS = 1_500;

/** The rows as sent: each live Claude pane with the session it holds now,
 *  where that differs from its label, and no pid. A lookup that fails or
 *  takes longer than its budget costs the field, never the list. */
async function withHolds(sessions, d) {
  let held = new Map();
  if (sessions.some((s) => s.agent === "claude" && !s.dead && s.kind !== "attach")) {
    let timer;
    const late = new Promise((done) => { timer = setTimeout(() => done(null), d.holdsBudgetMs); timer.unref?.(); });
    try {
      held = (await Promise.race([Promise.resolve(d.holds(sessions.filter((s) => s.agent === "claude"), { platform: d.platform })), late])) ?? new Map();
    } catch { held = new Map(); } finally { clearTimeout(timer); }
  }
  return sessions.map(({ panePid: _pid, ...s }) => {
    const now = held.get(s.name);
    return typeof now === "string" && now && now.toLowerCase() !== String(s.sessionId ?? "").toLowerCase() ? { ...s, holds: now } : s;
  });
}

/** POST /api/tui/end `{ name }` → `{ ok: true, ended }`; `ended: false` when
 *  the session is gone already. */
export async function handleTuiEnd(req, res, options) {
  const refused = tuiRefusal(req);
  if (refused) return send(res, refused.status, refused.body);
  let body = null;
  try { body = JSON.parse(await readBody(req, res, BODY_LIMIT)); } catch { /* answered below */ }
  if (res.headersSent) return;
  const d0 = deps(options);
  const viaEngine = d0.platform === "win32" || body?.via === "engine";
  const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  // Where the panes are the engine's an agent is ended by its session id, which the engine matches to its
  // own live console: nothing here learns or guesses a console's name.
  if (viaEngine && body?.sessionId !== undefined && body?.sessionId !== null) {
    if (typeof body.sessionId !== "string" || !SESSION_ID.test(body.sessionId)) {
      return send(res, 400, { ok: false, error: "That is not a session id.", code: "bad-session-id" });
    }
    return endInEngine(res, { sessionId: body.sessionId.toLowerCase() }, options?.terminal);
  }
  const name = body?.name;
  if (typeof name !== "string" || !ENDABLE.test(name)) {
    return send(res, 400, { ok: false, error: "That is not the name of a Claude or Codex session the deck started.", code: "bad-name" });
  }
  const d = deps(options);
  // No tmux to end it in (Windows, or a client whose panes are the engine's:
  // `via: "engine"`): the engine's own end, for the console's name.
  if (viaEngine) return endInEngine(res, { name }, options?.terminal);
  const t = await resolveTmux(d);
  if (!t.ok) return send(res, 200, { ok: true, ended: false });
  for (const path of t.paths) {
    const r = await d.run(path, d.socket, ["kill-session", "-t", `=${name}`], { env: d.env });
    if (r.ok) return send(res, 200, { ok: true, ended: true });
    if (noServer(r.stderr) || GONE.test(r.stderr)) return send(res, 200, { ok: true, ended: false });
  }
  return send(res, 500, { ok: false, error: "tmux could not end the session.", code: "tmux-failed" });
}

/** The engine's end for an agent console: `{ ok: true, ended }`, or why not. A
 *  console an engine older than 0.1.17 does not know answers `bad-name`, which
 *  is said as its own code so the screen can say it plainly. */
async function endInEngine(res, question, terminal) {
  const said = await endConsoleThroughEngine(question, terminal);
  const b = said.body && typeof said.body === "object" ? said.body : {};
  if (said.status === 200 && b.ok === true) return send(res, 200, { ok: true, ended: b.ended === true });
  if (b.code === "no-console") {
    return send(res, 409, { ok: false, code: "no-console", error: "No terminal the deck started holds that session." });
  }
  if (b.code === "bad-name") {
    return send(res, 409, { ok: false, code: "engine-cannot-end", error: "The engine here ends terminals only, not Claude or Codex sessions." });
  }
  return send(res, said.status >= 400 ? said.status : 500, b.ok === false ? b : { ok: false, error: "The engine could not end the session.", code: "end-failed" });
}
