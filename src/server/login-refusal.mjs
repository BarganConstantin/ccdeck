// WHEN CLAUDE REFUSED THE LOGIN THIS MACHINE IS SIGNED IN WITH, for the
// account's card.
//
// The card of the account in use used to take its trouble from claude-swap's
// last usage poll alone. That poll reads with claude-swap's own stored copy of
// the login, so it says nothing about the live one, and a poll that happened to
// end on a 429 printed "Rate limited" over numbers from before. Meanwhile every
// session on the machine stopped on "Login expired · Please run /login", and
// the card looked as if nothing needed doing.
//
// Three things on this machine do know the live login was refused, and they are
// recorded here:
//
//   - a Claude Code turn that ended on `authentication_failed` (StopFailure,
//     stop-failure.mjs) in a session running on the live login;
//   - the deck's own usage read (quota-oauth.mjs) answered 401 for the live
//     token;
//   - the live access token has run out and no refresh token is stored beside
//     it, so Claude Code has nothing to renew it with (Linux and Windows; on
//     macOS the login is in the Keychain and the deck does not read it).
//
// The first two are kept here, per account, in memory; the third is read off
// the roster per request. withLoginRefusal puts `loginRefusedAt` on the row,
// and the page says "Login expired" with "Sign in again" (account-issue.ts).
//
// A REFUSAL IS FORGOTTEN THE MOMENT THE LOGIN IS SHOWN TO WORK: a turn that
// STARTED after the refusal and finished (`Stop`), a later usage read that went
// through, the deck's own sign-in of the account, or — for an account that is
// no longer the one in use — a later reading claude-swap took for it without an
// error.
//
// STARTED, NOT ENDED. Every session on the machine shares
// the login, and a machine with a dozen sessions and their background agents
// has a turn finishing every few seconds. One that was already running when the
// login died — its request answered before the refusal — used to wipe the mark
// before the panel's next read drew it, and the card went back to "Rate
// limited". A turn that began after the refusal and still finished is the only
// turn that says anything about the login since.
//
// CLAUDE'S OWN WORDS COUNT TOO. The StopFailure hook names the error with a code
// (`authentication_failed`); the line Claude printed ("Login expired · Please
// run /login") is in the same payload, and in a `Stop` from a Claude Code that
// reports the failure as the turn's last message. Either is a refusal, and a
// turn that ended on one is never counted as the login working.
//
// AND THE STORED LOGIN'S OWN END DATE. claude-swap says when each login stops
// working (`loginExpiresAt`). Once that has passed and nothing since shows the
// login working, the row says so too (`loginLapsedAt`): on macOS, where the
// deck cannot read the Keychain, the hook above is otherwise the only signal.
//
// DISPLAY ONLY. Nothing here switches an account, starts a sign-in or counts
// toward one: `/api/event` takes posts without the deck's token, so the most a
// forged post can do is put one line on one card until the next finished turn
// takes it off.

import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
// Which Claude Code installs are on disk, read without running any — the same
// reading the hook installer's version gate makes (installer.mjs).
import { claudeCodeInstalls, claudeVersionAtLeast } from "./claude-dir.mjs";
import { STOP_FAILURE_SINCE } from "./stop-failure.mjs";

/** Enough for every account one machine holds; the oldest goes first. */
const MAX_ACCOUNTS = 32;
/** Enough for every session one machine runs; the oldest goes first. */
const MAX_SESSIONS = 512;

/** key → { email, orgUuid, at, source } */
const refused = new Map();
/** key → the latest time the login was shown to work, ms: when a turn that
 *  finished on it started, when the deck signed it in, when a usage read of it
 *  went through. */
const worked = new Map();
/** session_id → when its latest turn started (UserPromptSubmit), ms. */
const turnStarts = new Map();

const lower = s => (typeof s === "string" ? s.toLowerCase() : "");
const keyOf = (email, orgUuid) => `${lower(email)}\n${typeof orgUuid === "string" ? orgUuid : ""}`;
const loginOk = login => !!(login && typeof login.email === "string" && login.email);

async function liveLogin() {
  try {
    return await (await import("./claude-login.mjs")).readLiveLogin();
  } catch {
    return null;
  }
}

