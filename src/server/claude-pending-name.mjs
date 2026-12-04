// A name the reader gave a Claude session in the deck while Claude runs it.
//
// A running Claude keeps the name it holds in memory and appends it again over
// an outside one, so the deck does not write into a live session's transcript
// (provider-session-name.mjs). Claude Code takes a name from a hook instead: a
// UserPromptSubmit or SessionStart hook that answers with
// `hookSpecificOutput.sessionTitle` renames the session the way /rename does,
// both name records and the name under the prompt
// (https://code.claude.com/docs/en/hooks). So the rename waits here, and the
// session's next such event carries it: the event route answers that event's
// POST with the name in SESSION_TITLE_HEADER, and hook.js says it to Claude.
// That is the one thing the hook ever says (hook-read-only.test.ts).
//
// Once. The event after the answer says in its `session_title` whether Claude
// took the name; either way the deck lets it go and never asks again. A
// session that ends before it is asked is renamed the way a stopped one is,
// once Claude has let go of its transcript; one that cannot be is asked at its
// next resume. Until then the deck draws the waiting name
// (session-enrichment.mjs), so a tab does not go back to the old one.
//
// Kept in memory only: after a restart the session reads by the name Claude
// holds, which is the true one.
import { renameProviderSession } from "./provider-session-name.mjs";
import { HOLDERS_SETTLE_MS } from "./session-holders.mjs";

export const SESSION_TITLE_HEADER = "x-ccdeck-session-title";

/** The most renames held at once; past it the oldest goes. */
const MAX_WAITING = 256;
/** The SessionStart sources Claude Code takes a sessionTitle on. */
const TITLED_STARTS = new Set(["startup", "resume", "fork"]);

const waiting = new Map();
let writeStopped = (sid, name) => renameProviderSession("claude", sid, name);

/** Hold `name` for a live Claude session, until its next prompt or start. */
export function holdPendingName(sid, name) {
  waiting.delete(sid);
  waiting.set(sid, { name, asked: false });
  if (waiting.size > MAX_WAITING) waiting.delete(waiting.keys().next().value);
}

/** The name held for `sid`, if one is waiting. */
export function pendingName(sid) {
  return waiting.get(sid)?.name;
}

/** A session the deck forgets: nothing is held for it any more. */
export function dropPendingName(sid) {
  waiting.delete(sid);
}

const takesTitle = (p) =>
  p.hook_event_name === "UserPromptSubmit" || (p.hook_event_name === "SessionStart" && TITLED_STARTS.has(p.source));

/**
 * On a Claude hook event as it is taken in: the name to answer it with, or
 * undefined. Only a UserPromptSubmit, or a SessionStart Claude takes a title
 * on, of a session with a name held and not yet asked for.
 */
export function answerPendingName(payload) {
  const sid = payload?.session_id;
  if (payload?.provider !== "claude" || typeof sid !== "string" || payload.agent_id) return undefined;
  const held = waiting.get(sid);
  if (!held) return undefined;
  if (payload.hook_event_name === "SessionEnd") {
    settleOnEnd(sid, held);
    return undefined;
  }
  if (!takesTitle(payload)) return undefined;
  if (held.asked || payload.session_title === held.name) {
    waiting.delete(sid);
    return undefined;
  }
  held.asked = true;
  return held.name;
}

function settleOnEnd(sid, held) {
  if (held.asked) {
    waiting.delete(sid);
    return;
  }
  const timer = setTimeout(async () => {
    if (waiting.get(sid) !== held) return;
    try {
      await writeStopped(sid, held.name);
      if (waiting.get(sid) === held) waiting.delete(sid);
    } catch { /* still held: asked at the session's next resume */ }
  }, HOLDERS_SETTLE_MS);
  timer.unref?.();
}

/** Tests only: write a stopped session's name with `fn`, and hold nothing. */
export function setPendingNameWriterForTest(fn) {
  waiting.clear();
  writeStopped = fn ?? ((sid, name) => renameProviderSession("claude", sid, name));
}
