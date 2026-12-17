// What the deck learns about a session that its hooks never say: the model,
// the token spend, the session's name and recap, what it is doing now, and the
// context it is carrying — each read off the session's transcript (or, for a
// Codex session's memory files, off its working tree) and sent on as a
// synthetic event. And, for a background session, the line Claude Code's own
// agent view shows, read off its job folder (see claude-jobs.mjs).
//
// This lived in src/server/index.mjs, between the log rotation and the Codex
// rollout reader. pushEvent asks it to look at every live hook event, and it
// answers through pushEvent, which it reaches through event-sink.mjs so that
// the two need not import each other. Its per-session caches are its own:
// pushEvent asks knownModelId for the stamp, forgetSession
// (session-tracking.mjs) calls forgetEnrichment when it forgets a session, and
// handleClear (clear-route.mjs) calls clearEnrichmentGates on a Clear. The
// readers, the throttles and the emits are unchanged.
import { readdir } from "node:fs/promises";
import { forgetAllReadings, forgetReadings } from "./enrichment-repeats.mjs";
import { join } from "node:path";
// Which memory files a session has in scope, CLAUDE.md or AGENTS.md — see
// memory-files.mjs.
import { scanAgentsMdFiles, scanClaudeMdFiles } from "./memory-files.mjs";
// Claude Code's "※ recap:" line — see session-recap.mjs.
import { RECAP_MARK } from "./session-recap.mjs";
// The breakdown Claude Code's /context writes — see context-snapshot.mjs.
import { mayMoveSnapshot } from "./context-snapshot.mjs";
// What the session is doing now, folded off the same tail — see
// session-activity.mjs.
import { foldActivityLine, newActivityState } from "./session-activity.mjs";
// The shared transcript cursor every pass below reads through — see
// transcript-scan.mjs.
import { pendingName } from "./claude-pending-name.mjs";
import { claudeSessionName, copyUsageBucket, hasSpend, mergeUsageByModel, newUsageTotals, scanTranscript } from "./transcript-scan.mjs";
// event-pipeline.mjs's pushEvent, reached without importing it — see
// event-sink.mjs.
import { pushEvent } from "./event-sink.mjs";
// One read per session at a time, and none inside the window — the gate each
// pass below keeps. See session-read-gate.mjs.
import { sessionReadGate } from "./session-read-gate.mjs";
// The names a reader gave sessions in the deck (internal #101).
import { deckNameFor } from "./session-deck-names.mjs";

/**
 * The session a hook payload is about and the transcript it names, or null when
 * it names either one not at all. The model, usage, naming and context passes
 * below each begin here, because each reads that transcript for that session
 * and has nothing to do without both; it was the same four lines at the top of
 * all four.
 *
 * Pure and exported for its test. The passes reduce it to "a read was
 * scheduled or it was not", which a test can only watch through a throttle and
 * a filesystem.
 */
export function transcriptTarget(payload) {
  if (!payload || typeof payload !== "object") return null;
  const sid = payload.session_id;
  const tp = payload.transcript_path;
  if (!sid || !tp) return null;
  return { sid, tp };
}

// ─── Model enrichment ────────────────────────────────────────────────────
// CC's hook payloads never carry the `model` field — but every hook
// references a `transcript_path` JSONL that contains lines like
// `"model":"claude-opus-4-7"`. We re-read the tail of that file on every
// event for the session (throttled to MODEL_READ_THROTTLE_MS), cache the
// resolved root + subagent models, and (a) inject `model` into subsequent
// payloads for that session before broadcasting, (b) emit a synthetic
// `ModelObserved` event whenever that set CHANGES, so the client backfills
// agents created before the model was resolved. The cache is the emit
// filter, not a read filter: reading once per session meant a subagent
// model that only appears after the root is known was never picked up.
const modelBySession = new Map();         // sessionId -> { rootModel, subsSig, subagentModels }
const MODEL_READ_THROTTLE_MS = 2500;
const modelReads = sessionReadGate(MODEL_READ_THROTTLE_MS);

/** The cache entry is `{ rootModel, subsSig }`, but `payload.model` is a
 *  model *string* — that is the only shape the client's recursive scanner
 *  reads. Returns the root model id, or null when the session resolved
 *  only subagent models and has no root model yet. */
export function cachedModelId(cached) {
  const rootModel = cached?.rootModel;
  return typeof rootModel === "string" && rootModel ? rootModel : null;
}

/** The model already resolved for whoever this payload is about, or null —
 *  what pushEvent stamps on a payload that arrives without one. A payload that
 *  names a subagent (`agent_id`, or the legacy `parent_tool_use_id`) is that
 *  subagent's own traffic and gets its model from the transcript scan's map,
 *  or nothing: the root's model on it overwrote the subagent's on its card,
 *  and nothing ever sent the right one again. */
function knownModelId(sid, subagentKey = null) {
  const cached = modelBySession.get(sid);
  if (!subagentKey) return cachedModelId(cached);
  const subs = cached?.subagentModels;
  const model = subs && Object.hasOwn(subs, subagentKey) ? subs[subagentKey] : null;
  return typeof model === "string" && model ? model : null;
}

