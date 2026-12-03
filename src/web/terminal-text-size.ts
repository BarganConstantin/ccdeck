// How big the terminal's text is: the pane's own zoom, apart from the page's.
//
// THE PAGE'S ZOOM WAS THE ONLY ONE. Ctrl and + over the pane made the whole
// deck bigger — the board, the header, the bar — because the stage drew its
// text at one fixed 13.3px and the browser's zoom was the only way to read it
// larger. A native terminal has its own: Windows Terminal, GNOME Terminal and
// Konsole take Ctrl and = / - / 0, Terminal.app and iTerm2 take ⌘. So does
// the pane now, while it has the keys, and the −/+ in its header does the same
// with the pointer (StageHeader.tsx).
//
// STEPS, AS THE BROWSER'S ZOOM HAS THEM. 100% is the 13.3px the stage has
// always drawn at, the size whose cells are whole pixels on DejaVu Sans Mono
// and Menlo (stage-geometry.ts); the other steps are Chrome's own between
// 67% and 200%, so a reader who knows the browser's −/+ knows these. Below
// two thirds the glyphs stop being readable, above twice the 80 columns a TUI
// needs no longer fit a laptop's screen.
//
// THE SAME KEYS, NOT THE SAME FAMILY. Shift with minus is Ctrl+_ — readline's
// undo, Claude Code's chat:undo — so zoom out is minus WITHOUT Shift; Ctrl+=
// and Ctrl++ (Shift on most layouts) both zoom in, and 0 goes back to 100%.
// Alt is never part of it. On a Mac only ⌘ zooms: Control there is the
// session's, as it is in Terminal.app.
//
// PER TERMINAL, WITH ONE SHARED SIZE BEHIND THEM. Two panes side by side are
// often two different jobs — a log to skim small, a chat to read large — so
// the header's A and the keys size ONLY the terminal they are used in, and the
// same session reopened later is at its size again (the key is the session's
// subjectKey). A terminal nobody sized follows the shared size, the one value
// this file always kept, so a reader who had 125% keeps it everywhere until
// they size one terminal. "Use this size for all terminals" is the way back to
// one size: it makes this terminal's size the shared one and forgets the rest.
//
// KEPT PER BROWSER, NOT PER ACCOUNT. How big a terminal's text should be is
// the screen's question — a laptop's 13" and a 32" monitor want different
// answers for the same person — so it is not one of the settings an account
// carries (account-ui-fields.ts). Another tab of the same deck follows a
// change through the browser's `storage` event.
import { useSyncExternalStore } from "react";
import { readStored, writeStored } from "./storage";
import { isApplePlatform, platformName } from "./platform";
import { noteFeature } from "./feature-use";

export const TERM_TEXT_SIZE_KEY = "agent-dag.term-text-size";
/** The terminals sized on their own: a JSON object of terminal key → step. */
export const TERM_TEXT_SIZE_PANES_KEY = "agent-dag.term-text-size.panes";
/** How many terminals' sizes are kept: the oldest written go first, so a
 *  reader who opens a new session a day does not grow the entry for ever. */
export const MAX_PANE_SIZES = 200;

/** The terminal's font size at 100%: the stage's 13.3px. */
export const BASE_FONT_SIZE = 13.3;

/** The steps, in percent of BASE_FONT_SIZE, as the browser's own zoom steps. */
export const TEXT_STEPS = [67, 75, 80, 90, 100, 110, 125, 150, 175, 200] as const;
export const DEFAULT_STEP = 100;

export type TextStepDirection = "larger" | "smaller" | "reset";

/** A stored or asked-for percent, as one of the steps: the nearest, or 100. */
export function resolveTextStep(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return DEFAULT_STEP;
  let best: number = DEFAULT_STEP;
  for (const s of TEXT_STEPS) if (Math.abs(s - n) < Math.abs(best - n)) best = s;
  return best;
}

/** The step one press away, or the same one at either end. */
export function nextTextStep(current: number, direction: TextStepDirection): number {
  if (direction === "reset") return DEFAULT_STEP;
  const at = TEXT_STEPS.indexOf(resolveTextStep(current) as (typeof TEXT_STEPS)[number]);
  const to = direction === "larger" ? Math.min(TEXT_STEPS.length - 1, at + 1) : Math.max(0, at - 1);
  return TEXT_STEPS[to];
}

export const canGoLarger = (step: number) => resolveTextStep(step) < TEXT_STEPS[TEXT_STEPS.length - 1];
export const canGoSmaller = (step: number) => resolveTextStep(step) > TEXT_STEPS[0];

/** The pixel size xterm is given for a step. Not rounded: 13.3 is not either. */
export function fontSizeFor(step: number): number {
  return Math.round(BASE_FONT_SIZE * resolveTextStep(step)) / 100;
}

/** Which way a keystroke zooms the pane, or null when it is not a zoom key.
 *  `apple`: the keyboard's main modifier is ⌘ rather than Control. */
