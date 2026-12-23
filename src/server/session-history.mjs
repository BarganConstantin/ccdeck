import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, open, opendir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { claudeConfigDir } from "./claude-dir.mjs";
import { claudeTranscriptRoots } from "./transcript-gate.mjs";
import { rolloutNameId } from "./codex-dir.mjs";
import { sessionMeta } from "./codex-translate.mjs";
import { readCodexNames } from "./codex-names.mjs";
import { codexSelectionPath, readCodexSelection } from "./codex-selection.mjs";
import { deckNameFor } from "./session-deck-names.mjs";
import { claudeSessionName } from "./transcript-scan.mjs";
import { pendingName } from "./claude-pending-name.mjs";
import { send } from "./http-io.mjs";
import { claudePromptLabel, codexPromptLabels } from "./session-history-title.mjs";

export const SESSION_HISTORY_ROUTE = "/api/session/history";
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const HEAD_BYTES = 96 * 1024;
const TAIL_BYTES = 64 * 1024;
const MAX_FILES = 2000;
const MAX_ENTRIES = 20000;
// Probe transcripts opened by one scan beyond the MAX_FILES that become rows.
// They are skipped without taking a row's place, but not without bound. Only
// probes actually opened count (one the reader already remembers costs
// nothing), and the bound sits at the directory-entry budget: a Claude folder
// cannot list more than MAX_ENTRIES files, so a cold scan can always read a
// whole pile of old probes and reach the real sessions under it. A pile of
// 8000+ newer probes used to stop the scan before the first real session.
const MAX_PROBES = MAX_ENTRIES;
// Files read at the same time; results are still applied newest first.
const PARALLEL = 8;
const PROBE = Symbol("quota-probe");
// A file that could not be read this time (it moved, a race): never remembered.
const RETRY = Symbol("retry");
const PAGE = 30;
const CURSOR = /^(\d{1,16}(?:\.\d{1,9})?):(claude|codex):([a-f0-9-]{36})$/;
const LOCAL = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const clean = value => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 160) : "";
const canonical = path => realpath(path).catch(() => null);
const activeClaudeRoot = () => join(claudeConfigDir(), "projects");

// A pane runs Codex in the deck's own Codex folder (the selection's
// originalHome), and choosing an account in Accounts signs that same folder in
// to it (codex-live-engine.mjs). So a session saved there resumes on the
// account in use, whichever one is chosen. Codex looks a session up in its own
// folder only, so a session kept in an account's own folder resumes there,
// with that folder as its Codex folder, and only while that account is the
// one in use (chosenCodexAccountFolder). While the chosen account's folder is
// missing, nothing resumes.
async function activeCodexHome(selection) {
  return selection?.available ? canonical(selection.originalHome) : null;
}

/**
 * The Codex account in use's own folder, when a reopened session may run
 * Codex there: a folder other than the deck's own, the one Accounts chose (its
 * id is the folder's own, as codex-terminal-runner.mjs checks), a managed
 * account's under the deck's codex-profiles, and one of this user's that
 * nobody else can write, the engine's own rule for a Codex folder it is
 * handed. Null otherwise, and on Windows, where a reopened Codex session does
 * not run in a pane of its own.
 */
export async function chosenCodexAccountFolder(selection, { store = dirname(codexSelectionPath()), platform = process.platform } = {}) {
  if (platform === "win32" || !selection?.available || typeof selection.home !== "string" || !isAbsolute(selection.home)) return null;
  const base = await canonical(selection.home);
  if (!base || typeof selection.originalHome !== "string" || base === await canonical(selection.originalHome)) return null;
  if (createHash("sha256").update(base).digest("hex").slice(0, 20) !== selection.profileId) return null;
  if (selection.managedProfiles?.some(profile => profile.id === selection.profileId)) {
    const root = await canonical(join(store, "codex-profiles"));
    if (!root || dirname(base) !== root || !/^[a-f0-9]{32}$/.test(basename(base))) return null;
  }
  const info = await stat(base).catch(() => null);
  if (!info?.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0) return null;
  return base;
}

/** The name the Accounts panel gives each Codex account, by its canonical
 *  folder: a locked row says whose session it is. Display metadata only. */
