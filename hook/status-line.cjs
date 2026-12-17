#!/usr/bin/env node
// ccdeck's own status line for the Claude Code sessions the deck starts.
//
// Claude Code runs this as the `statusLine` command and writes one JSON object
// to its stdin. Every field of it is treated as optional. What the deck itself
// knows (the active account's 5-hour and weekly use) is read from a small JSON
// file the deck writes beside this script (quota.json). No network, no
// transcript scanning, no child process.
//
// It must never hang or fail Claude Code: stdin is read under a short cap, all
// of it is inside try/catch, at most one short line is printed, and the exit
// code is always 0. A .cjs file, dependency-free on purpose (the repo is "type": "module"): the deck copies it
// into its own data folder and Claude runs that copy with plain node.
"use strict";

const fs = require("fs");
const path = require("path");

const STDIN_CAP_BYTES = 64 * 1024;
const STDIN_WAIT_MS = 60;
/** A deck snapshot older than this is not shown: the deck is not running, or
 *  has stopped reading the account's use. */
const SNAPSHOT_MAX_AGE_MS = 20 * 60 * 1000;
const MAX_LINE = 120;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (v) => { const n = num(v); return n === null ? null : Math.max(0, Math.min(100, Math.round(n))); };
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const two = (n) => String(n).padStart(2, "0");

/** A reset instant, in seconds or milliseconds or an ISO string, as epoch ms. */
function resetMs(v) {
  if (typeof v === "string" && v.trim()) { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  const n = num(v);
  if (n === null || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}

function clock(ms) { const d = new Date(ms); return two(d.getHours()) + ":" + two(d.getMinutes()); }

/** "↺14:20" for a reset within a day, "↺Thu 09:00" beyond it. Nothing for a reset already past. */
function resetText(ms, now) {
  if (ms === null || ms <= now) return "";
  return ms - now < 24 * 3600 * 1000 ? " ↺" + clock(ms) : " ↺" + DAYS[new Date(ms).getDay()] + " " + clock(ms);
}

function modelName(model) {
  const m = obj(model);
  const raw = typeof model === "string" ? model : (typeof m.display_name === "string" ? m.display_name : "");
  const name = raw.replace(/^claude[\s-]*/i, "").replace(/\s*\(.*\)\s*$/, "").trim();
  return name.slice(0, 24);
}

/**
 * The line for Claude's stdin object and the deck's snapshot. Pure: `now` is
 * a parameter so the format can be pinned. Returns "" when there is nothing to say.
 */
function render(input, snapshot, now) {
  const data = obj(input);
  const parts = [];
  const model = modelName(data.model);
  if (model) parts.push(model);
  const ctx = pct(obj(data.context_window).used_percentage);
  if (ctx !== null) parts.push("ctx " + ctx + "%");

  // The session's own limits, when Claude passes them; else the deck's.
  const own = obj(data.rate_limits);
  const snap = obj(snapshot);
  const fresh = num(snap.at) !== null && now - snap.at >= 0 && now - snap.at <= SNAPSHOT_MAX_AGE_MS;
  const windows = [
    ["5h", obj(own.five_hour), fresh ? { pct: snap.fiveHourPct, reset: snap.fiveHourResetAt } : {}],
    ["wk", obj(own.seven_day), fresh ? { pct: snap.weekPct, reset: snap.weekResetAt } : {}],
  ];
  for (const [label, mine, theirs] of windows) {
    let p = pct(mine.used_percentage), r = resetMs(mine.resets_at);
    if (p === null) { p = pct(theirs.pct); r = resetMs(theirs.reset); }
    // A window whose reset has passed is over; its number is the old window's.
    if (p === null || (r !== null && r <= now)) continue;
    parts.push(label + " " + p + "%" + resetText(r, now));
  }
  const cost = num(obj(data.cost).total_cost_usd);
  if (cost !== null && cost > 0) parts.push("$" + (cost < 10 ? cost.toFixed(2) : cost.toFixed(1)));
  const line = parts.join(" · ");
  return line.length > MAX_LINE ? line.slice(0, MAX_LINE - 1) + "…" : line;
}

function readSnapshot(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, "quota.json"), "utf8")); } catch (e) { return null; }
}

function emit(text) {
  try { if (text) fs.writeSync(1, text + "\n"); } catch (e) { /* nothing to tell */ }
  process.exit(0);
}

function main() {
  let done = false;
  const chunks = [];
  let size = 0;
  const finish = () => {
    if (done) return;
    done = true;
    let text = "";
    try {
      let input = null;
      try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) { input = null; }
      text = render(input, readSnapshot(__dirname), Date.now());
    } catch (e) { text = ""; }
    emit(text);
  };
  try {
    setTimeout(finish, STDIN_WAIT_MS);
    process.stdin.on("data", (c) => {
      size += c.length;
      if (size > STDIN_CAP_BYTES) { chunks.length = 0; finish(); return; }
      chunks.push(c);
    });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  } catch (e) { emit(""); }
}

if (require.main === module) {
  try { main(); } catch (e) { process.exit(0); }
} else {
  module.exports = { render, resetMs, SNAPSHOT_MAX_AGE_MS };
}
