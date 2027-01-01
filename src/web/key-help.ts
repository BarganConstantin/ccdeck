// Every keystroke and gesture the deck answers, written down once.
//
// The deck spent three releases getting quieter — the search box went in
// 1.38.0, the sessions counter in 1.39.0, the sessions-list button in 1.41.0 —
// and each of those removals was right on its own. Together they moved the
// product from "several ways to find things, plus shortcuts" to "shortcuts,
// plus a sheet listing them", which is a coherent design and a much less
// forgiving one: the sheet stops being a reminder and becomes the only place a
// feature exists.
//
// Three keys had never reached it. F fits the view, J and K walk the canvas
// agent by agent, and with the search gone J and K are the ONLY way to visit a
// forty-node canvas one agent at a time — undiscoverable, on a deck that had
// just removed the alternatives. The finish sound had a control and no key at
// all, and shift-clicking that control put the user's own parked hooks back,
// which is a recovery action that existed in exactly one place: the source.
//
// So the list lives here rather than inside a component. Three things follow
// from that and all three are the reason:
//
//  - the sheet and the detail rail's short list are rendered from one table, so
//    they cannot drift into disagreeing about what a key does;
//  - a plain-node test can hold the table against App.tsx's keydown handler and
//    fail when a key is bound and not written down (see key-help.test.ts) —
//    which is the check that would have caught F, J and K the day they landed;
//  - the mouse-only gestures get written down at all. A gesture with no key, no
//    control and no documentation is not a feature that shipped; it is one
//    remembered by whoever wrote it.
//
// `binds` is the honest half. It is the literal `e.key` values App.tsx compares
// against, not a pretty spelling, because the test that keeps this table
// complete has to compare like with like.
import type { IntegrationKind } from "./integrations/types";
import { SHIFT_TAPS_CAP } from "./quick-open";
import { isCharacterKey } from "./single-key-shortcuts";
import { t } from "./i18n";
import { CHAT_VIEW_CAP, CHAT_VIEW_MAC_CAP, PANE_FOCUS_CAP, paneFocusMacCap } from "./terminal-keys";

/** One line of the sheet: what you press, and what happens. */
export interface KeyHelpRow {
  /** What the user presses or does, spelled the way it is printed on the cap.
   *  A mouse gesture goes here too — the sheet is about reaching a feature, and
   *  the hand does not care which device the deck listens on. */
  cap: string;
  /** The cap on a Mac, where a chord is spelled with ⌘ rather than Ctrl. Only
   *  a row whose keys differ by platform carries one; the sheet draws it in
   *  place of `cap` on an Apple keyboard (platform.ts). */
  macCap?: string;
  /** What it does, as an action rather than as a promise about the key. The
   *  distinction matters: `ownsKeystroke()` in shortcuts.ts hands every bare
   *  key to whichever control has focus, so "Re-layout (R)" read while focus
   *  sits in a dialog is a small lie. A two-column table of bindings, with the
   *  note the sheet opens on, says the true thing instead. */
  action: string;
  /** The literal `e.key` values the app answers, so a test can hold this table
   *  against the handler rather than against somebody's memory of it. Empty for
   *  a mouse gesture, which binds no key by definition. */
  binds: readonly string[];
  /** True for a row whose key is pressed with Ctrl or Cmd. Its bind is still a
   *  character (","), but a chord is not a single-key shortcut, so the row
   *  stays on the sheet when those are turned off. */
  chord?: boolean;
  /** The integration a row opens. The row is on the sheet only where the deck
   *  offers that kind (integrations/client.ts, kindOffered): a deck that
   *  offers none answers no such key. */
  integration?: IntegrationKind;
  /** What the row does instead where the Command Panel is on, when that is
   *  something else: a click on a card opens its session there rather than
   *  going to it (use-canvas-clicks.ts). keyHelpFor reads it. */
  panelAction?: string;
}

