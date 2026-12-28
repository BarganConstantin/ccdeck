// The Jira panel's list (#2178): a board's groups the way Jira's Backlog page
// draws them — each sprint's header with its count, dates, the people on it,
// what in it is the reader's or needs attention, and its estimate totals in
// words, then its issues in Rank order, one dense row each. A row's chevron
// opens every sub-task under it, the reader's own marked; a sub-task of the
// reader's whose parent is somebody else's is drawn under that parent, greyed
// and labelled, so it is never an orphan.
//
// THE KEYBOARD walks it as one list: Up and Down move between the group
// headers and the rows, Right opens (a group, a row's sub-tasks) and Left
// closes or goes to the parent, Enter opens the issue, Home and End go to the
// ends. One row at a time is a Tab stop, so Tab leaves the list in one press.
import { Fragment, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type DragEvent } from "react";
import { useT, type TFunction } from "../i18n";
import { ownMessage } from "../own-error";
import type { IntegrationConnection as Connection } from "../integrations/types";
import type { JiraBoardOverview, JiraIssue, TimeTracking } from "../jira-api";
import {
  boardRows, groupOpen, groupStats, groupTitle, readsSubtasks, rowKey, rowOpen, shortDate, subtaskRows, totalLabel,
  type GroupDef, type GroupStats, type Row, type RowFilter,
} from "../jira-board";
import type { BoardSnapshot, GroupData } from "../use-jira-board";
import { connectionHost } from "../integrations/client";
import { copyText } from "../copy-text";
import IntegrationAvatar, { IntegrationAvatarStack } from "./IntegrationAvatar";
import IntegrationFailureNote from "./IntegrationFailureNote";
import IntegrationSkeleton from "./IntegrationSkeleton";
import { Chevron, EpicChip, Estimate, FlagGlyph, PriorityIcon, StatusLozenge, TypeIcon } from "./JiraParts";
import { issueIsHighlighted, issueMoveBlocker, issuesMove, movableIssue, moveDestination, moveKeys, moveSelectionProblem, placeMove, selectIssue, type JiraMove, type JiraMoveItem } from "../jira-move";
import { selfPressAccepted, selfPressProps } from "../panel-press";
import JiraMovePopover from "./JiraMovePopover";
import JiraRowPreview from "./JiraRowPreview";

export interface JiraBacklogProps {
  conn: Connection;
  overview: JiraBoardOverview;
  groups: GroupDef[];
  snap: BoardSnapshot;
  expanded: Record<string, boolean>;
  onToggleGroup: (group: GroupDef, open: boolean) => void;
  filter: RowFilter;
  /** "Only my issues" is on: a parent drawn for a sub-task is somebody else's. */
  mine: boolean;
  /** Any filter is on, so a group's own list is not all of it. */
  filtered: boolean;
  selected: string | null;
  onOpen: (key: string) => void;
  /** The rows whose sub-tasks are shown, by key: the panel keeps them, per
   *  board, so they are open again when the panel is. */
  rowsOpen: Record<string, boolean>;
  onToggleRow: (key: string, open: boolean) => void;
  onRetryGroup: (group: GroupDef) => void;
  onMore: (group: GroupDef) => void;
  onShowClosed: (shown: boolean) => void;
  onMoreClosed: () => void;
  loadSubtasks: (key: string) => void;
  onReconnect: () => void;
  onMove?: (move: JiraMove) => Promise<{ notice?: string }>;
  /** Start a new session on this issue (the row menu's Start session). */
  onStartSession?: (issue: JiraIssue) => void;
  moveBusy?: boolean;
  readBusy?: boolean;
  moveUncertain?: boolean;
  moveOutcome?: string;
  onMoveChecked?: () => void;
  scrollBoundaryId?: string;
}

const TOTAL_LABELS = { new: "integrations.total.new", indeterminate: "integrations.total.indeterminate", done: "integrations.total.done" } as const;
const CATEGORIES = ["new", "indeterminate", "done"] as const;

/** Rows the reader opens fade in, once, as they mount (120ms, jira.css). A
 *  longer list appears at once: thirty rows fading in reads as a slow list. */
const fades = (rows: number) => rows <= 30;

/** A group's estimate totals, each named in words ("To do 3d") and drawn
 *  only when there is something in it. A kanban column holds one status
 *  already, so it has one total; a board that counts issues has its count in
 *  the header, so it has none. */
function Totals({ def, totals, estimation, time }: {
  def: GroupDef; totals: GroupStats["totals"]; estimation: "time" | "points" | "count"; time: TimeTracking;
}) {
  const t = useT();
  if (estimation === "count") return null;
  const unit = estimation === "points" ? t("integrations.total.unit.points") : t("integrations.total.unit.time");
  if (def.kind === "column") {
    const sum = totals.new + totals.indeterminate + totals.done;
    if (sum <= 0) return null;
    const value = totalLabel(sum, estimation, time);
    return <span className="jr-totals"><span className="jr-total" title={t("integrations.total.tip", { label: t("integrations.total.totalName"), value, unit })}>{t("integrations.total.label", { value })}</span></span>;
  }
  const shown = CATEGORIES.filter(c => totals[c] > 0);
  if (shown.length === 0) return null;
  return (
    <span className="jr-totals">
      {shown.map(c => {
        const value = totalLabel(totals[c], estimation, time);
        return <span key={c} className="jr-total" data-cat={c} title={t("integrations.total.tip", { label: t(TOTAL_LABELS[c]), value, unit })}>{t(TOTAL_LABELS[c])} {value}</span>;
      })}
    </span>
  );
}

/** What a group holds that a reader looks for first, in words and only when
 *  it is there: "3 yours · 1 flagged · 1 highest". With Only my issues on,
 *  every issue is the reader's, so theirs reads as how many are done. */
