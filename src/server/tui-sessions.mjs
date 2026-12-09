// The Sessions side of `ccdeck tui`: the sessions of the deck on this machine,
// one row each, to go into, start and end from a terminal — over SSH, say.
//
// Pure, like tui-network.mjs: a state and a key in, the next state and the one
// thing to go and do (`effect`) out; a state in, the rows to draw out. Nothing
// here reads the deck, tmux or the clock. bin/cli/tui.js hands in:
//
//   state.sessions      GET /api/sessions' rows
//   state.deckSessions  GET /api/tui/sessions' body, or null before the first read
//   state.sessionsTrouble  why the last read of it gave no list: `{ status,
//                       timeout, reason }`, or null when it gave one
//   state.shells        GET /api/terminal/shells' `shells`, or null
//   state.shellNames    GET /api/terminal/shell-names' names, name -> label, or null
//   state.folders       GET /api/terminal/projects' `projects`, or null
//   state.platform      process.platform
//   state.sessionsNote  a line of the app's own, said until the next key
//
// and takes the effects back:
//
//   { type: "session-enter", name, kind, project }   kind is the word shown: Claude, Codex, Terminal
//   { type: "session-start", agent, cwd }            agent: claude | codex | shell
//   { type: "session-end", name, agent }
//   { type: "session-folders" }                      read the folders the picker offers
//
// What this side keeps of its own: `sessSel` (the selected row's key),
// `sessPick` (the new-session picker while it is up) and `sessEnd` (the
// confirmation while it is asked).
import { agentWord, clip, oneLine, textWidth } from "./cli-lines.mjs";
import { sinceLabel } from "./term.mjs";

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
 * Every session there is to show, in the order it is shown: one row for each
 * live tmux session of the deck, and a greyed row for each session the deck
 * hears of that none of them holds — started in a terminal of its own.
 *
 * A Claude or Codex deck session is joined to its /api/sessions row by the id
 * the engine tagged it with; a Codex one that has no id yet (it is labelled
 * only once it is claimed) takes the unused Codex row in its folder whose
 * start is nearest its own. A terminal has no row there: its words come from
 * the shells' list, and its state is "open".
 *
 * Each row: `{ key, name, agent, kind, project, state, at, age, enterable,
 * greyed }`; `at` is when the session last did anything, in the deck's clock.
 * Waiting first (the one blocked longest at the top), then working, then the
 * rest, the most recent first; in each the rows that can be entered go before
 * the greyed ones.
 */
