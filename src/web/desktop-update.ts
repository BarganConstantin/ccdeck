import { t } from "./i18n";
export type DesktopUpdateState = {
  status: "idle" | "checking" | "current" | "downloading" | "ready" | "error";
  version: string | null;
  /** Why an error is one, when the app can say (desktop/updater.mjs). */
  kind?: "unwritable-app" | "unwritable-appimage" | "skipped-release";
};

const STATUSES = new Set<DesktopUpdateState["status"]>([
  "idle", "checking", "current", "downloading", "ready", "error",
]);

export function readDesktopUpdate(value: unknown): DesktopUpdateState | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { status?: unknown; version?: unknown };
  if (typeof raw.status !== "string" || !STATUSES.has(raw.status as DesktopUpdateState["status"])) return null;
  const version = typeof raw.version === "string" && raw.version.trim() ? raw.version.trim() : null;
  if (raw.status === "ready" && !version) return null;
  const kind = (raw as { kind?: unknown }).kind;
  const state: DesktopUpdateState = { status: raw.status as DesktopUpdateState["status"], version };
  if (raw.status === "error" && (kind === "unwritable-app" || kind === "unwritable-appimage" || kind === "skipped-release")) state.kind = kind;
  return state;
}

export function readyDesktopUpdate(value: DesktopUpdateState | null): { version: string } | null {
  return value?.status === "ready" && value.version ? { version: value.version } : null;
}

/** The desktop app's own version, read off the `ccdeck-desktop/<version>`
 *  token the app appends to its window's user agent (in-app.ts), or null in a
 *  browser. Not the deck's: the app can be attached to a deck it did not start
 *  (`npx ccdeck`, an npm login item) at another version entirely, and its
 *  update moves the app, so "from" has to be the app's number (#1187). */
export function desktopAppVersion(ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent): string | null {
  return /\bccdeck-desktop\/(\d[^\s]*)/.exec(ua)?.[1] ?? null;
}

/** The one phrase for applying the app's verified update, on all three
 *  surfaces that offer it: this window's dialog, the native sheet and the tray
 *  line (desktop/main.mjs and desktop/tray-menu.mjs spell the same words, and a
 *  test holds the three files to each other). It was "Update and restart"
 *  here, "Restart now" on the sheet and "Restart to update" in the tray, so the
 *  place a failed press sends people to did not use the words of the button
 *  that failed. The tray's was kept because it names both halves in the order
 *  they happen, and it is what the updater itself calls the action. */
/** The key of that label, and the label in the language on show. */
export const RESTART_TO_UPDATE_MSG = "shell.desktop.restartToUpdate";
export const restartToUpdate = (): string => t(RESTART_TO_UPDATE_MSG);

/** How long a press waits for the window to close before it is handed back.
 *  A restart that worked ends this page; one still here after this did not
 *  happen. */
export const UPDATE_RESTART_WAIT_MS = 30_000;

/** Where the app's own menu is, in the words the platform uses for it: the
 *  README says "the menu bar (the tray on Windows and Linux)". */
export function trayMenuName(ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent): string {
  return /\bMac OS X\b|\bMacintosh\b/.test(ua) ? t("shell.desktop.menuMac") : t("shell.desktop.menuTray");
}

/** The top bar's chip while the app's update is ready (#1187), and pressing it
 *  is the restart itself: V4 draws one chip, "Restart to finish", where the bar
 *  had two (the versions, which opened What's new, and the press beside them).
 *  The versions moved to its title, ahead of the two things a person deciding
 *  whether to press wants to know: the app goes away for a moment, the agents
 *  do not. Its name is what it prints (WCAG 2.5.3), and while its request is
 *  out it prints "Restarting…". What's new stays in Settings › About. */
export const RESTART_TO_FINISH_MSG = "shell.desktop.restartToFinish";
export function readyChipCopy(from: string, to: string, busy = false): { text: string; title: string } {
  return {
    text: busy ? t("shell.notes.restarting") : t(RESTART_TO_FINISH_MSG),
    title: `v${from} → v${to} · ${t("shell.desktop.restartTitle", { to })}`,
  };
}

/** Settings › About's Restart to update, the same press as the top bar's chip.
 *  Its printed words are the shared phrase, and its name starts with them and
 *  adds the version (WCAG 2.5.3). While its request is out it prints
 *  "Restarting…" and has no label of its own, so what is read is what is
 *  shown. The title says the two things a person deciding whether to press
 *  it wants to know: the app goes away for a moment, the agents do not. */
export function readyButtonCopy(to: string, busy = false): { text: string; label: string | undefined; title: string } {
  return {
    text: busy ? t("shell.notes.restarting") : restartToUpdate(),
    label: busy ? undefined : t("shell.desktop.restartLabel", { action: restartToUpdate(), to }),
    title: t("shell.desktop.restartTitle", { to }),
  };
}

/** Why a press of Restart to update did not end in a restart. The first two
 *  are the server's own 409 reasons (see handleDesktopUpdateRequest); the rest
 *  are what the page can tell on its own. */
export type UpdateRestartFailure = "app_disconnected" | "update_not_ready" | "refused" | "unreachable" | "timeout";

/** The server's answer to a refused request, as one of the failures above. */
export function updateRestartRefusal(body: unknown): UpdateRestartFailure {
  const reason = (body as { reason?: unknown } | null)?.reason;
  return reason === "app_disconnected" || reason === "update_not_ready" ? reason : "refused";
}

/** What the dialog says when the restart did not happen: what went wrong, in
 *  one clause, and the way out that does not go through this page at all. The
 *  tray line talks to the updater directly, so it works in every case here —
 *  including the one where this deck has lost the app entirely. */
export function updateRestartFailureText(
  failure: UpdateRestartFailure,
  version: string,
  ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
): string {
  const menu = trayMenuName(ua);
  const action = restartToUpdate();
  const way = t("shell.desktop.way", { action, menu });
  switch (failure) {
    case "app_disconnected":
      return t("shell.desktop.fail.app_disconnected", { way });
    case "update_not_ready":
      return t("shell.desktop.fail.update_not_ready", { version, action, menu });
    case "timeout":
      return t("shell.desktop.fail.timeout", { seconds: UPDATE_RESTART_WAIT_MS / 1000, way });
    case "refused":
      return t("shell.desktop.fail.refused", { way });
    case "unreachable":
      return t("shell.desktop.fail.unreachable", { way });
  }
}
