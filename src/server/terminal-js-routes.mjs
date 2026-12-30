// The JS terminal backend's seven route handlers: the deck's own tmux, asked
// from this process. TESTS ONLY.
//
//   status   is tmux here, and new enough? No paths.
//   target   can this session be attached to, and how?
//   open     attach: a ticket for the socket, or why not
//   adopt    reopen a session started outside the deck, here
//   launch   start a new agent in a deck-owned tmux session
//   end      end the agent session the deck started that holds an id, and wait for its program
//   claim    is this new Codex the one a launch started?
//
// NOT ON THE PRODUCT'S PATH. The deck serves the Command Panel only through
// the optional local engine (terminal-routes.mjs), and nothing the deck runs
// imports this file or what it reaches — terminal-bridge.mjs, tmux.mjs,
// tmux-control.mjs, terminal-target.mjs, terminal-sessions.mjs and
// tmux-download.mjs (terminal-js-offpath.test.ts walks the import graph from
// bin/deck.js and index.mjs to hold that). A test hands `jsTerminalBackend`
// to startServer as `terminal.jsBackend`; no setting, environment variable,
// flag or request can. It stays as the parity oracle the engine is checked
// against, with its tests; removing it is a separate decision.
//
// terminal-routes.mjs keeps everything HTTP in front of these: the switch
// (404), the gates, the body's cap (413) and the ticket store. Each handler
// here is handed the route's parsed question and the routes' deps.
//
// THE PAGE NEVER NAMES A PANE. It names a session — an id, a provider, a
// folder — and the server works out the rest on every request
// (terminal-target.mjs): which tmux, which pane, whether the session runs at
// all. The answer the page gets is describeTarget's one sentence; the pane,
// the socket and the tmux binary go into the ticket's binding and stay in
// this process. A forged event in the ring (POST /api/event takes no
// credential) can put a session on the board; it cannot point the panel at a
// pane, because nothing the page sends is ever used as one.
//
// ERRORS ARE SENTENCES. A refusal carries `error`, one short sentence with no
// path in it — terminal-sessions.mjs writes them that way — and the deck's
// log gets what tmux actually said. "Not attachable" is not an error: open
// answers it with HTTP 200 and `{ ok: false, target }`, a state for the panel
// to draw.
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { PRODUCT } from "./brand.mjs";
import { send } from "./http-io.mjs";
import {
  AGENTS, checkCwd, findDeckSession, findLaunchedSession, isLaunchKey, killDeckSession, labelDeckSession, launchSession,
  listDeckSessions, pruneDeadDeckSessions, resizeWrapper, resolveAgentBin,
} from "./terminal-sessions.mjs";
import { terminalBridge } from "./terminal-bridge.mjs";
import { TICKET_TTL_MS } from "./terminal-socket.mjs";
import { checkTargetQuery, describeTarget, resolveTarget } from "./terminal-target.mjs";
import { DECK_SOCKET, findTmux, ownTmuxWanted, resetTmuxCache } from "./tmux.mjs";
import { ensureManagedTmux, recentTmuxFailure, tmuxDownloadBlocked, tmuxDownloadProgress } from "./tmux-download.mjs";
import { deckDataDir } from "./deck-home.mjs";
import { statusLineFor } from "./status-line.mjs";
import { engineRefusal } from "./pro-engine-terminal.mjs";

/** Adopt's refusal while the session's own process still runs: two agents
 *  resuming one conversation would write one log from two places. The page
 *  matches on this word (terminal-api.ts STILL_RUNNING), not on a sentence. */
export const STILL_RUNNING = "still-running";

/** What claude attach may be handed. terminal-target's attachIdOf already
 *  holds the short id to this; it is asked again here because this is where
 *  the value becomes an argument, and an argument that starts with a dash is
 *  a flag. */
const ATTACH_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** How each TerminalSessionError code is answered. A caller's mistake is a
 *  400; the machine not having what it takes is a 409, a state the panel can
 *  say; tmux failing in a way it did not explain is the deck's 500. */
const SESSION_STATUS = Object.freeze({
  "bad-agent": 400, "bad-kind": 400, "bad-cwd": 400, "bad-session-id": 400, "bad-argv": 400, "bad-name": 400, "bad-options": 400, "bad-launch-key": 400,
  "agent-missing": 409, "tmux-unavailable": 409, "exists": 409,
  "tmux-failed": 500,
});

// Sessions an adopt is resuming right now. A double click must not start two
// agents on one conversation, and resolveTarget cannot see the first one
// until its tmux session exists.
const adopting = new Set();

// Launches starting right now, by the page's key for them (launchOnce).
const launching = new Map();

// The asks under a launch key whose listing of the deck's sessions is still
// out, and the launches under that key that finished meanwhile (launchOnce):
// key → { asks, finished, last }.
const looking = new Map();

/** How often the deck clears old dead sessions off its server, at most: on
 *  the first status or launch after this long. Dead panes pile up over days,
 *  not minutes, and the prune is a listing plus a kill per corpse. */
