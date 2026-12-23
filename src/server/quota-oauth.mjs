// Claude Code's OAuth token, as quota.mjs borrows it: where it is kept, whether
// this machine has one at all, how a request made with it introduces itself,
// and the two limits every such request is under — the floor between two the
// deck pays for, and the 429 cooldown they all share.
//
// Source 2 of the chain lives here too — one GET of the usage endpoint, mapped
// by quota-shape.mjs — because it is nothing more than a request with this
// token. Whether to make it is quota.mjs's decision, taken against the
// self-poll floor; this module knows only how, and when a 429 says to stop.
import { claudeConfigDir } from "./claude-dir.mjs";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, win32 as winPath } from "node:path";
import { mapOAuthUsage } from "./quota-shape.mjs";

export const USAGE_URL   = "https://api.anthropic.com/api/oauth/usage";
const BETA_HEADER = "oauth-2025-04-20";

// Source 2's request, asking for the reset inventory as well as the windows.
const USAGE_WITH_RESETS_URL = `${USAGE_URL}?cedar_ember=1`;

/**
 * How these requests introduce themselves, in the format Claude Code uses for
 * its own.
 *
 * The endpoint decides whether to send the reset inventory by client surface:
 * a User-Agent it does not recognise as Claude Code's CLI gets `eligible:
 * false, ineligible_reason: "surface"` and no grants, and a CLI version it
 * considers too old gets `"cli_version"`. This deck used to send
 * `claude-code/2.1.0`: written to look like Claude Code, in a format the
 * endpoint does not take for it. The windows do not depend on any of this —
 * claude-swap reads the same ones as `claude-swap/1.0`.
 *
 * Pinned rather than read off the installed binary: the version lives in a
 * different place under every install method, and a pin that ages out fails
 * closed — the endpoint stops sending grants, the row disappears, and no number
 * on the panel is wrong. Raising it is the fix when that happens.
 */
const USER_AGENT  = "claude-cli/2.1.283 (external, cli)";

// Floor between two polls WE pay for. Twelve an hour against a budget of
// ~28-30 leaves claude-swap room to collect for every account, which is what
// the accounts panel is made of. Only reached when the store cannot answer.
export const SELF_POLL_MS = 5 * 60_000;

// 429 cooldown gate — after a rate-limit, skip the API until this passes.
let _rateLimitedUntil = 0;
// How many 429s in a row, with no reading in between. A cooldown that keeps
// ending in another 429 is not a busy minute, it is an account the endpoint
// has stopped answering, and polling it forever only feeds the limiter.
let _consecutive429 = 0;
// Why the deck stopped asking altogether, or null. Not time-based on purpose:
// nothing about waiting longer changes the answer that sets it (the
// organization's 403). The 429 give-up is the other kind, see _giveUpUntil.
let _blockedBy = null;
// When the 429 give-up ends, epoch ms, or 0. A rate limit is not a verdict: the
// give-up lasts an hour, then one read is allowed. A 429 on it gives up for
// another hour, because the run count stays at the limit until a good read.
let _giveUpUntil = 0;

/** How long the 429 give-up lasts. */
export const GIVE_UP_MS = 3_600_000;

/** After this many 429s in a row the deck stops polling the account. At the
 *  floor of one poll per five minutes it is a little under two hours of being
 *  refused every time. */
export const GIVE_UP_AFTER_429 = 20;

/** The error Anthropic answers when the organization does not allow the
 *  Claude Code token to use this endpoint at all. Retrying cannot help. */
export const ORG_NOT_ALLOWED = "oauth_not_allowed_for_organization";

/** When the cooldown ends, or 0 when there is none. For the budget rules,
 *  which take it as an argument so they stay pure. */
export function cooldownUntil() { return _rateLimitedUntil; }

/** Whether a 429 is still being waited out at `now`. */
export function coolingDown(now) { return now < _rateLimitedUntil; }