export interface KeyHelpGroup {
  /** A stable name for the group, whatever language its title is in. */
  id: string;
  title: string;
  rows: readonly KeyHelpRow[];
}

/** The one line under the keys (#852).
 *
 *  It used to open the sheet as a paragraph about focus internals, which put a
 *  limitation ahead of the reference the reader came for. #851 removed most of
 *  the cause: a control the pointer just pressed no longer keeps the letter
 *  keys. What is left is a control the KEYBOARD put focus on, which still owns
 *  its keys (a bare "c" from a focused dropdown used to truncate the event
 *  log), and this sheet, which takes focus while it is open. Esc is the way out
 *  of both, and it is the last row of the Deck group — so that is all the
 *  line says. */
export const KEY_HELP_NOTE_MSG = "settings.key.note";

// V4's Figma draws the sheet as groups: Deck, The question, Terminal, Canvas
// and Panels. The rows are the deck's own, sorted into them: the keys that act
// on the whole deck first, the keys that walk the questions waiting on you,
// what the canvas answers (keys and mouse together) and the panels. Where the
// Command Panel is on, Workspace and Terminal come before Canvas
// (keyHelpFor): a reader new to V4 looks for the panes and the terminal
// first, and with the Command Panel off neither has a key to list.
export const KEY_HELP: readonly KeyHelpGroup[] = [
  {
    id: "deck",
    get title() { return t("settings.key.group.deck"); },
    rows: [
      // The chord every desktop app opens its settings with, and the one
      // chord the deck claims for itself (use-deck-shortcuts.ts). Both
      // spellings work on every platform; the sheet prints the one on the
      // keyboard in front of the reader.
      { cap: "Ctrl + ,", macCap: "⌘ ,", get action() { return t("settings.key.all"); }, binds: [","], chord: true },
      { cap: "?", get action() { return t("settings.key.sheet"); }, binds: ["?"] },
      { cap: "C", get action() { return t("settings.key.clear"); }, binds: ["c", "C"] },
      { cap: "R", get action() { return t("settings.key.rearrange"); }, binds: ["r", "R"] },
      // Re-arrange's way back, for the few seconds the canvas offers it, after
      // R or the stack's button alike. A chord, so it stays on the sheet with
      // the single-key shortcuts off, where the button still re-arranges.
      { cap: "Ctrl + Z", macCap: "⌘ Z", get action() { return t("settings.key.undo"); }, binds: ["z", "Z"], chord: true },
      // Settings at its Sounds section, on every machine. V opened the topbar
      // speaker's quick popover (#826) until the speaker left the bar
      // (2026-10-07); everything that popover held is in this section.
      { cap: "V", get action() { return t("settings.key.sound"); }, binds: ["v", "V"] },
      // The one-press route to silence from anywhere, and the only one with no
      // dialog in the way: the switch it flips is in Settings › Sounds, the
      // row above.
      { cap: "Shift + M", get action() { return t("settings.key.mute"); }, binds: ["m", "M"] },
      // Every theme in turn, in Settings › Appearance's order, not a
      // light/dark pair — and from inside a dialog too, the one letter that
      // goes through one (use-deck-shortcuts.ts).
      { cap: "T", get action() { return t("settings.key.theme"); }, binds: ["t", "T"] },
      { cap: "Esc", get action() { return t("settings.key.esc"); }, binds: ["Escape"] },
    ],
  },
  {
    id: "question",
    get title() { return t("settings.key.group.question"); },
    rows: [
      { cap: "W", get action() { return t("settings.key.waiting"); }, binds: ["w", "W"] },
      // New in 4.0. N walks the same queue as W (one cursor), and Shift+N goes
      // the other way, so the row binds the letter and the sheet says Shift
      // the way it does for Shift + Enter. With the Command Panel open both
      // are its "next ask" (terminal-keys.ts), as n was before 4.0.
      { cap: "N", get action() { return t("settings.key.nextWaiting"); }, binds: ["n", "N"] },
      { cap: "Shift + N", get action() { return t("settings.key.prevWaiting"); }, binds: ["N"] },
    ],
  },
  {
    id: "canvas",
    get title() { return t("settings.key.group.canvas"); },
    rows: [
      { cap: "J", get action() { return t("settings.key.next"); }, binds: ["j", "J"] },
      { cap: "K", get action() { return t("settings.key.prev"); }, binds: ["k", "K"] },
      { cap: "P", get action() { return t("settings.key.peek"); }, binds: ["p", "P"] },
      { cap: "F", get action() { return t("settings.key.fit"); }, binds: ["f", "F"] },
      { cap: "Z", get action() { return t("settings.key.zoom"); }, binds: ["z", "Z"] },
      { cap: "Delete", get action() { return t("settings.key.delete"); }, binds: ["Delete"] },
      // Tab binds no key of the deck's: it is the browser's, and it is here
      // because reaching a card is the step every row under it depends on.
      { cap: "Tab", get action() { return t("settings.key.tab"); }, binds: [] },
      { cap: "Enter", get action() { return t("settings.key.enter"); }, binds: ["Enter"] },
      { cap: "Shift + Enter", get action() { return t("settings.key.shiftEnter"); }, binds: ["Enter"] },
      { get cap() { return t("settings.key.cap.drag"); }, get action() { return t("settings.key.drag"); }, binds: [] },
      { get cap() { return t("settings.key.cap.shiftClick"); }, get action() { return t("settings.key.shiftClick"); }, binds: [] },
      // With the Command Panel on, the click opens the card's session in it
      // and the camera stays put (use-stage.ts onNodeClick).
      { get cap() { return t("settings.key.cap.click"); }, get action() { return t("settings.key.click"); }, get panelAction() { return t("settings.key.clickPanel"); }, binds: [] },
      { get cap() { return t("settings.key.cap.doubleClick"); }, get action() { return t("settings.key.doubleClick"); }, binds: [] },
      { get cap() { return t("settings.key.cap.hover"); }, get action() { return t("settings.key.hover"); }, binds: [] },
    ],
  },
  {
    id: "panels",
    get title() { return t("settings.key.group.panels"); },
    rows: [
      // Quick open (quick-open.ts): every row below, and the sessions, the
      // settings and the themes, by name. A chord, so it stays on the sheet
      // with the single-key shortcuts off; ⌘ on a Mac, where Ctrl+K belongs
      // to the text field.
      { cap: "Ctrl + K", macCap: "⌘ K", get action() { return t("settings.key.quick"); }, binds: ["k", "K"], chord: true },
      // Its other way in, from anywhere the chord answers and from the
      // terminal too: Shift tapped twice on its own (quick-open.ts,
      // shiftTaps). No letter, so it stays with the single keys off.
      { cap: SHIFT_TAPS_CAP, get action() { return t("settings.key.quickShift"); }, binds: ["Shift"], chord: true },
      { cap: "U", get action() { return t("settings.key.usage"); }, binds: ["u", "U"] },
      { cap: "S", get action() { return t("settings.key.sessions"); }, binds: ["s", "S"] },
      // The list's own key (internal #101), on the row that has focus, in
      // both views: answered by the row (RailParts.tsx), not by the deck's
      // handler, and a named key, so it stays with the single keys off.
      { cap: "F2", get action() { return t("settings.key.rename"); }, binds: ["F2"] },
      // V4 calls the detail panel the Inspector, on its door as here.
      { cap: "D", get action() { return t("settings.key.detail"); }, binds: ["d", "D"] },
      { cap: "H", get action() { return t("settings.key.history"); }, binds: ["h", "H"] },
      // Drawn where a CLI with accounts is, and the key is guarded the same way:
      // see the handler in use-deck-shortcuts.ts.
      { cap: "A", get action() { return t("settings.key.accounts"); }, binds: ["a", "A"] },
      // #826: the three topbar panels that were pointer-only.
      { cap: "M", get action() { return t("settings.key.machine"); }, binds: ["m", "M"] },
      { cap: "B", get action() { return t("settings.key.bw"); }, binds: ["b", "B"] },
      // Drawn once a Jira connection exists (#2178); the key does nothing before.
      // On the sheet only where the deck offers Jira (keyHelpFor).
      { cap: "I", get action() { return t("settings.key.jira"); }, binds: ["i", "I"], integration: "jira" },
    ],
  },
];

