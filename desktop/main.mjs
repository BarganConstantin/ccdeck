// ccdeck desktop (#1160): the deck in a window, a tray icon that says what the
// favicon says, and notifications under ccdeck's own name.
//
// THE RULE THE WHOLE SHELL KEEPS: a window open is a tab open. While it is,
// the page plays its sounds and the deck counts it as somebody looking. Close
// it and the window is destroyed — not hidden — so the deck sees no page and
// raises its closed-deck notifications, which reach this app over the tray
// stream and are shown as ccdeck. Hiding instead would keep the page alive,
// the deck would go on believing somebody was looking, and nothing would ever
// be said (the choice made in #1160).
//
// The tray icon is the favicon of a closed tab: the same four states and the
// same count, computed by the page's own reducer (src/web/tray-model.ts,
// bundled to dist/lib by vite.tray.config.mjs) over the same event stream. Both
// wear the brand kit's mark with the kit's overlay for the state, on one map
// (idle → default, waiting → waiting, running → syncing, offline → error) —
// the tray in each platform's own kit images, which scripts/icons.mjs copies
// into dist/icons and tray-icon.mjs names.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, screen, shell, systemPreferences, Tray } from "electron";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deckJson, findDecks, openMemoryFileInApp, openTrayStream, restartAsked } from "./deck-link.mjs";
import { shellEnv, startDeck, withShellSettings, writeLauncher } from "./deck-host.mjs";
import { deckOrigin, navigationFor, originToFollow } from "./nav.mjs";
import { overFullScreen, windowsOnScreen } from "./fullscreen-space.mjs";
import { canInstallQuietly, idleSinceNext, isFresh, POSTPONE_MS, quietSinceNext } from "./auto-update.mjs";
import { deckRestartStep, landing, LANDING_MS, restartAnswer, trayDrift, VERSION_LOOK_MS, versionsOf } from "./deck-drift.mjs";
import { createUpdater } from "./updater.mjs";
import { fadeIn, restoreInSequence } from "./restore-sequence.mjs";
import { shouldOfferReadyUpdate } from "./update-notice.mjs";
import { matchesReadyUpdate, restartReadyUpdate } from "./window-update.mjs";
import { createNotificationAudioStore } from "./notification-audio-store.mjs";
import { createDesktopState } from "./desktop-state.mjs";
import { statusWorthAsking, trayMenuItems, trayTooltip } from "./tray-menu.mjs";
import { createMenuSwap } from "./tray-menu-swap.mjs";
import { canRestartForTray, MISSES_BEFORE_RESTART, screenLockedNow, selfRestartHeld, trayCheck, trayMissesNext, trayOutcomeNext, watcherOnBusNow } from "./tray-presence.mjs";
import { restartApp } from "./relaunch-linux.mjs";
import { openAtLogin, replaceNpmLoginItem, setOpenAtLogin } from "./login-item.mjs";
import { createOwnDeck, discoverPlan, startOwnDeck, stopChild } from "./own-deck.mjs";
import { trayIconFile } from "./tray-icon.mjs";
import { holdSession, pokePage, SESSION_TAKE_CHANNEL, takeHeld } from "./session-link.mjs";
import { appMenuTemplate, quitQuestion } from "./app-menu.mjs";
import { firstRunQuestion } from "./first-run.mjs";
import { languageOf, t } from "./messages.mjs";
import { windowChrome, titlebarColors, TITLEBAR_HEIGHT } from "./window-chrome.mjs";
import { placeText, WINDOW_MIN, windowPlaceToKeep, windowPlaceToOpen } from "./window-place.mjs";
import {
  addDetached, canOpen, isCloseIntent, isDetachedId, isPanelId, isWindowId, keepPanelPlace, placeNew, placePanel, placeRestored, pointOf, readDetached,
  readPanelPlaces, removeDetached, sizeOf, updateDetached, windowUrl,
} from "./detached-windows.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const icons = join(here, "dist", "icons");
const APP_ID = "dev.ccdeck.app";

/** The language of the app's own words (messages.mjs): the system's. Read for
 *  each dialog and each tray redraw; the window's menu is built once at start,
 *  so a change of system language shows there at the next launch. */
function language() {
  return languageOf(app.getLocale());
}

/** Where the deck's own files are: the repo root in development, the copy
 *  packed into the app's resources once it is built. CCDECK_DECK_ROOT points a
 *  built app at a checkout, for testing one against the other. */
function deckRoot() {
  if (process.env.CCDECK_DECK_ROOT) return process.env.CCDECK_DECK_ROOT;
  return app.isPackaged ? join(process.resourcesPath, "deck") : join(here, "..");
}

/**
 * The login shell's PATH and the documented variables it sets (deck-host.mjs),
 * read once per run of the app.
 *
 * ONTO THIS PROCESS'S OWN ENVIRONMENT, and before the first look for a deck:
 * findDecks reads the registry CLAUDE_CONFIG_DIR names, writeLauncher writes
 * the hook's launcher beside it, and the deck this app starts inherits the
 * rest — AGENTS_DECK_NO_REPORTS among them. An app opened from the Dock has
 * none of them otherwise.
 */
let loginShell = null;
function fromLoginShell() {
  if (!loginShell) {
    loginShell = shellEnv();
    withShellSettings(process.env, loginShell);
  }
  return loginShell;
}

// ── one app per machine ─────────────────────────────────────────────────────
// The copy that finds one already running has handed it its launch by the
// time the lock is refused — "second-instance" opens that one's window — and
// only has to leave. It must start nothing on the way: quitting before ready
// does not stop `ready` from firing, and a startup run here drew a tray icon
// of its own that the panel showed as "…" until the copy was gone (#1725).
const primary = app.requestSingleInstanceLock();
if (!primary) {
  app.quit();
} else {
  app.on("second-instance", () => openWindow());
}
app.setAppUserModelId(APP_ID);

// ── state ───────────────────────────────────────────────────────────────────
let tray = null;
let win = null;
/** A detached window's closing, for a main page that did not exist yet to hear
 *  it (the window was closed to the tray): sent once that page has loaded. */
const pendingClosed = [];
function sendClosed(note) {
  if (win && !win.isDestroyed() && !win.webContents.isLoading()) win.webContents.send("ccdeck:windows:closed", note);
  else pendingClosed.push(note);
}
let windowOrigin = null;      // the deck origin the window shows, which its handlers hold links to
// Terminal tear-off: the windows a Workspace pane was moved into, by id, and
// the integration panels moved into windows of their own (`p-<kind>`).
// Each is { win, shown, intent }; `intent` is how its page asked to be closed.
const detached = new Map();
let detachedOrigin = null;    // the origin they show, followed to a new deck like windowOrigin
let restoreQueue = new Set();  // saved ids started but not yet opened, still counted by detachedIds
let detachedRestorePending = true;  // the remembered ones reopen with the first main window
let appQuitting = false;      // set by the first before-quit, before any window is destroyed
let deck = null;              // { pid, port, token, version }
let stream = null;
let model = null;             // TrayModel from dist/lib/tray-model.mjs
let chimeFiles = {};          // CHIME_FILES from dist/lib/chime-wav.mjs
let snapshot = { icon: "offline", waiting: 0, running: 0, title: "ccdeck", blocked: [] };
let notifyOn = null;          // the deck's own switch, read from /api/prefs
let providerStatus = null;    // the deck's last /api/provider-status answer (#1311)
let incidentsOf = null;       // the page's reading of it, from dist/lib/provider-status.mjs
let safeStatusPage = null;    // and the page's rule for which links are status pages
let accountRoster = { claude: null, codex: null, codexRevision: 0 }; // the deck's last account lists, for the Accounts submenu
let accountsAt = 0;           // when they were last asked
let accountsAsking = false;
let trayAccounts = null;      // dist/lib/tray-accounts.mjs: trayAccountRows, switchFailureText
let redraw = null;
let menuSwap = null;          // tray-menu-swap.mjs, once the tray exists
const ownDeck = createOwnDeck(); // the deck process this app started, if it did
let starting = null;          // the start in flight, so two clicks start one deck
let startFailed = null;       // why the app's own deck did not start, until a deck answers
let sayingStartFailed = false;
let restarting = null;        // since when a restart has been asked for, until a new deck answers
let updater = null;           // updater.mjs, created once the app is ready
let quietSince = null;        // since when the window is unfocused and no deck is starting (#1187)
let idleSince = null;         // since when no agent is working or waiting
let behindSince = null;       // since when an update has been ready, in this process
let postponedUntil = null;    // until when "Later" holds the quiet install off
let updateNoticeVersion = null; // last version whose ready notice was shown (#1182)
let updateNoticePrompting = false;
let asking = 0;                // questions from ask() on screen now
let askingToQuit = false;      // the Quit question is on screen (app-menu.mjs)
// The attached deck's own versions (deck-drift.mjs): what it serves and what
// its install holds, from /api/version, and when that was last asked.
let deckVersions = null;
let deckVersionsAt = 0;
let deckAutoUpdate = null;    // the deck's own "update by itself" switch, from /api/prefs
let deckRestartTried = null;  // the last restart asked of a deck for its newer install: { to, outcome, at, pid }
let deckDriftSaid = "";       // what the log last said about it
let deckRestartAsking = false; // the switch is being read again before an ask
let olderVersionOf = null;    // running-deck.mjs olderVersion, from the deck this app carries

// ── the tray ────────────────────────────────────────────────────────────────
function trayImage(icon) {
  return nativeImage.createFromPath(join(icons, trayIconFile(process.platform, icon)));
}

/** The menu's template for the state the app is in now — see tray-menu.mjs,
 *  which owns its rows, and tray-menu-swap.mjs, which decides when the tray
 *  is handed a new one. What each row does is below, and reads this file's
 *  variables when it is clicked rather than when the menu was drawn. */
function buildMenu() {
  return trayMenuItems({
    language: language(),
    now: Date.now(),
    snapshot,
    deck,
    starting,
    restarting,
    startFailed,
    notifyOn,
    openAtLogin: openAtLogin(loginItemOptions()),
    appVersion: app.getVersion(),
    update: updater?.state ?? { status: "idle" },
    updateAsksPassword: !!updater && !updater.canInstallUnattended(),
    // Read against now, so an answer held past its expiry leaves the menu on
    // the next redraw rather than at the next ask.
    incidents: incidentsOf?.(providerStatus, Date.now()) ?? [],
    drift: olderVersionOf ? trayDrift(deckVersions, olderVersionOf) : null,
    // The page's own rules for who can be switched to, in the app's language.
    accounts: deck && trayAccounts
      ? trayAccounts.trayAccountRows({ claude: accountRoster.claude, codex: accountRoster.codex, locale: app.getLocale(), nowSec: Math.floor(Date.now() / 1000) })
      : null,
  }, TRAY_ACTIONS);
}

