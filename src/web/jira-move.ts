// A move names explicit issues and a known sprint/backlog destination.
// DOM drag payloads never become API paths or arbitrary Jira requests.
import { t as translateNow, type TFunction } from "./i18n";
import type { JiraIssue } from "./jira-api";
import type { GroupDef } from "./jira-board";

export type JiraMove = {
  target: { kind: "sprint"; sprintId: number } | { kind: "backlog" };
  beforeIssue?: string;
  afterIssue?: string;
  atEnd?: true;
} & ({ issueKey: string; issueKeys?: never } | { issueKey?: never; issueKeys: string[] });

export interface JiraMoveItem { issue: JiraIssue; group: GroupDef }
export const moveKeys = (move: JiraMove): string[] => move.issueKeys ?? [move.issueKey];

/** Selection uses visible order, never click order or a hidden filtered row. */
export function selectIssue(current: ReadonlySet<string>, visible: readonly string[], key: string, anchor: string | null,
  mode: "replace" | "toggle" | "range" | "add-range"): Set<string> {
  if (!visible.includes(key)) return new Set(current);
  if (mode === "replace") return new Set([key]);
  if (mode === "toggle") {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  }
  const start = anchor ? visible.indexOf(anchor) : -1;
  const end = visible.indexOf(key);
  const range = start < 0 ? [key] : visible.slice(Math.min(start, end), Math.max(start, end) + 1);
  return new Set([...(mode === "add-range" ? current : []), ...range]);
}

/** The selected set owns the highlight; the open detail is a fallback only
 *  when no selection is being made. */
export function issueIsHighlighted(key: string, picked: ReadonlySet<string>, current: string | null, selectionMode: boolean): boolean {
  return picked.has(key) || (!selectionMode && picked.size === 0 && current === key);
}

export function moveDestination(group: GroupDef): JiraMove["target"] | null {
  if (group.kind === "backlog") return { kind: "backlog" };
  if ((group.kind === "active" || group.kind === "future") && group.sprint
    && (group.sprint.state === "active" || group.sprint.state === "future")) {
    return { kind: "sprint", sprintId: group.sprint.id };
  }
  return null;
}

export function movableIssue(issue: JiraIssue, group: GroupDef): boolean {
  return issueMoveBlocker({ issue, group }) === null;
}

export function issueMoveBlocker({ issue, group }: JiraMoveItem, t: TFunction = translateNow): string | null {
  if (issue.type.subtask) return t("integrations.move.blocker.subtask");
  if (issue.type.epic) return t("integrations.move.blocker.epic");
  if (group.kind === "closed") return t("integrations.move.blocker.closed");
  if (!moveDestination(group)) return t("integrations.move.blocker.destination");
  return null;
}

/** Name the actual blockers instead of making the reader inspect the batch. */
export function moveSelectionProblem(items: readonly JiraMoveItem[], t: TFunction = translateNow): string {
  const blocked = items.filter(i => issueMoveBlocker(i, t));
  if (blocked.length) {
    return t("integrations.move.problem", {
      list: blocked.slice(0, 2).map(i => `${i.issue.key} ${issueMoveBlocker(i, t)}`).join(t("integrations.move.listSep")),
      more: blocked.length > 2 ? t("integrations.move.moreBlocked", { n: blocked.length - 2 }) : "",
    });
  }
  return items.length > 50 ? t("integrations.move.max") : "";
}

/** No unanchored same-group drop: that would look like a reorder but do none. */
export function issueMove(issue: JiraIssue, from: GroupDef, to: GroupDef, anchor?: { key: string; side: "before" | "after" }): JiraMove | null {
  return issuesMove([{ issue, group: from }], to, anchor);
}

export function issuesMove(items: readonly JiraMoveItem[], to: GroupDef, anchor?: { key: string; side: "before" | "after" }): JiraMove | null {
  const target = moveDestination(to);
  const keys = items.map(i => i.issue.key);
  if (!items.length || items.length > 50 || new Set(keys).size !== keys.length || !target
    || items.some(i => !movableIssue(i.issue, i.group)) || (anchor && keys.includes(anchor.key))
    || (items.every(i => i.group.id === to.id) && !anchor)) return null;
  return { ...(keys.length === 1 ? { issueKey: keys[0] } : { issueKeys: keys }), target,
    ...(anchor ? anchor.side === "before" ? { beforeIssue: anchor.key } : { afterIssue: anchor.key } : { atEnd: true }) };
}

/** What a group of the board holds, as far as a dropped move redraws it. */
interface PlacedGroup { status: string; issues: JiraIssue[]; total: number | null }

/**
 * The board as it stands once a dropped move is saved: the moved issues, and
 * the sub-tasks that go with them, out of every group and in the destination
 * at the drop point. The list draws this while Jira saves the move, so a drop
 * lands at once; Jira's own order replaces it when the board is read again,
 * which puts the issues back where they were if the move did not go through.
 * Null when there is nothing to draw ahead of Jira: the destination is not
 * read yet, or a moved issue is not on the board.
 */
export function placeMove<D extends PlacedGroup>(groups: Readonly<Record<string, D | undefined>>, move: JiraMove, to: GroupDef): Record<string, D | undefined> | null {
  if (groups[to.id]?.status !== "ready") return null;
  const keys = moveKeys(move);
  const moving = new Set(keys);
  const found = new Map<string, JiraIssue>();
  const subtasks = new Map<string, JiraIssue>();
  const placed: Record<string, D | undefined> = {};
  for (const [id, data] of Object.entries(groups)) {
    if (!data) { placed[id] = data; continue; }
    let left = 0;
    const kept = data.issues.filter(issue => {
      if (moving.has(issue.key)) { if (!found.has(issue.key)) { found.set(issue.key, issue); } left++; return false; }
      if (issue.type.subtask && issue.parent && moving.has(issue.parent.key)) { if (!subtasks.has(issue.key)) subtasks.set(issue.key, issue); return false; }
      return true;
    });
    placed[id] = kept.length === data.issues.length ? data
      : { ...data, issues: kept, total: data.total == null ? null : Math.max(0, data.total - left) };
  }
  if (found.size !== keys.length) return null;
  const dest = placed[to.id]!;
  const issues = dest.issues;
  const anchor = move.beforeIssue ?? move.afterIssue;
  const at = anchor ? issues.findIndex(issue => issue.key === anchor) : -1;
  const index = at < 0 ? issues.length : move.afterIssue ? at + 1 : at;
  const block = [...keys.map(key => found.get(key)!), ...subtasks.values()];
  placed[to.id] = { ...dest, issues: [...issues.slice(0, index), ...block, ...issues.slice(index)],
    total: dest.total == null ? null : dest.total + keys.length };
  return placed;
}
