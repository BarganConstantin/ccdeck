// The Sessions list's marks, kept by the deck: which sessions are pinned, which
// were hidden, and which finished turns have been looked at. They used to live
// only in one browser's localStorage, so the terminal screen (`ccdeck tui`) and
// a second browser could neither see them nor change them. Now the deck holds
// the one copy and the page mirrors its localStorage keys with it
// (src/web/list-marks-sync.ts).
//
//   GET  /api/list-marks → { ok: true, rev, epoch, marks: { <key>: <value | null> } }
//   POST /api/list-marks   { key, changes: [{ id, on, at?, data? }] }
//                          → { ok: true, rev, epoch, value }
//
// A value is MATERIALIZED in exactly the shape the page stores under its
// localStorage key, null when the deck has no entry for the key at all:
//   agent-dag.listPinned    ["<sessionId>", ...]                  oldest pin first
//   agent-dag.listUnpinned  { "<sessionId>": <unpinnedAtMs> }
//   agent-dag.listHidden    [["<sessionId>", <hiddenSinceMs>], ...]  oldest hide first
//   agent-dag.sessionsSeen  { "<sessionId>": <turnEndedAtMs> }
//   agent-dag.listPinnedRemote  { "remote:<deviceId>:<sessionId>": <snapshot> }
//                           what the page draws for a pinned session of another
//                           device while that device does not list it; `data` of
//                           a change is the snapshot (see cleanSnapshot)
//
// WHY CHANGES AND NOT A WHOLE VALUE. A whole-value write lets the first browser
// to sync wipe what another one (or the terminal) marked, and a first sync
// would empty the marks the owner already has. So the deck keeps, per key, a
// last-write-wins map id -> { on, at, data? }: an off entry is a tombstone and
// is kept, so a late write older than the unpin cannot bring a pin back. A
// change is applied only when its `at` is newer than the stored one (a tie goes
// to off). Two browsers therefore end with the union of their marks, and an
// explicit later unpin or unhide wins by time.
//
// SEEN IS NOT TIME-LWW. A seen mark is "the latest turn end looked at", which
// only ever moves forward, and the page merges its tabs by the larger value per
// id. So agent-dag.sessionsSeen keeps per id the MAX of what it is told, has no
// tombstones (an `on: false` is ignored) and a later write can never lower it.
// Its change is { id, data: <turnEndedAtMs> } (or { id, value: <ms> }, the same;
// `on` may be left out).
//
// An unpin also gives the session its grace in agent-dag.listUnpinned at the
// deck's time, as the page's own unpin does (list-pinned.ts noteUnpinned), so
// one made from the terminal keeps the finished session on the board for the
// same couple of minutes; that key is told to the pages in the same rev.
//
// `at` omitted is the normal case for a live action: the deck stamps its own
// clock (never earlier than the entry's last stamp), so device clocks do not
// matter. An explicit `at` is for seeding marks a browser already had, and is
// cut to the deck's now. `data` is the id's number in the page's shape: the
// hidden-since (also accepted as { since }), the unpinned-at, the turn end a
// session was seen at (also { at }); left out, it is `at`, so a hide from the
// terminal is hidden since now.
//
// Every accepted change moves `rev` up by one (a POST that changed nothing
// leaves it) and is told to every open page as an SSE frame
//   event: list-marks   data: { key, value, rev, epoch }
// kept in list-marks.json in the deck's data folder. `epoch` names that file:
// one that was lost starts again at rev 0 under a new epoch, so a page that
// held a higher rev knows to start over rather than ignore what it is told.
//
// An id is a session's id, `shell:<launch key>` for a pinned plain terminal, or
// `remote:<device id>:<session id>` for a pinned session of another device (a
// `remote:` id that is not of that shape is refused); one that names a property every object has
// (`__proto__`, `constructor`, ...) is refused, and the maps have no prototype.
//
// The gates are the ones in front of every route (index.mjs): the deck's own
// page, or a caller with its token; GET is in GUARDED_READS so a request that
// presents neither is refused, as /api/prefs is.
import { randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "./atomic-write.mjs";
import { deckDataDir } from "./deck-home.mjs";
import { readBody, send } from "./http-io.mjs";
import { sseClients, trayClients, writeSse } from "./sse-clients.mjs";
// The deck keeps what a pinned row needs past the ring (pinned-history.mjs),
// so it is told the pins whenever this module learns them.
import { setPinnedSessions } from "./pinned-history.mjs";

/** A pin id that names a plain terminal, not a session (the page's
 *  list-pinned.ts shellPinId): `shell:<launch key>`. */
export const SHELL_PIN_PREFIX = "shell:";
const isShellPin = id => typeof id === "string" && id.startsWith(SHELL_PIN_PREFIX);

/** A pin id that names a session of another device (the page's remote-pin.ts):
 *  `remote:<device id>:<session id>`. Strict, so no other id can be mistaken
 *  for one, and capped. */
export const REMOTE_PIN_PREFIX = "remote:";
const REMOTE_PIN_RE = /^remote:[A-Za-z0-9_-]{1,64}:[^\s]{1,200}$/;
export const isRemotePin = id => typeof id === "string" && id.length <= 300 && REMOTE_PIN_RE.test(id);
const looksRemote = id => typeof id === "string" && id.startsWith(REMOTE_PIN_PREFIX);

const isText = (v, max) => typeof v === "string" && v !== "" && v.length <= max;
/** The snapshot a remote pin keeps (the page's remote-pin.ts cleanSnapshot): a
 *  small object of known fields, every string capped; null for anything else. */
export function cleanSnapshot(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const d = v.device;
  if (!d || typeof d !== "object" || !isText(d.id, 64) || !isText(d.name, 100)) return null;
  if (!isText(v.name, 200) || !["working", "waiting", "done"].includes(v.state)) return null;
  if (v.folder !== undefined && !isText(v.folder, 200)) return null;
  if (v.provider !== undefined && v.provider !== "claude" && v.provider !== "codex") return null;
  return {
    name: v.name, state: v.state,
    ...(v.folder !== undefined ? { folder: v.folder } : null),
    ...(v.provider !== undefined ? { provider: v.provider } : null),
    device: { id: d.id, name: d.name },
  };
}

/** The most a request body may be. */
export const LIST_MARKS_MAX_BYTES = 64 * 1024;
/** The most entries kept per key, tombstones included; past it the oldest
 *  tombstones go first, then the oldest marks. */
export const LIST_MARKS_ENTRY_CAP = 1000;
/** How long an unpin's grace entry is kept: well past the page's own grace. */
const UNPIN_KEEP_MS = 10 * 60 * 1000;
const UNPIN_KEY = "agent-dag.listUnpinned";
const PIN_KEY = "agent-dag.listPinned";
const SEEN_KEY = "agent-dag.sessionsSeen";
const REMOTE_KEY = "agent-dag.listPinnedRemote";
/** The most changes in one request. */
export const LIST_MARKS_CHANGES_CAP = 1000;

const isTime = v => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isPlainObject = v => !!v && typeof v === "object" && !Array.isArray(v);
/** An id that can be a key of a plain map: not empty, and not a name every
 *  object already answers to. */
const isId = id => typeof id === "string" && id !== "" && !(id in Object.prototype);
/** A map with no prototype, holding `from`'s own entries. */
const bare = (from = {}) => Object.assign(Object.create(null), from);
const newEpoch = () => randomBytes(8).toString("hex");

/** Per key, how a list of live entries (oldest `at` first) is written in the
 *  page's own shape. */
const SHAPES = Object.freeze({
  "agent-dag.listPinned": on => on.map(([id]) => id),
  "agent-dag.listUnpinned": on => Object.fromEntries(on.map(([id, e]) => [id, e.data ?? e.at])),
  "agent-dag.listHidden": on => on.map(([id, e]) => [id, e.data ?? e.at]),
  "agent-dag.sessionsSeen": on => Object.fromEntries(on.map(([id, e]) => [id, e.data ?? e.at])),
  "agent-dag.listPinnedRemote": on => Object.fromEntries(on.filter(([, e]) => e.data).map(([id, e]) => [id, e.data])),
});
export const LIST_MARK_KEYS = Object.freeze(Object.keys(SHAPES));

export const listMarksPath = (home = deckDataDir()) => join(home, "list-marks.json");

const empty = () => ({ rev: 0, epoch: newEpoch(), entries: Object.fromEntries(LIST_MARK_KEYS.map(k => [k, bare()])) });

/** One key's value as the page stores it, or null when there is no entry. */
export function materialize(key, entries) {
  const all = Object.entries(entries ?? {});
  if (all.length === 0) return null;
  const on = all.filter(([, e]) => e.on).sort((a, b) => a[1].at - b[1].at);
  return SHAPES[key](on);
}

/** Whatever is on disk, as { rev, entries }. A file this version cannot read,
 *  or an entry in it that is not one, is no marks, not an error. */
export function normaliseListMarks(raw) {
  const out = empty();
  if (!isPlainObject(raw)) return out;
  if (Number.isInteger(raw.rev) && raw.rev >= 0) out.rev = raw.rev;
  if (typeof raw.epoch === "string" && /^[0-9a-f]{8,64}$/.test(raw.epoch)) out.epoch = raw.epoch;
  const entries = isPlainObject(raw.entries) ? raw.entries : {};
  for (const key of LIST_MARK_KEYS) {
    if (!isPlainObject(entries[key])) continue;
    for (const [id, e] of Object.entries(entries[key])) {
      if (!isId(id) || !isPlainObject(e) || typeof e.on !== "boolean" || !isTime(e.at)) continue;
      if (key === REMOTE_KEY) {
        const snap = cleanSnapshot(e.data);
        if (!isRemotePin(id) || (e.on && !snap)) continue;
        out.entries[key][id] = e.on ? { on: true, at: e.at, data: snap } : { on: false, at: e.at };
        continue;
      }
      if (key === PIN_KEY && looksRemote(id) && !isRemotePin(id)) continue;
      out.entries[key][id] = e.data !== undefined && isTime(e.data) ? { on: e.on, at: e.at, data: e.data } : { on: e.on, at: e.at };
    }
  }
  return out;
}

// This process is the file's only writer: after the first read, memory answers.
let held = null;
let heldPath = null;
let writes = Promise.resolve();

async function load(path) {
  if (held && heldPath === path) return held;
  heldPath = path;
  try { held = normaliseListMarks(JSON.parse(await readFile(path, "utf8"))); } catch { held = empty(); }
  tellPins(held);
  return held;
}

/** The pinned ids, told to pinned-history.mjs. */
function tellPins(all) {
  setPinnedSessions((materialize(PIN_KEY, all.entries[PIN_KEY]) ?? []).filter(id => !isShellPin(id) && !looksRemote(id)));
}

const materializeAll = entries => Object.fromEntries(LIST_MARK_KEYS.map(k => [k, materialize(k, entries[k])]));

/** Everything held: { rev, marks } with every key materialized. */
export async function readListMarks({ path = listMarksPath() } = {}) {
  const all = await load(path);
  return { rev: all.rev, epoch: all.epoch, marks: materializeAll(all.entries) };
}

/** A change's number: `data` as a number, or as { since } / { at }. */
function dataOf(d) {
  if (isTime(d)) return d;
  if (isPlainObject(d)) return isTime(d.since) ? d.since : isTime(d.at) ? d.at : undefined;
  return undefined;
}

/** Why a { key, changes } is refused, or null when it is a write. */
export function listMarkRefusal(key, changes) {
  if (typeof key !== "string" || !LIST_MARK_KEYS.includes(key)) return "bad_key";
  if (!Array.isArray(changes) || changes.length === 0) return "bad_value";
  if (changes.length > LIST_MARKS_CHANGES_CAP) return "too_large";
  for (const c of changes) {
    if (!isPlainObject(c) || !isId(c.id)) return "bad_value";
    if (key === REMOTE_KEY) {
      // Only a remote pin keeps a snapshot, and a change that turns it on brings one.
      if (!isRemotePin(c.id) || typeof c.on !== "boolean" || (c.at !== undefined && !isTime(c.at))) return "bad_value";
      if (c.on && !cleanSnapshot(c.data)) return "bad_value";
      continue;
    }
    if (key === PIN_KEY && looksRemote(c.id) && !isRemotePin(c.id)) return "bad_value";
    if (typeof c.on !== "boolean" && !(key === SEEN_KEY && c.on === undefined && (isTime(c.value) || dataOf(c.data) !== undefined))) return "bad_value";
    if (c.at !== undefined && !isTime(c.at)) return "bad_value";
    if (c.value !== undefined && !isTime(c.value)) return "bad_value";
    if (c.data !== undefined && dataOf(c.data) === undefined) return "bad_value";
  }
  if (Buffer.byteLength(JSON.stringify(changes), "utf8") > LIST_MARKS_MAX_BYTES) return "too_large";
  return null;
}

function capped(map) {
  const all = Object.entries(map);
  if (all.length <= LIST_MARKS_ENTRY_CAP) return map;
  // Tombstones first, oldest first; marks only when there are too many of them.
  all.sort((a, b) => (a[1].on - b[1].on) || (a[1].at - b[1].at));
  return bare(Object.fromEntries(all.slice(all.length - LIST_MARKS_ENTRY_CAP)));
}

/** Fold changes into one key's entries. Answers the new entries and whether any
 *  change was kept. */
export function applyChanges(entries, changes, now, key = PIN_KEY) {
  const next = bare(entries);
  let changed = false;
  // The stamp the batch gave last. Pins are ordered by their stamp, and a batch
  // that re-pins ids in a new order (a drag in the list) has to leave them in
  // that order, so no two of its stamps are alike.
  let last = -1;
  for (const c of changes) {
    if (!isId(c.id)) continue;
    const had = Object.hasOwn(next, c.id) ? next[c.id] : undefined;
    const snap = key === REMOTE_KEY ? cleanSnapshot(c.data) : null;
    if (key === REMOTE_KEY && (!isRemotePin(c.id) || (c.on && !snap))) continue;
    const data = key === REMOTE_KEY ? snap ?? undefined : dataOf(c.data);
    if (key === SEEN_KEY) {
      // Only ever forward, and never taken back.
      const seen = isTime(c.value) ? c.value : data ?? (c.at === undefined ? now : Math.min(c.at, now));
      if (c.on === false || (had && had.data >= seen)) continue;
      next[c.id] = { on: true, at: seen, data: seen };
      changed = true;
      continue;
    }
    // No `at`: the deck's clock, and never behind the entry's last stamp, so an
    // action right after another on the same id is not read as a tie.
    const at = c.at === undefined ? Math.max(now, (had?.at ?? 0) + 1, key === PIN_KEY ? last + 1 : 0) : Math.min(c.at, now);
    const newer = !had || at > had.at || (at === had.at && !c.on && had.on);
    if (!newer) continue;
    next[c.id] = data !== undefined && c.on ? { on: c.on, at, data } : { on: c.on, at };
    if (c.at === undefined) last = at;
    changed = true;
  }
  return { entries: changed ? capped(next) : entries, changed };
}

/** The unpins among changes that were kept: the ids whose pin went off. */
function unpinned(before, after, changes) {
  return [...new Set(changes.filter(c => c.on === false).map(c => c.id))].filter(id => before[id]?.on && after[id] && !after[id].on);
}

/** Apply one key's changes, one write at a time. The file is written atomically
 *  before memory changes, so a failed write leaves both as they were. Answers
 *  { rev, value, changed }. Rejects with a TypeError (`reason` says why) for a
 *  write the rules above refuse. */
export function writeListMarks(key, changes, { path = listMarksPath(), writeFile = writeFileAtomic, now = Date.now() } = {}) {
  const reason = listMarkRefusal(key, changes);
  if (reason) return Promise.reject(Object.assign(new TypeError(reason), { reason }));
  const done = writes.then(async () => {
    const cur = await load(path);
    const applied = applyChanges(cur.entries[key], changes, now, key);
    if (!applied.changed) return { rev: cur.rev, epoch: cur.epoch, value: materialize(key, cur.entries[key]), changed: false, also: [] };
    const next = { rev: cur.rev + 1, epoch: cur.epoch, entries: { ...cur.entries, [key]: applied.entries } };
    const also = [];
    if (key === PIN_KEY) {
      const gone = unpinned(cur.entries[key], applied.entries, changes);
      if (gone.length > 0) {
        const kept = bare(Object.fromEntries(Object.entries(cur.entries[UNPIN_KEY]).filter(([, e]) => now - e.at <= UNPIN_KEEP_MS)));
        for (const id of gone) kept[id] = { on: true, at: now, data: now };
        next.entries[UNPIN_KEY] = capped(kept);
        also.push({ key: UNPIN_KEY, value: materialize(UNPIN_KEY, next.entries[UNPIN_KEY]) });
      }
      // A remote pin's snapshot goes with the pin, whoever unpinned it.
      const snaps = cur.entries[REMOTE_KEY];
      const dropped = gone.filter(id => isRemotePin(id) && snaps[id]?.on);
      if (dropped.length > 0) {
        const off = bare(snaps);
        for (const id of dropped) off[id] = { on: false, at: Math.max(now, snaps[id].at + 1) };
        next.entries[REMOTE_KEY] = capped(off);
        also.push({ key: REMOTE_KEY, value: materialize(REMOTE_KEY, next.entries[REMOTE_KEY]) });
      }
    }
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, `${JSON.stringify({ version: 2, ...next })}\n`);
    held = next;
    if (key === PIN_KEY) tellPins(next);
    return { rev: next.rev, epoch: next.epoch, value: materialize(key, next.entries[key]), changed: true, also };
  });
  writes = done.catch(() => {});
  return done;
}

