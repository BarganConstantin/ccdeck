// A Jira drop lands at once: the issue is drawn where it was dropped while
// Jira saves the move, a quiet re-read in the meantime does not snap it back,
// and the board read after the answer takes over — the issue stays where it
// was dropped when Jira saved it, and goes back where it was when Jira did not.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { all, flush, mount } from "./fake-react";
vi.mock("react", async () => (await import("./fake-react")).react);
const { default: JiraBacklog } = await import("../components/JiraBacklog");
import { placeMove, type JiraMove } from "../jira-move";
import { groupsFor, type GroupDef } from "../jira-board";
import type { JiraBoardOverview, JiraIssue, JiraSprint } from "../jira-api";
import type { BoardSnapshot, GroupData } from "../use-jira-board";
import type { JiraBacklogProps } from "../components/JiraBacklog";
import type { IntegrationConnection } from "../integrations/types";

const STORY = { name: "Story", icon: null, subtask: false, epic: false };
const SUB = { name: "Sub-task", icon: null, subtask: true, epic: false };
const issue = (key: string, extra: Partial<JiraIssue> = {}): JiraIssue => ({
  id: key, key, summary: `Summary of ${key}`, url: `https://jira.example.test/browse/${key}`, type: STORY,
  status: { name: "To Do", category: "new" }, priority: null, assignee: null, mine: false, parent: null, subtaskKeys: [], epic: null,
  fixVersions: [], estimate: null, remaining: null, points: null, flagged: false, updated: "", ...extra,
});
const subOf = (key: string, parent: JiraIssue) => issue(key, {
  type: SUB, parent: { key: parent.key, summary: parent.summary, type: parent.type, status: parent.status, priority: parent.priority },
});
const ready = (issues: JiraIssue[], total: number | null = issues.length): GroupData =>
  ({ status: "ready", issues, next: "", total, capped: false, error: null, more: false });
const keysOf = (data: GroupData | undefined) => data?.issues.map(i => i.key);

const sprint = { id: "sprint:13", kind: "active", title: "Sprint 13", defaultOpen: true, paged: false,
  sprint: { id: 13, name: "Sprint 13", state: "active", goal: "", startDate: null, endDate: null, completeDate: null } } as GroupDef;
const backlog = { id: "backlog", kind: "backlog", title: "Backlog", defaultOpen: true, paged: true } as GroupDef;

describe("placeMove: the board as it stands once a drop is saved", () => {
  const A1 = issue("MOCK-1"), A2 = issue("MOCK-2"), B1 = issue("MOCK-3"), B2 = issue("MOCK-4", { subtaskKeys: ["MOCK-5"] });
  const B2s = subOf("MOCK-5", B2);
  const board = () => ({ [sprint.id]: ready([A1, A2]), [backlog.id]: ready([B1, B2, B2s], 10) });
  const to = (move: Omit<JiraMove, "target" | "issueKey" | "issueKeys"> & { keys: string[] }): JiraMove =>
    ({ ...(move.keys.length === 1 ? { issueKey: move.keys[0] } : { issueKeys: move.keys }), target: { kind: "sprint", sprintId: 13 },
      ...(move.beforeIssue ? { beforeIssue: move.beforeIssue } : move.afterIssue ? { afterIssue: move.afterIssue } : { atEnd: true as const }) }) as JiraMove;

  it("puts the issue before, after or at the end of the destination, and its sub-tasks with it", () => {
    const groups = board();
    expect(keysOf(placeMove(groups, to({ keys: ["MOCK-4"], beforeIssue: "MOCK-2" }), sprint)![sprint.id])).toEqual(["MOCK-1", "MOCK-4", "MOCK-5", "MOCK-2"]);
    expect(keysOf(placeMove(groups, to({ keys: ["MOCK-4"], afterIssue: "MOCK-1" }), sprint)![sprint.id])).toEqual(["MOCK-1", "MOCK-4", "MOCK-5", "MOCK-2"]);
    const atEnd = placeMove(groups, to({ keys: ["MOCK-4"] }), sprint)!;
    expect(keysOf(atEnd[sprint.id])).toEqual(["MOCK-1", "MOCK-2", "MOCK-4", "MOCK-5"]);
    expect(keysOf(atEnd[backlog.id])).toEqual(["MOCK-3"]);
    // What Jira counted moves with the issue; the board read beforehand is left as it was.
    expect(atEnd[backlog.id]!.total).toBe(9);
    expect(atEnd[sprint.id]!.total).toBe(3);
    expect(keysOf(groups[backlog.id])).toEqual(["MOCK-3", "MOCK-4", "MOCK-5"]);
  });

  it("keeps several issues in the order they were chosen and leaves untouched groups as they were", () => {
    const groups = board();
    const placed = placeMove(groups, to({ keys: ["MOCK-4", "MOCK-3"], beforeIssue: "MOCK-1" }), sprint)!;
    expect(keysOf(placed[sprint.id])).toEqual(["MOCK-4", "MOCK-3", "MOCK-5", "MOCK-1", "MOCK-2"]);
    const within = placeMove(groups, to({ keys: ["MOCK-2"], beforeIssue: "MOCK-1" }), sprint)!;
    expect(keysOf(within[sprint.id])).toEqual(["MOCK-2", "MOCK-1"]);
    expect(within[backlog.id]).toBe(groups[backlog.id]);
  });

  it("draws nothing ahead of Jira when the destination is not read or an issue is not on the board", () => {
    expect(placeMove({ ...board(), [sprint.id]: { ...ready([]), status: "loading" } }, to({ keys: ["MOCK-4"] }), sprint)).toBeNull();
    expect(placeMove({ [backlog.id]: ready([B1]) }, to({ keys: ["MOCK-3"] }), sprint)).toBeNull();
    expect(placeMove(board(), to({ keys: ["MOCK-9"] }), sprint)).toBeNull();
  });
});

