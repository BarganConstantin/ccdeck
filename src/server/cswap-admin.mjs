// Everything the accounts panel does that CHANGES the claude-swap store.
//
// Reading it lives in claude-accounts.mjs. This is the other half: signing a
// new account in, sharing one to another machine, and the small edits —
// rename, reorder, remove.
//
// Two constraints from claude-swap's own source shape all of it.
//
// `cswap add` does not sign anyone in. It captures whatever is already live —
// identity from ~/.claude.json, credentials from the macOS Keychain item
// "Claude Code-credentials". So a browser login has to land in Claude Code's
// own store first, which is exactly what `claude auth login` does, and the
// panel's job is to drive that conversation rather than to invent one.
//
// And `cswap add` takes no lock while assigning the next slot as max+1. Two
// concurrent adds pick the same number and the second write silently drops the
// first account's record. Nothing upstream prevents it, so every mutation that
// touches the store goes through one mutex — the one in store-lock.mjs, which
// lives outside this file precisely so that the writers in claude-accounts.mjs
// and cswap-auto.mjs queue on the same lock rather than on one of their own.
import { existsSync } from "node:fs";
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from "node:zlib";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { looksMissing, pathLookup, run, runDetached, runInteractive } from "./exec.mjs";
import { backupRoot, invalidateClaudeAccountsCache, verdictNow, verdictsNow } from "./claude-accounts.mjs";
import { HERE } from "./lan-sync.mjs";
import { withStoreLock } from "./store-lock.mjs";
import { adminClaudeBin, claudeRunnable, currentIdentity } from "./claude-identity.mjs";
import { claudeCliCandidates } from "./claude-dir.mjs";
import { resolveWithLoginShell } from "./login-shell-path.mjs";
import { activeFrom, readLiveLogin } from "./claude-login.mjs";
import { cswapBin } from "./cswap-install.mjs";
import { PRODUCT } from "./brand.mjs";

// An OAuth code is short-lived at the source; there is no point holding a child
// open longer than a user would plausibly take to fetch one.
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const CSWAP_TIMEOUT_MS = 60_000;

// ── telling the deck what it signed in (#1893) ──────────────────────────────
//
// A completed `+ → Sign in` is the one moment the deck knows where an account
// came from. It is told to whoever registered here — account-routes.mjs, which
// keeps the answer in prefs.json — rather than written from this module: tests
// drive the sign-in against fixture stores, and none of them may reach the
// user's own settings. (Forgetting is the roster's: an account gone from the
// store, however it went, is dropped on the next read.)
let _origins = null;

/** `{ signedIn({email, org, added}) }`, or null. */
export function accountOriginsWith(hooks) {
  _origins = hooks && typeof hooks === "object" ? hooks : null;
}

/** Tell the registered hook, and never let its failure become the flow's: an
 *  account that was signed in is signed in whether or not this was kept. */
async function tellOrigins(event, detail) {
  try { await _origins?.[event]?.(detail); }
  catch (err) { console.error(`${PRODUCT}: could not note where an account came from:`, err?.message ?? err); }
}

// ── whether this process can read what claude-swap holds ────────────────────
//
// ASKED OF CLAUDE-SWAP, NEVER READ OFF ITS WORDS. A Keychain it cannot open is
// logged to its own log file and nowhere else: `cswap export` then says only
// "no backup credentials found for account N", which is also what an account
// with no stored login says, and `cswap import` falls back to its .enc file and
// exits 0. Nothing on stderr tells a locked Keychain apart, so nothing here
// looks. `cswap list --json` does tell it apart — a per-account `usageStatus`
// of `keychain_unavailable` — and that is the one signal these read.
//
// MACOS ONLY. claude-swap reports `keychain_unavailable` on Linux and Windows
// as well, for an .enc file it cannot open, and every sentence these feed talks
// about a Mac's Keychain and a Terminal window.

/** Fresh verdict rows for several identities from one `cswap list --json`, in
 *  the order asked; null for any claude-swap would not answer for. */
async function rowsNow(ids, verdicts) {
  const all = await verdicts({ fresh: true });
  return ids.map(({ email, org }) => {
    const want = String(email ?? "").trim().toLowerCase();
    return all?.find(a => a.email === want && a.org === (org ?? "")) ?? null;
  });
}

/**
 * Why a share came out empty: `keychain_unavailable` when claude-swap says
 * EVERY account that failed is one this Mac's Keychain will not open, and
 * `export_failed` otherwise — the reason has to be true of the whole failure,
 * because the detail printed beside it is.
 */
export async function exportFailure(failed, store, { platform = process.platform, verdicts = verdictsNow } = {}) {
  if (platform !== "darwin" || !failed.length) return "export_failed";
  const got = await rowsNow(
    failed.map(f => ({ email: f.email, org: store?.orgs?.[f.num] ?? "" })),
    verdicts,
  );
  // The panel's own copy of the verdicts was just replaced; its cached account
  // list must not go on drawing the old ones.
  invalidateClaudeAccountsCache();
  return got.every(r => r?.status === "keychain_unavailable") ? "keychain_unavailable" : "export_failed";
}

/** What claude-swap's verdict on a login that just landed means for it here.
 *  Everything else — `ok`, a transient `unavailable`, an api-key account — is a
 *  login that arrived and can be read, which is all this is asked. */
const AFTER_IMPORT = {
  keychain_unavailable: HERE.unreadable,
  no_credentials: HERE.noLogin,
  relogin_required: HERE.expired,
};

/** A Mac's locally unreadable login cannot be offered to a paired deck. */
export function markUnreadable(accounts, platform = process.platform) {
  if (platform !== "darwin" || !Array.isArray(accounts)) return accounts;
  return accounts.map(a => a.collector === "keychain_unavailable" ? { ...a, readable: false } : a);
}

/**
 * The logins a round just imported, checked once from inside this process.
 *
 * `cswap import` exiting 0 is not proof: on a Mac it falls back quietly when
 * the Keychain will not take the write, and a deck started from SSH or a
 * LaunchAgent may then be unable to read what it holds. One HERE code per
 * identity (see lan-sync.mjs), or null for one that is fine — and
 * `HERE.unverified` when claude-swap could not be asked at all, because an
 * unanswered question is not a yes.
 *
 * One `cswap list --json` for the whole round, after it, rather than one per
 * login inside it: each is a usage collection that can take a minute, and the
 * peer hangs up on a connection left idle for thirty seconds.
 *
 * THE SIGNED-IN ACCOUNT IS READ LIVE. For it, claude-swap's verdict is about the
 * live login rather than the copy just written, so an expired or missing live
 * login says nothing about the import and reads as unverified. A Keychain it
 * cannot open still counts: it is the same Keychain, from the same session.
 */
export async function checkImports(ids, { platform = process.platform, verdicts = verdictsNow } = {}) {
  if (platform !== "darwin" || !ids.length) return ids.map(() => null);
  const got = await rowsNow(ids, verdicts);
  return got.map(r => {
    if (r?.status == null) return HERE.unverified;
    if (!Object.hasOwn(AFTER_IMPORT, r.status)) return null;
    return r.active && r.status !== "keychain_unavailable" ? HERE.unverified : AFTER_IMPORT[r.status];
  });
}

/**
 * An import's per-account results, each landed one carrying `check` — its
 * checkImports code — when this Mac found something wrong with it. For the
 * Add Account route, which says "imported" per account and was as blind to an
 * unreadable login as the LAN round was.
 */
export async function checkImportResults(results, opts) {
  const list = Array.isArray(results) ? results : [];
  const came = list.filter(r => landed([r]));
  if (!came.length) return list;
  const codes = await checkImports(came.map(r => ({ email: r.email, org: r.org ?? "" })), opts);
  return list.map(r => {
    const code = codes[came.indexOf(r)];
    return typeof code === "string" ? { ...r, check: code } : r;
  });
}

// How long to wait for the CLI's verdict on a pasted code before saying so.
// Exchanging a code is one HTTPS round trip; a minute is generous.
const CODE_VERDICT_MS = 60_000;
// How long a shared account stays importable. Long enough to walk to the other
// machine, short enough that a copy left in clipboard history goes stale.
export const SHARE_TTL_MS = 10 * 60_000;
// How many accounts one bundle may carry. See shareAccounts.
const MAX_SHARE_ACCOUNTS = 50;

/**
 * The prefix a share is written with, and the one it used to be written with.
 *
 * `ccdeck1:` is base64 of the envelope JSON. `ccdeck2:` is base64 of the same
 * JSON compressed, and the difference is not cosmetic — it was reported from
 * the panel as "the text is very large", and on a real store it is:
 *
 *     1 account    2200 characters  ->  1024
 *     3 accounts   6168 characters  ->  1816
 *
 * Because what a bundle mostly contains is not credentials. An account's two
 * OAuth tokens are 216 characters between them; the envelope around them is
 * two thousand, and every one of its key names — `refreshTokenExpiresAt`,
 * `organizationRateLimitTier`, `claudeCodeTrialDurationDays` — repeats
 * verbatim for every account added. That is exactly what a compressor is for,
 * which is why the saving grows with the number of accounts rather than
 * shrinking.
 *
 * Brotli rather than gzip: 10% smaller here, in node:zlib since v11, no
 * dependency either way.
 *
 * BOTH prefixes are read, so a blob copied before this change still imports.
 * Only `ccdeck2:` is written, which does mean a deck older than this cannot
 * read a new share — it will say the text does not look like a shared account.
 * That cost is paid once and it is smallest now: the feature shipped in
 * 1.48.0 and the format has had no time to spread.
 */
const SHARE_PREFIX = "ccdeck2:";
const SHARE_PREFIX_V1 = "ccdeck1:";

/**
 * The most an imported blob may decompress to.
 *
 * A few hundred bytes of brotli can name gigabytes of output, and this input
 * arrives by paste from wherever the user found it. 50 accounts at ~1.6 KB of
 * envelope each is under 100 KB, so 2 MB is twenty times the largest bundle
 * this deck will ever produce and still nothing to allocate by accident.
 */
const SHARE_MAX_BYTES = 2 << 20;

// ── serialization ────────────────────────────────────────────────────────────

// Re-exported rather than defined here, and rather than left here for this
// module's own callers to import from wherever. It IS the same function — one
// module instance, one chain — and the tests that reach for it through this
// module keep working, but the definition sits in store-lock.mjs so that the
// writers outside this file can queue on it too. See #1039.
export { withStoreLock };

// ── shared helpers ───────────────────────────────────────────────────────────

// cswapBin comes from cswap-install.mjs, which searches the places uv and pipx
// actually install to. This module used to answer the bare name "cswap"
// instead, which is fine on a Mac where ~/.local/bin is usually on PATH and
// wrong on Windows where it is usually not: every mutation here — share,
// import, remove, rename, reorder — failed with cmd.exe's "is not recognized",
// while the read-only half of the panel worked, because it was already using
// the resolver. Reported from Windows on 2026-08-14.

