// pushEvent, the one door every event comes through — a hook's POST, a Codex
// rollout line, the boot replay and the synthetic events the enrichment sends
// back — and what it does to each on the way in: the deck's token taken out,
// the model stamped, the ring, one serialization shared by the SSE fan-out and
// the log, the desktop notification when no page is open, the away-update's
// activity, and the transcript scans that answer through it.
//
// These lived in src/server/index.mjs, after the ring. The modules this one
// imports reach pushEvent through event-sink.mjs, connected below as this
// module loads; index.mjs's routes import it from here. The bodies are
// unchanged.
import { noteToolAudit } from "./tool-audit.mjs";
import { panelProvenance } from "./panel-provenance.mjs";
import { PRODUCT } from "./brand.mjs";
import { createBlockNotifier } from "./block-notify.mjs";
import { notify as osNotify } from "./browser-react.mjs";
import { accountNotifySettings, normaliseNotifyWait, notificationsOn } from "./deck-prefs.mjs";
// The account notifier — a switch, a quota threshold, a reset, sessions stopped
// on a dead login — connected below to the same OS call the block notifier
// uses, and the door a stopped turn is reported through.
import { connectAccountNotify, noteHookStop } from "./account-watch.mjs";
import { noteLoginTurn } from "./login-refusal.mjs";
// The same stops, and what shows each session working again, for the Continue
// action and the automatic continue of background sessions (#2193).
import { noteStopContinue } from "./stop-continue.mjs";
// The settings as this process holds them — see prefs-state.mjs.
import { heldPrefs } from "./prefs-state.mjs";
// The deck's own token, taken back out of every event before the ring, the
// SSE fan-out or the log can hold it — see token-redact.mjs.
import { redactDeckToken } from "./token-redact.mjs";
// The ring every event is numbered and held in — see event-ring.mjs.
import { admitEvent, eventsSince } from "./event-ring.mjs";
// A usage or context reading the pages already have is not sent again — see
// enrichment-repeats.mjs.
import { forgetReadings, isRepeatedReading } from "./enrichment-repeats.mjs";
import { summarizeSessions } from "./session-summary.mjs";
// The SSE subscribers every event is broadcast to — see sse-clients.mjs.
import { notifyTrays, pageCount, sseClients, trayClients, writeSse } from "./sse-clients.mjs";
// Where the log is, which sessions this deck writes to it, and when it rolls
// over — see event-log.mjs.
import { eventLogPath, maybeRotatePersistFile, writesLogFor } from "./event-log.mjs";
import { appendLogLine } from "./log-writer.mjs";
// The away-update's word on whether a turn is running — see lifecycle.mjs.
import { shouldTrackActivity } from "./activity.mjs";
import { activity } from "./lifecycle.mjs";
// The session LRU and the transcript watch — see session-tracking.mjs.
import { outputWatch, touchSession } from "./session-tracking.mjs";
// How much the deck was used today, for the "active" report — see usage-day.mjs.
import { usageDay } from "./usage-day.mjs";
// What the deck learns about a session that its hooks never say, read off the
// transcript and sent back through pushEvent — see session-enrichment.mjs.
import { knownModelId, maybeAnnounceDeckName, maybeResolveContext, maybeResolveModel, maybeResolveSessionName, maybeResolveUsage } from "./session-enrichment.mjs";
// The Codex half: a session's rollout, found by id — see codex-enrichment.mjs.
import { maybeResolveCodex } from "./codex-enrichment.mjs";
// How many live Claude processes hold a session — see session-holders.mjs.
import { maybeCountHolders } from "./session-holders.mjs";
import { maybeFollowTerminal } from "./terminal-follow.mjs";
// The gate pushEvent asks before a transcript path is followed — see
// transcript-gate.mjs.
import { isClaudeTranscriptPath, noteRefusedTranscript } from "./transcript-gate.mjs";
// opencode and Copilot, which the deck hears through events alone — see
// provider-ids.mjs.
import { isEventOnly } from "./provider-ids.mjs";
// How the enrichment reaches pushEvent without importing this file — see
// event-sink.mjs. Connected below, as this module loads.
import { connectEventSink } from "./event-sink.mjs";
import { forgetHeldDeliver } from "./held-deliver.mjs";

