// What the tray says (#1160): the line under the icon, and the menu behind it.
//
// This knows nothing about Electron. main.mjs reads the app's state, hands it
// in, and gets back the template Menu.buildFromTemplate takes — so which rows
// there are, what they say and which of them can be clicked is small enough to
// pin directly.
//
// What a row DOES is passed in too, as `on`, and called when it is clicked.
// Each of those reads main.mjs's own variables at that moment, the way the
// closures written inline in the menu always did: a menu drawn before a
// restart and clicked after it opens the deck that is there now, not the one
// that was there when the menu was drawn.

import { DEFAULT_LANGUAGE, t } from "./messages.mjs";

// The words are in messages.mjs, in the language the app was handed: every
// function here that says something takes it last (or as `language`), English
// when none is given.

/** "3m", "2h" — how long a session has been waiting. */
export function ago(ms, language = DEFAULT_LANGUAGE) {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 60 ? t(language, "tray.ago.minutes", { n: m }) : t(language, "tray.ago.hours", { n: Math.round(m / 60) });
}

/** The first row of the menu, and the second half of the tooltip.
 *  `startFailed` is why the app's own deck did not start, until a deck answers:
 *  "No deck running" after one that exited in its first second read as if
 *  nothing had been tried. */
export function statusLine({ restarting, starting, deck, snapshot, startFailed = null, language = DEFAULT_LANGUAGE }) {
  if (restarting) return t(language, "tray.restarting");
  if (starting) return t(language, "tray.starting");
  if (!deck) return t(language, startFailed ? "tray.startFailed" : "tray.noDeck");
  if (snapshot.icon === "offline") return t(language, "tray.reconnecting");
  if (snapshot.waiting > 0) return t(language, "tray.waiting", { count: snapshot.waiting });
  if (snapshot.running > 0) return t(language, "tray.running", { count: snapshot.running });
  return t(language, "tray.idle");
}

/**
 * The tray's tooltip: a name, then the status line.
 *
 * The name is the tab's title, which says `(2) waiting · ccdeck` while sessions
 * wait (V4's copy deck), and while the status line says "2 sessions waiting for
 * you" that put the same count in one line twice. So while the line carries the
 * count the name is the bare one; while it does not (reconnecting, restarting,
 * starting), the title keeps it, as the tab does.
 */
export function trayTooltip(state) {
  const { restarting, starting, deck, snapshot, language = DEFAULT_LANGUAGE } = state;
  // statusLine's waiting branch: nothing above it in that function applies.
  const lineCounts = !restarting && !starting && !!deck && snapshot.icon !== "offline" && snapshot.waiting > 0;
  // The page's title is English; in another language the same title is built
  // here from the same count.
  const title = language === DEFAULT_LANGUAGE || !(snapshot.waiting > 0) ? snapshot.title : t(language, "tray.tabTitle", { count: snapshot.waiting });
  return `${lineCounts ? "ccdeck" : title} — ${statusLine(state)}`;
}

/**
 * Whether the tray should ask the deck what the status pages say (#1311): only
 * while a session is running or waiting. An app left in the tray with nothing
 * going on is idle, and an idle app asks nobody's server anything — the answer
 * it already has stays in the menu until the page's own expiry drops it.
 */
export function statusWorthAsking(snapshot) {
  return snapshot.running > 0 || snapshot.waiting > 0;
}

