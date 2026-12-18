// The HTTP face of the Claude accounts surface: the roster, the switch, sign-in
// and the store's admin verbs, auto-switch, and the per-account Projects report.
//
// These lived in src/server/index.mjs, on either side of the self-update pin,
// and they are the thinnest layer in the deck: each one reads a query or a
// body, hands it to claude-accounts.mjs, cswap-admin.mjs, cswap-auto.mjs or the
// project rollup, and answers with what came back. Every one of those modules
// is still imported lazily and by the same package-root URL PINNED_MODULES
// loads, so moving the routes here puts no import on the path to a listening
// socket and takes none out of the pin.
//
// Five things are exported beyond the handlers. Four because index.mjs reaches
// for them: wireStaleCopyRepair, which startServer runs to hand the roster its
// stale-copy repair, wireAccountOrigins, which hands it and the sign-in flow
// where accounts came from (#1893), cswapAutoModule, which it uses to start
// auto-switch, and getProjectRollup, which it starts at boot. The fifth is
// CHECKS_IMPORTS, which lan-deck.mjs reads because a LAN round checks the
// imports it lands the same way the paste box does.
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readBody, send } from "./http-io.mjs";
// Where the deck keeps which accounts it signed in (#1893): prefs.json, through
// the one in-memory copy and its queued writer. Both are already on the boot
// path, which the lazily imported modules below are kept off.
import { heldPrefs } from "./prefs-state.mjs";
import { PRODUCT } from "./brand.mjs";
import { incidentsFrom, withDismissed, withSignIn, withTidied } from "./account-origins.mjs";
// What a removal of the active account does after it lands (#2184). Pure and
// importless, so it puts nothing on the path to a listening socket.
import { removeLeavingLiveLogin } from "./login-guard.mjs";

// Resolved the way pinned-build.mjs resolves it, from a file in the same
// directory, so every lazy import below is the URL the pin has already evaluated.
const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Whether every import is followed by checkImports, which only asks on a Mac.
// When it does, the import skips its own detached collection — see importAccount.
export const CHECKS_IMPORTS = process.platform === "darwin";

// Read-only opt-in Codex profile discovery. Exposes opaque references only;
// never serializes CODEX_HOME, auth.json contents, or OAuth credentials.
export async function handleCodexProfiles(_req, res) {
  const { codexProfilesForPanel } = await import('./codex-profiles.mjs');
  const { readCodexSelection } = await import('./codex-selection.mjs');
  const selection = await readCodexSelection();
  const { codexLiveAccountStatus } = await import('./codex-live-engine.mjs');
  const profiles = await codexProfilesForPanel({ selection, ...await codexUseContext(codexLiveAccountStatus) });
  send(res, 200, { profiles, revision: selection.revision, live: codexLiveAccountStatus() });
}

/** What else may be using a Codex profile, for the rule its row is hidden by:
 *  the live engine's sessions and Auto-switch's home. */
async function codexUseContext(liveStatus) {
  const { readCodexAuto } = await import('./codex-auto.mjs');
  const autoHome = await readCodexAuto().then(status => status.homeId ?? null, () => null);
  return { live: liveStatus(), autoHome };
}

/** Hide the row of Codex's own home, or show it again (codex-profiles.mjs
 *  setCodexDefaultHidden). Nothing in that home is touched: the deck notes it in
 *  its own registry, beside the row's name. */
export async function handleCodexProfileHide(req, res) {
  const raw = await readBody(req, res, 1024).catch(() => null);
  let body;
  try { body = JSON.parse(raw ?? ''); } catch { return send(res, 400, { ok: false, reason: 'bad_request' }); }
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.hidden !== 'boolean') return send(res, 400, { ok: false, reason: 'bad_request' });
  const { setCodexDefaultHidden } = await import('./codex-profiles.mjs');
  const { codexLiveAccountStatus } = await import('./codex-live-engine.mjs');
  try {
    const result = await setCodexDefaultHidden({ id: body.id, hidden: body.hidden }, await codexUseContext(codexLiveAccountStatus));
    send(res, 200, { ok: true, id: result.id, revision: result.revision, status: result.status });
  } catch (error) {
    const reason = error?.code ?? 'operation_failed';
    send(res, reason === 'selection_busy' ? 409 : reason === 'unknown_profile' ? 404 : 400, { ok: false, reason });
  }
}

