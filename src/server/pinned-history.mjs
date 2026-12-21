// What a pinned Sessions row needs once the ring has let its session go: the
// session's own first event, its first prompt, its last recap and its newest
// few events, kept per session and handed to a page that connects behind the
// ring's head, the way evicted-enrichment.mjs hands it the session's model and
// name.
//
// WHY. The ring holds the newest MAX_BUFFER hook events. On a busy deck a
// session that went quiet an hour ago has every one of its events evicted, so
// a reload, a second tab or a restart into an update is replayed nothing of
// it: the page has no card for it, and a row the user pinned is gone from the
// Sessions list. A pin says "keep this one in front of me", so for a pinned
// session the deck keeps enough to draw the row again, and keeps it on disk
// (pinned-history-file.mjs), so an update does not take it either.
//
// WHAT IS KEPT. Per session, from the events the ring admits (noteAdmitted,
// called by admitEvent for every one):
//   - `first`: its first own event, which carries the folder it runs in and
//     when it started;
//   - `prompt`: its first prompt, which names the row before a name arrives
//     (the prompt text cut to PROMPT_CHARS);
//   - `recap`: its newest SessionRecapped;
//   - `tail`: its newest TAIL own events, which say where it stands now:
//     working, waiting on the user, finished or ended.
// "Own" is the session's own traffic: the derived events that never make a
// card (OutputObserved, SessionHolders, CodexApprovalState) are not kept, and
// the last-value-wins enrichment is evicted-enrichment.mjs's, which keeps a
// pinned session's values for as long as it is pinned.
//
// For every session the ring admits, not only the pinned ones: a row is often
// pinned after its events have left the ring, and what was not kept by then
// cannot be got back. Unpinned sessions are bounded (MAX_SESSIONS, MAX_CHARS,
// least recently heard dropped first); a pinned one is never dropped, and is
// bounded on its own by MAX_SESSION_CHARS.
//
// Each entry keeps the seq it was admitted under, so a page is sent it in the
// ring's own order (keptHistory), and emptied with the ring by
// clearEventBuffer: a Clear forgets these as it forgets the ring.
import { isEnrichment, payloadChars } from "./ring-bounds.mjs";

/** How many of a session's newest own events are kept. */
export const TAIL = 8;
/** The most unpinned sessions kept, least recently heard dropped first. */
export const MAX_SESSIONS = 512;
/** What everything unpinned may weigh, in the characters payloadChars charges. */
export const MAX_CHARS = 16 * 1024 * 1024;
/** What one session may weigh, pinned or not: its oldest tail entries go first. */
export const MAX_SESSION_CHARS = 512 * 1024;
/** One event heavier than this is not kept (a prompt is cut first). */
export const MAX_VALUE_CHARS = 64 * 1024;
/** A prompt is kept to this many characters: the row reads its start. */
export const PROMPT_CHARS = 8 * 1024;

/** Derived events that never make a card (reducer.ts) and say nothing a row
 *  needs back: keeping them would only push the session's own events out. */
const NOT_KEPT = new Set(["OutputObserved", "SessionHolders", "CodexApprovalState"]);

// sid -> { first, prompt, recap, tail: [], chars }, least recently heard first.
const kept = new Map();
let keptChars = 0;
let pinned = new Set();

const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);

/** The sessions the Sessions list has pinned, told by list-marks.mjs whenever
 *  they change. Pinned sessions are never dropped here, nor from what
 *  evicted-enrichment.mjs keeps. */
export function setPinnedSessions(ids) {
  pinned = new Set(Array.isArray(ids) || ids instanceof Set ? [...ids].filter(id => typeof id === "string" && id) : []);
  for (const fn of pinListeners) {
    try { fn(pinned); } catch { /* a listener never stops the others */ }
  }
  trim();
}

/** The pinned sessions, as last told. */
export function pinnedSessions() {
  return pinned;
}

export function isPinnedSession(sid) {
  return pinned.has(sid);
}

const pinListeners = new Set();
/** Called with the pinned set every time it is told; answers the unregister. */
export function onPinnedSessions(fn) {
  pinListeners.add(fn);
  return () => pinListeners.delete(fn);
}

const changeListeners = new Set();
/** Called with a session id whenever what is kept for it changes. */
export function onKeptChange(fn) {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}
function changed(sid) {
  for (const fn of changeListeners) {
    try { fn(sid); } catch { /* never in the ring's way */ }
  }
}

const weigh = e => (e ? e.chars : 0);
function sessionChars(s) {
  let n = weigh(s.first) + weigh(s.prompt) + weigh(s.recap);
  for (const e of s.tail) n += e.chars;
  return n;
}

