// Ctrl+V on a Mac keyboard, in the terminal pane (terminal-keys.ts, pasteWay
// "read"). A Mac browser pastes on Cmd+V only, so the pane makes Ctrl+V's
// paste itself: the text goes up at once, as Cmd+V's does, instead of the
// program getting ^V and reading the clipboard on its own (Claude Code does
// that through osascript, a picture first, which took seconds for a line of
// text). A clipboard with no text, or one this page may not read, still gives
// the program ^V, as before, so a screenshot reaches Claude Code as it did.

import { askDesktopPaste } from "./desktop-keys";

/** What the clipboard holds, as far as this page may read it. */
export interface ClipboardRead {
  text: string;
  image: boolean;
}

export interface CtrlVPasteDeps {
  /** The desktop app pastes, and the pane's paste listener takes it from there. */
  desktopPaste: () => Promise<boolean>;
  /** The clipboard, read by the page; null where it may not be read. */
  readClipboard: () => Promise<ClipboardRead | null>;
  sendText: (text: string) => void;
  sendCtrlV: () => void;
}

/** What Ctrl+V did: the app pasted, the text went up, ^V went to the program, or nothing (an empty clipboard). */
export type CtrlVPasted = "desktop" | "text" | "key" | "none";

/** Make Ctrl+V's paste. Never throws. */
export async function pasteOnCtrlV(deps: CtrlVPasteDeps): Promise<CtrlVPasted> {
  if (await deps.desktopPaste().catch(() => false)) return "desktop";
  const read = await deps.readClipboard().catch(() => null);
  if (!read) { deps.sendCtrlV(); return "key"; }
  if (read.text) { deps.sendText(read.text); return "text"; }
  if (read.image) { deps.sendCtrlV(); return "key"; }
  return "none";
}

/**
 * The clipboard as the page may read it, or null. Only where reading it is a
 * standing permission (Chromium: asked once, then remembered): Safari and
 * Firefox show a Paste button at the pointer for every read, which no key
 * should bring up, so there Ctrl+V stays ^V.
 */
export async function readClipboardHere(nav: Navigator | undefined = typeof navigator === "undefined" ? undefined : navigator): Promise<ClipboardRead | null> {
  if (!nav?.clipboard?.read || !nav.permissions?.query) return null;
  try {
    const status = await nav.permissions.query({ name: "clipboard-read" as PermissionName });
    if (status.state === "denied") return null;
  } catch {
    return null;
  }
  const items = await nav.clipboard.read();
  let text = "";
  let image = false;
  for (const item of items) {
    if (!text && item.types.includes("text/plain")) text = await (await item.getType("text/plain")).text();
    if (item.types.some(type => type.startsWith("image/"))) image = true;
  }
  return { text, image };
}

/** Ctrl+V's paste for the pane, with the page's own bridge and clipboard. */
export function ctrlVPaste(sendText: (text: string) => void, sendCtrlV: () => void): Promise<CtrlVPasted> {
  return pasteOnCtrlV({ desktopPaste: askDesktopPaste, readClipboard: () => readClipboardHere(), sendText, sendCtrlV });
}
