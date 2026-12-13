import { readFileSync, readlinkSync } from "node:fs";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { claudeConfigDir, ccProjectSlug } from "./claude-dir.mjs";
import { canonicalCwd } from "./canonical-path.mjs";
import { codexCwdInWorkspace } from "./log-election.mjs";
import { readByteRange } from "./jsonl-chunks.mjs";
import { run } from "./exec.mjs";
import { foreignRecord, parseProcStat, procView } from "./process-identity.mjs";
import { heldPrefs, prefsRead } from "./prefs-state.mjs";
import { pushEvent } from "./event-sink.mjs";
import { outputWatch, touchSession } from "./session-tracking.mjs";
import { maybeResolveContext, maybeResolveModel, maybeResolveSessionName, maybeResolveUsage } from "./session-enrichment.mjs";

const FILE_LIMIT = 128;
const REGISTRY_BYTES = 64 * 1024;
const TRANSCRIPT_BYTES = 256 * 1024;
const TASK_NOTICE = /^\s*<task-notification>[\s\S]*?<\/task-notification>/;
const normalizeStart = value =>typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LSTART = /^\w{3} (\w{3}) (\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/;

/** An `lstart` string as [year, month, day, hour, minute, second], or null. */
function lstartParts(value) {
  const m = LSTART.exec(normalizeStart(value));
  const month = m ? MONTHS.indexOf(m[1]) : -1;
  return month < 0 ? null : [Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])];
}

/**
 * Whether a process's start time as read now is the one a registry record
 * wrote. Claude Code on Linux writes clock ticks (field 22 of
 * /proc/<pid>/stat, digits only); on macOS the `ps lstart` string, which
 * Claude Code 2.1.341 writes in UTC and older versions wrote in local time, so
 * an lstart record is read both ways. `actual` is ticks on Linux, with
 * `seconds` (boot time + ticks, what ps prints as lstart) for an lstart record
 * there; on macOS it is the lstart string ps printed in UTC. Anything else is
 * false: no recovery beats recovering a reused pid.
 */
export function sameProcessStart(actual, recorded, seconds) {
  const a = normalizeStart(actual), r = normalizeStart(recorded);
  if (!a || !r) return false;
  if (/^\d+$/.test(r)) return a === r;
  const pr = lstartParts(r);
  if (!pr) return false;
  const readings = [Date.UTC(...pr) / 1000, new Date(...pr).getTime() / 1000];
  if (/^\d+$/.test(a)) {
    // The kernel's boot time can read a second apart from one read to the next.
    return Number.isFinite(seconds) && readings.some(t => Math.abs(t - seconds) <= 1);
  }
  const pa = lstartParts(a);
  return Boolean(pa) && readings.includes(Date.UTC(...pa) / 1000);
}

const realDomain = () => procView({
  readFile: p => readFileSync(p, "utf8"), readlink: p => readlinkSync(p),
}).domain();
const LINUX_DOMAIN = /^linux:[0-9a-f]+:pid:\[\d+\]$/i;