const TRAY_ACTIONS = {
  openWindow: () => openWindow(),
  // A blocked session's row: that session, in Chat.
  openSession: id => openSession(id),
  // Only for a deck that came up: openWindow with none starts another.
  startDeck: () => ensureDeck().then(found => { if (found) openWindow(); }).catch(err => trace(`start failed: ${err?.message ?? err}`)),
  openInBrowser: () => deck && shell.openExternal(`http://127.0.0.1:${deck.port}/`),
  toggleNotifications: () => toggleNotifications(),
  switchAccount: row => switchAccount(row),
  setOpenAtLogin: checked => { if (!setOpenAtLogin(checked, loginItemOptions())) trace(`could not ${checked ? "set" : "clear"} start at login`); scheduleRedraw(); },
  restartToUpdate: () => updater.restartNow(),
  checkForUpdates: () => updater?.check(),
  restartDeck: () => restartDeck(),
  // incidentsOf has already held the link to https on one of the two status
  // hosts, and it is asked again here, at the one call that hands a URL to the
  // operating system: two checks in two files cost nothing, and this one is
  // beside the call it guards.
  openStatusPage: href => { if (safeStatusPage?.(href)) shell.openExternal(href); },
  quit: () => app.quit(),
};

/** What login-item.mjs needs to register this app: the binary, and for a
 *  development run the app's directory after it, or Electron would start its
 *  own default app at login. */
function loginItemOptions() {
  return { platform: process.platform, app, execPath: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()], env: process.env };
}

/** Redraw the icon, the count, the tooltip and the menu — coalesced, because
 *  a reconnect replays up to two thousand events and each one changes the
 *  board. */
function scheduleRedraw() {
  if (redraw) return;
  redraw = setTimeout(() => {
    redraw = null;
    if (model) snapshot = model.snapshot();
    offerReadyUpdate();
    if (!tray) return;
    tray.setImage(trayImage(snapshot.icon));
    // macOS draws text beside a menu-bar icon; nowhere else can.
    if (process.platform === "darwin") tray.setTitle(snapshot.waiting > 0 ? ` ${snapshot.waiting}` : "");
    tray.setToolTip(trayTooltip({ restarting, starting, deck, snapshot, startFailed, language: language() }));
    // Only when what it says has changed, and not while it is open: a new
    // menu closes the one somebody is reading (tray-menu-swap.mjs).
    menuSwap?.refresh();
  }, 150);
}

/**
 * Linux: every half minute, ask the panel whether it still holds this app's
 * icon (#1630). A registration that fails once leaves the app with an icon
 * only it can see for as long as it runs, and only a new process registers
 * again — so a lost icon is counted here, and updateWhenQuiet restarts the app
 * at its next quiet spell. The same checks note whether the panel's watcher
 * has been seen on the bus, which is what holds every restart the app makes
 * by itself while the screen is locked (panelAway). See tray-presence.mjs.
 */
let trayMisses = 0;
let trayRestartAt = null;         // the last restart for the icon's sake, from desktop-state.json
let trayRestartOutcomeSaid;       // what it came to: tray-presence.mjs trayRestartOutcome, or "pending"
let trayOutcomeToRead = false;    // this process is the one that restart started
let trayWatcherSeen = false;      // the watcher has been on the bus in this run
let trayWatcherLast = null;       // and whether it was at the last check
let trayStartedWithWatcher = null;
let leaving = false;              // a restart the app made by itself is under way
function watchTray() {
  if (process.platform !== "linux") return;
  const state = desktopState.read();
  trayRestartAt = state.trayRestartAt ?? null;
  // 3.32.1 wrote whether the icon was back as a boolean; false was a restart
  // not read yet.
  trayRestartOutcomeSaid = state.trayRestartOutcome
    ?? (state.trayBackAfterRestart === true ? "back" : state.trayBackAfterRestart === false ? "pending" : undefined);
  trayOutcomeToRead = trayRestartOutcomeSaid === "pending";
  // Asked as the tray is made: whether this process had a watcher to register
  // with, which tells a restart that failed from one the lock screen explains.
  trayCheck().then(({ watcher }) => {
    trayStartedWithWatcher = watcher;
    trayWatcherLast = watcher;
    if (watcher) trayWatcherSeen = true;
  });
  setInterval(async () => {
    if (leaving || quitting) return;
    const { watcher, registered } = await trayCheck();
    if (watcher) trayWatcherSeen = true;
    // Back after a locked screen: the quiet is measured from here, so the app
    // does not restart in the first seconds of somebody sitting down again.
    if (watcher === true && trayWatcherLast === false) quietSince = null;
    trayWatcherLast = watcher;
    const before = trayMisses;
    trayMisses = trayMissesNext(trayMisses, registered);
    if (before < MISSES_BEFORE_RESTART && trayMisses >= MISSES_BEFORE_RESTART) {
      trace("the panel holds no tray icon of this app's; restarting at the next quiet spell");
    }
    const outcome = trayOutcomeNext({ said: trayRestartOutcomeSaid, toRead: trayOutcomeToRead, startedWithWatcher: trayStartedWithWatcher, registered });
    if (outcome) {
      try {
        desktopState.merge({ trayRestartOutcome: outcome, trayBackAfterRestart: undefined });
        trayRestartOutcomeSaid = outcome;
        trayOutcomeToRead = false;
        trace(`the restart for the tray icon came to: ${outcome}`);
      } catch { /* read again at the next check */ }
    }
  }, 30_000);
}

/**
 * Linux: has the panel that shows tray icons gone from the bus, under a locked
 * screen, since this app saw it? GNOME takes it away while the screen is
 * locked, and a version started then never shows its icon — so no restart the
 * app makes by itself goes ahead until it is back. Asked of the bus at the
 * moment of restarting; the lock only when the watcher is gone.
 */
function panelAway() {
  if (process.platform !== "linux" || !trayWatcherSeen) return false;
  const watcherNow = watcherOnBusNow();
  return selfRestartHeld({ watcherSeen: trayWatcherSeen, watcherNow, locked: watcherNow === false ? screenLockedNow() : null });
}

// ── the deck ────────────────────────────────────────────────────────────────
/** The page's own code, bundled into dist/lib by vite.tray.config.mjs: the
 *  board the tray counts with, and the names the tones were written under. */
async function loadModel() {
  const { createTrayModel } = await import(pathToFileURL(join(here, "dist", "lib", "tray-model.mjs")).href);
  model = createTrayModel();
  ({ CHIME_FILES: chimeFiles } = await import(pathToFileURL(join(here, "dist", "lib", "chime-wav.mjs")).href));
  ({ incidentsOf, safeStatusPage } = await import(pathToFileURL(join(here, "dist", "lib", "provider-status.mjs")).href));
  trayAccounts = await import(pathToFileURL(join(here, "dist", "lib", "tray-accounts.mjs")).href);
}

async function refreshPrefs() {
  if (!deck) { notifyOn = null; return; }
  try {
    const { json } = await deckJson(deck, "/api/prefs");
    notifyOn = json?.prefs?.notifications === true;
    // The switch the deck's own away-update obeys, on by default as there.
    deckAutoUpdate = json?.prefs ? json.prefs.autoUpdate !== false : null;
  } catch { notifyOn = null; deckAutoUpdate = null; }
  scheduleRedraw();
}

/**
 * Ask the attached deck which version it serves and which one its install
 * holds (deck-drift.mjs), and settle a restart the app asked of it: the new
 * deck answering on the version asked for is the restart landing, and one
 * still on the old version is a restart that did not do what it was for —
 * said, and not asked again for that version.
 */
async function refreshDeckVersion() {
  const asked = deck;
  if (!asked) return;
  deckVersionsAt = Date.now();
  try {
    if (!olderVersionOf) ({ olderVersion: olderVersionOf } = await import(pathToFileURL(join(deckRoot(), "src", "server", "running-deck.mjs")).href));
    // The deck may ask npm on the way (an hourly lookup with its own deadline).
    const { json } = await deckJson(asked, "/api/version", { timeoutMs: 20_000 });
    // Only for the deck it was asked of, as refreshProviderStatus.
    if (asked !== deck) return;
    deckVersions = versionsOf(json);
    const came = landing({ tried: deckRestartTried, pid: asked.pid, serving: deckVersions?.serving, olderVersion: olderVersionOf, now: Date.now() });
    if (came === "landed") {
      trace(`the deck restarted into v${deckVersions.serving}`);
      deckRestartTried = null;
    } else if (came === "failed") {
      trace(`the deck restart for v${deckRestartTried.to} came back on v${deckVersions?.serving ?? "?"}; left to the tray's Restart`);
      deckRestartTried = { ...deckRestartTried, outcome: "failed", at: Date.now() };
    }
  } catch { /* the last answer stays; the next look asks again */ }
  scheduleRedraw();
}

/** What the status pages say, asked of the deck (#1311), which reads them at
 *  most once every three minutes whoever asks. Twelve seconds: the deck may
 *  have to read a page first, and a page read has eight of its own. */
async function refreshProviderStatus() {
  const asked = deck;
  if (!asked) return;
  try {
    const { json } = await deckJson(asked, "/api/provider-status", { timeoutMs: 12_000 });
    // Only for the deck it was asked of: a restart can land while this is out,
    // and attach() has cleared the old deck's answer for a reason.
    if (json?.ok && asked === deck) providerStatus = json;
  } catch { /* the last answer stays, and incidentsOf expires it by its own clock */ }
  scheduleRedraw();
}

/** The deck's account lists, for the Accounts submenu: Claude's roster and
 *  Codex's profiles, each read where the Accounts panel reads it. Asked at most
 *  every half minute on the ten-second tick, and when `force`d (after a
 *  switch). A list that cannot be read is dropped, not kept: a menu offering
 *  accounts the deck no longer answers for would switch nothing. */
