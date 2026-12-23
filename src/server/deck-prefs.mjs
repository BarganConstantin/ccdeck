// The deck's own small settings, and the first of them: whether it may reach
// the desktop.
//
// WHY THIS FILE EXISTS. Everything the deck could be told before this was told
// through an environment variable read once at boot — AGENTS_DECK_NO_NOTIFY,
// AGENTS_DECK_NO_INSTALL, AGENTS_DECK_NO_DOWNLOAD. That is the right shape for
// "never do this on this machine", set by whoever launches the deck, and the
// wrong shape for a switch a person wants to flip because the notifications are
// annoying them right now: it means quitting the deck and re-running it with a
// variable in front, which is a lot to ask of somebody whose complaint is that
// the deck is being noisy.
//
// So there is one preference file, and the notification switch lives in it. The
// env var is NOT retired and is not a default either — it is an override that
// wins, because a machine told at launch to stay off the desktop must stay off
// it whatever a page later posts. See `notificationsOn`.
//
// WHY NOT IN THE BROWSER. The desktop notifier runs in the SERVER, on the case
// where no page exists at all — so a preference kept in localStorage could not
// reach the code it governs at the moment that code runs. It also has to be one
// answer per machine rather than one per browser profile: two browsers open on
// the same deck are one deck, and a switch that meant something different in
// each would be a switch nobody could reason about.
//
// The write is the atomic one browser-watch-store.mjs argues for at length —
// temp file, fsync, rename — because the alternative is a truncated JSON
// document as the only record of what the user chose.
//
// And the READ is the other half of that sentence, which took #1002 to notice.
// An atomic write makes a truncated prefs.json rare; it does not make it
// impossible — a full disk, a power cut, an editor saving garbage — and what
// the deck did when it met one was read it as "nothing chosen yet" and then
// write defaults over it, destroying the LAN key every paired machine had
// pinned. A file that cannot be parsed is now moved aside and said out loud;
// only a genuinely ABSENT file starts clean. See loadPrefs.
import { chmod, mkdir, readFile, unlink } from "node:fs/promises";
// The rename, with the Windows retry ladder atomic-write.mjs keeps for exactly
// this call. See the note over the write below (#786). `stripBom` and
// `createTemp` come from the same module for the reason its export block gives:
// a rule spelled twice is a rule that drifts, and both of these are rules
// settings.json and auth.json already follow on files with the same stakes.
import { createTemp, renameWithRetry, stripBom } from "./atomic-write.mjs";
import { prefsDir, prefsPath } from "./prefs-path.mjs";
import { NOT_JSON, prefsRefusalDetail, prefsWriteRefusal, unreadablePrefs } from "./prefs-refusal.mjs";
import { DENIED, foreignPath, quarantinePath, setAsideForeign } from "./prefs-set-aside.mjs";
import { deckDataDir } from "./deck-home.mjs";
import { PRODUCT } from "./brand.mjs";
import { normaliseOrigins } from "./account-origins.mjs";
import { normaliseUsage } from "./usage-day.mjs";
import { refSlug } from "./install-ref.mjs";
import { normaliseRating } from "./rating.mjs";
import { uiLanguageCode } from "./ui-language.mjs";

/** Set to "1" to keep the deck off the desktop whatever the stored preference
 *  says. Same sheet of switches as AGENTS_DECK_NO_DOWNLOAD and
 *  AGENTS_DECK_NO_INSTALL, and unchanged in meaning by this file. */
export const OFF_ENV = "AGENTS_DECK_NO_NOTIFY";

// Where prefs.json lives, and why it moved: prefs-path.mjs.
export { prefsPath };

/**
 * Every preference the deck keeps, with the answer it gives when there is no
 * file. A saved choice always wins over these — normalise() takes any real
 * boolean — so changing one here reaches only decks that never saved that
 * field, and nobody's saved setting is flipped by an upgrade.
 *
 * `notifications` defaults OFF since 3.22.7. The deck's own sounds are how it
 * gets attention by default; a desktop notification is something a person
 * turns on. It defaulted on from 3.7.0 until then, and a deck that saved that
 * `true` keeps it. On, a CLOSED deck notifies wherever an open one would have
 * played a sound (block-notify.mjs `isChimeEvent`).
 */
