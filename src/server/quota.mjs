// Claude rate-limit quota, from whichever source costs least.
//
// All three sources below end at the same place: GET /api/oauth/usage, which
// Anthropic budgets at roughly 28-30 calls per rolling hour PER TOKEN, shared
// by every tool on the machine. That budget is the constraint this module is
// built around, because it was being blown by this module: a 60s poll is 60
// calls an hour on its own, and the account the deck was polling started
// answering http-429 to claude-swap, whose collections the accounts panel is
// entirely made of. One panel went stale so the other could be a minute
// fresher.
//
//   1. claude-swap's store — free. It polls the active account on its own
//      schedule and writes what it got; reading that file costs nothing and
//      spends none of the budget. Used whenever it holds a recent enough row.
//   2. The OAuth usage API directly, with the token from
//      .credentials.json inside the Claude config dir — $CLAUDE_CONFIG_DIR when
//      it is set, ~/.claude otherwise. Exact and instant. Mechanism
//      reverse-engineered from steipete/CodexBar.
//   3. `claude --print /usage`, parsed. Used when there is no readable token —
//      notably on macOS, where Claude Code keeps credentials in the Keychain
//      and that file does not exist, so this is the ONLY self-service path
//      there. It is also the most expensive: a whole Claude Code process per
//      poll. On Windows the binary may be a .cmd wrapper, which spawn cannot
//      launch directly — exec.mjs's `run` routes that case through cmd.exe with
//      the argument vector intact, so no shell ever parses a path this module
//      read out of the environment.
//
// 2 and 3 are rate-floored (SELF_POLL_MS) and gated behind the same 429
// cooldown; 1 is not, because it is a local file read.
//
// CLAUDE'S SAVED LIMIT RESETS (#1308) ride on source 2 rather than being a
// fourth source. The usage endpoint returns them in a `cedar_ember` block when
// the request asks with `cedar_ember=1` — which is what Claude Code itself
// sends — so on source 2 they arrive in the very response the windows come
// from: no extra request, and no way for them to belong to a different account
// than the bars beside them. Neither of the other two sources carries them:
// claude-swap does not ask for the block, and `claude --print /usage` does not
// print it. On source 1 they are therefore a separate read with the same
// token, floored at CREDITS_POLL_MS, and published only once the token's owner
// has been checked against the account claude-swap says is active — see
// refreshStoreResetCredits. Source 3 gets none: it runs when there is no token
// to read with, or when the token is in a 429 cooldown.
//
// There is no claude.ai web session here, on purpose. The organization
// endpoint Claude's own Settings → Usage page reads is reported to refuse an
// OAuth token (`403 oauth_token_not_accepted`), so reaching it would take the
// browser's session cookie, and a browser's cookie store is not something this
// deck reads.
//
// WHERE THE PARTS LIVE. This module is the chain: which source to ask, on what
// floor, and what to publish. Each source's answer is mapped to the panel's
// shape in quota-shape.mjs; the token, source 2's request and the cooldown are
// quota-oauth.mjs's; running source 3 is quota-cli.mjs's; and the store path's
// reset inventory is quota-store-resets.mjs's.
import { noteQuotaHistory, forgetQuotaHistoryAccount } from "./quota-history.mjs";
import { noteStatusLineQuota } from "./status-line.mjs";
import { activeAccountUsage, requestCollection } from "./claude-accounts.mjs";
import { claudePlanLabel, quotaFromStore, readingLapsed, WIN_5H_SEC, WIN_7D_SEC } from "./quota-shape.mjs";
import { readLiveLogin } from "./claude-login.mjs";
import {
  ORG_NOT_ALLOWED, SELF_POLL_MS, TOO_MANY_429, blockedReason, clearBlock, clearCooldown, coolingDown, cooldownUntil,
  credentialFingerprint, fetchOAuthUsage, giveUpUntil, hasSubscriptionCredential, noteReadOk, startCooldown,
} from "./quota-oauth.mjs";
import {
  accountOf, clearResetCreditsFloor, forgetResetCredits, heldResetCredits, refreshStoreResetCredits, sameAccount,
} from "./quota-store-resets.mjs";
import { runUsageOnce, quotaClaudeBin } from "./quota-cli.mjs";

/**
 * Whether we may spend a request of the user's budget right now.
 *
 * Exported for tests — this is the rule that stopped the deck from starving
 * claude-swap, and it is worth pinning down.
 */
