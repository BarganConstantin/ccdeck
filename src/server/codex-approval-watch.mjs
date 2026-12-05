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
import { readCodexApprovalSignals } from './codex-approval-signal.mjs';

export const CODEX_APPROVAL_EVENT = 'CodexApprovalState';

/**
 * `store()` is the deck's data folder, `push(payload)` the pipeline, and
 * `sessionCwd(sid)` the session's folder when this deck draws it, else null.
 * Answers the tick: one call reads the folder once and pushes what changed.
 */
export function createCodexApprovalWatch({ store, push, sessionCwd, read = readCodexApprovalSignals }) {
  const shown = new Map();
  return async function tick(now = Date.now()) {
    let signals;
    try { signals = await read(store(), { now }); } catch { return; }
    for (const [sid, signal] of signals) {
      const prev = shown.get(sid);
      const cwd = prev?.cwd ?? sessionCwd(sid);
      if (cwd == null) continue;
      const kind = signal.pending?.kind ?? null;
      const since = kind && Number.isFinite(signal.pending.since) ? signal.pending.since : null;
      if (prev && prev.kind === kind && prev.since === since) continue;
      shown.set(sid, { cwd, kind, since });
      const base = { provider: 'codex', session_id: sid, cwd, approvals_relayed: true };
      // First sight, or the request it was waiting on is over: say so before
      // anything new goes up, so a second prompt is a block of its own.
      if (!prev || prev.kind) push({ hook_event_name: CODEX_APPROVAL_EVENT, ...base, approval_pending: null });
      if (kind) {
        push({
          hook_event_name: 'Notification', ...base,
          notification_type: kind === 'asked' ? 'agent_needs_input' : 'permission_prompt',
          message: '', waiting_held: true,
          ...(since != null ? { waiting_since: since } : {}),
        });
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
  };
}