export const DEFAULTS = Object.freeze({
  notifications: false,
  // Sessions whose alerts are silenced (the chime, the tab and desktop
  // notifications, the tab count): board session ids. Server-side because the
  // closed-deck notifier reads it with no page open (block-notify.mjs).
  mutedSessions: Object.freeze([]),
  // Notify about a session waiting on you only after it has waited this many
  // seconds (0 = at once, as before). One of NOTIFY_WAIT_CHOICES; the page, the
  // open-deck chime and the closed-deck notifier all read it (#2050).
  notifyWaitSec: 0,
  recoverCodexSessions: true,
  recoverClaudeSessions: true,
  // ACCOUNT NOTIFICATIONS, one switch each (account-notify.mjs). Not part of
  // `notifications` above, which is about a deck nobody is looking at: these
  // are said whether a page is open or not, because no page says them. The
  // swap is ON — it fires only when the deck itself moved the live Claude
  // account, which is rare and which nothing else announces; the quota two are
  // OFF, because turning either on is also what starts the deck reading quota
  // with no page open (account-watch.mjs). The owner's choice, 2026-10-07.
  notifySwap: true,
  notifyQuota: false,
  notifyReset: false,
  // Sessions that stopped on an expired login or a usage limit, said once per
  // incident (account-notify.mjs). ON for the swap's reason: it is rare, every
  // running session is stopped when it happens, and nothing else says so.
  notifyStopped: true,
  // Continue a BACKGROUND session whose turn stopped on an expired login or a
  // usage limit, once a working login with room is active again — once per
  // stop (stop-continue.mjs, #2193). OFF: it stops and restarts a session's
  // process on the user's behalf, and that is something a person turns on.
  continueStopped: false,
  // ccdeck's own status line in the Claude sessions the deck starts or reopens
  // (status-line.mjs): OFF until it is turned on in Settings › Sessions. It is
  // given to those sessions only, by a launch flag, and never replaces a status
  // line the user has.
  statusLine: false,
  // The Electron window can open on a new localhost port after an update.
  // Its tour marker must outlive that origin; browser tabs still use their
  // own localStorage marker and never read this preference.
  tourSeen: false,
  // Which tour that was, as a number (release-notes.ts TOUR_EDITION): 0 is
  // none recorded. `tourSeen: true` alone is the 3.x tour, and 4.0 shows its
  // own once, so this is what the page reads now. tourSeen stays, written
  // beside it, because it is all a 3.x deck understands of this file — and a
  // 3.x deck that rewrites the file drops this key (normalise), which costs
  // the V4 tour one more showing after a downgrade, never a crash.
  tourEdition: 0,
  // Whether a session has ever shown on this deck, for the empty board's first
  // run (web/first-session.ts). Kept here for the same reason as tourSeen: the
  // desktop window's localhost port changes, and its localStorage with it.
  firstSessionSeen: false,
  // Whether the one-time "ccdeck also exists as a desktop app" line in What's
  // new has been shown (desktop-hint.mjs). Here for the same reason as
  // firstSessionSeen: the desktop window's port, and its localStorage, change.
  desktopHintSeen: false,
  // Whether the deck may update itself: restart into code already on disk once
  // it is idle, and — while nobody is looking — install a newer release and
  // restart into that (auto-update.mjs). ON, because this is the banner's
  // `auto when idle`, which defaulted on as a localStorage key; it moved here so
  // the server can read it with no page open.
  autoUpdate: true,
  // THE COMMAND PANEL, ON unless somebody turns it off: the engine that runs
  // it ships on Linux, macOS and Windows, so the panel is part of the deck the
  // way the board is. A terminal you can type into is still the first thing in
  // the deck that reaches into an agent rather than watching one, so it stays
  // behind the switch in Settings › General › Experimental, in PAGE_FIELDS,
  // behind the gates every other switch is behind. Those turn away every other
  // site, a rebound name and the network; they cannot turn away a process on
  // this machine that writes a loopback Origin itself (request-gates.mjs says
  // so), and such a process can switch on a way to type into the user's
  // sessions — where it would otherwise have to write prefs.json. Accepted for
  // the experiment, knowingly: that process can already read the ring and the
  // accounts through the same gates. The switch is the only way off; no launch
  // variable turns it on or off. See terminal-routes.mjs.
  //
  // No release stored this key before it defaulted to on, so a stored false is
  // somebody's switch, or a pre-release build's.
  terminal: true,
  // THE CCDECK ACCOUNT, OFF and hidden (account-flag.mjs): Settings › Account,
  // the status frames and the settings sync. Deck-owned and hand-edited — not
  // in PAGE_FIELDS while the feature is hidden, so no page can switch on a
  // connection to the API. CCDECK_ACCOUNT=1 turns it on for one run, and
  // AGENTS_DECK_NO_ACCOUNT / AGENTS_DECK_NO_INSTALL veto both.
  account: false,
  // USAGE REPORTS (#1853), ON unless somebody turns them off — the owner's
  // decision, 2026-09-30: nobody is asked and the README says what is sent; the
  // page has no switch since 2026-10-01. See reports.mjs for what is sent, and
  // reportsVetoed for the launch-time veto that wins over this.
  reports: true,
  // What reports.mjs keeps between runs, and the page never sees
  // (publicPrefs). `installId` is the random id made at the first check-in and
  // dropped when reports are switched off; `lastVersion` and `lastActiveDay`
  // are what the install last said, so an update is told once and "active" at
  // most once a day; `forget` is an id whose deletion has been asked for and
  // not yet acknowledged, retried on the next start so switching off while
  // offline still ends in a deletion; `usage` is the day's tally of sessions,
  // subagents and projects, counts and days only, so a restart carries it on
  // (usage-day.mjs); `installedAt` is when the id was made, on a first run
  // only (an id made over an older deck's settings has none), and
  // `firstSessionAt`/`firstProvider`/`activationSent` the install's first
  // session and whether the "activated" event saying so got through — the times
  // stay here, only a bucket leaves (activation.mjs); `rating` is the one
  // question the deck asks about itself, answered or put off (rating.mjs);
  // `uiLanguage` is the language the page said it is showing, for the reports
  // (ui-language.mjs).
  report: Object.freeze({
    installId: "", lastVersion: "", lastActiveDay: "", forget: "", usage: null,
    installedAt: "", firstSessionAt: "", firstProvider: "", activationSent: false,
    rating: Object.freeze(normaliseRating(null)),
    uiLanguage: "",
  }),
  // The accounts this deck signed in itself, and the re-sign-in prompts
  // somebody put off (#1893) — keyed by account identity, written by the deck
  // and never by a page. See account-origins.mjs.
  accounts: Object.freeze({}),
  // LAN sync, ON unless somebody turns it off (since 3.22.7; off before).
  // `passphrase` is the only secret this file has ever held, which is why the
  // write below names a mode. AGENTS_DECK_NO_LAN=1 keeps a deck off the network
  // whatever this file says — see lanEnabled.
  lan: Object.freeze({
    enabled: true, name: "", secret: "", shared: [], onward: [], manual: [], trusted: [], unpaired: [], port: 0,
    // WHO PAIRS WITH WHOM, WITHOUT ANYBODY PRESSING ANYTHING. Asking is on, so
    // two decks on one network find each other and send each other a request —
    // which is what a person with three of their own machines wants and had to
    // do by hand six times.
    //
    // SAYING YES IS ON TOO, WHICH REVERSES WHAT 3.22.7 DECIDED. It shipped off
    // then, on the argument that every ccdeck in an office would otherwise pair
    // with every other one in silence. What that argument left out is what the
    // off state costs the person this feature is for: three of their own
    // machines find each other, each raises a request, and nothing happens
    // until somebody walks to each machine and presses accept — the manual
    // steps `autoAsk` exists to remove, moved one press along. The owner asked
    // for it on, 2026-09-16.
    //
    // WHAT MAKES IT SURVIVABLE IS THE GATE THAT NEVER CHANGED: `shared` is
    // empty, so a deck that pairs is offered NOTHING until somebody ticks a
    // login here. Pairing is a name in a list; a login is the thing worth
    // having, and it still takes a deliberate tick on this machine. The other
    // direction is not gated by a tick here, since 3.38.1: a deck the switch
    // pairs adds and repairs the logins a person ticked on it, as any paired
    // deck does (see roundWith), and never replaces one that works. So a deck
    // on a network it does not own turns this off in the dialog, in one press.
    autoAsk: true,
    autoAccept: true,
    pairingMode: "automatic",
    // WHICH ACCOUNT THIS DECK IS ON, told to the decks it is paired with — and
    // only ever one it shares, so an unticked account is never named. On, so two
    // of one person's machines show each other where they are working; off, and
    // paired decks read "current account hidden" instead.
    shareActive: true,
    // Whether a paired deck may ask this one to sign in again to a login it
    // shares, when that login has expired (lan-login-ask.mjs). On, so the
    // person who can fix an account hears about it; one switch turns it off.
    loginAsk: true,
    // THE LOGIN THIS DECK IS USING, SENT TO A PAIRED DECK: off, and off for
    // every deck once, whatever it held before (owner, 2026-12-23, 4.24.54).
    // From 3.48.1 it was on, so a ticked account went out while this deck was on
    // it. The cost #2192 found came with it: two machines then hold one login,
    // a Claude login renews once, and whichever copy renews second is signed
    // out. On a Mac that is every Claude Code session at once ("Login expired ·
    // Please run /login"), on a login that was never really expired. A ticked
    // account still goes out as soon as this deck moves off it. Somebody who
    // turns the switch back on keeps it on — see `sendInUseChosen` in normalise
    // for how the reset happens once and only once.
    sendInUse: false,
    sendInUseChosen: false,
    // FINDING THIS PERSON'S OTHER MACHINES OVER TAILSCALE, off until they turn
    // it on: it is a new path off this machine, and the owner chooses it. Its
    // two permissions ship on, like the local pair above, and they are narrower
    // than those by construction — they only ever answer for a machine signed
    // in to the same Tailscale account as this one (see tailscale.mjs), never
    // for a colleague's node or one shared in from another tailnet.
    tailscale: false,
    tailscaleAsk: true,
    tailscaleAccept: true,
    // What somebody HERE calls another deck, keyed by its fingerprint. The name
    // a deck gives itself is its owner's to choose; this is the other half.
    aliases: Object.freeze({}),
  }),
});