/** Read the main session JSONL. Returns the root model and any
 *  legacy-schema subagent models (older CC versions kept subagent blocks
 *  inline with `isSidechain:true` + `parentToolUseID`). Current CC versions
 *  store subagents in `<sessionDir>/subagents/agent-<id>.jsonl` — those are
 *  handled by `readSubagentsFromDir` below. */
export async function readModelFromTranscript(path) {
  const state = await scanTranscript(path);
  if (!state) return null;
  const rootModel = state.rootModel ?? state.lastModel;
  const subagentModels = { ...state.subagentModels };
  if (!rootModel && Object.keys(subagentModels).length === 0) return null;
  return { rootModel, subagentModels };
}

/** Newer CC schema (~2026-06): each subagent turn writes its OWN file at
 *  `<projects>/<slug>/<sessionId>/subagents/agent-<agentId>.jsonl` with a
 *  sidecar `.meta.json` carrying `{agentType, description}`. The hook
 *  payload's `agent_id` matches the file's <agentId>, so the reducer can
 *  attribute via the existing `subagentModels` map (it keys by parentToolUseId
 *  but the reducer looks up `${sessionId}::${key}` and the subagent node id
 *  is built from `agent_id` — identical lookup either way).
 *
 *  Returns `{ models: { [agentId]: model }, usage: <summed totals|null> }` over
 *  every agent-*.jsonl in the directory, or null when there is no such
 *  directory — which is every Codex session and every legacy-schema Claude one.
 *
 *  WHY IT RETURNS USAGE AND NOT ONLY MODELS (#685). `scanTranscript` folds a
 *  file's usage totals whether or not anyone asks for them, so this walk has
 *  been computing every subagent's spend and dropping it on the floor, while
 *  the session's totals came from the main transcript alone — and the main
 *  transcript does not restate a subagent's turns. Measured on one real
 *  session on the reporter's machine: 40.4M cache-read tokens in the main
 *  JSONL against 217.7M across its twenty subagent files, so the deck was
 *  reporting about a sixth of what the session actually cost.
 *
 *  WHY THE TOTALS ARE SUMMED HERE RATHER THAN SHIPPED PER AGENT. The obvious
 *  shape is a `{ [agentId]: totals }` map so each subagent card can price its
 *  own spend, and the cost of that shape is set by CC and not by us: #611
 *  measured live sessions holding 198 and 133 of these files, and this machine
 *  has one holding 397. At ~200 bytes an entry on a 2.5 s cadence that is
 *  ~80 KB per pass into the SSE fan-out, the event ring and events.jsonl —
 *  ~115 MB an hour into a log that rotates at 50 MB. One summed object is
 *  ~150 bytes whatever the session delegates, so the session total is exact
 *  and constant-cost, and per-card attribution stays a separate question.
 *
 *  `usageByModel` is summed on the same terms and for the same reason (#686):
 *  a subagent runs on whatever model its Task was given, which is routinely not
 *  its parent's — the deck already reads a per-agent `models` map three lines
 *  up precisely because of that — so folding delegated tokens into the session
 *  total without their model would price a Haiku subagent's spend at the root's
 *  Opus rate. It stays constant-cost the way the flat total does: the key count
 *  is the number of MODELS a session touched, two or three, not the number of
 *  files it delegated to.
 *
 *  EVERY `agent-*.jsonl`, AT EVERY DEPTH (#1749). This took hex ids at the top
 *  of the directory only, and CC writes two more kinds: a labelled agent, whose
 *  id is `a<label>-<16 hex>` (the memory extractor is `aextract_memories-…`),
 *  and every agent a workflow starts, which lands in
 *  `subagents/workflows/<run>/agent-<id>.jsonl`. CC's own lister accepts
 *  `agent-(.+).jsonl` at any depth below `subagents/`, so this does too, and the
 *  id is what the name carries — the same `agent_id` its hooks report. */
async function readSubagentsFromDir(transcriptPath) {
  // Subagent dir sits next to the main jsonl: <dir>/<sessionId>/subagents/
  // Derive from transcript_path by stripping the .jsonl suffix.
  if (!transcriptPath || typeof transcriptPath !== "string") return null;
  const sessionDir = transcriptPath.replace(/\.jsonl$/i, "");
  const files = await listSubagentTranscripts(join(sessionDir, "subagents"));
  if (!files) return null;
  const models = {};
  const usage = newUsageTotals();
  const usageByModel = {};
  let spent = false;
  for (const { agentId, full } of files) {
    try {
      // Same incremental cursor as the main transcript. Last-seen claude-*
      // model wins — subagents may switch model mid-turn (Sonnet → Haiku for
      // tool-call fallback etc.).
      const state = await scanTranscript(full);
      if (!state) continue;
      if (state.lastModel) models[agentId] = state.lastModel;
      // The cursor makes this cumulative and idempotent: `state.usage` is the
      // whole file's totals however many passes it took to fold them, so
      // re-summing every pass restates the same number rather than growing it.
      for (const k of Object.keys(usage)) usage[k] += state.usage[k];
      // Idempotent on the same argument as the line above: each file's split is
      // its own cumulative totals, so re-summing every pass restates the map
      // rather than growing it.
      mergeUsageByModel(usageByModel, state.usageByModel);
      if (hasSpend(state.usage)) spent = true;
    } catch { /* skip unreadable file */ }
  }
  const hasModels = Object.keys(models).length > 0;
  if (!hasModels && !spent) return null;
  return {
    models: hasModels ? models : null,
    usage: spent ? usage : null,
    usageByModel: spent ? usageByModel : null,
  };
}

