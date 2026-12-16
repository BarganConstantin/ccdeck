// The Sessions side of `ccdeck tui`: the sessions of the deck on this machine,
// one row each, to go into, start and end from a terminal — over SSH, say.
//
// Pure, like tui-network.mjs: a state and a key in, the next state and the one
// thing to go and do (`effect`) out; a state in, the rows to draw out. Nothing
// here reads the deck, tmux or the clock. bin/cli/tui.js hands in:
//
//   state.listMarks     GET /api/list-marks as { rev, marks }, { unsupported: true } on an older deck, or null
//   state.sessions      GET /api/sessions' rows
//   state.deckSessions  GET /api/tui/sessions' body, or null before the first read
//   state.sessionsTrouble  why the last read of it gave no list: `{ status,
//                       timeout, reason }`, or null when it gave one
//   state.shells        GET /api/terminal/shells' `shells`, or null
//   state.shellNames    GET /api/terminal/shell-names' names, name -> label, or null
//   state.folders       GET /api/terminal/projects' `projects`, or null
//   state.platform      process.platform
//   state.stream        the deck's panes are the engine's, entered through the terminal
//                       socket and not a tmux client (tui-stream.mjs); else platform === "win32"
//   state.sessionsNote  a line of the app's own, said until the next key
//
// and takes the effects back:
//
//   { type: "session-enter", name, kind, project, sessionId, provider, cwd, writes }
//                                                    kind is the word shown: Claude, Codex, Terminal; name is the
//                                                    deck's tmux name, or null; writes: the seen mark to send
//   { type: "marks-write", writes: [{ key, changes }] }  POST /api/list-marks, the list already shows it
//   { type: "session-start", agent, cwd }            agent: claude | codex | shell
//   { type: "session-end", name, agent }
//   { type: "session-folders" }                      read the folders the picker offers
//
// What this side keeps of its own: `sessSel` (the selected row's key),
// `sessPick` (the new-session picker while it is up) and `sessEnd` (the
// confirmation while it is asked).
import { agentWord, clip, clipStart, oneLine, textWidth } from "./cli-lines.mjs";
import { sinceLabel } from "./term.mjs";
import { tmuxMissingShort, tmuxMissingText } from "./tui-open.mjs";
import { GROUP, KEY_HIDDEN, KEY_PINNED, KEY_SEEN, SECTIONS, applyChanges, canHide, layoutRows, readMarks } from "./tui-rail.mjs";

/** Whether the screen shows the Sessions. */
export const onSessions = (state) => state.side === "sessions";

/** A name typed into the picker's last step takes text, and a paste with it. */
export const sessionsTakesText = (state) => state.sessPick?.step === "type";

/** A picker or a confirmation is up: its keys are everybody's first. */
export const sessionsAsking = (state) => Boolean(state.sessPick || state.sessEnd);

const KINDS = Object.freeze([
  { agent: "claude", label: "Claude" },
  { agent: "codex", label: "Codex" },
  { agent: "shell", label: "Terminal" },
]);
const KIND_WORD = { claude: "Claude", codex: "Codex", shell: "Terminal" };

/** How many recent folders the picker puts first. */
export const RECENT_MAX = 8;

const DECK_NAME = /^ccdeck-(claude|codex|shell)-[0-9a-f]{8}$/;

const baseName = (cwd) => {
  const parts = String(cwd ?? "").split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
};

// ── the rows ────────────────────────────────────────────────────────────────

/**
 * Every session there is to show: one row for each live tmux session of the
 * deck, and one for each session the deck hears of that none of them holds —
 * started in a terminal of its own, or ended. Like the GUI, none is greyed in
 * advance: Enter tries, and the open flow says why when it cannot.
 *
 * A Claude or Codex deck session is joined to its /api/sessions row by the id
 * its process holds now (`holds`: after a /clear the pane goes on as a new
 * session, tui-holds.mjs), else the id the engine tagged it with; a Codex one
 * that has no id yet (it is labelled
 * only once it is claimed) takes the unused Codex row in its folder whose
 * start is nearest its own. A terminal has no row there: its words come from
 * the shells' list, and its state is "open".
 *
 * Each row: `{ key, name (the tmux name, or null), id, agent, kind, project,
 * title, state, at, since, turnEnd, turnStart, startedAt, job, background,
 * neverPrompted, task, cwd, waiting, failed, ended }`; `at` is when the session
 * last did anything, in the deck's clock. `key` is `provider:id` once the
 * session's id is known, so a row keeps it from its tmux start to its adoption,
 * and the tmux name only for a row with no id (a terminal). `title` is the
 * GUI's sessionListName: the session's name or Claude's title (/api/sessions'
 * `name`), else the folder. tui-rail.mjs puts them in order.
 */
/** The session a deck pane stands for now: the one its process holds, where
 *  the deck knows it differs from the pane's label (a /clear), else the label. */
