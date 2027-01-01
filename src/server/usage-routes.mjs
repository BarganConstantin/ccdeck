// The usage panel's reads: Claude's quota windows, Codex's quota and usage,
// ccusage's daily history, and what the providers' status pages say (#1311).
//
// These lived in src/server/index.mjs after the shutdown route, and each is the
// same few lines: read `?refresh=1`, import the module that does the work,
// hand the flag on, and answer with what comes back. What bounds a forced read
// is those modules' business — codex-usage-forced-read-guard.test.ts keeps the
// census of it there — and each is imported lazily by the package-root URL
// PINNED_MODULES loads. The one rule decided here is isCliDate, because this is
// where a string somebody else chose enters on its way to a child's argv.
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deckProviders } from "./deck-scope.mjs";
import { send } from "./http-io.mjs";
import { quotaHistoryReport } from "./quota-history.mjs";
import { quotaClosesReport } from "./quota-closes.mjs";
import { validSessionLookup } from "./ccusage-session.mjs";
import { homedir } from "node:os";
import { eventsSince } from "./event-ring.mjs";
import { withKeptEnrichment } from "./evicted-enrichment.mjs";
import { RUNNING_VERSION } from "./running-version.mjs";
import { buildUsageReport, reportDays } from "./usage-report.mjs";
import { summarizeSessions } from "./session-summary.mjs";

