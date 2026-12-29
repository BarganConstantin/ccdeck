// agent-dag server: HTTP ingest + SSE broadcast + static file serving.
// This file is the startup and the route table; the handlers, and the state
// they share, live in the modules imported below.
// Pure Node HTTP server, zero deps. Nothing in this file talks to anything but
// 127.0.0.1 clients. It used to import `request` for challengeDeck, which asks
// another deck's port to prove it is the deck its discovery record describes;
// that moved to deck-probe.mjs, and the client half went with it.
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
// Moved out to a leaf so that a one-shot `ccdeck --stop`, the boot-path module
// that finds a running deck, and the tests that pin the handshake against
// hook/hook.js can all ask these questions without importing this file and
// arming everything in it. Re-exported below under the names they have always
// had — see src/server/deck-probe.mjs.
import { challengeDeck, challengeProof, isProcessAlive } from "./deck-probe.mjs";
// The three this file's own callers and tests already name. `sameProof` and the
// challenge deadline stay private to the leaf: they were private here too, and
// re-exporting them would be inventing API on the way out of a move.
export { challengeDeck, challengeProof, isProcessAlive };
// The gates in front of the route table — see src/server/request-gates.mjs,
// which also holds the per-process token the strictest of them checks.
import {
  OPEN_MUTATIONS, isAuthorizedDataRead, isAuthorizedMutation, isGuardedRead, isTrustedMutation, isTrustedRead, presentsDeckToken,
} from "./request-gates.mjs";
import { trafficCapture } from "./traffic-radar-capture.mjs";
import { trafficRadar } from "./traffic-radar.mjs";
import { handleTrafficCapture, isAuthorizedTrafficIngest } from "./traffic-radar-routes.mjs";
import { CLAUDE_SETTINGS_ROUTE, handleClaudeSettings } from "./claude-settings-routes.mjs";
// How much the event ring may hold and what one event is charged against it —
// see ring-bounds.mjs. The four it exported from this file, it still exports.
export { MAX_BUFFER, MAX_BUFFER_CHARS, MAX_RING_ENTRIES, payloadChars } from "./ring-bounds.mjs";
// The ring itself — what it holds, how it numbers them, and the eviction that
// keeps those bounds — private behind its operations. See event-ring.mjs.
import { eventsSince } from "./event-ring.mjs";
// The same ring folded to one row per session, for `ccdeck sessions` (#2183).
import { summarizeSessions } from "./session-summary.mjs";
// Exported from this file before they moved, and still.
export { eventBufferStats, eventsSince } from "./event-ring.mjs";
// The one door every event comes through, and what it does to each on the way
// in — see event-pipeline.mjs. Imported for its effect as well as through the
// routes below: it connects pushEvent to event-sink.mjs as it loads, and the
// boot replay pushes through that sink before any route has run.
import { pushEvent } from "./event-pipeline.mjs";
import { stopCodexEnrichment } from "./codex-enrichment.mjs";
// POST /api/event, GET /events and GET /api/events — see event-routes.mjs.
import { handleEventIngest, handleSse, writeJsonArray } from "./event-routes.mjs";
// Exported from this file before it moved, and still.
export { writeJsonArray };
// GET and POST /api/clear — see clear-route.mjs.
import { handleClear, handleClearPreview } from "./clear-route.mjs";
// GET /api/health — see health-route.mjs.
import { handleHealth } from "./health-route.mjs";
// GET /api/hook-challenge, and the token it proves knowledge of — see
// hook-challenge.mjs. hookToken was exported from this file before it moved,
// and still is.
import { handleHookChallenge, hookToken } from "./hook-challenge.mjs";
export { hookToken };
// The discovery records of decks that have died, swept once at boot — see
// stale-discovery.mjs.
import { sweepStaleDiscovery } from "./stale-discovery.mjs";
// Which tree this deck captures and which CLIs it watches, set once below —
// see deck-scope.mjs.
import { deckProviders, deckWorkspace, setDeckScope } from "./deck-scope.mjs";
// The SSE subscribers — pages and the desktop app's tray connections — and the
// backpressure every frame to them is written under; see sse-clients.mjs.
// These two were exported from this file before they moved, and still are.
export { MAX_CLIENT_BUFFER_BYTES, queuedBytes } from "./sse-clients.mjs";
// The built page and its assets, with the SPA fallback for everything else —
// see static-serve.mjs. The route table hands it every GET nothing above took.
import { serveStatic } from "./static-serve.mjs";
// Which sessions the deck still keeps anything for — the LRU cap, the
// transcript watch between hook events, and POST /api/forget. See
// session-tracking.mjs.
import { handleForget, startOutputWatch } from "./session-tracking.mjs";
// Which features were used today, for the usage reports — see feature-use.mjs.
import { handleFeature, noteClientFeature, noteRouteFeature } from "./feature-use.mjs";
// Exported from this file before it moved, and still.
export { HARD_TRACKED_SESSIONS } from "./session-tracking.mjs";
// The desktop app's update as its window sees it — the state the app reports
// and the window's answers relayed back to it. See desktop-update-routes.mjs.
import { handleDesktopUpdateCheck, handleDesktopUpdateRead, handleDesktopUpdateReport, handleDesktopUpdateRequest } from "./desktop-update-routes.mjs";
// The one spelling of `--workspace`, and of a rollout's cwd — see
// canonical-path.mjs. Both were exported from this file before they moved,
// and still are.
export { canonicalCwd, canonicalWorkspace } from "./canonical-path.mjs";
import { ccProjectSlug } from "./claude-dir.mjs";
// Moved to claude-dir.mjs so the Projects rollup can read transcript folders
// without importing this file; re-exported under the name it always had.
export { ccProjectSlug };
// The Codex half of capture: the rollouts directory tailed for its events —
// see codex-watch.mjs.
import { createClaudeRecovery } from "./claude-recovery.mjs";
import { startCodexWatcher } from "./codex-watch.mjs";
// Exported from this file before they moved, and still. scanCodexNow is new,
// and is here for the suites that import this file to drive the watcher.
export { scanCodexNow, startCodexWatcher } from "./codex-watch.mjs";
export { sidFromRolloutName } from "./codex-dir.mjs";
export { readCodexRollout } from "./codex-enrichment.mjs";
// Re-exported because bin/deck.js prints this path in the boot banner, and it
// used to build its own `join(homedir(), ".codex", "sessions")` for the purpose
// — which ignored CODEX_HOME and so named a directory that does not exist on any
// machine that sets it. Handing out the binding the watcher itself reads, rather
// than a second computation of the same rule, is what makes the printed path and
// the tailed path unable to disagree.
export { CODEX_SESSIONS_DIR } from "./codex-dir.mjs";
// The events.jsonl this deck keeps: where it is, which sessions this deck
// writes to it, who shares it, when it rolls over and whether it is being
// written at all — see event-log.mjs.
import { eventLogPath, openEventLog } from "./event-log.mjs";
// Exported from this file before they moved, and still.
export { logSharing, rotateCheckDue, writesLogFor } from "./event-log.mjs";
// What the deck learns about a session that its hooks never say — model,
// spend, name, recap, context — read off the transcript and sent back through
// pushEvent; see session-enrichment.mjs. The readers it exported from this
// file before they moved, it still exports.
export { cachedModelId, readContextFromTranscript, readModelFromTranscript, readUsageByModelFromTranscript, readUsageFromTranscript, sessionUsageByModel, sessionUsageTotals } from "./session-enrichment.mjs";
// And the two memory-file scans, which have moved on to memory-files.mjs.
export { scanAgentsMdFiles, scanClaudeMdFiles } from "./memory-files.mjs";
// What a starting deck reads back out of its log, and which of those events
// are in its scope — see log-replay.mjs. Both were exported from this file
// before they moved, and still are.
import { replayLog } from "./log-replay.mjs";
export { replayLog, replayScope } from "./log-replay.mjs";
import { PRODUCT } from "./brand.mjs";
// Exported from this file before they moved, and still: the tests that pin
// them import them by this file's name.
export { foldSessionNamingLine, transcriptSessionKey } from "./transcript-scan.mjs";
export { isClaudeTranscriptPath } from "./transcript-gate.mjs";
export { MAX_SCAN_CHUNK, readAppendedLines } from "./jsonl-chunks.mjs";
// How this process is replaced or ended — the version, upgrade, restart,
// stop and presence routes, the restart latch, and the away-update that
// presses Upgrade or Restart by itself — see lifecycle.mjs. startServer arms
// it, the route table calls into it and pushEvent (event-pipeline.mjs) feeds
// its `activity`.
import { armLifecycle, handlePresence, handleRestart, handleStop, handleUpgrade, handleVersion, startAwayUpdate } from "./lifecycle.mjs";
// The launcher's two calls into the latch, exported from this file before
// they moved, and still: bin/deck.js imports them by this file's name.
export { markDeckReady, releaseRestart } from "./lifecycle.mjs";
// The settings as this process holds them, and every write that changes them —
// see prefs-state.mjs.
import { heldPrefs, prefsRead } from "./prefs-state.mjs";
// Whether this deck has a ccdeck account at all — hidden, and off unless
// CCDECK_ACCOUNT=1 or the deck-owned `account` pref says so; see
// account-flag.mjs. The account's own modules are imported only behind it.
import { accountOn } from "./account-flag.mjs";
// The way out a launcher takes, for the steps the server registers on it (the
// account's last status frame) — see lifecycle.mjs onBeforeShutdown.
export { beforeShutdown } from "./lifecycle.mjs";
// Quota read for the account notifications while no page reads it — only while
// one of their quota switches is on (account-watch.mjs).
import { startAccountWatch, noteCodexAutoTick } from "./account-watch.mjs";
// This deck's LAN engine, what the settings may tell it, and the probe that
// asks whether other decks can reach it — see lan-deck.mjs. startServer hands
// it the prefs at boot; the settings route does after every write.
import { applyLanPrefs, resetLanLoaded } from "./lan-deck.mjs";
// The Local network panel's four routes — see lan-routes.mjs.
import { handleLanInvite, handleLanPeer, handleLanStatus, handleLanSync } from "./lan-routes.mjs";
// GET and POST /api/prefs — see prefs-routes.mjs.
import { handlePrefsGiveBack, handlePrefsRead, handlePrefsWrite } from "./prefs-routes.mjs";
// GET and POST /api/list-marks: the Sessions list's pins, hides and seen marks.
import { handleHeldDeliverClaim, handleHeldDeliverRead, handleHeldDeliverWrite } from "./held-deliver.mjs";
import { handleListMarksRead, handleListMarksWrite, readListMarks, unpinAllSessions } from "./list-marks.mjs";
// What a pinned row needs past the ring, kept on disk across a restart.
import { keepPinnedHistory, pinnedHistoryPath, readPinnedHistory, restorePinnedHistory } from "./pinned-history-file.mjs";
// POST /api/session-name, and the names it keeps (internal #101) — see
// session-name-route.mjs and session-deck-names.mjs.
import { announceKeptNames, handleSessionNameWrite } from "./session-name-route.mjs";
// The names given to plain terminals (shell-names.mjs).
import { handleShellNameWrite, handleShellNames } from "./shell-names.mjs";
import { loadDeckNames, withDeckNames } from "./session-deck-names.mjs";
import { withKeptEnrichment } from "./evicted-enrichment.mjs";
// Usage reports and the feedback dialog (#1853). The requests to
// api.ccdeck.dev are made in reports.mjs, never in this file.
import {
  handleClientError, handleFeedback, handleFeedbackFacts, handleRatingRead, handleRatingWrite, handleReportsWrite, handleUiLanguageWrite,
} from "./reports-routes.mjs";
import { reporter } from "./reports.mjs";
import { MANIFEST_PATH, offerManifest } from "./app-manifest.mjs";
import { historySnapshot, processesReply, readProcesses, startSystemMetrics, systemSnapshot } from "./system-metrics.mjs";
// How every route reads a body and answers, and the answer for one that threw
// — see http-io.mjs. sendInternalError was exported from this file before it
// moved, and still is.
import { send, sendInternalError } from "./http-io.mjs";
export { sendInternalError };
// The accounts surface's routes — see account-routes.mjs. The boot wires the
// stale-copy repair and starts auto-switch through the same module.
import { handleStopContinue, handleStopContinueRead } from "./stop-continue.mjs";
import { cswapAutoModule, getProjectRollup, handleAccountLoginState, handleAccountProjects, handleClaudeAccountAdmin, handleClaudeAccountSwitch, handleClaudeAccounts, handleCodexProfiles, handleCodexAccountShare, handleCodexProfileQuota, handleCodexProfileProjects, handleCodexProfileLaunch, handleCodexProfileMutation, handleCodexProfileHide, handleCodexProfileLogin, handleCodexProfileLoginFlow, handleCodexTerminalCommand, handleCodexAuto, handleCodexAutoAction, handleCswapAuto, handleCswapAutoAction, wireAccountOrigins, wireAccountResets, wireStaleCopyRepair } from "./account-routes.mjs";
// Browser Watch's three routes — see browser-watch-routes.mjs.
import { handleBrowserWatch, handleBrowserWatchDismiss, handleBrowserWatchSettings } from "./browser-watch-routes.mjs";
// The music routes, every one behind AGENTS_DECK_NO_MUSIC — see music-routes.mjs.
import { handleBestOfNostalgia, handleCafeMusicBgm, handleClaudeFm, handleFmStation, handleGoodLifeRadio, handleLiveRadioMix, handleLofiGirl, handleRadioStations, handleRadioClick, handleMusicConfig } from "./music-routes.mjs";
// The usage panel's quota and history reads — see usage-routes.mjs.
import { startToolAudit } from "./tool-audit.mjs";
import { handleToolAudit } from "./tool-audit-routes.mjs";
import { handleSessionTranscript, SESSION_TRANSCRIPT_ROUTE } from "./session-transcript-routes.mjs";
import { handleMemoryFile, MEMORY_FILE_ROUTE } from "./memory-file-route.mjs";
import { handleSessionMcpServers, handleSessionSkills, MCP_SERVERS_ROUTE, SKILLS_ROUTE } from "./context-inventory-route.mjs";
import { handleSessionHistory, SESSION_HISTORY_ROUTE } from "./session-history.mjs";
import { startQuotaHistory } from "./quota-history.mjs";
import { startQuotaCloses } from "./quota-closes.mjs";
import { startQuotaCloseWatch } from "./quota-close-watch.mjs";
import { handleCcusage, handleCcusageSession, handleCodexQuota, handleCodexUsage, handleProviderStatus, handleQuota, handleQuotaCloses, handleQuotaHistory, handleUsageReport } from "./usage-routes.mjs";
// Connected trackers (#2178) and each provider's own reads. See
// integrations/routes.mjs; nothing in it is shared with paired decks.
import { handleIntegrations } from "./integrations/routes.mjs";
// The machines this deck reaches over SSH and the sessions on them — see
// device-routes.mjs. Local to this deck; nothing in it is offered to paired decks.
import {
  handleDeviceAdd, handleDeviceDisconnect, handleDeviceHistory, handleDeviceImage, handleDeviceInstall, handleDeviceList, handleDeviceRemove, handleDeviceRename, handleDeviceSessionName, handleDeviceSessions, handleDeviceSshHosts,
  handleDeviceStart, handleDeviceTerminal, handleDeviceTest, handleDeviceTrust, handleDeviceWorkspace,
} from "./device-routes.mjs";
// The Command Panel's eight routes, every one absent while the panel is
// switched off and answered by the optional local engine while it is on —
// see terminal-routes.mjs — its folder check, which the deck answers itself
// under the same switch, and the WebSocket upgrade that carries a session,
// which runs its own gates because the route table never sees an upgrade
// (terminal-socket.mjs).
import {
  handleTerminalAdopt, handleTerminalBackground, handleTerminalStopElsewhere, handleTerminalClaim, handleTerminalEnd, handleTerminalEndHosts, handleTerminalShells, handleTerminalSessions, handleTerminalFolder, handleTerminalCodexUpdated, handleTerminalImage, handleTerminalHosts, handleTerminalLaunch, handleTerminalOpen,
  handleTerminalStatus, handleTerminalTarget, handleTerminalProjects, terminalUpgradeOptions,
  handleEngineStatus, handleEngineAction,
} from "./terminal-routes.mjs";
import { installTerminalUpgrade } from "./terminal-socket.mjs";
import { handleTuiSessions, handleTuiEnd } from "./tui-routes.mjs";
// Claude Code's own installer, run from the deck where a session pane or a
// sign-in finds no `claude` (claude-install.mjs).
import { handleClaudeInstallStart, handleClaudeInstallStatus } from "./claude-install.mjs";
// And Codex's, with npm, where a session pane finds no `codex` (codex-install.mjs).
import { handleCodexInstallStart, handleCodexInstallStatus } from "./codex-install.mjs";
// Whether this deck's platform has the Command Panel, which Settings' switch
// follows: Linux and macOS; on Windows only the test-only preview, which no
// production entry can ask for (command-panel-platform.mjs).
import { commandPanelPlatform } from "./command-panel-platform.mjs";
// For bin/deck.js's shutdown: an upgraded socket is not in the HTTP server's
// connection list, so closeAllConnections() never reaches a terminal; and the
// Command Panel's engine, a child of this process, is stopped beside them.
export { closeAllTerminals } from "./terminal-socket.mjs";
export { stopCommandPanelEngine } from "./command-panel-engine.mjs";
// The port fallback, one listen attempt, and the words for a failed one — see
// listen.mjs. The loop that uses them is startServer's.
import { listenFailure, portRetryable, randomPort, tryListen } from "./listen.mjs";
// The build this process runs, loaded before an install can replace it — see
// pinned-build.mjs. Exported from this file before it moved, and still.
export { pinRunningBuild } from "./pinned-build.mjs";

