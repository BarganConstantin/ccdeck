// "All boards" in the Jira panel: the picker's first row, the read that backs
// the view (the cross-project search, not a board), the list grouped by
// project with no move in it, Hide done and search on it, and the choice
// remembered like a board is.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { all, flush, mount, one, textOf, type Drawn } from "./fake-react";
import type { JiraApi, JiraIssue } from "../jira-api";
import type { IntegrationConnection } from "../integrations/types";

vi.mock("react", async () => (await import("./fake-react")).react);
vi.mock("../jira-api", () => ({
  readBoards: vi.fn(), readBoard: vi.fn(), readIssues: vi.fn(), readClosedSprints: vi.fn(),
  readSubtasks: vi.fn(), readIssue: vi.fn(), searchIssues: vi.fn(), moveJiraIssue: vi.fn(),
}));
const jiraApi = await import("../jira-api");
const { readBoards, readBoard, searchIssues } = jiraApi;
const { useJiraAllIssues, invalidateJiraConnection } = await import("../use-jira-board");
const { default: JiraAllIssues } = await import("../components/JiraAllIssues");
const { default: JiraBacklog } = await import("../components/JiraBacklog");
const { default: IntegrationSplit } = await import("../components/IntegrationSplit");
const { default: JiraPanel, BoardPicker } = await import("../components/JiraPanel");
const { ALL_BOARDS } = await import("../jira-all");

const MOCK = { key: "MOCK", name: "Mock Project" };
const KAN = { key: "KAN", name: "Kanban Ops" };
const issue = (key: string, project: { key: string; name: string }, extra: Partial<JiraIssue> = {}): JiraIssue => ({
  id: key, key, summary: `Summary of ${key}`, url: `https://jira.example.com/browse/${key}`,
  type: { name: "Task", icon: null, subtask: false, epic: false }, status: { name: "To Do", category: "new" },
  priority: null, assignee: null, mine: true, parent: null, subtaskKeys: [], epic: null,
  fixVersions: [], estimate: null, remaining: null, points: null, flagged: false, updated: "", project, ...extra,
});
const ISSUES = [
  issue("MOCK-3", MOCK), issue("KAN-1", KAN), issue("MOCK-1", MOCK, { status: { name: "Done", category: "done" } }), issue("KAN-9", KAN, { summary: "Fix the checkout" }),
];
const api: JiraApi = async () => { throw new Error("Unexpected transport call"); };
let connection = 0;
const connId = () => `all-test-${++connection}`;
const unmounts: Array<() => void> = [];

beforeEach(() => {
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", { visibilityState: "visible", addEventListener() {}, removeEventListener() {}, getElementById: () => null, querySelector: () => null });
  vi.resetAllMocks();
  vi.mocked(searchIssues).mockResolvedValue({ issues: ISSUES });
  vi.mocked(readBoards).mockResolvedValue({ boards: [{ id: 1, name: "MOCK board", type: "scrum", projectKey: "MOCK", projectName: "Mock Project", avatar: null }], startAt: 0, total: 1, isLast: true });
});
afterEach(() => { for (const unmount of unmounts.splice(0)) unmount(); vi.unstubAllGlobals(); });

/** The picker reads boards after a zero-length timer: let it fire, then the answer land. */
const tick = async () => { await new Promise(r => setTimeout(r, 5)); await flush(); };
/** What the split draws in its list pane (a prop, not a child). */
const listPane = (tree: unknown) => (one(tree, el => el.type === IntegrationSplit)!.props as { list: unknown }).list;
const rowKeys = (tree: unknown) => all(tree, el => el.type === "button" && String(el.props.className).includes("jr-row-main")).map(el => String(el.props["data-key"]));
const headings = (tree: unknown) => all(tree, el => el.type === "span" && el.props.className === "jr-group-name").map(textOf);