// Resolved the way pinned-build.mjs resolves it, from a file in the same
// directory, so every lazy import below is the URL the pin has already evaluated.
const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * WITH A DEADLINE OF ITS OWN (#1011). Source 3 is `claude --print /usage`, and
 * its cost is the sum of three spawns under a 15-second timeout with two
 * 1.2-second sleeps between them — 47.4 seconds, measured — which nothing here
 * had ever added up. The budget is quota.mjs's, because the "not yet" answer it
 * expires into is made of that module's own last-known-good reading; the read
 * carries on behind it and publishes for the next poll.
 */
export async function handleQuota(req, res) {
  const { fetchClaudeQuota, withClaudePlan, QUOTA_DEADLINE_MS } = await import(
    pathToFileURL(join(PKG_ROOT, "src/server/quota.mjs")).href
  );
  const url = new URL(req.url, "http://localhost");
  const force = url.searchParams.get("refresh") === "1";
  const quota = await fetchClaudeQuota({ force, deadlineMs: QUOTA_DEADLINE_MS });
  send(res, 200, await withClaudePlan(quota));
}

export async function handleCodexUsage(req, res) {
  const { fetchCodexUsage } = await import(
    pathToFileURL(join(PKG_ROOT, "src/server/codex-usage.mjs")).href
  );
  const url = new URL(req.url, "http://localhost");
  const force = url.searchParams.get("refresh") === "1";
  const usage = await fetchCodexUsage({ force });
  send(res, 200, usage);
}

export async function handleCodexQuota(req, res) {
  const { fetchCodexQuota } = await import(
    pathToFileURL(join(PKG_ROOT, "src/server/codex-quota.mjs")).href
  );
  const url = new URL(req.url, "http://localhost");
  const force = url.searchParams.get("refresh") === "1";
  const quota = await fetchCodexQuota({ force, enableNative: true });
  send(res, 200, quota);
}

/**
 * One line per watched CLI: whether its provider's status page reports an
 * incident. Never a 500 for an unreachable page — provider-status.mjs files
 * that as "unknown" — and no `?refresh=1`: the page's own cadence is the only
 * one there is, so a button held down cannot turn into a poll of someone
 * else's server.
 */
export async function handleProviderStatus(req, res) {
  const { providerStatusReport } = await import(
    pathToFileURL(join(PKG_ROOT, "src/server/provider-status.mjs")).href
  );
  send(res, 200, await providerStatusReport({ providers: deckProviders() }));
}

/**
 * ccusage's `--since`/`--until` grammar: a `YYYYMMDD` calendar date, or nothing
 * at all — an absent parameter lets ccusage.mjs pick the default 30-day range.
 *
 * Eight digits is a shape, not a calendar, and deliberately so. What this gate
 * is for is keeping anything that is not a date out of a child process's
 * argument vector; `99999999` is exactly as inert an argument as `20260101`,
 * and whether a date outside the logs means an empty chart is ccusage's
 * question to answer rather than the deck's to guess at.
 */
export const isCliDate = (v) => v === undefined || /^\d{8}$/.test(v);

export async function handleCcusage(req, res) {
  const url = new URL(req.url, "http://localhost");
  const force = url.searchParams.get("refresh") === "1";
  // The panel's timed ask, which the server may answer from an older reading
  // when the last run was dear (CCD-59, pollFreshFor in ccusage.mjs).
  const poll = url.searchParams.get("poll") === "1";
  const since = url.searchParams.get("since") || undefined;
  const until = url.searchParams.get("until") || undefined;
  // Refused here, at the boundary, because this is where a string chosen by
  // someone else enters: /api/ccusage is a GET, so it needs no CORS, no
  // preflight and no ability to read the response — any page the user has open
  // can fire it at the loopback port — and both values end up in the argv of a
  // spawned CLI. The spawn no longer goes through a shell (see ccusage.mjs), so
  // this is the second lock rather than the only one, and it is the one that
  // keeps the pair honest if a shell is ever reintroduced downstream.
  if (!isCliDate(since) || !isCliDate(until)) {
    return send(res, 400, {
      ok: false,
      reason: "bad_range",
      error: "since and until must be YYYYMMDD dates, e.g. 20260101",
    });
  }
  const { fetchCcusageDaily } = await import(
    pathToFileURL(join(PKG_ROOT, "src/server/ccusage.mjs")).href
  );
  const data = await fetchCcusageDaily({ since, until, force, poll });
  send(res, 200, data);
}

export async function handleCcusageSession(req, res) {
  const url = new URL(req.url, "http://localhost");
  const agent = url.searchParams.get("agent");
  const sessionId = url.searchParams.get("id");
  const speed = url.searchParams.get("speed") ?? "auto";
  if (!validSessionLookup(agent, sessionId, speed)) {
    return send(res, 400, { ok: false, reason: "bad_session", error: "Invalid session lookup." });
  }
  const { fetchCcusageSession } = await import(pathToFileURL(join(PKG_ROOT, "src/server/ccusage.mjs")).href);
  send(res, 200, await fetchCcusageSession({ agent, sessionId, speed, force: url.searchParams.get("refresh") === "1" }));
}

/** A local history read; never fetches provider quota. */
export async function handleQuotaHistory(req, res) {
  const url = new URL(req.url, "http://localhost");
  const provider = url.searchParams.get("provider");
  const account = url.searchParams.get("account");
  if (!["claude", "codex"].includes(provider) || !/^[a-f0-9]{64}$/.test(account ?? "")) {
    return send(res, 400, { ok: false, reason: "bad_history_scope" });
  }
  send(res, 200, await quotaHistoryReport(provider, account));
}

/** How full each of an account's windows was at its reset; never fetches. */
export async function handleQuotaCloses(req, res) {
  const url = new URL(req.url, "http://localhost");
  const provider = url.searchParams.get("provider");
  const account = url.searchParams.get("account");
  if (!["claude", "codex"].includes(provider) || !/^[a-f0-9]{64}$/.test(account ?? "")) {
    return send(res, 400, { ok: false, reason: "bad_closes_scope" });
  }
  send(res, 200, await quotaClosesReport(provider, account));
}

/**
 * The usage report (usage-report.mjs) for the last `days` days, as the
 * Markdown the Usage panel copies and `ccdeck usage --md` prints: ccusage's
 * figures, the project names this deck's sessions carry, and the active
 * accounts' quota lanes. `{ ok: false, reason, error }` when ccusage cannot
 * answer — a report with no figures in it would read as "you spent nothing".
 *
 * `envelopes` is the event ring, or nothing for the CLI with no deck running,
 * which then has no project names to add and says so in the report.
 */
export async function usageReportFor({ days, envelopes = [], now = Date.now(), home = homedir() } = {}) {
  const { fetchCcusageDaily, defaultCcusageSince } = await import(
    pathToFileURL(join(PKG_ROOT, "src/server/ccusage.mjs")).href
  );
  // The last `days` LOCAL calendar days, today included: the same window
  // presetSince gives the page's own range buttons.
  const range = await fetchCcusageDaily({ since: defaultCcusageSince(new Date(now), days - 1) });
  if (!range?.ok) return { ok: false, reason: range?.reason ?? "run_failed", error: String(range?.error ?? "ccusage did not answer").slice(0, 300) };
  let accounts = [];
  try {
    const { fetchClaudeAccounts } = await import(pathToFileURL(join(PKG_ROOT, "src/server/claude-accounts.mjs")).href);
    const roster = await fetchClaudeAccounts();
    if (roster?.ok && Array.isArray(roster.accounts)) accounts = roster.accounts;
  } catch { /* limits are optional: the report says "Not known" */ }
  let sessions = [];
  try { sessions = summarizeSessions(envelopes, { now }).map(s => ({ ...s, id: s.id })); } catch { /* names are optional */ }
  const markdown = buildUsageReport({ range, days, now, version: RUNNING_VERSION ?? "", home, sessions, accounts });
  return { ok: true, days, markdown, generatedAt: now };
}

export async function handleUsageReport(req, res) {
  const url = new URL(req.url, "http://localhost");
  const days = reportDays(url.searchParams.get("days") ?? undefined);
  if (days === null) {
    return send(res, 400, { ok: false, reason: "bad_days", error: "days must be a whole number from 1 to 365" });
  }
  send(res, 200, await usageReportFor({ days, envelopes: withKeptEnrichment(eventsSince(0)) }));
}