// A subagent's transcript as CC names it, capturing the agent id.
const SUBAGENT_FILE_RE = /^agent-(.+)\.jsonl$/i;

/** Every subagent transcript below `subDir`, at any depth, as `{ agentId, full }`,
 *  or null when there is no such directory. Iterative rather than recursive, and
 *  a symlinked folder is not followed, so a tree that loops back on itself is
 *  listed once. A folder that goes away mid-walk is skipped, like an unreadable
 *  file is below. */
async function listSubagentTranscripts(subDir) {
  let top;
  try { top = await readdir(subDir, { withFileTypes: true }); } catch { return null; }
  const found = [];
  const pending = [[subDir, top]];
  while (pending.length > 0) {
    const [dir, entries] = pending.pop();
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        try { pending.push([full, await readdir(full, { withFileTypes: true })]); } catch { /* gone since */ }
        continue;
      }
      const m = SUBAGENT_FILE_RE.exec(e.name);
      if (m) found.push({ agentId: m[1], full });
    }
  }
  return found;
}

// One walk of `<sessionDir>/subagents/` serves both the model pass and the
// usage pass. The two are throttled independently but fire from the same hook
// events, so without this the directory — up to a few hundred files — would be
// listed and stat-ed twice per window for the same answer. The TTL sits under
// MODEL_READ_THROTTLE_MS so two callers inside one window share a walk and the
// next window always gets a fresh one.
const subagentDirScans = new Map();  // transcriptPath -> { at, promise }
const SUBAGENT_DIR_TTL_MS = 2000;

function scanSubagentDir(transcriptPath) {
  if (!transcriptPath || typeof transcriptPath !== "string") return Promise.resolve(null);
  const now = Date.now();
  // Expiry is the eviction rule: an entry outlives its window by nothing, so
  // the map holds at most one entry per session read in the last two seconds.
  for (const [k, v] of subagentDirScans) {
    if (now - v.at >= SUBAGENT_DIR_TTL_MS) subagentDirScans.delete(k);
  }
  const memo = subagentDirScans.get(transcriptPath);
  if (memo) return memo.promise;
  const promise = readSubagentsFromDir(transcriptPath).catch(() => null);
  subagentDirScans.set(transcriptPath, { at: now, promise });
  return promise;
}

function maybeResolveModel(payload) {
  const target = transcriptTarget(payload);
  if (!target) return;
  const { sid, tp } = target;
  // Re-read on every event for this session — the cache was preventing us
  // from picking up subagent models that arrive after the root is known.
  // Throttle so we don't thrash the filesystem.
  modelReads.run(sid, () => Promise.all([readModelFromTranscript(tp), scanSubagentDir(tp)])
    .then(([result, dir]) => {
      const rootModel = result?.rootModel ?? null;
      // Merge legacy (inline isSidechain) + new (subagents/ dir) maps. Dir
      // wins on conflict since current CC only writes to the dir.
      const subagentModels = { ...(result?.subagentModels ?? {}), ...(dir?.models ?? {}) };
      if (!rootModel && Object.keys(subagentModels).length === 0) return;
      const prev = modelBySession.get(sid);
      const subsSig = JSON.stringify(subagentModels);
      if (prev && prev.rootModel === rootModel && prev.subsSig === subsSig) return;
      modelBySession.set(sid, { rootModel, subsSig, subagentModels });
      pushEvent({
        hook_event_name: "ModelObserved",
        session_id: sid,
        model: rootModel,
        subagentModels,
      }, "internal");
    }));
}

// ─── Usage enrichment ────────────────────────────────────────────────────
// Same story as the model: token counts (input/output/cache) are missing
// from every CC hook payload but present on every assistant message in
// the transcript JSONL as a `"usage":{…}` block. We sum them across the
// whole transcript and ship a synthetic UsageObserved event so the
// session's root agent gets accurate cumulative usage (and therefore the
// cost columns actually have something to multiply by).
const USAGE_READ_THROTTLE_MS = 2500;
const usageReads = sessionReadGate(USAGE_READ_THROTTLE_MS);

// Every entry carries its own usage object and we sum every occurrence, so
// the totals are cumulative over the whole transcript — the running state
// keeps them across passes and each pass only adds the newly appended blocks.
//
// ONE FILE, which is the whole file and no more. This reads the path it is
// given; the session's delegated spend lives in the sibling `subagents/`
// directory and is added by `sessionUsageTotals` below. Kept separate because
// the two are read on different cadences by different callers and the tests
// that pin the cursor arithmetic pin it one file at a time.
export async function readUsageFromTranscript(path) {
  const state = await scanTranscript(path);
  if (!state) return null;
  const totals = { ...state.usage };
  if (!hasSpend(totals)) return null;
  return totals;
}