export function sessionRows(state, now) {
  const api = Array.isArray(state.sessions) ? state.sessions.filter(s => s && typeof s === "object") : [];
  const live = (state.deckSessions?.sessions ?? []).filter(d => d && !d.dead && DECK_NAME.test(String(d.name ?? "")));
  const shells = Array.isArray(state.shells) ? state.shells : [];
  const names = state.shellNames && typeof state.shellNames === "object" ? state.shellNames : {};
  const clock = now + (state.skew ?? 0);
  const held = new Set();
  const join = new Map();

  // Labelled ones first, so an unlabelled Codex session cannot take their row.
  for (const d of live) {
    if (d.agent === "shell" || !d.sessionId) continue;
    const row = api.find(s => s.id === d.sessionId && s.provider === d.agent);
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
  for (const d of live) {
    const agent = d.agent;
    const s = join.get(d.name) ?? null;
    const shell = agent === "shell" ? shells.find(x => x.name === d.name) : null;
    const cwd = d.cwd || shell?.cwd || s?.cwd || "";
    const at = s ? (s.lastEventAt ?? s.since ?? d.created ?? clock) : (d.created ?? clock);
    rows.push({
      key: d.name, name: d.name, agent, kind: KIND_WORD[agent],
      project: oneLine(agent === "shell" ? names[d.name] || baseName(cwd) : s?.project || baseName(cwd)) || oneLine(d.name),
      state: agent === "shell" ? "open" : s ? s.state : "starting",
      since: s?.since ?? s?.lastEventAt ?? at, at, enterable: true, greyed: false,
    });
  }
  for (const s of api) {
    if (held.has(s) || s.state === "ended") continue;
    const at = s.lastEventAt ?? s.since ?? s.startedAt ?? clock;
    rows.push({
      key: `api:${s.id}`, name: null, agent: s.provider, kind: agentWord(s.provider),
      project: oneLine(s.project || s.name || baseName(s.cwd)) || oneLine(s.id).slice(0, 8),
      state: s.state, since: s.since ?? at, at, enterable: false, greyed: true,
    });
  }
  const rank = (r) => (r.state === "waiting" ? 0 : r.state === "working" ? 1 : 2);
  rows.sort((a, b) => rank(a) - rank(b) || Number(a.greyed) - Number(b.greyed)
    || (rank(a) === 0 ? a.since - b.since : b.at - a.at));
  for (const r of rows) r.age = sinceLabel(Math.max(0, clock - r.at));
  return rows;
}

/** The selected row: the one `sessSel` names, or the first. */
export function sessionSelected(state, now) {
  const rows = sessionRows(state, now);
  const i = rows.findIndex(r => r.key === state.sessSel);
  return { rows, at: i === -1 ? 0 : i, row: rows[i === -1 ? 0 : i] ?? null };
}

/** Why a session cannot be entered or started, or "" when it can. */
const tmuxReason = (state) => {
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

const MARK = (unicode) => ({ idle: unicode ? "○" : "o", grey: unicode ? "◌" : "-" });

/**
 * The list for `width` columns: `{ lines, selected, foot }`, the selected
 * row's index into `lines`. One row a session, the project cut first when the
 * line is too long, then the age, then the state.
 */
export function sessionsLines(state, width, look) {
  const { tone, g, unicode, now } = look;
  const muted = (t) => `${tone.muted}${t}${tone.reset}`;
  if (!state.deck) return { lines: [muted(`Sessions are the deck's ${g.dash} d starts one`)], selected: -1, foot: "" };
  const trouble = sessionsTroubleLines(state, g).flatMap(l => wrapWords(l, width, g)).map(muted);
  if (!state.deckSessions) return { lines: trouble.length ? trouble : [muted(`Reading sessions${g.ellipsis}`)], selected: -1, foot: "" };
  const { rows, at } = sessionSelected(state, now);
  const lines = [...trouble];
  const why = tmuxReason(state);
  if (why) lines.push(muted(why === "missing" ? `Entering sessions needs tmux ${g.dash} none found here` : `Entering sessions needs a newer tmux`));
  if (!rows.length) {
    // A list that could not be read is not an empty one.
    if (!trouble.length) lines.push(muted(`No sessions yet ${g.dash} n starts one.`));
    return { lines, selected: -1, foot: "" };
  }
  const offset = lines.length;
  const marks = MARK(unicode);
  const markOf = (r) => (r.greyed ? `${tone.muted}${marks.grey}${tone.reset}`
    : r.state === "waiting" ? `${tone.warn}${g.warn}${tone.reset}`
    : r.state === "working" ? `${tone.accent}${g.pulse}${tone.reset}`
    : `${tone.muted}${marks.idle}${tone.reset}`);
  rows.forEach((r, i) => {
    const pointer = i === at ? `${tone.accent}${tone.bold}${unicode ? "›" : ">"}${tone.reset}` : " ";
    const sep = ` ${g.bullet} `;
    const lead = 4 + textWidth(r.kind) + sep.length;
    const tails = [`${sep}${r.state}${sep}${r.age}`, `${sep}${r.state}`, ""];
    const tail = tails.find(t => width - lead - textWidth(t) >= Math.min(textWidth(r.project), 8)) ?? "";
    const room = Math.max(1, width - lead - textWidth(tail));
    const project = clip(r.project, room, g.ellipsis);
    lines.push(r.greyed
      ? `${pointer} ${markOf(r)} ${tone.muted}${r.kind}${sep}${project}${tail}${tone.reset}`
      : `${pointer} ${markOf(r)} ${r.kind}${sep}${tone.bold}${project}${tone.reset}${tail ? muted(tail) : ""}`);
  });
  const waiting = rows.filter(r => r.state === "waiting").length;
  return { lines, selected: offset + at, foot: waiting ? `${tone.warn}${waiting} waiting${tone.reset}` : "" };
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
export function sessionsFooterKeys(state, { unicode }) {
  const enter = unicode ? "↵" : "enter";
  const up = unicode ? "↑↓" : "up/down";
  if (state.sessEnd) return [["y", "end it"], ["esc", "keep"]];
  const p = state.sessPick;
  if (p?.step === "type") return [[enter, "use it"], ["esc", "back"]];
  if (p) return [[up, "move"], [enter, "choose"], ["esc", "close"]];
  return [[up, "move"], [enter, unicode ? "enter" : "open"], ["n", "new"], ["x", "end"]];
}

/** The picker's box: `{ title, lines, selected }`, at most `room` lines tall,
 *  scrolled so the selection shows. */
export function pickerSpec(state, width, room, { tone, g, unicode }) {
  const p = state.sessPick;
  const muted = (t) => `${tone.muted}${t}${tone.reset}`;
  const pointer = (on) => (on ? `${tone.accent}${tone.bold}${unicode ? "›" : ">"}${tone.reset}` : " ");
  if (p.step === "type") {
    const cursor = unicode ? "▏" : "_";
    const text = clip(p.text, Math.max(1, width - 4), g.ellipsis);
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
    return `${pointer(i === at)} ${p.step === "kind" ? it.label : head}${rest >= 8 ? `  ${muted(clip(full, rest, g.ellipsis))}` : ""}`;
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

const GREYED = (g) => `Only in its own terminal ${g.dash} ccdeck didn't start it.`;
const WINDOWS = "Entering sessions is not on Windows yet.";

const say = (state, text, now, tone = "info") => ({
  state: { ...state, sessionsNote: null, notice: { tone, text, until: now + 8_000 } }, effect: null,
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
    return { state: next, effect: str === "y" && !key.ctrl && !key.meta ? { type: "session-end", name: e.name, agent: e.agent } : null };
  }
  if (state.sessPick) return pickKey(state, str, key);
  if (!onSessions(state)) return null;
  const s = { ...state, notice: null, sessionsNote: null };
  const { rows, at, row } = sessionSelected(state, now);
  const go = (i) => ({ state: { ...s, sessSel: rows[i]?.key ?? null }, effect: null });
  const last = Math.max(0, rows.length - 1);
  if (name === "up" || str === "k") return go(rows.length ? (at - 1 + rows.length) % rows.length : 0);
  if (name === "down" || str === "j" || (name === "tab" && !key.shift)) return go(rows.length ? (at + 1) % rows.length : 0);
  if (name === "home" || str === "g") return go(0);
  if (name === "end" || str === "G") return go(last);
  if (name === "pageup") return go(Math.max(0, at - 5));
  if (name === "pagedown") return go(Math.min(last, at + 5));
  if (name === "return" || name === "enter") {
    if (state.platform === "win32") return say(s, WINDOWS, now);
    if (!row) return { state: s, effect: null };
    if (row.greyed) return say(s, GREYED(g), now);
    return { state: s, effect: { type: "session-enter", name: row.name, kind: row.kind, project: row.project } };
  }
  if (str === "n" && !key.ctrl && !key.meta) {
    if (state.platform === "win32") return say(s, WINDOWS, now);
    if (tmuxReason(state)) return say(s, `Starting sessions needs tmux ${g.dash} ${tmuxReason(state) === "missing" ? "none found here" : "this one is too old"}.`, now);
    return { state: { ...s, sessPick: { step: "kind", at: 0, agent: null, text: "" } }, effect: null };
  }
  if (str === "x" && !key.ctrl && !key.meta) {
    if (state.platform === "win32") return say(s, WINDOWS, now);
    if (!row) return { state: s, effect: null };
    if (row.greyed) return say(s, GREYED(g), now);
    return { state: { ...s, sessEnd: { name: row.name, agent: row.agent, kind: row.kind, project: row.project } }, effect: null };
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
