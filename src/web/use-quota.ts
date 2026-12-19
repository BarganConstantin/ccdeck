// The usage panel's three reads of quota: Claude's windows, Codex's lanes and
// credits, and the Codex token count from the rollout files on this disk.
//
// Lifted out of UsagePanel.tsx unchanged, with the shapes each route answers
// in. Each hook owns its poll and its setters; the panel gets back the latest
// answer and, from the two its ↻ presses, whether a forced read is out and the
// `refresh` that starts one. Each is switched off entirely on a deck that does
// not watch its CLI (#402), because /api/quota can spawn `claude --print
// /usage` and the Codex poll refreshes an OAuth token against OpenAI.
import { useEffect, useRef, useState } from "react";
import { selfPressAccepted } from "./panel-press";
import type { ResetCreditGroup, ResetCredits } from "./reset-credits";
import { onPageReturn, RETURN_ORDER } from "./page-return";

// ── Quota types ────────────────────────────────────────────────────────────
export interface QuotaData {
  ok: boolean;
  historyAccount?: string;
  session5hPct?: number;
  session5hReset?: string;
  session5hResetAt?: number;   // unix seconds
  session5hWindowSec?: number;
  /** Null, or absent from a CLI reading, when the source said nothing about
   *  the 7-day window — which is not 0%, and the bar says so (#1627). */
  week7dPct?: number | null;
  week7dReset?: string;
  week7dResetAt?: number;      // unix seconds
  week7dWindowSec?: number;
  weekSonnetPct?: number;
  weekOpusPct?: number;
  /** The signed-in account's plan ("max-20x", "pro"…) and its name as the
   *  section title prints it ("Max 20x"), as the Codex card has `plan` and
   *  `planLabel`. Absent when Claude Code's config does not say one, or the
   *  reading may be another account's. */
  plan?: string | null;
  planLabel?: string | null;
  source?: string;
  /** Why there is nothing to show, when `ok` is false. The server has always
   *  sent this and the panel used to drop it, so every failure printed the one
   *  sentence about running /usage — including on machines where that cannot
   *  help, because they have no subscription window to report. */
  reason?: string;
  fetchedAt?: number;
  /** The server is holding the last reading it has rather than a new one —
   *  over its own floor, through a 429 cooldown, or past the answer's deadline
   *  (quota.mjs). `fetchedAt` is still that reading's own time. The server has
   *  sent it all along; declared so the section can say it. */
  stale?: boolean;
  /** When the server will ask again after a 429, epoch ms. Sent beside `stale`
   *  (a held reading) or `reason: "rate_limited"` (none held). */
  retryAt?: number;
  /** The server has stopped asking about this account: Anthropic refused it
   *  for good. Sent beside `stale`, or with `reason: "blocked"`. It asks again
   *  once the account is switched or added again, or the deck restarts. */
  blocked?: boolean;
  /** The server paused reads after twenty 429s running. Sent beside `stale`, or
   *  with `reason: "paused"`; `retryAt` is when reads resume (an hour on). */
  paused?: boolean;

  // ─── Pay-as-you-go top-up, which the server has always sent ───────────────
  //
  // quota.mjs has computed and spread these four since the block was written,
  // and nothing on this side declared them, so `setQuota(await res.json())` —
  // `any` into a typed slot — dropped every one (#1046). A user on a plan with
  // extra usage credits enabled saw the 5h and 7d bars and no sign at all that
  // they were spending against a monthly top-up limit: the one number on this
  // panel with a hard financial edge.
  //
  // Shown as a proportion rather than an amount, deliberately. `used_credits`
  // and `monthly_limit` arrive in whatever unit the upstream API uses and this
  // deck has no way to confirm whether that is currency or cents; printing
  // "$3.40" off an unverified scale would be exactly the kind of confidently
  // wrong money figure the rest of this panel is careful not to produce. A
  // percentage of the limit is true in any unit; the currency code goes in the
  // label, so a reader who knows the scale knows which one they are reading.
  /** The plan has pay-as-you-go credits switched on. */
  extraEnabled?: boolean;
  /** Spent against the top-up this month, in the upstream's own unit. */
  extraUsedCredits?: number;
  /** The ceiling for the month, same unit. Absent means no ceiling was given. */
  extraMonthlyLimit?: number;
  /** ISO currency code, for the title. */
  extraCurrency?: string;

  /** Claude's saved limit resets — "Reset for free" in Claude's Settings →
   *  Usage — that can be spent now: one group per kind of reset (Fable, full,
   *  weekly, 5-hour, or not named), each with how many and when the first of
   *  them lapses (epoch milliseconds). A deck from before the kinds sends one
   *  total in the Codex card's shape instead, so this is read through
   *  resetCreditGroups. Absent whenever the server could not establish the
   *  inventory for this account — which is not the same as having none, and is
   *  why nothing is drawn for it. */
  resetCredits?: ResetCreditGroup[] | ResetCredits | null;
}

// ── Quota fetch hook ───────────────────────────────────────────────────────
const QUOTA_POLL_MS = 60_000;