async function refreshAccounts(force = false) {
  const asked = deck;
  if (!asked || (!force && (accountsAsking || Date.now() - accountsAt < 30_000))) return;
  accountsAsking = true;
  accountsAt = Date.now();
  try {
    const [claude, codex] = await Promise.all([
      deckJson(asked, "/api/claude-accounts", { timeoutMs: 8000 }).catch(() => null),
      deckJson(asked, "/api/codex-profiles", { timeoutMs: 8000 }).catch(() => null),
    ]);
    if (asked !== deck) return;
    accountRoster = {
      claude: claude?.status === 200 && claude.json?.ok && Array.isArray(claude.json.accounts) ? claude.json.accounts : null,
      codex: codex?.status === 200 && Array.isArray(codex.json?.profiles) ? codex.json.profiles : null,
      codexRevision: codex?.json?.revision ?? 0,
    };
  } finally { accountsAsking = false; }
  scheduleRedraw();
}

/** A row of the Accounts submenu was pressed: the same two calls the panel
 *  makes, through the deck's own routes (so its guards and its refusals), and
 *  a notification in the app's own voice when one does not take. */
async function switchAccount(row) {
  const asked = deck;
  if (!asked || !trayAccounts || row.checked) return;
  const locale = app.getLocale();
  let outcome;
  try {
    if (row.provider === "claude") {
      const { status, json } = await deckJson(asked, "/api/claude-accounts/switch", { method: "POST", body: { account: row.id }, timeoutMs: 30_000 });
      outcome = { status, body: json };
    } else {
      // The revision is read again first: the one held may be half a minute old,
      // and a switch against an old one is refused as a conflict.
      const fresh = await deckJson(asked, "/api/codex-profiles", { timeoutMs: 8000 }).catch(() => null);
      const revision = fresh?.json?.revision ?? accountRoster.codexRevision;
      const { status, json } = await deckJson(asked, "/api/codex-profile-select", { method: "POST", body: { id: row.id, expectedRevision: revision, operationId: randomUUID() }, timeoutMs: 30_000 });
      outcome = { status, body: json };
    }
  } catch { outcome = { unreachable: true }; }
  const text = trayAccounts.switchFailureText({ provider: row.provider, outcome, name: row.name, num: typeof row.id === "number" ? row.id : undefined, locale });
  if (text) {
    trace(`switch to ${row.provider} account failed`);
    showNotification({ title: row.name, body: text, silent: true });
  }
  await refreshAccounts(true).catch(() => {});
  scheduleRedraw();
}

async function toggleNotifications() {
  if (!deck || notifyOn === null) return;
  try {
    const { json } = await deckJson(deck, "/api/prefs", { method: "POST", body: { notifications: !notifyOn } });
    notifyOn = json?.prefs?.notifications === true;
  } catch { /* the menu keeps saying what the file says */ }
  scheduleRedraw();
}

/** Attach to a deck, or to a different one than before (a restart gives a new
 *  pid and a new token). */
function attach(found) {
  if (deck && found && deck.pid === found.pid && deck.token === found.token) return;
  // A different deck answering is the restart having landed, and a start that
  // failed before it is not what the tray has to say any more.
  if (found && restarting) restarting = null;
  if (found) startFailed = null;
  stream?.close();
  stream = null;
  deck = found ?? null;
  // A deck on another port: an open window goes with it, or it would go on
  // retrying a port nobody listens on (originToFollow).
  const moveTo = win && !win.isDestroyed() ? originToFollow(windowOrigin, deck) : null;
  if (moveTo) {
    trace(`window follows the deck to ${moveTo}`);
    windowOrigin = moveTo;
    win.loadURL(`${moveTo}/`);
  }
  // The detached windows go with it too, each to its own hash.
  const detachedTo = detached.size ? originToFollow(detachedOrigin, deck) : null;
  if (detachedTo) {
    detachedOrigin = detachedTo;
    for (const [id, each] of detached) if (!each.win.isDestroyed()) each.win.loadURL(windowUrl(detachedTo, id));
  }
  // Another deck's answer is not this one's, and no deck has none.
  providerStatus = null;
  accountRoster = { claude: null, codex: null, codexRevision: 0 };
  accountsAt = 0;
  deckVersions = null;
  deckVersionsAt = 0;
  model?.reset();
  model?.setConnected(false);
  scheduleRedraw();
  if (!deck) return;
  refreshAccounts(true).catch(() => {});
  stream = openTrayStream(deck, {
    connected: () => { model.reset(); model.setConnected(true); scheduleRedraw(); },
    hook: env => { model.apply(env); scheduleRedraw(); },
    // On every attach and reconnect, whichever look found the deck: the one
    // place that sees every deck the app ends up on (deck-drift.mjs).
    live: () => { refreshPrefs(); publishUpdateState(); refreshProviderStatus(); refreshDeckVersion(); },
    notify: n => showNotification(n),
    restartUpdate: request => {
      const version = request?.version;
      if (restartReadyUpdate(updater, version)) trace(`window requested verified update ${version}`);
      else trace(`ignored window update request ${version ?? "without a version"}`);
    },
    // The window's dialog has put this version's Restart to update in front
    // of the person, which is the one notice a version gets (#1182). Without
    // this the native sheet still owed its own, and arrived on top of the
    // window's offer, or after the person had already closed it, to ask the
    // same question a second time.
    checkUpdate: () => { void updater?.check().then(() => publishUpdateState()).catch(() => publishUpdateState()); },
    updateSeen: request => {
      if (matchesReadyUpdate(updater, request?.version)) rememberUpdateNotice(updater.state.version);
    },
    lost: () => { model.setConnected(false); scheduleRedraw(); discoverSoon(); },
  });
}

function publishUpdateState() {
  if (!deck || !updater) return;
  const { status, version = null, kind } = updater.state;
  deckJson(deck, "/api/desktop-update", { method: "POST", body: { status, version, ...(kind ? { kind } : {}), canCheck: true } })
    .catch(err => trace(`could not publish update state: ${err?.message ?? err}`));
}

/**
 * A deck to attach to: the running one if there is one — started by
 * `npx ccdeck`, a login item, or this app last time — otherwise one of this
 * app's own. Waits for the new deck's discovery file, which it writes once it
 * is listening.
 */
async function ensureDeck() {
  await discover({ willStart: true });
  if (deck) return deck;
  if (starting) return starting;
  starting = (async () => {
    startFailed = null;
    scheduleRedraw();
    const logFile = join(app.getPath("logs"), "deck-app.log");
    // The wait ends when the deck exits, and a start that throws is a failed
    // start rather than a rejection — see startOwnDeck.
    const started = await startOwnDeck({
      logFile,
      start: exited => {
        const launcher = writeLauncher(process.execPath);
        ownDeck.track(startDeck({
          deckRoot: deckRoot(),
          appBinary: process.execPath,
          logFile,
          path: fromLoginShell().PATH,
          launcher,
        }), (code, signal) => {
          trace(`own deck exited ${code}`);
          discoverSoon();
          exited(code, signal);
        });
      },
      look: () => discover(),
      found: () => !!deck,
    });
    if (!started.ok && started.reason) {
      startFailed = started.reason;
      trace(`own deck did not start: ${started.reason.replace(/\n/g, " | ")}`);
      sayStartFailed(started.reason, logFile);
    }
    return deck;
  })();
  try { return await starting; } finally { starting = null; scheduleRedraw(); }
}

/**
 * Why the app's own deck did not start, in front of the person: in a terminal
 * the deck prints it where it stopped, and an app started from the Dock or at
 * login has nowhere else to say it. One at a time — a second failed start
 * while this is still up has the same reason.
 */
async function sayStartFailed(reason, logFile) {
  if (sayingStartFailed) return;
  sayingStartFailed = true;
  try {
    const { response } = await ask({
      type: "error",
      message: t(language(), "startFailed.message"),
      detail: t(language(), "startFailed.detail", { reason, logFile }),
      buttons: [t(language(), "common.ok"), t(language(), "startFailed.showLog")],
      defaultId: 0,
      cancelId: 0,
    });
    if (response === 1) shell.showItemInFolder(logFile);
  } catch (err) {
    trace(`could not say why the deck did not start: ${err?.message ?? err}`);
  } finally {
    sayingStartFailed = false;
  }
}

/**
 * Restart the deck (#1163) through the same route the page's own Restart uses,
 * so its supervisor brings the new one up on the same port and the tray simply
 * reattaches when the stream comes back. A deck that cannot restart itself —
 * unsupervised, with no log to replay, or hung and not answering — and was
 * started by this app is stopped and started again instead; one that belongs to a terminal is left
 * alone, and the menu says it could not.
 */
async function restartDeck() {
  if (!deck || restarting) return;
  // A RESTART THIS APP IS ALREADY DOING IS THE CHEAPEST MOMENT TO UPDATE
  // (#1187). The person asked for the deck to go down and come back; taking
  // the app through the same second, into the version already verified and
  // staged, costs them nothing more and saves the trip through the menu —
  // unless the install asks for a password (#1755), which is more than a
  // restart of the deck asked for.
  if (updater?.state.status === "ready" && updater.canInstallUnattended()) {
    trace(`restart takes the staged update ${updater.state.version}`);
    updater.restartNow();
    return;
  }
  restarting = Date.now();
  scheduleRedraw();
  const pressed = deck;
  const to = olderVersionOf ? trayDrift(deckVersions, olderVersionOf)?.to : null;
  let asked;
  try {
    asked = restartAsked(await deckJson(deck, "/api/restart", { method: "POST", body: {}, timeoutMs: 5000 }));
  } catch (err) {
    // The socket going away mid-answer is the restart; no answer at all is a
    // deck that is hung (#1782), and the app's own is stopped below.
    asked = restartAsked(err);
  }
  // A press that brings a newer install is settled as the app's own ask is:
  // by the version the deck answers with afterwards (refreshDeckVersion).
  if (asked && to) {
    deckRestartTried = { to, outcome: "asked", at: Date.now(), pid: pressed.pid };
    setTimeout(() => { void refreshDeckVersion(); }, LANDING_MS + 1000);
  }
  if (!asked && ownDeck.current()) {
    await stopOwnDeck();
    attach(null);
    await ensureDeck();
  }
  if (!asked && !ownDeck.current()) restarting = null;
  // A restart that never lands is not left saying it is happening.
  setTimeout(() => { if (restarting && Date.now() - restarting >= 30_000) { restarting = null; scheduleRedraw(); } }, 30_000);
  discoverSoon(1500);
  scheduleRedraw();
}

/** Stop the deck this app started, and only that one: a deck from a terminal
 *  or a login item is somebody else's, and outlives the app. */
async function stopOwnDeck() {
  const child = ownDeck.current();
  if (!child) return;
  try {
    if (deck) await deckJson(deck, "/api/shutdown", { method: "POST", body: {}, timeoutMs: 3000 });
  } catch { /* asked; the kill below is the fallback */ }
  await stopChild(child);
}