async function codexAccountNames(codex) {
  const names = new Map();
  if (!codex?.profiles?.length) return names;
  const { discoverCodexProfiles } = await import("./codex-profiles.mjs");
  const labels = new Map((await discoverCodexProfiles({ selection: codex }).catch(() => [])).map(p => [p.id, clean(p.label)]));
  for (const { id, home } of codex.profiles) {
    const base = await canonical(home);
    if (base && labels.get(id) && !names.has(base)) names.set(base, labels.get(id));
  }
  return names;
}

async function* directories(root, depth, accept, budget) {
  if (budget.entries <= 0) return;
  if (depth === 0) { yield root; return; }
  let handle;
  try { handle = await opendir(root); } catch { return; }
  const next = [];
  try {
    for await (const entry of handle) {
      if (--budget.entries < 0) break;
      if (entry.isDirectory() && accept(entry.name)) next.push(entry.name);
    }
  } catch { /* A directory can disappear after a scan starts. */ }
  for (const name of next.sort().reverse()) {
    yield* directories(join(root, name), depth - 1, accept, budget);
  }
}

async function collect(root, provider, source, budget, files) {
  const base = await canonical(root);
  if (!base) return;
  const accept = provider === "codex" ? name => /^\d{2}(?:\d{2})?$/.test(name) : () => true;
  for await (const dir of directories(base, provider === "codex" ? 3 : 1, accept, budget)) {
    let handle;
    try {
      if (await canonical(dir) !== dir) continue;
      handle = await opendir(dir);
    } catch { continue; }
    try {
      for await (const entry of handle) {
        if (--budget.entries < 0) return;
        if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
        const id = provider === "codex" ? rolloutNameId(entry.name) : entry.name.slice(0, -6);
        if (!id || !UUID.test(id)) continue;
        const path = join(dir, entry.name);
        const info = await lstat(path).catch(() => null);
        if (!info?.isFile() || info.nlink !== 1) continue;
        files.push({ provider, id: id.toLowerCase(), path, info, source });
      }
    } catch { /* Keep the rows found before a directory disappeared. */ }
  }
}

async function bytes(file, stat, offset, size) {
  const buffer = Buffer.alloc(size);
  const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
  const lines = buffer.subarray(0, bytesRead).toString("utf8").split("\n");
  if (offset) lines.shift();
  if (offset + bytesRead < stat.size) lines.pop();
  return lines;
}

function json(line) {
  try { return JSON.parse(line); } catch { return null; }
}

// What the deck's own quota probe (`claude --print /usage`) leaves behind: a
// small transcript whose only conversation rows are the /usage slash-command
// wrapper and its local output, all written by a non-interactive run
// (entrypoint "sdk-cli"), with no assistant turn and no name or title. Anything
// else, such as a person's own interactive /usage (entrypoint "cli"), a larger
// file, or a transcript that does not say how it was run, is a real session.
const PROBE_ENTRYPOINT = "sdk-cli";
const USAGE_WRAPPER = /<command-name>\s*\/usage\s*<\/command-name>/;
const LOCAL_OUTPUT = /^\s*<local-command-(?:stdout|stderr|caveat)\b/;
function rowText(row) {
  const content = row.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts = content.map(part => part?.type === "text" && typeof part.text === "string" ? part.text : null);
  return parts.includes(null) ? null : parts.join("\n");
}
export function isQuotaProbe(rows, id) {
  let usage = false;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    if (row.type === "summary" || row.type === "custom-title" || row.type === "ai-title") return false;
    if (row.type !== "user" && row.type !== "assistant") continue;
    if (row.type === "assistant" || row.sessionId?.toLowerCase?.() !== id || row.entrypoint !== PROBE_ENTRYPOINT
      || row.isSidechain || row.toolUseResult !== undefined) return false;
    const text = rowText(row);
    if (text === null) return false;
    if (USAGE_WRAPPER.test(text)) usage = true;
    else if (!LOCAL_OUTPUT.test(text) || claudePromptLabel(row)) return false;
  }
  return usage;
}

