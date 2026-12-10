// The Sessions tab's sections: which of Pinned / Needs you / Working / Done /
// Ready / Terminals a session sits in, in what order, and what the marks
// (pinned, hidden, seen) change. Pure, like tui-sessions.mjs.
//
// This is a small port of the desktop's left Sessions list, so the two read the
// same. It mirrors, and must follow:
//   src/web/rail-model.ts      the groups, the order of the sections
//   src/web/components/SessionList.tsx  rank() and compareRows()
//   src/web/list-hidden.ts     canHideRow, hiddenLifted
//   src/web/list-pinned.ts, session-seen.ts   the stored shapes
// and the labels of board.railGroup.* in src/web/i18n/areas/board/en.ts.
//
// What the deck's /api/sessions rows do not say (a background job, a failed
// call, the turn's end) is read from what they do: `since` of an idle row is
// the turn's end, no typed prompt on an idle row is "never prompted".

export const KEY_PINNED = "agent-dag.listPinned";
export const KEY_HIDDEN = "agent-dag.listHidden";
export const KEY_SEEN = "agent-dag.sessionsSeen";
export const KEY_UNPINNED = "agent-dag.listUnpinned";

/** The GUI's groups: rank() in SessionList.tsx, plus Pinned and Terminals. */
export const GROUP = Object.freeze({ pinned: -1, needs: 0, doneNew: 1, working: 2, done: 3, ready: 4, terminals: 5 });

/** The sections, in the order the GUI draws them (RAIL_SECTIONS). "Done · new"
 *  has no header of its own there: its rows are drawn first inside Done, with
 *  the unread dot (SessionList.tsx shares Done's header with rank 1). */
export const SECTIONS = Object.freeze([
  { key: "pinned", label: "Pinned", groups: [GROUP.pinned] },
  { key: "needs", label: "Needs you", groups: [GROUP.needs] },
  { key: "working", label: "Working", groups: [GROUP.working] },
  { key: "done", label: "Done", groups: [GROUP.doneNew, GROUP.done] },
  { key: "ready", label: "Ready", groups: [GROUP.ready] },
  { key: "terminals", label: "Terminals", groups: [GROUP.terminals] },
]);

/** The deck keeps at most this many finished sessions on its board
 *  (DONE_SESSION_CAP in board-limits.ts); the older ones are in History. */
export const DONE_CAP = 6;

/** Rows drawn in all before the rest of Done and Ready fold behind `{n} more`
 *  (RAIL_FOLD_AT in rail-model.ts). Pinned, Needs you and Working never fold. */
export const FOLD_AT = 8;

const asValue = (v) => {
  if (typeof v !== "string") return v ?? null;
  try { return JSON.parse(v); } catch { return null; }
};

/** The marks as the list needs them. An older deck (no route) or a first read
 *  not made has none: nothing pinned, nothing hidden, nothing new. */
export function readMarks(listMarks) {
  const m = listMarks && !listMarks.unsupported && typeof listMarks.marks === "object" ? listMarks.marks ?? {} : {};
  const pins = asValue(m[KEY_PINNED]);
  const hid = asValue(m[KEY_HIDDEN]);
  const seen = asValue(m[KEY_SEEN]);
  const hidden = new Map();
  if (Array.isArray(hid)) for (const e of hid) if (Array.isArray(e) && typeof e[0] === "string") hidden.set(e[0], Number(e[1]) || 0);
  return {
    pinned: Array.isArray(pins) ? pins.filter(x => typeof x === "string") : [],
    hidden,
    // A seen map the deck never wrote is a first run, when the GUI treats every
    // finished turn as seen (baselineSeen): so null here means "none is new".
    seen: seen && typeof seen === "object" && !Array.isArray(seen) ? new Map(Object.entries(seen)) : null,
  };
}

/** rank() of SessionList.tsx, on the rows the deck gives. */
export function groupOf(row, seen) {
  if (row.agent === "shell") return GROUP.terminals;
  if (row.state === "waiting") return GROUP.needs;
  if (row.state === "working") return GROUP.working;
  // A live session that has not been given a prompt (the deck's own start, or
  // an idle row with no typed task) is the GUI's neverPrompted: Ready.
  if (row.state === "starting" || (row.state === "idle" && !row.task)) return GROUP.ready;
  const unseen = seen && row.id && row.turnEnd > Number(seen.get(row.id) ?? 0);
  return unseen ? GROUP.doneNew : GROUP.done;
}

/** canHideRow: only a row that wants nothing, and is not pinned. */
export const canHide = (group) => group === GROUP.doneNew || group === GROUP.done || group === GROUP.ready;

// compareRows() of SessionList.tsx.
const compare = (a, b) => {
  if (a.group === GROUP.needs) return a.since - b.since;
  if (a.group === GROUP.working) return b.since - a.since || String(a.id).localeCompare(String(b.id));
  if (a.group === GROUP.doneNew || a.group === GROUP.done) return b.turnEnd - a.turnEnd;
  return b.at - a.at;
};

/**
 * `rows` (each with id, agent, state, task, since, at, turnEnd, ended) laid out
 * as the GUI lays them out: `{ rows, hiddenCount, counts }` (`counts`: rows per
 * section before the fold). Each row gets `group` (its
 * own, pinned or not), `section` (the key of the SECTIONS it is drawn under, or
 * "hidden"), `pinned` and `hidden`. The rows come in drawn order; the hidden
 * ones follow only while `hiddenOpen`.
 */