/** The version of the deck packed into this app. */
function bundledDeckVersion() {
  try { return JSON.parse(readFileSync(join(deckRoot(), "package.json"), "utf8")).version ?? ""; }
  catch { return ""; }
}

/**
 * Attach to the running deck — unless it is OLDER than the one this app
 * carries and `willStart` says the app's own deck starts next (ensureDeck), in
 * which case it is replaced, exactly as a newer `ccdeck` started in a terminal
 * replaces an older running one (running-deck.mjs `olderVersion`, the rule
 * `secondStart` uses). An older deck may not know the tray connection at all,
 * and would count the app as a page open forever — the notifications the app
 * exists to deliver would never come. Every other look attaches to it rather
 * than leave the machine with no deck (#1783) — see discoverPlan.
 */
async function discover({ willStart = false } = {}) {
  try {
    fromLoginShell();
    const decks = await findDecks(deckRoot());
    const found = decks[0] ?? null;
    const { olderVersion } = await import(pathToFileURL(join(deckRoot(), "src", "server", "running-deck.mjs")).href);
    const ours = bundledDeckVersion();
    if (discoverPlan({ found, ours, ownDeck: ownDeck.current(), starting, willStart, olderVersion }) === "replace") {
      trace(`replacing an older deck (${found.version || "unversioned"} on ${found.port}) with this app's ${ours}`);
      await deckJson(found, "/api/shutdown", { method: "POST", body: {}, timeoutMs: 3000 }).catch(() => {});
      // Until it has let go of its port, so the app's deck gets 4317 rather
      // than a random one beside it.
      for (let i = 0; i < 24; i++) {
        if (!(await findDecks(deckRoot())).some(d => d.pid === found.pid)) break;
        await new Promise(r => setTimeout(r, 250));
      }
      attach(null);
      return;
    }
    attach(found);
  } catch {
    attach(null);
  }
}
let discovering = null;
function discoverSoon(ms = 2000) {
  if (discovering) return;
  discovering = setTimeout(async () => { discovering = null; await discover(); }, ms);
}

// ── notifications ───────────────────────────────────────────────────────────
/** The tone the page would have played, as the sound the notification makes:
 *  a file in the app's Resources on macOS (scripts/chimes.mjs). Windows and
 *  Linux take no custom sound for an unpackaged app's notification, so there it
 *  is the system's own.
 *
 *  Named by CHIME_FILES, the list scripts/chimes.mjs wrote those files under,
 *  rather than by a copy of it: a copy that drifted would name a sound macOS
 *  cannot find, and the notification would arrive in silence. Loaded with the
 *  tray model, before any deck can ask for a notification. */
function showNotification({ title, body, chime, silent, session }) {
  if (!Notification.isSupported()) return;
  // Quiet when the deck says so — the account notifications, which are
  // operational news rather than a tone standing in for one — and otherwise as
  // before: with no file to name, Electron plays the system's default sound.
  const quiet = silent === true;
  const sound = process.platform === "darwin" ? chimeFiles[chime] : undefined;
  const n = new Notification({ title: String(title ?? "ccdeck"), body: String(body ?? ""), sound: quiet ? undefined : sound, silent: quiet });
  // A session's notification opens that session in Chat; the rest, the window.
  n.on("click", () => openSession(session));
  n.show();
}

/** The session the window is to open in Chat, `{ id, at }`, until a page
 *  takes it (session-link.mjs), or null. */
let heldSession = null;

/** Opens the window on `id` in Chat; on the window as it was when `id` is not
 *  a session's. The page takes the id (installSessionLinkIpc): one already
 *  loaded is told to, one still loading asks as it starts. */
function openSession(id) {
  heldSession = holdSession(id, Date.now());
  openWindow();
  if (heldSession) pokePage(win?.webContents);
}

// ── the window ──────────────────────────────────────────────────────────────
/** macOS: a menu-bar app with no window (no Dock tile, not in Cmd+Tab), and an
 *  ordinary app while its window is open — so the window orders, hides and
 *  switches like every other app's. Switched here rather than declared with
 *  LSUIElement: an app that declared itself an agent and then turned regular
 *  kept its window in front of the app the person had just clicked. */
function setRegular(regular) {
  if (process.platform !== "darwin") return;
  app.setActivationPolicy(regular ? "regular" : "accessory");
}

/** A line to ~/Library/Logs/ccdeck-desktop.log, for the window behaviour that
 *  only shows on a real desktop. */
function trace(line) {
  try {
    appendFileSync(join(app.getPath("logs"), "ccdeck-desktop.log"), `${new Date().toISOString()} ${line}\n`);
  } catch { /* a log that cannot be written is not worth failing over */ }
}

/** @param {boolean} steal Whether to pull OS-level activation to this app on
 *  top of showing the window — only for a person's own gesture (a tray click,
 *  a Dock reactivation, a second launch, a notification). The one caller that
 *  is not that is startup's own `if (deck) openWindow()`: an app relaunching
 *  itself after a quiet auto-update, or restored at login, opens with nobody
 *  having asked for it, and had no business pulling a person out of a
 *  fullscreen browser Space to do it (#1214). */
function openWindow(steal = true, customChrome = true) {
  if (!deck) {
    ensureDeck().then(found => { if (found) openWindow(steal); }).catch(err => trace(`start failed: ${err?.message ?? err}`));
    return;
  }
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    offerReadyUpdate();
    return;
  }
  // Kept where both handlers below read it when they are asked, rather than
  // copied into them: attach() moves it when the deck moves to another port.
  windowOrigin = deckOrigin(deck.port);
  // The way the last window was when it closed (#2466, window-place.mjs).
  const kept = desktopState.read().window;
  const workAreas = screen.getAllDisplays().map(d => d.workArea);
  const place = windowPlaceToOpen(kept, workAreas);
  // Which monitor a window opens on is only seen on a real desktop: what was
  // kept, the displays Electron reported and what was asked for go in the
  // log, and where the window really is once it shows, below.
  trace(`open: kept ${placeText(kept)}; displays ${workAreas.map(placeText).join(" | ")}; asking ${placeText(place.bounds)}`);
  // On macOS full screen is a Space of its own, and entering it takes the
  // person there: only when they opened the window themselves (#1214).
  const fullScreen = place.fullScreen && (steal || process.platform !== "darwin");
  win = new BrowserWindow({
    ...place.bounds,
    minWidth: WINDOW_MIN.width,
    minHeight: WINDOW_MIN.height,
    title: "ccdeck",
    ...(customChrome ? windowChrome(process.platform) : {}),
    backgroundColor: "#1f1f1f",
    // On macOS the click that brings the window back from another app only
    // raises it by default, and the page gives the keys back to the pane that
    // had them last: the terminal the person clicked needed a second click.
    // With this the first click reaches the page, as on Windows and Linux.
    acceptFirstMouse: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(here, "preload.cjs"),
      additionalArguments: customChrome ? [] : ["--ccdeck-native-chrome"],
      // The page's chimes: in a browser they wait for the first click to
      // unlock audio. An app the person opened on purpose need not.
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  if (customChrome && process.platform !== "darwin") win.setMenuBarVisibility(false);
  // Anything that leaves the deck opens in the person's own browser — a
  // login flow, a docs link — never inside this window, and anything that is
  // not a web page is not opened at all (nav.mjs).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (navigationFor(url, windowOrigin) !== "block") shell.openExternal(url);
    return { action: "deny" };
  });
  // A reload or a navigation drops whatever the page had asked of the menu:
  // a pane that had the keys when the page went cannot give them back.
  const contents = win.webContents;
  contents.on("did-start-navigation", (details) => {
    if (details?.isMainFrame && !details.isSameDocument) contents.setIgnoreMenuShortcuts(false);
  });
  win.webContents.on("will-navigate", (event, url) => {
    const where = navigationFor(url, windowOrigin);
    if (where === "stay") return;
    event.preventDefault();
    if (where === "external") shell.openExternal(url);
  });
  const created = win;
  // macOS hides the traffic lights in full screen, and the bar gives their
  // room back (desktop-titlebar.css). The page cannot tell full screen from a
  // window that only fills the screen, so the app marks the page with which,
  // and again after each load, for a page that reloads while in full screen.
  if (customChrome && process.platform === "darwin") {
    const sayFullScreen = () => {
      if (created.isDestroyed()) return;
      const on = created.isFullScreen() === true;
      created.webContents.executeJavaScript(`document.documentElement.dataset.desktopFullScreen = "${on}"`).catch(() => {});
    };
    created.on("enter-full-screen", sayFullScreen);
    created.on("leave-full-screen", sayFullScreen);
    contents.on("did-finish-load", sayFullScreen);
  }
  let shown = false;
  win.once("ready-to-show", async () => {
    // The app can attach to an older npm deck. Keep its native frame when that
    // page has no caption strip, so its toolbar remains clear and draggable.
    if (customChrome) {
      if (created.webContents.isLoading()) {
        await new Promise(resolve => created.webContents.once("did-finish-load", resolve));
      }
      if (created.isDestroyed() || created !== win) return;
      const supported = await created.webContents.executeJavaScript(
        'document.documentElement.dataset.desktopChrome === "true"',
      ).catch(() => false);
      if (created.isDestroyed() || created !== win) return;
      if (!supported) {
        created.once("closed", () => openWindow(steal, false));
        created.close();
        return;
      }
    }
    if (created.isDestroyed()) return;
    // maximize() shows the window by itself, already at its size; full screen
    // needs a window on screen to grow from.
    if (place.maximized) created.maximize();
    created.show();
    trace(`open: shown at ${placeText({ ...created.getBounds(), maximized: created.isMaximized() })}`);
    if (fullScreen) created.setFullScreen(true);
    shown = true;
    if (steal) app.focus({ steal: true });
    // The windows that were open when the app last quit come back once the
    // main one is on screen, once per launch, one at a time, and never take
    // focus (restoreDetached). A window closed before it was shown never gets
    // here, so the reopened one does it, and the restore is not lost.
    if (detachedRestorePending) {
      detachedRestorePending = false;
      restoreDetached();
    }
    offerReadyUpdate();
  });
  // Only a window that was shown: the one closed above for an older deck's
  // page never was, and its default size is not what anybody chose.
  win.on("close", () => { if (shown) keepWindowPlace(created); });
  win.on("focus", () => {
    trace(`focus onTop=${win?.isAlwaysOnTop()}`);
    offerReadyUpdate();
  });
  win.on("blur", () => trace(`blur onTop=${win?.isAlwaysOnTop()} visible=${win?.isVisible()}`));
  // The page's own load, for what was said while there was none.
  win.webContents.on("did-finish-load", () => {
    if (created.isDestroyed()) return;
    for (const note of pendingClosed.splice(0)) created.webContents.send("ccdeck:windows:closed", note);
  });
  win.on("closed", () => {
    win = null;
    windowOrigin = null;
    // A detached window still open keeps the app in the Dock and Cmd+Tab.
    setRegular(detached.size > 0);
  });
  setRegular(true);
  // The page reads this to word itself for a window and to drop the browser
  // notification section it has no use for here (src/web/in-app.ts).
  win.webContents.setUserAgent(`${win.webContents.getUserAgent()} ccdeck-desktop/${app.getVersion()}`);
  win.loadURL(`${windowOrigin}/`);
}