/**
 * The tray menu, top to bottom.
 *
 * @param {object} s
 * @param {number} s.now
 * @param {{ icon: string, waiting: number, running: number, blocked: Array<{ id?: string, label: string, kind: string, since: number }> }} s.snapshot
 * @param {{ port: number, version?: string } | null} s.deck
 * @param {unknown} s.starting    a deck start in flight
 * @param {unknown} s.restarting  a restart asked for and not yet answered
 * @param {string | null} [s.startFailed]  why the app's own deck did not start
 * @param {boolean | null} s.notifyOn  the deck's own switch; null until it is read
 * @param {boolean} s.openAtLogin
 * @param {string} s.appVersion
 * @param {{ status: string, version?: string, kind?: string }} s.update  the updater's state
 * @param {boolean} [s.updateAsksPassword]  installing it asks for a password
 *   (a package manager's install, #1755)
 * @param {Array<{ label: string, href: string }>} [s.incidents]  what the
 *   providers' status pages report, incidents only — the page's own incidentsOf
 * @param {{ serving: string, to: string } | null} [s.drift]  the deck serves
 *   older code than its install holds (deck-drift.mjs trayDrift)
 * @param {{ title: string, claude: object[], codex: object[] } | null} [s.accounts]
 *   the accounts to switch between (src/web/tray-accounts.ts trayAccountRows);
 *   a group with fewer than two accounts is empty
 * @param {string} [s.language]  one of messages.mjs LANGUAGES; English when absent
 * @param {object} on  what each row does when it is clicked
 */
export function trayMenuItems({ language = DEFAULT_LANGUAGE, now, snapshot, deck, starting, restarting, startFailed = null, notifyOn, openAtLogin, appVersion, update, updateAsksPassword = false, incidents = [], drift = null, accounts = null }, on) {
  const say = (key, vars) => t(language, key, vars);
  const items = [{ label: statusLine({ restarting, starting, deck, snapshot, startFailed, language }), enabled: false }];
  for (const b of snapshot.blocked.slice(0, 6)) {
    const what = say(b.kind === "asked" ? "tray.asking" : "tray.needsPermission");
    // That session in Chat, where the app knows how (on.openSession).
    items.push({ label: say("tray.blocked", { label: b.label, what, ago: ago(now - b.since, language) }), click: () => (on.openSession && b.id ? on.openSession(b.id) : on.openWindow()) });
  }
  // A provider's own incident (#1311), under the sessions it may be the cause
  // of, so an outage can be seen without opening the window. The row opens the
  // provider's status page, the same link as the page's chip.
  for (const i of incidents) {
    items.push({ label: say("tray.statusPage", { label: i.label }), click: () => on.openStatusPage(i.href) });
  }
  if (!deck && !starting) items.push({ label: say("tray.startDeck"), click: () => on.startDeck() });
  const switcher = accountsItem(accounts, deck, on);
  if (switcher) items.push(switcher);
  items.push(
    { type: "separator" },
    { label: say("tray.open"), enabled: !!deck, click: () => on.openWindow() },
    { label: say("tray.openBrowser"), enabled: !!deck, click: () => on.openInBrowser() },
    { type: "separator" },
    // Settings' words for the same switch (Settings › Notifications, "While the
    // deck is closed"), with the section's name in front because a tray row has
    // no heading above it: one switch, one name, on both surfaces.
    {
      label: say("tray.notifyClosed"),
      type: "checkbox",
      checked: notifyOn === true,
      enabled: !!deck && notifyOn !== null,
      click: () => on.toggleNotifications(),
    },
    {
      label: say("tray.startAtLogin"),
      type: "checkbox",
      checked: openAtLogin,
      click: item => on.setOpenAtLogin(item.checked),
    },
    { type: "separator" },
    { label: versionLine({ appVersion, deck, drift, language }), enabled: false },
    updateItem(update, on, updateAsksPassword, language),
    // #1163: the deck restarted from the tray, the way the page's version
    // dialog does it, rather than Quit and a trip to the Start menu.
    { label: restartLabel({ update, drift, updateAsksPassword, language }), enabled: !!deck && !starting && !restarting, click: () => on.restartDeck() },
    { label: say("quitApp"), click: () => on.quit() },
  );
  return items;
}

/**
 * The Accounts submenu: one radio row per account, the one in use
 * ticked, each saying its usage in steps of ten percent. An account that cannot
 * be switched to is greyed and says why, in the panel's words. Nothing when no
 * group has two accounts, or no deck is there to ask.
 *
 * With both Claude and Codex accounts the two groups are told apart by a grey
 * heading, and by a separator, which also ends a radio group on macOS.
 */