/** One transcript's totals broken out by the model that produced them, or null
 *  when the scan attributed nothing.
 *
 *  A SECOND EXPORT rather than one more key on the object above, and the reason
 *  is that object's contract: `readUsageFromTranscript` is asserted with
 *  `toEqual` on its whole shape, so a key added to it is a key every caller and
 *  every fixture has to learn about. This costs no extra read — `scanTranscript`
 *  hands back the state it already folded and coalesces concurrent callers onto
 *  one pass — so the pair reads the file exactly as often as the single call
 *  did. */
export async function readUsageByModelFromTranscript(path) {
  const state = await scanTranscript(path);
  if (!state) return null;
  const out = {};
  for (const [model, u] of Object.entries(state.usageByModel)) {
    if (!hasSpend(u)) continue;
    out[model] = copyUsageBucket(u);
  }
  return Object.keys(out).length ? out : null;
}

/** The session's whole spend split by model — its own turns plus every
 *  subagent's, merged (#686).
 *
 *  The counterpart of `sessionUsageTotals` below and read from the same two
 *  places, so the split and the total it splits are always a description of the
 *  same bytes. A subagent runs on the model its Task was given, which is
 *  routinely not its parent's, so a session sum that carried only the root's
 *  models would price delegated tokens at whatever the root is on now — the
 *  same mistake as the one being fixed, one level in. */
export async function sessionUsageByModel(transcriptPath) {
  const [own, dir] = await Promise.all([
    readUsageByModelFromTranscript(transcriptPath),
    scanSubagentDir(transcriptPath),
  ]);
  if (!own && !dir?.usageByModel) return null;
  const out = mergeUsageByModel({}, own);
  mergeUsageByModel(out, dir?.usageByModel);
  return Object.keys(out).length ? out : null;
}

/**
 * Everything a Claude session has spent: its own turns plus every subagent it
 * ran. Returns null when the session has spent nothing yet.
 *
 * WHAT THIS NUMBER MEANS, and why it is one number (#685). A session is a
 * bill, and delegating work does not move any of it somewhere else — the
 * subagent's tokens are charged to the same account on the same invoice. The
 * two halves live in two places on disk because CC writes them there:
 * `<sessionId>.jsonl` for the root's turns, `<sessionId>/subagents/agent-*.jsonl`
 * for each delegated one, with no overlap between them (verified against real
 * transcripts: a session holding 397 subagent files had zero `isSidechain`
 * lines in its main JSONL). Summing the two therefore counts every token
 * exactly once, and the reducer ASSIGNS the result rather than adding it, so a
 * pass that lands twice restates the same total instead of doubling it.
 *
 * The one place the two files did overlap is the `toolUseResult` block a
 * finished Task leaves on the parent's line, which restates the subagent's
 * last turn; `billedUsageText` cuts that out of the scan so this sum stays a
 * sum of distinct tokens.
 */
export async function sessionUsageTotals(transcriptPath) {
  const [own, dir] = await Promise.all([
    readUsageFromTranscript(transcriptPath),
    scanSubagentDir(transcriptPath),
  ]);
  const delegated = dir?.usage ?? null;
  if (!own && !delegated) return null;
  const totals = own ? { ...own } : newUsageTotals();
  if (delegated) for (const k of Object.keys(totals)) totals[k] += delegated[k] ?? 0;
  return totals;
}

function maybeResolveUsage(payload) {
  const target = transcriptTarget(payload);
  if (!target) return;
  const { sid, tp } = target;
  usageReads.run(sid, () => Promise.all([sessionUsageTotals(tp), sessionUsageByModel(tp)])
    .then(([usage, usageByModel]) => {
      if (!usage) return;
      // `usageByModel` rides on the same event because it is the same
      // measurement, read from the same two places by the same walk — the main
      // transcript and the `subagents/` directory — so the split and the total
      // it splits cannot describe two different moments of the session. Sent
      // even when null: an absent split has to CLEAR a stale one on the client,
      // for the reason the flat totals are assigned rather than added.
      pushEvent({ hook_event_name: "UsageObserved", session_id: sid, usage, usageByModel }, "internal");
    }));
}

// ─── Session-name enrichment ─────────────────────────────────────────────
// WHY THIS IS NOT A TAIL READ. The obvious shape for "get the newest naming
// record out of a 46 MB file" is to read the last N KB and parse backwards, and
// it is the wrong shape here for two reasons, one of them measured.
//
// The measured one: the density is not uniform, so no N is safe. Back-scanning
// from an arbitrary point in the 46.4 MB transcript to the nearest `ai-title`
// costs p50 38 KB but p95 227 KB, p99 511 KB and 723 KB worst case, because a
// single line in that file reaches 710 KB — one big tool result evicts every
// naming record from any window you picked. A 256 KB tail covers 95.9% of
// positions, 512 KB covers 99.1%, and the last percent still needs a megabyte.
//
// The structural one: it would be a second reader of bytes this process is
// already reading. `scanTranscript` keeps a per-path CURSOR and folds each
// appended line exactly once, for the model, the usage totals and the context
// counts alike. Folding two more fields into that pass (see
// `foldSessionNamingLine`) costs no read at all, sees every record rather than
// a window of them, and cannot be defeated by a 710 KB line.
//
// That also settles the trigger. With a tail read the trigger IS the cost
// control, so you have to pick a boundary and `Stop` is the honest one. With a
// cursor the bytes are read once whoever asks, so the trigger only decides how
// LATE the name appears — and gating on `Stop` would hold a name the scan
// already has until the turn ends, for a saving of zero. So this runs off any
// hook event like its three neighbours, throttled per session, and the throttle
// matches MODEL_READ_THROTTLE_MS so the two passes coincide and share one
// in-flight scan.
//
// The emit is what is actually kept rare, and it is gated on a CHANGE: with 685
// records carrying 2 distinct values, a per-pass emit would be ~683 events
// saying nothing. Sessions that never get named emit nothing at all.
const nameBySession = new Map();        // sid -> `${sessionName}\0${aiTitle}`
const nameReads = sessionReadGate(MODEL_READ_THROTTLE_MS);

