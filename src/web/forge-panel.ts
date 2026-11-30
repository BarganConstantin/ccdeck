// What the GitHub and GitLab panels know besides the drawing (#2179).
//
// The panels copy screens a GitLab user already works in: a project's Branches
// page, the Merge requests dashboard, a merge request's own page. This file is
// the part of that which is not layout — how a read is asked for and kept,
// what each state is called on screen, how a list splits into the groups those
// screens show — so the components stay drawing and the rules stay testable.
//
// ONE READ, KEPT. A panel asks the deck (/api/integrations/<kind>/<connId>/
// <read>), and the answer is kept for this page's life keyed by that address.
// Opening the panel again draws what was kept at once and asks again when
// it is older than FRESH_MS, and an open panel asks again on a timer while the
// tab is visible (integrations/live-refresh.ts); a refresh that fails keeps the last answer on
// screen and marks it stale, because a list that vanishes when the network
// blinks is worse than one that says it is a few minutes old.
//
// EVERY STATE GETS A MARK AND A WORD (DESIGN.md): a pipeline is never only a
// colour.
import type {
  CiState, ForgeBranch, ForgeChange, ForgeErrorInfo, ForgeErrorKind, ForgeKind, ChangeFilter, ChangeState,
} from "./forge-types";
import { forgeWords } from "./forge-types";
import { integrationText } from "./integrations/server-text";
import { OPEN_REFRESH_AFTER_MS } from "./integrations/live-refresh";
import { currentLanguage, t as tGlobal, type TFunction } from "./i18n";

/** How long an answer is fresh enough to draw without asking again: opening
 *  a panel, or a tab or project inside it, reads again past this. */
export const FRESH_MS = OPEN_REFRESH_AFTER_MS;

/** The integrations host's fetch for one connection: it prefixes
 *  /api/integrations/<kind>/<connId>/ to the path it is given (#2178). */
export type ForgeApi = (path: string, init?: RequestInit) => Promise<Response>;

/** The host's per-connection preference store (#2178). */
export interface ForgePrefs {
  read<T>(key: string, check: (v: unknown) => v is T): T | undefined;
  write(key: string, value: unknown): void;
}

/** One read's path below the connection, with its query; empty values are
 *  left out so a default stays the server's. */
export function forgeReadPath(read: string, params: Record<string, string | number | null | undefined> = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") q.set(k, String(v));
  const query = q.toString();
  return `${read}${query ? `?${query}` : ""}`;
}

/** A read that failed: the forge's own failure, or the deck's. */
export class ForgeReadError extends Error {
  constructor(readonly info: ForgeErrorInfo) {
    super(info.message);
    this.name = "ForgeReadError";
  }
}

/** Ask the deck for one read. Every integration fails in one envelope,
 *  { ok: false, error: { kind, message, … } }; an answer without it (a deck
 *  that is restarting, a proxy's page) is reported as the deck's. */
export async function fetchForge<T>(api: ForgeApi, path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await api(path, { signal, headers: { accept: "application/json" } });
  } catch (err) {
    if ((err as Error)?.name === "AbortError") throw err;
    throw new ForgeReadError({ kind: "unreachable", message: tGlobal("forge.err.noAnswer") });
  }
  let body: { ok?: boolean; data?: T; error?: ForgeErrorInfo | string } | null = null;
  try { body = await res.json(); } catch { /* handled below */ }
  if (res.ok && body?.ok) return body.data as T;
  const error = body?.error;
  if (error && typeof error === "object" && typeof error.kind === "string") throw new ForgeReadError({ ...error, message: integrationText(error.message) });
  throw new ForgeReadError({
    kind: "upstream",
    message: typeof error === "string" ? integrationText(error) : tGlobal("forge.err.deckAnswered", { status: res.status }),
    status: res.status,
  });
}

export interface Kept<T> {
  data: T | null;
  /** When the forge last ANSWERED this read (epoch ms), null if never. */
  loadedAt: number | null;
  error: ForgeErrorInfo | null;
}

