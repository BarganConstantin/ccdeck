// What the GitHub and GitLab panel's four lists know besides the drawing
// (#2179): Branches, Merge requests / Pull requests, Pipelines / Actions and
// Issues, and the project picker above them.
//
// The tabs copy GitLab's own list screens, and most of what makes a row read
// like GitLab's is wording — `!12` inside a project and `group/project!12`
// across all of them, "updated 3h ago" turning into "merged 3h ago" once a
// change is merged, a sentence that says WHICH list is empty — so that lives
// here, where a plain-node test can hold it, and the components stay drawing.
//
// EVERY LIST ENDS IN ONE OF FIVE PHASES (listPhase): still loading, failed with
// nothing to show, empty, emptied by the search box, or rows. A tab draws the
// phase; it never works the phase out from the read's fields itself.
import { useEffect } from "react";
import type {
  ChangeFilter, ChangeState, ForgeBranch, ForgeChange, ForgeKind,
} from "./forge-types";
import { forgeNouns } from "./forge-types";
import { t as tGlobal, type TFunction } from "./i18n";
import { formatNumber } from "./i18n/format";
import type { Mark } from "./forge-panel";
import type { Freshness } from "./components/forge/ForgeContext";

// ── projects ─────────────────────────────────────────────────────────────

/** "projects" on GitLab, "repositories" on GitHub. */
export function repoNounPlural(kind: ForgeKind, t: TFunction = tGlobal): string {
  return forgeNouns(kind, t).repos;
}

/** The picker's "every project" choice. */
export function allReposLabel(kind: ForgeKind, t: TFunction = tGlobal): string {
  return t("forge.allRepos", { repos: repoNounPlural(kind, t) });
}

/** The picker's "every organization" choice: "All organizations" on GitHub, "All groups" on GitLab. */
export function allOrgsLabel(kind: ForgeKind, t: TFunction = tGlobal): string {
  return forgeNouns(kind, t).allOrgs;
}

/** One organization's counts as the forge gave them, "12 private · 40": the
 *  private ones and the total, either alone when the other is unknown. */
export function orgCountsWords(priv: number | null | undefined, total: number | null | undefined, t: TFunction = tGlobal): string | null {
  const p = countWords(priv);
  const n = countWords(total);
  if (p != null && n != null) return t("forge.org.counts", { private: p, total: n });
  if (p != null) return t("forge.org.countsPrivate", { private: p });
  return n;
}

export type OrgListStep = { kind: "move"; index: number } | { kind: "pick"; index: number } | { kind: "close" } | null;

/** What a key does in the organization list of `count` choices with `index`
 *  active: the arrows wrap, Home and End jump, Enter or Space picks, Escape
 *  and Tab close the list (Escape closes only it). */
export function orgListKey(key: string, index: number, count: number): OrgListStep {
  if (key === "Escape" || key === "Tab") return { kind: "close" };
  if (count <= 0) return null;
  const at = Math.min(Math.max(index, 0), count - 1);
  if (key === "ArrowDown") return { kind: "move", index: (at + 1) % count };
  if (key === "ArrowUp") return { kind: "move", index: (at - 1 + count) % count };
  if (key === "Home") return { kind: "move", index: 0 };
  if (key === "End") return { kind: "move", index: count - 1 };
  if (key === "Enter" || key === " ") return { kind: "pick", index: at };
  return null;
}

/** A path in its two parts: `group/sub/` and `project`. The trigger names
 *  the project alone, its whole path in its tooltip. */
export function splitRepoPath(path: string): { group: string; name: string } {
  const i = path.lastIndexOf("/");
  return i < 0 ? { group: "", name: path } : { group: path.slice(0, i + 1), name: path.slice(i + 1) };
}

/** How long a project counts as recent in the picker, and how many it shows. */
export const RECENT_REPO_MS = 7 * 24 * 60 * 60 * 1000;
export const RECENT_REPO_MAX = 3;

/** The picker's two groups, unfiltered: Recent — the projects with activity
 *  in the last week, in the forge's order (most recent first), three at most —
 *  then every other project the token can see. A project is in one group. */
export function repoGroups<T extends { path: string; lastActivityAt: number | null }>(items: T[], now: number): { recent: T[]; rest: T[] } {
  const recent: T[] = [];
  const rest: T[] = [];
  for (const r of items) {
    const isRecent = recent.length < RECENT_REPO_MAX && r.lastActivityAt != null && now - r.lastActivityAt <= RECENT_REPO_MS;
    (isRecent ? recent : rest).push(r);
  }
  return { recent, rest };
}

// ── rows ─────────────────────────────────────────────────────────────────

/** How a change or an issue is named in a list: `!12` (or `#12`) inside one
 *  project, the full key across all of them, so a row from another project
 *  says which. */
export function itemLabel(sigil: string, item: { key: string; number: number }, acrossRepos: boolean): string {
  return acrossRepos ? item.key : `${sigil}${item.number}`;
}

