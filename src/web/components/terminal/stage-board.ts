// What the board knows, put in the shapes the stage draws — the session on it,
// the asks under it, the projects the New session popover offers.
//
// THE STAGE NEVER READS THE GRAPH. TerminalStage is handed what to show
// (StageShow) and the keys bar is handed its asks as plain data; this module is
// the one place a board agent becomes those, so the rules — which wait counts,
// which call the header names, what the end bar says — are pure functions the
// suite can call, not lines inside a component that would be copied the day a
// second view needed them.
//
// THE BOARD'S OWN WORDS. The header's sentence is the face's: waiting only for
// the two kinds the topbar counts (isAlarming), the open call named the way the
// card's bubbles name it (FACE_WORDS), the name the face prints (the root's
// label). Nothing here is worded twice. The session's hue (sessionHue) still
// rides along, though the cluster wears none and the stage paints none since
// V4 top-10 #1.
import { terminalSessionId } from "../../canvas-session";
import { isRemoteRowId } from "../../device-groups";
import { isAlarming, type BlockedSession } from "../../ambient-counts";
import { t } from "../../i18n";
import { SEP } from "../../cluster-header";
import { distinctIdTail } from "../../session-id-tail";
import { FACE_WORDS } from "../../board-navigator";
import { lastTypedPrompt, sameWords, sessionNames, sessionTask } from "../../rail-row-copy";
import { typedPrompts } from "../../injected-prompt";
import { contextFill } from "../../context-figure";
import { faceSignal } from "../../node-face";
import { shortAgo } from "../../relative-time";
import { sessionHue } from "../../session-hue";
import { renameFacts } from "../../session-rename";
import { backgroundAgents, backgroundWorkflowRows } from "../../live-activity";
import { sessionSpend } from "../../board-usage";
import { isEventOnly } from "../../../server/provider-ids.mjs";
import type { StageTarget } from "../../stage-shell";
import type { AgentNodeData } from "../../types";
import type { AsksView as RunView } from "../../use-asks";
import type { AsksView as BarAsks, ArrivalView } from "./KeysBar";
import {
  agentName,
  folderName,
  projectChoices,
  stageStatusFrom,
  waitedFor,
  type BoardFacts,
  type ProjectChoice,
} from "./stage-model";
import type { StageShow } from "./TerminalStage";
import type { FullFact, FullState } from "../../full-sessions";
import { terminalDevice } from "../../terminal-typed";
import { terminalTitle } from "../../shell-titles";
import { remotePaneFacts } from "../../remote-panes";
import { isHeldMessage, waitingHeadline, waitingSubject } from "../../waiting-subject";

/** The longest prompt a state card quotes before it cuts it. A card line is
 *  one line at the stage's measure; the whole prompt is in the pane. */
const PROMPT_MAX = 160;

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** One line of a prompt: its first line, cut to the card's measure. */
function promptLine(text: string | undefined | null): string | null {
  const line = (text ?? "").split("\n").find(l => l.trim() !== "")?.trim() ?? "";
  return line ? cut(line, PROMPT_MAX) : null;
}

/** The session's subagents on the board. */
function subagentsOf(agents: Iterable<AgentNodeData>, sessionId: string): AgentNodeData[] {
  const out: AgentNodeData[] = [];
  for (const a of agents) if (a.sessionId === sessionId && a.kind === "subagent") out.push(a);
  return out;
}

/**
 * What the header's sentence is built from: the root's state, its alarming
 * wait, the call it has open, how many of its subagents are running.
 */
export function boardFactsFor(root: AgentNodeData, subagents: readonly AgentNodeData[]): BoardFacts {
  const w = root.waiting;
  let tool: BoardFacts["tool"] = null;
  if (root.state === "active") {
    for (let i = root.tools.length - 1; i >= 0; i--) {
      const t = root.tools[i];
      if (t.endedAt != null) continue;
      const said = FACE_WORDS.describeCall(t);
      tool = { name: said.name, subject: said.subject ?? null, startedAt: t.startedAt };
      break;
    }
  }
  return {
    closedAt: root.closedAt ?? null,
    waiting: w && isAlarming(w)
      ? {
        since: w.since, ...(w.tool?.name ? { tool: w.tool.name } : {}), ...(w.tool?.preview ? { detail: w.tool.preview } : {}),
        // Another session's message held for Deliver or Deny: Chat reads the screen for it.
        ...(w.kind === "permission" && isHeldMessage(w.message) ? { held: true } : {}),
      }
      : null,
    active: root.state === "active",
    tool,
    subagentsLive: subagents.filter(s => s.state === "active").length,
    background: backgroundAgents(root, subagents).length,
    backgroundWorkflows: backgroundWorkflowRows(root).length,
    lastTurnEndAt: root.lastTurnEndAt ?? null,
    // Nothing asked of it yet: a session the deck has just started, waiting
    // for its first prompt. A finished turn is something asked, even one a
    // `!` shell line started, which leaves no prompt behind.
    fresh: root.prompts.length === 0 && !root.firstPrompt && root.lastTurnEndAt == null,
    yourTurn: w?.kind === "idle",
  };
}