// The modules that emit synthetic events send them here. pushEvent is a
// function declaration, so it already exists as this line runs, and nothing
// emits until a request or a timer startServer arms asks it to.
connectEventSink(pushEvent);

/**
 * One more reader of every event, connected by whoever needs it: the
 * account's session counts (session-counts.mjs), which keep the waiting and
 * running numbers the status frame carries. A slot rather than an import, so
 * a deck with the account off never loads the module and pays one null check
 * per event. Handed the payload after the token is taken out, its stamp, and
 * the options — a replay included, which the counts consume and activity does
 * not. A tap that throws is the tap's problem, never the event's.
 */
let eventTap = null;
export function connectEventTap(fn) {
  eventTap = typeof fn === "function" ? fn : null;
}

/**
 * Where a notification goes. The desktop app, while it is connected, raises it
 * itself — under its own name, icon and permission, with a click that opens its
 * window. Only when no app is listening does the OS helper speak.
 */
const deskNotify = (title, body, meta) => (trayClients.size > 0 ? notifyTrays(title, body, meta) : osNotify(title, body));

/**
 * The desktop notifier, built once per process.
 *
 * `enabled` is read here and not per event, so a switch cannot change under a
 * running server and let two events in the same second disagree about it. The
 * OS call is browser-react.mjs's — the same one Browser Watch has shipped on
 * all three platforms — so this is a second caller, not a second
 * implementation, and the platform quirks it already handles (argv rather than
 * interpolation on macOS, the WinRT toast on Windows, a missing notify-send on
 * Linux) are handled once.
 *
 * A failure goes to stderr and no further. The user cannot act on "your desktop
 * has no notification daemon" mid-session, the deck is not broken by it, and
 * every in-page surface still says everything it said before.
 */
const blockNotifier = createBlockNotifier({
  notify: deskNotify,
  product: PRODUCT,
  // A function, not a boolean: this is a switch a person flips from the sound
  // menu while the deck is running, and a mute that waited for a restart would
  // not be a mute. The env var still wins inside `notificationsOn`.
  enabled: () => notificationsOn(heldPrefs.current()),
  // Sessions the user muted, read from the same held prefs per event. The held
  // copy is already normalised (every read and write passes through
  // normalise), and isMuted checks the shape itself, so this is a field read
  // and not a whole normalise per hook event.
  muted: () => heldPrefs.current()?.mutedSessions,
  // How long a prompt must have waited before it is announced (#2050), read per
  // event from the same held prefs. 0, the default, is the old behaviour.
  wait: () => normaliseNotifyWait(heldPrefs.current()?.notifyWaitSec) * 1000,
  // The block a held notice is about, as the board folds it, read once when
  // the notice is held: who asked (root or which subagent), and whether the
  // Codex bridge raised it. The Notification is already in the ring by then
  // (admitEvent runs first), and this only runs for a held notice, not per
  // event. Later events are weighed against it by the canvas's own rule.
  blockOf: sid => summarizeSessions(eventsSince(0), { withBlock: true }).find(r => r.id === sid)?.block ?? null,
  // Asked again when the burst cap's window reopens, for the one notice that
  // stands for what it held back — see BURST_MAX.
  pages: () => pageCount(),
  onError: err => console.error(`${PRODUCT}: could not raise a desktop notification:`, err?.message ?? err),
});

/**
 * The account notifier's half of the same channel. Not gated on a page being
 * open, as the block notifier is: an open page plays a tone for a blocked
 * session, so the desktop stays out of its way, but no page says that the deck
 * moved your account or that a quota window filled — so these go out either
 * way. Each of its three switches is asked per notification, and the launch
 * veto still wins inside `accountNotifySettings`.
 */
connectAccountNotify({
  notify: deskNotify,
  product: PRODUCT,
  settings: () => accountNotifySettings(heldPrefs.current()),
  onError: err => console.error(`${PRODUCT}: could not raise an account notification:`, err?.message ?? err),
});