export const PRUNE_EVERY_MS = 60 * 60_000;
let lastPrune = -Infinity;

/** For tests: let the next status or launch prune again. */
export function resetPruneClock() { lastPrune = -Infinity; }

/** Start a prune of dead deck sessions if none ran for PRUNE_EVERY_MS. Not
 *  awaited: the answer the panel is waiting for never waits on cleanup. */
function maybePrune(d, tmux) {
  const now = d.now();
  if (!tmux?.ok || now - lastPrune < PRUNE_EVERY_MS) return;
  lastPrune = now;
  void Promise.resolve()
    .then(() => d.pruneDeadDeckSessions({ tmux, socket: d.deckSocket, env: d.env }))
    .catch(() => {});
}

/**
 * Everything these handlers reach outside themselves, with the real ones as
 * defaults: the platform and environment, the deck's tmux socket, tmux itself
 * and the session and target modules (the session module's launch, list, kill
 * and label). `routes` is terminal-routes' deps — the switch, the ticket store
 * and whatever stand-ins the test handed startServer as `terminal` — which win
 * over every default here.
 */
export function jsTerminalDeps(routes = {}) {
  const d = {
    platform: process.platform,
    env: process.env,
    deckSocket: DECK_SOCKET,
    findTmux: null,
    resolveTarget,
    launchSession,
    listDeckSessions,
    killDeckSession,
    labelDeckSession,
    pruneDeadDeckSessions,
    resizeWrapper,
    now: Date.now,
    claudeBin: null,
    isDir,
    home: homedir,
    ttySize: null,
    openControl: null,
    // ccdeck's own tmux, for a machine with none or one older than 3.6
    // (tmux-download.mjs).
    downloadBlocked: null,
    downloadTmux: null,
    ownTmuxWanted: null,
    downloadProgress: tmuxDownloadProgress,
    recentDownloadFailure: recentTmuxFailure,
    forgetTmux: resetTmuxCache,
    // Whether a program still runs (end's wait), and the pause between looks.
    pidAlive,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    ...(routes ?? {}),
  };
  d.downloadBlocked ??= () => tmuxDownloadBlocked({ env: d.env, platform: d.platform });
  // Into the folder tmuxCandidates looks in, which is decided by the same env.
  d.downloadTmux ??= () => ensureManagedTmux({ env: d.env, platform: d.platform, dataDir: deckDataDir(d.platform, d.env) });
  d.ownTmuxWanted ??= (found) => ownTmuxWanted(found, { env: d.env, platform: d.platform });
  d.findTmux ??= () => findTmux({ env: d.env, platform: d.platform, socket: d.deckSocket });
  d.claudeBin ??= () => resolveAgentBin("claude", { env: d.env, platform: d.platform });
  d.ttySize ??= (tty) => ttySize(tty, d.platform);
  // ccdeck's own status line for a Claude it starts or reopens (status-line.mjs).
  d.statusLineFor ??= (agent, cwd) => statusLineFor({ agent, cwd, env: d.env, platform: d.platform });
  return d;
}

/**
 * The bridge installTerminalUpgrade's `openBridge` starts for a ticket these
 * handlers minted, for `routes` (terminal-routes' deps): terminalBridge on
 * the ticket's pane, and the `claude attach` wrapper's count kept for a
 * background session's.
 */
function openBridge(routes) {
  const d = jsTerminalDeps(routes);
  return (ctx) => {
    const bridge = terminalBridge(d.openControl ? { ...ctx, open: d.openControl } : ctx);
    if (ctx.binding?.kind !== "D") return bridge;
    const gone = showWrapper(ctx.binding, d);
    return {
      ...bridge,
      closed: (...args) => {
        try { return bridge.closed(...args); } finally { gone(); }
      },
    };
  };
}

/**
 * THE WRAPPER GOES WHEN THE LAST PANEL ON IT DOES. Every view of a background
 * session shares one pty, and it takes the size of whichever `claude attach`
 * came last; a wrapper left attached went on holding the session at the
 * stage's size after the stage had closed, so the user's own `claude agents`
 * drew it for a width it did not have — words run together, lines broken
 * mid-word — until they resized their window. So a wrapper no panel shows is
 * closed, its session first put back to the size it had before a panel
 * fitted it (putBack), and the session goes back to the views still on it.
 * After a grace: a reopen closes one socket and then opens the next, and
 * should find the wrapper still there. The background session itself keeps
 * running.
 */
export const WRAPPER_GRACE_MS = 3_000;
/** The longest a closing wrapper waits for the size it put back to reach the
 *  background session: its `claude attach` passes it on when it notices. */
export const RESTORE_WAIT_MS = 2_000;
const RESTORE_POLL_MS = 100;
/** Wrapper name → how many panels show it, the close waiting to happen, and
 *  the session's size before a panel showed it: `{ tty, size }` or null. */
const wrappers = new Map();

