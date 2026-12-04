// A deck pane's Claude went on as another conversation: /resume, /branch or
// /clear typed in it. The process keeps running and writes the new session,
// but the pane keeps the label of the one it was started for, which the
// optional local engine owns (`@ccdeck-session`). Until the label moves, a
// lookup by the new id misses the pane, a lookup by the old one finds it, and
// a reload reopens the conversation it left. The deck may not touch tmux
// labels; it asks the engine to (`terminal.relabel`, the engine contract).
//
// The pair is read off Claude's hooks the way the page pairs it for the tab
// (src/web/cleared-session.ts): a SessionEnd with `reason` resume or clear for
// the session left, a SessionStart with `source` resume, fork or clear for the
// one opened. Two that carry one `prompt_id` are a pair, in either order (a
// /resume or a /branch). Two without one (a /clear) pair when they are in one
// folder within PAIR_MS of each other, carry no prompt ids that differ, and
// neither has another candidate. A wrong guess costs nothing: the engine moves
// a label only once Claude's own record for that pane's process names the new
// session, and answers `not-moved` otherwise.
//
// Asked FOLLOW_SETTLE_MS after the SessionStart, when Claude has rewritten its
// record, and once more after `not-moved` or `uncertain`; never again after
// that. Only an engine running now whose hello offers it is asked
// (command-panel-engine.mjs relabel); with any other, nothing happens and
// nothing is logged. Nothing here throws into the event pipeline.
import { PRODUCT } from "./brand.mjs";
import { commandPanel } from "./command-panel-engine.mjs";
import { HOLDERS_SETTLE_MS } from "./session-holders.mjs";

/** How long after the SessionStart the engine is asked, and asked again. */
export const FOLLOW_SETTLE_MS = HOLDERS_SETTLE_MS;
/** How far apart the two hooks of one move may land (CLEAR_PAIR_MS on the page). */
export const PAIR_MS = 10_000;
/** The most unpaired ends and starts kept, each. */
export const MAX_MARKS = 64;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEAVES = new Set(["resume", "clear"]);
const OPENS = new Set(["resume", "fork", "clear"]);
const ASK_AGAIN = new Set(["not-moved", "uncertain"]);

const ends = [];
const starts = [];
let relabel = (from, to) => commandPanel.relabel(from, to);
let now = () => Date.now();

/** On a Claude hook event: note one end of a move, and follow a pair. */
export function maybeFollowTerminal(raw) {
  try {
    note(raw);
  } catch { /* the pipeline goes on whatever happens here */ }
}

function note(p) {
  if (!p || typeof p !== "object" || (p.provider ?? "claude") !== "claude" || p.agent_id) return;
  const sid = p.session_id;
  if (typeof sid !== "string" || !SESSION_ID.test(sid) || typeof p.cwd !== "string") return;
  const name = p.hook_event_name;
  const leaves = name === "SessionEnd" && LEAVES.has(p.reason);
  const opens = name === "SessionStart" && OPENS.has(p.source);
  if (!leaves && !opens) return;
  const at = now();
  prune(at);
  const mark = { sid: sid.toLowerCase(), cwd: p.cwd, at, prompt: typeof p.prompt_id === "string" && p.prompt_id ? p.prompt_id : null };
  const [mine, theirs] = leaves ? [ends, starts] : [starts, ends];
  const other = partnerOf(mark, theirs, mine);
  if (!other) {
    mine.push(mark);
    if (mine.length > MAX_MARKS) mine.shift();
    return;
  }
  theirs.splice(theirs.indexOf(other), 1);
  const [end, start] = leaves ? [mark, other] : [other, mark];
  if (end.sid === start.sid) return;
  follow(end.sid, start.sid, Math.max(0, start.at + FOLLOW_SETTLE_MS - at));
}

const mayPair = (a, b) => !a.prompt || !b.prompt || a.prompt === b.prompt;
const nearby = (a, b) => a.cwd === b.cwd && Math.abs(a.at - b.at) <= PAIR_MS && mayPair(a, b);

/** The one mark in `theirs` that `mark` pairs with, or null. */
function partnerOf(mark, theirs, mine) {
  if (mark.prompt) {
    const exact = theirs.filter(t => t.prompt === mark.prompt);
    if (exact.length === 1) return exact[0];
  }
  const near = theirs.filter(t => nearby(mark, t));
  if (near.length !== 1) return null;
  // And that one could have come from this mark only.
  const rivals = mine.filter(m => nearby(m, near[0]));
  return rivals.length === 0 ? near[0] : null;
}

function prune(at) {
  for (const list of [ends, starts]) {
    while (list.length && at - list[0].at > PAIR_MS) list.shift();
  }
}

function follow(from, to, delay) {
  const ask = (again) => {
    const timer = setTimeout(async () => {
      let answer;
      try {
        answer = await relabel(from, to);
      } catch (error) {
        console.error(`${PRODUCT}: terminal: relabel failed (${error?.code ?? "error"})`);
        return;
      }
      if (!answer) return;
      const reason = answer.body?.reason;
      if (answer.status === 200 && answer.body?.ok === true) {
        if (!again && answer.body.relabelled === false && ASK_AGAIN.has(reason)) ask(true);
        return;
      }
      console.error(`${PRODUCT}: terminal: relabel ${answer.log ?? answer.body?.code ?? `answered ${answer.status}`}`);
    }, again ? FOLLOW_SETTLE_MS : delay);
    timer.unref?.();
  };
  ask(false);
}

/** Tests only: ask with `fn`, read the time from `clock`, and forget every
 *  unpaired end and start. */
export function setTerminalFollowForTest({ ask = null, clock = null } = {}) {
  ends.length = 0;
  starts.length = 0;
  relabel = ask ?? ((from, to) => commandPanel.relabel(from, to));
  now = clock ?? (() => Date.now());
}

/** Tests only: how many unpaired ends and starts are kept. */
export function heldMarksForTest() {
  return { ends: ends.length, starts: starts.length };
}