/**
 * Which `claude` the account surface runs, and who it says is signed in.
 *
 * Both moved to claude-identity.mjs and are re-exported here, which is where
 * every caller and every test already reaches for them. The move is not
 * cosmetic: `currentIdentity` was the one thing claude-accounts.mjs imported
 * from this file, and that import was the single edge closing the only static
 * import cycle in src/server. Two concurrent dynamic imports entering that
 * cycle were each handed the other module's half-built namespace — no exports
 * on it at all — which is how the boot's stale-copy repair came to be wired to
 * `undefined` on CI while every test passed. claude-identity.mjs imports only
 * leaves, so it can be reached from either side without closing anything.
 */
export { adminClaudeBin, currentIdentity };

/**
 * The `claude` a sign-in runs: adminClaudeBin's answer, and when that answer is
 * nothing the deck can start, the answer again after the login shell's PATH is
 * adopted (login-shell-path.mjs). That is the deck started by the desktop app
 * or a service, whose PATH never read the shell's startup files, on a machine
 * whose `claude` is put on PATH only there — nvm, mise, volta and the like —
 * where the sign-in said Claude Code was not installed beside that user's own
 * live sessions. A `claude` found the first time starts no shell.
 */
async function claudeBin() {
  return resolveWithLoginShell({ resolve: () => adminClaudeBin(), runnable: (bin) => claudeRunnable(bin) });
}

/**
 * Slot → email for everything currently in the store, plus the active slot
 * twice over: `activeNum` as the store records it, which is what a cswap
 * command moves and what a verdict on one reads back, and `liveNum`, the slot
 * Claude Code is signed in as (claude-login.mjs), which is who the user is on.
 */
export async function readStore() {
  try {
    const seq = JSON.parse(await readFile(join(backupRoot(), "sequence.json"), "utf8"));
    const accounts = seq?.accounts ?? {};
    return {
      slots: Object.keys(accounts),
      emails: Object.fromEntries(Object.entries(accounts).map(([k, v]) => [k, v?.email ?? ""])),
      // The other half of the identity claude-swap keys an account by. One
      // address under two organizations is two accounts on purpose, and a
      // bundle carrying both must not report them as one - see identityKey.
      orgs: Object.fromEntries(Object.entries(accounts).map(([k, v]) => [k, v?.organizationUuid ?? ""])),
      activeNum: seq?.activeAccountNumber ?? null,
      liveNum: activeFrom(seq, await readLiveLogin()).num,
    };
  } catch {
    return { slots: [], emails: {}, orgs: {}, activeNum: null, liveNum: null };
  }
}

/**
 * Which slot appeared between two store reads.
 *
 * `cswap add --json` is rejected by argparse (exit 2), so its human output is
 * the only thing it offers and parsing that would break on any wording change.
 * The store is the fact. `null` means nothing new — which is not a failure: an
 * account already present is refreshed in place, on its existing slot.
 */
export function newSlot(before, after) {
  const had = new Set(before.slots);
  const fresh = after.slots.filter(s => !had.has(s));
  return fresh.length === 1 ? fresh[0] : null;
}

/**
 * The slot the account that just signed in occupies after `cswap add`, or null.
 *
 * ASKED OF THE IDENTITY, NOT OF WHAT IS NEW. `before` is the store as it was
 * when the sign-in started, minutes ago, and a share or a Local network round
 * can land other accounts in between. Reading "the one new slot" then named
 * somebody else's slot for a re-sign-in of an account already here, and found
 * nothing for a new account that arrived beside another.
 *
 * A NEW slot with this address still comes first, because one address under
 * two organizations is two accounts: signing into the second organization of
 * an address the store already holds adds a slot, and slotOf — which falls
 * back to the first slot with the address when the CLI names no organization
 * — would answer with the old one and call the new account a refresh. A slot
 * whose organization the store does not record is not ruled out by one.
 *
 * newSlot is the last answer, for a store that keeps no address for the slot
 * — the case it was written for — since nothing else can point at it then.
 */
export function signedInSlot(before, after, identity) {
  const had = new Set(before.slots);
  const org = identity?.orgId ?? "";
  const fresh = after.slots.filter(s =>
    !had.has(s)
    && sameAddress(after.emails[s], identity?.email)
    && (!org || !after.orgs?.[s] || after.orgs[s] === org));
  if (fresh.length === 1) return fresh[0];
  return slotOf(after, identity) ?? newSlot(before, after);
}

const sameAddress = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

/**
 * The slot a store holds for the identity the CLI reports, or null.
 *
 * Case-folded, because the CLI and the store need not spell an address alike,
 * and by organization too when the CLI names one: one address under two
 * organizations is two accounts, and the first slot with the address is not
 * necessarily the one that was signed into (#1893). Without an organization to
 * go on, the first slot with the address is still the best answer there is.
 */
export function slotOf(store, identity) {
  const mine = store.slots.filter(s => sameAddress(store.emails[s], identity?.email));
  const org = identity?.orgId ?? "";
  return (org ? mine.find(s => (store.orgs?.[s] ?? "") === org) : null) ?? mine[0] ?? null;
}

/** Whether a store held this exact account — address and organization. */
export function holds(store, email, org) {
  return store.slots.some(s => sameAddress(store.emails[s], email) && (store.orgs?.[s] ?? "") === (org ?? ""));
}


// ── login ────────────────────────────────────────────────────────────────────

// `claude auth login` prints the link as an OSC-8 hyperlink: ESC ] 8 ; ; <url>
// BEL, then the visible text — which is the same url again — then an empty
// closer. Verified byte for byte against real output: two `\x1b]8;;`, both
// terminated by BEL, never the ESC-backslash form.
//
// So the url appears TWICE, back to back, and a naive /https:\/\/\S+/ captures
// them joined into one unusable string. Stripping the escape sequences takes
// the link target away with them and leaves the visible copy, once.
const OSC8 = /\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

export function stripTerminalEscapes(text) {
  return String(text ?? "").replace(OSC8, "").replace(ANSI, "");
}