// ── detached windows ────────────────────────────────────────────────────────
/** Every id that is open or about to be restored, for the cap and for list(). */
function detachedIds() {
  const ids = [...detached.keys()];
  if (detachedRestorePending) {
    for (const entry of readDetached(desktopState.read().detached)) if (!ids.includes(entry.id)) ids.push(entry.id);
  }
  for (const id of restoreQueue) if (!ids.includes(id)) ids.push(id);
  return ids;
}

function keepDetached(next) {
  try { desktopState.merge({ detached: next }); } catch (err) { trace(`detached windows not kept: ${err?.message ?? err}`); }
}

/** How a detached window is now, as desktop-state.json keeps it. Normal
 *  bounds, so that un-maximizing after a restart goes back where it was. */
function detachedPlace(window) {
  return { bounds: window.getNormalBounds(), maximized: window.isMaximized() };
}

/** Write down where window `id` is. Does nothing for one that is no longer in
 *  the list (a user close has removed it), so a late move cannot bring it back. */
function keepDetachedPlace(id) {
  const each = detached.get(id);
  if (!each || each.win.isDestroyed() || !each.shown) return;
  keepDetached(updateDetached(desktopState.read().detached, id, detachedPlace(each.win)));
  keepPanelPlaceOf(id, each.win);
}

/** A panel window's place, kept after it closes: the next one for the same
 *  panel opens there (detached-windows.mjs placePanel). */
function keepPanelPlaceOf(id, window) {
  if (!isPanelId(id) || window.isDestroyed()) return;
  try {
    desktopState.merge({ panelPlaces: keepPanelPlace(desktopState.read().panelPlaces, id, detachedPlace(window)) });
  } catch (err) { trace(`panel window place not kept: ${err?.message ?? err}`); }
}

/** Every open detached window's place, written down as the app quits and
 *  before any window is destroyed: the list stays for the next launch. */
function keepAllDetached() {
  let list = readDetached(desktopState.read().detached);
  for (const [id, each] of detached) {
    if (each.win.isDestroyed() || !each.shown) continue;
    list = updateDetached(list, id, detachedPlace(each.win));
  }
  keepDetached(list);
}

function focusDetached(each) {
  if (each.win.isDestroyed()) return;
  if (each.win.isMinimized()) each.win.restore();
  each.win.show();
  each.win.focus();
}

/** Window `id` for a Workspace pane that left the main window, or for an
 *  integration panel (`p-<kind>`) moved into a window of its own.
 *  @param {{ at?: unknown, size?: unknown, saved?: { bounds: object|null, maximized: boolean } }} how
 *    `saved` is a remembered window being restored: it opens where it was, in
 *    the background. Without it the person just made the window, so it takes
 *    the focus, near the point they dropped it at; a panel's, where that
 *    panel's window last was when no point is named. */
function openDetached(id, { at, size, saved, onShown } = {}) {
  if (!deck || !isWindowId(id)) return false;
  const existing = detached.get(id);
  if (existing) { focusDetached(existing); return true; }
  detachedOrigin = deckOrigin(deck.port);
  const workAreas = screen.getAllDisplays().map(d => d.workArea);
  const primary = screen.getPrimaryDisplay().workArea;
  const lastPanel = isPanelId(id) && !saved ? readPanelPlaces(desktopState.read().panelPlaces)[id] ?? null : null;
  const bounds = saved
    ? placeRestored(saved.bounds, workAreas, primary)
    : isPanelId(id)
      ? placePanel(at, size, lastPanel, workAreas, screen.getCursorScreenPoint(), primary)
      : placeNew(at, size, workAreas, screen.getCursorScreenPoint(), primary);
  const maximize = saved ? saved.maximized : lastPanel?.maximized === true && !pointOf(at);
  trace(`detached ${id}: ${saved ? "restoring" : "opening"} at ${placeText(bounds)}`);
  const created = new BrowserWindow({
    ...bounds,
    minWidth: Math.min(WINDOW_MIN.width, bounds.width),
    minHeight: Math.min(WINDOW_MIN.height, bounds.height),
    title: "ccdeck",
    backgroundColor: "#1f1f1f",
    // The same first click as the main window's (above).
    acceptFirstMouse: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(here, "preload.cjs"),
      // The native frame: the page draws no caption strip of its own here.
      additionalArguments: ["--ccdeck-native-chrome", `--ccdeck-detached=${id}`],
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  const each = { win: created, shown: false, intent: "close" };
  detached.set(id, each);
  if (process.platform !== "darwin") created.removeMenu();
  const contents = created.webContents;
  // The same rules as the main window: links leave for the person's browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (navigationFor(url, detachedOrigin) !== "block") shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("did-start-navigation", details => {
    if (details?.isMainFrame && !details.isSameDocument) contents.setIgnoreMenuShortcuts(false);
  });
  contents.on("will-navigate", (event, url) => {
    const where = navigationFor(url, detachedOrigin);
    if (where === "stay") return;
    event.preventDefault();
    if (where === "external") shell.openExternal(url);
  });
  created.once("ready-to-show", () => {
    if (created.isDestroyed()) return;
    if (maximize) created.maximize();
    // A restored window never pulls the person out of what they are doing
    // (#1214); one they just made is theirs to use.
    if (saved) {
      const reducedMotion = systemPreferences.getAnimationSettings?.().prefersReducedMotion === true;
      fadeIn(created, () => created.showInactive(), { reducedMotion });
    } else created.show();
    each.shown = true;
    onShown?.();
    if (!saved) {
      created.focus();
      keepDetached(addDetached(desktopState.read().detached, { id, ...detachedPlace(created) }));
    }
  });
  let saveTimer = null;
  const later = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => keepDetachedPlace(id), 400);
  };
  for (const event of ["resize", "move", "maximize", "unmaximize"]) created.on(event, later);
  created.on("close", () => {
    clearTimeout(saveTimer);
    // Quitting closes every window and keeps the list (keepAllDetached ran
    // first); only the person closing one takes it out of the list. A panel's
    // place stays for its next window either way.
    if (each.shown) keepPanelPlaceOf(id, created);
    if (appQuitting) return;
    keepDetached(removeDetached(desktopState.read().detached, id));
  });
  created.on("closed", () => {
    detached.delete(id);
    onShown?.();
    if (appQuitting) return;
    sendClosed({ id, intent: each.intent === "back" ? "back" : "close" });
    if (each.intent === "back") openWindow();
    if (!win) setRegular(detached.size > 0);
  });
  setRegular(true);
  contents.setUserAgent(`${contents.getUserAgent()} ccdeck-desktop/${app.getVersion()}`);
  created.loadURL(windowUrl(detachedOrigin, id));
  return true;
}

/** The detached windows the last run left open, back where they were. */
function restoreDetached() {
  const entries = readDetached(desktopState.read().detached);
  for (const entry of entries) restoreQueue.add(entry.id);
  restoreInSequence(entries, entry => new Promise(resolve => {
    restoreQueue.delete(entry.id);
    if (!openDetached(entry.id, { saved: { bounds: entry.bounds, maximized: entry.maximized }, onShown: resolve })) resolve();
  })).finally(() => restoreQueue.clear());
}

/** Write down how the window is as it closes, for the next one to open the
 *  same way (#2466, window-place.mjs). Every way the app ends goes through
 *  app.quit(), which closes the window first, so this runs for those too —
 *  the restarts into an update and for the tray icon among them.
 *
 *  Where the window is drawn now goes with its normal bounds: on macOS those
 *  of a zoomed or full-screen window can still name the display it opened on
 *  (window-place.mjs). */
function keepWindowPlace(window) {
  const bounds = window.getBounds();
  const place = windowPlaceToKeep({
    normal: window.getNormalBounds(),
    bounds,
    maximized: window.isMaximized(),
    fullScreen: window.isFullScreen(),
  }, screen.getAllDisplays().map(d => d.workArea));
  if (!place) return;
  trace(`close: keeping ${placeText(place)} (window at ${placeText(bounds)})`);
  try { desktopState.merge({ window: place }); } catch (err) { trace(`window place not kept: ${err?.message ?? err}`); }
}

/** How long after macOS says the app let go before looking: the app's own
 *  switch from accessory to regular can take the keyboard away for a moment
 *  and hand it straight back, and a look taken then would be wrong. */
const RESIGN_SETTLE_MS = 250;

/** macOS: the window closes when another app takes the keyboard while the
 *  window stands over that app's full-screen Space, where it cannot step back
 *  and would only stay in front (#1214, fullscreen-space.mjs). The menu bar
 *  opens it again over wherever the person is then. On a desktop it steps
 *  back like any window, and nothing here happens. Never with a question on
 *  screen: a sheet closed with its window is a question nobody answered. */
async function stepAsideFromFullScreen() {
  if (process.platform !== "darwin" || !win || win.isDestroyed() || !win.isVisible()) return;
  await new Promise(resolve => setTimeout(resolve, RESIGN_SETTLE_MS));
  const here = win;
  if (!here || here.isDestroyed() || here.isFocused() || updateNoticePrompting || asking > 0) return;
  const display = screen.getDisplayMatching(here.getBounds()).bounds;
  if (!overFullScreen(await windowsOnScreen(), process.pid, display)) return;
  if (here !== win || here.isDestroyed() || here.isFocused()) return;
  trace("close: another app took the keyboard over its full-screen Space");
  here.close();
}

// ── first run ───────────────────────────────────────────────────────────────
// What this app remembers between launches — see desktop-state.mjs.
const desktopState = createDesktopState(() => join(app.getPath("userData"), "desktop-state.json"));

