// "All boards" in the Jira panel's board picker: the reserved id, the
// project grouping of the one cross-project list, the picker's rule for when
// the entry is listed, and the client's read of the cross-project search.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JiraIssue } from "../jira-api";
import { searchIssues } from "../jira-api";
import { ALL_BOARDS, allBoardsListed, groupByProject, isAllBoards } from "../jira-all";

const issue = (key: string, project?: { key: string; name: string }): JiraIssue => ({
  id: key, key, summary: `Summary of ${key}`, url: `https://jira.example.com/browse/${key}`,
  type: { name: "Task", icon: null, subtask: false, epic: false }, status: { name: "To Do", category: "new" },
  priority: null, assignee: null, mine: true, parent: null, subtaskKeys: [], epic: null,
  fixVersions: [], estimate: null, remaining: null, points: null, flagged: false, updated: "", ...(project ? { project } : {}),
});

describe("the reserved board id", () => {
  it("is never a numeric Jira board id", () => {
    expect(ALL_BOARDS).toBe("all");
    expect(/^\d{1,12}$/.test(ALL_BOARDS)).toBe(false);
    expect(isAllBoards("all")).toBe(true);
    expect(isAllBoards("12")).toBe(false);
    expect(isAllBoards(null)).toBe(false);
  });
});

describe("when the picker lists All boards", () => {
  it("lists it with nothing typed, and when the typed name matches its label", () => {
    expect(allBoardsListed("", "All boards")).toBe(true);
    expect(allBoardsListed("   ", "All boards")).toBe(true);
    expect(allBoardsListed("all", "All boards")).toBe(true);
    expect(allBoardsListed("BOARDS", "All boards")).toBe(true);
  });
  it("hides it for a name that does not match", () => {
    expect(allBoardsListed("sprint", "All boards")).toBe(false);
  });
});

describe("the one list, grouped by project", () => {
  it("makes a group per project in the order the search first met it, each keeping the search's order", () => {
    const mock = { key: "MOCK", name: "Mock Project" };
    const kan = { key: "KAN", name: "Kanban Ops" };
    const groups = groupByProject([issue("MOCK-3", mock), issue("KAN-1", kan), issue("MOCK-1", mock), issue("KAN-9", kan), issue("MOCK-2", mock)]);
    expect(groups.map(g => [g.key, g.name, g.issues.map(i => i.key)])).toEqual([
      ["MOCK", "Mock Project", ["MOCK-3", "MOCK-1", "MOCK-2"]],
      ["KAN", "Kanban Ops", ["KAN-1", "KAN-9"]],
    ]);
  });
  it("falls back to the key's prefix for an issue that carries no project", () => {
    const groups = groupByProject([issue("PAY-4"), issue("PAY-5")]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ key: "PAY", name: "PAY" });
  });
});

describe("the client's cross-project read", () => {
  beforeEach(() => vi.stubGlobal("window", globalThis));
  afterEach(() => vi.unstubAllGlobals());
  it("asks the existing search with no words, and for more than the picker's few", async () => {
    const paths: string[] = [];
    const api = async (path: string) => { paths.push(path); return Response.json({ issues: [] }); };
    await searchIssues(api, "");
    await searchIssues(api, "", undefined, { limit: 200, done: true });
    await searchIssues(api, "", undefined, { limit: 200, done: false });
    expect(paths).toEqual(["search", "search?limit=200&done=1", "search?limit=200"]);
  });
});
