// Keeping an open tracker panel current, for Jira, GitLab and GitHub alike.
//
// WHEN A PANEL OPENS it draws what was kept at once and reads again when that
// is older than OPEN_REFRESH_AFTER_MS (the panels' own read hooks decide that).
// WHILE IT STAYS OPEN this hook asks for one more read every LIVE_INTERVAL_MS,
// and only while the dialog is not leaving and the browser tab is visible:
// a hidden tab asks nothing, and the tab coming back reads again at once when
// what is on screen is older than OPEN_REFRESH_AFTER_MS.
//
// IT NEVER READS ITSELF. The panel hands it `trigger` (start a quiet read),
// and says whether a read is out, when the last one landed and whether the
// last one failed. A failed read doubles the wait (up to LIVE_MAX_BACKOFF_MS);
// a rate limit's Retry-After is honoured as the wait when it is longer. A read
// that lands, however it was started (the timer, the Refresh button), clears
// the failures and restarts the countdown.
import { useEffect, useRef } from "react";
import { useMirroredRef } from "../use-mirrored-ref";

/** How often an open, visible panel reads again. */
export const LIVE_INTERVAL_MS = 60_000;
/** The longest wait after repeated failures. */
export const LIVE_MAX_BACKOFF_MS = 10 * 60_000;
/** The longest a Retry-After is trusted for. */
export const LIVE_MAX_RETRY_AFTER_S = 15 * 60;
/** Opening, or coming back to the tab, reads again when what is shown is
 *  older than this; a panel opened twice in a few seconds reads once. */
export const OPEN_REFRESH_AFTER_MS = 15_000;
/** A read that is still out when the timer fires is looked at again after this. */
const BUSY_RECHECK_MS = 5_000;

/** What the last failed read said, as far as pacing goes. */
export interface LiveFailure {
  /** Seconds the service asked to wait (Retry-After), when it did. */
  retryAfter?: number | null;
}

/** How long to wait after the `failures`-th failure in a row (1 for the first). */
export function backoffMs(failures: number, failure?: LiveFailure | null, intervalMs = LIVE_INTERVAL_MS): number {
  const doubled = Math.min(LIVE_MAX_BACKOFF_MS, intervalMs * 2 ** Math.max(0, failures));
  const asked = failure?.retryAfter != null && Number.isFinite(failure.retryAfter)
    ? Math.min(LIVE_MAX_RETRY_AFTER_S, Math.max(1, failure.retryAfter)) * 1000
    : 0;
  return Math.max(doubled, asked);
}

const tabVisible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

export interface LiveRefreshOptions {
  /** Start one quiet read. Called at most once per interval, never while one is out. */
  trigger: () => void;
  /** A read is out. */
  loading: boolean;
  /** When what is on screen was read (ms), null before the first answer. */
  loadedAt: number | null;
  /** The last read failed with this; null when it did not. */
  failure: LiveFailure | null;
  /** What is on show (connection, project or board, query): a change starts the countdown over. */
  resetKey: string;
  /** The dialog is leaving: nothing more is asked. */
  paused?: boolean;
  intervalMs?: number;
}

export function useLiveRefresh({ trigger, loading, loadedAt, failure, resetKey, paused = false, intervalMs = LIVE_INTERVAL_MS }: LiveRefreshOptions): void {
  // The latest of everything the timer's callbacks read, so they never act on
  // a render's old copy.
  const latest = useMirroredRef({ trigger, loading, loadedAt, failure });
  const run = useRef<{ failures: number; nextAt: number; wasLoading: boolean; timer: ReturnType<typeof setTimeout> | null; arm: (() => void) | null }>({
    failures: 0, nextAt: 0, wasLoading: loading, timer: null, arm: null,
  });

  useEffect(() => {
    const s = run.current;
    s.failures = 0;
    s.nextAt = Date.now() + intervalMs;
    const clear = () => { if (s.timer != null) { clearTimeout(s.timer); s.timer = null; } };
    const fire = () => {
      s.timer = null;
      if (paused || !tabVisible()) return;
      if (latest.current.loading) { s.nextAt = Date.now() + BUSY_RECHECK_MS; arm(); return; }
      s.nextAt = Date.now() + intervalMs;
      latest.current.trigger();
      arm();
    };
    function arm() {
      clear();
      if (paused || !tabVisible()) return;
      s.timer = setTimeout(fire, Math.max(0, s.nextAt - Date.now()));
    }
    s.arm = arm;
    const onVisibility = () => {
      if (paused) return;
      if (!tabVisible()) { clear(); return; }
      const { loading: busy, loadedAt: at } = latest.current;
      const old = at == null || Date.now() - at >= OPEN_REFRESH_AFTER_MS;
      // Back on the tab: read at once when what is shown is old, unless a
      // failure or a rate limit has asked for more time.
      if (!busy && old && (s.failures === 0 || Date.now() >= s.nextAt)) {
        s.nextAt = Date.now() + intervalMs;
        latest.current.trigger();
      }
      arm();
    };
    document.addEventListener("visibilitychange", onVisibility);
    arm();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      clear();
      s.arm = null;
    };
  }, [resetKey, paused, intervalMs]);

  // A read ended: pace the next one by how it went.
  useEffect(() => {
    const s = run.current;
    const ended = s.wasLoading && !loading;
    s.wasLoading = loading;
    if (!ended) return;
    const { failure: failed } = latest.current;
    if (failed) { s.failures += 1; s.nextAt = Date.now() + backoffMs(s.failures, failed, intervalMs); }
    else { s.failures = 0; s.nextAt = Date.now() + intervalMs; }
    s.arm?.();
  }, [loading, intervalMs]);
}