function Tally({ stats, mine }: { stats: GroupStats; mine: boolean }) {
  const t = useT();
  const parts: { key: string; text: string; title: string }[] = [];
  if (stats.mine > 0) {
    parts.push(mine
      ? { key: "mine", text: t("integrations.tally.mineDone", { done: stats.mineDone, n: stats.mine }), title: t("integrations.tally.mineDoneTip", { done: stats.mineDone, n: stats.mine }) }
      : { key: "mine", text: t("integrations.tally.yours", { n: stats.mine }), title: t("integrations.tally.yoursTip", { done: stats.mineDone, n: stats.mine }) });
  }
  if (stats.flagged > 0) parts.push({ key: "flagged", text: t("integrations.tally.flagged", { n: stats.flagged }), title: t("integrations.tally.flaggedTip") });
  if (stats.highest > 0) parts.push({ key: "highest", text: t("integrations.tally.highest", { n: stats.highest }), title: t("integrations.tally.highestTip") });
  if (parts.length === 0) return null;
  return (
    <span className="jr-tally">
      {parts.map((part, i) => (
        <Fragment key={part.key}>{i > 0 && <span aria-hidden> · </span>}<span title={part.title}>{part.text}</span></Fragment>
      ))}
    </span>
  );
}

/** A row's own label for a screen reader: what it is, not everything on it. */
export function rowLabel(t: TFunction, issue: JiraIssue, extra = ""): string {
  const who = issue.assignee ? (issue.mine ? t("integrations.who.you", { name: issue.assignee.name }) : issue.assignee.name) : t("integrations.who.unassigned");
  return t("integrations.row.label", {
    key: issue.key, summary: issue.summary, type: issue.type.name, status: issue.status.name, who,
    priority: issue.priority ? t("integrations.row.priority", { name: issue.priority.name }) : "",
    flagged: issue.flagged ? t("integrations.row.flagged") : "", extra,
  });
}

/**
 * One issue's row, in the order Jira's backlog reads it: type and priority,
 * the key, the summary, then the facts at the end — flag, fix versions, epic,
 * the estimate — its status, and who has it.
 *
 * The status sits in a cell as wide as the board's longest status name, next
 * to the avatar, so the states line up down the list and can be read as a
 * column. The cell is the row's grid item, not the lozenge, so a short status
 * keeps a short lozenge. Narrow lists move the pieces between lines
 * (jira.css, "narrow").
 */
export function IssueLine({ issue, estimation, time }: { issue: JiraIssue; estimation: JiraBoardOverview["estimation"]["kind"]; time: JiraBoardOverview["timeTracking"] }) {
  const t = useT();
  const done = issue.status.category === "done";
  return (
    <>
      <TypeIcon type={issue.type} />
      <PriorityIcon priority={issue.priority} />
      <span className="jr-key" data-done={done || undefined}>{issue.key}</span>
      <span className="jr-summary">{issue.summary}</span>
      <span className="jr-facts">
        <span className="jr-meta">
          {issue.flagged && <span className="jr-flagged" title={t("integrations.flagged")}><FlagGlyph /></span>}
          {issue.fixVersions.length > 0 && <span className="jr-version" title={issue.fixVersions.join(", ")}>
            {issue.fixVersions.length === 1 ? issue.fixVersions[0] : t("integrations.row.versions", { n: issue.fixVersions.length })}
          </span>}
          {issue.epic && <EpicChip epic={issue.epic} />}
        </span>
        <Estimate issue={issue} estimation={estimation} time={time} />
        <span className="jr-status-cell"><StatusLozenge status={issue.status} /></span>
      </span>
      {/* V4's row draws a face with no ring, and nothing for nobody; the
          reader's own issues say "assigned to you" in the row's label and
          title. The cell stays, so the column holds its place. */}
      {issue.assignee
        ? <span className="jr-assignee" title={issue.mine ? t("integrations.row.assigneeYou", { name: issue.assignee.name }) : issue.assignee.name}>
            <IntegrationAvatar src={issue.assignee.avatar} name={issue.assignee.name} size={20} />
          </span>
        : <span className="jr-assignee" />}
    </>
  );
}

/** How wide the status cell is, in characters of the lozenge's own type: the
 *  longest status name on the board, up to the lozenge's own cap (16). */
function statusWidth(snap: BoardSnapshot): number {
  let longest = 4;
  const look = (name: string) => { if (name.length > longest) longest = name.length; };
  for (const group of Object.values(snap.groups)) {
    for (const issue of group.issues) {
      look(issue.status.name);
      if (issue.parent) look(issue.parent.status.name);
    }
  }
  for (const sub of Object.values(snap.subtasks)) for (const issue of sub.issues) look(issue.status.name);
  return Math.min(16, longest);
}

/** The longest a dropped issue is drawn ahead of Jira once the move is answered, if no read follows. */
const LANDING_LIMIT_MS = 10_000;

