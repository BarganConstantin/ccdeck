// Ctrl+V on a Mac keyboard, in the terminal pane (terminal-keys.ts, pasteWay
// "read"). A Mac browser pastes on Cmd+V only, so the pane makes Ctrl+V's
// paste itself: the text goes up at once, as Cmd+V's does, instead of the
// program getting ^V and reading the clipboard on its own (Claude Code does
// that through osascript, a picture first, which took seconds for a line of
// text). A clipboard with no text, or one this page may not read, still gives
// the program ^V, as before.
//
// A PANE THAT TAKES PICTURES ITSELF reads the picture here. A session on
// another device: its program would read that machine's clipboard, not the
// one holding the picture (remote-image.ts), so the picture is sent there,
// and a clipboard this page may not read is said, with the key that does
// paste (Cmd+V); the program is sent nothing. Claude Code or Codex on this
// machine: the picture is kept by the deck and its path pasted
// (pane-images.ts), and a clipboard this page may not read is still ^V.

import { askDesktopPaste } from "./desktop-keys";

/** What the clipboard holds, as far as this page may read it. */
export interface ClipboardRead {
  text: string;
  image: boolean;
  /** The pictures themselves, read only when asked for and only with no text. */
  images?: Blob[];
}

/** Ctrl+V in a pane that takes pictures itself: a picture goes to the device
 *  or to this deck, and `unreadable` is what a clipboard the page may not
 *  read does (said for a remote pane, ^V for one here). */
export interface CtrlVElsewhere {
  sendImages: (images: Blob[]) => void;
  unreadable: () => void;
}

export interface CtrlVPasteDeps {
  /** The desktop app pastes, and the pane's paste listener takes it from there. */
  desktopPaste: () => Promise<boolean>;
  /** The clipboard, read by the page; null where it may not be read. */
  readClipboard: () => Promise<ClipboardRead | null>;
  sendText: (text: string) => void;
  sendCtrlV: () => void;
  /** Set for a pane that takes pictures itself (remote, or Claude Code or
   *  Codex here). */
  elsewhere?: CtrlVElsewhere;
}

/** What Ctrl+V did: the app pasted, the text went up, ^V went to the program,
 *  the picture went to the pane's own way, the page could not read the
 *  clipboard for one, or nothing (an empty clipboard). */
export type CtrlVPasted = "desktop" | "text" | "key" | "image" | "unreadable" | "none";

/** Make Ctrl+V's paste. Never throws. */
export async function pasteOnCtrlV(deps: CtrlVPasteDeps): Promise<CtrlVPasted> {
  if (await deps.desktopPaste().catch(() => false)) return "desktop";
  const read = await deps.readClipboard().catch(() => null);
  if (deps.elsewhere) {
    if (!read) { deps.elsewhere.unreadable(); return "unreadable"; }
    if (read.text) { deps.sendText(read.text); return "text"; }
    if (read.images?.length) { deps.elsewhere.sendImages(read.images); return "image"; }
    return "none";
  }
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
export async function readClipboardHere(
  nav: Navigator | undefined = typeof navigator === "undefined" ? undefined : navigator,
  { images: withImages = false }: { images?: boolean } = {},
): Promise<ClipboardRead | null> {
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
  if (!withImages || text || !image) return { text, image };
  const images: Blob[] = [];
  for (const item of items) {
    const type = item.types.find(kind => kind.startsWith("image/"));
    if (type) images.push(await item.getType(type));
  }
  return { text, image, images };
}

/** Ctrl+V's paste for the pane, with the page's own bridge and clipboard.
 *  `elsewhere` for a pane that takes pictures itself. */
export function ctrlVPaste(sendText: (text: string) => void, sendCtrlV: () => void, elsewhere?: CtrlVElsewhere): Promise<CtrlVPasted> {
  return pasteOnCtrlV({
    desktopPaste: askDesktopPaste,
    readClipboard: () => readClipboardHere(undefined, { images: elsewhere !== undefined }),
    sendText,
    sendCtrlV,
    ...(elsewhere ? { elsewhere } : {}),
  });
}
