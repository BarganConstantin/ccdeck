// UsagePanel — floating panel showing aggregated token usage and cost
// across all sessions, by model and by session. Toggled via $ button
// in the topbar or the U keyboard shortcut.
import { useNow } from "../use-now";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fmtCost } from "../pricing";
import { boardBySession, liveDelta, NO_DELTA, type SessionUsage } from "../live-delta";
import {
  boardSessionTable,
  type BoardSessionRow,
} from "../board-usage";
import {
  modelRows as ccModelRows, sessionRows as ccSessionRows,
  rangeTotals, sessionListScale, nounFor, panelFigures,
  type PeriodKey,
} from "../usage-from-ccusage";
import { loadPeriod, loadSessionsOpen, loadUsageView, quotaSections, savePeriod, saveSessionsOpen, saveUsageView, type UsageView } from "../usage-prefs";
import type { GraphState } from "../reducer";
import { fmtTokens } from "../token-format";
import type { Providers } from "../providers";
import type { Incident } from "../provider-status";
import CostBar from "./CostBar";
import { KitIcon } from "./kit-icons";
import PanelInfo from "./PanelInfo";
import UsageViewSwitch from "./UsageViewSwitch";
import UsageReportItems from "./UsageReportItems";
import { ClaudeQuotaSection, CodexQuotaSection } from "./QuotaSections";
import UsageModelTable from "./UsageModelTable";
import UsagePeriodStrip from "./UsagePeriodStrip";
import UsageSessionBreakdown from "./UsageSessionBreakdown";
import SessionUsageModal from "./SessionUsageModal";
import QuotaHistoryModal from "./QuotaHistoryModal";
import { DialogPresence } from "./Dialog";
import type { SessionSelection } from "../session-usage";
import { selfPressProps } from "../panel-press";
import { useCodexQuota, useQuota } from "../use-quota";
import { useEndedWeeks } from "../quota-closes";
import { useUsageRange } from "../use-usage-range";
import { useSkeletonDelay } from "../use-skeleton-delay";
import { useCountUp } from "../use-count-up";
import { useBoardSpend } from "../use-board-spend";
import { usePanelClock } from "../use-panel-clock";
import { useT } from "../i18n";
import SheetHandle from "./SheetHandle";
import { anyUnpriced, quotaRefreshLabel, worthALine } from "../usage-panel-rules";
import { reportedCost } from "../reported-cost";
import { boardSessionNames, boardSessionStates, distinctSessionLabels } from "../usage-session-join";
import { withKey } from "../single-key-shortcuts";
import { useSingleKeyShortcuts } from "../use-single-key-shortcuts";
import { PLACE_KEYS, usePanelPlace } from "../panel-place";
import type { PanelDock } from "../side-column";
import { DockButtons } from "./SideColumn";
import PanelFoldHead, { quotaFoldLine } from "./PanelFoldHead";

// The rows of the two board tables, and UNKNOWN_MODEL, are board-usage.ts's,
// with the folds that build them (#1175). The tables that draw them, and
// ccusage's rows beside them, are components/UsageModelTable.tsx and
// components/UsageSessionBreakdown.tsx.

// The stacked cost bar this panel drew is components/CostBar.tsx now — it was
// written out here, in App.tsx and in SessionSummary.tsx, and #381's role fix
// had to be made three times because of it (#374). The reasoning behind the
// role, which was written in this file, moved to the component with it.
//
// The quota bars' countdown went to relative-time.ts for the same reason: the
// accounts panel had one too, and the two render the same quota reset. The
// bars themselves, and the pace they draw, are components/QuotaBar.tsx, and the
// two sections that draw them are components/QuotaSections.tsx, with the words
// each prints when it has nothing to show.
//
// The three quota reads, and the shapes their routes answer in, are
// use-quota.ts; the ccusage read for the chosen period is use-usage-range.ts,
// and the count the headline figures move by is use-count-up.ts.
//
// The two things this panel remembers between reloads — the period and
// whether the session list is open — are usage-prefs.ts's, with the reasons
// each is kept and the default each falls back to.

/** How long a pressed period may show the previous one's figures before the
 *  skeleton replaces them. */