/**
 * Take every session's pin off, as a Clear does: the board it pinned rows of
 * is gone. Written and told to the pages the way an Unpin is, so the terminal
 * screen and every tab drop them too. A terminal's pin stays: the Clear never
 * touched the terminal, which runs on, and only End terminal or an Unpin ends
 * its pin. A remote session's pin stays too: it belongs to another device's
 * session, which the Clear never touched. Answers how many pins went; never throws.
 */
export async function unpinAllSessions({ path = listMarksPath(), write = writeListMarks, announce = announceListMark, now = Date.now() } = {}) {
  try {
    const all = await load(path);
    const ids = (materialize(PIN_KEY, all.entries[PIN_KEY]) ?? []).filter(id => !isShellPin(id) && !looksRemote(id));
    if (ids.length === 0) return 0;
    const { rev, value, changed, also = [] } = await write(PIN_KEY, ids.map(id => ({ id, on: false })), { path, now });
    if (changed) announce(PIN_KEY, value, rev);
    for (const extra of also) announce(extra.key, extra.value, rev);
    return ids.length;
  } catch (err) {
    console.error(`ccdeck: the pins were not cleared (${err?.code ?? "error"})`);
    return 0;
  }
}

/** Tests only: forget what is held, as a new process would. */
export function resetListMarksForTest() {
  held = null;
  heldPath = null;
  writes = Promise.resolve();
}

