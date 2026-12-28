// Who owns a keystroke once the terminal stage is open: the session in the
// pane, or the board around it.
//
// The stage puts a live agent TUI on the page, and a TUI wants every key —
// Escape interrupts Claude Code, Ctrl+C stops a turn, a bare `1` answers a
// permission prompt. The deck wants keys too: j and k walk the board, w goes to
// the session waiting on you. So the keyboard has exactly one owner at a time,
// and this file is the rule that says which, in the shape every key rule on
// this deck takes (shortcuts.ts, canvas-keys.ts, modal-dismiss.ts): plain data
// in, a decision out, no DOM, so a node test can call what ships.
//
// THREE DECISIONS, each pinned in terminal-keys.test.ts:
//
//  1. Inside the pane every key is the session's — Escape first among them —
//     except one chord, the RELEASE CHORD, which hands the keys back to the
//     board. use-deck-shortcuts.ts asks `inTerminalPanel` before anything else
//     and returns on it.
//  2. Inside xterm a few keys are rewritten on their way to the session: the
//     release chord never reaches it; Shift+Enter becomes ESC CR, the newline
//     Claude Code reads (a terminal sends plain CR for Shift+Enter, so without
//     this the prompt would be submitted); Ctrl+Shift+C copies the selection
//     instead of opening the browser's DevTools; and on a Mac, Option with the
//     letters of Claude Code's Meta bindings sends ESC + the letter, as a
//     terminal with "Option as Meta" would. See `terminalKeyOutcome`.
//  3. With the stage open and the keys on the board, j/k walk the sessions the
//     navigator shows (the stage follows once the key rests), Enter and i put
//     the keys in the pane, n and w take the next ask. See `stageKeyIntent`.
//
// ── WHY THE RELEASE CHORD IS CTRL+SHIFT+X ─────────────────────────────────────
//
// The chord had to be researched rather than picked, because a wrong one
// either steals a key the agent needs or never arrives at the page at all.
// The evidence, as of 2026-10-08:
//
// WHAT THE PANE COULD EVER SEND. The pane is xterm.js 6.0.0, and its encoder
// (node_modules/@xterm/xterm/src/common/input/Keyboard.ts, the `default:` case)
// turns Ctrl+letter into a C0 byte only when Shift is NOT held, and has no
// branch at all for Ctrl+Shift+letter, so that chord produces no bytes. Nor does
// xterm.js 6 speak the Kitty keyboard protocol or modifyOtherKeys, the only
// ways a TUI can tell Ctrl+Shift+X from Ctrl+X. So a Ctrl+Shift+letter chord
// costs the agent nothing in this pane: it could never have reached it. That
// rules OUT every chord the pane does deliver: Ctrl+] (GS) is Claude Code's
// app:openArtifact and Codex's chat.skip_question, Ctrl+\ is SIGQUIT in a
// shell, Ctrl+X is Claude Code's chord prefix and Codex's voice mute, Alt+
// letters are Claude Code's meta+p/o/t/w and Codex's alt-r/b/f/d, and F2/F3/F4/
// F8 are Codex's.
//
// CLAUDE CODE (2.1.294, the default table compiled into the binary, and
// code.claude.com/docs/en/keybindings): its Ctrl+Shift bindings are
// ctrl+shift+b (app:toggleBrief), ctrl+shift+c (selection:copy, fullscreen
// only), and ctrl+shift+- / ctrl+shift+_ (chat:undo, which xterm sends as
// Ctrl+_). Nothing on X with Shift.
//
// CODEX (0.155, codex-rs/tui/src/keymap.rs, built_in_defaults): Ctrl+Shift
// appears only on Backspace and Delete (delete a word) and on `a`
// (approval.open_fullscreen). Nothing on X with Shift.
//
// TMUX: nothing to avoid. The deck is a control-mode client, which reads no
// keys from any terminal, and it delivers input with `send-keys -H` (see
// src/server/tmux-control.mjs), which writes the bytes to the pane without
// passing through a key table — so tmux's prefix and its bindings never see a
// keystroke from the deck, and Ctrl+B reaches Claude Code at the first press.
//
// THE BROWSERS. A page never sees the shortcuts a browser reserves: Chrome's
// are Ctrl+N, Ctrl+Shift+N, Ctrl+T, Ctrl+Shift+T, Ctrl+W, Ctrl+Shift+W,
// Ctrl+Tab and Ctrl+Shift+Q; Firefox marks `reserved="true"` on Ctrl+N, Ctrl+T,
// Ctrl+W, Ctrl+Shift+W, Ctrl+Shift+P and its quit key
// (browser/base/content/browser-sets.inc.xhtml). Ctrl+Shift+X is on neither
// list. Every other shortcut reaches the page first, and `preventDefault`
// cancels it, which is all the one that exists needs: Firefox's
// key_switchTextDirection is accel+shift+X with no `reserved`, and on a Mac
// Firefox's Ctrl+X (its AI sidebar) is not reserved either. Edge's published
// list takes Ctrl+Shift+E, L and U and not X; Chrome's takes A B C D G I J M
// N O Q R T V W and not X; Safari's shortcuts are all Cmd. Even Firefox's
// DevTools keys (Ctrl+Shift+E, I, J, K, C, M) are XUL keys without `reserved`
// (devtools/startup/DevToolsStartup.sys.mjs, createKey), so they too are the
// page's to cancel.
//
// WHAT RULES A LETTER OUT is a layer below the browser. IBus before 1.5.25
// (Ubuntu 20.04, Fedora 34 and older) opens its emoji picker on Ctrl+Shift+E,
// and GTK and IBus take Ctrl+Shift+U for Unicode entry: the input method
// swallows both before any page sees a keydown, which is why E — the
// prototype's placeholder — and U are out.
//
// THE DESKTOP APP (desktop/, Electron 42) sets no application menu, so it runs
// Electron's default one: Ctrl+Shift+I, Ctrl+Shift+R, Ctrl+Shift+Z (redo, on
// Linux) and the plain Ctrl chords, and no Ctrl+Shift+X.
//
// THE SAME CHORD ON EVERY PLATFORM, Control rather than Cmd on a Mac: a Mac
// browser leaves Control chords alone where it fills the Cmd ones, and one
// spelling is one thing to learn. The keys bar prints it the way the keyboard
// in front of the reader labels it (⌃⇧X or Ctrl+Shift+X).
//
// MATCHED THE WAY CLAUDE CODE MATCHES ITS OWN CTRL CHORDS (the "Non-US keyboard
// layouts" section of its keybindings page): by the letter the key types under
// a Latin layout, so AZERTY's X is X, and by the US-layout position (`code`
// KeyX) under a non-Latin one, where the key types Ч. Alt must be up, because
// on Windows AltGr arrives as Ctrl+Alt and AltGr+Shift+X types a character on
// some layouts.
import { inDesktopApp } from "./in-app";
import { isApplePlatform, platformName } from "./platform";
import { ownsKeystroke, type FocusTarget } from "./shortcuts";
import { textSizeChord } from "./terminal-text-size";