/** How full the session's context window is: what the Inspector's Context tab
 *  prints, from the same function, so the chip and the tab cannot disagree. */
export function contextUseOf(root: AgentNodeData): { used: number; window: number } {
  const { used, limit } = contextFill(root);
  return { used, window: limit };
}

/** The session's spend for the stage, or nothing when there is none to say. */
function spendOf(agents: ReadonlyMap<string, AgentNodeData>, root: AgentNodeData): { spend?: number } {
  if (isEventOnly(root.provider)) return {};
  const spend = sessionSpend(root, agents.values());
  return spend > 0 ? { spend } : {};
}

/** How much of a task follows a shared title on stage before it is cut. */
const STAGE_TASK_CHARS = 32;

const cutTask = (task: string) =>
  task.length > STAGE_TASK_CHARS ? `${task.slice(0, STAGE_TASK_CHARS - 1).trimEnd()}…` : task;

/**
 * The session's name on stage: its title, as every surface names it
 * (rail-row-copy.ts sessionNames). Two sessions on the board of one title are
 * told apart by their task, cut short ("api · Fix login"); only when the tasks
 * read alike too, by as much of the id's tail as it takes ("api · c450").
 */
export function stageNameOf(root: AgentNodeData, agents: ReadonlyMap<string, AgentNodeData>): string {
  const { title } = sessionNames(root);
  const twins = [...agents.values()].filter(a =>
    a.kind !== "subagent" && a.sessionId !== root.sessionId && sameWords(sessionNames(a).title, title));
  if (!twins.length) return title;
  const task = cutTask(sessionTask(root));
  const alike = twins.filter(a => sameWords(cutTask(sessionTask(a)), task));
  if (task && !alike.length) return `${title}${SEP}${task}`;
  return `${title}${SEP}${distinctIdTail(root.sessionId, alike.map(a => a.sessionId))}`;
}

/**
 * What the board knows of the session `sessionId`, for the stage's full
 * screen (FullSessions): its name as every list says it, and what it is
 * doing — working (background work counts: ending it would stop that),
 * waiting (a permission or a question), idle (its turn is over, or nothing
 * was asked of it yet), else unknown. Null for a session the board does not
 * have; a session the board has as ended is unknown, not idle, since the host
 * still runs it.
 */
export function fullFactFor(agents: ReadonlyMap<string, AgentNodeData>, sessionId: string, now: number): FullFact | null {
  const root = agents.get(terminalSessionId(agents, sessionId));
  if (!root || root.kind === "subagent") return null;
  const status = stageStatusFrom(boardFactsFor(root, subagentsOf(agents.values(), root.sessionId)), now);
  const state: FullState = status.state === "waiting" ? "waiting"
    : status.state === "working" || status.background ? "working"
    : status.state === "idle" || status.state === "ready" ? "idle" : "unknown";
  return { name: stageNameOf(root, agents), state };
}

export function shellName(key: string, cwd: string): string {
  // The name the reader gave it (shell-titles.ts) comes before what it is.
  const given = terminalTitle(key);
  if (given) return given;
  const device = terminalDevice(key);
  return device ? t("board.stage.shell.device", { device }) : t("board.stage.shell.title", { folder: folderName(cwd) });
}

/**
 * What the stage shows for `target`, from the board at `now`. A session the
 * board has lost — swept, removed — is still shown by id, with no sentence the
 * board cannot back: the pane is the truth about it then.
 */