// Parse a request target into a URL, or null when it cannot be parsed.
//
// The base is the constant "http://localhost", never the Host header. Node's
// HTTP parser hands the header through verbatim, so a client sending
// `Host: bad host` used to produce `new URL("/", "http://bad host")`, which
// throws ERR_INVALID_URL synchronously inside the request listener. Nothing
// catches that — it becomes an uncaughtException, the worker exits 1 and the
// supervisor tears the whole deck down for a single malformed request. Only
// the path and the query are ever read from this URL, so the authority half
// is free to be a constant — which is what every route handler that parses
// `req.url` for itself already does. Anything else unparseable answers 400
// instead.
export function requestUrl(rawUrl) {
  try { return new URL(rawUrl ?? "/", "http://localhost"); }
  catch { return null; }
}

// The ccdeck account's routes, loaded the first time they are wanted and only
// while the account is on (account-flag.mjs) — so a deck with it off never
// evaluates a line of them. One per process, like the deck's token.
let accountRoutes = null;
function loadAccountRoutes(deps) {
  accountRoutes ??= import("./ccdeck-account-routes.mjs")
    .then(m => m.startAccountRoutes(deps))
    .catch(err => { accountRoutes = null; throw err; });
  return accountRoutes;
}

/** The account at boot, once the settings are read: loaded and started when
 *  it is on — which also loads it before any install can replace the tree, the
 *  pin pinned-build.mjs cannot give a module a deck with the account off must
 *  never evaluate — and nothing at all when it is off. */