/** The mode prefs.json is created with.
 *
 *  It held nothing but booleans until LAN sync, and a booleans file at the
 *  umask default is unremarkable. A group passphrase is not: on a shared
 *  machine the default mode hands it to every other account on the box, and
 *  from it they can decrypt any credential that crosses the network.
 *
 *  Named on the CREATE rather than applied with a follow-up chmod, and the
 *  difference is the whole point — claude-swap's transfer.py makes the same
 *  argument at length: a create-then-chmod leaves the file readable for the
 *  window between the two, which is exactly when a secret is in it. The chmod
 *  that does follow the create is not that: it only pins a file the umask may
 *  have made narrower, and cannot widen one past what the create allowed. */
export const PREFS_MODE = 0o600;

/** The longest name somebody here may give another deck. The same order as a
 *  deck's own name, and short enough to stay one line in the panel's column. */
export const ALIAS_MAX = 48;

/** A name somebody typed for another deck, cleaned — or "" for one with
 *  nothing left in it, which is how an alias is taken away. Control characters
 *  go the way cleanName sends them: this string reaches a terminal as well as a
 *  page. */
export function cleanAlias(raw) {
  if (typeof raw !== "string") return "";
  const flat = raw.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim();
  return [...flat].slice(0, ALIAS_MAX).join("").trim();
}

/** A fingerprint an alias may be kept under. Real ones are `abc-def-012-345`;
 *  what matters here is only that a typed address's placeholder — which has a
 *  colon in it and names no deck — can never be one, and that nothing exotic
 *  becomes a key in an object this file writes back to disk. */
export function isAliasKey(fp) {
  return typeof fp === "string" && /^[A-Za-z0-9-]{1,64}$/.test(fp);
}

/** The alias map, coerced. A page writes it; a hand-edited file can hold
 *  anything. Capped, because nothing legitimate is anywhere near it. */
function aliasesFrom(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [fp, name] of Object.entries(raw).slice(0, 256)) {
    const clean = cleanAlias(name);
    if (isAliasKey(fp) && clean) out[fp] = clean;
  }
  return out;
}

/** A stored switch, or its default when the file does not hold a real boolean.
 *  Only `true` and `false` override a default: a truthy string or a 1 from a
 *  hand-edited file is not an answer anybody gave, and reading it as one would
 *  turn on a switch nobody pressed. One function, because the rule was spelled
 *  out at every switch and a copy is where the next one would have differed. */
export function flagOr(value, fallback) {
  return typeof value === "boolean" ? value : fallback;
}

/** One LAN section, coerced. Unknown keys dropped like everything else here,
 *  and string lists forced to arrays of strings before anything compares them
 *  with account keys, addresses or fingerprints. */