export function layoutRows(rows, marks, hiddenOpen, foldOpen = false) {
  const pinOrder = new Map(marks.pinned.map((id, i) => [id, i]));
  let all = rows.map(r => ({ ...r, group: groupOf(r, marks.seen), pinned: pinOrder.has(r.id) }));
  // The board's cap on finished sessions: the newest few, pinned ones aside.
  const ended = all.filter(r => r.ended && !r.pinned).sort((a, b) => b.turnEnd - a.turnEnd);
  const dropped = new Set(ended.slice(DONE_CAP));
  all = all.filter(r => !dropped.has(r));
  // A hidden mark holds only while the row wants nothing and has done nothing
  // since (hiddenLifted); a pinned row ignores it.
  for (const r of all) {
    const since = marks.hidden.get(r.id);
    r.hidden = since !== undefined && !r.pinned && canHide(r.group) && !(r.at > since);
  }
  const out = [];
  const pinned = all.filter(r => r.pinned).sort((a, b) => pinOrder.get(a.id) - pinOrder.get(b.id));
  for (const r of pinned) out.push({ ...r, section: "pinned" });
  const rest = all.filter(r => !r.pinned && !r.hidden);
  let budget = Math.max(0, FOLD_AT - out.length);
  for (const s of SECTIONS.slice(1)) {
    const mine = rest.filter(r => s.groups.includes(r.group)).sort((a, b) => s.groups.indexOf(a.group) - s.groups.indexOf(b.group) || compare(a, b));
    const foldable = s.key === "done" || s.key === "ready";
    const keep = foldable && !foldOpen ? Math.min(mine.length, budget) : mine.length;
    if (foldable) budget -= keep;
    else budget = Math.max(0, budget - mine.length);
    for (const r of mine.slice(0, keep)) out.push({ ...r, section: s.key });
    // The rest behind one selectable line, as the GUI draws it.
    if (keep < mine.length) out.push({ key: `more:${s.key}`, more: mine.length - keep, section: s.key, group: -9 });
  }
  const hidden = all.filter(r => r.hidden).sort((a, b) => b.at - a.at);
  // The Hidden line is the list's last, selectable; its rows open under it.
  if (hidden.length) out.push({ key: "hiddenline", hiddenLine: hidden.length, section: "hiddenline", group: -9 });
  if (hiddenOpen) for (const r of hidden) out.push({ ...r, section: "hidden" });
  const counts = {};
  for (const r of all) if (!r.hidden) { const k = r.pinned ? "pinned" : SECTIONS.find(x => x.groups.includes(r.group))?.key; counts[k] = (counts[k] ?? 0) + 1; }
  return { rows: out, hiddenCount: hidden.length, counts };
}

// ── what a key changes, applied at once; the deck's answer corrects it ──────

/** The marks after `changes` on `key`, as the deck would hold them. */
export function applyChanges(listMarks, key, changes, now) {
  const marks = { ...(listMarks?.marks ?? {}) };
  const cur = asValue(marks[key]);
  if (key === KEY_PINNED) {
    let list = Array.isArray(cur) ? cur.filter(x => typeof x === "string") : [];
    for (const c of changes) list = c.on ? [...list.filter(x => x !== c.id), c.id] : list.filter(x => x !== c.id);
    marks[key] = list;
  } else if (key === KEY_HIDDEN) {
    let list = Array.isArray(cur) ? cur.filter(Array.isArray) : [];
    for (const c of changes) list = c.on ? [...list.filter(e => e[0] !== c.id), [c.id, c.data ?? now]] : list.filter(e => e[0] !== c.id);
    marks[key] = list;
  } else if (key === KEY_UNPINNED) {
    // The 2-minute grace the board gives a row just unpinned (noteUnpinned).
    const map = {};
    for (const [id, at] of Object.entries(cur && typeof cur === "object" && !Array.isArray(cur) ? cur : {})) if (now - Number(at) < 120_000) map[id] = at;
    for (const c of changes) if (c.on) map[c.id] = now; else delete map[c.id];
    marks[key] = map;
  } else if (key === KEY_SEEN) {
    const map = cur && typeof cur === "object" && !Array.isArray(cur) ? { ...cur } : {};
    // The deck keeps the later turn end per session, never a lower one.
    for (const c of changes) if (c.on !== false) map[c.id] = Math.max(Number(map[c.id]) || 0, c.data ?? now);
    marks[key] = map;
  }
  return { ...listMarks, marks };
}

/** The first-run baseline (baselineSeen in session-seen.ts): the deck never
 *  stored a seen map, so every turn already ended is marked seen once, or the
 *  whole list would show as new. The changes to write, or [] when no need. */
export function baselineChanges(listMarks, rows) {
  if (!listMarks || listMarks.unsupported || !listMarks.marks || asValue(listMarks.marks[KEY_SEEN]) !== null) return [];
  return rows.filter(r => r.id && r.turnEnd > 0 && r.state !== "working" && r.state !== "waiting").map(r => ({ id: r.id, on: true, data: r.turnEnd }));
}
