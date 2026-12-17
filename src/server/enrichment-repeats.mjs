// A usage or context reading the page already has is not sent again.
//
// WHY. Every hook event of a session starts a transcript scan, and each scan
// answers with a UsageObserved and a ContextObserved (session-enrichment.mjs),
// throttled to once per few seconds but not gated on "did the reading change".
// A session in the middle of a tool call, or one that is only being talked to,
// reads the same totals pass after pass, and each pass went to the ring, to the
// log and to every page, where the reducer assigned the same numbers again and
// every surface that draws from the session was told it had changed. Codex
// does the same through its rollout watcher and its snapshot read.
//
// WHAT IS KEPT. For each session and each of the two kinds, the serialization
// of the last payload that went out and when. A payload that is byte for byte
// the last one for its session is dropped before it is numbered; anything that
// differs in any field, however small, goes, and replaces what is kept.
//
// WHAT THIS DOES NOT BREAK, in the order the cases were checked:
//
//  - A page that connects later is handed the ring and, behind its head, the
//    newest evicted value of each kind (evicted-enrichment.mjs). The value the
//    dropped event repeated is the one already there, so a new page sees the
//    current reading either way, and so does the boot replay of events.jsonl,
//    which is the same events in the same order minus the repeats.
//
//  - A session that starts again, ends or is reopened. SessionStart and
//    SessionEnd forget what is kept for it, and so does the deck forgetting the
//    session (forgetEnrichment) and a Clear (clearEnrichmentGates): the page
//    drops its fold with them, so the next reading has to be sent whole. A
//    /clear or a compaction moves the numbers anyway, and a reading that moves
//    is never a repeat.
//
//  - A page that lost the value some way this module cannot see. A repeat is
//    let through once REPEAT_RESEND_MS has passed since the same payload was
//    last sent, so no session can go longer than that with a reading the ring
//    has aged out. It costs one event per session and kind per minute instead
//    of one per scan.
//
// Only the deck's own synthetic events are weighed: a hook's POST that names
// these kinds is somebody else's event and goes through as it always did, and a
// replay is history, not a send.

/** How long a repeat is held back before it is sent anyway. */
export const REPEAT_RESEND_MS = 60_000;

/** Most readings kept: two kinds for each of the sessions the deck tracks. */
const MAX_KEPT = 1024;

const KINDS = new Set(["UsageObserved", "ContextObserved"]);

// "sid\0kind" -> { json, at }, in the order last written.
const kept = new Map();

/**
 * Whether this event repeats the last one sent for its session and kind, and
 * is to be dropped. Records it as sent when it is not. `raw` is the payload as
 * pushEvent holds it after the deck's token is taken out and the model stamped,
 * which is the payload every reader would have been given.
 *
 * `logged` answers whether this deck would write the event to events.jsonl. It
 * is part of what "the same" means: an event another deck was elected to write
 * (opts.persist false) is drawn here and not recorded, so the same event sent
 * again once this deck holds the log is NOT a repeat — it is the copy the log
 * does not have yet.
 */
export function isRepeatedReading(raw, source, opts, now = Date.now(), logged = () => true) {
  if (opts?.replay || source === "hook") return false;
  const kind = raw?.hook_event_name;
  if (!KINDS.has(kind)) return false;
  const sid = raw.session_id;
  if (typeof sid !== "string" || sid === "") return false;
  let json;
  try {
    json = JSON.stringify(raw);
  } catch {
    return false;
  }
  if (typeof json !== "string") return false;
  json = (logged() ? "L" : "-") + json;
  const key = `${sid}\0${kind}`;
  const prev = kept.get(key);
  if (prev && prev.json === json && now - prev.at < REPEAT_RESEND_MS && now >= prev.at) return true;
  kept.delete(key);
  kept.set(key, { json, at: now });
  if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
  return false;
}

/** Forget what was sent for one session: its next reading goes whole. */
export function forgetReadings(sid) {
  kept.delete(`${sid}\0UsageObserved`);
  kept.delete(`${sid}\0ContextObserved`);
}

/** Forget every session's, on a Clear. */
export function forgetAllReadings() {
  kept.clear();
}