function normaliseLan(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const strings = v => (Array.isArray(v) ? v.filter(x => typeof x === "string") : []);
  return {
    enabled: flagOr(src.enabled, DEFAULTS.lan.enabled),
    name: typeof src.name === "string" ? src.name : "",
    // THIS DECK'S PRIVATE KEY, and the only secret this file has ever held —
    // which is why the write below names a mode rather than taking the umask's.
    // It is an X25519 private key in base64 pkcs8; anything else is replaced on
    // the next start rather than refused, because a corrupt key is not a thing
    // anybody can act on and refusing to start would take the feature away.
    secret: typeof src.secret === "string" ? src.secret : "",
    shared: strings(src.shared),
    // WHICH OF THOSE AN ARRIVAL TICKED rather than a person (#1188), so a deck
    // the accept switch paired is not offered them — see sharedWith in
    // lan-sync.mjs. Only ever a subset of `shared`: an untick takes the mark
    // with it, so ticking the account again is a person's tick.
    onward: strings(src.onward).filter(key => strings(src.shared).includes(key)),
    manual: strings(src.manual),
    // THE DECKS SOMEBODY PRESSED ACCEPT ON. The public key is the load-bearing
    // half: a fingerprint is a hash of it, so an entry without one cannot be
    // checked against whatever answers at an address later, and an entry that
    // cannot be checked is worse than no entry at all.
    trusted: (Array.isArray(src.trusted) ? src.trusted : [])
      .filter(t => t && typeof t.fp === "string" && typeof t.pub === "string")
      .map(t => ({
        fp: t.fp, pub: t.pub, name: typeof t.name === "string" ? t.name : "",
        // When somebody here said yes. Absent on every pin made before this was
        // kept, and absent is drawn as "before" rather than guessed.
        ...(Number.isFinite(t.at) && t.at > 0 ? { at: t.at } : {}),
        // Said yes to by the accept switch rather than by a person — see
        // addTrusted in lan-sync.mjs. Kept, or a restart would turn every
        // pairing the switch made into one somebody chose. Only a real `true`.
        ...(t.auto === true ? { auto: true } : {}),
      })),
    // Fingerprints somebody explicitly unpaired. Kept separately from trusted
    // because manual dial rows survive the action and must not silently rebuild
    // trust on the next round or restart.
    unpaired: strings(src.unpaired),
    aliases: aliasesFrom(src.aliases),
    // The port this deck listened on last time, so an address somebody typed on
    // the other machine still works after a restart. It asked the OS for a new
    // one every start, which is invisible while broadcast works and is exactly
    // what does not work in the case the address field exists for.
    //
    // A PREFERENCE, never a requirement: a port already taken falls through to
    // an OS-chosen one and this is rewritten. 0 means "none yet".
    port: Number.isInteger(src.port) && src.port > 0 && src.port < 65_536 ? src.port : 0,
    // ASK FIRST. A deck heard on the broadcast is sent a pairing request without
    // anybody pressing `ask` — the outbound half, which gives nothing away: the
    // machine on the other end still answers it, by hand or by the switch below.
    autoAsk: flagOr(src.autoAsk, DEFAULTS.lan.autoAsk),
    // AND SAY YES, once somebody has turned this on. Every deck that finishes a
    // handshake and is not already trusted is then pinned without anybody being
    // asked — the accept button pressed in advance, and it hands whoever asks a
    // copy of every login this deck shares. Absent means the default above,
    // which is off since the feature itself started on; only a real boolean
    // overrides it, because a truthy string from a hand-edited file is not an
    // answer.
    autoAccept: flagOr(src.autoAccept, DEFAULTS.lan.autoAccept),
    pairingMode: src.pairingMode === "invite" ? "invite" : "automatic",
    // Whether paired decks are told which shared account this one is on. Absent
    // is on — the default above — and only a real boolean turns it off.
    shareActive: flagOr(src.shareActive, DEFAULTS.lan.shareActive),
    loginAsk: flagOr(src.loginAsk, DEFAULTS.lan.loginAsk),
    // Whether the login in use here may be sent. Off unless somebody turned it
    // on with 4.24.54 or later. Every write saves the whole normalised `lan`, so
    // a deck from before then holds a `sendInUse` whether or not anybody pressed
    // the switch — true written back as 3.48.1's default, or a press from then
    // marked by the old `sendInUseSet`. The owner turned it off for everyone
    // (2026-12-23), so neither counts: only beside `sendInUseChosen`, which the
    // page's own write of the switch adds (pagePatch), is a saved value a choice.
    // The first write after the update drops the old marker and saves `false`;
    // a press after that is kept, and nothing here resets it again.
    sendInUse: src.sendInUseChosen === true ? flagOr(src.sendInUse, DEFAULTS.lan.sendInUse) : DEFAULTS.lan.sendInUse,
    sendInUseChosen: src.sendInUseChosen === true,
    // The Tailscale switch and its two permissions. Only a real boolean
    // overrides a default, as above.
    tailscale: flagOr(src.tailscale, DEFAULTS.lan.tailscale),
    tailscaleAsk: flagOr(src.tailscaleAsk, DEFAULTS.lan.tailscaleAsk),
    tailscaleAccept: flagOr(src.tailscaleAccept, DEFAULTS.lan.tailscaleAccept),
  };
}

/** Most session ids kept muted, and the longest one kept: a hand-edited file or
 *  a page posting junk cannot grow prefs.json without bound. */
export const MUTED_MAX = 500;
export const MUTED_ID_MAX = 200;

/** `mutedSessions` coerced: non-empty strings of sane length, each once, in the
 *  order given, the first MUTED_MAX of them. Anything else is not an id. */
export function normaliseMuted(raw) {
  if (!Array.isArray(raw)) return [];
  const out = new Set();
  for (const id of raw) {
    if (typeof id !== "string" || id === "" || id.length > MUTED_ID_MAX) continue;
    out.add(id);
    if (out.size >= MUTED_MAX) break;
  }
  return [...out];
}

/** The waits Settings offers, in seconds: 0 is off. Anything else on disk (a
 *  hand edit, a newer build) is not a choice this build can show, so it reads
 *  as off rather than as a delay nobody can see or undo. */
export const NOTIFY_WAIT_CHOICES = Object.freeze([0, 30, 60, 120, 300]);

export function normaliseNotifyWait(raw) {
  return NOTIFY_WAIT_CHOICES.includes(raw) ? raw : 0;
}

/** Coerce whatever is on disk into a whole, known-shaped prefs object.
 *
 *  Unknown keys are DROPPED rather than carried: this file is written by the
 *  deck and read by the deck, and a key from a newer build that this one does
 *  not understand cannot be honoured — keeping it would only mean writing back
 *  a setting nothing here can see, which reads as support and is not. */
export function normalise(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    notifications: flagOr(src.notifications, DEFAULTS.notifications),
    mutedSessions: normaliseMuted(src.mutedSessions),
    notifyWaitSec: normaliseNotifyWait(src.notifyWaitSec),
    recoverClaudeSessions: flagOr(src.recoverClaudeSessions, DEFAULTS.recoverClaudeSessions),
    recoverCodexSessions: flagOr(src.recoverCodexSessions, DEFAULTS.recoverCodexSessions),
    notifySwap: flagOr(src.notifySwap, DEFAULTS.notifySwap),
    notifyQuota: flagOr(src.notifyQuota, DEFAULTS.notifyQuota),
    notifyReset: flagOr(src.notifyReset, DEFAULTS.notifyReset),
    notifyStopped: flagOr(src.notifyStopped, DEFAULTS.notifyStopped),
    continueStopped: flagOr(src.continueStopped, DEFAULTS.continueStopped),
    statusLine: flagOr(src.statusLine, DEFAULTS.statusLine),
    tourSeen: flagOr(src.tourSeen, DEFAULTS.tourSeen),
    // A whole number, or none: a string, a fraction or a negative from a
    // hand-edited file is not an edition anybody was shown.
    tourEdition: Number.isInteger(src.tourEdition) && src.tourEdition > 0 && src.tourEdition < 10_000 ? src.tourEdition : DEFAULTS.tourEdition,
    firstSessionSeen: flagOr(src.firstSessionSeen, sessionSeenBefore(src.report)),
    desktopHintSeen: flagOr(src.desktopHintSeen, DEFAULTS.desktopHintSeen),
    autoUpdate: flagOr(src.autoUpdate, DEFAULTS.autoUpdate),
    terminal: flagOr(src.terminal, DEFAULTS.terminal),
    account: flagOr(src.account, DEFAULTS.account),
    reports: flagOr(src.reports, DEFAULTS.reports),
    report: normaliseReport(src.report),
    accounts: normaliseOrigins(src.accounts),
    lan: normaliseLan(src.lan),
  };
}

