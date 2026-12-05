// Which Codex threads are stopped on a request only a person can answer, as
// the deck's own Codex bridge sees it — the one place where that is a fact
// rather than a guess.
//
// codex-approval.ts holds the reason the rollout can never say this: Codex
// writes no approval record to it, so an unanswered call there looks the same
// whether the session is blocked or busy. The bridge is different. When the
// terminal integration starts Codex (codex-interactive-engine.mjs), the native
// TUI talks JSON-RPC to an app-server the deck owns, through the deck's bridge,
// and an approval is a SERVER-TO-CLIENT REQUEST on that channel: it stays
// outstanding until the client answers it. "An approval request is
// outstanding" is therefore "the thread is waiting for its human", exactly,
// with nothing inferred.
//
// The method names are the app-server protocol's own
// (codex-rs/app-server-protocol/src/protocol/common.rs,
// `server_request_definitions!`). Three are approvals of an action, two are
// questions; the rest of the server's requests are machinery the client
// answers by itself (a dynamic tool call, a token refresh, an attestation) and
// are never a person's turn:
//
//   item/commandExecution/requestApproval   permission
//   item/fileChange/requestApproval         permission
//   item/permissions/requestApproval        permission
//   execCommandApproval                     permission (legacy API)
//   applyPatchApproval                      permission (legacy API)
//   item/tool/requestUserInput              asked, unless `isBlocking` is false
//   mcpServer/elicitation/request           asked
//
// A request stops being outstanding when the client answers it, when the
// server says it resolved it (`serverRequest/resolved`), when the turn it
// belongs to ends or a new one starts (the server aborts a thread's pending
// requests on a turn transition and does not always announce it), when the
// thread closes or goes idle, and when the backend goes away.
//
// The bridge runs inside the terminal wrapper, a process of its own, so what it
// knows travels to the deck as a small file: one per wrapper, named by its pid,
// in `<deck data>/codex-approvals/`, rewritten whenever the answer changes and
// touched on a heartbeat while the wrapper lives. The deck reads the directory
// on its rollout tick (codex-approval-watch.mjs) and ignores a file whose
// wrapper is gone or whose heartbeat stopped, so a wrapper that is killed
// outright cannot leave a session looking blocked for longer than `STALE_MS`.
//
// Copied with the terminal integration (codex-terminal.mjs), so it imports
// nothing outside that copy list.
import { mkdir, readdir, readFile, stat, unlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomic } from './atomic-write.mjs';

export const CODEX_APPROVAL_DIR = 'codex-approvals';
/** How often a live wrapper touches its file, and how old a file may be before
 *  the deck stops believing it. Three missed beats, so a busy event loop or a
 *  slow disk is not mistaken for a dead wrapper. */
export const HEARTBEAT_MS = 20_000;
export const STALE_MS = 60_000;

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const PERMISSION_METHODS = new Set([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  'execCommandApproval',
  'applyPatchApproval',
]);
const MAX_THREADS = 64;

/** `permission`, `asked`, or null for a request that is not a person's turn. */
export function codexApprovalKind(method, params) {
  if (PERMISSION_METHODS.has(method)) return 'permission';
  // A non-blocking question lets the turn carry on without an answer.
  if (method === 'item/tool/requestUserInput') return params?.isBlocking === false ? null : 'asked';
  if (method === 'mcpServer/elicitation/request') return 'asked';
  return null;
}

// v2 requests name the thread `threadId`; the legacy two `conversationId`.
const threadOf = params => {
  const id = params?.threadId ?? params?.conversationId;
  return typeof id === 'string' && UUID.test(id) ? id : null;
};
// JSON-RPC ids may be numbers or strings, and 1 and "1" are different requests.
const keyOf = id => JSON.stringify(id ?? null);

/**
 * The state machine, fed every message the bridge relays. Pure apart from the
 * clock it stamps a request with; `onChange` hears the whole answer whenever
 * it changes — `[{ id, pending: null | { kind, since } }]`, one entry for each
 * thread the bridge relays or holds a request for.
 */