export function textSizeChord(
  e: { key: string; code?: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean },
  apple = isApplePlatform(platformName()),
): TextStepDirection | null {
  if (e.altKey) return null;
  if (apple ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return null;
  const key = String(e.key ?? "");
  if (key === "=" || key === "+" || e.code === "NumpadAdd") return "larger";
  // Shift with minus is Ctrl+_, the undo a TUI reads: the session's.
  if ((key === "-" || e.code === "NumpadSubtract") && !e.shiftKey) return "smaller";
  if ((key === "0" || e.code === "Digit0" || e.code === "Numpad0") && !e.shiftKey) return "reset";
  return null;
}

/** The three chords as the reader's keyboard labels them, for the control.
 *  `ctrl` is the Control key's name in the reader's language (board.stage.textKeyCtrl: Strg in German). */
export function textSizeKeysLabel(ctrl: string, apple = isApplePlatform(platformName())): string {
  return apple ? "⌘+ · ⌘− · ⌘0" : `${ctrl}++ · ${ctrl}+− · ${ctrl}+0`;
}

// ── the shared size, and the terminals that have their own ─────────────────
//
// THE CACHE HOLDS AS LONG AS THE PAGE LISTENS. The values read are kept, and a
// `storage` event from another window clears them. That listener goes on the
// window with the first read or the first subscriber, and stays for the page's
// life: a window with no terminal open (the main one while its only session is
// in a window of its own, or on the Board) still hears a size set elsewhere, and
// a size set here is kept even where the browser stores nothing.

const listeners = new Set<() => void>();
let cached: number | null = null;
let cachedPanes: Map<string, number> | null = null;
let listening = false;

function listen(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("storage", onStorage);
}

/** The stored map, in the order it was written. Anything that is not an object
 *  of numbers — another build's value, a hand edit — reads as empty, and a
 *  single wrong entry is left out rather than taking the others with it. */
function readPanes(): Map<string, number> {
  const out = new Map<string, number>();
  const raw = readStored(TERM_TEXT_SIZE_PANES_KEY);
  if (!raw) return out;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return out; }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v === "number" && Number.isFinite(v)) out.set(k, resolveTextStep(v));
  }
  return out;
}

function panes(): Map<string, number> {
  if (cachedPanes === null) { listen(); cachedPanes = readPanes(); }
  return cachedPanes;
}

function writePanes(next: Map<string, number>): void {
  cachedPanes = next;
  if (next.size === 0) writeStored(TERM_TEXT_SIZE_PANES_KEY, "{}");
  else writeStored(TERM_TEXT_SIZE_PANES_KEY, JSON.stringify(Object.fromEntries(next)));
}

const emit = () => { for (const l of [...listeners]) l(); };

/** The shared size: the one for terminals that have none of their own. */
export function terminalTextStep(): number {
  if (cached === null) { listen(); cached = resolveTextStep(readStored(TERM_TEXT_SIZE_KEY)); }
  return cached;
}

export function setTerminalTextStep(step: number): void {
  const next = resolveTextStep(step);
  if (next === terminalTextStep()) return;
  cached = next;
  writeStored(TERM_TEXT_SIZE_KEY, String(next));
  emit();
}

/** The step of one terminal: its own, or the shared one. */
export function terminalTextStepFor(key: string): number {
  return panes().get(key) ?? terminalTextStep();
}

/** Give one terminal its own size. Written last means kept longest: the entry
 *  moves to the end, and the oldest beyond MAX_PANE_SIZES are dropped. */
export function setTerminalTextStepFor(key: string, step: number): void {
  const next = resolveTextStep(step);
  if (panes().get(key) === next) return;
  const map = new Map(panes());
  map.delete(key);
  map.set(key, next);
  while (map.size > MAX_PANE_SIZES) map.delete(map.keys().next().value as string);
  writePanes(map);
  emit();
}

/** One press of −, + or reset in one terminal, from the header or the
 *  keyboard: a feature the usage reports name (feature-use.ts), the press and
 *  never the size. Reset is 100% for THIS terminal. */
export function stepTerminalTextFor(key: string, direction: TextStepDirection): void {
  noteFeature("terminal-text-size");
  setTerminalTextStepFor(key, nextTextStep(terminalTextStepFor(key), direction));
}

/** One press on the shared size, for terminals that have none of their own. */
export function stepTerminalText(direction: TextStepDirection): void {
  noteFeature("terminal-text-size");
  setTerminalTextStep(nextTextStep(terminalTextStep(), direction));
}

/** "Use this size for all terminals": this terminal's size becomes the shared
 *  one and every terminal's own is forgotten, so they all match. */
export function applySizeToAllTerminals(key: string): void {
  const step = terminalTextStepFor(key);
  const had = panes().size > 0;
  setTerminalTextStep(step);
  if (had) { writePanes(new Map()); emit(); }
}

/** Whether "all" would change anything: another size is shared, or some
 *  terminal has one of its own. */
export function sizeForAllWouldChange(key: string): boolean {
  return panes().size > 0 || terminalTextStep() !== terminalTextStepFor(key);
}

function onStorage(e: StorageEvent) {
  if (e.key !== null && e.key !== TERM_TEXT_SIZE_KEY && e.key !== TERM_TEXT_SIZE_PANES_KEY) return;
  cached = null;
  cachedPanes = null;
  emit();
}

export function subscribeTerminalText(listener: () => void): () => void {
  listen();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The step one terminal's text is at, kept current. */
export function useTerminalTextStepFor(key: string): number {
  return useSyncExternalStore(subscribeTerminalText, () => terminalTextStepFor(key), () => DEFAULT_STEP);
}

/** Whether "Use this size for all terminals" has anything to do, kept current. */
export function useSizeForAllWouldChange(key: string): boolean {
  return useSyncExternalStore(subscribeTerminalText, () => sizeForAllWouldChange(key), () => false);
}

/** For the suite: forget the values read and the listener, as a new page would. */
export function forgetTerminalTextStep(): void {
  cached = null;
  cachedPanes = null;
  if (listening && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  listening = false;
}
