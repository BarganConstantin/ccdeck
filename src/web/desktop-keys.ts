// The desktop app's half of the pane's keys (desktop/preload.cjs,
// installTerminalKeysIpc in desktop/main.mjs): while the pane has the keys,
// the app's menu stops taking Ctrl+R, Ctrl+W, Ctrl+C and the rest before the
// page sees them; and on a Mac, Ctrl+V's paste (installTerminalPasteIpc). In a
// browser there is no such bridge and this does nothing.

declare global {
  interface Window {
    ccdeckTerminal?: { keys(owned: boolean): Promise<unknown> | unknown; paste?(): Promise<unknown> | unknown };
  }
}

/** Tell the desktop app whether the pane has the keys. Never throws. */
export function tellDesktopKeys(owned: boolean): void {
  try {
    const answer = typeof window === "undefined" ? undefined : window.ccdeckTerminal?.keys(owned === true);
    void Promise.resolve(answer).catch(() => {});
  } catch {
    // An app older than the bridge, or none: the menu keeps its keys.
  }
}

/**
 * Ask the desktop app to paste, as Cmd+V would, for a Ctrl+V on a Mac
 * keyboard: the paste then reaches the pane's own paste listener. True when
 * the app pasted; false in a browser, in an app older than the call, or when
 * the app saw no Ctrl+V of the person's own. Never throws.
 */
export async function askDesktopPaste(): Promise<boolean> {
  try {
    const paste = typeof window === "undefined" ? undefined : window.ccdeckTerminal?.paste;
    if (typeof paste !== "function") return false;
    return (await paste.call(window.ccdeckTerminal)) === true;
  } catch {
    return false;
  }
}
