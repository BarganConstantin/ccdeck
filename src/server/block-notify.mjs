// The half of "which agent is waiting on you" that no page can answer.
//
// The tab-side notifier (src/web/notify.ts) covers a deck that is open and
// hidden — behind another window, on another desktop, in a tab you have not
// looked at since lunch. It cannot cover the deck that is not open at all,
// because raising a notification from a page requires a page, and the case this
// whole feature exists for is the one where you walked away.
//
// WHAT IT SAYS IS WHAT AN OPEN DECK WOULD HAVE PLAYED. With a tab open you hear
// a turn finish and hear Claude ask; with none open nothing plays, and those are
// exactly the moments somebody who walked away wanted. So a closed deck stands
// in for its own sounds rather than keeping a narrower rule of its own. See
// `isChimeEvent`.
//
// The server can, and it already knows the one fact that makes it safe to:
// `sseClients.size`. Nobody is listening means nobody is being told by any
// other surface — the chip, the title, the favicon and the live region are all
// drawn inside a document that does not exist right now — so a notification
// here cannot duplicate one of them, and cannot arrive over a page the user is
// looking at. The two notifiers are exclusive by construction rather than by
// coordination, which is why neither has to know about the other.
//
// WHAT THIS DOES NOT DO IS DECIDE ANYTHING ABOUT AN AGENT. It reads one hook
// event and raises a desktop notification. The hook script still exits 0
// without writing to stdout, the deck still cannot allow, deny, defer or
// rewrite a tool call, and `hook-read-only.test.ts` still holds that. The
// distinction matters because "the deck notices your agent stopped" and "the
// deck answers for your agent" are one keystroke apart in this codebase and
// only one of them is a thing this product promises.
//
// Pure decisions here, the OS call injected, for the reason the web modules
// give: what the suite cannot run is what drifts. `notify` comes from
// browser-react.mjs, which already ships this on all three platforms for
// Browser Watch — osascript with argv on macOS, a WinRT toast on Windows,
// notify-send on Linux — so the platform work is done and tested and this is
// the second caller rather than a second implementation.
import { basename } from "node:path";
import { answersBlock, waitingKind } from "./session-summary.mjs";
import { waitingLine } from "./waiting-words.mjs";

/**
 * How long one session stays quiet after it has been announced.
 *
 * The tab-side notifier keys its dedupe on `since`, which it can do because the
 * reducer refuses to re-stamp that field. Nothing here has a reducer: this sees
 * raw hook events, one at a time, and the same permission prompt can reach it
 * more than once — a hook retried, a deck replaying somebody else's log into
 * `POST /api/event`, or CC re-notifying about a prompt still standing.
 *
 * So the memo is a cooldown rather than an identity. Two minutes is chosen
 * against what it costs to be wrong in each direction: too short and one
 * unanswered prompt drums; too long and a genuinely new prompt on a busy
 * session is swallowed. A prompt answered inside two minutes did not need the
 * notification, and one that is still standing after two minutes is worth
 * saying again to somebody who is, by construction, not looking at a screen
 * that says it.
 */
export const QUIET_MS = 2 * 60 * 1000;

/**
 * Would an open deck have played a tone for this?
 *
 * The page's rule, not a new one: `Stop` is the "turn finished" tone and every
 * `Notification` is "Claude is asking" (src/web/sound.ts `chimeFor`).
 *
 * WIDER THAN IT USED TO BE, ON PURPOSE. This was permission prompts and
 * questions only — `idle_prompt` and every finished turn left out, because
 * #348 measured idle at three quarters of what CC emits. What that cost is
 * the setup the deck's owner runs: under `bypassPermissions` Claude Code almost
 * never raises a permission prompt (one log: 14 idle, 1 permission), so the
 * notification this switch promised could not happen. The noise is held back
 * by the memo instead — see `memoKeys` — and the channel is still off until
 * somebody turns it on (deck-prefs.mjs).
 *
 * WRITTEN TWICE BECAUSE IT HAS TO BE. sound.ts is TypeScript bundled for the
 * browser and this runs in bare node, so neither can import the other.
 * notify-mirror.test.ts runs both over the same events and fails the day they
 * disagree, which is the only thing that keeps a mirrored rule a mirror.
 */