export function accountsItem(accounts, deck, on) {
  if (!deck || !accounts) return null;
  const groups = [["Claude", accounts.claude], ["Codex", accounts.codex]].filter(([, rows]) => rows?.length > 1);
  if (!groups.length) return null;
  const submenu = [];
  for (const [heading, rows] of groups) {
    if (submenu.length) submenu.push({ type: "separator" });
    if (groups.length > 1) submenu.push({ label: heading, enabled: false });
    for (const row of rows) {
      submenu.push({ label: row.label, type: "radio", checked: row.checked === true, enabled: row.enabled !== false, click: () => on.switchAccount(row) });
    }
  }
  return { label: accounts.title, submenu };
}

/**
 * The version row: the app's, then the deck's when it is not the same — and
 * when the deck serves older code than its install holds, both of the deck's,
 * because "deck v4.3.7" beside an app that says nothing more reads as a deck
 * nobody can do anything about. The version it serves is what /api/version
 * said it runs; the record's version is the same number, read at its boot.
 */
export function versionLine({ appVersion, deck, drift = null, language = DEFAULT_LANGUAGE }) {
  const serving = drift?.serving || deck?.version || "";
  if (drift?.to) return t(language, "tray.version.drift", { app: appVersion, serving, to: drift.to });
  return serving && serving !== appVersion ? t(language, "tray.version.deck", { app: appVersion, deck: serving }) : `ccdeck v${appVersion}`;
}

/**
 * The Restart row's words: what pressing it brings, when that is a newer deck.
 * Not while the app has a verified update ready that installs without a
 * password, which the same press takes instead (main.mjs restartDeck) and the
 * row above already offers.
 */
export function restartLabel({ update, drift = null, updateAsksPassword = false, language = DEFAULT_LANGUAGE }) {
  const takesAppUpdate = update?.status === "ready" && !updateAsksPassword;
  return drift?.to && !takesAppUpdate ? t(language, "tray.restartTo", { to: drift.to }) : t(language, "tray.restart");
}

/** The update line of the menu, which says where the update is rather than
 *  offering a button that does nothing while one is already on its way.
 *  "Restart to update" and "v1.64.0" are the words the native sheet and the
 *  window's dialog use for the same action — one verb and one spelling of the
 *  version on all three surfaces, so a person told to find this line by the
 *  window can recognise it. */
export function updateItem(u, on, asksPassword = false, language = DEFAULT_LANGUAGE) {
  if (u.status === "ready") {
    // A package manager's install (#1755): the prompt comes next, so it is
    // said before the click rather than discovered after it.
    return { label: t(language, asksPassword ? "tray.update.readyPassword" : "tray.update.ready", { version: u.version }), click: () => on.restartToUpdate() };
  }
  if (u.status === "downloading") return { label: t(language, "tray.update.downloading", { version: u.version }), enabled: false };
  if (u.status === "checking") return { label: t(language, "tray.update.checking"), enabled: false };
  // A failure is said, not left looking like an update nobody looked for:
  // what to do about it where the updater knows (updater.mjs), else that it
  // failed. Clicked, it checks again, as "Check for updates" did.
  if (u.status === "error") {
    // A release the macOS swap could not put in place is not tried again
    // (#1927), so "try again" would only be refused again: the row says it is
    // skipped, and the click looks for a newer one.
    if (u.kind === "skipped-release" && u.version) {
      return { label: t(language, "tray.update.skipped", { version: u.version }), click: () => on.checkForUpdates() };
    }
    const label = t(language, Object.hasOwn(UPDATE_FAILED, u.kind ?? "") ? UPDATE_FAILED[u.kind] : "tray.update.failed");
    return { label, click: () => on.checkForUpdates() };
  }
  return { label: t(language, u.status === "current" ? "tray.update.current" : "tray.update.check"), click: () => on.checkForUpdates() };
}

/** The update row for a failure the person can do something about: an app in a
 *  folder it cannot write to, which cannot replace itself there (#1927). */
const UPDATE_FAILED = {
  "unwritable-app": "tray.update.unwritableApp",
  "unwritable-appimage": "tray.update.unwritableAppImage",
};