export function maySelfPoll({ now, force, lastSelfPollAt, rateLimitedUntil, backoffUntil = 0, last429At = 0 }) {
  if (now < rateLimitedUntil) return false;
  // claude-swap's own congestion control for this account, read off its row (ms).
  // While it backs off, or has been answered 429 within the last hour, our
  // request would land on the very window it is waiting to drain.
  if (now < backoffUntil) return false;
  if (last429At > 0 && now - last429At < RECENT_429_MS) return false;
  return now - lastSelfPollAt >= (force ? FORCE_POLL_MS : SELF_POLL_MS);
}

// claude-swap's RECENT_429_WINDOW_S (claude-collector.mjs keeps the same hour):
// a 429 this recent means the account is still recovering.
const RECENT_429_MS = 3_600_000;

/**
 * When a poll the 429 rules refused may be tried again, in epoch ms, or null
 * when no 429 rule is the reason (the ordinary floor is not a retry time worth
 * printing). The latest of the three, because every one must have passed.
 *
 * Exported for tests, with maySelfPoll.
 */
export function retryAtOf({ now, rateLimitedUntil = 0, backoffUntil = 0, last429At = 0 }) {
  const gates = [
    rateLimitedUntil,
    backoffUntil,
    last429At > 0 ? last429At + RECENT_429_MS : 0,
  ].filter(at => at > now);
  return gates.length ? Math.max(...gates) : null;
}

/** What claude-swap's row says about being refused, as maySelfPoll takes it. */
function pollStateOf(store) {
  const s = (store && _pollStateOfReading.get(store)) || {};
  return { backoffUntil: s.backoffUntil ?? 0, last429At: s.last429At ?? 0 };
}

/** Why polling this account was given up, or null: the deck's own count of
 *  429s or 403, or claude-swap's row saying the organization refuses the token. */
function blockedNow(store) {
  if (blockedReason()) return blockedReason();
  return store && _pollStateOfReading.get(store)?.lastError === ORG_NOT_ALLOWED ? ORG_NOT_ALLOWED : null;
}

/** The answer when polling has been given up: the reading held, marked stale
 *  and blocked, or the plain statement that there is none. For the
 *  organization's refusal nothing is asked of Anthropic until the account moves
 *  or the deck restarts (see clearBlock). After twenty 429s the give-up is
 *  `paused` instead, with when it ends as `retryAt`: it is not a verdict. */
function blockedAnswer(held, now) {
  if (blockedReason() === TOO_MANY_429) {
    const retryAt = giveUpUntil();
    return held
      ? { ...held, stale: true, paused: true, retryAt }
      : { ok: false, reason: "paused", paused: true, retryAt, fetchedAt: now };
  }
  return held
    ? { ...held, stale: true, blocked: true }
    : { ok: false, reason: "blocked", blocked: true, fetchedAt: now };
}

/** The answer when a 429 rule refused the poll: the reading held, marked
 *  stale, with when the deck will ask again — or "rate_limited" with the same. */