export function isChimeEvent(raw) {
  // Not the Codex bridge saying a standing prompt again (codex-approval-watch.mjs):
  // it was said when it was new, and the cooldown below would let it drum.
  if (!raw || raw.waiting_repeat === true) return false;
  return raw.hook_event_name === "Stop" || raw.hook_event_name === "Notification";
}

/** Which of the two tones it would have been — sound.ts's names, so the
 *  desktop app can play the same one with the notification. */
export function chimeOf(raw) {
  return raw?.hook_event_name === "Stop" ? "done" : "needs-input";
}

/**
 * How long one session stays quiet about a FINISHED TURN after saying so.
 *
 * Far shorter than `QUIET_MS`, because every `Stop` is a different turn and
 * somebody answering from the terminal can finish two inside a minute — each is
 * the tone an open deck would have played. What this still stops is one `Stop`
 * delivered twice: a retried hook, or a second deck feeding the same log.
 */
export const TURN_QUIET_MS = 10 * 1000;

/**
 * Which memo entries speak for this event: its own, and any whose having been
 * said makes this one old news.
 *
 * The case with an `also` is the idle prompt. CC sends one a minute after a
 * turn ends with the input box still empty — so after a `Stop` that was already
 * on the desktop it says nothing new, and a second notification for the same
 * turn a minute later is exactly the drumming that gets a channel muted. The
 * tab plays both tones because a tone is gone in a second; a notification sits
 * in the tray. An idle prompt whose `Stop` was NOT said — the tab was open when
 * the turn ended and closed since — still is.
 */
export function memoKeys(raw) {
  const sid = raw?.session_id ?? "";
  if (raw?.hook_event_name === "Stop") return { own: `${sid}#turn`, also: [] };
  if (raw?.notification_type === "idle_prompt") return { own: `${sid}#idle`, also: [`${sid}#turn`] };
  return { own: sid, also: [] };
}

/** The quiet window this event is measured against. */
export function quietFor(raw) {
  return raw?.hook_event_name === "Stop" ? TURN_QUIET_MS : QUIET_MS;
}

/** Longest quoted body. macOS shows about two lines of this; the rest is
 *  still worth having in Notification Center, but not a transcript. */
export const TURN_BODY_MAX = 160;

/**
 * The body for a finished turn: what the agent last said, cut to what a tray
 * shows, or a plain sentence when there is nothing to quote — Codex's `Stop`
 * carries no message, and neither does an older Claude Code's.
 */
export function turnBody(raw) {
  const said = typeof raw?.last_assistant_message === "string"
    ? raw.last_assistant_message.replace(/\s+/g, " ").trim()
    : "";
  if (!said) return "Finished its turn";
  return cut(said, TURN_BODY_MAX);
}

/** `text` in at most `max` characters, on a whole one, with an ellipsis when
 *  something was cut. */
function cut(text, max) {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : text;
}

/** Longest session name in a title. A directory's last segment is a word or
 *  two; this is only ever reached by a `cwd` nobody would type. */
export const WHO_MAX = 60;

/**
 * What to put on the desktop.
 *
 * The title is the working directory's last segment, because that is what the
 * user calls the thing — "vcrm-core", not a UUID — and because a notification
 * title is the only line no platform truncates. The deck's own name goes in it
 * too: this arrives with no window and no tab beside it to say where it came
 * from, which is the one context the in-page notifier never has to supply.
 *
 * The body is CC's sentence, verbatim and alone. The tool guess that the tab
 * shows is deliberately absent: it is inferred by the REDUCER from the newest
 * call still in flight, and nothing on this side of the wire tracks in-flight
 * calls. Rebuilding that here to fill a notification body would be a second,
 * dimmer copy of a rule that already exists — the failure ambient-counts.ts and
 * block-announce.ts were both written to end.
 */
/** Which session a notification is about, in the words the user has for it:
 *  the working directory's last segment, else a short session id. */