/** Ctrl + backtick, Board or Workspace. Kept out of KEY_HELP itself: it is on the sheet
 *  only where the Command Panel is on (keyHelpFor's `workspace`), and with it
 *  off the sheet is the table above, unchanged. A chord, so it stays with the
 *  single keys off; Control on a Mac too (Cmd + backtick is the OS's window switch). */
export const WORKSPACE_KEY_ROW: KeyHelpRow = {
  cap: "Ctrl + `",
  get action() { return t("settings.key.workspace"); },
  binds: ["`"],
  chord: true,
};

/** WORKSPACE: how a session gets into a pane and how the keys move between
 *  panes (internal #102), drawn only where the Command Panel is on. The list's
 *  rows answer the first four themselves (RailParts.tsx: the click, Enter,
 *  Shift + Enter and the drag), the deck's handler answers 1 to 4, and only
 *  with panes side by side and the single keys on (use-deck-shortcuts.ts). */
export const WORKSPACE_GROUP: KeyHelpGroup = {
  id: "workspace",
  get title() { return t("settings.key.group.workspace"); },
  rows: [
    WORKSPACE_KEY_ROW,
    { cap: PANE_FOCUS_CAP, get macCap() { return paneFocusMacCap(); }, get action() { return t("board.keys.focusPane"); }, binds: [], chord: true },
    { cap: CHAT_VIEW_CAP, macCap: CHAT_VIEW_MAC_CAP, get action() { return t("board.chat.alert.keyToggle"); }, binds: ["`", "~"], chord: true },
    { get cap() { return t("settings.key.cap.click"); }, get action() { return t("settings.key.wsClick"); }, binds: [] },
    { cap: "Enter", get action() { return t("settings.key.wsEnter"); }, binds: ["Enter"] },
    { cap: "Shift + Enter", get action() { return t("settings.key.wsBeside"); }, binds: ["Enter"] },
    { get cap() { return t("settings.key.cap.drag"); }, get action() { return t("settings.key.wsDrag"); }, binds: [] },
    { cap: "1 – 8", get action() { return t("settings.key.wsPanes"); }, binds: ["1", "2", "3", "4", "5", "6", "7", "8"] },
  ],
};

