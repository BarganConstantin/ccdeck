// Event → graph reducer. Pure-ish: same events in any order = same end state.
//
// This file is the order an event is applied in. The seq guard first; then
// what every event does whoever it belongs to — the waiting block's clear, the
// session's heartbeat, the facts Codex restates on any payload; then the
// server's transcript scans, which stop there; then the hook events, each after
// `resolveOwner` has named the agent it belongs to. What each event does is
// written beside the state it changes:
//
//   graph-state.ts         the state, and the keys it is filed under
//   agent-attribution.ts   which agent an event belongs to; roots and subagents
//   parked-enrichment.ts   the server's scans that reach a session before its card
//   panel-launch.ts        the Command Panel launch that started a session
//   session-lifecycle.ts   SessionStart, prompts, Stop, StopFailure and SessionEnd
//   subagent-lifecycle.ts  SubagentStart and SubagentStop
//   tool-calls.ts          a call's start and outcome, and its history window
//   waiting-block.ts       Notification, and what clears the block it raises
//   transcript-events.ts   the server's transcript scans
//   board-sweeps.ts        the tick's sweeps and pruners, which no event drives
//
// The rest of the client imports what it reads of these from here.
import { recoverSession } from "./session-recovery";
import { linkCodexThread } from "./codex-thread-links";
import { extractModel } from "./payload-model";
import { claudeEffort } from "./payload-effort";
import { bumpAll, bumpSession, initialState, rootAgentId, subagentIdFor, type GraphState } from "./graph-state";
import { explicitSubagentKey, noteKeyedSubagent, resolveOwner } from "./agent-attribution";
import { adoptParkedEnrichment, parkEnrichment } from "./parked-enrichment";
import { adoptPanelLaunch } from "./panel-launch";
import { applySessionEndReason, applySessionStart, applyTurnEnd, applyUserPromptSubmit, clearInterrupted, clearStopFailure, noteSessionHeard } from "./session-lifecycle";
import { stopFailureOf } from "../server/stop-failure.mjs";
import { interruptOf } from "../server/interrupt.mjs";
import { payloadProvider } from "../server/provider-ids.mjs";
import { applySubagentStart, applySubagentStop } from "./subagent-lifecycle";
import { applyPreToolUse, applyToolOutcome, returnLentCalls } from "./tool-calls";
import {
  applyActivityObserved, applyContextObserved, applyJobObserved, applyModelObserved, applyOutputObserved, applySessionHolders,
  applySessionNamed, applySessionRecapped, applyUsageObserved, stampSessionFacts,
} from "./transcript-events";
import { applyCodexApprovalState, applyNotification, clearAnsweredWaiting } from "./waiting-block";
import type { HookEnvelope } from "./types";

// The board's state and the keys it is filed under are graph-state.ts's, where
// the modules this file applies events through can read them too. The rest of
// the client reads them from here, as it always has.
export { initialState, toolKey, type GraphState } from "./graph-state";
// And the tool-call history's public half, for the same readers.
export { findToolOnBoard, MAX_TOOLS_PER_AGENT, settlesInFlightCall, TOOL_BLOB_WINDOW } from "./tool-calls";
// And the sweeps, the pruners and the pause gate's note, for prune.ts, the tray
// and use-pause-gate.ts.
export {
  noteDroppedEvents, pruneDoneSessions, pruneOldAgents, STALE_SESSION_MS, sweepStaleSessions, sweepStaleTools,
  type ForgetSession,
} from "./board-sweeps";
// And how long a guess at the blocked call may be printed, for its tests.
export { BLOCK_GUESS_WINDOW_MS } from "./waiting-block";
// And the window a repeated prompt is one submission inside, for its tests.
export { PROMPT_REDELIVERY_WINDOW_MS } from "./redelivery";

import { applyBackgroundSnapshot, applyTaskEnd, applyWorkflowLaunch } from "./background-work";
import { taskNotice } from "./injected-prompt";

