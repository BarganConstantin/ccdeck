// The Usage panel's numbers, from ccusage rather than from the canvas.
//
// The panel used to sum the agents drawn on the board. Those are honest figures
// with an unusual scope, and the scope was the problem: the canvas evicts
// finished sessions on a timer, so the total went DOWN while nothing had
// happened and nothing had been refunded. #737 is the whole argument; this is
// the data layer of the answer.
//
// ccusage reads Claude Code's and Codex's own transcripts, so it knows every
// session that ever ran and forgets none of them. It also keeps its own rate
// table, which is a second reason to prefer it: this deck shipped Sonnet 5 at
// fifty per cent over for four days after Anthropic cancelled an announced
// increase, and shipped Fable 5.1 as "not priced" until somebody noticed. On
// the same machine, on the same day, ccusage had both right.
//
// Everything here is pure. The fetch, the caching and the two child processes
// live on the server; what a component needs is the shaping, and shaping is the
// part worth pinning in a test.
import { t as translateNow, type TFunction } from "./i18n";
import { presetSince } from "./usage-range";

/** One row of the BY MODEL table. */
export interface ModelRow {
  model: string;
  cost: number;
  missingPricing?: boolean;
  storedCost?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  get tokens(): number;
}

/** One row of the BY SESSION table, after the join to the canvas. */
export interface SessionCostRow {
  sessionId: string;
  /** The project name the board knows this session by, or null when the board
   *  has never drawn it — a session from last week, or from another machine's
   *  transcripts. A uuid is not a label, so the component decides what to show
   *  and this layer does not invent one. */
  label: string | null;
  agent: string;
  cost: number;
  /** Every model the session ran on is one ccusage priced over the range, so a
   *  cost of zero is a known zero rather than a missing price. */
  priced: boolean;
  tokens: number;
  models: string[];
  lastActivityMs: number | null;
}

/** What the panel totals across the chosen period. */
export interface RangeTotals {
  cost: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  tokens: number;
}

/**
 * The three spans the panel offers, and the words for them.
 *
 * "all" is spelled as a date rather than as an absent one because ccusage's
 * `--since` is required by the deck's own route — `/api/ccusage` refuses a
 * range whose ends are not YYYYMMDD, which is what keeps a user-supplied string
 * out of an argv. 2020 predates every coding CLI this reads.
 */
export type PeriodKey = "today" | "month" | "all";

export const PERIODS: ReadonlyArray<{ key: PeriodKey; labelMsg: string; nounMsg: string; hintMsg: string }> = [
  // The `hintMsg` is the key of what the tab says when you rest on it, and `month` is the
  // reason all three have one. Three words with no unit between them read as a
  // scale, and a reader who assumes the middle of a scale is a rolling 30 days
  // is wrong by up to 30 days on the 1st of the month with nothing on screen to
  // correct them. Saying it on one tab and not the others would have made the
  // named one look like the exception; these are the three sentences `sinceFor`
  // already implements, written down.
  // Each field is the key of the words, read with `t` where the strip draws it.
  { key: "today", labelMsg: "usage.period.today", nounMsg: "usage.period.today.noun", hintMsg: "usage.period.today.hint" },
  { key: "month", labelMsg: "usage.period.month", nounMsg: "usage.period.month.noun", hintMsg: "usage.period.month.hint" },
  { key: "all", labelMsg: "usage.period.all", nounMsg: "usage.period.all.noun", hintMsg: "usage.period.all.hint" },
];

/**
 * Where focus goes when an arrow, Home or End is pressed inside the period
 * strip, or null when the key is not one of those.
 *
 * FOCUS, NOT SELECTION, and that is the whole design of it. Arrowing onto
 * "all" would otherwise start a ccusage read of every transcript on disk —
 * seconds of work — on the way past it to something else. So the arrows move
 * the ring and Enter or Space commits, which is also what `role="toolbar"`
 * promises: the strip is a group of buttons, not a radio group.
 *
 * Wraps, because a three-member strip is short enough that walking off one end
 * and stopping there reads as the key having failed.
 */