export function whoOf(raw) {
  const cwd = typeof raw?.cwd === "string" && raw.cwd ? cut(basename(raw.cwd), WHO_MAX) : "";
  return cwd || (typeof raw?.session_id === "string" ? raw.session_id.slice(0, 8) : "a session");
}

// Both strings are cut before they leave, and the body of a Notification with
// them: `cwd` and `message` arrive in the body of `POST /api/event`, whose
// caller need present nothing, and each ends up in an OS helper's argv.
export function blockNotice(raw, product) {
  const who = whoOf(raw);
  if (raw.hook_event_name === "Stop") return { title: `${who} — ${product}`, body: turnBody(raw) };
  // The line an open deck's notification says (waiting-words.mjs), with no
  // guessed call: nothing here tracks the calls in flight.
  const kind = waitingKind(raw.notification_type) ?? "permission";
  const said = waitingLine({ kind, message: raw.message, tool: null });
  return { title: `${who} — ${product}`, body: cut(said, TURN_BODY_MAX) };
}

/**
 * How many notifications may go out in any BURST_MS, across every session.
 *
 * The memo below is per session, which is what lets two agents blocking at
 * once both be heard — and it is why it bounded nothing across sessions. The
 * route that feeds this, `POST /api/event`, is in OPEN_MUTATIONS, so a local
 * caller holding no credential that sent a fresh `session_id` with every post
 * never met a cooldown at all: with notifications on and no tab open, 1,000
 * posts were 1,000 notifications under the deck's name, and with no desktop app
 * connected each was its own osascript, powershell.exe or notify-send. A few a
 * minute is already more than anybody reads off a tray.
 *
 * Nothing past the cap is dropped silently, which is the failure `keeps
 * sessions apart` pins for the memo: what is held back is counted, and said
 * once, as that count, when the window reopens — see `heldNotice`.
 */
export const BURST_MAX = 3;
export const BURST_MS = 60 * 1000;

/** The session name the held-back notice goes under, for the desktop app's
 *  title as `whoOf` is for everything else. */
export const HELD_WHO = "More sessions";

/** The one notification that stands for `count` held back by the cap. */
export function heldNotice(count, product) {
  const whom = count === 1 ? "session needs" : "sessions need";
  return { title: `${HELD_WHO} — ${product}`, body: `${count} more ${whom} you` };
}

/**
 * Does this event answer the prompt a held notification is about (#2050)?
 *
 * Not a list of event names. A subagent's tool call carries the ROOT's
 * session_id, so "any PostToolUse" would drop the notice of a prompt the root
 * raised the moment a sibling Task finished a call, while the prompt still
 * stands and the board still shows it (#361). The rule is the canvas's own,
 * through its server mirror (session-summary.mjs `answersBlock`), applied to
 * the block as the fold saw it when the notice was held: who asked
 * (`subagent`) and whether the Codex bridge raised it (`held`). A block nobody
 * could read is taken as the root's, so only the root's own traffic answers
 * it: the narrow reading, which can only keep a notice that was due.
 */
const ROOTS_PROMPT = Object.freeze({ kind: "permission", subagent: null });
export function answersWait(raw, block) {
  return answersBlock(block ?? ROOTS_PROMPT, raw);
}

/** Is this the kind of event the wait applies to: a prompt or a question, not
 *  a finished turn? */
export function isWaitEvent(raw) {
  return raw?.hook_event_name === "Notification" && raw.waiting_repeat !== true;
}

/** A timer that never holds the process open: nothing here is worth waiting
 *  for on the way out. */
function laterUnref(fn, ms) {
  const t = setTimeout(fn, ms);
  t.unref?.();
}

/** A cancellable one, for a held notification. */
function holdUnref(fn, ms) {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return t;
}

/**
 * Should this event put something on the desktop?
 *
 * Four gates, and three of them are about a burst rather than a single
 * notification — a channel that fires twelve times in a second is one the user
 * turns off within the minute:
 *
 *   - something an open deck would have played a tone for, per `isChimeEvent`
 *   - NOTHING LISTENING. A page is a better surface than this in every way, so
 *     wherever there is one, this stays out of the way.
 *   - NOT A REPLAY. The server replays events.jsonl into itself at boot to
 *     rebuild the ring, and that log holds every permission prompt of the last
 *     50MB. Without this gate, starting the deck would announce the entire
 *     history of the machine at once.
 *   - the session has not just been announced, per `quietFor`.
 */