const kept = new Map<string, Kept<unknown>>();
const KEEP_MAX = 200;

export function keptRead<T>(url: string): Kept<T> {
  return (kept.get(url) as Kept<T> | undefined) ?? { data: null, loadedAt: null, error: null };
}

export function keepRead<T>(url: string, entry: Kept<T>): void {
  kept.delete(url);
  kept.set(url, entry);
  while (kept.size > KEEP_MAX) kept.delete(kept.keys().next().value as string);
}

/** Whether a kept read should be asked again now. */
export function readDue(entry: Kept<unknown>, now: number, force = false): boolean {
  return force || entry.loadedAt == null || now - entry.loadedAt >= FRESH_MS;
}

/** A kept answer whose latest refresh failed: still drawn, marked stale. */
export function isStale(entry: Kept<unknown>): boolean {
  return entry.data != null && entry.error != null;
}

// ── words ────────────────────────────────────────────────────────────────

/** The panel's state marks, each a small drawing of its own (ForgeGlyphs.tsx)
 *  rather than a character, so it keeps its shape on every system's fonts.
 *  A run's states are a ring with a sign in it; the others stand alone:
 *  approved is a bare check where passed is a ringed one, and commented is a
 *  speech bubble, never "…", which reads as text cut short. */
export const GLYPHS = [
  // a run (pipeline, job, workflow, check) and an issue closed as done
  "passed", "done", "failed", "running", "pending", "canceled", "skipped", "manual", "none", "warning",
  // a change or an issue
  "open", "draft", "merged", "closed",
  // a review, and a thread
  "approved", "resolved", "changes-requested", "commented", "review-pending",
  // an annotation's notice, and a link to the change a pipeline ran for
  "info", "linked",
] as const;
export type GlyphName = (typeof GLYPHS)[number];

export interface Mark {
  /** The drawn mark (ForgeGlyphs.tsx); the word always stands beside it. */
  mark: GlyphName;
  word: string;
  /** The tone class: ok, bad, busy, warn, idle. */
  tone: "ok" | "bad" | "busy" | "warn" | "idle";
}

const CI_MARKS: Record<CiState, Mark> = {
  success: { mark: "passed", word: "passed", tone: "ok" },
  failed: { mark: "failed", word: "failed", tone: "bad" },
  running: { mark: "running", word: "running", tone: "busy" },
  pending: { mark: "pending", word: "pending", tone: "busy" },
  canceled: { mark: "canceled", word: "canceled", tone: "idle" },
  skipped: { mark: "skipped", word: "skipped", tone: "idle" },
  manual: { mark: "manual", word: "manual", tone: "idle" },
  none: { mark: "none", word: "no pipeline", tone: "idle" },
};

/** The English word of each mark and the catalog key that says it in the
 *  language on show. A mark keeps its English word (tests and callers match on
 *  it); the screen draws markWord(). */
const MARK_KEYS: Record<string, string> = {
  passed: "forge.mark.passed", failed: "forge.mark.failed", running: "forge.mark.running", pending: "forge.mark.pending",
  canceled: "forge.mark.canceled", skipped: "forge.mark.skipped", manual: "forge.mark.manual", "no pipeline": "forge.mark.none",
  "passed with warnings": "forge.mark.passedWarnings",
  Open: "forge.mark.open", Draft: "forge.mark.draft", Merged: "forge.mark.merged", Closed: "forge.mark.closed",
  Approved: "forge.mark.approvedBadge", "Not planned": "forge.mark.notPlanned", Duplicate: "forge.mark.duplicate",
  "Closed · not planned": "forge.mark.closedNotPlanned", "Closed · duplicate": "forge.mark.closedDuplicate",
  approved: "forge.mark.approved", "changes requested": "forge.mark.changesRequested", commented: "forge.mark.commented",
  "review pending": "forge.mark.reviewPending", "approval required": "forge.mark.approvalRequired",
  "All threads resolved": "forge.mark.allResolved", open: "forge.mark.openLc", closed: "forge.mark.closedLc",
  failure: "forge.mark.failure", warning: "forge.mark.warning", notice: "forge.mark.notice",
};

