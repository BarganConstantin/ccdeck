// The Jira panel's "All boards" list: the reader's open issues from every
// project, one list, a group per project (its name, a count, then its issues
// in the order the search returned them). The rows, group heads and the issue
// opening beside it are the board view's; what a board has and a mixed list
// cannot — columns to move between, sprints, sub-task rows — is not drawn, so
// there is no drag, no drop and no Move here.
import { useId, useMemo, useState, type CSSProperties } from "react";
import { useT } from "../i18n";
import { connectionHost, type IntegrationFailure } from "../integrations/client";
import type { IntegrationConnection } from "../integrations/types";
import type { JiraIssue } from "../jira-api";
import { groupByProject } from "../jira-all";
import { issueMatches, subtaskShown, type RowFilter } from "../jira-board";
import { IssueLine, rowLabel } from "./JiraBacklog";
import IntegrationFailureNote from "./IntegrationFailureNote";
import IntegrationSkeleton from "./IntegrationSkeleton";
import { Chevron } from "./JiraParts";
import JiraRowPreview from "./JiraRowPreview";

/** No board here to say how time is counted: the 8-hour day Jira starts with. */
const TIME = { hoursPerDay: 8, daysPerWeek: 5 };

/** How wide the status cell is, in characters: the longest status name, to the lozenge's cap. */
const statusWidth = (issues: readonly JiraIssue[]) => Math.min(16, issues.reduce((n, i) => Math.max(n, i.status.name.length), 4));

export interface JiraAllIssuesProps {
  conn: IntegrationConnection;
  /** Null until the first answer. */
  issues: readonly JiraIssue[] | null;
  /** The read stopped at its limit: there may be more. */
  capped: boolean;
  error: IntegrationFailure | null;
  /** The panel's search, Hide done and Needs attention. */
  filter: RowFilter;
  selected: string | null;
  onOpen: (key: string) => void;
  onRetry: () => void;
  onReconnect: () => void;
}

export default function JiraAllIssues({ conn, issues, capped, error, filter, selected, onOpen, onRetry, onReconnect }: JiraAllIssuesProps) {
  const t = useT();
  const boardId = useId();
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const search = filter.search.trim().toLowerCase();
  const groups = useMemo(() => groupByProject((issues ?? []).filter(i => subtaskShown(i, filter) && issueMatches(i, search))),
    [issues, filter, search]);
  const statusCh = useMemo(() => statusWidth(issues ?? []), [issues]);

  if (!issues) {
    return error
      ? <div className="jr-state"><IntegrationFailureNote error={error} provider="Jira" host={connectionHost(conn)} onRetry={onRetry} onReconnect={onReconnect} /></div>
      : <IntegrationSkeleton label={t("integrations.all.reading")} rows={5} />;
  }
  return (
    <div className="jr-board" id={boardId} style={{ "--jr-status-ch": statusCh } as CSSProperties}>
      {error && <IntegrationFailureNote error={error} provider="Jira" host={connectionHost(conn)} stale onRetry={onRetry} onReconnect={onReconnect} />}
      {groups.length === 0 && <p className="jr-empty-group">{issues.length > 0 ? t("integrations.list.noMatch") : t("integrations.all.none")}</p>}
      {groups.map(group => {
        const bodyId = `${boardId}-${group.key.replace(/[^a-z0-9]/gi, "-")}`;
        const open = !folded[group.key];
        return (
          <section key={group.key} className="jr-group" aria-labelledby={`${bodyId}-title`}>
            <div className="jr-group-head">
              <h3 className="jr-group-title" id={`${bodyId}-title`}>
                <button type="button" className="jr-group-toggle" aria-expanded={open} aria-controls={bodyId}
                  onClick={() => setFolded(state => ({ ...state, [group.key]: open }))}>
                  <Chevron open={open} />
                  <span className="jr-group-identity">
                    <span className="jr-group-name">{group.name}</span>
                    <span className="jr-group-count">{t("integrations.list.count", { count: group.issues.length === 1 ? 1 : 2, text: String(group.issues.length) })}</span>
                  </span>
                </button>
              </h3>
            </div>
            {open && (
              <div id={bodyId} className="jr-group-body">
                <ul className="jr-rows">
                  {group.issues.map(issue => (
                    <li key={issue.key} className="jr-item">
                      <div className="jr-row ig-row" data-selected={selected === issue.key || undefined} data-current={selected === issue.key || undefined}
                        data-done={issue.status.category === "done" || undefined} data-mine={issue.mine || undefined}>
                        <span className="jr-toggle-space" aria-hidden />
                        <JiraRowPreview item={issue} portalRootId={boardId}>
                          <button type="button" className="jr-row-main" data-key={issue.key} aria-current={selected === issue.key || undefined}
                            data-has-meta={Boolean(issue.flagged || issue.fixVersions.length || issue.epic) || undefined}
                            aria-label={rowLabel(t, issue)} onClick={() => onOpen(issue.key)}>
                            <IssueLine issue={issue} estimation="time" time={TIME} />
                          </button>
                        </JiraRowPreview>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        );
      })}
      {capped && <p className="jr-board-note">{t("integrations.all.capped")}</p>}
    </div>
  );
}