/** The payload as kept: a prompt cut to PROMPT_CHARS, anything else as it is. */
function keptPayload(p) {
  if (p.hook_event_name === "UserPromptSubmit" && typeof p.prompt === "string" && p.prompt.length > PROMPT_CHARS) {
    return { ...p, prompt: p.prompt.slice(0, PROMPT_CHARS) };
  }
  return p;
}

/**
 * One envelope the ring has just admitted. `charged` is what the ring charged
 * it, so a payload far over MAX_VALUE_CHARS is let go without being walked
 * again. Never throws: the ring's admission is never refused for this.
 */
export function noteAdmitted(evt, charged = 0) {
  try {
    const p = evt?.payload;
    if (!isObject(p)) return;
    const sid = p.session_id;
    if (typeof sid !== "string" || sid === "") return;
    // A pinned session's enrichment is kept by evicted-enrichment.mjs, not
    // here; what goes to disk is told it changed all the same.
    if (isEnrichment(p)) { if (pinned.has(sid)) changed(sid); return; }
    const name = p.hook_event_name;
    if (typeof name !== "string" || name.startsWith("__") || NOT_KEPT.has(name)) return;
    const prompt = name === "UserPromptSubmit";
    if (!prompt && charged > MAX_VALUE_CHARS) return;
    const payload = keptPayload(p);
    const chars = payloadChars(payload);
    if (chars > MAX_VALUE_CHARS) return;
    const entry = { seq: evt.seq, epoch: evt.epoch, receivedAt: evt.receivedAt, source: evt.source, payload, chars };

    const s = kept.get(sid) ?? { first: null, prompt: null, recap: null, tail: [], chars: 0 };
    kept.delete(sid);
    kept.set(sid, s);
    keptChars -= s.chars;
    if (name === "SessionRecapped") s.recap = entry;
    else {
      if (!s.first) s.first = entry;
      if (prompt && !s.prompt) s.prompt = entry;
      s.tail.push(entry);
      if (s.tail.length > TAIL) s.tail.splice(0, s.tail.length - TAIL);
    }
    s.chars = sessionChars(s);
    while (s.chars > MAX_SESSION_CHARS && s.tail.length > 1) {
      s.tail.shift();
      s.chars = sessionChars(s);
    }
    keptChars += s.chars;
    trim();
    changed(sid);
  } catch {
    // Nothing kept for this one; the ring has it all the same.
  }
}

/** Drop the least recently heard unpinned sessions until the bounds hold. */
function trim() {
  // Counted off the pins, which are few, rather than off every session kept:
  // this runs on every event the ring admits.
  let unpinned = kept.size;
  for (const sid of pinned) if (kept.has(sid)) unpinned--;
  if (unpinned <= MAX_SESSIONS && keptChars <= MAX_CHARS) return;
  for (const [sid, s] of kept) {
    if (unpinned <= MAX_SESSIONS && keptChars <= MAX_CHARS) break;
    if (pinned.has(sid)) continue;
    kept.delete(sid);
    keptChars -= s.chars;
    unpinned--;
  }
}

/** Forget everything kept: the ring was cleared. */
export function clearKeptHistory() {
  const had = [...kept.keys()];
  kept.clear();
  keptChars = 0;
  for (const sid of had) changed(sid);
}

/** One session's kept envelopes, oldest first and each once. */
export function keptFor(sid) {
  const s = kept.get(sid);
  if (!s) return [];
  const bySeq = new Map();
  for (const e of [s.first, s.prompt, s.recap, ...s.tail]) if (e) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * What a page is missing of `sessions` (the pinned ones, as a rule): every
 * kept envelope newer than `after` (what the page was last sent) and older
 * than `before` (the oldest seq it is about to be replayed), oldest first.
 *
 * @param {{ after: number, before: number, sessions: Iterable<string> }} range
 */
export function keptHistory({ after, before, sessions }) {
  const out = [];
  for (const sid of sessions) {
    for (const e of keptFor(sid)) {
      if (e.seq <= after || e.seq >= before) continue;
      out.push({ seq: e.seq, epoch: e.epoch, receivedAt: e.receivedAt, source: e.source, payload: e.payload });
    }
  }
  return out.sort((a, b) => a.seq - b.seq);
}

/** What is kept right now, for the suite. */
export function keptHistoryStats() {
  let entries = 0;
  for (const sid of kept.keys()) entries += keptFor(sid).length;
  return { sessions: kept.size, entries, chars: keptChars };
}

/** Tests only: forget everything, pins included, as a new process would. */
export function resetPinnedHistoryForTest() {
  kept.clear();
  keptChars = 0;
  pinned = new Set();
  pinListeners.clear();
  changeListeners.clear();
}