/** A 429 arrived: hold every request this token makes off for as long as its
 *  `retry-after` says, within the limits cooldownFromHeader keeps. One token,
 *  one budget, so both requests that can be refused back off the same way.
 *
 *  `res` is null when the refusal was read off the `claude` CLI's output, which
 *  has no headers to give. `backoffUntil` is the end of the backoff claude-swap
 *  holds for the same account (ms, or null): the cooldown never ends before it,
 *  so the deck's polls and claude-swap's do not take turns hitting the wall. */
export function startCooldown(res, { backoffUntil = null } = {}) {
  const now = Date.now();
  const own = now + cooldownFromHeader(res?.headers?.get?.("retry-after"), 5 * 60_000);
  // Held to the same hour cooldownFromHeader allows: a store row is not
  // entitled to freeze the reader for longer than a header is.
  const seeded = Number.isFinite(backoffUntil) ? Math.min(backoffUntil, now + 3600_000) : 0;
  _rateLimitedUntil = Math.max(own, seeded, _rateLimitedUntil);
  if (++_consecutive429 >= GIVE_UP_AFTER_429) _giveUpUntil = now + GIVE_UP_MS;
}

/** A usage read that came back with numbers: the run of 429s is over. */
export function noteReadOk() { _consecutive429 = 0; _giveUpUntil = 0; }

/** The deck was told, not rate-limited, that this account may not read usage. */
export function blockAccount(reason = ORG_NOT_ALLOWED) { _blockedBy = reason; }

/** Whether polling this account has been given up, and why (or null). */
export function blockedReason() {
  return _blockedBy ?? (Date.now() < _giveUpUntil ? TOO_MANY_429 : null);
}

/** The reason blockedReason gives for the 429 give-up. */
export const TOO_MANY_429 = "too_many_429";

/** When the 429 give-up ends, or 0 when there is none. */
export function giveUpUntil() { return _giveUpUntil; }

/** The give-up, forgotten: the account moved, so the question is a new one.
 *  The cooldown is left alone, as invalidateQuotaCache leaves the floors. */
export function clearBlock() { _blockedBy = null; _consecutive429 = 0; _giveUpUntil = 0; }

/** The cooldown, forgotten — for resetQuotaPollFloor. */
export function clearCooldown() { _rateLimitedUntil = 0; clearBlock(); }

/**
 * Where Claude Code keeps the OAuth credentials this module borrows a token
 * from.
 *
 * It is `.credentials.json` inside the Claude config dir, and that dir moves:
 * CLAUDE_CONFIG_DIR replaces ~/.claude wholesale rather than overlaying it, so
 * on a machine where it is set there is no ~/.claude to read at all. Hardcoding
 * ~/.claude here did not fail loudly — it made readOAuthToken() return null
 * forever, which reads exactly like "this machine keeps its credentials in the
 * Keychain", and the quota chain quietly fell through to source 3 on every poll
 * it was allowed to make. See src/server/claude-dir.mjs, which owns the rule
 * and is the only place it is spelled.
 *
 * Resolved per call rather than frozen into a module-level constant, for the
 * same reason claudeConfigDir() is a function: a constant captured at import
 * time is a value nothing can observe or correct afterwards, and this module is
 * imported lazily by the /api/quota route rather than at a point in startup
 * anyone here controls.
 *
 * Exported for tests — it is the whole of the bug, and it is pure.
 */
export function credentialsPath() {
  return join(claudeConfigDir(), ".credentials.json");
}

export async function readOAuthToken() {
  try {
    const raw  = await readFile(credentialsPath(), "utf8");
    const auth = JSON.parse(raw)?.claudeAiOauth;
    if (!auth?.accessToken) return null;
    // expiresAt is epoch milliseconds. If expired, the CLI fallback handles it.
    if (auth.expiresAt && Date.now() >= auth.expiresAt) return null;
    return auth.accessToken;
  } catch {
    return null;
  }
}

/**
 * Which token the credentials file holds, as a hash, or null when it holds
 * none — expired or not, because this is a question of whose it is rather
 * than whether it still works. The token itself is not kept.
 *
 * For quota.mjs, which stamps a reading with it so a held reading is not
 * served after Claude Code has been signed in as somebody else.
 */
