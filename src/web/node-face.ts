import { canvasSessions } from "./canvas-session";
import type { AgentNodeData, ToolCall, WaitingBlock } from "./types";
import { isAlarming } from "./ambient-counts";
import { planLine, planSummary } from "./agent-plan";
import { stopRowLabel, stopShortLabel } from "./stop-failure-copy";
import { t, type TFunction } from "./i18n";

/**
 * WHAT A SESSION'S SUBAGENTS ADD UP TO, for the faces that are too small to
 * show them one by one.
 *
 * Counted from the subagent cards that are on the canvas and staying there —
 * a card with `exitAt` set is fading out, and a summary that still counted it
 * would say `5 subagents` over a branch the reader can see has four. Not
 * `childCount`, which is how many the session has EVER spawned and keeps
 * counting cards the canvas retired turns ago.
 *
 * It is a summary and it is drawn as one: the subagent cards are still there,
 * each still a tile of its own, and this is a line of text on the root about
 * them — never a node standing in for them.
 */
export interface BranchSummary {
  total: number;
  live: number;
  done: number;
  err: number;
  /** Failed tool calls across the whole branch. */
  failed: number;
}

/** One summary per session that has at least one subagent on the canvas. */
export function branchSummaries(agents: Iterable<AgentNodeData>): Map<string, BranchSummary> {
  const out = new Map<string, BranchSummary>();
  const rows = [...agents];
  const groups = canvasSessions(rows);
  for (const a of rows) {
    if ((a.kind !== "subagent" && !(a.provider === "codex" && a.parentId)) || a.exitAt != null) continue;
    const group = groups.get(a.id) ?? a.sessionId;
    if (a.provider === "codex" && group === a.sessionId) continue;
    let b = out.get(group);
    if (!b) { b = { total: 0, live: 0, done: 0, err: 0, failed: 0 }; out.set(group, b); }
    b.total += 1;
    if (a.state === "active") b.live += 1;
    else if (a.state === "err") b.err += 1;
    else b.done += 1;
    // Every failure the subagent ever had, not the ones its 200-call window
    // still holds — the count its own card prints (#1809).
    b.failed += a.toolErrorCount ?? 0;
  }
  return out;
}

/** "5 subagents · 3 live · 2 done". A zero is left out rather than printed,
 *  except the total, which is what the line is about. */
export function branchLong(b: BranchSummary, tr: TFunction = t): string {
  return [
    tr("board.branch.subagents", { count: b.total }),
    b.live > 0 ? tr("board.branch.live", { n: b.live }) : null,
    b.done > 0 ? tr("board.branch.done", { n: b.done }) : null,
    b.err > 0 ? tr("board.branch.err", { n: b.err }) : null,
  ].filter(Boolean).join(" · ");
}

/** The same fact in the card's own notation: `→ 5` is what the spawn badge on
 *  a full card has always said for "spawned five". */
export function branchShort(b: BranchSummary, tr: TFunction = t): string {
  if (b.live > 0) return `→ ${b.total} · ${tr("board.branch.live", { n: b.live })}`;
  return `→ ${b.total} · ${tr("board.state.done")}`;
}

/** The tone a face's second line is drawn in. `warn` is how this sheet says
 *  "this one is on you", and a count of failed calls, worth a look and not a
 *  failure (markBesideFailures); `err` is a failure, `idle` is the quiet accent
 *  the waiting row gives a finished turn, `muted` is information. */
export type FaceTone = "warn" | "err" | "idle" | "muted";

export interface FaceSignal {
  tone: FaceTone;
  /** For the compact face, with a line of its own to spend. */
  long: string;
  /** For the overview face, which has a word or two. */
  short: string;
}

/**
 * THE ONE THING A SMALL FACE SAYS UNDER THE NAME, in the order a reader would
 * want to be interrupted by it.
 *
 * A session blocked on a human comes first, and only the two kinds `isAlarming`
 * names — the same set the topbar count, the minimap and the waiting row use, so
 * a face cannot call a session stuck that the chip beside it calls fine. A turn
 * that stopped on an error is next: it is on you too, a "continue" away. A
 * finished turn waiting for its next prompt is next, quietly. Then failures,
 * then the step of its plan the card is on, then what the branch is doing,
 * then what the card itself is doing right now.
 * Nothing at all when none of those is true: a quiet card is a quiet face.
 *
 * Every string here is one the full card already says in some form. The face
 * picks; it does not invent — and the two sentences it borrows are handed in
 * rather than written again here: `sayWaiting` is the card's own waitingLabel
 * and `describeCall` the bubbles' own words for a call (primaryDisplayFor and
 * toolSubject), so the face and the card cannot come to word the same block,
 * or the same call, two ways.
 */