/** PID existence alone cannot distinguish a reused PID from the old process. */
export async function claudeProcessStarts(pids) {
  const starts = new Map();
  // Unsupported identity formats (Windows) are deliberately left to normal live hooks.
  if (!["darwin", "linux"].includes(process.platform) || !pids.length) return starts;
  if (process.platform === "linux") {
    // Claude Code records field 22 of /proc/<pid>/stat here, not an lstart.
    // An older record may hold an lstart instead: boot time + ticks / USER_HZ
    // (100 on Linux) is the second ps would print for it.
    starts.complete = true;
    starts.seconds = new Map();
    let boot = NaN;
    try { boot = Number(/^btime (\d+)$/m.exec(await readFile("/proc/stat", "utf8"))?.[1]); } catch { /* ticks still compare */ }
    for (const pid of pids) {
      try {
        const st = parseProcStat(await readFile(`/proc/${pid}/stat`, "utf8"));
        if (!st) { starts.complete = false; continue; }
        starts.set(pid, st.start);
        if (Number.isFinite(boot) && /^\d+$/.test(st.start)) starts.seconds.set(pid, boot + Math.floor(Number(st.start) / 100));
      } catch (error) { if (error?.code !== "ENOENT") starts.complete = false; }
    }
    return starts;
  }
  // UTC, because that is how Claude Code writes the string it is compared to.
  const result = await run("ps", ["-p", pids.join(","), "-o", "pid=,lstart="], {
    timeout: 1500, maxBuffer: 64 * 1024, env: { ...process.env, LC_ALL: "C", TZ: "UTC0" },
  });
  starts.complete = result.ok || (result.code === 1 && !result.stderr.trim());
  // ps exits 1 when all candidates are gone; partial output is still useful.
  for (const line of result.stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (match) starts.set(Number(match[1]), normalizeStart(match[2]));
  }
  return starts;
}

async function registry(path) {
  let file;
  try {
    file = await open(path, "r");
    const info = await file.stat();
    if (!info.isFile() || info.size > REGISTRY_BYTES) return null;
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    return JSON.parse(bytes.subarray(0, bytesRead).toString("utf8"));
  } catch { return null; }
  finally { await file?.close(); }
}

export async function claudeRecoveryPrompt(path) {
  try {
    const info = await stat(path);
    const from = Math.max(0, info.size - TRANSCRIPT_BYTES);
    let text = await readByteRange(path, from, info.size);
    if (from) text = text.slice(text.indexOf("\n") + 1);
    const end = text.lastIndexOf("\n");
    if (end < 0) return {};
    let prompt, model;
    for (const line of text.slice(0, end).split("\n")) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (row?.isSidechain) continue;
      if (row?.type === "assistant" && typeof row.message?.model === "string") model = row.message.model;
      if (row?.type !== "user") continue;
      const content = row.message?.content;
      const value = typeof content === "string" ? content : Array.isArray(content)
        ? content.filter(part => part?.type === "text" && typeof part.text === "string").map(part => part.text).join("\n") : "";
      // A background task's notice comes in as a user turn; the prompt is what a
      // person typed (the deck's injected-prompt.ts reads the same wrapper).
      if (value && !TASK_NOTICE.test(value)) prompt = value;
    }
    return { prompt, model };
  } catch { return {}; }
}