// Custom notification sounds and voices (#1207): local app data the page
// reaches through preload.cjs by opaque id, never by path. What may be stored,
// and how much of it, is notification-audio-store.mjs; who may ask is here.
const notificationAudio = createNotificationAudioStore(() => join(app.getPath("userData"), "notification-audio.json"));

/** Whether an IPC call came from the deck's own page in the deck's own window.
 *  The preload runs in whatever this window shows, and navigation is already
 *  held to the deck's origin (nav.mjs) — but that is the window's rule, and a
 *  handler that trusted it would be one missed redirect from answering some
 *  other site. So the door checks for itself, as Electron's security guidance
 *  asks: the sender must be this window, and the frame must be on the origin
 *  the window was opened at. */
function fromDeckPage(event) {
  if (!deck || !(isMainSender(event) || detachedIdOf(event))) return false;
  const url = event.senderFrame?.url;
  return typeof url === "string" && navigationFor(url, `http://127.0.0.1:${deck.port}`) === "stay";
}

function isMainSender(event) {
  return !!win && !win.isDestroyed() && event.sender.id === win.webContents.id;
}

/** The id of the live detached window `event` came from, or null. */
function detachedIdOf(event) {
  for (const [id, each] of detached) {
    if (!each.win.isDestroyed() && each.win.webContents.id === event.sender.id) return id;
  }
  return null;
}

/** The stricter door: the deck's page in the MAIN window only. For what has no
 *  meaning in a detached window — the session a notification opened, the
 *  caption colours and menu of a custom title bar, the notification sounds
 *  (the main page alone plays them) and the folder dialog, which is the New
 *  session dialog's and attaches to the main window. */
function fromMainPage(event) {
  return fromDeckPage(event) && isMainSender(event);
}

/** A page that starts asks once for the session a notification or a tray
 *  row opened the window for (preload.cjs), and gets it once. */
function installSessionLinkIpc() {
  ipcMain.handle(SESSION_TAKE_CHANNEL, event => {
    if (!fromMainPage(event) || event.senderFrame !== event.sender.mainFrame) return null;
    const id = takeHeld(heldSession, Date.now());
    heldSession = null;
    return id;
  });
}

function installWindowChromeIpc() {
  ipcMain.handle("ccdeck:window:colors", (event, value) => {
    if (!fromMainPage(event) || event.senderFrame !== event.sender.mainFrame) return;
    const colors = titlebarColors(value);
    if (colors && process.platform !== "darwin") win.setTitleBarOverlay(colors);
  });
  ipcMain.handle("ccdeck:window:menu", event => {
    if (!fromMainPage(event) || event.senderFrame !== event.sender.mainFrame) return;
    Menu.getApplicationMenu()?.popup({ window: win, x: 10, y: TITLEBAR_HEIGHT });
  });
}

/**
 * The terminal pane's keys. On Windows and Linux the application menu binds
 * Ctrl+R (reload), Ctrl+W, Ctrl+Q, and through Edit Ctrl+C, Ctrl+V, Ctrl+A and
 * Ctrl+Z; a menu shortcut is taken before the page sees the key, so in the
 * pane Ctrl+R reloaded the whole deck instead of reaching Claude Code's
 * history search, and Ctrl+C copied instead of interrupting. While the pane
 * has the keys the menu's shortcuts are ignored for this window
 * (setIgnoreMenuShortcuts, which leaves the page's own keydown alone), and
 * they come back the moment it gives them up, or the page goes. macOS menus
 * use Cmd, which no terminal program reads, so there the menu keeps them.
 */
function installTerminalKeysIpc() {
  ipcMain.handle("ccdeck:terminal:keys", (event, owned) => {
    if (!fromDeckPage(event) || event.senderFrame !== event.sender.mainFrame) return;
    if (process.platform === "darwin") return;
    event.sender.setIgnoreMenuShortcuts(owned === true);
  });
}

/**
 * Ctrl+V on a Mac keyboard pastes in the terminal pane, as Cmd+V does
 * (terminal-keys.ts, pasteWay): the page keeps the key from xterm and asks for
 * the paste. A page cannot paste by itself, so the app pastes for it,
 * into the focused field, and the pane's paste listener takes the text as it
 * takes Cmd+V's. Only for a Ctrl+V this process saw arrive in that same window
 * a moment before, so the page reads nothing off the clipboard without the
 * person's own key. Windows and Linux browsers paste on Ctrl+V themselves.
 */
const CTRL_V_FRESH_MS = 1000;
const ctrlVAt = new WeakMap();
function isCtrlV(input) {
  if (!input?.control || input.meta || input.alt || input.shift) return false;
  return String(input.key ?? "").toLowerCase() === "v" || input.code === "KeyV";
}
function installTerminalPasteIpc() {
  if (process.platform !== "darwin") return;
  app.on("web-contents-created", (_event, contents) => {
    contents.on("before-input-event", (_e, input) => {
      if (input?.type === "keyDown" && isCtrlV(input)) ctrlVAt.set(contents, Date.now());
    });
  });
  ipcMain.handle("ccdeck:terminal:paste", event => {
    if (!fromDeckPage(event) || event.senderFrame !== event.sender.mainFrame) return false;
    const at = ctrlVAt.get(event.sender);
    ctrlVAt.delete(event.sender);
    if (typeof at !== "number" || Date.now() - at > CTRL_V_FRESH_MS) return false;
    if (!event.sender.isFocused()) return false;
    event.sender.paste();
    return true;
  });
}

/**
 * New session's "Choose another folder…" (internal #106): the system's own
 * folder dialog, attached to the window. The page sends nothing — no path to
 * start from, no title — and hears back one thing: the folder the person
 * chose, or null when they closed the dialog. The person picks it; the page
 * never names a folder for the app to read. One dialog at a time: a second
 * press while one is open gets null instead of a second dialog. The deck
 * still checks the folder before any agent starts in it.
 */
let choosingFolder = false;
function installFolderPickerIpc() {
  ipcMain.handle("ccdeck:folder:choose", async event => {
    if (!fromDeckPage(event) || event.senderFrame !== event.sender.mainFrame) return null;
    // The dialog attaches to the main window; a detached one has no such question.
    if (!isMainSender(event)) return null;
    if (choosingFolder) return null;
    choosingFolder = true;
    try {
      const parent = await windowOnScreen(ON_SCREEN_WAIT_MS);
      asking += 1;
      try {
        const options = { title: t(language(), "folder.title"), buttonLabel: t(language(), "folder.button"), properties: ["openDirectory", "dontAddToRecent"] };
        const out = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options));
        return out.canceled || !out.filePaths?.length ? null : String(out.filePaths[0]);
      } finally {
        asking -= 1;
      }
    } finally {
      choosingFolder = false;
    }
  });
}

function installMemoryFileIpc() {
  ipcMain.handle("ccdeck:memory-file:open", (event, ref) => {
    if (!fromDeckPage(event) || event.senderFrame !== event.sender.mainFrame) return false;
    const selectedDeck = deck;
    const frame = event.senderFrame;
    return openMemoryFileInApp(selectedDeck, ref, {
      openPath: path => shell.openPath(path),
      canOpen: () => deck === selectedDeck && fromDeckPage(event) && event.senderFrame === frame
        && event.senderFrame === event.sender.mainFrame,
    });
  });
}

/**
 * Terminal tear-off. Open, focus and list answer to any deck page, main
 * or detached (a pane can leave a detached window too, and a detached page
 * brings "main" forward); close answers to a detached page about itself only.
 * Every argument is checked here: the page may send anything.
 */
function installDetachedWindowsIpc() {
  ipcMain.handle("ccdeck:windows:open", (event, id, at, size) => {
    if (!fromDeckPage(event) || event.senderFrame !== event.sender.mainFrame) return false;
    const verdict = canOpen(id, detachedIds());
    if (!verdict.ok) return false;
    return openDetached(id, { at: pointOf(at) ?? undefined, size: sizeOf(size) ?? undefined });
  });
  ipcMain.handle("ccdeck:windows:focus", (event, id) => {
    if (!fromDeckPage(event) || event.senderFrame !== event.sender.mainFrame) return false;
    if (id === "main") { openWindow(); return true; }
    const each = isWindowId(id) ? detached.get(id) : null;
    if (!each) return false;
    focusDetached(each);
    return true;
  });
  // The terminal windows only, as the page's contract has it: a panel's
  // window answers the windows' census itself (src/web/use-panel-windows.ts).
  ipcMain.handle("ccdeck:windows:list", event => {
    if (!fromDeckPage(event) || event.senderFrame !== event.sender.mainFrame) return [];
    return detachedIds().filter(isDetachedId);
  });
  ipcMain.handle("ccdeck:windows:close", (event, intent) => {
    if (!fromDeckPage(event) || event.senderFrame !== event.sender.mainFrame) return;
    const id = detachedIdOf(event);
    if (!id || !isCloseIntent(intent)) return;
    const each = detached.get(id);
    each.intent = intent;
    each.win.close();
  });
}

function installNotificationAudioIpc() {
  const handle = (name, run) => ipcMain.handle(`ccdeck:notification-audio:${name}`, (event, arg) => {
    if (!fromMainPage(event)) throw new Error("Notification audio is only available to the deck.");
    return run(arg);
  });
  handle("list", () => notificationAudio.list());
  handle("get", id => notificationAudio.get(id));
  handle("put", asset => { notificationAudio.put(asset); });
  handle("remove", id => { notificationAudio.remove(id); });
}

/** How long a question waits for the window to reach the screen before it is
 *  asked app-modally instead. Longer than a deck's page takes to paint, short
 *  enough that a window which never comes does not hold the question forever. */
const ON_SCREEN_WAIT_MS = 5_000;

/**
 * The window once it is actually on screen, or null.
 *
 * A dialog attached to a window that has not been shown yet ENDS THE APP on
 * Wayland: the compositor has given that window's surface no role, and
 * exporting a roleless surface to parent the dialog is a protocol error
 * (zxdg_exporter_v2: "exported surface had an invalid role"), which kills the
 * process rather than the dialog. Windows are created hidden and shown on
 * ready-to-show, so first run — the one moment these questions are asked — is
 * exactly when the surface is still roleless. macOS and Windows attach to a
 * hidden window happily, which is why this was only ever a Linux crash, and on
 * first run only: the one launch a new person makes.
 */
function windowOnScreen(within) {
  const here = win;
  if (!here || here.isDestroyed()) return Promise.resolve(null);
  if (here.isVisible()) return Promise.resolve(here);
  return new Promise(resolve => {
    const settle = () => {
      clearTimeout(timer);
      here.off("show", settle);
      resolve(here.isDestroyed() || !here.isVisible() ? null : here);
    };
    const timer = setTimeout(settle, within);
    here.on("show", settle);
  });
}