export function stageShowFor(
  target: StageTarget | null,
  agents: ReadonlyMap<string, AgentNodeData>,
  now: number,
): StageShow {
  if (!target || target.kind === "empty") return { kind: "empty" };
  if (target.kind === "launch") {
    return {
      kind: "launch", agent: target.agent, cwd: target.cwd, hue: sessionHue(target.key), key: target.key,
      // A plain terminal is named for what it is and where: "Terminal · api",
      // or "SSH · home" for one the Devices dialog opened to reach a device.
      name: target.agent === "shell" ? shellName(target.key, target.cwd) : folderName(target.cwd),
      ...(target.options ? { options: target.options } : {}),
    };
  }
  const id = terminalSessionId(agents, target.id);
  const launch = target.launch ? { launch: target.launch } : {};
  const saved = id === target.id ? target.history : undefined;
  const resume = saved && target.resumeSaved ? { resumeSaved: target.resumeSaved } : {};
  const root = agents.get(id);
  // A session on another machine is never on this board: its name, device and
  // provider come from the devices store, or from what this browser last saw.
  const remote = !root && isRemoteRowId(id) ? remotePaneFacts(id) : null;
  if (remote) {
    return {
      kind: "session",
      session: {
        ref: { sessionId: id, provider: remote.provider, cwd: remote.cwd },
        name: t("board.stage.remote.name", { name: remote.name, device: remote.device }), hue: sessionHue(id),
        model: remote.model, status: { state: "none", phrase: "" },
        context: { prompt: null, fact: `${agentName(remote.provider)} · ${remote.device}${remote.cwd ? ` · ${remote.cwd}` : ""}` },
      },
      ...launch,
      // A row of that device's History: the one resume its pane may start
      // there, as a saved session's on this machine.
      ...resume,
    };
  }
  if (!root) {
    return {
      kind: "session",
      session: {
        ref: { sessionId: id, provider: saved?.provider ?? "claude", cwd: saved?.cwd ?? "", ...(saved ? { saved: true } : {}) },
        name: saved?.title ?? id.slice(0, 8), hue: sessionHue(id), status: { state: "none", phrase: "" },
        ...(target.launch ? { launched: true } : {}),
      },
      ...launch,
      ...resume,
    };
  }
  const subs = subagentsOf(agents.values(), id);
  const facts = boardFactsFor(root, subs);
  const background = backgroundAgents(root, subs);
  const backgroundWorkflows = backgroundWorkflowRows(root);
  // The board's provider, opencode and Copilot included: the pane draws their
  // own card for those and asks the engine nothing (use-terminal-session.ts).
  const provider = root.provider ?? "claude";
  // What a person last typed: a background task's notice is not a prompt.
  const lastPrompt = lastTypedPrompt(root);
  const signal = faceSignal(root, undefined, FACE_WORDS);
  const fact = [
    facts.subagentsLive ? t("board.stage.subagentsWorking", { count: facts.subagentsLive }) : null,
    root.closedAt != null ? t("board.stage.phrase.endedAgo", { ago: shortAgo(now - root.closedAt) }) : null,
    `${agentName(provider)}${root.cwd ? ` · ${root.cwd}` : ""}`,
  ].filter(Boolean).join(" · ");
  return {
    kind: "session",
    session: {
      ref: { sessionId: id, provider, cwd: saved?.cwd ?? root.cwd ?? "", ...(saved ? { saved: true } : {}) },
      name: stageNameOf(root, agents),
      hue: sessionHue(id),
      model: root.model ?? null,
      effort: root.effort ?? null,
      status: stageStatusFrom(facts, now),
      // The Inspector's Context tab reads the same two numbers (contextFill).
      contextUse: contextUseOf(root),
      // The session's spend, as its row in the Sessions list sums it: Chat's
      // Session details. None where the deck has no tokens to price (opencode,
      // Copilot) or nothing was spent yet: never a zero.
      ...spendOf(agents, root),
      promptCount: typedPrompts(root.prompts).length,
      // When the turn now running began, as the Sessions list counts it: Chat's working row counts from it.
      turnStartedAt: root.prompts.at(-1)?.at ?? root.startedAt,
      // Still running once its turn is over: Chat's live row (live-activity.ts).
      ...(background.length ? { background } : {}),
      ...(backgroundWorkflows.length ? { backgroundWorkflows } : {}),
      // Every event the board hears for the session moves it: Chat asks soon after.
      ...(root.lastEventAt != null ? { heardAt: root.lastEventAt } : {}),
      // While the pane attaches: what the face says the session is doing, or
      // failing that, what it was last asked.
      ghostLine: signal?.long ?? promptLine(lastPrompt),
      context: { prompt: promptLine(lastPrompt), fact },
      endedAgo: root.closedAt != null ? shortAgo(now - root.closedAt) : null,
      // A launch of this panel's, which the board keeps for the session's life
      // (panel-launch.ts), or the one the stage has just moved off.
      ...(root.panelLaunch != null || target.launch ? { launched: true } : {}),
      // The header's Rename, for the session as the board knows it (#101).
      rename: renameFacts(root),
      // Two live Claude processes or more write this conversation.
      ...(root.sharedBy ? { sharedBy: root.sharedBy } : {}),
    },
    ...launch,
    ...resume,
  };
}

