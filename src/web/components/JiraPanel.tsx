// The Jira panel (#2178): a replica of Jira's Backlog page, the screen a Jira
// user reads most, under the host's header (IntegrationModal) — a board
// picker, the filters Jira's own page has, the board's groups and their
// issues, and one issue in full beside them.
//
// ALL BOARDS, the picker's first entry, is one list of the reader's open issues
// from every project, grouped by project (JiraAllIssues, read through the
// cross-project search). It is remembered like a board, under the id "all".
// "Only my issues" is implied there and its chip is not drawn, and nothing
// moves: a mixed list has no shared columns.
//
// WHAT IT REMEMBERS, per connection (the host's `prefs`): the board on show,
// "Only my issues" (on the first time, then as left), "Hide done", the board's
// quick filters that were on, and which groups were open. For the page's life
// (integrations/view-memory.ts) it also keeps the search, and each board keeps
// the issue open beside it with its breadcrumb, the rows whose sub-tasks are
// shown, and both scrolls: reopening the panel, or going back to a board,
// puts that issue back when it is still on the board as drawn, and opens the
// first issue of the first open group beside the list when there is none.
//
// WHEN IT READS: when it opens on a board read more than five minutes ago, and
// when Refresh is pressed. Never on a timer (use-jira-board.ts).
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useT } from "../i18n";
import { connectionHost, IntegrationFailure } from "../integrations/client";
import type { IntegrationPanelProps } from "../integrations/types";
import { moveJiraIssue, readBoards, type JiraBoardSummary } from "../jira-api";
import type { JiraMove } from "../jira-move";
import { boardRows, drawnIssues, issueMatches, shownQuickFilters, subtaskShown, type GroupDef } from "../jira-board";
import { useListView } from "../integrations/use-list-view";
import { keepList, keepSearch, listKey as listKeyOf, recallList, recallSearch, type Drawn } from "../integrations/view-memory";
import { failureOf, invalidateJiraConnection, useJiraAllIssues, useJiraBoard } from "../use-jira-board";
import { ALL_BOARDS, allBoardsListed, isAllBoards } from "../jira-all";
import { definiteJiraWriteFailure, useJiraWriteState } from "../jira-write-state";
import { moveKeys } from "../jira-move";
import { ExternalLinkGlyph } from "./action-glyphs";
import AnchoredPopover from "./AnchoredPopover";
import { WaitingLoader } from "./Loader";
import IntegrationFreshness from "./IntegrationFreshness";
import { useDialogClosing } from "./Dialog";
import { useLiveRefresh } from "../integrations/live-refresh";
import IntegrationSearch from "./IntegrationSearch";
import IntegrationSkeleton from "./IntegrationSkeleton";
import IntegrationSplit from "./IntegrationSplit";
import JiraAllIssues from "./JiraAllIssues";
import JiraBacklog from "./JiraBacklog";
import JiraIssueDetail from "./JiraIssueDetail";
import IntegrationFailureNote from "./IntegrationFailureNote";
import { Chevron } from "./JiraParts";
import { taskOf } from "../session-task";

const isString = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 40;
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isFlags = (v: unknown): v is Record<string, boolean> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v) && Object.values(v as object).every(x => typeof x === "boolean");
const isQuick = (v: unknown): v is { board: string; ids: string[] } =>
  Boolean(v) && typeof v === "object" && typeof (v as { board?: unknown }).board === "string"
  && Array.isArray((v as { ids?: unknown }).ids) && (v as { ids: unknown[] }).ids.every(x => typeof x === "string");

// ── the board picker ────────────────────────────────────────────────────────

interface BoardPage { boards: JiraBoardSummary[]; isLast: boolean; total: number | null; loading: boolean; error: IntegrationFailure | null }