/** The word of a mark in the language on show; a word the table does not know
 *  (already in the language, like a forge's own noun) is returned as it is. */
export function markWord(mark: Pick<Mark, "word">, t: TFunction = tGlobal): string {
  const key = MARK_KEYS[mark.word];
  return key ? t(key) : mark.word;
}

export function ciMark(state: CiState | null | undefined): Mark {
  return CI_MARKS[state ?? "none"] ?? CI_MARKS.none;
}

/** The badge a change carries on a branch row or in a list: Draft, Approved,
 *  Merged, Closed or Open, in that order of what matters. */
export function changeBadge(c: { state: ChangeState; draft: boolean; approved: boolean }): Mark {
  if (c.state === "merged") return { mark: "merged", word: "Merged", tone: "ok" };
  if (c.state === "closed") return { mark: "closed", word: "Closed", tone: "idle" };
  if (c.draft) return { mark: "draft", word: "Draft", tone: "idle" };
  if (c.approved) return { mark: "approved", word: "Approved", tone: "ok" };
  return { mark: "open", word: "Open", tone: "busy" };
}

export function reviewerMark(state: "approved" | "changes_requested" | "commented" | "pending"): Mark {
  switch (state) {
    case "approved": return { mark: "approved", word: "approved", tone: "ok" };
    case "changes_requested": return { mark: "changes-requested", word: "changes requested", tone: "bad" };
    case "commented": return { mark: "commented", word: "commented", tone: "idle" };
    default: return { mark: "review-pending", word: "review pending", tone: "idle" };
  }
}

/** Whether `user` is the reader: the account this connection reads as. A
 *  login is matched without regard to case, as both forges match it. */
export function isReader(user: { login: string } | null | undefined, account: { login: string } | null | undefined): boolean {
  const me = account?.login.trim().toLowerCase();
  return !!me && !!user && user.login.trim().toLowerCase() === me;
}

/** Ahead/behind as GitLab's Branches page writes it: past 999 it is "999+". */
export function divergeCount(n: number | null): string {
  if (n == null) return "–";
  return n >= 1000 ? "999+" : String(n);
}

/** A run's length as a person says it: "45s", "3m 12s", "1h 04m". */
export function durationWords(sec: number | null, t: TFunction = tGlobal): string | null {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return null;
  const s = Math.round(sec);
  if (s < 60) return t("forge.dur.s", { s });
  if (s < 3600) return t("forge.dur.ms", { m: Math.floor(s / 60), s: String(s % 60).padStart(2, "0") });
  return t("forge.dur.hm", { h: Math.floor(s / 3600), m: String(Math.floor((s % 3600) / 60)).padStart(2, "0") });
}

export interface ErrorWords {
  title: string;
  detail: string;
  /** What the panel offers: send the user to the connection, or try again. */
  action: "connection" | "retry";
}

/** The sentence and the recovery for each failure, in the forge's own name.
 *  A detail that is the server's own text (a missing scope, an upstream
 *  message) is kept as it arrived after the translated lead-in. */