/**
 * How long this side holds a /api/quota request open.
 *
 * The server now answers within a budget of its own (#1011), so on a deck this
 * page is talking to, this never fires. It is here for the deck this page is
 * talking to on a bad day: a bare `fetch(url)` has no deadline at all, and a
 * request nobody will ever answer is held until the tab is closed. What that
 * cost, measured before the server side was bounded, was a panel reading
 * "Checking…" for 47 seconds and one fewer socket in the browser's per-origin
 * pool for the whole of it — the pool is six, and the board's event stream
 * already holds one.
 *
 * Comfortably above the server's five seconds rather than near it: a deadline
 * that raced the answer would turn a slow-but-successful read into a failure,
 * which is the opposite of the point. This is the outer net, not the budget.
 */
const QUOTA_REQUEST_MS = 20_000;

/**
 * @param enabled whether this deck watches Claude Code at all. False stops the
 *   poll rather than only hiding its output: /api/quota is not a cheap read —
 *   it can spawn `claude --print /usage` — and a machine with no Claude Code
 *   would pay for that once a minute forever to render nothing.
 */
export function useQuota(enabled: boolean) {
  const [quota, setQuota] = useState<QuotaData | null>(null);
  const [loading, setLoading] = useState(false);
  const timerRef = useRef<number | null>(null);

  // The same fact as `loading`, readable without waiting for a render. The ↻
  // stays enabled while its own request is out (#620), so the second press
  // reaches here and this is what refuses it. Only forced reads take the lock:
  // the poll is not a press and must never be blocked by one.
  const busyRef = useRef(false);

  const fetch_ = async (forceRefresh = false) => {
    if (forceRefresh && !selfPressAccepted(busyRef.current)) return;
    if (forceRefresh) { busyRef.current = true; setLoading(true); }
    try {
      const url = forceRefresh ? "/api/quota?refresh=1" : "/api/quota";
      const res = await fetch(url, { signal: AbortSignal.timeout(QUOTA_REQUEST_MS) });
      if (res.ok) setQuota(await res.json());
    } catch { /* server unreachable, or a request that outlived its usefulness */ }
    finally { if (forceRefresh) { busyRef.current = false; setLoading(false); } }
  };

  useEffect(() => {
    if (!enabled) return;
    fetch_(true); // force on mount — avoids stale ok:false cache from prior run
    timerRef.current = window.setInterval(() => fetch_(false), QUOTA_POLL_MS);
    return () => { if (timerRef.current != null) window.clearInterval(timerRef.current); };
  }, [enabled]);

  const refresh = () => { if (enabled) fetch_(true); };
  return { quota, loading, refresh };
}

/** What the rail's usage meter holds: the last 5-hour reading the server
 *  answered with, when it was collected (epoch ms), and whether the latest
 *  attempt to read failed (the reading is then the one before it). */
export interface MeterQuota {
  reading: QuotaData | null;
  readAt: number;
  failed: boolean;
}

const NO_METER_QUOTA: MeterQuota = { reading: null, readAt: 0, failed: false };

/**
 * The Accounts panel's passive Claude quota reading: the usual `/api/quota` read,
 * once a minute while the page is open and visible, never forced. The owner
 * allowed exactly that (2026-11-01): the server answers from its own cache and
 * reaches the provider at most as often as it does for the Usage panel. There is
 * no `refresh` path in this hook on purpose: a forced read is the panel's ↻.
 *
 * A hidden tab stops asking and a tab that comes back asks at once. A read that
 * fails, or answers without numbers, keeps the reading already held and marks
 * it `failed`, so the meter draws it quiet with its age instead of vanishing.
 *
 * The Usage panel keeps its own useQuota (it forces a read when it opens, which
 * the meter must never do), so with the panel open two requests a minute reach
 * the same server cache; the provider is not asked twice for it.
 *
 * @param enabled whether this deck watches Claude Code, as for useQuota.
 */
export function useMeterQuota(enabled: boolean): MeterQuota {
  const [held, setHeld] = useState<MeterQuota>(NO_METER_QUOTA);

  useEffect(() => {
    if (!enabled) { setHeld(NO_METER_QUOTA); return; }
    let alive = true;
    let timer: number | null = null;
    const load = async () => {
      try {
        const res = await fetch("/api/quota", { signal: AbortSignal.timeout(QUOTA_REQUEST_MS) });
        if (!alive) return;
        const body: QuotaData | null = res.ok ? await res.json() : null;
        if (!alive) return;
        if (body?.ok && typeof body.session5hPct === "number") {
          setHeld({ reading: body, readAt: Number.isFinite(body.fetchedAt) ? body.fetchedAt! : Date.now(), failed: false });
        } else {
          setHeld(prev => (prev.failed ? prev : { ...prev, failed: true }));
        }
      } catch {
        if (alive) setHeld(prev => (prev.failed ? prev : { ...prev, failed: true }));
      }
    };
    const start = () => { if (timer == null) timer = window.setInterval(load, QUOTA_POLL_MS); };
    const stop = () => { if (timer != null) { window.clearInterval(timer); timer = null; } };
    const onHide = () => { if (document.visibilityState === "hidden") stop(); };
    const back = () => {
      start();
      load();
    };
    if (document.visibilityState !== "hidden") { load(); start(); }
    document.addEventListener("visibilitychange", onHide);
    const unreturn = onPageReturn(back, { order: RETURN_ORDER.quota, afterHidden: true });
    return () => {
      alive = false;
      stop();
      document.removeEventListener("visibilitychange", onHide);
      unreturn();
    };
  }, [enabled]);

  return enabled ? held : NO_METER_QUOTA;
}