/** The naming the cursor has folded so far, or null when the scan has nothing.
 *
 *  NOT exported, and the comment here used to say it was — "beside
 *  readContextFromTranscript … the rule is worth pinning directly rather than
 *  through a live server" — which stated a test contract no test had (#798).
 *  What is worth pinning is the parsing, and that is `foldSessionNamingLine`,
 *  which IS exported and which session-name.test.ts drives line at a time the
 *  way `foldTranscriptLine` does. This wrapper is a scan and two null checks.
 *
 *  The recap comes back beside the naming because it comes off the same scan:
 *  `naming` is null when the transcript has no naming record, `recap` when no
 *  recap is standing. See session-recap.mjs, and `noteRecap` below. */
async function readSessionNamingFromTranscript(path) {
  const state = await scanTranscript(path);
  if (!state) return null;
  // The agent-name is the one Claude Code prints under its prompt; the custom
  // title stands in only without one (transcript-scan.mjs, claudeSessionName).
  const name = claudeSessionName(state);
  const naming = (name || state.aiTitle)
    ? { name: name ?? null, aiTitle: state.aiTitle }
    : null;
  return { naming, recap: state.recap ?? null };
}

function maybeResolveSessionName(payload) {
  const target = transcriptTarget(payload);
  if (!target) return;
  const { sid, tp } = target;
  nameReads.run(sid, () => readSessionNamingFromTranscript(tp)
    .then(read => {
      if (!read) return;
      noteRecap(sid, read.recap);
      const naming = read.naming;
      if (!naming) return;
      // A name waiting for a live Claude's next prompt is the one drawn until
      // then, over the old one the transcript still holds; once it is let go,
      // the transcript's differs from it and is said again on the next pass.
      const name = pendingName(sid) ?? naming.name ?? null;
      const sig = `${name ?? ""}\u0000${naming.aiTitle ?? ""}`;
      if (nameBySession.get(sid) === sig) return;
      nameBySession.set(sid, sig);
      pushEvent({
        hook_event_name: "SessionNamed",
        session_id: sid,
        sessionName: name,
        sessionTitle: naming.aiTitle ?? null,
      }, "internal");
    }));
}

// ─── The deck's own name for a session (internal #101) ──────────────────
// A name typed in the deck rides SessionNamed as `deckName`
// (session-deck-names.mjs). The route announces a change as it is kept, and
// that event is logged, so a reload and a restart replay it. What this adds is
// the session heard from again after a restart whose log no longer holds the
// announce (a rotation, a Clear): its first live event tells the pages once.
// Once per session per run, and again after forgetSession or a Clear — the
// gate below, which both drop.
const deckNameAnnounced = new Set();      // sid already told this run

/** Tell every page a session's deck name (or that it was cleared, null), and
 *  anything else the same SessionNamed says (`also`: the provider's new name,
 *  when a rename reached it). */
function announceDeckName(sid, name, opts, also) {
  deckNameAnnounced.add(sid);
  pushEvent({ hook_event_name: "SessionNamed", session_id: sid, deckName: name, ...also }, "internal", opts);
}

/** On a session's live event: its kept name, once, if it has one. After the
 *  event that carried it is in the ring — never inside its push. */
function maybeAnnounceDeckName(payload, provider) {
  const sid = payload?.session_id;
  if (typeof sid !== "string" || !sid || deckNameAnnounced.has(sid)) return;
  deckNameAnnounced.add(sid);
  const name = deckNameFor(provider, sid);
  if (!name) return;
  // Not logged: the log holds the write that set it, or lost it to a
  // rotation, and this re-announce happens every run.
  queueMicrotask(() => announceDeckName(sid, name, { persist: false }));
}

// ─── Session recap ───────────────────────────────────────────────────────
// Claude Code's "※ recap:" line (see session-recap.mjs). It comes off the
// transcript cursor like the naming above, and its emit is gated the same way:
// on a CHANGE, keyed by the recap's own timestamp, so a pass that re-reads a
// recap already sent says nothing. A session that never had one emits nothing
// at all — the first word about a session's recap is always a recap.
//
// TWO ROADS IN, BECAUSE NO HOOK FIRES WHEN IT LANDS. The cursor runs off hook
// events, and a recap is written three minutes into a silence that has none.
// So the output watch, which already stats these files between events, hands
// every tail it reads to `onRecapTail`, and a tail carrying a recap asks the
// cursor to fold the file. The cursor stays the one place the rule lives: a
// recap a later turn retired is retired whichever road found it.
const recapBySession = new Map();       // sid -> `${at}` last sent, "" once retired

