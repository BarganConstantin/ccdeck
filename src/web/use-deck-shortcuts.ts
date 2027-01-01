// Every key the deck answers, and what each one reaches.
//
// Lifted out of App.tsx's `Inner` unchanged: the one window keydown listener,
// Escape's single owner, the gates that leave a focused control and an open
// modal their own keys, and the single-key shortcuts behind them. The handler
// body is byte for byte what it was; what is new is the parameter list, which
// is the first place the deck says, in one list, everything a keystroke can
// read and everything it can do. key-help.ts documents the same keys for the
// reader, and a test holds the sheet against this handler.
//
// The terminal stage added two rules and nothing else (terminal-keys.ts says
// why each is shaped the way it is). A key pressed inside the pane is the
// session's, Escape included, so the handler returns before it reads anything
// — except the release chord, which it answers by giving the keys back to the
// board. And while the stage is open, j/k walk the sessions the navigator
// shows, Enter and i put the keys in the pane, and n and w take the next ask.
// With the stage closed, or the flag off, `stageRef` is absent or not open,
// no element carries the pane's attribute, and every key does exactly what it
// did before; stage-board-keys.test.ts holds the two decks side by side.
//
// The keys the status bar names are counted here as they are answered
// (noteKeyUse, key-learning.ts), so the bar can stop naming a key the reader
// has learned. Only here: a button pressed with the mouse is not a use of its key.
import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";

import { blockedSessions, nextWaiting, prevWaiting } from "./ambient-counts";
import { cardElement, cardOnScreen, isCanvasNodeElement } from "./canvas-node-element";
import { hidePeek, peekedId, showPeek } from "./components/SessionPeek";
import { canvasKeyIntent, shouldReleaseFocusOnEscape } from "./canvas-keys";
import type { ClearSource } from "./clear-confirm";
import { escapeOutcome, modalStack } from "./modal-dismiss";
import { isUndoChord } from "./rearrange-undo";
import { noteKeyUse, type LearnedKey } from "./key-learning";
import { isApplePlatform, platformName } from "./platform";
import { isQuickOpenChord, quickOpenAnswers, shiftTaps } from "./quick-open";
import type { GraphState } from "./reducer";
import type { LodMode } from "./semantic-zoom";
import { isSettingsChord, type SettingsSection } from "./settings";
import { characterKeyMuted, singleKeyShortcutsOn } from "./single-key-shortcuts";
import { CAUGHT_KEYS_ATTR, canvasModalOpen, closesKeySheet, inAnchoredPopover, isBrowserChord, isTypingTarget, keepsThemeKey, ownsKeystroke, type FocusTarget, shortcutBlocked } from "./shortcuts";
import { hasViewToggle, toggleFocusedView } from "./chat-view-memory";
import { isDetachedWindow } from "./window-role";
import { inTerminalPanel, isChatViewChord, isDetachChord, isReleaseChord, isViewChord, paneFocusDirection, PANE_ARROWS, STAGE_FLIP_REST_MS, stageKeyIntent, stepSession, type PaneDirection, type StageKeyIntent } from "./terminal-keys";
import { nextTheme, type Theme } from "./theme";

type Read<T> = { readonly current: T };
type Toggle = Dispatch<SetStateAction<boolean>>;

/** What the keys can read of the terminal stage and ask of it. Callbacks, not
 *  the stage itself: this file is in the first-load chunk and the stage is not,
 *  so it knows the stage only by this shape. */
export interface StageShortcuts {
  /** Whether the stage is open. Closed, it claims no key at all. */
  open: boolean;
  /** The session on the stage now. */
  current: string | null;
  /** The sessions the navigator shows, in its reading order — down the first
   *  column, then the next — which is the order j walks. */
  order: readonly string[];
  /** The session whose navigator tile holds the element a key was pressed on,
   *  if any — so j steps on from the tile the arrows walked to, not from the
   *  stage. Left out, j steps from the stage (or from the flip in progress). */
  sessionAt?: (target: EventTarget | null) => string | null;
  /** Put the board's focus on a session's navigator tile. The stage stays
   *  where it is; it follows once the key has rested. */
  focusTile: (sessionId: string) => void;
  /** Put a session on the stage, and the keys in its pane when asked. */
  switchTo: (sessionId: string, opts: { focusPane: boolean }) => void;
  /** Hand the keys to the pane of the session already on the stage. */
  focusPane: () => void;
  /** The next ask — use-asks.ts decides which. */
  nextAsk: () => void;
  /** Give the keys back to the board: the release chord's answer. */
  release: () => void;
  /** WORKSPACE: "rail" when `order` is the session list's rows and the
   *  stage's session is the pane's. j and k then only walk the list: nothing
   *  opens until a row is pressed (the 160ms flip is the Board's). "board", or
   *  left out, is the navigator and its flip. */
  mode?: "board" | "rail";
  /** WORKSPACE with panes side by side (internal #102): 1 to 4 put the keys in
   *  that pane, left to right then top to bottom. False when there is no such
   *  pane, and the digit goes on as before. */
  focusPaneAt?: (n: number) => boolean;
  focusPaneDirection?: (direction: PaneDirection) => boolean;
}

/** Board or Workspace, as the chord that switches them reaches it. Null, or
 *  not `available`, and the chord is not the deck's at all. */
export interface ViewShortcut {
  available: boolean;
  toggle: () => void;
}

