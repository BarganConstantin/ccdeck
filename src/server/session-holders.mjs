// When two live Claude Code processes write one conversation.
//
// It happens without anyone meaning it: a deck tab reopens a session that a
// /resume in another terminal has already taken, or two terminals resume the
// same id. Both processes then append to one transcript, each with its own
// in-memory state, and their turns and names interleave there. Nothing in the
// hooks says so, because each process only ever reports its own events. The
// record Claude Code writes for every live session does (claude-holders.mjs).
//
// So the deck counts them, for a Claude session's own events: once the first
// time it hears from the session in this run, and after each SessionStart and
// SessionEnd, HOLDERS_SETTLE_MS later, when a new process has written its
// record and an ending one has removed its own. While a session is held by
// two or more, it is counted again every HOLDERS_RECHECK_MS, so a process that
// ended without a word is noticed too.
//
// The page is told on a change only, as `SessionHolders` with `holders`, the
// count: a session that becomes shared, one that stops being shared, and a
// shared one whose count moves. Not logged: it is a fact about processes that
// are running now, which a replay of last week's log cannot know, and it is
// counted again on the session's next event after a restart.
import { claudeHolderCount } from "./claude-holders.mjs";
import { pushEvent } from "./event-sink.mjs";

export const HOLDERS_SETTLE_MS = 1_500;
export const HOLDERS_RECHECK_MS = 15_000;
/** The most sessions remembered as counted once this run. */
const MAX_HEARD = 512;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The count last told for each shared session; a session not here was told
 *  nothing, or was last told it is not shared. */
const told = new Map();
const heard = new Set();
const timers = new Map();
let countHolders = claudeHolderCount;

/** On a Claude session's own hook event: count its live processes, soon. */
export function maybeCountHolders(payload) {
  const sid = payload?.session_id;
  if (typeof sid !== "string" || !SESSION_ID.test(sid) || payload.agent_id) return;
  const name = payload.hook_event_name;
  if (heard.has(sid) && name !== "SessionStart" && name !== "SessionEnd") return;
  heard.delete(sid);
  heard.add(sid);
  if (heard.size > MAX_HEARD) heard.delete(heard.values().next().value);
  schedule(sid, HOLDERS_SETTLE_MS);
}

/** Count `sid` in `ms`, or sooner if a count is already due sooner: a
 *  SessionEnd under a shared session's recheck is counted when it settles. */
function schedule(sid, ms) {
  const due = Date.now() + ms;
  const pending = timers.get(sid);
  if (pending && pending.due <= due) return;
  if (pending) clearTimeout(pending.timer);
  const timer = setTimeout(() => {
    timers.delete(sid);
    void countNow(sid);
  }, ms);
  timer.unref?.();
  timers.set(sid, { timer, due });
}

async function countNow(sid) {
  let holders;
  try { holders = await countHolders(sid); } catch { return; }
  const shared = holders >= 2 ? holders : 0;
  if ((told.get(sid) ?? 0) !== shared) {
    if (shared) told.set(sid, shared); else told.delete(sid);
    pushEvent({ hook_event_name: "SessionHolders", session_id: sid, holders }, "internal", { persist: false });
  }
  if (shared) schedule(sid, HOLDERS_RECHECK_MS);
}

/** A session the deck forgets: nothing more is counted or told for it. */
export function forgetHolders(sid) {
  told.delete(sid);
  heard.delete(sid);
  const pending = timers.get(sid);
  if (pending) clearTimeout(pending.timer);
  timers.delete(sid);
}

/** A Clear: every page starts again, so everything is counted again. */
export function clearHolders() {
  for (const pending of timers.values()) clearTimeout(pending.timer);
  timers.clear();
  told.clear();
  heard.clear();
}

/** Tests only: count with `fn`, and forget everything counted so far. */
export function setHolderCounterForTest(fn) {
  clearHolders();
  countHolders = fn ?? claudeHolderCount;
}