export async function credentialFingerprint() {
  try {
    const token = JSON.parse(await readFile(credentialsPath(), "utf8"))?.claudeAiOauth?.accessToken;
    return typeof token === "string" && token ? createHash("sha256").update(token).digest("hex") : null;
  } catch {
    return null;
  }
}

/**
 * A cooldown from a `retry-after`, kept inside limits the deck can live with.
 *
 * Unclamped, the header decided the poller's fate in both directions: `0` (or a
 * value the server rounds down to it) defeats the cooldown entirely and the
 * next tick asks again immediately, which is the loop a 429 exists to stop; a
 * large one — a day is a legal value — freezes the reader for the life of the
 * process, and nothing here re-reads it. Both are the remote side deciding how
 * this deck behaves, which a header is not entitled to do.
 *
 * The floor is the deck's own minimum backoff and the ceiling is an hour: long
 * enough to be a real retreat, short enough that a quota panel is not dead for
 * the rest of the day because one reply said so.
 */
export function cooldownFromHeader(raw, fallbackMs, minMs = 30_000, maxMs = 3600_000) {
  const seconds = parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(seconds)) return fallbackMs;
  return Math.min(Math.max(seconds * 1000, minMs), maxMs);
}

/**
 * WHETHER THIS MACHINE HAS A SUBSCRIPTION TO REPORT ON AT ALL.
 *
 * Every source here needs a Claude.ai OAuth credential: the claude-swap store
 * holds one, `claudeAiOauth` in the credentials file is one, and
 * `claude --print /usage` prints windows only for a session signed in with one.
 * An API-key, Bedrock or Vertex install has none — and there is no quota to
 * read, because those are billed per token rather than in five-hour windows.
 *
 * That mattered because of what the CLI does on such a machine: it RUNS, prints
 * no quota lines, and the no-numbers branch of quota.mjs's _doFetch used to
 * read that as "genuine <1%" and publish `ok: true` with two zeroes. The panel
 * then drew empty bars, which is a measurement nobody took. Codex already
 * answers this properly, with `api_key_mode` as its own reason and its own
 * sentence.
 *
 * Cheap: configuration first, because a machine set up for Bedrock or Vertex
 * says so there, then the presence of the OAuth block in the credentials file.
 * `readOAuthToken` above answers a different question — it also rejects an
 * EXPIRED token, and an expired subscription is still a subscription.
 *
 * THE CONFIGURATION IS CLAUDE CODE'S, not only this process's environment. The
 * documented place for it is the `env` block of Claude Code's settings — user
 * or managed — an API key can come from an `apiKeyHelper` there, and a deck
 * started by the desktop app or a login item never sees the shell's exports at
 * all. Reading process.env alone brought the two zero bars back on each of
 * those machines. Values are read the way Claude Code reads them: "true",
 * "yes" and "on" switch a provider on as well as "1".
 *
 * @param files Claude Code's settings files to read; claudeSettingsFiles() by
 *   default, and a parameter so a test can name its own.
 */
export async function hasSubscriptionCredential(env = process.env, files = claudeSettingsFiles()) {
  const { cloud, apiKey } = await claudeSignIn(env, files);
  if (cloud) return false;
  try {
    const raw = await readFile(credentialsPath(), "utf8");
    if (JSON.parse(raw)?.claudeAiOauth?.accessToken) return true;
  } catch { /* absent or unreadable, decided below */ }
  // A key — in an environment, or from a helper — and no OAuth block beside
  // it is the API-key install. Without any, this deck simply has not been
  // signed in yet, and "sign in" is the right thing to say — which is the
  // `waiting` branch, not this one.
  return !apiKey;
}

