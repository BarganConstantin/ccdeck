// Append-only, local metadata. Never stores raw command arguments or tool outputs.
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { deckDataDir } from './deck-home.mjs';
import { writeFileAtomic } from './atomic-write.mjs';
import { buildToolAuditReport } from './tool-audit-report.mjs';
import { buildSkillReport } from './tool-audit-skills.mjs';
import { auditOperations } from './tool-audit-operations.mjs';
import { stopError } from './stop-failure.mjs';
import { isEventOnly } from './provider-ids.mjs';
const DAY = 86400000;
const digest = text => createHash('sha256').update(text).digest('hex');
const date = t => new Date(t).toISOString().slice(0, 10);
const validMeta = m => m?.v === 1 && /^[a-f0-9-]{36}$/.test(m.deviceId ?? '') && /^[a-f0-9-]{36}$/.test(m.epoch ?? '') && [30, 60, 90].includes(m.retentionDays) && Number.isFinite(m.startedAt);
// Skill activity (#2181) keeps a skill's name, the session and the project folder's
// name beside the call. Arguments and full paths stay out, as for every other tool.
const skillName = value => { const name = typeof value === 'string' ? value.trim().replace(/^\//, '') : ''; return /^[^\s<>]{1,150}$/.test(name) ? name : null; };
const folder = cwd => typeof cwd === 'string' ? cwd.replace(/^file:\/\//, '').split(/[\\/]/).filter(Boolean).at(-1)?.slice(0, 150) ?? null : null;
const skillUse = (name, origin, session, cwd, subagent) => ({ skill: name, origin, session, project: folder(cwd), subagent: !!subagent });
// Where a turn's time went: a Claude Code turn runs from UserPromptSubmit to its Stop
// or StopFailure, and every hook names the prompt it serves, a subagent's included, so
// each tool call is filed under its turn. Codex rollouts name no prompt and stay out.
const promptKey = raw => typeof raw.prompt_id === 'string' && raw.prompt_id && raw.prompt_id.length <= 256 ? `claude|${raw.session_id}|${raw.prompt_id}` : null;
// Claude Code's own time for a call, which leaves out the approval prompt and the
// PreToolUse hooks; the rest of the call's span is one or the other.
const runMs = ms => typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms <= 7 * DAY ? Math.round(ms) : null;

export function createToolAudit({ dir, now = Date.now, runReport = workerReport } = {}) {
  let meta, readyPromise, serial = Promise.resolve(), pending = [], timer, storageOk = true, dropped = 0, reportFlight = null, prunedDay = null;
  // A session's turn question has a flight of its own, one per session: it must never
  // make the range report (Tool activity) answer busy, nor wait for it.
  const turnFlights = new Map();
  // The last arguments each session typed a command with, as a digest held in memory:
  // the same command again with the same arguments is a repeat, such as a /loop tick.
  const lastArgs = new Map();
  // Each session's calls still running, and whether a permission prompt came up while
  // they did: that is what tells a wait for approval from hooks starting the tool.
  const running = new Map();
  // The prompt each session began last, in memory only: the journal files a turn under a
  // digest of device, epoch, session and prompt together, so a session's turn can be
  // found only by hashing the key the same way. Never written, never answered.
  // `floor` is the earliest time a journal file can hold the turn's rows, so the worker
  // reads those files and no others (null: unknown, read them all).
  const latestTurn = new Map();
  const enqueue = fn => { const task = serial.then(fn); serial = task.catch(() => {}); return task; };
  const ready = () => {
    if (readyPromise) return readyPromise;
    const attempt = (async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      try { meta = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8')); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (meta && !validMeta(meta)) throw new Error('Unreadable tool history settings');
      if (!meta) { meta = { v: 1, deviceId: randomUUID(), epoch: randomUUID(), retentionDays: 90, startedAt: now(), skillsSince: now(), turnsSince: now() }; await saveMeta(); }
      // A journal from before skills were counted: its Skill calls never named the skill.
      if (!Number.isFinite(meta.skillsSince)) { meta.skillsSince = now(); await saveMeta(); }
      // Nor did it hold turns, so the split of the time starts here.
      if (!Number.isFinite(meta.turnsSince)) { meta.turnsSince = now(); await saveMeta(); }
      await prune();
    })();
    readyPromise = attempt;
    void attempt.catch(() => {
      if (readyPromise !== attempt) return;
      readyPromise = null;
      // A failed migration or prune may have populated meta already. The
      // retry must read disk again, never reuse that partial initialization.
      meta = undefined;
    });
    return attempt;
  };
  const saveMeta = () => writeFileAtomic(join(dir, 'settings.json'), JSON.stringify(meta));
  const files = async () => (await readdir(dir)).filter(n => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort();
  const prune = async () => {
    const floor = date(now() - (meta.retentionDays - 1) * DAY);
    for (const file of await files()) if (file.slice(0, 10) < floor) await unlink(join(dir, file));
  };
  const flush = async () => {
    if (timer) { clearTimeout(timer); timer = null; }
    await ready();
    if (prunedDay !== date(now())) { await prune(); prunedDay = date(now()); }
    const batch = pending.splice(0);
    if (!batch.length) return;
    const days = new Map();
    for (const row of batch) { const d = date(row.t); if (!days.has(d)) days.set(d, []); days.get(d).push(row); }
    for (const [d, rows] of days) {
      try {
        await appendFile(join(dir, `${d}.jsonl`), rows.map(row => JSON.stringify({ ...row, id: digest(`${meta.deviceId}|${meta.epoch}|${row.id}`),
          ...(row.turn ? { turn: digest(`${meta.deviceId}|${meta.epoch}|${row.turn}`) } : {}) })).join('\n') + '\n', { mode: 0o600 });
        storageOk = true;
      } catch { storageOk = false; dropped += rows.length; }
    }
  };
  const inventory = async () => {
    await prune();
    const journal = await Promise.all((await files()).map(async name => ({ path: join(dir, name), size: (await stat(join(dir, name))).size })));
    return { journal, bytes: journal.reduce((n, f) => n + f.size, 0) + (await stat(join(dir, 'settings.json'))).size };
  };
  const measured = (at, t) => Number.isFinite(at) && at >= t - 7 * DAY && at <= t + 60000 ? at : null;
  const queue = row => {
    if (pending.length >= 25000) { dropped++; return; }
    pending.push(row);
    if (!timer) { timer = setTimeout(() => { void enqueue(flush).catch(() => { storageOk = false; }); }, 1000); timer.unref?.(); }
  };
  // A slash command a person typed, as Claude Code expanded it (UserPromptExpansion).
  const typed = (raw, opts) => {
    const name = raw.expansion_type === 'slash_command' ? skillName(raw.command_name) : null;
    if (!name || typeof raw.session_id !== 'string' || raw.session_id.length > 256) return;
    const key = `${raw.session_id}|${name}`, args = digest(String(raw.command_args ?? ''));
    const repeat = lastArgs.get(key) === args;
    lastArgs.delete(key); lastArgs.set(key, args);
    if (lastArgs.size > 2000) lastArgs.delete(lastArgs.keys().next().value);
    const t = now(), at = opts.receivedAt ?? t;
    // Every deck on this device hears the same hook; the prompt id lets them write one row.
    const prompt = typeof raw.prompt_id === 'string' && raw.prompt_id.length <= 256 ? raw.prompt_id : String(Math.round(at / 5000));
    queue({ id: `claude|${raw.session_id}|${prompt}|${name}`, provider: 'claude', kind: 'skill', t, at: measured(at, t), clock: 'hook',
      ...skillUse(name, 'typed', raw.session_id, raw.cwd, typeof raw.agent_id === 'string' && raw.agent_id), repeat });
  };
  // A turn's two ends. A second Stop for one prompt (a Stop hook sent Claude back to
  // work) is a later end of the same turn, and the report keeps the latest.
  const turn = (raw, opts) => {
    const key = promptKey(raw);
    if (!key) return;
    const t = now(), at = opts.receivedAt ?? t, start = raw.hook_event_name === 'UserPromptSubmit';
    if (start) noteLatest(raw.session_id, key, t);
    queue({ id: key, provider: 'claude', kind: start ? 'turn' : 'turn-end', t, at: measured(at, t), clock: 'hook',
      ...(start ? {} : { stop: raw.hook_event_name === 'Stop' ? 'done' : stopError(raw) }) });
  };
  const noteLatest = (session, key, floor) => {
    latestTurn.delete(session); latestTurn.set(session, { key, floor: Number.isFinite(floor) ? floor : null });
    if (latestTurn.size > 500) latestTurn.delete(latestTurn.keys().next().value);
  };
  const calls = session => {
    let held = running.get(session);
    if (!held) { running.set(session, held = new Map()); if (running.size > 500) running.delete(running.keys().next().value); }
    return held;
  };
  return {
    async start() { await ready(); },
    observe(raw, source, opts = {}) {
      // Tool and Skill activity count Claude Code's and Codex's calls, and
      // every row is filed under one of those two. An opencode or Copilot call
      // is neither, so it is left out rather than added to Claude's numbers.
      if (isEventOnly(raw?.provider)) return;
      // The boot replay writes nothing, but it tells a restarted deck which prompt each
      // session began last, so the Time tab can find that turn again (memory only).
      if (opts.replay && source === 'hook' && raw?.hook_event_name === 'UserPromptSubmit' && raw.provider !== 'codex' && typeof raw.session_id === 'string' && raw.session_id.length <= 256) {
        const key = promptKey(raw);
        if (key) noteLatest(raw.session_id, key, Number.isFinite(opts.receivedAt) ? opts.receivedAt - 3600000 : null);
        return;
      }
      if (opts.replay || !['hook', 'codex'].includes(source)) return;
      if (raw?.hook_event_name === 'UserPromptExpansion' && source === 'hook') return typed(raw, opts);
      const claudeHook = source === 'hook' && raw?.provider !== 'codex' && typeof raw?.session_id === 'string' && raw.session_id.length <= 256;
      if (claudeHook && ['UserPromptSubmit', 'Stop', 'StopFailure'].includes(raw.hook_event_name)) return turn(raw, opts);
      if (claudeHook && raw.hook_event_name === 'Notification' && raw.notification_type === 'permission_prompt') {
        const held = running.get(raw.session_id);
        for (const id of held?.keys() ?? []) held.set(id, true);
        return;
      }
      const kind = raw?.hook_event_name === 'PreToolUse' ? 'start' : ['PostToolUse', 'PostToolUseFailure'].includes(raw?.hook_event_name) ? 'end' : null;
      if (!kind || typeof raw.session_id !== 'string' || typeof raw.tool_use_id !== 'string' || raw.session_id.length > 256 || raw.tool_use_id.length > 256) return;
      const provider = raw.provider === 'codex' || source === 'codex' ? 'codex' : 'claude';
      const t = now();
      const clock = provider === 'codex' ? 'rollout' : 'hook';
      const at = provider === 'codex' ? opts.toolAuditAt : (opts.receivedAt ?? t);
      const row = { id: `${provider}|${raw.session_id}|${raw.tool_use_id}`, provider, kind, t, at: measured(at, t), clock };
      if (kind === 'start') {
        Object.assign(row, auditOperations(raw.tool_name, raw.tool_input));
        const name = provider === 'claude' && raw.tool_name === 'Skill' ? skillName(raw.tool_input?.skill) : null;
        if (name) Object.assign(row, skillUse(name, 'agent', raw.session_id, raw.cwd, typeof raw.agent_id === 'string' && raw.agent_id));
        if (claudeHook) {
          const key = promptKey(raw);
          if (key) { row.turn = key; if (!latestTurn.has(raw.session_id)) noteLatest(raw.session_id, key, t - DAY); }
          const held = calls(raw.session_id);
          held.set(raw.tool_use_id, false);
          if (held.size > 200) held.delete(held.keys().next().value);
        }
      } else {
        row.failed = kind === 'end' && raw.hook_event_name === 'PostToolUseFailure';
        if (claudeHook) {
          const ms = runMs(raw.duration_ms), held = running.get(raw.session_id);
          if (ms !== null) row.ms = ms;
          if (held?.get(raw.tool_use_id)) row.asked = true;
          held?.delete(raw.tool_use_id);
        }
      }
      queue(row);
    },
    /** A Codex skill read off a rollout: `key` names the turn and skill, so a
     *  forked rollout's copy of its parent's turns lands on the same row. */
    observeSkill({ key, name, origin, session, cwd, subagent, at }) {
      name = skillName(name);
      if (!name || !['typed', 'detected'].includes(origin) || typeof key !== 'string' || key.length > 512 || typeof session !== 'string' || session.length > 256) return;
      const t = now();
      queue({ id: `codex|${key}`, provider: 'codex', kind: 'skill', t, at: measured(at, t), clock: 'rollout', ...skillUse(name, origin, session, cwd, subagent), repeat: false });
    },
    async status() { return enqueue(async () => { await flush(); const { bytes } = await inventory(); return { ok: true, ...meta, bytes, storageOk, dropped }; }); },
    async configure(retentionDays) {
      if (![30, 60, 90].includes(retentionDays)) throw new Error('Invalid retention');
      return enqueue(async () => { await flush(); const previous = meta.retentionDays; meta.retentionDays = retentionDays;
        try { await saveMeta(); } catch (e) { meta.retentionDays = previous; throw e; }
        await prune(); return { ok: true }; });
    },
    async clear() { return enqueue(async () => {
      await flush();
      for (const name of await files()) await unlink(join(dir, name));
      meta = { ...meta, epoch: randomUUID(), startedAt: now(), skillsSince: now(), turnsSince: now() }; await saveMeta(); dropped = 0; storageOk = true; lastArgs.clear(); running.clear(); latestTurn.clear();
      return { ok: true };
    }); },
    async report(query, signal) {
      const asking = query.session;
      if (asking === undefined ? reportFlight : turnFlights.has(asking)) return { ok: false, reason: 'busy' };
      const flight = (async () => {
        // `session` is the one query that names a session. It leaves here as the digest
        // of that session's latest turn, so the worker never sees the id.
        const latest = asking === undefined ? undefined : latestTurn.get(asking);
        if (asking !== undefined && !latest) return { ok: true, turn: null };
        const snapshot = await enqueue(async () => { await flush(); const inv = await inventory(); return { ...inv, meta: { ...meta }, storageOk, dropped }; });
        const { session, ...rest } = query;
        let asked = query, files = snapshot.journal;
        if (latest) {
          asked = { ...rest, turnId: digest(`${snapshot.meta.deviceId}|${snapshot.meta.epoch}|${latest.key}`) };
          // The turn's rows sit in the file of the day it began or a later one.
          if (latest.floor !== null) { const from = `${date(latest.floor)}.jsonl`; files = files.filter(file => basename(file.path) >= from); }
        }
        let result;
        try { result = await runReport({ files, query: asked, now: now(), meta: snapshot.meta }, signal); }
        catch (e) {
          // A journal too big to read is an answer, not a crash: the route sends it as a 409 with these words
          // instead of a 500 that every open of the view would repeat.
          if (isCapacityError(e)) return { ok: false, reason: 'too_large', message: e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? CAPACITY_MESSAGE : e.message };
          throw e;
        }
        if (meta.epoch !== snapshot.meta.epoch) return { ok: false, reason: 'history_cleared' };
        return { ...result, bytes: snapshot.bytes, storageOk: snapshot.storageOk, dropped: snapshot.dropped, deviceId: snapshot.meta.deviceId, startedAt: snapshot.meta.startedAt, skillsSince: snapshot.meta.skillsSince, turnsSince: snapshot.meta.turnsSince, retentionDays: snapshot.meta.retentionDays };
      })();
      if (asking === undefined) reportFlight = flight; else turnFlights.set(asking, flight);
      try { return await flight; } finally { if (asking === undefined) reportFlight = null; else turnFlights.delete(asking); }
    },
    async close() { await enqueue(flush); },
  };
}
/** A worker cannot start while the process's working directory is gone: Node asks
 *  for it while it sets the worker up, and the folder the deck was started from
 *  can be deleted at any time after (a temporary or build folder, a removed
 *  project). The report then failed with `ENOENT … uv_cwd` for as long as the
 *  deck ran. Nothing here depends on the directory, so a missing one is replaced
 *  by the home directory, which every later worker, spawn and relative path then
 *  starts from. */
export function ensureUsableCwd() {
  try { process.cwd(); return; } catch { /* gone: move out of it */ }
  try { process.chdir(homedir()); } catch { /* a worker may still start; its own error says so */ }
}

/** The words a report gives when the journal is too big to read. The worker throws them itself when it
 *  counts too many calls, and a worker that ran out of memory before it could count is given the same. */
export const CAPACITY_MESSAGE = 'Tool history exceeds report capacity; choose shorter retention in Settings';
export const isCapacityError = e => e?.code === 'ERR_WORKER_OUT_OF_MEMORY' || /exceeds report capacity/.test(e?.message ?? '');

export function workerReport(input, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Report cancelled'));
    ensureUsableCwd();
    // Serialize the already-loaded function so self-update cannot mix builds.
    const build = input.query.view === 'skills' ? buildSkillReport : buildToolAuditReport;
    const code = `const { parentPort, workerData } = require('node:worker_threads'); (${build.toString()})(workerData, { createReadStream: require('node:fs').createReadStream, createInterface: require('node:readline').createInterface }).then(result => parentPort.postMessage(result));`;
    const worker = new Worker(code, { eval: true, workerData: input, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    let done = false;
    const finish = (error, result) => {
      if (done) return; done = true; clearTimeout(timeout); signal?.removeEventListener('abort', abort);
      error ? reject(error) : resolve(result);
    };
    const abort = () => { void worker.terminate(); finish(new Error('Report cancelled')); };
    const timeout = setTimeout(() => { void worker.terminate(); finish(new Error('Report timed out')); }, 60000);
    signal?.addEventListener('abort', abort, { once: true });
    worker.once('message', result => finish(null, result));
    // The memory limit is a hard stop that leaves no message of its own; say what it means.
    worker.once('error', e => finish(e?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? Object.assign(new Error(CAPACITY_MESSAGE), { code: e.code }) : e));
    worker.once('exit', () => { if (!done) finish(new Error('Report worker ended without a result')); });
  });
}
let audit;
export async function startToolAudit() { audit ??= createToolAudit({ dir: join(deckDataDir(), 'tool-audit') }); await audit.start().catch(() => {}); }
export function noteToolAudit(raw, source, opts) { audit?.observe(raw, source, opts); }
export function noteSkillUse(use) { audit?.observeSkill(use); }
export const toolAudit = () => audit;

/** Graceful launcher exit drains the batch; a wedged disk cannot hold shutdown. */
export async function drainToolAudit(ms = 3000) {
  if (!audit) return;
  let timer;
  try { await Promise.race([audit.close().catch(() => {}), new Promise(resolve => { timer = setTimeout(resolve, ms); })]); }
  finally { clearTimeout(timer); }
}