function wrapperEntry(name) {
  let w = wrappers.get(name);
  if (!w) { w = { open: 0, timer: null, restore: null }; wrappers.set(name, w); }
  return w;
}

/** Close `binding`'s wrapper in `ms`, unless a panel shows it by then; its
 *  session's own size put back first, while its `claude attach` still runs. */
function closeWrapperIn(binding, d, ms) {
  const name = binding.target;
  const w = wrapperEntry(name);
  clearTimeout(w.timer);
  const timer = setTimeout(() => {
    // A panel back (showWrapper clears the timer) or a later close owns it now.
    const mine = () => wrappers.get(name) === w && w.open === 0 && w.timer === timer;
    if (!mine()) return;
    const kill = () => {
      if (!mine()) return;
      wrappers.delete(name);
      // Already gone, or tmux would not: the next open replaces a dead one.
      try {
        void Promise.resolve(d.killDeckSession({ tmux: binding.tmux, name, socket: binding.socket, env: d.env })).catch(() => {});
      } catch { /* see above */ }
    };
    if (!w.restore) return kill();
    void putBack(binding, d, w.restore, mine).catch(() => {}).then(kill);
  }, ms);
  timer.unref?.();
  w.timer = timer;
}

/** Keep `size`, read off a background session's terminal `tty`, to put back
 *  as wrapper `name` closes. The first reading stands while the wrapper
 *  lives, and none is taken while a panel shows it: by then a panel may have
 *  fitted the session to itself. */
function keepSize(name, tty, size) {
  if (!tty || !size) return;
  const w = wrapperEntry(name);
  if (!w.restore && w.open === 0) w.restore = { tty, size: { cols: size.cols, rows: size.rows } };
}

/**
 * Put a background session back to the size `restore` kept, through its
 * wrapper's `claude attach`, which passes the window's size on as it would a
 * terminal's. Nothing when the session reads that size already or its
 * terminal is gone. Then waits, at most RESTORE_WAIT_MS, for the session to
 * read it: killing the wrapper sooner can cut that off. Stops early once
 * `mine()` says a panel came back, which fits the session to itself again.
 */
async function putBack(binding, d, restore, mine) {
  const { cols, rows } = restore.size;
  const side = (n) => Number.isInteger(n) && n >= 1 && n <= 10_000;
  if (!side(cols) || !side(rows)) return;
  const reads = async () => {
    const now = await Promise.resolve(d.ttySize(restore.tty)).catch(() => null);
    return now ? now.cols === cols && now.rows === rows : null;
  };
  // Unreadable (null) is a terminal gone; true is a size never changed.
  if ((await reads()) !== false) return;
  const resized = await Promise.resolve(d.resizeWrapper({
    tmux: binding.tmux, name: binding.target, cols, rows, socket: binding.socket, env: d.env,
  })).catch(() => false);
  if (resized !== true) return;
  // Counted and timed both: a fake clock cannot stall it, nor a slow stty.
  const until = Date.now() + RESTORE_WAIT_MS;
  for (let i = 0; i < RESTORE_WAIT_MS / RESTORE_POLL_MS && Date.now() < until; i++) {
    await new Promise(r => setTimeout(r, RESTORE_POLL_MS).unref?.());
    if (!mine() || (await reads()) === true) return;
  }
}

/** A panel now shows `binding`'s wrapper; answers the call for when it stops. */
function showWrapper(binding, d) {
  const w = wrapperEntry(binding.target);
  clearTimeout(w.timer);
  w.timer = null;
  w.open += 1;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    w.open -= 1;
    if (w.open <= 0) closeWrapperIn(binding, d, WRAPPER_GRACE_MS);
  };
}

/** A ticket for `binding`'s wrapper was handed out: it stays while the ticket
 *  can still be redeemed, and goes after it if no panel ever opened. */
function holdWrapper(binding, d) {
  const w = wrapperEntry(binding.target);
  if (w.open === 0) closeWrapperIn(binding, d, TICKET_TTL_MS + WRAPPER_GRACE_MS);
}

/** Forget every wrapper this process was counting; for tests. */
export function resetWrappers() {
  for (const w of wrappers.values()) clearTimeout(w.timer);
  wrappers.clear();
}

/**
 * The size of the terminal at `tty`, as `stty size` reads it, or null.
 *
 * What a wrapper for a background session starts at, and what it puts back as
 * it closes: the session's own pty is at the size its viewers gave it, and a
 * `claude attach` at any other size takes it there.
 */
export function ttySize(tty, platform = process.platform) {
  return new Promise((resolve) => {
    if (!/^\/dev\/[A-Za-z0-9/]+$/.test(String(tty ?? ""))) return resolve(null);
    execFile("stty", [platform === "linux" ? "-F" : "-f", String(tty), "size"], { timeout: 1_000 }, (err, out) => {
      const m = /^(\d+) (\d+)\s*$/.exec(String(out ?? ""));
      const rows = m ? Number(m[1]) : 0, cols = m ? Number(m[2]) : 0;
      resolve(err || !rows || !cols ? null : { cols, rows });
    });
  });
}