function retryAnswer(held, now, retryAt) {
  return held
    ? { ...held, stale: true, ...(retryAt ? { retryAt } : {}) }
    : { ...noReading(now), ...(retryAt ? { retryAt } : {}) };
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let _cache    = null;
let _cacheAt  = 0;
let _inflight = null;   // deduplicates concurrent CLI probes
let _lastGood = null;   // last result that had real quota percentages
let _lastGoodFor = null; // whose it is — see readFor()
let _lastSelfPollAt = 0;
// Which account the readings below are about — as a counter, because the
// account's identity is not something this module holds. invalidateQuotaCache
// bumps it; every write in _doFetch is stamped with the value that was current
// when that read STARTED. See publish().
let _generation = 0;

const CACHE_MS = 60_000;

// How long an answer with no fresh numbers in it stays cached: the "no reading
// yet" of the poll-floor branch, and both answers _doFetch gives when the CLI
// printed no windows — the last good reading held over, or the zero or failure
// when there never was one. A whole CACHE_MS would keep the panel on one of
// those for a minute when the next attempt may well succeed, so they are
// stamped CACHE_MS - SHORT_CACHE_MS in the past and expire this long after they
// were written.
const SHORT_CACHE_MS = 5_000;

/** The cache stamp that makes an answer published at `now` expire
 *  SHORT_CACHE_MS later. */
const shortLived = (now) => now - (CACHE_MS - SHORT_CACHE_MS);

// The refresh button may beat SELF_POLL_MS — the floor for polls we pay for,
// kept in quota-oauth.mjs beside the cooldown — but not turn into a poll loop
// when held down. It never beats the 429 cooldown.
const FORCE_POLL_MS = 60_000;

// How old a claude-swap row may be before we stop treating it as the answer.
// Its own default poll interval is 1800s, so a row older than this means its
// collector is backing off or not running — the case self-polling exists for.
const STORE_TRUSTED_MS = 45 * 60_000;

/**
 * How long a caller may be kept waiting before this module answers anyway.
 *
 * Source 3 has no ceiling of its own and never had one. Its cost is the sum of
 * every step below it — three spawns under a 15-second deadline each, with two
 * 1.2-second sleeps between them — and nobody had ever added it up. Measured on
 * a sandboxed deck with a `claude` that never prints (#1011):
 *
 *     $ curl -s -m 120 -w "[%{http_code}] time_total=%{time_total}s" .../api/quota
 *     {"ok":false,"reason":"cli_failed",...}
 *     [200] time_total=47.411343s
 *
 * 3 × 15s + 2 × 1.2s = 47.4, to the tenth. The rest of the deck stayed
 * responsive throughout — /api/health answered in 0.0008s while that request
 * was out — so what this bounds is one pinned request rather than a stalled
 * server: a panel on "Checking…" for three quarters of a minute, and one fewer
 * socket in the browser's per-origin pool for as long as it is out.
 *
 * FIVE SECONDS, and it is a budget rather than a guess at how long the CLI
 * takes. A sandbox with a real `claude` and no credentials answered in 4.2s and
 * 4.5s, which is the slow END of the good case, and the good case is already
 * served from the store or the API in milliseconds. What is left above five
 * seconds is the CLI in trouble, and for that the honest answer is "not yet".
 *
 * Nothing is cancelled when it expires — see answerWithin. The read runs on,
 * publishes to the cache, and the panel's next poll gets the real numbers.
 */
export const QUOTA_DEADLINE_MS = 5_000;

/**
 * @param deadlineMs how long the CALLER is prepared to wait. Zero — the
 *   default, and what every internal caller uses — waits for the read however
 *   long it takes, which is what a test driving the chain end to end wants.
 *   The route passes QUOTA_DEADLINE_MS; see answerWithin for what expiring
 *   means, which is not cancelling.
 */
export async function fetchClaudeQuota({ force = false, deadlineMs = 0 } = {}) {
  const now = Date.now();
  // Not a reading whose window has reset since it was cached, though: inside
  // the minute it is still the newest answer, and it is no longer a true one.
  if (!force && _cache && now - _cacheAt < CACHE_MS && !readingLapsed(_cache, now)) return _cache;

  // If another CLI probe is already in flight, wait for it instead of spawning a
  // second concurrent process (which can return empty output and overwrite the
  // good result with 0%).
  //
  // Under a deadline the joiner is bounded too, and has to be: joining a read
  // that started 46 seconds ago is the same 47-second wait reached by the other
  // door, and it is the door the panel's own 60-second poll walks through.
  if (_inflight) return answerWithin(_inflight, deadlineMs, now);

  // `_inflight === mine` rather than a bare clear: invalidateQuotaCache drops
  // `_inflight` so the next caller starts a read that knows the account moved,
  // and that read installs its own promise here. A read from before the switch
  // finishing afterwards would otherwise clear the NEW one on its way out,
  // letting a third caller spawn a second concurrent probe — which is the very
  // thing this slot exists to prevent.
  const mine = _doFetch(now, force, _generation)
    .finally(() => { if (_inflight === mine) _inflight = null; });
  _inflight = mine;
  return answerWithin(mine, deadlineMs, now);
}

/**
 * The read's answer, or the best thing we can say by the time the caller's
 * patience runs out.
 *
 * THE READ IS NOT CANCELLED, and that is the whole design rather than a
 * shortcut. It keeps running, keeps `_inflight` filled so nothing spawns a
 * second Claude Code beside it, and ends in publish() like any other read — so
 * the numbers it eventually produces are in the cache for whoever asks next.
 * The panel polls every 60 seconds and presses ↻ into the same slot, so "not
 * yet" is a state it leaves on its own within a poll. Cancelling would spend a
 * whole `claude --print /usage` and throw the result away, and the budget this
 * module is built around (28-30 requests an hour, shared with claude-swap) is
 * the one thing it must not do.
 *
 * WHAT "NOT YET" SAYS. The freshest real reading this module holds, marked
 * stale — the same answer, in the same shape, that the poll-floor branch of
 * _doFetch already gives for the same question — and only when there is none,
 * the `waiting` reason the panel has rendered a sentence for all along. Its
 * timestamp is the reading's own and never `now`: an age indicator that
 * vouches for numbers collected hours ago is what quota-held-age.test.ts
 * exists to stop, and a deadline is not a licence to re-stamp them.
 *
 * Exported because a deadline nothing can point at is a deadline nobody can
 * test.
 */
export function answerWithin(read, deadlineMs, now = Date.now()) {
  if (!(deadlineMs > 0)) return read;
  let bell;
  const expired = new Promise(resolve => {
    bell = setTimeout(() => resolve(notYet(now)), deadlineMs);
    // A deadline is not a reason for the process to stay alive: this timer
    // outlives nothing, and an exit waiting on it would be this function
    // holding the deck open for an answer nobody is there to read.
    bell.unref?.();
  });
  return Promise.race([read, expired]).finally(() => clearTimeout(bell));
}

/** What the deck says when it holds no reading at all: that a 429 is being
 *  waited out, or simply that the first reading has not arrived. */
function noReading(now) {
  return { ok: false, reason: coolingDown(now) ? "rate_limited" : "waiting", fetchedAt: now };
}

/** What the deck can honestly say about a reading it has not finished taking. */
function notYet(now) {
  if (_lastGood) return { ..._lastGood, stale: true };
  return noReading(now);
}

/**
 * Write a reading into the caches, unless the account moved while it was being
 * taken.
 *
 * Every one of _doFetch's writes happens after at least one await — a store
 * read, a 15-second HTTPS call, up to three `claude --print /usage` spawns with
 * 1.2s between them — and invalidateQuotaCache clears variables, which does
 * nothing to a function that is already running and still holds the old
 * account's answer in a local. So a switch landing mid-flight was followed,
 * milliseconds later, by the pre-switch reading being written straight back over
 * the cleared cache: the invalidation looked like it worked and was undone
 * before anyone could observe it.
 *
 * The fetch is deliberately NOT cancelled. Whoever asked for it is still owed an
 * answer, and the reading is not wrong — it is simply about an account that is
 * no longer active, which makes it a fine return value and a bad cached one.
 * `_lastGood` gets the same guard, and needs it more: it is the half that
 * survives the result cache's minute and comes back under a "stale" label for as
 * long as the store has nothing to say about the new account.
 */
function publish(gen, result, at, { good = false, who = null } = {}) {
  // Tagged before the generation check: a read that finished after a switch is
  // still a true reading of the account it was taken for, and whoever asked is
  // still handed it.
  if (who?.account) _accountOfQuota.set(result, who.account);
  if (gen !== _generation) return result;
  _cache   = result;
  _cacheAt = at;
  if (good) {
    noteQuotaHistory("claude", who?.account, result);
    // The snapshot ccdeck's own status line reads, while its switch is on
    // (status-line.mjs): a small file in the deck's folder, never awaited.
    void noteStatusLineQuota(result);
    _lastGood = result; _lastGoodFor = who;
  }
  return result;
}

/**
 * Whose numbers a read that starts now will be: claude-swap's active account
 * when its store names one, and the token in Claude Code's credentials file.
 *
 * invalidateQuotaCache covers the switches the deck makes itself. The rest —
 * `cswap switch` in a terminal, claude-swap's own auto-switch, `claude /login`
 * as somebody else — reach nothing here, and the self-poll floor went on
 * serving the previous account's `_lastGood` for up to five minutes, beside an
 * accounts panel that already showed the new account as live. So `_lastGood`
 * carries this, and a read that finds it changed does not serve it.
 */
async function readFor(store) {
  return { account: _accountOfReading.get(store) ?? null, token: await credentialFingerprint() };
}

/**
 * Whether the account in use is no longer the one `then` was read for. The
 * account decides whenever both sides name one: a token is refreshed under
 * the same account every few hours, and that is not a switch. Without one,
 * a different token is the only sign there is.
 */
function switchedSince(then, now) {
  if (!then) return false;
  if (then.account && now.account) return !sameAccount(then.account, now.account);
  return !!(then.token && now.token && then.token !== now.token);
}

/**
 * claude-swap's numbers for the active account, if it has any.
 *
 * Never throws and never blocks on the network: worst case the store is
 * missing, unparseable, or about a different account than the one that is
 * active, and the caller falls through to fetching for itself.
 */
async function storeQuota() {
  try {
    const entry = await activeAccountUsage();
    const quota = quotaFromStore(entry);
    if (!quota) return null;
    const account = accountOf(entry.email, entry.organizationUuid);
    const credits = heldResetCredits(account, Date.now());
    const reading = credits ? { ...quota, resetCredits: credits } : quota;
    if (account) _accountOfReading.set(reading, account);
    if (entry.heldUntil) _heldUntilOfReading.set(reading, entry.heldUntil);
    _pollStateOfReading.set(reading, {
      backoffUntil: entry.backoffUntil ?? 0, last429At: entry.last429At ?? 0, lastError: entry.lastError ?? null,
    });
    return reading;
  } catch {
    return null;
  }
}

// Which account a published reading was taken for, as `{ email,
// organizationUuid }` — beside the reading, like `_accountOfReading` below, so
// the panel is not sent an identity it has no use for. Only readings taken this
// time are tagged: one held over and re-served as `stale` is a copy, and says
// nothing new about anybody.
const _accountOfQuota = new WeakMap();

/** The account a reading fetchClaudeQuota returned was taken for, or null when
 *  the deck could not tell — for account-watch.mjs, whose notifications are
 *  about one account and must never land on another. */
export function quotaAccount(reading) {
  return (reading && typeof reading === "object" && _accountOfQuota.get(reading)) || null;
}

/**
 * A reading with the plan of the account it is about — `plan` as
 * claudePlanToken names it, `planLabel` as the panel prints it beside the
 * section title, where the Codex section has always shown its own.
 *
 * The plan is the signed-in account's, read off Claude Code's own config
 * (claude-login.mjs), and that is whose numbers every source reads. A reading
 * with no numbers has nothing to label, and one tagged as somebody else's —
 * taken before a switch, answered after it — gets no plan rather than the new
 * account's.
 *
 * Applied by the route, to a copy: account-watch.mjs looks the reading itself
 * up in _accountOfQuota, and a copy is not in it.
 *
 * @param login who is signed in; read from Claude Code's config by default,
 *   and a parameter so a test can name its own, as it can `account`.
 */
export async function withClaudePlan(reading, { login, account = quotaAccount(reading) } = {}) {
  if (!reading?.ok) return reading;
  const live = login === undefined ? await readLiveLogin() : login;
  const planLabel = claudePlanLabel(live?.plan);
  if (!planLabel) return reading;
  if (account && !sameAccount(account, accountOf(live.email, live.orgUuid))) return reading;
  return { ...reading, plan: live.plan, planLabel };
}

// Which account a store reading is about, for the inventory read it starts.
// Beside the reading rather than on it: the reading is sent to the browser as
// it is, and an identity is not something the panel needs. Weak, so a reading
// nothing holds any more takes its entry with it.
const _accountOfReading = new WeakMap();
// Until when a store reading's account is held for a paired deck's readings
// (#930), beside the reading for the same reason: the inventory read slows
// down while another deck spends the account's requests.
const _heldUntilOfReading = new WeakMap();
// What claude-swap's row says about 429s for a store reading's account: its
// backoff, the last 429 it saw and its last error. Beside the reading for the
// same reason as the two above.
const _pollStateOfReading = new WeakMap();

// After asking claude-swap to collect, how long to keep looking for the row it
// writes. Its fetch is a single HTTPS call; three tries covers a slow one
// without making the refresh button feel stuck.
const REREAD_TRIES = 3;
const REREAD_GAP_MS = 800;

/**
 * Whichever of two readings was collected later, regardless of source.
 *
 * Quota numbers only ever move forward in time, so "newer" is the only ranking
 * that makes sense between a store row and something we fetched ourselves. A
 * five-hour window can also reset between the two, which makes an older reading
 * not merely stale but wrong — 23% from before the reset, 3% after it.
 */
export function freshest(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  return (b.fetchedAt ?? 0) > (a.fetchedAt ?? 0) ? b : a;
}

/** Ask for a collection, then watch the store for the result. */
async function nudgeAndReread(previous) {
  let asked = false;
  try { asked = await requestCollection(); } catch { /* cswap missing */ }
  if (!asked) return previous;

  for (let i = 0; i < REREAD_TRIES; i++) {
    await sleep(REREAD_GAP_MS);
    const fresh = await storeQuota();
    if (fresh && (!previous || fresh.fetchedAt > previous.fetchedAt)) return fresh;
  }
  return previous;
}

/** The rate floor, cleared. `maySelfPoll` keeps a self-poll to one a minute
 *  even under `force`, which is correct for a user's budget and is a test
 *  asking the same question three times running into a wall. */
export function resetQuotaPollFloor() {
  _lastSelfPollAt = 0;
  clearCooldown();
  clearResetCreditsFloor();
}

// How many times source 3 is run before its silence is taken at its word, and
// how far apart. Like REREAD_TRIES above, a count and a gap rather than a
// deadline; QUOTA_DEADLINE_MS's note adds up what the two cost a caller.
const CLI_ATTEMPTS = 3;
const CLI_RETRY_GAP_MS = 1200;

/**
 * Source 3, attempted until it prints windows: `{ cliOk, cliRan, parsed }`,
 * where the first two say whether ANY attempt was recognised and whether any
 * ran cleanly — the no-numbers branch of _doFetch needs both — and `parsed` is
 * the first set of windows printed, or null.
 */
async function readCliUsage(bin, backoffUntil = null, isCurrent = () => true) {
  // The CLI sometimes omits the "Current session/week" quota lines on a cold
  // invocation (right after the server starts, or after the page is hard-
  // refreshed). The real lines appear on a subsequent call. Retry a couple
  // times before giving up so the first paint already shows real values.
  let cliOk = false;
  let cliRan = false;
  let parsed = null;
  let rateLimited = false;
  for (let attempt = 0; attempt < CLI_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(CLI_RETRY_GAP_MS);
    const r = await runUsageOnce(bin);
    cliOk = r.cliOk || cliOk;
    cliRan = r.ran || cliRan;
    if (r.parsed) { parsed = r.parsed; break; }
    // Refused for asking too often: asking again in 1.2 seconds is the loop the
    // cooldown exists to stop. One refusal is one 429, however many tries.
    if (r.rateLimited) { rateLimited = true; if (await isCurrent()) startCooldown(null, { backoffUntil }); break; }
    // The retry exists for a CLI that RAN and left the quota lines out of a cold
    // invocation. A CLI that is not installed will not be installed 1.2 seconds
    // from now, and asking twice more spends two spawns and 2.4 seconds of the
    // caller's wait to print the same sentence three times. See runUsageOnce.
    if (r.missing) break;
  }
  return { cliOk, cliRan, parsed, rateLimited };
}

async function _doFetch(now, force = false, gen = _generation) {
  // Source 1: claude-swap's store. Free, and already paid for.
  let store = await storeQuota();

  // Refresh asks for newer numbers, and the honest way to get them from this
  // source is to ask the collector that owns it — which applies its own
  // schedule and backoff, so this cannot become a poll loop.
  if (force && (!store || now - store.fetchedAt > FORCE_POLL_MS || readingLapsed(store, now))) {
    store = await nudgeAndReread(store);
  }
  // A reading held over from an earlier read is only ever served for the
  // account it was read for; see readFor. When the account has moved, the read
  // that answers for the new one may go out on the refresh button's floor:
  // the question is new, and it can be asked at most once per reading held.
  const who = await readFor(store);
  const switched = _lastGood != null && switchedSince(_lastGoodFor, who);
  if (switched) { _lastGood = null; _lastGoodFor = null; forgetQuotaHistoryAccount("claude"); clearBlock(); }

  if (store && now - store.fetchedAt <= STORE_TRUSTED_MS) {
    // Keep the store moving even when the accounts panel is closed. Without
    // this the numbers only advance while something else asks — claude-swap's
    // own schedule still decides whether this touches the network, and the
    // throttle inside is shared with the accounts panel, so two open panels
    // ask no more often than one.
    if (!force) requestCollection().catch(() => {});
    // A row collected before its window reset is recent and still wrong: the
    // 45 minutes it is trusted for are long enough to hold a 5-hour reset,
    // and claude-swap's rows get that old exactly when its collector is
    // backing off. It is not the answer, so the read goes on below like one
    // for a row that is too old, and the row stays to be held if nothing
    // newer turns up.
    if (!readingLapsed(store, now)) {
      // The saved limit resets are the one thing the store cannot say. Read
      // behind this answer, never in front of it; see refreshStoreResetCredits.
      refreshStoreResetCredits({
        now, force, account: _accountOfReading.get(store), shared: (_heldUntilOfReading.get(store) ?? 0) > now,
      });
      // A reading of any kind ends the run of 429s.
      noteReadOk();
      return publish(gen, store, now, { good: true, who });
    }
  }

  // Nothing usable in the store. Everything below spends the user's budget, so
  // it happens on a floor, and not at all while a 429 cooldown is running.
  const poll = pollStateOf(store);
  const blocked = blockedNow(store);
  // The organization's refusal holds until the account changes. The 429 give-up
  // lasts an hour (blockedReason says null after it), and a refresh the user
  // pressed may try once inside it, though never through a Retry-After cooldown
  // or under the refresh floor.
  const triesDuringGiveUp = blocked === TOO_MANY_429 && force && !coolingDown(now)
    && now - _lastSelfPollAt >= FORCE_POLL_MS;
  if (blocked && !triesDuringGiveUp) return publish(gen, blockedAnswer(freshest(store, _lastGood), now), now);
  const gate = { now, rateLimitedUntil: cooldownUntil(), ...poll };
  if (!maySelfPoll({ ...gate, force: force || switched, lastSelfPollAt: _lastSelfPollAt })) {
    // A stale row still beats an empty panel, and says how stale it is — but
    // it must be the freshest thing we hold, not just the store. Preferring
    // the store here threw away readings we had already paid for: after a boot
    // that fell through to the CLI, the panel showed 3% (fetched seconds ago)
    // and then reverted to 23% (from a 48-minute-old store row) on the very
    // next poll, because the store had not moved.
    const held = freshest(store, _lastGood);
    if (blocked) return publish(gen, blockedAnswer(held, now), now);
    const retryAt = retryAtOf(gate);
    if (retryAt) return publish(gen, retryAnswer(held, now, retryAt), held ? now : shortLived(now));
    if (held) return publish(gen, { ...held, stale: true }, now);
    const result = noReading(now);
    return publish(gen, result, shortLived(now));
  }
  _lastSelfPollAt = now;

  // Source 2: OAuth usage API — instant, exact, no cold-start gap.
  // The answer lands later; a 429 for an account the deck has left since is not
  // this account's refusal.
  const isCurrent = async () => gen === _generation && !switchedSince(who, await readFor(await storeQuota()));
  const api = await fetchOAuthUsage({ backoffUntil: poll.backoffUntil, isCurrent });
  if (api) {
    return publish(gen, { ok: true, ...api, source: "api", fetchedAt: now }, now, { good: true, who });
  }
  // Source 2 may have just been told to wait, or told no. Source 3 asks the
  // same endpoint with the same token, so it does not go on to ask through that.
  const afterApi = blockedReason() ? blockedAnswer(freshest(store, _lastGood), now) : null;
  if (afterApi) return publish(gen, afterApi, now);
  if (coolingDown(Date.now())) {
    return publish(gen, retryAnswer(freshest(store, _lastGood), now, cooldownUntil()), now);
  }

  // Source 3: parse `claude --print /usage` CLI output.
  const { cliOk, cliRan, parsed, rateLimited } = await readCliUsage(quotaClaudeBin(), poll.backoffUntil, isCurrent);

  // The CLI was answered 429: the same shared cooldown the API path sets, so
  // neither goes on asking through it.
  if (rateLimited) {
    if (blockedReason()) return publish(gen, blockedAnswer(freshest(store, _lastGood), now), now);
    return publish(gen, retryAnswer(freshest(store, _lastGood), now, cooldownUntil()), now);
  }

  // Got real quota lines — cache normally and remember as last-known-good.
  if (parsed) {
    noteReadOk();
    return publish(gen, { ok: true, ...parsed, source: "cli", fetchedAt: now }, now, { good: true, who });
  }

  // No quota lines after retries. If we've ever seen real values, keep showing
  // them rather than regressing to 0% on a transient empty read — with the
  // timestamp of the answer they actually are. Re-stamping them `now` put "just
  // now" over percentages collected hours earlier for one poll in five, then let
  // the label snap back to the true age: an age indicator that oscillates, and
  // vouches for numbers this branch already knows are stale. Short-cache so we
  // retry the CLI again soon. The store's row is a candidate too, as it is on
  // the floor above: a row passed over because its window reset is still the
  // last thing claude-swap read, and stale says what it is.
  const held = freshest(store, _lastGood);
  if (held) {
    return publish(gen, { ...held, stale: true }, shortLived(now));
  }

  // Never had good data. A CLI that RAN and printed no quota lines is two
  // different machines, and they need two different answers:
  //
  //   * a subscription install on a cold invocation — the lines come back on a
  //     later call, and until then "<1%" is the honest reading of a window that
  //     has genuinely just reset;
  //   * an API-key, Bedrock or Vertex install, which has no windows at all.
  //     Publishing two zeroes there drew empty bars for a measurement nobody
  //     took, on a machine where no amount of retrying will ever produce one.
  //
  // A CLI that failed entirely is `ok: false` as it always was, and the reason
  // says which of the two the reader is looking at.
  //
  // `cliRan` IS WHAT MAKES THAT SENTENCE TRUE. It used to rest on `cliOk`
  // alone, which is a regex over stdout+stderr and never looked at the exit
  // status — so a CLI that printed its header and then failed (a network
  // error, a rate limit, a timeout after the banner) took this branch and the
  // panel drew two full-looking bars reading "5-hour window 0%". The deck
  // logged `claude CLI failed` in the same second. Someone reading an empty
  // window then starts a long run against one that is nearly spent.
  //
  // Only this branch is gated. The parse above still keeps its output on a
  // non-zero exit, deliberately, because the quota lines can be printed and
  // the exit still be non-zero — 0% is a claim made in the ABSENCE of numbers,
  // and absence plus failure is not a measurement.
  const subscribed = cliOk && cliRan ? await hasSubscriptionCredential() : false;
  const result = cliOk && cliRan && subscribed
    ? { ok: true, session5hPct: 0, session5hWindowSec: WIN_5H_SEC,
        week7dPct: 0, week7dWindowSec: WIN_7D_SEC, fetchedAt: now }
    : { ok: false, reason: cliOk && cliRan ? "no_subscription" : "cli_failed", fetchedAt: now };
  return publish(gen, result, shortLived(now));
}

/**
 * Forget every reading held for the account that was active when it was taken.
 *
 * `?refresh=1` is the browser asking for a fresher read; this is the server
 * knowing the numbers it holds are the wrong account's. A Claude account switch
 * makes them that — every percentage here belongs to whoever was active when it
 * was collected — and the switch happens server-side, where no tab is in a
 * position to send the flag: it is driven from the accounts panel, and the usage
 * panel neither owns that state nor hears about it.
 *
 * `_lastGood` goes with the result cache, and it is the half that matters.
 * Clearing `_cache` alone only shortens the wrong answer's life to the next
 * poll, because both fallbacks in _doFetch hand `_lastGood` straight back — and
 * freshest() ranks by fetchedAt, so a reading the deck already paid for beats
 * any row the store holds for an account nobody has collected for since. The
 * panel would print the previous account's percentages under a "stale" label
 * instead of admitting it has no answer for this one yet.
 *
 * The self-poll floor deliberately survives: a switch is not a reason to spend
 * the shared request budget, and one that reset it would make switching a way to
 * hammer it. Until the store answers for the new account, "no reading yet" is
 * the honest thing to serve.
 *
 * Clearing the three variables is not enough on its own, because a fetch that is
 * already running is not a variable. `_doFetch` writes `_cache` and `_lastGood`
 * AFTER its awaits, so one that read the store before the switch and resolves
 * after it put the previous account's numbers back into both, undoing this call
 * from the other side of an await — and callers arriving in that window were
 * handed the same in-flight promise rather than a read that knows the account
 * moved. The window is real: a forced fetch goes through nudgeAndReread, which
 * sleeps REREAD_TRIES * REREAD_GAP_MS = 2.4 seconds by construction, comfortably
 * longer than a `cswap switch`.
 *
 * So the generation counter moves too. Every write in `_doFetch` is stamped with
 * the generation that was current when that read started, and publish() drops
 * any write whose stamp is stale — the fetch still resolves, and whoever asked
 * for it still gets its answer, but that answer no longer becomes this module's.
 * `_inflight` is released for the same reason: the next caller must start a read
 * of its own rather than join one that is describing the account the deck just
 * left.
 */
export function invalidateQuotaCache() {
  forgetQuotaHistoryAccount("claude");
  _cache = null;
  _cacheAt = 0;
  _lastGood = null;
  _lastGoodFor = null;
  _generation++;
  _inflight = null;
  // A given-up account is the one the deck just left, or one just added again:
  // the question is new, so it is asked once more. The cooldown stays, as the
  // floor does.
  clearBlock();
  // Forgotten with the rest, because it is about the account the deck just
  // left. It is not what keeps those resets off the next card, though:
  // heldResetCredits compares accounts at every read, which also covers the
  // switches this function never hears about — `cswap` in a terminal, or
  // claude-swap's own auto-switch. The inventory floor survives, for the reason
  // the self-poll floor does, and an account not tried yet is on the short one
  // anyway.
  forgetResetCredits();
}