export function periodFocusMove(key: string, from: number, count = PERIODS.length): number | null {
  if (count <= 0) return null;
  if (key === "ArrowRight" || key === "ArrowDown") return (from + 1) % count;
  if (key === "ArrowLeft" || key === "ArrowUp") return (from - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/**
 * The `since` a period asks ccusage for, against a given clock.
 *
 * LOCAL calendar dates, never UTC — `presetSince` carries the whole argument
 * and the bug it was written for, and "today" is exactly its one-day preset, so
 * that is where today comes from rather than from a second implementation of
 * the same rule.
 *
 * The month start cannot be spelled as an N-day preset, because N is 28 to 31
 * depending on where in the month you ask. It is built from the same local
 * calendar fields for the same reason: a month that began at 03:00 on the 1st
 * because the reader is in UTC+3 is a month missing its first morning.
 */
export function sinceFor(key: PeriodKey, now = new Date()): string {
  if (key === "today") return presetSince(1, now);
  if (key === "month") return presetSince(now.getDate(), now);
  // Before every coding CLI this reads. Spelled as a date rather than left out
  // because /api/ccusage refuses a range whose ends are not YYYYMMDD, which is
  // what keeps a user-supplied string out of an argv.
  return "20200101";
}

/** The shapes the route returns, named so the reader can see what is optional.
 *  Everything here is `unknown`-tolerant: this is parsed from a subprocess's
 *  stdout two hops away, and a field that moved upstream must read as absent
 *  rather than throw inside a render. */
interface RawModelBreakdown {
  modelName?: unknown; cost?: unknown; missingPricing?: unknown; storedCost?: unknown;
  inputTokens?: unknown; outputTokens?: unknown;
  cacheReadTokens?: unknown; cacheCreationTokens?: unknown;
}
interface RawDay { modelBreakdowns?: unknown }
interface RawSession {
  period?: unknown; agent?: unknown; totalCost?: unknown; totalTokens?: unknown;
  modelsUsed?: unknown; metadata?: unknown;
}
export interface UsageRange {
  ok?: unknown;
  days?: unknown;
  sessions?: unknown;
  totals?: unknown;
  fetchedAt?: unknown;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * BY MODEL, summed across every day in the range.
 *
 * ccusage gives one breakdown per day, so a month is thirty lists that have to
 * be folded into one — summing rather than concatenating is the whole of this
 * function, and getting it wrong shows Opus five times instead of once.
 *
 * Sorted by cost, then by tokens. A model with tokens and no price — one this
 * ccusage does not know — still earns its row: the tokens were really spent,
 * and hiding the row would make the totals look complete when they are not.
 */
export function modelRows(range: UsageRange | null | undefined): ModelRow[] {
  const days = Array.isArray(range?.days) ? (range.days as RawDay[]) : [];
  const by = new Map<string, ModelRow>();
  for (const day of days) {
    const breakdowns = Array.isArray(day?.modelBreakdowns) ? (day.modelBreakdowns as RawModelBreakdown[]) : [];
    for (const b of breakdowns) {
      const model = str(b?.modelName);
      if (!model) continue;
      let row = by.get(model);
      if (!row) {
        row = {
          model, cost: 0, inputTokens: 0, outputTokens: 0,
          cacheReadTokens: 0, cacheCreateTokens: 0,
          get tokens() {
            return this.inputTokens + this.outputTokens + this.cacheReadTokens + this.cacheCreateTokens;
          },
        };
        by.set(model, row);
      }
      row.cost += num(b?.cost);
      if (typeof b?.missingPricing === "boolean") row.missingPricing = row.missingPricing === true || b.missingPricing;
      if (typeof b?.storedCost === "number" && Number.isFinite(b.storedCost) && b.storedCost >= 0) {
        row.storedCost = (row.storedCost ?? 0) + Math.min(b.storedCost, Math.max(0, num(b.cost)));
      }
      row.inputTokens += num(b?.inputTokens);
      row.outputTokens += num(b?.outputTokens);
      row.cacheReadTokens += num(b?.cacheReadTokens);
      row.cacheCreateTokens += num(b?.cacheCreationTokens);
    }
  }
  return [...by.values()].sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
}

/** A session uuid, at the END of whatever it is written inside. */
const TRAILING_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The board's session id behind a ccusage `session` row.
 *
 * `period` USED to be the answer on its own: ccusage reported Claude alone, and
 * there it is the session uuid — the same one Claude Code writes into every
 * hook payload, and therefore the key the canvas files its agents under.
 *
 * ccusage v20 reports every CLI it finds on the machine in ONE unified section
 * — sixteen of them — so a row here is not necessarily Claude's and `period` is
 * not necessarily a uuid. On a Codex row it is the rollout's path under the
 * sessions tree, `YYYY/MM/DD/rollout-<ISO>-<uuid>`, and a bare `str(period)`
 * put that whole path where an id belonged: the row never matched the board,
 * and the panel printed `2026/09/` as a session's name.
 *
 * The uuid on the end of that path is the `session_id` Codex writes into its
 * own `session_meta` header, which is the id THIS deck files a Codex agent
 * under — so reducing the path to its tail does not merely stop the bad render,
 * it makes the join work for Codex too. Both providers land on one rule: take
 * the trailing uuid. A Claude row is already nothing but one, so it is
 * unchanged by this.
 *
 * Anything of a third shape is returned as it came. It still keys its row and
 * still shows its money; it simply will not match the board, which is the same
 * thing that happens to a session from another machine.
 */
function sessionIdFromPeriod(period: string): string {
  return TRAILING_UUID.exec(period)?.[0] ?? period;
}

/**
 * BY SESSION, joined to whatever the board can name.
 *
 * The join is on the session id `sessionIdFromPeriod` reads out of the row —
 * see there for why `period` alone stopped being that id. It is why this list
 * can say "agents-deck" where ccusage alone would say "07ac7b2b".
 *
 * `names` is a lookup rather than the graph itself so this stays pure and the
 * component decides where names come from.
 */
export function sessionRows(
  range: UsageRange | null | undefined,
  names: ReadonlyMap<string, string> = new Map(),
): SessionCostRow[] {
  const raw = Array.isArray(range?.sessions) ? (range.sessions as RawSession[]) : [];
  // A SESSION'S ZERO IS ONLY AS GOOD AS THE PRICES BEHIND IT. ccusage flags a
  // missing price on the day's per-model breakdowns, never on a session row, so
  // a session is read against those: its zero is known when every model it ran
  // on was priced over the range. The test is the BY MODEL table's own, so the
  // two lists never disagree about one model; a model the days do not mention
  // is not known to be priced.
  const pricedModels = new Set(modelRows(range)
    .filter(m => !(m.missingPricing === true || (m.missingPricing === undefined && m.cost <= 0 && m.tokens > 0)))
    .map(m => m.model));
  const rows: SessionCostRow[] = [];
  for (const s of raw) {
    const period = str(s?.period);
    if (!period) continue;
    const sessionId = sessionIdFromPeriod(period);
    const meta = s?.metadata as { lastActivity?: unknown } | undefined;
    const last = typeof meta?.lastActivity === "string" ? Date.parse(meta.lastActivity) : NaN;
    const models = Array.isArray(s?.modelsUsed) ? (s.modelsUsed as unknown[]).map(str).filter(Boolean) : [];
    rows.push({
      sessionId,
      label: names.get(sessionId) ?? null,
      agent: str(s?.agent) || "claude",
      cost: num(s?.totalCost),
      priced: models.length > 0 && models.every(m => pricedModels.has(m)),
      tokens: num(s?.totalTokens),
      models,
      lastActivityMs: Number.isFinite(last) ? last : null,
    });
  }
  return rows.sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
}

/** What the BY SESSION list adds up to, against the figure above it. */
export interface SessionListScale {
  /** EVERY session row ccusage sent for this range — not the twelve the panel
   *  draws. A cut list always sums to less than the whole, so measuring the
   *  drawn rows would answer a question nobody asked. */
  sum: number;
  /** The period's own cost, which is the number the list sits under. */
  total: number;
  /** The rows add up to visibly more than that. */
  over: boolean;
}

/**
 * Whether the session list out-sums the period above it — MEASURED, not
 * asserted, and that is the whole point of the function.
 *
 * The panel used to state the reason in a tooltip: a session row carries the
 * session's LIFETIME, so a session that began last week brings all of it into
 * today's list. That was true, measured against ccusage 20.0.20 — session
 * 07ac7b2b reported the same $376.88 for "today" as for "all time".
 *
 * ccusage 20.0.21 scopes a session's totals to the window (measured on the same
 * machine the same way: one session fell from $26.13 to $24.81 when the range
 * became today alone, and reported $24.81 against $25.01 for all time). The
 * deck installs `ccusage@latest` and refreshes it daily, so both generations
 * are on real machines right now and a sentence naming either one is wrong on
 * half of them.
 *
 * The rows can still out-sum the total on 20.0.21 — 23 rows summing to $672.73
 * under a day ccusage itself put at $474.93, because `daily` and `session` do
 * not date the same usage the same way. So the panel stops explaining WHY and
 * says only what this reading shows: the arithmetic the reader can see either
 * fails or it does not, and only then is there anything to say about it.
 *
 * The margin keeps rounding out of it. A cent and one per cent are both small
 * against any range worth a session list, and either alone is not enough: a
 * $0.004 overhang on a $500 day is rounding, and so is a $0.002 overhang on a
 * $0.05 day.
 */
export function sessionListScale(
  range: UsageRange | null | undefined,
  totalCost = rangeTotals(range).cost,
): SessionListScale {
  const raw = Array.isArray(range?.sessions) ? (range.sessions as RawSession[]) : [];
  const sum = raw.reduce((n, s) => n + num(s?.totalCost), 0);
  const margin = Math.max(0.01, totalCost * 0.01);
  return { sum, total: totalCost, over: sum > totalCost + margin };
}

/**
 * What the BY SESSION heading says it is showing.
 *
 * Two sentences at most, and the second one only exists when the reader can
 * catch the panel out without it — see sessionListScale. Neither sentence says
 * what a row's figure is SCOPED to, because that is the fact that differs
 * between two ccusage versions the deck cannot choose between; both say what is
 * true of any of them.
 *
 * `money` is passed in rather than imported so this stays free of the pricing
 * module's rate table — the panel hands over the same `fmtCost` it prints every
 * other figure with, so the numbers in the sentence read like the ones above
 * it.
 */
export function sessionListNote(
  noun: string,
  scale: SessionListScale,
  money: (usd: number) => string,
  tr: TFunction = translateNow,
): string {
  const head = tr("usage.sessionNote", { noun });
  return scale.over ? `${head}\n${tr("usage.sessionNote.over", { sum: money(scale.sum), total: money(scale.total) })}` : head;
}

/**
 * The headline figures.
 *
 * Taken from `totals` when ccusage sent one and folded from the days when it
 * did not — a range with one day and no totals block is a shape this has to
 * survive, and a headline of zero above a populated table is the worst of the
 * two answers.
 */
export function rangeTotals(range: UsageRange | null | undefined): RangeTotals {
  const t = range?.totals as Record<string, unknown> | null | undefined;
  if (t && typeof t === "object") {
    const cache = num(t.cacheReadTokens);
    const create = num(t.cacheCreationTokens);
    const input = num(t.inputTokens);
    const output = num(t.outputTokens);
    return {
      cost: num(t.totalCost),
      inputTokens: input,
      outputTokens: output,
      cacheReadTokens: cache,
      cacheCreateTokens: create,
      tokens: num(t.totalTokens) || input + output + cache + create,
    };
  }
  const rows = modelRows(range);
  const sum = (pick: (r: ModelRow) => number) => rows.reduce((n, r) => n + pick(r), 0);
  const input = sum(r => r.inputTokens);
  const output = sum(r => r.outputTokens);
  const cache = sum(r => r.cacheReadTokens);
  const create = sum(r => r.cacheCreateTokens);
  return {
    cost: sum(r => r.cost),
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cache,
    cacheCreateTokens: create,
    tokens: input + output + cache + create,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// The seam between the two sources, as functions rather than as ternaries in
// the middle of a 1,200-line component.
//
// #737 gave the panel two sources — ccusage for a period, the canvas for right
// now — and every figure on screen has to come from ONE of them. That is not a
// property a reader can check by looking at the JSX, and it was not a property
// anything could check at all: `usage-panel-source-737.test.ts` asserted the
// panel's SOURCE TEXT, twenty-three string matches deep, because the suite has
// no DOM. A string match cannot tell a correct pairing from a plausible one, and
// it fails on every harmless rename.
//
// So the decisions moved here, where they can be called. What is left in the
// component is markup reading their answers.

/** What the board summed to, per session — `SessionUsage` from live-delta.ts,
 *  spelled structurally so the shaping layer does not depend on the graph's
 *  types. */
export interface SessionTotals {
  cost: number;
  missingPricing?: boolean;
  storedCost?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
}

/**
 * One reading, the period it answers, and the board as it stood when it landed.
 *
 * THE BASELINE TRAVELS WITH THE READING (#784). It used to be written into a
 * ref by an effect keyed on `[range]` and read by a memo keyed on `[…, range,
 * …]` — and React runs the memo during render and the effect after commit, so
 * on the render where a new reading arrived the memo still held the PREVIOUS
 * baseline. The delta then covered the whole minute the new reading already
 * contained, and the headline overshot until the next 250ms tick, with
 * `useCountUp` animating towards the wrong number on the way.
 *
 * Committing them together removes the ordering rather than getting it right:
 * there is no render on which the two can disagree, because they are one
 * object set by one call.
 */
export interface Landed {
  period: PeriodKey;
  data: UsageRange;
  /** Null on a build or a test that does not supply one; `liveDelta` already
   *  answers NO_DELTA for a null baseline, which is the honest answer for a
   *  reading whose starting point nobody recorded. */
  baseline: ReadonlyMap<string, SessionTotals> | null;
}

/** What the panel is currently showing, as opposed to what was last pressed. */
export interface RangeView {
  /** The reading on screen, or null for a deck with no ccusage answer yet. */
  data: UsageRange | null;
  /** Which period that reading is OF. Null before the first one lands. */
  shown: PeriodKey | null;
  /** A slower period was pressed and has not answered; the figures are the
   *  previous period's and are dimmed rather than blanked. */
  stale: boolean;
  /** The board as it stood when `data` landed — what the live delta is measured
   *  from. Travels with the reading so no render can pair one with the other's
   *  starting point. */
  baseline: ReadonlyMap<string, SessionTotals> | null;
}

/**
 * What to show, given what has landed and what is pressed.
 *
 * The subtlety this exists for: `period` moves on the press and the answer
 * arrives seconds later, so a panel that labelled its figures with the PRESSED
 * period would print "$4.20 all time" over today's money and rewrite itself a
 * moment later. It shows "$4.20 today", dimmed, until `all` answers.
 */
export function rangeView(landed: Landed | null, pressed: PeriodKey): RangeView {
  return {
    data: landed?.data ?? null,
    shown: landed?.period ?? null,
    stale: landed != null && landed.period !== pressed,
    baseline: landed?.baseline ?? null,
  };
}

/** What the panel's previous ask was for, to tell the next one's kind. */
export interface AskedFor { period: PeriodKey; refreshKey: number }

/**
 * Whether an ask is the panel's timed POLL, or someone asking now (CCD-59).
 *
 * The server answers a poll from the last reading until that reading's run
 * cost says another run is due (pollFreshFor in ccusage.mjs), and a dear run
 * then waits up to half an hour. That is right for the timer and wrong for a
 * person: the first ask, a period switch and a refresh press keep the minute
 * they always had, and a press still forces a run.
 */
export function rangeAsk(previous: AskedFor | null, period: PeriodKey, refreshKey: number): { force: boolean; poll: boolean } {
  if (!previous) return { force: false, poll: false };
  if (refreshKey !== previous.refreshKey) return { force: true, poll: false };
  return { force: false, poll: period === previous.period };
}

/** The panel's /api/ccusage URL for one ask. */
export function rangeUrl(since: string, { force, poll }: { force: boolean; poll: boolean }): string {
  return `/api/ccusage?since=${since}${force ? "&refresh=1" : ""}${poll ? "&poll=1" : ""}`;
}

/**
 * Whether an answer is the reading already on screen (CCD-59).
 *
 * A paced poll hands the same reading back for up to half an hour. Landing it
 * again would take a NEW baseline over an OLD reading, and the live delta,
 * which is everything the canvas counted since the reading first landed, would
 * drop to zero: the headline would fall back by that much once a minute. The
 * reading's own time is what identifies it; the server stamps it once per run.
 */
export function isSameReading(landed: Landed | null, period: PeriodKey, data: UsageRange): boolean {
  return landed != null && landed.period === period
    && typeof data.fetchedAt === "number" && data.fetchedAt === landed.data.fetchedAt;
}

/**
 * The word printed over the figures: the noun of the period they came FROM.
 *
 * Falls back to the pressed period before anything has landed, and to "today"
 * for a key no longer in PERIODS — a stored preference from an older build must
 * not leave the headline with no noun at all.
 */
export function nounFor(shown: PeriodKey | null, pressed: PeriodKey, tr: TFunction = translateNow): string {
  const period = PERIODS.find(p => p.key === (shown ?? pressed)) ?? PERIODS[0];
  return tr(period.nounMsg);
}

/** Everything the canvas can add to a reading between two of them. Structurally
 *  `LiveDelta` from live-delta.ts, spelled here so the shaping layer does not
 *  depend on the graph's types. */
export interface Delta {
  cost: number;
  missingPricing?: boolean;
  storedCost?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
}

/** Whatever the canvas currently sums to. `BoardTotals` from board-usage.ts,
 *  again spelled structurally. */
export interface Board {
  cost: { total: number };
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  sum: number;
}

/** Every headline figure, and where each one came from. */
export interface PanelFigures {
  /** True when ccusage answered. Every field below follows it — that is the
   *  whole contract, and the reason they are computed together. */
  fromRange: boolean;
  cost: number;
  missingPricing?: boolean;
  storedCost?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  /** Gates the money block: a deck where nothing is priced shows tokens only. */
  hasCost: boolean;
  /** Gates the whole body. Under ccusage this is the RANGE's token count, so an
   *  empty period is empty rather than falling back to the board's figure. */
  tokenSum: number;
  /** The stacked input/output/cache bar, which only the board can support:
   *  ccusage publishes one cost per model and not that split, so drawing it
   *  under a ccusage headline would derive the shares from THIS deck's rate
   *  table and hang them beneath a figure measured somewhere else. */
  showCostBar: boolean;
}

/**
 * Pair every figure with its source, once.
 *
 * THE DELTA IS ADDED TO THE READING AND NEVER TO THE BOARD. It is the work the
 * canvas has seen since the reading landed — the gap ccusage's one-minute
 * cadence leaves — so adding it to a board total, which already counts that
 * work, would report it twice. Under the board there is no gap to fill: the
 * board IS the canvas.
 */
export function panelFigures(range: UsageRange | null, board: Board, delta: Delta): PanelFigures {
  const fromRange = range != null;
  const sum = rangeTotals(range);
  return {
    fromRange,
    cost: fromRange ? sum.cost + delta.cost : board.cost.total,
    inputTokens: fromRange ? sum.inputTokens + delta.inputTokens : board.inputTokens,
    outputTokens: fromRange ? sum.outputTokens + delta.outputTokens : board.outputTokens,
    cacheReadTokens: fromRange ? sum.cacheReadTokens + delta.cacheReadTokens : board.cacheReadTokens,
    cacheCreateTokens: fromRange ? sum.cacheCreateTokens + delta.cacheCreateTokens : board.cacheCreateTokens,
    hasCost: fromRange ? sum.cost > 0 : board.cost.total > 0,
    tokenSum: fromRange ? sum.tokens : board.sum,
    showCostBar: !fromRange,
  };
}