/**
 * What Claude Code's configuration says about how it signs in, from `env` and
 * the `env` blocks of its settings files, read as hasSubscriptionCredential
 * explains: `cloud` when Bedrock or Vertex is switched on, `apiKey` when a key
 * is set or an `apiKeyHelper` supplies one. The OAuth block in the credentials
 * file is each caller's own question — it outranks a key, and only a cloud
 * provider outranks it. Exported for the deck's own report of its plan
 * (depth-facts.mjs), which has to answer the way the quota panel does.
 */
export async function claudeSignIn(env = process.env, files = claudeSettingsFiles()) {
  const settings = await readSettings(files);
  const envs = [env, ...settings.map(s => (s.env && typeof s.env === "object" ? s.env : {}))];
  return {
    cloud: envs.some(e => isOn(e.CLAUDE_CODE_USE_BEDROCK) || isOn(e.CLAUDE_CODE_USE_VERTEX)),
    apiKey: settings.some(s => typeof s.apiKeyHelper === "string" && s.apiKeyHelper.trim())
      || envs.some(e => e.ANTHROPIC_API_KEY || e.ANTHROPIC_AUTH_TOKEN),
  };
}

/** On, as Claude Code reads a switch in its environment. */
const isOn = (v) => /^(1|true|yes|on)$/i.test(String(v ?? "").trim());

/**
 * The settings files in which Claude Code can be told how to sign in: the
 * user's, in its config dir, and the managed one an administrator deploys.
 * Project settings are left out — a deck watches every project at once, and
 * no one project's file speaks for the machine.
 */
export function claudeSettingsFiles(platform = process.platform, env = process.env) {
  const managed = platform === "darwin" ? "/Library/Application Support/ClaudeCode/managed-settings.json"
    : platform === "win32" ? winPath.join(env.ProgramFiles || "C:\\Program Files", "ClaudeCode", "managed-settings.json")
    : "/etc/claude-code/managed-settings.json";
  return [join(claudeConfigDir(env), "settings.json"), managed];
}

/** Each of `files` that parses as an object; a missing or broken one says nothing. */
async function readSettings(files) {
  const read = await Promise.all(files.map(async (f) => {
    try {
      const parsed = JSON.parse(await readFile(f, "utf8"));
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch { return null; }
  }));
  return read.filter(Boolean);
}

/** The headers every request made with the Claude Code token sends. */
export function oauthHeaders(token) {
  return {
    "Authorization":  `Bearer ${token}`,
    "anthropic-beta": BETA_HEADER,
    "Accept":         "application/json",
    "Content-Type":   "application/json",
    "User-Agent":     USER_AGENT,
  };
}

export async function fetchOAuthUsage({ backoffUntil = null, isCurrent = () => true } = {}) {
  if (coolingDown(Date.now()) || _blockedBy) return null;
  const token = await readOAuthToken();
  if (!token) return null;

  try {
    // When the request left: an answer that went through proves the login from
    // here on, not from when it came back (login-refusal.mjs).
    const sentAt = Date.now();
    const res = await fetch(USAGE_WITH_RESETS_URL, {
      headers: oauthHeaders(token),
      signal: AbortSignal.timeout(15_000),
    });

    if (res.status === 429) {
      // An answer for an account the deck has left is not this one's refusal.
      if (await isCurrent()) startCooldown(res, { backoffUntil });
      return null;
    }
    if (res.status === 401) {
      // The live token itself was refused: the account's card says so
      // (login-refusal.mjs). Imported here, not at the top, so this module
      // keeps its two imports and no cycle can form through it.
      if (await isCurrent()) await (await import("./login-refusal.mjs")).noteUsageRefused();
      return null;
    }
    if (!res.ok) {
      // Only the one refusal that retrying cannot fix is read out of the body.
      const body = await res.text().catch(() => "");
      if (body.includes(ORG_NOT_ALLOWED) && await isCurrent()) blockAccount(ORG_NOT_ALLOWED);
      return null;
    }

    const mapped = mapOAuthUsage(await res.json());
    noteReadOk();
    if (await isCurrent()) await (await import("./login-refusal.mjs")).noteUsageWorked(sentAt);
    return mapped;
  } catch {
    return null;
  }
}