/**
 * The tmux half of GET /api/terminal/status, from findTmux's answer: whether
 * it works, its version, and why not with the line that installs it. Never
 * the path or the raw `-V` text — the panel needs neither, and a path is a
 * fact about the machine a page has no business holding.
 */
export function tmuxStatus(found) {
  const version = Array.isArray(found?.version) ? found.version.join(".") : "";
  return {
    ok: found?.ok === true,
    ...(version ? { version } : {}),
    ...(found?.ok === true ? {} : { reason: typeof found?.reason === "string" && found.reason ? found.reason : "missing" }),
    ...(typeof found?.warning === "string" && found.warning ? { warning: found.warning } : {}),
    ...(typeof found?.install === "string" && found.install ? { install: found.install } : {}),
  };
}

/**
 * status → `{ ok: true, platform, tmux }`.
 *
 * With no usable tmux, the first ask starts fetching ccdeck's own build
 * (tmux-download.mjs) and answers `reason: "installing"`, with `progress` once
 * the download has said how far it is; the panel asks again until it is `ok`. A download that failed is answered for RETRY_AFTER_MS as
 * the plain missing or too-old state with `download: <why>`, so the panel can
 * offer the install line instead, and is tried again after that.
 *
 * With a tmux 3.2–3.5 and no own build yet (tmux.mjs ownTmuxWanted), the
 * same download starts behind an answer that says only that tmux works: the
 * panel keeps that tmux meanwhile and is told nothing of the download — no
 * "installing", and no failure, since offline the older tmux simply stays.
 * Once the build lands the remembered answer is forgotten, and findTmux moves
 * to it unless the deck's server still runs sessions under the older one.
 */
async function status(req, res, _input, routes) {
  const d = jsTerminalDeps(routes);
  const found = await d.findTmux();
  const fixable = !found?.ok && (found?.reason === "missing" || found?.reason === "too-old");
  if (fixable && !d.downloadBlocked()) {
    const failed = d.recentDownloadFailure();
    if (failed) return send(res, 200, { ok: true, platform: d.platform, tmux: { ...tmuxStatus(found), download: failed.reason } });
    // Not awaited: a download is seconds, a status is answered now. The
    // answer it remembers is forgotten when the build lands, so the next ask
    // finds it.
    void d.downloadTmux().then((r) => { if (r?.ok) d.forgetTmux(); });
    const progress = d.downloadProgress();
    return send(res, 200, { ok: true, platform: d.platform, tmux: { ok: false, reason: "installing", ...(progress ? { progress } : {}) } });
  }
  if (found?.ok === true && d.ownTmuxWanted(found) && !d.downloadBlocked() && !d.recentDownloadFailure()) {
    void d.downloadTmux().then((r) => { if (r?.ok) d.forgetTmux(); });
  }
  maybePrune(d, found);
  return send(res, 200, { ok: true, platform: d.platform, tmux: tmuxStatus(found) });
}

/** target `{ sessionId, provider, cwd }` (the query's three values) → `{ ok:
 *  true, target }`, where target is describeTarget's answer. */
async function target(req, res, query, routes) {
  const d = jsTerminalDeps(routes);
  const q = checkTargetQuery(query);
  if (!q.ok) return send(res, 400, { ok: false, error: q.error });
  const { target } = await locate(q, d);
  return send(res, 200, { ok: true, target: describeTarget(target) });
}

/**
 * claim `{ key, sessionId, provider, cwd }` → `{ ok: true,
 * claimed, target }`: whether the session runs in the pane the page launched
 * under `key` — and, when it does, that pane is labelled with its id.
 *
 * A Codex chooses its own id once it starts writing, so the launch route
 * cannot name it; the page asks this of each new Codex the board hears of
 * while the stage shows the launch (codex-launch.ts). Only the deck can tell
 * two of them apart, and it says yes or no, never which pane. The label is
 * what keeps the next launch in the same folder recognisable: an unlabelled
 * pane is one more that the next session could have begun in
 * (terminal-target's launchedCodexPane), and the stage keeps the connection
 * it has, so no open comes along to write it.
 */
async function claim(req, res, body, routes) {
  const d = jsTerminalDeps(routes);
  if (!body) return send(res, 400, { ok: false, error: "The request did not name a session." });
  if (!isLaunchKey(body.key)) return send(res, 400, { ok: false, error: "The launch's key is not one the deck can keep." });
  const q = checkTargetQuery(body);
  if (!q.ok) return send(res, 400, { ok: false, error: q.error });
  try {
    const { tmux, target } = await locate(q, d);
    const claimed = target.kind === "A" && target.launchKey === body.key;
    if (claimed) await learn(target, tmux, d);
    return send(res, 200, { ok: true, claimed, target: describeTarget(target) });
  } catch (err) {
    return sessionFailure(res, err);
  }
}