describe("the picker", () => {
  const picker = async (query?: string) => {
    const view = mount(BoardPicker, { api, current: null, layerId: "layer", onPick: vi.fn(), onPickAll: vi.fn(), onClose: vi.fn() });
    unmounts.push(view.unmount);
    await tick();
    if (query !== undefined) {
      const search = one(view.tree, el => typeof el.props.onChange === "function" && "placeholder" in el.props)!;
      (search.props.onChange as (v: string) => void)(query);
      await flush();
    }
    return view;
  };
  const items = (tree: unknown) => all(tree, el => el.type === "button" && "data-board" in el.props);

  it("lists All boards first, above the boards Jira returns, with its own sub-line", async () => {
    const view = await picker();
    const rows = items(view.tree);
    expect(rows.map(r => r.props["data-board"])).toEqual([ALL_BOARDS, 1]);
    expect(textOf(rows[0])).toBe("All boardsMy open issues from every project");
    expect(rows[0].props.className).toBe("jr-board-item");
  });

  it("marks it as the current one when it is", async () => {
    const view = mount(BoardPicker, { api, current: ALL_BOARDS, layerId: "layer", onPick: vi.fn(), onPickAll: vi.fn(), onClose: vi.fn() });
    unmounts.push(view.unmount);
    await tick();
    expect(items(view.tree)[0].props["aria-current"]).toBe(true);
  });

  it("hands the choice up without reading a board", async () => {
    const onPickAll = vi.fn();
    const view = mount(BoardPicker, { api, current: null, layerId: "layer", onPick: vi.fn(), onPickAll, onClose: vi.fn() });
    unmounts.push(view.unmount);
    await tick();
    (items(view.tree)[0].props.onClick as () => void)();
    expect(onPickAll).toHaveBeenCalledOnce();
  });

  it("drops out when the typed board name does not match its label", async () => {
    const view = await picker("sprint");
    expect(items(view.tree).map(r => r.props["data-board"])).not.toContain(ALL_BOARDS);
    const matching = await picker("boards");
    expect(items(matching.tree).map(r => r.props["data-board"])).toContain(ALL_BOARDS);
  });
});

describe("the read behind the view", () => {
  const open = async (hideDone = false, id = connId(), enabled = true) => {
    let state!: ReturnType<typeof useJiraAllIssues>;
    const view = mount(({ hide, on }: { hide: boolean; on: boolean }) => { state = useJiraAllIssues(api, id, on, hide); }, { hide: hideDone, on: enabled });
    unmounts.push(view.unmount);
    await flush();
    return { view, get state() { return state; }, id };
  };

  it("reads the cross-project search once on open, never a board", async () => {
    const run = await open();
    expect(searchIssues).toHaveBeenCalledTimes(1);
    expect(vi.mocked(searchIssues).mock.calls[0][1]).toBe("");
    expect(vi.mocked(searchIssues).mock.calls[0][3]).toMatchObject({ done: true });
    expect(readBoard).not.toHaveBeenCalled();
    expect(run.state.issues?.map(i => i.key)).toEqual(["MOCK-3", "KAN-1", "MOCK-1", "KAN-9"]);
    expect(run.state.loadedAt).toBeGreaterThan(0);
  });

  it("reads nothing while another board is on show", async () => {
    await open(false, connId(), false);
    expect(searchIssues).not.toHaveBeenCalled();
  });

  it("asks for open issues only while Hide done is on", async () => {
    await open(true);
    expect(vi.mocked(searchIssues).mock.calls[0][3]).toMatchObject({ done: false });
  });

  it("draws what it kept on a quick reopen, and reads again on Refresh and after a change in Jira", async () => {
    const first = await open();
    first.view.unmount();
    const reopened = await open(false, first.id);
    expect(searchIssues).toHaveBeenCalledTimes(1);
    reopened.view.unmount();
    const again = await open(false, first.id);
    await again.state.refresh();
    expect(searchIssues).toHaveBeenCalledTimes(2);
    await invalidateJiraConnection(first.id, true);
    await flush();
    expect(searchIssues).toHaveBeenCalledTimes(3);
  });

  it("keeps the rows and says what failed when a read fails", async () => {
    const run = await open();
    vi.mocked(searchIssues).mockRejectedValueOnce(new Error("down"));
    await run.state.refresh();
    await flush();
    expect(run.state.error).not.toBeNull();
    expect(run.state.issues).toHaveLength(4);
  });
});