export function shouldNotify(raw, { clients, replay, lastAt, now }) {
  if (!isChimeEvent(raw)) return false;
  if (clients > 0) return false;
  if (replay) return false;
  if (lastAt != null && now - lastAt < quietFor(raw)) return false;
  return true;
}

/** Is this event's session one the user muted? The same check the page makes
 *  (src/web/muted-sessions.ts), spelled here because the server cannot import
 *  the page's code. An event with no session id is never muted. */
export function isMuted(sessionId, muted) {
  return typeof sessionId === "string" && sessionId !== "" && Array.isArray(muted) && muted.includes(sessionId);
}

/**
 * The stateful wrapper index.mjs holds: the per-session memo, and the call out
 * to the OS.
 *
 * `notify` and `now` are injected so the suite drives this without a desktop
 * and without a clock.
 *
 * `enabled` USED TO BE READ ONCE at construction, on the argument that a switch
 * changing under a running process is one two events in the same second can
 * disagree about. That was right while the only way to set it was an
 * environment variable, which cannot change under a running process at all. It
 * is a user-facing switch now — deck-prefs.mjs, flipped from the sound menu —
 * and a mute that only takes effect after a restart is not a mute. So it may be
 * a function, asked per event; two events in the same second disagreeing is the
 * correct behaviour when somebody pressed the switch between them.
 *
 * `muted` answers which session ids the user silenced (deck-prefs.mjs
 * `mutedSessions`), asked per event like `enabled`, for the same reason: a mute
 * that waited for a restart would not be one.
 *
 * `wait` answers how many milliseconds a session must have waited before it is
 * announced (deck-prefs.mjs `notifyWaitSec`, #2050), asked per event like
 * `enabled`. 0 is today's behaviour exactly: nothing below changes. Above 0, a
 * prompt or question is held for that long by its own timer, one per session;
 * an event that answers the prompt drops it (`answersWait`: the canvas's own
 * rule, over the block `blockOf(sessionId)` reads for the session as it is
 * held), and when it fires everything is asked again (switch, mute, a page
 * having opened) before it goes out. `hold` / `release` are that timer,
 * injected for the suite.
 *
 * `pages` and `later` are for the held-back notice, which is said from a timer
 * rather than from an event: `pages` answers what `clients` answers for
 * `consider`, at the moment the window reopens, and `later` is that timer —
 * injected, like the clock, so the suite can reopen the window by hand.
 */