export function BoardPicker({ api, current, layerId, onPick, onPickAll, onClose }: {
  api: IntegrationPanelProps["api"];
  current: string | null;
  /** The span the picker is drawn in and hangs off: the popover's width,
   *  with the board button at its start (see the toolbar). */
  layerId: string;
  onPick: (board: JiraBoardSummary) => void;
  /** The All boards entry, listed first. */
  onPickAll: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<BoardPage>({ boards: [], isLast: false, total: null, loading: true, error: null });
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const reqRef = useRef(0);

  const load = useCallback((name: string, startAt: number) => {
    const mine = ++reqRef.current;
    setPage(p => ({ ...p, loading: true, error: null, ...(startAt === 0 ? { boards: [] } : {}) }));
    readBoards(api, startAt, name)
      .then(answer => {
        if (mine !== reqRef.current) return;
        setPage(p => ({
          boards: startAt === 0 ? answer.boards : [...p.boards, ...answer.boards.filter(b => !p.boards.some(x => x.id === b.id))],
          isLast: answer.isLast, total: answer.total, loading: false, error: null,
        }));
      })
      .catch(err => { if (mine === reqRef.current) setPage(p => ({ ...p, loading: false, error: failureOf(err) })); });
  }, [api]);

  // Searching is Jira's: by board name, a quarter of a second after typing stops.
  useEffect(() => {
    const timer = window.setTimeout(() => load(query.trim(), 0), query ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [query, load]);

  const allLabel = t("integrations.panel.allBoards");
  const items = () => Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-board]") ?? []);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const list = items();
    if (!list.length) return;
    e.preventDefault();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "ArrowDown" ? (at < 0 ? 0 : Math.min(list.length - 1, at + 1)) : at <= 0 ? -1 : at - 1;
    if (next < 0) searchRef.current?.focus(); else list[next].focus();
  };

  return (
    <AnchoredPopover anchorId={layerId} align="start" portalRootId={layerId} id="jira-board-picker" className="jr-board-pop" role="dialog"
      labelledBy="jira-board-picker-title" focusRef={searchRef} onClose={onClose}>
      <div className="jr-board-pop-inner" onKeyDown={onKeyDown}>
        <p className="jr-board-pop-title" id="jira-board-picker-title">{t("integrations.panel.boards")}</p>
        <IntegrationSearch value={query} onChange={setQuery} label={t("integrations.panel.findBoard")} placeholder={t("integrations.panel.findBoard")} inputRef={searchRef} />
        <ul className="jr-board-list" role="list" ref={listRef} aria-label={t("integrations.panel.boards")} aria-busy={page.loading || undefined}>
          {allBoardsListed(query, allLabel) && (
            <li>
              <button type="button" data-board={ALL_BOARDS} className="jr-board-item" aria-current={isAllBoards(current) || undefined} onClick={onPickAll}>
                <span className="jr-board-item-name">{allLabel}</span>
                <span className="jr-board-item-meta">{t("integrations.panel.allBoardsMeta")}</span>
              </button>
            </li>
          )}
          {page.boards.map(b => (
            <li key={b.id}>
              <button type="button" data-board={b.id} className="jr-board-item" aria-current={String(b.id) === current || undefined}
                onClick={() => onPick(b)}>
                <span className="jr-board-item-name">{b.name}</span>
                <span className="jr-board-item-meta">{[b.type, b.projectName || b.projectKey].filter(Boolean).join(" · ")}</span>
              </button>
            </li>
          ))}
        </ul>
        {page.loading && <p className="jr-board-pop-note loader-line" role="status"><WaitingLoader busy />{t("integrations.panel.readingBoards")}</p>}
        {!page.loading && page.error && <p className="jr-board-pop-note" role="alert">{page.error.message}</p>}
        {!page.loading && !page.error && page.boards.length === 0 && <p className="jr-board-pop-note">{query ? t("integrations.panel.noBoardNamed") : t("integrations.panel.noBoardsSeen")}</p>}
        {!page.loading && !page.isLast && page.boards.length > 0 && (
          <button type="button" className="btn jr-board-more" onClick={() => load(query.trim(), page.boards.length)}>
            {page.total != null ? t("integrations.panel.showMoreBoardsCount", { n: page.boards.length, total: page.total }) : t("integrations.panel.showMoreBoards")}
          </button>
        )}
      </div>
    </AnchoredPopover>
  );
}

// ── the filters, folded ─────────────────────────────────────────────────────

/** One "Filters" button, with how many are on, whose popover holds the same
 *  chips: what the toolbar shows when the dialog is under 900 wide. */
function FilterFold({ count, children }: { count: number; children: ReactNode }) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const trigger = `${id}-filters`;
  return (
    <span className="jr-filter-fold" id={`${id}-layer`}>
      <button type="button" id={trigger} className="btn jr-chip jr-filter-fold-btn" data-on={count > 0 || undefined} aria-haspopup="dialog" aria-expanded={open}
        aria-controls={open ? `${id}-pop` : undefined} onClick={() => setOpen(o => !o)}>
        {count > 0 ? t("integrations.panel.filtersCount", { n: count }) : t("integrations.panel.filters")}
        <Chevron open={open} />
      </button>
      {open && (
        <AnchoredPopover anchorId={trigger} portalRootId={`${id}-layer`} id={`${id}-pop`} className="jr-filter-pop" role="dialog" labelledBy={trigger}
          align="start" onClose={() => setOpen(false)}>
          <div className="jr-filter-pop-chips">{children}</div>
        </AnchoredPopover>
      )}
    </span>
  );
}