function paneSession(d) {
  if (typeof d?.holds === "string" && d.holds) return d.holds;
  return typeof d?.sessionId === "string" ? d.sessionId : "";
}

function baseRows(state, now) {
  const api = Array.isArray(state.sessions) ? state.sessions.filter(s => s && typeof s === "object") : [];
  const live = (state.deckSessions?.sessions ?? []).filter(d => d && !d.dead && DECK_NAME.test(String(d.name ?? "")));
  const shells = Array.isArray(state.shells) ? state.shells : [];
  const names = state.shellNames && typeof state.shellNames === "object" ? state.shellNames : {};
  const clock = now + (state.skew ?? 0);
  const held = new Set();
  const join = new Map();

  // Labelled ones first, so an unlabelled Codex session cannot take their row.
  for (const d of live) {
    const id = paneSession(d);
    if (d.agent === "shell" || !id) continue;
    const row = api.find(s => s.id === id && s.provider === d.agent);
    if (row) { held.add(row); join.set(d.name, row); }
  }
  for (const d of [...live].filter(x => x.agent === "codex" && !x.sessionId).sort((x, y) => (x.created ?? 0) - (y.created ?? 0))) {
    let best = null;
    for (const s of api) {
      if (held.has(s) || s.provider !== "codex" || s.state === "ended" || (s.cwd ?? "") !== (d.cwd ?? "")) continue;
      const gap = Math.abs((s.startedAt ?? 0) - (d.created ?? 0));
      if (!best || gap < best.gap) best = { s, gap };
    }
    if (best) { held.add(best.s); join.set(d.name, best.s); }
  }

  const rows = [];
  const idOf = (s) => (s && typeof s.id === "string" ? s.id : null);
  // Facts the sections need (tui-rail.mjs). `since` of an idle row is when its
  // turn ended; an ended one last did something at `at`.
  const facts = (s, at) => ({
    id: idOf(s), task: s?.task ?? "", cwd: s?.cwd ?? "", waiting: s?.waiting ?? null,
    failed: Number(s?.toolErrorCount) || 0, stopFailure: s?.stopFailure === true, interrupted: s?.interrupted === true,
    turnEnd: s ? (Number(s.turnEndedAt) || (s.state === "idle" ? s.since ?? at : at)) : 0,
    // What rank() and compareRows() read: a job, background agents, a session
    // never prompted, and when the turn began (a running one's `since`).
    job: s?.job ?? null, background: Number(s?.background) || 0, neverPrompted: typeof s?.neverPrompted === "boolean" ? s.neverPrompted : undefined,
    startedAt: Number(s?.startedAt) || 0,
    // Started again (a resume) and not yet prompted or ended: the board's Working.
    openedAt: Number(s?.openedAt) || 0,
    // When the turn began: the last prompt (turnStartedAt), as the GUI reads it. An
    // older deck does not send it: a running row's `since`, else the start.
    turnStart: s ? (Number(s.turnStartedAt) || (s.state === "working" ? s.since ?? at : Number(s.startedAt) || at)) : at,
    // A session known to be closed (its closedAt), which the Done cap spends first.
    closed: s?.closed === true,
  });
  for (const d of live) {
    const agent = d.agent;
    const s = join.get(d.name) ?? null;
    const shell = agent === "shell" ? shells.find(x => x.name === d.name) : null;
    const cwd = d.cwd || shell?.cwd || s?.cwd || "";
    const at = s ? (s.lastEventAt ?? s.since ?? d.created ?? clock) : (d.created ?? clock);
    const folder = oneLine(agent === "shell" ? names[d.name] || baseName(cwd) : s?.project || baseName(cwd));
    const project = folder || oneLine(d.name);
    rows.push({
      // As the desktop names a row: its name, else its folder, else "session".
      key: paneSession(d) || idOf(s) ? `${agent}:${idOf(s) ?? paneSession(d)}` : d.name, name: d.name, agent, kind: KIND_WORD[agent], project, title: oneLine(s?.name) || folder || "session",
      state: agent === "shell" ? "open" : s ? s.state : "starting",
      since: s?.since ?? s?.lastEventAt ?? at, at, enterable: true, greyed: false, ended: false, ...facts(s, at),
    });
    // A tagged deck session with no row of the API yet still has its id.
    if (!s && agent !== "shell" && paneSession(d)) rows[rows.length - 1].id = paneSession(d);
  }
  for (const s of api) {
    if (held.has(s)) continue;
    const ended = s.state === "ended";
    const at = s.lastEventAt ?? s.since ?? s.startedAt ?? clock;
    const folder = oneLine(s.project || baseName(s.cwd));
    const project = folder || oneLine(s.id).slice(0, 8);
    rows.push({
      key: `${s.provider}:${s.id}`, name: null, agent: s.provider, kind: agentWord(s.provider),
      project, title: oneLine(s.name) || folder || "session",
      state: s.state, since: s.since ?? at, at, enterable: true, greyed: false, ended, ...facts(s, at),
    });
  }
  for (const r of rows) r.age = sinceLabel(Math.max(0, clock - r.at));
  // Two tagged sessions of one id would be two rows with one key, and Enter
  // would open the first: the newest created one wins.
  const created = new Map(live.map(d => [d.name, d.created ?? 0]));
  const win = new Map();
  for (const r of rows) {
    const o = win.get(r.key);
    if (!o || (created.get(r.name) ?? -1) > (created.get(o.name) ?? -1)) win.set(r.key, r);
  }
  return rows.filter(r => win.get(r.key) === r);
}

