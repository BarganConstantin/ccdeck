// The sessions a deck is watching, as one row each, for `ccdeck sessions`
// (#2183) — the question somebody on SSH asks first: which of my agents is
// waiting on me?
//
// The canvas answers it from src/web/reducer.ts, which folds every event into a
// graph of agents, tool calls and subagents. None of that is needed to say
// which sessions exist and which one is blocked, and none of it can be imported
// here: it is TypeScript bundled for the browser. So this is a small fold over
// the same ring, and THE WAITING RULE IS A MIRROR of src/web/waiting-block.ts —
// the same three `notification_type` kinds, the same events that leave a block
// standing, the same rule for whose traffic clears one — written twice because
// it has to be, the way block-notify.mjs mirrors sound.ts.
// session-summary-mirror.test.ts runs both over the same events and fails the
// day they disagree.
//
// Pure: envelopes in, rows out. The route that serves it is in index.mjs.

import { payloadProvider } from "./provider-ids.mjs";

/** How long a session may be silent before it is taken to be gone — the
 *  canvas's own STALE_SESSION_MS (src/web/board-sweeps.ts), for its reasons:
 *  long enough for a permission prompt left standing through a meeting, short
 *  enough that this morning's closed terminals stop being listed as running. */
export const STALE_SESSION_MS = 90 * 60_000;

/** The `notification_type` values that raise a block, as the chore each one is
 *  — waitingKind in waiting-block.ts. */
export function waitingKind(notificationType) {
  if (notificationType === "permission_prompt") return "permission";
  if (notificationType === "agent_needs_input") return "asked";
  if (notificationType === "idle_prompt") return "idle";
  return null;
}

/** Events that are not evidence the session moved, and leave a block standing
 *  — WAITING_KEEPERS in waiting-block.ts, which says why each one is here. */
export const WAITING_KEEPERS = new Set([
  "Notification", "ModelObserved", "ContextObserved", "UsageObserved",
  "SessionNamed", "SessionRecapped", "OutputObserved", "ActivityObserved", "JobObserved", "SessionHolders",
  "CodexApprovalState",
]);

/** HELD_CLEARERS in waiting-block.ts: all that takes down the Codex bridge's
 *  exact block besides the bridge itself. */
const HELD_CLEARERS = new Set(["Stop", "StopFailure", "SessionEnd"]);

/** The transcript scans: enrichment the server reads off a session's files,
 *  never the session's own traffic — the reducer's early returns, which stamp
 *  no provider and prove nothing about whether the session is alive. */
const SCANS = new Set([...WAITING_KEEPERS].filter(n => n !== "Notification"));
// Same session budget as parked-enrichment.ts; scans never grow a second ring.
const PENDING_ENRICHMENT_MAX = 256;

/** Two copies of one event inside this are the wire talking twice —
 *  HOOK_REDELIVERY_WINDOW_MS and PROMPT_REDELIVERY_WINDOW_MS in
 *  src/web/redelivery.ts, which are the same number on purpose. */
const REDELIVERY_MS = 2_000;

/** Whose traffic an event is: the subagent it names, or null for the root's —
 *  explicitSubagentKey in agent-attribution.ts. */
function subagentKeyOf(p) {
  if (p.agent_id) return p.agent_id;
  if (p.parent_tool_use_id) return p.parent_tool_use_id;
  return null;
}

/** Is this event evidence the human dealt with `w`? clearsWaiting in
 *  waiting-block.ts: any traffic falsifies an idle block; a permission prompt
 *  or a question is answered only by the root's own traffic or by the very
 *  subagent that asked. */
function clearsWaiting(w, p, name) {
  if (w.held) return HELD_CLEARERS.has(name) && subagentKeyOf(p) == null;
  if (w.kind === "idle") return true;
  const key = subagentKeyOf(p);
  if (key == null) return true;
  return w.subagent != null && w.subagent === key;
}

/**
 * Is this event evidence the human answered `block` — the block a held
 * notification is about (block-notify.mjs, #2050)? The canvas's whole rule in
 * one call: the transcript scans and the notification itself leave it
 * standing (WAITING_KEEPERS), the Codex bridge's exact block comes down on the
 * bridge's own word or the turn ending, and anything else is weighed by
 * `clearsWaiting` — so a sibling subagent's tool call does not answer a prompt
 * the root or another subagent raised (#361).
 */
export function answersBlock(block, p) {
  if (!block || !p || typeof p !== "object") return false;
  const name = p.hook_event_name ?? "Unknown";
  if (name === "CodexApprovalState") return !!block.held && !p.approval_pending;
  if (WAITING_KEEPERS.has(name)) return false;
  return clearsWaiting(block, p, name);
}