/** For a file written before `firstSessionSeen` existed: whether this deck's own
 *  record already shows it in use, so somebody who has run sessions for months
 *  is not greeted as a first run the day they update with the board empty. Its
 *  first session was noted (activation.mjs), or its install id was made by a
 *  deck that ran here before installs were dated (3.36.7), which is a deck in
 *  use long ago. A new install has neither and gets the first run. */
function sessionSeenBefore(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const filled = v => typeof v === "string" && v !== "";
  return filled(r.firstSessionAt) || (filled(r.installId) && !filled(r.installedAt));
}

/** The reporter's own state, coerced: strings empty when absent, the day's
 *  tally null until there is one, one flag, and a ref only if it is one. */
function normaliseReport(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const text = v => (typeof v === "string" ? v : "");
  return {
    installId: text(src.installId),
    lastVersion: text(src.lastVersion),
    lastActiveDay: text(src.lastActiveDay),
    forget: text(src.forget),
    usage: src.usage && typeof src.usage === "object" ? normaliseUsage(src.usage) : null,
    installedAt: text(src.installedAt),
    firstSessionAt: text(src.firstSessionAt),
    firstProvider: text(src.firstProvider),
    activationSent: src.activationSent === true,
    ref: refSlug(src.ref) ?? "",
    selfUpdate: selfUpdateMarker(src.selfUpdate),
    rating: normaliseRating(src.rating),
    uiLanguage: uiLanguageCode(src.uiLanguage),
  };
}

/** The deck's note that it started an update itself (reports.mjs
 *  noteSelfUpdate): the version it left and when, or null. */
function selfUpdateMarker(raw) {
  if (!raw || typeof raw !== "object") return null;
  const from = typeof raw.from === "string" && /^[0-9A-Za-z.+_-]{1,32}$/.test(raw.from) ? raw.from : "";
  const at = typeof raw.at === "string" && Number.isFinite(Date.parse(raw.at)) ? raw.at : "";
  return from && at ? { from, at } : null;
}

// How a refusal to write is told — the error writePrefs throws, and the reason
// and the detail the route hands the panel: prefs-refusal.mjs.
export { prefsRefusalDetail, prefsWriteRefusal };

// Moving a prefs.json nobody can use out of the way — the quarantine for bytes
// that are not JSON, and setAsideForeign for a file another user owns (#1335):
// prefs-set-aside.mjs.
export { foreignPath, quarantinePath };

/**
 * Read prefs.json, and say WHICH of five things happened — because four of
 * them hand back the same object and only one of them means it.
 *
 * WHY THE SOURCE IS PART OF THE ANSWER. The old read collapsed "no file yet"
 * and "a file nothing could parse" into one silent `{ ...DEFAULTS }`, which is
 * a defensible answer to a question about VALUES and a catastrophic one as the
 * merge base of a write. A power cut or an OOM kill between the write and the
 * rename leaves a truncated prefs.json; the next boot read it as "nothing
 * chosen yet", found an empty `lan.secret`, generated a new identity and wrote
 * it — over the file that still had the old key, the pairings, the shared
 * accounts and the dialled addresses legibly in it. Every peer that had pinned
 * this deck had to accept it again, and nothing anywhere said why.
 *
 *   "file"       parsed. These are the user's own settings.
 *   "missing"    ENOENT, and only ENOENT. Nothing has been chosen yet;
 *                defaults, silently, which is what a first start is.
 *   "corrupt"    bytes that are not JSON. Moved aside to `quarantined` BEFORE
 *                this returns, so nothing can merge over them.
 *   "foreign"    a file ANOTHER USER owns and this one may not read — what a
 *                `sudo` run leaves (#1335). Moved aside to `quarantined`, still
 *                theirs and unread, BEFORE this returns. See setAsideForeign.
 *   "unreadable" the read itself failed for some reason other than absence — a
 *                permission on a file this user owns, a directory in the way,
 *                a folder another user owns. The file is still there and still
 *                unread, which is exactly when a write must not land. `blocked`
 *                says what stopped it; see prefsRefusalDetail.
 *
 * A BYTE-ORDER MARK IS NOT DAMAGE. Notepad and `Set-Content` write one, and
 * `JSON.parse` throws on it — so stripping it here is what keeps a perfectly
 * good hand-edited file out of quarantine. Same call installer.mjs makes on
 * settings.json for the same reason.
 */
