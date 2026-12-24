// The attention rail: the left column's list of every session on the canvas,
// grouped by what each one wants of you — Needs you, Working, Done,
// Ready — in V4's Board window. Click a row to fit-view to that session and
// select its root agent. Toggle visibility with the S key (see App.tsx). The
// topbar's ☰ used to open it too and has been removed; S is the way in, and
// the × below and S itself are the two ways out.
//
// The order is held while you aim at it: nothing moves under a pointer that is
// over the rail or a focus that is inside it, and every row travels once to
// its new place when both have left (rail-model.ts holdOrder, rail-motion.ts).
//
// A row that wants nothing now can be hidden from the list (the crossed eye at
// its trailing edge, or Delete on it from the keyboard), with an Undo for a few
// seconds and the Hidden line at the
// end for later; it comes back by itself when the session works again
// (list-hidden.ts, use-list-hidden.ts).
//
// A plain terminal can be pinned too, into the same group (list-pinned.ts), and
// the pinned rows can be put in another order, by drag or Alt+Up and Alt+Down.
// Any row can be pinned (the pin beside the eye, or Alt+P on it): it moves to
// Pinned, a group above Needs you, in the order the pins were put on, and
// keeps saying what its session wants there (list-pinned.ts, use-list-pinned.ts).
//
// Any group but Pinned can be shut by a press on its header, and stays shut
// across reloads; a session that starts waiting on you opens the group it is
// drawn in again (list-collapsed.ts).
import { backgroundCount } from "../live-activity";
import { useEffect, useLayoutEffect, useReducer, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { isAlarming } from "../ambient-counts";
import { useT } from "../i18n";
import { agentCost } from "../usage-models";
import type { GraphState } from "../reducer";
import type { AgentNodeData, BackgroundJob, Provider, SessionRecap, WaitingBlock } from "../types";
import { sessionNoteShown, type SessionNote } from "../session-note";
import { drawnState, neverPrompted } from "../node-face";
import { isAgentVisible } from "../visibility";
import { withKey } from "../single-key-shortcuts";
import { useRailRows } from "../use-rail-rows";
import { useSingleKeyShortcuts } from "../use-single-key-shortcuts";
import { planSummary, planTitle, type PlanSummary } from "../agent-plan";
import { isUnseen, turnEndedAt, useSessionsSeenVersion } from "../session-seen";
import {
  RAIL_GROUPS, RAIL_PINNED, RAIL_SECTIONS, foldMotion, foldPlan, heldLine, holdOrder, inPinOrder, joinMotion, railHeld, railSlots,
  type RailGroup, type RailSection, type Slot,
} from "../rail-model";
import { leaveHoldMs, playGroupOpen, useRailFlip, useRailMembership } from "../rail-motion";
import { prefersReducedMotion } from "../viewport-motion";
import { compactRowContexts, lastTypedPrompt, railGlyph, runningTool, sessionNames, startedHover, twinClocks, type RailGlyphKind, type TwinClock } from "../rail-row-copy";
import { ClockGlyph, PauseGlyph } from "./rail-glyphs";
import { CloseGlyph, DeviceLine, DevicesHead, FoldBody, GroupHead, HiddenLine, MoreLine, PlusGlyph, RailRow, ShellRow, railRowId, shellRowId, type FoldMode, type RowAct, type RowPin, type RowReorder } from "./RailParts";
import HideUndo from "./HideUndo";
import { canHideRow, focusAfterLeaving } from "../list-hidden";
import { useListHidden, type HiddenUndo, type ListHiddenOffer } from "../use-list-hidden";
import { useListPinned } from "../use-list-pinned";
import { shellPinId, stepPinned } from "../list-pinned";
import { awayWord, isRemotePinId, offlineRowOf, sameSnapshot, snapshotOf, type AwayWord } from "../remote-pin";
import { canShut, groupExpanded, loadCollapsed, loadTerminalsShut, pressHeader, reopenedBy, saveCollapsed, saveTerminalsShut, withShut, type GroupFold } from "../list-collapsed";
import { endListedShell, shellDefaultName, shellListRows, shellRowWords, useRunningShellList } from "../shell-list-rows";
import { devicesStore, useDevices } from "../use-devices";
import { autoStartKey, deviceViews, deviceWord, isRemoteRowId, type DeviceView, type DevicesTarget } from "../device-groups";
import type { DeviceWorkspaceSubject } from "../device-workspace";
import { deviceScope, loadScope, resolveScope, rowInScope, saveScope, scopeDevice, type SessionsScope } from "../sessions-scope";
import SessionsScopeMenu, { type ScopeItem } from "./SessionsScopeMenu";
import { Loader } from "./Loader";

const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The id the rail's Plus carries, so the new-session popover can hang off it. */
export const RAIL_NEW_SESSION_ID = "rail-new-session";
import { remoteRenameFacts, renameFacts, shellRenameFacts } from "../session-rename";
import { useTerminalTitles } from "../shell-titles";
import { shellStored, type PaneLink } from "../workspace-split";

export interface Row {
  sessionId: string;
  provider?: Provider;
  /** The row's title: the session's name as its card draws it (the user's
   *  name, else Claude Code's title), else its folder (owner, 2026-11-10). */
  label: string;
  cwdBasename?: string;
  state: "active" | "done" | "err";
  waiting?: WaitingBlock | null;
  /** Claude Code's recap when it is what the session's note says — the rule is
   *  session-note.ts's, the same one the card and its note ask. Null on every
   *  other row, which keeps exactly the shape it had. */
  recap?: SessionRecap | null;
  /** The note when it says anything else: what the session is doing or did
   *  last, or a background job's question, headline or failure. Same rule;
   *  null whenever the recap speaks instead, or nothing has been said. */
  status?: SessionNote | null;
  /** The model for Board cards and noncompact rows. Workspace compact rows
   *  keep provider identity in the avatar. */
  modelId?: string;
  /** The effort the session reported, shown after the model (#2155). */
  effort?: string;
  toolCount: number;
  cost: number;
  startedAt: number;
  lastActivity: number;
  /** The session's plan as one line, or null when it keeps none (#2157). */
  plan: PlanSummary | null;
  /** Every step, for the line's tooltip. */
  planTitle: string;
  /** When the latest turn ended (session-seen.ts), null while one runs. The
   *  fields below are all optional so a bare row, as the rank suite builds
   *  them, keeps the shape it had. */
  turnEndedAt?: number | null;
  /** That turn ended after the last time you looked at the session. */
  unseen?: boolean;
  /** Claude Code's own line, on a background session. */
  job?: BackgroundJob | null;
  /** How many background agents and workflows still run once its turn is over. */
  background?: number;
  /** A session that has started and not been given a prompt. */
  neverPrompted?: boolean;
  /** When the current turn began: the newest prompt. */
  turnStartedAt?: number;
  /** The call in flight right now, for a working row's second line. */
  tool?: { name: string; preview: string; path?: true } | null;
  /** The session's folder: a path the row prints is shortened against it
   *  (rail-row-copy.ts rowPath). */
  cwd?: string;
  /** The session's folder, when the title is something else: a named row
   *  still says where it runs. Absent when the title is the folder. */
  folder?: string;
  /** What a person last asked it, one line (rail-row-copy.ts sessionTask),
   *  when that is not the title again. With the folder, the second line. */
  task?: string;
  /** Whole human prompt, retained for compact rows’ accessible context. */
  fullTask?: string;
  /** Exact start and distinct id tail for compact rows’ tooltip. */
  exactHover?: string;
  /** When it started and its id's tail (startedHover), for the tooltip: what
   *  tells two rows of one name apart without drawing it. */
  hover?: string;
  /** The root's failed tool calls over its life, the count its card says: a
   *  finished row with any draws the partial mark and "Done · 1 failed"
   *  (node-face.ts sessionMark). */
  toolErrorCount?: number;
  /** The newest turn was cut short (Claude Code's `Interrupt`), and nothing has
   *  happened since: the row says "Interrupted" (rail-row-copy.ts). */
  interrupted?: true;
  /** Set only when another row reads the same, name and task: the row ends its
   *  second line with its start time, to this much (rail-row-copy.ts twinClocks). */
  twin?: TwinClock;
  /** Set on a row read from another machine (device-groups.ts): the device
   *  that owns it. Local rows never carry it. */
  device?: { id: string; name: string };
  /** That row's session id on its own device; `sessionId` is the list's key. */
  remoteId?: string;
}

/** Where a row sorts, as the rail's five groups, before activity is looked at:
 *  0 Needs you, a session blocked on a permission prompt or a question; 1
 *  Done · new, a turn that ended since you last looked; 2 Working, a turn
 *  running or a background job still going; 3 Done, a turn that ended and has
 *  been seen; 4 Ready, a session not yet given a prompt (node-face.ts
 *  neverPrompted), which its card calls Ready too.
 *
 *  It is an inbox's order (V4 top-10, inbox; herdr's: blocked, done and
 *  unread, working, seen). A blocked session is stalled on a decision only you
 *  can make, so it is first. A finished turn you have not looked at is your
 *  turn too, only not a blocking one: its result waits to be read, so it comes
 *  next, above the sessions at work, which need nothing from you yet. Once you
 *  have seen it, it is Done, below them. It sat under Working before.
 *  Waiting is not the row's `state`: an idle_prompt sits on a session that is
 *  legitimately done and still reads `done` two columns to the left.
 *
 *  Exported for the suite, along with buildRows below (#378). Both were
 *  module-private, which meant a bare-node suite could not call either and the
 *  only thing standing over this ordering was a regex matching the literal text
 *  of the expression somewhere in this file. Neither function renders anything —
 *  they are a rule about what the sidebar puts at the top, and a rule that
 *  cannot be called is a rule nothing can check. */
export function rank(r: Row): RailGroup {
  if (isAlarming(r.waiting)) return 0;
  // A job still going wears the Working mark even though its turn has ended.
  if (r.job && (r.job.state === "working" || r.job.state === "blocked")) return 2;
  // So does one whose background agents or workflows still run: its turn is
  // over, its work is not (live-activity.ts backgroundCount).
  if (r.background) return 2;
  const turnEnded = r.state !== "active" || r.waiting?.kind === "idle";
  if (!turnEnded) return r.neverPrompted ? 4 : 2;
  return r.unseen ? 1 : 3;
}

/** The mark a session's row wears in this list, from its root alone: the
 *  row's group (rank) and its glyph (railGlyph), from the fields buildRows
 *  gives them. A Workspace pane's tab wears the same mark, so a session the
 *  list calls Done is never another state in its tab. */
export function rowGlyphOf(a: AgentNodeData, background = 0): RailGlyphKind {
  const r = {
    ...(background ? { background } : null),
    state: drawnState(a),
    waiting: a.waiting,
    job: a.job ?? null,
    neverPrompted: neverPrompted(a),
    ...(a.toolErrorCount ? { toolErrorCount: a.toolErrorCount } : null),
  } as Row;
  return railGlyph(r, rank(r));
}

/** The newest call still running on an active agent. The reducer appends, so
 *  the last open one; scanning from the end stops at the first open call. */
function inFlightCall(a: GraphState["agents"] extends Map<string, infer A> ? A : never): Row["tool"] {
  if (a.state !== "active") return null;
  for (let i = a.tools.length - 1; i >= 0; i--) {
    const t = a.tools[i];
    if (t.endedAt == null) return runningTool(t);
  }
  return null;
}

/** The list's order: by group, then within each the order it keeps. Needs you
 *  the longest waiting first; Working the newest turn first; Done · new the
 *  latest finished; Done and Ready by the latest activity. A device's rows
 *  (device-groups.ts) are put in the same order beside this machine's. */
export function compareRows(x: Row, y: Row): number {
  const rx = rank(x), ry = rank(y);
  if (rx !== ry) return rx - ry;
  if (x.waiting && y.waiting && rx === 0) return x.waiting.since - y.waiting.since;
  if (rx === 2) return (y.turnStartedAt ?? y.startedAt) - (x.turnStartedAt ?? x.startedAt) || (x.sessionId < y.sessionId ? -1 : x.sessionId > y.sessionId ? 1 : 0);
  if (rx === 1) return (y.turnEndedAt ?? 0) - (x.turnEndedAt ?? 0);
  return y.lastActivity - x.lastActivity;
}

/** `watching` are the sessions you are looking at (selected, or open on the
 *  stage): their finished turn is seen as it ends, so they never pass through
 *  Done · new on the way to the effect that writes the marker. */
export function buildRows(state: GraphState, now: number, watching?: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  for (const a of state.agents.values()) {
    if (a.kind !== "root") continue;
    // Codex child threads keep root nodes for their own lifecycle and usage,
    // but the session list is for the main conversations the reader talks to.
    if (a.provider === "codex" && a.parentId) continue;
    // `toolCount`, not `tools.length` — the reducer keeps only a bounded
    // window of recent calls, but the counter tracks every call ever made.
    let toolCount = a.toolCount;
    let cost = agentCost(a).total;
    let lastActivity = a.endedAt ?? a.startedAt;
    // Roll up subagents' tools + costs + activity into the row.
    const subs: AgentNodeData[] = [];
    for (const sub of state.agents.values()) {
      if (sub.sessionId !== a.sessionId || sub.kind === "root") continue;
      subs.push(sub);
      toolCount += sub.toolCount;
      cost += agentCost(sub).total;
      const last = sub.endedAt ?? sub.startedAt;
      if (last > lastActivity) lastActivity = last;
    }
    // The session's note, the one its card ties to it on the canvas: a recap
    // draws as one, anything else as a tagged line.
    const note = sessionNoteShown(a);
    const recap = note?.kind === "recap" ? { text: note.text, at: note.at } : null;
    const status = note && note.kind !== "recap" ? note : null;
    const ended = turnEndedAt(a);
    const background = backgroundCount(a, subs);
    // Named as every surface names it (rail-row-copy.ts sessionNames).
    const { title: label, folder, task } = sessionNames(a);
    rows.push({
      sessionId: a.sessionId,
      label,
      cwdBasename: a.cwdBasename,
      // A turn that stopped on an error is drawn as a failure here as on its
      // card (#2185); it sorts with the ended ones either way.
      state: drawnState(a),
      waiting: a.waiting,
      recap,
      status,
      modelId: a.model,
      // The board's provider, so an opencode or Copilot row wears its own
      // avatar and name, never Claude's.
      provider: a.provider ?? "claude",
      effort: a.effort,
      // The ROOT's plan: the Task tools' list is the session's, shared with its
      // subagents, and a row is a session (agent-plan.ts).
      plan: planSummary(a.plan),
      planTitle: planTitle(a.plan?.items ?? []),
      toolCount,
      cost,
      startedAt: a.startedAt,
      lastActivity,
      turnEndedAt: ended,
      unseen: ended != null && !watching?.has(a.sessionId) && isUnseen(a.sessionId, ended),
      job: a.job ?? null,
      ...(background ? { background } : null),
      neverPrompted: neverPrompted(a),
      turnStartedAt: a.prompts.at(-1)?.at ?? a.startedAt,
      tool: inFlightCall(a),
      cwd: a.cwd,
      ...(task ? { task } : null),
      fullTask: lastTypedPrompt(a),
      ...(folder ? { folder } : null),
      ...(a.toolErrorCount ? { toolErrorCount: a.toolErrorCount } : null),
      ...(a.interrupted ? { interrupted: true as const } : null),
    });
  }
  const twins = twinClocks(rows.map(r => ({ id: r.sessionId, title: r.label, task: r.task, startedAt: r.startedAt })));
  for (const r of rows) {
    const twin = twins.get(r.sessionId);
    if (twin) r.twin = twin;
  }
  // Sort: by group, then, among the blocked rows, the LONGEST-blocked first —
  // the opposite of the most-recent ordering everything else uses, because on
  // this list the number that decides whether you go look is how long the
  // session has been stuck. Working goes by when the current turn began
  // (the newest prompt), newest first, then by id: the one key that does not
  // move during a turn, where lastActivity moves on every tool call and would
  // reshuffle the group under your eyes. Done · new goes by the turn's end,
  // newest first; Done and Ready by the latest activity. The groups moved
  // (Done · new above Working); the order inside each did not.
  rows.sort(compareRows);
  // On the row, so a row that leaves keeps saying it while it fades.
  const ids = rows.map(r => r.sessionId);
  for (const r of rows) {
    r.hover = startedHover(r.startedAt, r.sessionId, ids, now);
    r.exactHover = startedHover(r.startedAt, r.sessionId, ids, now, undefined, true);
  }
  return rows;
}

// Quick open and the topbar import it from here; it lives in its own module so
// rail-row-copy.ts need not import this file back.
export { elapsedShort } from "../elapsed-short";

/** Whether the focused element shows a focus ring (a key put it there, not a
 *  press). A browser without the selector answers no. */
function focusIsVisible(el: Element | null): boolean {
  try { return !!el && el.matches(":focus-visible"); } catch { return false; }
}

/** The list's own rows, in drawn order: the ones a group draws and the ones an
 *  open fold holds. Not a row on its way out, and not the rows the Hidden line
 *  lists. */
const LIST_ROWS = ":scope > .sl-row-item, :scope > .sl-fold[data-open] .sl-row-item";
function listRows(list: Element | null | undefined): HTMLElement[] {
  if (!list) return [];
  return [...list.querySelectorAll<HTMLElement>(LIST_ROWS)].filter(el => !el.classList.contains("leaving"));
}

/** A row's own button, where focus goes for it. */
const rowButton = (item: Element | null | undefined): HTMLElement | null => item?.querySelector<HTMLElement>("button.sl-row") ?? null;

/** The id the Hidden line opens. */
/** The drag type of a pinned row moved within Pinned: its own, so a pane (which
 *  takes the session and move types) never takes it and Pinned takes nothing else. */
const PIN_DRAG = "application/x-ccdeck-pin";
const HIDDEN_LIST_ID = "sl-hidden-list";

interface Props {
  state: GraphState;
  now: number;
  historyReady?: boolean;
  selectedIds: Set<string>;
  onSelect: (sessionId: string) => void;
  onClose: () => void;
  /** Agents "Remove from board" has taken off the canvas. A removed session
   *  keeps its row — the session is still running or still on disk — and the
   *  row is how it comes back: `onSelect` restores it as it focuses it. */
  removedIds?: ReadonlySet<string>;
  /** Brings back everything removed, subagent cards included, which have no
   *  row of their own to be brought back from. */
  onBringBackAll?: () => void;
  /** On its way out of the left column: still drawn, fading or sliding with
   *  the column's edge, for the length of its exit (LeftColumn.tsx). */
  leaving?: boolean;
  /** The session the last jump went to (N, W, a notification, ⌘K), with a
   *  count so the same session twice is two jumps. Its row scrolls into view
   *  and says "here" once. Never set by a press on the rail itself. */
  landed?: { id: string; nonce: number } | null;
  /** The sessions you are looking at: selected, or open on the stage. Their
   *  finished turns count as seen in the rows themselves. */
  watching?: ReadonlySet<string>;
  /** Workspace's open panes, using the numbers drawn in their headers. */
  openPanes?: ReadonlyMap<string, PaneLink>;
  /** WORKSPACE: Enter on a row opens the session in the pane with the keys in
   *  it (a click leaves them here). Absent on the Board. */
  onOpenKeys?: (sessionId: string) => void;
  /** WORKSPACE (internal #102): ⇧↵ on a row, or the row dragged onto a pane,
   *  opens the session beside the pane in focus. Absent on the Board. */
  onOpenBeside?: (sessionId: string) => void;
  /** New session, the Plus in the header: the Command Panel's own launch
   *  (use-stage.ts newSessionFrom), given the button as the popover's anchor.
   *  Absent where that launch does not exist, and the Plus with it. */
  onNewSession?: (anchor: HTMLElement) => void;
  onOpenHistory?: () => void;
  /** Devices added over SSH, drawn as groups under This device. Only where
   *  Workspace can open what they list (the terminal is on); absent, the list
   *  is exactly the one it was, and so it is while no device is saved. */
  deviceGroups?: boolean;
  /** Draw the scope button even with no device saved (a desktop): it then reads
   *  This device, and its menu's last line opens the Devices dialog. Absent on
   *  a phone, where More → Devices is the way in. */
  scopeAlways?: boolean;
  /** A session of a device, pressed: open it in Workspace on that device. */
  onOpenRemote?: (subject: DeviceWorkspaceSubject) => void;
  /** The Devices dialog, on one device (settings, or its new-session form) or
   *  on the list when none is named. */
  onOpenDevices?: (target?: DevicesTarget) => void;
  /** The remote row Workspace has open now (its list id), drawn as selected. */
  activeRemote?: string | null;
  /** The phone's "Can't reach your computer" card, drawn inside the panel under
   *  its header so the list can never cover it. Absent when the link is up. */
  offline?: ReactNode;
  /** The empty board's notice, on a phone, where this panel covers the canvas
   *  it would sit on: shown in place of the one-line empty state. */
  emptyNotice?: ReactNode;
  /** The plain terminals, as a "Terminals" group after the groups: the ones
   *  open in a pane now, which one the pane in focus shows, and the press on a
   *  row (focus its pane, or reopen it). Absent where there is no Workspace
   *  (a phone), and then no group is drawn. */
  shells?: { open: readonly { key: string; cwd: string }[]; activeKey: string | null; onPress: (key: string, cwd: string) => void;
    /** End terminal took the shell away: close the tab it was open in. */
    onClose?: (key: string) => void };
  /** The right edge that drags the list's width (RailEdge.tsx, internal
   *  #103), drawn last, over the rows. The width itself is the column's
   *  --list-w (LeftColumn). Absent on a phone, where the list is the
   *  screen's width. */
  edge?: ReactNode;
}

/** A row that has left the list, kept drawn until its fade and its closing space are done. */
interface Ghost { row: Row; group: RailSection; after: string | null; until: number }
interface Entry { id: string; row: Row; ghost: boolean }

export default function SessionList({ state, now, historyReady = true, selectedIds, onSelect, onClose, removedIds, onBringBackAll, leaving = false, landed = null, watching, openPanes, onOpenKeys, onOpenBeside, onNewSession, onOpenHistory, deviceGroups = false, scopeAlways = false, onOpenRemote, onOpenDevices, activeRemote = null, offline = null, emptyNotice = null, shells, edge = null }: Props) {
  const t = useT();
  const singleKeys = useSingleKeyShortcuts();
  // `state.revision`, not `state.lastSeq`: the prop is `stateRef.current` and
  // the reducer mutates it in place, so identity never moves and the rest of the
  // list is the whole of what decides whether this rebuilds. `lastSeq` moves
  // only when an envelope lands; the periodic sweeps that settle a dead session
  // and evict a finished one move only `revision`.
  //
  // The clock is a per-minute one (use-rail-rows.ts): the builder reads the
  // time only for the day and minute a session started, and the ages the rows
  // print come from the live `now` each row is given, so a fresh Date.now() on
  // every render no longer rebuilds every row. The seen version is the other
  // input: a session looked at moves out of Done · new.
  const seenVersion = useSessionsSeenVersion();
  const watchKey = watching ? [...watching].sort().join("\n") : "";
  // The replay fills the store in batches. Publish its rows in a single render.
  const rows = useRailRows(buildRows, state, now, watching, seenVersion, watchKey, historyReady);
  // HIDDEN FROM THE LIST (list-hidden.ts): every session keeps its row in
  // `rows`; the list draws the ones not hidden, and the Hidden line the rest.
  // A row that works again comes back by itself, on the render that sees it.
  // A device's sessions hide the same way (their ids carry the device, so one
  // can never be a local session's), and are read here, before the marks.
  const devs = useDevices(deviceGroups);
  const showDevices = deviceGroups && devs.devices.length > 0;
  const showScope = showDevices || (deviceGroups && scopeAlways && !!onOpenDevices);
  const allViews = showDevices ? deviceViews(devs.devices, devs.sessions, Date.now(), rank) : [];
  const allRemote = allViews.flatMap(v => v.rows);
  const groupOf = new Map([...rows, ...allRemote].map(r => [r.sessionId, rank(r)]));
  const hiding = useListHidden({ agents: state.agents, revision: state.revision, groupOf: id => groupOf.get(id), ready: historyReady });
  // PINNED (list-pinned.ts): a pin outranks a hidden mark, which only another
  // tab can have left on a pinned session, so a pinned row is always drawn.
  const pins = useListPinned();
  const pinnedSet = new Set(pins.pinnedIds);
  const isHidden = (id: string) => !pinnedSet.has(id) && hiding.isHidden(id);
  const allById = new Map([...rows, ...allRemote].map(r => [r.sessionId, r]));
  // DEVICES (device-groups.ts, use-devices.ts): the machines added over SSH.
  // Their sessions are rows of the same groups as this machine's — a remote
  // session that needs you is in Needs you, with its device named on the row —
  // and the devices themselves are lines at the foot of the list.
  // WHICH MACHINE THE LIST SHOWS (sessions-scope.ts): all, this one, or one
  // device. Without devices there is nothing to choose, and it is all. A device
  // scope draws that device's rows and line alone: this machine's rows, its
  // plain terminals, the Hidden line and Bring back are all this machine's.
  const [storedScope, setStoredScope] = useState<SessionsScope>(loadScope);
  const scope = showDevices ? resolveScope(storedScope, devs.devices) : "all";
  const scopedDevice = scopeDevice(scope);
  const pickScope = (next: SessionsScope) => { setStoredScope(next); saveScope(next); };
  const views = scope === "local" ? [] : allViews.filter(v => !scopedDevice || v.id === scopedDevice);
  const viewOfRow = new Map(views.flatMap(v => v.rows.map(r => [r.sessionId, v] as const)));
  const remoteInScope = views.flatMap(v => v.rows).filter(r => rowInScope(r, scope));
  // A PINNED SESSION OF A DEVICE THAT DOES NOT LIST IT (remote-pin.ts): the
  // page has not heard from the device yet, the device is away, or the session
  // ended there. The pin stays, and the row is drawn from the snapshot kept
  // with it, dimmed, saying which (awayWord): "Connecting…", "Offline", "Ended".
  const liveRemote = new Set(allRemote.map(r => r.sessionId));
  const awayOf = new Map<string, AwayWord>();
  const offlineRemote = deviceGroups
    ? pins.pinnedIds.filter(id => isRemotePinId(id) && !liveRemote.has(id)).flatMap(id => {
      const snap = pins.remoteSnaps[id];
      if (!snap) return [];
      awayOf.set(id, awayWord(devs.loaded, devs.devices.find(d => d.id === snap.device.id), devs.sessions[snap.device.id]));
      return [offlineRowOf(id, snap, now)];
    }).filter(r => rowInScope(r, scope))
    : [];
  const offlineIds = new Set(offlineRemote.map(r => r.sessionId));
  const remoteRows = [...remoteInScope.filter(r => !isHidden(r.sessionId)), ...offlineRemote];
  const listed = rows.filter(r => rowInScope(r, scope) && !isHidden(r.sessionId));
  const hiddenRows = hiding.hiddenIds.filter(id => !pinnedSet.has(id)).flatMap(id => allById.get(id) ?? []).filter(r => rowInScope(r, scope));
  const shown = remoteRows.length > 0 ? [...listed, ...remoteRows].sort(compareRows) : listed;
  const byId = new Map(shown.map(r => [r.sessionId, r]));
  // New finished turns keep their priority in buildRows, but share Done's
  // header, count and fold with seen turns. Looking at one clears its row
  // marker without moving it between two identically named sections. The
  // pinned rows are taken out of their groups and put first, in pin order.
  // What a pinned remote row looks like now is kept, for the day its device
  // does not list it (a write only when it changed).
  useEffect(() => {
    for (const r of allRemote) {
      if (!pinnedSet.has(r.sessionId)) continue;
      const snap = snapshotOf(r);
      if (snap && !sameSnapshot(pins.remoteSnaps[r.sessionId], snap)) pins.noteRemote(r.sessionId, snap);
    }
  });
  const fresh: Slot[] = railSlots(shown.map(r => {
    const group = rank(r);
    return { id: r.sessionId, group: group === 1 ? 3 : group };
  }), pins.pinnedIds);

  // THE ORDER HELD. While the pointer is over the rail, or keyboard focus is in
  // it, the drawn order is the one on screen: rows change in place, a session
  // that joins takes the end of its group. Pointer-pressed focus does not count
  // (:focus-visible), or a click would hold the list until the next click away.
  const [pointerIn, setPointerIn] = useState(false);
  const aside = useRef<HTMLElement>(null);
  // Focus is asked when it is needed, not remembered from events: the hold
  // follows document.activeElement on every render (the clock renders this
  // four times a second) and on focusin/focusout, so a focused element that is
  // removed, made inert or unmounted lets the hold go.
  const [, askFocus] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // focusout comes before activeElement has moved: ask once it has.
    const ask = () => { clearTimeout(timer); timer = setTimeout(askFocus, 0); };
    document.addEventListener("focusin", ask);
    document.addEventListener("focusout", ask);
    return () => { clearTimeout(timer); document.removeEventListener("focusin", ask); document.removeEventListener("focusout", ask); };
  }, []);
  const active = typeof document === "undefined" ? null : document.activeElement;
  const focusInside = !!active && !!aside.current?.contains(active) && !active.closest("[inert]");
  const aimed = railHeld({ pointerInside: pointerIn, focusInside, focusVisible: focusInside && focusIsVisible(active) });
  const pointerEnter = () => setPointerIn(true);
  const pointerLeave = () => setPointerIn(false);
  const heldRef = useRef<Slot[] | null>(null);
  const drawnRef = useRef<Slot[]>([]);
  let layout = fresh;
  let moves = 0;
  if (aimed) {
    const held = holdOrder(heldRef.current ?? drawnRef.current, fresh);
    layout = inPinOrder(held.order, pins.pinnedIds);
    moves = held.moves;
    heldRef.current = layout;
  } else {
    heldRef.current = null;
  }
  drawnRef.current = layout;

  // A ROW THAT LEAVES stays drawn, inert, where it was until its fade and its
  // closing space are done, and is dropped by the render the timer below asks
  // for at that moment: nothing renders the board on a clock any more
  // (use-board-tick.ts), so on a quiet board an unpinned or hidden row would
  // otherwise stay in the list, unseen, until something else changed. Joins
  // and leaves play from rail-motion.ts,
  // by id, for rows that are really new or really gone. Over twenty rows both
  // happen at once.
  const reduced = prefersReducedMotion();
  const ghosts = useRef(new Map<string, Ghost>());
  const prev = useRef<{ slots: Slot[]; rows: Map<string, Row> } | null>(null);
  const clock = Date.now();
  const live = new Set(layout.map(s => s.id));
  // A change of scope swaps the list for another one: the rows it no longer
  // shows go at once, not as sessions that have left.
  const lastScope = useRef(scope);
  const scopeMoved = lastScope.current !== scope;
  lastScope.current = scope;
  if (prev.current && !scopeMoved && joinMotion({ rows: shown.length, reduced }) !== "instant") {
    prev.current.slots.forEach((s, i) => {
      const row = prev.current!.rows.get(s.id);
      if (!live.has(s.id) && !ghosts.current.has(s.id) && row) {
        ghosts.current.set(s.id, { row, group: s.group, after: i > 0 ? prev.current!.slots[i - 1].id : null, until: clock + leaveHoldMs(reduced) });
      }
    });
  }
  for (const [id, g] of ghosts.current) if (g.until <= clock || live.has(id)) ghosts.current.delete(id);
  prev.current = { slots: layout, rows: byId };
  let ghostsDue: number | null = null;
  for (const g of ghosts.current.values()) if (ghostsDue === null || g.until < ghostsDue) ghostsDue = g.until;
  const [, ghostsDone] = useState(0);
  useEffect(() => {
    if (ghostsDue === null) return;
    const id = setTimeout(() => ghostsDone(n => n + 1), Math.max(0, ghostsDue - Date.now()) + 1);
    return () => clearTimeout(id);
  }, [ghostsDue]);

  // THE FOLD, in memory for the page's life. `shutting` holds the groups a
  // pointer press has just shut, whose rows are drawn closing (FoldBody) until
  // `until`, as a row that leaves is (leaveHoldMs), and whether their "N more"
  // line was drawn with them.
  const [folds, setFolds] = useState<{
    open: ReadonlySet<RailSection>;
    mode: Partial<Record<RailSection, FoldMode>>;
    shutting: ReadonlyMap<RailSection, { more: boolean; until: number }>;
  }>({ open: new Set(), mode: {}, shutting: new Map() });
  const toggleFold = (g: RailSection, rowsInside: number, byKey: boolean) => setFolds(f => {
    const open = new Set(f.open);
    if (!open.delete(g)) open.add(g);
    return { ...f, open, mode: { ...f.mode, [g]: foldMotion({ rowsInside, byKey, reduced: prefersReducedMotion() }) } };
  });
  const onToggle = (g: RailSection, rowsInside: number) => (e: MouseEvent) => toggleFold(g, rowsInside, e.detail === 0);

  // SHUT BY A PRESS on the group's header (list-collapsed.ts), kept across
  // reloads. Every group but Pinned; shut, a group draws its header alone.
  const [shut, setShut] = useState<ReadonlySet<RailGroup>>(loadCollapsed);
  const setGroupShut = (g: RailGroup, on: boolean) => setShut(prev => {
    const next = withShut(prev, g, on);
    if (next !== prev) saveCollapsed(next);
    return next;
  });
  const isShut = (g: RailSection) => canShut(g) && shut.has(g);
  // TERMINALS (shell-list-rows.ts): the plain terminals, a group of its own
  // after rank()'s, shut by its header and kept like the others. The deck is
  // asked while the list is drawn: when the open terminals change, when the
  // page is shown again, and slowly only while the group is open.
  const [terminalsShut, setTerminalsShut] = useState(loadTerminalsShut);
  const shellOpenKeys = shells ? shells.open.map(s => s.key).join(",") : "";
  // A terminal's row draws the name it was given: draw again when one changes.
  useTerminalTitles();
  const runningShells = useRunningShellList(!!shells && !scopedDevice, shellOpenKeys, !terminalsShut);
  // END TERMINAL (the × on a terminal's row, Delete on it): the same route as
  // the pane's own, so the shell stops; the row is dropped at once, not at the
  // next ask of the deck, and its tab closes. A failed end brings it back.
  const [endedShells, setEndedShells] = useState<ReadonlySet<string>>(() => new Set());
  const shellRows = (shells && !scopedDevice ? shellListRows(shells.open, runningShells) : []).filter(r => !endedShells.has(r.key));
  useEffect(() => {
    if (endedShells.size === 0 || !shells) return;
    const known = new Set([...shells.open.map(s => s.key), ...runningShells.map(s => s.key)]);
    const rest = [...endedShells].filter(k => known.has(k));
    if (rest.length !== endedShells.size) setEndedShells(new Set(rest));
  });
  // PINNED TERMINALS (list-pinned.ts shellPinId): a pinned terminal is drawn in
  // Pinned, at its place among the pins, and leaves the Terminals group while
  // it is pinned. A pin whose terminal is not running now draws nothing and
  // stays stored.
  const pinnedShellAt = new Map(shellRows.flatMap(r => { const at = pins.pinnedIds.indexOf(shellPinId(r.key)); return at < 0 ? [] : [[r.key, at] as const]; }));
  const pinnedShells = shellRows.filter(r => pinnedShellAt.has(r.key));
  const plainShells = shellRows.filter(r => !pinnedShellAt.has(r.key));
  const endShellRow = (key: string, from: HTMLElement) => {
    const name = runningShells.find(s => s.key === key)?.name;
    if (!name) return;
    const item = from.closest(".sl-row-item");
    if (item && typeof document !== "undefined" && item.contains(document.activeElement)) {
      const others = [...(item.parentElement?.querySelectorAll<HTMLElement>(".sl-row-item") ?? [])].filter(el => el.querySelector("[data-shell]"));
      (rowButton(focusAfterLeaving(others, item as HTMLElement)) ?? heading.current)?.focus();
    }
    setEndedShells(prev => new Set(prev).add(key));
    void endListedShell(name).then(answer => {
      if (!answer.ok) throw new Error("end");
      // The one thing besides an Unpin that takes a terminal's pin.
      pins.drop(shellPinId(key));
      shells?.onClose?.(key);
    }).catch(() => setEndedShells(prev => { const next = new Set(prev); next.delete(key); return next; }));
  };
  /** Groups whose rows a press (or a session that needs you) has just brought
   *  back: they arrive as joining rows do, before the next paint. */
  const opening = useRef(new Map<RailGroup, FoldMode>());
  const pressHead = (g: RailGroup, f: GroupFold, rowsInside: number) => (e: MouseEvent) => {
    const motion = foldMotion({ rowsInside, byKey: e.detail === 0, reduced: prefersReducedMotion() });
    const next = pressHeader(f);
    setGroupShut(g, next.shut);
    setFolds(prev => {
      const open = new Set(prev.open);
      if (next.open) open.add(g); else open.delete(g);
      const shutting = new Map(prev.shutting);
      // By key the rows go at once, with nothing left closing.
      if (next.shut && motion !== "instant") shutting.set(g, { more: f.rest > 0 && f.shown > 0 && !f.open, until: Date.now() + leaveHoldMs(prefersReducedMotion()) });
      else shutting.delete(g);
      return { open, mode: { ...prev.mode, [g]: motion }, shutting };
    });
    // Opened at its budget: the rows come back under the header. Opened whole,
    // the fold body plays its own opening.
    if (!next.shut && !next.open) opening.current.set(g, motion);
  };

  const slotsOf = (g: RailSection) => layout.filter(s => s.group === g);
  const counts = RAIL_GROUPS.map(g => slotsOf(g).length) as [number, number, number, number, number];
  const pinnedCount = slotsOf(RAIL_PINNED).length + pinnedShells.length;
  const plan = foldPlan(counts, pinnedCount);
  // Pinned is drawn whole and has no fold; the five groups fold as they did,
  // with what Pinned draws taken from their room (rail-model.ts foldPlan).
  const planOf = (g: RailSection) => (g === RAIL_PINNED ? { shown: pinnedCount, rest: 0 } : plan[g]);
  const countOf = (g: RailSection) => (g === RAIL_PINNED ? pinnedCount : counts[g]);

  /** A group's entries in drawn order, the rows that have just left among them. */
  const entriesOf = (g: RailSection): Entry[] => {
    const entries: Entry[] = slotsOf(g).map(s => ({ id: s.id, row: byId.get(s.id)!, ghost: false }));
    for (const [id, gh] of ghosts.current) {
      if (gh.group !== g) continue;
      const at = gh.after == null ? -1 : entries.findIndex(e => e.id === gh.after);
      entries.splice(at + 1, 0, { id, row: gh.row, ghost: true });
    }
    return entries;
  };

  const list = useRef<HTMLUListElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useRailFlip(list, layout.map(s => `${s.group}:${s.id}`).join("|"), aimed);
  useRailMembership(list, layout.map(s => s.id), historyReady);

  // LAND. A jump that arrives while the rail is open scrolls the row into view
  // at once and lights it for a moment; a jump to a row behind a fold opens the
  // fold first. Two things that look like jumps are not: the nonce the rail was
  // opened under, and the press on one of its own rows, which is where you
  // already are. A press is flagged until the render it causes has seen the
  // nonce it made. A landing is handled the moment it is used (the scroll
  // below), so a row drawn again, in a fold body or as a ghost, never replays it.
  const handled = useRef<number | null>(null);
  if (handled.current === null) handled.current = landed?.nonce ?? 0;
  const ownPress = useRef(false);
  const press = (sessionId: string) => {
    ownPress.current = true;
    onSelect(sessionId);
    setTimeout(() => { ownPress.current = false; }, 0);
  };
  let landing: { id: string; nonce: number } | null = null;
  if (landed && landed.nonce !== handled.current) {
    if (ownPress.current) { handled.current = landed.nonce; ownPress.current = false; }
    else landing = landed;
  }
  // The rows a group does not draw now, by group: every row of a shut group,
  // and what waits behind a fold that is not open.
  const folded = new Map<string, RailSection>();
  for (const g of RAIL_SECTIONS) {
    const entries = entriesOf(g).filter(e => !e.ghost);
    if (isShut(g)) for (const e of entries) folded.set(e.id, g);
    else if (!folds.open.has(g)) for (const e of entries.slice(planOf(g).shown)) folded.set(e.id, g);
  }
  /** Draws a row its group keeps out of sight, at once: the group opened if
   *  it is shut, and its fold too if the row waits behind it. */
  const reveal = (id: string) => {
    const g = folded.get(id);
    if (g == null) return;
    const behind = entriesOf(g).filter(e => !e.ghost).findIndex(e => e.id === id) >= planOf(g).shown;
    if (canShut(g)) setGroupShut(g, false);
    setFolds(f => {
      const shutting = new Map(f.shutting);
      shutting.delete(g);
      return { open: behind ? new Set(f.open).add(g) : f.open, mode: { ...f.mode, [g]: "instant" }, shutting };
    });
  };
  useEffect(() => {
    if (!landing) return;
    const row = byId.get(landing.id);
    if (!row) return;
    const el = list.current?.querySelector<HTMLElement>(`[data-rail-id="${CSS.escape(landing.id)}"]`);
    if (el) {
      handled.current = landing.nonce;
      el.scrollIntoView({ block: "nearest", behavior: "instant" });
    } else if (folded.has(landing.id)) {
      reveal(landing.id);
    }
  }, [landing?.nonce, folds, shut]);

  // HIDE FROM LIST, and back. Focus leaves a row that goes only if it was in
  // it: to the next row, else the one before, else the list's heading. A press
  // with focus somewhere else (a mouse that does not focus buttons, a pane)
  // leaves focus where it is. Undo and the last Show in list hand focus to the
  // row they bring back, once it is drawn (the effect below).
  const focusRow = useRef<string | null>(null);
  const focusWasIn = (item: Element | null) => typeof document !== "undefined" && !!item?.contains(document.activeElement);
  const hideRow = (sessionId: string, from: HTMLElement) => {
    const row = byId.get(sessionId);
    if (!row) return;
    // The row drawn before it, so Undo puts it back there while the order is held.
    const at = layout.findIndex(s => s.id === sessionId);
    const after = at > 0 ? layout[at - 1].id : null;
    const item = from.closest(".sl-row-item");
    if (item && focusWasIn(item)) (rowButton(focusAfterLeaving(listRows(from.closest(".sl-rows")), item as HTMLElement)) ?? heading.current)?.focus();
    hiding.hide(sessionId, row.label, after);
  };
  /** Undo's row goes back where it stood. Put in the held order before the
   *  mark goes, so the render that draws it again keeps it in its place; with
   *  nothing held, the rules' own order is its place. */
  const undoHide = () => {
    const kept: HiddenUndo | null = hiding.offered;
    const row = kept ? allById.get(kept.id) : undefined;
    if (kept && row) {
      const base = heldRef.current ?? drawnRef.current;
      if (!base.some(s => s.id === kept.id)) {
        const g = rank(row);
        const slot: Slot = { id: kept.id, group: g === 1 ? 3 : g };
        const after = kept.after == null ? -1 : base.findIndex(s => s.id === kept.after);
        const first = base.findIndex(s => s.group >= slot.group);
        const to = after >= 0 ? after + 1 : first < 0 ? base.length : first;
        const next = [...base.slice(0, to), slot, ...base.slice(to)];
        if (heldRef.current) heldRef.current = next;
        drawnRef.current = next;
      }
      focusRow.current = kept.id;
    }
    hiding.undo();
  };
  const showRow = (sessionId: string, from: HTMLElement) => {
    const item = from.closest(".sl-row-item");
    if (item && focusWasIn(item)) {
      const others = item.parentElement ? [...item.parentElement.children] : [];
      const next = focusAfterLeaving(others, item)?.querySelector<HTMLElement>(".sl-row-act");
      if (next) next.focus();
      else focusRow.current = sessionId;
    }
    hiding.show([sessionId]);
  };
  useEffect(() => {
    const id = focusRow.current;
    if (!id) return;
    const button = rowButton(listRows(list.current).find(el => el.dataset.railId === id));
    if (button) { focusRow.current = null; button.focus(); return; }
    // Behind its group's fold, or in a shut group: opened, at once, and the
    // next render focuses it.
    if (folded.has(id)) reveal(id);
    else focusRow.current = null;
  });

  // A SESSION THAT NEEDS YOU, newly, in a shut group opens it again: the rows
  // drawn now that need you, each in the group it is drawn in, against the
  // ones that did at the last look (list-collapsed.ts reopenedBy). The first
  // look once the history is in only takes note.
  const waitingSlots = historyReady ? layout.filter(s => isAlarming(byId.get(s.id)?.waiting)) : [];
  const waitingKey = waitingSlots.map(s => `${s.group}:${s.id}`).join("|");
  const waitedBefore = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (!historyReady) return;
    const reopen = reopenedBy(shut, waitingSlots, waitedBefore.current);
    waitedBefore.current = new Set(waitingSlots.map(s => s.id));
    if (reopen.length === 0) return;
    const motion = foldMotion({ rowsInside: 0, byKey: false, reduced: prefersReducedMotion() });
    for (const g of reopen) {
      opening.current.set(g, motion);
      setGroupShut(g, false);
    }
    setFolds(f => {
      const shutting = new Map(f.shutting);
      for (const g of reopen) shutting.delete(g);
      return { ...f, mode: { ...f.mode, ...Object.fromEntries(reopen.map(g => [g, motion])) }, shutting };
    });
  }, [waitingKey, historyReady]);

  // The rows a group has just brought back arrive as joining rows do: every
  // item under its header, up to the next group.
  useBeforePaint(() => {
    if (opening.current.size === 0) return;
    const at = list.current;
    for (const [g, motion] of opening.current) {
      if (shut.has(g)) continue;
      const items: HTMLElement[] = [];
      let el = at?.querySelector<HTMLElement>(`:scope > .sl-group-head[data-group="${g}"]`)?.nextElementSibling as HTMLElement | null | undefined;
      for (; el && !el.classList.contains("sl-group-head") && !el.classList.contains("sl-hidden-item"); el = el.nextElementSibling as HTMLElement | null) {
        if ((el.classList.contains("sl-row-item") && !el.classList.contains("leaving")) || el.classList.contains("sl-more-item")) items.push(el);
      }
      playGroupOpen(items, motion);
    }
    opening.current.clear();
  });
  const hideAct: RowAct = { kind: "hide", run: hideRow };
  const showAct: RowAct = { kind: "show", run: showRow };
  // PIN AND UNPIN. The row stays where it is drawn while the order is held,
  // and goes to Pinned, or back to its state's group, when the pointer and
  // the keyboard leave the list, as every other change of group does: a row
  // that jumped to the top under the pointer would put another row under the
  // next click, and the Order held line counts it meanwhile. So focus is
  // left where it is: the press never takes the row from under it. A hidden
  // mark is dropped either way (none is there but the one another tab can
  // leave), so a row that is unpinned never vanishes into Hidden.
  const pinRow = (sessionId: string) => {
    hiding.show([sessionId]);
    pins.toggle(sessionId);
  };
  const pinFor = (id: string): RowPin => ({ pinned: pinnedSet.has(id), run: pinRow });
  const pinShell = (pinId: string) => pins.toggle(pinId);
  // PLACE IN PINNED. A pinned row is dragged onto another pinned row (the
  // edge nearer the pointer is where it lands, drawn as a line on that row) or
  // moved with Alt+Up and Alt+Down; the pins list is the new order. Nothing
  // pins, unpins or changes group, and a row that is not pinned neither starts
  // nor takes a drag. The drag carries its own type, so a pane never takes it.
  const [dragPin, setDragPin] = useState<string | null>(null);
  const [dropMark, setDropMark] = useState<{ id: string; edge: "before" | "after" } | null>(null);
  const drawnPinned: string[] = [
    ...slotsOf(RAIL_PINNED).map(s => s.id),
    ...pinnedShells.map(r => shellPinId(r.key)),
  ].sort((a, b) => pins.pinnedIds.indexOf(a) - pins.pinnedIds.indexOf(b));
  const edgeOf = (e: { clientY: number; currentTarget: unknown }): "before" | "after" => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect?.();
    return box && e.clientY > box.top + box.height / 2 ? "after" : "before";
  };
  const reorderFor = (id: string): RowReorder | undefined => pinnedSet.has(id) ? {
    mark: dropMark?.id === id && dragPin !== id ? dropMark.edge : null,
    start: e => { e.dataTransfer?.setData(PIN_DRAG, id); if (e.dataTransfer) e.dataTransfer.effectAllowed = "move"; setDragPin(id); },
    over: e => {
      if (!dragPin || dragPin === id || !e.dataTransfer?.types.includes(PIN_DRAG)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const edge = edgeOf(e);
      setDropMark(m => (m?.id === id && m.edge === edge ? m : { id, edge }));
    },
    leave: e => { if (!(e.relatedTarget as Node | null) || !(e.currentTarget as Node).contains(e.relatedTarget as Node)) setDropMark(m => (m?.id === id ? null : m)); },
    drop: e => {
      if (!dragPin || !e.dataTransfer?.types.includes(PIN_DRAG)) return;
      e.preventDefault();
      e.stopPropagation();
      pins.move(dragPin, id, edgeOf(e));
      setDragPin(null);
      setDropMark(null);
    },
    end: () => { setDragPin(null); setDropMark(null); },
    step: step => { const to = stepPinned(drawnPinned, id, step); if (to) pins.move(id, to.target, to.edge); },
  } : undefined;
  // The Hidden line's list: shut by default, and for the page's life only.
  const [hiddenOpen, setHiddenOpen] = useState(false);
  useEffect(() => { if (hiddenRows.length === 0) setHiddenOpen(false); }, [hiddenRows.length === 0]);
  const offer: ListHiddenOffer = {
    open: hiding.offered != null, name: hiding.offered?.name ?? "",
    undo: undoHide, dismiss: hiding.dismiss, hold: hiding.hold, release: hiding.release,
  };

  // A row's words and glyph follow its own state, not the group a held order
  // keeps it in: they change in place while the row waits for its move.
  const contexts = compactRowContexts(shown, new Map(layout.map(slot => [slot.id, slot.group])));
  const renderRow = (e: Entry): ReactNode => isRemoteRowId(e.id) ? renderRemoteRow(e.row, e.ghost, !e.ghost && !pinnedSet.has(e.id) && canHideRow(rank(e.row)) ? hideAct : undefined, contexts.get(e.row.sessionId), true) : (
    <RailRow key={e.id} row={e.row} group={rank(e.row)} now={now} leaving={e.ghost}
      selected={selectedIds.has(e.id)} removed={removedIds?.has(e.id) ?? false}
      landNonce={landing?.id === e.id ? landing.nonce : null} onSelect={press} onOpenKeys={e.ghost ? undefined : onOpenKeys}
      onOpenBeside={e.ghost ? undefined : onOpenBeside}
      compact
      context={contexts.get(e.row.sessionId)}
      pane={openPanes?.get(e.row.sessionId)}
      // Named in place (internal #101), from the session as the board has it.
      rename={e.ghost ? null : renameFacts(state.agents.get(e.id))}
      // Hide from list, on a row that wants nothing now and is not pinned;
      // never on one leaving.
      act={!e.ghost && !pinnedSet.has(e.id) && canHideRow(rank(e.row)) ? hideAct : undefined}
      // Pin or Unpin, on every row but one leaving.
      pin={e.ghost ? undefined : pinFor(e.id)}
      // Its place in Pinned, on a pinned row that is not leaving.
      reorder={e.ghost ? undefined : reorderFor(e.id)} />
  );
  // A session of another machine: a pin (Alt+P, in Pinned among the rest) and
  // Hide from list, as any row that wants nothing now and is not pinned; F2 and a double click
  // rename it on that machine (session-rename.ts remoteRenameFacts), and a press
  // opens it in a Workspace pane, attached through its own device, never on
  // this one (remote-panes.ts); it is selected while that pane is in focus. Its device's
  // name is on the row (RailRow), so two machines' sessions never read alike.
  function remoteRename(row: Row) {
    const view = viewOfRow.get(row.sessionId);
    const session = view && devs.sessions[view.id]?.rows.find(s => s.id === row.remoteId);
    return view && session ? remoteRenameFacts(session, view.id, row.sessionId, row.label) : null;
  }
  function renderRemoteRow(row: Row, leaving: boolean, act: RowAct | undefined, context: ReturnType<typeof contexts.get>, pinnable = false): ReactNode {
    // A pinned row whose device does not list it has nothing to open or to
    // rename: a press does nothing (as on a row of a device that is away).
    const away = offlineIds.has(row.sessionId);
    const open = () => {
      const view = viewOfRow.get(row.sessionId);
      if (!view || !onOpenRemote || !row.remoteId || (row.provider !== "claude" && row.provider !== "codex")) return;
      onOpenRemote({ id: view.id, device: view.name, title: row.label, action: "open", sessionId: row.remoteId, provider: row.provider });
    };
    return (
      <RailRow key={row.sessionId} row={row} group={rank(row)} now={now} leaving={leaving}
        selected={activeRemote === row.sessionId || selectedIds.has(row.sessionId)} removed={false}
        landNonce={null} onSelect={open} compact showContext
        onOpenBeside={leaving || away ? undefined : onOpenBeside}
        {...(act?.kind === "show" ? { onOpenBeside: undefined } : null)}
        rename={act?.kind === "show" ? null : remoteRename(row)}
        context={context} act={act} away={awayOf.get(row.sessionId) ?? null}
        pin={pinnable && !leaving && isRemotePinId(row.sessionId) ? pinFor(row.sessionId) : undefined}
        reorder={pinnable && !leaving ? reorderFor(row.sessionId) : undefined} />
    );
  }
  // A hidden row, as the Hidden line lists it: the same row, quieter, which
  // still opens its session (that does not bring it back) and has one act,
  // Show in list. Not draggable and not renamed from here.
  const hiddenContexts = compactRowContexts(hiddenRows, new Map(hiddenRows.map(r => [r.sessionId, rank(r)])));
  const renderHiddenRow = (r: Row): ReactNode => isRemoteRowId(r.sessionId) ? renderRemoteRow(r, false, showAct, hiddenContexts.get(r.sessionId)) : (
    <RailRow key={r.sessionId} row={r} group={rank(r)} now={now} leaving={false}
      selected={selectedIds.has(r.sessionId)} removed={removedIds?.has(r.sessionId) ?? false}
      landNonce={null} onSelect={press} onOpenKeys={onOpenKeys}
      compact
      context={hiddenContexts.get(r.sessionId)}
      pane={openPanes?.get(r.sessionId)}
      act={showAct} />
  );

  const nodes: ReactNode[] = [];
  // No summary line over the groups any more (V4 top-10 #5): "Nobody's
  // waiting · 5 working" said what the group headings under it and the top
  // bar's counts already say. An empty Needs you is simply not drawn.
  // Plain terminals running are something running: no "nothing yet" over them.
  if (historyReady && !scopedDevice && rows.length === 0 && remoteInScope.length === 0 && offlineRemote.length === 0 && !(shells && shellRows.length > 0)) {
    nodes.push(emptyNotice
      ? <li key="empty" className="sl-empty sl-empty-notice">{emptyNotice}</li>
      : <li key="empty" className="sl-empty">{t("board.list.empty")}</li>);
  }
  // A terminal's row, in Terminals or in Pinned.
  const deviceNameOf = (device: string) => t("board.stage.shell.device", { device });
  const shellWordsOf = new Map(shellRows.map(r => [r.key, shellRowWords(r, deviceNameOf)] as const));
  const renderShell = (r: (typeof shellRows)[number]): ReactNode => {
    const words = shellWordsOf.get(r.key)!;
    const twin = shellRows.some(o => o.key !== r.key && shellWordsOf.get(o.key)!.name === words.name);
    const id = shellPinId(r.key);
    const held = shellStored({ kind: "launch", agent: "shell", cwd: r.cwd, key: r.key });
    return (
      <ShellRow key={`shell-${r.key}`} shellKey={r.key}
        name={words.name} path={words.path} state={r.open ? "open" : "running"} twin={twin}
        active={shells!.activeKey === r.key} onPress={() => shells!.onPress(r.key, r.cwd)}
        rename={shellRenameFacts(r.key, words.name, shellDefaultName(r, deviceNameOf))}
        end={runningShells.some(s => s.key === r.key) ? from => endShellRow(r.key, from) : undefined}
        pin={{ pinned: pinnedSet.has(id), run: () => pinShell(id) }}
        reorder={reorderFor(id)}
        // Dragged onto a pane where a session's row is (it has onOpenBeside).
        drag={onOpenBeside && held ? { id: held, name: words.name } : undefined} />
    );
  };
  let drawn = false;
  for (const g of RAIL_SECTIONS) {
    const entries = entriesOf(g);
    if (entries.length === 0 && !(g === RAIL_PINNED && pinnedShells.length > 0)) continue;
    const { shown, rest: restCount } = planOf(g);
    const open = folds.open.has(g);
    const mode = folds.mode[g] ?? "animate";
    // Rows up to the cut are drawn; ghosts past it are not worth drawing.
    const visible: Entry[] = [];
    const behind: Entry[] = [];
    let n = 0;
    for (const e of entries) {
      if (e.ghost) { if (behind.length === 0) visible.push(e); }
      else if (n++ < shown) visible.push(e);
      else behind.push(e);
    }
    // Every group but Pinned wears its header as the button (list-collapsed.ts):
    // open, it shuts the group; shut, or folded away whole by the budget, it
    // opens it. The count is the group's either way.
    const shutNow = isShut(g);
    if (canShut(g)) {
      const f: GroupFold = { shut: shutNow, shown, rest: restCount, open };
      const expanded = groupExpanded(f);
      const drawnRows = shutNow ? [] : [...visible, ...(open ? behind : [])].filter(e => !e.ghost);
      const after = pressHeader(f);
      const rowsInside = expanded ? drawnRows.length : after.open ? shown + restCount : shown;
      nodes.push(
        <GroupHead key={`head-${g}`} group={g} count={countOf(g)} spaced={drawn}
          fold={{ open: expanded, motion: mode, controls: drawnRows.map(e => railRowId(e.id)).join(" "), onToggle: pressHead(g, f, rowsInside) }} />,
      );
    } else {
      nodes.push(<GroupHead key={`head-${g}`} group={g} count={countOf(g)} spaced={drawn} />);
    }
    drawn = true;
    if (shutNow) {
      // Shut by a pointer press: the rows it drew fold away, inert, and then
      // nothing is drawn under the header, for good: rows that come to the
      // group later never play a closing they were not in. Its fold, if open,
      // closes as it does.
      const closing = folds.shutting.get(g);
      const went = visible.filter(e => !e.ghost);
      if (closing && closing.until > clock && went.length > 0) {
        nodes.push(
          <FoldBody key={`shut-${g}`} open={false} shutting motion={mode}>
            {went.map(renderRow)}
            {closing.more && <MoreLine key={`more-${g}`} count={restCount} onToggle={() => {}} />}
          </FoldBody>,
        );
      }
      if (restCount > 0) nodes.push(<FoldBody key={`fold-${g}`} open={false} motion={mode}>{behind.map(renderRow)}</FoldBody>);
      continue;
    }
    if (g === RAIL_PINNED && pinnedShells.length > 0) {
      // The pinned terminals among the pinned sessions, in pin order (a row
      // that is leaving keeps its place behind the one it was after).
      let at = -1;
      const items = visible.map(e => { if (!e.ghost) at = pins.pinnedIds.indexOf(e.id); return { at, node: renderRow(e) }; });
      for (const r of pinnedShells) items.push({ at: pinnedShellAt.get(r.key)!, node: renderShell(r) });
      items.sort((a, b) => a.at - b.at);
      for (const item of items) nodes.push(item.node);
    } else for (const e of visible) nodes.push(renderRow(e));
    if (restCount > 0) {
      if (shown > 0 && !open) nodes.push(<MoreLine key={`more-${g}`} count={restCount} onToggle={onToggle(g, behind.length)} />);
      nodes.push(<FoldBody key={`fold-${g}`} open={open} motion={mode}>{behind.map(renderRow)}</FoldBody>);
    }
  }
  // TERMINALS: after the groups, only while one exists. Rows are drawn or not,
  // with no motion of their own.
  if (shells && plainShells.length > 0) {
    nodes.push(
      <GroupHead key="head-terminals" group="terminals" label={t("board.railGroup.terminals")} count={plainShells.length} spaced={nodes.length > 0}
        fold={{
          open: !terminalsShut, motion: "instant",
          controls: terminalsShut ? undefined : plainShells.map(r => shellRowId(r.key)).join(" "),
          onToggle: () => { saveTerminalsShut(!terminalsShut); setTerminalsShut(!terminalsShut); },
        }} />,
    );
    if (!terminalsShut) for (const r of plainShells) nodes.push(renderShell(r));
  }
  // HIDDEN · N, the list's last line, only while something is hidden: the way
  // back for a row whose Undo has gone. Opened, the hidden rows under it.
  if (hiddenRows.length > 0) {
    nodes.push(<HiddenLine key="hidden" count={hiddenRows.length} open={hiddenOpen} controls={HIDDEN_LIST_ID} onToggle={() => setHiddenOpen(o => !o)} />);
    if (hiddenOpen) {
      nodes.push(
        <li key="hidden-rows" className="sl-hidden">
          <ul id={HIDDEN_LIST_ID} className="sl-hidden-list">{hiddenRows.map(renderHiddenRow)}</ul>
        </li>,
      );
    }
  }

  // DEVICES, at the foot of the list: one line each, its state in words and
  // the one thing it offers now. Pressing the line opens it in the Devices
  // dialog; the header's + adds another.
  if (showDevices && scope !== "local") {
    nodes.push(<DevicesHead key="devices-head" spaced={nodes.length > 0}
      add={onOpenDevices ? { label: t("board.devices.add"), run: () => onOpenDevices({ add: true }) } : undefined} />);
    for (const v of views) nodes.push(renderDevice(v));
  }
  /** A device's state as its line says it: a read in flight is "connecting". */
  function lineState(v: DeviceView) {
    const busy = devs.reading.includes(v.id) && v.status !== "connected";
    const setting = devs.settingUp[v.id];
    const status = setting ? "setting-up" : busy && v.status !== "setting-up" ? "connecting" : v.status;
    const reason: string | null = setting ?? v.reason;
    return { status, reason };
  }
  function renderDevice(v: DeviceView): ReactNode {
    const { status, reason } = lineState(v);
    const read = devs.sessions[v.id];
    const waiting = v.rows.filter(r => rank(r) === 0).length;
    const summary = status === "connected"
      ? (read ? (waiting > 0 ? t("board.list.waitingCount", { n: waiting }) : t("board.devices.summary", { count: v.rows.length })) : t("board.devices.connected"))
      : t(deviceWord({ status, reason, detail: v.link.detail }).key);
    const tone = deviceWord({ status, reason, detail: v.link.detail }).tone;
    // Started again by this computer after the device came back: in the title only.
    const hintKey = autoStartKey(v.link);
    // ccdeck stopped there: Start is the line's one press. One missing there
    // is installed from the dialog, where what Install needs is said first.
    const stopped = status === "needs-setup" && reason === "no_remote_ccdeck" && v.link.detail === "not_running";
    const act = status === "connected"
      ? (onOpenDevices ? { kind: "new" as const, label: t("board.devices.newOn", { device: v.name }), run: () => onOpenDevices({ id: v.id, startNew: true }) } : undefined)
      : status === "paused" || status === "offline" || status === "error"
        ? { kind: "text" as const, label: t(status === "paused" ? "board.devices.connect" : "board.devices.retry"), run: () => void devicesStore().connect(v.id) }
        : stopped
          ? { kind: "text" as const, label: t("board.devices.startShort"), run: () => void devicesStore().setUp(v.id, "start").then(reply => {
              // Why it did not start is the dialog's to say: open it there.
              if (!reply.ok && reply.type !== "busy") onOpenDevices?.({ id: v.id });
            }) }
          : undefined;
    return (
      <DeviceLine key={`device-${v.id}`} id={v.id} name={v.name} status={status} tone={tone} summary={summary}
        stateLabel={status === "connected" ? t("board.devices.connected") : undefined}
        hint={hintKey ? t(hintKey) : undefined} attention={waiting > 0} act={act}
        open={onOpenDevices ? { label: t("board.devices.manageOn", { device: v.name }), run: () => onOpenDevices({ id: v.id }) } : undefined} />
    );
  }
  const shownNodes = nodes;
  // Nothing saved: one item, this device, and the way to add another below it.
  const scopeItems: ScopeItem[] = !showDevices ? [{ scope: "all", label: t("board.devices.local") }] : [
    { scope: "all", label: t("board.list.scopeAll") },
    { scope: "local", label: t("board.devices.local") },
    ...allViews.map(v => ({ scope: deviceScope(v.id), label: v.name, ...lineState(v), tone: deviceWord({ ...lineState(v), detail: v.link.detail }).tone })),
  ];
  const scopedName = allViews.find(v => v.id === scopedDevice)?.name ?? "";
  const onDevice = !!onOpenDevices && scopedDevice !== null;
  const newOnScope = t("board.devices.newOn", { device: scopedName });

  return (
    // The id outlived the aria-controls it was named for: the topbar toggle
    // that pointed at it is gone. It stays because it is the shape #381 pins
    // for all three panels — `className` and `id` the same word, plus the
    // aria-label that makes the rotor's complementary entries tellable apart —
    // and that is now this panel's only announcement, since nothing reports its
    // open state any more.
    <aside className={`session-list${leaving ? " leaving" : ""}`} id="session-list" aria-label={t("board.list.title")}
      ref={aside} onPointerEnter={pointerEnter} onPointerLeave={pointerLeave}>
      {/* Order held: an overlay on the header's own box, so it takes no space in
          the list and never moves a row it is protecting. Not a live region. */}
      {aimed && moves > 0 && <div className="sl-held"><PauseGlyph /><span>{heldLine(moves)}</span></div>}
      <div className="sl-header">
        {/* h2, under the topbar's h1 — the level every panel title sits at
            (#381). This <aside> was already the shape the other two panels
            were given there; only its heading moved. The groups say what the
            waiting and live chips used to. */}
        <h2 ref={heading} tabIndex={-1}>{t("board.list.title")} {historyReady && <span className="sl-count">{shown.length}</span>}</h2>
        {showScope && <SessionsScopeMenu current={scope} items={scopeItems} onPick={pickScope}
          action={onOpenDevices ? (showDevices
            ? { label: `${t("board.devices.manageAll")}…`, run: () => onOpenDevices() }
            : { label: `${t("board.devices.add")}…`, run: () => onOpenDevices({ add: true }) }) : undefined} />}
        <div className="sl-header-end">
          {onOpenHistory && (
            <button type="button" className="sl-icon-btn" aria-haspopup="dialog"
              onClick={onOpenHistory} title={t("board.history.title")} aria-label={t("board.history.title")}><ClockGlyph /></button>
          )}
          {/* New session, V4's Plus: the launch the Command Panel's navigator
              already has (its popover hangs off this button's id). Drawn only
              where that launch exists. */}
          {onNewSession && onDevice && (
            // On a device's own list the Plus starts a session there.
            <button type="button" id={RAIL_NEW_SESSION_ID} className="sl-icon-btn"
              onClick={() => onOpenDevices({ id: scopedDevice, startNew: true })} title={newOnScope} aria-label={newOnScope}><PlusGlyph /></button>
          )}
          {onNewSession && !onDevice && (
            <button type="button" id={RAIL_NEW_SESSION_ID} className="sl-icon-btn" aria-haspopup="dialog"
              onClick={e => onNewSession(e.currentTarget)} title={t("board.newSession.hint")} aria-label={t("board.newSession.title")}><PlusGlyph /></button>
          )}
          {/* The way out at phone width, where the drawer covers the canvas; on
              a wider window S and the Sessions stripe door close the list, so
              the frame draws no × (hidden there, not removed). */}
          <button type="button" className="sl-icon-btn sl-close" onClick={onClose} title={withKey(t("board.list.hideSidebar"), "S", singleKeys)} aria-label={t("board.list.hide")}><CloseGlyph /></button>
        </div>
      </div>
      {offline}
      <ul className="sl-rows" ref={list} aria-busy={!historyReady || undefined}>
        {shownNodes}
      </ul>
      {/* Hide from list's Undo, over the foot of the list and above the line
          under it: a dock of no height, so nothing moves for it. */}
      <div className="sl-undo-dock"><HideUndo offer={offer} /></div>
      {(() => {
        // Counted from what is off the board now, not from the stored ids: a
        // removed session the deck has since forgotten is nothing to bring back.
        // And only what the press would draw again. A removal hides every agent
        // of the session, the previous turns' subagents too — a new prompt
        // retires them with `exitAt` and they stay in the map until the agent
        // cap — and those were off the canvas before the removal and stay off
        // it after this button, so counting them named cards nobody would see.
        let count = 0;
        for (const id of removedIds ?? []) {
          const agent = state.agents.get(id);
          if (agent && isAgentVisible(agent, now)) count++;
        }
        if (count === 0 || !onBringBackAll || scopedDevice) return null;
        return (
          <div className="sl-foot">
            <button
              type="button"
              className="btn sl-bring-back"
              onClick={e => {
                const panel = e.currentTarget.closest(".session-list");
                onBringBackAll();
                // The button leaves with the last removal; the list it was the
                // foot of is where focus belongs next.
                requestAnimationFrame(() => panel?.querySelector<HTMLButtonElement>(".sl-row")?.focus());
              }}
            >
              {t("board.list.bringBack", { count })}
            </button>
          </div>
        );
      })()}
      {/* The foot of the rail, below the list that scrolls: the Usage panel's
          5-hour reading as the page last read it, aged against the board's
          clock. No reading, nothing drawn. */}
      {edge}
    </aside>
  );
}