function noteRecap(sid, recap) {
  const sig = recap ? String(recap.at) : "";
  const prev = recapBySession.get(sid);
  if (prev === sig) return;
  if (prev === undefined && !recap) return;
  recapBySession.set(sid, sig);
  pushEvent({
    hook_event_name: "SessionRecapped",
    session_id: sid,
    recap: recap ? { text: recap.text, at: recap.at } : null,
  }, "internal");
}

/** The output watch's tap. Only a tail carrying the recap mark costs a scan,
 *  and the scan is the cursor's own: it folds the bytes it has not seen yet. */
function onRecapTail(sid, text, path) {
  if (!path || !text.includes(RECAP_MARK)) return;
  scanTranscript(path)
    .then(state => { if (state) noteRecap(sid, state.recap ?? null); })
    .catch(() => {});
}

// ─── Session activity ────────────────────────────────────────────────────
// What the session is doing now — the line Claude Code's agent view prints
// beside a working session, by the same rule and with no model call (see
// session-activity.mjs). Folded off the output watch's tail rather than the
// transcript cursor: the watch is what reads a file BETWEEN hook events, and
// between hook events is the whole of when this line changes. The cursor runs
// off hooks and would hold a sentence the model wrote until the next tool call.
//
// The fold is per session and survives across ticks, because one reply's blocks
// can land on either side of a tick and the sentence has to outrank the call it
// introduced whichever tick read it. The emit is gated on the text changing, so
// a reply that is still thinking says nothing.
const activityBySession = new Map();    // sid -> the fold, see newActivityState

function onActivityTail(sid, text) {
  if (!sid || !text) return;
  let st = activityBySession.get(sid);
  if (!st) { st = newActivityState(); activityBySession.set(sid, st); }
  const before = st.shown;
  for (const line of text.split("\n")) foldActivityLine(st, line);
  if (!st.shown || st.shown === before) return;
  pushEvent({
    hook_event_name: "ActivityObserved",
    session_id: sid,
    activity: { text: st.shown.text, source: st.shown.source, at: st.shown.at },
  }, "internal");
}

/** Everything the output watch's tail feeds, in one tap: the recap, the
 *  activity line and the /context breakdown read the same bytes for different
 *  questions. */
function onTranscriptTail(sid, text, path) {
  onRecapTail(sid, text, path);
  onActivityTail(sid, text);
  onSnapshotTail(sid, text, path);
}

// ─── Background job ──────────────────────────────────────────────────────
// Claude Code's own line for a background session — its state, what it is
// doing or asking, and what it got done — read from the job folder its agent
// view reads (see claude-jobs.mjs). Gated on a CHANGE like the recap, and on
// the words rather than the file's clock: the classifier rewrites `updatedAt`
// every fifteen seconds of a working turn, mostly to say the same thing. A
// session with no job emits nothing at all, and a job that goes away (deleted
// in the agent view) is said once, as null.
const jobBySession = new Map();         // sid -> signature last sent, "" once gone

function noteJob(sid, job) {
  const sig = job ? JSON.stringify([job.state, job.detail, job.needs, job.suggestedReply, job.result]) : "";
  const prev = jobBySession.get(sid);
  if (prev === sig) return;
  if (prev === undefined && !job) return;
  jobBySession.set(sid, sig);
  pushEvent({ hook_event_name: "JobObserved", session_id: sid, job: job ?? null }, "internal");
}

// ─── Context enrichment ──────────────────────────────────────────────────
// Approximation of `/context` since CC doesn't expose its breakdown via
// hooks. We scan the transcript JSONL for message counts (user / assistant
// / tool_use / tool_result / system-reminders) and walk up from cwd for
// any CLAUDE.md files in scope. Cumulative token totals come from
// UsageObserved; this scan produces the structural counts ("what does the
// context contain") plus the current window size — currentContextTokens, the
// last usage block after the most recent /clear or /compact, which is what
// the context donut and the modal's percentage are drawn from.
const CONTEXT_READ_THROTTLE_MS = 4000;
const contextReads = sessionReadGate(CONTEXT_READ_THROTTLE_MS);

// The counts reset at every `/clear` or `/compact` marker (see foldContextLine
// in transcript-scan.mjs): CC resets its in-memory window there while the
// JSONL keeps growing, and reading the pre-reset blocks made the donut report
// ~100% on an empty context.
export async function readContextFromTranscript(path) {
  return (await readContextState(path)).breakdown;
}

/** The counts above and the newest /context snapshot, off one scan. Both are
 *  null when nothing has been folded yet — the file is empty, unreadable, or
 *  has no complete line — which callers treat as "no breakdown". */
async function readContextState(path) {
  const state = await scanTranscript(path);
  if (!state || state.offset === 0) return { breakdown: null, snapshot: null };
  return { breakdown: { ...state.ctx }, snapshot: state.contextSnapshot ?? null };
}

// ─── Where a session's memory files are looked for ──────────────────────
// The memory-file route (memory-file-route.mjs) reads one file a session has
// in scope, and only one the scan below would list for it now. It needs the
// scan's inputs to run it again, so the two passes that scan note them here:
// which CLI, the working directory, and for Codex the home the rollout came
// from. Capped like the other per-session maps, the oldest dropped first, and
// dropped with the rest when forgetEnrichment forgets the session.
const MEMORY_SCOPE_CAP = 512;
const memoryScopes = new Map();     // sid -> { provider, cwd, codexHome? }