/**
 * open `{ sessionId, provider, cwd }`.
 *
 * A session in a deck pane (A) or in the user's own tmux (B) is answered with
 * a ticket for that pane. A Claude background session (D) is reached through
 * a deck pane running `claude attach` — the live one for that session when
 * there is one, else a new one — and the ticket is for that pane. Anything
 * else is `{ ok: false, target }` with HTTP 200: not attachable is a state.
 */
async function open(req, res, body, routes) {
  const d = jsTerminalDeps(routes);
  if (!body) return send(res, 400, { ok: false, error: "The request did not name a session." });
  const q = checkTargetQuery(body);
  if (!q.ok) return send(res, 400, { ok: false, error: q.error });
  try {
    const { tmux, target } = await locate(q, d);
    let binding;
    if (target.kind === "A") {
      await learn(target, tmux, d);
      binding = { kind: "A", socket: target.socket, target: target.name, pane: target.pane, ignoreSize: false };
    } else if (target.kind === "B") {
      // The user's own tmux: their terminal owns the pane's size, and the
      // panel joins it at that size rather than resizing it under them.
      binding = { kind: "B", socket: target.socket, target: target.pane, pane: target.pane, ignoreSize: true };
    } else if (target.kind === "D") {
      // Fitted to the panel, which is usually the session's only view. Every
      // view shares one pty, at the size of the `claude attach` that came
      // last, so the size it had before is kept and put back as the wrapper
      // closes: a terminal attached beside the panel gets its own size back
      // (see WRAPPER_GRACE_MS).
      const tty = typeof target.tty === "string" ? target.tty : "";
      const size = await sessionSize(tty, d);
      const wrapper = target.wrapper ?? await attachWrapper(q, target, tmux, d, size);
      keepSize(wrapper.name, tty, size);
      binding = { kind: "D", socket: d.deckSocket, target: wrapper.name, pane: wrapper.pane, ignoreSize: false };
    } else if (target.kind === "gone" && target.deadSessions?.length) {
      // An ended session whose deck pane is still there under remain-on-exit:
      // its last frame is the most useful thing the stage can show, so the
      // panel attaches to that pane and the bridge seeds it and says `ended`
      // at once — the frozen frame with "Reopen here" under it, instead of a
      // sentence over an empty stage. The newest pane is the latest word on
      // the conversation. Read-only, because nothing typed reaches a dead
      // pane; at the pane's own size, because resizing it would only cut the
      // frame it kept.
      const newest = target.deadSessions[target.deadSessions.length - 1];
      binding = { kind: "A", socket: d.deckSocket, target: newest, ignoreSize: true, readOnly: true };
    } else {
      return send(res, 200, { ok: false, target: describeTarget(target) });
    }
    const ticket = mint(d, req, tmux, binding);
    if (binding.kind === "D") holdWrapper({ ...binding, tmux }, d);
    return send(res, 200, { ok: true, ticket, target: describeTarget(target) });
  } catch (err) {
    return sessionFailure(res, err);
  }
}

/**
 * adopt `{ sessionId, provider, cwd }`: reopen a session
 * that ended, or that was started outside the deck and has since stopped, in
 * a deck pane with `--resume` (Claude) or `resume` (Codex).
 *
 * Refused with 409 `still-running` while any process still holds the session
 * — the C case, but also A, B and D, which a panel that raced the session's
 * own start could ask about. The check is terminal-target's, with the blind
 * spot its header names: an idle plain `codex` outside the deck holds nothing
 * this can see, and reads as ended.
 *
 * The dead deck panes the session left behind are closed first (clearDead):
 * the reopened session is the one the panel shows from now on.
 */
async function adopt(req, res, body, routes) {
  const d = jsTerminalDeps(routes);
  if (!body) return send(res, 400, { ok: false, error: "The request did not name a session." });
  const q = checkTargetQuery(body);
  if (!q.ok) return send(res, 400, { ok: false, error: q.error });
  if (!q.cwd) return send(res, 400, { ok: false, error: "The project folder has to be a full path." });
  if (adopting.has(q.sessionId)) return send(res, 409, { ok: false, error: "This session is already being reopened." });
  adopting.add(q.sessionId);
  try {
    const { tmux, target } = await locate(q, d);
    if (["A", "B", "C", "D"].includes(target.kind)) return send(res, 409, { ok: false, error: STILL_RUNNING });
    if (target.kind !== "gone" || !target.adoptable) {
      const said = describeTarget(target);
      return send(res, 409, { ok: false, error: said.label, ...(said.install ? { install: said.install } : {}) });
    }
    await clearDead(target, tmux, d);
    const started = await d.launchSession({
      tmux, agent: q.provider, kind: "resume", sessionId: q.sessionId, cwd: q.cwd,
      // At the panel's size and in its colours from its first frame (see
      // the launch below).
      cols: body.cols, rows: body.rows, colours: body.colours ?? null,
      socket: d.deckSocket, env: d.env, platform: d.platform,
      statusLine: await d.statusLineFor(q.provider, q.cwd),
      // A reopen's one option: a permission mode, or skipped checks (the
      // route has refused a model and a worktree already).
      options: body.options ?? null,
    });
    const opened = { kind: "A", socket: d.deckSocket, pane: started.pane, name: started.name };
    const ticket = mint(d, req, tmux, { kind: "A", socket: d.deckSocket, target: started.name, pane: started.pane, ignoreSize: false });
    return send(res, 200, { ok: true, ticket, target: describeTarget(opened) });
  } catch (err) {
    return sessionFailure(res, err);
  } finally {
    adopting.delete(q.sessionId);
  }
}