/** The sign-in URL out of `claude auth login`'s output, or null. */
export function extractLoginUrl(text) {
  const clean = stripTerminalEscapes(text);
  const m = clean.match(/https:\/\/[^\s'"]*\/oauth\/authorize\?[^\s'"]+/);
  return m ? m[0] : null;
}

// The prompt the CLI blocks on. Matched rather than assumed: writing a code
// into a child that is not asking for one would send it somewhere unknown.
const CODE_PROMPT = /paste code here/gi;

/**
 * How many times one line of output asks for the code.
 *
 * Per LINE, not per delivery. The prompt ends without a newline, so exec.mjs
 * re-offers the same unterminated line on every chunk as it grows — and both
 * streams share that buffer, so a progress dot, a `\r` spinner frame on stderr,
 * or simply the prompt split across two writes all arrive as the ask again,
 * a few characters longer. Counting an ask whenever the text merely CHANGED, as
 * this used to, turned any of those into a phantom second prompt, and a second
 * prompt is exactly how submitLoginCode hears "that code was rejected": a
 * login the CLI was busy completing came back as `code_rejected`, with the
 * account unregistered and the live credentials left switched.
 *
 * A real re-ask writes the prompt again — on a fresh line, or after a `\r`
 * redraw of this one — so it shows up as another match, not as a longer tail.
 */
export function countCodePrompts(line) {
  return (stripTerminalEscapes(line).match(CODE_PROMPT) ?? []).length;
}

/**
 * The whole login, as one object, because the browser talks to it twice: once
 * to start and get a URL, once to hand back the code.
 *
 * `previousActive` is captured before anything happens. `cswap add` sets
 * activeAccountNumber to whatever it just added, so without this the machine
 * silently changes account underneath every running session.
 */
let _login = null;

// A start that has not published its flow yet.
//
// `_login` is only assigned once the child exists, and everything before that
// awaits — a store read, then `claude auth status`, which shells out and takes
// hundreds of milliseconds. Two requests overlapping inside that window (two
// tabs, or a double-submitted POST) therefore both read `_login` as null, both
// walked past the guards below, and both spawned `claude auth login`. Only the
// later assignment stayed reachable, so the other child — holding an open OAuth
// flow and an open stdin — was beyond cancelLogin and beyond the dialog's
// Escape, and ran on invisibly until its five-minute timeout. Concurrent starts
// share the one spawn instead, the promise guard ccusage.mjs uses to share an
// install.
let _starting = null;

export function loginState() {
  if (!_login) return { state: "idle" };
  const { state, step, url, error, account, expiresAt, restore, wrongAccount } = _login;
  return {
    state, url: url ?? null, error: error ?? null, account: account ?? null, expiresAt: expiresAt ?? null,
    // Who signed in instead of the account this sign-in was started for, and
    // that account — set only on the `failed` that refuseOtherAccount writes,
    // so the dialog can name both in the reader's language. Not `reason`:
    // every refusal spreads this object AFTER its own reason, and a field of
    // that name here would overwrite it.
    wrongAccount: wrongAccount ?? null,
    // Where inside `registering` the flow is — see LOGIN_STEPS. Null before it
    // and on a failure that happened before it, and left on the step that was
    // running when anything after it failed, which is how the dialog knows
    // which of its stages to mark.
    step: step ?? null,
    // The sign-in's OTHER outcome, and the one it used to drop (#951). `true`
    // until a restore has actually been attempted, because every state before
    // that — awaiting_url, awaiting_code, registering — has moved nothing that
    // needs putting back, and a dialog polling this must not flash a warning
    // through the middle of an ordinary sign-in.
    ...restoreFields(restore),
  };
}

/**
 * The points a sign-in passes through after the browser said yes, in order.
 *
 * `registering` covers all three and used to be reported as one state, so the
 * dialog could only say "registering…" for however long they took together —
 * an identity check, a `cswap add` that may first wait its turn on the store
 * lock, and a `cswap switch` back to the account the user was on. Each is set
 * on the flow at the moment it begins, never ahead of it, so a dialog that
 * shows the step is showing what the deck is doing rather than a guess.
 *
 *   confirm  the claude CLI is asked who signed in (and, for a pasted code,
 *            first takes the code)
 *   save     claude-swap records the account
 *   restore  the account the user was working in is put back in front
 */
export const LOGIN_STEPS = Object.freeze(["confirm", "save", "restore"]);

/** The restore verdict, in the two fields a caller reads. Written once here so
 *  the login route, the cancel result and the dialog's type cannot drift. */
function restoreFields(restore) {
  return {
    restored: restore ? restore.restored : true,
    activeAccount: restore && !restore.restored
      ? { num: restore.activeNum, email: restore.activeEmail }
      : null,
  };
}

/**
 * What an address may be made of before it becomes an argv element.
 *
 * NOT AN RFC 5322 PARSER, and it should not be read as one. RFC 5322 permits
 * quoted local parts, spaces inside them, comments in parentheses and bracketed
 * address literals; a regex that accepted all of that would accept precisely the
 * shapes this exists to keep out. The job here is narrower and worth stating
 * plainly: keep a FLAG-SHAPED or WHITESPACE-BEARING string out of a spawn's
 * argument vector. Anything it wrongly refuses is an address nobody has ever
 * typed into this dialog; anything it wrongly accepts is inert as an argument,
 * which is the only property being defended. Whether the address exists is
 * Anthropic's question, asked a moment later by the CLI itself.
 *
 * `--email` was the field the alias allowlist below missed. `email.includes("@")`
 * was the whole of its validation and the value came straight off the request
 * body, so the two residuals exec.mjs documents were both reachable through it
 * on Windows, where `claude` is a `.cmd` shim and the vector goes through
 * `cmd.exe /d /s /c`: an interior newline is a command separator inside that one
 * quoted line, and `%USERPROFILE%` expands inside quotes with no escape
 * available. `"a@b\ncalc.exe"` and `"%USERPROFILE%@x"` both satisfy
 * `includes("@")`, and both are payloads alias-charset.test.ts already pins as
 * refused for the other field.
 *
 * The leading-character rule is the same argv-position rule ALIAS_OK now carries.
 * `-x@y.z` starts with a dash, so a child parser reads it as an option rather
 * than as the value of `--email`, and what happens next depends entirely on
 * which options that CLI happens to define.
 */
const EMAIL_OK =
  /^[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

// The SMTP forward-path limit. The pattern above bounds each PIECE — 64 for the
// local part, 63 per label — and a domain may carry any number of labels, so
// without this the whole is unbounded. A bound belongs here for the reason
// ALIAS_OK has one: on Windows the value ends up inside a single cmd.exe command
// line, which has a hard length limit of its own.
const EMAIL_MAX_LENGTH = 254;

/**
 * The `--email` value `claude auth login` should be given, or a refusal.
 *
 * Three answers rather than two, and the third is the one that matters: `null`
 * means NO ADDRESS WAS OFFERED, which is the only shape the deck's own dialog
 * sends (`AddAccountDialog` posts a bare `{action:"login"}`) and which must stay
 * an ordinary sign-in with no flag appended. A value that is present and
 * unusable is refused outright instead of being quietly dropped: dropping it
 * would run a DIFFERENT sign-in from the one that was asked for and call it a
 * success, and this route is reachable by anything holding the deck token.
 */
function loginEmailArg(email) {
  if (email == null) return { ok: true, email: null };
  if (typeof email !== "string") return { ok: false };
  const clean = email.trim();
  if (!clean) return { ok: true, email: null };
  if (clean.length > EMAIL_MAX_LENGTH || !EMAIL_OK.test(clean)) return { ok: false };
  return { ok: true, email: clean };
}

export async function startLogin({ email } = {}) {
  // Argv position is settled first, before any state moves. A refusal here must
  // not cancel a sign-in that is already running — the caller asked for
  // something the deck will not do, and the flow already in flight is not part
  // of that bargain.
  const wanted = loginEmailArg(email);
  if (!wanted.ok) return { ok: false, reason: "bad_email", ...loginState() };
  // Registering is the half that writes to the store; interrupting it would
  // leave an account half-recorded, so that one is refused. A flow merely
  // waiting for a code is not precious — it is most often the one abandoned by
  // the page reload that just happened — and it yields to the new request
  // rather than blocking it for the rest of its five minutes.
  if (_login?.state === "registering") {
    return { ok: false, reason: "already_running", ...loginState() };
  }
  if (_login?.state === "awaiting_url" || _login?.state === "awaiting_code") {
    await cancelLogin();
  }
  if (!_starting) {
    _starting = spawnLogin(wanted.email).finally(() => { _starting = null; });
  }
  const flow = await _starting;

  // The URL arrives on the child's first write, typically within a second — and
  // the child's death ends the wait just as conclusively, which is why the state
  // is polled beside it. A `claude` that cannot be run at all is gone in
  // milliseconds and the done handler below has already written down why, but
  // waiting only for a url meant this POST sat open for the whole fifteen
  // seconds afterwards: a spinner in front of a user whose answer was ready
  // almost immediately.
  await waitFor(() => flow.url || flow.state === "failed" || flow.state === "done", 15_000);
  // A sign-in that got somewhere without a link this could read is still a
  // sign-in, and since #708 the done handler can carry one all the way to
  // `done` on its own. Saying "no url" over that would throw a completed login
  // away at the last step, which is the whole of the bug being fixed.
  if (!flow.url && (flow.state === "registering" || flow.state === "done")) {
    return { ok: true, ...loginState() };
  }
  if (!flow.url) {
    flow.child.kill();
    // Same identity check as the done handler below, and for a sharper reason:
    // a second startLogin cancels this one's child (the yield path above), so
    // this url can never arrive and this wait always runs its full fifteen
    // seconds. Overwriting _login then would erase a live flow — the dialog
    // would flip to "failed" while the newer child is still waiting for a code
    // that can no longer be delivered, and with its handle gone not even
    // cancelLogin could reach it.
    //
    // A flow the child's own death already explained keeps that explanation:
    // failureText turns an unrunnable CLI into "not on PATH. Set
    // AGENTS_DECK_CLAUDE to its full path.", the only sentence in the whole flow
    // that names a fix, and publishing a guess about the missing link over it
    // destroyed it on the server.
    const died = flow === _login && flow.state === "failed" ? flow.error : null;
    if (flow === _login && !died) {
      _login = { state: "failed", error: "the claude CLI did not print a sign-in link" };
    }
    // Carried as `detail` because that is the only field that outranks the
    // reason in the dialog's say(): REASONS["no_url"] asks "is it installed?",
    // which is exactly the question the sentence above has already answered, and
    // it would win over `error`.
    return { ok: false, reason: "no_url", ...(died ? { detail: died } : {}), ...loginState() };
  }
  return { ok: true, ...loginState() };
}

/**
 * Start the child and publish it, as one indivisible step.
 *
 * Separate from startLogin so `_starting` can dedupe it: everything here runs
 * before `_login` exists, and a caller that reaches it a second time
 * concurrently would spawn a sign-in nothing can cancel.
 */
async function spawnLogin(email) {
  // Resolved first: when it has to adopt the login shell's PATH, the identity
  // read below runs the same `claude` through that PATH too, and the account
  // signed in before the flow is known rather than lost to an ENOENT.
  const bin = await claudeBin();
  const before = await readStore();
  const identity = await currentIdentity();

  const args = ["auth", "login"];
  // Already through loginEmailArg, which is the only caller's boundary: this is
  // either an address that cannot be read as a flag or null, and null is the
  // ordinary case.
  if (email) args.push("--email", email);

  const child = runInteractive(bin, args, { timeout: LOGIN_TIMEOUT_MS });
  // A sign-in outlives the request that started it, so it can also outlive the
  // deck. Nothing else would ever reap it: it is waiting on a stdin that no
  // longer has a writer, and it holds the user's next attempt hostage for five
  // minutes. Killed on the way out, and unregistered as soon as it settles so
  // the handler list cannot grow.
  const onExit = () => { try { child.kill(); } catch { /* already gone */ } };
  process.on("exit", onExit);
  child.done.then(() => process.off("exit", onExit), () => process.off("exit", onExit));

  _login = {
    state: "awaiting_url",
    child,
    // Who the user is on, which a /login made outside cswap can make another
    // account than the store records: the restore puts THAT one back.
    previousActive: before.liveNum,
    previousEmail: identity?.email ?? null,
    // The account this sign-in was started FOR, when it was started for one —
    // "Sign in again" on an account whose login expired. Null for the plain
    // Add, which takes whoever signs in. See refuseOtherAccount.
    wanted: email ?? null,
    before,
    url: null,
    error: null,
    account: null,
    expiresAt: Date.now() + LOGIN_TIMEOUT_MS,
    // How many times the CLI has asked for a code. A second ask after we
    // answered is how a rejected code announces itself — the process does not
    // exit, it just asks again, so waiting for exit would hang for the whole
    // five-minute window on a typo.
    prompts: 0,
  };
  const flow = _login;

  // How many asks the line currently being written has already contributed.
  // The prompt is an unterminated line, re-delivered as it grows, so the same
  // ask arrives over and over — and once more, whole, when something else
  // finally ends the line.
  let countedOnLine = 0;

  child.onLine((line, partial) => {
    if (!flow.url) {
      const url = extractLoginUrl(line);
      if (url) { flow.url = url; flow.state = "awaiting_code"; }
    }
    const asks = countCodePrompts(line);
    if (asks > countedOnLine) {
      flow.prompts += asks - countedOnLine;
      countedOnLine = asks;
    }
    // A newline ended that line; whatever comes next is a new one.
    if (!partial) countedOnLine = 0;
  });
  // The child ending before a code was pasted USED to be read as a failure, and
  // on this CLI that is the ordinary end of a sign-in that worked (#708).
  //
  // `claude auth login` 2.1.246 does two things at once: it prints
  // "Paste code here if prompted > " and blocks on stdin, AND it listens on a
  // loopback port for the OAuth callback. Which half finishes the exchange is
  // not decided by the CLI's version — it is decided by whether the browser
  // that opened can reach this machine's loopback. On the deck's own machine it
  // can, so the CLI takes the code itself, prints "Login successful." and exits
  // 0 while the deck is still sitting in `awaiting_code`; the page that
  // authorised says "You're all set up" and never shows a code to paste. On a
  // deck reached from another machine it cannot, the page shows the code, and
  // the paste path below is the one that runs.
  //
  // So the exit alone is not the verdict. The verdict is the identity, and
  // `claude auth status --json` is the oracle this module already trusts for
  // it — asked here against the identity recorded before the flow started.
  child.done.then(async (r) => {
    if (flow !== _login) return;
    if (flow.state !== "awaiting_url" && flow.state !== "awaiting_code") return;
    // Answered before any await, so that a `claude` which cannot be run at all
    // is still reported within milliseconds: startLogin waits on this state to
    // decide whether to keep holding its POST open, and the sentence naming
    // AGENTS_DECK_CLAUDE is the only one in the flow that names a fix. Nothing
    // was signed in either way, so there is nothing to ask about.
    if (r.timedOut || cannotRun(r)) {
      flow.state = "failed";
      flow.error = loginFailureText(r);
      return;
    }
    // Claimed before asking, for the same reason submitLoginCode claims it: a
    // code posted while the question is out would otherwise register the same
    // login a second time, with a second `cswap add` racing this one.
    flow.state = "registering";
    flow.step = "confirm";
    const identity = await currentIdentity();
    if (flow !== _login) return;
    // A clean exit with somebody logged in is a completed sign-in, including
    // the re-sign-in of an account the deck already holds — an identity that
    // did not CHANGE is not an identity that did not arrive. A dirty exit
    // counts only when the identity moved, which is a login that landed in
    // spite of whatever the CLI complained about on its way out.
    if (identity && (r.ok || identity.email !== flow.previousEmail)) {
      await registerSignedIn(flow, identity);
      return;
    }
    flow.state = "failed";
    flow.error = loginFailureText(r);
  }).catch((err) => {
    // This handler answers nobody's request — its promise is dropped — so a
    // throw anywhere in it would be an unhandled rejection AND a dialog left
    // spinning on `registering` until the poll gave up. It was three lines of
    // synchronous assignment before; it now shells out twice.
    console.error(`${PRODUCT} sign-in: the sign-in could not be finished:`, err?.message ?? err);
    if (flow !== _login) return;
    flow.state = "failed";
    flow.error = "the sign-in could not be finished — see the deck's log";
  });
  return flow;
}

/** A run that never reached the CLI at all — nothing can have been signed in. */
function cannotRun(r) {
  return r?.code === "ENOENT" || looksMissing(`${r?.stderr ?? ""}\n${r?.stdout ?? ""}`, "", r?.code);
}

/**
 * Why a sign-in failed, in words meant for the person who pressed the button.
 *
 * The child's own output is offered only when it is a diagnosis — see
 * failureText, which since #708 refuses a line that announces success or is
 * merely the prompt the CLI was still sitting on. What it printed is not thrown
 * away; it goes to the deck's log, where an operator can read it, rather than
 * onto a dialog as the reason.
 */
function loginFailureText(r) {
  // One line, the way ccusage's `note` says everything it says: an operator
  // watching the terminal is reading it beside the deck's own repainted status
  // rows, and the escapes in it are a login link's OSC-8 wrapper.
  //
  // stderr goes LAST because the line is cut from the front. What should be
  // lost to the bound is the CLI's chatter — the greeting and a sign-in link
  // that is 400 characters by itself — never its complaint.
  const tail = stripTerminalEscapes(`${r?.stdout ?? ""}\n${r?.stderr ?? ""}`).replace(/\s+/g, " ").trim();
  if (tail) console.error(`${PRODUCT} sign-in: claude auth login did not complete:`, tail.slice(-300));
  if (r?.timedOut) return "the sign-in window expired";
  return failureText(r, "claude auth login", "the sign-in did not complete — nothing new was signed in");
}

/**
 * Everything after the sign-in itself: confirm who we are now, record it with
 * claude-swap, and put the previously-active account back in front.
 *
 * Shared by the two ways a sign-in can end (#708) — a code pasted into the
 * prompt, and the CLI finishing the exchange through its own loopback callback
 * — because the steps after it are identical and have to stay identical. An
 * account the deck skipped `cswap add` for is signed in at the CLI level and
 * invisible to the panel, with the account the user was on left switched away
 * from.
 *
 * Returns the same `{ok, ...loginState()}` both callers answer their request
 * with; the done handler simply drops it.
 */
async function registerSignedIn(flow, identity) {
  // Asked before anything is written: `cswap add` records whoever is signed in,
  // so a sign-in started for one account that came back as another would add
  // or refresh THAT one and leave the account the user meant to fix as it was.
  if (flow.wanted && !sameAddress(identity?.email, flow.wanted)) return refuseOtherAccount(flow, identity);
  // Before the lock, not inside it: waiting for another change to the store to
  // finish is part of saving this one, and the dialog says so rather than
  // going on claiming the sign-in is still being confirmed.
  flow.step = "save";
  return withStoreLock(async () => {
    const add = await run(await cswapBin(), ["add"], { timeout: CSWAP_TIMEOUT_MS });
    if (!add.ok) {
      flow.state = "failed";
      flow.error = addFailureText(add);
      // Kept even on the branch that already failed: `cswap add` can fail
      // having written a slot and moved the machine onto it, so this is the
      // branch where the live login is MOST likely to have ended up somewhere
      // the user did not choose.
      flow.restore = await restoreActive(flow.previousActive);
      return { ok: false, reason: "add_failed", ...loginState() };
    }

    const after = await readStore();
    // The slot that holds the identity that just signed in, found by asking for
    // it rather than by looking for what is new: see signedInSlot.
    const num = signedInSlot(flow.before, after, identity);

    // Recorded now that claude-swap holds the account, and before the roster
    // is invalidated below, so no read can land between the two and cache a
    // row that does not know the deck signed it in (#1893). The store, not the
    // CLI, supplies the organization: claude-swap keys the account by both.
    //
    // ADDED MEANS "NOT THERE WHEN THE SIGN-IN STARTED", asked of the identity
    // rather than of newSlot. `flow.before` is minutes old by now, and a share
    // or a Local network round can land a different account in between: two
    // new slots, newSlot answers null, and the account this sign-in did add
    // would never be marked.
    //
    // And the success card's "added" is the same answer, asked once. It used to
    // be `newSlot(before, after) != null`, which a share landing during the
    // sign-in turned into the wrong sentence either way.
    const email = num != null ? (after.emails[num] || identity.email) : identity.email;
    const org = num != null ? (after.orgs?.[num] ?? "") : "";
    const added = num != null && !holds(flow.before, email, org);
    if (num != null) await tellOrigins("signedIn", { email, org, added });
    // A refused login of this account is replaced by the one just signed in.
    (await import("./login-refusal.mjs")).clearRefusal(identity.email, org);

    // Assigned, not discarded. `done` is still the right state — the account
    // WAS added — but it is `done` with a qualification whenever this says the
    // machine did not go back, and the dialog renders that qualification
    // instead of "The account you were using is still active".
    flow.step = "restore";
    flow.restore = await restoreActive(flow.previousActive);
    invalidateClaudeAccountsCache();
    // Collect straight away, so the new row shows numbers instead of "never
    // collected" until the next poll — the same nudge seedFirstAccount uses.
    runDetached(await cswapBin(), ["list"]);

    flow.state = "done";
    flow.account = { num, email: identity.email, added };
    return { ok: true, ...loginState() };
  });
}

/** The sentence a sign-in that came back as another account ends with: the
 *  dialog names both accounts from `wrongAccount`, and this is for anything
 *  that reads only `error`. The same words as admin-failure.ts's REASONS row. */
const WRONG_ACCOUNT_TEXT = "a different account signed in, so nothing was saved";

/**
 * A sign-in for one account that came back as another: nothing is recorded,
 * and the machine goes back to the account it was on, exactly as a cancel
 * puts it back.
 *
 * "Sign in again" on an expired account pre-fills its address, and the page
 * still lets the user pick any account the browser is signed into. Taking that
 * one would add it — or refresh it, if the deck already holds it — while the
 * expired account stays expired, under a success card that names somebody
 * else. So no `cswap add`, and no store write of any kind besides the restore.
 *
 * The restore is not optional here: `claude auth login` has already replaced
 * Claude Code's live login with the account that signed in, and nothing else
 * would move it back.
 */
async function refuseOtherAccount(flow, identity) {
  return withStoreLock(async () => {
    flow.restore = await restoreActive(flow.previousActive);
    invalidateClaudeAccountsCache();
    // Left on `confirm`, the stage that found it: the account was confirmed,
    // and it was the wrong one.
    flow.step = "confirm";
    flow.error = WRONG_ACCOUNT_TEXT;
    flow.wrongAccount = { signedIn: identity?.email ?? "", wanted: flow.wanted };
    // Last, because the dialog stops polling on it: everything it reads about
    // this ending has to be on the flow by then.
    flow.state = "failed";
    return { ok: false, reason: "wrong_account", ...loginState() };
  });
}

/**
 * Hand the code back, then register whatever it signed us in as.
 *
 * Every step after the code is verification, not optimism: the CLI can exit 0
 * having changed nothing, so the identity is re-read and compared before the
 * store is touched at all.
 */
export async function submitLoginCode(code) {
  const flow = _login;
  if (!flow || flow.state !== "awaiting_code") return { ok: false, reason: "not_waiting", ...loginState() };
  if (typeof code !== "string" || !code.trim()) return { ok: false, reason: "empty_code", ...loginState() };
  if (flow.prompts === 0) return { ok: false, reason: "not_prompted", ...loginState() };

  const askedBefore = flow.prompts;
  flow.state = "registering";
  flow.step = "confirm";
  flow.child.write(code.trim() + "\n");

  // Whichever comes first: the CLI finishing, or it asking again. A wrong code
  // produces the second, and the flow stays usable so the user can retype
  // rather than starting the whole sign-in over.
  const r = await Promise.race([
    flow.child.done,
    waitFor(() => flow.prompts > askedBefore, CODE_VERDICT_MS, 200).then(again => (again ? "rejected" : "slow")),
  ]);
  if (r === "rejected") {
    flow.state = "awaiting_code";
    flow.step = null;
    flow.error = "that code was not accepted — copy it again from the browser";
    return { ok: false, reason: "code_rejected", ...loginState() };
  }
  if (r === "slow") {
    flow.state = "awaiting_code";
    flow.step = null;
    flow.error = "the claude CLI has not answered — try the code again";
    return { ok: false, reason: "no_verdict", ...loginState() };
  }
  if (!r.ok) {
    flow.state = "failed";
    // The `|| "the code was not accepted"` this used to end with could never
    // run: failureText always answered with something, if only an exit status.
    // The sentence is where it can be reached now — as the fallback failureText
    // reaches for when the CLI printed nothing worth repeating.
    flow.error = r.timedOut ? "the sign-in window expired" : failureText(r, "claude auth login", "the code was not accepted");
    return { ok: false, reason: "login_failed", ...loginState() };
  }

  const identity = await currentIdentity();
  if (!identity) {
    flow.state = "failed";
    flow.error = "signed in, but the claude CLI still reports nobody logged in";
    return { ok: false, reason: "no_identity", ...loginState() };
  }

  return registerSignedIn(flow, identity);
}

export async function cancelLogin() {
  const flow = _login;
  if (!flow) return { ok: true, ...loginState() };
  // Stopping the child touches no file, so it happens straight away: a cancel
  // that waited its turn first would leave `claude auth login` sitting on the
  // user's next attempt for the rest of its five minutes.
  try { flow.child?.kill(); } catch { /* already gone */ }
  // Switching back does touch the store, so it is queued like every other
  // mutation. Cancel is reachable while submitLoginCode holds the lock — the
  // dialog fires it on Escape, mid-registration — and running `cswap switch`
  // beside an in-flight `cswap add` is precisely the unlocked read-modify-write
  // of sequence.json the mutex exists to prevent: claude-swap takes no file lock
  // around `add`, so whichever write lands second drops the other's record.
  return withStoreLock(async () => {
    // The login may have completed before the cancel arrived, in which case the
    // live credentials already moved and putting them back is the point.
    const restore = await restoreActive(flow.previousActive);
    invalidateClaudeAccountsCache();
    // A newer sign-in can have started while this waited its turn; clearing the
    // slot then would drop a live flow's handle instead of this dead one's.
    if (flow === _login) _login = null;
    // The verdict goes on the RESULT, not through loginState(): the line above
    // has just cleared `_login`, so loginState() is `{state:"idle"}` here and
    // would carry nothing. Escape is a real way to end up with the credentials
    // moved — the sign-in may have completed before the cancel arrived, which
    // is why this calls restoreActive at all — so the answer has to survive.
    // …and LAST, so that on the rare path where a newer sign-in has already
    // taken `_login`, this cancel still answers about the account IT moved
    // rather than about the fresh flow's untouched one.
    return { ok: true, ...loginState(), ...restoreFields(restore) };
  });
}

/** Nothing to put back, or it is already back: the shape every caller reads. */
const RESTORED = Object.freeze({ restored: true, activeNum: null, activeEmail: null, detail: null });

/**
 * Whether slot `num` is back in front: in the store AND as Claude Code's live
 * login.
 *
 * The store alone answered this, and `claude auth login` never touches the
 * store: a sign-in that completed in the browser and was then cancelled, or
 * refused as the wrong account, leaves activeAccountNumber where it was while
 * every Claude Code session runs as whoever just signed in. The store read
 * "already back" and the switch that would have put the login back never ran.
 * `liveNum` is the store's own number when no live login can be read, so this
 * asks nothing more of a machine where the two cannot differ.
 */
const backOn = (store, num) =>
  String(store.activeNum) === String(num) && String(store.liveNum) === String(num);

/**
 * Put the account that was active before the login back in front — and ANSWER
 * whether it went back (#951).
 *
 * This used to return `undefined` on every path, under a `.catch(() => {})`
 * that could not fire. `run` is resolve-only (exec.mjs), so a non-zero exit, a
 * timeout and a binary that is not there all arrive as `{ok:false, …}` rather
 * than as a rejection; the catch was guarding against an exception that does
 * not exist, and the result it was attached to was not assigned to anything.
 * So a `cswap switch` that failed — a dead refresh token for the old slot is
 * the ordinary way, and `authTrouble` exists to name that state — left every
 * caller walking on to `flow.state = "done"` with no way to tell.
 *
 * What that costs is not a missing log line. `cswap add` moves
 * activeAccountNumber AND ~/.claude/.credentials.json onto the account it just
 * created, so a restore that silently fails leaves every Claude Code session on
 * the machine running as the account that was just added — the precise outcome
 * `previousActive` is captured to prevent, reported to the user as an
 * unqualified success.
 *
 * THE VERDICT COMES OFF THE STORE, NOT OFF THE EXIT STATUS. `newSlot` settles
 * the neighbouring question the same way and says why: the store is the fact.
 * A `cswap switch` that moved the account and then exited non-zero is not
 * something to warn about, and exit 0 with nothing moved is — and only a
 * re-read can tell those apart.
 */
async function restoreActive(num) {
  if (num == null) return RESTORED;
  const after = await readStore();
  if (backOn(after, num)) return RESTORED;
  const r = await run(await cswapBin(), ["switch", String(num)], { timeout: 30_000 });
  const now = await readStore();
  if (backOn(now, num)) return RESTORED;
  // Who the machine is on: Claude Code's login when that is what did not come
  // back, and null for one the store does not hold — "could not be put back,
  // check which account" is then the true sentence, not a slot that is wrong.
  const on = String(now.liveNum) !== String(num) ? now.liveNum : now.activeNum;
  const active = on == null ? null : String(on);
  return {
    restored: false,
    activeNum: active,
    activeEmail: active == null ? null : (now.emails[active] ?? ""),
    detail: failureText(r, "cswap switch", "the account could not be switched back"),
  };
}

// ── share / import ───────────────────────────────────────────────────────────

/**
 * One account, packaged for another deck.
 *
 * claude-swap's envelope carries the account's OAuth token in the clear — its
 * own module header says so ("No encryption is built in"). The wrapper adds an
 * expiry so a copy left behind in clipboard history stops working, and nothing
 * more: it is not encryption and is not presented as any.
 *
 * Say the limit of that out loud, because the UI used to imply the opposite.
 * `exp` is a plain number inside plain base64'd JSON with NO key, MAC or
 * signature over it, so anyone holding the text can decode it, write a later
 * `exp`, re-encode, and import it. unwrapShare's check is therefore a check
 * against staleness, not against an adversary — and it cannot be made into one
 * here. A MAC needs a secret both decks hold, and two decks that already shared
 * a secret would not need this function; and even a perfect signature would
 * only stop THIS import path, since the payload it wraps is the credential
 * itself and `cswap import` accepts it unwrapped. The honest fix for a share
 * that got away is to sign the account out and back in. See share-expiry-
 * forgeable.test.ts, which pins the forgery rather than leaving it implied.
 *
 * The default export shape is used deliberately, never --full, which would
 * embed the entire ~/.claude.json including every project and MCP server.
 */
export function wrapShare(payload, now = Date.now(), ttlMs = SHARE_TTL_MS) {
  const body = JSON.stringify({ v: 1, exp: now + ttlMs, payload });
  const packed = brotliCompressSync(Buffer.from(body, "utf8"), {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
  });
  return SHARE_PREFIX + packed.toString("base64");
}

/**
 * The inverse, for either prefix. Returns `{ok:true, payload}` or
 * `{ok:false, reason}`.
 *
 * `v` inside the envelope is unchanged at 1 and deliberately so: it versions
 * the SHAPE of the envelope, and that shape did not change. The prefix versions
 * the encoding. Folding the two would have made an old blob unreadable for no
 * reason, since its contents are exactly what this still expects.
 */
export function unwrapShare(blob, now = Date.now()) {
  const text = String(blob ?? "").trim();
  const v2 = text.startsWith(SHARE_PREFIX);
  if (!v2 && !text.startsWith(SHARE_PREFIX_V1)) return { ok: false, reason: "not_a_share" };
  let env;
  try {
    // Sliced by the prefix that actually matched. The two are the same length
    // today and writing it this way is what keeps that from being load-bearing.
    const bytes = Buffer.from(text.slice((v2 ? SHARE_PREFIX : SHARE_PREFIX_V1).length), "base64");
    // maxOutputLength is the whole reason a bounded decompress is safe to point
    // at pasted text; without it a short blob can name an allocation that ends
    // the process.
    const body = v2
      ? brotliDecompressSync(bytes, { maxOutputLength: SHARE_MAX_BYTES })
      : bytes;
    env = JSON.parse(body.toString("utf8"));
  } catch {
    return { ok: false, reason: "corrupt" };
  }
  if (env?.v !== 1) return { ok: false, reason: "wrong_version" };
  // Checked before the payload is looked at, let alone handed to cswap.
  if (typeof env.exp !== "number" || env.exp < now) return { ok: false, reason: "expired" };
  if (typeof env.payload !== "string" || !env.payload) return { ok: false, reason: "corrupt" };
  return { ok: true, payload: env.payload };
}

/**
 * claude-swap's own identity for an account, as one comparable string.
 *
 * `(email, organizationUuid)`, which is the composite `transfer.py` keys its
 * duplicate check and its already-here check on. Matching on the address alone
 * would fold one address's two organizations into a single row, and the whole
 * reason cswap carries the org is that they are two accounts.
 *
 * The address is lower-cased because both sides of every comparison here come
 * from the same store or the same bundle, so folding case can only join what a
 * human would call the same account, never split one.
 */
export function identityKey(email, org) {
  return `${String(email ?? "").trim().toLowerCase()} ${String(org ?? "")}`;
}

/**
 * N single-account envelopes, folded into the one bundle cswap will take back.
 *
 * `cswap export --account` names ONE account, so a chosen subset cannot come
 * out of a single call and the deck has to do the folding. It is deliberately
 * not a new format: the head envelope is spread whole and only `accounts` and
 * `activeAccountNumber` are replaced, so `version`, `exportedFrom`,
 * `swapVersion` and any field a later claude-swap adds arrive on the far side
 * exactly as that claude-swap wrote them. Nothing here hard-codes its
 * FORMAT_VERSION, because a constant copied out of another project's source is
 * a constant that drifts.
 *
 * `activeAccountNumber` is re-guarded rather than carried: cswap only records
 * it when that slot is in the payload, and a subset can drop the slot the head
 * envelope pointed at. An import that referenced a missing account would be
 * seeding an active slot that never arrived.
 *
 * A duplicate identity is DROPPED rather than passed on. `import_accounts`
 * refuses a whole envelope over one repeated `(email, org)` pair, so carrying
 * it would trade five shared accounts for a bundle that imports none.
 */
export function mergeExports(texts) {
  const envelopes = [];
  for (const text of texts) {
    let env;
    try { env = JSON.parse(text); } catch { return { ok: false, reason: "unreadable_export" }; }
    if (!env || typeof env !== "object" || !Array.isArray(env.accounts)) {
      return { ok: false, reason: "unreadable_export" };
    }
    envelopes.push(env);
  }
  if (!envelopes.length) return { ok: false, reason: "nothing_to_share" };

  const head = envelopes[0];
  // Every part came out of one binary in one pass, so a disagreement here is
  // not a version to reconcile - it is a sign the parts are not what we think.
  if (envelopes.some(e => e.version !== head.version)) return { ok: false, reason: "mixed_versions" };

  const accounts = [];
  const dropped = [];
  const seen = new Set();
  for (const env of envelopes) {
    for (const a of env.accounts) {
      const key = identityKey(a?.email, a?.organizationUuid);
      if (seen.has(key)) { dropped.push({ num: String(a?.number ?? ""), email: a?.email ?? "" }); continue; }
      seen.add(key);
      accounts.push(a);
    }
  }
  if (!accounts.length) return { ok: false, reason: "nothing_to_share" };

  const nums = new Set(accounts.map(a => String(a?.number ?? "")));
  const active = envelopes
    .map(e => e.activeAccountNumber)
    .find(n => n != null && nums.has(String(n)));
  return {
    ok: true,
    dropped,
    envelope: { ...head, activeAccountNumber: active ?? null, accounts },
  };
}

/**
 * One account, or several, packaged for another deck.
 *
 * claude-swap's envelope carries each account's OAuth token in the clear - its
 * own module header says so ("No encryption is built in"). The wrapper adds an
 * expiry so a copy left behind in clipboard history stops working, and nothing
 * more: it is not encryption and is not presented as any. A bundle makes that
 * larger, not different - five accounts is five tokens on the clipboard -
 * which is why the dialog states the count before the copy rather than after.
 *
 * Say the limit of the expiry out loud, because the UI used to imply the
 * opposite. `exp` is a plain number inside plain base64'd JSON with NO key, MAC
 * or signature over it, so anyone holding the text can decode it, write a later
 * `exp`, re-encode, and import it. unwrapShare's check is therefore a check
 * against staleness, not against an adversary - and it cannot be made into one
 * here. A MAC needs a secret both decks hold, and two decks that already shared
 * a secret would not need this function; and even a perfect signature would
 * only stop THIS import path, since the payload it wraps is the credential
 * itself and `cswap import` accepts it unwrapped. The honest fix for a share
 * that got away is to sign the account out and back in. See share-expiry-
 * forgeable.test.ts, which pins the forgery rather than leaving it implied.
 *
 * Only the accounts asked for are exported. Reading the whole store and then
 * dropping the unwanted rows would be one spawn instead of several, and it
 * would pull a refresh token this deck was never asked to move into this
 * process; it would also lose the failure, because a whole-store export skips a
 * slot with no backup credentials in silence while `--account` on that slot is
 * a hard error naming it. A count that is quietly short is the one outcome a
 * share must never have.
 *
 * The default export shape is used deliberately, never --full, which would
 * embed the entire ~/.claude.json including every project and MCP server.
 *
 * `explain: false` skips asking claude-swap why an empty export failed. The
 * LAN answers a peer that gives up after ten seconds, and that question is a
 * usage collection that can take a minute; it refreshes the verdict in the
 * background instead, so the next round's refusal can name the Keychain.
 */
export async function shareAccounts(nums, { explain = true } = {}) {
  const asked = Array.isArray(nums) ? nums : [nums];
  // One spawn per account, so the length of this list is a length of time the
  // request holds. A store never has fifty accounts; a caller that sends nine
  // hundred numbers is not a person picking from a panel, and the ceiling
  // costs nothing to the one who is.
  if (asked.length > MAX_SHARE_ACCOUNTS) return { ok: false, reason: "too_many" };
  const wanted = [];
  for (const raw of asked) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 999) return { ok: false, reason: "bad_account" };
    if (!wanted.includes(n)) wanted.push(n);
  }
  if (!wanted.length) return { ok: false, reason: "bad_account" };

  // Names for the accounts that fail, read from the store before anything is
  // spawned - because the failure sentence must never be built from the
  // export's own output.
  const store = await readStore();
  const texts = [];
  const failed = [];
  for (const n of wanted) {
    const r = await run(await cswapBin(), ["export", "-", "--account", String(n)], { timeout: CSWAP_TIMEOUT_MS });
    if (!r.ok || !r.stdout.trim()) {
      // The failure sentence is built from stderr ALONE for this one command,
      // because its stdout is the credential. `failureText` concatenates
      // `${stderr}\n${stdout}` and `firstUseful` takes the LAST non-empty line -
      // right for every other cswap command, and here it means any stdout at all
      // outranks the real error. claude-swap writes its diagnostics to stderr
      // specifically so stdout stays pure JSON in pipe mode, and it writes the
      // envelope as its last act; a non-zero exit after a partial write would
      // therefore put the tail of `json.dumps(envelope, indent=2)` in front of the
      // user, and one of those lines is the refresh token on its own.
      //
      // Nothing is lost by dropping it: the ENOENT branch keys off `r.code`, which
      // `run` sets, and cmd.exe's "is not recognized" is stderr's.
      failed.push({
        num: String(n),
        email: store.emails?.[String(n)] || "",
        detail: failureText({ ...r, stdout: "" }, "cswap export"),
      });
      continue;
    }
    texts.push(r.stdout);
  }

  // Nothing came out at all. There is no partial bundle to hand over, so this
  // is the plain failure the single-account share has always reported.
  if (!texts.length) {
    if (!explain) {
      if (process.platform === "darwin") void verdictsNow().then(() => invalidateClaudeAccountsCache(), () => {});
      return { ok: false, reason: "export_failed", detail: failed[0]?.detail ?? "", failed };
    }
    const reason = await exportFailure(failed, store);
    // failed[0]'s own line would read "no backup credentials found", which
    // sends somebody to sign in again over a login that is perfectly fine.
    const detail = reason === "keychain_unavailable"
      ? `claude-swap could not open this Mac's Keychain — start ${PRODUCT} from a Terminal window on the Mac itself, not over SSH or as a background service`
      : failed[0]?.detail ?? "";
    return { ok: false, reason, detail, failed };
  }

  const merged = mergeExports(texts);
  if (!merged.ok) return { ok: false, reason: merged.reason, failed };
  for (const d of merged.dropped) {
    failed.push({ ...d, detail: "another slot already holds this address in this organization" });
  }

  const shared = merged.envelope.accounts.map(a => ({ num: String(a?.number ?? ""), email: a?.email ?? "" }));
  return {
    ok: true,
    blob: wrapShare(JSON.stringify(merged.envelope)),
    expiresAt: Date.now() + SHARE_TTL_MS,
    // What the bundle CARRIES, never what was asked for. The copy row counts
    // this list, so a bundle that came up short says so.
    shared,
    failed,
  };
}


/**
 * Did anything actually arrive in the store?
 *
 * THREE STATES MEAN YES AND THEY ARE NOT INTERCHANGEABLE. `imported` is a slot
 * that did not exist; `healed` and `updated` are one that did and was rewritten,
 * which is what a forced import produces and what `added` — counting `imported`
 * alone — reports as nothing having happened. A caller that asked for a replace
 * and read `added` would conclude its own success had failed.
 *
 * `present` is the decline: claude-swap kept what it had. `failed` is the
 * refusal. Neither is an arrival.
 */
export function landed(results) {
  return (Array.isArray(results) ? results : [])
    .some(r => r?.state === "imported" || r?.state === "healed" || r?.state === "updated");
}

/**
 * The identities a bundle carries, or `[]` when it cannot be read.
 *
 * The payload is the credential, so this takes the two fields it needs and
 * nothing else: no caller ever receives the parsed envelope, and a bundle that
 * will not parse degrades to an unnamed import rather than to an error, since
 * cswap is the one entitled to refuse it.
 */
export function bundleAccounts(payload) {
  let env;
  try { env = JSON.parse(payload); } catch { return []; }
  if (!env || typeof env !== "object" || !Array.isArray(env.accounts)) return [];
  const out = [];
  for (const a of env.accounts) {
    if (!a || typeof a !== "object") continue;
    const email = typeof a.email === "string" ? a.email.trim() : "";
    if (!email) continue;
    out.push({ email, org: typeof a.organizationUuid === "string" ? a.organizationUuid : "" });
  }
  // All of them or none. `wanted` is what the result list counts against, so a
  // bundle read as three when it holds four reports "1 of 3 imported" about a
  // paste of four - the missing one arrives and is never named, and a non-empty
  // list keeps the store-diff fallback from running to catch it. claude-swap
  // itself refuses an envelope whose entry has no address, so this is a guard
  // against a shape neither project has today rather than a live case.
  return out.length === env.accounts.length ? out : [];
}

/**
 * The same bundle, cut down to one account.
 *
 * What "update anyway" sends. `--force` overwrites every account it matches, so
 * a forced import of the whole bundle would rewrite credentials the user never
 * pointed at; narrowing first is what keeps an overwrite a named act. Written
 * as a filter over the original envelope rather than a fresh one, for the same
 * reason mergeExports spreads its head: those fields belong to claude-swap.
 */
export function narrowBundle(payload, key) {
  let env;
  try { env = JSON.parse(payload); } catch { return { ok: false, reason: "corrupt" }; }
  if (!env || typeof env !== "object" || !Array.isArray(env.accounts)) return { ok: false, reason: "corrupt" };
  const accounts = env.accounts.filter(a => identityKey(a?.email, a?.organizationUuid) === key);
  if (!accounts.length) return { ok: false, reason: "not_in_bundle" };
  const nums = new Set(accounts.map(a => String(a?.number ?? "")));
  const active = env.activeAccountNumber != null && nums.has(String(env.activeAccountNumber))
    ? env.activeAccountNumber
    : null;
  return { ok: true, payload: JSON.stringify({ ...env, activeAccountNumber: active, accounts }) };
}

/**
 * What happened to each account in the bundle, decided by the store.
 *
 * The store is the fact. `cswap import` narrates itself per account on stderr,
 * and parsing that as the primary answer would make a reworded release report
 * imports that did not happen - the failure mode `newSlot` already refuses for
 * the same reason. So the slot map before and after the run decides the two
 * outcomes that matter: an identity holding a slot it did not hold arrived, and
 * one absent from both never came.
 *
 * stderr is then read for one thing only, and one no store diff can show: an
 * account already present whose credentials were REWRITTEN in place, which
 * moves no slot. `Replaced` is claude-swap's dead-token auto-heal (its #136),
 * `Overwrote` is a `--force`. If either line is ever reworded the nuance is
 * lost and the row reads "already here", which is still true - the degradation
 * is a less specific report, never a wrong one.
 *
 * And it is applied ONLY where the address names exactly one row in the bundle.
 * cswap's line carries no organization, so with one address held under two of
 * them a single `Replaced me@x.com` would mark both rows healed and one of
 * those would be false - which is the thing the paragraph above promises this
 * never does.
 */
export function importOutcomes(before, after, wanted, stderr = "") {
  const slotsBy = (store) => new Map(
    (store?.slots ?? []).map(s => [identityKey(store?.emails?.[s], store?.orgs?.[s]), s]),
  );
  const had = slotsBy(before);
  const now = slotsBy(after);

  // How many rows in this bundle share each address. An address held twice is
  // an address cswap's own narration cannot resolve.
  const byAddress = new Map();
  for (const w of wanted) {
    const a = String(w.email ?? "").trim().toLowerCase();
    byAddress.set(a, (byAddress.get(a) ?? 0) + 1);
  }
  const rewritten = new Map();
  for (const line of String(stderr ?? "").split(/\r?\n/)) {
    const m = /^\s*(Replaced|Overwrote)\s+(\S+)/.exec(line);
    if (!m) continue;
    const addr = String(m[2]).trim().toLowerCase();
    if ((byAddress.get(addr) ?? 0) !== 1) continue;
    rewritten.set(addr, m[1] === "Replaced" ? "healed" : "updated");
  }

  return wanted.map(w => {
    const key = identityKey(w.email, w.org);
    const wasHere = had.has(key);
    const slot = now.get(key) ?? null;
    if (!wasHere && slot != null) return { email: w.email, org: w.org, num: slot, state: "imported" };
    if (wasHere) {
      return {
        email: w.email,
        org: w.org,
        num: had.get(key),
        state: rewritten.get(String(w.email ?? "").trim().toLowerCase()) ?? "present",
      };
    }
    return { email: w.email, org: w.org, num: null, state: "failed" };
  });
}

/**
 * A share, or a bundle of them, taken into this deck's store.
 *
 * Non-destructive by default and deliberately so: without `--force` claude-swap
 * adds what is missing, leaves a healthy account exactly as it is, and replaces
 * only a slot its own usage row has quarantined as refresh-token-dead. That is
 * already the rule a person would ask for - leave what works, fix what does
 * not - so the default run never passes the flag.
 *
 * `force` is honoured ONLY together with `only`, which names a single account.
 * A forced import of a whole bundle would rewrite every matching credential on
 * this machine, and a fresh token replaced by a stale one is not recoverable
 * from here - the fix is a re-login. Requiring the pair is what makes the
 * clobber something a person chose while looking at the address.
 */
export async function importAccount(blob, { force = false, only = null, collect = true } = {}) {
  const un = unwrapShare(blob);
  if (!un.ok) return { ok: false, reason: un.reason };

  let payload = un.payload;
  const narrowing = only != null;
  if (narrowing) {
    const cut = narrowBundle(payload, identityKey(only?.email, only?.org));
    if (!cut.ok) return { ok: false, reason: cut.reason };
    payload = cut.payload;
  }
  const overwrite = force === true && narrowing;
  const wanted = bundleAccounts(payload);

  return withStoreLock(async () => {
    const before = await readStore();
    const args = overwrite ? ["import", "-", "--force"] : ["import", "-"];
    const child = runInteractive(await cswapBin(), args, { timeout: CSWAP_TIMEOUT_MS });
    child.write(payload);
    // cswap reads stdin to EOF, so the pipe has to close for it to proceed.
    //
    // This used to write a raw EOT byte and then call `endStdin(child)` - a
    // helper that was never written. EOT only means end-of-file on a TTY, so
    // the byte did nothing to a pipe, and the call threw ReferenceError before
    // cswap ever saw the payload: the route answered 500 and the dialog fell
    // back to "the import failed", which is exactly what a genuinely refused
    // import says. Reported 2026-08-14.
    child.end();

    const r = await child.done;
    if (!r.ok) return { ok: false, reason: "import_failed", detail: failureText(r, "cswap import") };

    const after = await readStore();
    invalidateClaudeAccountsCache();

    // An unreadable envelope was still imported, or still refused, by cswap -
    // only the naming is lost. Fall back to the store's own new slots so the
    // dialog can say what arrived even then.
    const results = wanted.length
      ? importOutcomes(before, after, wanted, r.stderr)
      : (() => {
          const had = new Set(before.slots ?? []);
          return (after.slots ?? []).filter(s => !had.has(s))
            .map(s => ({ email: after.emails?.[s] || "", org: after.orgs?.[s] || "", num: s, state: "imported" }));
        })();

    const arrived = results.filter(x => x.state === "imported");
    // `collect: false` when a checkImports follows: its `cswap list --json` is
    // the same collection, and two at once race for one slot's claim, so the
    // loser reads a fresh slot as `unavailable`.
    if (arrived.length && collect) runDetached(await cswapBin(), ["list"]);
    return {
      ok: true,
      results,
      // Nothing new is not an error: without --force, cswap skips an account it
      // already holds. Saying which happened is the difference between "it
      // worked" and "why is nothing different".
      added: arrived.length > 0,
      num: arrived.length === 1 ? arrived[0].num : null,
      email: arrived.length === 1 ? arrived[0].email : null,
      output: firstUseful(r.stdout),
    };
  });
}

/**
 * Put a peer's copy of one account into a slot that holds nothing — and decide
 * that the slot holds nothing INSIDE the lock that then writes to it.
 *
 * THE PROMISE THIS KEEPS, and why it needed moving (#1040). A plain `cswap
 * import` never touches a slot that is present: it adds what is missing and
 * replaces only a row claude-swap has quarantined as refresh-token-dead, and is
 * "never triggered by the live store's `no credentials` state". So the one case
 * pairing exists for — an account this machine has no login for at all — was
 * the one case a plain import would not repair, and repairing it means
 * `--force`, which overwrites whatever is there.
 *
 * What makes that safe is the verdict: claude-swap, asked about THIS machine's
 * store, saying the slot holds no credentials. Nothing a peer sends can make a
 * slot say that. The verdict was already being asked for fresh rather than read
 * from the ten-minute cache, under a comment that names the exact reason —
 * "somebody who signed in two minutes ago still reads as `no_credentials`
 * there, and acting on that would replace the login they had just created".
 *
 * But the freshness fix only shortened the window; it did not close it, because
 * the read was outside the mutex and the write takes it. The queue in between
 * is long: `registerSignedIn` holds the lock for `cswap add` (60 s), `cswap
 * list` (60 s) and `restoreActive`'s `cswap switch` (30 s), so a forced import
 * could sit for up to two and a half minutes holding a verdict taken before any
 * of it — and then run, replacing the login that had just been created with a
 * peer's older blob. Which is the sentence that comment wrote out.
 *
 * Re-reading inside the lock makes the check and the write one critical
 * section, so the promise holds by construction rather than by timing.
 * `importAccount` takes the same lock again and the lock is re-entrant, so the
 * whole decision is one uninterrupted hold.
 *
 * Narrowed to the one account with `only`: a forced import of a whole bundle
 * would rewrite every matching credential on this machine, and a fresh token
 * replaced by a stale one is not recoverable from here.
 */
export async function fillEmptySlot(blob, { email, org, platform = process.platform, collect = true } = {}) {
  return withStoreLock(async () => {
    // FIRST STATEMENT INSIDE THE LOCK. Anything awaited before this re-opens
    // the window it exists to close.
    const now = await verdictNow(email, org ?? "");
    // THIS LINE IS THE PROTECTION: anything but `no_credentials` — an
    // unreadable Keychain included, which is an unknown and not an empty slot —
    // refuses the forced write. The ternary only names which refusal it was,
    // since "kept the slot it already has" sends nobody to unlock the Mac.
    if (now !== "no_credentials") {
      return { ok: false, why: platform === "darwin" && now === "keychain_unavailable" ? HERE.unreadable : "claude-swap kept the slot it already has" };
    }

    const forced = await importAccount(blob, { force: true, only: { email, org: org ?? "" }, collect });
    if (!forced?.ok) return { ok: false, why: forced?.reason ?? "import refused" };
    // `added` counts `imported` alone, and a forced replace is `healed` — see
    // landed, which is the difference between a repair and a repair reported as
    // a failure.
    if (!landed(forced.results)) return { ok: false, why: "claude-swap kept the slot it already has" };
    return { ok: true, filled: true };
  });
}

// ── the small edits ──────────────────────────────────────────────────────────

// The exact question `cswap remove` asks. There is no --yes flag: assume_yes is
// a Python parameter its TUI passes in-process, so the only way through from a
// CLI is to answer. Matched, never assumed — an unrecognised prompt gets the
// child killed instead of a blind "y".
const REMOVE_PROMPT = /are you sure you want to permanently remove account-(\d+)/i;

export function removePromptMatches(line, num) {
  const m = REMOVE_PROMPT.exec(stripTerminalEscapes(line));
  return Boolean(m) && m[1] === String(num);
}

/**
 * Re-capture the active slot's credentials, which is what unfreezes a row whose
 * stored copy died.
 *
 * WHY THIS EXISTS AND WHY IT IS NOT A LOGIN. claude-swap keeps its own copy of
 * each account's credentials, taken when the slot was added. When that copy's
 * refresh token dies it quarantines the row: no further collection is
 * attempted, so the numbers freeze and every Refresh re-reads a store that
 * cannot change. #721 fixed the sentence the panel said about that state; this
 * is what ends it — started by the deck itself (autoRecapture, below) the
 * moment a read finds the state, and still reachable from the admin route.
 *
 * `cswap add` on an account already in the store is an idempotent credential
 * refresh — registerSignedIn above says so in its own words: "No new slot means
 * the account was already managed and cswap refreshed its credentials in
 * place." It captures whatever is signed in RIGHT NOW, with the working
 * credentials the user already has. Nobody is signed in or out, no browser
 * opens, and the active account does not change.
 *
 * WHICH IS WHY IT ASKS WHO THAT IS FIRST. "Whatever is signed in" is the active
 * slot's account only while the two agree. Somebody who signed in as another
 * account in a terminal has made it a different one, and `cswap add` would then
 * refresh — or add — that account instead. Behind a press that was a narrow
 * race; with the deck starting it on its own it is the one thing that must be
 * ruled out. So the capture runs only when the CLI's account is the active
 * slot's, and, when the caller names an account, that one too.
 */
export async function recaptureActive({ expect = null } = {}) {
  return withStoreLock(async () => {
    // Who is signed in right now: `cswap add` captures THAT, whoever it is.
    const before = await currentIdentity();
    if (!before?.email) return { ok: false, reason: "not_signed_in" };
    const who = before.email.toLowerCase();
    const store = await readStore();
    const activeNum = String(store.activeNum);
    const activeEmail = String(store.emails[activeNum] ?? "").toLowerCase();
    // One address under two organizations is two accounts to claude-swap, so a
    // matching email in another org is still somebody else's slot.
    const sameOrg = !before.orgId || !store.orgs[activeNum] || before.orgId === store.orgs[activeNum];
    if (who !== activeEmail || !sameOrg || (expect != null && who !== String(expect).toLowerCase())) {
      return { ok: false, reason: "not_active_account", email: before.email };
    }

    const add = await run(await cswapBin(), ["add"], { timeout: CSWAP_TIMEOUT_MS });
    if (!add.ok) return { ok: false, reason: "add_failed", error: addFailureText(add) };

    invalidateClaudeAccountsCache();
    // AWAITED, NOT DETACHED, AND THAT IS THE WHOLE DIFFERENCE THE PRESS MAKES.
    // `cswap add` clears the strike instantly, so a detached collection left a
    // window where the badge was gone but the numbers were still twenty hours
    // old and the row still said "due" in amber — a press that looked like it
    // had done nothing, which is the complaint this button exists to answer.
    // Waiting costs a few seconds and returns a row that has actually moved.
    //
    // Its failure is not the press's failure: the credentials are captured
    // either way, and claude-swap's own schedule will collect within minutes.
    // So a timeout here still reports success, with `collected: false` for a
    // caller that wants to say so.
    const collect = await run(await cswapBin(), ["list"], { timeout: CSWAP_TIMEOUT_MS })
      .catch(() => null);
    invalidateClaudeAccountsCache();
    return { ok: true, email: before.email, collected: collect?.ok === true };
  });
}

// ── the same repair, without the press ──────────────────────────────────────

/**
 * How long one account is left alone after the deck re-captured it on its own.
 *
 * Ten minutes: past claude-swap's longest ordinary poll interval, so a capture
 * that took has been collected before this could fire again, and one that did
 * not — a collector that still cannot read the login — costs one `claude auth
 * status` and one `cswap add` per ten minutes rather than one per panel poll.
 */
const AUTO_RECAPTURE_RETRY_MS = 10 * 60_000;

/** Emails whose automatic attempt is under way. Per account rather than one
 *  flag: after an auto-switch a second account can pause while the first's
 *  attempt still waits on the store lock, and it must not borrow that attempt's
 *  `running`. The lock serialises the attempts themselves. */
const _autoRunning = new Set();
/** Lower-cased email → the last automatic attempt: when, and why it failed. */
const _autoTried = new Map();

/**
 * What the deck's own re-capture of a paused account should do now, given its
 * last attempt. Pure; exported for tests.
 *
 *   running  an attempt is under way
 *   start    none has been made, or the last is old enough to try again
 *   failed   one was made inside the window and the row is still paused;
 *            `reason` is why it failed, or null when the capture itself held
 */
export function autoRecaptureState(last, now, { inFlight = false, retryMs = AUTO_RECAPTURE_RETRY_MS } = {}) {
  if (inFlight) return { state: "running" };
  if (!last || now - last.at >= retryMs) return { state: "start" };
  return { state: "failed", reason: last.reason ?? null, retryAt: last.at + retryMs };
}

/**
 * Re-capture a paused account because a read found it paused — the repair the
 * `resume` button used to wait for.
 *
 * Synchronous for its caller, which is building a roster row: it starts the
 * attempt and returns the state to draw. At most one attempt per account under
 * way and one per AUTO_RECAPTURE_RETRY_MS, always for the account the row names,
 * which recaptureActive checks against who is signed in inside the store lock.
 */
export function autoRecapture({ email, now = Date.now() } = {}) {
  const key = String(email ?? "").trim().toLowerCase();
  if (!key) return null;
  const next = autoRecaptureState(_autoTried.get(key), now, { inFlight: _autoRunning.has(key) });
  if (next.state !== "start") return next;
  _autoRunning.add(key);
  _autoTried.set(key, { at: now, reason: null });
  recaptureActive({ expect: key })
    .then(
      r => { if (!r?.ok) _autoTried.set(key, { at: now, reason: r?.reason ?? "failed" }); },
      () => { _autoTried.set(key, { at: now, reason: "failed" }); },
    )
    // And the roster forgets the row it drew as `running`, so the next read —
    // forced or not — says how the attempt went, instead of the cache or a
    // forced read's one-minute floor holding `resuming…` over a failure.
    .finally(() => { _autoRunning.delete(key); invalidateClaudeAccountsCache(); });
  return { state: "running" };
}

export async function removeAccount(num) {
  const n = Number(num);
  if (!Number.isInteger(n) || n < 1 || n > 999) return { ok: false, reason: "bad_account" };

  return withStoreLock(async () => {
    const child = runInteractive(await cswapBin(), ["remove", String(n)], { timeout: CSWAP_TIMEOUT_MS });
    let answered = false;
    child.onLine((line) => {
      if (answered) return;
      if (removePromptMatches(line, n)) { answered = true; child.write("y\n"); }
    });
    const r = await child.done;
    invalidateClaudeAccountsCache();
    if (!r.ok) return { ok: false, reason: "remove_failed", detail: failureText(r, "cswap remove") };
    // Exit 0 without the prompt means cswap declined for its own reason — a
    // live session on that account, most often — and printed why.
    if (!answered) return { ok: false, reason: "not_confirmed", detail: firstUseful(r.stdout || r.stderr) };
    return { ok: true, output: firstUseful(r.stdout) };
  });
}

/**
 * What an alias may be made of.
 *
 * Every other argument this module sends to cswap is an integer bounded to
 * 1..999; the alias was the one free-text field, and `.trim()` was the whole of
 * its validation. That is fine on POSIX, where `run` spawns the argument vector
 * untouched, and not fine on Windows: cswap is a `.cmd` shim there, so the
 * vector goes through `cmd.exe /d /s /c` (see viaCmd). Quote-doubling handles
 * `"` and every other metacharacter, which leaves exactly the residual exec.mjs
 * documents — `%VAR%` expands inside quotes and a command line has no escape for
 * it — so `%USERPROFILE%` in an alias stored the user's home path, and an alias
 * carrying an unbalanced quote plus an `&` could end the quoted region early.
 * An interior newline survived `.trim()` untouched as well.
 *
 * The same allowlist discipline cswap-auto.mjs already applies to its model
 * list, and it closes the unbounded-length half too: an alias is a short name
 * shown instead of an email, so 64 characters is not a constraint anyone meets
 * by accident.
 *
 * The leading `(?!-)` is the half that allowlist missed, and it is not about
 * quoting at all — it is about ARGV POSITION, which no amount of quoting fixes
 * because the value arrives intact and is then read as syntax by the CHILD.
 * `-` is in the character class, so `--unset` matched, and
 * `setAlias(3, "--unset")` built ["alias", "3", "--unset"] — character for
 * character claude-swap's own command for CLEARING an alias. Its `_alias_command`
 * hands that vector to argparse, which sets `unset=True` and leaves `alias_name`
 * as None; the store dropped the name, cswap printed "Removed alias for
 * Account 3", exited 0, and the deck reported the rename as a success. Any other
 * `-x` spelling is consumed the same way — `-h` prints help and exits 0, which
 * also arrives here as a rename that worked.
 *
 * argparse does honour `--` as an end-of-options separator, so
 * ["alias", "3", "--", "--unset"] would reach `set_alias` as data. It is
 * deliberately not used: the separator only helps for the one child whose parser
 * we can read, `claude auth login` is the other spawn on this route and its
 * parser is not ours to verify, and a value the deck refuses outright cannot be
 * mangled by a CLI that changes its mind later. The validator is the guard.
 *
 * Refusing a leading dash rather than requiring a leading alphanumeric is the
 * narrower rule, and it is the one the hazard actually describes: `.env` and
 * `_work` are ordinary positional arguments to every parser involved, while
 * `acme-corp` — the one dash-bearing name in alias-charset.test.ts's list of
 * names people use — keeps working because only the FIRST character is
 * constrained.
 */
const ALIAS_OK = /^(?!-)[A-Za-z0-9 ._-]{1,64}$/;

export async function setAlias(num, alias) {
  const n = Number(num);
  if (!Number.isInteger(n) || n < 1 || n > 999) return { ok: false, reason: "bad_account" };
  const clean = typeof alias === "string" ? alias.trim() : "";
  if (clean && !ALIAS_OK.test(clean)) return { ok: false, reason: "bad_value" };
  const args = clean ? ["alias", String(n), clean] : ["alias", String(n), "--unset"];
  return withStoreLock(async () => {
    const r = await run(await cswapBin(), args, { timeout: CSWAP_TIMEOUT_MS });
    invalidateClaudeAccountsCache();
    return r.ok
      ? { ok: true, output: firstUseful(r.stdout) }
      : { ok: false, reason: "alias_failed", detail: failureText(r, "cswap alias") };
  });
}

/**
 * What a `cswap move` actually did, read out of the store rather than its words.
 *
 * The panel needs two facts to keep its manage block pointed at the account
 * the user opened it on: which slot that account ended up in, and whether a
 * second account was displaced to make room. `cswap move` does carry both, but
 * not in a line this code can take: a swap prints "Swapped Account 2 and
 * Account 3:" and then one indented roster line per account, and `firstUseful`
 * takes the LAST line of a command's output — right for every other cswap
 * command, and here it hands back "3: someone@example.com" instead of the
 * verdict. The store is the fact, for the same reason `newSlot` reads it after
 * an add rather than parsing what add printed.
 *
 * Claude-swap has three cases — the account is already there, the target slot
 * is free and it relocates, the target is occupied and the two trade places —
 * and all three are legible in what settled: the mover holds the target, and
 * on a swap the occupant holds the slot the mover left. `to` is null when the
 * account is not where it was sent, which is not a case that should happen and
 * is exactly why it is reported rather than assumed.
 */
export function moveOutcome(before, after, num, slot) {
  const from = String(num), to = String(slot);
  const mover = before.emails[from] || "";
  const occupant = before.slots.includes(to) ? (before.emails[to] || "") : null;
  // Identity by email wherever the store has one, occupancy alone where it
  // does not: a blank email cannot tell two accounts apart, and refusing to
  // answer on that account would be worse than answering from the slot.
  const landed = after.slots.includes(to) && (!mover || after.emails[to] === mover);
  const swapped = landed && from !== to && occupant !== null
    && after.slots.includes(from) && (!occupant || after.emails[from] === occupant);
  return { from: Number(num), to: landed ? Number(slot) : null, swapped };
}

export async function moveAccount(num, slot) {
  const n = Number(num), s = Number(slot);
  if (!Number.isInteger(n) || n < 1 || n > 999) return { ok: false, reason: "bad_account" };
  if (!Number.isInteger(s) || s < 1 || s > 999) return { ok: false, reason: "bad_slot" };
  return withStoreLock(async () => {
    // Read first: which slots were taken before the move is the only way to
    // know afterwards whether anyone was standing in the destination.
    const before = await readStore();
    const r = await run(await cswapBin(), ["move", String(n), String(s)], { timeout: CSWAP_TIMEOUT_MS });
    invalidateClaudeAccountsCache();
    if (!r.ok) return { ok: false, reason: "move_failed", detail: failureText(r, "cswap move") };
    return { ok: true, output: firstUseful(r.stdout), ...moveOutcome(before, await readStore(), n, s) };
  });
}

// ── text ─────────────────────────────────────────────────────────────────────

/**
 * What went wrong, in a sentence the user can act on.
 *
 * The missing-tool case is singled out because its own output is useless: on
 * Windows it is cmd.exe's two-line "is not recognized …/operable program or
 * batch file.", and `firstUseful` — which takes the LAST line, correctly for
 * every other CLI — leaves the second half on screen by itself.
 *
 * The exit status goes to looksMissing beside the text (#552). This is the one
 * caller with no candidate spelling to compare against, so the shape rules alone
 * are all the TEXT can offer it — and on a non-English Windows the text says
 * nothing this recognises. The status does: 9009 is cmd.exe's "no such command"
 * in every language. Without it, a German user pressing "share…" got the last
 * line of a translated sentence instead of the sentence about PATH.
 */
export function failureText(r, what = "cswap", fallback = "") {
  const out = `${r?.stderr ?? ""}\n${r?.stdout ?? ""}`;
  const tool = String(what).split(" ")[0];
  if (r?.code === "ENOENT" || looksMissing(out, "", r?.code)) {
    return tool === "claude"
      ? "the claude CLI could not be run: not on PATH. Set AGENTS_DECK_CLAUDE to its full path."
      : "cswap could not be run: not on PATH, and not in the places uv and pipx install to. Set AGENTS_DECK_CSWAP to its full path.";
  }
  // A run its deadline stopped has no exit status worth quoting and no last
  // line worth quoting either — whatever it had printed, it had not finished.
  // Asked for one anyway, this said "cswap export exited 0", a success code for
  // a command that never completed.
  if (r?.timedOut || r?.code === "ETIMEDOUT") return `${what} took too long and was stopped`;
  return diagnosis(r?.stderr) || diagnosis(r?.stdout) || fallback || `${what} exited ${r?.code}`;
}

/**
 * A line that is NOT a diagnosis, however it reached us.
 *
 * Two shapes were being shown to users as the reason something failed (#708),
 * both out of `claude auth login`: the CLI's own "Login successful." — a
 * failure reason containing the word "successful" is not a diagnosis, it is a
 * dump — and "Paste code here if prompted >", the unterminated prompt it was
 * still sitting on, which says that something was ASKED and nothing about
 * anything going wrong.
 */
const NOT_A_DIAGNOSIS = /\bsuccess(?:ful|fully)?\b|[>?]\s*$/i;

/**
 * One stream's last useful line, if it is worth showing a person.
 *
 * Split per stream because the two are not equal: a CLI's diagnosis goes to
 * stderr and its ordinary progress chatter goes to stdout. Reading the LAST
 * line of the two concatenated — which is what this module did — handed stdout
 * the answer whenever it had written anything at all, so `claude auth login`
 * explained itself with the prompt it had printed rather than with the "Login
 * failed: …" it had put on stderr.
 */
function diagnosis(text) {
  const line = firstUseful(text);
  return line && !NOT_A_DIAGNOSIS.test(line) ? line : "";
}

/** The line worth showing a user out of a CLI's output. */
export function firstUseful(text) {
  const lines = stripTerminalEscapes(text)
    .split(/\r?\n/)
    .map(l => l.replace(/^Error:\s*/i, "").trim())
    .filter(l => l && !/^-+$/.test(l));
  return lines.length ? lines[lines.length - 1].slice(0, 300) : "";
}

/**
 * `cswap add`'s failure, in the words most likely to be actionable.
 *
 * The Keychain case is singled out because it is the one a server hits and a
 * terminal does not: a process without a GUI session cannot read the login
 * keychain, so the credential read times out and the message alone
 * ("unreadable right now") does not say what to do.
 */
export function addFailureText(r) {
  const text = firstUseful(r.stderr || r.stdout);
  if (/keychain/i.test(text)) {
    return `${text} — start ${PRODUCT} from a Terminal window rather than a background service.`;
  }
  return failureText(r, "cswap add");
}

async function waitFor(get, timeoutMs, stepMs = 100) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() >= until) return null;
    await new Promise(r => setTimeout(r, stepMs));
  }
}