/** TERMINAL: the keys while they are in a pane, on the Board's Command Panel
 *  as in Workspace's panes. Every key is the session's there, Escape too, but
 *  for the release chord and the text size (terminal-keys.ts,
 *  terminal-text-size.ts): Control and Shift and X on a Mac as well, the text
 *  size with ⌘ there. All chords, or a named key, so all of it stays with the
 *  single keys off. */
export const TERMINAL_GROUP: KeyHelpGroup = {
  id: "terminal",
  get title() { return t("settings.key.group.terminal"); },
  rows: [
    { cap: SHIFT_TAPS_CAP, get action() { return t("board.keys.shiftCommandsTip"); }, binds: ["Shift"], chord: true },
    { cap: "Ctrl + Shift + X", macCap: "⌃ ⇧ X", get action() { return t("settings.key.release"); }, binds: ["x", "X"], chord: true },
    { cap: "Ctrl + Shift + O", macCap: "⌃ ⇧ O", get action() { return t("settings.key.moveWindow"); }, binds: ["o", "O"], chord: true },
    { cap: "Esc", get action() { return t("settings.key.paneEsc"); }, binds: ["Escape"] },
    { cap: "Ctrl + =", macCap: "⌘ =", get action() { return t("settings.key.textLarger"); }, binds: ["=", "+"], chord: true },
    { cap: "Ctrl + -", macCap: "⌘ -", get action() { return t("settings.key.textSmaller"); }, binds: ["-"], chord: true },
    { cap: "Ctrl + 0", macCap: "⌘ 0", get action() { return t("settings.key.textReset"); }, binds: ["0"], chord: true },
  ],
};

