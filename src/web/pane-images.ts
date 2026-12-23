// A picture pasted or dropped into a Claude Code or Codex pane on this
// machine: kept by the deck, and its path pasted, so the program shows
// `[Image #N]`, the way Chat sends a picture and a remote pane does.
//
// WHY NOT ^V. The pane used to hand the program Ctrl+V and let it read the
// picture off the clipboard itself. That works only when the program can
// reach the clipboard holding the picture: on Linux it reads it through the
// desktop's display, which a deck started outside the desktop (a login item,
// a service) never hands its sessions; and a page on another machine (a
// phone on the LAN, a laptop's browser) holds the picture on ITS clipboard,
// not the deck machine's. So the page sends the picture's own bytes to the
// deck (POST /api/terminal/image, chat-image.mjs), which keeps them in a file
// of its own, and the pane pastes that file's path: what a dropped file's
// path is pasted as (terminal-file-drop.ts), and what Claude Code and Codex
// take as an image.
//
// ONLY CLAUDE CODE AND CODEX. A plain shell pane keeps the terminal's ways:
// ^V for a screenshot, the dropped file's path from the desktop app.
//
// QUOTED FOR THE DECK'S SHELL, NEVER THE PAGE'S. The path is one on the
// deck's machine, so a phone's page quotes it as that machine's sessions
// read it: PowerShell's way when the deck runs them on Windows, POSIX
// elsewhere.
import { CHAT_IMAGE_TYPES, MAX_CHAT_IMAGE_BYTES, MAX_CHAT_IMAGES } from "./chat-images";
import { t, type MessageKey } from "./i18n";
import { imagesRefusal, type DevicePaste } from "./remote-image";
import { quoteDroppedPaths } from "./terminal-file-drop";
import { saveChatImage, type ApiOptions } from "./terminal-api";

/** Each code, said for a pane on this machine. Anything else is the generic failure. */
const SAID: Readonly<Record<string, MessageKey>> = {
  "too-large": "board.stage.image.tooLarge",
  "not-image": "board.stage.image.notImage",
  count: "board.stage.image.count",
  aborted: "board.api.cancelled",
};

/** The sentence for a code about a picture pasted into a pane on this machine. */
export function paneImageSentence(code: string): string {
  return t(SAID[code] ?? "board.stage.image.failed", { mb: MAX_CHAT_IMAGE_BYTES / (1024 * 1024), max: MAX_CHAT_IMAGES });
}

/** Whether `files` are all pictures the deck keeps (PNG, JPEG, GIF, WebP),
 *  and there is one at least. Anything else, a paste or a drop goes the
 *  terminal's own way: ^V for the paste, the path or the notice for the drop. */
export function picturesOnly(files: readonly Blob[]): boolean {
  return files.length > 0 && files.every(file => CHAT_IMAGE_TYPES.includes(file.type));
}

export interface PaneImageOptions extends ApiOptions {
  /** Whether the deck runs its sessions on Windows: their paths are quoted
   *  the PowerShell way then, the POSIX way otherwise. */
  windows?: boolean;
  /** Stands in for saveChatImage. */
  save?: typeof saveChatImage;
}

/** Hand each of `images` to the deck, one after another, and answer the
 *  paste of their kept paths, joined as a drop of several files is; the
 *  first that is not kept stops it, and nothing is pasted. Never throws. */
export async function pasteForPane(images: readonly Blob[], options: PaneImageOptions = {}): Promise<DevicePaste> {
  const refuse = (code: string): DevicePaste => ({ ok: false, code, message: paneImageSentence(code) });
  const early = imagesRefusal(images);
  if (early) return refuse(early);
  const save = options.save ?? saveChatImage;
  const ask: ApiOptions = {
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}),
  };
  const paths: string[] = [];
  for (const image of images) {
    const path = await save(image, ask).catch(() => null);
    if (options.signal?.aborted) return refuse("aborted");
    if (!path) return refuse("failed");
    paths.push(path);
  }
  const paste = quoteDroppedPaths(paths, options.windows ? "win32" : "linux");
  return paste ? { ok: true, paste } : refuse("failed");
}