// ── the list itself ─────────────────────────────────────────────────────────

const SPRINT: JiraSprint = { id: 13, name: "Sprint 13", state: "active", startDate: null, endDate: null, completeDate: null, goal: "" };
const OVERVIEW: JiraBoardOverview = {
  board: { id: 1, name: "Board", type: "scrum", projectKey: "MOCK", projectName: "Mock" },
  estimation: { kind: "count", fieldId: null, label: "Issue count" },
  quickFilters: [], sprints: { active: [SPRINT], future: [] }, hasSprints: true, hasBacklog: true,
  timeTracking: { hoursPerDay: 8, daysPerWeek: 5 }, moves: { enabled: true },
} as JiraBoardOverview;
const CONN = { id: "c1", kind: "jira", name: "Jira", baseUrl: "https://jira.example.test", account: {}, meta: {}, allowedOrigins: [], createdAt: "", updatedAt: "", tokenSaved: true } as unknown as IntegrationConnection;
const GROUPS = groupsFor(OVERVIEW);
const SPRINT_ID = GROUPS.find(g => g.kind === "active")!.id;
const BACKLOG_ID = GROUPS.find(g => g.kind === "backlog")!.id;

const snapOf = (sprintIssues: JiraIssue[], backlogIssues: JiraIssue[]): BoardSnapshot => ({
  overview: OVERVIEW,
  groups: { [SPRINT_ID]: ready(sprintIssues), [BACKLOG_ID]: ready(backlogIssues) },
  subtasks: {}, closed: { shown: false, sprints: [], total: 0, isLast: false, loading: false, error: null }, loadedAt: 1,
});

/** The top-level rows as drawn, group by group: "group/key" in document order. */
const drawn = (tree: unknown) => all(tree, e => e.props.className === "jr-row-main" && e.props["data-parent"] === undefined && typeof e.props["data-nav"] === "string")
  .map(e => (e.props["data-nav"] as string).replace(SPRINT_ID, "sprint").replace(BACKLOG_ID, "backlog"));
const rowOf = (tree: unknown, key: string) => all(tree, e => typeof e.props.onDragStart === "function"
  && all(e.props.children, b => b.props["data-key"] === key && b.props["data-parent"] === undefined).length > 0)[0];

function setup() {
  const A1 = issue("MOCK-1"), A2 = issue("MOCK-2"), B1 = issue("MOCK-3"), B2 = issue("MOCK-4");
  let settle!: { resolve: (v: { notice?: string }) => void; reject: (e: unknown) => void };
  const onMove = vi.fn((_move: JiraMove) => new Promise<{ notice?: string }>((resolve, reject) => { settle = { resolve, reject }; }));
  const onToggleGroup = vi.fn();
  const props: JiraBacklogProps = {
    conn: CONN, overview: OVERVIEW, groups: GROUPS, snap: snapOf([A1, A2], [B1, B2]),
    expanded: { [SPRINT_ID]: true, [BACKLOG_ID]: true }, onToggleGroup, filter: { search: "", hideDone: false },
    mine: false, filtered: false, selected: null, onOpen: () => {}, rowsOpen: {}, onToggleRow: () => {}, onRetryGroup: () => {}, onMore: () => {},
    onShowClosed: () => {}, onMoreClosed: () => {}, loadSubtasks: () => {}, onReconnect: () => {}, onMove,
  };
  const view = mount(JiraBacklog, props);
  const drop = () => {
    (rowOf(view.tree, "MOCK-4").props.onDragStart as (e: unknown) => void)({ preventDefault() {}, dataTransfer: { effectAllowed: "", setData() {} } });
    // Dropped on the top half of MOCK-2's row: before it.
    (rowOf(view.tree, "MOCK-2").props.onDrop as (e: unknown) => void)({
      preventDefault() {}, stopPropagation() {}, clientY: 0, currentTarget: { getBoundingClientRect: () => ({ top: 10, height: 20 }) },
    });
  };
  return { view, props, onMove, onToggleGroup, drop, settle: () => settle, A1, A2, B1, B2 };
}