function noteMemoryScope(sid, scope) {
  if (!sid || typeof scope.cwd !== "string" || !scope.cwd) return;
  // Re-inserted, so the Map's order is the order sessions were last heard from.
  memoryScopes.delete(sid);
  memoryScopes.set(sid, scope);
  if (memoryScopes.size > MEMORY_SCOPE_CAP) memoryScopes.delete(memoryScopes.keys().next().value);
}

/** What the memory scan was last run on for this session, or null for one
 *  never scanned (or forgotten since). */
export function memoryScope(sid) {
  return memoryScopes.get(sid) ?? null;
}

function maybeResolveContext(payload) {
  const target = transcriptTarget(payload);
  if (!target) return;
  const { sid, tp } = target;
  const cwd = payload.cwd;
  noteMemoryScope(sid, { provider: "claude", cwd });
  contextReads.run(sid, () => Promise.all([readContextState(tp), scanClaudeMdFiles(cwd)])
    .then(([{ breakdown, snapshot }, memoryFiles]) => {
      if (!breakdown && (!memoryFiles || memoryFiles.length === 0)) return;
      const snap = snapshotChange(sid, snapshot);
      pushEvent({
        hook_event_name: "ContextObserved",
        session_id: sid,
        context: {
          ...(breakdown ?? {}),
          memoryFiles: memoryFiles ?? [],
          ...(snap === undefined ? {} : { snapshot: snap }),
        },
      }, "internal");
    }));
}

// ─── The /context snapshot ───────────────────────────────────────────────
// Claude Code's own breakdown of the window, from the last `/context` the
// session ran (see context-snapshot.mjs). It rides ContextObserved as
// `context.snapshot`, and only when it CHANGES, keyed by the line's own time:
// it is a few kilobytes, and the counts beside it go out on every pass. So the
// field is the snapshot when a newer one landed, null when a /clear or
// /compact dropped it, and absent when there is nothing new to say — which is
// the reader's cue to keep what it has. A session that never ran /context
// never carries the field at all.
//
// The tail road is the recap's (onRecapTail): `/context` is a local command
// and may fire no hook, so a tail carrying the heading or a reset marker asks
// the cursor to fold the file rather than waiting for the next prompt.
const snapshotBySession = new Map();    // sid -> `at` last sent, "" once dropped

/** The snapshot to send for this session: the snapshot itself or null when it
 *  changed since the last one sent, undefined when it did not. */
function snapshotChange(sid, snapshot) {
  const sig = snapshot ? snapshot.at : "";
  const prev = snapshotBySession.get(sid);
  if (prev === sig) return undefined;
  if (prev === undefined && !snapshot) return undefined;
  snapshotBySession.set(sid, sig);
  return snapshot ?? null;
}

function onSnapshotTail(sid, text, path) {
  if (!path || !mayMoveSnapshot(text)) return;
  scanTranscript(path)
    .then(state => {
      if (!state) return;
      const snap = snapshotChange(sid, state.contextSnapshot ?? null);
      if (snap === undefined) return;
      pushEvent({ hook_event_name: "ContextObserved", session_id: sid, context: { snapshot: snap } }, "internal");
    })
    .catch(() => {});
}

// Throttle state for the Codex half of the same question. A gate of its own
// rather than sharing maybeResolveContext's, because the two run on different
// triggers — a hook payload there, a batch of appended rollout lines here — and
// one session cannot be both.
const codexMemoryReads = sessionReadGate(CONTEXT_READ_THROTTLE_MS);

/**
 * Emit the memory files a Codex session has in scope, throttled per session.
 *
 * WHY THIS IS NOT maybeResolveContext (#399). That function early-returns
 * without `payload.transcript_path`, a field only Claude Code sends, and it
 * would scan for CLAUDE.md if it got that far. It is also unreachable from here
 * on a second count: pushEvent gates all of its enrichment on `source ===
 * "hook"`, and the Codex rollout watcher emits with source "codex" because it is
 * not a hook stream at all. So this is called from the watcher's own scan loop,
 * next to the lazy root, rather than off the back of an event.
 *
 * There is no structural breakdown alongside the file list, and that is the
 * honest answer rather than a gap: the counts the Claude side reports —
 * user/assistant messages, tool uses, tool results, system-reminders — come from
 * a regex scan of a transcript this deck has read from byte zero, and the
 * watcher deliberately SKIPS a pre-existing session's history at startup
 * (`state.offset = st.size`). Counting from the moment the deck attached would
 * produce five confident numbers that are all short by however much of the
 * session happened first, on a panel whose whole purpose is to say what is in
 * the window. ContextModal says so in the slot those counts would have used;
 * see codex-approval.ts for the same move on a different unanswerable question.
 *
 * WHY `persist` IS A PARAMETER (#447). Every other event the rollout watcher
 * produces goes out through emitCodexEvent, which carries the per-batch verdict
 * of writesCodexLog: several decks tailing one rollout all DRAW it, and exactly
 * one of them appends it to the events.jsonl they share. This function pushed
 * with no opts at all, so pushEvent fell back to writesLogFor — and that answers
 * from `foreignSessions`, a set only ever filled by noteLogWriter off an
 * incoming hook POST marked `?persist=0`. A Codex rollout never touches an HTTP
 * handler and Codex hooks are not installed any more (installer.mjs keeps the
 * provider for uninstall only), so a Codex session id can never appear in that
 * set and every deck answered "yes, mine" for this one event. The caller already
 * holds the verdict for the whole batch, so it is threaded in rather than
 * re-derived: recomputing it here would cost a second directory listing and
 * could disagree with the roots and tool calls the same batch just emitted.
 *
 * Omitting the argument keeps the old behaviour — write. That is the same
 * fail-safe writesCodexLog itself takes when a deck cannot find its own
 * discovery record: a line written twice is recoverable, a deck that quietly
 * records nothing is not.
 */