/** Bounded discovery plus status reconciliation for the sessions it recovered. */
export function createClaudeRecovery({ workspace = "", home = claudeConfigDir(),
  platform = process.platform, domain = realDomain, starts = claudeProcessStarts, emit = pushEvent,
  enrich = (raw, { watch = true } = {}) => {
    if (watch) outputWatch.note(raw.session_id, raw.transcript_path);
    touchSession(raw.session_id);
    // The name too: a recovered session sends no hook until its next turn, and
    // its row would read as its folder until then.
    maybeResolveModel(raw); maybeResolveUsage(raw); maybeResolveContext(raw); maybeResolveSessionName(raw);
  }, enabled = () => heldPrefs.current().recoverClaudeSessions !== false } = {}) {
  let stopped = false, pending = null, startupEnabled, startupFiles;
  const startupIdentities = new Map();
  const tracked = new Map();
  async function scanOnce() {
    await prefsRead;
    startupEnabled ??= enabled();
    if (stopped || !startupEnabled) return;
    const observedAt = Date.now();
    let files;
    try {
      startupFiles ??= (await readdir(join(home, "sessions"))).filter(name => /^\d+\.json$/.test(name)).sort().slice(0, FILE_LIMIT);
      files = startupFiles;
    }
    catch { return; }
    const candidates = [];
    let here;
    // Older records say the bare platform; Claude Code on Linux says
    // linux:<machine-id>:pid:[<ns>], and only this host's own count.
    const domainOk = row => row.pidDomain === platform ||
      (platform === "linux" && typeof row.pidDomain === "string" && LINUX_DOMAIN.test(row.pidDomain) &&
        !foreignRecord(row, here ??= domain())) ||
      (platform === "darwin" && typeof row.pidDomain === "string" && row.pidDomain.startsWith("darwin:"));
    for (const name of files) {
      const path = join(home, "sessions", name);
      const row = await registry(path);
      if (!row || row.pid !== Number(name.slice(0, -5)) || !Number.isSafeInteger(row.pid) || row.pid <= 0 ||
        !domainOk(row) || !normalizeStart(row.procStart) ||
        typeof row.sessionId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(row.sessionId) ||
        typeof row.cwd !== "string" || !row.cwd) continue;
      const identity = `${row.pid}:${row.procStart}:${row.sessionId}`;
      if (startupIdentities.has(path) && startupIdentities.get(path) !== identity) continue;
      startupIdentities.set(path, identity);
      const cwd = await canonicalCwd(row.cwd);
      if (!codexCwdInWorkspace(cwd, workspace)) continue;
      candidates.push({ path, row, cwd });
    }
    const identities = await starts([...new Set([...candidates.map(c => c.row.pid), ...[...tracked.values()].filter(t => t.active).map(t => t.pid)])]);
    for (const [sid, prior] of tracked) {
      if (!prior.active || stopped) continue;
      const actual = identities.get(prior.pid);
      if ((actual && !sameProcessStart(actual, prior.procStart, identities.seconds?.get(prior.pid))) || (!actual && identities.complete === true)) {
        emit({ hook_event_name: "ClaudeSessionRecovered", provider: "claude", session_id: sid,
          cwd: prior.cwd, snapshot_observed_at: observedAt, recovery_active: false, recovery_session_closed: true,
        }, "hook", { replay: true, persist: false });
        prior.active = false;
      }
    }
    candidates.sort((a, b) => (Number(b.row.updatedAt) || 0) - (Number(a.row.updatedAt) || 0));
    const selected = new Set();
    for (const { path, row, cwd } of candidates) {
      if (stopped) return;
      if (!sameProcessStart(identities.get(row.pid), row.procStart, identities.seconds?.get(row.pid))) continue;
      if (selected.has(row.sessionId)) continue;
      selected.add(row.sessionId);
      const previous = tracked.get(row.sessionId);
      if (row.status !== "busy" && row.status !== "idle") continue;
      const active = row.status === "busy";
      if (previous?.active === active) continue;
      const transcript = join(home, "projects", ccProjectSlug(row.cwd), `${row.sessionId}.jsonl`);
      const facts = active ? await claudeRecoveryPrompt(transcript) : {};
      // A hook/status update can overtake the transcript read.
      const latest = await registry(path);
      if (!latest || latest.sessionId !== row.sessionId || latest.pid !== row.pid ||
        latest.procStart !== row.procStart || latest.status !== row.status || latest.updatedAt !== row.updatedAt) continue;
      if (stopped) return;
      emit({ hook_event_name: "ClaudeSessionRecovered", provider: "claude", session_id: row.sessionId,
        cwd, snapshot_observed_at: observedAt, recovery_active: active, ...facts,
      }, "hook", { replay: true, persist: false });
      tracked.set(row.sessionId, { active, pid: row.pid, procStart: row.procStart, cwd });
      // An idle one is read too. A restart replays only the newest part of the
      // event log, so a session named early in a long day comes back without
      // its name, and an idle one sends no hook until its next prompt: its row
      // read as its first prompt or its folder until then. Only a busy one is
      // watched for output, as before.
      enrich({ session_id: row.sessionId, cwd, transcript_path: transcript }, { watch: active });
    }
  }
  return {
    scan() { return pending ??= scanOnce().finally(() => { pending = null; }); },
    stop() { stopped = true; },
  };
}