/** Workspace and Terminal, where the Command Panel is on, between The question
 *  and Canvas; and the canvas's click as the Command Panel answers it. */
function withCommandPanel(groups: readonly KeyHelpGroup[]): readonly KeyHelpGroup[] {
  const at = groups.findIndex(group => group.id === "canvas");
  return [...groups.slice(0, at), WORKSPACE_GROUP, TERMINAL_GROUP, ...groups.slice(at)].map(group => (
    group.rows.some(row => row.panelAction !== undefined)
      ? { ...group, rows: group.rows.map(row => (row.panelAction !== undefined ? { ...row, action: row.panelAction } : row)) }
      : group
  ));
}

/** An action naming another row's letter in passing — Delete's "the session
 *  list (S)" — which would point at a dead key with the shortcuts off. */
const SINGLE_KEY_ASIDE = / ?\([A-Z?]\)/g;

/** The sheet as it stands with the single-key shortcuts off (Settings ›
 *  Keyboard, WCAG 2.1.4): only the rows that still do something — the chord,
 *  the named keys and the mouse — with a group that loses every row left out
 *  rather than drawn as an empty heading. With them on, the whole table.
 *  Either way less an integration's row where the deck does not offer its
 *  kind (`offered`; every kind when it is not said). */
export function keyHelpFor(
  singleKeys: boolean,
  offered: (kind: IntegrationKind) => boolean = () => true,
  /** The Command Panel is on (off a phone), so Workspace and the terminal's
   *  keys are the deck's and the sheet says so. */
  workspace = false,
): readonly KeyHelpGroup[] {
  const drawn = (row: KeyHelpRow) => row.integration === undefined || offered(row.integration);
  if (singleKeys && !workspace && KEY_HELP.every(group => group.rows.every(drawn))) return KEY_HELP;
  return (workspace ? withCommandPanel(KEY_HELP) : KEY_HELP)
    .map(group => ({
      ...group,
      rows: group.rows
        .filter(drawn)
        .filter(row => singleKeys || row.chord || !row.binds.some(isCharacterKey))
        .map(row => (singleKeys ? row : { ...row, action: row.action.replace(SINGLE_KEY_ASIDE, "") })),
    }))
    .filter(group => group.rows.length > 0);
}

/** What the sheet says first while the single-key shortcuts are off: that they
 *  are, and where they are turned back on. The place is its own string so the
 *  sheet can keep "Settings › Keyboard" on one line. */
export const KEY_HELP_OFF_TITLE_MSG = "settings.key.offTitle";
export const SINGLE_KEYS_PLACE_MSG = "settings.key.place";

/** The footnote's second sentence while they are on: where the reader whose
 *  letters fire by accident — dictation, a stray hand — turns them off. It
 *  takes the place's name as `{place}`. */
export const KEY_HELP_SWITCH_NOTE_MSG = "settings.key.switchNote";

/** Every `e.key` value the table claims the deck answers, lower-cased so a
 *  test can compare it with the handler's own literals without caring which
 *  case each one is written in. */
export function documentedKeys(): Set<string> {
  const out = new Set<string>();
  for (const group of KEY_HELP) {
    for (const row of group.rows) {
      for (const key of row.binds) out.add(key.toLowerCase());
    }
  }
  // Workspace and Terminal, which the sheet adds where the Command Panel is
  // on: Ctrl + backtick, 1 to 4, the release chord and the text size.
  for (const group of [WORKSPACE_GROUP, TERMINAL_GROUP]) {
    for (const row of group.rows) {
      for (const key of row.binds) out.add(key.toLowerCase());
    }
  }
  return out;
}