async function startAccountWhenOn(deps) {
  try {
    await prefsRead;
    if (accountOn(heldPrefs.current())) await loadAccountRoutes(deps);
  } catch (err) {
    console.error(`${PRODUCT}: the account could not start:`, err?.message ?? err);
  }
}

/** An /api/account route: with the account off, exactly the 404 an /api path
 *  with no route answers, asked of nothing else — see account-flag-off.test.ts. */
async function accountRoute(req, res, url, deps) {
  await prefsRead;
  if (!accountOn(heldPrefs.current())) return send(res, 404, { error: "not found" });
  const routes = await loadAccountRoutes(deps);
  return routes.handle(req, res, url);
}

// `account` is handed to the account's service as its stand-ins (a token store
// that never reaches a real keychain, a clock): the suite's, like `terminal`
// on the terminal branch. The product passes nothing.
// `terminal` is handed to the Command Panel's routes and its upgrade as their
// stand-ins (see terminalDeps in terminal-routes.mjs). The product passes
// nothing. A test passes an engine's terminal as `terminal.engine`
// (engineTerminals in pro-engine-terminal.mjs), or the JS backend as
// `terminal.jsBackend` (terminal-js-routes.mjs) to run the routes on a tmux
// server of its own: only a caller of startServer can, and nothing the deck
// runs imports that backend, so no setting, variable, flag or request reaches
// it.
export async function startServer({ port = 4317, host = "127.0.0.1", persist = null, portRange = [4318, 4400], workspace = "", codex = true, claude = true, onRestart = null, onStop = null, cswapQuiet = null, terminal = {}, account = {} } = {}) {
  startQuotaHistory();
  startQuotaCloses();
  await startToolAudit();
  armLifecycle({ onRestart, onStop, persist, onSelfUpdate: () => reporter.noteSelfUpdate() });
  // Which tree and which CLIs, normalised once — see setDeckScope.
  setDeckScope({ workspace, claude, codex });
  // Whether the Command Panel's switch is offered here, asked once: the
  // platform's answer, nothing loaded, unless a test-only preview option is
  // handed on Windows (command-panel-platform.mjs).
  const panelPlatform = await commandPanelPlatform(terminal);
  // A boot is the one moment the file, and not the engine, is the authority on
  // the key, the pairings and the port. See lanApplyFields.
  resetLanLoaded();
  // The away-update's clock starts here — see startAwayUpdate.
  startAwayUpdate();
  // The repair a paused Claude account used to wait on a `resume` press for:
  // handed to the roster read here, by the server that is actually running,
  // rather than wired at import — see wireStaleCopyRepair.
  if (deckProviders().claude) {
    wireStaleCopyRepair();
    // Which accounts the deck signed in, and the prompt for one whose login
    // has stopped working (#1893).
    wireAccountOrigins();
    // Each account's saved limit resets, kept under that account so its row
    // still says them while another is in use (#2818).
    wireAccountResets();
  }
  const removed = await sweepStaleDiscovery();
  if (removed > 0) console.log(`  swept ${removed} stale discovery file(s)`);
  // Where the log is and whether it can be written, asked before the first
  // event — see openEventLog.
  await openEventLog(persist);
  if (persist) {
    // The pins first, then what is kept of the pinned sessions on disk, so the
    // replay keeps them past the ring and puts back what it no longer holds
    // (pinned-history-file.mjs).
    await readListMarks().catch(() => {});
    const pinnedPath = pinnedHistoryPath();
    const pinnedFile = await readPinnedHistory(pinnedPath);
    let restored = false;
    const restore = (oldest) => {
      if (restored) return;
      restored = true;
      restorePinnedHistory(pinnedFile, oldest, (payload, source, receivedAt) => pushEvent(payload, source, { receivedAt, replay: true }));
    };
    // `deckWorkspace()`, not `workspace`: setDeckScope has normalised the
    // field above, and the replay has to answer the same question the live
    // paths answer with the same string. Passed rather than read off
    // deck-scope.mjs so replayLog states what it depends on. See replayScope.
    //
    // `deckProviders()` goes with it, and for the same reason: it gates the two
    // live capture paths a few lines down (`if (codex) startCodexWatcher`, and
    // the hook install above), and until #1004 it reached neither the replay
    // nor anything else but the health payload.
    const replayed = await replayLog(eventLogPath(), deckWorkspace(), { providers: deckProviders(), beforeFirst: restore });
    restore(Infinity);
    keepPinnedHistory(pinnedPath);
    if (replayed > 0) {
      // Don't broadcast replays as live; SSE clients catch up via Last-Event-ID
      // already. Just keep the buffer + seq counter primed.
    }
  }
  // The names a reader gave sessions in the deck, read once (internal #101),
  // and told to the sessions the replay put back — see announceKeptNames.
  await loadDeckNames();
  announceKeptNames(eventsSince(0));
  // The async handlers below are dispatched as floating promises. Node's
  // default for an unhandled rejection is to kill the process, which would
  // take the whole deck down — SSE stream, hook ingest and all — because one
  // background quota poll hit a network error. Answer the request instead.
  //
  // The error also goes to reporter.reportError, which sends it (scrubbed)
  // unless reports are switched off or vetoed, and never throws.
  const failed = (res, err) => {
    sendInternalError(res, err);
    reporter.reportError("server", err).catch(() => {});
  };
  const guard = (p, res) => Promise.resolve(p).catch(err => failed(res, err));

  // Which of the eleven candidates below this deck ended up on, set the moment
  // one of them binds. Declared here rather than beside the loop that fills it
  // so it is above the route that reads it — see the manifest gate.
  let boundPort = null;

  const route = (req, res) => {
    const url = requestUrl(req.url);
    // Unparseable request target. Nothing below can route it, and throwing here
    // would be an uncaughtException inside the listener — i.e. the whole deck.
    if (!url) return send(res, 400, { error: "bad request target" });

    // Three gates in front of the whole table, so every route is covered and
    // any route added later is covered too, without the author having to
    // remember. They ask three different questions and they run in the order
    // that answers the cheapest first.

    // Was this addressed to this machine? Every method, because a rebound page
    // reads a reply as readily as it writes a request. See isTrustedRead.
    if (!isTrustedRead({
      origin: req.headers.origin,
      host: req.headers.host,
      secFetchSite: req.headers["sec-fetch-site"],
      referer: req.headers.referer,
      token: req.headers["x-ccdeck-token"],
    })) {
      return send(res, 403, { error: "cross-site request blocked" });
    }

    // Did a page choose this? Mutations only — the same-site read this refuses
    // is an ordinary navigation. See isTrustedMutation.
    if (req.method !== "GET" && req.method !== "HEAD" && !isTrustedMutation({
      origin: req.headers.origin,
      host: req.headers.host,
      secFetchSite: req.headers["sec-fetch-site"],
    })) {
      return send(res, 403, { error: "cross-site request blocked" });
    }

    // And who is asking? Refusing by default is the point: a mutating route
    // added later is protected until someone deliberately lists it as open,
    // which is the direction this has to fail in. See isAuthorizedMutation.
    if (req.method !== "GET" && req.method !== "HEAD"
      && !OPEN_MUTATIONS.has(url.pathname) && !isAuthorizedMutation(req) && !isAuthorizedTrafficIngest(req, url)) {
      return send(res, 401, { error: "unauthenticated" });
    }

    // And the reads that carry the same secrets. See isAuthorizedDataRead: the
    // gate above was written for a sandboxed subprocess with loopback egress,
    // and that caller was reading the ring through a GET the whole time.
    if ((req.method === "GET" || req.method === "HEAD")
      && isGuardedRead(url.pathname) && !isAuthorizedDataRead(req)) {
      return send(res, 401, { error: "unauthenticated" });
    }

    // A request that is somebody using a feature on purpose — switching an
    // account, pairing a deck — counts as that feature used today. Past the
    // gates above, so only the deck's own callers count. See feature-use.mjs.
    noteRouteFeature(req.method, url.pathname);
    // And `ccdeck tui` saying it is the one asking, on a request with the
    // deck's own token — which only this user's own commands hold.
    noteClientFeature(req.headers, presentsDeckToken(req.headers));

    // `?persist=0` — another deck was elected to write this event to the log
    // the two of them share. Absent, this deck writes it.
    if (req.method === "POST" && url.pathname === "/api/event") return guard(handleEventIngest(req, res, url.searchParams.get("persist") !== "0"), res);
    if (req.method === "GET"  && url.pathname === "/api/health") return handleHealth(req, res);
    if (req.method === "GET"  && url.pathname === "/api/hook-challenge") return handleHookChallenge(req, res, url);
    if (req.method === "GET"  && url.pathname === "/events")     return handleSse(req, res);
    if (req.method === "GET"  && url.pathname === "/api/version")     return guard(handleVersion(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/desktop-update") return handleDesktopUpdateRead(req, res);
    if (req.method === "POST" && url.pathname === "/api/desktop-update") return guard(handleDesktopUpdateReport(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/desktop-update/check") return guard(handleDesktopUpdateCheck(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/desktop-update/restart") return guard(handleDesktopUpdateRequest(req, res, "desktop-update-restart"), res);
    if (req.method === "POST" && url.pathname === "/api/desktop-update/seen") return guard(handleDesktopUpdateRequest(req, res, "desktop-update-seen"), res);
    if (req.method === "POST" && url.pathname === "/api/upgrade")     return guard(handleUpgrade(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/restart")     return guard(handleRestart(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/presence")    return guard(handlePresence(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/shutdown")    return guard(handleStop(req, res), res);
    if (["GET", "POST"].includes(req.method) && ["/api/tool-audit", "/api/tool-audit/storage"].includes(url.pathname)) return guard(handleToolAudit(req, res), res);
    if (req.method === "GET" && url.pathname === SESSION_HISTORY_ROUTE) return guard(handleSessionHistory(req, res, url), res);
    if (url.pathname === SESSION_TRANSCRIPT_ROUTE) return guard(handleSessionTranscript(req, res), res);
    if (url.pathname === MEMORY_FILE_ROUTE) return guard(handleMemoryFile(req, res), res);
    if (url.pathname === SKILLS_ROUTE) return guard(handleSessionSkills(req, res), res);
    if (url.pathname === MCP_SERVERS_ROUTE) return guard(handleSessionMcpServers(req, res), res);
    if (req.method === "GET" && url.pathname === "/api/quota/history") return guard(handleQuotaHistory(req, res), res);
    if (req.method === "GET" && url.pathname === "/api/quota/closes") return guard(handleQuotaCloses(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/quota")       return guard(handleQuota(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/codex-usage")  return guard(handleCodexUsage(req, res), res);
    // Machine state, not session state: sampled on the server's own timer and
    // deliberately kept out of the event stream. See src/server/system-metrics.mjs.
    if (req.method === "GET"  && url.pathname === "/api/prefs")        return handlePrefsRead(req, res, panelPlatform);
    if (req.method === "GET"  && url.pathname === "/api/lan")          return handleLanStatus(req, res);
    if (req.method === "POST" && url.pathname === "/api/lan/peer")     return guard(handleLanPeer(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/lan/invite")   return guard(handleLanInvite(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/lan/sync")     return guard(handleLanSync(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/prefs")        return guard(handlePrefsWrite(req, res, panelPlatform), res);
    if (req.method === "GET"  && url.pathname === "/api/list-marks")   return guard(handleListMarksRead(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/list-marks")   return guard(handleListMarksWrite(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/held-deliver") return guard(handleHeldDeliverRead(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/held-deliver") return guard(handleHeldDeliverWrite(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/held-deliver/claim") return guard(handleHeldDeliverClaim(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/session-name") return guard(handleSessionNameWrite(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/prefs/give-back") return guard(handlePrefsGiveBack(req, res, panelPlatform), res);
    if (req.method === "POST" && url.pathname === "/api/reports")      return guard(handleReportsWrite(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/ui-language")  return guard(handleUiLanguageWrite(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/feedback")     return handleFeedbackFacts(req, res);
    if (req.method === "POST" && url.pathname === "/api/feedback")     return guard(handleFeedback(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/client-error") return guard(handleClientError(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/rating")       return handleRatingRead(req, res);
    if (req.method === "POST" && url.pathname === "/api/rating")       return guard(handleRatingWrite(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/system")       return send(res, 200, systemSnapshot());
    if (req.method === "GET" && url.pathname === "/api/system/traffic-radar") {
      return guard(trafficRadar.read().then(snapshot => send(res, 200, snapshot)), res);
    }
    if (url.pathname.startsWith("/api/system/traffic-radar/")) return guard(handleTrafficCapture(req, res, url), res);
    // Settings › Claude Code: the short list of Claude Code settings, and the
    // press that changes one in the user's settings.json. See claude-settings.mjs.
    if (url.pathname === CLAUDE_SETTINGS_ROUTE) return guard(handleClaudeSettings(req, res), res);
    // On demand only — the process list costs a subprocess on every platform,
    // so it is fetched while the detail panel is open and never on the timer.
    if (req.method === "GET"  && url.pathname === "/api/system/processes") {
      // `total` is how many the machine is running, against the candidates
      // actually sent. The modal says both, so a reader can see this is a
      // selection rather than a task manager pretending to be complete.
      // `detail=1` adds threads, uptime and the redacted command tail, and it
      // is the modal that asks for it. Three reasons it is not the default,
      // measured rather than assumed: it is a second `ps` child per poll (240ms
      // against 100), it is 12 KB of the 14 KB payload, and it is the only part
      // of this reading that has ever been near an argument vector. The panel
      // draws four columns and needs none of it, so on a deck where the modal
      // is never opened the argv is never read at all.
      const detail = url.searchParams.get("detail") === "1";
      return guard(readProcesses(process.platform, detail).then(r => send(res, 200, processesReply(r))), res);
    }
    // A day of minute buckets, which is far too much to ride along on
    // /api/system's three-second poll for a chart that is usually closed. Its
    // own route, fetched only while a modal is open — the same arrangement the
    // process list has for the same reason. One section per request, because
    // four sections of a day would be four times too much again.
    if (req.method === "GET"  && url.pathname === "/api/system/history") {
      const group = url.searchParams.get("group") ?? "";
      // An allowlist, not a pass-through: the parameter names a section of this
      // panel and nothing else, so an unknown one is a 400 rather than an empty
      // chart that looks like a machine with nothing to report.
      if (!["thermal", "cores", "memory", "load", "network"].includes(group)) {
        return send(res, 400, { ok: false, error: "unknown_group" });
      }
      return send(res, 200, historySnapshot(group));
    }
    if (req.method === "GET"  && url.pathname === "/api/codex-quota") return guard(handleCodexQuota(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/ccusage")     return guard(handleCcusage(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/usage-report") return guard(handleUsageReport(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/ccusage/session") return guard(handleCcusageSession(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/provider-status") return guard(handleProviderStatus(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/browser-watch") return guard(handleBrowserWatch(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/browser-watch") return guard(handleBrowserWatchSettings(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/browser-watch/dismiss") return guard(handleBrowserWatchDismiss(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/account-projects") return guard(handleAccountProjects(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/claude-accounts") return guard(handleClaudeAccounts(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/codex-profiles") return guard(handleCodexProfiles(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/codex-profile-quota") return guard(handleCodexProfileQuota(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/codex-profile-projects") return guard(handleCodexProfileProjects(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/codex-profile-launch") return guard(handleCodexProfileLaunch(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/codex-auto") return guard(handleCodexAuto(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/codex-auto") return guard(handleCodexAutoAction(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/codex-accounts-share") return guard(handleCodexAccountShare(req, res, "export"), res);
    if (req.method === "POST" && url.pathname === "/api/codex-accounts-import") return guard(handleCodexAccountShare(req, res, "import"), res);
    if (req.method === "POST" && url.pathname === "/api/codex-profile-select") return guard(handleCodexProfileMutation(req, res, "select"), res);
    if (req.method === "POST" && url.pathname === "/api/codex-profile-add") return guard(handleCodexProfileMutation(req, res, "add"), res);
    if (req.method === "POST" && url.pathname === "/api/codex-profile-remove") return guard(handleCodexProfileMutation(req, res, "remove"), res);
    if (req.method === "POST" && url.pathname === "/api/codex-profile-rename") return guard(handleCodexProfileMutation(req, res, "rename"), res);
    if (req.method === "POST" && url.pathname === "/api/codex-profile-hide") return guard(handleCodexProfileHide(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/codex-profile-replace-login") return guard(handleCodexProfileMutation(req, res, "replace"), res);
    if (req.method === "POST" && url.pathname === "/api/codex-profile-login-start") return guard(handleCodexProfileLoginFlow(req, res, "start"), res);
    if (req.method === "POST" && url.pathname === "/api/codex-profile-login-cancel") return guard(handleCodexProfileLoginFlow(req, res, "cancel"), res);
    if (req.method === "GET" && url.pathname === "/api/codex-profile-login-state") return guard(handleCodexProfileLoginFlow(req, res, "state"), res);
    if (req.method === "GET" && url.pathname === "/api/codex-profile-login") return guard(handleCodexProfileLogin(req, res), res);
    if (req.method === "GET" && url.pathname === "/api/codex-terminal-command") return guard(handleCodexTerminalCommand(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/claude-accounts/switch") return guard(handleClaudeAccountSwitch(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/claude-accounts/login")  return guard(handleAccountLoginState(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/claude-accounts/admin")  return guard(handleClaudeAccountAdmin(req, res), res);
    // Continue a session whose turn stopped on a login or a usage limit (#2193):
    // the gate's evidence and each session's outcome, and the press itself.
    if (req.method === "GET"  && url.pathname === "/api/stop-continue") return guard(handleStopContinueRead(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/stop-continue") return guard(handleStopContinue(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/cswap-auto")  return guard(handleCswapAuto(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/cswap-auto")  return guard(handleCswapAutoAction(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/claude-fm")   return guard(handleClaudeFm(req, res), res);
    if (req.method === "GET" && url.pathname === "/api/music-config") return handleMusicConfig(req, res);
    if (req.method === "GET" && url.pathname === "/api/radio-stations") return guard(handleRadioStations(req, res), res);
    if (req.method === "GET" && url.pathname === "/api/radio-click") return guard(handleRadioClick(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/fm-station") return guard(handleFmStation(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/lofi-girl")   return guard(handleLofiGirl(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/live-radio-mix") return guard(handleLiveRadioMix(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/best-of-nostalgia") return guard(handleBestOfNostalgia(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/good-life-radio") return guard(handleGoodLifeRadio(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/cafe-music-bgm") return guard(handleCafeMusicBgm(req, res), res);
    if (url.pathname === "/api/integrations" || url.pathname.startsWith("/api/integrations/")) return guard(handleIntegrations(req, res, url), res);
    // Devices over SSH (device-routes.mjs). The two reads are in GUARDED_READS
    // and the POSTs are mutations like any other, spelled out one by one so
    // the gate tests that read the routes from this source see each of them.
    if (req.method === "GET"  && url.pathname === "/api/devices")            return guard(handleDeviceList(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/devices/sessions")   return guard(handleDeviceSessions(req, res, url), res);
    if (req.method === "GET"  && url.pathname === "/api/devices/history")    return guard(handleDeviceHistory(req, res, url), res);
    if (req.method === "POST" && url.pathname === "/api/devices/workspace") return guard(handleDeviceWorkspace(req, res, terminalUpgradeOptions(terminal)), res);
    if (req.method === "POST" && url.pathname === "/api/devices/image")     return guard(handleDeviceImage(req, res, url), res);
    if (req.method === "POST" && url.pathname === "/api/devices/add")        return guard(handleDeviceAdd(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/devices/remove")     return guard(handleDeviceRemove(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/devices/rename")     return guard(handleDeviceRename(req, res), res);
    if (req.method === "GET"  && url.pathname === "/api/devices/ssh-hosts")  return guard(handleDeviceSshHosts(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/devices/test")       return guard(handleDeviceTest(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/devices/trust")      return guard(handleDeviceTrust(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/devices/disconnect") return guard(handleDeviceDisconnect(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/devices/install")    return guard(handleDeviceInstall(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/devices/start")      return guard(handleDeviceStart(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/devices/session-name") return guard(handleDeviceSessionName(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/devices/terminal")   return guard(handleDeviceTerminal(req, res), res);

    // Through writeJsonArray rather than `send`, and through `guard` like every
    // route above it: this is the one answer whose size is the ring's size, and
    // `send` would build all of it as a single string. See writeJsonArray.
    if (req.method === "GET" && url.pathname === "/api/events") {
      return guard(writeJsonArray(res, eventsSince(url.searchParams.get("since") ?? 0)), res);
    }
    // GET /api/sessions — which sessions this deck is watching and which of
    // them waits on a human, without the ring itself. See session-summary.mjs.
    // Folded with what the ring has evicted, and the names typed here, so a
    // session is named as this deck's own page names it — another deck's
    // Devices panel reads these rows (withKeptEnrichment, withDeckNames).
    if (req.method === "GET" && url.pathname === "/api/sessions") {
      return send(res, 200, { ok: true, now: Date.now(), sessions: withDeckNames(summarizeSessions(withKeptEnrichment(eventsSince(0), { pinned: true }))) });
    }

    // GET /api/clear — what a POST to this path would do, and to whose log.
    // See handleClearPreview.
    if (req.method === "GET" && url.pathname === "/api/clear") return guard(handleClearPreview(res), res);

    // POST /api/clear — wipe in-memory buffer + persistence file (UI reset)
    if (req.method === "POST" && url.pathname === "/api/clear") return guard(handleClear(res, { unpinAll: unpinAllSessions }), res);

    // POST /api/forget — the sessions the page's own pruners dropped. The same
    // sentence as `__clear`, about part of the board rather than all of it.
    // Above the 404 below, which is what every real route has to be.
    if (req.method === "POST" && url.pathname === "/api/forget") return guard(handleForget(req, res), res);

    // POST /api/feature — the page saying it showed a panel or opened a dialog,
    // once per name per day. A name, never what was in it. See feature-use.mjs.
    if (req.method === "POST" && url.pathname === "/api/feature") return guard(handleFeature(req, res), res);

    // The Command Panel. While it is switched off each of these answers the
    // 404 below, word for word, without asking anything of anyone — see
    // terminal-routes.mjs. Session ids ride in the query or the body, never in
    // the path, so GUARDED_READS can name the three reads exactly.
    if (req.method === "GET"  && url.pathname === "/api/terminal/status") return guard(handleTerminalStatus(req, res, terminal), res);
    if (req.method === "GET"  && url.pathname === "/api/terminal/projects") return guard(handleTerminalProjects(req, res, terminal), res);
    if (req.method === "GET"  && url.pathname === "/api/terminal/target") return guard(handleTerminalTarget(req, res, url, terminal), res);
    if (req.method === "GET"  && url.pathname === "/api/terminal/hosts")  return guard(handleTerminalHosts(req, res, terminal), res);
    if (req.method === "POST" && url.pathname === "/api/terminal/hosts/end") return guard(handleTerminalEndHosts(req, res, terminal), res);
    if (req.method === "POST" && url.pathname === "/api/terminal/open")   return guard(handleTerminalOpen(req, res, terminal), res);
    if (req.method === "POST" && url.pathname === "/api/terminal/background") return guard(handleTerminalBackground(req, res, terminal), res);
    if (req.method === "POST" && url.pathname === "/api/terminal/stop-elsewhere") return guard(handleTerminalStopElsewhere(req, res, terminal), res);
    if (req.method === "POST" && url.pathname === "/api/terminal/adopt")  return guard(handleTerminalAdopt(req, res, terminal), res);
    if (req.method === "POST" && url.pathname === "/api/terminal/launch") return guard(handleTerminalLaunch(req, res, terminal), res);
    if (req.method === "POST" && url.pathname === "/api/terminal/end")    return guard(handleTerminalEnd(req, res, terminal), res);
    if (req.method === "GET"  && url.pathname === "/api/terminal/shell-names") return guard(handleShellNames(req, res, terminal), res);
    if (req.method === "POST" && url.pathname === "/api/terminal/shell-name") return guard(handleShellNameWrite(req, res, terminal), res);
    if (req.method === "GET"  && url.pathname === "/api/terminal/shells") return guard(handleTerminalShells(req, res, terminal), res);
    if (req.method === "GET"  && url.pathname === "/api/terminal/sessions") return guard(handleTerminalSessions(req, res, terminal), res);
    // `ccdeck tui`'s Sessions tab (tui-routes.mjs): local, token-holding clients only.
    if (req.method === "GET"  && url.pathname === "/api/tui/sessions") return guard(handleTuiSessions(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/tui/end")      return guard(handleTuiEnd(req, res, { terminal }), res);
    if (req.method === "POST" && url.pathname === "/api/terminal/claim")  return guard(handleTerminalClaim(req, res, terminal), res);
    if (req.method === "POST" && url.pathname === "/api/terminal/folder") return guard(handleTerminalFolder(req, res, terminal), res);
    if (req.method === "POST" && url.pathname === "/api/terminal/codex-updated") return guard(handleTerminalCodexUpdated(req, res, terminal), res);
    if (req.method === "POST" && url.pathname === "/api/terminal/image")  return guard(handleTerminalImage(req, res, terminal), res);
    // The engine's install, from the page (engine-install.mjs): its state, an
    // install from the registry or from a file, a cancel and a remove.
    if (req.method === "GET"  && url.pathname === "/api/terminal/engine") return guard(handleEngineStatus(req, res, terminal), res);
    if (req.method === "POST" && url.pathname.startsWith("/api/terminal/engine/")) return guard(handleEngineAction(req, res, url.pathname.slice("/api/terminal/engine/".length), terminal), res);
    // Claude Code's install, beside the engine's and behind the same gates:
    // the read is in GUARDED_READS, the start is a mutation like any other.
    // Not under the Command Panel's switch, since the Accounts sign-in offers
    // it as well (claude-install.mjs). Spelled out, as every route here is,
    // so the gate tests that read the routes from this source see it.
    if (req.method === "GET"  && url.pathname === "/api/claude-install") return guard(handleClaudeInstallStatus(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/claude-install") return guard(handleClaudeInstallStart(req, res), res);
    // Codex's install beside it, by the same rules: the read guarded, the
    // start a mutation (codex-install.mjs).
    if (req.method === "GET"  && url.pathname === "/api/codex-install") return guard(handleCodexInstallStatus(req, res), res);
    if (req.method === "POST" && url.pathname === "/api/codex-install") return guard(handleCodexInstallStart(req, res), res);
    // The ccdeck account (account-flag.mjs). Switched off, each of these is
    // the 404 below, word for word, and nothing of the account is loaded. The
    // two reads are in GUARDED_READS; the POSTs are mutations like any other.
    if (req.method === "GET"  && url.pathname === "/api/account")                return guard(accountRoute(req, res, url, account), res);
    if (req.method === "POST" && url.pathname === "/api/account/connect")        return guard(accountRoute(req, res, url, account), res);
    if (req.method === "POST" && url.pathname === "/api/account/connect/cancel") return guard(accountRoute(req, res, url, account), res);
    if (req.method === "POST" && url.pathname === "/api/account/disconnect")     return guard(accountRoute(req, res, url, account), res);
    if (req.method === "POST" && url.pathname === "/api/account/ui")             return guard(accountRoute(req, res, url, account), res);
    if (req.method === "POST" && url.pathname === "/api/account/ui/applied")     return guard(accountRoute(req, res, url, account), res);
    if (req.method === "GET"  && url.pathname === "/api/account/sync/preview")   return guard(accountRoute(req, res, url, account), res);
    if (req.method === "POST" && url.pathname === "/api/account/sync/mode")      return guard(accountRoute(req, res, url, account), res);
    if (req.method === "POST" && url.pathname === "/api/account/sync/resolve")   return guard(accountRoute(req, res, url, account), res);
    if (req.method === "POST" && url.pathname === "/api/account/sync/upload")    return guard(accountRoute(req, res, url, account), res);
    // The account's feedback conversations, the list and everything under it
    // (ccdeck-account-routes.mjs): the reads are guarded by prefix.
    if (req.method === "GET"  && (url.pathname === "/api/account/feedback/threads" || url.pathname.startsWith("/api/account/feedback/threads/"))) return guard(accountRoute(req, res, url, account), res);
    if (req.method === "POST" && (url.pathname === "/api/account/feedback/threads" || url.pathname.startsWith("/api/account/feedback/threads/"))) return guard(accountRoute(req, res, url, account), res);

    // AN UNMATCHED /api/ PATH IS A 404, not the SPA shell.
    //
    // serveStatic falls back to index.html for a path it cannot find, which is
    // right for a client-side route and wrong for this namespace: nothing under
    // dist/web is served from /api/, so the fallback could only ever answer a
    // route that does not exist — with 200 and text/html.
    //
    // That made every status-code probe against this server vacuous. The Node
    // 18 floor job asks four endpoints for a 200, and one of them (/api/state)
    // has never been a route: the string appears exactly once in the repo, in
    // that loop. It reported 200 anyway, and so would the other three if the
    // whole route table were deleted, as long as index.html was in the tarball.
    // Measured before this line existed:
    //
    //   /api/state                200  text/html; charset=utf-8
    //   /api/definitely-not-a-route  200  text/html; charset=utf-8
    //   /api/health/bogus         200  text/html; charset=utf-8
    //
    // The repo already builds machinery against checks that cannot fail —
    // skip-gate-inventory.test.ts exists because "a probe can start answering
    // the other way and take its case off ALL THREE legs at once". A probe that
    // cannot answer the other way is the limiting case of the same thing.
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return send(res, 404, { error: "not found" });
    }

    // THE MANIFEST IS WITHDRAWN WHEN THE PORT WAS INVENTED, not served and
    // then apologised for. An installed app is pinned to an origin and an
    // origin includes the port, so offering one from a random fallback port
    // promises a shortcut that the next boot breaks — and leaves a dead tile
    // behind for every launch, because the browser keys an app by origin. See
    // app-manifest.mjs, which is where the rule and its reasoning live.
    //
    // A 404 rather than a route that answers `{}`: an unparseable manifest is
    // a console error on every page load, and "absent" is exactly what this
    // means.
    if (url.pathname === MANIFEST_PATH && !offerManifest({ asked: port, bound: boundPort })) {
      return send(res, 404, { error: "not found" });
    }

    if (req.method === "GET") return serveStatic(req, res, url);
    send(res, 405, { error: "method not allowed" });
  };

  // `guard` covers the routes dispatched as promises. This covers the rest of
  // them — and, more to the point, covers a route added later by someone who
  // did not think to reach for `guard` because their handler looked
  // synchronous and cheap. That was the whole of #626: `GET /api/events` read
  // as a one-liner, and it was a one-liner that ended the process, because a
  // synchronous throw inside the listener is an uncaughtException and Node's
  // answer to those is to exit. `/api/system` and `/api/clear` are called the
  // same bare way and are covered here for free.
  //
  // Deliberately the last line of defence and not the first: a 500 with the
  // detail on stderr is a worse answer than a handler that knew what went
  // wrong, and much better than a dead deck. sendInternalError already knows
  // to keep the detail off the wire and to do nothing but end the response
  // when the headers have gone out — which is the case that matters for a
  // streamed answer, where the throw can arrive after the status line.
  const server = createServer((req, res) => {
    try {
      route(req, res);
    } catch (err) {
      failed(res, err);
    }
  });

  // THE ONE 'upgrade' LISTENER, and what having one costs: while it is there
  // Node hands every request that carries an Upgrade header to it instead of
  // to `route`, on any path and past every gate above. So it answers a 404 to
  // everything that is not the terminal's own socket, and runs the gates again
  // itself for the one path it takes. It is there only while the panel is
  // switched on (installTerminalUpgrade follows the switch), so a deck with
  // the panel off answers an offered upgrade the way it always did. Before the
  // listen loop, so it is armed on whichever port binds.
  installTerminalUpgrade(server, terminalUpgradeOptions(terminal));

  // Try requested port first, then up to 10 random ports from portRange.
  const candidates = [port];
  for (let i = 0; i < 10; i++) candidates.push(randomPort(portRange[0], portRange[1]));

  // The errno the exhaustion message ends up naming, and the port it happened
  // on. Kept because the last candidate's reason is the only one still worth
  // saying by then — the nine before it were random ports nobody asked for.
  let lastErr = null;
  let lastPort = port;
  for (const candidate of candidates) {
    try {
      await tryListen(server, candidate, host);
      // What actually bound, read by the manifest gate above. `address()`
      // rather than `candidate`, and the difference is the whole point of the
      // gate: `port: 0` means "any ephemeral port", so the candidate and the
      // request agree at 0 while the deck is listening on a number nobody chose
      // and that will differ on the next boot. Every test in this suite boots
      // that way. Comparing the candidate would hand those decks a manifest.
      boundPort = server.address()?.port ?? candidate;
      // Radar monitors by itself, always (traffic-radar-service.mjs), which
      // means looking at the machine's Claude processes and capturing their
      // collector. AGENTS_DECK_NO_RADAR=1 keeps a deck from doing either: the
      // test suite sets it, so a developer's own telemetry is never captured by
      // a test's deck.
      if (process.env.AGENTS_DECK_NO_RADAR !== "1") void trafficCapture.resume(boundPort).catch(() => {});
      server.once("close", () => trafficCapture.dispose());
      // Codex has no working hooks on Windows — tail its rollout files instead.
      if (codex) {
        startCodexWatcher(workspace);
        server.once("close", stopCodexEnrichment);
        const liveOptions = { env: { ...process.env } };
        const liveAccounts = await import("./codex-live-engine.mjs");
        liveAccounts.startCodexLiveAccounts(liveOptions);
        server.once("close", () => { void liveAccounts.stopCodexLiveAccounts(liveOptions); });
      }
      if (claude) {
        const recovery = createClaudeRecovery({ workspace });
        const recover = () => { void recovery.scan().catch(() => {}); };
        recover();
        const timer = setInterval(recover, 1500);
        timer.unref?.();
        server.once("close", () => { clearInterval(timer); recovery.stop(); });
        // claude-swap's daily upgrade check, for a deck that stays up for days:
        // a respawn checks once, and then nothing would until the next boot.
        import("./cswap-install.mjs")
          .then(m => { const stop = m.startCswapUpdateTimer(); server.once("close", stop); })
          .catch(() => {});
      }
      // What a session is producing between its tool calls. Claude only — it
      // reads `transcript_path`, which Codex hooks never send — and unref'd
      // like its neighbours.
      startOutputWatch();
      // Every timer is unref'd, so this never holds the process open. `probe`
      // lets the network section time the API and read the route while the
      // Machine panel is open — the only caller allowed to reach out.
      startSystemMetrics({ probe: true });
      // LAN sync, from the prefs the import read — and only from here, so a
      // deck that had it on comes back with it on, and a launcher that only
      // asked the registry never binds a port it is about to walk away from.
      prefsRead.then(() => applyLanPrefs()).catch(() => {});
      // Usage reports (#1853): what is due once the prefs are read, then a
      // check every few hours plus a lighter ~10-minute heartbeat, both on
      // unref'd timers. Switched off in Appearance, or with
      // AGENTS_DECK_NO_REPORTS / AGENTS_DECK_NO_INSTALL, nothing is sent.
      reporter.start();
      // The ccdeck account, when it is on: the status frames and the settings
      // sync of a deck that is connected, after the reporter as the design
      // orders them. Off — the default — nothing here is even imported.
      void startAccountWhenOn(account);
      // Auto-switch resumes only if the user previously turned it on; the
      // module reads its own persisted flag and does nothing otherwise. Its
      // ticks wait for `cswapQuiet`, the launcher's word that claude-swap is not
      // being installed or upgraded underneath them (#1043) — null from every
      // caller with nothing to wait for.
      cswapAutoModule().then(m => m.initCswapAuto({ after: cswapQuiet })).catch(() => {});
      // Codex's Auto-switch, on the deck's own loop. A settings read a minute
      // unless somebody turned it on (codex-auto.mjs). Each tick tells the
      // account notifications what it did, for the swap notice.
      import("./codex-auto.mjs").then(m => m.startCodexAutoLoop({ onTick: noteCodexAutoTick })).catch(() => {});
      // The account notifications' own quota reads, for the providers this deck
      // watches. Idle — a check of two switches every couple of minutes — unless
      // the threshold or the reset notification is on.
      startAccountWatch({ providers: deckProviders });
      // How full each quota window was at its reset: claude-swap's store read
      // every few minutes, and one fresh reading before each weekly reset.
      startQuotaCloseWatch({ providers: deckProviders });
      // The account-projects rollup: fold Claude transcripts into a per-account,
      // per-project token tally, incrementally. Claude only — it reads Claude
      // transcripts — best effort, and its timer is unref'd so it never holds
      // the process open.
      if (claude) getProjectRollup().catch(() => {});
      return server;
    } catch (err) {
      lastErr = err;
      lastPort = candidate;
      // "This port is unavailable" — which Windows spells EACCES for a port
      // inside a reserved exclusion range. See portRetryable.
      if (portRetryable(err)) continue;
      // Anything else is about the host or the socket, and the next candidate
      // would fail identically. Say why instead of trying ten more times.
      throw listenFailure(err, { host, port: candidate });
    }
  }
  throw listenFailure(lastErr, { host, port: lastPort, exhausted: true });
}

// Allow running this file directly for dev (`npm run dev:server`). The port
// variable is the CLI's, deliberately: this block spent two renames reading a
// name from the project's first identity that no README ever documented, so
// the one variable people know worked everywhere except here.
//
// argv[1] is a string only when node was handed a script path. `node -e`,
// `--input-type=module` on stdin and a worker started from eval source all
// leave it undefined, and pathToFileURL(undefined) throws instead of answering
// false — which fails the whole import, in the one file whose job is to export
// startServer. Guard the argument, not the comparison (#481).
const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  const port = Number(process.env.AGENT_DAG_PORT ?? 4317);
  startServer({ port }).then(s => {
    const addr = s.address();
    const p = typeof addr === "object" && addr ? addr.port : port;
    console.log(`${PRODUCT} server: http://127.0.0.1:${p}`);
  }).catch(e => {
    console.error(`${PRODUCT} server failed:`, e.message);
    process.exit(1);
  });
}