export interface DeckShortcuts {
  // ── what the keys read ──
  /** The element a pointer focused, so a pressed button does not keep the keys (#851). */
  pointerFocusRef: Read<EventTarget | null>;
  /** The nodes React Flow is drawing, to tell a card's wrapper from a drag handle's. */
  nodesRef: Read<ReadonlyArray<{ id: string }>>;
  stateRef: Read<GraphState>;
  primarySelectedIdRef: Read<string | null>;
  providersRef: Read<{ claude: boolean; codex?: boolean }>;
  /** Null until the stored sound flag has been read back. */
  soundOnRef: Read<boolean | null>;
  keyHelpOpenRef: Read<boolean>;
  /** Whether a modal this component knows about is open. */
  modalOpenRef: Read<boolean>;
  /** The blocked session W went to last (#825). Written here, read by the waiting button too. */
  waitingCursorRef: MutableRefObject<string | null>;
  removeSelectedRef: Read<() => void>;
  activateSoundRef: Read<(withShift: boolean) => void>;
  // ── what the keys do ──
  clearSelection: () => void;
  selectAgent: (id: string, additive: boolean, inspect?: boolean) => void;
  focusAgent: (id: string) => void;
  /** j and k's move; true when it landed on a card. */
  stepAgent: (direction: 1 | -1) => boolean;
  focusSession: (sessionId: string) => void;
  requestClear: (source: ClearSource) => void;
  handleRelayout: () => void;
  /** Re-arrange's Undo, while the canvas offers it: true when it put the board
   *  back, false once the offer has gone (use-board-layout.ts). */
  undoRearrange: () => boolean;
  handleFit: () => void;
  togglePause: () => void;
  toggleSessionList: () => void;
  toggleAccountsPanel: () => void;
  setDetailOpen: Toggle;
  setUsageHistoryOpen: Toggle;
  setUsagePanelOpen: Toggle;
  setMachinePanelOpen: Toggle;
  setBrowserWatchOpen: Toggle;
  setKeyHelpOpen: Toggle;
  setTheme: Dispatch<SetStateAction<Theme>>;
  /** The door into Settings that the gear uses too: Cmd/Ctrl+, opens it where
   *  it was left, V at Sounds. */
  openSettings: (section?: SettingsSection) => void;
  /** A connected tracker's panel by kind (#2178), or nothing when that kind
   *  has no connection — the rail button is not drawn then either. */
  openIntegrationRef?: Read<(kind: string) => void>;
  /** Quick open, on ⌘K or Ctrl+K and on two Shift taps (quick-open.ts). */
  openQuickOpen: () => void;
  /** The terminal stage, where the terminal flag put one. Left out, or not
   *  open, and the keys are the deck's as they always were. */
  stageRef?: Read<StageShortcuts | null>;
  /** Ctrl + backtick, Board or Workspace (V4 Workspace). Left out, or not available
   *  (the Command Panel is off), and the chord is left to the page. */
  viewRef?: Read<ViewShortcut | null>;
  /** Ctrl + Shift + O, Move to new window for the pane in focus.
   *  Left out, or null, and the chord is left to the page. */
  detachRef?: Read<(() => void) | null>;
  /** The board's zoom tier (use-zoom-lod.ts). P's peek keeps the hover's rule:
   *  never at the detail distance, where the card already says it all. */
  lodRef?: Read<LodMode | null>;
  /** Workspace's Inspector sheet (1100 to 1319), while it is open: what folds
   *  it. Null otherwise. Escape with the keys inside the sheet folds it; Escape
   *  in the pane never gets here (the terminal's is the agent's). */
  inspectorSheetFoldRef?: Read<(() => void) | null>;
  /** The Inspector door's press (rail-items.tsx, App's toggleInspector): what
   *  D does with nothing selected and no session to pick. */
  inspectorDoorRef?: Read<(() => void) | null>;
}

/** With nothing selected, what D (and the Inspector's door) picks for the
 *  panel to be about: the session that has waited longest, else the card j
 *  would land on. Selecting opens the panel by itself. False when there was
 *  nothing to pick: no session on the board, as on a first run. */
export function pickSessionForInspector(
  state: GraphState,
  focusSession: (sessionId: string) => void,
  stepAgent: (direction: 1 | -1) => boolean,
): boolean {
  const waiting = blockedSessions(state.agents.values());
  if (waiting.length > 0) { focusSession(waiting[0].id); return true; }
  return stepAgent(1);
}

/** N's move (Shift+N's with `back`): the next session blocked on the reader
 *  after the one visited last, oldest first, wrapping, through the cursor W
 *  shares. The command menu's "Next waiting" runs it too. Nothing waiting,
 *  nothing happens. */
export function stepWaiting(
  state: GraphState,
  cursorRef: MutableRefObject<string | null>,
  focusSession: (sessionId: string) => void,
  back = false,
): void {
  const queue = blockedSessions(state.agents.values());
  const to = back ? prevWaiting(queue, cursorRef.current) : nextWaiting(queue, cursorRef.current);
  if (!to) return;
  cursorRef.current = to.id;
  focusSession(to.id);
}

/** What the status bar counts a key the stage answered under (key-learning.ts),
 *  or null: j and k walk the sessions, Enter opens one to type in, n takes the
 *  next ask. i and w make the same moves and the bar names neither; a held key
 *  is one use. */
export function stageKeyLearned(intent: StageKeyIntent, key: string, repeat: boolean): LearnedKey | null {
  if (repeat) return null;
  if (intent.kind === "step") return "sessions";
  if (intent.kind === "focus-pane") return key === "Enter" ? "openAndType" : null;
  return key === "n" || key === "N" ? "nextWaiting" : null;
}

