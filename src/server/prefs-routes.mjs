// The deck's settings routes: GET /api/prefs, which answers what a page may see
// of them and what the machine allows, and POST /api/prefs, which writes a
// patch and hands the result to the LAN engine.
//
// These lived in src/server/index.mjs, beside the desktop notifier that reads
// the same settings, and moved once the settings had (prefs-state.mjs) and the
// engine had (lan-deck.mjs): what is left of them is a body read, a write
// through the one, a push to the other, and an answer. The notifier stays in
// index.mjs, beside the desktop-app connections it notifies through.
import { notificationsOn, notificationsVetoed, pagePatch, prefsRefusalDetail, prefsWriteRefusal, publicPrefs, reportsVetoed, terminalOn } from "./deck-prefs.mjs";
import { PRODUCT } from "./brand.mjs";
import { heldPrefs } from "./prefs-state.mjs";
import { applyLanPrefs, forgetReach, resetLanLoaded } from "./lan-deck.mjs";
import { giveBackDeckFolders } from "./prefs-give-back.mjs";
import { readBody, send } from "./http-io.mjs";
import { noteContinueSwitchedOn } from "./stop-continue.mjs";
import { closeOpenTerminals } from "./terminal-socket.mjs";
import { commandPanel, commandPanelSupported } from "./command-panel-engine.mjs";
import { panelInSessionHost } from "./command-panel-platform.mjs";
import { desktopHintDue } from "./desktop-hint.mjs";
import { accountOn, accountRequested, accountVetoed } from "./account-flag.mjs";

/**
 * GET the deck's settings, and what the machine is allowing.
 *
 * THREE fields, not two, and the third is the one a first attempt got wrong.
 * `notificationsAllowed` is the effective answer, after the environment
 * variable has had its say — but "false" there means either "the user switched
 * it off" or "the machine forbids it", and the menu has to say a different
 * sentence for each. Deriving the second from the first made the switch read
 * "off — set at launch" the moment anybody turned it off on a deck launched
 * with no variable at all, which is the deck telling the user their own press
 * was somebody else's doing. `notificationsVetoed` answers only the machine's
 * half.
 */
function prefsPayload(panel, req) {
  const prefs = heldPrefs.current();
  return {
    ok: true,
    // `publicPrefs`, never the held prefs whole. This route answers anything
    // that can reach the loopback port, and the LAN group passphrase is in the
    // stored object — one field, and sending it here would put it in front of
    // every page on the machine. What goes out is whether one is set.
    prefs: publicPrefs(prefs),
    notificationsAllowed: notificationsOn(prefs),
    notificationsVetoed: notificationsVetoed(),
    reportsVetoed: reportsVetoed(),
    // The Command Panel's switch: the page renders no panel at all, and
    // never fetches its code, unless this is true. It is here rather than on
    // a route of its own because this is the one read every page already
    // makes at boot — and a route of its own would have to exist with the
    // switch off, which is the state it reports.
    terminalOn: terminalOn(prefs),
    // Whether this deck's platform has the panel at all (Linux, macOS and Windows), so
    // Settings can say so rather than offer a switch that leads nowhere. The
    // deck's platform, not the browser's: the panel runs where the deck does.
    // `panel` is startServer's one answer for this deck
    // (command-panel-platform.mjs); a caller with none asks the platform, as this always did.
    terminalSupported: panel ? panel.supported === true : commandPanelSupported(),
    // Whether the panel's sessions run in the Windows session host rather than
    // tmux — on Windows, whenever the panel is supported — so the page's words
    // name the place they keep running in.
    terminalWindows: panelInSessionHost(panel),
    // The ccdeck account, on the read every page already makes at boot: the
    // page draws Settings › Account, and fetches its code, only when this says
    // so. A route of its own would have to exist with the flag off, which is
    // the state it reports. `accountVetoed` only for a deck somebody asked to
    // have one — the switch or the variable — so a machine launched with
    // AGENTS_DECK_NO_INSTALL and no account in mind is not shown a section
    // about a feature that is hidden.
    accountOn: accountOn(prefs),
    accountVetoed: accountRequested(prefs) && accountVetoed(),
    // Whether What's new should say once that the desktop app exists. Decided
    // here, on the read the page already makes at boot, because the answer
    // needs the deck's own install channel and the address this page was
    // opened on, neither of which the page can see.
    desktopHintDue: desktopHintDue({ prefs, host: req?.headers?.host }),
  };
}

