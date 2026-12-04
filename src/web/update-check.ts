// What What's new says about updates, under its row of actions.
//
// "Check for updates" is a second door to things the deck already does, never
// a new way of doing them. The check is the version chip's own
// `loadVersion(true)`, so the server's floor and hour apply to it exactly as
// they do to the chip (npm-latest.mjs). The offer, once npm names a newer
// release, is whatever the update banner offers on this install
// (VersionBanner.tsx): Update now, Update & restart, or the command to run.
// Inside the desktop app, the page asks the native updater through its tray
// stream and reports the state Electron publishes back.
//
// A pure function of what the deck has already said, so every state and every
// channel can be pinned without a browser.
import type { DesktopUpdateState } from "./desktop-update";
import { t } from "./i18n";
import { agoSpelled } from "./shell-ago";
import { compareVersions, isVersion } from "./release-notes";
import { ownRow } from "./own-row";
import type { VersionInfo } from "./use-version-check";

/** The banner's own action for this install, offered on the line. The two
 *  that update carry the banner's own sentence for what a press does, since
 *  the press closes the dialog and the deck restarts afterwards. */
export type UpdateLineAction =
  | { kind: "install"; label: string; busy: boolean; why: string }
  | { kind: "npx"; label: string; busy: boolean; why: string }
  | { kind: "copy"; label: string; busy: false };

/** The small line under the actions: the answer, and the way to act on it. */
export type UpdateLine = {
  /** The words, stable while time passes, so the live region they sit in
   *  speaks when the answer changes and not when a minute goes by. */
  said: string;
  /** How loud: an answer somebody asked for is in the text's ink, a standing
   *  note about this install in the muted one, and a check that came to
   *  nothing in the warning's, like the app update's own failed press. */
  tone: "answer" | "note" | "warn";
  /** When the answer was had, after the words and kept out of the live
   *  region: "Checked 4 min ago." */
  age: string | null;
  /** The command to type, when that is the offer. */
  command: string | null;
  action: UpdateLineAction | null;
};

export type UpdateCheckState = {
  /** Whether "Check for updates" is offered. It is not where no check can run:
   *  the line says why instead. */
  canCheck: boolean;
  /** A forced check is out: the button turns its arrow. */
  checking: boolean;
  line: UpdateLine;
};

export type UpdateCheckFacts = {
  version: VersionInfo | null;
  /** The version the chip wears. */
  running: string;
  /** A forced check is out, this row's or the chip's. */
  checking: boolean;
  /** A check has answered since the dialog opened. */
  answered: boolean;
  /** The last press got no answer from the deck at all. */
  unreachable: boolean;
  now: number;
  /** The banner's install, as use-deck-upgrade.ts reports it. */
  upgradeState: "idle" | "running" | "done" | "failed";
  /** The banner's copy button has just copied. */
  copied: boolean;
  /** The restart route is out — npx's update is a restart. */
  restarting: boolean;
  /** Inside the desktop app: its updater, its own version and the menu that can check. */
  app: { inApp: boolean; update: DesktopUpdateState | null; version: string | null; menu: string } | null;
};

export const checkLabel = () => t("shell.update.check");
export const checkWhy = () => t("shell.update.checkWhy");
export const checkingWord = () => t("shell.update.checking");
export const npmUnreachable = () => t("shell.update.npmUnreachable");
export const deckUnreachable = () => t("shell.update.deckUnreachable");
export const checksOff = () => t(CHECKS_OFF_MSG);
export const pendingRetry = () => t("shell.update.pendingRetry");
/** The key of that line, for a caller that reads it with its own translator. */
export const CHECKS_OFF_MSG = "shell.update.checksOff";

/** "3.38.7 is out", and why this install is offered a command rather than a
 *  button, in the banner's own words (VersionBanner.tsx's UPGRADE_BLOCK_TEXT).
 *  An own row, as the banner reads it (#474): the reason arrives over the wire. */
export function outWithReason(to: string, reasons: Record<string, string>, blocked: string | null | undefined, npxUnsupervised: boolean): string {
  const reason = npxUnsupervised ? reasons.npx : (blocked ? ownRow(reasons, blocked) : undefined);
  return reason ? t("shell.update.outBlocked", { to, reason }) : t("shell.update.outRun", { to });
}

const line = (said: string, more: Partial<UpdateLine> = {}): UpdateLine => ({ said, tone: "answer", age: null, command: null, action: null, ...more });
const note = (said: string): UpdateLine => line(said, { tone: "note" });

function ago(at: number, now: number): string {
  return agoSpelled(now - at);
}

/** The desktop app's own updater, which this page can read but not ask. Null
 *  once its update is ready: the door at the top of the dialog is that. */
function appLine(app: NonNullable<UpdateCheckFacts["app"]>, running: string): UpdateLine | null {
  const u = app.update;
  if (u?.status === "ready") return note(t("shell.update.appReady", { version: u.version ?? "" }));
  if (u?.status === "checking") return note(t("shell.update.appChecking"));
  if (u?.status === "downloading") return note(u.version ? t("shell.update.appDownloadingVersion", { version: u.version }) : t("shell.update.appDownloading"));
  if (u?.status === "current") return note(t("shell.update.appCurrent", { version: app.version ?? running }));
  if (u?.status === "error") {
    // The failures the person can fix are said as what to do, in the warning's
    // ink: a copy that cannot replace itself where it sits would otherwise get
    // the same line after every press of Check for updates.
    if (u.kind === "unwritable-app") return line(t("shell.update.appMove"), { tone: "warn" });
    if (u.kind === "unwritable-appimage") return line(t("shell.update.appMoveImage"), { tone: "warn" });
    if (u.kind === "skipped-release" && u.version) return line(t("shell.update.appSkipped", { version: u.version }), { tone: "warn" });
    return note(t("shell.update.appError"));
  }
  return note(t("shell.update.appIdle"));
}

