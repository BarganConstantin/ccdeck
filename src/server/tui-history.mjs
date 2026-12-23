// The History of `ccdeck tui`: the saved sessions of this machine, found by a
// search, to resume from a terminal — the GUI's Session history dialog
// (src/web/components/SessionHistoryDialog.tsx), on the same route.
//
// Pure, like tui-sessions.mjs: a state and a key in, the next state and the one
// thing to go and do (`effect`) out; a state in, the rows to draw out. Nothing
// here reads the deck or the clock. bin/cli/tui.js fetches and resumes.
//
//   state.hist  null while closed, else
//     { q, provider, focus, rows, next, limited, status, more, sel, opening }
//       provider: all | claude | codex     focus: field | list
//       status: loading | ready | error    more: an older page is on its way
//       sel: the selected row's `provider:id`
//   state.historyMissing  the deck version (or true) whose route answered 404
//
// Effects:
//   { type: "history-fetch", q, provider, after, wait }   wait: debounce in ms
//   { type: "history-open", row }                         resume that saved session
import { clip, oneLine, textWidth } from "./cli-lines.mjs";
import { sinceLabel } from "./term.mjs";

/** The GUI's debounce for the search field. */
export const HISTORY_DEBOUNCE_MS = 150;
/** The server's own cut of a query (session-history.mjs clean). */
const QUERY_MAX = 160;
const PROVIDERS = Object.freeze(["all", "claude", "codex"]);
const PROVIDER_WORD = { all: "All", claude: "Claude", codex: "Codex" };

// The GUI's words (en.ts board.history.*), verbatim.
export const COPY = Object.freeze({
  loading: "Loading saved sessions",
  failed: "Could not load saved sessions.",
  empty: "No matching saved sessions.",
  more: "Load older sessions",
  limited: "Some older sessions may not appear.",
  search: "Search by title, project or ID",
  title: "Session history",
  folder: "Project folder unavailable",
  profile: "Open ccdeck with this provider profile to resume",
});
const PROFILE_SHORT = "Open ccdeck with its profile to resume";
// A Codex row kept in another account's own folder names that account
// (en.ts board.history.account).
const accountLine = (account) => `Saved under ${account} in its own Codex folder. ccdeck can’t resume it yet.`;
const ACCOUNT_SHORT = "Saved under another Codex account";
const accountOf = (row) => (row.unavailable === "profile" ? oneLine(row.account ?? "") : "");
// Under an empty list: a session never given a prompt wrote no conversation,
// so History has nothing of it to find, whatever its folder is called.
const SAVED_ONLY = "Only sessions with a conversation are saved.";

/** `text` in lines of at most `width` cells, broken between words. */
function wrapWords(text, width, g) {
  const out = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && textWidth(`${line} ${word}`) > width) { out.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out.map(l => clip(l, Math.max(1, width), g.ellipsis));
}

/** Whether History is up: a modal, so its keys are everybody's first. */
export const historyOpen = (state) => Boolean(state.hist);
/** The search field takes typed text, and a paste with it. */
export const historyTakesText = (state) => state.hist?.focus === "field";

const rowKey = (r) => `${r.provider}:${r.id}`;
const baseName = (cwd) => String(cwd ?? "").split(/[\\/]+/).filter(Boolean).at(-1) ?? String(cwd ?? "");

/** The deck version the 404 was read from, or true when it names none. */
const missingMark = (state) => state.deck?.version ?? true;

/** The older-deck line, said in place of opening History. */
const olderDeck = (g) => `History needs a newer deck ${g.dash} update it (u)`;

const note = (state, text, now, short = null) => ({
  ...state, sessionsNote: null, notice: { tone: "info", text, ...(short ? { short } : {}), until: now + 8_000 },
});

const fresh = (focus) => ({
  q: "", provider: "all", focus, rows: [], next: null, limited: false, status: "loading", more: false, sel: null, opening: false,
});

/**
 * `/` (field first) or `o` (list first) on the Sessions side: History opens and
 * the first page is asked for. null for a state that is not on that side.
 */
export function historyOpenKey(state, focus, { now, g }) {
  if (!state.deck) return { state: note(state, `History is the deck's ${g.dash} d starts one`, now), effect: null };
  if (state.historyMissing === missingMark(state)) return { state: note(state, olderDeck(g), now), effect: null };
  return {
    state: { ...state, notice: null, sessionsNote: null, hist: fresh(focus) },
    effect: { type: "history-fetch", q: "", provider: "all", after: null, wait: 0 },
  };
}

/** The selected row: the one `sel` names, or the first. */
export function historySelected(h) {
  const i = h.rows.findIndex(r => rowKey(r) === h.sel);
  const at = i === -1 ? 0 : i;
  return { at, row: h.rows[at] ?? null };
}

const fetchEffect = (h, after = null, wait = 0) => ({ type: "history-fetch", q: h.q, provider: h.provider, after, wait });

