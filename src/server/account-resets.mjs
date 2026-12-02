// Claude's saved limit resets, remembered per account (#2818).
//
// The Usage panel counts the resets of the account Claude Code is signed in as,
// and only that one: the count is a read with Claude Code's own token
// (quota-store-resets.mjs), and claude-swap, which reads every account's
// windows, never asks for the `cedar_ember` block. So a user with three
// accounts had to switch to each to learn which one held a reset, and when it
// lapsed — the reverse of what the count is for, which is choosing what to
// spend first.
//
// So the deck keeps the LAST COUNT IT TOOK FOR EACH ACCOUNT, under that
// account's identity (`email@@organizationUuid`, the key account-plans.mjs and
// the origin marks use), and every Accounts row says its own, with when it was
// counted. Expiry is worked out at every read, as it is for the live card: a
// reset that ends while its account is not in use leaves the row when it ends.
//
// ONLY A COUNT WHOSE OWNER WAS CHECKED. What is recorded comes from the store
// path's inventory read, which publishes nothing until the token's owner is
// the account claude-swap says is active (quota-store-resets.mjs). Source 2's
// count arrives with the windows and is never recorded here: its account is
// the store's word, not the token's, and a reset filed under the wrong account
// is the one mistake this record must not make. Recording is handed in at boot
// (account-routes.mjs, wireAccountResets), so a test reading a fixture store
// never writes the user's file.
//
// WHAT IS KEPT is what counting needs and nothing else: per grant a count, a
// pause flag, two instants and a kind (claude-reset-credits.mjs's readGrant).
// No grant id, no label: the parser never keeps them.
//
// A COUNT THAT MAY HAVE GONE STALE SAYS SO. A reset can be redeemed in Claude on
// the web or the desktop app for any account, signed in here or not, and the
// deck learns of it only the next time that account is in use. The row says
// when it was counted; a count older than SHOWN_FOR_MS is not shown at all.
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { deckDataDir } from "./deck-home.mjs";
import { writeFileAtomic } from "./atomic-write.mjs";
import { accountKey } from "./lan-copies.mjs";
import { MAX_GRANT_RECORDS, RESET_KINDS, availableResetCredits } from "./claude-reset-credits.mjs";

const RECORDS_FILE = "account-resets.json";

/** A count older than this is not shown: long enough to cover an account left
 *  unused for a few weeks, short enough that a grant with no end date cannot
 *  sit on a row forever on the strength of one read. */
export const SHOWN_FOR_MS = 30 * 24 * 60 * 60_000;

/** More accounts than this in the file is not a roster anybody has. */
const MAX_RECORDS = 200;

/** How long an unchanged count may go without its time being written. */
const REWRITE_SAME_MS = 6 * 60 * 60_000;

let _records = null;
let _writtenAt = 0;

/** Forget everything held in memory. For the suite. */
export function resetAccountResets() { _records = null; _writtenAt = 0; }

const isInstant = (v) => v === null || (typeof v === "number" && Number.isFinite(v));

/** One saved grant, as readGrant left it, or null when it is not that shape. */
function savedGrant(g) {
  if (!g || typeof g !== "object" || Array.isArray(g)) return null;
  if (!Number.isInteger(g.resetsLeft) || g.resetsLeft < 0) return null;
  if (typeof g.paused !== "boolean" || !isInstant(g.startsAt) || !isInstant(g.endsAt)) return null;
  const kind = RESET_KINDS.includes(g.kind) ? g.kind : "unknown";
  return { resetsLeft: g.resetsLeft, paused: g.paused, startsAt: g.startsAt, endsAt: g.endsAt, kind };
}

/** A grant that can still be counted at some later moment: one left, and not
 *  ended. A paused one may resume, so it stays. */
const mayCount = (g, now) => g.resetsLeft > 0 && (g.endsAt === null || g.endsAt > now);

/** One account's record, or null when it is not one or holds nothing that can
 *  still count. */
