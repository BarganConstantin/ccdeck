// WHEN THE ACCESS TOKEN OF A CLAUDE LOGIN RUNS OUT, and whether it can be
// renewed, as the accounts panel prints it (#1715).
//
// Only these two facts leave this module: a time and a yes/no. The token
// strings themselves are never returned, logged or sent on, so nothing a
// browser, a paired deck or a log can see holds one. The expiry is of the
// ACCESS token, which Claude Code renews with the refresh token on its own; it
// says nothing about whether the login is alive.
//
// Where it is read: the active login's `.credentials.json`, the file the deck
// already reads for the quota (quota-oauth.mjs). On macOS Claude Code keeps the
// login in the Keychain and the deck does not read that, so there the active
// account's expiry is simply unknown. Another account's comes only from
// claude-swap, when it reports one; the deck never opens claude-swap's
// credential store for it.
import { readFile } from "node:fs/promises";
import { credentialsPath } from "./quota-oauth.mjs";

// Year 3000 in ms: anything beyond is a unit mix-up, not a time.
const MAX_MS = 32_503_680_000_000;

/** An expiry as epoch milliseconds from a number (ms) or a string (ISO text or
 *  digits), or null for anything that is not a plausible time. */
export function normaliseExpiry(v) {
  let ms = NaN;
  if (typeof v === "number") ms = v;
  else if (typeof v === "string" && v.trim()) ms = /^\d+$/.test(v.trim()) ? Number(v.trim()) : Date.parse(v);
  return Number.isFinite(ms) && ms > 0 && ms < MAX_MS ? Math.round(ms) : null;
}

/** `{ accessTokenExpiresAt, refreshable }` from a parsed `claudeAiOauth`:
 *  the access token's expiry in ms (null when unknown) and whether a refresh
 *  token exists. Nothing else of the object is copied. */
export function accessTokenExpiry(oauth) {
  const o = oauth && typeof oauth === "object" ? oauth : {};
  return {
    accessTokenExpiresAt: normaliseExpiry(o.expiresAt),
    refreshable: typeof o.refreshToken === "string" && o.refreshToken.length > 0,
  };
}

/** The active login's expiry, read from the credentials file now, or null when
 *  there is no readable file or block (macOS Keychain installs, API keys). */
export async function readActiveTokenExpiry() {
  try {
    const oauth = JSON.parse(await readFile(credentialsPath(), "utf8"))?.claudeAiOauth;
    return oauth && typeof oauth === "object" ? accessTokenExpiry(oauth) : null;
  } catch {
    return null;
  }
}

/** The roster with the active account's expiry attached, as a copy: the cached
 *  roster is shared and the file is read fresh on every request, so a refresh
 *  that moved `expiresAt` shows on the next poll. Other rows keep whatever
 *  `accessTokenExpiresAt` claude-swap gave them. */
export async function withActiveTokenExpiry(roster, read = readActiveTokenExpiry) {
  if (!roster?.ok || !Array.isArray(roster.accounts) || !roster.accounts.some(a => a?.active)) return roster;
  const live = await read();
  if (!live) return roster;
  return {
    ...roster,
    accounts: roster.accounts.map(a => a?.active
      ? { ...a, accessTokenExpiresAt: live.accessTokenExpiresAt, refreshable: live.refreshable }
      : a),
  };
}