const DRAFT_PREFIX = /^\s*(?:\[(?:draft|wip)\]|\((?:draft|wip)\)|(?:draft|wip)\s*:)\s*/i;

/** A draft's title without the "Draft:" GitLab writes into it — the row draws
 *  a Draft badge instead, so both forges mark a draft the same way. */
export function draftTitle(title: string, draft: boolean): string {
  if (!draft) return title;
  const bare = title.replace(DRAFT_PREFIX, "");
  return bare || title;
}

/** The verb of changeMoment() ("merged", "closed", "updated") as a phrase
 *  with a {ago} where the time goes, in the language on show. */
export function momentPhrase(verb: string, t: TFunction = tGlobal): string {
  switch (verb) {
    case "merged": return t("forge.when.merged");
    case "closed": return t("forge.when.closed");
    default: return t("forge.when.updated");
  }
}

/** The moment a change row ends on: when it was merged or closed, if it was,
 *  otherwise when anything last happened to it. */
export function changeMoment(c: Pick<ForgeChange, "state" | "updatedAt" | "mergedAt" | "closedAt">): { verb: string; at: number | null } {
  if (c.state === "merged" && c.mergedAt != null) return { verb: "merged", at: c.mergedAt };
  if (c.state === "closed" && c.closedAt != null) return { verb: "closed", at: c.closedAt };
  return { verb: "updated", at: c.updatedAt };
}

/** Why a closed issue was closed, when the forge says it was not done:
 *  GitHub's "not planned" and "duplicate". A plain close needs no badge —
 *  the Closed tab already says it. */
export function issueClosedMark(i: { state: "open" | "closed"; stateReason: string | null }): Mark | null {
  if (i.state !== "closed") return null;
  if (i.stateReason === "not_planned") return { mark: "closed", word: "Not planned", tone: "idle" };
  if (i.stateReason === "duplicate") return { mark: "closed", word: "Duplicate", tone: "idle" };
  return null;
}

/** The default branch first, as GitLab's Branches page has it; the rest in
 *  the order the forge gave. */
export function defaultFirst<T extends { isDefault: boolean }>(branches: T[]): T[] {
  const i = branches.findIndex(b => b.isDefault);
  return i <= 0 ? branches : [branches[i], ...branches.slice(0, i), ...branches.slice(i + 1)];
}

/** A count on a state chip, or nothing when the forge did not say. */
export function countWords(n: number | null | undefined): string | null {
  return n == null || !Number.isFinite(n) || n < 0 ? null : formatNumber(n, 0);
}

/** A label's colour, kept only when it is a plain hex colour: it is the
 *  forge's data, and nothing but a colour may reach a style. */
export function labelColor(color: string | null | undefined): string | null {
  return typeof color === "string" && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color) ? color : null;
}

/** Behind | ahead as a sentence, for the hover and for a screen reader. */
export function divergeWords(behind: number | null, ahead: number | null, defaultBranch: string | null, t: TFunction = tGlobal): string | null {
  if (behind == null || ahead == null) return null;
  const target = defaultBranch ? `“${defaultBranch}”` : t("forge.defaultBranch");
  const n = (count: number) => (count >= 1000 ? "999+" : formatNumber(count, 0));
  return t("forge.diverge", { count: behind, behind: n(behind), ahead: n(ahead), target });
}

/**
 * Where "Create merge request ↗" goes for a branch with no open change: the
 * forge's own form with the branch filled in. ForgeBranch carries the
 * branch's page and not that form, so it is made from the branch page's
 * address — only when that address ends the way the clients write it — and
 * falls back to the branch page otherwise.
 */
export function newChangeUrl(kind: ForgeKind, branch: Pick<ForgeBranch, "name" | "webUrl">): string {
  const encoded = branch.name.split("/").map(encodeURIComponent).join("/");
  const marker = kind === "gitlab" ? "/-/tree/" : "/tree/";
  for (const tail of new Set([encoded, branch.name])) {
    const suffix = `${marker}${tail}`;
    if (!branch.webUrl.endsWith(suffix)) continue;
    const base = branch.webUrl.slice(0, -suffix.length);
    if (!/^https?:\/\/[^/]+\/\S+$/.test(base)) break;
    return kind === "gitlab"
      ? `${base}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(branch.name)}`
      : `${base}/compare/${encoded}?expand=1`;
  }
  return branch.webUrl;
}

/** A pipeline row's title. GitHub's run title arrives as "workflow · run
 *  title" (github-api.mjs); the run's own title leads and the workflow goes
 *  to the line under it. GitLab's is the commit's title as it is. */
export function pipelineTitle(kind: ForgeKind, title: string | null): { workflow: string | null; title: string | null } {
  if (!title) return { workflow: null, title: null };
  if (kind !== "github") return { workflow: null, title };
  const i = title.indexOf(" · ");
  return i > 0 && i < title.length - 3
    ? { workflow: title.slice(0, i), title: title.slice(i + 3) }
    : { workflow: null, title };
}