export function forgeErrorWords(kind: ForgeKind, err: ForgeErrorInfo, now = Date.now(), t: TFunction = tGlobal): ErrorWords {
  const name = forgeWords[kind].name;
  const where = t("forge.settingsPath");
  const words: Record<ForgeErrorKind, ErrorWords> = {
    auth: { title: t("forge.err.auth.title", { name }), detail: t("forge.err.auth.detail", { where }), action: "connection" },
    expired: { title: t("forge.err.expired.title", { name }), detail: t("forge.err.expired.detail", { where }), action: "connection" },
    permission: { title: t("forge.err.permission.title"), detail: t("forge.err.permission.detail", { message: err.message, where }), action: "connection" },
    unreachable: { title: t("forge.err.unreachable.title", { name }), detail: t("forge.err.unreachable.detail"), action: "retry" },
    tls: { title: t("forge.err.tls.title", { name }), detail: t("forge.err.tls.detail"), action: "retry" },
    "rate-limit": {
      title: t("forge.err.rate.title", { name }),
      detail: err.retryAfter != null ? retryWords(err.retryAfter, now, t) : t("forge.err.rate.minute"),
      action: "retry",
    },
    incompatible: { title: t("forge.err.incompatible.title", { name }), detail: t("forge.err.incompatible.detail", { message: err.message, where }), action: "connection" },
    "not-found": { title: t("forge.err.notFound.title"), detail: t("forge.err.notFound.detail"), action: "retry" },
    upstream: { title: t("forge.err.upstream.title", { name }), detail: err.message, action: "retry" },
    invalid: { title: t("forge.err.invalid.title"), detail: err.message, action: "retry" },
    unavailable: { title: t("forge.err.unavailable.title", { name }), detail: t("forge.err.unavailable.detail"), action: "retry" },
  };
  return words[err.kind] ?? words.upstream;
}

function retryWords(seconds: number, now: number, t: TFunction): string {
  if (seconds < 60) return t("forge.err.rate.in", { s: Math.max(1, seconds) });
  const at = new Date(now + seconds * 1000);
  return t("forge.err.rate.after", { time: at.toLocaleTimeString(currentLanguage(), { hour: "2-digit", minute: "2-digit" }) });
}

// ── groups ───────────────────────────────────────────────────────────────

/** The Branches page's two groups, each in the order the forge gave. */
export function splitBranches(items: ForgeBranch[]): { active: ForgeBranch[]; stale: ForgeBranch[] } {
  const active: ForgeBranch[] = [];
  const stale: ForgeBranch[] = [];
  for (const b of items) (b.stale && !b.isDefault ? stale : active).push(b);
  return { active, stale };
}

/** Review requests split the way a reviewer reads them: still waiting on me,
 *  and already approved by me (folded). */
export function splitReviews(items: ForgeChange[]): { waiting: ForgeChange[]; approved: ForgeChange[] } {
  const waiting: ForgeChange[] = [];
  const approved: ForgeChange[] = [];
  for (const c of items) (c.approvedByMe ? approved : waiting).push(c);
  return { waiting, approved };
}

/** Keeps the rows whose key or title holds the query, case-insensitively —
 *  the panel's search over what is loaded. */