/** The keystroke fields the chord rules read. Structural, so a test can pass a
 *  plain object; a real KeyboardEvent has every one of them. */
export interface ChordKey {
  key: string;
  code?: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/** The view chord, spelled out once: Control and the backtick, Board or
 *  Workspace (V4 Workspace). Never Cmd on a Mac: Cmd and the backtick is the
 *  OS's own window switch. */
export const VIEW_CHORD = Object.freeze({ key: "`", code: "Backquote", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false });

/** Is this keystroke the view chord? Any event type, like the release chord:
 *  its keyup and keypress must stay out of xterm too. Matched by the character
 *  and by the key's position, because under some layouts the backtick is a dead
 *  key (`key` reads "Dead") or types something else. Shift and Alt must be up
 *  (AltGr is Ctrl+Alt on Windows). */
export function isViewChord(e: ChordKey): boolean {
  if (e.ctrlKey !== VIEW_CHORD.ctrlKey || e.shiftKey !== VIEW_CHORD.shiftKey) return false;
  if (e.altKey !== VIEW_CHORD.altKey || e.metaKey !== VIEW_CHORD.metaKey) return false;
  return String(e.key ?? "") === VIEW_CHORD.key || e.code === VIEW_CHORD.code;
}

/** The view chord as the keyboard labels it. Control on a Mac too. */
export const VIEW_CHORD_LABEL = "Ctrl+`";

/** THE CHAT | TERM CHORD: Control, Shift and the backtick, the view chord's
 *  sibling. Ctrl + ` is Board or Workspace; with Shift it is the focused
 *  pane's Chat or Term. Free everywhere the view chord is: xterm.js sends no
 *  byte for it, Claude Code and Codex bind nothing on it, no browser reserves
 *  it, and Cmd + ` (the OS's window switch) is not it. Matched by the key's
 *  position, since Shift and a layout change the character it types. */
export function isChatViewChord(e: ChordKey): boolean {
  if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return false;
  return e.code === VIEW_CHORD.code || e.key === "~" || e.key === "`";
}

/** The Chat | Term chord as the shortcut sheet writes it, a chip to a key. */
export const CHAT_VIEW_CAP = "Ctrl + Shift + `";
export const CHAT_VIEW_MAC_CAP = "⌃ ⇧ `";

/** The release chord, spelled out once. Everything below reads it from here,
 *  so a change of chord is a change to this object and its label. */
export const RELEASE_CHORD = Object.freeze({ key: "x", code: "KeyX", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false });

/** Is this keystroke the chord that gives the keys back to the board? Any
 *  event type: the keyup and keypress of the chord must stay out of xterm too. */
export function isReleaseChord(e: ChordKey): boolean {
  if (e.ctrlKey !== RELEASE_CHORD.ctrlKey || e.shiftKey !== RELEASE_CHORD.shiftKey) return false;
  if (e.altKey !== RELEASE_CHORD.altKey || e.metaKey !== RELEASE_CHORD.metaKey) return false;
  const key = String(e.key ?? "");
  if (/^[a-z]$/i.test(key)) return key.toLowerCase() === RELEASE_CHORD.key;
  // Not a Latin letter: a Cyrillic, Greek or other layout. The key's position
  // is the only thing that still says X.
  return e.code === RELEASE_CHORD.code;
}

/** MOVE TO NEW WINDOW, the deck's own chord like the release chord:
 *  Control, Shift and O. xterm sends no byte for a Ctrl+Shift letter, no
 *  browser reserves it, and Claude Code and Codex bind nothing on it. Control on
 *  a Mac too, as the release chord is. */
export const DETACH_CHORD = Object.freeze({ key: "o", code: "KeyO", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false });

/** Is this keystroke the Move to new window chord? Any event type, so its keyup
 *  and keypress stay out of xterm too. */
export function isDetachChord(e: ChordKey): boolean {
  if (e.ctrlKey !== DETACH_CHORD.ctrlKey || e.shiftKey !== DETACH_CHORD.shiftKey) return false;
  if (e.altKey !== DETACH_CHORD.altKey || e.metaKey !== DETACH_CHORD.metaKey) return false;
  const key = String(e.key ?? "");
  if (/^[a-z]$/i.test(key)) return key.toLowerCase() === DETACH_CHORD.key;
  return e.code === DETACH_CHORD.code;
}

/** The chord as the keys in front of the reader label it. */
export function detachChordLabel(platform: string): string {
  return isApplePlatform(platform) ? "⌃⇧O" : "Ctrl+Shift+O";
}

/** The chord as the keys in front of the reader label it, for the keys bar
 *  and the ⌨ control's tooltip. Control on a Mac too — see the header. */
export function releaseChordLabel(platform: string): string {
  return isApplePlatform(platform) ? "⌃⇧X" : "Ctrl+Shift+X";
}

/** The catalog key of the chord in words, for a screen reader — "⌃⇧X" is read
 *  as symbols, or not at all. The same on every platform, as the chord is. */
export const RELEASE_CHORD_SPOKEN_MSG = "board.keys.releaseChordSpoken";

// ── 1. the pane ─────────────────────────────────────────────────────────────

export type PaneDirection = "left" | "right" | "up" | "down";

export const PANE_ARROWS: ReadonlyMap<string, PaneDirection> = new Map([
  ["ArrowLeft", "left"], ["ArrowRight", "right"], ["ArrowUp", "up"], ["ArrowDown", "down"],
]);

/** The split-pane chord as the status bar writes a chord, in one cap. */
export function paneFocusChordLabel(apple = isApplePlatform(platformName()), desktop = inDesktopApp()): string {
  if (!apple) return "Ctrl+Shift+↑↓←→";
  return desktop ? "⌘⌥ ↑↓←→" : "⌥⇧ ↑↓←→";
}

/** The same chord as the shortcut sheet writes one, a chip to a key
 *  (KeyboardHelp.tsx, capChips): `cap` elsewhere, `macCap` on a Mac. */
export const PANE_FOCUS_CAP = "Ctrl + Shift + ↑↓←→";
export function paneFocusMacCap(desktop = inDesktopApp()): string {
  return desktop ? "⌘ ⌥ ↑↓←→" : "⌥ ⇧ ↑↓←→";
}

export function paneFocusDirection(e: ChordKey, apple = isApplePlatform(platformName()), desktop = inDesktopApp()): PaneDirection | null {
  const matches = apple
    ? e.altKey && !e.ctrlKey && (desktop ? e.metaKey && !e.shiftKey : e.shiftKey && !e.metaKey)
    : e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
  return matches ? PANE_ARROWS.get(e.key) ?? null : null;
}

/** The attribute that marks the pane: every element under it hands every key
 *  to the session. On the element that holds the terminal, not on the stage's
 *  header or keys bar — those are where focus goes when the keys go back to the
 *  board, and from there j, k and n must work. */
export const TERMINAL_PANEL_SELECTOR = "[data-terminal-panel]";

/** The attribute on the pane that carries the name the stage's header shows,
 *  so the status bar can say whose keys these are without knowing the stage. */
export const PANE_NAME_ATTR = "data-terminal-name";

/** The name of the session whose pane holds this element, or null when the
 *  element is outside every pane. A pane with no name still answers (""). */
export function paneNameOf(el: { closest?: (selector: string) => { getAttribute?: (name: string) => string | null } | null } | null | undefined): string | null {
  if (typeof el?.closest !== "function") return null;
  const pane = el.closest(TERMINAL_PANEL_SELECTOR);
  return pane ? pane.getAttribute?.(PANE_NAME_ATTR) ?? "" : null;
}

/** Whether a keystroke's target sits inside the pane. Structural: the window
 *  and the document reach a listener with no `closest` at all, and neither is
 *  in a pane. */
export function inTerminalPanel(target: { closest?: (selector: string) => unknown } | null | undefined): boolean {
  return typeof target?.closest === "function" && target.closest(TERMINAL_PANEL_SELECTOR) != null;
}

// ── 2. inside xterm ─────────────────────────────────────────────────────────

/** What Shift+Enter sends: ESC CR, the sequence Claude Code reads as a newline
 *  in the prompt rather than a submit (its multiline input docs, "Option+Enter",
 *  which is the same bytes). */
export const SHIFT_ENTER_INPUT = "\x1b\r";

/** The keystroke fields xterm's custom key handler is handed. */
export interface TerminalKey extends ChordKey {
  type: string;
  isComposing?: boolean;
  keyCode?: number;
}

/** What becomes of a keystroke inside xterm: `release`, `newline`, `copy`,
 *  `meta` and `send` are kept from xterm (`newline`, `meta` and `send` send
 *  something of their own), `zoom` sizes the pane's text
 *  (terminal-text-size.ts), `paste` is kept from xterm and pasted as
 *  pasteWay says, the pane sending the text up (isPasteChord), everything else —
 *  Escape always — goes to it. */
export type TerminalKeyOutcome = "release" | "view" | "zoom" | "newline" | "copy" | "paste" | "meta" | "send" | "pass";

/**
 * CONTROL WITH A SYMBOL, as xterm, GNOME Terminal and Ghostty send it. xterm.js
 * sends nothing for Ctrl+/ or Ctrl+2…8, so Claude Code's undo — Ctrl+_, which
 * every native terminal also sends for Ctrl+/ — needed Shift as well here.
 * Matched by the character the key types, so a layout's own / is the one that
 * counts. (In a browser tab Ctrl+1…8 switch tabs before the page sees them;
 * the desktop app passes them.)
 */
export const CONTROL_SYMBOLS: Readonly<Record<string, string>> = Object.freeze({
  "/": "\x1f", "2": "\x00", "3": "\x1b", "4": "\x1c", "5": "\x1d", "6": "\x1e", "7": "\x1f", "8": "\x7f", "^": "\x1e",
});

/** The byte a Control chord with a symbol sends, or null. */
export function controlSymbolInput(e: ChordKey): string | null {
  if (!e.ctrlKey || e.altKey || e.metaKey) return null;
  return Object.prototype.hasOwnProperty.call(CONTROL_SYMBOLS, e.key) ? CONTROL_SYMBOLS[e.key] : null;
}

/**
 * LINE EDITING ON A MAC, as Ghostty, iTerm2's natural text editing and VS
 * Code's terminal do it: Cmd+Left and Cmd+Right go to the start and end of the
 * line (^A, ^E), Cmd+Backspace deletes back to the start (^U), and Option+Left
 * and Option+Right move by word (ESC b, ESC f) — the keys a Mac user's hands
 * already know, which xterm.js sent nothing (Cmd) or a CSI the shell does not
 * bind (Option) for. Claude Code's prompt, bash and zsh all read these.
 */
export function macEditInput(e: ChordKey): string | null {
  if (e.ctrlKey || e.shiftKey) return null;
  if (e.metaKey && !e.altKey) {
    if (e.key === "ArrowLeft") return "\x01";
    if (e.key === "ArrowRight") return "\x05";
    if (e.key === "Backspace") return "\x15";
  }
  if (e.altKey && !e.metaKey) {
    if (e.key === "ArrowLeft") return "\x1bb";
    if (e.key === "ArrowRight") return "\x1bf";
  }
  return null;
}

/**
 * COPY IS CTRL+SHIFT+C, as in GNOME Terminal, Konsole and VS Code's terminal,
 * and Ctrl+C when text is selected (isInterruptChord). Without a selection
 * Ctrl+C is the session's (it stops a turn), and Chrome opens its element
 * picker on Ctrl+Shift+C unless the page takes the key. xterm.js sends no byte
 * for a Ctrl+Shift letter (see THE RELEASE CHORD above), so the chord costs the
 * session nothing — Claude Code's own ctrl+shift+c, its fullscreen copy, could
 * never have arrived through this pane. With nothing selected it does nothing,
 * and still never reaches the browser. Cmd+C on a Mac is left to xterm, which
 * copies through the browser's own copy event. Ctrl+Shift+V needs nothing: it
 * is the browser's plain-text paste, which arrives as a paste event and goes
 * up whole like any other paste.
 */
export function isCopyChord(e: ChordKey): boolean {
  if (!e.ctrlKey || !e.shiftKey || e.altKey || e.metaKey) return false;
  const key = String(e.key ?? "");
  return /^[a-z]$/i.test(key) ? key.toLowerCase() === "c" : e.code === "KeyC";
}

/**
 * CTRL+C IS THE INTERRUPT, unless text is selected. With a selection it copies
 * it, as the owner asked for every OS and every pane, as Windows Terminal and
 * VS Code's terminal do: a selection means "I want this text", and the ^C that
 * would have gone to the program is not wanted at that moment. With nothing
 * selected the key is the program's and xterm sends ^C, the stop Claude Code
 * and every shell read. This only says which key it is; whether a selection
 * exists is the pane's to say (copyKeyGate). Matched by letter or by position,
 * as copy is, for a Cyrillic layout's C key. Cmd+C on a Mac is not this chord:
 * xterm copies it through the browser's own copy event.
 */
export function isInterruptChord(e: ChordKey): boolean {
  if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return false;
  const key = String(e.key ?? "");
  return /^[a-z]$/i.test(key) ? key.toLowerCase() === "c" : e.code === "KeyC";
}

/**
 * The copy keys of a pane, ahead of the pane's own key rule, so that every
 * pane copies the same way — the device terminals too, whose rule takes every
 * key. Ctrl+Shift+C always, and Ctrl+C while something is selected. A taken
 * key is prevented, copied and refused to xterm (the caller returns false for
 * it), and the selection is the copy's to clear, so the next Ctrl+C is the
 * interrupt again. The keypress and keyup of a taken keydown are refused too:
 * by then the selection is gone, so without that memory a browser's keypress
 * for Ctrl+C would be read as an interrupt and send ^C after the copy. The
 * answer is true when the key was taken.
 */
export function copyKeyGate(pane: { hasSelection(): boolean; copy(): void }): (e: TerminalKey & { preventDefault(): void }) => boolean {
  let held = false;
  return e => {
    const chord = isCopyChord(e) || isInterruptChord(e);
    if (e.type !== "keydown") {
      if (!held || !chord) return false;
      if (e.type === "keyup") held = false;
      return true;
    }
    if (!isCopyChord(e) && !(isInterruptChord(e) && pane.hasSelection())) {
      held = false;
      return false;
    }
    e.preventDefault();
    pane.copy();
    held = true;
    return true;
  };
}

/**
 * CTRL+V IS A PASTE, on every keyboard. xterm.js would send ^V and cancel the
 * key, so the browser never pasted and the program had to read the clipboard
 * itself: Claude Code does that through PowerShell on Windows and osascript on
 * a Mac, looking for a picture first and then for text, which took seconds for
 * a line of text. Now the text goes up at once, as Cmd+V's and Ctrl+Shift+V's
 * does, and a clipboard with no text still reaches the program as ^V, so
 * Claude Code reads a screenshot as it did. Cmd+V and Ctrl+Shift+V are not
 * this chord and paste as before. Matched by letter or by position, as copy
 * is, for a Cyrillic layout's V key. How the paste is made differs by
 * keyboard (pasteWay).
 */
export function isPasteChord(e: ChordKey): boolean {
  if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return false;
  const key = String(e.key ?? "");
  return /^[a-z]$/i.test(key) ? key.toLowerCase() === "v" : e.code === "KeyV";
}

/**
 * HOW CTRL+V'S PASTE IS MADE. `browser` on Windows and Linux, whose browsers
 * paste on Ctrl+V: the key is kept from xterm and not prevented, and the
 * browser's paste reaches the pane's paste listener (use-terminal-session.ts),
 * as in Windows Terminal. `read` on a Mac, whose browsers paste on Cmd+V only:
 * the key is kept from xterm and from the browser, and the pane reads the
 * clipboard's text itself (ctrl-v-paste.ts).
 */
export type PasteWay = "browser" | "read";
export function pasteWay(apple = isApplePlatform(platformName())): PasteWay {
  return apple ? "read" : "browser";
}

/**
 * OPTION ON A MAC. Claude Code binds Meta+P (model picker), Meta+O (fast mode),
 * Meta+T (thinking), and Alt+B / Alt+F / Alt+D / Alt+Y (word motion and paste
 * history), and on a Mac those arrive only from a terminal set to send Option
 * as Meta (code.claude.com/docs/en/terminal-config). xterm.js's own switch for
 * that, macOptionIsMeta, would take Option away from every layout that types
 * with it — ö, ł, @ — so it stays off, and only these letters are rewritten.
 * Each is matched by the glyph Option types on it under the US layout as well
 * as by its position: a Polish layout's Option+O types "ó", which is a letter
 * the reader wants, so it goes through untouched. Option+Enter needs nothing,
 * since xterm already sends ESC CR for it.
 */
export const MAC_META_KEYS: Readonly<Record<string, { code: string; glyph: string }>> = Object.freeze({
  p: { code: "KeyP", glyph: "π" },
  o: { code: "KeyO", glyph: "ø" },
  t: { code: "KeyT", glyph: "†" },
  b: { code: "KeyB", glyph: "∫" },
  f: { code: "KeyF", glyph: "ƒ" },
  d: { code: "KeyD", glyph: "∂" },
  y: { code: "KeyY", glyph: "¥" },
});

/** The letter a Mac Option chord stands for, or null. */
export function macMetaLetter(e: ChordKey): string | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  for (const [letter, k] of Object.entries(MAC_META_KEYS)) {
    if (e.code === k.code && e.key === k.glyph) return letter;
  }
  return null;
}