/** The newest call still in flight on a session, whose payload names who is
 *  asking — blockedCall in waiting-block.ts, minus the canvas's owner lookup:
 *  the payload's own key is what that function reads in the end. */
function newestInFlight(s) {
  let newest = null;
  for (const c of s.inFlight.values()) if (!newest || c.at > newest.at) newest = c;
  return newest;
}

function blankSession(id, at) {
  return {
    id, provider: null, cwd: null, name: null, model: null,
    startedAt: at, lastEventAt: at, recoveryLiveAt: null,
    turn: "idle", turnSince: at, closed: false, waiting: null, openedAt: null,
    prompts: [], lastTurnEndAt: null,
    // For the Sessions list's groups (rank() in SessionList.tsx).
    stopFailure: false, interrupted: false, toolCount: 0, toolErrors: 0, job: null,
    inFlight: new Map(),
  };
}

function enrichSummary(s, p, name) {
  if (!s.cwd && typeof p.cwd === "string" && p.cwd) s.cwd = p.cwd;
  if (typeof p.model === "string" && p.model && !subagentKeyOf(p)) s.model = p.model;
  if (name === "SessionNamed") nameSummary(s, p);
}

/** The session's name as its card and rail row say it (sessionDisplay in
 *  session-display.ts): the provider's name, the one Claude Code prints under
 *  its prompt, over the title. Each is kept until an event says it again, as applySessionNamed in
 *  transcript-events.ts keeps them, so a pass carrying only one wipes neither. */
function nameSummary(s, p) {
  const said = v => (typeof v === "string" ? v.trim() : "");
  const named = said(p.sessionName);
  if (named) s.providerSessionName = named;
  // The reader's own name from the deck (POST /api/session-name): a string sets
  // it, null clears it — applySessionNamed in transcript-events.ts. The
  // provider's name is drawn whenever there is one, the deck's stands in.
  const deck = "deckName" in p;
  if (deck) { const typed = said(p.deckName); if (typed) s.deckName = typed; else delete s.deckName; }
  if (named || deck) s.sessionName = s.providerSessionName || s.deckName || "";
  if (said(p.sessionTitle)) s.sessionTitle = said(p.sessionTitle);
  s.name = s.sessionName || s.sessionTitle || s.name;
}

/** Scanned facts can wait for a session, but cannot give it a provider, a
 *  lifecycle or a start time. Only traffic or active recovery establishes it. */
function establishSession(sessions, pending, id, at) {
  const s = Object.assign(blankSession(id, at), pending.get(id));
  pending.delete(id);
  sessions.set(id, s);
  return s;
}

/** A prompt, filed in time order unless it is a copy of one already filed —
 *  recordPrompt in redelivery.ts. Only the newest is ever read, as evidence. */
function recordPrompt(s, at, text) {
  for (let i = s.prompts.length - 1; i >= 0; i--) {
    const prev = s.prompts[i];
    if (prev.at < at - REDELIVERY_MS) break;
    if (prev.text === text && prev.at <= at + REDELIVERY_MS) return;
  }
  let i = s.prompts.length;
  while (i > 0 && s.prompts[i - 1].at > at) i--;
  s.prompts.splice(i, 0, { at, text });
}

/** The submissions Claude Code makes on the user's behalf, which are not
 *  anything a person typed — TASK_NOTIFICATION and AGENT_MESSAGE in
 *  src/web/injected-prompt.ts, copied as they are (injectedPrompt there). */
