// "All boards" in the Jira panel's board picker: the reader's open issues from
// every project in one list, grouped by project. It is chosen and remembered
// like a board, under a reserved id that is never a Jira board's number.
import type { JiraIssue } from "./jira-api";

export const ALL_BOARDS = "all";

export const isAllBoards = (board: string | null | undefined): boolean => board === ALL_BOARDS;

/** Whether the picker lists All boards for what is typed in its search: always
 *  with nothing typed, else when the typed name is in its (translated) label. */
export function allBoardsListed(query: string, label: string): boolean {
  const typed = query.trim().toLowerCase();
  return !typed || label.toLowerCase().includes(typed);
}

export interface ProjectGroup { key: string; name: string; issues: JiraIssue[] }

const projectOf = (issue: JiraIssue) => {
  const prefix = issue.key.replace(/-\d+$/, "");
  return { key: issue.project?.key || prefix, name: issue.project?.name || issue.project?.key || prefix };
};

/** One group per project, in the order the search first met each, every group
 *  keeping the order the search gave its issues. */
export function groupByProject(issues: readonly JiraIssue[]): ProjectGroup[] {
  const groups = new Map<string, ProjectGroup>();
  for (const issue of issues) {
    const project = projectOf(issue);
    const group = groups.get(project.key) ?? { ...project, issues: [] };
    group.issues.push(issue);
    groups.set(project.key, group);
  }
  return [...groups.values()];
}