/** A question for the person, attached to the window when one is on screen —
 *  a sheet moves with it — and app-modal only when none arrives, which on
 *  macOS floats above every other app until it is answered. */
async function ask(options) {
  const parent = await windowOnScreen(ON_SCREEN_WAIT_MS);
  asking += 1;
  try {
    return await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
  } finally {
    asking -= 1;
  }
}

/**
 * This version has had its one notice, from whichever surface gave it first:
 * the native sheet below, or the window's own version dialog, which offers
 * the same Restart to update (#1187). One memory for both, kept on disk, so
 * "Later" in either place survives a relaunch and neither asks again. The
 * version chip and the tray line stay, as the places to find it afterwards.
 */
function rememberUpdateNotice(version) {
  if (updateNoticeVersion === version) return;
  updateNoticeVersion = version;
  try {
    desktopState.merge({ readyUpdateNoticeVersion: version });
  } catch (err) {
    trace(`could not remember update notice ${version}: ${err?.message ?? err}`);
  }
}

/**
 * Say that a verified update is ready while the person is already looking at
 * ccdeck. The updater never opens or raises a window for this notice: if the
 * window is closed, unfocused, or the deck is active, the next focus/redraw
 * gets another chance. Dismissing it remembers the version across launches so
 * the sheet does not come back at every six-hour update check — and "Later"
 * also holds the quiet install off for a day (postponeUpdate). It used to do
 * only the first: the sheet went, and the app restarted into the update a
 * minute after the window lost focus, which is the opposite of what the
 * button said.
 *
 * Not routed through `ask()`: `shouldOfferReadyUpdate` already requires
 * `windowVisible` before this ever runs, so `target` is never the unshown,
 * roleless-surface window `ask()` exists to wait out.
 */
async function offerReadyUpdate() {
  const u = updater?.state ?? { status: "idle" };
  const target = win;
  const windowOpen = !!target && !target.isDestroyed();
  if (!shouldOfferReadyUpdate({
    status: u.status,
    version: u.version,
    shownVersion: updateNoticeVersion,
    windowOpen,
    windowVisible: windowOpen && target.isVisible(),
    windowFocused: windowOpen && target.isFocused(),
    running: snapshot.running,
    waiting: snapshot.waiting,
    prompting: updateNoticePrompting,
  })) return;

  const version = u.version;
  const asksPassword = !updater.canInstallUnattended();
  const lang = language();
  const words = { action: t(lang, "updateReady.restart"), later: t(lang, "updateReady.later"), menu: t(lang, process.platform === "darwin" ? "updateReady.menu.darwin" : "updateReady.menu.other") };
  updateNoticePrompting = true;
  try {
    const { response } = await dialog.showMessageBox(target, {
      type: "info",
      message: t(lang, "updateReady.message", { version }),
      // What happens with each answer, and with none. The tray's own words for
      // where it lives, the ones the window's dialog uses when a restart from
      // there fails (trayMenuName in desktop-update.ts).
      detail: t(lang, asksPassword ? "updateReady.detail.password" : "updateReady.detail.auto", words),
      buttons: [words.action, words.later],
      defaultId: 0,
      cancelId: 1,
    });

    // The sheet was actually shown, so this version has had its one notice.
    rememberUpdateNotice(version);
    if (response === 1) postponeUpdate();

    // A newer update may have replaced this one while the sheet was open.
    // Only restart for the exact verified version the person accepted.
    if (response === 0 && updater?.state.status === "ready" && updater.state.version === version) {
      updater.restartNow();
    }
  } catch (err) {
    trace(`update ready notice failed: ${err?.message ?? err}`);
  } finally {
    updateNoticePrompting = false;
  }
}

async function firstRun() {
  if (desktopState.read().askedLogin) return;
  const { checkboxChecked } = await ask(firstRunQuestion(process.platform, language()));
  setOpenAtLogin(checkboxChecked, loginItemOptions());
  // Merged into the file as it is NOW (#1695). The question stays up for as
  // long as nobody answers it, and the update notice can be dismissed in the
  // meantime — writing back the copy read before asking put that version's
  // notice in front of the person again at the next launch.
  desktopState.merge({ askedLogin: true });
}

/**
 * The npm deck's own login item, if one is registered: `ccdeck
 * --install-service`, or the offer a globally installed deck makes on its
 * first start. Beside the app's it starts a second deck at login — an older
 * one, from a copy the app does not update — and whichever starts first is the
 * deck both end up on. The app starts the deck itself, so it offers once to
 * take that item away, with the deck's own code for it (login-service.mjs,
 * the same call `ccdeck --uninstall-service` makes). Never silently: it is
 * something the person, or a script of theirs, set up.
 */
async function offerToReplaceLoginItem() {
  const state = desktopState.read();
  if (state.askedReplaceService) return;
  const root = deckRoot();
  const svc = await import(pathToFileURL(join(root, "src", "server", "login-service.mjs")).href);
  const { deckDataDir } = await import(pathToFileURL(join(root, "src", "server", "deck-home.mjs")).href);
  let present = false;
  if (process.platform === "win32") {
    try {
      const { spawnSync } = await import("node:child_process");
      present = spawnSync("schtasks", ["/Query", "/TN", svc.SERVICE_LABEL], { windowsHide: true }).status === 0;
    } catch { present = false; }
  } else {
    present = existsSync(svc.servicePath());
  }
  desktopState.merge({ askedReplaceService: true });
  if (!present) return;
  const { response } = await ask({
    type: "question",
    message: t(language(), "replaceLogin.message"),
    detail: t(language(), "replaceLogin.detail"),
    buttons: [t(language(), "replaceLogin.replace"), t(language(), "replaceLogin.keep")],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return;
  // The app's own login item first, and the npm one only once that reads back
  // as on (#1781): the other order left nothing starting at login whenever the
  // app's registration did not take.
  const out = replaceNpmLoginItem({
    registerApp: () => setOpenAtLogin(true, loginItemOptions()),
    uninstall: () => {
      const removed = svc.uninstallService();
      svc.writeServiceRecord(deckDataDir(), { removed: new Date().toISOString(), version: app.getVersion(), by: "ccdeck desktop" });
      return removed;
    },
  });
  trace(`npm login item ${out.ok ? "removed" : `not removed: ${out.reason}`}${out.path ? ` (${out.path})` : ""}`);
  scheduleRedraw();
}

// ── lifecycle ───────────────────────────────────────────────────────────────
app.whenReady().then(async () => {
  if (!primary) return;
  installNotificationAudioIpc();
  installWindowChromeIpc();
  installTerminalKeysIpc();
  installFolderPickerIpc();
  installTerminalPasteIpc();
  installMemoryFileIpc();
  installSessionLinkIpc();
  installDetachedWindowsIpc();
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate({ platform: process.platform, onQuit: askToQuit, language: language() })));
  setRegular(false);
  updateNoticeVersion = desktopState.read().readyUpdateNoticeVersion ?? null;
  postponedUntil = postponementHeld(desktopState.read());
  await loadModel();
  tray = new Tray(trayImage("offline"));
  tray.setToolTip("ccdeck");
  menuSwap = createMenuSwap({
    build: buildMenu,
    install: (template, { opened, closed }) => {
      const menu = Menu.buildFromTemplate(template);
      menu.on("menu-will-show", opened);
      menu.on("menu-will-close", closed);
      tray.setContextMenu(menu);
    },
  });
  menuSwap.refresh();
  // Windows and Linux: a left click opens the window, the menu is on the right.
  if (process.platform !== "darwin") tray.on("click", () => openWindow());
  watchTray();
  updater = createUpdater({
    app,
    onChange: s => {
      trace(`update: ${s.status}${s.version ? ` ${s.version}` : ""}${s.error ? ` — ${s.error}` : ""}`);
      // The day an update may wait for the agents counts from the first one
      // that was ready. A newer release staged over it is the same wait.
      if (s.status === "ready" && behindSince === null) behindSince = Date.now();
      scheduleRedraw();
      publishUpdateState();
      offerReadyUpdate();
      // An update that lands while the app is already quiet does not wait for
      // the next tick to be noticed.
      updateWhenQuiet();
    },
    log: trace,
  });
  // AT EVERY START, and then four times a day. An app that is opened, used and
  // closed the same day would never have reached a check on a six-hour timer,
  // and the owner asked for one that is on the current version without anybody
  // remembering to look (#1187). Fifteen seconds in, so the check is behind the
  // window and the deck rather than in front of them. Only a built app looks: a
  // development run has nothing to update into. While an update waits to be
  // installed, the ten-second tick below looks again every half hour, for a
  // newer one to install instead (lookAgainWhileReady).
  setTimeout(() => updater.check(), 15_000);
  setInterval(() => updater.check(), 6 * 60 * 60_000);
  // Caught, so a start that fails still leaves the timers below, the window
  // and the first-run question in place.
  await ensureDeck().catch(err => trace(`start failed: ${err?.message ?? err}`));
  // The page's housekeeping (stale sessions, evictions), and a look for a deck
  // that came up while none was running.
  setInterval(() => { model?.tick(); scheduleRedraw(); lookAgainWhileReady(); updateWhenQuiet(); restartOlderDeckWhenQuiet(); }, 10_000);
  setInterval(() => { if (!deck) discover(); }, 5_000);
  // The accounts the tray switches between: asked on the same tick, and held to
  // one ask every half minute inside refreshAccounts.
  setInterval(() => { refreshAccounts().catch(() => {}); }, 10_000);
  // The status pages, every five minutes while there is work going on — see
  // statusWorthAsking.
  setInterval(() => { if (statusWorthAsking(snapshot)) refreshProviderStatus(); }, 5 * 60_000);
  // Nobody asked for this one — see openWindow's own doc on `steal`. After a
  // restart the app made by itself, only if the window was open before it: an
  // open window is a page, and the deck holds its notifications while a page
  // is open, so one put back that nobody had open would silence them.
  const { windowOpenAtSelfRestart } = desktopState.read();
  if (windowOpenAtSelfRestart !== undefined) {
    try { desktopState.merge({ windowOpenAtSelfRestart: undefined }); } catch { /* read once more at the next start */ }
  }
  if (deck && windowOpenAtSelfRestart !== false) openWindow(false);
  await firstRun();
  await offerToReplaceLoginItem().catch(err => trace(`login item check failed: ${err?.message ?? err}`));
});