/** Tell every open page (the app's tray connection reads no marks). */
export function announceListMark(key, value, rev, clients = sseClients, trays = trayClients, epoch = held?.epoch) {
  const frame = `event: list-marks\ndata: ${JSON.stringify(epoch ? { key, value, rev, epoch } : { key, value, rev })}\n\n`;
  for (const res of clients) if (!trays.has(res)) writeSse(res, frame);
}

/** GET /api/list-marks. */
export async function handleListMarksRead(req, res, read = readListMarks) {
  return send(res, 200, { ok: true, ...(await read()) });
}

/** POST /api/list-marks `{ key, changes }` → `{ ok: true, rev, value }`; 400
 *  with a `reason` of bad_request, bad_key or bad_value; 413 too_large; 500
 *  `not_saved` (the code only: never the path). */
export async function handleListMarksWrite(req, res, { write = writeListMarks, announce = announceListMark } = {}) {
  const raw = await readBody(req, res, LIST_MARKS_MAX_BYTES + 1024).catch(() => null);
  if (raw === null) return send(res, 413, { ok: false, reason: "too_large" });
  let body = null;
  try { body = JSON.parse(raw); } catch { /* answered below */ }
  if (!isPlainObject(body)) return send(res, 400, { ok: false, reason: "bad_request" });
  const reason = listMarkRefusal(body.key, body.changes);
  if (reason) return send(res, reason === "too_large" ? 413 : 400, { ok: false, reason });
  try {
    const { rev, epoch, value, changed, also = [] } = await write(body.key, body.changes);
    if (changed) announce(body.key, value, rev);
    for (const extra of also) announce(extra.key, extra.value, rev);
    return send(res, 200, epoch ? { ok: true, rev, epoch, value } : { ok: true, rev, value });
  } catch (err) {
    console.error(`ccdeck: the list marks were not saved (${err?.code ?? "error"})`);
    return send(res, 500, { ok: false, reason: "not_saved" });
  }
}