const SKELETON_AFTER_MS = 150;

interface Props {
  state: GraphState;
  /** Absent: the panel keeps its own one-second clock. */
  now?: number;
  /** Which CLIs this deck watches — see src/web/providers.ts. */
  providers: Providers;
  /** What the providers' status pages report, incidents only (#1311). Each
   *  quota section draws its own provider's, under its heading. */
  incidents?: Incident[];
  /** Asked to close, still on screen for the length of its exit. */
  leaving?: boolean;
  onClose: () => void;
  /** Its place in Workspace's side column (side-column.ts); absent on the Board. */
  dock?: PanelDock;
}

export default function UsagePanel({ state, now: nowProp, providers, incidents = [], leaving, onClose, dock, liveSince = null }: Props & {
  /** When the stream's replay landed, or null while there is none — see App.tsx.
   *  The $/min counts only from here (#821). */
  liveSince?: number | null;
}) {
  const beat = useNow(1000);
  const now = nowProp ?? beat;
  const singleKeys = useSingleKeyShortcuts();
  const place = usePanelPlace(PLACE_KEYS.usage, dock);
  const [inspectedSession, setInspectedSession] = useState<SessionSelection | null>(null);
  const [quotaHistoryOpen, setQuotaHistoryOpen] = useState<"pointer" | "keyboard" | null>(null);
  const boardProviders = useMemo(() => new Map(
    [...state.agents.values()].filter(agent => agent.kind === "root")
      .map(agent => [agent.sessionId, agent.provider ?? "claude"]),
  ), [state, state.revision]);
  const { quota, loading: quotaLoading, refresh: refreshQuota } = useQuota(providers.claude);
  const { data: codexQuota, loading: codexLoading, refresh: refreshCodex } = useCodexQuota(providers.codex);
  // How full each account's last weeks ended, under its 7-day bar.
  const claudeWeekEnds = useEndedWeeks("claude", providers.claude ? quota?.historyAccount : undefined);
  const codexWeekEnds = useEndedWeeks("codex", providers.codex ? codexQuota?.historyAccount : undefined);

  // Tick every 30s so countdowns + pace stay live without parent re-render
  const nowSec = usePanelClock();
  // The By model rows, the board's own headline figures and the header's
  // $/min, with the samples that rate is measured from — use-board-spend.ts.
  const { byModel, totalCost, totalTokens } = useBoardSpend(state, now, liveSince);

  // Keyed on `state.revision` for the reason use-board-spend.ts gives.
  //
  // No clock in these deps, and none wanted — every figure in a row is a running
  // total, not an elapsed time. That made this the one memo in the panel with
  // nothing to mask the wrong dependency, and #575 is what it cost: on a quiet
  // deck `pruneDoneSessions` evicts a finished session two minutes after it
  // ends, the canvas drops its cards and the strip above drops its dollars, and
  // these rows kept theirs — so the "By session" table summed past the total
  // printed over it and no click would reconcile the two, because the next
  // envelope that would have moved `lastSeq` never came. `s.state` froze the
  // same way: `sweepStaleSessions` settles a killed terminal's root to `done` at
  // ninety minutes, and the row's dot stayed green and its hidden word stayed
  // "active" for as long as the tab was open.
  const bySessions = useMemo(
    // One row per root with its same-session subagents folded in, cost first
    // and tokens as the tiebreak, cut at twelve — see boardSessionTable.
    (): BoardSessionRow[] => boardSessionTable(state.agents.values()),
    [state, state.revision],
  );

  // ── which source the figures come from ──────────────────────────────────
  //
  // ccusage when it answered, the board when it did not. Everything below this
  // point reads one pair of lists and one pair of totals, so the two sources
  // meet here and nowhere else — the tables, the strip and the headline are the
  // same markup either way.
  const [period, setPeriod] = useState<PeriodKey>(loadPeriod);
  // Which provider's quota shows, on a deck with both CLIs. What is saved is
  // only ever what the reader chose: a CLI that is not detected now changes
  // what is drawn (quotaSections), never the saved value.
  const [usageView, setUsageView] = useState<UsageView>(loadUsageView);
  const pickUsageView = useCallback((view: UsageView) => { setUsageView(view); saveUsageView(view); }, []);
  const sections = quotaSections(providers, usageView);
  useEffect(() => { savePeriod(period); }, [period]);
  const [sessionsOpen, setSessionsOpen] = useState<boolean>(loadSessionsOpen);
  useEffect(() => { saveSessionsOpen(sessionsOpen); }, [sessionsOpen]);
  const [rangeRefresh, setRangeRefresh] = useState(0);
  // What the board sums to right now, behind a stable identity. `state` and
  // `now` move constantly, so handing the hook a fresh closure would re-run its
  // fetch on every 250ms tick; the ref is reassigned each render and the
  // callback that reads it never changes.
  //
  // Nothing at all while the page is still replaying its log (#1407). A reading
  // that lands then would take its baseline over sessions caught part-way
  // through their history, and the rest of that history — already inside the
  // reading — would be added on top of it as new spend. With no baseline the
  // reading stands alone until the next one, which lands on a board the replay
  // has finished: the same `liveSince` the header's $/min counts from.
  const boardNowRef = useRef<() => ReadonlyMap<string, SessionUsage> | null>(() => new Map());
  boardNowRef.current = () => (liveSince == null ? null : boardBySession(state.agents.values(), now));
  const takeBaseline = useCallback(() => boardNowRef.current(), []);

  const { data: range, shown: shownPeriod, stale: rangeStale, loading: rangeLoading, baseline, tried: rangeTried } =
    useUsageRange(period, rangeRefresh, takeBaseline);
  const fromRange = range != null;
  // NO BOARD HEADLINE, EVER (owner, 2026-11-10). Before the logs answer, the
  // panel used to open on the canvas's own sum — "$1150 spend on this board" —
  // and then jump to "$29.25 today" once ccusage landed: one figure, two
  // meanings, forty times apart. Now the period chips are there from the first
  // paint and the figures wait for the logs: reading until the first read comes
  // back, a plain sentence if it came back with nothing.
  const firstRead = !fromRange && !rangeTried;
  const readFailed = !fromRange && rangeTried;

  // `loading` on its own is not a state this panel shows, and that has not
  // changed: a refresh of the range already on screen moves no figure the
  // reader can act on, and a skeleton for it would make the panel flicker once a
  // minute on its own poll. What is read below is `loading AND stale` — a
  // fetch genuinely in flight FOR A PERIOD THAT IS NOT THE ONE SHOWN.
  /**
   * A read for the pressed period is running, and what is on screen is not it.
   *
   * MEASURED BEFORE IT WAS DRAWN, because the comments here used to say "ccusage
   * against 'all time' takes seconds" and that is only half true. On this deck:
   * the first read of ANY period is 2.4-2.8s — today, this month and all time
   * within four tenths of each other, because what costs is walking the
   * transcript directory rather than the range asked of it — and every read of
   * a range already fetched is 10ms, from the server's own cache. So the wait is
   * uniform, it happens on the first press of each word, and after that the
   * strip is instant for the rest of the session. Two and a half seconds of
   * unchanged figures is a panel that looks broken rather than busy, so after a
   * short delay (below) the skeleton says it is reading.
   *
   * `loading && stale` rather than `loading`, for the reason above it, and
   * rather than `stale` alone for a reason that matters more: a fetch that
   * FAILS leaves the figures stale for good, and an indicator keyed on staleness
   * would then say "reading" forever. `loading` clears in the fetch's own
   * `finally`, so a failure stops the signal and the previous period's figures
   * come back under their own noun — which is the truth: they are the previous
   * period's, and nothing is coming.
   */
  const rangePending = rangeLoading && rangeStale;
  // The skeleton (V4's Figma) takes the stale figures' place, but only once the
  // wait is real: a range the server already holds answers in about 10ms, and a
  // skeleton flashing for that long is a flicker. So the previous period's
  // figures stay for the first SKELETON_AFTER_MS and the skeleton follows.
  // The hook is false in the very render the answer lands (use-skeleton-delay.ts).
  const skeleton = useSkeletonDelay(rangePending, SKELETON_AFTER_MS);
  // The first read takes the same skeleton, after the same short wait: the
  // server answers a range it already holds in about 10ms.
  const firstSkeleton = useSkeletonDelay(firstRead, SKELETON_AFTER_MS);
  const showSkeleton = (fromRange && skeleton) || firstSkeleton;

  // The board's own names and states, by session id — the two halves of the
  // join between ccusage's session rows and the canvas. The folds are
  // usage-session-join.ts's, with the rule that only roots are read; these
  // memos decide only when they run again.
  const boardNames = useMemo(() => boardSessionNames(state.agents.values()), [state, state.revision]);
  const boardStates = useMemo(() => boardSessionStates(state.agents.values()), [state, state.revision]);

  const rangeModelRows = useMemo(() => (fromRange ? ccModelRows(range) : []), [range, fromRange]);
  // Cut at twelve, the same as the board's list and for the same reason: this
  // is a 280px column, and "all time" on a machine that has run coding CLIs for
  // a year is hundreds of sessions. The rows are sorted by cost before the cut,
  // so what survives is the spend worth looking at.
  //
  // A repeated project name then takes the head of its session id, counted over
  // the rows that survive the cut — see distinctSessionLabels.
  const rangeSessionRows = useMemo(() => {
    if (!fromRange) return [];
    return distinctSessionLabels(ccSessionRows(range, boardNames).slice(0, 12));
  }, [range, fromRange, boardNames]);
  const rangeSum = useMemo(() => rangeTotals(range), [range]);
  // Off the WHOLE list, which is why it is not folded into `rangeSessionRows`
  // above: those are cut at twelve and would under-count by everything the cut
  // took away. See sessionListScale for what the two generations of ccusage
  // each do to a session's totals, and why the panel measures instead of
  // naming one of them.
  const sessionScale = useMemo(() => sessionListScale(range, rangeSum.cost), [range, rangeSum.cost]);

  // The word over the figures names the range the figures came from, not the
  // chip the reader just pressed. While a slower range loads, the panel reads
  // "$4.20 today" with `all` pressed — never "$4.20 all time".
  const periodNoun = nounFor(shownPeriod, period);
  // The same word in the reader's language, for the lines this panel draws
  // itself; the breakdown component below still takes the English one.
  const t = useT();
  const periodWord = t(`usage.period.${shownPeriod ?? period}.noun`);

  // NOTHING DIMS WHILE A SLOWER RANGE LOADS — not the chips, which stay
  // pressable, and since #1289 not the figures either. They used to fade to
  // --dim-stale, and every one of them is a word: 0.45 took --text to 3.55:1 and
  // --muted to 1.95:1 on the dark panel, under AA for the numbers a reader is
  // still using. For the first SKELETON_AFTER_MS the previous period's figures
  // stay at full contrast, their noun naming the period they are FROM ("$4.20
  // today" with `all` pressed); after that the skeleton replaces them. The
  // pressed chip pulses while its read is out.

  // WHAT HAS HAPPENED SINCE THE READING WAS TAKEN, from the canvas.
  //
  // ccusage is the truth and it costs a process that walks every transcript on
  // the machine — 7.8 CPU-seconds here — so it is asked once a minute and no
  // oftener. In between, the deck already knows: every hook event carries its
  // session's cumulative usage, so the board holds an exact running total for
  // free. The baseline is taken the moment a reading lands, and everything
  // gained since is added on top. The figures then move when the work happens
  // rather than on the minute, at no cost at all.
  //
  // The tokens are exact. The DOLLARS on the delta are priced by this deck's
  // own table rather than by ccusage's — they agree on every model both know,
  // and where they do not it is a minute of one session's spend, corrected at
  // the next reading. See live-delta.ts.
  // No effect and no ref: `baseline` arrives from the hook inside the same
  // object as the reading it belongs to, so there is no render on which this
  // memo can pair one with the other's starting point (#784).
  const delta = useMemo(
    () => (fromRange ? liveDelta(baseline, boardBySession(state.agents.values(), now)) : NO_DELTA),
    [state, state.revision, baseline, fromRange, now],
  );

  // Every figure and its source, paired in one place — usage-from-ccusage.ts,
  // where a test can call it. These used to be five ternaries here and a sixth
  // and seventh above, and nothing could check that all seven agreed about
  // which source they were reading; the file that tried matched the panel's
  // source text.
  const figures = panelFigures(range, { ...totalTokens, cost: totalCost }, delta);
  const hasCost = figures.hasCost;
  const totalTokenSum = figures.tokenSum;

  const shownCost   = useCountUp(figures.cost);
  const shownIn     = useCountUp(figures.inputTokens);
  const shownOut    = useCountUp(figures.outputTokens);
  const shownCacheR = useCountUp(figures.cacheReadTokens);
  const shownCacheC = useCountUp(figures.cacheCreateTokens);
  // Rows worth a line, which is not the same question as rows worth a dollar,
  // and whether the note about unpriced tokens is owed — both
  // usage-panel-rules.ts's, with why.
  const boardModelRows   = byModel.filter(worthALine);
  const boardSessionRows = bySessions.filter(worthALine);
  const hasUnpriced = anyUnpriced(fromRange, rangeModelRows, boardModelRows, delta.unpricedTokens);

  const anyLoading = quotaLoading || codexLoading;

  // The foot's Refresh means "everything on this panel": both quotas and the
  // period's figures, the panel's one way to try again. `refresh=1` on that
  // path is what forces a new ccusage child rather than the 2-minute cached
  // reading — a manual press is the one moment paying for a fresh run is right.
  const refreshAll = () => { refreshQuota(); refreshCodex(); setRangeRefresh(n => n + 1); };

  // One string, used as both the ↻'s tooltip and its accessible name (#381).
  // The button's whole content is a single glyph, so `title` was the only name
  // it had — a valid last-resort source, and one that touch users never see and
  // that some screen readers are configured never to read. Sharing the string
  // rather than writing a second one also keeps 2.5.3 satisfied by
  // construction: the name a voice-control user says is the words the tooltip
  // shows, per provider, and cannot drift into promising a section that is not
  // rendered.
  const refreshLabel = quotaRefreshLabel({ ...providers, claude: sections.claude, codex: sections.codex }, t);
  // The headline in one line, for a folded header: the logs' figure only.
  const spendLine = !fromRange ? null : hasCost
    ? t("shell.side.usageSum", { amount: fmtCost(figures.cost), period: periodWord })
    : t("shell.side.usageTokens", { n: fmtTokens(totalTokenSum), period: periodWord });

  return (
    // The id is the target of the topbar toggle's aria-controls. It is spelled
    // the same as the class on purpose: one name for the region, so the button
    // that opens it cannot point somewhere else after a rename.
    //
    // <aside>, not <div> (#381). The aria-label below has been here since the
    // panel was written and did nothing at all: a <div> with no role resolves
    // to `generic`, and the accessibility tree drops the name off a generic
    // element rather than exposing an unnamed nameless box. #373 saw this shape
    // and called it a naming defect rather than a state one, which is what it
    // is — the label was never wrong, it had nothing to attach to. An <aside>
    // outside any sectioning content is a `complementary` landmark, which does
    // take a name, and complementary is what this panel is: spend beside the
    // canvas, openable and closable without changing what the canvas shows.
    // Its header moves it (panel-place.ts).
    <aside className={`usage-panel${leaving ? " leaving" : ""}`} id="usage-panel" aria-label={t("usage.title")} {...place.panel}>
      <SheetHandle />
      <div className="up-header" {...place.grip}>
        {/* Folded by the Inspector on the Board: the header is one button that
            opens the panel, with the quota left (the period's spend where
            there is no quota reading). */}
        {place.tucked && dock ? (
          <PanelFoldHead title={t("usage.title")} summary={quotaFoldLine(quota, t) ?? spendLine} onToggle={dock.unfold} />
        ) : <>
        {/* h2, under the topbar's h1 (#381). Same level as the other panels'
            titles, and the four `up-section-title`s below stepped from h4 to h3
            with it, so the panel reads h1 → h2 → h3 with nothing skipped.
            Opened beside the Inspector, the title folds it back to its row. */}
        {dock?.refold ? (
          <PanelFoldHead title={t("usage.title")} open onToggle={dock.refold} />
        ) : sections.both && !dock?.folded ? (
          // Where the title stood, as the Accounts panel's switch does; the
          // title stays for a reader.
          <>
            <h2 className="vis-hidden">{t("usage.title")}</h2>
            <UsageViewSwitch shown={usageView} onPick={pickUsageView} />
          </>
        ) : <h2 className="up-title">{t("usage.title")}</h2>}
        {/* Folded in Workspace's column, the header keeps the headline. */}
        {dock?.folded && fromRange && <span className="side-sum">{spendLine}</span>}
        <DockButtons dock={dock} popOut={place.popOut} />
        {/* The video, behind ⓘ: a ▷ here read as "run". */}
        <PanelInfo film="usage" panel={t("usage.title")} items={close => <UsageReportItems close={close} />} />
        {/* ONE close (V4's Figma). The panel's two other header buttons went to
            its foot: the refresh as a quiet "Refresh" and the quota history as
            a quiet "Quota history", both still here and still pressable. */}
        <button
          type="button"
          className="glyph-btn up-close"
          onClick={onClose}
          aria-label={t("usage.closePanel")}
          title={withKey(t("usage.close"), "U", singleKeys)}
        ><KitIcon name="close" /></button>
        </>}
      </div>

      <div className="up-body">
      {/* ── Claude quota ── */}
      {sections.claude && (
        <ClaudeQuotaSection quota={quota} quotaLoading={quotaLoading} nowSec={nowSec} weekEnds={claudeWeekEnds}
          incident={incidents.find(i => i.provider === "claude")} />
      )}

      {/* ── Codex quota ──
          The mirror of the accounts panel, and fixed by the same fact arriving
          from /api/health: a Claude-only machine used to carry "Quota
          unavailable. / Run codex login to authenticate." permanently, for a
          CLI it has no reason to install. */}
      {sections.codex && (
        <CodexQuotaSection codexQuota={codexQuota} codexLoading={codexLoading} nowSec={nowSec} weekEnds={codexWeekEnds}
          incident={incidents.find(i => i.provider === "codex")} />
      )}

      {/* ── Cost + tokens ──
          Gated on TOKENS, not on cost. The two tables used to live inside a
          `hasCost` branch, which meant a deck of nothing but unpriced sessions
          fell through to a two-number strip and a hint, with no per-model and
          no per-session breakdown at all — the reader could see that 4.2M
          tokens existed and nothing about where they went. Cost is what is
          conditional now: the headline and the bar appear when there is money
          to report, and the breakdown appears whenever there is anything to
          break down. */}
      {/* WHICH SPAN, from the first paint (owner, 2026-11-10). The chips no
              longer wait for ccusage: the figures under them come only from
              the logs, so the chips are the panel's question from the moment
              it opens, and the reader can pick a period while the first read
              is still out. */}
      <UsagePeriodStrip period={period} rangePending={rangePending || firstRead} setPeriod={setPeriod} />

      {showSkeleton ? (
        <>
          {/* A READ FOR ANOTHER PERIOD IS OUT (V4's Figma): the words, then two
              skeleton rows where the figures will be. */}
          <p className="up-reading">{t("usage.period.reading", { period: t(`usage.period.${period}.noun`) })}</p>
          <div className="up-skels" aria-hidden="true">
            {[0, 1].map(i => (
              <div key={i} className="up-skel">
                <span className="up-bone up-bone-dot" />
                <span className="up-bone up-bone-name" />
                <span className="up-bone up-bone-cost" />
              </div>
            ))}
          </div>
        </>
      ) : !fromRange ? (
        // Nothing from the logs: still reading (blank for the first short
        // wait), or the read came back empty-handed. No board figure stands
        // in for it. Said once; the Refresh at the foot is the way to try
        // again, so no line here points at it (owner, 2026-11-11).
        readFailed && (
          <div className="up-empty">{t("usage.period.unread", { period: periodWord })}</div>
        )
      ) : totalTokenSum > 0 && (
        <>
          {/* The headline says whose spend it is (#687): the period's, read
              from the logs. It once summed the agents on the canvas, which
              evicts finished sessions on a timer, so the figure fell with
              nothing refunded; since 2026-11-10 the canvas's sum is not a
              headline here at all, before or after ccusage answers. */}
          {/* THE HEADLINE IS ALWAYS THERE, in one of four states, by the rule
              History's total and the model table's rows print with
              (reportedCost), on the note's own test (hasUnpriced):
              - every cost known: exact, no "+";
              - some unknown: the known part as a floor, "$4.20+";
              - no cost, all of it known: a known zero, "—" as on the rows;
              - no cost and some unknown: "not priced", never a bare zero.
              It used to be drawn only when the reading had a cost, so the last
              two had no figure at all, and the second printed a floor as if it
              were the whole. `hasCost` is the source's own, not the counted
              figure, so a count passing through zero cannot flip the state.
              Without money the value stands alone: the strip below says the
              period there. "not priced" takes the rows' muted italic
              (.up-unpriced), not the money green. */}
          <div className="up-total">
            <span className={!hasCost && hasUnpriced ? "up-total-value up-unpriced" : "up-total-value"}>
              {hasCost ? <>{fmtCost(shownCost)}{hasUnpriced && "+"}</> : reportedCost(0, hasUnpriced)}
            </span>
            {hasCost && <span className="up-total-label">{periodWord}</span>}
          </div>
          {hasCost && (
            <>
              <p className="up-source">{t("usage.estimate", { source: "ccusage" })}</p>
              {/* NO BAR OVER A ccusage HEADLINE, and it is not an omission.
                  The bar splits a total across input / output / cache, and
                  ccusage publishes one cost per model rather than that split —
                  so the only way to draw it here would be to derive the shares
                  from this deck's own rate table and hang them under a number
                  that came from somewhere else. That is the shape of wrongness
                  #687 is about: a picture that looks authoritative and is a
                  different measurement from the figure above it.
                  Little is lost. The strip below says the same thing in tokens,
                  from the same source, with nothing derived at all. */}
              {figures.showCostBar && <CostBar cost={totalCost} />}
            </>
          )}

          <div className="up-tokens-row">
            <span className="up-tok"><span className="up-k">{t("usage.tokens.in")}</span>{fmtTokens(shownIn)}</span>
            <span className="up-tok"><span className="up-k">{t("usage.tokens.out")}</span>{fmtTokens(shownOut)}</span>
            {/* Gated on the TRUE value, not the counted one: a strip that
                appeared and vanished as a count crossed zero would flicker. */}
            {figures.cacheReadTokens > 0 && <span className="up-tok"><span className="up-k">{t("usage.tokens.cacheRead")}</span>{fmtTokens(shownCacheR)}</span>}
            {figures.cacheCreateTokens > 0 && <span className="up-tok"><span className="up-k">{t("usage.tokens.cacheCreate")}</span>{fmtTokens(shownCacheC)}</span>}
            {/* On a deck where nothing is priced there is no headline above this
                — the money block is gated on cost — so the strip is the only
                aggregate on screen and the only place left to say what it is
                the aggregate OF. Said once either way: with a headline present
                this would be the same words twice on a 280px panel.
                The same word the headline's label takes, on the same rule:
                under ccusage the strip is the period's reading from the logs,
                and "on this board" there named a canvas it does not count. */}
            {!hasCost && <span className="up-tok up-scope">{periodWord}</span>}
          </div>
        </>
      )}

      {showSkeleton || !fromRange ? null : totalTokenSum > 0 ? (
        <>

          {/* NO BOARD FIGURE UNDER A ccusage HEADLINE.
              There used to be one here — the canvas's own spend, on its own
              labelled line — on the reasoning that #687's fix was to keep the
              number and name its scope rather than delete it. In front of a
              panel that now answers "today", "this month" and "all time" from
              the logs, it is a second money figure that answers a question
              nobody asked at that moment, and it invited the comparison it
              could never win: $7,385 on the board under $170 for today reads as
              a contradiction until you have read a tooltip.
              The board's own figures are still on the topbar, where they carry
              the same sentence. */}

          {(fromRange ? rangeModelRows.length : boardModelRows.length) > 0 && (
            <UsageModelTable
              fromRange={fromRange}
              rangeModelRows={rangeModelRows}
              boardModelRows={boardModelRows}
            />
          )}

          {/* THE HOUR AFTER LOCAL MIDNIGHT, said rather than left blank.
              The two halves of one ccusage load do not date things the same
              way: `daily` buckets by local calendar day — it takes `-z` — and
              `session` filters by UTC day whatever timezone it is handed.
              Measured here at 01:58 local (UTC+3): `daily --since 20260905`
              reports $169.12 and `session --since 20260905` reports nothing at
              all, because no session has touched UTC's 5th yet.
              So on any deck east of Greenwich there is a stretch after midnight
              where the money is real and the session list is empty. A missing
              section reads as a bug; this says which of the two questions has
              no answer yet. */}
          {fromRange && rangeSessionRows.length === 0 && rangeSum.tokens > 0 && (
            <section className="up-section">
              <h3 className="up-section-title">{t("usage.bySession")}</h3>
              <div className="up-hint">
                {t("usage.noSessionDated")}
              </div>
            </section>
          )}

          {(fromRange ? rangeSessionRows.length : boardSessionRows.length) > 0 && (
            <UsageSessionBreakdown
              fromRange={fromRange}
              rangeSessionRows={rangeSessionRows}
              boardSessionRows={boardSessionRows}
              boardStates={boardStates}
              sessionsOpen={sessionsOpen}
              setSessionsOpen={setSessionsOpen}
              periodNoun={periodNoun}
              sessionScale={sessionScale}
              onOpenSession={setInspectedSession}
              boardProviders={boardProviders}
            />
          )}

          {hasUnpriced && (
            <div className="up-hint">
              {t("usage.unpricedNote", { label: t("insights.cost.notPriced") })}
            </div>
          )}
        </>
      ) : (
        <div className="up-empty">
          {/* A RANGE THAT ANSWERED ZERO IS NOT AN EMPTY MACHINE.
              A session started at 23:50 and still running at 00:05 has no
              tokens in ccusage's "today", and the old copy told the reader to
              start a session while one was burning in front of them. The chips
              are above this block now, so the way out — month, all — is on
              screen either way. On `all` there is no way out to point at, and
              "No usage all time" is not a sentence (#1806). */}
          {(shownPeriod ?? period) === "all"
            ? <>{t("usage.empty.all")}</>
            : <>{t("usage.empty.period", { period: periodWord })}<br />{t("usage.empty.longer")}</>}
        </div>
      )}
      {/* The two acts the header lost (V4's Figma draws one close there). The
          refresh is named after what is below it and gone when neither quota
          section is: with both CLIs absent it would refresh nothing, and on a
          Codex-only deck "Refresh Claude + Codex quota" promises a section that
          is not there. */}
      {(providers.claude || providers.codex) && (
        <div className="up-acts">
          <button
            type="button"
            className="up-quiet up-refresh-btn"
            onClick={refreshAll}
            /* #620: this was `disabled={anyLoading}`, and both hooks set their
               `loading` before their first await, so the button went disabled
               under the press that had just come from it and focus fell to
               <body>. It stays pressable and says it is busy instead. */
            {...selfPressProps(anyLoading)}
            aria-label={refreshLabel}
            title={refreshLabel}
          ><KitIcon name="update" className="refresh-glyph" />{t("usage.refreshWord")}</button>
          <button type="button" className="up-quiet" aria-label={t("usage.historyOpen")}
            title={t("usage.history")} onClick={event => setQuotaHistoryOpen(event.detail === 0 ? "keyboard" : "pointer")}>
            <KitIcon name="history" />{t("usage.history")}
          </button>
        </div>
      )}
      </div>
      <DialogPresence when={inspectedSession}>{session => (
        <SessionUsageModal key={`${session.agent}:${session.sessionId}`}
          session={session} onClose={() => setInspectedSession(null)} />
      )}</DialogPresence>
      <DialogPresence when={quotaHistoryOpen}>{mode => (
        <QuotaHistoryModal providers={providers} instant={mode === "keyboard"}
          accounts={{ claude: quota?.historyAccount, codex: codexQuota?.historyAccount }} onClose={() => setQuotaHistoryOpen(null)} />
      )}</DialogPresence>
    </aside>
  );
}