export function createCodexApprovalTracker(onChange = () => {}, { now = Date.now } = {}) {
  const pending = new Map();
  const threads = new Set();
  let last = '[]';
  const snapshot = () => {
    const byThread = new Map([...threads].map(id => [id, null]));
    for (const r of pending.values()) {
      const held = byThread.get(r.threadId);
      // Two at once on one thread: the earliest decides how long it has waited,
      // and an approval outranks a question, as the card has room for one.
      byThread.set(r.threadId, held
        ? { kind: held.kind === 'permission' || r.kind === 'permission' ? 'permission' : 'asked', since: Math.min(held.since, r.since) }
        : { kind: r.kind, since: r.since });
    }
    return [...byThread].slice(0, MAX_THREADS).map(([id, p]) => ({ id, pending: p }));
  };
  const changed = () => {
    const next = snapshot(), text = JSON.stringify(next);
    if (text !== last) { last = text; onChange(next); }
  };
  const drop = test => {
    let hit = false;
    for (const [key, r] of pending) if (test(r, key)) { pending.delete(key); hit = true; }
    return hit;
  };
  return {
    /** A thread the TUI started, resumed or forked through the bridge. */
    noteThread(id) {
      if (typeof id !== 'string' || !UUID.test(id) || threads.has(id)) return;
      threads.add(id); changed();
    },
    /** A message on its way from the app-server to the TUI. */
    fromServer(message) {
      const p = message?.params;
      if (message?.method && message.id !== undefined) {
        const kind = codexApprovalKind(message.method, p);
        const threadId = kind ? threadOf(p) : null;
        if (!threadId) return;
        pending.set(keyOf(message.id), { threadId, turnId: typeof p.turnId === 'string' ? p.turnId : null, kind, since: now() });
        changed();
        return;
      }
      const threadId = typeof p?.threadId === 'string' ? p.threadId : null;
      let hit = false;
      if (message?.method === 'serverRequest/resolved') hit = pending.delete(keyOf(p?.requestId));
      else if (message?.method === 'turn/completed') hit = drop(r => r.threadId === threadId);
      // A new turn aborts what the last one left pending; a request carrying
      // this turn's id arrived after the start and is still live.
      else if (message?.method === 'turn/started') hit = drop(r => r.threadId === threadId && r.turnId !== (p?.turn?.id ?? null));
      else if (message?.method === 'thread/closed') {
        hit = drop(r => r.threadId === threadId);
        if (threads.delete(threadId)) hit = true;
      } else if (message?.method === 'thread/status/changed' && p?.status?.type && p.status.type !== 'active') {
        hit = drop(r => r.threadId === threadId);
      }
      if (hit) changed();
    },
    /** A message on its way from the TUI to the app-server: a response is the
     *  person's answer. */
    fromClient(message) {
      if (message && !message.method && message.id !== undefined && pending.delete(keyOf(message.id))) changed();
    },
    /** The backend went away, and every request it held went with it. */
    clear() { if (pending.size) { pending.clear(); changed(); } },
    /** The session is over: nothing pending, nothing relayed. */
    close() { pending.clear(); threads.clear(); changed(); },
    snapshot,
  };
}

/**
 * The wrapper's half: the file the deck reads. Writes are serialised and
 * coalesced, so a burst of changes lands as the newest answer; every failure
 * is swallowed, because a deck that cannot see a prompt is the status quo and
 * a Codex session that dies over it is not.
 */
export function createCodexApprovalSignal(store, { pid = process.pid, heartbeatMs = HEARTBEAT_MS } = {}) {
  const dir = join(store, CODEX_APPROVAL_DIR), file = join(dir, `${pid}.json`);
  let latest = null, writing = null, written = false, closed = false, beat = null;
  const kick = () => {
    if (writing) return;
    writing = (async () => {
      while (latest && !closed) {
        const threads = latest; latest = null;
        try {
          await mkdir(dir, { recursive: true, mode: 0o700 });
          await writeFileAtomic(file, JSON.stringify({ version: 1, pid, threads }) + '\n');
          written = true;
        } catch { /* unseen by the deck, never fatal to Codex */ }
      }
    })().finally(() => { writing = null; if (latest && !closed) kick(); });
  };
  return {
    file,
    update(threads) {
      if (closed) return;
      latest = threads;
      kick();
      if (!beat) {
        beat = setInterval(() => { if (written) { const t = new Date(); utimes(file, t, t).catch(() => {}); } }, heartbeatMs);
        beat.unref?.();
      }
    },
    async close() {
      closed = true; clearInterval(beat);
      while (writing) await writing;
      if (written) await unlink(file).catch(() => {});
    },
  };
}

export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

const pendingOf = value => {
  if (value == null || typeof value !== 'object') return null;
  if (value.kind !== 'permission' && value.kind !== 'asked') return null;
  return { kind: value.kind, since: Number.isFinite(value.since) ? value.since : null };
};

/**
 * The deck's half: every thread a live wrapper relays, and what it is waiting
 * on. A thread two wrappers both name (one TUI closing as another resumes it)
 * is waiting if either says so.
 */
export async function readCodexApprovalSignals(store, { now = Date.now(), staleMs = STALE_MS, isAlive = pidAlive } = {}) {
  const out = new Map();
  const dir = join(store, CODEX_APPROVAL_DIR);
  let names;
  try { names = await readdir(dir); } catch { return out; }
  for (const name of names) {
    const match = /^([1-9]\d{0,9})\.json$/.exec(name);
    if (!match) continue;
    const pid = Number(match[1]);
    let data;
    try {
      const path = join(dir, name), st = await stat(path);
      if (!st.isFile() || st.size > 64 * 1024 || now - st.mtimeMs > staleMs) continue;
      data = JSON.parse(await readFile(path, 'utf8'));
    } catch { continue; }
    if (data?.version !== 1 || data.pid !== pid || !Array.isArray(data.threads) || pid < 2 || !isAlive(pid)) continue;
    for (const thread of data.threads.slice(0, MAX_THREADS)) {
      if (typeof thread?.id !== 'string' || !UUID.test(thread.id)) continue;
      const pending = pendingOf(thread.pending), held = out.get(thread.id)?.pending ?? null;
      out.set(thread.id, { pending: held && pending ? {
        kind: held.kind === 'permission' || pending.kind === 'permission' ? 'permission' : 'asked',
        since: held.since == null ? pending.since : pending.since == null ? held.since : Math.min(held.since, pending.since),
      } : held ?? pending });
    }
  }
  return out;
}