const TASK_NOTIFICATION = /^\s*<task-notification>([\s\S]*?)<\/task-notification>/;
const AGENT_MESSAGE = /^\s*(?:[^<\n]{0,120}\bsent a message\b[^<\n]{0,80}:\s*)?<(agent-message|teammate-message|cross-session-message)((?:\s+[\w-]+="[^"]*")*)\s*>/;
const isInjected = text => TASK_NOTIFICATION.test(text) || AGENT_MESSAGE.test(text);

/** PROMPT_MAX_CHARS in src/web/session-note.ts. */
const TASK_MAX_CHARS = 160;

/** What the session was last asked, as the Sessions list says it under the
 *  name: the newest prompt a person typed (lastTypedPrompt in
 *  rail-row-copy.ts, a later copy winning a tie), cut to its first line
 *  (promptLine in session-note.ts). Null when nothing was typed. */
export function sessionTask(prompts) {
  let newest = null;
  for (const p of prompts) if (!isInjected(p.text) && (!newest || p.at >= newest.at)) newest = p;
  if (!newest) return null;
  const first = newest.text.split("\n").map(l => l.trim()).find(Boolean) ?? "";
  const line = first.replace(/\s+/g, " ");
  if (!line) return null;
  return line.length > TASK_MAX_CHARS ? line.slice(0, TASK_MAX_CHARS - 1).trimEnd() + "…" : line;
}

/** A background job's words, each on one line and cut as the task is: only
 *  the ones it has. Claude Code's classifier wrote them (claude-jobs.mjs). */
function jobWords(job) {
  const out = {};
  for (const k of ["detail", "needs", "result"]) {
    const line = typeof job[k] === "string" ? job[k].replace(/\s+/g, " ").trim() : "";
    if (line) out[k] = line.length > TASK_MAX_CHARS ? line.slice(0, TASK_MAX_CHARS - 1).trimEnd() + "…" : line;
  }
  return out;
}

/**
 * `Stop`, `StopFailure` or `SessionEnd`: the root's turn is over — applyTurnEnd in
 * session-lifecycle.ts, the parts of it a row can show.
 *
 * Refused whole when it is out of order (a boundary older than the prompt that
 * opened the turn now running) or a copy of the ending already recorded, for
 * the reducer's reason (#1022): a replayed `Stop` landing in the next turn
 * would call a working session "your turn". And the calls it settles are the
 * ROOT's only, and none on Codex: a background subagent outlives the turn that
 * dispatched it, and its call — and a permission prompt that call raises — is
 * still running after the root's `Stop`.
 */
function endTurn(s, name, at) {
  const newest = s.prompts[s.prompts.length - 1];
  const evidenceAt = newest && newest.at > s.startedAt ? newest.at : s.startedAt;
  if (at < evidenceAt) return;
  if (s.lastTurnEndAt != null && evidenceAt > s.lastTurnEndAt && at <= s.lastTurnEndAt + REDELIVERY_MS) return;
  s.turn = "idle"; s.turnSince = at;
  s.lastTurnEndAt = at;
  s.openedAt = null;
  if (s.provider !== "codex") {
    for (const [id, call] of s.inFlight) if (call.key == null) s.inFlight.delete(id);
  }
  if (name === "SessionEnd") s.closed = true;
}

/**
 * The deck's recovery scan, which finds a session already running when it
 * starts — recoverSession in session-recovery.ts. Not the session's traffic:
 * it leaves a standing block standing (after a restart the replay has put the
 * session's prompt back up, and the scan arrives every second and a half),
 * and a snapshot older than the session's own newest event says nothing.
 */
function recover(sessions, pending, p, at) {
  const id = p.session_id;
  if ((p.provider !== "codex" && p.provider !== "claude") || typeof id !== "string" || !id) return;
  const s = sessions.get(id);
  if (s?.provider && s.provider !== p.provider) return;
  if (s && Number.isFinite(p.snapshot_observed_at) && (s.recoveryLiveAt ?? s.lastEventAt ?? 0) >= p.snapshot_observed_at) return;
  if (p.recovery_active === false) {
    if (s) endTurn(s, p.recovery_session_closed === true ? "SessionEnd" : "Stop", at);
    return;
  }
  const r = s ?? establishSession(sessions, pending, id, at);
  r.recoveryLiveAt ??= s?.lastEventAt ?? 0;
  r.provider = p.provider;
  r.closed = false;
  if (r.turn !== "working") { r.turn = "working"; r.turnSince = at; }
  r.lastEventAt = at;
  if (!r.cwd && typeof p.cwd === "string" && p.cwd) r.cwd = p.cwd;
  if (typeof p.model === "string" && p.model) r.model = p.model;
  if (!s && Number.isFinite(p.turn_started_at) && p.turn_started_at <= at) r.startedAt = p.turn_started_at;
  if (typeof p.prompt === "string" && p.prompt && r.prompts.at(-1)?.text !== p.prompt) r.prompts.push({ at, text: p.prompt });
}

/**
 * Every session in the ring, folded.
 *
 * `envelopes` are the ring's own `{ seq, receivedAt, payload }`, oldest first.
 * Each row says what the session is doing in one word:
 *
 *   waiting   a permission prompt or a question is standing — the alarm the
 *             topbar chip counts (isAlarming in ambient-counts.ts)
 *   working   a turn is running
 *   idle      the turn ended and the input box is waiting, which is not an
 *             alarm (#348) but is "your turn"
 *   ended     SessionEnd, or nothing heard for STALE_SESSION_MS
 */
export function summarizeSessions(envelopes, { now = Date.now(), staleMs = STALE_SESSION_MS, withBlock = false } = {}) {
  let sessions = new Map();
  const pending = new Map();
  for (const env of Array.isArray(envelopes) ? envelopes : []) {
    const p = env?.payload;
    if (!p || typeof p !== "object") continue;
    const name = p.hook_event_name ?? "Unknown";
    // POST /api/clear wipes the canvas with this; it wipes the list too.
    if (name === "__clear") { sessions = new Map(); pending.clear(); continue; }
    const at = Number(env.receivedAt) || now;
    if (name === "ClaudeSessionRecovered" || name === "CodexSessionRecovered") { recover(sessions, pending, p, at); continue; }
    const id = typeof p.session_id === "string" && p.session_id ? p.session_id : null;
    if (!id) continue;
    let s = sessions.get(id);
    if (!s && SCANS.has(name)) {
      const facts = pending.get(id) ?? { cwd: null, model: null, name: null };
      enrichSummary(facts, p, name);
      pending.delete(id);
      pending.set(id, facts);
      if (pending.size > PENDING_ENRICHMENT_MAX) pending.delete(pending.keys().next().value);
      continue;
    }
    if (!s) s = establishSession(sessions, pending, id, at);
    // A Codex child thread named by its parent: a session of its own, and
    // nothing the human did — linkCodexThread, which returns before any block
    // is read.
    if (name === "CodexThreadLinked") { if (p.provider === "codex") s.provider ??= "codex"; continue; }

    if (!WAITING_KEEPERS.has(name) && s.waiting && clearsWaiting(s.waiting, p, name)) s.waiting = null;
    // A background job's file is not always the session talking — see the
    // reducer's note at noteSessionHeard.
    if (name !== "JobObserved" && name !== "SessionHolders" && at > s.lastEventAt) s.lastEventAt = at;
    if (!SCANS.has(name)) {
      // The provider, from the session's first own event; a scan stamps none.
      // Missing or unknown is Claude, as the reducer reads it (provider-ids.mjs).
      s.provider ??= payloadProvider(p);
      if (at >= (s.recoveryLiveAt ?? 0)) s.recoveryLiveAt = at;
    }
    enrichSummary(s, p, name);

    switch (name) {
      case "SessionStart":
        s.closed = false;
        // The earliest beginning heard of, as applySessionStart keeps it.
        s.startedAt = Math.min(s.startedAt, at);
        if (s.turn !== "working") { s.turn = "idle"; s.turnSince = at; }
        // The board reads a start (a resume, a re-attached terminal) as a
        // session at work until its turn ends or an idle notice comes
        // (applySessionStart), not after a compaction. `turn` stays idle for
        // the rows older clients read; `openedAt` says the rest.
        // A start heard late, behind the turn end or prompt after it, opens nothing.
        if (p.source !== "compact" && at >= (s.lastTurnEndAt ?? 0) && !(s.prompts.at(-1)?.at > at)) s.openedAt = at;
        break;
      case "UserPromptSubmit": {
        s.closed = false;
        s.turn = "working"; s.turnSince = at; s.stopFailure = false; s.interrupted = false; s.openedAt = null;
        const text = typeof p.prompt === "string" ? p.prompt : typeof p.message === "string" ? p.message : "";
        if (text) recordPrompt(s, at, text);
        break;
      }
      case "Stop":
      case "StopFailure":
      case "SessionEnd":
        endTurn(s, name, at);
        if (name === "StopFailure") s.stopFailure = true;
        if (name !== "SessionEnd") s.interrupted = false;
        break;
      // A turn cut short fires no Stop (interrupt.mjs): it ends here, and stays
      // "Interrupted" until the session does anything again.
      case "Interrupt":
        endTurn(s, name, at);
        s.interrupted = true;
        break;
      case "PreToolUse":
        if (p.tool_use_id) s.inFlight.set(p.tool_use_id, { at, key: subagentKeyOf(p), tool: p.tool_name ?? null });
        if (!subagentKeyOf(p)) s.toolCount++;
        if (s.turn !== "working") { s.turn = "working"; s.turnSince = at; }
        s.openedAt = null;
        s.interrupted = false;
        break;
      case "PostToolUse":
      case "PostToolUseFailure":
        if (p.tool_use_id) s.inFlight.delete(p.tool_use_id);
        if (name === "PostToolUseFailure" && !subagentKeyOf(p)) s.toolErrors++;
        break;
      // Claude Code's background job line (null once the job is gone): its
      // state, and the words the GUI's row says for it — what it is doing,
      // what it is stuck on, what it got done — for `ccdeck tui`'s strip.
      case "JobObserved":
        s.job = p.job && typeof p.job.state === "string" ? { state: p.job.state, ...jobWords(p.job) } : null;
        break;
      case "Notification": {
        const kind = waitingKind(p.notification_type);
        if (!kind) break;
        const message = typeof p.message === "string" ? p.message : "";
        // The Codex bridge's exact block and its own clock (applyNotification).
        const held = p.waiting_held === true;
        const since = held && Number.isFinite(p.waiting_since) && p.waiting_since <= at ? p.waiting_since : at;
        const prev = s.waiting;
        if (prev && prev.kind === kind && prev.message === message && !!prev.held === held) {
          prev.since = Math.min(prev.since, since);
          break;
        }
        const block = { kind, message, since, subagent: null, tool: null, ...(held ? { held: true } : {}) };
        if (kind === "permission") {
          const call = newestInFlight(s);
          if (call?.key) block.subagent = call.key;
          // BLOCK_GUESS_WINDOW_MS: only a call that started moments before the
          // prompt is printed as the thing being asked about.
          if (call?.tool && at - call.at <= 30_000 && call.at <= at) block.tool = call.tool;
        }
        s.waiting = block;
        break;
      }
      // The bridge lowering the block it raised (applyCodexApprovalState).
      case "CodexApprovalState":
        if (!p.approval_pending && s.waiting?.held) s.waiting = null;
        break;
      default:
        break;
    }
  }

  const rows = [];
  for (const s of sessions.values()) {
    const gone = s.closed || now - s.lastEventAt > staleMs;
    const alarm = !gone && s.waiting && s.waiting.kind !== "idle";
    const state = gone ? "ended" : alarm ? "waiting" : s.turn === "working" && !s.waiting ? "working" : "idle";
    const since = state === "waiting" ? s.waiting.since
      : state === "idle" && s.waiting ? Math.min(s.waiting.since, s.turnSince)
      : state === "ended" ? s.lastEventAt
      : s.turnSince;
    const task = sessionTask(s.prompts);
    rows.push({
      id: s.id,
      provider: s.provider ?? "claude",
      cwd: s.cwd,
      project: s.cwd ? s.cwd.split(/[\\/]/).filter(Boolean).pop() ?? s.cwd : null,
      name: s.name,
      // Only when somebody typed something: a row without one is as it was.
      ...(task ? { task } : null),
      model: s.model,
      state,
      since,
      startedAt: s.startedAt,
      lastEventAt: s.lastEventAt,
      waiting: gone || !s.waiting ? null : { kind: s.waiting.kind, message: s.waiting.message, since: s.waiting.since, tool: s.waiting.tool },
      // What the Sessions list ranks by. `background` is an approximation: the
      // distinct subagents with a call still running, where the board counts
      // subagents and workflows by their own start and stop.
      turnEndedAt: state === "working" || state === "waiting" ? null : s.lastTurnEndAt ?? s.turnSince,
      // When the current turn began: the newest prompt, as the GUI's turnStartedAt.
      turnStartedAt: s.prompts.at(-1)?.at ?? s.startedAt,
      // Known to be closed (SessionEnd), which the Done cap spends first.
      closed: s.closed === true,
      neverPrompted: !gone && s.prompts.length === 0 && s.toolCount === 0 && !s.waiting && !s.job,
      // Started again (a resume) and not prompted, at work or ended since: the
      // board's Working (the Sessions list in the terminal reads it). A session
      // never prompted is Ready either way, and its row keeps its shape.
      ...(state === "idle" && !s.waiting && s.openedAt && (s.prompts.length > 0 || s.toolCount > 0) ? { openedAt: s.openedAt } : null),
      toolErrorCount: s.toolErrors,
      stopFailure: s.stopFailure,
      ...(s.interrupted ? { interrupted: true } : null),
      job: s.job,
      background: new Set([...s.inFlight.values()].map(c => c.key).filter(Boolean)).size,
      // The block as the fold holds it, with who asked (`subagent`) and whether
      // the Codex bridge raised it (`held`): what `answersBlock` weighs. Only
      // for the notifier, which asks for it; the route's rows stay as they were.
      ...(withBlock ? { block: gone || !s.waiting ? null : { ...s.waiting } } : {}),
    });
  }
  // The ones waiting on a human first, longest-blocked first — the order the
  // topbar's own click visits them (blockedSessions) — then running, then the
  // idle and the ended, most recently heard first.
  const rank = { waiting: 0, working: 1, idle: 2, ended: 3 };
  return rows.sort((a, b) => rank[a.state] - rank[b.state]
    || (a.state === "waiting" ? a.since - b.since : b.lastEventAt - a.lastEventAt));
}