export function pushEvent(raw, source, opts = {}) {
  // First, before anything below can see it: the deck's own credential does not
  // belong in a store that is served without one. Every entry point to the
  // buffer, the SSE fan-out and events.jsonl passes through here, so this is
  // the single line that keeps it out of all three. See redactDeckToken.
  raw = redactDeckToken(raw);

  // Synchronous enrichment: if we already know this session's model, stamp
  // it on the payload so the client's recursive scanner picks it up — the
  // subagent's own model on a subagent's own event, never the root's. See
  // knownModelId.
  if (raw && typeof raw === "object" && raw.session_id && !raw.model) {
    const subagentKey = [raw.agent_id, raw.parent_tool_use_id].find(k => typeof k === "string" && k) ?? null;
    const modelId = knownModelId(raw.session_id, subagentKey);
    if (modelId) raw.model = modelId;
  }

  // A session that starts or ends is heard afresh: what was sent for it before
  // is forgotten, so its next usage and context readings go whole. A reading
  // the pages already hold goes no further (enrichment-repeats.mjs).
  if (!opts.replay && raw && typeof raw === "object" && (raw.hook_event_name === "SessionStart" || raw.hook_event_name === "SessionEnd") && typeof raw.session_id === "string") {
    forgetReadings(raw.session_id);
  }
  // A session that ended is no longer delivered to by itself ("Always deliver
  // for this session" is that session's, held-deliver.mjs).
  if (!opts.replay && raw && typeof raw === "object" && raw.hook_event_name === "SessionEnd" && typeof raw.session_id === "string") {
    forgetHeldDeliver(raw.session_id);
  }
  if (isRepeatedReading(raw, source, opts, Date.now(), () => !!eventLogPath() && opts.persist !== false && writesLogFor(raw))) return null;

  // Numbered, charged, held, and the ring evicted behind it — see admitEvent.
  const evt = admitEvent(raw, source, opts.receivedAt ?? Date.now());
  const seq = evt.seq;
  noteToolAudit(raw, source, opts);
  // Which sessions the Command Panel started, read off the same stream: its own
  // records, and the starts and ends it weighs them against (panel-provenance.mjs).
  panelProvenance.observe(raw, source, evt.receivedAt, opts);

  // Does this event reach the log at all? Not on a replay (it came from
  // there), not when the hook told us another deck owns this session's log,
  // and not when we have no log. Decided before serializing because it is half
  // of the answer to whether serializing is worth doing.
  const persisting = eventLogPath() && !opts.replay && opts.persist !== false && writesLogFor(raw);

  // One serialization, shared by both consumers — and skipped entirely when
  // neither wants it. This used to stringify the whole envelope twice on the
  // hottest path in the process (once for the SSE frame, once for the persist
  // line), and built the frame even with nobody subscribed: a headless deck
  // paid a full stringify per event for a string no one read, and boot replay
  // — which runs before the listener exists and never broadcasts — paid one
  // for every line of a log that rotates at 50MB. An event this deck is not
  // logging is still broadcast, so a subscriber alone is reason enough.
  //
  // Contained, because this line was fatal. `JSON.stringify` walks a value
  // recursively while `JSON.parse` does not, and the gap between the two is
  // enormous: measured on Node 22.14, parse accepts a body nested 4,194,303
  // deep and stringify gives up on the result at 4,021. So a payload in that
  // window parses cleanly and then throws `RangeError: Maximum call stack size
  // exceeded` out of here — and there is no promise on this path for the
  // route's `guard` to catch, because pushEvent is reached from inside a raw
  // `req.on("end")` listener. It was an uncaughtException, and Node's answer to
  // those is to exit. Measured against the real server: one POST of 24,378
  // bytes, nested 4,050 deep, to the credential-free `/api/event` — a
  // two-hundredth of the 5,000,000-character ingest cap — and the deck was
  // gone, with nothing on the socket to tell the poster why.
  //
  // The payload leaves the ring, not just this string, and that is the point.
  // admitEvent above already took the envelope, and a value nothing can
  // serialize is a value no reader can ever deliver: every `Last-Event-ID`
  // resume that replays it and every `GET /api/events` that writes it would
  // meet the same throw for as long as it stayed in the buffer, so one small
  // POST would poison both routes for the life of the entry. The envelope
  // therefore keeps its `seq` and loses its payload — the same replacement
  // envelopeJson makes for a reader, made once at the write instead of on every
  // read, and the same bargain about `seq`: a caller paging with `?since=`
  // walks past the hole rather than asking forever for what it cannot be given.
  //
  // Admitted as a stub rather than refused at ingest with a 400, deliberately.
  // Three of pushEvent's four callers have no HTTP peer to answer — Codex
  // rollout lines read off disk, the boot replay of events.jsonl, the synthetic
  // events the transcript scanners emit — so the containment has to live here
  // whatever the ingest route does, and a 400 on top would be a second
  // mechanism for a case this one already covers. It would also have to be paid
  // for: knowing a payload will not serialize means serializing it, which is
  // the second stringify per event on the hottest path in the process that the
  // paragraph above exists to have removed. The reason goes to stderr and not
  // to the wire, under the rule sendInternalError explains.
  let json = null;
  if (sseClients.size > 0 || persisting) {
    try {
      json = JSON.stringify(evt);
    } catch (err) {
      console.error(`${PRODUCT}: event ${seq} could not be serialized:`, err);
      evt.payload = null;
      evt.unserializable = true;
      json = JSON.stringify(evt);
    }
  }

  if (sseClients.size > 0) {
    const line = `id: ${seq}\nevent: hook\ndata: ${json}\n\n`;
    // writeSse may drop a client mid-loop; deleting from a Set while iterating
    // it is well defined and skips only the entry removed.
    for (const res of sseClients) writeSse(res, line);
  }

  // The desktop, when there is no page to tell.
  //
  // Placed here rather than in a route handler because every path that can
  // produce a permission prompt comes through pushEvent — the hook POST, a
  // replay, and the transcript scanners — and `sseClients.size` read at this
  // exact point is the honest answer to "is anybody being shown this by any
  // other means". The web notifier owns the case where a page exists, and this
  // owns the case where none does; the two never both fire, and neither has to
  // know the other exists. block-notify.mjs holds the gates and the cooldown.
  blockNotifier.consider(raw, { clients: pageCount(), replay: !!opts.replay });

  // A turn this machine's Claude Code ended on an expired login or a usage
  // limit: one notification for the incident, and an auto-switch tick now
  // rather than at the next interval (account-watch.mjs). A hook's own post
  // only — a replay is history, and the scanners never send one.
  //
  // Never for opencode or Copilot: both act on Claude accounts and Claude's
  // resume, and their stop is neither, whatever its payload says.
  if (source === "hook" && !opts.replay && !isEventOnly(raw?.provider)) {
    noteHookStop(raw, evt.receivedAt);
    noteStopContinue(raw, evt.receivedAt);
    // And the account card: a turn refused on the live login marks it "Sign
    // in again", and a turn that finished takes the mark off (login-refusal.mjs).
    noteLoginTurn(raw, evt.receivedAt);
  }

  // Persisted history is not current activity. Fresh recovery snapshots are
  // current evidence even though they bypass replayed-tool accounting.
  if (shouldTrackActivity(raw, opts)) activity.note(raw, evt.receivedAt);
  if (eventTap) {
    try { eventTap(raw, evt.receivedAt, opts); } catch { /* the event goes on */ }
  }

  if (persisting) {
    // Fire-and-forget append. JSONL = newline-delimited JSON, so the whole line
    // has to reach the file as one write — this used to be `appendFile`, which
    // splits anything over 512 KiB into separate appends and let another
    // event land in the middle of a large tool response. See appendLogLine.
    //
    // Note this runs AFTER redactDeckToken above, as every path to the log
    // does: the string being written is the one serialization of the event the
    // SSE frame also used, and the token was taken out of the payload before
    // either existed.
    const line = json + "\n";
    appendLogLine(eventLogPath(), line);
    // Throttled check — every 30s, or every fifth of the threshold written,
    // whichever comes first. The byte arm is what keeps the 50 MB cap from
    // being advisory at any real ingest rate; see maybeRotatePersistFile.
    maybeRotatePersistFile(Buffer.byteLength(line));
  }

  // Note the session so the caches the scanners below fill can expire by
  // least-recent use. Replays are excluded: they fill nothing, and a boot
  // replay of a log spanning weeks would otherwise churn the whole LRU through
  // dead session ids before the first live event even arrives.
  if (!opts.replay && raw && typeof raw === "object") touchSession(raw.session_id);

  // A session the reader named in the deck is told its name once per run, on
  // the first live word from it (internal #101, session-enrichment.mjs). Its
  // own traffic only: a hook, or the rollout watcher's line.
  // The deck names Claude and Codex sessions only (session-deck-names.mjs), so
  // an opencode or Copilot session has no name to be told and is never looked
  // up as a Claude one that might.
  if (!opts.replay && (source === "hook" || source === "codex") && raw && typeof raw === "object" && !isEventOnly(raw.provider)) {
    maybeAnnounceDeckName(raw, source === "codex" || raw.provider === "codex" ? "codex" : "claude");
  }

  // Kick off async transcript scans. Model and usage are both re-read
  // periodically (throttled to 2.5s per session) so the cost columns track
  // running totals as the session progresses and late subagent models still
  // land; ModelObserved is only emitted when the resolved set changes. Both
  // result in synthetic events.
  // Provider gates the path: Claude reads transcript_path; Codex reads its
  // rollout JSONL under ~/.codex/sessions/. The Claude scanners short-circuit
  // when transcript_path is absent (always the case for Codex hooks).
  if (source === "codex" && !opts.replay && raw?.hook_event_name === "UsageObserved") {
    maybeResolveCodex(raw, { persist: opts.persist });
  }
  if (source === "hook" && !opts.replay) {
    // A hook is somebody running the CLI, which is what the day's usage counts.
    usageDay.noteUse(raw);
    if (raw && raw.provider === "codex") {
      maybeResolveCodex(raw);
    } else if (isEventOnly(raw?.provider)) {
      // opencode and Copilot: nothing to read. Their events are the whole of
      // what the deck knows, and a `transcript_path` one of them carries
      // (Copilot's hooks may send one) names a file in that CLI's own format,
      // which no Claude scanner below may parse, and which the output watch
      // must not follow either. The project is its cwd, as Codex's is.
      usageDay.noteFolder(raw?.cwd);
    } else if (!raw?.transcript_path || isClaudeTranscriptPath(raw.transcript_path)) {
      // The gate is here, once, rather than repeated in the four scanners
      // below it: this is the single door a caller-chosen path comes through,
      // and all four read the same field off the same payload. A payload with
      // no transcript_path at all still goes through — every one of them
      // early-returns without it, and Codex hooks never send one — so the
      // ordinary event costs nothing but the absent-field test.
      maybeResolveModel(raw);
      maybeResolveUsage(raw);
      maybeResolveContext(raw);
      maybeResolveSessionName(raw);
      maybeCountHolders(raw);
      maybeFollowTerminal(raw);
      // Where the transcript IS, learned from the one place it is free. The
      // four scanners above read it on this event; the watch reads it between
      // events, which is the whole of what it adds.
      if (raw?.transcript_path) {
        outputWatch.note(raw.session_id, raw.transcript_path);
        usageDay.noteProject(raw.transcript_path);
      }
    } else {
      noteRefusedTranscript(raw.transcript_path);
    }
  } else if (source === "codex" && !opts.replay) {
    // Codex has no hooks: its sessions arrive from the rollout watcher, which
    // emits only what a rollout gains while the deck watches. That is use too.
    usageDay.noteUse(raw);
    usageDay.noteFolder(raw?.cwd);
  }

  return evt;
}