/**
 * The list as the desktop's Sessions list draws it (tui-rail.mjs): `{ rows,
 * hiddenCount }`, the rows in drawn order, each with the `section` it sits
 * under. Pinned, hidden and new come from `state.listMarks`.
 */
export function sessionLayout(state, now) {
  return layoutRows(baseRows(state, now), readMarks(state.listMarks), Boolean(state.hiddenOpen), Boolean(state.foldOpen), now + (state.skew ?? 0));
}

/** The selectable rows, in drawn order. */
export const sessionRows = (state, now) => sessionLayout(state, now).rows;

/** The selected row: the one `sessSel` names, or the first. */
export function sessionSelected(state, now) {
  const { rows, hiddenCount, counts } = sessionLayout(state, now);
  const i = rows.findIndex(r => r.key === state.sessSel);
  // A selected row that left the list (the fold opened, its grace ran out, it
  // was pinned or hidden) leaves the pointer where it was, not on the first row.
  const last = Number.isInteger(state.sessAt) && state.sessAt > 0 ? Math.min(state.sessAt, Math.max(0, rows.length - 1)) : 0;
  const at = i === -1 ? last : i;
  return { rows, hiddenCount, counts, at, row: rows[at] ?? null };
}

/** `state` with the selection pinned to the row now shown, when it names none
 *  (the first draw of the list): a row that arrives later then cannot move the
 *  pointer, and Enter opens the session that was looked at. The same state when
 *  there is nothing to pin. */
export function pinSessionSelection(state, now) {
  if (!onSessions(state) || !state.deck || !state.deckSessions) return state;
  const { at, row } = sessionSelected(state, now);
  if (!row) return state;
  // The place of the pointer is kept too, for when its row leaves the list.
  if (row.key === state.sessSel) return state.sessAt === at ? state : { ...state, sessAt: at };
  return { ...state, sessSel: row.key, sessAt: at };
}

/** The platform the deck's tmux runs on: the list's own word, else this host's. */
const deckPlatform = (state) => state.deckSessions?.platform ?? state.platform;

/** Why a session cannot be entered or started, or "" when it can. */
export const tmuxReason = (state) => {
  const r = state.deckSessions?.reason;
  return r === "missing" || r === "too-old" ? r : "";
};

/** `text` in lines of at most `width` cells, broken between words; a word
 *  longer than a line is cut. A phone over SSH is 45 columns or so, and the
 *  way out of a failed read is the part at the end. */
function wrapWords(text, width, g) {
  const out = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && textWidth(`${line} ${word}`) > width) { out.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out.map(l => clip(l, Math.max(1, width), g.ellipsis));
}

/** The deck version that first answers GET /api/tui/sessions. */
export const SESSIONS_SINCE = "4.24.0";

/**
 * Why the deck's sessions are not listed, in a person's words, or [] when
 * nothing is wrong. Said in place of "Reading sessions…" after the first read
 * that failed, and above a list the last good read left. The app asks again
 * on the sessions' cadence, so each line says that it does.
 */
export function sessionsTroubleLines(state, g) {
  const t = state.sessionsTrouble;
  if (t) {
    if (t.status === 404) {
      const v = state.deck?.version;
      return [
        `${v ? `This deck is v${v}, older than` : "This deck is older than"} the Sessions list ${g.dash} it needs ${SESSIONS_SINCE} or newer.`,
        // A deck whose update checks are off is most often the desktop app's,
        // which updates itself: u there only says so.
        state.update?.checkDisabled
          ? `Update the desktop app (Check for updates in its menu) or this deck's install; the list follows by itself.`
          : `Update it (u here, or Check for updates in the desktop app's menu); the list follows by itself.`,
      ];
    }
    if (t.timeout) return [`The deck did not list its sessions in time ${g.dash} asking again.`];
    const why = t.reason?.replace(/[.\s]+$/, "") || (t.status ? `it answered ${t.status}` : "no answer");
    return [`The deck could not list its sessions ${g.dash} ${why}. Asking again.`];
  }
  if (state.deckSessions?.reason === "tmux-failed") return [`The deck's tmux did not answer ${g.dash} asking again.`];
  return [];
}

// ── drawn ───────────────────────────────────────────────────────────────────

