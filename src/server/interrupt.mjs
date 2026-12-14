// A turn that was cut short, as Claude Code says it.
//
// Claude Code does NOT fire `Stop` when a turn is interrupted (Esc, Ctrl+C, a
// permission denial that ends the turn): the hooks reference says so in as many
// words. Until it grew its own event, the deck saw nothing at all, and the card
// went on reading "Working" until the idle prompt a minute later, or until the
// stale sweep gave up on it after 90 minutes.
//
// `Interrupt` (Claude Code 2.1.335 and later) fires when an interrupt ends the
// MAIN conversation's turn. Its payload adds three fields to the common ones:
//
//   source  "user" | "session" | "system"   who stopped it
//   reason  "stop" | "permission_denied" | "rewind" | "other"
//   via     "terminal" | "client"           optional, where the request came from
//
// Read here, once, for both halves of the deck: the page draws the "Interrupted"
// label on the card from it, and the server folds it into the session rows that
// `ccdeck tui` and the remote devices read.
//
// EVERY VALUE OFF THE PAYLOAD IS TREATED AS HOSTILE. `/api/event` takes a post
// without the deck's token. Only a value from the fixed sets above is kept; any
// other, a future one included, is "other".

export const INTERRUPT = "Interrupt";

/**
 * The first Claude Code that knows the event, and why that is a gate rather
 * than a detail: an older one does not skip a hook event it does not know —
 * until 2.1.101 an unrecognised event name in settings.json made Claude Code
 * ignore the whole FILE. installer.mjs adds the entry only where every Claude
 * Code it can find is at least this one.
 */
export const INTERRUPT_SINCE = "2.1.335";

const SOURCES = new Set(["user", "session", "system"]);
const REASONS = new Set(["stop", "permission_denied", "rewind", "other"]);

/** The facts of one Interrupt, `{ source, reason, at }`, or null for any other
 *  event. `at` is the caller's clock: the envelope's `receivedAt` on the page,
 *  the server's own on the way in. A request that does not say who sent it is
 *  a person, as the reference reads it. */
export function interruptOf(raw, at) {
  if (!raw || typeof raw !== "object" || raw.hook_event_name !== INTERRUPT) return null;
  const source = typeof raw.source === "string" && SOURCES.has(raw.source) ? raw.source : "user";
  const reason = typeof raw.reason === "string" && REASONS.has(raw.reason) ? raw.reason : "other";
  return { source, reason, at };
}