/** What the status bar counts a key the board answered under (key-learning.ts),
 *  or null. On a focused card (`onCard`) Enter is the bar's "↵ select", and
 *  Space, the same press, is unnamed there. Off a card: j and k
 *  walk the cards, n takes the next waiting session, and p peeks, except with
 *  the stage open, where the card a peek would hang off is hidden and p does
 *  nothing. A held key is one use. Written as a table rather than in the
 *  handler's branches, so the handler keeps one comparison per key it binds
 *  (key-help.test.ts counts them). */
export function boardKeyLearned(key: string, repeat: boolean, { onCard = false, stageOpen = false } = {}): LearnedKey | null {
  if (repeat) return null;
  if (onCard) return key === "Enter" ? "select" : null;
  switch (key) {
    case "j": case "J": case "k": case "K": return "cards";
    case "n": case "N": return "nextWaiting";
    case "p": case "P": return stageOpen ? null : "peek";
    default: return null;
  }
}

/** A detached window's one key of the deck's: 1 to 8 put the keys in that
 *  pane. True when it did, with the gates every plain key answers to. */
export function detachedPaneKey(e: Pick<KeyboardEvent, "key" | "repeat">, target: FocusTarget, dialogOpen: boolean, stage: StageShortcuts | null): boolean {
  if (!/^[1-8]$/.test(e.key) || e.repeat || characterKeyMuted(e.key, singleKeyShortcutsOn())) return false;
  if (ownsKeystroke(target, e.key) || dialogOpen || !stage?.open) return false;
  return stage.focusPaneAt?.(Number(e.key)) === true;
}