/** How long an end waits for the program of the session it killed to exit. */
export const END_WAIT_MS = 2_000;
const END_POLL_MS = 50;

/** Whether process `pid` still runs: signal 0 only asks. A process of another
 *  user (EPERM) is alive; none at all (ESRCH) is gone. */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

/**
 * end `{ sessionId }` → `{ ok: true, ended: true }` (CCD-43), as engine 0.1.25
 * does on tmux: ends the live launch or reopen of a Claude or Codex in the
 * deck's own session list that holds that id — never an attach wrapper, never a
 * dead pane — by killing its tmux session, then waits up to END_WAIT_MS for its
 * program to exit, so the conversation is free to reopen. None: 409
 * `no-console`. A badly shaped id: 400 `bad-session-id`. Anything else (a plain
 * shell's name) is not this backend's: it has no shells, and answers what an
 * engine without a session host does. The route has held the asker already.
 */
async function end(req, res, body, routes) {
  const d = jsTerminalDeps(routes);
  if (!body || !Object.hasOwn(body, "sessionId")) {
    const { status, body: refusal } = engineRefusal("no-terminal");
    return send(res, status, refusal);
  }
  if (typeof body.sessionId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.sessionId)) {
    return send(res, 400, { ok: false, code: "bad-session-id", error: "That is not a session id." });
  }
  const none = () => send(res, 409, { ok: false, code: "no-console", error: "No session the deck started holds that conversation." });
  const want = body.sessionId.toLowerCase();
  try {
    const tmux = await d.findTmux();
    const list = tmux?.ok ? await d.listDeckSessions({ tmux, socket: d.deckSocket, env: d.env }) : [];
    const mine = list.find((s) => !s.dead && (s.kind === "launch" || s.kind === "resume") && String(s.sessionId).toLowerCase() === want);
    if (!mine) return none();
    if (!(await d.killDeckSession({ tmux, name: mine.name, socket: d.deckSocket, env: d.env }))) return none();
    if (Number.isInteger(mine.panePid)) {
      for (let waited = 0; waited < END_WAIT_MS && await d.pidAlive(mine.panePid); waited += END_POLL_MS) {
        await d.sleep(END_POLL_MS);
      }
    }
    return send(res, 200, { ok: true, ended: true });
  } catch (err) {
    return sessionFailure(res, err);
  }
}

/**
 * launch `{ agent, cwd }` → `{ ok: true, sessionId, name,
 * ticket }`: a new Claude or Codex in a deck-owned tmux session, and a ticket
 * to attach to it. `sessionId` is the id the new Claude was told to use, or ""
 * for Codex, which chooses its own once it starts writing. An optional `key`,
 * the page's name for this launch, makes asking again safe (launchOnce).
 */
async function launch(req, res, body, routes) {
  const d = jsTerminalDeps(routes);
  if (!body) return send(res, 400, { ok: false, error: "The request did not say what to start." });
  if (!AGENTS.includes(body.agent)) {
    return send(res, 400, { ok: false, error: "The deck can start Claude or Codex sessions only." });
  }
  if (body.key !== undefined && !isLaunchKey(body.key)) {
    return send(res, 400, { ok: false, error: "The launch's key is not one the deck can keep." });
  }
  try {
    // The folder before tmux: "that folder does not exist" is the answer a
    // person can act on, whether or not tmux is installed.
    await checkCwd(body.cwd);
    const tmux = await d.findTmux();
    if (!tmux?.ok) {
      const said = describeTarget({ kind: "unsupported", reason: tmux?.reason || "missing", install: tmux?.install });
      return send(res, 409, { ok: false, error: said.label, ...(said.install ? { install: said.install } : {}) });
    }
    const key = body.key ?? "";
    const statusLine = await d.statusLineFor(body.agent, body.cwd);
    const started = await launchOnce(d, tmux, key, () => d.launchSession({
      statusLine,
      tmux, agent: body.agent, cwd: body.cwd, socket: d.deckSocket, env: d.env, platform: d.platform,
      // The panel's size, so the agent draws its first screen at the size it
      // is shown at. Started at the fallback instead, Claude Code drew its
      // banner, was resized the moment the panel attached, and drew it again:
      // every launched session began with the header twice in its scrollback.
      // clampSize holds whatever arrives to a sane terminal.
      cols: body.cols, rows: body.rows,
      // And in its colours, so a program asking its terminal's background at
      // its first frame is told the deck's (terminal-sessions.mjs).
      colours: body.colours ?? null,
      options: body.options ?? null,
      ...(key ? { launchKey: key } : {}),
    }));
    const ticket = mint(d, req, tmux, { kind: "A", socket: d.deckSocket, target: started.name, pane: started.pane, ignoreSize: false });
    maybePrune(d, tmux);
    return send(res, 200, { ok: true, sessionId: started.sessionId ?? "", name: started.name, ticket });
  } catch (err) {
    return sessionFailure(res, err);
  }
}