export async function loadPrefs(home = deckDataDir(), deps = {}) {
  const read = deps.readFile ?? readFile;
  const warn = deps.warn ?? console.error;
  const path = prefsPath(home);
  const defaults = () => ({ ...DEFAULTS });

  let raw;
  try {
    raw = await read(path, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return { prefs: defaults(), source: "missing", quarantined: "" };
    const aside = DENIED.has(err?.code) ? await setAsideForeign(path, home, deps) : {};
    // Somebody else moved it between the read and the look — a second deck on
    // this machine doing this same thing. What is at `path` now is nothing.
    if (aside.gone) return { prefs: defaults(), source: "missing", quarantined: "" };
    if (aside.moved) {
      warn(`${PRODUCT}: ${path} belongs to another user (uid ${aside.uid}) — most likely left by a run with sudo — so this deck could not read it. It has been kept as ${aside.moved}, unread and still theirs, and this deck is starting with fresh settings: paired decks will need to accept it again. To have the old key back instead, stop the deck and run: sudo chown "$(id -un)" "${aside.moved}" && mv "${aside.moved}" "${path}"`);
      return { prefs: defaults(), source: "foreign", quarantined: aside.moved };
    }
    warn(`${PRODUCT}: could not read ${path}: ${err?.message ?? err}.${aside.why ?? ""} Leaving it alone — settings will not be saved until it can be read.`);
    const blocked = { code: err?.code ?? "", owner: aside.owner ?? "unknown", on: aside.on ?? "file" };
    return { prefs: defaults(), source: "unreadable", quarantined: "", blocked };
  }

  try {
    return { prefs: normalise(JSON.parse(stripBom(raw))), source: "file", quarantined: "" };
  } catch (err) {
    const why = err?.message ?? String(err);
    const mv = deps.rename ?? renameWithRetry;
    const to = quarantinePath(home);
    try {
      await mv(path, to);
    } catch (moveErr) {
      // ENOENT means somebody else moved it between the read and the rename —
      // a second deck booting on the same machine. The bytes are safe, just not
      // under a name this read chose, and what is at `path` now is nothing.
      if (moveErr?.code === "ENOENT") return { prefs: defaults(), source: "missing", quarantined: "" };
      // Anything else and the damaged file is STILL THERE, unread and
      // unprotected. Saying so is the whole point: `writePrefs` refuses on it.
      warn(`${PRODUCT}: ${path} could not be read as JSON (${why}), and could not be moved aside either: ${moveErr?.message ?? moveErr}. Settings will not be saved until it is fixed or moved.`);
      return { prefs: defaults(), source: "corrupt", quarantined: "" };
    }
    warn(`${PRODUCT}: ${path} could not be read as JSON (${why}). It has been kept as ${to} and this deck is starting with fresh settings — its LAN key and its pairings are in that file, so do not delete it if you want them back.`);
    return { prefs: defaults(), source: "corrupt", quarantined: to };
  }
}

/** What is on disk, or the defaults — the VALUES alone, for the callers that
 *  want nothing else. `loadPrefs` is the same read with the answer to "and was
 *  that really the user's file?" still attached; anything about to write must
 *  ask that question, and does. */
export async function readPrefs(home = deckDataDir(), deps = {}) {
  return (await loadPrefs(home, deps)).prefs;
}

let _chain = Promise.resolve();

/**
 * Change some of the preferences, keeping the rest.
 *
 * A PATCH rather than a whole-state write, which is the opposite of the choice
 * browser-watch-store.mjs makes — and deliberately. That store holds a growing
 * archive where a merge would have to decide what wins between two decks; this
 * holds a handful of independent booleans, where "the field I did not mention
 * keeps its value" is the only sane reading and an omitted field erasing a
 * setting would be a bug with no upside.
 *
 * Serialized for the same reason the other store is: two pages toggling two
 * different switches in the same second must not lose one of them.
 *
 * AND IT REFUSES RATHER THAN MERGE ONTO A BASE THAT IS NOT THE USER'S. The
 * merge above exists to PRESERVE what the caller did not send; handed the
 * defaults because `loadPrefs` could not read the file, it preserves nothing
 * and the write becomes the thing that destroys the key. So the two failures
 * that read as defaults are separated: a file that was moved aside is safe to
 * start clean over, and one still sitting there unread is not. See
 * atomic-write.mjs's readSettingsForWrite, which is this policy on settings.json.
 */
export async function writePrefs(patch, home = deckDataDir(), deps = {}) {
  return queued(() => save(() => patch, home, deps));
}

/**
 * Change some of the preferences from what the write is about to READ.
 *
 * The twin of `updateStore` in browser-watch-store.mjs, made for the same
 * reason and shaped the same way: `mutate(prev)` runs INSIDE the queued job,
 * after that job's own `loadPrefs` and after the two guards that decide whether
 * this file may be written at all, so the patch is a function of the file
 * rather than of a copy somebody took earlier — and a caller that computes one
 * never sees the defaults `loadPrefs` returns for a file it refused to write
 * over.
 *
 * WHICH CALLERS NEED IT, AND WHY A PATCH IS NOT ENOUGH ON ITS OWN. `writePrefs`
 * already merges field by field, so two writes naming two different fields
 * cannot lose each other. What it cannot do is merge two writes of the SAME
 * field, and three callers compute one whole field — `lan.manual` twice and
 * `lan.aliases` once. Computed out of the in-memory copy prefs-state.mjs holds,
 * which is refreshed only when a previous write resolves, two of them in one
 * turn both read before either job runs, and the second patch is a whole array
 * or a whole map without the first's entry in it: both answer 200, both panels
 * redraw, one change is never written.
 *
 * Measured against this file in a temp directory, with those exact call shapes,
 * starting from `manual: ["10.0.0.1:5000"]`:
 *
 *     memory manual  = ["10.0.0.1:5000","10.0.0.3:5002"]   # the onDial entry is gone
 *     disk   manual  = ["10.0.0.1:5000","10.0.0.3:5002"]
 *
 * The alias route carried a comment claiming the opposite — "the whole map is
 * rebuilt from the one on disk rather than sent by the page, so two tabs
 * renaming two decks cannot undo each other" — which is the sentence this makes
 * true.
 *
 * `mutate` returns a PATCH, not a whole state, so the merge doctrine above is
 * unchanged: a field nobody mentions keeps its value. It may return nothing,
 * which means "no change" and still rewrites the file with what it read.
 */
export async function updatePrefs(mutate, home = deckDataDir(), deps = {}) {
  return queued(() => save(mutate, home, deps));
}

/**
 * The two `mutate`s the three callers above hand updatePrefs, named so that the
 * callers and prefs-update-1041.test.ts run the same function. The suite used to
 * carry its own copy of each closure and test the copy (#1168), which stays
 * green however the one the server runs is edited.
 */

/** `lan.manual` with `entry` on the end, or no change when it is there already.
 *  What `onDial` and the accept route both write. */
export function withManualEntry(entry) {
  return prev => {
    const manual = Array.isArray(prev?.lan?.manual) ? prev.lan.manual : [];
    return manual.includes(entry) ? null : { lan: { manual: [...manual, entry] } };
  };
}

/**
 * `lan.shared` with `key` on the end, or no change when it is already there.
 *
 * The tick an account gets when it ARRIVES over the local network (#1188): the
 * group already has that login, so a deck that was just given one is as useful
 * to the next machine as the deck that gave it. Only on arrival — an untick
 * afterwards is the person's answer and nothing re-ticks it, because an account
 * this deck already holds is never added again.
 *
 * AND MARKED AS THE ARRIVAL'S in `lan.onward`, in the same write, so a restart
 * cannot turn it into a tick somebody made — see sharedWith in lan-sync.mjs.
 */
export function withShared(key) {
  return prev => {
    const shared = Array.isArray(prev?.lan?.shared) ? prev.lan.shared : [];
    const onward = Array.isArray(prev?.lan?.onward) ? prev.lan.onward : [];
    return !key || shared.includes(key) ? null : { lan: { shared: [...shared, key], onward: [...onward, key] } };
  };
}

/** `lan.aliases` with `fp` called `name`, or without `fp` when the name is
 *  empty. The alias route's write; the whole map, rebuilt from the one read. */
export function withAlias(fp, name) {
  return prev => {
    const next = { ...(prev?.lan?.aliases ?? {}) };
    if (name) next[fp] = name; else delete next[fp];
    return { lan: { aliases: next } };
  };
}

/** loadPrefs, behind every write already queued (#1711): a re-read that lands
 *  between a write's read and its rename, or that answers with a copy older
 *  than a write that finished first, is a copy the next write merges onto. */
export function loadPrefsInTurn(home = deckDataDir(), deps = {}) {
  return queued(() => loadPrefs(home, deps));
}

/** One read-modify-write, behind every other one. Both entry points go through
 *  here so there is a single queue and a single merge. */
function queued(job) {
  const started = _chain.then(job, job);
  _chain = started.then(() => {}, () => {});
  return started;
}

async function save(mutate, home, deps) {
  const mk = deps.mkdir ?? mkdir;
  const temp = deps.createTemp ?? createTemp;
  const setMode = deps.chmod ?? chmod;
  const drop = deps.unlink ?? unlink;
  // `renameWithRetry`, not `rename` (#786). MoveFileExW refuses while any
  // handle without FILE_SHARE_DELETE is open on either side, and Defender and
  // the search indexer open a file the instant it is written — so on Windows
  // a bare rename fails on a perfectly healthy machine, `POST /api/prefs`
  // 500s through `guard`, and the notifications switch silently does not
  // stick. POSIX rename(2) has no such rule, which is why this shipped green.
  const mv = deps.rename ?? renameWithRetry;
  const target = prefsPath(home);
  const { prefs: prev, source, quarantined, blocked } = await loadPrefs(home, deps);
  if (source === "unreadable") throw unreadablePrefs(target, "the read failed", blocked);
  if (source === "corrupt" && !quarantined) {
    throw unreadablePrefs(target, "it is not JSON and could not be moved aside", NOT_JSON);
  }
  // INSIDE THE JOB, after the read above and after the two guards that
  // decide whether this file may be written at all — see `updatePrefs`.
  // `writePrefs` hands over a constant here, which is what makes the two
  // one function.
  const patch = await mutate(prev);
  // The LAN section merges rather than replaces, so a page toggling the
  // switch does not have to send the passphrase back to keep it — and so
  // nothing has to send a secret it was never given.
  const merged = { ...prev, ...patch, lan: { ...prev.lan, ...(patch?.lan ?? {}) } };
  const next = normalise(merged);
  await mk(prefsDir(home), { recursive: true, mode: 0o700 });
  // `createTemp`, not a name built out of the pid alone.
  //
  // The splice browser-watch-store.mjs met is NOT the hazard here: `_chain`
  // above serializes every write in this process, and two decks on one home
  // have two pids. The hazard is the LEFTOVER. A deck killed between the
  // create and the rename strands a temp file with this deck's private key
  // in it under a name derived from its pid, the old code never unlinked one
  // on failure either — and `writeFile`'s `mode` applies only when the call
  // CREATES the file, so a later deck the OS hands that pid back adopted the
  // stranded file whole, keeping whatever permissions it had, and wrote the
  // key into it. O_EXCL is what turns a taken name into an error the caller
  // handles instead, and it is also what makes PREFS_MODE binding from the
  // first byte rather than a hope about what was there before. codex-auth.mjs
  // argues all of this at length over the one other secret this deck stages
  // through a temp file.
  const { tmp, handle } = await temp(target, { mode: PREFS_MODE });
  let landed = false;
  try {
    try {
      await handle.writeFile(JSON.stringify(next, null, 2) + "\n", "utf8");
      // The fsync is the half of "atomic" a rename alone does not buy. A
      // rename orders the directory entry; it does not order the BYTES, so a
      // machine that loses power just after it can come up with the entry
      // pointing at a file that was never flushed — which is the truncated
      // prefs.json this whole read path now exists to survive.
      await handle.sync();
    } finally {
      await handle.close();
    }
    // The umask only ever clears bits off the creation mode, so the key is
    // never wider than 0600 — but it can land narrower, and a prefs.json at
    // 0400 is one this writer cannot replace next time. On Windows chmod's
    // only effect is the read-only bit, and a read-only target is one no
    // rename can replace. Pin it either way.
    await setMode(tmp, PREFS_MODE);
    await mv(tmp, target);
    landed = true;
  } finally {
    // A temp left behind holds this deck's private key in cleartext.
    if (!landed) await drop(tmp).catch(() => {});
  }
  return next;
}

/**
 * The preferences as a PAGE may see them.
 *
 * THE PRIVATE KEY NEVER LEAVES THIS PROCESS. `GET /api/prefs` is readable by
 * anything that can reach the loopback port — which is the whole point of the
 * deck's own threat model, and is why the share envelope is not served there
 * either. A page has no use for the key: what it needs is this deck's
 * fingerprint, which is a hash of the PUBLIC half and comes from `/api/lan`.
 *
 * The pinned public keys of trusted decks go the same way, for a smaller
 * reason: they are not secret, and they are forty characters of base64 that no
 * page draws. What a page shows is a name and a fingerprint.
 */
export function publicPrefs(prefs) {
  // The reporter's state is the server's alone: a page has no use for the
  // install id, and one that could read it could send reports as this install.
  // Nor does it need which accounts the deck signed in (#1893): the roster
  // carries what a row needs, and the map is the deck's own bookkeeping.
  const { report: _report, accounts: _accounts, ...p } = normalise(prefs);
  // unpaired is engine-authored state too. No page draws or edits it; keeping
  // it out also means a future whole-prefs form cannot replay a stale unpair
  // list over a decision the engine made after the form loaded. `onward` is
  // the deck's own bookkeeping of which ticks an arrival made, for the same
  // reason.
  const { secret, trusted, unpaired: _unpaired, onward: _onward, ...lan } = p.lan;
  return {
    ...p,
    lan: { ...lan, trusted: trusted.map(t => ({ fp: t.fp, name: t.name })) },
  };
}

/**
 * The preferences a PAGE may write — publicPrefs's other half, and the fields
 * `POST /api/prefs` takes. Exactly what the page and the desktop app send:
 * the three switches, and the LAN dialog's fields.
 *
 * EVERYTHING ELSE IS THE DECK'S OWN, and kept as it is on disk whatever a body
 * names. The LAN key, the decks somebody accepted or unpaired, which ticks an
 * arrival made and the port are written by the engine and read back at the
 * next start (see lanApplyFields in lan-deck.mjs); a name for another deck
 * goes through its own route, which cleans it; the reports switch only through
 * /api/reports, because turning it off asks for a deletion (#1853); the
 * reporter's state and the accounts the deck signed in (#1893) are the deck's
 * to record. A new preference is not writable from a page until it is named
 * here — prefs-route-fields.test.ts lists them.
 */
export const PAGE_FIELDS = Object.freeze({
  top: Object.freeze([
    "notifications", "mutedSessions", "notifyWaitSec", "notifySwap", "notifyQuota", "notifyReset", "notifyStopped", "continueStopped", "statusLine",
    "tourSeen", "tourEdition", "firstSessionSeen", "desktopHintSeen", "autoUpdate", "recoverCodexSessions", "recoverClaudeSessions", "terminal",
  ]),
  lan: Object.freeze([
    "enabled", "name", "shared", "manual", "shareActive", "loginAsk", "sendInUse", "pairingMode",
    "autoAsk", "autoAccept", "tailscale", "tailscaleAsk", "tailscaleAccept",
  ]),
});

/** A page's body cut down to PAGE_FIELDS: the patch writePrefs is handed. A
 *  field the body does not name is not in it, so it keeps its value. */
export function pagePatch(body) {
  const pick = (src, keys) => {
    const from = src && typeof src === "object" && !Array.isArray(src) ? src : {};
    return Object.fromEntries(keys.filter(k => Object.hasOwn(from, k)).map(k => [k, from[k]]));
  };
  const patch = pick(body, PAGE_FIELDS.top);
  const lan = pick(body?.lan, PAGE_FIELDS.lan);
  // Somebody pressed the switch, so from now on its value is a choice, not the
  // default written back (see `sendInUseChosen` in normalise).
  if (Object.hasOwn(lan, "sendInUse")) lan.sendInUseChosen = true;
  return Object.keys(lan).length ? { ...patch, lan } : patch;
}

/**
 * May the deck raise a desktop notification right now?
 *
 * The env var wins. A machine launched with AGENTS_DECK_NO_NOTIFY=1 has been
 * told by whoever started it to stay off the desktop, and a page posting to
 * /api/prefs must not be able to overrule that — the person at the keyboard and
 * the person who wrote the launch script are not always the same person, and
 * only one of them is making a claim about the machine.
 */
export function notificationsOn(prefs, env = process.env) {
  if (notificationsVetoed(env)) return false;
  return normalise(prefs).notifications;
}

/**
 * Which account notifications may go out right now: the four switches, each
 * on its own, and all four off when the machine vetoed notifications at
 * launch — AGENTS_DECK_NO_NOTIFY=1 keeps the deck off the desktop whatever
 * else it was told, and these are desktop notifications too.
 */
export function accountNotifySettings(prefs, env = process.env) {
  if (notificationsVetoed(env)) return { swap: false, quota: false, reset: false, stopped: false };
  const p = normalise(prefs);
  return {
    swap: p.notifySwap, quota: p.notifyQuota, reset: p.notifyReset, stopped: p.notifyStopped,
  };
}

/**
 * Should the LAN engine run? The file's answer, unless the machine said no.
 *
 * AGENTS_DECK_NO_LAN=1 wins for the reason AGENTS_DECK_NO_NOTIFY does above:
 * whoever launched the deck is making a claim about the machine, and a page
 * posting to /api/prefs is not entitled to overrule it. It earns its keep twice
 * over now that the feature is on by default — it is also how this repo's own
 * suite keeps the decks it boots off the network it is being run on.
 */
export function lanEnabled(prefs, env = process.env) {
  if (env.AGENTS_DECK_NO_LAN === "1") return false;
  return normalise(prefs).lan.enabled;
}

/**
 * Is the Command Panel switched on? The `terminal` switch as normalise()
 * reads it: on unless a real false was stored, and nothing else: no
 * environment variable or launch flag turns it on or off.
 *
 * Not lanEnabled's veto, on purpose: the panel is the feature the person
 * switches, in Settings or in the settings file, and no launch can overrule
 * that either way.
 *
 * Asked on every request and every upgrade rather than once at boot, so the
 * routes and the socket answer from the same settings at every moment and can
 * never disagree about whether the panel exists.
 */
export function terminalOn(prefs) {
  return flagOr(prefs?.terminal, DEFAULTS.terminal);
}

/**
 * Did the MACHINE veto this, as opposed to the person?
 *
 * Reported separately because the two are different sentences and the UI has to
 * say the right one. Deriving it from `notificationsOn` being false was the
 * first spelling, and the browser caught it immediately: switching the setting
 * off made the menu read "off — set at launch" on a deck launched with no
 * variable at all, telling the user their own press had been overruled by
 * something that had not happened.
 */
export function notificationsVetoed(env = process.env) {
  return env[OFF_ENV] === "1";
}

/** Did the machine rule out usage reports (#1853), whatever the switch says?
 *  AGENTS_DECK_NO_REPORTS=1 does, and so does AGENTS_DECK_NO_INSTALL=1, which
 *  the README promises "turns off everything but the quota reads". */
export function reportsVetoed(env = process.env) {
  return env.AGENTS_DECK_NO_REPORTS === "1" || env.AGENTS_DECK_NO_INSTALL === "1";
}