/** npm names a newer release: the banner's offer for this install. */
function availableLine(f: UpdateCheckFacts, to: string, reasons: Record<string, string>): UpdateLine {
  const v = f.version;
  if (v?.upgradeMode === "install" && f.upgradeState !== "failed") {
    if (f.upgradeState === "done") return line(t("shell.update.installed", { to }));
    const busy = f.upgradeState === "running";
    const why = t("shell.update.installWhy", { command: v.upgrade?.command ?? v.command });
    return line(busy ? t("shell.update.installing", { to }) : t("shell.update.out", { to }), { action: { kind: "install", label: t("shell.update.now"), busy, why } });
  }
  if (v?.upgradeMode === "npx" && v.canRestart) {
    const retry = f.upgradeState === "failed";
    return line(retry ? t("shell.update.npxFailedBack", { to, running: f.running }) : t("shell.update.out", { to }), {
      action: {
        kind: "npx", label: retry ? t("shell.update.retry") : t("shell.update.andRestart"), busy: f.restarting,
        why: t("shell.update.npxWhy", { command: v.command }),
      },
    });
  }
  const said = f.upgradeState === "failed"
    ? t("shell.update.installFailed", { to })
    : outWithReason(to, reasons, v?.upgradeBlocked, v?.upgradeMode === "npx");
  const command = v?.command ?? null;
  return line(said, { command, action: command ? { kind: "copy", label: f.copied ? t("shell.copied") : t("shell.copy"), busy: false } : null });
}

/** Nothing to act on: what the last check found, or when it ran. */
function settledLine(f: UpdateCheckFacts): UpdateLine {
  const v = f.version;
  if (f.unreachable) return line(deckUnreachable(), { tone: "warn" });
  const failedAt = v?.checkFailedAt && v.checkFailedAt > (v.checkedAt ?? 0) ? v.checkFailedAt : null;
  if (failedAt) return line(npmUnreachable(), { tone: "warn", age: f.answered ? null : t("shell.update.lastTried", { ago: ago(failedAt, f.now) }) });
  const pending = v?.latestPending && v.latestPending !== f.running ? v.latestPending : null;
  if (pending) return line(t("shell.update.pending", { pending, retry: pendingRetry() }));
  const checked = v?.checkedAt ? ago(v.checkedAt, f.now) : null;
  // An old successful lookup is history, not evidence that this build is current.
  const fresh = v?.checkedAt && f.now >= v.checkedAt && f.now - v.checkedAt <= 60 * 60_000;
  if (fresh && v?.latest && isVersion(v.latest) && isVersion(f.running)) {
    const drift = compareVersions(v.latest, f.running);
    const said = drift === 0 ? t("shell.update.latest", { version: f.running })
      : drift < 0 ? t("shell.update.ahead", { running: f.running, latest: v.latest }) : t("shell.update.out", { to: v.latest });
    return line(said, { age: checked ? t("shell.update.checkedAgo", { ago: checked }) : null });
  }
  return line(checked ? t("shell.update.mayHaveChanged") : t("shell.update.noneYet"), { age: checked ? t("shell.update.lastChecked", { ago: checked }) : null });
}

/**
 * What the dialog offers and says about updates, or null where the door at its
 * top already says it all: the desktop app's verified update.
 */
export function updateCheckState(f: UpdateCheckFacts, reasons: Record<string, string>): UpdateCheckState | null {
  const v = f.version;
  if (f.app?.inApp && v?.checkDisabled) {
    const l = appLine(f.app, f.running);
    return l && { canCheck: true, checking: f.checking || f.app.update?.status === "checking", line: f.unreachable ? line(t("shell.update.appRefused"), { tone: "warn" }) : f.checking ? line(checkingWord()) : l };
  }
  if (v?.checkDisabled) return { canCheck: false, checking: false, line: note(checksOff()) };

  const notice = v?.notice ?? null;
  if (notice?.kind === "upgrade") return { canCheck: true, checking: f.checking, line: availableLine(f, notice.to, reasons) };
  if (notice?.kind === "restart") {
    const said = v?.canRestart
      ? t("shell.update.restartDeck", { to: notice.to })
      : t("shell.update.restartApp", { to: notice.to });
    return { canCheck: true, checking: f.checking, line: line(said) };
  }
  if (f.checking) return { canCheck: true, checking: true, line: line(checkingWord()) };
  return { canCheck: true, checking: false, line: settledLine(f) };
}

/** How long the button stays busy at the least. A check the server answers
 *  from its floor comes back in a few milliseconds, and an arrow that turns
 *  for one frame reads as a flicker rather than as a check. */
export const CHECK_MIN_BUSY_MS = 450;

/** The press: the chip's own forced check, held for at least the minimum. */
export async function runUpdateCheck(
  loadVersion: (force?: boolean) => Promise<VersionInfo | null>,
  wait: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms)),
): Promise<"answered" | "unreachable"> {
  const [answer] = await Promise.all([loadVersion(true), wait(CHECK_MIN_BUSY_MS)]);
  return answer ? "answered" : "unreachable";
}

/** Ask Electron's updater, rather than npm, through the app's authenticated stream. */
export async function runDesktopUpdateCheck(request: typeof fetch = fetch): Promise<"answered" | "unreachable"> {
  try {
    const [response] = await Promise.all([
      request('/api/desktop-update/check', { method: 'POST', signal: AbortSignal.timeout(8000) }),
      new Promise(resolve => setTimeout(resolve, CHECK_MIN_BUSY_MS)),
    ]);
    return response.ok ? 'answered' : 'unreachable';
  } catch { return 'unreachable'; }
}