function maybeResolveCodexMemory(sid, cwd, persist, codexHome, rolloutPath) {
  if (!sid || !cwd) return;
  noteMemoryScope(sid, { provider: "codex", cwd, ...(codexHome ? { codexHome } : {}), ...(rolloutPath ? { rolloutPath } : {}) });
  codexMemoryReads.run(sid, () => scanAgentsMdFiles(cwd, codexHome)
    .then(memoryFiles => {
      // Nothing found is not a fact worth an event: the reducer merges a
      // ContextObserved into whatever the session already had, and an empty list
      // would only ever overwrite a real one with nothing. A repo that grows its
      // first AGENTS.md mid-session is picked up by the next throttled pass.
      if (!memoryFiles.length) return;
      // `persist` false means another deck tailing this same rollout was elected
      // to record it. The event is still buffered and broadcast from here, so
      // every deck's context modal lists the AGENTS.md files — it is only the
      // second copy on disk that is dropped, exactly as emitCodexEvent does it.
      pushEvent({
        hook_event_name: "ContextObserved",
        session_id: sid,
        provider: "codex",
        context: { memoryFiles },
      }, "internal", { persist });
    }));
}

/**
 * Everything the enrichment passes above keep for one session, dropped. Its
 * one caller is forgetSession, which says when a session is forgotten and why.
 */
function forgetEnrichment(sid) {
  modelBySession.delete(sid);
  // The two the session-naming work added (#520/#522) and did not list here.
  // Both are keyed by session id and nothing else ever removed an entry, which
  // is the exact leak the comment above forgetSession (session-tracking.mjs)
  // says this mechanism exists to end — every sibling cache is capped at
  // MAX_TRACKED_SESSIONS and these two were not. The functional half is worse
  // than the leak: nameBySession gates the SessionNamed emit on "has this
  // changed", so a live session evicted past the cap and then heard from again
  // re-emits its model (modelBySession was cleared) and never re-emits its
  // name. A tab that connects after the event ring has rolled past the
  // original SessionNamed shows that session unnamed for the rest of its life.
  nameBySession.delete(sid);
  // And the deck name's: a session heard from again is told its name again.
  deckNameAnnounced.delete(sid);
  // The recap's gate, for the same reason — see noteRecap.
  recapBySession.delete(sid);
  // And the /context snapshot's, for the same reason — see snapshotChange.
  snapshotBySession.delete(sid);
  // And the usage and context readings last sent: the page has dropped what
  // they were compared against (enrichment-repeats.mjs).
  forgetReadings(sid);
  // And the activity fold and the job's gate: a session heard from again
  // after this says what it is doing and what its job says afresh.
  activityBySession.delete(sid);
  jobBySession.delete(sid);
  // And where its memory files were looked for: the route reads nothing for
  // a session the deck no longer tracks.
  memoryScopes.delete(sid);
  nameReads.forget(sid);
  modelReads.forget(sid);
  usageReads.forget(sid);
  contextReads.forget(sid);
  codexMemoryReads.forget(sid);
}

/**
 * Every session's "has this changed" gates, and the read stamps that would hold
 * the next re-read back, dropped at once. Its one caller is handleClear, which
 * says why a Clear has to.
 */
function clearEnrichmentGates() {
  nameBySession.clear();
  deckNameAnnounced.clear();
  recapBySession.clear();
  snapshotBySession.clear();
  forgetAllReadings();
  activityBySession.clear();
  jobBySession.clear();
  modelBySession.clear();
  // The read stamps go with them. Clearing only the signatures would leave
  // the next hook event inside MODEL_READ_THROTTLE_MS, so the transcript
  // would not be re-read at all and the name would stay missing until the
  // throttle expired — a clear followed by a keystroke is exactly when a
  // user is watching.
  nameReads.forgetAll();
  modelReads.forgetAll();
}

// What event-pipeline.mjs, session-tracking.mjs, clear-route.mjs and the
// rollout watcher call besides the readers exported above. Listed rather than
// marked at each declaration, so the declarations read as they did where they
// came from.
export {
  announceDeckName, clearEnrichmentGates, forgetEnrichment, knownModelId, maybeAnnounceDeckName, maybeResolveCodexMemory,
  maybeResolveContext, maybeResolveModel, maybeResolveSessionName, maybeResolveUsage,
  noteJob, onRecapTail, onTranscriptTail,
};
