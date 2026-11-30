// The plan each Claude account is on, remembered per account.
//
// Claude Code reports a plan only for the login that is signed in now
// (`oauthAccount` in its own .claude.json: claude-login.mjs), and claude-swap's
// store carries none per slot. So the deck cannot ask an inactive account what
// it is on. It reads the live login on every roster read and keeps the plan the
// provider reported under that login's identity, `email@@organizationUuid`
// (the key LAN sync and the origin marks already use), so a row that is not
// live says the plan it was last seen on, and the live row says the one it is
// on now.
//
// Never anything but the provider's word for that very account: nothing is
// derived from quota, from an email, or from the live row for another account.
// A login the config reports with no plan we know drops that account's record
// rather than keeping a tier that may since have changed.
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { deckDataDir } from "./deck-home.mjs";
import { writeFileAtomic } from "./atomic-write.mjs";
import { accountKey } from "./lan-copies.mjs";
import { claudePlanLabel } from "./quota-shape.mjs";

const RECORDS_FILE = "account-plans.json";

let _records = null;

/** Forget everything held in memory. For the suite. */
export function resetAccountPlans() { _records = null; }

async function readRecords(path, read) {
  try {
    const saved = JSON.parse(await read(path, "utf8"));
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

/**
 * Record the live login's plan under its identity, and answer every account's
 * record: key → `{ plan, seenAt }`.
 *
 * `login` is readLiveLogin's answer (`{ email, orgUuid, plan? }`) or null.
 * Never throws: a record that could not be saved is still answered from memory.
 */
export async function observeAccountPlans({
  login,
  env = process.env, home = homedir(), platform = process.platform, now = Date.now(),
  dataDir = deckDataDir(platform, env, home),
  read = readFile, write = writeFileAtomic, makeDir = mkdir,
} = {}) {
  const { join } = platform === "win32" ? win32 : posix;
  const path = join(dataDir, RECORDS_FILE);
  if (_records == null) _records = await readRecords(path, read);
  if (!login?.email) return _records;
  const key = accountKey(login.email, login.orgUuid);
  const known = _records[key];
  const plan = claudePlanLabel(login.plan) ? login.plan : null;
  if (plan ? known?.plan === plan : !known) return _records;
  const next = { ..._records };
  if (plan) next[key] = { plan, seenAt: now }; else delete next[key];
  _records = next;
  try {
    await makeDir(dataDir, { recursive: true, mode: 0o700 });
    await write(path, `${JSON.stringify(_records, null, 2)}\n`);
  } catch { /* kept in memory until the next read */ }
  return _records;
}

/** One account's plan as a roster row carries it: `{ plan, planLabel }`, both
 *  null when the provider never reported one for this account. */
export function planOfRecord(record) {
  const planLabel = claudePlanLabel(record?.plan);
  return planLabel ? { plan: record.plan, planLabel } : { plan: null, planLabel: null };
}