function savedRecord(r, now) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  if (typeof r.seenAt !== "number" || !Number.isFinite(r.seenAt) || r.seenAt > now + 60_000) return null;
  if (!Array.isArray(r.grants) || r.grants.length > MAX_GRANT_RECORDS) return null;
  const grants = r.grants.map(savedGrant);
  if (grants.some(g => g === null)) return null;
  const live = grants.filter(g => mayCount(g, now));
  return live.length ? { grants: live, seenAt: r.seenAt } : null;
}

function tidy(records, now) {
  const out = {};
  for (const [key, r] of Object.entries(records ?? {}).slice(0, MAX_RECORDS)) {
    const kept = typeof key === "string" && key.includes("@@") ? savedRecord(r, now) : null;
    if (kept) out[key] = kept;
  }
  return out;
}

function pathOf({ env, home, platform, dataDir }) {
  const { join } = platform === "win32" ? win32 : posix;
  return { dir: dataDir ?? deckDataDir(platform, env, home), join };
}

async function load(dir, join, read, now) {
  try {
    const saved = JSON.parse(await read(join(dir, RECORDS_FILE), "utf8"));
    return saved && typeof saved === "object" && !Array.isArray(saved) ? tidy(saved, now) : {};
  } catch {
    return {};
  }
}

/**
 * Every account's record — key → `{ grants, seenAt }` — read from disk once and
 * held. Never throws: a file that cannot be read is no records.
 */
export async function accountResetsNow({
  env = process.env, home = homedir(), platform = process.platform, now = Date.now(), dataDir,
  read = readFile,
} = {}) {
  if (_records == null) {
    const { dir, join } = pathOf({ env, home, platform, dataDir });
    _records = await load(dir, join, read, now);
  }
  return _records;
}

/**
 * Record what an owner-checked inventory read found for `account`
 * (`{ email, organizationUuid }`): readResetGrants's answer, where an empty
 * list is a real zero and replaces whatever was counted before — the reset
 * that was there has been spent — and null is "the block said nothing we can
 * read", which drops the record rather than keep vouching for it.
 *
 * Never throws, and writes only when the record changed: the store path reads
 * every thirty minutes, and the answer is mostly the same as last time.
 */
export async function recordAccountResets({ account, grants, at }, {
  env = process.env, home = homedir(), platform = process.platform, dataDir,
  read = readFile, write = writeFileAtomic, makeDir = mkdir,
} = {}) {
  if (!account?.email || !account?.organizationUuid) return;
  const now = typeof at === "number" && Number.isFinite(at) ? at : Date.now();
  const { dir, join } = pathOf({ env, home, platform, dataDir });
  if (_records == null) _records = await load(dir, join, read, now);
  const key = accountKey(account.email, account.organizationUuid);
  const kept = Array.isArray(grants) ? savedRecord({ grants, seenAt: now }, now) : null;
  const before = _records[key];
  const next = tidy(_records, now);
  if (kept) next[key] = kept; else delete next[key];
  const changed = JSON.stringify(before?.grants ?? null) !== JSON.stringify(kept?.grants ?? null);
  _records = next;
  // The time it was counted moves on every read, and a file rewritten every
  // half hour to say "still the same" is not worth it. The time on disk may lag
  // the one held in memory, by REWRITE_SAME_MS at most, so a restart never says
  // a count is days older than it is.
  if (!changed && (!kept || now - _writtenAt < REWRITE_SAME_MS)) return;
  try {
    await makeDir(dir, { recursive: true, mode: 0o700 });
    await write(join(dir, RECORDS_FILE), `${JSON.stringify(_records, null, 2)}\n`);
    _writtenAt = now;
  } catch { /* kept in memory until the next read */ }
}

/**
 * One account's resets as a roster row carries them — `{ groups, seenAt }`,
 * groups in availableResetCredits's shape — or null when there is nothing it
 * can spend, nothing was ever counted, or the count is too old to show.
 */
export function resetsOfRecord(record, now = Date.now()) {
  if (!record || typeof record.seenAt !== "number" || now - record.seenAt > SHOWN_FOR_MS) return null;
  const groups = availableResetCredits(record.grants, now);
  return groups && groups.length ? { groups, seenAt: record.seenAt } : null;
}