/** Record that the live login was refused at `at` (ms). `login` is who the
 *  machine is signed in as — readLiveLogin's answer — and nothing is recorded
 *  without one: a refusal that cannot be put on an account is not shown. */
export function noteRefused(login, { at = Date.now(), source = "unknown" } = {}) {
  if (!loginOk(login) || !Number.isFinite(at)) return;
  const key = keyOf(login.email, login.orgUuid);
  const had = refused.get(key);
  if (had && had.at >= at) return;
  refused.delete(key);
  refused.set(key, { email: login.email, orgUuid: typeof login.orgUuid === "string" ? login.orgUuid : "", at, source });
  while (refused.size > MAX_ACCOUNTS) refused.delete(refused.keys().next().value);
}

function noteProof(key, at) {
  const had = worked.get(key);
  if (typeof had === "number" && had >= at) return;
  worked.delete(key);
  worked.set(key, at);
  while (worked.size > MAX_ACCOUNTS) worked.delete(worked.keys().next().value);
}

/** The login worked at `at`: a refusal of it from before then is over. */
export function noteWorked(login, at = Date.now()) {
  if (!loginOk(login) || !Number.isFinite(at)) return;
  const key = keyOf(login.email, login.orgUuid);
  noteProof(key, at);
  const had = refused.get(key);
  if (had && had.at <= at) refused.delete(key);
}

/** The deck signed this account in again: whatever was refused is replaced. */
export function clearRefusal(email, orgUuid, at = Date.now()) {
  const key = keyOf(email, orgUuid ?? "");
  refused.delete(key);
  noteProof(key, at);
}

/** The refusal on record for an account, or null. For tests and the roster. */
export function refusalFor(email, orgUuid) {
  return refused.get(keyOf(email, orgUuid ?? "")) ?? null;
}

/** Forget everything. Tests only. */
export function _resetLoginRefusals() {
  refused.clear();
  worked.clear();
  turnStarts.clear();
  _blocker = { at: 0, value: null };
}

/** A turn of this session started at `at` (UserPromptSubmit). */
function noteTurnStart(sessionId, at) {
  if (typeof sessionId !== "string" || !sessionId || !Number.isFinite(at)) return;
  turnStarts.delete(sessionId);
  turnStarts.set(sessionId, at);
  while (turnStarts.size > MAX_SESSIONS) turnStarts.delete(turnStarts.keys().next().value);
}

/** The lines Claude Code prints when it cannot use the login, as the
 *  terminal shows them (2.1.x): "Login expired · Please run /login", "OAuth
 *  token revoked · …", "Login reached its time limit · …", "Not logged in · …",
 *  "Session expired. Please run /login to sign in again.", "Your sign-in was
 *  not accepted. Run `claude auth login` …", and an agent's "API error: Login
 *  expired (authentication_failed)". Anchored at the start and asked to name the
 *  way back in as well, so a reply that only talks about logins is not one. */
const LOGIN_LINE = /^(?:api error:?\s*)?(?:login expired|oauth token revoked|login reached its time limit|not logged in|session expired|your sign-in was not accepted|401\b)/i;
const LOGIN_ASK = /\/login\b|authentication_failed|auth login/i;
/** Longer than any of those lines with a path or a request id in it; a whole
 *  reply that happens to open with the words is not one of them. */
const LOGIN_LINE_MAX = 400;

/** Whether `text` is one of Claude Code's lines for a login it cannot use. */
export function saysLoginRefused(text) {
  if (typeof text !== "string") return false;
  const line = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\s+/g, " ").trim();
  return line.length > 0 && line.length <= LOGIN_LINE_MAX && LOGIN_LINE.test(line) && LOGIN_ASK.test(line);
}

/** Whether a session's transcript lives under another Claude config than the
 *  live one — a `cswap run` session, which works on its account's own copy of
 *  the login. Its refusal is about that copy, so it is not the live login's.
 *  `profiles` is claude-swap's `<backup root>/sessions`. */