/**
 * The keystroke's fate. `apple` is whether the keyboard is a Mac's; it decides
 * only the Option chords, read from the browser when not given.
 */
export function terminalKeyOutcome(e: TerminalKey, apple = isApplePlatform(platformName())): TerminalKeyOutcome {
  // Escape is the session's, whatever is held with it: it interrupts Claude
  // Code mid-turn, closes its dialogs and declines a permission prompt, and a
  // pane that kept it would leave a running agent with no brake.
  if (e.key === "Escape") return "pass";
  if (isReleaseChord(e)) return "release";
  // Ctrl + backtick is the deck's, Board or Workspace, also with the keys in the pane:
  // kept from the session, and acted on by the window listener
  // (use-deck-shortcuts.ts), the way the release chord is.
  if (isViewChord(e)) return "view";
  if (isChatViewChord(e)) return "view";
  if (isDetachChord(e)) return "view";
  // Ctrl (⌘ on a Mac) with =, - or 0 zooms the pane's text, as a native
  // terminal's does, rather than the browser's whole page. Shift with minus
  // is Ctrl+_, the undo the session reads, and stays the session's.
  if (textSizeChord(e, apple)) return "zoom";
  // An input method composing CJK text owns Enter: it commits the
  // composition. keyCode 229 is what a browser reports while one is active,
  // including on the keydown that ends it, where isComposing can already read
  // false.
  if (e.isComposing || e.keyCode === 229) return "pass";
  if (e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) return "newline";
  if (isCopyChord(e)) return "copy";
  if (isPasteChord(e)) return "paste";
  if (controlSymbolInput(e)) return "send";
  if (apple && macEditInput(e)) return "send";
  if (apple && macMetaLetter(e)) return "meta";
  return "pass";
}

