// Which Claude session each of the deck's own panes holds now, for
// `ccdeck tui`'s Sessions tab (tui-routes.mjs).
//
// WHY THE LABEL IS NOT ENOUGH. A deck pane carries the id it launched its
// agent under (`@ccdeck-session`), and keeps it: a Claude that ran /clear, or
// /resume, goes on in the same pane as a NEW session with a new id
// (cleared-session.ts says how the desktop follows it). The TUI matched rows to
// panes by that label alone, so after a /clear the live conversation was a row
// with no pane, and Enter on it asked the deck to open it, then looked for a
// pane labelled with the new id that was never there: "It opened, but is not
// in the list yet" for a session that was on screen in the desktop.
//
// WHAT IT READS. Claude Code writes one record per live process,
// `<config dir>/sessions/<pid>.json`, naming the session the process holds
// now; a /clear rewrites it with the new id (terminal-target.mjs relies on the
// same fact to find a cleared session's pane). A record counts here only when
// its process is still the one that wrote it (the start time it carries, or,
// where it carries none, a command line that is still Claude Code's), is not a
// background session (that one is reached through its `att` wrapper), and has
// one of the deck's live panes among its ancestors. The newest record wins
// within one pane, as terminal-target picks between two records of one
// session.
//
// READS ONLY, AND ONLY process-identity.mjs. The JS terminal backend stays off
// the product's path (terminal-js-offpath.test.ts); this file imports none of
// it. Never rejects for a state of the machine: a record that does not parse,
// a process that is gone, an unreadable /proc are all "holds nothing known".
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { claudeConfigDir } from "./claude-dir.mjs";
import {
  readClaudeSessions, procView, psView, readPsTable, ancestry, foreignRecord,
  looksLikeClaude, collapse, PTY_HOST, NOT_A_SESSION,
} from "./process-identity.mjs";

/**
 * `panes`: the deck's listing, `[{ name, panePid, dead, kind? }]`. Answers a
 * Map from a live pane's name to the id of the Claude session held under it
 * now. Panes it learns nothing about are absent.
 *
 * `deps`, every one optional: platform, claudeDir, readdir/readFile/readlink
 * (synchronous) and processTable (async; the `ps` table where there is no
 * /proc).
 */
export async function heldSessions(panes, deps = {}) {
  const byPid = new Map();
  for (const p of Array.isArray(panes) ? panes : []) {
    if (!p || p.dead || p.kind === "attach" || !Number.isInteger(p.panePid) || p.panePid <= 1) continue;
    byPid.set(p.panePid, p.name);
  }
  const out = new Map();
  if (byPid.size === 0) return out;
  const io = ioFor(deps);
  const records = readClaudeSessions(io.claudeDir, io);
  if (records.length === 0) return out;
  const proc = io.platform === "linux" ? procView(io) : await psView(io);
  const here = proc.domain();
  const newest = new Map();
  for (const rec of records) {
    if (foreignRecord(rec, here)) continue;
    const p = proc.info(rec.pid);
    if (!p) continue;
    if (rec.procStart != null && p.start != null) {
      if (collapse(rec.procStart) !== collapse(p.start)) continue;
    } else if (!looksLikeClaude(p.cmd)) continue;
    if (String(p.cmd).split(" ").slice(1).some((w) => NOT_A_SESSION.test(w))) continue;
    const chain = ancestry(proc, rec.pid);
    // The parent only, as terminal-target and stop-elsewhere decide it.
    if (rec.kind === "bg" || (chain.length > 1 && PTY_HOST.test(chain[1].cmd))) continue;
    const pane = chain.map((c) => byPid.get(c.pid)).find(Boolean);
    if (!pane) continue;
    const seen = newest.get(pane);
    if (!seen || rec.startedAt > seen.startedAt) newest.set(pane, rec);
  }
  for (const [pane, rec] of newest) out.set(pane, rec.sessionId);
  return out;
}

function ioFor(deps) {
  return {
    platform: deps.platform ?? process.platform,
    claudeDir: deps.claudeDir ?? claudeConfigDir(),
    readdir: deps.readdir ?? ((p) => readdirSync(p)),
    readFile: deps.readFile ?? ((p) => readFileSync(p, "utf8")),
    readlink: deps.readlink ?? ((p) => readlinkSync(p)),
    processTable: deps.processTable ?? readPsTable,
  };
}
