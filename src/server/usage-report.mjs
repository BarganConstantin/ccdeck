// A usage and cost report as Markdown, for pasting into an agent that is asked
// where the tokens go. One pure function, `buildUsageReport`, shared by the
// route behind the Usage panel's "Copy usage report" and by `ccdeck usage --md`.
//
// WHAT IT READS. ccusage's answer for the period (days, sessions, totals — the
// same body /api/ccusage serves, so the figures are the panel's own, priced by
// ccusage's rate table), the sessions this deck has heard from (for a project
// name and a start time, which ccusage's session rows do not carry), and the
// accounts' quota lanes.
//
// WHAT IT NEVER WRITES. No prompt, reply or file content (none is read), no
// token or key, no email address, no account name, and no path: a project is
// its folder's name, and any home directory that still shows up in a string is
// written as `~`. `scrub` is the last pass over every line, so a name somebody
// chose cannot carry what the structure above kept out.

const TRAILING_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /[^\s@<>()[\]"',;|]+@[^\s@<>()[\]"',;|]+\.[^\s@<>()[\]"',;|]+/g;
const SECRET = /\b(?:sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})/g;

/** The most days a report covers, and the default. */
export const REPORT_MAX_DAYS = 365;
export const REPORT_DEFAULT_DAYS = 7;
/** How many sessions the report names. */
export const TOP_SESSIONS = 10;
/** What the sessions this deck has not heard from are filed under. */
export const UNKNOWN_PROJECT = "(unknown project)";

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v) => (typeof v === "string" ? v : "");

/** A whole number of days in 1..REPORT_MAX_DAYS, or the default. */
export function reportDays(raw) {
  if (raw === undefined || raw === null || raw === "") return REPORT_DEFAULT_DAYS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > REPORT_MAX_DAYS) return null;
  return n;
}

/** The text with the home directory written as `~`, email addresses and
 *  key-shaped strings left out. */
export function scrub(text, home) {
  let out = String(text ?? "");
  const h = str(home).replace(/[\\/]+$/, "");
  if (h.length > 1) {
    const bare = h.replace(/\\/g, "/");
    for (const variant of new Set([h, bare])) out = out.split(variant).join("~");
  }
  return out.replace(EMAIL, "[email]").replace(SECRET, "[secret]");
}

/** A project's folder name: the last part of its path, `~` for home itself. */
export function projectName(cwd, home) {
  const path = str(cwd).trim();
  if (!path) return null;
  const clean = (p) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const h = clean(str(home));
  if (h && clean(path) === h) return "~";
  const last = clean(path).split("/").filter(Boolean).pop();
  return last || null;
}

export function fmtTokens(raw) {
  const n = Math.round(num(raw));
  if (n < 1000) return `${n}`;
  if (n < 1_000_000 && Number((n / 1000).toFixed(1)) < 1000) return `${(n / 1000).toFixed(1)}k`;
  if (n < 1_000_000_000 && Number((n / 1e6).toFixed(2)) < 1000) return `${(n / 1e6).toFixed(2)}M`;
  return `${(n / 1e9).toFixed(2)}B`;
}