/** What a panel that was open says once the switch in Settings has closed it. */
export const TERMINAL_TURNED_OFF = "The Command Panel was turned off in Settings. The session is still running.";

export function handlePrefsRead(req, res, panel) {
  return send(res, 200, prefsPayload(panel, req));
}

/** POST a patch. Fields nobody sent keep their value — see writePrefs. */
export async function handlePrefsWrite(req, res, panel) {
  const raw = await readBody(req, res).catch(() => null);
  let body = null;
  try { body = JSON.parse(raw ?? ""); } catch { /* handled below */ }
  if (!body || typeof body !== "object") return send(res, 400, { ok: false, reason: "bad_request" });
  // Only the fields the page edits. The rest — the LAN key and pairings, the
  // reports switch (#1853), the reporter's state, the accounts the deck signed
  // in (#1893) — are the deck's own and keep what is on disk; see pagePatch.
  const patch = pagePatch(body);
  const terminalWasOn = terminalOn(heldPrefs.current());
  try {
    await heldPrefs.write(patch);
  } catch (err) {
    // A settings file or folder this user cannot reach, or a disk with no room
    // left for it, is the machine's to fix, not the deck's, and `guard`'s bare
    // 500 left the panel with nothing to say about it (#1335). Anything else is
    // still a bug and still goes to `guard`.
    const reason = prefsWriteRefusal(err);
    if (!reason) throw err;
    console.error(`${PRODUCT}: settings were not saved:`, err?.message ?? err);
    // What blocked it, from closed sets and without the path, so a screenshot
    // of the panel is enough to tell the cases apart (#1335).
    const detail = prefsRefusalDetail(err);
    return send(res, 500, detail ? { ok: false, reason, detail } : { ok: false, reason });
  }
  // Off means no way in, not only no new one: a panel still open in another
  // tab is a write channel into the session, so it is closed with a sentence,
  // at once rather than after the LAN engine has had its turn. Asked of what
  // was written, not of what was sent — any value that is not true turns the
  // switch off. The sessions keep running; closing a panel never stops an
  // agent. The engine that served them stops once they have closed.
  const terminalNowOn = terminalOn(heldPrefs.current());
  if (terminalWasOn && !terminalNowOn) {
    closeOpenTerminals("error", TERMINAL_TURNED_OFF);
    commandPanel.switchedOff();
  } else if (!terminalWasOn && terminalNowOn) {
    // On again before the engine's stop has begun: the stop is called off,
    // and the engine kept with what it holds (command-panel-engine.mjs).
    commandPanel.switchedOn();
  }
  // The engine reads its settings from here rather than holding its own copy,
  // so turning the switch off in the panel really does stop the sockets rather
  // than only changing what the panel says.
  await applyLanPrefs();
  // Somebody has just switched this on and is watching the panel for the answer
  // to one question: is anything going to turn up. Whatever the probe said
  // before is about a deck whose sockets were down — see forgetReach.
  if (body.lan?.enabled === true) forgetReach();
  // A stopped background session already waiting for a working login is
  // looked at now, not at the next pass (stop-continue.mjs).
  if (patch.continueStopped === true) noteContinueSwitchedOn();
  return send(res, 200, prefsPayload(panel, req));
}

/**
 * POST: give the deck's settings folder back to this user, through macOS's own
 * password dialog (#1711). No body — every path is the deck's own; see
 * prefs-give-back.mjs.
 *
 * AND THEN READ THE FILE AGAIN, AS A BOOT WOULD. A deck that started on a folder
 * it could not open is running on the defaults, and its LAN engine on a key it
 * made up and could not keep. Once the file is readable that is the wrong deck:
 * the settings are re-read, and the engine is handed the fields it authors off
 * the file again — the stored key and pairings — which is what a restart would
 * have done, without the restart.
 */
export async function handlePrefsGiveBack(req, res, panel) {
  const out = await giveBackDeckFolders();
  if (!out.ok) return send(res, 409, { ok: false, reason: out.reason });
  if ((await heldPrefs.reload()) === "file") {
    resetLanLoaded();
    await applyLanPrefs();
  }
  return send(res, 200, { ...prefsPayload(panel, req), changed: out.changed });
}