/** The provider's mark, one cell: the GUI draws Claude's and Codex's artwork and
 *  an O and a C for opencode and Copilot (ProviderAvatar.tsx). */
const MARKS = {
  claude: ["✳", "*"], codex: ["◆", "@"], opencode: ["O", "O"], copilot: ["C", "C"], shell: ["T", "T"],
};
/** Working's mark: the pulse dot, and in ASCII a "~" — ASCII's pulse is the
 *  "*" Claude's own mark already is, and "* gamma 7m *" read as one thing
 *  twice. */
export const workingMark = (g, unicode) => (unicode ? g.pulse : "~");

const initial = (r, unicode) => {
  const m = MARKS[r.agent];
  return m ? m[unicode ? 0 : 1] : String(r.agent || r.kind || "?")[0].toUpperCase();
};

/** ageShort of elapsed-short.ts: "now" under a minute, then "4m", "1h 12m",
 *  "2h", and from a day whole days ("2d"). */
function ageShort(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return "now";
  if (s >= 86_400) return `${Math.floor(s / 86_400)}d`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`.replace(/ 0m$/, "");
}

/** The age the GUI draws on a row (railTime in rail-row-copy.ts): how long it
 *  has waited, been working, or been done; none for Ready. */
function ageOf(r, clock) {
  const from = r.group === GROUP.needs ? r.since
    : r.group === GROUP.working ? r.turnStart ?? r.startedAt ?? r.since
    : r.group === GROUP.doneNew || r.group === GROUP.done ? r.turnEnd
    : r.group === GROUP.terminals ? r.at : null;
  if (from == null) return "";
  return ageShort(clock - from);
}

/** One row, for `width` cells: pointer, provider letter, title, the `Done · n
 *  failed` suffix and the unread dot, then the age and the state glyph flush
 *  right. The suffix is cut first, then the letter, then the title (down to 8
 *  cells), then the age; the glyph never. */
function rowLine(r, on, width, { tone, g, unicode }, clock) {
  const muted = (t) => `${tone.muted}${t}${tone.reset}`;
  const pointer = on ? `${tone.accent}${tone.bold}${unicode ? "›" : ">"}${tone.reset}` : " ";
  const glyph = r.greyed && !r.ended ? { t: unicode ? "◌" : "-", c: tone.muted }
    : r.group === GROUP.needs ? { t: g.warn, c: tone.warn }
    : r.group === GROUP.working ? { t: workingMark(g, unicode), c: tone.accent }
    : r.stopFailure && (r.group === GROUP.doneNew || r.group === GROUP.done) ? { t: unicode ? "✗" : "x", c: tone.warn }
    : r.group === GROUP.ready || r.group === GROUP.terminals ? { t: unicode ? "○" : "o", c: tone.muted }
    : { t: unicode ? "✓" : "v", c: r.failed ? tone.warn : tone.muted };
  const age = ageOf(r, clock);
  // Unread: in ASCII a "+", as "*" is Claude's own mark on the same row.
  const dot = r.group === GROUP.doneNew ? ` ${tone.accent}${unicode ? "•" : "+"}${tone.reset}` : "";
  const dotW = r.group === GROUP.doneNew ? 2 : 0;
  const ended = r.group === GROUP.doneNew || r.group === GROUP.done;
  // A turn cut short says so in the place "Done · 1 failed" does (the card's
  // word, "Interrupted"): the same row in the same group, never both.
  const suffix = ended && r.interrupted ? ` ${g.bullet} Interrupted`
    : ended && r.failed ? ` ${g.bullet} Done ${g.bullet} ${r.failed} failed` : "";
  let letter = `${initial(r, unicode)} `;
  let right = (age ? ` ${age}` : "") + " 1";
  let room = width - 2 - textWidth(letter) - textWidth(right);
  let showSuffix = suffix;
  if (showSuffix && room - dotW < textWidth(r.title) + textWidth(showSuffix)) showSuffix = "";
  if (room - dotW < Math.min(textWidth(r.title), 8)) { letter = ""; room += 2; }
  if (room - dotW < Math.min(textWidth(r.title), 8) && age) { right = " 1"; room += textWidth(age) + 1; }
  const title = clip(r.title, Math.max(1, room - dotW - textWidth(showSuffix)), g.ellipsis);
  const used = 2 + textWidth(letter) + textWidth(title) + textWidth(showSuffix) + dotW;
  const gap = " ".repeat(Math.max(0, width - used - textWidth(right)));
  const ageTone = r.group === GROUP.needs ? tone.warn : tone.muted;
  const tail = `${ageTone}${gap}${right.length > 2 ? ` ${age}` : ""}${tone.reset} ${glyph.c}${glyph.t}${tone.reset}`;
  const body = r.greyed ? `${tone.muted}${letter}${title}${showSuffix}${tone.reset}` : `${letter}${tone.bold}${title}${tone.reset}${showSuffix ? muted(showSuffix) : ""}`;
  return `${pointer} ${body}${dot}${tail}`;
}

/** What the selected row's strip says: the waiting sentence, or `folder ·
 *  task`. A session with a background job says the job's own line in the
 *  task's place, the line the GUI's row gives it (rowTooltip in
 *  rail-row-copy.ts): what it is stuck on, else what it is doing. */
export function detailOf(r, g) {
  if (!r || r.more || r.hiddenLine) return "";
  if (r.group === GROUP.needs) {
    const w = r.waiting;
    return oneLine(w?.message) || (w?.kind === "asked" ? "Waiting for your input" : "Needs your permission");
  }
  if (r.group === GROUP.ready && r.agent !== "shell") return "Ready for a first prompt";
  const folder = baseName(r.cwd) || r.project;
  const job = r.job ? oneLine((r.job.state === "blocked" && r.job.needs) || r.job.detail) : "";
  return [folder, job || oneLine(r.task)].filter(Boolean).join(` ${g.bullet} `);
}

/**
 * The list for `width` columns: `{ lines, selected, foot, detail, count }`, the
 * selected row's index into `lines`. Headers (`Working 3`) are muted lines the
 * pointer skips; rows are tui-rail.mjs' layout.
 */
export function sessionsLines(state, width, look) {
  const { tone, g, unicode, now } = look;
  const muted = (t) => `${tone.muted}${t}${tone.reset}`;
  if (!state.deck) return { lines: [muted(`Sessions are the deck's ${g.dash} d starts one`)], selected: -1, foot: "" };
  const trouble = sessionsTroubleLines(state, g).flatMap(l => wrapWords(l, width, g)).map(muted);
  if (!state.deckSessions) return { lines: trouble.length ? trouble : [muted(`Reading sessions${g.ellipsis}`)], selected: -1, foot: "" };
  const { rows, at, counts } = sessionSelected(state, now);
  const lines = [...trouble];
  const why = tmuxReason(state);
  if (why) for (const l of wrapWords(why === "missing" ? (width < 60 ? tmuxMissingShort(deckPlatform(state)) : tmuxMissingText(deckPlatform(state))) : "The tmux here is too old to enter.", width, g)) lines.push(muted(l));
  if (!rows.length) {
    // A list that could not be read is not an empty one.
    if (!trouble.length) lines.push(muted(`No sessions yet ${g.dash} n starts one.`));
    return { lines, selected: -1, foot: "" };
  }
  const clock = now + (state.skew ?? 0);
  const ptr = (on) => (on ? `${tone.accent}${tone.bold}${unicode ? "›" : ">"}${tone.reset}` : " ");
  let selected = -1;
  let section = null;
  rows.forEach((r, i) => {
    if (r.section !== section && !r.hiddenLine && r.section !== "hidden") {
      section = r.section;
      const head = SECTIONS.find(x => x.key === section);
      if (head) lines.push(muted(`${head.label} ${counts[section] ?? 0}`));
    }
    if (i === at) selected = lines.length;
    if (r.hiddenLine) lines.push(`${ptr(i === at)} ${muted(`Hidden ${g.bullet} ${r.hiddenLine}  ${state.hiddenOpen ? "H folds" : "H shows"}`)}`);
    else if (r.more) lines.push(`${ptr(i === at)} ${muted(`${r.more} more`)}`);
    else lines.push(rowLine(r, i === at, width, look, clock));
  });
  const waiting = rows.filter(r => r.group === GROUP.needs).length;
  const count = Object.values(counts).reduce((n, c) => n + c, 0);
  return { lines, selected, count, detail: detailOf(rows[at], g), foot: waiting ? `${tone.warn}${waiting} waiting${tone.reset}` : "" };
}

