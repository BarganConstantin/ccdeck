// How many live Claude Code processes hold a session right now.
//
// Read off the record Claude Code writes for every live session,
// <config dir>/sessions/<pid>.json (process-identity.mjs). The record follows
// its process: after /clear, /resume or /branch its sessionId is the session
// that process writes now. A record counts only while the process under its
// pid is the one that wrote it, as stop-elsewhere.mjs proves it: the start
// time Claude Code recorded matches the process table's, or, for a record
// with none, the process is still Claude. Windows has no process table here,
// so there a record counts while its pid is alive.
//
// Two readers: a rename refuses a session Claude runs (provider-session-name.mjs),
// and the deck says when two processes write one conversation
// (session-holders.mjs).
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { claudeConfigDir } from "./claude-dir.mjs";
import { collapse, foreignRecord, looksLikeClaude, procView, psView, readClaudeSessions, readPsTable } from "./process-identity.mjs";

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

/**
 * The number of live processes whose Claude Code record names `sessionId`.
 * Never rejects for a state of the machine: a folder or table that cannot be
 * read counts nothing. `deps`, every one optional: platform, claudeDir,
 * readdir/readFile/readlink (synchronous), processTable (async) and alive(pid).
 */
export async function claudeHolderCount(sessionId, deps = {}) {
  const io = {
    platform: deps.platform ?? process.platform,
    claudeDir: deps.claudeDir ?? claudeConfigDir(),
    readdir: deps.readdir ?? ((p) => readdirSync(p)),
    readFile: deps.readFile ?? ((p) => readFileSync(p, "utf8")),
    readlink: deps.readlink ?? ((p) => readlinkSync(p)),
    processTable: deps.processTable ?? readPsTable,
  };
  const want = String(sessionId ?? "").toLowerCase();
  const records = readClaudeSessions(io.claudeDir, io).filter((r) => r.sessionId.toLowerCase() === want);
  if (records.length === 0) return 0;
  if (io.platform === "win32") return records.filter((r) => (deps.alive ?? pidAlive)(r.pid)).length;
  const proc = io.platform === "linux" ? procView(io) : await psView(io);
  const here = proc.domain();
  return records.filter((rec) => {
    if (foreignRecord(rec, here)) return false;
    const p = proc.info(rec.pid);
    if (!p) return false;
    if (rec.procStart != null && p.start != null) return collapse(rec.procStart) === collapse(p.start);
    return looksLikeClaude(p.cmd);
  }).length;
}
