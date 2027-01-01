// The terminal stage, as App holds it: the flag and its switch in Settings, whether the stage is
// open and on what, how wide it is, and every way the deck opens, switches and
// closes it — a click on a card, the waiting chip, the canvas's Terminal
// button, a session list row, the keys, the navigator's tiles.
//
// IN THE FIRST-LOAD CHUNK, SO NOTHING HEAVY. This file is what the deck runs
// whether or not anyone ever turns the terminal on, so it holds state and
// callbacks and no more: the stage, the navigator, the morph and xterm are all
// behind loadStageShell's dynamic import (components/StageSlots.tsx renders
// them through React.lazy), and the rules this hook acts on are pure modules —
// stage-shell.ts for the steps between closed and open, stage-geometry.ts for
// the widths. With the flag off `enabled` stays false, every entry point below
// answers "not mine", no effect touches the page — beyond giving the board back
// its `inert` if the switch went off under a stage — and the deck is the deck
// it was.
//
// THE STAGE SHARES THE CANVAS'S CELL. It is not a seventh grid template beside
// the canvas: the canvas keeps its size, React Flow stays mounted under the
// stage and the navigator — hidden and inert, its camera and its measurements
// intact — and the stage is laid over the cell's right-hand side at a whole
// number of columns (stage-shell.css). Because the canvas never changes size,
// opening the stage never re-packs the board under it, and the close lands the
// navigator's tiles back on exactly the clusters they flew out of.
//
// THE DETAIL PANEL AND THE STAGE EVICT EACH OTHER. An
// open evicts the panel; the panel appearing — a double-click, Enter on a
// card, D — closes the stage at once, with no morph, since the column it
// opens is already changing the canvas under it.
//
// SO DOES A RAIL PANEL ASKED FOR. Usage and Machine float over the cell's
// right-hand edge, where the stage's header and its ✕ are. Open when the
// stage arrives, they stand aside under it, their flags kept for when it goes
// (stage-shell.css). Asked for while it is up — the stripe's button, U, S —
// one takes the right of the deck back the way the detail panel does: the
// stage goes at once, and the board comes back with the panel over it, as it
// would have been with no terminal at all (useRailPanel, below). Not a third
// share of the cell: the stage beside a 280px panel, or two, leaves the
// navigator a sliver or nothing, and the session's columns would change under
// it — a redraw of the TUI — for a glance at the quota.
import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type Dispatch, type MutableRefObject, type SetStateAction,
} from "react";
import { terminalSessionId } from "./canvas-session";
import { openedFrom, type PaneView } from "./chat-view-memory";
import { afterClears, selectionAfterClear, type PaneShows } from "./cleared-session";
import type { BlockedSession } from "./ambient-counts";
import { boardRect } from "./board-rect";
import { focusCanvasNode } from "./canvas-node-element";
import type { BoardNavigatorHandle } from "./components/BoardNavigator";
import { hidePeek } from "./components/SessionPeek";
import { DOUBLE_CLICK_MS } from "./focus-hold";
import { notePanelLaunch } from "./panel-launch";
import { askReopen } from "./reopen-intent";
import type { GraphState } from "./reducer";
import {
  ASSUMED_CELL, BAR_H, BAR_H_TOUCH, NARROW_BELOW, PHONE_BAR_H, PHONE_HEAD_H, PHONE_KEYS_H, STAGE_COLS_KEY, headHFor, loadStageCols, paneMinSize, saveStageCols, stageGeometry,
  type Cell, type StageGeometry,
} from "./stage-geometry";
import {
  EMPTY_NEW_SESSION_ID, STAGE_FIRST_RUN_KEY, boardInert, initialShell, navigatorOrder, navigatorSessionAt, shellReducer,
  stageClaimsKeys, stageSeen, targetSession, terminalButtonTarget, visibleOrigin,
  type ShellAction, type ShellRect, type StageTarget,
} from "./stage-shell";
import { rawLocalStore, readStored, removeStored, writeStored } from "./storage";
import type { LaunchOptions, LaunchAgent } from "./terminal-api";
import { heldKeys, heldText, holdKey, isPaneInput, startTypeAhead, typesItself, type HeldKeys, type TypeAhead } from "./type-ahead";
import { useAsks, type Asks } from "./use-asks";
import type { PaneDirection } from "./terminal-keys";
import type { StageShortcuts } from "./use-deck-shortcuts";
import { useMirroredRef } from "./use-mirrored-ref";
import { t } from "./i18n";
import { refuseSave, setSettingsFailure } from "./settings-failure";
import {
  MIN_PANE_COLS, MIN_PANE_ROWS, adjacentPane, arrange, closeTab as closeTabIn, emptyPaneTabs, fits, focusSplit, heldLaunches, isShellId, shellTab, insertPane, loadSplit,
  movePane, moveTabIntoPane, paneCount, paneIds, paneSessions, paneTabs, paneTarget, paneWith, promoteLaunch, removePane, replaceTab, sameTab, saveSplit, setRatio, singleSplit, splitOutTab,
  tabWith, targetOfHeld, withFocusedTarget, type Arrangement, type DropZone, type EdgeZone, type SplitState,
} from "./workspace-split";

/** An open session's drop on a pane's edge, worked out before it is made. */
type SessionMove =
  | { kind: "pane"; state: SplitState; id: string }
  | { kind: "tab"; state: SplitState; id: string; target: StageTarget };
import { readView, workspaceOffered, writeView, type View } from "./use-view";
import { addSessionsAsTabs, removeSessions } from "./split-windows";
import { isDetachedWindow } from "./window-role";
import { focusWindow, windowHolding } from "./window-holds";
import { nameTerminal, typeOnce } from "./terminal-typed";
import { holdFirstMessage } from "./terminal-task";
import type { TaskStart } from "./session-task";
import { isRemoteRowId } from "./device-groups";

/** The lazy chunk's one door: the navigator, the stage and everything they
 *  pull in, xterm's own further import included, are reached only through
 *  this. Fetched when the flag turns out to be on, so the first click does not
 *  wait for it; never fetched when the flag is off. */
export const loadStageShell = () => import("./components/terminal/StageShell");

/** How long a Workspace tab holds its layout while the deck has not said
 *  whether the Command Panel is on. */
export const PREFS_WAIT_MS = 3000;

/** How long the Workspace's note over its panes stays (eight panes at most):
 *  long enough to read a sentence twice. */
export const SPLIT_NOTE_MS = 6000;

/** What is said when the lazy chunk will not load — a tab left open across an
 *  upgrade asks for a file the new build no longer has. */
export const SHELL_UNAVAILABLE_MSG = "board.stage.shellUnavailable";
/** What an empty pane shows. */
const EMPTY_TARGET: StageTarget = { kind: "empty" };

const pageRect = (r: DOMRect | { left: number; top: number; width: number; height: number }): ShellRect =>
  ({ x: r.left, y: r.top, w: r.width, h: r.height });