export function useDeckShortcuts({
  pointerFocusRef, nodesRef, stateRef, primarySelectedIdRef, providersRef, soundOnRef,
  keyHelpOpenRef, modalOpenRef, waitingCursorRef, removeSelectedRef, activateSoundRef,
  clearSelection, selectAgent, focusAgent, stepAgent, focusSession, requestClear,
  handleRelayout, undoRearrange, handleFit, togglePause, toggleSessionList, toggleAccountsPanel,
  setDetailOpen, setUsageHistoryOpen, setUsagePanelOpen, setMachinePanelOpen,
  setBrowserWatchOpen, setKeyHelpOpen, setTheme, openSettings, openIntegrationRef, openQuickOpen, stageRef, viewRef, detachRef, lodRef, inspectorSheetFoldRef,
  inspectorDoorRef,
}: DeckShortcuts): void {
  // keyboard shortcuts
  useEffect(() => {
    // A flip in progress: the session j/k has put the board's focus on, the
    // session the stage showed when the flipping began, and the timer that
    // moves the stage once the key rests. The stage follows the focus the way
    // a channel changes — a held j passes a session every few dozen
    // milliseconds, and attaching to each one would open a socket and replay
    // a seed for every session it passed.
    let flip: { to: string; from: string | null; timer: ReturnType<typeof setTimeout> } | null = null;
    const dropFlip = () => {
      if (flip) clearTimeout(flip.timer);
      flip = null;
    };
    // A dialog covers the canvas (shortcuts.ts canvasModalOpen).
    const dialogOpen = () => canvasModalOpen({ appModal: modalOpenRef.current, dialogDepth: modalStack.dialogDepth() });
    const stageKey = (intent: StageKeyIntent, stage: StageShortcuts, at: EventTarget | null) => {
      if (intent.kind === "step") {
        if (stage.mode === "rail") {
          // Workspace: along the list, and nothing opens. The row is the
          // reader's to press; the pane stays on what it shows.
          const to = stepSession(stage.order, stage.sessionAt?.(at) ?? stage.current, intent.direction);
          if (to != null) stage.focusTile(to);
          return;
        }
        const from = flip ? flip.from : stage.current;
        // On from wherever the board's focus is: the tile the arrows walked
        // to, else the one the flip reached, else the session on the stage.
        const here = stage.sessionAt?.(at) ?? (flip ? flip.to : stage.current);
        const to = stepSession(stage.order, here, intent.direction);
        dropFlip();
        if (to == null) return;
        stage.focusTile(to);
        const timer = setTimeout(() => {
          flip = null;
          // Never under the user's hands: if anything else moved the stage
          // while the key rested — a click on a tile, Next ask — or closed it,
          // the flip that began from the old session is stale, and the hand
          // that moved it last wins.
          const now = stageRef?.current;
          if (!now?.open || now.current !== from || now.current === to) return;
          now.switchTo(to, { focusPane: false });
        }, STAGE_FLIP_REST_MS);
        flip = { to, from, timer };
        return;
      }
      if (intent.kind === "focus-pane") {
        // Enter in the middle of a flip means the session flipped to, now,
        // with the keys in it — not the one the stage has yet to leave.
        const pending = flip;
        dropFlip();
        if (pending && pending.to !== stage.current && pending.from === stage.current) {
          stage.switchTo(pending.to, { focusPane: true });
        } else {
          stage.focusPane();
        }
        return;
      }
      dropFlip();
      stage.nextAsk();
    };
    // P: the peek on the selected card, else on the session that has waited
    // longest (D's pick), else nothing. Opened "by focus" so it shows at once
    // and stays until P or Escape closes it. The card's element is looked up
    // here rather than passed in: React Flow owns the node wrappers. A card
    // that is not on screen cannot carry a peek, so the next candidate gets
    // it; at the detail distance none does, as on hover (use-canvas-clicks.ts).
    const peekSelected = () => {
      if (peekedId() != null) { hidePeek(); return; }
      if (lodRef && (lodRef.current == null || lodRef.current === "detail")) return;
      const state = stateRef.current;
      const selected = primarySelectedIdRef.current;
      const candidates = [selected && state.agents.has(selected) ? selected : null, blockedSessions(state.agents.values())[0]?.id ?? null];
      for (const id of candidates) {
        const card = id ? cardElement(id) : null;
        if (id && card && cardOnScreen(card)) { showPeek(id, card, "focus"); return; }
      }
    };
    const onKey = (e: KeyboardEvent) => {
      // The listener is on window in the bubble phase, so it sees every
      // keystroke aimed at every focused control on the page. Read the four
      // things the rules need off the target — getAttribute rather than the
      // reflected .role property, which older browsers do not expose.
      const el = e.target as (HTMLElement & { type?: string }) | null;
      const caught = el?.hasAttribute?.(CAUGHT_KEYS_ATTR) === true;
      const target: FocusTarget = {
        tagName: el?.tagName,
        isContentEditable: el?.isContentEditable,
        role: el?.getAttribute?.("role"),
        type: el?.type,
        // A catch is the stage's doing even within a press's window, and a
        // button the pointer pressed hands its letters to the deck (#851).
        pointerFocused: el != null && el === pointerFocusRef.current && !caught,
        caught,
      };
      // Inside the terminal pane every key is the session's, and asked before
      // anything else here reads the keystroke. Escape most of all: the branch
      // below blurs a typing target, xterm's input is a <textarea>, and Escape
      // is how Claude Code is interrupted mid-turn — the deck answering it
      // would take the keys away at the moment the agent most needs a brake.
      // The one key that is not the session's is the release chord, whose
      // keydown xterm lets through to here untouched (terminal-keys.ts).
      // Ctrl + backtick is asked first of all, ahead of the pane's own early return: it
      // is Board or Workspace from anywhere, the keys in the terminal included,
      // and it never reaches the session (terminalKeyOutcome keeps it from
      // xterm). A chord, so it answers with the single keys off; held to the
      // dialog gate and to one press per key. Not claimed at all where the
      // Command Panel is off: then it is the page's, as it always was.
      if (isViewChord(e)) {
        const view = viewRef?.current;
        if (view?.available) {
          if (!canvasModalOpen({ appModal: modalOpenRef.current, dialogDepth: modalStack.dialogDepth() })) {
            e.preventDefault();
            if (!e.repeat) noteKeyUse("view");
            if (!e.repeat) view.toggle();
          }
          return;
        }
      }
      // Ctrl + Shift + backtick, the focused pane's Chat or Term
      // (chat-view-memory.ts): from anywhere, the keys in the terminal or in
      // Chat's composer included, as the view chord above. Not claimed where
      // no pane has the switch: then it is the page's.
      if (isChatViewChord(e) && hasViewToggle()) {
        if (!canvasModalOpen({ appModal: modalOpenRef.current, dialogDepth: modalStack.dialogDepth() })) {
          e.preventDefault();
          if (!e.repeat) toggleFocusedView();
        }
        return;
      }
      // Ctrl + Shift + O, the pane in focus to a window of its own:
      // from anywhere, the keys in the terminal included, as the chords
      // above. Not claimed where nothing can move: then it is the page's.
      if (isDetachChord(e) && detachRef?.current) {
        if (!canvasModalOpen({ appModal: modalOpenRef.current, dialogDepth: modalStack.dialogDepth() })) {
          e.preventDefault();
          if (!e.repeat) detachRef.current();
        }
        return;
      }
      if (inTerminalPanel(el)) {
        if (isReleaseChord(e)) {
          e.preventDefault();
          if (!e.repeat) stageRef?.current?.release();
        }
        return;
      }
      if (e.key === "Escape") {
        // One press, one owner. This branch used to clear the canvas selection
        // while whichever modal was on screen closed itself on the same event
        // — every modal listened on window too, so the tool modal shut and the
        // selection behind it vanished with it. The modals queue in
        // modal-dismiss.ts now and only the topmost answers.
        const outcome = escapeOutcome({ overlayOpen: modalStack.depth() > 0, typing: isTypingTarget(target) });
        if (outcome === "dismiss") modalStack.dismissTop();
        else if (outcome === "blur") el?.blur();
        else if (inspectorSheetFoldRef?.current && el?.closest?.(".detail")) {
          // The Inspector's sheet is a fold, not a selection: the keys inside it
          // fold it, and the session stays selected.
          inspectorSheetFoldRef.current();
        } else if (inspectorSheetFoldRef?.current && el?.closest?.(".stage-dock")) {
          // The pane's Escape is the agent's: with the sheet open over it, it
          // never closes the sheet (nor clears the selection the sheet is about).
        } else {
          // And the branch that gave the keyboard its way back. Every control
          // on this deck is a <button> or a role="button", so the gate below
          // — which is right to leave a focused control its own keys — killed
          // all thirteen single-key shortcuts the moment the first Tab landed,
          // for the rest of the session: tabbing off the end of the document
          // wraps to the first control rather than to <body>, and Escape only
          // released focus when the user was typing, which a button never is.
          // Releasing it here is what makes the next j, /, space or l work.
          // The selection still clears on the same press, so nothing about the
          // mouse's Escape changes.
          if (shouldReleaseFocusOnEscape(target)) el?.blur();
          clearSelection();
          // A peek P opened has no focus to lose, so Escape closes it here.
          hidePeek();
        }
        return;
      }
      // The one chord the deck claims: Cmd+, on a Mac and Ctrl+, elsewhere,
      // which is where every desktop app keeps its settings. Asked ahead of
      // the rule below that gives the browser every other chord, and held to
      // the two gates every key here answers to: a field somebody is typing
      // in keeps its keystrokes, and nothing opens behind a dialog that covers
      // the canvas — Settings over a clear prompt would be two things waiting
      // on one Escape.
      // Quick open: ⌘K on a Mac, Ctrl+K elsewhere. A chord, so it answers
      // with the single-key shortcuts off, and held to the dialog gate like
      // the one below. Not to the field gate: the session list's filter is
      // where a reader looking for something already is, and what this opens
      // is the field that finds more. Its own field closes it on the same
      // chord (QuickOpen.tsx), ahead of this listener. Two Shift taps ask
      // the same question (quickOpenAnswers), below.
      // A detached window is the panes alone, and its Quick open is a short
      // one (App.tsx detachedQuickItems): this terminal's commands and the
      // deck's sessions. Settings and the board's keys below are the main
      // window's.
      if (isQuickOpenChord(e, isApplePlatform(platformName()))) {
        if (!quickOpenAnswers({ dialogOpen: dialogOpen(), inPopover: inAnchoredPopover(el) })) return;
        e.preventDefault();
        if (!e.repeat) openQuickOpen();
        return;
      }
      if (e.key === "," && isSettingsChord(e)) {
        if (isDetachedWindow() || isTypingTarget(target)) return;
        if (canvasModalOpen({ appModal: modalOpenRef.current, dialogDepth: modalStack.dialogDepth() })) return;
        e.preventDefault();
        if (!e.repeat) openSettings();
        return;
      }
      // The second chord, and only while it has something to do: ⌘Z or Ctrl+Z
      // puts back the board R just replaced, for as long as the canvas offers
      // it. Held to the same two gates — a field keeps its own undo, and the
      // canvas is not reached behind a dialog — and a chord, so it answers with
      // the single-key shortcuts off. Once the offer has gone the chord is the
      // browser's again, untouched.
      if (isUndoChord(e)) {
        if (isTypingTarget(target)) return;
        if (canvasModalOpen({ appModal: modalOpenRef.current, dialogDepth: modalStack.dialogDepth() })) return;
        if (!e.repeat && undoRearrange()) e.preventDefault();
        return;
      }
      // Ctrl/Cmd/Alt chords are the browser's, not ours — Ctrl+C is copy and
      // Ctrl+R is reload, and both arrive here as the bare letter. Asked before
      // the canvas branch below rather than after the gate it used to sit
      // behind, so that Cmd+Enter on a focused card stays the browser's too.
      if (isBrowserChord(e)) return;
      // A detached window keeps one key of the deck's, 1 to 4 to a pane; the
      // board's single keys are not drawn there, and some would write the main
      // window's panel flags.
      if (isDetachedWindow()) {
        if (detachedPaneKey(e, target, dialogOpen(), stageRef?.current ?? null)) e.preventDefault();
        return;
      }
      // An agent card is the one focusable thing here that is not really a
      // control: React Flow makes every node a tabbable role="button" and then
      // answers Enter itself through a store write that a controlled `nodes`
      // prop skips, so the card announced itself as a button and did nothing at
      // all. This is where the keyboard gets the click's behaviour — including
      // Shift for additive, the way Shift+click already works in onNodeClick.
      // Checked against the array React Flow is rendering rather than trusted
      // from the DOM: the invisible per-session drag handles are wrappers with
      // a data-id too, and they are not agents. They are focusable={false} so
      // no keystroke should ever arrive from one, but selecting an id that is
      // not on the canvas would leave a selection nothing can show or clear.
      const focusedId = isCanvasNodeElement(el) ? el?.getAttribute?.("data-id") : null;
      const focusedNodeId = focusedId && nodesRef.current.some(n => n.id === focusedId) ? focusedId : null;
      const intent = canvasKeyIntent(e, focusedNodeId);
      if (intent.kind === "activate") {
        e.preventDefault();
        // The bar's "↵ select"; Space on a card is the same press, unnamed.
        const selectLearned = boardKeyLearned(e.key, e.repeat, { onCard: true });
        if (selectLearned) noteKeyUse(selectLearned);
        selectAgent(intent.nodeId, intent.additive);
        return;
      }
      // Arrows belong to the card, whatever React Flow does or does not do with
      // them. Delete does not: it is the deck's Remove from board (#1668).
      if (intent.kind === "node") return;
      // WCAG 2.1.4: with Settings › General's switch off, no key that types a
      // character does anything from here down — every letter, `?` and Space
      // — so dictation that lands on the page cannot drive the deck. Asked
      // after the chords, Escape and a focused card's own Enter and Space,
      // which are not this list's; Delete is a named key and stays too.
      if (characterKeyMuted(e.key, singleKeyShortcutsOn())) return;
      // `?` closes the sheet it opened, whatever in the sheet has focus — see
      // closesKeySheet. Asked before the gate below, which kept the key for the
      // sheet's ×, and not on a held key's repeat, which would shut the sheet
      // the same press had just opened.
      if (closesKeySheet({ key: e.key, sheetOpen: keyHelpOpenRef.current, target })) {
        if (!e.repeat) setKeyHelpOpen(false);
        return;
      }
      // T, the next theme, is answered here and nowhere below. It is the one
      // letter that goes through a dialog (the owner's call, 2026-10-23), so
      // it cannot wait for the two gates under this: a dialog puts focus on
      // its first control, which the focused-control gate would hand the
      // letter, and the modal gate drops every letter behind a dialog.
      // keepsThemeKey says who keeps it instead: over a dialog, a field being
      // typed in or a <select>; on the board, whoever that gate would.
      // Settings answered T itself until then; one path now, so one theme per
      // press in every dialog. A held key is one press, as in the table below.
      if (e.key === "t" || e.key === "T") {
        const modalOpen = canvasModalOpen({ appModal: modalOpenRef.current, dialogDepth: modalStack.dialogDepth() });
        if (intent.nodeId == null && keepsThemeKey({ target, modalOpen })) return;
        if (!e.repeat) setTheme(nextTheme);
        return;
      }
      // The board's keys while the stage is open: j/k walk the navigator's
      // sessions and the stage follows, Enter and i put the keys in the pane,
      // n and w take the next ask. Asked ahead of the focused-control gate
      // below because handing the keys back to the board leaves focus on a
      // button, which that gate would let keep its letters — stageKeyIntent
      // applies the same two gates itself, with a button's letters freed.
      // Whatever it declines falls through to the deck's rules unchanged.
      const stage = stageRef?.current;
      if (stage?.open) {
        const stageIntent = stageKeyIntent({
          key: e.key,
          repeat: e.repeat,
          target,
          modalOpen: canvasModalOpen({ appModal: modalOpenRef.current, dialogDepth: modalStack.dialogDepth() }),
        });
        if (stageIntent) {
          e.preventDefault();
          const learned = stageKeyLearned(stageIntent, e.key, e.repeat);
          if (learned) noteKeyUse(learned);
          stageKey(stageIntent, stage, e.target);
          return;
        }
      }
      // A focused control owns its own keys: Space presses a button, letters
      // run a <select>'s type-ahead. Answering them stole the button's
      // activation key and let a bare "c" from a dropdown wipe the event log.
      //
      // A card is exempt. It wears role="button" because React Flow put it
      // there, not because it is a control the user typed into, and the two
      // keys it genuinely owns were answered above — so j still traverses and
      // / still reaches the search box while a card holds focus, which is the
      // whole point of being able to tab onto one.
      if (intent.nodeId == null && ownsKeystroke(target, e.key)) return;
      // A modal is on screen, and focus is not necessarily inside it.
      //
      // The gate above asks the FOCUSED ELEMENT whether it owns the keystroke,
      // which is the right question for a text field and the wrong one here:
      // use-modal-dismiss.ts states outright that "clicking a paragraph of modal
      // text drops focus on <body>", and BODY is in neither KEY_OWNING_TAGS nor
      // KEY_OWNING_ROLES. So reading a tool call's JSON payload, then pressing a
      // letter, ran that letter against the canvas behind the scrim.
      //
      // R is the one that hurt: handleRelayout clears every pin, every stored
      // position and both localStorage keys, so an arrangement the user built by
      // hand was gone with no undo — and they did not see it happen until they
      // closed the modal. H stacked a second modal over the first, Space paused
      // the stream, A/U/L opened panels underneath.
      //
      // This is not a new rule, it is the rule `c` already had: the comment on
      // modalOpenRef above describes this exact focus path, and the fix was
      // applied to the clear path alone. modalOpenRef was already computed and
      // already correct; it just had one caller.
      //
      // `?` is the exception, and only for the sheet itself. It is advertised as
      // a toggle, so it has to be able to close what it opened; over any OTHER
      // modal it would stack a second one, which is what this gate is for.
      // Escape is unaffected — it is answered further up, through modalStack.
      //
      // And the gate asks the stack as well as modalOpenRef (#1175): the nine
      // dialogs a panel opens — processes, history, add, share, the LAN four,
      // a pairing request, the clear prompt — have no flag in this component,
      // so the ref alone let R wipe the layout behind every one of them.
      if (shortcutBlocked({
        key: e.key,
        modalOpen: canvasModalOpen({ appModal: modalOpenRef.current, dialogDepth: modalStack.dialogDepth() }),
        sheetOpen: keyHelpOpenRef.current,
      })) return;
      // A held shortcut acts once. J and K keep repeating so holding them
      // walks through the cards. Space has no global Board action.
      if (e.repeat && !/^[jkJK]$/.test(e.key)) return;
      // 1 to 8: the keys to that pane of a split Workspace (internal #102, CCD-64).
      // Only from here, the deck's own keys: a pane's terminal never reaches
      // this handler, so a digit typed into an agent stays the agent's.
      if (/^[1-8]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey
        && stageRef?.current?.open && stageRef.current.focusPaneAt?.(Number(e.key))) {
        e.preventDefault();
        return;
      }
      // Every key from here down that the status bar names is answered below
      // with no return in between, so it is counted here, once per press:
      // j and k, n, and p (boardKeyLearned).
      const boardLearned = boardKeyLearned(e.key, e.repeat, { stageOpen: !!stageRef?.current?.open });
      if (boardLearned) noteKeyUse(boardLearned);
      if (e.key === "c" || e.key === "C") requestClear("shortcut");
      if (e.key === "r" || e.key === "R") handleRelayout();
      if (e.key === "f" || e.key === "F") handleFit();
      // F is the whole board; Z is the one card the selection is on, framed
      // with its session at a readable size — the ribbon's click, on a key.
      if (e.key === "z" || e.key === "Z") {
        if (primarySelectedIdRef.current) focusAgent(primarySelectedIdRef.current);
      }
      // The detail panel's "Remove from board", one key from a selection — a
      // plain click on a card shuts that panel, so the button alone would sit
      // two gestures away. Delete and not Backspace: Backspace is the key a
      // stray press in the wrong place sends, and only the session list brings a card back.
      if (e.key === "Delete") removeSelectedRef.current();
      // The only way in, now that the topbar's ☰ is gone — and a genuine
      // toggle, so the same key that opened the sidebar closes it again. The
      // panel's own ‹ is the second way out and calls the same setter; Escape
      // is not and never was one, because the session list is an <aside> beside
      // the canvas rather than a modal, so it registers no dismisser with
      // modalStack (see modal-dismiss.ts). The shortcuts sheet below still
      // lists S, which is where the feature is discoverable from now.
      //
      // What removing the button cost the accessibility tree: aria-expanded on
      // that ☰ was the only place the panel's open/closed state was reported,
      // and nothing replaces it. It was never read on THIS path — a key pressed
      // while focus is elsewhere changes a button's state silently — so what is
      // actually lost is the ability to tab to a control and ask. The panel
      // itself is still announced when it is open: it is a named complementary
      // landmark ("Sessions") that the rotor lists, and its close button is the
      // first control in it.
      if (e.key === "s" || e.key === "S") toggleSessionList();
      // The detail panel's keyboard toggle, and no longer its only route. The
      // reopen tab that sat on the canvas edge stays gone, by the owner's
      // decision; what changed (#814, the owner's call on 2026-09-14) is that a
      // plain selection opens the panel — see selectAgent — so a panel closed
      // with its × comes back on the next card clicked instead of waiting for
      // somebody to find this key.
      //
      // With nothing selected (#845) the toggle used to flip a flag that showed
      // nothing — the panel only renders beside a selection — and the next
      // click then opened it by surprise. So D first picks something for the
      // panel to be about: the session that has waited longest, which is what
      // somebody reaching for it with nothing selected most likely wants, or
      // else the card j would land on. Selecting opens the panel by itself.
      // With no session to pick at all (a first run's empty board) that did
      // nothing, so there D is the Inspector door's press, which opens the
      // Inspector on one line saying so (the owner's call, 2026-11-18).
      // A pick D made opens the panel itself as well: in Workspace the waiting
      // session goes on the pane, and a session put on the pane there no longer
      // opens the Inspector by itself (use-workspace-inspector.ts). On the Board
      // the selection has opened it already, and this changes nothing.
      if (e.key === "d" || e.key === "D") {
        if (primarySelectedIdRef.current) setDetailOpen(o => !o);
        else if (!pickSessionForInspector(stateRef.current, focusSession, stepAgent)) inspectorDoorRef?.current?.();
        else setDetailOpen(true);
      }
      if (e.key === "h" || e.key === "H") setUsageHistoryOpen(o => !o);
      if (e.key === "u" || e.key === "U") setUsagePanelOpen(o => !o);
      // Match the accounts rail: either installed provider can open the panel.
      if (e.key === "a" || e.key === "A") { if (providersRef.current.claude || providersRef.current.codex) toggleAccountsPanel(); }
      if (e.key === "j" || e.key === "J") stepAgent(1);
      if (e.key === "k" || e.key === "K") stepAgent(-1);
      // #825: the most urgent move in the deck, on a key. J and K walk every
      // agent in position order; W goes to the session blocked on the reader —
      // the one the "N waiting" button goes to, oldest first — and each press
      // after it to the next, wrapping. Nothing waiting, nothing happens.
      if (e.key === "w" || e.key === "W") {
        const next = nextWaiting(blockedSessions(stateRef.current.agents.values()), waitingCursorRef.current);
        if (next) {
          waitingCursorRef.current = next.id;
          focusSession(next.id);
        }
      }
      // N, new in 4.0, walks the same queue as W through the same cursor, so
      // the two never disagree about which was visited last; Shift+N walks it
      // back. Shift is read off the event, not off the letter's case: a
      // Caps-locked keyboard sends "N" for a plain press, and that is still
      // "next". With the stage open stageKeyIntent has already answered n and
      // Shift+N as "next ask" above and returned, so none of this runs there.
      if (e.key === "n" || e.key === "N") stepWaiting(stateRef.current, waitingCursorRef, focusSession, e.shiftKey);
      // P, new in 4.0: the card's peek (SessionPeek) on a key, without opening
      // anything. P again closes it, and so does Escape (above).
      if (e.key === "p" || e.key === "P") {
        // The stage hides the canvas it would anchor on (opacity 0, inert), so
        // a peek would hang off a card nobody can see: the status bar does
        // not name P in its deck layer either.
        if (!stageRef?.current?.open) peekSelected();
      }
      // M is This machine, B Browser Watch and V Settings at Sounds. Shift+M
      // is the sound switch, from anywhere, once the stored flag has been read
      // back (before that there is nothing to invert). Shift is read off the
      // event, not the letter's case, as N does: Caps Lock sends "M" too.
      if (e.key === "m" || e.key === "M") {
        if (e.shiftKey) {
          if (soundOnRef.current !== null) activateSoundRef.current(e.shiftKey);
        } else {
          setMachinePanelOpen(o => !o);
        }
      }
      if (e.key === "b" || e.key === "B") setBrowserWatchOpen(o => !o);
      if (e.key === "v" || e.key === "V") openSettings("sounds");
      // Jira's panel (#2178), once a Jira connection exists. J would have been
      // the obvious key, and it is the canvas's next agent beside K; I is the
      // other free letter in the name.
      if (e.key === "i" || e.key === "I") openIntegrationRef?.current("jira");
      // The way in that does not depend on already knowing the way in. `?` is
      // the convention, it was unbound, and it is the one key on this list that
      // a user who knows nothing about the deck might still try. Everything it
      // opens is written down in key-help.ts, held against this handler by a
      // test, so the sheet cannot fall behind the keys again.
      if (e.key === "?") setKeyHelpOpen(o => !o);
    };
    // Two clean Shift taps open Quick open, from anywhere in the deck: the
    // canvas, the session list, the side columns, Chat, a field, the terminal.
    // shiftTaps (quick-open.ts) says what a clean tap is. The taps are counted
    // in the capture phase, ahead of every surface, so a key that a surface
    // keeps to itself still ends the run, and so do a mouse button, the wheel,
    // focus moving and the window losing focus. Where they open the field is
    // the chord's own rule (quickOpenAnswers): never over a dialog, Quick open
    // included, so two more taps leave the open field as it is; never from a
    // popover that keeps its keys. Off the terminal it opens at once, through
    // the chord's door, and focus goes back where it was when it closes.
    //
    // In a pane the taps wait QUICK_ACTION_MS first: S, M or an arrow pressed
    // in that window runs Sessions, This machine or the next pane instead,
    // keys the terminal would otherwise have sent to the session.
    const QUICK_ACTION_MS = 230;
    const taps = shiftTaps();
    let quickAction: ReturnType<typeof setTimeout> | null = null;
    const clearQuickAction = () => {
      if (quickAction !== null) clearTimeout(quickAction);
      quickAction = null;
    };
    const resetShift = () => {
      taps.reset();
      clearQuickAction();
    };
    const pointerDown = () => { taps.pointer(true); clearQuickAction(); };
    const pointerUp = () => { taps.pointer(false); };
    const windowBlur = () => { taps.pointer(false); resetShift(); };
    const terminalActive = (target: EventTarget | null) =>
      inTerminalPanel(target as HTMLElement | null) && !dialogOpen();
    const onShiftUp = (e: KeyboardEvent) => {
      // A detached window answers the taps too, with its short Quick open.
      if (!taps.up(e, Date.now())) return;
      const opener = e.target;
      if (!quickOpenAnswers({ dialogOpen: dialogOpen(), inPopover: inAnchoredPopover(opener as HTMLElement | null) })) return;
      if (!inTerminalPanel(opener as HTMLElement | null)) {
        openQuickOpen();
        return;
      }
      quickAction = setTimeout(() => {
        quickAction = null;
        if (document.activeElement === opener && terminalActive(opener)) openQuickOpen();
      }, QUICK_ACTION_MS);
    };
    // Every keydown, in the capture phase: counted for the taps wherever focus
    // is, and in a pane answered before xterm can send an app command to the PTY.
    const onTerminalKey = (e: KeyboardEvent) => {
      const shift = e.key === "Shift";
      // Within the pane's window a Shift starts no new run: the taps have
      // been answered, and the field is on its way.
      if (!(shift && quickAction !== null)) taps.down(e, Date.now());
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || !terminalActive(e.target)) {
        clearQuickAction();
        return;
      }
      const unmodified = !e.ctrlKey && !e.metaKey && !e.altKey;
      if (shift && unmodified) return;

      const stage = stageRef?.current;
      let handled = false;
      if (quickAction !== null) {
        clearQuickAction();
        if (unmodified && !e.shiftKey && !e.repeat) {
          const direction = PANE_ARROWS.get(e.key);
          // S and M open the main window's panels: off in a detached window,
          // which keeps the arrows (they move between its own panes).
          const main = !isDetachedWindow();
          switch (e.key.toLowerCase()) {
            case "s": if (main) { toggleSessionList(); handled = true; } break;
            case "m": if (main) { setMachinePanelOpen(open => !open); handled = true; } break;
            case "escape": handled = true; break;
            default: if (direction) handled = stage?.focusPaneDirection?.(direction) === true;
          }
        }
      }
      if (!handled && stage?.open) {
        const direction = paneFocusDirection(e);
        if (direction) handled = stage.focusPaneDirection?.(direction) === true;
      }
      if (!handled) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onTerminalKey, true);
    window.addEventListener("keyup", onShiftUp, true);
    window.addEventListener("pointerdown", pointerDown, true);
    window.addEventListener("pointerup", pointerUp, true);
    window.addEventListener("pointercancel", pointerUp, true);
    window.addEventListener("wheel", resetShift, { capture: true, passive: true });
    window.addEventListener("focusout", resetShift);
    window.addEventListener("blur", windowBlur);
    window.addEventListener("keydown", onKey);
    return () => {
      resetShift();
      window.removeEventListener("keydown", onTerminalKey, true);
      window.removeEventListener("keyup", onShiftUp, true);
      window.removeEventListener("pointerdown", pointerDown, true);
      window.removeEventListener("pointerup", pointerUp, true);
      window.removeEventListener("pointercancel", pointerUp, true);
      window.removeEventListener("wheel", resetShift, { capture: true });
      window.removeEventListener("focusout", resetShift);
      window.removeEventListener("blur", windowBlur);
      window.removeEventListener("keydown", onKey);
      dropFlip();
    };
  }, [requestClear, handleRelayout, undoRearrange, handleFit, clearSelection, selectAgent, stepAgent, focusSession, focusAgent, togglePause]);
}