export function faceSignal(
  data: Pick<AgentNodeData, "kind" | "waiting" | "tools" | "state" | "toolErrorCount" | "plan" | "stopFailure">,
  branch: BranchSummary | undefined,
  words: {
    sayWaiting: (w: WaitingBlock) => string;
    describeCall: (t: ToolCall) => { name: string; subject?: string | null };
  },
  tr: TFunction = t,
): FaceSignal | null {
  const w = data.kind === "root" ? data.waiting : null;
  if (w && isAlarming(w)) {
    return {
      tone: "warn",
      long: words.sayWaiting(w),
      short: w.kind === "permission" ? tr("board.face.needsYou") : tr("board.face.askedYou"),
    };
  }
  const stop = data.kind === "root" ? data.stopFailure : null;
  if (stop) return { tone: "err", long: stopRowLabel(stop, tr), short: stopShortLabel(stop, tr) };
  if (w && w.kind === "idle") {
    const said = words.sayWaiting(w);
    return { tone: "idle", long: said, short: said };
  }
  const failed = data.toolErrorCount ?? 0;
  if (failed > 0) {
    // The warning's ink, as the count beside the partial mark: a call that
    // exited non-zero is not the turn failing.
    return {
      tone: "warn",
      long: tr("board.face.toolsFailed", { count: failed }),
      short: tr("board.failedCount", { n: failed }),
    };
  }
  // The step of its own plan a running card is on (#2157), ahead of the call it
  // has open: the call changes every few seconds and says HOW, the step holds
  // for minutes and says WHAT — which is the question a board seen from a
  // distance is asked. Only while it runs, and only with a step to name: a
  // finished list is history, and the full card says it.
  //
  // And ahead of the branch. A session that keeps a plan is the one that fans
  // out, so with the branch first a planning root's face said "3 subagents"
  // for the whole run and its plan was on no surface a fitted board draws —
  // the report was "release notes mentioned the agent's plan and progress but
  // I don't see it anywhere". The branch is still on the cluster pill and in
  // the subagents' own tiles beside this one.
  if (data.state === "active") {
    const plan = planSummary(data.plan);
    if (plan && plan.current && !plan.allDone) {
      return { tone: "muted", long: planLine(plan, tr), short: tr("board.face.planDone", { done: plan.done, total: plan.total }) };
    }
  }
  if (branch && branch.total > 0) return { tone: "muted", long: branchLong(branch, tr), short: branchShort(branch, tr) };
  // The newest call still open, when the card is running one: the line a
  // bubble would have carried, now that the bubbles are not drawn.
  if (data.state === "active") {
    for (let i = data.tools.length - 1; i >= 0; i--) {
      const call = data.tools[i];
      if (call.endedAt != null) continue;
      const { name, subject } = words.describeCall(call);
      return { tone: "muted", long: subject ? `${name} · ${subject}` : name, short: name };
    }
  }
  return null;
}

/** The mark a face draws for the card's state, which is a SHAPE per state and
 *  not only a colour: a filled dot for live, a tick for done, a cross for err. */
/**
 * The tooltip a line on a small face carries. Every line there is cut with an
 * ellipsis when the face is narrower than its text, at a size the face decides
 * per card, so each carries its whole text on hover the way the full card's
 * name does: the card's own tooltip for it when that already holds the text — a
 * root is named after the folder its tooltip opens with — and the text on a
 * line above it when not, as for a subagent named after its type.
 */
export function faceTitle(text: string, tooltip?: string): string {
  if (!tooltip) return text;
  return tooltip.includes(text) ? tooltip : `${text}\n${tooltip}`;
}

export type StateMarkKind = "live" | "done" | "partial" | "err" | "idle";

/**
 * The state a card DRAWS, in its pill and its mark. A root whose last turn
 * stopped on an error (StopFailure, #2185) is drawn as a failure — the cross,
 * not done's tick beside a red "Stopped · login expired". Its `state` stays
 * "done", because the turn did end, and everything that counts live and done
 * sessions reads that.
 */
export function drawnState(data: Pick<AgentNodeData, "state"> & Partial<Pick<AgentNodeData, "kind" | "stopFailure">>): AgentNodeData["state"] {
  return data.kind === "root" && data.stopFailure && data.state === "done" ? "err" : data.state;
}

export function stateMarkKind(state: AgentNodeData["state"]): StateMarkKind {
  return state === "active" ? "live" : state === "done" ? "done" : "err";
}

/**
 * The mark a face draws when its line can say "1 failed" beside it. The cross
 * is only for a turn that failed (owner's decision, 2026-11-12): Claude Code
 * counts every Bash command that exits non-zero as a failed call, so a finished
 * turn with failed calls is the common case, not a failure. It draws the
 * partial mark, done's tick with an amber dot, beside the count. A live card
 * keeps its ring: it is still at work, and the count says what has gone wrong
 * so far. CHANGED ON PURPOSE: from 2026-11-10 it drew the cross.
 */
export function markBesideFailures(mark: StateMarkKind, failed: number): StateMarkKind {
  return mark === "done" && failed > 0 ? "partial" : mark;
}