/** Whether one of the app's windows has the keyboard: the main one or a
 *  detached one. Someone typing in a terminal they moved into its own
 *  window is using the app as much as someone typing in the main window, and
 *  neither may have it restart under their hands. */
function deckWindowFocused() {
  if (win && !win.isDestroyed() && win.isFocused()) return true;
  for (const d of detached.values()) {
    if (d.win && !d.win.isDestroyed() && d.win.isFocused()) return true;
  }
  return false;
}

/**
 * Install a verified update by itself, once the app has been left alone long
 * enough and no agent is working or waiting — or the update has waited a day
 * for that (#1187) — see auto-update.mjs for what "alone" means and why.
 *
 * Run on the same ten-second tick that redraws the tray, so the quiet and the
 * agents are measured from the same snapshot the icon is drawn from rather
 * than from a clock of its own.
 */
function updateWhenQuiet() {
  // A Quit being carried out, while its deck shuts down, is not a quiet spell.
  if (quitting) return;
  const where = {
    windowFocused: deckWindowFocused(),
    busy: !!starting || !!restarting,
    now: Date.now(),
  };
  quietSince = quietSinceNext(quietSince, where);
  // Waiting counts as working: a session blocked on a permission is somebody's
  // turn half done, and the restart would take its card away mid-question.
  idleSince = idleSinceNext(idleSince, { agentsBusy: snapshot.running > 0 || snapshot.waiting > 0, now: where.now });
  if (!canInstallQuietly({
    status: updater?.state.status ?? "idle",
    unattended: updater?.canInstallUnattended() ?? false,
    quietSince,
    idleSince,
    behindSince,
    postponedUntil,
    lookedAt: updater?.lookedAt ?? null,
    looking: updater?.looking ?? false,
    ...where,
  })) {
    restartForTrayWhenQuiet(where);
    return;
  }
  // Under a locked screen, the quiet starts again once it is unlocked.
  if (panelAway()) { quietSince = null; return; }
  trace(`installing ${updater.state.version} by itself after a quiet spell`);
  quietSince = null;
  try { desktopState.merge({ windowOpenAtSelfRestart: windowOpen() }); } catch { /* the window opens, as it always did */ }
  updater.restartNow();
}

/**
 * The attached deck serves older code than its own install holds: restart it
 * into that install through its own route, under the quiet the app updates
 * itself under — see deck-drift.mjs for the rule and why. After
 * updateWhenQuiet on the same tick, so both read one measure of the quiet, and
 * an app restart that tick started has already reset it.
 */
async function restartOlderDeckWhenQuiet() {
  if (!deck || quitting || leaving) return;
  if (Date.now() - deckVersionsAt >= VERSION_LOOK_MS) { void refreshDeckVersion(); return; }
  if (!deckVersions || !olderVersionOf) return;
  const now = Date.now();
  const step = deckRestartStep({
    versions: deckVersions,
    olderVersion: olderVersionOf,
    autoUpdate: deckAutoUpdate,
    tried: deckRestartTried,
    windowFocused: deckWindowFocused(),
    busy: !!starting || !!restarting,
    quietSince,
    idleSince,
    now,
  });
  // Once per change, so the log says why a deck behind its install was left.
  const said = step.act === "none" ? "" : `${step.act}:${step.to}:${step.why ?? ""}`;
  if (said !== deckDriftSaid) {
    deckDriftSaid = said;
    if (said) trace(`the deck serves v${deckVersions.serving}, its install v${step.to}: ${step.act}${step.why ? ` (${step.why})` : ""}`);
  }
  if (step.act !== "restart" || deckRestartAsking) return;
  const asked = deck;
  // The deck's own switch, read again at the moment of asking, as the deck's
  // away-update asks again before it acts: somebody may have turned it off
  // since the last look. The next tick says so if they have.
  deckRestartAsking = true;
  try { await refreshPrefs(); } finally { deckRestartAsking = false; }
  if (deck !== asked || deckAutoUpdate !== true || starting || restarting) return;
  restarting = Date.now();
  deckRestartTried = { to: step.to, outcome: "asked", at: restarting, pid: asked.pid };
  quietSince = null;
  scheduleRedraw();
  let outcome;
  try {
    // whenIdle: the page's automatic restart, which the deck grants only while
    // it hears no turn running.
    outcome = await deckJson(asked, "/api/restart", { method: "POST", body: { whenIdle: true }, timeoutMs: 5000 });
  } catch (err) {
    outcome = err;
  }
  const answer = restartAnswer(outcome);
  if (answer !== "asked") {
    restarting = null;
    deckRestartTried = { ...deckRestartTried, outcome: answer, at: Date.now() };
    // A turn the deck heard and the app's board did not: the agents' quiet
    // starts over, as the page's refused automatic ask starts its own over.
    if (answer === "busy") idleSince = null;
    trace(answer === "busy" ? "the deck heard a turn running; its restart waits" : `the deck did not take its restart (${outcome?.json?.reason ?? outcome?.status ?? outcome?.message ?? "no answer"}); left to the tray's Restart`);
    scheduleRedraw();
    return;
  }
  // As restartDeck: a restart that never lands is not left saying it is
  // happening, and the new deck answering is what settles it.
  setTimeout(() => { if (restarting && Date.now() - restarting >= 30_000) { restarting = null; scheduleRedraw(); } }, 30_000);
  setTimeout(() => { void refreshDeckVersion(); }, LANDING_MS + 1000);
  discoverSoon(1500);
}

/**
 * While an update waits to be installed, look again for a newer one whenever
 * the last look is older than FRESH_MS — so what installs is the newest
 * release, and not one that was overtaken while it waited for the agents and
 * would be followed by a second update an hour later. A newer release takes
 * the update out of "ready" while it downloads, and nothing installs until it
 * is staged. On the ten-second tick, ahead of updateWhenQuiet, which also
 * refuses an update whose look is stale or still in flight.
 */
function lookAgainWhileReady() {
  if (!updater || updater.state.status !== "ready" || updater.looking) return;
  if (isFresh({ lookedAt: updater.lookedAt, looking: false, now: Date.now() })) return;
  void Promise.resolve(updater.check()).catch(err => trace(`update look failed: ${err?.message ?? err}`));
}

/**
 * "Later" on the ready notice: no quiet install for POSTPONE_MS. Kept on disk
 * with the app's version, so a relaunch keeps the promise and an app that has
 * since updated — on Quit, or from the menu — does not carry it over to the
 * next release.
 */
function postponeUpdate() {
  postponedUntil = Date.now() + POSTPONE_MS;
  trace(`quiet install postponed until ${new Date(postponedUntil).toISOString()}`);
  try {
    desktopState.merge({ updatePostponedUntil: postponedUntil, updatePostponedOn: app.getVersion() });
  } catch (err) {
    trace(`could not remember the postponement: ${err?.message ?? err}`);
  }
}

/** A "Later" written before this launch, if it still holds: unexpired, and
 *  written by this version of the app. */
function postponementHeld(state) {
  const until = state?.updatePostponedUntil;
  if (typeof until !== "number" || until <= Date.now()) return null;
  return state.updatePostponedOn === app.getVersion() ? until : null;
}

/** Whether the window is up now, for a restart the app makes by itself to
 *  put back as it was. */
function windowOpen() {
  return !!win && !win.isDestroyed() && win.isVisible();
}

/** The same quiet, spent on a tray icon the panel has lost (#1630): a restart
 *  is the one thing that registers it again — see watchTray. An update that
 *  is ready goes first, above, and brings the icon back on its own way. */
function restartForTrayWhenQuiet(where) {
  const updateStatus = updater?.state.status ?? "idle";
  if (!canRestartForTray({ misses: trayMisses, lastRestartAt: trayRestartAt, lastOutcome: trayRestartOutcomeSaid, updateStatus, quietSince, ...where })) return;
  if (panelAway()) { quietSince = null; return; }
  trayRestartAt = where.now;
  trayRestartOutcomeSaid = "pending";
  // Written down before going, or the next process would not know about this
  // restart: the six hours between two, and what it came to, would not hold
  // across them.
  try {
    desktopState.merge({ trayRestartAt, trayRestartOutcome: "pending", trayBackAfterRestart: undefined, windowOpenAtSelfRestart: windowOpen() });
  } catch (err) {
    trace(`not restarting for the tray icon: ${err?.message ?? err}`);
    return;
  }
  trace("restarting by itself after a quiet spell, to put the tray icon back");
  quietSince = null;
  leaving = true;
  restartApp(app);
}

app.on("activate", () => { if (primary) openWindow(); });
app.on("did-resign-active", () => { stepAsideFromFullScreen(); });
// A window closing never ends the app: it keeps the tray, and the deck keeps
// being watched. Only Quit ends it.
app.on("window-all-closed", () => {});
// A verified update installs as the app leaves — the staged macOS bundle
// through its swap script, a Windows or Linux download through
// electron-updater (#1757) — after its own deck has been stopped, so nothing
// runs from the old version.
app.on("will-quit", () => { updater?.installOnQuit(); });

/**
 * The menu's Quit, and its shortcut: ask first (app-menu.mjs). The question
 * hangs off the window the shortcut was pressed in, as a sheet on macOS, and
 * is app-modal when there is none. The same Quit while it is open is the
 * answer from someone who meant it. A question that cannot be shown quits, as
 * asked: it is a guard, not a gate.
 */
async function askToQuit(from) {
  if (appQuitting) return;
  if (askingToQuit) { app.quit(); return; }
  askingToQuit = true;
  asking += 1;
  try {
    const parent = from && !from.isDestroyed() && from.isVisible() ? from : null;
    const options = quitQuestion(process.platform, language());
    const { response } = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options));
    if (response === 0) app.quit();
  } catch (err) {
    trace(`quit question failed: ${err?.message ?? err}`);
    app.quit();
  } finally {
    asking -= 1;
    askingToQuit = false;
  }
}

// Quit stops this app's own deck before leaving, once: the first before-quit
// is held while the deck shuts down, the second is the real one.
let quitting = false;
app.on("before-quit", event => {
  // Before anything is destroyed, once: the detached windows are written down
  // as they are, and none of them closing from here on counts as the person
  // closing it.
  if (!appQuitting) {
    appQuitting = true;
    keepAllDetached();
  }
  stream?.close();
  if (quitting || !ownDeck.current()) return;
  event.preventDefault();
  quitting = true;
  stopOwnDeck().finally(() => app.quit());
});