export function inOtherConfig(transcriptPath, profiles) {
  if (typeof transcriptPath !== "string" || !transcriptPath || typeof profiles !== "string" || !profiles) return false;
  const norm = p => {
    const r = resolve(p);
    return process.platform === "win32" ? r.toLowerCase() : r;
  };
  return norm(transcriptPath).startsWith(norm(profiles) + sep);
}

async function profilesRoot() {
  try {
    return join((await import("./claude-accounts.mjs")).backupRoot(), "sessions");
  } catch {
    return null;
  }
}

/**
 * A hook post, as the event pipeline takes it in:
 *
 *   - `UserPromptSubmit` notes when that session's turn started;
 *   - a turn that ended on `authentication_failed`, or on one of Claude's own
 *     lines for a refused login (StopFailure, Stop, SubagentStop), records a
 *     refusal of the live login;
 *   - a `Stop` of a turn whose start was seen is proof the login worked from
 *     that start, which clears a refusal from before it.
 *
 * Every other event returns at once — this is on the path every hook event
 * takes. Never throws, never awaited.
 */
export function noteLoginTurn(raw, at = Date.now(), { readLogin = liveLogin, profiles = profilesRoot } = {}) {
  try {
    const event = raw?.hook_event_name;
    // Claude Code's own posts only: Codex says `Stop` too, about its own login.
    if (raw?.provider != null && raw.provider !== "claude") return;
    if (event === "UserPromptSubmit") {
      noteTurnStart(raw?.session_id, at);
      return;
    }
    let refusedNow;
    if (event === "StopFailure") {
      refusedNow = String(raw?.error ?? "").trim().toLowerCase() === "authentication_failed"
        || saysLoginRefused(raw?.last_assistant_message) || saysLoginRefused(raw?.error_details);
      if (!refusedNow) return;
    } else if (event === "Stop" || event === "SubagentStop") {
      refusedNow = saysLoginRefused(raw?.last_assistant_message);
      // An agent's finish proves nothing about when its work began.
      if (!refusedNow && event === "SubagentStop") return;
    } else {
      return;
    }
    // The proof a finished turn gives starts where the turn did. A turn whose
    // start this deck never saw (it was running when the deck started) proves
    // nothing, rather than proving it at its end.
    const started = refusedNow ? null : turnStarts.get(raw?.session_id);
    if (!refusedNow && !Number.isFinite(started)) return;
    void (async () => {
      if (inOtherConfig(raw.transcript_path, await profiles())) return;
      const login = await readLogin();
      if (refusedNow) noteRefused(login, { at, source: "turn" });
      else noteWorked(login, started);
    })().catch(() => {});
  } catch { /* never the ingest path's problem */ }
}

/** The deck's own usage read of the live token was answered 401. */
export async function noteUsageRefused(at = Date.now(), readLogin = liveLogin) {
  try { noteRefused(await readLogin(), { at, source: "usage" }); } catch { /* best effort */ }
}

/** The deck's own usage read of the live token went through: proof the live
 *  login works, kept even with nothing refused, since a stored login past its
 *  end date (lapsedAt) is cleared by it too. The login is read from a cache
 *  that re-reads only when the file changed. */
export async function noteUsageWorked(at = Date.now(), readLogin = liveLogin) {
  try {
    noteWorked(await readLogin(), at);
  } catch { /* best effort */ }
}

const rowMatches = (row, entry) =>
  lower(row?.email) === lower(entry.email) && (row?.orgUuid ?? "") === entry.orgUuid;

/** How long one look at the installs on disk is believed: the roster is asked
 *  every 15 s while the panel is open, and a Claude Code removed or updated is
 *  seen within this. */
const BLOCKER_TTL_MS = 60_000;
let _blocker = { at: 0, value: null };

const sameDir = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

/** `path` with the home directory written `~`, so the hint does not carry the
 *  user's name to a screen shared over the LAN. */
export function homeShort(path, home = homedir()) {
  if (typeof path !== "string" || !path) return "";
  if (typeof home !== "string" || !home) return path;
  const head = path.slice(0, home.length);
  const rest = path.slice(home.length);
  if (sameDir(head, home) && (rest === "" || rest.startsWith(sep) || rest.startsWith("/"))) return `~${rest}`;
  return path;
}