describe("the list", () => {
  const draw = (extra: Partial<Parameters<typeof JiraAllIssues>[0]> = {}) => {
    const props = {
      conn: { id: "c", baseUrl: "https://jira.example.com" } as IntegrationConnection, issues: ISSUES, capped: false, loading: false, error: null,
      filter: { search: "", hideDone: false, attention: false }, selected: null, onOpen: vi.fn(), onRetry: vi.fn(), onReconnect: vi.fn(), ...extra,
    };
    const view = mount(JiraAllIssues, props as never);
    unmounts.push(view.unmount);
    return { view, props };
  };

  it("has one group per project, headed by its name, each in the search's order", () => {
    const { view } = draw();
    expect(headings(view.tree)).toEqual(["Mock Project", "Kanban Ops"]);
    const sections = all(view.tree, el => el.type === "section");
    expect(sections.map(s => rowKeys(s))).toEqual([["MOCK-3", "MOCK-1"], ["KAN-1", "KAN-9"]]);
  });

  it("offers no move: no draggable row, no drop target, no actions button", () => {
    const { view } = draw();
    expect(all(view.tree, el => el.props.draggable === true)).toEqual([]);
    expect(all(view.tree, el => "onDrop" in el.props || "onDragOver" in el.props || "onDragStart" in el.props)).toEqual([]);
    expect(all(view.tree, el => String(el.props.className).includes("jr-move-button"))).toEqual([]);
  });

  it("hides done issues, and a project left with none", () => {
    const { view } = draw({ filter: { search: "", hideDone: true, attention: false } });
    expect(rowKeys(view.tree)).toEqual(["MOCK-3", "KAN-1", "KAN-9"]);
    const done = draw({ issues: [ISSUES[2]], filter: { search: "", hideDone: true, attention: false } });
    expect(headings(done.view.tree)).toEqual([]);
  });

  it("filters by the search words on key and summary", () => {
    const { view } = draw({ filter: { search: "checkout", hideDone: false, attention: false } });
    expect(rowKeys(view.tree)).toEqual(["KAN-9"]);
    expect(headings(view.tree)).toEqual(["Kanban Ops"]);
    const byKey = draw({ filter: { search: "mock-1", hideDone: false, attention: false } });
    expect(rowKeys(byKey.view.tree)).toEqual(["MOCK-1"]);
  });

  it("opens an issue's details from its row", () => {
    const { view, props } = draw();
    const row = one(view.tree, el => el.type === "button" && el.props["data-key"] === "KAN-1")!;
    (row.props.onClick as (e: unknown) => void)({ preventDefault() {}, ctrlKey: false, metaKey: false, shiftKey: false });
    expect(props.onOpen).toHaveBeenCalledWith("KAN-1");
  });

  it("says so when nothing is left", () => {
    const { view } = draw({ issues: [] });
    expect(textOf(view.tree)).toContain("No open issues assigned to you.");
  });
});

describe("the panel", () => {
  const conn = { id: "panel-conn", baseUrl: "https://jira.example.com", meta: {}, allowedOrigins: [] } as unknown as IntegrationConnection;
  const prefsOf = (saved: Record<string, unknown>) => {
    const written: Record<string, unknown> = { ...saved };
    return {
      written,
      prefs: {
        read: (key: string, check: (v: unknown) => boolean) => (check(written[key]) ? written[key] : undefined),
        write: (key: string, value: unknown) => { written[key] = value; },
      },
    };
  };
  const panel = async (saved: Record<string, unknown>) => {
    const p = prefsOf(saved);
    const view = mount(JiraPanel, { connection: { ...conn, id: connId() }, connections: [], api, assetUrl: (u: string) => u, prefs: p.prefs, narrow: false, onReconnect: vi.fn() } as never);
    unmounts.push(view.unmount);
    await flush();
    return { view, ...p };
  };
  const isType = (type: unknown) => (el: Drawn) => el.type === type;

  it("opens on All boards when that is what was left: the search is read, no board is, and no Backlog is drawn", async () => {
    const { view } = await panel({ board: ALL_BOARDS, boardName: "All boards" });
    expect(searchIssues).toHaveBeenCalled();
    expect(readBoard).not.toHaveBeenCalled();
    expect(one(listPane(view.tree), isType(JiraAllIssues))).not.toBeNull();
    expect(one(listPane(view.tree), isType(JiraBacklog))).toBeNull();
    expect(textOf(one(view.tree, el => el.type === "button" && el.props.id === "jira-board-button")!)).toContain("All boards");
  });

  it("remembers the choice like a board: picking it writes the reserved id", async () => {
    vi.mocked(readBoard).mockResolvedValue(undefined as never);
    const { view, written } = await panel({ board: "1", boardName: "MOCK board" });
    (one(view.tree, el => el.type === "button" && el.props.id === "jira-board-button")!.props.onClick as () => void)();
    await flush();
    const picker = one(view.tree, isType(BoardPicker))!;
    (picker.props.onPickAll as () => void)();
    await flush();
    expect(written.board).toBe(ALL_BOARDS);
    expect(one(listPane(view.tree), isType(JiraAllIssues))).not.toBeNull();
  });

  it("implies Only my issues here: its chip is not drawn, the other filters are", async () => {
    const { view } = await panel({ board: ALL_BOARDS, mine: false });
    const chips = all(view.tree, el => el.type === "button" && String(el.props.className).includes("jr-chip")).map(textOf);
    expect(chips).not.toContain("Only my issues");
    expect(chips).toContain("Hide done");
  });
});