/** What a kept keystroke sends to the session on its keydown, if anything. */
export function terminalKeyInput(e: TerminalKey, outcome: TerminalKeyOutcome, apple = isApplePlatform(platformName())): string | null {
  if (outcome === "newline") return SHIFT_ENTER_INPUT;
  if (outcome === "send") return controlSymbolInput(e) ?? (apple ? macEditInput(e) : null);
  if (outcome === "meta") {
    const letter = macMetaLetter(e);
    return letter ? `\x1b${letter}` : null;
  }
  return null;
}

/**
 * The function to give xterm's `attachCustomKeyEventHandler`. It returns
 * whether xterm may process the event, as that API wants.
 *
 * THE RELEASE IS NOT DONE HERE. Returning false makes xterm 6 leave the event
 * alone before it cancels anything (CoreBrowserTerminal `_keyDown`: the custom
 * handler is asked first and a false return ends the method), so the keydown
 * goes on bubbling to the deck's window listener — and that listener, which
 * owns every key in the pane, is the one that releases (use-deck-shortcuts.ts).
 * One owner means the chord cannot release twice, and it works the same from
 * anywhere in the pane, not only from xterm's textarea. What this does is keep
 * the chord out of the session and stop the browser's own meaning for it:
 * Firefox flips a text field's direction on Ctrl+Shift+X unless the page
 * prevents it.
 *
 * SHIFT+ENTER IS SENT ONCE. xterm would otherwise send CR on the keydown —
 * submitting the prompt — and a keydown xterm skips is followed by a keypress
 * it does NOT skip, which would send the CR anyway. So the keydown sends ESC
 * CR and is prevented (a prevented keydown has no keypress), and a keypress or
 * keyup of the same chord is refused as well, for a browser that sends one.
 */