// What the file itself says. Names that can change without the file changing
// (the deck's, Codex thread names, a pending name) are applied per scan, in titleOf.
async function metadata(candidate, onOpen) {
  const { provider, id, info, path } = candidate;
  let file;
  try {
    if (await canonical(dirname(path)) !== dirname(path)) return RETRY;
    await onOpen?.(path);
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const current = await file.stat();
    if (!current.isFile() || current.nlink !== 1 || current.ino !== info.ino || current.dev !== info.dev) return RETRY;
    const head = await bytes(file, current, 0, Math.min(HEAD_BYTES, current.size));
    let cwd, generated, typed, context, naming;
    if (provider === "claude") {
      const tailStart = Math.max(0, current.size - TAIL_BYTES);
      const tail = current.size > HEAD_BYTES ? await bytes(file, current, tailStart, current.size - tailStart) : [];
      const rows = [...head, ...tail];
      naming = { agentName: null, customTitle: null };
      // The whole file was read (head covers it), so "no assistant row" is known.
      if (current.size <= HEAD_BYTES && isQuotaProbe(head.map(json), id)) return PROBE;
      for (let at = 0; at < rows.length; at++) {
        const row = json(rows[at]);
        if (!row) continue;
        // Older transcripts keep the provider's one-line summary in a row of its own.
        if (row.type === "summary") generated = clean(row.summary) || generated;
        if (row.sessionId?.toLowerCase?.() !== id) continue;
        if (row.type === "custom-title") naming.customTitle = clean(row.customTitle) || naming.customTitle;
        if (row.type === "agent-name") naming.agentName = clean(row.agentName) || naming.agentName;
        if (row.type === "ai-title") generated = clean(row.aiTitle) || generated;
        if (!cwd && typeof row.cwd === "string" && isAbsolute(row.cwd)) cwd = row.cwd;
        if (!typed && at < head.length) typed = claudePromptLabel(row);
      }
    } else {
      for (const line of head) {
        const row = json(line);
        const meta = sessionMeta(row);
        if (meta) { if (!cwd && meta.id?.toLowerCase?.() === id) cwd = meta.cwd; continue; }
        if (typed) break;
        const label = codexPromptLabels(row);
        if (label?.typed) typed = label.typed;
        else if (label?.context && !context) context = label.context;
      }
    }
    if (typeof cwd !== "string" || cwd.length > 4096 || cwd.includes("\0") || !isAbsolute(cwd)) return null;
    return { cwd, naming, generated, typed, context };
  } catch { return RETRY; }
  finally { await file?.close(); }
}

// Titles in the order a person would trust them: the provider's name for it
// (the one Claude prints), the deck's, the one the provider wrote, then the
// first thing they typed, then the folder.
function titleOf({ provider, id }, meta, codexNames) {
  const named = provider === "claude" ? pendingName(id) ?? claudeSessionName(meta.naming) ?? undefined : codexNames?.get(id);
  return named || deckNameFor(provider, id) || meta.generated || meta.typed || meta.context || (basename(meta.cwd) || meta.cwd);
}

// One total order, so a page boundary is a position and not a count: a session
// that appears or moves while the list is open cannot repeat or skip a row.
const rowKey = row => `${row.provider}:${row.id}`;
const byRecent = (a, b) => b.updatedAt - a.updatedAt || rowKey(a).localeCompare(rowKey(b));
const cursorFor = row => `${row.updatedAt}:${rowKey(row)}`;

// A short name for each profile root that has sessions, so two rows that look
// alike can be told apart. Only shown when a provider has more than one.
function nameProfiles(rows, codex) {
  const labels = new Map((codex?.profileLabels ?? []).map(({ id, label }) => [id, label]));
  const ids = new Map((codex?.profiles ?? []).map(({ id, home }) => [home, id]));
  const dirs = new Map();
  for (const row of rows) {
    const set = dirs.get(row.provider) ?? dirs.set(row.provider, new Set()).get(row.provider);
    set.add(row.profileDir);
  }
  const names = new Map();
  for (const [provider, set] of dirs) {
    const parts = dir => dir.split(/[\\/]/).filter(Boolean);
    const leaf = dir => {
      const name = (parts(dir).at(-1) ?? dir).replace(/^\.+/, "");
      return /^[a-f0-9]{32}$/.test(name) ? "profile" : name || dir;
    };
    const given = dir => provider === "codex" ? clean(labels.get(ids.get(dir))) : "";
    const count = new Map();
    for (const dir of set) count.set(leaf(dir), (count.get(leaf(dir)) ?? 0) + 1);
    for (const dir of set) {
      const base = given(dir) || (count.get(leaf(dir)) > 1 ? parts(dir).slice(-2).join("/").replace(/^\.+/, "") : leaf(dir));
      names.set(`${provider}:${dir}`, base);
    }
    if (set.size < 2) for (const dir of set) names.delete(`${provider}:${dir}`);
  }
  return rows.map(row => ({ ...row, profile: names.get(`${row.provider}:${row.profileDir}`) }));
}