/**
 * The keys bar's half of an asks run (use-asks.ts's view): the
 * "1 of 2" (the bar counts from zero), the answered session's name, and the
 * next ask with how long it has waited — or null when there is no run.
 */
export function barAsks(view: RunView, waiting: readonly BlockedSession[], now: number): BarAsks | null {
  if (view.track.length === 0) return null;
  let next: BarAsks["next"] = null;
  if (view.next) {
    const w = waiting.find(s => s.id === view.next!.id);
    next = {
      name: view.next.label,
      waited: w ? waitedFor(now - w.waiting.since) : "",
      tool: w?.waiting.tool?.name ?? null,
    };
  }
  return {
    position: view.position ? { index: view.position.index - 1, total: view.position.total } : null,
    resumed: view.resumed?.label ?? null,
    next,
    clear: view.clear,
  };
}

/** The session the empty Workspace pane names when someone is waiting, with
 *  what it asks and how long it has waited (Figma, "Empty workspace, someone
 *  waits"): the oldest waiting, as W and N take it. */
export interface WaitingCard {
  id: string;
  name: string;
  /** "6m 42s". */
  waited: string;
  /** What it asks, in a sentence: "Allow this command?". */
  ask: string;
  /** The call it is about, in mono: "npm test -- rate-limit". Null when the
   *  block names none. */
  command: string | null;
}

/** The sentence a block asks. The Bash tool is "this command"; another tool is
 *  named; a question or an idle prompt is said as what it is. */
export function askSentence(w: BlockedSession["waiting"]): string {
  // The one rule every surface shares: the alert, the Sessions row, the queue,
  // the notification and the Decision card say the same.
  return waitingHeadline(w);
}

/** The waiting card for the oldest blocked session, or null when none waits. */
export function waitingCardFor(waiting: readonly BlockedSession[], now: number): WaitingCard | null {
  const first = waiting[0];
  if (!first) return null;
  return {
    id: first.id,
    // Another machine's session says which machine: "Fix the login · studio".
    name: isRemoteRowId(first.id) ? first.name ?? first.label : first.label,
    waited: waitedFor(now - first.waiting.since),
    ask: askSentence(first.waiting),
    // A question's words are in the sentence; only a call is shown as a line.
    command: waitingSubject(first.waiting).kind === "permission" ? first.waiting.tool?.preview || null : null,
  };
}

/** The one-line note for an ask that arrived with no run going. */
export function barArrival(view: RunView, waiting: readonly BlockedSession[]): ArrivalView | null {
  const a = view.arrival;
  if (!a) return null;
  const w = waiting.find(s => s.id === a.id);
  return { name: a.label, tool: w?.waiting.tool?.name ?? null };
}

/** The projects the New session popover offers: every folder a root on the
 *  board ran in, most recently heard from first, the stage's own leading. */
export function boardProjects(agents: Iterable<AgentNodeData>, currentCwd?: string | null): ProjectChoice[] {
  const seen = [];
  for (const a of agents) {
    if (a.kind !== "root" || !a.cwd) continue;
    seen.push({ cwd: a.cwd, hue: sessionHue(a.sessionId), at: a.lastEventAt ?? a.startedAt });
  }
  return projectChoices(seen, currentCwd);
}

/** `elapsed` prints "11ms" for a call under a second, which differs on every
 *  millisecond: a signature built from it never settles, and the store that
 *  reads it twice per commit loops (React #185). Under a second is one value. */
const whole = (seconds: string | undefined): string => (seconds?.endsWith("ms") ? "<1s" : seconds ?? "");

/**
 * Every time-dependent word the stage draws, as one string: each session's
 * sentence ("working 12s", "idle · last turn 5m ago", "ended 2m ago"), and how
 * long each blocked session has waited. StageShell renders when this changes
 * rather than on a clock, so a deck with nothing moving renders nothing and a
 * working session renders once a second, which is what its seconds need.
 */
export function stageTimeSignature(
  agents: ReadonlyMap<string, AgentNodeData>,
  waiting: readonly BlockedSession[],
  now: number,
): string {
  const parts: string[] = [];
  const all = [...agents.values()];
  for (const a of all) {
    if (a.kind !== "root") continue;
    const s = stageStatusFrom(boardFactsFor(a, subagentsOf(all, a.sessionId)), now);
    parts.push(`${a.id}|${s.state}|${s.phrase}|${s.emphasis ?? ""}|${s.arg ?? ""}|${whole(s.seconds)}|${a.closedAt != null ? shortAgo(now - a.closedAt) : ""}`);
  }
  for (const w of waiting) parts.push(`${w.id}|${waitedFor(now - w.waiting.since)}`);
  return parts.join("\n");
}