/** The confirmation's line, as many of its words as the width has. */
export function endLine(state, width, { tone, g }) {
  const e = state.sessEnd;
  if (!e) return "";
  const lead = `  ${tone.warn}${g.warn}${tone.reset}  `;
  const room = width - 1 - 5;
  const tails = [`? y ends it, any other key keeps it.`, `? y ends it, else keeps.`, `? y/n`];
  const head = `End ${e.kind} ${g.bullet} `;
  const tail = tails.find(t => textWidth(head) + Math.min(textWidth(e.project), 12) + textWidth(t) <= room) ?? tails[2];
  const project = clip(e.project, Math.max(1, room - textWidth(head) - textWidth(tail)), g.ellipsis);
  return `${lead}${head}${project}${tail}`;
}

/** The keys the footer offers, in the footer's own pairs. */
export function sessionsFooterKeys(state, { unicode, now = 0 }) {
  const enter = unicode ? "↵" : "enter";
  const up = unicode ? "↑↓" : "up/down";
  if (state.sessEnd) return [["y", "end it"], ["esc", "keep"]];
  const p = state.sessPick;
  if (p?.step === "type") return [[enter, "use it"], ["esc", "back"]];
  if (p) return [[up, "move"], [enter, "choose"], ["esc", "close"]];
  const row = state.deck && state.deckSessions ? sessionSelected(state, now).row : null;
  // Enter on the fold and on the hidden line opens them, and says so: these
  // rows are not sessions, so pin, hide and end are not theirs either.
  if (row?.more) return [[up, "move"], [enter, "show all"], ["n", "new"], ["o", "history"]];
  if (row?.hiddenLine) return [[up, "move"], [enter, state.hiddenOpen ? "fold" : "show hidden"], ["n", "new"], ["o", "history"]];
  const pin = row?.id && !row.more && !row.hiddenLine ? [["p", row.pinned ? "unpin" : "pin"]] : [];
  const hide = row?.id && !row.more && !row.hiddenLine && (row.hidden || (!row.pinned && canHide(row.group))) ? [["h", row.hidden ? "show" : "hide"]] : [];
  return [[up, "move"], [enter, unicode ? "enter" : "open"], ["n", "new"], ...pin, ...hide, ["o", "history"], ["x", "end"]];
}

