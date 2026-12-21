// pinned-history.mjs on disk, for the pinned sessions only: what a pinned row
// needs past the ring, kept across a restart and an update.
//
// WHY A FILE OF ITS OWN. A restart replays events.jsonl, but only as far back
// as the ring holds (log-replay.mjs), and the log rotates at 50 MB and loses
// its archive at the next rotation. A session pinned an hour ago on a busy deck
// has nothing left in that window, so after an update its row was gone. This
// file holds, per pinned session, its kept own events and its newest value of
// each enrichment kind, and the boot puts the ones the replay will not bring
// back in front of it (restorePinnedHistory).
//
//   <deck data>/pinned-sessions.json
//   { version: 1, sessions: { <sid>: { own: [env...], values: [env...] } } }
//   env = { receivedAt, source, payload }
//
// Written a few seconds after what is kept for a pinned session changes, or
// the pins do, and on the way out (onBeforeShutdown), atomically. Read once, at
// boot. A file this version cannot read is no file.
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "./atomic-write.mjs";
import { deckDataDir } from "./deck-home.mjs";
import { ringSnapshot } from "./event-ring.mjs";
import { foldEnrichment, keptEnrichmentFor } from "./evicted-enrichment.mjs";
import { onBeforeShutdown } from "./lifecycle.mjs";
import { keptFor, onKeptChange, onPinnedSessions, pinnedSessions } from "./pinned-history.mjs";
import { isEnrichment } from "./ring-bounds.mjs";

export const pinnedHistoryPath = (home = deckDataDir()) => join(home, "pinned-sessions.json");

/** How long after a change the file is written: a busy pinned session
 *  changes on every event, and the log covers what is recent anyway. */
export const WRITE_AFTER_MS = 5_000;

const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
const onDisk = e => ({ receivedAt: e.receivedAt, source: e.source, payload: e.payload });

/** One envelope as read back: a payload of this session, with a time. */
function envelopeOf(raw, sid) {
  if (!isObject(raw) || !isObject(raw.payload) || raw.payload.session_id !== sid) return null;
  if (typeof raw.payload.hook_event_name !== "string" || raw.payload.hook_event_name.startsWith("__")) return null;
  if (!Number.isFinite(raw.receivedAt)) return null;
  return { receivedAt: raw.receivedAt, source: typeof raw.source === "string" ? raw.source : "replay", payload: raw.payload };
}

/** What is on disk, as Map<sid, { own, values }>; empty for no file or one
 *  this version cannot read. */
export async function readPinnedHistory(path = pinnedHistoryPath()) {
  const out = new Map();
  let raw;
  try { raw = JSON.parse(await readFile(path, "utf8")); } catch { return out; }
  if (!isObject(raw) || raw.version !== 1 || !isObject(raw.sessions)) return out;
  for (const [sid, s] of Object.entries(raw.sessions)) {
    if (!sid || !isObject(s)) continue;
    const own = (Array.isArray(s.own) ? s.own : []).map(e => envelopeOf(e, sid)).filter(Boolean);
    const values = (Array.isArray(s.values) ? s.values : []).map(e => envelopeOf(e, sid)).filter(e => e && isEnrichment(e.payload));
    if (own.length > 0 || values.length > 0) out.set(sid, { own, values });
  }
  return out;
}

/**
 * The pinned sessions as they stand: their kept own events, and the newest
 * value of each enrichment kind — what eviction kept, with whatever the ring
 * still holds folded on top, in the ring's order.
 */
export function pinnedHistorySnapshot(pins = pinnedSessions(), ring = ringSnapshot()) {
  const sessions = {};
  if (pins.size === 0) return { version: 1, sessions };
  const values = new Map();
  for (const sid of pins) {
    const kinds = new Map();
    for (const e of keptEnrichmentFor(sid)) kinds.set(e.payload.hook_event_name, e);
    values.set(sid, kinds);
  }
  for (const e of ring) {
    const p = e?.payload;
    if (!isEnrichment(p) || !pins.has(p.session_id)) continue;
    const kinds = values.get(p.session_id);
    const prev = kinds.get(p.hook_event_name);
    kinds.set(p.hook_event_name, { ...e, payload: foldEnrichment(prev?.payload, p) });
  }
  for (const sid of pins) {
    const own = keptFor(sid).map(onDisk);
    const kept = [...values.get(sid).values()].map(onDisk);
    if (own.length > 0 || kept.length > 0) sessions[sid] = { own, values: kept };
  }
  return { version: 1, sessions };
}

/**
 * Put back, through `push`, what the file holds of the sessions pinned now
 * that the boot's replay will not: every value (an older value under a newer
 * one folds to the newer, so one the replay also brings back costs nothing),
 * and every own event older than the oldest the replay will push (the replay
 * brings back the rest, and a hook event twice is not harmless). Oldest
 * first. Called by replayLog just before its first push, so all of these are
 * numbered below it. Answers how many were pushed.
 *
 * @param {Map<string, { own: object[], values: object[] }>} file
 * @param {number} oldestReplayed the oldest replayed event's receivedAt, or Infinity
 * @param {(payload: object, source: string, receivedAt: number) => void} push
 */
export function restorePinnedHistory(file, oldestReplayed, push, pins = pinnedSessions()) {
  if (!file || file.size === 0 || pins.size === 0) return 0;
  const before = Number.isFinite(oldestReplayed) || oldestReplayed === Infinity ? oldestReplayed : -Infinity;
  const back = [];
  for (const sid of pins) {
    const s = file.get(sid);
    if (!s) continue;
    for (const v of s.values) back.push(v);
    for (const o of s.own) if (o.receivedAt < before) back.push(o);
  }
  back.sort((a, b) => a.receivedAt - b.receivedAt);
  let n = 0;
  for (const e of back) {
    try { push(e.payload, e.source, e.receivedAt); n++; } catch { /* the rest still go */ }
  }
  return n;
}

/**
 * Keep the file in step from now on. Answers a stop function (for the suite).
 */
export function keepPinnedHistory(path = pinnedHistoryPath(), { writeFile = writeFileAtomic, delayMs = WRITE_AFTER_MS } = {}) {
  let timer = null;
  let writing = Promise.resolve();
  let wroteEmpty = false;
  const write = () => {
    timer = null;
    const snap = pinnedHistorySnapshot();
    const empty = Object.keys(snap.sessions).length === 0;
    if (empty && wroteEmpty) return writing;
    wroteEmpty = empty;
    writing = writing.then(async () => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, `${JSON.stringify(snap)}\n`);
    }).catch(err => console.error(`ccdeck: the pinned sessions were not saved (${err?.code ?? "error"})`));
    return writing;
  };
  const soon = () => {
    if (timer) return;
    timer = setTimeout(write, delayMs);
    timer.unref?.();
  };
  const offKept = onKeptChange(sid => { if (pinnedSessions().has(sid)) soon(); });
  const offPins = onPinnedSessions(() => soon());
  const flush = () => {
    if (timer) { clearTimeout(timer); return write(); }
    return writing;
  };
  const offShutdown = onBeforeShutdown(flush);
  return {
    flush,
    stop() { if (timer) clearTimeout(timer); timer = null; offKept(); offPins(); offShutdown(); },
  };
}