export function terminalKeyHandler({ sendInput, apple, paste }: { sendInput: (data: string) => void; apple?: boolean; paste?: () => void }): (e: KeyboardEvent) => boolean {
  return (e: KeyboardEvent) => {
    const outcome = terminalKeyOutcome(e, apple);
    if (outcome === "pass") return true;
    // Not prevented where the browser pastes on it (pasteWay): that paste is
    // what this key is for. On a Mac the pane makes the paste itself.
    if (outcome === "paste") {
      if (pasteWay(apple) === "read" && e.type === "keydown") {
        e.preventDefault();
        paste?.();
      }
      return false;
    }
    if (e.type === "keydown") {
      e.preventDefault();
      const input = terminalKeyInput(e, outcome, apple);
      if (input) sendInput(input);
    }
    return false;
  };
}

// ── 3. the board, while the stage is open ───────────────────────────────────

/** How long j or k must rest before the stage follows the board's focus. A held
 *  j passes a session every ~33ms; attaching to each would open a socket per
 *  session and replay every seed it passed. 160ms is the prototype's figure:
 *  longer than a key repeat, shorter than a deliberate look. */
export const STAGE_FLIP_REST_MS = 160;

/** What a board key does while the stage is open. */
export type StageKeyIntent =
  | { kind: "step"; direction: 1 | -1 }
  | { kind: "focus-pane" }
  | { kind: "next-ask" };

