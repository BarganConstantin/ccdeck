// A program in a terminal copies; the text lands on the reader's own
// clipboard, whatever machine the program runs on.
//
// Claude Code copies by itself when it owns the selection (its fullscreen mouse
// selection, Ctrl+C, Ctrl+Shift+C). It does it three ways at once: the native
// tool of the machine it runs on (pbcopy, xclip, wl-copy), `tmux load-buffer
// -w -`, and OSC 52 — written raw, and again wrapped for tmux (`ESC P tmux;
// ESC ESC ] 52 ; … ESC \`). The deck relays the pane's output unchanged, and
// the stage's xterm had no OSC 52 handler, so the write was dropped: only the
// native tool ran, on the machine the program lives on. In a session of
// another device, or a terminal that ssh'd to one, that is the wrong
// machine, and OSC 52 is the one way left to reach the reader's clipboard.
//
// WHY EVERY PANE. A pane cannot always tell where its program runs: a plain
// terminal may have ssh'd anywhere. In a pane whose program runs here the
// write is the text the program's native tool already put on this clipboard,
// so taking it changes nothing, and a program here could fill the clipboard
// anyway. The raw and the wrapped writes arrive together: the second is
// skipped (SAME_COPY_MS).
//
// NO REPLAY. A seed is tmux's screen, never its old output (seed-boundary.mjs
// hands on only a sequence the stream stopped inside, which then ends once),
// so a reattach does not write an old copy again.
//
// WHY WRITE-ONLY. OSC 52 can also ASK for the clipboard (`?`). Answering would
// hand whatever the reader last copied — a password, a token — to whatever
// prints to the pane, so a read is never answered, and nothing is sent back.
import { copyText } from "./copy-text";

/** The most base64 one write may carry: about 768 KiB of text. A bigger one is
 *  a runaway or an attack, not a selection. */
export const OSC52_MAX_BASE64 = 1024 * 1024;

/** What a write asks for, from the payload xterm hands an OSC 52 handler (the
 *  part after `52;`, as `<targets>;<base64>`): the text to put on the
 *  clipboard, or null when there is nothing to write. Null for a read request
 *  (`?`), empty or invalid base64, and anything over the cap. The targets
 *  (`c p q s 0-7`, or none) all mean "the clipboard" to a browser, so any is
 *  taken. Pure. */
export function osc52Text(data: string): string | null {
  const at = data.indexOf(";");
  if (at < 0) return null;
  const payload = data.slice(at + 1);
  if (payload === "" || payload === "?" || payload.length > OSC52_MAX_BASE64) return null;
  try {
    const bin = atob(payload);
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text === "" ? null : text;
  } catch { return null; }
}

/** The parser calls this module makes: a subset of xterm's IParser. */
export interface CopyParser {
  registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void };
}

/** Hand every OSC 52 write the pane's program makes to `write`. The handler
 *  always ends the sequence (true), so xterm does nothing else with it. */
export function registerProgramCopy(parser: CopyParser, write: (text: string) => void): { dispose(): void } {
  return parser.registerOscHandler(52, data => {
    const text = osc52Text(data);
    if (text) write(text);
    return true;
  });
}

/** How long the same text is taken as one copy: the raw and the tmux-wrapped
 *  OSC 52 arrive together. */
const SAME_COPY_MS = 1000;
let last: { text: string; at: number } | null = null;

/** Put a program's copy on this machine's clipboard. A page that is not in
 *  front has no right to the clipboard, so it waits for nobody and writes
 *  nothing. copyText's fallback selects a textarea of its own and so takes the
 *  focus from the terminal; it goes back where it was. */
export async function programCopy(text: string): Promise<void> {
  if (!document.hasFocus()) return;
  const now = Date.now();
  if (last && last.text === text && now - last.at < SAME_COPY_MS) return;
  last = { text, at: now };
  const before = document.activeElement as HTMLElement | null;
  await copyText(text);
  if (before && before !== document.activeElement && before.isConnected) before.focus();
}