const SOURCES: Record<string, string> = {
  push: "forge.src.push",
  merge_request_event: "forge.src.mr",
  pull_request: "forge.src.pr",
  pull_request_target: "forge.src.pr",
  merge_group: "forge.src.list.mergeQueue",
  schedule: "forge.src.schedule",
  workflow_dispatch: "forge.src.list.manual",
  web: "forge.src.list.manual",
  api: "forge.src.api",
  trigger: "forge.src.trigger",
  pipeline: "forge.src.list.multiProject",
  parent_pipeline: "forge.src.list.child",
  release: "forge.src.list.release",
  external: "forge.src.list.external",
  chat: "forge.src.list.chat",
  ondemand_dast_scan: "forge.src.list.dast",
  security_orchestration_policy: "forge.src.list.policy",
};

/** What started a pipeline or a workflow run, in words. */
export function pipelineSourceWords(source: string | null | undefined, t: TFunction = tGlobal): string | null {
  if (!source) return null;
  const key = SOURCES[source];
  return key ? t(key) : source.replace(/_/g, " ");
}

// ── what a list says ─────────────────────────────────────────────────────

export type ListPhase = "loading" | "failed" | "empty" | "no-match" | "rows";

/** Which of its five states a list is in: `loaded` rows came from the forge,
 *  `shown` of them survive the search box. */
export function listPhase(read: { data: unknown; error: unknown }, loaded: number, shown: number): ListPhase {
  if (read.data == null) return read.error ? "failed" : "loading";
  if (loaded === 0) return "empty";
  if (shown === 0) return "no-match";
  return "rows";
}

/** The sentence for a search that hid every loaded row. */
export function noMatchWords(nounPlural: string, query: string, t: TFunction = tGlobal): string {
  return t("forge.noMatch", { noun: nounPlural, query: query.trim() });
}

/** The Load more button's words: how many are on screen of how many. */
export function moreLabel(shown: number, total: number | null, t: TFunction = tGlobal): string {
  return total != null && total > shown ? t("forge.moreOf", { shown: formatNumber(shown, 0), total: formatNumber(total, 0) }) : t("forge.more");
}

/** What an empty Merge requests / Pull requests list is, in a sentence. */
export function emptyChangesWords(kind: ForgeKind, o: { state: ChangeState; filter: ChangeFilter; acrossRepos: boolean }, t: TFunction = tGlobal): string {
  const nouns = forgeNouns(kind, t);
  const noun = nouns.changesLc;
  const where = o.acrossRepos ? "" : t("forge.where", { repo: nouns.repoLc });
  const vars = { noun, where };
  if (o.filter === "mine") {
    return o.state === "open" ? t("forge.empty.mine.open", vars) : o.state === "merged" ? t("forge.empty.mine.merged", vars) : t("forge.empty.mine.closed", vars);
  }
  if (o.filter === "review") {
    return o.state === "open" ? t("forge.empty.review.open", vars) : o.state === "merged" ? t("forge.empty.review.merged", vars) : t("forge.empty.review.closed", vars);
  }
  return o.state === "open" ? t("forge.empty.all.open", vars) : o.state === "merged" ? t("forge.empty.all.merged", vars) : t("forge.empty.all.closed", vars);
}

/** What an empty Pipelines / Actions list is. */
export function emptyPipelinesWords(kind: ForgeKind, acrossRepos: boolean, t: TFunction = tGlobal): string {
  const nouns = forgeNouns(kind, t);
  return acrossRepos
    ? t("forge.empty.pipelines.across", { noun: nouns.runs, repos: nouns.repos })
    : t("forge.empty.pipelines.here", { noun: nouns.runs, repo: nouns.repoLc });
}

/** What an empty Issues list is: GitLab's is the issues assigned to the
 *  user, GitHub's a repository's issues. */
export function emptyIssuesWords(kind: ForgeKind, state: "open" | "closed", acrossRepos: boolean, t: TFunction = tGlobal): string {
  const repo = forgeNouns(kind, t).repoLc;
  if (kind === "github") return t(state === "open" ? "forge.empty.issues.gh.open" : "forge.empty.issues.gh.closed", { repo });
  const where = acrossRepos ? "" : t("forge.where", { repo });
  return t(state === "open" ? "forge.empty.issues.gl.open" : "forge.empty.issues.gl.closed", { where });
}

// ── the toolbar's "updated" line ─────────────────────────────────────────

/** Tells the toolbar how fresh the tab's main list is, whenever that changes. */
export function useReportFreshness(report: (f: Freshness) => void, read: Freshness): void {
  const { loadedAt, loading, stale } = read;
  const error = read.error ?? null;
  useEffect(() => { report({ loadedAt, loading, stale, error }); }, [report, loadedAt, loading, stale, error]);
}