/**
 * The board's meaning for a keystroke while the stage is open, or null when
 * the stage has no claim on it and the deck's ordinary rules decide — which,
 * for every key not listed here, is exactly what they decided before the stage
 * existed.
 *
 * j/k step through the sessions and keep repeating, the way they do on the
 * canvas. Enter and i hand the keys to the pane; n and w take the next ask, w
 * because it already meant "the session waiting on you" (#825). Every letter
 * in both cases, as the deck binds them.
 *
 * TWO GATES, and they are the deck's own. Nothing over a dialog: a stray j
 * behind a modal must not move the stage under it. And nothing a focused
 * control answers itself — a field being typed in, a select's type-ahead, a
 * button's Enter. A BUTTON'S LETTERS ARE THE EXCEPTION, by the argument #851
 * made for a button the pointer pressed: a button has no use for a letter, and
 * here the reason matters more, because handing the keys back to the board puts
 * focus on a button (the ⌨ control, or the session's own tile) by program, and
 * the keys bar then promises that j works.
 */
export function stageKeyIntent(
  { key, repeat, target, modalOpen }: { key: string; repeat: boolean; target: FocusTarget | null | undefined; modalOpen: boolean },
): StageKeyIntent | null {
  if (modalOpen) return null;
  if (key === "Enter") {
    if (repeat || ownsKeystroke(target, key)) return null;
    return { kind: "focus-pane" };
  }
  if (!/^[jkinw]$/i.test(key)) return null;
  // Except on the button that caught a pane's keys as its connection was lost:
  // the letters still coming were the session's, and an n in mid-word took
  // the next ask and typed the rest into another session's prompt.
  if (target?.caught) return null;
  const letter = key.toLowerCase();
  // A letter on a button is the board's; on anything that types or picks, it
  // is that control's. Asked as the pointer-pressed button #851 already frees.
  if (ownsKeystroke(target ? { ...target, pointerFocused: true } : target, key)) return null;
  if (letter === "j" || letter === "k") return { kind: "step", direction: letter === "j" ? 1 : -1 };
  if (repeat) return null;
  return letter === "i" ? { kind: "focus-pane" } : { kind: "next-ask" };
}

/**
 * The session j (+1) or k (-1) lands on, in the navigator's reading order.
 * Wraps at both ends, like the canvas's j. From a session the navigator does
 * not show — or from none — j starts at the first and k at the last.
 */
export function stepSession(order: readonly string[], from: string | null | undefined, direction: 1 | -1): string | null {
  if (order.length === 0) return null;
  const at = from == null ? -1 : order.indexOf(from);
  if (at < 0) return direction === 1 ? order[0] : order[order.length - 1];
  return order[(at + direction + order.length) % order.length];
}