/** The picker's box: `{ title, lines, selected }`, at most `room` lines tall,
 *  scrolled so the selection shows. */
export function pickerSpec(state, width, room, { tone, g, unicode }) {
  const p = state.sessPick;
  const muted = (t) => `${tone.muted}${t}${tone.reset}`;
  const pointer = (on) => (on ? `${tone.accent}${tone.bold}${unicode ? "›" : ">"}${tone.reset}` : " ");
  if (p.step === "type") {
    const cursor = unicode ? "▏" : "_";
    // The end of what was typed, where the cursor is, stays in sight.
    const text = clipStart(p.text, Math.max(1, width - 4), g.ellipsis);
    return { title: `${tone.bold}${KIND_WORD[p.agent]} ${g.bullet} folder${tone.reset}`, lines: [muted("Type a folder"), `> ${text}${cursor}`], selected: -1 };
  }
  const items = p.step === "kind" ? KINDS.map(k => ({ label: k.label })) : folderChoices(state);
  const at = pickedAt(state);
  const labels = items.map((it, i) => {
    if (it.type) return `${pointer(i === at)} ${muted(`Type a folder${g.ellipsis}`)}`;
    const name = it.name || baseName(it.cwd) || it.cwd;
    const full = it.cwd ?? "";
    const room1 = width - 2;
    const head = clip(name, room1, g.ellipsis);
    const rest = full && full !== name ? room1 - textWidth(head) - 2 : 0;
    // A path loses its front, never its folder: "…/proj/alpha".
    return `${pointer(i === at)} ${p.step === "kind" ? it.label : head}${rest >= 8 ? `  ${muted(clipStart(full, rest, g.ellipsis))}` : ""}`;
  });
  const title = p.step === "kind" ? "New session" : `New ${KIND_WORD[p.agent]} ${g.bullet} folder`;
  const view = Math.max(1, room);
  let top = 0;
  if (labels.length > view) top = Math.max(0, Math.min(at - view + 1, labels.length - view));
  return { title: `${tone.bold}${title}${tone.reset}`, lines: labels.slice(top, top + view), selected: at - top };
}

/**
 * What the folder step offers, in order: the folders sessions ran in lately
 * (/api/sessions by last activity, then the terminals by when they were
 * opened; at most RECENT_MAX, each once), then the deck's projects, then the
 * row that takes a folder typed in.
 */
export function folderChoices(state) {
  const seen = new Set();
  const out = [];
  const add = (cwd, name, limit = Infinity) => {
    if (typeof cwd !== "string" || !cwd || seen.has(cwd) || out.length >= limit) return;
    seen.add(cwd);
    out.push({ cwd, name: oneLine(name) });
  };
  const sess = (Array.isArray(state.sessions) ? state.sessions : []).slice().sort((a, b) => (b.lastEventAt ?? 0) - (a.lastEventAt ?? 0));
  for (const s of sess) add(s.cwd, s.project || baseName(s.cwd), RECENT_MAX);
  const shells = (Array.isArray(state.shells) ? state.shells : []).slice().sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
  for (const s of shells) add(s.cwd, baseName(s.cwd), RECENT_MAX);
  for (const p of Array.isArray(state.folders) ? state.folders : []) add(p?.cwd, p?.name || baseName(p?.cwd));
  out.push({ type: true });
  return out;
}

/** A folder row's identity: its folder, or "" for the row that takes one typed in. */
const choiceKey = (item) => (item?.type ? "" : item?.cwd ?? null);

/**
 * The row the folder step's selection is on. It is kept as that row's folder
 * (`key`), not its place: the deck's projects fill in after the picker opens
 * and the recent folders reorder as sessions work, so a place would slide onto
 * another folder under the person's Enter. Its place counts only once the row
 * itself is gone.
 */