/** The query or the provider changed: page one again, from nothing. */
const restart = (state, patch, wait) => {
  const h = { ...state.hist, ...patch, rows: [], next: null, limited: false, status: "loading", more: false, sel: null };
  return { state: { ...state, hist: h }, effect: fetchEffect(h, null, wait) };
};

/** An older page, asked for once at a time. */
const older = (state) => {
  const h = state.hist;
  if (!h.next || h.status !== "ready" || h.more) return { state, effect: null };
  return { state: { ...state, hist: { ...h, more: true } }, effect: fetchEffect(h, h.next) };
};

/**
 * A key while History is up. Always `{ state, effect }`: nothing falls through
 * to the Sessions list under it, and q only closes it from the list.
 */
export function historyKey(state, str, key, { now, g }) {
  const h = state.hist;
  const name = key.name ?? "";
  const set = (patch) => ({ state: { ...state, hist: { ...h, ...patch } }, effect: null });
  const close = { state: { ...state, hist: null }, effect: null };
  if (h.opening) return { state, effect: null };

  if (h.focus === "field") {
    if (name === "escape") return set({ focus: "list" });
    if (name === "return" || name === "enter" || name === "down") return set({ focus: "list" });
    if (name === "backspace") return h.q ? restart(state, { q: Array.from(h.q).slice(0, -1).join("") }, HISTORY_DEBOUNCE_MS) : { state, effect: null };
    if (key.ctrl && name === "u") return h.q ? restart(state, { q: "" }, HISTORY_DEBOUNCE_MS) : { state, effect: null };
    // Any printable text, diacritics and a phone keyboard's too: as the
    // picker's folder step takes it.
    if (typeof str === "string" && str && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(str)) {
      return restart(state, { q: Array.from(h.q + str).slice(0, QUERY_MAX).join("") }, HISTORY_DEBOUNCE_MS);
    }
    return { state, effect: null };
  }

  const { at, row } = historySelected(h);
  const last = Math.max(0, h.rows.length - 1);
  const go = (i) => set({ sel: h.rows[i] ? rowKey(h.rows[i]) : null });
  if (name === "escape" || (str === "q" && !key.ctrl && !key.meta)) return close;
  if (str === "/" ) return set({ focus: "field" });
  if (name === "up" || str === "k") return go(h.rows.length ? Math.max(0, at - 1) : 0);
  if (name === "down" || str === "j") {
    if (at >= last) return older(state);
    return go(at + 1);
  }
  if (name === "home" || str === "g") return go(0);
  if (name === "end" || str === "G") return go(last);
  if (str === "f" && !key.ctrl && !key.meta) {
    return restart(state, { provider: PROVIDERS[(PROVIDERS.indexOf(h.provider) + 1) % PROVIDERS.length] }, 0);
  }
  if (str === "m" && !key.ctrl && !key.meta) return older(state);
  if (str === "r" && !key.ctrl && !key.meta) return h.status === "error" ? restart(state, {}, 0) : { state, effect: null };
  if (name === "return" || name === "enter") {
    if (!row) return { state, effect: null };
    if (row.unavailable) {
      const short = accountOf(row) ? ACCOUNT_SHORT : row.unavailable === "profile" ? PROFILE_SHORT : null;
      return { state: note(state, reasonOf(row), now, short), effect: null };
    }
    return { state: { ...state, notice: null, hist: { ...h, opening: true } }, effect: { type: "history-open", row } };
  }
  return { state, effect: null };
}

/** Why a row cannot be resumed, in the GUI's words. */
export const reasonOf = (row) => (row.unavailable === "folder" ? COPY.folder
  : accountOf(row) ? accountLine(accountOf(row))
  : row.unavailable === "profile" ? COPY.profile : "");

/**
 * An answer to a `history-fetch`: `outcome` is `{ ok, status, body }`. An answer
 * for a query or a provider the field no longer holds is dropped. A 404 is a
 * deck older than the route: History closes and says so.
 */
export function historyLoaded(state, req, outcome, { now, g }) {
  const h = state.hist;
  if (!h || h.q !== req.q || h.provider !== req.provider) return state;
  if (outcome.status === 404) {
    return note({ ...state, hist: null, historyMissing: missingMark(state) }, olderDeck(g), now);
  }
  const body = outcome.body;
  if (!(outcome.ok && body?.ok === true && Array.isArray(body.rows))) {
    return { ...state, hist: { ...h, status: "error", more: false } };
  }
  const rows = body.rows.filter(r => r && typeof r.id === "string" && (r.provider === "claude" || r.provider === "codex") && typeof r.cwd === "string");
  let merged = rows;
  if (req.after) {
    const seen = new Set(h.rows.map(rowKey));
    merged = [...h.rows, ...rows.filter(r => !seen.has(rowKey(r)))];
  }
  const sel = h.sel && merged.some(r => rowKey(r) === h.sel) ? h.sel : null;
  return {
    ...state,
    hist: { ...h, rows: merged, next: typeof body.next === "string" ? body.next : null, limited: body.limited === true, status: "ready", more: false, sel },
  };
}