// ── the panel ───────────────────────────────────────────────────────────────

/** The panel's selection is the trail: the issues opened on the way to the
 *  one on show, which is the last. Two are the same when they show it. */
const sameIssue = (a: string[], b: string[]) => a[a.length - 1] === b[b.length - 1];

export default function JiraPanel({ connection: conn, api, assetUrl, prefs, narrow, onReconnect, onStartSession }: IntegrationPanelProps) {
  const t = useT();
  const scrollerId = useId();
  const scope = `jira:${conn.id}`;
  const [board, setBoardState] = useState<string | null>(() => prefs.read("board", isString) ?? null);
  const [boardName, setBoardName] = useState<string>(() => prefs.read("boardName", (v): v is string => typeof v === "string") ?? "");
  const [mine, setMine] = useState(() => prefs.read("mine", isBool) ?? true);
  const [hideDone, setHideDone] = useState(() => prefs.read("hideDone", isBool) ?? false);
  const [attention, setAttention] = useState(() => prefs.read("attention", isBool) ?? false);
  const [quick, setQuick] = useState<string[]>(() => {
    const saved = prefs.read("quick", isQuick);
    return saved && saved.board === board ? saved.ids : [];
  });
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => prefs.read("expanded", isFlags) ?? {});
  const [search, setSearchState] = useState(() => recallSearch(scope));
  const setSearch = (text: string) => { setSearchState(text); keepSearch(scope, text); };
  const searchRef = useRef<HTMLInputElement>(null);
  const [picker, setPicker] = useState(false);
  const [boardsError, setBoardsError] = useState<IntegrationFailure | null>(null);
  const [noBoards, setNoBoards] = useState(false);

  useEffect(() => { prefs.write("mine", mine); }, [prefs, mine]);
  useEffect(() => { prefs.write("hideDone", hideDone); }, [prefs, hideDone]);
  useEffect(() => { prefs.write("attention", attention); }, [prefs, attention]);
  useEffect(() => { if (board) prefs.write("quick", { board, ids: quick }); }, [prefs, board, quick]);
  useEffect(() => { prefs.write("expanded", expanded); }, [prefs, expanded]);

  const chooseBoard = useCallback((b: Pick<JiraBoardSummary, "id" | "name">) => {
    const id = String(b.id);
    setBoardState(id);
    setBoardName(b.name);
    prefs.write("board", id);
    prefs.write("boardName", b.name);
    setQuick([]);
  }, [prefs]);
  const chooseAll = useCallback(() => {
    setBoardState(ALL_BOARDS);
    setBoardName("");
    prefs.write("board", ALL_BOARDS);
    prefs.write("boardName", "");
    setQuick([]);
  }, [prefs]);

  // No board remembered: the first one this account can see.
  const firstBoard = useCallback(() => {
    setBoardsError(null);
    setNoBoards(false);
    readBoards(api, 0, "")
      .then(answer => { if (answer.boards[0]) chooseBoard(answer.boards[0]); else setNoBoards(true); })
      .catch(err => setBoardsError(failureOf(err)));
  }, [api, chooseBoard]);
  useEffect(() => { if (!board) firstBoard(); }, [board, firstBoard]);

  const all = isAllBoards(board);
  const filters = useMemo(() => ({ mine, quick }), [mine, quick]);
  const jira = useJiraBoard(api, conn.id, all ? null : board, filters);
  const everything = useJiraAllIssues(api, conn.id, all, hideDone);
  const { snap, groups } = jira;
  const loading = all ? everything.loading : jira.loading;
  const error = all ? everything.error : jira.error;
  // Open and visible: the board is read again every minute, quietly, paced by
  // how the last read went (integrations/live-refresh.ts).
  const closing = useDialogClosing();
  const groupFailure = all ? null : Object.values(snap.groups).find(g => g.error)?.error ?? null;
  const lastFailure = error ?? groupFailure;
  useLiveRefresh({
    trigger: all ? everything.revalidate : jira.revalidate, loading: loading || (all ? everything.background : jira.background),
    loadedAt: (all ? everything.loadedAt : snap.loadedAt) || null,
    failure: lastFailure ? { retryAfter: lastFailure.retryAfter } : null,
    resetKey: `${conn.id}|${board ?? ""}|${mine ? 1 : 0}|${quick.join(",")}`, paused: closing || !board,
  });
  const moveWrite = useJiraWriteState(conn.id, "", "move", api);
  const moving = moveWrite.state.busy;
  const readingGroups = Object.values(snap.groups).some(g => g.more || g.status === "loading");
  const moveIssue = async (move: JiraMove) => {
    const context = `${moveKeys(move).join(", ")} · ${boardName || t("integrations.board.numbered", { id: board ?? "" })}`;
    if (!board || loading || readingGroups || !moveWrite.begin(context)) throw new Error(t("integrations.panel.waitUpdate"));
    let unconfirmed = false;
    let outcomeText = "";
    let operationId: string | undefined;
    try {
      const result = await moveJiraIssue(api, board, move);
      operationId = result.operationId;
      if (result.operationId && !await moveWrite.acknowledge(result.operationId)) unconfirmed = true;
      return result;
    }
    catch (err) {
      unconfirmed = !definiteJiraWriteFailure(err) || err.refreshRequired === true;
      if (err instanceof IntegrationFailure && err.operation) moveWrite.update({ operation: err.operation });
      if (err instanceof IntegrationFailure && err.outcomes?.length) outcomeText = err.outcomes.map(o => t("integrations.panel.outcome", { key: o.issueKey, membership: t(`integrations.panel.outcome.${o.membership}`), rank: t(`integrations.panel.outcome.${o.rank}`) })).join("; ");
      else if (err instanceof IntegrationFailure && err.moveOutcome) outcomeText = t("integrations.panel.outcome", { key: moveKeys(move)[0], membership: t(`integrations.panel.outcome.${err.moveOutcome.membership}`), rank: t(`integrations.panel.outcome.${err.moveOutcome.rank}`) });
      throw err;
    }
    finally {
      // Even a lost response can mean Jira saved the move. Re-read rather
      // than inventing local order or replaying a potentially completed write.
      const checkpoint = moveWrite.checkpoint();
      try { await invalidateJiraConnection(conn.id, true); }
      finally { moveWrite.finishMove(unconfirmed, unconfirmed ? `${context}${outcomeText ? ` — ${outcomeText}` : ""}` : "", operationId, checkpoint); }
    }
  };
  const overview = snap.overview && String(snap.overview.board.id) === board ? snap.overview : null;
  useEffect(() => {
    if (overview && overview.board.name && overview.board.name !== boardName) {
      setBoardName(overview.board.name);
      prefs.write("boardName", overview.board.name);
    }
  }, [overview, boardName, prefs]);

  // Closed sprints, once shown, are read as they are opened.
  const { ensureGroup } = jira;
  useEffect(() => {
    for (const g of groups) if (g.kind === "closed" && expanded[g.id]) ensureGroup(g);
  }, [groups, expanded, ensureGroup]);

  const toggleGroup = (group: GroupDef, open: boolean) => setExpanded(state => ({ ...state, [group.id]: open }));
  // In All boards the issues are the reader's own whatever the chip says.
  const mineOn = mine && !all;
  const filtered = mineOn || hideDone || attention || quick.length > 0 || search.trim() !== "";
  // Hide done is a standing view the reader keeps (it is remembered), not a
  // filter to clear: V4 draws it on with no Clear filters beside it.
  const clearable = mineOn || attention || quick.length > 0 || search.trim() !== "";
  const clearFilters = () => { if (!all) setMine(false); setAttention(false); setQuick([]); setSearch(""); searchRef.current?.focus(); };
  const rowFilter = useMemo(() => ({ search, hideDone, attention }), [search, hideDone, attention]);

  // The board's own quick filters, less its "Only My Issues" (the panel's
  // chip does that). A saved choice the board no longer draws, that one
  // included, is dropped rather than left filtering out of sight.
  const quickFilters = useMemo(() => shownQuickFilters(overview?.quickFilters ?? []), [overview]);
  useEffect(() => {
    if (!overview) return;
    const drawn = new Set(quickFilters.map(q => q.id));
    setQuick(ids => (ids.every(id => drawn.has(id)) ? ids : ids.filter(id => drawn.has(id))));
  }, [overview, quickFilters]);

  // ── what is open, per board ──
  // The rows whose sub-tasks are shown, kept with the board, and read back
  // while rendering when the board changes, so the issues they draw are
  // there when the board says what it has drawn.
  const listKey = listKeyOf(scope, board);
  const [rows, setRows] = useState(() => ({ key: listKey, open: recallList<string[]>(listKey)?.rows ?? {} }));
  let rowsOpen = rows.open;
  if (rows.key !== listKey) {
    rowsOpen = recallList<string[]>(listKey)?.rows ?? {};
    setRows({ key: listKey, open: rowsOpen });
  }
  const toggleRow = (key: string, open: boolean) => {
    const next = { ...rowsOpen, [key]: open };
    setRows({ key: listKey, open: next });
    keepList<string[]>(listKey, { rows: next });
  };

  const built = useMemo(() => (overview ? boardRows(groups, snap.groups, key => snap.subtasks[key]?.issues, rowFilter) : []),
    [overview, groups, snap.groups, snap.subtasks, rowFilter]);
  const shownHere = useMemo(() => {
    if (!all || !everything.issues) return null;
    const search = rowFilter.search.trim().toLowerCase();
    return everything.issues.filter(i => subtaskShown(i, rowFilter) && issueMatches(i, search)).map(i => i.key);
  }, [all, everything.issues, rowFilter]);
  const drawn = useMemo<Drawn<string[]> | null>(() => {
    if (all) {
      // Every row is drawn at once; the list is complete when it is read, or failed.
      if (!shownHere) return everything.error ? { complete: true, has: () => false, first: null } : null;
      return { complete: true, has: trail => shownHere.includes(trail[0]), first: shownHere.length ? [shownHere[0]] : null };
    }
    if (!overview) return null;
    const { complete, keys, first } = drawnIssues(built, expanded, rowsOpen, snap.subtasks, rowFilter, filtered);
    // The issue opened from the list is the trail's first.
    return { complete, has: trail => keys.has(trail[0]), first: first == null ? null : [first] };
  }, [all, shownHere, everything.error, overview, built, expanded, rowsOpen, snap.subtasks, rowFilter, filtered]);
  const rootRef = useRef<HTMLDivElement>(null);
  const view = useListView<string[]>({ listKey, drawn, same: sameIssue, sideBySide: !narrow, root: rootRef, listScroller: ".jr-list-scroll" });
  const { choose } = view;
  const trail = useMemo(() => view.selection ?? [], [view.selection]);

  // ── the detail, and the way back from it ──
  const open = trail.length > 0;
  const openIssue = (key: string) => {
    choose([key]);
    // On a narrow screen the row goes with the list: focus goes to the issue's
    // name, or to Back until the name is read (JiraIssueDetail moves it on).
    if (narrow) {
      requestAnimationFrame(() => (document.getElementById("jira-detail-title")
        ?? document.querySelector<HTMLElement>(".ig-detail [data-ig-back]"))?.focus());
    }
  };
  // Back and Escape both come here (the split puts an open issue on the
  // deck's dismiss stack, at every width): focus goes back to the issue's row.
  const back = useCallback(() => {
    const key = trail[0];
    choose(null);
    requestAnimationFrame(() => {
      const row = key ? document.querySelector<HTMLElement>(`.jr-row-main[data-key="${CSS.escape(key)}"]`) : null;
      row?.focus();
    });
  }, [trail, choose]);

  // The filter chips, drawn in the toolbar's row, or in the Filters button's
  // popover when the dialog is under 900 wide.
  const chips = (
    <>
      {!all && <button type="button" className="btn jr-chip" aria-pressed={mine} onClick={() => setMine(m => !m)}>{t("integrations.panel.onlyMine")}</button>}
      <button type="button" className="btn jr-chip" aria-pressed={hideDone} onClick={() => setHideDone(h => !h)}>{t("integrations.panel.hideDone")}</button>
      <button type="button" className="btn jr-chip" aria-pressed={attention} title={t("integrations.panel.attentionTip")}
        onClick={() => setAttention(a => !a)}>{t("integrations.panel.attention")}</button>
      {quickFilters.map(q => (
        <button key={q.id} type="button" className="btn jr-chip" aria-pressed={quick.includes(q.id)} title={q.description || undefined}
          onClick={() => setQuick(list => (list.includes(q.id) ? list.filter(x => x !== q.id) : [...list, q.id]))}>
          {q.name}
        </button>
      ))}
    </>
  );
  const chipsOn = Number(mineOn) + Number(hideDone) + Number(attention) + quick.filter(id => quickFilters.some(q => q.id === id)).length;

  const host = connectionHost(conn);
  const boardLabel = all ? t("integrations.panel.allBoards") : overview?.board.name || boardName || (board ? t("integrations.board.numbered", { id: board }) : t("integrations.panel.chooseBoard"));
  const blocking = !all && !overview ? (error ?? boardsError) : null;

  const list = (() => {
    if (noBoards) {
      return (
        <div className="jr-state">
          <h3>{t("integrations.panel.noBoardsTitle")}</h3>
          <p>{t("integrations.panel.noBoardsBody", { host })}</p>
          <p><a className="ig-open" href={`${conn.baseUrl}/secure/ManageRapidViews.jspa`} target="_blank" rel="noreferrer noopener">{t("integrations.panel.openBoards")}<ExternalLinkGlyph /></a></p>
        </div>
      );
    }
    if (blocking) {
      return (
        <div className="jr-state">
          <IntegrationFailureNote error={blocking} provider="Jira" host={host} onRetry={board ? jira.refresh : firstBoard} onReconnect={onReconnect} />
          {blocking.kind === "not-found" && board && (
            <p><button type="button" className="btn" onClick={() => setPicker(true)}>{t("integrations.panel.chooseAnother")}</button></p>
          )}
        </div>
      );
    }
    if (all) {
      return (
        <JiraAllIssues conn={conn} issues={everything.issues} capped={everything.capped} error={everything.error} filter={rowFilter}
          selected={trail[trail.length - 1] ?? null} onOpen={openIssue} onRetry={everything.refresh} onReconnect={onReconnect} />
      );
    }
    if (!overview) {
      return <IntegrationSkeleton label={t("integrations.panel.readingBoard")} rows={5} />;
    }
    return (
      <>
        {error && <IntegrationFailureNote error={error} provider="Jira" host={host} stale onRetry={jira.refresh} onReconnect={onReconnect} />}
        {moveWrite.state.uncertain && <div className="jr-board-note" role="alert">
          {moveWrite.state.draft && <>{t("integrations.panel.needsVerification", { draft: moveWrite.state.draft })} {" "}</>}
          {moveWrite.state.error && <span>{moveWrite.state.error} {" "}</span>}
          <button type="button" className="btn" aria-disabled={moveWrite.state.operation?.state === "pending" || undefined} onClick={event => { if (document.activeElement === event.currentTarget) rootRef.current?.querySelector<HTMLElement>(".jr-row-main, .jr-group-toggle")?.focus(); void moveWrite.acknowledge(); }}>{t("integrations.panel.checkedIssues")}</button>
        </div>}
        <JiraBacklog
          key={board}
          conn={conn}
          overview={overview}
          groups={groups}
          snap={snap}
          expanded={expanded}
          onToggleGroup={toggleGroup}
          filter={rowFilter}
          mine={mine}
          filtered={filtered}
          selected={trail[trail.length - 1] ?? null}
          onOpen={openIssue}
          rowsOpen={rowsOpen}
          onToggleRow={toggleRow}
          onRetryGroup={g => jira.ensureGroup(g, true)}
          onMore={jira.loadMore}
          onShowClosed={jira.showClosed}
          onMoreClosed={jira.moreClosed}
          loadSubtasks={jira.loadSubtasks}
          onReconnect={onReconnect}
          onMove={moveIssue}
          onStartSession={onStartSession ? issue => onStartSession(taskOf(conn.id, issue)) : undefined}
          moveBusy={moving || moveWrite.state.uncertain || !!moveWrite.state.loading || loading || readingGroups}
          readBusy={moving || loading || readingGroups}
          moveUncertain={moveWrite.state.uncertain}
          moveOutcome={moveWrite.state.draft}
          onMoveChecked={() => { void moveWrite.acknowledge(); }}
          scrollBoundaryId={scrollerId}
        />
      </>
    );
  })();

  const detail = open && (overview || all) ? (
    <JiraIssueDetail
      conn={conn}
      api={api}
      assetUrl={assetUrl}
      trail={trail}
      estimation={overview?.estimation.kind ?? "time"}
      time={overview?.timeTracking ?? { hoursPerDay: 8, daysPerWeek: 5 }}
      onOpen={(key, how) => choose(how === "push" ? [...trail.filter(k => k !== key), key] : [key])}
      onTrail={index => choose(trail.slice(0, index + 1))}
      onReconnect={onReconnect}
      narrow={narrow}
      auto={view.auto}
      onClose={back}
      onStatusChanged={() => { void invalidateJiraConnection(conn.id, true); }}
    />
  ) : null;

  return (
    <div ref={rootRef} className="jr-panel" data-deployment={conn.meta?.deployment === "cloud" ? "cloud" : "server"}>
      {/* On a narrow screen an open issue is a screen of its own, and the
          board, search and filters are the list's: they wait behind Back. */}
      <div className="jr-toolbar" hidden={narrow && open}>
        {/* Keep the picker inside the dialog's accessibility boundary. */}
        <span id="jira-board-layer" className="jr-board-layer">
          <button type="button" id="jira-board-button" className="btn jr-board-btn" aria-label={t("integrations.panel.boardAria", { name: boardLabel })} title={[...new Set([overview?.board.name || boardName, overview?.board.projectName].filter(Boolean))].join(" · ")} aria-haspopup="dialog" aria-expanded={picker}
            aria-controls={picker ? "jira-board-picker" : undefined} onClick={() => setPicker(p => !p)}>
            <span className="jr-board-btn-label">{t("integrations.panel.boardPrefix")}</span>
            <span className="jr-board-btn-name">{boardLabel}</span>
            <Chevron open={picker} />
          </button>
        </span>
        <div className="jr-filters" role="group" aria-label={t("integrations.panel.filters")}>
          {/* Under 900 wide the chips fold into this one button; it is not
              drawn otherwise (jira.css). */}
          <FilterFold count={chipsOn}>
            {chips}
            {clearable && <button type="button" className="jr-link-btn jr-clear" onClick={clearFilters}>{t("integrations.panel.clearFilters")}</button>}
          </FilterFold>
          {/* Escape empties it first (the shared field's own entry on the
              dismiss stack), then leaves the issue, then closes the panel. */}
          <IntegrationSearch inputRef={searchRef} value={search} onChange={setSearch} label={t("integrations.panel.searchLabel")} placeholder={t("integrations.panel.searchPlaceholder")} />
          {/* One row that scrolls sideways on a phone, rather than three rows
              of chips over the board. */}
          <div className="jr-filter-chips">{chips}</div>
          {clearable && <button type="button" className="jr-link-btn jr-clear" onClick={clearFilters}>{t("integrations.panel.clearFilters")}</button>}
        </div>
        {/* After a refresh that failed the rows on screen are the last
            answer, and the line says "Not updated", never "Updated". */}
        <IntegrationFreshness loadedAt={(all ? everything.loadedAt : snap.loadedAt) || null} loading={loading || (all ? everything.background : jira.background)} stale={Boolean(lastFailure)}
          onRefresh={() => { if (all) void everything.refresh(); else if (board) jira.refresh(); else firstBoard(); }} label={t("integrations.panel.refresh")} disabled={!board} />
      </div>

      <IntegrationSplit
        storageKey="jira"
        automaticDetailShare={0.4277}
        list={<div className="jr-list-scroll" id={scrollerId}>{list}</div>}
        detail={detail}
        onBack={back}
        backLabel={t("integrations.panel.backToBoard")}
        detailKey={trail[trail.length - 1]}
      />

      {picker && (
        <BoardPicker api={api} current={board} layerId="jira-board-layer"
          onPick={b => { chooseBoard(b); setPicker(false); document.getElementById("jira-board-button")?.focus(); }}
          onPickAll={() => { chooseAll(); setPicker(false); document.getElementById("jira-board-button")?.focus(); }}
          onClose={() => {
            // Escape, or a Tab out: focus was in the picker, so it goes back
            // to the button that opened it. A press elsewhere keeps its own.
            const inside = document.getElementById("jira-board-picker")?.contains(document.activeElement);
            setPicker(false);
            if (inside) document.getElementById("jira-board-button")?.focus();
          }} />
      )}
    </div>
  );
}