export function fmtUsd(raw) {
  const usd = num(raw);
  if (usd <= 0) return "$0.00";
  if (usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}

const cell = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\|/g, "\\|").replace(/`/g, "'").trim() || "-";

/** `text` is how many leading columns are words (left-aligned); the rest are figures. */
const table = (head, rows, text = 1) => [
  `| ${head.join(" | ")} |`,
  `|${head.map((_, i) => (i < text ? "---" : "---:")).join("|")}|`,
  ...rows.map(r => `| ${r.map(cell).join(" | ")} |`),
];

const stamp = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : null);

export function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const m = Math.round(ms / 60_000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** The session uuid at the end of a ccusage `period` (a Codex row's is a path). */
const sessionIdOf = (period) => TRAILING_UUID.exec(period)?.[0] ?? period;

function dayRows(range) {
  const days = Array.isArray(range?.days) ? range.days : [];
  return days.filter(d => d && typeof d === "object" && str(d.period)).map(d => ({
    day: str(d.period),
    input: num(d.inputTokens), output: num(d.outputTokens),
    cacheRead: num(d.cacheReadTokens), cacheWrite: num(d.cacheCreationTokens),
    cost: num(d.totalCost),
  })).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

function modelRows(range) {
  const by = new Map();
  for (const d of Array.isArray(range?.days) ? range.days : []) {
    for (const b of Array.isArray(d?.modelBreakdowns) ? d.modelBreakdowns : []) {
      const name = str(b?.modelName);
      if (!name) continue;
      const r = by.get(name) ?? { model: name, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: false };
      r.input += num(b.inputTokens); r.output += num(b.outputTokens);
      r.cacheRead += num(b.cacheReadTokens); r.cacheWrite += num(b.cacheCreationTokens);
      r.cost += num(b.cost);
      if (b.missingPricing === true) r.unpriced = true;
      by.set(name, r);
    }
  }
  return [...by.values()].sort((a, b) => b.cost - a.cost || (b.input + b.output) - (a.input + a.output));
}

function sessionRows(range, known, home) {
  const raw = Array.isArray(range?.sessions) ? range.sessions : [];
  const rows = [];
  for (const s of raw) {
    const period = str(s?.period);
    if (!period) continue;
    const id = sessionIdOf(period);
    const heard = known.get(id);
    const last = Date.parse(str(s?.metadata?.lastActivity));
    const first = Date.parse(str(s?.metadata?.firstActivity));
    const startMs = Number.isFinite(heard?.startedAt) ? heard.startedAt : Number.isFinite(first) ? first : null;
    const endMs = Math.max(Number.isFinite(last) ? last : -Infinity, Number.isFinite(heard?.lastEventAt) ? heard.lastEventAt : -Infinity);
    rows.push({
      id,
      project: projectName(heard?.cwd, home) ?? (str(heard?.project) || null),
      agent: str(s?.agent) || str(heard?.provider) || "claude",
      cost: num(s?.totalCost),
      tokens: num(s?.totalTokens),
      models: Array.isArray(s?.modelsUsed) ? s.modelsUsed.map(str).filter(Boolean) : [],
      startMs,
      durationMs: startMs !== null && Number.isFinite(endMs) ? endMs - startMs : null,
    });
  }
  return rows.sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
}

function limitLines(accounts, now) {
  const list = Array.isArray(accounts) ? accounts : [];
  const lines = [];
  for (const a of list) {
    if (!a || a.disabled === true) continue;
    const lanes = Array.isArray(a.lanes) ? a.lanes.filter(l => l && Number.isFinite(l.pct)) : [];
    const name = `Account ${Number.isInteger(a.num) ? a.num : lines.length + 1}${a.active ? " (active)" : ""}`;
    if (!lanes.length) {
      lines.push(`- ${name}: no reading${a.error ? " (the last read failed)" : ""}`);
      continue;
    }
    const parts = lanes.map(l => {
      const left = Number.isFinite(l.resetAt) ? l.resetAt * 1000 - now : NaN;
      const reset = left > 0 ? `, resets in ${fmtDuration(left)}` : "";
      return `${str(l.label) || str(l.id) || "limit"} ${Math.round(l.pct)}% used${reset}`;
    });
    lines.push(`- ${name}: ${parts.join("; ")}${a.stale ? " (reading is old)" : ""}`);
  }
  return lines;
}

/**
 * The report.
 *
 * @param {object} input
 * @param {object} input.range     ccusage's body for the period: { days, sessions, totals }.
 * @param {number} input.days      How many days the period covers.
 * @param {number} [input.now]     Epoch ms; what "generated" and the resets are read against.
 * @param {string} [input.version] This ccdeck's version.
 * @param {string} [input.home]    The home directory, written as `~` wherever it appears.
 * @param {Array}  [input.sessions] Rows of summarizeSessions: { id, cwd, startedAt, lastEventAt, provider }.
 * @param {Array}  [input.accounts] The Claude roster: { num, active, lanes: [{ label, pct, resetAt }] }.
 * @returns {string} Markdown.
 */
export function buildUsageReport({ range, days = REPORT_DEFAULT_DAYS, now = Date.now(), version = "", home = "", sessions = [], accounts = [] } = {}) {
  const known = new Map();
  for (const s of Array.isArray(sessions) ? sessions : []) if (s && typeof s.id === "string") known.set(s.id, s);

  const perDay = dayRows(range);
  const perModel = modelRows(range);
  const perSession = sessionRows(range, known, home);

  const t = range?.totals && typeof range.totals === "object" ? range.totals : null;
  const sum = (pick) => perDay.reduce((n, d) => n + pick(d), 0);
  const totals = {
    input: t ? num(t.inputTokens) : sum(d => d.input),
    output: t ? num(t.outputTokens) : sum(d => d.output),
    cacheRead: t ? num(t.cacheReadTokens) : sum(d => d.cacheRead),
    cacheWrite: t ? num(t.cacheCreationTokens) : sum(d => d.cacheWrite),
    cost: t ? num(t.totalCost) : sum(d => d.cost),
  };

  const first = perDay[0]?.day;
  const last = perDay.at(-1)?.day;
  const period = first && last ? `${first} to ${last}` : `the last ${days} day${days === 1 ? "" : "s"}`;
  const out = [];
  out.push("# ccdeck usage report", "");
  out.push(`Period: last ${days} day${days === 1 ? "" : "s"} (${period}) | ccdeck ${version || "unknown"} | generated ${stamp(now)} UTC | times are UTC | costs in USD, priced by ccusage`, "");

  out.push("## Totals", "");
  out.push(...table(["Input", "Output", "Cache read", "Cache write", "Cost"],
    [[fmtTokens(totals.input), fmtTokens(totals.output), fmtTokens(totals.cacheRead), fmtTokens(totals.cacheWrite), fmtUsd(totals.cost)]]), "");

  out.push("## Per day", "");
  out.push(...(perDay.length
    ? table(["Day", "Input", "Output", "Cache read", "Cache write", "Cost"],
      perDay.map(d => [d.day, fmtTokens(d.input), fmtTokens(d.output), fmtTokens(d.cacheRead), fmtTokens(d.cacheWrite), fmtUsd(d.cost)]))
    : ["No usage in this period."]), "");

  const byProject = new Map();
  for (const s of perSession) {
    const name = s.project ?? UNKNOWN_PROJECT;
    const p = byProject.get(name) ?? { project: name, sessions: 0, tokens: 0, cost: 0 };
    p.sessions += 1; p.tokens += s.tokens; p.cost += s.cost;
    byProject.set(name, p);
  }
  const projects = [...byProject.values()].sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
  out.push("## Per project", "");
  out.push(...(projects.length
    ? [...table(["Project", "Sessions", "Tokens", "Cost"], projects.map(p => [p.project, String(p.sessions), fmtTokens(p.tokens), fmtUsd(p.cost)])),
      "", `Folder names only. Sessions this deck has not heard from have no project name and are grouped as "${UNKNOWN_PROJECT}".`]
    : ["No sessions in this period."]), "");

  out.push("## Per model", "");
  out.push(...(perModel.length
    ? table(["Model", "Input", "Output", "Cache read", "Cache write", "Cost"],
      perModel.map(m => [m.model, fmtTokens(m.input), fmtTokens(m.output), fmtTokens(m.cacheRead), fmtTokens(m.cacheWrite), m.unpriced ? `${fmtUsd(m.cost)} (not priced)` : fmtUsd(m.cost)]))
    : ["No model data in this period."]), "");

  const top = perSession.slice(0, TOP_SESSIONS);
  out.push(`## Top ${TOP_SESSIONS} sessions by cost`, "");
  out.push(...(top.length
    ? [...table(["Project", "CLI", "Session", "Started (UTC)", "Duration", "Tokens", "Cost"],
      top.map(s => [s.project ?? UNKNOWN_PROJECT, s.agent, s.id.slice(0, 8), stamp(s.startMs), fmtDuration(s.durationMs), fmtTokens(s.tokens), fmtUsd(s.cost)]), 4),
      "", "`-` means this deck has not heard from the session, so its start is unknown."]
    : ["No sessions in this period."]), "");

  const limits = limitLines(accounts, now);
  out.push("## Account limits now", "");
  out.push(...(limits.length ? limits : ["Not known."]), "");

  out.push("## How to use this", "");
  out.push("Paste this report to your agent and ask: \"Where can I save tokens? Look at the biggest projects, models and sessions, and the cache numbers.\"");

  return `${scrub(out.join("\n"), home)}\n`;
}
