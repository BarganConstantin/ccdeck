// One read of the deck's server-side prefs answers three switches, and each
// hook is handed its part: auto-update to loadAutoRestartPrefs
// (use-auto-restart.ts), notifications to loadNotifyPrefs
// (use-os-notifications.ts), and usage reports to loadReportsPrefs
// (use-reports.ts, #1853). Split, it would be three requests for one answer.
// The terminal flag rides the same answer (`terminalOn`, prefs-routes.mjs) to
// use-stage.ts, so knowing whether the terminal is on costs no request either.
// The ccdeck account's flags ride the same answer (`accountOn`, prefs-routes.mjs)
// to App, so knowing whether the hidden account exists costs no request.
//
// Moved out of App.tsx, and called there where it was, once the hooks have
// handed their loaders over.
import { useEffect } from "react";
import type { useAutoRestart } from "./use-auto-restart";
import type { useOsNotifications } from "./use-os-notifications";
import type { useReports } from "./use-reports";
import type { TerminalPrefsAnswer } from "./use-stage";
import { loadMuted } from "./muted-sessions";
import { loadNotifyWait } from "./notify-wait";

/** The ccdeck account's two flags on that answer (prefs-routes.mjs): whether
 *  it is on, and whether it was asked for and vetoed at launch. */
export interface AccountPrefsAnswer { accountOn?: unknown; accountVetoed?: unknown }

// READ AGAIN UNTIL THE DECK ANSWERS. At start-up the page can load before the
// deck is ready to answer anything, and a read that got nothing was never
// made again: the switches stayed unknown for the page's life, and a
// Workspace window drew the Board until someone reloaded it (use-stage.ts).
// So a read that got no answer, or the deck's own trouble (5xx), is made
// again, sooner first and then every few seconds. A 4xx is an answer (a LAN
// page not let in, say) and is not asked again.

/** The waits before each read again; the last one repeats. */
export const PREFS_RETRY_MS: readonly number[] = [500, 1000, 2000, 3000];

/** Whether a read that ended with `status` (null: no answer at all) is made
 *  again. */
export function prefsReadAgain(status: number | null): boolean {
  return status === null || status >= 500;
}

/** The wait before read again number `tries` (0 for the first). */
export function prefsRetryWait(tries: number): number {
  return PREFS_RETRY_MS[Math.min(Math.max(0, tries), PREFS_RETRY_MS.length - 1)];
}

export function usePrefsRead({ loadAutoRestartPrefs, loadNotifyPrefs, loadReportsPrefs, loadTerminalPrefs, loadAccountPrefs, loadFirstSessionPrefs, loadDesktopHintPrefs }: {
  loadAutoRestartPrefs: ReturnType<typeof useAutoRestart>["loadAutoRestartPrefs"];
  loadNotifyPrefs: ReturnType<typeof useOsNotifications>["loadNotifyPrefs"];
  loadReportsPrefs: ReturnType<typeof useReports>["loadReportsPrefs"];
  loadTerminalPrefs?: (d: TerminalPrefsAnswer) => void;
  loadAccountPrefs?: (d: AccountPrefsAnswer) => void;
  /** The empty board's first-run marker rides the same answer (first-session.ts). */
  loadFirstSessionPrefs?: (d: { prefs?: { firstSessionSeen?: unknown } }) => void;
  /** Whether What's new says once that the desktop app exists (desktop-hint.ts). */
  loadDesktopHintPrefs?: (d: { desktopHintDue?: unknown }) => void;
}): void {
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const again = () => {
      if (!alive) return;
      timer = setTimeout(read, prefsRetryWait(tries++));
    };
    const read = () => fetch("/api/prefs").then(r => {
      if (r.ok) return r.json();
      if (prefsReadAgain(r.status)) again();
      return null;
    }, () => { again(); return null; }).then(d => {
      if (!alive || !d?.ok) return;
      loadAutoRestartPrefs(d);
      loadNotifyPrefs(d);
      loadReportsPrefs(d);
      loadTerminalPrefs?.(d);
      loadAccountPrefs?.(d);
      loadFirstSessionPrefs?.(d);
      loadDesktopHintPrefs?.(d);
      // The muted sessions ride the same answer (muted-sessions.ts).
      loadMuted(d);
      // So does how long a prompt waits before it is announced (notify-wait.ts).
      loadNotifyWait(d);
    }).catch(() => {});
    read();
    return () => { alive = false; clearTimeout(timer); };
  }, []);
}