export function createBlockNotifier({ notify, product, now = Date.now, enabled = true, onError, pages = () => 0, later = laterUnref, muted = () => [], wait = () => 0, hold = holdUnref, release = h => clearTimeout(h), blockOf = () => null }) {
  const isEnabled = typeof enabled === "function" ? enabled : () => enabled;
  /** memo key (see `memoKeys`) → when it was last announced. Bounded by pruning on read: a
   *  long-lived server sees many sessions and this must not become a second
   *  ring nobody empties. */
  const seen = new Map();
  /** When each notification still inside the window went out, oldest first:
   *  never more than BURST_MAX of them. */
  const sent = [];
  /** How many the cap has held back since the window filled — a count, so a
   *  burst costs a number and not a list — and whether a timer will say so. */
  let held = 0;
  let waiting = false;
  /** session id → { timer, block }: the timer holding its notification for
   *  the wait, and the block it is about (see `answersWait`). */
  const held_ = new Map();

  const hasRoom = at => {
    while (sent.length > 0 && at - sent[0] >= BURST_MS) sent.shift();
    return sent.length < BURST_MAX;
  };

  const raise = (at, title, body, meta) => {
    sent.push(at);
    // Fire-and-forget, and the catch is not decoration. `notify` shells out —
    // osascript, PowerShell, notify-send — and on a Linux box with no
    // notification daemon the last of those simply is not there. A rejected
    // promise from a notification must never take down the ingest path that
    // every hook event in the process goes through.
    Promise.resolve(notify(title, body, meta)).catch(err => onError?.(err));
  };

  // The window reopens when the oldest notification in it leaves.
  const waitForRoom = at => {
    if (waiting) return;
    waiting = true;
    later(sayHeld, Math.max(0, sent[0] + BURST_MS - at));
  };

  // Once, for everything the cap held back. Not at all if the switch has been
  // turned off since, or a page has opened since: the page draws every one of
  // them, which is the rule `shouldNotify` keeps for a single event.
  function sayHeld() {
    waiting = false;
    const count = held;
    held = 0;
    if (count === 0 || !isEnabled() || pages() > 0) return;
    const at = now();
    if (!hasRoom(at)) {
      held = count;
      return waitForRoom(at);
    }
    const { title, body } = heldNotice(count, product);
    raise(at, title, body, { chime: "needs-input", who: HELD_WHO });
  }

  return {
    /** Returns what it did, for the tests and for nothing else. */
    consider(raw, { clients, replay = false }) {
      // Before the switch is asked: whatever the switch says now, a session
      // that moved on has nothing left to be told about.
      if (held_.size > 0) {
        const h = held_.get(raw?.session_id ?? "");
        if (h !== undefined && answersWait(raw, h.block)) drop(raw.session_id ?? "");
      }
      if (!isEnabled()) return "off";
      // A session the user muted never reaches the desktop. Before the memo, so
      // a muted event neither spends the burst cap nor starts a cooldown that
      // would swallow the same session's first alert after an unmute.
      if (isMuted(raw?.session_id, muted())) return "muted";
      const at = now();
      if (!passes(raw, { clients, replay, at })) return "skipped";
      const ms = isWaitEvent(raw) && !replay ? waitMs() : 0;
      if (ms > 0) {
        const sid = raw.session_id ?? "";
        // The same prompt said again (a retried hook) does not restart the
        // count: it began when it first began.
        if (held_.has(sid)) return "waiting";
        let block = null;
        try { block = blockOf(sid); } catch { block = null; }
        held_.set(sid, { block, timer: hold(() => {
          held_.delete(sid);
          // Everything may have changed while it waited.
          if (!isEnabled() || isMuted(raw.session_id, muted())) return;
          const later_ = now();
          const open = pages();
          if (!passes(raw, { clients: open, replay: false, at: later_ })) return;
          deliver(raw, later_);
        }, ms) });
        return "waiting";
      }
      return deliver(raw, at);
    },
  };

  function waitMs() {
    const ms = wait();
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  }

  function drop(sid) {
    const h = held_.get(sid);
    if (h === undefined) return;
    held_.delete(sid);
    release(h.timer);
  }

  function passes(raw, { clients, replay, at }) {
    const { own, also } = memoKeys(raw);
    const said = [own, ...also].map(k => seen.get(k)).filter(t => t != null);
    const lastAt = said.length ? Math.max(...said) : undefined;
    return shouldNotify(raw, { clients, replay, lastAt, now: at });
  }

  function deliver(raw, at) {
    const { own } = memoKeys(raw);
    // Remembered as said even when the cap holds it back: the held-back
    // notice speaks for it, and a repeat inside the cooldown is not a second
    // session to count.
    seen.set(own, at);
    for (const [key, when] of seen) if (at - when > QUIET_MS) seen.delete(key);
    if (!hasRoom(at)) {
      held += 1;
      waitForRoom(at);
      return "held";
    }
    const { title, body } = blockNotice(raw, product);
    // `who` alone as well: the desktop app shows its own name above every
    // notification, so the "— ccdeck" the title carries for osascript's sake
    // would be said twice there.
    // `session` so the desktop app's click opens that session in Chat
    // (desktop/session-link.mjs); the app checks it before it uses it.
    raise(at, title, body, { chime: chimeOf(raw), who: whoOf(raw), session: raw.session_id ?? null });
    return "notified";
  }
}