/** Manual credential transfer is POST-only and behind the global mutation
 * gate. All failures are fixed codes: no auth, blob, native stderr or paths
 * can reach the generic request logger/reporting path. */
export async function handleCodexAccountShare(req, res, action) {
  try {
    const { createCodexShare, importCodexShare, CODEX_SHARE_MAX_LENGTH } = await import('./codex-share.mjs');
    const raw = await readBody(req, res, CODEX_SHARE_MAX_LENGTH + 4096).catch(() => null);
    let body;
    try { body = JSON.parse(raw ?? ''); } catch { return send(res, 400, { ok: false, reason: 'bad_request' }); }
    const allowed = action === 'export' ? ['ids', 'preparePermissions'] : ['blob', 'expectedRevision'];
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !allowed.includes(key))) {
      return send(res, 400, { ok: false, reason: 'bad_request' });
    }
    const result = await (action === 'export' ? createCodexShare(body) : importCodexShare(body));
    send(res, 200, result);
  } catch (error) {
    const safe = new Set(['invalid_profiles', 'unknown_profile', 'file_auth_required', 'unsupported_auth', 'share_too_large', 'invalid_share', 'invalid_revision', 'selection_conflict', 'selection_busy', 'registry_corrupt', 'registry_write_failed', 'profile_unavailable', 'import_write_failed', 'windows_permissions_failed', 'windows_permissions_required', 'windows_share_protection_failed']);
    const reason = safe.has(error?.code) ? error.code : 'share_failed';
    send(res, ['selection_conflict', 'selection_busy'].includes(reason) ? 409 : reason === 'unknown_profile' ? 404 : 400, { ok: false, reason });
  }
}

