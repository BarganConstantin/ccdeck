// The deck's half of the Codex bridge's approval signal: what the terminal
// wrappers say about their threads (codex-approval-signal.mjs), turned into
// events the rest of the deck already understands.
//
// A thread that starts waiting is announced as the `Notification` a Claude
// prompt arrives as — `permission_prompt` for an approval, `agent_needs_input`
// for a question — so everything that listens for one hears it with no code
// of its own: the reducer's waiting block, the tab's chime, the closed deck's
// desktop notification (block-notify.mjs), the fleet's status counts
// (session-counts.mjs) and `ccdeck sessions` (session-summary.mjs). It carries
// `waiting_held`, which makes the block exact rather than an edge (waiting-block.ts),
// and no message: the bridge has no sentence of its own, and every surface has
// a translated one for a block without.
//
// A thread that stops waiting, or that no live wrapper names any more, is a
// `CodexApprovalState` with nothing pending, which takes the held block down.
// It also says whether the session is relayed at all, for the card's
// approvals caveat (codex-approval.ts).
//
// SAID AGAIN, QUIETLY. A prompt still standing is announced again with
// `waiting_repeat`, which every chime and notice stays quiet for, and which
// changes nothing on a board that still shows it:
//   - every `RESTATE_MS`, so a block taken down by something other than the
//     bridge — the stale-session sweep, a Stop that crossed the request — comes
//     back while the wrapper still holds the request;
//   - when a page joins (`restate`), as the ring may have evicted the first
//     announcement before that page's replay could carry it;
//   - when a prompt this watcher already announced reappears after a gap —
//     a wrapper that stalled past its heartbeat and came back. The same
//     (kind, since) is the same prompt, and it has been said once.
//
// A DECK THAT SLEPT is not told every wrapper died. When the gap since the last
// tick is longer than `STALE_MS`, the wrappers slept too, and their next touch
// is up to a heartbeat away; for that long a file's age is no evidence, and
// only a gone pid drops a thread.
//
// Read on the rollout watcher's tick, after the rollouts themselves, so a call
// line written just before its approval request reaches the board first and
// the block can name it, as a Claude block names the call its PreToolUse
// announced.
//
// Only sessions this deck already draws: `sessionCwd` answers for a thread the
// rollout watcher holds a cursor for inside this deck's workspace, and nothing
// else. A session is followed until its wrapper stops naming it — through a
// swept cursor, too — so the event that lowers a block always comes.
//
// The events are broadcast and never written to the event log. The files are
// the record: a deck that restarts re-reads them, while a logged "waiting"
// replayed after the wrapper answered or died would stand with nothing left to
// take it down.
import { HEARTBEAT_MS, STALE_MS, readCodexApprovalSignals, sweepCodexApprovalLeftovers } from './codex-approval-signal.mjs';

export const CODEX_APPROVAL_EVENT = 'CodexApprovalState';
/** How often a prompt still standing is said again. */
export const RESTATE_MS = 2 * 60_000;
/** How often the folder is cleared of what dead wrappers left. */
const SWEEP_MS = 5 * 60_000;
/** The prompts remembered as said, one per session, oldest forgotten first. */
const MAX_TOLD = 256;

/**
 * `store()` is the deck's data folder, `push(payload)` the pipeline, and
 * `sessionCwd(sid)` the session's folder when this deck draws it, else null.
 * Answers the tick: one call reads the folder once and pushes what changed.
 * `tick.restate()` says every standing prompt again, for a page that joined.
 */
export function createCodexApprovalWatch({
  store, push, sessionCwd, read = readCodexApprovalSignals, sweep = sweepCodexApprovalLeftovers, restateMs = RESTATE_MS,
}) {
  /** sid -> { cwd, kind, since, statedAt } for every thread a live wrapper names. */
  const shown = new Map();
  /** sid -> `${kind}:${since}`, the last prompt announced out loud. */
  const told = new Map();
  let lastTick = null, graceUntil = -Infinity, sweptAt = -Infinity;

  const raise = (sid, entry, now, repeat) => {
    entry.statedAt = now;
    push({
      hook_event_name: 'Notification', provider: 'codex', session_id: sid, cwd: entry.cwd, approvals_relayed: true,
      notification_type: entry.kind === 'asked' ? 'agent_needs_input' : 'permission_prompt',
      message: '', waiting_held: true,
      ...(entry.since != null ? { waiting_since: entry.since } : {}),
      ...(repeat ? { waiting_repeat: true } : {}),
    });
  };

  async function tick(now = Date.now()) {
    if (lastTick != null && now - lastTick > STALE_MS) graceUntil = now + HEARTBEAT_MS;
    lastTick = now;
    const grace = now < graceUntil;
    if (!grace && now - sweptAt >= SWEEP_MS) {
      sweptAt = now;
      try { await sweep(store(), { now }); } catch { /* housekeeping only */ }
    }
    let signals;
    try { signals = await read(store(), grace ? { now, staleMs: Infinity } : { now }); } catch { return; }
    for (const [sid, signal] of signals) {
      const prev = shown.get(sid);
      const cwd = prev?.cwd ?? sessionCwd(sid);
      if (cwd == null) continue;
      const kind = signal.pending?.kind ?? null;
      const since = kind && Number.isFinite(signal.pending.since) ? signal.pending.since : null;
      if (prev && prev.kind === kind && prev.since === since) {
        if (kind && now - prev.statedAt >= restateMs) raise(sid, prev, now, true);
        continue;
      }
      const entry = { cwd, kind, since, statedAt: now };
      shown.set(sid, entry);
      // First sight, or the request it was waiting on is over: say so before
      // anything new goes up, so a second prompt is a block of its own.
      if (!prev || prev.kind) {
        push({ hook_event_name: CODEX_APPROVAL_EVENT, provider: 'codex', session_id: sid, cwd, approvals_relayed: true, approval_pending: null });
      }
      if (kind) {
        const key = `${kind}:${since}`;
        const repeat = told.get(sid) === key;
        told.delete(sid);
        told.set(sid, key);
        while (told.size > MAX_TOLD) told.delete(told.keys().next().value);
        raise(sid, entry, now, repeat);
      }
    }
    // A thread no live wrapper names: its TUI closed, or its wrapper died and
    // the heartbeat ran out. Whatever it was waiting on is gone with it.
    for (const [sid, prev] of shown) {
      if (signals.has(sid)) continue;
      shown.delete(sid);
      push({
        hook_event_name: CODEX_APPROVAL_EVENT, provider: 'codex', session_id: sid, cwd: prev.cwd,
        approvals_relayed: false, approval_pending: null,
      });
    }
  }

  tick.restate = (now = Date.now()) => {
    for (const [sid, entry] of shown) if (entry.kind) raise(sid, entry, now, true);
  };
  return tick;
}