/** A metadata snapshot, independent of the live board and its event log.
 *
 *  The reader remembers what it found in each transcript, keyed by the file's
 *  size, mtime, inode and device from the scan's own lstat, so a rescan opens
 *  only files that are new or changed; a file that is gone is forgotten. It
 *  also remembers the transcripts that are quota probes, so a rescan never
 *  opens them again.
 *
 *  `read()` resolves with the complete list. `read.first(provider)` is for the
 *  first page of a list nobody searched: it resolves as soon as the newest
 *  PAGE + 1 rows are certain, while the scan carries on in the background.
 *  Everything else waits for `read()`. At most one scan runs at a time.
 *
 *  `onOpen(path)` is a test seam, awaited before each transcript is opened. */
export function createSessionHistoryReader({
  claudeRoots = claudeTranscriptRoots,
  selection = readCodexSelection,
  accounts = codexAccountNames,
  accountFolder = chosenCodexAccountFolder,
  readNames = readCodexNames,
  activeClaude = activeClaudeRoot,
  now = Date.now,
  maxFiles = MAX_FILES,
  maxProbes = MAX_PROBES,
  onOpen,
} = {}) {
  let snapshot;
  let expires = 0;
  let scanning = false;
  // What the last finished scan saw: path -> { size, mtimeMs, ino, dev, value }.
  // Only paths of that scan are kept, so it never outgrows the scan's own bounds.
  let memory = new Map();
  const waiters = new Set();

  async function scan() {
    const files = [], roots = await claudeRoots();
    const claudeActive = await canonical(activeClaude());
    const codex = await selection().catch(() => null);
    const codexHome = await activeCodexHome(codex);
    const accountHome = codexHome === null ? null : await accountFolder(codex).catch(() => null);
    const deckCodex = codex?.originalHome ? await canonical(codex.originalHome) : null;
    const claudeBudget = { entries: MAX_ENTRIES }, codexBudget = { entries: MAX_ENTRIES };
    const seenRoots = new Set();
    for (const root of roots) {
      const base = await canonical(root);
      if (!base || seenRoots.has(base)) continue;
      seenRoots.add(base);
      await collect(base, "claude", { canResume: base === claudeActive, dir: dirname(base) }, claudeBudget, files);
    }
    seenRoots.clear();
    for (const home of codex?.homes?.slice(0, 32) ?? []) {
      const base = await canonical(home);
      if (!base || seenRoots.has(base)) continue;
      seenRoots.add(base);
      await collect(join(base, "sessions"), "codex", { home: base, dir: base, canResume: base === codexHome || base === accountHome, other: base !== deckCodex }, codexBudget, files);
    }
    // Only a session in another account's own folder is named by its account.
    const accountOf = files.some(file => file.source.other) ? await accounts(codex).catch(() => new Map()) : new Map();
    files.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs || a.id.localeCompare(b.id));
    const names = new Map();
    const rows = new Map();
    const kept = new Map();
    const keyCount = new Map(), dirs = new Map();
    for (const file of files) {
      keyCount.set(`${file.provider}:${file.id}`, (keyCount.get(`${file.provider}:${file.id}`) ?? 0) + 1);
      (dirs.get(file.provider) ?? dirs.set(file.provider, new Set()).get(file.provider)).add(file.source.dir);
    }
    const entryLimited = claudeBudget.entries <= 0 || codexBudget.entries <= 0;

    // The first page may leave early only when nothing still unread can change
    // it: every row shown is newer than the next unread file, a row that a
    // later file of the same session could replace is not among them, and the
    // profile labels (which look at every row) are the same either way.
    // `limited` can only say what is already known (a folder too big to list);
    // whether the file or probe bound cuts the list is known when the scan
    // ends, and every later page carries it.
    function offer(applied) {
      if (!waiters.size) return;
      const frontier = applied < files.length ? files[applied].info.mtimeMs : -Infinity;
      const settled = [...rows.values()].filter(row => row.updatedAt > frontier).sort(byRecent);
      for (const waiter of [...waiters]) {
        const match = settled.filter(row => waiter.provider === "all" || row.provider === waiter.provider);
        if (match.length <= PAGE) continue;
        const head = match.slice(0, PAGE + 1);
        if (head.some(row => (!row.available && keyCount.get(rowKey(row)) > 1) || dirs.get(row.provider).size > 1)) continue;
        waiters.delete(waiter);
        waiter.resolve({ rows: nameProfiles(settled, codex), limited: entryLimited });
      }
    }

    function load(file) {
      const { info, path } = file;
      const known = memory.get(path);
      if (known && known.size === info.size && known.mtimeMs === info.mtimeMs && known.ino === info.ino && known.dev === info.dev) {
        kept.set(path, known);
        return Promise.resolve({ value: known.value, opened: false });
      }
      return metadata(file, onOpen).then(value => {
        if (value !== RETRY) kept.set(path, { size: info.size, mtimeMs: info.mtimeMs, ino: info.ino, dev: info.dev, value });
        return { value, opened: true };
      });
    }

    // Probes do not count toward MAX_FILES, so a pile of them cannot push real
    // sessions out. Up to PARALLEL files are read at once; their results are
    // applied one by one in newest-first order, exactly as if read in turn.
    let used = 0, probes = 0, applied = 0, launched = 0;
    const pending = [];
    while (applied < files.length && used < maxFiles && probes < maxProbes) {
      while (launched < files.length && pending.length < PARALLEL) {
        const file = files[launched++];
        if (rows.get(`${file.provider}:${file.id}`)?.available) { pending.push(null); continue; }
        const home = file.source.home;
        if (home && !names.has(home)) names.set(home, await readNames(home));
        pending.push(load(file));
      }
      const file = files[applied++];
      const key = `${file.provider}:${file.id}`;
      const result = await pending.shift();
      if (rows.get(key)?.available) { used++; continue; }
      const { value, opened } = result;
      if (value === PROBE) { if (opened) probes++; continue; }
      used++;
      if (!value || value === RETRY || (rows.has(key) && !file.source.canResume)) continue;
      const row = { provider: file.provider, id: file.id, cwd: value.cwd, title: titleOf(file, value, names.get(file.source.home)), updatedAt: file.info.mtimeMs };
      const account = file.source.other ? accountOf.get(file.source.home) : undefined;
      rows.set(key, { ...row, available: file.source.canResume, root: file.source.home ?? claudeActive, profileDir: file.source.dir, path: file.path, ino: file.info.ino, dev: file.info.dev, ...(account ? { account } : {}) });
      if (applied % 8 === 0) offer(applied);
    }
    // Reads started ahead of the stop are not wasted: they stay remembered.
    await Promise.allSettled(pending);
    memory = kept;
    const sorted = [...rows.values()].sort(byRecent);
    return { rows: nameProfiles(sorted, codex), limited: applied < files.length || entryLimited };
  }

  function readAll() {
    if (!snapshot || now() >= expires) {
      expires = Infinity;
      scanning = true;
      snapshot = scan().finally(() => { scanning = false; waiters.clear(); expires = now() + 15_000; });
    }
    return snapshot;
  }
  const read = () => readAll();
  read.first = provider => {
    const full = readAll();
    if (!scanning) return full;
    return new Promise((resolve, reject) => {
      waiters.add({ provider, resolve });
      full.then(resolve, reject);
    });
  };
  return read;
}