export async function handleCodexProfileMutation(req, res, action) {
  const raw = await readBody(req, res, 4096).catch(() => null);
  let body;
  try { body = JSON.parse(raw ?? ''); } catch { return send(res, 400, { ok: false, reason: 'bad_request' }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { ok: false, reason: 'bad_request' });
  const { selectCodexProfile, addCodexProfile, removeCodexProfile, renameCodexProfile } = await import('./codex-selection.mjs');
  const { replaceCodexLogin } = await import('./codex-profiles.mjs');
  // A sign-in still waiting on this account would write its login into a home
  // that is about to be moved away: stop it first, so nothing lands there.
  if (action === 'remove' && typeof body.id === 'string') (await import('./codex-login.mjs')).cancelCodexLogin(body.id);
  try {
    const result = action === 'select' ? await selectCodexProfile({ ...body, switchRunning: true })
      : action === 'remove' ? await removeCodexProfile(body)
      : action === 'replace' ? await replaceCodexLogin(body)
      : action === 'rename' ? await renameCodexProfile(body) : await addCodexProfile(body);
    let live;
    if (action === 'select') {
      try { live = await (await import('./codex-live-engine.mjs')).requestCodexLiveAccount(result.runningSelection); }
      catch { live = { state: 'failed', reason: 'live_switch_failed', profileId: null }; }
    }
    // Registry paths are local implementation details; only explicit command
    // requests below return a home as part of a copyable terminal command.
    send(res, 200, { ok: true, id: result.id ?? result.profileId, revision: result.revision, status: result.status, ...(live ? { live } : {}) });
  } catch (error) {
    const reason = error?.code ?? 'operation_failed';
    const conflicts = ['selection_conflict', 'operation_conflict', 'selection_busy'];
    send(res, conflicts.includes(reason) ? 409 : reason === 'unknown_profile' ? 404 : 400, { ok: false, reason });
  }
}

/** Auto-switch for Codex: the same two calls as Claude's, on the deck's own loop
 *  (codex-auto.mjs). The POST can move the account new sessions start on, so it
 *  stays behind the deck's mutation gate like the rest of this file. */
export async function handleCodexAuto(_req, res) {
  const { readCodexAuto } = await import('./codex-auto.mjs');
  send(res, 200, await readCodexAuto());
}

export async function handleCodexAutoAction(req, res) {
  const { applyCodexAuto } = await import('./codex-auto.mjs');
  const raw = await readBody(req, res, 4096).catch(() => null);
  let body = null;
  try { body = JSON.parse(raw ?? ''); } catch { /* refused below */ }
  const result = await applyCodexAuto(body);
  send(res, result.ok ? 200 : 400, result);
}

export async function handleCodexProfileLogin(req, res) {
  const { resolveCodexProfile } = await import('./codex-profiles.mjs');
  const { codexLoginCommand } = await import('./codex-terminal.mjs');
  const directory = await resolveCodexProfile(new URL(req.url, 'http://localhost').searchParams.get('id'));
  if (!directory) return send(res, 404, { ok: false, reason: 'unknown_profile' });
  send(res, 200, { command: codexLoginCommand(directory) });
}

/** Signing a Codex profile in from the deck: start it, read how it is going, or
 *  cancel it. See codex-login.mjs. */
export async function handleCodexProfileLoginFlow(req, res, action) {
  const { startCodexLogin, codexLoginState, cancelCodexLogin } = await import('./codex-login.mjs');
  let id;
  if (action === 'state') id = new URL(req.url, 'http://localhost').searchParams.get('id');
  else {
    const raw = await readBody(req, res, 1024).catch(() => null);
    try { id = JSON.parse(raw ?? '').id; } catch { return send(res, 400, { ok: false, reason: 'bad_request' }); }
  }
  if (typeof id !== 'string' || !/^[a-f0-9]{20}$/.test(id)) return send(res, 404, { ok: false, reason: 'unknown_profile' });
  if (action === 'start') {
    const result = await startCodexLogin(id);
    return send(res, result.ok ? 200 : 404, result);
  }
  send(res, 200, action === 'cancel' ? cancelCodexLogin(id) : codexLoginState(id));
}

export async function handleCodexTerminalCommand(req, res) {
  const { codexTerminalCommand } = await import('./codex-terminal.mjs');
  const url = new URL(req.url, 'http://localhost');
  const command = codexTerminalCommand(url.searchParams.get('action') ?? 'install', url.searchParams.get('shell'));
  if (!command) return send(res, 400, { ok: false, reason: 'unsupported_shell' });
  send(res, 200, { command });
}

export async function handleCodexProfileQuota(req, res) {
  const { readCodexProfileQuota } = await import('./codex-profiles.mjs');
  const id = new URL(req.url, 'http://localhost').searchParams.get('id');
  send(res, 200, await readCodexProfileQuota(id, { enableNative: true }));
}

/** One Codex profile's Projects report (codex-projects.mjs): the Claude report's
 *  shape, for the same dialog. `days` is clamped as handleAccountProjects clamps
 *  it. The id is validated here and resolved to a home only against the trusted
 *  roster; the answer carries no home path and no account id. */
export async function handleCodexProfileProjects(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const id = url.searchParams.get('id');
  // A missing `days` is 7, not 0: Number(null) is 0, which would read as "all".
  const raw = url.searchParams.get('days');
  const d = raw === null || raw === '' ? NaN : Number(raw);
  const days = d === 1 ? 1 : d === 30 ? 30 : d === 0 ? 0 : 7;
  const { idPattern } = await import('./codex-selection.mjs');
  if (typeof id !== 'string' || !idPattern.test(id)) return send(res, 400, { ok: false, reason: 'bad_profile' });
  const { codexProjectsReport } = await import('./codex-projects.mjs');
  const report = await codexProjectsReport({ id, days });
  send(res, report.ok ? 200 : 404, report);
}

export async function handleCodexProfileLaunch(req, res) {
  const { codexProfileLaunchCommand } = await import('./codex-profiles.mjs');
  const id = new URL(req.url, 'http://localhost').searchParams.get('id');
  const command = await codexProfileLaunchCommand(id);
  if (!command) return send(res, 404, { error: 'unknown_profile' });
  send(res, 200, { command });
}

export async function handleClaudeAccounts(req, res) {
  const { fetchClaudeAccounts, withActiveTokenExpiry } = await import(
    pathToFileURL(join(PKG_ROOT, "src/server/claude-accounts.mjs")).href
  );
  const { withLoginRefusal } = await import(
    pathToFileURL(join(PKG_ROOT, "src/server/login-refusal.mjs")).href
  );
  const url = new URL(req.url, "http://localhost");
  const force = url.searchParams.get("refresh") === "1";
  // The refusal is read after the expiry, whose fields it looks at for the
  // live token that ran out with nothing to renew it.
  send(res, 200, withLoginRefusal(await withActiveTokenExpiry(await fetchClaudeAccounts({ force }))));
}

export async function handleClaudeAccountSwitch(req, res) {
  const { switchClaudeAccount, invalidateClaudeAccountsCache } = await import(
    pathToFileURL(join(PKG_ROOT, "src/server/claude-accounts.mjs")).href
  );
  const body = await readBody(req, res).catch(() => null);
  let parsed = null;
  try { parsed = JSON.parse(body ?? ""); } catch { /* handled below */ }
  if (!parsed || typeof parsed !== "object") return send(res, 400, { ok: false, reason: "bad_request" });

  send(res, ...await switchAndTell(parsed.account, { switchClaudeAccount, invalidateClaudeAccountsCache }));
}

/**
 * One switch somebody asked for, and everything that has to hear about it —
 * as `[status, body]`. The switch route's, and the one a removal of an expired
 * active login makes afterwards (removeLeavingLiveLogin), so both say it the
 * same way. The two functions it needs from claude-accounts.mjs are the
 * caller's, which has already imported it.
 */
async function switchAndTell(account, { switchClaudeAccount, invalidateClaudeAccountsCache }) {
  const result = await switchClaudeAccount(account);
  // The active account just moved; the next poll should see it immediately
  // rather than serving the pre-switch roster for another few seconds.
  invalidateClaudeAccountsCache();
  // The 5h/7d percentages moved with it — they are read for whichever account is
  // active — and only this side knows: /api/quota is polled by the usage panel,
  // which has no idea the accounts panel just switched and so never sends
  // ?refresh=1. Without this the two panels sit on one screen disagreeing about
  // the same account for a full poll cycle, and the stale one is the one the
  // user just acted on. Only on a switch that took: a refused one left the
  // account where it was, and throwing away a reading we paid for costs a real
  // answer to fix nothing.
  if (result.ok) {
    const { invalidateQuotaCache } = await import(
      pathToFileURL(join(PKG_ROOT, "src/server/quota.mjs")).href
    );
    invalidateQuotaCache();
    // Note who became active, and when, for the account-projects report. Best
    // effort — a failed log write must never fail the switch — so it is not
    // awaited into the response.
    import(pathToFileURL(join(PKG_ROOT, "src/server/swap-log.mjs")).href)
      .then(({ recordSwap }) => recordSwap(account, "manual"))
      .catch(() => {});
  }
  return [result.ok ? 200 : 400, result];
}

// The account-projects rollup, started once and shared. Its timer is unref'd
// inside start(), so holding the instance here never keeps the process alive.
let _projectRollup = null;
export function getProjectRollup() {
  if (!_projectRollup) {
    _projectRollup = import(pathToFileURL(join(PKG_ROOT, "src/server/account-projects.mjs")).href)
      .then(m => { const r = m.createProjectRollup(); r.start().catch(() => {}); return r; });
  }
  return _projectRollup;
}

/**
 * The "Projects" report for one account: how many tokens it spent per project
 * over a window. The server tallies only tokens (per model); the web side
 * prices them with its own table, so cost never lives in two places. `num` is
 * the account's slot, resolved to its `(email, org)` key here; `days` is 1, 7,
 * 30, or 0 for all tracked.
 */
export async function handleAccountProjects(req, res) {
  const url = new URL(req.url, "http://localhost");
  const num = Number(url.searchParams.get("num"));
  const d = Number(url.searchParams.get("days"));
  const days = d === 1 ? 1 : d === 30 ? 30 : d === 0 ? 0 : 7;
  if (!Number.isInteger(num) || num <= 0) return send(res, 400, { ok: false, reason: "bad_account" });
  const { identityForSlot } = await import(pathToFileURL(join(PKG_ROOT, "src/server/swap-log.mjs")).href);
  const id = await identityForSlot(num);
  if (!id) return send(res, 400, { ok: false, reason: "bad_account" });
  const { accountKey } = await import(pathToFileURL(join(PKG_ROOT, "src/server/lan-sync.mjs")).href);
  const rollup = await getProjectRollup();
  const report = await rollup.report(accountKey(id.email, id.orgUuid), days);
  send(res, 200, { ok: true, ...report });
}

function cswapAdminModule() {
  return import(pathToFileURL(join(PKG_ROOT, "src/server/cswap-admin.mjs")).href);
}

/**
 * Hand cswap-admin's autoRecapture to the roster read, so a `stale-copy` row
 * carries its own repair rather than a button — see repairStaleCopyWith.
 *
 * startServer calls this once per boot on a deck that watches Claude Code, and
 * does not wait for it. It lived in startServer itself and moved here, beside
 * cswapAdminModule and the package root it imports the pair by; the body is
 * unchanged.
 */
export function wireStaleCopyRepair() {
  // THIS WIRING IS WHERE AN IMPORT CYCLE SHOWED UP AS A SILENT NO-OP, and it
  // is the cycle that has been fixed rather than this line — see
  // claude-identity.mjs.
  //
  // claude-accounts.mjs used to take `currentIdentity` from cswap-admin.mjs
  // while cswap-admin.mjs took `backupRoot`, `invalidateClaudeAccountsCache`
  // and `verdictNow` back, which was the only static import cycle in
  // src/server. Two dynamic imports entering a cycle concurrently are each
  // handed the other module's HALF-BUILT namespace rather than waiting for
  // it, and a half-built namespace has no exports on it at all: measured on
  // CI, both came back with zero keys, so `accounts.repairStaleCopyWith` was
  // a TypeError in a promise nothing awaits. The repair was never wired and
  // nothing said so — every test passed, and the run exited 1 on an unhandled
  // rejection alone.
  //
  // Several importers reach this pair within a few ticks at boot —
  // startServer's `cswapAutoModule()` imports claude-accounts.mjs too, and
  // `startServer` can be called again before this has settled — so it was a
  // timing defect that any change to those import lists could trip, and
  // sequencing one call site was never going to be enough.
  //
  // Asked for one at a time anyway, which is now belt as well as braces: with
  // no cycle left, a concurrent pair would simply wait for each other.
  // boot-module-graph.test.ts asserts the braces — that src/server has no
  // import cycles at all — rather than trying to police call sites.
  void (async () => {
    let accounts, admin;
    // An import that genuinely fails stays tolerated, exactly as the
    // `() => {}` this replaced tolerated it: the wiring is best-effort. A
    // namespace that arrives WITHOUT the function is a different thing and
    // must stay loud, because that is the failure described above.
    try {
      accounts = await import(pathToFileURL(join(PKG_ROOT, "src/server/claude-accounts.mjs")).href);
      admin = await cswapAdminModule();
    } catch { return; }
    accounts.repairStaleCopyWith(admin.autoRecapture);
  })();
}

/**
 * Hand the roster and the sign-in flow what the deck remembers about where its
 * accounts came from (#1893), so a completed `+ → Sign in` is recorded, a
 * removal forgets it, and each roster row can say whether it is an incident to
 * ask its owner about.
 *
 * Run beside wireStaleCopyRepair and for its reasons: best-effort, imported one
 * module at a time, and never at import, so no test reading a fixture store can
 * reach the user's own prefs.json.
 */
export function wireAccountOrigins() {
  void (async () => {
    let accounts, admin;
    try {
      accounts = await import(pathToFileURL(join(PKG_ROOT, "src/server/claude-accounts.mjs")).href);
      admin = await cswapAdminModule();
    } catch { return; }
    accounts.accountOriginsWith({
      // Already coerced: every read and write of prefs.json goes through
      // normalise, and this is the copy it left.
      entries: () => heldPrefs.current()?.accounts ?? {},
      tidy: found => { void tidyOrigins(found); },
    });
    admin.accountOriginsWith({
      signedIn: ({ email, org, added }) => writeOrigins(withSignIn({ email, org, added, now: Date.now() })),
    });
  })();
}

/**
 * Hand the store path's reset inventory what keeps it per account (#2818): each
 * owner-checked count of the active account's saved limit resets is recorded
 * under that account, so its Accounts row still says them once another account
 * is in use.
 *
 * Run beside wireStaleCopyRepair and for its reasons: best-effort, imported one
 * module at a time, and never at import, so no test reading a fixture store can
 * write the user's account-resets.json.
 */
export function wireAccountResets() {
  void (async () => {
    let stores, records;
    try {
      stores = await import(pathToFileURL(join(PKG_ROOT, "src/server/quota-store-resets.mjs")).href);
      records = await import(pathToFileURL(join(PKG_ROOT, "src/server/account-resets.mjs")).href);
    } catch { return; }
    stores.reportResetInventoryTo(inventory => records.recordAccountResets(inventory));
  })();
}

/**
 * One prefs.json write, and only when it would change something.
 *
 * updatePrefs rewrites the file even for a mutator that answers "no change" —
 * a temp file, an fsync and a rename — and most of what reaches here is a no
 * change: a sign-in that refreshed an account the deck never marked, a second
 * "Not now" from another tab. So the mutator is asked of the copy in memory
 * first, and again of the file inside the queued write, which is the answer
 * that is kept.
 */
async function writeOrigins(mutate) {
  if (!mutate(heldPrefs.current())) return;
  await heldPrefs.update(mutate);
}

/**
 * What a roster read found out of date — see tidyOrigins in claude-accounts.mjs.
 *
 * ONE AT A TIME. Reads come every few seconds and the copy in memory moves only
 * when a write lands, so without this each read during a slow write would queue
 * the same write again. A read that arrives while one is out is dropped; the
 * read after it lands sees what is left.
 */
let _tidying = false;
async function tidyOrigins(found) {
  if (_tidying) return;
  _tidying = true;
  try { await writeOrigins(withTidied(found)); }
  catch (err) { noteOriginFailure(err); }
  finally { _tidying = false; }
}

/** A settings file the deck cannot write costs a remembered "Not now", which
 *  the next read asks about again — said in the log and nowhere else. */
function noteOriginFailure(err) {
  console.error(`${PRODUCT}: could not update where an account came from:`, err?.message ?? err);
}

/**
 * "Not now" on the accounts the re-sign-in prompt named (#1893).
 *
 * Each incident is `{ key, since }` as the roster row sent it. Written to the
 * account's entry, so the prompt stays down for that incident across a reload,
 * another tab and a restart, and comes back only for a new one. The roster is
 * forgotten after, so the next read already carries `dismissed`.
 */
async function dismissReauth(raw) {
  const incidents = incidentsFrom(raw);
  if (!incidents.length) return { ok: false, reason: "bad_request" };
  try {
    await writeOrigins(withDismissed(incidents));
  } catch (err) {
    noteOriginFailure(err);
    return { ok: false, reason: "prefs_unwritable" };
  }
  const { invalidateClaudeAccountsCache } = await import(
    pathToFileURL(join(PKG_ROOT, "src/server/claude-accounts.mjs")).href
  );
  invalidateClaudeAccountsCache();
  return { ok: true };
}

/**
 * Remove an account — and when it was the active one and its login had expired,
 * move Claude Code to a working account once it is gone (#2184).
 *
 * `cswap remove` leaves the live login where it is. That is right when the
 * login works and wrong when it is the dead one: every session stays stopped,
 * and nothing else will move them, since auto-switch does not touch a login
 * claude-swap no longer manages. The roster is read BEFORE the removal, because
 * after it the account is not on it to ask about; the move goes through the
 * switch route's own path, guard and bookkeeping included. Like Auto-switch's
 * moves, it never lands on an account claude-swap set aside or one a local
 * `cswap run` session is using (slotsHeldBack).
 */
async function removeAccount(admin, num) {
  const accounts = await import(
    pathToFileURL(join(PKG_ROOT, "src/server/claude-accounts.mjs")).href
  );
  return removeLeavingLiveLogin(num, {
    roster: () => accounts.fetchClaudeAccounts({ force: true }),
    remove: n => admin.removeAccount(n),
    switchTo: async n => (await switchAndTell(n, accounts))[1],
    heldBack: async rows => (await import(
      pathToFileURL(join(PKG_ROOT, "src/server/cswap-auto-choice.mjs")).href
    )).slotsHeldBack(rows),
  });
}

// Reading the login's progress. The browser polls this while its dialog is
// open, the same way the upgrade notice polls /api/version.
export async function handleAccountLoginState(_req, res) {
  const { loginState } = await cswapAdminModule();
  send(res, 200, { ok: true, ...loginState() });
}

/**
 * Everything that changes the account store, behind one verb switch — the shape
 * handleCswapAutoAction already uses.
 *
 * The sign-in code is the one field here that is a credential. It is read out
 * of the body, handed straight to the child's stdin, and never logged, echoed
 * back, or written anywhere — which is also why this is a POST body and not a
 * query parameter.
 */
export async function handleClaudeAccountAdmin(req, res) {
  const admin = await cswapAdminModule();
  const body = await readBody(req, res).catch(() => null);
  let parsed = null;
  try { parsed = JSON.parse(body ?? ""); } catch { /* handled below */ }
  if (!parsed || typeof parsed !== "object") return send(res, 400, { ok: false, reason: "bad_request" });

  let result;
  switch (parsed.action) {
    case "login":        result = await admin.startLogin({ email: parsed.email }); break;
    case "login-code":   result = await admin.submitLoginCode(parsed.code); break;
    case "login-cancel": result = await admin.cancelLogin(); break;
    // `accounts` is a chosen set, `account` the single row's own button. Both
    // go to shareAccounts, which treats one account as a bundle of one so the
    // two entry points cannot drift into two envelope shapes.
    case "share":        result = await admin.shareAccounts(parsed.accounts ?? parsed.account); break;
    // `only` names one account inside the pasted bundle, and is the only way
    // `force` is honoured at all - see importAccount for why the pair is
    // required rather than the flag alone.
    case "import": {
      const out = await admin.importAccount(parsed.blob, {
        force: parsed.force === true,
        only: parsed.only ?? null,
        collect: !CHECKS_IMPORTS,
      });
      // Checked the way a LAN round's arrivals are (#1244): `cswap import`
      // exiting 0 on a Mac is not proof this process can read what it wrote.
      result = out?.ok ? { ...out, results: await admin.checkImportResults(out.results) } : out;
      break;
    }
    // #2184. Removing the ACTIVE account leaves Claude Code signed in as it;
    // when that login is the expired one, a working account takes over after.
    case "remove":       result = await removeAccount(admin, parsed.account); break;
    // #721. Re-captures the active slot's credentials in place; see
    // recaptureActive for why this is not a login and cannot become one.
    case "recapture":    result = await admin.recaptureActive(); break;
    case "alias":        result = await admin.setAlias(parsed.account, parsed.alias); break;
    case "move":         result = await admin.moveAccount(parsed.account, parsed.slot); break;
    // #1893. Touches prefs.json, never the store: "Not now" on a re-sign-in
    // prompt, remembered for that incident.
    case "reauth-later": result = await dismissReauth(parsed.incidents); break;
    default: return send(res, 400, { ok: false, reason: "unknown_action" });
  }
  send(res, result.ok ? 200 : 400, result);
}

export function cswapAutoModule() {
  return import(pathToFileURL(join(PKG_ROOT, "src/server/cswap-auto.mjs")).href);
}

export async function handleCswapAuto(req, res) {
  const { autoStatus } = await cswapAutoModule();
  send(res, 200, await autoStatus());
}

/**
 * One POST for every auto-switch control, keyed by `action`. Each one can move
 * the user's live Claude account or change when it moves, so nothing here is
 * reachable by GET.
 */
export async function handleCswapAutoAction(req, res) {
  const mod = await cswapAutoModule();
  const body = await readBody(req, res).catch(() => null);
  let parsed = null;
  try { parsed = JSON.parse(body ?? ""); } catch { /* handled below */ }
  if (!parsed || typeof parsed !== "object") return send(res, 400, { ok: false, reason: "bad_request" });

  let result;
  switch (parsed.action) {
    case "enable":
      result = await mod.setAutoEnabled(parsed.enabled === true);
      break;
    case "setting":
      result = await mod.setCswapConfig(String(parsed.key ?? ""), parsed.value);
      break;
    case "account":
      result = await mod.setAccountEnabled(parsed.account, parsed.enabled === true);
      break;
    case "next":
      result = await mod.setNextChoice(parsed.value);
      break;
    case "home":
      result = await mod.setHomeAccount(parsed.account ?? null);
      break;
    default:
      return send(res, 400, { ok: false, reason: "unknown_action" });
  }
  send(res, result.ok ? 200 : 400, result);
}
