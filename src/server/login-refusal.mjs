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
// A REFUSAL IS FORGOTTEN THE MOMENT THE LOGIN IS SHOWN TO WORK: a later turn
// that finished (`Stop`), a later usage read that went through, the deck's own
// sign-in of the account, or — for an account that is no longer the one in
// use — a later reading claude-swap took for it without an error.
//
// DISPLAY ONLY. Nothing here switches an account, starts a sign-in or counts
// toward one: `/api/event` takes posts without the deck's token, so the most a
// forged post can do is put one line on one card until the next finished turn
// takes it off.

import { join, resolve, sep } from "node:path";

/** Enough for every account one machine holds; the oldest goes first. */
const MAX_ACCOUNTS = 32;

/** key → { email, orgUuid, at, source } */
const refused = new Map();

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

/** The login worked at `at`: a refusal of it from before then is over. */
export function noteWorked(login, at = Date.now()) {
  if (!loginOk(login)) return;
  const key = keyOf(login.email, login.orgUuid);
  const had = refused.get(key);
  if (had && had.at <= at) refused.delete(key);
}

/** The deck signed this account in again: whatever was refused is replaced. */
export function clearRefusal(email, orgUuid) {
  refused.delete(keyOf(email, orgUuid ?? ""));
}

/** The refusal on record for an account, or null. For tests and the roster. */
export function refusalFor(email, orgUuid) {
  return refused.get(keyOf(email, orgUuid ?? "")) ?? null;
}

/** Forget everything. Tests only. */
export function _resetLoginRefusals() {
  refused.clear();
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
 * A hook post, as the event pipeline takes it in: a Claude Code turn that
 * ended on `authentication_failed` records a refusal of the live login, and a
 * turn that finished clears one. Every other event returns at once — this is
 * on the path every hook event takes. Never throws, never awaited.
 */
export function noteLoginTurn(raw, at = Date.now(), { readLogin = liveLogin, profiles = profilesRoot } = {}) {
  try {
    const event = raw?.hook_event_name;
    // Claude Code's own posts only: Codex says `Stop` too, about its own login.
    if (raw?.provider != null && raw.provider !== "claude") return;
    if (event === "Stop") {
      if (refused.size === 0) return;
    } else if (event === "StopFailure") {
      if (String(raw?.error ?? "").trim().toLowerCase() !== "authentication_failed") return;
    } else {
      return;
    }
    void (async () => {
      if (inOtherConfig(raw.transcript_path, await profiles())) return;
      const login = await readLogin();
      if (event === "Stop") noteWorked(login, at);
      else noteRefused(login, { at, source: "turn" });
    })().catch(() => {});
  } catch { /* never the ingest path's problem */ }
}

/** The deck's own usage read of the live token was answered 401. */
export async function noteUsageRefused(at = Date.now(), readLogin = liveLogin) {
  try { noteRefused(await readLogin(), { at, source: "usage" }); } catch { /* best effort */ }
}

/** The deck's own usage read of the live token went through. */
export async function noteUsageWorked(at = Date.now(), readLogin = liveLogin) {
  try {
    if (refused.size === 0) return;
    noteWorked(await readLogin(), at);
  } catch { /* best effort */ }
}

const rowMatches = (row, entry) =>
  lower(row?.email) === lower(entry.email) && (row?.orgUuid ?? "") === entry.orgUuid;

/**
 * The roster with `loginRefusedAt` (ms) on each account whose login was
 * refused and not shown to work since, as a copy: the cached roster is shared,
 * and this is asked per request after withActiveTokenExpiry, whose fields it
 * reads. Rows with nothing to say are returned as they were.
 */
export function withLoginRefusal(roster, now = Date.now()) {
  if (!roster?.ok || !Array.isArray(roster.accounts)) return roster;
  let changed = false;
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
    if (at == null) return a;
    changed = true;
    return { ...a, loginRefusedAt: at };
  });
  return changed ? { ...roster, accounts } : roster;
}