const readHistory = createSessionHistoryReader();

/** The transcript file of a saved conversation Session history lists, by its
 *  provider and id, for a view of it the deck never watched. Only a path the
 *  history scan itself found; the transcript route still holds it to its own
 *  gates. Null when the history does not list it. */
export async function savedTranscriptPath(provider, sessionId, { read = readHistory } = {}) {
  const id = typeof sessionId === "string" ? sessionId.toLowerCase() : "";
  const { rows } = await read();
  const match = rows.find(row => row.provider === provider && row.id === id);
  return typeof match?.path === "string" ? match.path : null;
}
/**
 * Whether a saved session listed in History may reopen here, asked again at
 * the moment it reopens: null when it may not, else `{ codexHome }`, the Codex
 * folder the pane runs Codex in when that is an account's own (null for the
 * deck's, as before). Only the deck names that folder to the engine.
 */
export async function savedSessionResume(req, ref, { read = readHistory, selection = readCodexSelection, accountFolder = chosenCodexAccountFolder } = {}) {
  if (!LOCAL.has(req.socket.remoteAddress)) return null;
  const { rows } = await read();
  const match = rows.find(row => row.provider === ref.provider && row.id === ref.sessionId && row.cwd === ref.cwd);
  if (!match?.available) return null;
  let codexHome = null;
  if (ref.provider === "codex") {
    const chosen = await selection().catch(() => null);
    const deck = await activeCodexHome(chosen);
    if (deck === null) return null;
    if (match.root !== deck) {
      if (match.root !== await accountFolder(chosen).catch(() => null)) return null;
      codexHome = match.root;
    }
  } else if (await canonical(activeClaudeRoot()) !== match.root) return null;
  if (await canonical(dirname(match.path)) !== dirname(match.path)) return null;
  const info = await lstat(match.path).catch(() => null);
  return info?.isFile() && info.nlink === 1 && info.ino === match.ino && info.dev === match.dev ? { codexHome } : null;
}