/**
 * THE MARK A SESSION OR AN AGENT WEARS, ON EVERY SURFACE THAT DRAWS ONE (owner's
 * critique, 2026-11-12): the card and its faces, the peek, the navigator, the
 * Sessions list and the command menu's rows, the Inspector's head. One session
 * that ended with a failed call drew one mark on the board and done's tick in
 * the list. The drawn state comes first, so a turn that stopped on an error is
 * the cross whatever its count; a finished one whose calls failed is the
 * partial mark (markBesideFailures). A list row passes its own drawn state and
 * its count, with no kind.
 */
export function sessionMark(data: Pick<AgentNodeData, "state"> & Partial<Pick<AgentNodeData, "kind" | "stopFailure" | "toolErrorCount">> & { interrupted?: unknown }): StateMarkKind {
  // A turn cut short has one call the interrupt itself aborted, which is not a
  // failed call to count beside Done: its word says what happened instead.
  if (data.interrupted && data.state === "done") return "done";
  return markBesideFailures(stateMarkKind(drawnState(data)), data.toolErrorCount ?? 0);
}

/** What the detail card says about its state, beside the mark (V4's Agent /
 *  Card): a sentence-case word and the glyph. One function so the card's head
 *  and the faces at a distance agree on which state a card is in: `mark` is the
 *  face's own stateMarkKind for the three states, and the hollow idle ring for
 *  a session that is Ready for its first prompt.
 *
 *  A session blocked on you is the one case the two differ, on purpose. On the
 *  detail card the word "Waiting" names the state, so Figma's single Waiting
 *  glyph (the alert triangle) REPLACES the state mark. On the zoomed-out face
 *  there is no word, so the alert triangle stands BESIDE the state mark (a
 *  permission prompt lands on a session that is still live and the reader needs
 *  both). The colour is the CSS's, from `data-tone`. */
export type CardStateTone = "active" | "done" | "partial" | "err" | "waiting" | "ready";
export interface CardState {
  tone: CardStateTone;
  word: string;
  /** The mark beside the word; the waiting tone draws the alert triangle. */
  mark: StateMarkKind | "alert";
  /** The turn was cut short (Claude Code's `Interrupt`): the word is
   *  "Interrupted" in the muted ink, over done's own mark. */
  interrupted?: true;
}

/**
 * A session that has started and not been given a prompt: no prompt, no call,
 * nothing asked of you and no job going. Its reducer state is `active`, but
 * nothing is at work, so the card says Ready, its row says "Ready for a first
 * prompt" and the list holds it in a Ready group of its own, all from this one
 * rule (SessionList.tsx buildRows). A root only: a subagent always has a task.
 */
export function neverPrompted(data: Pick<AgentNodeData, "kind" | "state" | "prompts" | "toolCount" | "waiting" | "job">): boolean {
  return data.kind === "root" && data.state === "active" && !data.waiting && !data.job
    && data.toolCount === 0 && data.prompts.length === 0;
}

export function cardState(data: Pick<AgentNodeData, "kind" | "state" | "stopFailure" | "waiting" | "prompts" | "toolCount" | "job"> & Partial<Pick<AgentNodeData, "interrupted">>): CardState {
  if (data.kind === "root" && isAlarming(data.waiting)) {
    return { tone: "waiting", word: t("board.card.stateWaiting"), mark: "alert" };
  }
  // Ready, not Working: the turn the reducer calls active has not begun. The
  // hollow ring the rail's row and the list's Ready group draw for it.
  if (neverPrompted(data)) return { tone: "ready", word: t("board.card.stateReady"), mark: "idle" };
  const shown = drawnState(data);
  const mark = stateMarkKind(shown);
  // A turn that was cut short is over (Claude Code fires no Stop for it), so it
  // is a done card, and says how it ended. Only a root's, and only while it is
  // over: a session that went on is working again.
  if (data.kind === "root" && data.interrupted && shown === "done") {
    return { tone: "done", word: t("board.card.stateInterrupted"), mark, interrupted: true };
  }
  return shown === "active" ? { tone: "active", word: t("board.card.stateWorking"), mark }
    : shown === "done" ? { tone: "done", word: t("board.card.stateDone"), mark }
    : { tone: "err", word: t("board.card.stateFailed"), mark };
}

/**
 * The status a card wears at a distance, and its hover says (owner's critique,
 * 2026-11-11): the card's mark and word, Working, Done, Waiting, Ready or
 * Failed. A finished card whose calls failed is the partial tone: the partial
 * mark and how many failed, in the warning's ink, never the cross
 * (markBesideFailures). The detail card's head puts Done before the count; a
 * face has room for the count alone. The mark tells the state by its shape as
 * well as its colour, so a face too narrow for the word still says it.
 */
export function faceStatus(
  data: Pick<AgentNodeData, "kind" | "state" | "stopFailure" | "waiting" | "prompts" | "toolCount" | "job" | "toolErrorCount"> & Partial<Pick<AgentNodeData, "interrupted">>,
  tr: TFunction = t,
): CardState {
  const state = cardState(data);
  if (state.mark === "alert" || state.mark === "idle" || state.interrupted) return state;
  return sessionMark(data) === "partial"
    ? { tone: "partial", word: tr("board.failedCount", { n: data.toolErrorCount ?? 0 }), mark: "partial" }
    : state;
}