export function matchesQuery(row: { key?: string; title?: string; name?: string; number?: number }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [row.key, row.title, row.name, row.number != null ? String(row.number) : null]
    .filter((s): s is string => typeof s === "string")
    .join("\n")
    .toLowerCase();
  return q.replace(/^[#!]/, "").split(/\s+/).every(w => hay.includes(w));
}

/** Whether a query is a URL or a full key worth asking the forge to resolve. */
export function looksLikeRef(query: string): boolean {
  const q = query.trim();
  return /^https?:\/\/\S+\/(?:-\/)?(?:merge_requests|issues|pull)\/\d+/.test(q) || /^[\w.-]+(?:\/[\w.-]+)+[#!]\d+$/.test(q);
}

// ── what a panel remembers ───────────────────────────────────────────────

export type ForgeTab = "branches" | "changes" | "pipelines" | "issues";

export interface ForgeView {
  /** The project or repository; null is "All projects" where a tab allows it. */
  repo: string | null;
  tab: ForgeTab;
  filter: ChangeFilter;
  state: ChangeState;
  sort: "created" | "updated";
  issueState: "open" | "closed";
  /** Groups the user unfolded (stale branches, approved reviews…). */
  open: string[];
}

export const DEFAULT_VIEW: ForgeView = {
  repo: null, tab: "branches", filter: "all", state: "open", sort: "created", issueState: "open", open: [],
};

const TABS: ForgeTab[] = ["branches", "changes", "pipelines", "issues"];
/** The field the view is kept under in the host's per-connection prefs — a
 *  name inside that one stored object, not a storage key of its own. */
const VIEW_PREF = "view";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A panel's remembered view for one connection (the host scopes the store to
 *  it); anything unreadable falls back to the default, field by field. */
export function loadForgeView(prefs: ForgePrefs): ForgeView {
  return normaliseView(prefs.read(VIEW_PREF, isObject) ?? {});
}

export function saveForgeView(prefs: ForgePrefs, view: ForgeView): void {
  prefs.write(VIEW_PREF, view);
}

export function normaliseView(raw: Record<string, unknown>): ForgeView {
  const pick = <T,>(v: unknown, ok: readonly T[], d: T): T => (ok.includes(v as T) ? (v as T) : d);
  return {
    repo: typeof raw.repo === "string" && raw.repo.length <= 255 ? raw.repo : null,
    tab: pick(raw.tab, TABS, DEFAULT_VIEW.tab),
    filter: pick(raw.filter, ["all", "mine", "review"] as const, DEFAULT_VIEW.filter),
    state: pick(raw.state, ["open", "merged", "closed"] as const, DEFAULT_VIEW.state),
    sort: pick(raw.sort, ["created", "updated"] as const, DEFAULT_VIEW.sort),
    issueState: pick(raw.issueState, ["open", "closed"] as const, DEFAULT_VIEW.issueState),
    open: Array.isArray(raw.open) ? raw.open.filter((s): s is string => typeof s === "string").slice(0, 20) : [],
  };
}

/** Where focus goes when the chosen item changes. Closing a page hands it back
 *  to the row the page was opened from. Opening one moves it onto the new page
 *  when the control that was pressed is no longer on screen — hidden under the
 *  drill-in screen, or on the page being replaced — and leaves it on the row
 *  otherwise, so the list stays walkable beside the page. */
export function focusAfterSelect(opening: boolean, fromList: boolean, narrow: boolean): "opener" | "page" | "stay" {
  if (!opening) return "opener";
  return narrow || !fromList ? "page" : "stay";
}

/** Where Up, Down, Home or End moves focus in a list of `count` rows from
 *  row `at`, or null for any other key, which is not the list's. Up on the
 *  first row and Down on the last stay put, as in GitLab's and GitHub's
 *  lists, rather than wrapping round. */
export function rowMove(key: string, at: number, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowDown": return Math.min(count - 1, at + 1);
    case "ArrowUp": return Math.max(0, at - 1);
    case "Home": return 0;
    case "End": return count - 1;
    default: return null;
  }
}

/** Which row holds a list's one Tab stop: the row last focused while it is
 *  still drawn, else the open item's row, else the first; -1 for no rows.
 *  `last` and `chosen` are -1 when there is none. */
export function rovingStop(count: number, last: number, chosen: number): number {
  if (count <= 0) return -1;
  if (last >= 0 && last < count) return last;
  if (chosen >= 0 && chosen < count) return chosen;
  return 0;
}

/** How far a strip that scrolls sideways (the tabs, a change's sections on
 *  a phone) must move so the chosen item is wholly in view, with `pad` to
 *  spare beyond it; 0 when it already is. Boxes in, a scroll delta out. */
export function stripScrollDelta(strip: { left: number; right: number }, item: { left: number; right: number }, pad = 8): number {
  if (item.left < strip.left) return item.left - strip.left - pad;
  if (item.right > strip.right) return item.right - strip.right + pad;
  return 0;
}

/** Tabs that read across projects when none is picked; the others need one. */
export function tabAllowsAllProjects(kind: ForgeKind, tab: ForgeTab): boolean {
  if (tab === "branches") return false;
  // GitHub's issues tab is a repository's issue list; GitLab's is "assigned to
  // me", which is across projects by nature.
  if (tab === "issues") return kind === "gitlab";
  return true;
}