// ── Codex quota types + hook ───────────────────────────────────────────────
// Lanes arrive as a list rather than fixed 5h/7d slots: which windows an
// account has depends on its plan (free plans get weekly only, some get a
// 30-day cap), and the server labels each one from the duration the API
// reported instead of from its position in the payload.
interface CodexLane {
  id: string;
  key: "session" | "weekly" | "monthly" | "unknown";
  label: string;
  pct: number;
  windowSec: number | null;
  resetAt: number | null;
  reset: string | null;
}

interface CodexCreditLimit {
  limit: number;
  used: number;
  usedPct: number;
  remaining: number;
  source: string | null;
  resetAt: number | null;
  reset: string | null;
}

export interface CodexQuotaData {
  ok: boolean;
  historyAccount?: string;
  limitReached?: boolean;
  windows?: CodexLane[];
  extraWindows?: CodexLane[];
  plan?: string | null;
  planLabel?: string | null;
  creditsBalance?: string | null;
  creditsUnlimited?: boolean;
  overageReached?: boolean;
  creditLimit?: CodexCreditLimit | null;
  spendControlReached?: boolean;
  reachedType?: string | null;
  promo?: string | null;
  partial?: boolean;
  coverage?: "standard_limits";
  resetCredits?: ResetCredits | null;
  reason?: string;
  fetchedAt?: number;
}

// ── Codex usage types + hook (token aggregation fallback) ─────────────────
interface CodexWindow {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  sessionCount: number;
}
export interface CodexUsageData {
  ok: boolean;
  window5h?: CodexWindow;
  window7d?: CodexWindow;
  fetchedAt?: number;
}

const CODEX_POLL_MS = 60_000;

const CODEX_DEFAULT_MOVED = "ccdeck:codex-default-moved";

/** The default Codex account changed: the Usage panel reads again now, rather
 *  than showing the previous account's numbers for up to a minute. It costs no
 *  extra usage request, because the once-a-minute floor stays on the server. */
export function codexDefaultMoved(): void {
  window.dispatchEvent(new Event(CODEX_DEFAULT_MOVED));
}

/** @param enabled whether this deck watches Codex — see useQuota above, which
 *   states the same rule for the other side. A Codex poll refreshes an OAuth
 *   token against OpenAI, which is not work to do on a machine with no Codex. */
export function useCodexQuota(enabled: boolean) {
  const [data, setData] = useState<CodexQuotaData | null>(null);
  const [loading, setLoading] = useState(false);
  const timerRef = useRef<number | null>(null);

  // See useQuota above: the ↻ presses both hooks, so both hold a lock of their
  // own against the second press (#620).
  const busyRef = useRef(false);

  const fetch_ = async (forceRefresh = false) => {
    if (forceRefresh && !selfPressAccepted(busyRef.current)) return;
    if (forceRefresh) { busyRef.current = true; setLoading(true); }
    try {
      const url = forceRefresh ? "/api/codex-quota?refresh=1" : "/api/codex-quota";
      const res = await fetch(url);
      if (res.ok) setData(await res.json());
    } catch { /* server unreachable */ }
    finally { if (forceRefresh) { busyRef.current = false; setLoading(false); } }
  };

  useEffect(() => {
    if (!enabled) return;
    fetch_(true); // force on mount — get fresh data immediately
    timerRef.current = window.setInterval(() => fetch_(false), CODEX_POLL_MS);
    const moved = () => { void fetch_(false); };
    window.addEventListener(CODEX_DEFAULT_MOVED, moved);
    return () => {
      if (timerRef.current != null) window.clearInterval(timerRef.current);
      window.removeEventListener(CODEX_DEFAULT_MOVED, moved);
    };
  }, [enabled]);

  const refresh = () => { if (enabled) fetch_(true); };
  return { data, loading, refresh };
}

export function useCodexUsage(enabled: boolean) {
  const [data, setData] = useState<CodexUsageData | null>(null);
  const timerRef = useRef<number | null>(null);

  const fetch_ = async () => {
    try {
      const res = await fetch("/api/codex-usage");
      if (res.ok) setData(await res.json());
    } catch { /* server unreachable */ }
  };

  useEffect(() => {
    if (!enabled) return;
    fetch_();
    timerRef.current = window.setInterval(fetch_, CODEX_POLL_MS);
    return () => { if (timerRef.current != null) window.clearInterval(timerRef.current); };
  }, [enabled]);

  return { data };
}