/**
 * The oldest Claude Code on disk that is older than the first one with the
 * StopFailure hook — `{ version, path }` — or null when there is none.
 *
 * The hook installer leaves that hook out unless EVERY Claude Code it finds is
 * new enough (installer.mjs, VERSIONED_CLAUDE_EVENTS), so one forgotten old copy
 * anywhere on the machine silently takes away the signal that turns a card to
 * "Login expired". This names the copy, so the user can update or remove it.
 * Read off disk with the installer's own reading, never by running anything.
 */
export function loginWatchBlocker(now = Date.now(), { installs = null, home = homedir() } = {}) {
  const live = installs == null;
  if (live && _blocker.at > 0 && now - _blocker.at < BLOCKER_TTL_MS) return _blocker.value;
  let value = null;
  try {
    for (const { bin, version } of (installs ?? claudeCodeInstalls)()) {
      if (typeof version !== "string" || claudeVersionAtLeast(version, STOP_FAILURE_SINCE)) continue;
      if (!value || claudeVersionAtLeast(value.version, version)) value = { version, path: homeShort(bin, home) };
    }
  } catch { value = null; }
  if (live) _blocker = { at: now, value };
  return value;
}

/** When the row's stored login reached its own end (claude-swap's
 *  `loginExpiresAt`) and nothing since shows it working, ms; else null. Shown
 *  to work: claude-swap read the account without an error after that date, or
 *  the deck saw the login work after it (a turn that started later and
 *  finished, a sign-in, a usage read). */
function lapsedAt(a, now) {
  const ends = a.loginExpiresAt;
  if (typeof ends !== "number" || !Number.isFinite(ends) || ends <= 0 || ends > now) return null;
  if (typeof a.fetchedAt === "number" && a.fetchedAt > ends && !a.error) return null;
  const proof = worked.get(keyOf(a.email, a.orgUuid));
  if (typeof proof === "number" && proof > ends) return null;
  return ends;
}

/**
 * The roster as a copy (the cached roster is shared), asked per request after
 * withActiveTokenExpiry, whose fields it reads, with:
 *
 *   - `loginRefusedAt` (ms) on each account whose login was refused and not
 *     shown to work since;
 *   - `loginLapsedAt` (ms) on each account whose stored login reached its end
 *     date and was not shown to work since (lapsedAt);
 *   - `loginWatchOff` (`{ version, path }`) on the account in use, when an old
 *     Claude Code on disk keeps the hook that reports a refusal out.
 *
 * Rows with nothing to say are returned as they were.
 */
export function withLoginRefusal(roster, now = Date.now(), { blocker = loginWatchBlocker } = {}) {
  if (!roster?.ok || !Array.isArray(roster.accounts)) return roster;
  let changed = false;
  let watchOff;
  const accounts = roster.accounts.map(a => {
    if (!a || typeof a !== "object") return a;
    let at = null;
    const entry = [...refused.values()].find(e => rowMatches(a, e));
    if (entry) {
      // Another account now: claude-swap reading it without an error after the
      // refusal says its stored login works, and switching to it would too.
      const readSince = !a.active && typeof a.fetchedAt === "number" && a.fetchedAt > entry.at && !a.error;
      if (readSince) refused.delete(keyOf(entry.email, entry.orgUuid));
      else at = entry.at;
    }
    // The live access token ran out and nothing can renew it.
    if (at == null && a.active && a.refreshable === false
      && typeof a.accessTokenExpiresAt === "number" && a.accessTokenExpiresAt > 0 && a.accessTokenExpiresAt <= now) {
      at = a.accessTokenExpiresAt;
    }
    const lapsed = at == null ? lapsedAt(a, now) : null;
    if (a.active && watchOff === undefined) watchOff = blocker(now) ?? null;
    const off = a.active ? watchOff : null;
    if (at == null && lapsed == null && !off) return a;
    changed = true;
    return {
      ...a,
      ...(at != null ? { loginRefusedAt: at } : {}),
      ...(lapsed != null ? { loginLapsedAt: lapsed } : {}),
      ...(off ? { loginWatchOff: off } : {}),
    };
  });
  return changed ? { ...roster, accounts } : roster;
}