/**
 * What a launch named `key` started, starting it with `start` only if nothing
 * has yet. A launch whose answer never reached the page — the deck restarting
 * under it, a connection dropped — leaves an agent running behind an error,
 * and Try again asks with the same key: started again, a second agent opened
 * in the same folder. The key is on the session's labels, so a restarted deck
 * finds it there; a launch still on its way here is waited for, since tmux
 * may not have labelled its session yet. No key, no lookup: every launch new.
 *
 * ONE AGENT PER KEY, ALSO AT A DOUBLE CLICK. Each ask reads the deck's
 * sessions first and looks for a launch under way after, so a launch that
 * finishes while an ask's listing is out can be in neither: the listing was
 * read before its session was made, and it is no longer under way. Starting
 * one there was a second agent. That ask answers the outcome of the launch
 * that finished meanwhile (the newest, if more than one did), a failure as
 * well, which is what it would have answered had its listing come back a
 * moment sooner. An ask whose listing began after a launch's answer is not
 * handed that launch: a failure is still tried again, and a success is in its
 * listing. The engine's own launch answers the same.
 */
async function launchOnce(d, tmux, key, start) {
  if (!key) return start();
  const look = looking.get(key) ?? { asks: 0, finished: 0, last: null };
  looking.set(key, look);
  look.asks += 1;
  const seen = look.finished;
  let list = [];
  try {
    list = await d.listDeckSessions({ tmux, socket: d.deckSocket, env: d.env });
  } catch { /* the launch says what is wrong */ } finally {
    look.asks -= 1;
    if (look.asks === 0 && looking.get(key) === look) looking.delete(key);
  }
  const found = findLaunchedSession(list, key);
  if (found) return { name: found.name, sessionId: found.sessionId, pane: found.pane };
  // After the listing, not before: one started while it was being read is
  // not in it.
  const running = launching.get(key);
  if (running) return running;
  if (look.finished > seen) return look.last;
  const started = start();
  launching.set(key, started);
  // Forgotten before the answer, so an ask after it starts afresh; the asks
  // still reading the sessions keep it, since what they read cannot have it.
  const done = () => {
    if (launching.get(key) === started) launching.delete(key);
    const still = looking.get(key);
    if (still) { still.finished += 1; still.last = started; }
  };
  started.then(done, done);
  return started;
}

// ---------------------------------------------------------------------------

/** Find tmux, then the session. The deck's own sessions are listed on the
 *  socket the deps name, so the suite's private server stands in for the
 *  product's everywhere at once. */
async function locate(q, d) {
  const tmux = await d.findTmux();
  const target = await d.resolveTarget(q, {
    platform: d.platform,
    tmux,
    deckSocket: d.deckSocket,
    listDeckSessions: () => d.listDeckSessions({ tmux, socket: d.deckSocket, env: d.env }),
  });
  return { tmux, target };
}

/** A ticket for `binding`, with the tmux that found the pane and the page's
 *  own origin added — the socket must be opened by the page that asked. */
function mint(d, req, tmux, binding) {
  const origin = pageOrigin(req);
  return d.tickets.mint({ ...binding, tmux: tmux?.path, ...(origin ? { origin } : {}) });
}

function pageOrigin(req) {
  return typeof req?.headers?.origin === "string" ? req.headers.origin.trim().toLowerCase() : "";
}

/**
 * Write the id a deck pane was just recognised by into its `@ccdeck-session`
 * (terminal-target's `learnedId`): a Codex the deck launched, found by the
 * rollout its process holds open because its label was still empty. Once
 * written, the next lookup of that session is the listing alone instead of a
 * walk over every process on the machine.
 *
 * On the attach, not on GET /api/terminal/target, so the read stays a read.
 * And never the reason an attach fails: the label is a shortcut for the next
 * lookup, and a tmux that cannot set it now is asked again on the next open.
 */
async function learn(target, tmux, d) {
  if (!target.learnedId) return;
  try {
    await d.labelDeckSession({ tmux, name: target.name, sessionId: target.learnedId, socket: d.deckSocket, env: d.env });
  } catch { /* see above: a missed label costs one more process walk, no more */ }
}