// ── drawn ───────────────────────────────────────────────────────────────────

/** The keys the footer offers. */
export function historyFooterKeys(state, { unicode }) {
  const enter = unicode ? "↵" : "enter";
  const h = state.hist;
  if (h?.focus === "field") return [[enter, "apply"], ["esc", "list"]];
  // Over an empty list Enter has nothing to resume, and f has nothing to
  // narrow: it is offered again only from Claude or Codex, back to All.
  const any = Boolean(h?.rows?.length);
  return [
    ...(any ? [[enter, "resume"]] : []),
    ["/", "search"],
    ...(any || (h && h.provider !== "all") ? [["f", "provider"]] : []),
    ...(h?.status === "error" ? [["r", "retry"]] : []),
    ["esc", "close"],
  ];
}

/**
 * The panel's lines for `width` columns: `{ lines, selected, foot }`. The field,
 * the provider, then a row each saved session: provider, title, project, age,
 * the title cut first. A row that cannot be resumed is greyed and marked.
 */
export function historyLines(state, width, look) {
  const { tone, g, unicode, now } = look;
  const h = state.hist;
  const muted = (t) => `${tone.muted}${t}${tone.reset}`;
  const on = h.focus === "field";
  const cursor = on ? (unicode ? "▏" : "_") : "";
  const slash = on ? `${tone.accent}${tone.bold}/${tone.reset}` : muted("/");
  const field = h.q ? `${slash} ${clip(h.q, Math.max(1, width - 3), g.ellipsis)}${cursor}` : `${slash} ${cursor}${muted(clip(COPY.search, Math.max(1, width - 3), g.ellipsis))}`;
  const provider = PROVIDERS.map(p => (p === h.provider ? `${tone.accent}${tone.bold}${PROVIDER_WORD[p]}${tone.reset}` : muted(PROVIDER_WORD[p]))).join("  ");
  const lines = [field, provider];
  const offset = lines.length;
  const clock = now + (state.skew ?? 0);
  const { at } = historySelected(h);
  const marks = unicode ? "◌" : "-";
  h.rows.forEach((r, i) => {
    const pointer = i === at && !on ? `${tone.accent}${tone.bold}${unicode ? "›" : ">"}${tone.reset}` : " ";
    const off = Boolean(r.unavailable);
    const word = r.provider === "claude" ? "Claude" : "Codex";
    const sep = ` ${g.bullet} `;
    const age = sinceLabel(Math.max(0, clock - r.updatedAt));
    const title = oneLine(r.title) || r.id.slice(0, 8);
    const proj = oneLine(baseName(r.cwd));
    const lead = 4;
    // The tail loses its project, then its provider, then its age.
    const tails = [
      `${sep}${clip(proj, 12, g.ellipsis)}${sep}${word}${sep}${age}`,
      `${sep}${clip(proj, 6, g.ellipsis)}${sep}${word}${sep}${age}`,
      `${sep}${word}${sep}${age}`, `${sep}${age}`, "",
    ];
    const tail = tails.find(t => width - lead - textWidth(t) >= Math.min(textWidth(title), 14)) ?? "";
    const shown = clip(title, Math.max(1, width - lead - textWidth(tail)), g.ellipsis);
    const mark = off ? `${tone.muted}${marks}${tone.reset}` : " ";
    lines.push(off ? `${pointer} ${mark} ${tone.muted}${shown}${tail}${tone.reset}` : `${pointer} ${mark} ${tone.bold}${shown}${tone.reset}${muted(tail)}`);
  });
  if (h.status === "loading") {
    lines.push(muted(`${h.q && !h.more ? "Searching" : COPY.loading}${g.ellipsis}`));
  } else if (h.status === "error") {
    lines.push(muted(COPY.failed), muted(`r tries again`));
  } else if (!h.rows.length) {
    lines.push(muted(COPY.empty), ...wrapWords(SAVED_ONLY, width, g).map(muted));
  } else {
    if (h.more) lines.push(muted(`${COPY.loading}${g.ellipsis}`));
    else if (h.next) lines.push(muted(`m ${COPY.more.toLowerCase()}`));
    if (h.limited && !h.next) lines.push(muted(clip(COPY.limited, width, g.ellipsis)));
  }
  const sel = h.rows[at];
  // Longest first: the border shows the first that fits (a long account name
  // falls back to the short line).
  const why = !sel?.unavailable || on ? ""
    : sel.unavailable === "folder" ? COPY.folder
    : accountOf(sel) ? [`Saved under ${accountOf(sel)}`, "Other Codex account"]
    : "Other provider profile";
  const warn = (text) => `${tone.warn}${text}${tone.reset}`;
  return { lines, selected: h.rows.length && !on ? offset + at : -1, foot: Array.isArray(why) ? why.map(warn) : why ? warn(why) : "" };
}