export function pickedAt(state) {
  const p = state.sessPick;
  if (!p) return 0;
  if (p.step !== "folder") return p.at;
  const items = folderChoices(state);
  if (typeof p.key === "string") {
    const i = items.findIndex(it => choiceKey(it) === p.key);
    if (i >= 0) return i;
  }
  return Math.min(Math.max(0, p.at), items.length - 1);
}

// ── the keys ────────────────────────────────────────────────────────────────

const NOT_DECKS = (g) => `Not in the deck's tmux ${g.dash} ccdeck didn't start it.`;
const NEWER = "Pin and hide need a newer deck — update it (u)";
const HIDE_ONLY = "Only finished or ready rows can hide.";

const say = (state, text, now, tone = "info", short = null) => ({
  state: { ...state, sessionsNote: null, notice: { tone, text, until: now + 8_000, ...(short ? { short } : {}) } }, effect: null,
});

/**
 * A key on the Sessions side, or while its picker or confirmation is up:
 * `{ state, effect }`, or null for a key this side has no use for, which the
 * screen's own keys then take.
 */
export function sessionsKey(state, str, key, { now, g }) {
  const name = key.name ?? "";
  if (state.sessEnd) {
    const e = state.sessEnd;
    const next = { ...state, sessEnd: null };
    return { state: next, effect: str === "y" && !key.ctrl && !key.meta ? { type: "session-end", name: e.name, agent: e.agent, ...(e.id ? { sessionId: e.id } : {}) } : null };
  }
  if (state.sessPick) return pickKey(state, str, key);
  if (!onSessions(state)) return null;
  const { rows, at, row } = sessionSelected(state, now);
  // The row the key acts on stays the selection, whatever arrives next.
  const s = { ...state, notice: null, sessionsNote: null, sessSel: row?.key ?? state.sessSel };
  const go = (i) => ({ state: { ...s, sessSel: rows[i]?.key ?? null }, effect: null });
  const last = Math.max(0, rows.length - 1);
  if (name === "up" || str === "k") return go(rows.length ? (at - 1 + rows.length) % rows.length : 0);
  if (name === "down" || str === "j" || (name === "tab" && !key.shift)) return go(rows.length ? (at + 1) % rows.length : 0);
  if (name === "home" || str === "g") return go(0);
  if (name === "end" || str === "G") return go(last);
  if (name === "pageup") return go(Math.max(0, at - 5));
  if (name === "pagedown") return go(Math.min(last, at + 5));
  const clock = now + (state.skew ?? 0);
  // A write the list shows at once: the deck's answer corrects it (tui.js).
  const write = (base, writes, note) => {
    let marks = base.listMarks;
    for (const w of writes) marks = applyChanges(marks, w.key, w.changes, clock);
    return { state: { ...base, listMarks: marks }, effect: { type: "marks-write", writes }, note };
  };
  if (name === "return" || name === "enter") {
    if (row?.more) {
      // The pointer goes to the first row the fold gave up.
      const open = { ...s, foldOpen: true };
      const first = sessionRows(open, now)[at];
      return { state: { ...open, sessSel: first?.key ?? s.sessSel, sessAt: at }, effect: null };
    }
    if (row?.hiddenLine) return { state: { ...s, hiddenOpen: !state.hiddenOpen }, effect: null };
    if (!row) return { state: s, effect: null };
    // Looking at a session marks its turn seen, as the GUI does (use-mark-seen.ts).
    const seen = row.group === GROUP.doneNew && row.id ? [{ key: KEY_SEEN, changes: [{ id: row.id, on: true, data: row.turnEnd }] }] : [];
    // Not applied to the list here: the mark is written once the session was
    // really gone into (bin/cli/tui.js), and the deck's answer then shows it.
    return { state: s, effect: { type: "session-enter", name: row.name, kind: row.kind, project: row.project, sessionId: row.id, provider: row.agent, cwd: row.cwd, writes: seen } };
  }
  const plain = !key.ctrl && !key.meta;
  if (str === "H" && plain) return { state: { ...s, hiddenOpen: !state.hiddenOpen }, effect: null };
  if (str === "z" && plain) {
    const u = state.hideUndo;
    if (!u || now >= u.until) return { state: s, effect: null };
    const w = write({ ...s, hideUndo: null }, [{ key: KEY_HIDDEN, changes: [{ id: u.id, on: false }] }]);
    return { state: w.state, effect: w.effect };
  }
  if ((str === "p" || str === "h" || name === "delete") && plain) {
    if (!row || row.more || row.hiddenLine) return { state: s, effect: null };
    if (state.listMarks?.unsupported) return say(s, NEWER, now);
    if (!row.id) return say(s, row.agent === "shell" ? "A terminal can't be pinned or hidden." : "Not on the list yet — nothing to pin.", now);
    if (str === "p") {
      // The deck notes an unpin's grace (listUnpinned) by itself.
      const w = write(s, [{ key: KEY_PINNED, changes: [{ id: row.id, on: !row.pinned }] }]);
      return { state: w.state, effect: w.effect };
    }
    if (row.hidden) {
      const w = write(s, [{ key: KEY_HIDDEN, changes: [{ id: row.id, on: false }] }]);
      return { state: w.state, effect: w.effect };
    }
    if (row.pinned || !canHide(row.group)) return say(s, HIDE_ONLY, now);
    // The selection moves on to the next row, as the list closes over this one.
    const next = rows[at + 1] && !rows[at + 1].hiddenLine ? rows[at + 1] : rows[at - 1];
    const w = write({ ...s, sessSel: next?.key ?? null, hideUndo: { id: row.id, until: now + 7_000 } }, [{ key: KEY_HIDDEN, changes: [{ id: row.id, on: true, data: Math.max(row.at, clock) }] }]);
    const said = say(w.state, `${row.title} hidden from the list  ·  z undo`, now);
    return { state: { ...said.state, notice: { ...said.state.notice, until: now + 7_000 } }, effect: w.effect };
  }
  if (str === "n" && !key.ctrl && !key.meta) {
    if (tmuxReason(state) === "missing") return say(s, tmuxMissingText(deckPlatform(state)), now, "info", tmuxMissingShort(deckPlatform(state)));
    if (tmuxReason(state)) return say(s, `Starting sessions needs tmux ${g.dash} this one is too old.`, now);
    return { state: { ...s, sessPick: { step: "kind", at: 0, agent: null, text: "" } }, effect: null };
  }
  if (str === "x" && !key.ctrl && !key.meta) {
    if (!row || row.more || row.hiddenLine) return { state: s, effect: null };
    // Only a session in the deck's own tmux can be ended from here; where the
    // panes are the engine's, a row with no tmux name is ended by its session
    // (the deck knows its console), and the engine says whether it can.
    const stream = state.stream ?? state.platform === "win32";
    if (!row.name && !(stream && row.agent !== "shell" && row.id)) return say(s, stream ? "Not on the list yet — nothing to end." : NOT_DECKS(g), now);
    return { state: { ...s, sessEnd: { name: row.name, agent: row.agent, kind: row.kind, project: row.project, ...(stream && row.id ? { id: row.id } : {}) } }, effect: null };
  }
  return null;
}