export function applyEvent(state: GraphState, env: HookEnvelope): GraphState {
  // `seq` is only monotonic *within one server process*. A restart re-derives
  // the counter by replaying events.jsonl, so after a log rotation or an
  // /api/clear the fresh counter can start far below the seq this tab already
  // saw — and the tab keeps its state (and the browser its Last-Event-ID)
  // across EventSource reconnects. A bare `seq <= lastSeq` guard therefore
  // dropped every live event from the new process and froze the canvas until
  // the counter organically climbed past the old value, which can take days.
  // The server stamps a per-boot `epoch`; a new one rebases the guard instead
  // of silencing the stream. Servers too old to stamp it send no epoch, and
  // those keep the plain monotonic behaviour.
  const epoch = env.epoch ?? null;
  if (epoch !== null && epoch !== state.seqEpoch) {
    state.seqEpoch = epoch;
    state.lastSeq = 0;
  } else if (env.seq <= state.lastSeq) {
    return state;
  }

  const p = env.payload ?? {};
  const now = env.receivedAt;
  const name = p.hook_event_name ?? "Unknown";

  if (name === "__clear") {
    // A new object, so identity alone already tells every memo to recompute —
    // but the counter carries on rather than restarting, because a memo that
    // cached at revision 7 must not be handed a fresh 0 and conclude nothing
    // has happened since.
    const revision = state.revision + 1;
    return { ...initialState(), lastSeq: env.seq, seqEpoch: state.seqEpoch, revision, epoch: revision };
  }

  // The deck's own record of what its Command Panel started (the server's
  // panel-provenance.mjs), which the panel reads from the deck when it needs
  // it. Not a session speaking, and nothing on the board changes.
  if (name === "__panel_launch") {
    state.lastSeq = env.seq;
    return state;
  }

  state.totalEvents += 1;
  state.lastSeq = env.seq;
  // An event writes to the agents of its own session and to no other, so only
  // that session's version moves (agentVersion). The two that link or recover
  // sessions, and an event naming no session, may touch more: everyone's moves.
  if (name === "CodexSessionRecovered" || name === "ClaudeSessionRecovered" || name === "CodexThreadLinked" || typeof p.session_id !== "string" || p.session_id === "") bumpAll(state);
  else bumpSession(state, p.session_id);

  if (name === "CodexSessionRecovered" || name === "ClaudeSessionRecovered") {
    recoverSession(state, p, now);
    return state;
  }

  if (name === "CodexThreadLinked") {
    linkCodexThread(state, p, now);
    return state;
  }

  const sessionId = p.session_id ?? "unknown";

  // Clear the waiting block here rather than adding a line to eight cases. A
  // badge that outlives the block is worse than no badge — it teaches the user
  // to distrust the one signal the deck exists to give — and a per-case list is
  // a list somebody forgets to extend the next time an event is added. This
  // also carries the whole idempotency story: a replayed log re-delivers every
  // notification, and each one is cleared again by whatever the session did
  // next, so a tab that opens mid-block ends up blocked and a tab that opens
  // after it was answered does not.
  //
  // WHOSE traffic it is decides it, not just what the event is called: a
  // subagent's tool call carries the root's session_id and used to land here as
  // the session "moving again", which erased the alarm while the human was still
  // being asked. `clearsWaiting` holds that rule.
  clearAnsweredWaiting(state, name, p, sessionId);

  // Note that we heard from this session, which is a different question from
  // what the event says. It runs above the branches on purpose: the transcript
  // scans return early, the switch below ignores several names outright, and
  // every one of them is still the session's id arriving from a process that is
  // running. Attribution is irrelevant for the same reason — a subagent's
  // PreToolUse proves the session is there as surely as the root's.
  //
  // Except a background job's file, which is not always the session talking:
  // Claude Code's supervisor writes `stopped` into it when it finds the process
  // gone, and hearing THAT would bring a session the stale sweep had rightly
  // settled back to life. A job that is really working fires hooks of its own.
  // Nor the deck's own count of the processes holding the session, which it
  // makes on a timer (session-holders.mjs).
  if (name !== "JobObserved" && name !== "SessionHolders") noteSessionHeard(state, sessionId, now);

  // Facts about the session that ride on whatever payload carries them. Above
  // the transcript scans on purpose: every one of those returns early, and two
  // of these three ride on them.
  stampSessionFacts(state, p, sessionId);

  // The server's transcript scans enrich the root and stop here: none of them
  // is the session's own traffic, so none is attributed to an owner, stamps a
  // provider or has a model read off it. See transcript-events.ts. One whose
  // session has no card yet waits for the card instead — parked-enrichment.ts.
  if (parkEnrichment(state, name, p, sessionId)) return state;
  switch (name) {
    case "ModelObserved": applyModelObserved(state, p, sessionId); return state;
    case "ContextObserved": applyContextObserved(state, p, sessionId); return state;
    case "SessionNamed": applySessionNamed(state, p, sessionId); return state;
    case "SessionRecapped": applySessionRecapped(state, p, sessionId); return state;
    case "ActivityObserved": applyActivityObserved(state, p, sessionId); return state;
    case "JobObserved": applyJobObserved(state, p, sessionId); return state;
    case "OutputObserved": applyOutputObserved(state, p, sessionId, now); return state;
    case "UsageObserved": applyUsageObserved(state, p, sessionId); return state;
    case "SessionHolders": applySessionHolders(state, p, sessionId); return state;
    // The Codex bridge lowering what it raised (waiting-block.ts). Not the
    // session's traffic either, and it makes no card.
    case "CodexApprovalState": applyCodexApprovalState(state, p, sessionId); return state;
  }

  const owner = resolveOwner(state, p, now);
  const liveRoot = state.agents.get(rootAgentId(sessionId));
  if (liveRoot && now >= (liveRoot.recoveryLiveAt ?? 0)) {
    liveRoot.recoveryLiveAt = now;
    liveRoot.restoredFromLog = undefined;
  }
  // The card exists now, if this event made it: what reached the session before
  // it lands first, so everything this event says, being newer, lands on top.
  // So does the Command Panel launch that started it, when the stage knew it
  // first (panel-launch.ts).
  adoptParkedEnrichment(state, sessionId);
  adoptPanelLaunch(state, sessionId);
  // A subagent naming itself on its own traffic settles, for the rest of the
  // session, that an event naming nobody is the root's — and the root takes
  // back what the stack lent its subagents before this said so. See
  // `keyedSubagents` in types.ts.
  if (noteKeyedSubagent(state, name, p, sessionId)) returnLentCalls(state, sessionId);

  // Stamp provider on first observation. Defaults to "claude" for legacy
  // events recorded before multi-provider support, and for a name this build
  // does not know; opencode and Copilot keep their own (provider-ids.mjs).
  if (!owner.provider) {
    owner.provider = payloadProvider(p);
  }

  if (owner.provider === "codex") {
    owner.childCount = [...state.agents.values()].filter(a => a.parentId === owner.id).length;
  }

  // Snapshot model whenever it shows up in the payload — we want the most
  // recent observation per owner since either CLI can switch models mid-session.
  // Only onto the agent the payload itself names, though: a payload naming
  // nobody carries the root's model (the CLI's, or the one pushEvent stamped),
  // and the stack handing it to a subagent does not make it the subagent's.
  const observedModel = extractModel(p);
  const namedKey = explicitSubagentKey(p);
  const named = namedKey ? subagentIdFor(sessionId, namedKey) : rootAgentId(sessionId);
  if (observedModel && owner.id === named) owner.model = observedModel;
  // The effort beside it, on the same terms: onto the agent the payload names,
  // and cleared by a tool event that no longer carries one (payload-effort.ts).
  const observedEffort = claudeEffort(name, p);
  if (observedEffort !== undefined && owner.id === named) owner.effort = observedEffort ?? undefined;

  // A tool call the ROOT made is the session working again, so a turn that
  // stopped on an error is behind it. Read off what the payload named, never
  // off the node the call is drawn on: a background subagent's own call names
  // it, and a Task working on does not run the failed turn again.
  if ((name === "PreToolUse" || name === "PostToolUse" || name === "PostToolUseFailure") && namedKey == null) {
    clearStopFailure(state.agents.get(rootAgentId(sessionId)), now);
    // Not the call the interrupt itself aborted (`is_interrupt`): that failure
    // is part of the same Esc, and it can land just after the Interrupt event.
    if (!(name === "PostToolUseFailure" && p.is_interrupt === true)) clearInterrupted(state.agents.get(rootAgentId(sessionId)), now);
  }

  switch (name) {
    case "SessionStart": applySessionStart(state, p, sessionId, now); break;
    case "UserPromptSubmit": {
      applyUserPromptSubmit(state, p, sessionId, now);
      const ended = typeof p.prompt === "string" ? taskNotice(p.prompt) : null;
      if (ended) applyTaskEnd(state, sessionId, ended, now);
      break;
    }
    case "PreToolUse": applyPreToolUse(state, p, sessionId, owner, now); break;
    case "PostToolUse":
    case "PostToolUseFailure":
      applyToolOutcome(state, p, name, sessionId, now);
      applyWorkflowLaunch(state, p, sessionId, now);
      break;
    case "SubagentStart": applySubagentStart(state, p, sessionId, now); break;
    case "SubagentStop": applySubagentStop(state, p, sessionId, now); break;
    // The two ways a turn ends, and what each says about how: a StopFailure
    // records why (stop-failure.mjs), a Stop that the turn finished.
    // A third, an interrupt (interrupt.mjs): Claude Code fires no Stop for
    // one, so this is the turn's end, and says it was cut short.
    case "Stop":
    case "StopFailure":
    case "Interrupt":
      applyTurnEnd(state, name, sessionId, now, { stopFailure: stopFailureOf(p, now), interrupted: interruptOf(p, now) });
      if (name === "Stop") applyBackgroundSnapshot(state, p, sessionId, now);
      break;
    case "SessionEnd":
      applyTurnEnd(state, name, sessionId, now);
      applySessionEndReason(state, p, sessionId, now);
      break;
    case "Notification": applyNotification(state, p, sessionId, now); break;
  }

  return state;
}