/**
 * Close the dead deck panes an ended session left behind (terminal-target's
 * `deadSessions`), before it is reopened in a new one.
 *
 * remain-on-exit keeps a pane for its last frame, and every reopen would
 * otherwise add one more to the deck's server for good: once the session runs
 * again, nothing can show the old frame. killDeckSession refuses any name the
 * deck did not give, and these names came from the deck's own listing. A pane
 * that will not close is left where it is — the reopen is what was asked for,
 * and the next one tries again.
 */
async function clearDead(target, tmux, d) {
  for (const name of target.deadSessions ?? []) {
    try {
      await d.killDeckSession({ tmux, name, socket: d.deckSocket, env: d.env });
    } catch { /* see above */ }
  }
}

/**
 * The deck pane that runs `claude attach` for a background session: a new one,
 * or — when its name is taken because one is already there — that one if it is
 * alive, else a fresh one in place of the dead. One wrapper per session, by
 * name (terminal-sessions' deckSessionName), so two panels on one background
 * session share a pane instead of running two attaches. Started at `size`,
 * the session's own (sessionSize), so that starting it moves nothing.
 */
async function attachWrapper(q, target, tmux, d, size) {
  const bin = d.claudeBin();
  if (!bin) {
    const err = new Error("Claude Code is not installed on this machine.");
    err.code = "agent-missing";
    throw err;
  }
  // The short id terminal-target found, which is what `claude attach` takes.
  const attachId = ATTACH_ID.test(String(target.attachId ?? "")) ? target.attachId : q.sessionId.slice(0, 8);
  // Unread, tmux's default.
  const launch = () => d.launchSession({
    tmux, agent: "claude", kind: "attach", sessionId: q.sessionId, cwd: wrapperCwd(q, d),
    argv: [bin, "attach", attachId], socket: d.deckSocket, env: d.env, platform: d.platform,
    ...(size ? { cols: size.cols, rows: size.rows } : {}),
  });
  try {
    return await launch();
  } catch (err) {
    if (err?.code !== "exists") throw err;
    const list = await d.listDeckSessions({ tmux, socket: d.deckSocket, env: d.env });
    const found = findDeckSession(list, q.sessionId, { kinds: ["attach"] });
    if (!found) throw err;
    if (!found.dead) return { name: found.name, pane: found.pane };
    // A wrapper whose `claude attach` has exited is only a frozen frame of a
    // session that is still running elsewhere; it is replaced, not reused.
    await d.killDeckSession({ tmux, name: found.name, socket: d.deckSocket, env: d.env });
    return await launch();
  }
}

/** A background session's size as its terminal `tty` reads it, or null when
 *  there is no terminal or it cannot be read. */
async function sessionSize(tty, d) {
  if (!tty) return null;
  try { return (await d.ttySize(tty)) ?? null; } catch { return null; }
}

/** Where the attach wrapper starts. `claude attach` does not care, so the
 *  session's own folder when it is still there, else the home directory. */
function wrapperCwd(q, d) {
  return q.cwd && d.isDir(q.cwd) ? q.cwd : d.home();
}

function isDir(path) {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

/** A TerminalSessionError answered as its sentence; anything else is not a
 *  state of the machine and goes on to `guard`'s 500. tmux's own words go to
 *  the deck's log, never to the page. */
/** What tmux's stderr means for the person, for the failures with a fix they
 *  can make; null for the rest. Never a path. */
export function tmuxFailureHint(stderr) {
  const t = String(stderr ?? "");
  if (/File name too long|ENAMETOOLONG/i.test(t)) return "The path to tmux's socket is too long here. Point TMUX_TMPDIR at a shorter folder and restart the deck.";
  if (/protocol version mismatch/i.test(t)) return "Another version of tmux is already running the deck's sessions. Restarting the deck after they end fixes it.";
  if (/No space left on device/i.test(t)) return "The disk is full, so tmux could not write its socket.";
  if (/Permission denied|EACCES/i.test(t)) return "tmux may not write its socket folder. Check the permissions of TMUX_TMPDIR, or /tmp.";
  return null;
}

function sessionFailure(res, err) {
  const status = typeof err?.code === "string" ? SESSION_STATUS[err.code] : undefined;
  if (!status) throw err;
  if (err.detail) console.error(`${PRODUCT}: terminal: ${err.message} (${err.detail})`);
  // tmux's own words stay in the deck's log — they carry paths, and nothing a
  // route here answers does — but the reasons a person can act on are named:
  // "tmux could not start the session" alone left "File name too long" (a
  // socket folder past the limit) in a log the reader never opens.
  const hint = typeof err.detail === "string" ? tmuxFailureHint(err.detail) : null;
  return send(res, status, { ok: false, error: err.message, code: err.code, ...(hint ? { hint } : {}) });
}

/**
 * The JS backend as a test hands it to startServer, `terminal.jsBackend`:
 * terminal-routes.mjs asks each route of it with `(req, res, question,
 * routes)` in place of the engine, and the upgrade takes its bridge for the
 * tickets it minted (`openBridge(routes)`).
 */
export const jsTerminalBackend = Object.freeze({ status, target, claim, open, adopt, launch, end, openBridge });
