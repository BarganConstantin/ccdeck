// The one-time line in What's new that says ccdeck also exists as a desktop
// app. The deck decides whether it is due (src/server/desktop-hint.mjs, on the
// prefs read); this is the page's half: telling the deck it has been shown.
//
// Kept on the deck's side, as firstSessionSeen is: the desktop window's
// localhost port changes across restarts, and its localStorage with it.

/** What the deck's prefs file is told once the line has been on screen. */
export const DESKTOP_HINT_PREFS = { desktopHintSeen: true } as const;

/** Tells the deck, for good. Errors are ignored: the line is only a tip. */
export function postDesktopHintSeen(): void {
  if (typeof fetch === "undefined") return;
  void fetch("/api/prefs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(DESKTOP_HINT_PREFS),
    keepalive: true,
  }).catch(() => {});
}