describe("a dropped Jira issue lands at once", () => {
  beforeEach(() => {
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("document", { activeElement: null, body: {}, getElementById: () => null });
    vi.stubGlobal("requestAnimationFrame", () => 0);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is drawn where it was dropped while Jira saves it, and stays there through a quiet re-read", async () => {
    const s = setup();
    expect(drawn(s.view.tree)).toEqual(["sprint/MOCK-1", "sprint/MOCK-2", "backlog/MOCK-3", "backlog/MOCK-4"]);
    s.drop();
    await flush();
    expect(s.onMove).toHaveBeenCalledWith({ issueKey: "MOCK-4", target: { kind: "sprint", sprintId: 13 }, beforeIssue: "MOCK-2" });
    expect(drawn(s.view.tree)).toEqual(["sprint/MOCK-1", "sprint/MOCK-4", "sprint/MOCK-2", "backlog/MOCK-3"]);
    // The live refresh reads the board again before Jira has answered: Jira's order is still the old one.
    s.view.rerender({ ...s.props, snap: snapOf([s.A1, s.A2], [s.B1, s.B2]) });
    expect(drawn(s.view.tree)).toEqual(["sprint/MOCK-1", "sprint/MOCK-4", "sprint/MOCK-2", "backlog/MOCK-3"]);
    s.view.unmount();
  });

  it("stays where it was dropped while the board is read again after the move, group by group", async () => {
    const s = setup();
    s.drop();
    await flush();
    // The read after a move marks the sprint as loading (its old issues kept)
    // and the backlog, read first here, no longer has the moved issue.
    const reading = snapOf([s.A1, s.A2], [s.B1]);
    reading.groups[SPRINT_ID] = { ...reading.groups[SPRINT_ID], status: "loading" };
    s.view.rerender({ ...s.props, snap: reading });
    expect(drawn(s.view.tree)).toEqual(["sprint/MOCK-1", "sprint/MOCK-4", "sprint/MOCK-2", "backlog/MOCK-3"]);
    s.view.rerender({ ...s.props, snap: snapOf([s.A1, s.B2, s.A2], [s.B1]) });
    s.settle().resolve({});
    await flush();
    expect(drawn(s.view.tree)).toEqual(["sprint/MOCK-1", "sprint/MOCK-4", "sprint/MOCK-2", "backlog/MOCK-3"]);
    s.view.unmount();
  });

  it("stays where it was dropped once Jira saves it and the board is read again", async () => {
    const s = setup();
    s.drop();
    await flush();
    s.view.rerender({ ...s.props, snap: snapOf([s.A1, s.B2, s.A2], [s.B1]) });
    s.settle().resolve({});
    await flush();
    expect(drawn(s.view.tree)).toEqual(["sprint/MOCK-1", "sprint/MOCK-4", "sprint/MOCK-2", "backlog/MOCK-3"]);
    expect(all(s.view.tree, e => e.props.role === "alert")).toHaveLength(0);
    s.view.unmount();
  });

  it("goes back where it was, with the reason, when Jira does not save the move", async () => {
    const s = setup();
    s.drop();
    await flush();
    expect(drawn(s.view.tree)).toEqual(["sprint/MOCK-1", "sprint/MOCK-4", "sprint/MOCK-2", "backlog/MOCK-3"]);
    s.settle().reject(new Error("Jira refused the move."));
    await flush();
    expect(drawn(s.view.tree)).toEqual(["sprint/MOCK-1", "sprint/MOCK-2", "backlog/MOCK-3", "backlog/MOCK-4"]);
    expect(all(s.view.tree, e => e.props.className === "jr-move-error")).toHaveLength(1);
    s.view.unmount();
  });
});