export default function JiraBacklog(props: JiraBacklogProps) {
  const { conn, overview, groups, snap, expanded, onToggleGroup, filter, mine, filtered, selected, onOpen, rowsOpen, onToggleRow,
    onRetryGroup, onMore, onShowClosed, onMoreClosed, loadSubtasks, onReconnect, onMove, moveBusy = false, readBusy = moveBusy, moveUncertain = false, moveOutcome = "", onMoveChecked } = props;
  const t = useT();
  const listRef = useRef<HTMLDivElement>(null);
  const boardId = useId();
  const drag = useRef<{ items: JiraMoveItem[] } | null>(null);
  const dragFromControl = useRef(false);
  const [dragKeys, setDragKeys] = useState<string[]>([]);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [selectionMode, setSelectionMode] = useState(false);
  const selectionAnchor = useRef<string | null>(null);
  const selectionVersion = useRef(0);
  const [dropAt, setDropAt] = useState<{ group: string; key?: string; side?: "before" | "after" } | null>(null);
  // The board as drawn at a drop, kept while Jira saves the move and the
  // board is read again after it: that read marks its groups as loading, and
  // the list must not fall back to the old order in the meantime.
  // It stays until the read that follows the answer has landed (settledAt is
  // the board's read time at the answer), or LANDING_LIMIT_MS after the answer
  // if no read comes; a refusal clears it with the error, in one render.
  const [landing, setLanding] = useState<{ groups: BoardSnapshot["groups"]; subtasks: BoardSnapshot["subtasks"]; settledAt: number | null } | null>(null);
  const [moveMenu, setMoveMenu] = useState<{ issue: JiraIssue; items: JiraMoveItem[]; anchorId: string; keyboard: boolean; initialView: "menu" | "move" } | null>(null);
  const menuSerial = useRef(0);
  const [moveError, setMoveError] = useState("");
  const [moveNotice, setMoveNotice] = useState("");
  const submitting = useRef(false);
  const moveBusyRef = useRef(false);
  moveBusyRef.current = moveBusy;
  const loadedAtRef = useRef(0);
  loadedAtRef.current = snap.loadedAt;
  // A board read the move set going (it zeroes the read time) while a drop is drawn.
  const readStartedRef = useRef(false);
  if (snap.loadedAt === 0) readStartedRef.current = true;
  const readBusyRef = useRef(false);
  readBusyRef.current = readBusy;
  const closedLoadingRef = useRef(false);
  closedLoadingRef.current = snap.closed.loading;
  const canMove = overview.moves?.enabled === true && Boolean(onMove);
  // Without moves a row's menu still starts a session on the issue.
  const canStartSession = Boolean(props.onStartSession);
  const openMoveMenu = (issue: JiraIssue, from: GroupDef, anchorId: string, keyboard = false, initialView: "menu" | "move" = "move") => {
    if (!selfPressAccepted(moveBusyRef.current || submitting.current)) return;
    // Several chosen issues share only Move; without it, the menu is the pressed issue's.
    const items = canMove && picked.has(issue.key) ? selectedItems : [{ issue, group: from }];
    if (initialView === "move" && (items.length > 50 || items.some(i => !movableIssue(i.issue, i.group)))) {
      setMoveError(moveSelectionProblem(items, t));
      return;
    }
    menuSerial.current++;
    setMoveError("");
    setMoveMenu({ issue, items, anchorId, keyboard, initialView });
  };
  const closeMoveMenu = () => {
    const menu = moveMenu;
    // A successful refresh removes a cross-group source anchor before the
    // move promise resolves. That automatic close still owns restoration;
    // Cancel, Escape and outside presses on a present anchor relinquish it.
    const anchorRemovedDuringMove = submitting.current && menu && !document.getElementById(menu.anchorId);
    if (!anchorRemovedDuringMove) menuSerial.current++;
    setMoveMenu(null);
    if (menu?.keyboard) requestAnimationFrame(() => {
      // Escape's shared popover primitive first returns to its anchor. A
      // keyboard-opened Move returns one step further, to the navigable row.
      if (document.activeElement === document.getElementById(menu.anchorId)) {
        Array.from(listRef.current?.querySelectorAll<HTMLElement>(".jr-row-main[data-key]") ?? []).find(el => el.dataset.key === menu.issue.key)?.focus();
      }
    });
  };
  const copyLink = async (issue: JiraIssue) => {
    const ok = await copyText(issue.url);
    setMoveNotice(t(ok ? "integrations.rowMenu.copied" : "integrations.rowMenu.copyFailed", { key: issue.key }));
  };
  const finishDrag = () => { drag.current = null; setDragKeys([]); setDropAt(null); };
  const saveMove = async (move: JiraMove, destination: GroupDef, onAnswer?: (saved: boolean) => void): Promise<boolean> => {
    if (!onMove || moveBusy || submitting.current) return false;
    const serial = menuSerial.current;
    const selectionAtStart = selectionVersion.current;
    const keys = moveKeys(move);
    const label = keys.length === 1 ? keys[0] : t("integrations.list.nIssues", { count: keys.length });
    const opener = document.activeElement;
    const popup = opener?.closest(".jr-move-pop");
    submitting.current = true;
    setMoveError("");
    setMoveNotice(t("integrations.list.moving", { label }));
    try {
      const result = await onMove(move);
      onAnswer?.(true);
      setMoveNotice(result.notice || t("integrations.list.moved", { label, destination: groupTitle(destination, t) }));
      if (selectionAtStart === selectionVersion.current) setPicked(new Set(keys));
      const stillOwnsFocus = serial === menuSerial.current && (document.activeElement === opener
        || Boolean(popup?.contains(document.activeElement))
        || (document.activeElement === document.body && (!opener?.isConnected || popup?.isConnected)));
      if (serial === menuSerial.current) setMoveMenu(null);
      // Reveal the destination, including a previously folded/empty sprint.
      onToggleGroup(destination, true);
      if (stillOwnsFocus) requestAnimationFrame(() => {
        const row = Array.from(listRef.current?.querySelectorAll<HTMLElement>(".jr-row-main[data-key]") ?? []).find(el => el.dataset.key === keys[0] && el.dataset.nav?.startsWith(`${destination.id}/`));
        (row ?? document.getElementById(`jr-group-${destination.id.replace(/[^a-z0-9]/gi, "-")}-toggle`))?.focus();
      });
      return true;
    } catch (error) {
      setMoveNotice("");
      setMoveError(ownMessage(error, t("integrations.error.moveUnconfirmed")));
      onAnswer?.(false);
      if (serial === menuSerial.current && document.activeElement === document.body && !opener?.isConnected) requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        const row = Array.from(listRef.current?.querySelectorAll<HTMLElement>(".jr-row-main[data-key]") ?? []).find(el => el.dataset.key === keys[0] && el.dataset.nav?.startsWith(`${destination.id}/`));
        (row ?? document.getElementById(`jr-group-${destination.id.replace(/[^a-z0-9]/gi, "-")}-toggle`))?.focus();
      });
      return false;
    } finally { submitting.current = false; }
  };
  // A drop lands at once: the list draws the issues where they were dropped
  // until Jira has answered and the board is read again; that read then
  // takes over, so a move Jira refuses puts them back where they were.
  const dropMove = (move: JiraMove, destination: GroupDef) => {
    if (!onMove || moveBusy || submitting.current) return;
    const placed = readBusyRef.current ? null : placeMove(snap.groups, move, destination);
    if (placed) {
      readStartedRef.current = false;
      setLanding({ groups: placed as BoardSnapshot["groups"], subtasks: snap.subtasks, settledAt: null });
      onToggleGroup(destination, true);
    }
    void saveMove(move, destination, saved => {
      if (!placed) return;
      // Saved: wait for the read after it. Refused: the restored order, which
      // the board already holds, and the error arrive in the same render.
      setLanding(current => current && (saved ? { ...current, settledAt: readStartedRef.current ? 0 : loadedAtRef.current } : null));
    });
  };
  const overGroup = (event: DragEvent, group: GroupDef) => {
    if (!drag.current || !canMove || moveBusy || !moveDestination(group)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropAt({ group: group.id });
  };
  const dropGroup = (event: DragEvent, group: GroupDef) => {
    const source = drag.current;
    if (!source || !canMove || moveBusy) return;
    event.preventDefault();
    const move = issuesMove(source.items, group);
    finishDrag();
    if (move) dropMove(move, group);
  };
  // The groups and rows the reader has opened here, whose rows fade in as
  // they mount. One open from the start, or from a choice kept from before,
  // is simply there.
  const [openedHere, setOpenedHere] = useState<ReadonlySet<string>>(() => new Set());
  const [rowsOpenedHere, setRowsOpenedHere] = useState<ReadonlySet<string>>(() => new Set());
  const [current, setCurrent] = useState<string | null>(null);
  const estimation = overview.estimation.kind;
  const time = overview.timeTracking;

  // Rows, group by group, each issue drawn once: in the first group it is in.
  const landed = landing !== null && landing.settledAt !== null && snap.loadedAt > landing.settledAt;
  const shownGroups = landing && !landed ? landing.groups : snap.groups;
  const settledAt = landing?.settledAt ?? null;
  // The sub-tasks read before the drop stay drawn under their parents while the
  // read after the move empties and refills them.
  const shownSubtasks = useMemo(() => {
    if (!landing || landed) return snap.subtasks;
    const merged = { ...landing.subtasks };
    for (const [key, data] of Object.entries(snap.subtasks)) if (data.status === "ready" || !merged[key]) merged[key] = data;
    return merged;
  }, [landing, landed, snap.subtasks]);
  useEffect(() => {
    if (landed) { setLanding(null); return; }
    if (settledAt === null) return;
    const timer = setTimeout(() => setLanding(null), LANDING_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [landed, settledAt]);
  const built = useMemo(() => boardRows<GroupData>(groups, shownGroups, key => shownSubtasks[key]?.issues, filter)
    .map(group => ({ ...group, stats: groupStats(group.rows, estimation) })), [groups, shownGroups, shownSubtasks, filter, estimation]);

  const isRowOpen = (row: Row) => rowOpen(row, rowsOpen);
  const visibleItems = useMemo<JiraMoveItem[]>(() => {
    const items: JiraMoveItem[] = [];
    const seen = new Set<string>();
    const add = (issue: JiraIssue, group: GroupDef) => { if (!seen.has(issue.key)) { seen.add(issue.key); items.push({ issue, group }); } };
    for (const { def, rows } of built) {
      if (!groupOpen(def, expanded)) continue;
      for (const row of rows) {
        if (row.kind === "issue") add(row.issue, def);
        if (rowOpen(row, rowsOpen)) for (const sub of subtaskRows(row, shownSubtasks[rowKey(row)], filter)) add(sub, def);
      }
    }
    return items;
  }, [built, expanded, rowsOpen, shownSubtasks, filter]);
  const visibleKeys = visibleItems.map(i => i.issue.key);
  const selectedItems = visibleItems.filter(i => picked.has(i.issue.key));
  const blockedItems = selectedItems.filter(i => issueMoveBlocker(i));
  const selectionProblem = moveSelectionProblem(selectedItems, t);
  useEffect(() => {
    const visible = new Set(visibleItems.map(i => i.issue.key));
    setPicked(previous => [...previous].every(key => visible.has(key)) ? previous : new Set([...previous].filter(key => visible.has(key))));
    if (selectionAnchor.current && !visible.has(selectionAnchor.current)) selectionAnchor.current = null;
  }, [visibleItems]);
  const pick = (key: string, modifiers: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, toggle = false) => {
    const additive = modifiers.ctrlKey || modifiers.metaKey;
    const modified = additive || modifiers.shiftKey || toggle;
    const anchor = selectionAnchor.current;
    selectionVersion.current++;
    setPicked(previous => selectIssue(previous, visibleKeys, key, anchor,
      modifiers.shiftKey ? additive ? "add-range" : "range" : additive || toggle ? "toggle" : "replace"));
    if (!modifiers.shiftKey) selectionAnchor.current = key;
    setSelectionMode(modified);
    if (!modified) onOpen(key);
  };
  // A row opened with no sub-tasks read yet reads them; a context row, open
  // from the start, reads them as soon as it is drawn.
  useEffect(() => {
    for (const { def, rows } of built) {
      if (!groupOpen(def, expanded)) continue;
      for (const row of rows) {
        if (!isRowOpen(row)) continue;
        const key = rowKey(row);
        // Every sub-task already in hand, and no filter hiding any: no read.
        if (snap.subtasks[key] || !readsSubtasks(row, filtered)) continue;
        loadSubtasks(key);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, rowsOpen, expanded]);

  const toggleRow = (key: string, open: boolean) => {
    if (open) setRowsOpenedHere(keys => new Set(keys).add(key));
    onToggleRow(key, open);
  };

  // ── keyboard ──────────────────────────────────────────────────────────────
  const navItems = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-nav]") ?? []);
  const focusNav = (el: HTMLElement | undefined) => { if (el) { el.focus(); el.scrollIntoView?.({ block: "nearest" }); } };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.dataset.key && e.key === " " && !e.altKey) {
      e.preventDefault();
      if (!e.repeat) pick(target.dataset.key, e, true);
      return;
    }
    if (!target.dataset.nav || e.altKey || e.ctrlKey || e.metaKey) return;
    const items = navItems();
    const at = items.indexOf(target);
    const expandedNow = target.getAttribute("data-expanded");
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); focusNav(items[Math.min(items.length - 1, at + 1)]); return;
      case "ArrowUp": e.preventDefault(); focusNav(items[Math.max(0, at - 1)]); return;
      case "Home": e.preventDefault(); focusNav(items[0]); return;
      case "End": e.preventDefault(); focusNav(items[items.length - 1]); return;
      case "ArrowRight":
        if (expandedNow === "false") { e.preventDefault(); document.getElementById(target.dataset.toggle ?? "")?.click(); }
        else if (expandedNow === "true") { e.preventDefault(); focusNav(items[at + 1]); }
        return;
      case "ArrowLeft":
        if (expandedNow === "true") { e.preventDefault(); document.getElementById(target.dataset.toggle ?? "")?.click(); }
        else if (target.dataset.parent) { e.preventDefault(); focusNav(items.find(el => el.dataset.nav === target.dataset.parent)); }
        return;
      default:
    }
  };
  // One item is in the Tab order, a sprint's header or a row: the last one
  // focused, or, before any has been, the first row drawn, or the first
  // header when no row is. An item filtered away or folded hands the stop
  // back to the first.
  const firstRow = useMemo(() => {
    for (const { def, rows } of built) if (groupOpen(def, expanded) && rows.length > 0) return `${def.id}/${rowKey(rows[0])}`;
    return built.length ? `g:${built[0].def.id}` : null;
  }, [built, expanded]);
  useEffect(() => {
    if (current && !listRef.current?.querySelector(`[data-nav="${CSS.escape(current)}"]`)) setCurrent(null);
  });
  const tabStop = (nav: string) => (nav === (current ?? firstRow) ? 0 : -1);

  const renderRow = (row: Row, group: GroupDef, depth: 0 | 1, parentNav?: string) => {
    const key = rowKey(row);
    const nav = `${group.id}/${key}${depth ? `/${parentNav}` : ""}`;
    const open = isRowOpen(row);
    const all = shownSubtasks[key];
    const subtasksKnown = row.kind === "issue" ? row.issue.subtaskKeys.length : 0;
    const expandable = depth === 0 && (subtasksKnown > 0 || row.matched.length > 0 || row.kind === "context");
    const toggleId = `jr-toggle-${group.id.replace(/[^a-z0-9]/gi, "-")}-${key}`;
    const childList = subtaskRows(row, all, filter);
    const mineCount = (all?.status === "ready" ? all.issues : row.matched).filter(s => s.mine).length;
    const label = row.kind === "issue"
      ? rowLabel(t, row.issue, expandable ? `${t("integrations.row.subtasks", { count: subtasksKnown || row.matched.length })}${mineCount ? t("integrations.row.yours", { count: mineCount }) : ""}` : "")
      : t("integrations.row.context", { key: row.parent.key, summary: row.parent.summary, why: mine ? t("integrations.row.notYours") : t("integrations.row.parentMissing"), count: row.matched.length });
    const issue = row.kind === "issue" ? row.issue : null;
    const movable = canMove && issue && movableIssue(issue, group) && depth === 0;
    const moveId = `${boardId}-move-${group.id}-${key}`;
    const rowId = `${moveId}-row`;
    const hasActions = (canMove || canStartSession) && issue && depth === 0;
    return (
      <li key={key} className="jr-item" data-context={row.kind === "context" || undefined}>
        <div className="jr-row ig-row" data-selected={issueIsHighlighted(key, picked, selected, selectionMode) || undefined} data-picked={picked.has(key) || undefined} data-done={issue?.status.category === "done" || undefined}
          data-current={selected === key || undefined} data-move-blocked={Boolean(issue && picked.has(key) && issueMoveBlocker({ issue, group })) || undefined}
          data-mine={issue?.mine || undefined} data-dragging={dragKeys.includes(key) || undefined}
          data-drop={dropAt?.group === group.id && dropAt.key === key ? dropAt.side : undefined}
          draggable={Boolean(movable && !moveBusy)}
          onPointerDown={event => { dragFromControl.current = Boolean((event.target as Element).closest(".jr-toggle, .jr-move-button")); }}
          onDragStart={event => {
            if (!movable || moveBusy || !issue || dragFromControl.current) { event.preventDefault(); return; }
            const items = picked.has(key) ? selectedItems : [{ issue, group }];
            if (items.length > 50 || items.some(i => !movableIssue(i.issue, i.group))) {
              event.preventDefault();
              setMoveError(moveSelectionProblem(items, t));
              return;
            }
            if (!picked.has(key)) {
              selectionVersion.current++;
              selectionAnchor.current = key;
              setPicked(new Set([key]));
              setSelectionMode(false);
            }
            drag.current = { items };
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", items.map(i => i.issue.key).join("\n"));
            setDragKeys(items.map(i => i.issue.key));
            setMoveMenu(null);
          }} onDragEnd={finishDrag}
          onDragOver={event => {
            if (!drag.current || !canMove || moveBusy || !issue || issue.type.subtask || !moveDestination(group)) return;
            event.stopPropagation();
            if (drag.current.items.some(i => i.issue.key === key)) { setDropAt(null); return; }
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            const box = event.currentTarget.getBoundingClientRect();
            setDropAt({ group: group.id, key, side: event.clientY < box.top + box.height / 2 ? "before" : "after" });
          }} onDrop={event => {
            const source = drag.current;
            if (!source || !canMove || moveBusy || !issue || issue.type.subtask) return;
            event.preventDefault(); event.stopPropagation();
            const box = event.currentTarget.getBoundingClientRect();
            const side = event.clientY < box.top + box.height / 2 ? "before" : "after";
            const move = issuesMove(source.items, group, { key, side });
            finishDrag();
            if (move) dropMove(move, group);
          }}>
          {expandable ? (
            <button type="button" id={toggleId} className="jr-toggle" tabIndex={-1} aria-expanded={open}
              aria-label={t(open ? "integrations.row.toggleHide" : "integrations.row.toggleShow", { key })} onClick={() => toggleRow(key, !open)}>
              <Chevron open={open} />
            </button>
          ) : <span className="jr-toggle-space" aria-hidden />}
          <JiraRowPreview item={row.kind === "issue" ? row.issue : row.parent} portalRootId={boardId}>
            <button type="button" id={rowId} className="jr-row-main" aria-haspopup={hasActions ? "menu" : undefined} data-nav={nav} data-key={key} data-parent={parentNav} data-toggle={expandable ? toggleId : undefined}
              data-has-meta={issue ? Boolean(issue.flagged || issue.fixVersions.length || issue.epic) || undefined : true}
              data-expanded={expandable ? String(open) : undefined} aria-expanded={expandable ? open : undefined}
              aria-controls={expandable && open ? `${toggleId}-children` : undefined}
              aria-describedby={`${boardId}-instructions`} tabIndex={tabStop(nav)} aria-current={selected === key || undefined}
              onKeyDown={event => {
                if (hasActions && !moveBusy && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) {
                  event.preventDefault(); event.stopPropagation(); openMoveMenu(issue, group, rowId, false, "menu"); return;
                }
                if (movable && !moveBusy && event.altKey && !event.ctrlKey && !event.metaKey && (event.code === "KeyM" || event.key.toLowerCase() === "m") && issue) {
                  event.preventDefault(); event.stopPropagation(); openMoveMenu(issue, group, rowId, true);
                }
              }}
              aria-label={`${label}${picked.has(key) ? t("integrations.row.selected") : ""}`} onFocus={() => setCurrent(nav)} onClick={event => {
                if (issue) { event.preventDefault(); pick(key, event); }
                else if (!event.ctrlKey && !event.metaKey && !event.shiftKey) { setPicked(new Set()); setSelectionMode(false); onOpen(key); }
              }} onContextMenu={event => {
                // macOS delivers Control-click as contextmenu rather than click.
                // Reserve that chord for selection; ordinary right-click opens actions.
                if (issue && event.ctrlKey) { event.preventDefault(); event.currentTarget.focus(); pick(key, event); }
                else if (hasActions && !moveBusy) {
                  event.preventDefault(); event.currentTarget.focus(); openMoveMenu(issue, group, rowId, false, "menu");
                }
              }}>
              {issue ? <IssueLine issue={issue} estimation={estimation} time={time} /> : row.kind === "context" && (
                <>
                  <TypeIcon type={row.parent.type} />
                  <PriorityIcon priority={row.parent.priority} />
                  <span className="jr-key" data-done={row.parent.status.category === "done" || undefined}>{row.parent.key}</span>
                  <span className="jr-summary">{row.parent.summary}</span>
                  <span className="jr-facts">
                    <span className="jr-meta"><span className="jr-context-tag">{mine ? t("integrations.row.notYoursTag") : t("integrations.row.parentMissingTag")}</span></span>
                    <span className="jr-status-cell"><StatusLozenge status={row.parent.status} /></span>
                  </span>
                </>
              )}
            </button>
          </JiraRowPreview>
          {hasActions && <button id={moveId} type="button" className="jr-move-button" {...selfPressProps(moveBusy)}
            aria-label={t("integrations.row.actions", { key })} title={t("integrations.row.actions", { key })} aria-haspopup="menu"
            aria-expanded={moveMenu?.anchorId === moveId} tabIndex={tabStop(nav)}
            onKeyDown={event => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault(); event.stopPropagation(); openMoveMenu(issue, group, moveId, false, "menu");
              }
            }}
            onClick={() => { if (!selfPressAccepted(moveBusyRef.current || submitting.current)) return; moveMenu?.anchorId === moveId ? closeMoveMenu() : openMoveMenu(issue, group, moveId, false, "menu"); }}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <circle cx="3" cy="8" r="1.2" /><circle cx="8" cy="8" r="1.2" /><circle cx="13" cy="8" r="1.2" />
            </svg>
          </button>}
        </div>
        {expandable && open && (
          <ul id={`${toggleId}-children`} className="jr-subrows" role="list" aria-label={t("integrations.row.subtasksOf", { key })} data-fade={(rowsOpenedHere.has(key) && fades(childList.length)) || undefined}>
            {all?.status === "loading" && childList.length === 0 && <li className="jr-subnote" role="status">{t("integrations.row.readingSubtasks")}</li>}
            {all?.status === "error" && (
              <li className="jr-subnote" role="alert">{t("integrations.row.subtasksFailed")} <button type="button" className="jr-link-btn" onClick={() => loadSubtasks(key)}>{t("integrations.failure.retry")}</button></li>
            )}
            {childList.map(sub => {
              const subNav = `${group.id}/${sub.key}/${nav}`;
              return (
                <li key={sub.key} className="jr-item">
                  <div className="jr-row jr-subrow ig-row" data-selected={issueIsHighlighted(sub.key, picked, selected, selectionMode) || undefined} data-picked={picked.has(sub.key) || undefined} data-done={sub.status.category === "done" || undefined}
                    data-current={selected === sub.key || undefined} data-move-blocked={Boolean(picked.has(sub.key) && issueMoveBlocker({ issue: sub, group })) || undefined}
                    data-mine={sub.mine || undefined}>
                    <span className="jr-toggle-space" aria-hidden />
                    <JiraRowPreview item={sub} portalRootId={boardId}>
                      <button type="button" className="jr-row-main" data-nav={subNav} data-key={sub.key} data-parent={nav} tabIndex={tabStop(subNav)}
                        data-has-meta={Boolean(sub.flagged || sub.fixVersions.length || sub.epic) || undefined}
                        aria-current={selected === sub.key || undefined} aria-label={`${rowLabel(t, sub)}${picked.has(sub.key) ? t("integrations.row.selected") : ""}`}
                        aria-describedby={`${boardId}-instructions`}
                        onFocus={() => setCurrent(subNav)} onClick={event => { event.preventDefault(); pick(sub.key, event); }}
                        onContextMenu={event => { if (event.ctrlKey) { event.preventDefault(); event.currentTarget.focus(); pick(sub.key, event); } }}>
                        <IssueLine issue={sub} estimation={estimation} time={time} />
                      </button>
                    </JiraRowPreview>
                  </div>
                </li>
              );
            })}
            {all?.status === "ready" && childList.length === 0 && <li className="jr-subnote">{filter.attention ? t("integrations.row.noneAttention") : filter.hideDone ? t("integrations.row.allDone") : t("integrations.row.noSubtasks")}</li>}
          </ul>
        )}
      </li>
    );
  };

  const anySprint = overview.hasSprints;
  const noActive = anySprint && overview.sprints.active.length === 0;
  const closedState = snap.closed;
  const firstClosed = built.findIndex(b => b.def.kind === "closed");

  const statusCh = useMemo(() => statusWidth(snap), [snap]);

  return (
    <div className="jr-board" id={boardId} ref={listRef} data-multi={(selectionMode && picked.size > 1) || undefined} onKeyDown={onKeyDown} style={{ "--jr-status-ch": statusCh } as CSSProperties}>
      <p className="vis-hidden" id={`${boardId}-instructions`}>{t("integrations.list.instructions")}{canMove ? t("integrations.list.instructionsMove") : canStartSession ? t("integrations.list.instructionsMenu") : ""}</p>
      {selectionMode && selectedItems.length > 0 && <div className="jr-selection" role="group" aria-label={t("integrations.list.selectedGroup")}>
        <span role="status">{t("integrations.list.selectedCount", { n: selectedItems.length })}</span>
        {selectionProblem && canMove && <span className="jr-selection-note" id={`${boardId}-blocked`}>{selectionProblem}</span>}
        {/* V4's bar: the count at the start, the actions at the end, Clear last. */}
        <span className="jr-selection-actions">
          {canMove && <button type="button" className="btn" id={`${boardId}-move-selected`} {...selfPressProps(moveBusy, Boolean(selectionProblem))}
            aria-haspopup="dialog" aria-expanded={moveMenu?.anchorId === `${boardId}-move-selected`}
            onClick={() => { if (!selectionProblem) openMoveMenu(selectedItems[0].issue, selectedItems[0].group, `${boardId}-move-selected`); }}>{t("integrations.list.moveSelected")}</button>}
          {blockedItems.length > 0 && canMove && <button type="button" className="btn" onClick={() => {
            selectionVersion.current++;
            setPicked(new Set(selectedItems.filter(i => !issueMoveBlocker(i)).map(i => i.issue.key)));
            setMoveError("");
          }}>{t("integrations.list.removeBlocked", { n: blockedItems.length })}</button>}
          <button type="button" className="jr-link-btn jr-selection-clear" aria-label={t("integrations.list.clearSelectionAria")} onClick={() => {
            selectionVersion.current++; setPicked(new Set()); setSelectionMode(true); selectionAnchor.current = null;
          }}>{t("integrations.list.clear")}</button>
        </span>
      </div>}
      <p className="jr-move-status" role="status" aria-live="polite">{moveNotice}</p>
      {moveError && !moveMenu && <p className="jr-move-error" role="alert">{moveError}</p>}
      {noActive && <p className="jr-board-note">{t("integrations.list.noActive")}</p>}
      {built.map(({ def, data, rows, stats }, index) => {
        const open = groupOpen(def, expanded);
        const bodyId = `jr-group-${def.id.replace(/[^a-z0-9]/gi, "-")}`;
        const nav = `g:${def.id}`;
        const sprint = def.sprint;
        const dates = sprint && (sprint.startDate || sprint.endDate)
          ? `${shortDate(sprint.startDate) || "?"} – ${shortDate(sprint.completeDate ?? sprint.endDate) || "?"}`
          : "";
        const loaded = data?.status === "ready" || (data?.issues.length ?? 0) > 0;
        const totalKnown = data?.total != null && def.paged && data.total > stats.count && !filter.search && !filter.hideDone && !filter.attention;
        // A closed sprint is read when it is opened, so until then there is
        // no count to give, and nothing is on its way either.
        const onDemand = def.kind === "closed" && (!data || data.status === "idle");
        const countText = !loaded ? (data?.status === "error" ? "" : "…")
          : totalKnown ? `${stats.count} of ${data!.total}` : `${stats.count}`;
        const people = stats.assignees;
        return (
          <Fragment key={def.id}>
          {index === firstClosed && <h3 className="jr-closed-title">{t("integrations.list.closedTitle")}</h3>}
          <section className="jr-group" data-kind={def.kind} aria-labelledby={`${bodyId}-title`}
            data-drop-group={dropAt?.group === def.id && !dropAt.key || undefined}
            onDragOver={event => overGroup(event, def)} onDrop={event => dropGroup(event, def)}>
            <div className="jr-group-head">
              <h3 className="jr-group-title" id={`${bodyId}-title`}>
                <button type="button" id={`${bodyId}-toggle`} className="jr-group-toggle" data-nav={nav} data-toggle={`${bodyId}-toggle`}
                  data-expanded={String(open)} aria-expanded={open} aria-controls={bodyId} tabIndex={tabStop(nav)}
                  onFocus={() => setCurrent(nav)} onClick={() => {
                    if (!open) setOpenedHere(ids => new Set(ids).add(def.id));
                    onToggleGroup(def, !open);
                  }}>
                  <Chevron open={open} />
                  <span className="jr-group-identity">
                    <span className="jr-group-name">{groupTitle(def, t)}</span>
                    {def.kind === "active" && <span className="vis-hidden">{t("integrations.list.active")}</span>}
                    {dates && <span className="jr-group-dates">{dates}</span>}
                    {onDemand ? (
                      <span className="jr-group-count" title={t("integrations.list.countOnOpen")}><span aria-hidden>—</span><span className="vis-hidden">{t("integrations.list.countOnOpenSr")}</span></span>
                    ) : (
                      <span className="jr-group-count">{loaded ? t("integrations.list.count", { count: stats.count === 1 && !totalKnown ? 1 : 2, text: countText }) : <>{countText} <span className="vis-hidden">{t("integrations.list.notReadSr")}</span></>}</span>
                    )}
                  </span>
                </button>
              </h3>
              {loaded && (
                <div className="jr-group-facts">
                  <Tally stats={stats} mine={mine} />
                  <IntegrationAvatarStack label={t("integrations.list.assignedTo")}
                    people={people.map(p => ({ key: p.id, name: p.name, src: p.avatar, you: p.id === stats.youId }))} />
                  <Totals def={def} totals={stats.totals} estimation={estimation} time={time} />
                </div>
              )}
              {/* The lozenge sits at the head's end (V4's Figma); the toggle
                  says "Active" to a screen reader. */}
              {def.kind === "active" && <span className="jr-badge" aria-hidden>{t("integrations.list.active")}</span>}
            </div>
            {sprint?.goal && open && <p className="jr-goal">{sprint.goal}</p>}
            {open && (
              <div id={bodyId} className="jr-group-body" data-empty={data?.status === "ready" && rows.length === 0 && !data.error && !data.next && !data.capped || undefined} data-fade={(openedHere.has(def.id) && fades(rows.length)) || undefined}>
                {data?.error && (
                  <IntegrationFailureNote error={data.error} provider="Jira" host={connectionHost(conn)} stale={data.issues.length > 0}
                    title={data.status === "ready" ? t("integrations.list.moreFailed") : undefined}
                    onRetry={() => {
                      document.getElementById(`${bodyId}-toggle`)?.focus();
                      if (data.status === "ready" && data.next) onMore(def); else onRetryGroup(def);
                    }} onReconnect={onReconnect} />
                )}
                {(!data || data.status === "idle" || (data.status === "loading" && data.issues.length === 0)) && (
                  <IntegrationSkeleton label={t("integrations.list.readingGroup", { title: groupTitle(def, t) })} rows={3} />
                )}
                {loaded && rows.length === 0 && (
                  <p className="jr-empty-group">
                    {(data?.issues.length ?? 0) > 0 ? t("integrations.list.noMatch") : mine ? t("integrations.list.noneMine") : filtered ? t("integrations.list.noMatch") : t("integrations.list.noIssues")}
                  </p>
                )}
                {rows.length > 0 && <ul className="jr-rows">{rows.map(row => renderRow(row, def, 0))}</ul>}
                {data?.capped && <p className="jr-board-note">{t("integrations.list.capped")}</p>}
                {def.paged && data?.next && (
                  <button type="button" className="jr-more" {...selfPressProps(readBusy || Boolean(data.more))} onClick={() => { if (selfPressAccepted(readBusyRef.current || Boolean(data.more))) onMore(def); }}>
                    {data.more ? t("integrations.list.reading") : data.total != null ? t("integrations.list.showMoreCount", { n: data.issues.length, total: data.total }) : t("integrations.list.showMore")}
                  </button>
                )}
              </div>
            )}
          </section>
          </Fragment>
        );
      })}

      {moveMenu && <JiraMovePopover key={moveMenu.anchorId} items={moveMenu.items} groups={groups} snap={snap}
        initialView={moveMenu.initialView} canMove={canMove}
        onOpen={() => pick(moveMenu.issue.key, { ctrlKey: false, metaKey: false, shiftKey: false })}
        onCopyLink={moveMenu.issue.url ? () => copyLink(moveMenu.issue) : undefined}
        onStartSession={props.onStartSession ? () => props.onStartSession!(moveMenu.issue) : undefined}
        anchorId={moveMenu.anchorId} portalId={boardId} boundaryId={props.scrollBoundaryId} busy={moveBusy && !moveUncertain} uncertain={moveUncertain} outcome={moveOutcome} onChecked={onMoveChecked} error={moveError}
        onMove={saveMove} onClose={closeMoveMenu} />}

      {anySprint && (
        <div className="jr-closed-foot">
          <button id={`${boardId}-closed-toggle`} type="button" className="btn" aria-expanded={closedState.shown}
            aria-busy={closedState.loading || undefined} onClick={() => onShowClosed(!closedState.shown)}>
            {closedState.shown ? t("integrations.list.hideClosed") : t("integrations.list.showClosed")}
          </button>
          {closedState.shown && <>
            {closedState.loading && <p className="jr-subnote" role="status">{t("integrations.list.readingClosed")}</p>}
            {closedState.error && <IntegrationFailureNote error={closedState.error} provider="Jira" host={connectionHost(conn)}
              title={t("integrations.list.closedFailed")} stale={closedState.sprints.length > 0}
              onRetry={() => {
                document.getElementById(`${boardId}-closed-toggle`)?.focus();
                if (closedState.sprints.length) onMoreClosed(); else onShowClosed(true);
              }} onReconnect={onReconnect} />}
            {!closedState.error && !closedState.loading && closedState.sprints.length === 0 && <p className="jr-subnote">{t("integrations.list.noClosed")}</p>}
            {!closedState.error && !closedState.isLast && closedState.sprints.length > 0 && (
              <button type="button" className="btn" {...selfPressProps(closedState.loading)} onClick={() => { if (selfPressAccepted(closedLoadingRef.current)) onMoreClosed(); }}>
                {closedState.loading ? t("integrations.list.reading") : t("integrations.list.showOlder", { n: closedState.sprints.length, total: closedState.total })}
              </button>
            )}
          </>}
        </div>
      )}
      {canMove && selectionMode && selectedItems.length > 0 && <p className="jr-selection-hint">{t("integrations.list.instructionsMove").trim()}</p>}
    </div>
  );
}