/** A card on the canvas, by id: React Flow's node wrapper. */
function nodeElement(canvas: ParentNode | null | undefined, id: string): Element | null {
  try {
    return canvas?.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`) ?? null;
  } catch {
    return null;
  }
}

/** Where a card prints its name, at the distance it is drawn at: the small
 *  face's name when the face is what shows, else the full card's. */
function nameElement(card: Element): Element | null {
  const face = card.querySelector(".lod-name");
  if (face && face.getBoundingClientRect().width > 0) return face;
  return card.querySelector(".title .label");
}

/** The pane header's height at the density in force, from the root's
 *  `data-density` rather than from the token: the stage's hook runs in App's
 *  render, and nothing there computes a style (render-path-cost-612-613). */
function paneHeadH(): number {
  if (phoneWidth()) return PHONE_HEAD_H;
  return headHFor(typeof document === "undefined" ? undefined : document.documentElement?.dataset?.density);
}

/** The phone's width, as stage-shell.css's own 640 query asks. */
function phoneWidth(): boolean {
  return typeof matchMedia === "function" && matchMedia("(max-width: 640px)").matches;
}

/** A fingertip, as the sheet's own `(pointer: coarse)` block asks. */
function coarsePointer(): boolean {
  return typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
}

export interface StageDeps {
  stateRef: MutableRefObject<GraphState>;
  canvasRef: MutableRefObject<HTMLElement | null>;
  /** The stored detail flag, and whether the panel is on screen. */
  detailOpen: boolean;
  detailShown: boolean;
  setDetailOpen: (open: boolean) => void;
  primarySelectedIdRef: { readonly current: string | null };
  /** The board has heard the deck's history (App's historyReplayed): a kept
   *  Workspace split closes the panes whose session it does not know. Left
   *  out, the split waits RESTORE_WAIT_MS for them instead. */
  ready?: boolean;
  /** use-selection.ts's: the stage moving to a session selects it, without
   *  inspecting it — see `follow` below. */
  selectAgent: (id: string, additive: boolean, inspect?: boolean) => void;
  /** WORKSPACE (use-view.ts): the view the reader chose. Whether it is the one
   *  the layout follows depends on the gate, which is this hook's (below): the
   *  Command Panel on, and not a phone. Then the stage is the whole of the
   *  canvas's cell, one pane. */
  view?: View;
  /** A phone is the Board alone, whatever view is stored. */
  phone?: boolean;
  /** Takes the selection away, when the pane empties: no session is in focus. */
  clearSelection?: () => void;
}

/** The session list's rows, in the order they are drawn, for j and k in
 *  Workspace. Only rows on screen: a folded group's, and the whole rail
 *  folded away by Zoom, are not walkable. */
export function railOrder(root: ParentNode | null | undefined): string[] {
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>(".session-list .sl-row[data-session]")]
    .filter(el => el.getClientRects().length > 0 && !el.closest("[inert]"))
    .map(el => el.getAttribute("data-session") ?? "")
    .filter(Boolean);
}

/** The session whose row holds `target`, if any. */
export function railSessionAt(target: EventTarget | null | undefined): string | null {
  const el = target as { closest?: (s: string) => Element | null } | null | undefined;
  return el?.closest?.(".session-list [data-session]")?.getAttribute("data-session") ?? null;
}

/** A session's row in the rail, by id. */
function railRow(id: string): HTMLElement | null {
  try {
    return document.querySelector<HTMLElement>(`.session-list .sl-row[data-session="${CSS.escape(id)}"]`);
  } catch {
    return null;
  }
}

/** A saved session as a stage target: the one resume a pane may start. */
function historyTarget(history: import("./session-history").SavedSession): StageTarget {
  let requested = true;
  const resumeSaved = () => {
    const start = requested;
    requested = false;
    return start;
  };
  return { kind: "session", id: history.id, history, resumeSaved };
}

export function useStage({ stateRef, canvasRef, detailOpen, detailShown, setDetailOpen, primarySelectedIdRef, selectAgent, view = "board", phone = false, clearSelection, ready = false }: StageDeps) {
  // The switch, from the one read of the deck's prefs (use-prefs-read.ts),
  // and whether the deck's platform has the panel at all, which the switch in
  // Settings says — null until the deck has answered. `windows`: its sessions
  // run in the Windows session host, not tmux, and the words say so.
  // UNTIL THE DECK ANSWERS, FROM THIS BROWSER'S OWN COPY: a window left in
  // Workspace was left with the switch on, because loadTerminalPrefs forgets
  // Workspace the moment the deck says it is off. So such a window starts with
  // the switch on: its kept tabs come back, and attach, once the deck has said
  // which sessions it has, without waiting for the prefs, which at start-up
  // can come seconds later (use-prefs-read.ts). The answer confirms it or turns
  // it off, and off closes the stage as the switch turned off in Settings does
  // (wasEnabled below). A detached window is always Workspace (use-view.ts). Not
  // on a phone, which has no Workspace.
  const [enabled, setEnabled] = useState(() => view === "workspace" && !phone);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [windows, setWindows] = useState(false);
  const enabledRef = useMirroredRef(enabled);
  // And whether the deck has answered at all: until it has, a Workspace tab
  // holds the layout it was left in rather than flash the Board for the moment
  // the prefs take (use-view.ts). Given up PREFS_WAIT_MS after the deck is
  // there (its history replayed, `ready`), so a deck that never answers is not
  // a Workspace with no way back. Counted from then and not from the page's
  // load: at start-up the deck can take longer than that to answer anything,
  // and a page that gave up early drew the Board while the deck was still
  // starting. A detached window never gives up: it is Workspace and nothing
  // else (use-view.ts), and a Board there is a canvas with no way to anything.
  const [prefsKnown, setPrefsKnown] = useState(false);
  // The stage's lazy chunk would not load (failed() below): Workspace is not on
  // offer, the deck draws the Board, and the stored view is left as it was.
  const [chunkFailed, setChunkFailed] = useState(false);
  const phoneRef = useMirroredRef(phone);
  const loadTerminalPrefs = useCallback((d: TerminalPrefsAnswer) => {
    setEnabled(d.terminalOn === true);
    setSupported(typeof d.terminalSupported === "boolean" ? d.terminalSupported : null);
    setWindows(d.terminalWindows === true);
    setPrefsKnown(true);
    // THE GATE IS KNOWN TO BE OFF: the deck answered, and the Command Panel is
    // off or its platform has none. The browser forgets Workspace then, so the
    // hold below (which spares readers whose gate is on a first paint of the
    // Board) is never drawn for a reader whose gate is off: one who turns the
    // panel off in Settings sees it no more, and one who turns it on again picks
    // Workspace again. Not on a phone, which says nothing about the gate, and
    // not when the read failed, which never gets here.
    if ((d.terminalOn !== true || d.terminalSupported === false) && !phoneRef.current && readView() === "workspace") writeView("board");
  }, [phoneRef]);
  useEffect(() => {
    if (prefsKnown || view !== "workspace" || !ready || isDetachedWindow()) return;
    const t = window.setTimeout(() => setPrefsKnown(true), PREFS_WAIT_MS);
    return () => window.clearTimeout(t);
  }, [prefsKnown, view, ready]);
  /** Workspace is on offer here: the Command Panel is on, off a phone. */
  const offered = workspaceOffered({ enabled, supported }, phone);
  /** On offer, and the stage's chunk is there to draw it. */
  const onOffer = offered && !chunkFailed;
  /** What the layout follows. */
  const workspace = view === "workspace" && !phone && !chunkFailed && (offered || !prefsKnown);

  // A reducer held in a state rather than useReducer, for the same answer
  // with one hook fewer for the suite's stand-in React to know. Each action is
  // applied to the latest shell the moment it is dispatched, and the ref holds
  // that result until the render that shows it: an effect later in the same
  // commit (the Workspace entry, after a restore) sees what an earlier one did
  // instead of the shell the render began with.
  //
  // QUEUED AS THE ACTION, NOT ITS RESULT. A render that does not take this
  // update yet puts the ref back to the shell it rendered, so the next action
  // worked out from the ref would be worked out from a shell already gone; set
  // as a value, that later result replaced the earlier action's. Measured at a
  // cold start with the switch on from the browser's own copy: the restore
  // put the kept tab on the pane while it waited unseen, the pane's reveal a
  // moment later came from the ref a render had put back, and the window was
  // left on an empty pane. Each action now runs on the shell the one before it
  // left, in the order dispatched.
  const [shell, setShell] = useState(initialShell);
  const shellRef = useMirroredRef(shell);
  const dispatch = useCallback((action: ShellAction) => {
    shellRef.current = shellReducer(shellRef.current, action);
    setShell(previous => shellReducer(previous, action));
  }, [shellRef]);
  const detailOpenRef = useMirroredRef(detailOpen);
  const workspaceRef = useMirroredRef(workspace);
  const open = shell.phase !== "closed";

  // ── how wide ───────────────────────────────────────────────────────────────
  // The cell xterm measured (its assumption until it has drawn), the width the
  // reader chose in columns, ⤢, and the canvas cell the stage shares — exact,
  // from an observer of its own while the stage is up: use-canvas-size.ts's
  // 40px quantum is right for the layout and wrong for a column count.
  //
  // The room is the canvas's, and only means the room because the stage
  // cannot widen the canvas: stage-shell.css says why its width is capped by
  // a percentage, and what reading the stage's own width back as the cell did
  // (a page stuck 24px too wide after a window went from 1440 to 900 in one
  // step). Rounded down: at a browser zoom the cell is a fraction of a pixel
  // wide and clientWidth rounds to the nearest whole one, which a takeover —
  // the stage the whole cell — would then ask half a pixel too much of. The
  // reader's column count is never touched by any of this: a window too small
  // for it gets what fits, and the next window with the room gets it back.
  const [cell, setCell] = useState<Cell>(ASSUMED_CELL);
  const [cols, setCols] = useState<number | null>(() => loadStageCols());
  const [expanded, setExpanded] = useState(false);
  // ⤢ (and the browser's full screen it asked for) belongs to the view it was
  // pressed in: Zoom in Workspace and the Board's wide stage are not the same
  // thing, and neither is carried across. Reset on EVERY change of view, both
  // ways, before the paint that would have shown the pane zoomed.
  const viewKeptRef = useRef(workspace);
  useLayoutEffect(() => {
    if (viewKeptRef.current === workspace) return;
    viewKeptRef.current = workspace;
    setExpanded(false);
  }, [workspace]);
  const [box, setBox] = useState<{ w: number; h: number; narrow: boolean } | null>(null);
  // The keys bar as the stage last drew it (onBarH): the rows are fitted
  // above it, and a first-run line on three lines makes it taller. Until it
  // has said, the height it will be drawn at: a fingertip's 36, else 32.
  const [barH, setBarH] = useState(() => (phoneWidth() ? PHONE_BAR_H + PHONE_KEYS_H : coarsePointer() ? BAR_H_TOUCH : BAR_H));
  // The pane header likewise (onHeadH). Until it has said, the height the
  // density draws it at (36 at Compact, the default; 44 above), so the first
  // attach is fitted to the header it is drawn under and not resized after.
  const [headH, setHeadH] = useState(paneHeadH);
  // The cell the stage shares. In Workspace the canvas is held at the Board's
  // box (view-switch.ts) and the cell is the probe App draws in its place.
  const cellElement = useCallback((): HTMLElement | null => {
    const probe = workspaceRef.current && typeof document !== "undefined" ? document.querySelector<HTMLElement>(".ws-cell") : null;
    return probe ?? canvasRef.current;
  }, [canvasRef]);
  const measure = useCallback(() => {
    const el = cellElement();
    if (!el) return;
    const r = el.getBoundingClientRect();
    const w = Math.floor(Math.min(el.clientWidth, r.width)), h = Math.floor(Math.min(el.clientHeight, r.height));
    const narrow = window.innerWidth < NARROW_BELOW;
    setBox(b => (b && b.w === w && b.h === h && b.narrow === narrow ? b : { w, h, narrow }));
  }, [cellElement]);
  useLayoutEffect(() => {
    if (!open) return;
    measure();
    const el = cellElement();
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener("resize", measure);
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, [open, measure, cellElement, workspace]);
  const geometry: StageGeometry | null = box && open
    // `fill`: Workspace's pane is the whole cell, and the Board's stored width is not read.
    ? stageGeometry({ appW: box.w, bodyH: box.h, cellW: cell.w, cellH: cell.h, expanded, narrow: box.narrow, storedCols: cols, fill: workspace, barH, headH, externalBar: !phoneWidth() })
    : null;
  const geometryRef = useMirroredRef(geometry);

  // ── the split (internal #102) ──────────────────────────────────────────────
  // Workspace's panes, as workspace-split.ts arranges them. The pane in focus
  // is the stage: it shows what `shell` shows, so every way into a session
  // (a row, Enter, ⌘K, a notification, New session, a reload) lands in the
  // pane with the keys, as it landed in the one pane before. The arrangement
  // this browser kept is read once, and its pane in focus is the pane on
  // screen from the first render: the terminal drawn before the others come
  // back is not drawn again when they do.
  const keptSplitRef = useRef<SplitState | null | undefined>(undefined);
  if (keptSplitRef.current === undefined) keptSplitRef.current = loadSplit();
  const [split, setSplitState] = useState<SplitState>(() => singleSplit(keptSplitRef.current?.focused ?? "p0"));
  const splitRef = useMirroredRef(split);
  const setSplit = useCallback((next: SplitState) => {
    if (next === splitRef.current) return;
    splitRef.current = next;
    setSplitState(next);
  }, [splitRef]);
  /** The least a pane is drawn at: 40 columns by 8 rows of the cell xterm drew. */
  const externalBar = !phoneWidth();
  const paneMin = useMemo(() => paneMinSize(MIN_PANE_COLS, MIN_PANE_ROWS, cell, headH, barH, externalBar), [cell, headH, barH, externalBar]);
  const arrangement: Arrangement | null = workspace && box && open ? arrange(split, box, paneMin) : null;
  const arrangementRef = useMirroredRef(arrangement);
  /** The cell and the least a pane is drawn at, for whether another pane fits. */
  const boxRef = useMirroredRef(box);
  const paneMinRef = useMirroredRef(paneMin);
  /** A pane's own geometry: the Workspace pane's, for its box. */
  const geometryFor = useCallback((w: number, h: number, own?: Cell): StageGeometry => stageGeometry({
    appW: Math.floor(w), bodyH: Math.floor(h), cellW: (own ?? cell).w, cellH: (own ?? cell).h, expanded: false,
    narrow: box?.narrow ?? false, storedCols: null, fill: true, barH, headH, externalBar,
  }), [cell, barH, headH, box?.narrow, externalBar]);
  /** The pane a focus token was asked for. Only that pane answers it: a pane
   *  the keys move to by a click or a Tab is not handed an older request, or
   *  it would take the keyboard out from under the control that was focused.
   *  A pane's tabs share its one stage, which switches in place: a tab shown
   *  again without the keys is handed the request it already answered. */
  const tokenPaneRef = useRef<{ token: number; pane: string } | null>(null);
  /** Launches and the sessions they became, for a pane that started one and
   *  no longer has the keys when the board hears of it. */
  const launchedKeysRef = useRef(new Map<string, string>());

  const [firstRun, setFirstRun] = useState(() => readStored(STAGE_FIRST_RUN_KEY) !== "1");
  /** The stage's sentence for the deck's live region (App mounts it). */
  const [said, setSaid] = useState("");
  // What the Workspace shows over its panes for a moment: why a session went
  // where it did (eight panes at most). On screen, not only spoken: the
  // stage's own "open" sentence follows it at once in the hidden region.
  const [splitNote, setSplitNote] = useState<{ text: string; n: number } | null>(null);
  useEffect(() => {
    if (!splitNote) return;
    const id = setTimeout(() => setSplitNote(null), SPLIT_NOTE_MS);
    return () => clearTimeout(id);
  }, [splitNote]);

  const navRef = useRef<BoardNavigatorHandle | null>(null);
  const keysRef = useRef<StageShortcuts | null>(null);
  const tokenRef = useRef(0);
  const launchSeqRef = useRef(0);
  const launchedRef = useRef<{ key: string; sessionId: string } | null>(null);
  /** Sessions this tab launched, which the Terminal button may go back to
   *  before the board has heard of them. */
  const launchedIdsRef = useRef(new Set<string>());
  /** Set when the stage goes with the focus in it: the card to give the
   *  focus back to, or null when the stage showed no board session. */
  const returnFocusRef = useRef<{ card: string | null } | null>(null);
  /** The Terminal button, when it opened the stage: where the focus goes
   *  back to from a stage with no session behind it, which has no card. */
  const openerRef = useRef<HTMLElement | null>(null);
  /** What was typed since a press asked for a session's pane, until the pane
   *  can take it (type-ahead.ts): the request it waits on, the session, and
   *  where the press left the focus. */
  const aheadRef = useRef<{ token: number; session: string; from: Element | null; ahead: TypeAhead } | null>(null);

  // ── opening, switching ─────────────────────────────────────────────────────
  /**
   * The one way in. Closed, the stage opens on `target`, growing out of `el`
   * — or out of the target's own card when it is on screen; open, it switches.
   */
  const openOn = useCallback((target: StageTarget, opts: { el?: Element | null; focusPane?: boolean; grace?: boolean; ask?: boolean } = {}) => {
    if (!enabledRef.current) return;
    if (target.kind === "session") {
      target = { ...target, id: terminalSessionId(stateRef.current.agents, target.id) };
    }
    // SPLIT AND TABS: a session already open in a pane, in any of its
    // tabs, is never opened twice (no second tab, no second attach): the keys
    // go to the pane that has it, and that exact tab comes back as it was,
    // its terminal attached all along. Asked on the Board too: a card's click
    // opens its session here before the view turns to Workspace, and a Board
    // stage is carried into Workspace's pane in focus. Asked only in
    // Workspace, both put the session in the pane in focus while another pane
    // still had it. Off Workspace the stage is not a pane: what it shows is
    // never written into one. A session no pane holds opens as a new tab of
    // the pane in focus (withFocusedTarget, below).
    if (target.kind === "session") {
      const s = splitRef.current;
      const shown = workspaceRef.current && shellRef.current.phase !== "closed" ? shellRef.current.target : null;
      const agents = stateRef.current.agents;
      const found = tabWith(s, target.id, shown, undefined, id => terminalSessionId(agents, id));
      if (found) {
        if (found.pane !== s.focused) setSplit(focusSplit(s, found.pane, shown));
        target = found.target;
      }
    }
    // THE READER OPENED IT (`ask`): a click on its row, a card, a tile, a
    // drag onto a pane. The pane that shows it reopens it if it finds it
    // ended (reopen-intent.ts). Never asked by a way that only shows: j and k,
    // the asks run, a tab of a pane, a reload's restore.
    if (opts.ask && target.kind === "session") askReopen(terminalSessionId(stateRef.current.agents, target.id));
    const focus = opts.focusPane ? ++tokenRef.current : null;
    if (focus != null) {
      tokenPaneRef.current = { token: focus, pane: splitRef.current.focused };
      aheadRef.current = target.kind === "session"
        ? { token: focus, session: target.id, from: document.activeElement, ahead: startTypeAhead(Date.now()) }
        : null;
    }
    if (shellRef.current.phase !== "closed") {
      dispatch({ type: "open", target, focus });
      return;
    }
    const canvas = canvasRef.current;
    const from = opts.el ?? (target.kind === "session" ? nodeElement(canvas, target.id) : null);
    const pane = canvas ? pageRect(boardRect(canvas)) : null;
    const origin = visibleOrigin(from ? pageRect(from.getBoundingClientRect()) : null, pane);
    // The rider is a card's name; a control the stage grew out of has none.
    const name = origin && from?.classList.contains("react-flow__node") ? nameElement(from) : null;
    measure();
    hidePeek();
    // The detail panel and the stage evict each other on the Board; in
    // Workspace the Inspector is a column beside the pane and stays.
    if (detailOpenRef.current && !workspaceRef.current) setDetailOpen(false);
    dispatch({
      type: "open",
      target,
      origin,
      originName: name ? pageRect(name.getBoundingClientRect()) : null,
      grace: !!opts.grace,
      focus,
    });
  }, [enabledRef, shellRef, canvasRef, detailOpenRef, measure, setDetailOpen, workspaceRef, splitRef, setSplit, stateRef]);

  /** The session on the stage is the selected one. A move that did not come
   *  through a card — a tile, j/k, the next ask, a session list row — selects
   *  the session's root as it goes, so the topbar's ribbon names what the
   *  stage shows and the board, when it comes back, is spotlit on it and
   *  hands it the focus. Never inspecting: the detail panel would evict the
   *  stage. A click on a card has already selected the card it was. */
  const selectRef = useMirroredRef(selectAgent);
  const clearRef = useMirroredRef(clearSelection);
  /** WORKSPACE: a session the board has not heard of is on the pane, and the
   *  one the Inspector showed is not: nothing is in focus until the board hears
   *  of it ("launch" while it is a launch, not yet a session). Read by the
   *  effect below, which selects the session once it is known. */
  const unheardRef = useRef<string | null>(null);
  const follow = useCallback((sessionId: string) => {
    // A tab kept under a session a /clear left behind draws the session its
    // terminal went on as (cleared-session.ts), and that one is what the
    // stage moved to: a tab brought back, the neighbour a closed tab leaves on
    // show, a reload's pane. Selected by its own id, the list lit the row of
    // the session that ended. A /clear while the tab is on show is followed by
    // the effect below (selectionAfterClear).
    sessionId = afterClears(stateRef.current.agents, sessionId);
    if (stateRef.current.agents.has(sessionId)) {
      selectRef.current(sessionId, false, false);
      return;
    }
    if (!workspaceRef.current) return;
    unheardRef.current = sessionId;
    clearRef.current?.();
  }, [stateRef, selectRef, workspaceRef, clearRef]);

  /** A session a detached window holds is not opened here as well:
   *  that window comes forward instead. Only the main window answers so;
   *  true when it did, and the caller opens nothing. */
  const redirectToWindow = useCallback((sessionId: string): boolean => {
    if (isDetachedWindow()) return false;
    const there = windowHolding(terminalSessionId(stateRef.current.agents, sessionId));
    if (!there) return false;
    focusWindow(there);
    return true;
  }, [stateRef]);

  /** use-canvas-clicks.ts's: a plain click on a card, true when the stage took
   *  it. The card's session goes on the stage with the keys in its pane, once
   *  there is one; the camera stays where it is. A pointer that picked a
   *  session is about to type to it: left on the board, the first letters
   *  meant for the agent fired the deck's shortcuts instead (u, s, e opened
   *  and closed rail panels in the hands-on run). A pointer on a navigator tile
   *  is answered the same way (openTile); the keyboard's ways in, Enter on a
   *  tile and j/k, still leave the keys on the board. */
  const onNodeClick = useCallback((id: string, el: Element | null): boolean => {
    if (!enabledRef.current) return false;
    const sessionId = terminalSessionId(stateRef.current.agents, id);
    if (redirectToWindow(sessionId)) return true;
    openOn({ kind: "session", id: sessionId }, { el, grace: shellRef.current.phase === "closed", focusPane: true, ask: true });
    return true;
  }, [enabledRef, stateRef, shellRef, openOn, redirectToWindow]);

  /** A session list row, while the stage is up: the stage follows it rather
   *  than the detail panel opening over it. False when the stage is closed. */
  const followSession = useCallback((sessionId: string): boolean => {
    if (!enabledRef.current || !stageClaimsKeys(shellRef.current.phase)) return false;
    if (redirectToWindow(sessionId)) return true;
    openOn({ kind: "session", id: sessionId }, { ask: true });
    follow(sessionId);
    return true;
  }, [enabledRef, shellRef, openOn, follow, redirectToWindow]);

  /** Put a session on the stage, opening it if need be — the asks run's and
   *  the keys' way in. */
  const switchTo = useCallback((sessionId: string, opts: { focusPane: boolean }) => {
    if (!enabledRef.current) return;
    if (redirectToWindow(sessionId)) return;
    openOn({ kind: "session", id: sessionId }, { focusPane: opts.focusPane });
    follow(sessionId);
  }, [enabledRef, openOn, follow, redirectToWindow]);

  /** WORKSPACE: a session list row put on the pane. A click leaves the keys on
   *  the list (j and k go on walking it); Enter takes them into the pane
   *  (`focusPane`, held type-ahead and all, as a click on a card does). The pane
   *  is the session in focus, so the selection follows it. */
  const openInPane = useCallback((sessionId: string, opts: { focusPane?: boolean; fromView?: PaneView | null } = {}) => {
    if (!enabledRef.current) return;
    if (redirectToWindow(sessionId)) return;
    // A session no pane holds takes the view the reader comes from.
    if (opts.fromView) {
      const agents = stateRef.current.agents;
      const shown = workspaceRef.current && shellRef.current.phase !== "closed" ? shellRef.current.target : null;
      const id = terminalSessionId(agents, sessionId);
      openedFrom(id, !!tabWith(splitRef.current, id, shown, undefined, a => terminalSessionId(agents, a)), opts.fromView);
    }
    openOn({ kind: "session", id: sessionId }, { focusPane: opts.focusPane === true, ask: true });
    follow(sessionId);
  }, [enabledRef, openOn, follow, redirectToWindow]);

  const openHistorySession = useCallback((history: import("./session-history").SavedSession) => {
    if (!enabledRef.current || history.unavailable) return;
    openOn(historyTarget(history), { focusPane: true });
    follow(history.id);
  }, [enabledRef, openOn, follow]);

  /** WORKSPACE: ✕ on a pane. It empties; the session it showed runs on
   *  (closing never stopped anything), and with no session in the pane none is
   *  in focus. The focus goes to the empty pane's own action. */
  const emptyPane = useCallback(() => {
    if (!enabledRef.current) return;
    // The pane holds no tab any more: what it showed is not kept as one.
    if (workspaceRef.current) setSplit(emptyPaneTabs(splitRef.current, splitRef.current.focused));
    // The focus goes through the stage's own request (a card is an answer too,
    // use-focus-request.ts): once the empty pane is drawn it lands on its
    // action, "Open <name>" when someone waits, else New session. A frame's
    // wait for it fell to <body> when the pane had not drawn yet.
    openOn({ kind: "empty" }, { focusPane: true });
    unheardRef.current = null;
    clearRef.current?.();
  }, [enabledRef, openOn, clearRef, workspaceRef, splitRef, setSplit]);

  /** The canvas's Terminal button: the selected session, else the last one,
   *  else the empty stage. */
  const openFromButton = useCallback((button: Element | null) => {
    const selected = primarySelectedIdRef.current;
    const selectedSession = selected ? stateRef.current.agents.get(selected)?.sessionId ?? null : null;
    const target = terminalButtonTarget(selectedSession, shellRef.current.last,
      id => stateRef.current.agents.has(id) || launchedIdsRef.current.has(id) || isRemoteRowId(id));
    // Out of the session's card when it is on screen, else out of the button.
    const card = target.kind === "session" ? nodeElement(canvasRef.current, target.id) : null;
    const pane = canvasRef.current ? pageRect(boardRect(canvasRef.current)) : null;
    const cardShows = card && visibleOrigin(pageRect(card.getBoundingClientRect()), pane);
    // The keys with it, as a card's click gives them: the button is how the
    // reader says "a terminal", and the board it sits on goes inert under the
    // stage. A card instead of a pane puts them on the card's action.
    openOn(target, { el: cardShows ? card : button, focusPane: true });
    openerRef.current = button && typeof (button as HTMLElement).focus === "function" ? button as HTMLElement : null;
  }, [primarySelectedIdRef, stateRef, shellRef, canvasRef, openOn]);

  /**
   * THE EMPTY BOARD'S NEW SESSION (components/EmptyHero.tsx). One press lands
   * in the New session form, not on a second New session: the empty stage
   * grows out of the hero's button, and once it has landed the form opens off
   * the stage's own button. Not before: until the morph is over that button
   * is still moving, and the form is placed against where it stands.
   * Cancelled, the form takes the stage with it and the focus goes back to
   * the hero's button, so a look at the form leaves the board as it was.
   * Started, the stage goes on to show the session, as the stage's own New
   * session does.
   */
  const heroAskRef = useRef<"asked" | "shown" | null>(null);
  const newSessionFromBoard = useCallback((button: HTMLElement) => {
    if (!enabledRef.current) return;
    heroAskRef.current = "asked";
    openOn(EMPTY_TARGET, { el: button, focusPane: true });
    openerRef.current = button;
  }, [enabledRef, openOn]);

  const focusPane = useCallback(() => {
    if (!stageClaimsKeys(shellRef.current.phase)) return;
    const token = ++tokenRef.current;
    tokenPaneRef.current = { token, pane: splitRef.current.focused };
    // Held, as after a click on a card: Try again asks for a pane that is a
    // moment away, and what is typed meanwhile is the session's, not the
    // deck's shortcuts' (type-ahead.ts).
    const id = targetSession(shellRef.current.target);
    aheadRef.current = id ? { token, session: id, from: document.activeElement, ahead: startTypeAhead(Date.now()) } : null;
    dispatch({ type: "focus", token });
  }, [shellRef, splitRef]);

  /**
   * A navigator tile was pressed. From the keyboard, that session with the
   * keys left on the board, so j and k go on walking the tiles. Except Enter
   * on the tile already on the stage, which is the bar's "↵ type here": the
   * keys go into its pane. That tile is exactly where the release chord
   * leaves the focus, so without this the Enter that should take the keys
   * back re-opened the same session and left them on the board, and the next
   * letters typed for the session landed on the board as its shortcuts.
   *
   * A pointer press is a click on a card by another name, and is answered
   * the same way (onNodeClick): that session, with the keys in its pane. Left
   * on the board, the letters typed next to the session it had just picked
   * fired the deck's shortcuts ("us" opened Usage and Machine and closed the
   * stage in the hands-on run).
   */
  const openTile = useCallback((sessionId: string, how?: { keyboard?: boolean }) => {
    if (redirectToWindow(sessionId)) return;
    if (!how?.keyboard) {
      openOn({ kind: "session", id: sessionId }, { focusPane: true, ask: true });
      follow(sessionId);
      return;
    }
    if (sessionId === targetSession(shellRef.current.target)) {
      focusPane();
      return;
    }
    openOn({ kind: "session", id: sessionId });
    follow(sessionId);
  }, [shellRef, openOn, follow, focusPane, redirectToWindow]);

  // ── the split's moves (internal #102) ──────────────────────────────────────
  /** The keys to pane `id`: the stage shows what it shows, the Inspector
   *  follows it. With `keys` the keyboard goes into it too (1–4, a drop);
   *  a click or a Tab into it has put the keyboard there already. */
  const focusPaneId = useCallback((id: string, opts: { keys?: boolean } = {}): boolean => {
    if (!enabledRef.current || !workspaceRef.current) return false;
    const s = splitRef.current;
    if (!paneIds(s.root).includes(id)) return false;
    if (id === s.focused) {
      if (opts.keys) focusPane();
      return true;
    }
    const next = focusSplit(s, id, shellRef.current.phase !== "closed" ? shellRef.current.target : null);
    setSplit(next);
    const shows = next.targets[id] ?? EMPTY_TARGET;
    openOn(shows, { focusPane: opts.keys === true });
    if (shows.kind === "session") follow(shows.id);
    else {
      unheardRef.current = shows.kind === "launch" ? "launch" : null;
      clearRef.current?.();
    }
    return true;
  }, [enabledRef, workspaceRef, splitRef, shellRef, setSplit, focusPane, openOn, follow, clearRef]);

  /** 1–4 on the deck: the keys to the pane counted there, left to right and
   *  then the next row down. False with one pane, or none that far. */
  const focusPaneAt = useCallback((n: number): boolean => {
    const a = arrangementRef.current;
    if (!a || a.mode === "one") return false;
    const id = a.order[n - 1];
    return id ? focusPaneId(id, { keys: true }) : false;
  }, [arrangementRef, focusPaneId]);

  const focusPaneDirection = useCallback((direction: PaneDirection): boolean => {
    const a = arrangementRef.current;
    if (a?.mode !== "split") return false;
    const id = adjacentPane(a.rects, splitRef.current.focused, direction);
    if (id) focusPaneId(id, { keys: true });
    return true;
  }, [arrangementRef, splitRef, focusPaneId]);

  /** Whether a pane cut from `at` on `zone` leaves every pane its 40 × 8: a
   *  ninth pane never does, nor a cell too small for one more. Before the cell
   *  is measured there is no telling, and the split is made. */
  const roomBeside = useCallback((at: string, zone: EdgeZone): boolean => {
    const added = insertPane(splitRef.current, at, zone, EMPTY_TARGET);
    if (!added) return false;
    const room = boxRef.current;
    return !room || fits(added.state.root, room, paneMinRef.current);
  }, [splitRef, boxRef, paneMinRef]);

  /** A plain terminal put in a pane: nothing to follow, its output is heard
   *  as a tab's is. */
  const settleShell = useCallback((_id?: string) => {
    if (!workspaceRef.current || !enabledRef.current) return;
    unheardRef.current = "launch";
    clearRef.current?.();
  }, [workspaceRef, enabledRef, clearRef]);

  /** A session beside a pane, with the keys: ⇧↵ on its row (beside the pane
   *  in focus), a drop on a pane's edge. Already open in a pane, in any tab,
   *  that tab comes back with the keys; into an empty pane, it simply opens
   *  there. With eight open, or no room for one more box of 40 × 8, it opens as
   *  a tab of that pane, and the deck says why. */
  const openBeside = useCallback((sessionId: string, opts: { at?: string; zone?: EdgeZone; history?: import("./session-history").SavedSession } = {}) => {
    if (!enabledRef.current) return;
    if (opts.history?.unavailable) return;
    // A plain terminal (its held id) opens where a session would, by its key.
    const shellTarget = isShellId(sessionId) ? targetOfHeld(sessionId) : null;
    if (isShellId(sessionId) && !shellTarget) return;
    if (!shellTarget) sessionId = terminalSessionId(stateRef.current.agents, sessionId);
    if (redirectToWindow(sessionId)) return;
    const done = shellTarget ? settleShell : follow;
    // A saved session (the history dialog's row) opens with its resume; one a
    // pane already holds is the pane's own tab again, never a second.
    // One target for every place it is put (the split's tab and the stage), so
    // the saved session resumes once.
    const made: StageTarget = shellTarget ?? (opts.history && sessionId === opts.history.id ? historyTarget(opts.history) : { kind: "session" as const, id: sessionId });
    const target = () => made;
    if (!workspaceRef.current) { openOn(target(), { focusPane: true, ask: true }); done(sessionId); return; }
    const s = splitRef.current;
    const shown = shellRef.current.phase !== "closed" ? shellRef.current.target : null;
    const held = shellTarget?.kind === "launch" ? shellTab(s, shellTarget.key, shown)?.pane ?? null : paneWith(s, sessionId, shown, undefined, id => terminalSessionId(stateRef.current.agents, id));
    if (held) {
      // A terminal's tab is brought back in its own pane, as its row's press does (openShell).
      if (shellTarget && held !== s.focused) setSplit(focusSplit(s, held, shown));
      openOn(target(), { focusPane: true, ask: true });
      done(sessionId);
      return;
    }
    const at = opts.at ?? s.focused;
    if (paneTarget(s, at, shown).kind === "empty") {
      if (at !== s.focused) setSplit(focusSplit(s, at, shown));
      openOn(target(), { focusPane: true, ask: true });
      done(sessionId);
      return;
    }
    const rect = arrangementRef.current?.rects.get(at);
    const zone = opts.zone ?? (rect && rect.h > rect.w ? "bottom" : "right");
    const added = insertPane(shown ? withFocusedTarget(s, shown) : s, at, zone, target());
    const room = boxRef.current;
    if (!added || (room && !fits(added.state.root, room, paneMinRef.current))) {
      // A tab of the pane it was asked beside: the panes and their sessions stay.
      const why = added ? "board.stage.split.noRoom" : "board.stage.split.full";
      setSplitNote(n => ({ text: t(why), n: (n?.n ?? 0) + 1 }));
      if (at !== s.focused) setSplit(focusSplit(s, at, shown));
      openOn(target(), { focusPane: true, ask: true });
      done(sessionId);
      return;
    }
    // Zoom folds the list the next session would come from: the split gives it back.
    setExpanded(false);
    setSplit(focusSplit(added.state, added.id, shown));
    openOn(target(), { focusPane: true, ask: true });
    done(sessionId);
  }, [enabledRef, workspaceRef, splitRef, shellRef, arrangementRef, boxRef, paneMinRef, setSplit, openOn, follow, settleShell, stateRef, redirectToWindow]);

  /** A session dropped on a pane's Here: it opens there as a new tab, with
   *  the keys; the pane's other tabs stay. One already open anywhere: that
   *  tab comes back. With `replace` (a session that moved on to a
   *  continuation), in that tab's place. */
  const dropHere = useCallback((paneId: string, sessionId: string, how?: { replace?: StageTarget; history?: import("./session-history").SavedSession }) => {
    if (!enabledRef.current || !workspaceRef.current) return;
    if (how?.history?.unavailable) return;
    const shellTarget = isShellId(sessionId) ? targetOfHeld(sessionId) : null;
    if (isShellId(sessionId) && !shellTarget) return;
    if (!shellTarget) sessionId = terminalSessionId(stateRef.current.agents, sessionId);
    if (redirectToWindow(sessionId)) return;
    const done = shellTarget ? settleShell : follow;
    let s = splitRef.current;
    const shown = shellRef.current.phase !== "closed" ? shellRef.current.target : null;
    const target: StageTarget = shellTarget ?? (how?.history && sessionId === how.history.id ? historyTarget(how.history) : { kind: "session", id: sessionId });
    const held = shellTarget?.kind === "launch" ? shellTab(s, shellTarget.key, shown)?.pane ?? null : paneWith(s, sessionId, shown, undefined, id => terminalSessionId(stateRef.current.agents, id));
    if (!held) {
      if (paneId !== s.focused) s = focusSplit(s, paneId, shown);
      if (how?.replace) s = replaceTab(s, paneId, how.replace, target);
      setSplit(s);
    } else if (shellTarget && held !== s.focused) {
      // A terminal's tab is brought back in its own pane, as its row's press does (openShell).
      setSplit(focusSplit(s, held, shown));
    }
    openOn(target, { focusPane: true, ask: true });
    done(sessionId);
  }, [enabledRef, workspaceRef, splitRef, shellRef, setSplit, openOn, follow, settleShell, stateRef, redirectToWindow]);

  /** A tab of a pane put on show: a press on it in the pane's header, the
   *  arrows along the strip. The pane takes the keys from the pane that had
   *  them; with `keys` the keyboard goes into the tab's terminal too. The
   *  pane's stage attaches the tab's session in place, as a switch of the one
   *  stage always did: nothing is stopped, the session ran on in tmux
   *  (StageShell.tsx). */
  const activateTab = useCallback((paneId: string, tab: StageTarget, opts: { keys?: boolean } = {}) => {
    if (!enabledRef.current || !workspaceRef.current) return;
    const s = splitRef.current;
    if (!paneIds(s.root).includes(paneId)) return;
    const shown = shellRef.current.phase !== "closed" ? shellRef.current.target : null;
    const held = paneTabs(s, paneId, shown).find(x => sameTab(x, tab));
    if (!held) return;
    if (paneId !== s.focused) setSplit(focusSplit(s, paneId, shown));
    openOn(held, { focusPane: opts.keys === true });
    if (held.kind === "session") follow(held.id);
    else {
      unheardRef.current = "launch";
      clearRef.current?.();
    }
  }, [enabledRef, workspaceRef, splitRef, shellRef, setSplit, openOn, follow, clearRef]);

  /** A pane dragged by its header onto another pane's zone: the same pane,
   *  so the same terminal, in its new place. */
  const movePaneTo = useCallback((id: string, to: string, zone: DropZone) => {
    setSplit(movePane(splitRef.current, id, to, zone));
  }, [splitRef, setSplit]);

  /** What a session already open does when it is dragged from the list onto
   *  pane `at`'s edge (internal #168). It leaves its pane's tabs for a new pane
   *  there ("tab"), or, as its pane's only tab, that pane moves there ("pane",
   *  the same terminal). Null when it cannot: eight panes, no room for one more
   *  of 40 × 8, or its own single pane. The drop then only brings its tab back. */
  const planSessionMove = useCallback((sessionId: string, at: string, zone: DropZone): SessionMove | null => {
    if (!enabledRef.current || !workspaceRef.current) return null;
    sessionId = terminalSessionId(stateRef.current.agents, sessionId);
    const s = splitRef.current;
    const shown = shellRef.current.phase !== "closed" ? shellRef.current.target : null;
    const has = tabWith(s, sessionId, shown, undefined, id => terminalSessionId(stateRef.current.agents, id));
    if (!has || !paneIds(s.root).includes(at)) return null;
    if (zone === "here") {
      const state = moveTabIntoPane(s, has.pane, at, has.target, shown);
      return state ? { kind: "tab", state, id: at, target: has.target } : null;
    }
    const room = boxRef.current;
    const roomy = (next: SplitState) => !room || fits(next.root, room, paneMinRef.current);
    if (paneTabs(s, has.pane, shown).length < 2) {
      if (has.pane === at) return null;
      const moved = movePane(s, has.pane, at, zone);
      return moved !== s && roomy(moved) ? { kind: "pane", state: moved, id: has.pane } : null;
    }
    // The tab as kept: a /clear's tab keeps the id it was opened on.
    const out = splitOutTab(s, has.target.kind === "session" ? has.target.id : sessionId, at, zone, shown);
    return out && roomy(out.state) ? { kind: "tab", state: out.state, id: out.id, target: out.target } : null;
  }, [enabledRef, workspaceRef, stateRef, splitRef, shellRef, boxRef, paneMinRef]);

  /** The drop the pane's overlay names before it is made: "tab", "pane" or null. */
  const sessionMove = useCallback((sessionId: string, at: string, zone: DropZone): SessionMove["kind"] | null =>
    planSessionMove(sessionId, at, zone)?.kind ?? null, [planSessionMove]);

  /** The drop itself, with the keys to the session where it lands. False when
   *  the panes changed under the pointer and it no longer can. */
  const moveSessionTo = useCallback((sessionId: string, at: string, zone: DropZone): boolean => {
    const plan = planSessionMove(sessionId, at, zone);
    if (!plan) return false;
    if (plan.kind === "pane") {
      setSplit(plan.state);
      focusPaneId(plan.id, { keys: true });
      return true;
    }
    // Zoom folds the list the session came from: the split gives it back.
    setExpanded(false);
    // The pane it left keeps what it shows now; the shell's target goes with the session.
    setSplit(focusSplit(plan.state, plan.id, null));
    openOn(plan.target, { focusPane: true, ask: true });
    if (plan.target.kind === "session") follow(plan.target.id);
    else {
      // A plain terminal: nothing to follow, its output is heard as a tab's is.
      unheardRef.current = "launch";
      clearRef.current?.();
    }
    return true;
  }, [planSessionMove, unheardRef, clearRef, setSplit, focusPaneId, openOn, follow]);

  /** A divider moved, or double-clicked back to halves. */
  const setSplitRatio = useCallback((path: string, ratio: number) => {
    setSplit(setRatio(splitRef.current, path, ratio));
  }, [splitRef, setSplit]);

  /** ⤢ with several panes: this one fills the Workspace, the strip names the
   *  others; again, or Show all, and the split is back. */
  const toggleMax = useCallback((id: string) => {
    if (splitRef.current.max === id) { setSplit({ ...splitRef.current, max: null }); return; }
    if (id !== splitRef.current.focused) focusPaneId(id);
    setSplit({ ...splitRef.current, max: id });
  }, [splitRef, setSplit, focusPaneId]);
  const showAll = useCallback(() => {
    if (splitRef.current.max) setSplit({ ...splitRef.current, max: null });
  }, [splitRef, setSplit]);

  /** ✕ on a pane, or its agent ending itself (internal #104): with panes
   *  beside it, it goes and they take its room, its session running on; the
   *  last pane empties, as the one pane always did. The keys, when it had
   *  them, go to the pane beside it. */
  const closePane = useCallback((id: string) => {
    if (!enabledRef.current) return;
    const s = splitRef.current;
    if (!workspaceRef.current || paneCount(s) <= 1 || !paneIds(s.root).includes(id)) { emptyPane(); return; }
    const had = s.focused === id;
    const next = removePane(s, id);
    setSplit(next);
    if (!had) return;
    const shows = next.targets[next.focused] ?? EMPTY_TARGET;
    openOn(shows, { focusPane: true });
    if (shows.kind === "session") follow(shows.id);
    else {
      unheardRef.current = shows.kind === "launch" ? "launch" : null;
      clearRef.current?.();
    }
  }, [enabledRef, workspaceRef, splitRef, setSplit, emptyPane, openOn, follow, clearRef]);

  /** A tab's close (✕ in its pane's header, Delete on its tab, its agent
   *  ending itself): the pane keeps its other tabs, and when that tab was on
   *  show, its neighbour comes on, with the keys unless `keys` is false (the
   *  strip keeps them). Its session runs on, as every close leaves it. The
   *  pane's last tab is the pane's own close (closePane). */
  const closeTab = useCallback((paneId: string, tab: StageTarget, opts: { keys?: boolean } = {}) => {
    if (!enabledRef.current) return;
    const s = splitRef.current;
    const shown = shellRef.current.phase !== "closed" ? shellRef.current.target : null;
    const done = workspaceRef.current ? closeTabIn(s, paneId, tab, shown) : null;
    if (!done) { closePane(paneId); return; }
    setSplit(done.state);
    if (!done.shown || paneId !== s.focused) return;
    openOn(done.shows, { focusPane: opts.keys !== false });
    if (done.shows.kind === "session") follow(done.shows.id);
    else {
      unheardRef.current = done.shows.kind === "launch" ? "launch" : null;
      clearRef.current?.();
    }
  }, [enabledRef, workspaceRef, splitRef, shellRef, setSplit, closePane, openOn, follow, clearRef]);

  // ── windows ────────────────────────────────────────────────────────────────
  /** The sessions this window's tabs hold, in every pane, the arrangement
   *  still waiting to come back included: the board keeps them whatever its
   *  caps say (use-board-tick.ts), so no tab loses the session it names itself
   *  from. A window of its own hears the day's whole history before it puts
   *  its tabs back, and the sweep would otherwise run on it in between. */
  const heldSessions = useCallback((): string[] => {
    const shown = shellRef.current.phase !== "closed" ? shellRef.current.target : null;
    const live = paneSessions(splitRef.current, shown);
    const waiting = keptSplitRef.current;
    return waiting ? [...paneSessions(waiting, null), ...live] : live;
  }, [splitRef, shellRef]);

  /** Another window shows these sessions now: their tabs leave this window's
   *  panes, a pane left with none closes, and what the pane in focus shows
   *  moves on to its neighbour. Nothing is stopped: the sessions run on, in
   *  the window that claimed them. Returns the sessions it let go. */
  const releaseSessions = useCallback((ids: readonly string[]): string[] => {
    if (!enabledRef.current || ids.length === 0) return [];
    // An arrangement still waiting to be restored lets them go too, and is
    // kept so: it is what the pane will show once it comes back.
    const waiting = keptSplitRef.current;
    if (waiting) {
      const left = removeSessions(waiting, ids, null);
      if (left.removed.length) {
        keptSplitRef.current = left.state;
        saveSplit(left.state, null);
      }
    }
    const s = splitRef.current;
    const shown = shellRef.current.phase !== "closed" ? shellRef.current.target : null;
    const done = removeSessions(s, ids, shown);
    if (done.removed.length === 0) return [];
    setSplit(done.state);
    const now = done.state.targets[done.state.focused] ?? EMPTY_TARGET;
    if (shown && (shown.kind !== now.kind || (shown.kind === "session" && now.kind === "session" && shown.id !== now.id)
      || (shown.kind === "launch" && now.kind === "launch" && shown.key !== now.key))) {
      openOn(now);
      if (now.kind === "session") follow(now.id);
      else {
        unheardRef.current = now.kind === "launch" ? "launch" : null;
        clearRef.current?.();
      }
    }
    return done.removed;
  }, [enabledRef, splitRef, shellRef, setSplit, openOn, follow, clearRef]);

  /** Sessions handed to this window as tabs of the pane in focus, at most
   *  MAX_TABS there: the ones that do not fit stay in the list only. */
  const adoptSessions = useCallback((ids: readonly string[]): { added: string[]; overflow: string[] } => {
    if (!enabledRef.current) return { added: [], overflow: [...ids] };
    const waiting = keptSplitRef.current;
    if (waiting) {
      const out = addSessionsAsTabs(waiting, ids, null);
      keptSplitRef.current = out.state;
      saveSplit(out.state, null);
      return { added: out.added, overflow: out.overflow };
    }
    const s = splitRef.current;
    const shown = shellRef.current.phase !== "closed" ? shellRef.current.target : null;
    const out = addSessionsAsTabs(s, ids, shown);
    if (out.state === s) return { added: out.added, overflow: out.overflow };
    setSplit(out.state);
    // Off Workspace nothing below keeps the arrangement: say it here.
    if (!workspaceRef.current) saveSplit(out.state, null);
    if (out.shows && (!shown || shown.kind === "empty")) {
      if (shown) openOn(out.shows);
      if (out.shows.kind === "session") follow(out.shows.id);
    }
    return { added: out.added, overflow: out.overflow };
  }, [enabledRef, splitRef, shellRef, workspaceRef, setSplit, openOn, follow]);

  /** Say something over the panes for a moment (the Workspace's note). */
  const notePane = useCallback((text: string) => {
    setSplitNote(n => ({ text, n: (n?.n ?? 0) + 1 }));
  }, []);

  /** The focus token pane `id` answers: the shell's, when it was asked for
   *  that pane, else none. */
  const requestFor = useCallback((id: string): number | null => {
    const r = shell.phase === "waiting" ? null : shell.focusRequest;
    const owner = tokenPaneRef.current;
    return r != null && owner?.token === r && owner.pane === id ? r : null;
  }, [shell.phase, shell.focusRequest]);

  /** A new session started in the pane in focus: a new tab of its own, or,
   *  with `replace` (Start again, a new session in place of one that would
   *  not come back), in that tab's place in the strip. */
  const launch = useCallback((agent: LaunchAgent, cwd: string, options?: LaunchOptions, how?: { replace?: StageTarget; typed?: string; device?: string; deviceId?: string; task?: TaskStart }) => {
    // The deck keeps it on the session it starts (terminal-routes.mjs
    // launchOnce), so unique across every tab on the deck, not just this one.
    const key = `launch-${Date.now().toString(36)}-${++launchSeqRef.current}-${Math.random().toString(36).slice(2, 10)}`;
    const target: StageTarget = { kind: "launch", agent, cwd, key, ...(options ? { options } : {}) };
    // A plain terminal that should type a line once it is up (a device's ssh).
    if (agent === "shell" && how?.typed) typeOnce(key, how.typed);
    if (agent === "shell" && how?.device) nameTerminal(key, how.device, how.deviceId);
    // A session started on a task is told it once it is up (terminal-task.ts).
    if ((agent === "claude" || agent === "codex") && how?.task) holdFirstMessage(key, how.task);
    if (how?.replace && workspaceRef.current) setSplit(replaceTab(splitRef.current, splitRef.current.focused, how.replace, target));
    openOn(target, { focusPane: true });
    // A new session on the pane: the Inspector does not go on showing the last one.
    if (workspaceRef.current && enabledRef.current) {
      unheardRef.current = "launch";
      clearRef.current?.();
    }
  }, [openOn, workspaceRef, enabledRef, clearRef, splitRef, setSplit]);

  /** The launch keys of every tab open in a pane, and of the stage: a plain
   *  terminal with one of these is open already, and is not offered again. */
  const openLaunchKeys = useCallback((): Set<string> => {
    const keys = new Set(heldLaunches(splitRef.current, null));
    const t = shellRef.current.phase !== "closed" ? shellRef.current.target : null;
    if (t?.kind === "launch") keys.add(t.key);
    return keys;
  }, [splitRef]);

  /** A plain terminal whose tab was closed, back in a new tab of the pane in
   *  focus: launched again by its key, which reaches the same shell, a
   *  command still running in it included (terminal-routes.mjs). One a tab
   *  holds already is not opened twice. */
  const reopenShell = useCallback((key: string, cwd: string) => {
    if (openLaunchKeys().has(key)) return;
    openOn({ kind: "launch", agent: "shell", cwd, key }, { focusPane: true });
    if (workspaceRef.current && enabledRef.current) {
      unheardRef.current = "launch";
      clearRef.current?.();
    }
  }, [openLaunchKeys, openOn, workspaceRef, enabledRef, clearRef]);

  /** A plain terminal from the Sessions list: the tab it already has, put on
   *  show with the keys in it (its pane takes the focus), else reopened in a
   *  new tab by its key. */
  const openShell = useCallback((key: string, cwd: string) => {
    if (!enabledRef.current) return;
    const s = splitRef.current;
    const shown = shellRef.current.phase !== "closed" ? shellRef.current.target : null;
    const held = shellTab(s, key, shown);
    if (!held) { reopenShell(key, cwd); return; }
    if (held.pane !== s.focused) setSplit(focusSplit(s, held.pane, shown));
    openOn(held.target, { focusPane: true });
    if (workspaceRef.current) {
      unheardRef.current = "launch";
      clearRef.current?.();
    }
  }, [enabledRef, splitRef, shellRef, setSplit, openOn, reopenShell, workspaceRef, clearRef]);

  /** The stage reports what a launch became; once the board has heard from
   *  that session, the stage shows it as itself (the effect below). A Codex
   *  is reported twice: by the launch's answer with no id, since Codex picks
   *  its own, and by the stage once the deck has recognised it on the board
   *  (codex-launch.ts), which names the launch it means: one the stage has
   *  since left is not the launch on it now. The first never undoes the
   *  second. */
  const onLaunched = useCallback((l: { sessionId: string; key?: string }) => {
    const t = shellRef.current.target;
    if (t?.kind !== "launch" || (l.key !== undefined && l.key !== t.key)) {
      // SPLIT (#102): a launch in a pane the keys have since left. Remembered,
      // so the pane shows the session once the board knows it (below), and
      // kept on the board as this panel's, as the pane with the keys does.
      // A launch in a tab the shell does not show, in any pane, is a pane's.
      const inPane = !!l.key && !!l.sessionId && heldLaunches(splitRef.current, t).includes(l.key);
      if (inPane && l.key) {
        launchedKeysRef.current.set(l.key, l.sessionId);
        launchedIdsRef.current.add(l.sessionId);
        notePanelLaunch(stateRef.current, l.sessionId, l.key);
      }
      return;
    }
    if (!l.sessionId && launchedRef.current?.key === t.key && launchedRef.current.sessionId) return;
    launchedRef.current = { key: t.key, sessionId: l.sessionId };
    if (l.sessionId) launchedKeysRef.current.set(t.key, l.sessionId);
    // Reachable again from the Terminal button even before the board knows
    // it: a new Claude in a folder it has not been trusted in asks first, and
    // no hook fires until it is answered, so a stage closed meanwhile would
    // leave the session running with no way back to it.
    if (l.sessionId) {
      launchedIdsRef.current.add(l.sessionId);
      dispatch({ type: "remember", sessionId: l.sessionId });
      // And on the board, as a launch of this panel's, kept until the session
      // ends: a new session that has done nothing yet is not a ghost to hide
      // (panel-launch.ts).
      notePanelLaunch(stateRef.current, l.sessionId, t.key);
    }
  }, [shellRef, stateRef, splitRef]);
  useEffect(() => {
    const t = shell.target;
    if (t?.kind !== "launch") return;
    const l = launchedRef.current;
    // A launch the keys came back to in a split (#102) was named while away.
    const sessionId = l && l.key === t.key ? l.sessionId : launchedKeysRef.current.get(t.key);
    if (!sessionId) return;
    if (stateRef.current.agents.has(sessionId)) dispatch({ type: "launched", key: t.key, sessionId });
  });

  // ── the split, kept (internal #102) ────────────────────────────────────────
  // A launch in a pane without the keys becomes its session once the board
  // knows it, on the connection the pane already has.
  useEffect(() => {
    const s = splitRef.current;
    let next = s;
    for (const key of heldLaunches(s, shellRef.current.phase !== "closed" ? shellRef.current.target : null)) {
      const sessionId = launchedKeysRef.current.get(key);
      if (sessionId && stateRef.current.agents.has(sessionId)) next = promoteLaunch(next, key, sessionId);
    }
    setSplit(next);
  });
  // What the pane in focus shows, written into its entry: for the keys
  // leaving it, and for the browser to keep.
  useEffect(() => {
    if (!workspace || shell.phase === "closed" || !shell.target) return;
    setSplit(withFocusedTarget(splitRef.current, shell.target));
  }, [workspace, shell.phase, shell.target, splitRef, setSplit]);
  // The arrangement this browser kept comes back once the pane is open and the
  // board knows its sessions (or has had RESTORE_WAIT_MS to hear of them). The
  // pane on screen is the kept pane in focus and goes on showing what it
  // shows; a tab whose session is gone leaves its strip, as does one that
  // would hold the session the pane in focus already shows, and a pane left
  // with no tab closes. Nothing is started for any of them: a tab's terminal
  // attaches the first time it is shown. A split or a tab the reader has made
  // meanwhile wins.
  const keptUntilRef = useRef(0);
  useEffect(() => {
    const kept = keptSplitRef.current;
    if (!kept || !enabled || !workspace || shell.phase === "closed") return;
    const s = splitRef.current;
    if (paneCount(s) > 1 || paneTabs(s, s.focused, null).length > 1) { keptSplitRef.current = null; return; }
    if (!keptUntilRef.current) keptUntilRef.current = Date.now() + RESTORE_WAIT_MS;
    // A session on another machine is never on this board, and is kept as it is
    // (remote-panes.ts): its pane asks its device when it opens.
    const known = (id: string) => stateRef.current.agents.has(id) || launchedIdsRef.current.has(id) || isRemoteRowId(id);
    const sessions = paneIds(kept.root).flatMap(id => paneTabs(kept, id, null).flatMap(x => (x.kind === "session" ? [x.id] : [])));
    if (!ready && !sessions.every(known) && Date.now() <= keptUntilRef.current) return;
    keptSplitRef.current = null;
    const shown = shellRef.current.target;
    const keptFocus = kept.targets[kept.focused];
    // An empty pane on screen takes the session it had when the split was
    // kept, else the newest of its tabs the board still knows.
    // A plain terminal's tab is kept whether or not the board knows it: it has no session there.
    const keptTabs = paneTabs(kept, kept.focused, null).filter(x => x.kind === "launch" || (x.kind === "session" && known(x.id)));
    const back = (keptFocus?.kind === "session" && known(keptFocus.id)) || keptFocus?.kind === "launch" ? keptFocus : keptTabs[keptTabs.length - 1];
    const reopen = shown?.kind === "empty" && back?.kind === "session" ? back.id : null;
    const reopenShell = shown?.kind === "empty" && back?.kind === "launch" ? back : null;
    const showing = shown?.kind === "session" ? shown.id : reopen;
    let next: SplitState = { ...kept, focused: s.focused, max: null, next: Math.max(kept.next, s.next) };
    for (const id of paneIds(kept.root)) {
      const held = paneTabs(next, id, null);
      const tabs = held.filter(x => x.kind === "launch" || (x.kind === "session" && known(x.id) && (id === next.focused || x.id !== showing)));
      if (tabs.length === 0 && id !== next.focused) { next = removePane(next, id); continue; }
      const was = id === next.focused && reopen ? { kind: "session" as const, id: reopen } : id === next.focused && reopenShell ? reopenShell : next.targets[id];
      const at = held.findIndex(x => sameTab(x, was));
      const on = tabs.find(x => sameTab(x, was)) ?? tabs[Math.min(Math.max(at, 0), tabs.length - 1)] ?? EMPTY_TARGET;
      next = { ...next, targets: { ...next.targets, [id]: on }, tabs: { ...next.tabs, [id]: tabs } };
    }
    const restored = reopen || reopenShell ? next : withFocusedTarget(next, shown ?? EMPTY_TARGET);
    // Every window is kept at one tab too (workspace-split.ts saveSplit).
    if (paneCount(restored) < 2 && paneTabs(restored, restored.focused, null).length < 1) return;
    setSplit(restored);
    if (reopen) { openOn({ kind: "session", id: reopen }); follow(reopen); }
    else if (reopenShell) openOn(reopenShell);
  });
  // Kept per window while a pane holds a tab, one tab included, so the app's
  // next start shows them again; once the kept one has had its turn, so the
  // first render's empty pane does not forget it.
  useEffect(() => {
    if (keptSplitRef.current || !enabled || !workspace) return;
    saveSplit(split, shell.phase !== "closed" ? shell.target : null);
  }, [split, shell.phase, shell.target, enabled, workspace]);
  // WORKSPACE: the board has now heard of the session the pane showed while it
  // was unknown (follow, launch above), and it is still on the pane: it is the
  // session in focus, so the Inspector shows it. A pane that has moved on first
  // is not waited for.
  useEffect(() => {
    const waited = unheardRef.current;
    if (waited === null) return;
    const t = shell.phase === "closed" ? null : shell.target;
    if (!workspaceRef.current || !t || t.kind === "empty") { unheardRef.current = null; return; }
    if (t.kind === "launch") {
      if (waited !== "launch") unheardRef.current = null;
      return;
    }
    if (waited !== "launch" && t.id !== waited) { unheardRef.current = null; return; }
    if (!stateRef.current.agents.has(t.id)) {
      unheardRef.current = t.id;
      return;
    }
    unheardRef.current = null;
    selectRef.current(t.id, false, false);
  });
  // A /clear in the terminal of the tab on show: the tab stays, and the
  // session it stands for is the new one (afterClears, the part of
  // terminalSessionId that a /clear moves). The selection was the old one,
  // which ended; it goes to the new one, once for each /clear, and never from
  // a session the reader picked since (selectionAfterClear says when). Read
  // in every render: App renders for every board change, the one that pairs
  // the two ends of the /clear among them.
  const tabOnShow = shell.phase === "closed" ? null : targetSession(shell.target);
  const shownSession = tabOnShow === null ? null : afterClears(stateRef.current.agents, tabOnShow);
  const paneShowsRef = useRef<PaneShows | null>(null);
  useEffect(() => {
    const before = paneShowsRef.current;
    const now = tabOnShow === null || shownSession === null ? null : { tab: tabOnShow, session: shownSession };
    paneShowsRef.current = now;
    const to = selectionAfterClear(stateRef.current.agents, before, now, primarySelectedIdRef.current);
    if (to !== null && stateRef.current.agents.has(to)) selectRef.current(to, false, false);
  }, [tabOnShow, shownSession, stateRef, primarySelectedIdRef, selectRef]);

  // ── the keys ───────────────────────────────────────────────────────────────
  /** The keys back to the board: onto the socket's tile, as v3 does — or,
   *  with no navigator beside the stage, onto the stage's own ⌨, and with
   *  no ⌨ either (the session ended, or another view took the pane) onto ✕,
   *  which every stage draws. Moving focus is the whole of it; the pane's
   *  owner follows its textarea's blur. The chord must always land somewhere:
   *  xterm keeps Tab and Escape, so a pane it cannot leave is a keyboard trap
   *  (WCAG 2.1.2). */
  const release = useCallback(() => {
    const id = targetSession(shellRef.current.target);
    const g = geometryRef.current;
    const canvas = canvasRef.current;
    // Workspace has no navigator: the keys go back to the session's row in the
    // list, when the list is on screen, else to the pane's own ⌨ or ✕ below.
    if (workspaceRef.current) {
      const row = id ? railRow(id) : null;
      if (row && row.getClientRects().length > 0) {
        row.focus();
        return;
      }
    }
    let tile: Element | null = null;
    try {
      tile = id && canvas ? canvas.querySelector(`.board-nav [data-nav-session="${CSS.escape(id)}"]`) : null;
    } catch {}
    if (id && tile && navRef.current && g && !g.takeover) {
      navRef.current.focusTile(id);
      return;
    }
    // In a split (#102), the header of the pane that had the keys.
    const head = document.querySelector<HTMLElement>(".stage-dock .wsp-pane[data-focused] .ts-head")
      ?? document.querySelector<HTMLElement>(".stage-dock .ts-head");
    // ⌨ is the header's pressed button; Workspace's Zoom reports its state the
    // same way and is not where the keys land.
    const pressed = head?.querySelector<HTMLElement>("button[aria-pressed]");
    const landing = (pressed && pressed.dataset?.zoom === undefined ? pressed : null) ?? head?.querySelector<HTMLElement>("button[data-stage-close]")
      // A pane with tabs draws no ✕ of its own: the strip's tab on show.
      ?? head?.querySelector<HTMLElement>("[role=tab][aria-selected=true]");
    if (landing) landing.focus();
    else (document.activeElement as HTMLElement | null)?.blur?.();
  }, [shellRef, geometryRef, canvasRef, workspaceRef]);

  // ── closing ────────────────────────────────────────────────────────────────
  const close = useCallback(() => dispatch({ type: "close" }), []);

  /** The stage's morph has ended: say so, and give the card back the focus
   *  the stage held — or, for a stage with no session behind it (the empty
   *  stage), the Terminal button that opened it. */
  const closed = useCallback((sentence: string) => {
    const active = document.activeElement;
    const held = !active || active === document.body || !!active.closest?.(".stage-dock, .stage-nav");
    returnFocusRef.current = held ? { card: targetSession(shellRef.current.target) } : null;
    if (sentence) setSaid(sentence);
    dispatch({ type: "closed" });
  }, [shellRef]);

  /**
   * A panel wants the right of the deck: the stage goes at once, with no
   * morph — the detail panel's column is already changing the canvas under
   * it, a rail panel is already drawing where its header was. The focus the
   * stage held, in its pane or on a navigator tile, would fall to <body> with
   * the stage's DOM, so it goes back onto the card, as a close's does (the
   * effect below, once the board is reachable). Focus anywhere else — the
   * stripe button that was pressed, the card a double-click landed on — is
   * where the reader put it, and stays.
   */
  const giveRightBack = useCallback(() => {
    const s = shellRef.current;
    if (s.phase === "closed") return;
    if (document.activeElement?.closest?.(".stage-dock, .stage-nav")) returnFocusRef.current = { card: targetSession(s.target) };
    dispatch({ type: "close", instant: true });
  }, [shellRef]);

  /** WORKSPACE → BOARD, in the update that changes the view: the stage goes
   *  at once with no morph, Zoom is given back, and the focus the pane held
   *  goes onto the session's card on the board it comes back to. */
  const leaveWorkspace = useCallback(() => {
    setExpanded(false);
    giveRightBack();
  }, [giveRightBack]);

  /** The lazy chunk would not load: nothing to show, so nothing stays. */
  const failed = useCallback(() => {
    setSaid(t(SHELL_UNAVAILABLE_MSG));
    // And Workspace, which is only a pane, is not on offer: the Board is drawn,
    // the switch and the chord go with it, and the stored view stays.
    setChunkFailed(true);
    dispatch({ type: "close", instant: true });
  }, []);

  const reveal = useCallback(() => dispatch({ type: "reveal" }), []);
  const revealed = useCallback(() => dispatch({ type: "revealed" }), []);
  const announce = useCallback((sentence: string) => setSaid(sentence), []);

  // ── the popover, the divider, ⤢, the first-run line, the cell, the bar ─────
  const openPopover = useCallback((anchorId: string) => dispatch({ type: "popover", anchor: anchorId }), []);
  const newSessionFrom = useCallback((anchor: HTMLElement) => {
    if (anchor.id) dispatch({ type: "popover", anchor: anchor.id });
  }, []);
  const closePopover = useCallback(() => dispatch({ type: "popover", anchor: null }), []);
  const onCols = useCallback((c: number, settled: boolean) => {
    setCols(c);
    if (settled) saveStageCols(c);
  }, []);
  const onColsReset = useCallback(() => {
    setCols(null);
    removeStored(STAGE_COLS_KEY);
  }, []);
  const toggleExpand = useCallback(() => setExpanded(x => !x), []);
  /** Zoom off, whichever way it stood: a panel asked for ends it. */
  const unzoom = useCallback(() => setExpanded(false), []);
  const firstRunDone = useCallback(() => {
    setFirstRun(false);
    writeStored(STAGE_FIRST_RUN_KEY, "1");
  }, []);
  const onCell = useCallback((c: Cell) => setCell(p => (p.w === c.w && p.h === c.h ? p : c)), []);
  const onBarH = useCallback((h: number) => setBarH(h), []);
  const onHeadH = useCallback((h: number) => setHeadH(h), []);

  // ── effects on the page ────────────────────────────────────────────────────
  // The chunk on its way as soon as the flag is known to be on.
  useEffect(() => {
    if (enabled) loadStageShell().catch(() => {});
  }, [enabled]);

  // The empty board's New session (newSessionFromBoard): the form once the
  // empty stage has landed, and the stage gone again with a form closed
  // unused. Anything else that moves the stage — a session put on it, the
  // launch the form started, a close — ends the ask.
  useEffect(() => {
    const ask = heroAskRef.current;
    if (!ask) return;
    if (shell.phase === "closed" || shell.target?.kind !== "empty") {
      heroAskRef.current = null;
    } else if (ask === "asked" && shell.phase === "open") {
      heroAskRef.current = "shown";
      dispatch({ type: "popover", anchor: EMPTY_NEW_SESSION_ID });
    } else if (ask === "shown" && shell.popover === null) {
      heroAskRef.current = null;
      dispatch({ type: "close" });
    }
  }, [shell.phase, shell.target, shell.popover, dispatch]);

  // Back on the same session after a reload (ux.md S3). The deck reloads the
  // page by itself after an upgrade, and tmux kept the session running through
  // it, so a stage that came back closed would undo the one thing tmux is
  // there for. Per tab, in sessionStorage: a reload keeps it, another tab does
  // not open on it, and an hour-old tab reopened is not ambushed by a stage.
  // Nothing is written or cleared until the restore has had its turn, or the
  // closed stage of the first render would forget what it is about to restore.
  const restoreRef = useRef<{ id: string; until: number } | { shell: { key: string; cwd: string }; until: number } | "done" | null>(null);
  useEffect(() => {
    if (!enabled || restoreRef.current) return;
    const saved = readOnStage(Date.now());
    const shellSaved = saved ? null : readShellOnStage(Date.now());
    restoreRef.current = saved ? { id: saved, until: Date.now() + RESTORE_WAIT_MS }
      : shellSaved ? { shell: shellSaved, until: Date.now() + RESTORE_WAIT_MS } : "done";
  }, [enabled]);
  useEffect(() => {
    const pending = restoreRef.current;
    if (!enabled || !pending || pending === "done") return;
    // In Workspace the pane has been opened already (empty, unless the reader
    // had a session in focus): a restore is still due while it shows nothing.
    const s = shellRef.current;
    const emptyPane = workspaceRef.current && s.phase !== "closed" && s.target?.kind === "empty";
    if ((s.phase !== "closed" && !emptyPane) || Date.now() > pending.until) { restoreRef.current = "done"; return; }
    // A plain terminal has no session for the board to know: the same launch
    // key reaches the same shell, alive or ended, as it did before the reload.
    if ("shell" in pending) {
      restoreRef.current = "done";
      openOn({ kind: "launch", agent: "shell", cwd: pending.shell.cwd, key: pending.shell.key }, { focusPane: false });
      return;
    }
    // The board has to know the session first: the page's state arrives a
    // beat after the prefs that turned the flag on.
    if (!stateRef.current.agents.has(pending.id) && !isRemoteRowId(pending.id)) return;
    restoreRef.current = "done";
    switchTo(pending.id, { focusPane: false });
  });
  const onStage = shell.phase === "closed" ? null : targetSession(shell.target);
  const shellTarget = shell.phase !== "closed" && shell.target?.kind === "launch" && shell.target.agent === "shell" ? shell.target : null;
  const shellOnStage = shellTarget ? { key: shellTarget.key, cwd: shellTarget.cwd } : null;
  const shellKey = shellOnStage ? `${shellOnStage.key}\n${shellOnStage.cwd}` : null;
  const restored = restoreRef.current === "done";
  useEffect(() => {
    if (!enabled || restoreRef.current !== "done") return;
    writeOnStage(onStage, Date.now(), shellOnStage);
    if (!onStage && !shellOnStage) return;
    // Stamped again as the page goes, so a stage open all afternoon is as
    // fresh at its reload as one opened a minute before.
    const stamp = () => writeOnStage(onStage, Date.now(), shellOnStage);
    window.addEventListener("pagehide", stamp);
    return () => window.removeEventListener("pagehide", stamp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, onStage, shellKey, restored]);

  // The double-click window an open from a click keeps (stage-shell.ts).
  useEffect(() => {
    if (!shell.grace) return;
    const t = window.setTimeout(() => dispatch({ type: "grace-over" }), DOUBLE_CLICK_MS);
    return () => window.clearTimeout(t);
  }, [shell.grace]);

  // The detail panel appearing takes the right of the deck back. Not in
  // Workspace, where the Inspector is a column beside the pane.
  useEffect(() => {
    if (detailShown && !workspaceRef.current) giveRightBack();
  }, [detailShown, giveRightBack, workspaceRef]);

  // ── Workspace ──────────────────────────────────────────────────────────────
  // Entering opens the one pane at once, without the Board's morph, on the
  // session in focus: the primary selection, else the one the stage showed
  // last, else nothing (the empty pane). Once per entry, so a pane the reader
  // emptied, or a stage that failed to load, is not reopened under them.
  // Leaving takes the stage down at once (the view switch calls
  // `leaveWorkspace` in the same update; this is for a Workspace that ends
  // some other way, a phone-sized window or the gate going off) and gives
  // Zoom back: it is not stored.
  // A layout effect: the pane is opened in the commit that draws the view, so a
  // switch is one frame (view-switch.ts) and not a view with no pane in it.
  const enteredRef = useRef(false);
  useLayoutEffect(() => {
    if (!workspace) {
      if (!enteredRef.current) return;
      enteredRef.current = false;
      setExpanded(false);
      if (shellRef.current.phase !== "closed") giveRightBack();
      return;
    }
    if (enteredRef.current || !enabled) return;
    // A Board stage still closing is waited for: the effect runs again when the
    // phase moves on, and does the entry once it is closed. Entered now, the
    // pane would be marked as opened with nothing in the cell once the close
    // finished.
    if (shellRef.current.phase === "closing") return;
    enteredRef.current = true;
    // Open already (a Board stage the view carried over, or the restore, which
    // ran earlier in this same commit): the pane is what it shows.
    if (shellRef.current.phase !== "closed") return;
    const selected = primarySelectedIdRef.current;
    const selectedSession = selected ? stateRef.current.agents.get(selected)?.sessionId ?? null : null;
    const target = terminalButtonTarget(selectedSession, shellRef.current.last,
      id => stateRef.current.agents.has(id) || launchedIdsRef.current.has(id) || isRemoteRowId(id));
    openOn(target);
    if (target.kind === "session") follow(target.id);
  }, [workspace, enabled, shell.phase, shellRef, primarySelectedIdRef, stateRef, openOn, follow, giveRightBack]);

  // React Flow under the stage: inert while the stage covers it, so neither a
  // Tab nor a screen reader's cursor walks a board nobody can see. Set on the
  // element rather than rendered, because React 18 has no `inert` prop.
  // Turned off in Settings while the stage covered the board, the board comes
  // back with it; a deck that never had the terminal on is left untouched.
  const inert = boardInert(shell);
  useEffect(() => {
    const board = canvasRef.current?.querySelector(":scope > .react-flow");
    if (!enabled) {
      if (board?.hasAttribute("inert")) board.removeAttribute("inert");
      return;
    }
    board?.toggleAttribute("inert", inert);
  }, [enabled, inert, canvasRef]);

  // Focus back onto the card once the board is back and reachable — or, when
  // there is no card to land on, onto the Terminal button that opened the
  // stage (the empty stage), else onto the canvas, the skip link's own target,
  // where the deck's keys still answer (a launch the board has not heard of
  // yet, a card taken off the board meanwhile). Never left on <body>, where
  // the next Tab starts the page over.
  useEffect(() => {
    const back = returnFocusRef.current;
    if (open || !back) return;
    returnFocusRef.current = null;
    const opener = openerRef.current;
    openerRef.current = null;
    if (back.card) focusCanvasNode(back.card);
    else if (opener?.isConnected) opener.focus();
    const active = document.activeElement;
    if (!active || active === document.body) canvasRef.current?.focus?.({ preventScroll: true });
  }, [open, canvasRef]);

  // ── what is typed before the pane can take it ─────────────────────────────
  // type-ahead.ts says what is held and why. Ahead of everything else on the
  // page — the window's capture phase — so neither the card that was pressed
  // nor the deck's shortcuts see a key the session is owed. Only while the
  // focus is where the press left it — the card, the Terminal button, the
  // waiting chip — or where the stage's own coming puts it: the body, once
  // the board has gone inert, and the pane's textarea between two sessions.
  // Anywhere else the reader has moved it, with Tab or a press, and is
  // working a control: an Enter there is the control's, a tile's or ✕'s, and
  // held, it would have been typed into the session the reader was leaving.
  // So focus elsewhere, a press anywhere but on the stage, the stage closing
  // or moving to another session, and the flag going off each end the hold,
  // and what it held goes with it.
  //
  // THE READER TAKING THE KEYS BACK TAKES THE REQUEST BACK TOO. Esc, the
  // release chord, a press off the stage, focus moved anywhere but the stage:
  // the pane, once it can, no longer reaches for the keys. Before, it did,
  // half a second later, and took them out from under the key help sheet the
  // reader had just opened, or the dialog a press had put up. A hold that
  // only ran out, or was spoiled, leaves the request as it was: nobody said
  // not to type.
  const takeBack = useCallback(() => {
    const hold = aheadRef.current;
    aheadRef.current = null;
    if (hold && shellRef.current.focusRequest === hold.token) dispatch({ type: "focus", token: null });
  }, [shellRef]);
  useEffect(() => {
    if (!enabled) {
      aheadRef.current = null;
      return;
    }
    const where = (at: Element | null, hold: { from: Element | null }) =>
      !at || at === document.body || at === document.documentElement || at === hold.from;
    const onKey = (e: KeyboardEvent) => {
      const hold = aheadRef.current;
      if (!hold) return;
      const at = e.target as Element | null;
      if (Date.now() > hold.ahead.until) { aheadRef.current = null; return; }
      if (!where(at, hold) && !isPaneInput(at)) { takeBack(); return; }
      if (typesItself(at)) return;
      const next = holdKey(hold.ahead, e);
      if (next === "end") takeBack();
      if (!next || next === "end") return;
      aheadRef.current = { ...hold, ahead: next.ahead };
      if (!next.swallow) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const onPress = (e: PointerEvent) => {
      if (aheadRef.current && !(e.target as Element | null)?.closest?.(".stage-dock")) takeBack();
    };
    // Focus the stage puts somewhere — the pane, the card's own action — is
    // the stage's doing, and ends the hold its own way.
    const onFocus = (e: FocusEvent) => {
      const hold = aheadRef.current;
      const at = e.target as Element | null;
      if (hold && !where(at, hold) && !at?.closest?.(".stage-dock")) takeBack();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("focusin", onFocus, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("focusin", onFocus, true);
    };
  }, [enabled, takeBack]);
  const heldFor = stageClaimsKeys(shell.phase) ? targetSession(shell.target) : null;
  useEffect(() => {
    if (aheadRef.current && aheadRef.current.session !== heldFor) aheadRef.current = null;
  }, [heldFor]);
  /** Whether keys for a request are still held, and any typed yet: a card
   *  that answers it catches them (TerminalStage.tsx landFocus). Asking ends
   *  nothing. */
  const holdsTypeAhead = useCallback((request: unknown): HeldKeys | null => {
    const hold = aheadRef.current;
    return hold && hold.token === request && Date.now() <= hold.ahead.until ? heldKeys(hold.ahead) : null;
  }, []);
  /** The stage's, once it has answered a request for the keys: what was typed
   *  for that request, if any. Any answer to it ends the hold; only a pane
   *  that took the keys is handed the text. */
  const takeTypeAhead = useCallback((request: unknown): string => {
    const hold = aheadRef.current;
    if (!hold || hold.token !== request) return "";
    aheadRef.current = null;
    return Date.now() > hold.ahead.until ? "" : heldText(hold.ahead);
  }, []);

  // ── the switch in Settings ─────────────────────────────────────────────────
  // Optimistic, as the deck's other switches are, and corrected by the answer
  // — the latest press's only, since two answers can cross on the way back. A
  // refused or lost write is settled by asking the deck what it holds now,
  // which a write that landed before its answer was lost has already changed.
  // Then the other tabs are told, through storage, to ask the same question:
  // the switch is the deck's, not this tab's.
  const pressRef = useRef(0);
  const askDeck = useCallback((press: number, otherwise: boolean) => {
    fetch("/api/prefs").then(r => (r.ok ? r.json() : null)).then(d => {
      if (press !== pressRef.current) return;
      if (d?.ok) loadTerminalPrefs(d);
      else setEnabled(otherwise);
    }).catch(() => { if (press === pressRef.current) setEnabled(otherwise); });
  }, [loadTerminalPrefs]);
  const toggleTerminal = useCallback(() => {
    const want = !enabledRef.current;
    const press = ++pressRef.current;
    setEnabled(want);
    fetch("/api/prefs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ terminal: want }),
    }).then(async r => {
      const d = await r.json().catch(() => null);
      if (r.ok && d?.ok) {
        setSettingsFailure(null);
        if (press === pressRef.current) loadTerminalPrefs(d);
        writeStored(TERMINAL_SWITCHED_KEY, String(Date.now()));
      } else {
        // Settings says why under its page head (settings-failure.ts).
        refuseSave(d);
        askDeck(press, !want);
      }
    }).catch(() => { refuseSave(null); askDeck(press, !want); });
  }, [enabledRef, loadTerminalPrefs, askDeck]);
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.storageArea !== rawLocalStore() || event.key !== TERMINAL_SWITCHED_KEY) return;
      askDeck(++pressRef.current, enabledRef.current);
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [askDeck, enabledRef]);

  // Off, however it went off — this tab's switch or another's — takes the
  // stage down at once and without its motion, and forgets the session a
  // reload would have put back: a switch turned on again later opens nothing
  // by itself. Only on the way from on to off, so the closed stage of a first
  // render, before the prefs are read, forgets nothing. Focus the stage held
  // goes back onto the card, as a close's does; focus on the switch itself, in
  // the tab that pressed it, stays there. By the time this runs the stage has
  // already left the page — StageSlots draws nothing once the flag is off —
  // so focus it held is on the body by now, which counts, as it does for
  // `closed`.
  const wasEnabled = useRef(false);
  useEffect(() => {
    const was = wasEnabled.current;
    wasEnabled.current = enabled;
    if (enabled || !was) return;
    if (shellRef.current.phase !== "closed") {
      const active = document.activeElement;
      const held = !active || active === document.body || !!active.closest?.(".stage-dock, .stage-nav");
      if (held) returnFocusRef.current = { card: targetSession(shellRef.current.target) };
    }
    dispatch({ type: "close", instant: true });
    writeOnStage(null, Date.now());
  }, [enabled, shellRef]);

  return {
    enabled, supported, windows, toggleTerminal, loadTerminalPrefs, shell, geometry, cell, expanded, firstRun, said, navRef, keysRef,
    workspace, workspaceOffered: onOffer, chunkFailed, openInPane, openHistorySession, emptyPane, leaveWorkspace,
    onNodeClick, followSession, switchTo, openFromButton, newSessionFromBoard, openTile, launch, reopenShell, openShell, openLaunchKeys, onLaunched,
    focusPane, release, takeTypeAhead, holdsTypeAhead, close, closed, failed, giveRightBack, reveal, revealed, announce,
    openPopover, newSessionFrom, closePopover, onCols, onColsReset, toggleExpand, unzoom, firstRunDone, onCell, onBarH, onHeadH,
    split, arrangement, paneMin, geometryFor, requestFor, focusPaneId, focusPaneAt, focusPaneDirection, openBeside, dropHere, movePaneTo, closePane,
    activateTab, closeTab, roomBeside, sessionMove, moveSessionTo, setSplitRatio, toggleMax, showAll, splitNote: splitNote?.text ?? null,
    releaseSessions, adoptSessions, notePane, heldSessions,
  };
}

export type Stage = ReturnType<typeof useStage>;

/** A right-hand rail panel as its stripe button and its key see it. */
export interface RailPanel {
  /** Open and on screen: what the button's aria-expanded reports. */
  shown: boolean;
  /** The panel's setter for its button and its key, answered against what is
   *  on screen, with the stage told when the panel is asked for. */
  set: Dispatch<SetStateAction<boolean>>;
}

/**
 * Usage or Machine, as the stripe's button (or the phone dock's) and the
 * panel's key, U or S, reach it. App calls this once for each, after
 * useStage, and hands both the button and the key the result.
 *
 * A PANEL ASKED FOR TAKES THE RIGHT OF THE DECK BACK — the rule the detail
 * panel keeps (the file's header says why not a share of the cell). Asked for
 * while the stage is anything but closed, opened or brought out from under
 * it, the panel sends the stage away at once through giveRightBack: no morph,
 * and any focus it held back on the card. A stage still waiting unseen for
 * its pane goes too; uncovered a moment later, it would hide the panel just
 * asked for.
 *
 * WHAT IS ON SCREEN DECIDES A PRESS. A panel open when the stage came stands
 * aside under it, its flag kept (stage-shell.css). Left reading open, its
 * button promised a panel nobody could see, and a press — a toggle — closed
 * it: a press for nothing, the button's line gone, and only a second press
 * showed the panel. So while the stage hides it the button says closed, the
 * toggle is answered from there, and the press that opens it is the press
 * that shows it. aria-expanded follows what is drawn, as a disclosure's must;
 * aria-controls goes with it (EdgeRails.tsx), since a hidden region is no
 * region to point at.
 *
 * With no stage up, or no terminal, it is the panel's own setter, called
 * exactly as it was: the deck without the stage is the deck it was.
 * Stable, like the setter it wraps: use-deck-shortcuts.ts registers its
 * listener once and keeps the setters it was first given.
 */
export function useRailPanel(
  stage: Pick<Stage, "enabled" | "shell" | "giveRightBack"> & { workspace?: boolean; expanded?: boolean; unzoom?: () => void },
  open: boolean,
  setOpen: Dispatch<SetStateAction<boolean>>,
): RailPanel {
  // In Workspace the panels float over the Inspector, never over the pane, so
  // the stage is not "up" in the sense that matters here: it neither hides
  // them nor goes when one is asked for.
  const up = stage.enabled && stage.shell.phase !== "closed" && stage.workspace !== true;
  // Zoom folds the panels with the list and the Inspector, so while it is on a
  // panel is not on screen, and asking for one ends Zoom: the panel appears
  // where it belongs, and the second press of Zoom is not needed to see it.
  const zoomed = stage.workspace === true && stage.expanded === true;
  const shown = open && !(up && stageSeen(stage.shell.phase)) && !zoomed;
  const upRef = useMirroredRef(up);
  const shownRef = useMirroredRef(shown);
  const zoomedRef = useMirroredRef(zoomed);
  const { giveRightBack, unzoom } = stage;
  const set = useCallback((next: SetStateAction<boolean>) => {
    if (!upRef.current) {
      if (!zoomedRef.current) { setOpen(next); return; }
      const wanted = typeof next === "function" ? next(shownRef.current) : next;
      if (wanted) unzoom?.();
      setOpen(wanted);
      return;
    }
    const want = typeof next === "function" ? next(shownRef.current) : next;
    if (want) giveRightBack();
    setOpen(want);
  }, [upRef, shownRef, zoomedRef, giveRightBack, unzoom, setOpen]);
  return { shown, set };
}

/** What /api/prefs answers, as far as the stage reads it (prefs-routes.mjs). */
export interface TerminalPrefsAnswer {
  terminalOn?: unknown;
  terminalSupported?: unknown;
  terminalWindows?: unknown;
}

/** Written when this tab's press has changed the switch, so the deck's other
 *  tabs ask the deck again (use-stage.ts toggleTerminal). Its value is only a
 *  time, to make each press a change. */
export const TERMINAL_SWITCHED_KEY = "agent-dag.terminal.switched";

/** The session the stage showed, kept for a reload of the same tab. */
export const STAGE_RESTORE_KEY = "agent-dag.terminal.onStage";
/** A reload comes back in seconds; a tab reopened after this is a new visit. */
export const RESTORE_FRESH_MS = 30 * 60_000;
/** How long a restore waits for the board to hear of the session. */
export const RESTORE_WAIT_MS = 15_000;

/** The session to put back on the stage, or null. */
export function readOnStage(now: number): string | null {
  try {
    const raw = window.sessionStorage.getItem(STAGE_RESTORE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { id?: unknown; at?: unknown };
    if (typeof v.id !== "string" || !v.id || typeof v.at !== "number") return null;
    return now - v.at >= 0 && now - v.at < RESTORE_FRESH_MS ? v.id : null;
  } catch {
    return null;
  }
}

/** The plain terminal to put back on the stage, or null: its launch key and
 *  folder, kept where a session's id is kept, for the same reload. */
export function readShellOnStage(now: number): { key: string; cwd: string } | null {
  try {
    const raw = window.sessionStorage.getItem(STAGE_RESTORE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { shell?: { key?: unknown; cwd?: unknown }; at?: unknown };
    const shell = v.shell;
    if (!shell || typeof shell.key !== "string" || !/^launch-[a-z0-9-]{1,80}$/.test(shell.key) || typeof shell.cwd !== "string" || !shell.cwd || typeof v.at !== "number") return null;
    return now - v.at >= 0 && now - v.at < RESTORE_FRESH_MS ? { key: shell.key, cwd: shell.cwd } : null;
  } catch {
    return null;
  }
}

/** Keeps the session, or the plain terminal, on the stage, or forgets it once the stage closes. */
export function writeOnStage(id: string | null, now: number, shell: { key: string; cwd: string } | null = null): void {
  try {
    if (id) window.sessionStorage.setItem(STAGE_RESTORE_KEY, JSON.stringify({ id, at: now }));
    else if (shell) window.sessionStorage.setItem(STAGE_RESTORE_KEY, JSON.stringify({ shell, at: now }));
    else window.sessionStorage.removeItem(STAGE_RESTORE_KEY);
  } catch { /* blocked site data: the stage just comes back closed */ }
}

const NO_WAITING: readonly BlockedSession[] = [];

/**
 * The asks run beside the stage (use-asks.ts), and the stage's half of the
 * deck's keys (use-deck-shortcuts.ts StageShortcuts). Its own hook because it
 * needs the waiting list, which App builds after the hooks that already need
 * the stage; the shortcuts read `keysRef` at key time, so filling it here, a
 * few lines later in the same render, is in time.
 */
export function useStageAsks(stage: Stage, waitingSessions: readonly BlockedSession[], canvasRef: MutableRefObject<HTMLElement | null>): Asks {
  const { enabled, shell, switchTo, navRef, focusPane, release, keysRef, workspace, expanded, focusPaneAt, focusPaneDirection } = stage;
  // With the flag off the run is given nothing to watch, so it never renders
  // the deck again for a list it has no use for.
  const asks = useAsks({
    waitingSessions: enabled ? waitingSessions : NO_WAITING,
    stageOpen: enabled && stageClaimsKeys(shell.phase),
    currentId: targetSession(shell.target),
    switchTo,
  });
  keysRef.current = enabled
    ? {
      open: stageClaimsKeys(shell.phase),
      current: targetSession(shell.target),
      // Workspace: the list's rows are what j and k walk, and none while the
      // list is folded away by Zoom. The Board walks the navigator's tiles.
      get order() { return workspace ? (expanded ? [] : railOrder(document)) : navigatorOrder(canvasRef.current); },
      sessionAt: workspace ? railSessionAt : navigatorSessionAt,
      focusTile: id => { if (workspace) railRow(id)?.focus(); else navRef.current?.focusTile(id); },
      ...(workspace ? { mode: "rail" as const } : {}),
      switchTo,
      focusPane,
      nextAsk: asks.nextAsk,
      release,
      ...(workspace ? { focusPaneAt, focusPaneDirection } : {}),
    }
    : null;
  return asks;
}