export async function canResumeSavedSession(req, ref, options) {
  return await savedSessionResume(req, ref, options) !== null;
}

const SESSION_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const alnum = text => text.replace(/[^a-z0-9]/g, "");
/** A session's id finds it too: its last characters, as the deck shows them
 *  beside a session's start time (session-id-tail.ts), its first ones, or the
 *  whole id pasted with what came around it (a `claude --resume <id>` line).
 *  Fewer than four characters say nothing: a letter or two would be the start
 *  or the end of half the ids in the list. */
export function idMatcher(query) {
  const pasted = SESSION_UUID.exec(query)?.[0];
  if (pasted) return id => typeof id === "string" && id.toLowerCase() === pasted;
  const tail = alnum(query);
  if (query.length < 4) return () => false;
  return id => {
    if (typeof id !== "string") return false;
    const own = id.toLowerCase();
    return own.startsWith(query) || (tail.length >= 4 && alnum(own).endsWith(tail));
  };
}

export async function handleSessionHistory(req, res, url, { read = readHistory, check = stat } = {}) {
  if (!LOCAL.has(req.socket.remoteAddress)) return send(res, 403, { ok: false });
  const provider = url.searchParams.get("provider") ?? "all";
  const query = clean(url.searchParams.get("q")).toLowerCase();
  const after = url.searchParams.get("after");
  const cursor = after === null ? null : CURSOR.exec(after);
  if (!["all", "claude", "codex"].includes(provider) || (after !== null && !cursor)) return send(res, 400, { ok: false });
  // A first page with no search leaves as soon as its rows are certain; a
  // search or a later page needs the complete list.
  const { rows, limited } = !query && !cursor && typeof read.first === "function" ? await read.first(provider) : await read();
  const project = row => basename(row.cwd) || row.cwd;
  const byId = idMatcher(query);
  const match = rows.filter(row => (provider === "all" || row.provider === provider)
    && (!query || row.title.toLowerCase().includes(query) || project(row).toLowerCase().includes(query)
      || (row.profile ?? "").toLowerCase().includes(query) || byId(row.id)));
  // Everything strictly older than the last row the reader already has.
  const from = cursor ? match.findIndex(row => byRecent({ updatedAt: Number(cursor[1]), provider: cursor[2], id: cursor[3] }, row) < 0) : 0;
  const rest = from < 0 ? [] : match.slice(from);
  // A row from another Codex account's own folder stays "profile", which every
  // reader already keeps locked, and adds the account it was saved under.
  const page = await Promise.all(rest.slice(0, PAGE).map(async ({ available, root: _root, path: _path, ino: _ino, dev: _dev, profileDir: _dir, profile, account, ...row }) => ({
    ...row, ...(profile ? { profile } : {}), ...(!available && account ? { account } : {}),
    unavailable: !available ? "profile" : await check(row.cwd).then(info => info.isDirectory(), () => false) ? null : "folder",
  })));
  return send(res, 200, { ok: true, rows: page, next: rest.length > PAGE ? cursorFor(page.at(-1)) : null, limited });
}