/** A key in the picker. Esc steps back; at the first step it closes it. */
function pickKey(state, str, key) {
  const p = state.sessPick;
  const name = key.name ?? "";
  const set = (patch) => ({ state: { ...state, sessPick: { ...p, ...patch } }, effect: null });
  const close = { state: { ...state, sessPick: null }, effect: null };
  if (p.step === "type") {
    if (name === "escape") return set({ step: "folder", text: "" });
    if (name === "return" || name === "enter") {
      const cwd = p.text.trim();
      return cwd ? { state: { ...state, sessPick: null }, effect: { type: "session-start", agent: p.agent, cwd } } : { state, effect: null };
    }
    if (name === "backspace") return set({ text: Array.from(p.text).slice(0, -1).join("") });
    if (key.ctrl && name === "u") return set({ text: "" });
    if (typeof str === "string" && str && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(str)) return set({ text: p.text + str });
    return { state, effect: null };
  }
  if (name === "escape") return close;
  const items = p.step === "kind" ? KINDS : folderChoices(state);
  const count = items.length;
  const at = pickedAt(state);
  const go = (i) => set(p.step === "folder" ? { at: i, key: choiceKey(items[i]) } : { at: i });
  if (name === "up" || str === "k") return go((at - 1 + count) % count);
  if (name === "down" || str === "j" || (name === "tab" && !key.shift)) return go((at + 1) % count);
  if (name === "home" || str === "g") return go(0);
  if (name === "end" || str === "G") return go(count - 1);
  if (name !== "return" && name !== "enter") return { state, effect: null };
  if (p.step === "kind") {
    const first = choiceKey(folderChoices(state)[0]);
    return { state: { ...state, sessPick: { step: "folder", at: 0, key: first, agent: KINDS[at].agent, text: "" } }, effect: { type: "session-folders" } };
  }
  const item = items[at];
  if (!item) return { state, effect: null };
  if (item.type) return set({ step: "type", text: "" });
  return { state: { ...state, sessPick: null }, effect: { type: "session-start", agent: p.agent, cwd: item.cwd } };
}

/** The effect that marks a session seen once the person has been in it: the
 *  GUI marks a session looked at when it is opened (use-mark-seen.ts) and a
 *  turn that ended while they were inside is news no longer. Called after
 *  Enter's open flow finishes, whichever way it opened. */
export const seenAfterOpen = (sessionId, turnEndedAt) => (sessionId
  ? { type: "marks-write", writes: [{ key: KEY_SEEN, changes: [{ id: sessionId, on: true, ...(turnEndedAt ? { data: turnEndedAt } : {}) }] }] }
  : null);
