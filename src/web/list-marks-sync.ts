// The Sessions list's pins, hides and seen marks, mirrored with the deck.
//
// The marks have always lived in this browser's localStorage, which nothing but
// this browser profile could read or change. The deck now keeps one copy too
// (src/server/list-marks.mjs, GET and POST /api/list-marks), so `ccdeck tui`
// and a second browser show and change the same ones. localStorage stays what
// the page reads: this module only keeps the two in step, and the hooks that
// read a key hear about a change the deck made through onMarkApplied().
//
// THE DECK MERGES, THIS SENDS. The deck holds per session a last-write-wins
// entry (on or off, and when), so a first sync cannot wipe marks another
// browser or the terminal made, and an unpin is not undone by a stale copy.
//   - At boot every local entry is sent: pins with their place in the list as
//     the time (they keep their order and rank older than any real unpin);
//     hides, unpins and seen marks with their own time. What comes back is the
//     deck's merged value, which is written to localStorage.
//   - A live local change sends only the ids that changed, with no time: the
//     deck stamps its own clock, so this device's clock does not matter.
//   - The deck's `list-marks` event carries the merged value: written to
//     localStorage and the hooks told. A write that came from the deck is
//     never sent back.
//
// A deck without the route (404, an older deck) or a read that fails turns the
// sync off for this page, silently: the marks work from localStorage as they
// always did.
import { STREAM_OPEN_EVENT } from "./account-events";
import { localStore } from "./storage";

export const LIST_MARKS_EVENT = "ccdeck:list-marks";
export const LIST_MARK_KEYS = [
  "agent-dag.listPinned",
  "agent-dag.listUnpinned",
  "agent-dag.listHidden",
  "agent-dag.sessionsSeen",
] as const;
export type ListMarkKey = typeof LIST_MARK_KEYS[number];

const PINNED: ListMarkKey = "agent-dag.listPinned";
const SEEN: ListMarkKey = "agent-dag.sessionsSeen";
const DEBOUNCE_MS = 250;

interface Entry { id: string; at: number; data?: number }
type Change = { id: string; on: boolean; at?: number; data?: number };
type Deps = {
  fetch: typeof fetch;
  /** The page's storage, or null where it has none. */
  store: () => Pick<Storage, "getItem" | "setItem"> | null;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
};

const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The entries a stored value holds, in the shape each key keeps. A pin's time
 *  is its place in the list, which is all a pin from before the deck kept them
 *  has. */
export function entriesOf(key: ListMarkKey, value: unknown): Entry[] {
  const out: Entry[] = [];
  if (key === PINNED) {
    if (Array.isArray(value)) value.forEach((id, i) => { if (typeof id === "string" && id !== "") out.push({ id, at: i }); });
  } else if (key === "agent-dag.listHidden") {
    if (Array.isArray(value)) {
      for (const e of value) if (Array.isArray(e) && typeof e[0] === "string" && e[0] !== "" && isTime(e[1])) out.push({ id: e[0], at: e[1], data: e[1] });
    }
  } else if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [id, at] of Object.entries(value)) if (id !== "" && isTime(at)) out.push({ id, at, data: at });
  }
  return out;
}

/** What to tell the deck to go from `before` to `after`: the ids that are new
 *  or changed, and the ids that went (never for the seen marks, which the page
 *  trims to a cap on its own and which are never taken back). */
export function changesBetween(key: ListMarkKey, before: Entry[], after: Entry[]): Change[] {
  const had = new Map(before.map(e => [e.id, e]));
  const now = new Set(after.map(e => e.id));
  const out: Change[] = [];
  for (const e of after) {
    const old = had.get(e.id);
    if (old && old.data === e.data) continue;
    out.push(e.data === undefined ? { id: e.id, on: true } : { id: e.id, on: true, data: e.data });
  }
  if (key !== SEEN) for (const e of before) if (!now.has(e.id)) out.push({ id: e.id, on: false });
  return out;
}

export function createListMarksSync(deps: Deps) {
  const applied = new Map<ListMarkKey, Set<() => void>>();
  /** What the deck last said each key was: the page's next change is measured from it. */
  const baseline = new Map<ListMarkKey, Entry[]>();
  const rev = new Map<ListMarkKey, number>();
  const timers = new Map<ListMarkKey, unknown>();
  let on = false;
  let booting = false;
  let seenRev = 0;

  const parse = (raw: string | null): unknown => { try { return raw === null ? null : JSON.parse(raw); } catch { return null; } };
  const local = (key: ListMarkKey): unknown => {
    try { return parse(deps.store()?.getItem(key) ?? null); } catch { return null; }
  };

  const call = async (method: "GET" | "POST", body?: unknown): Promise<{ ok: boolean; status: number; json: any } | null> => {
    try {
      const r = await deps.fetch("/api/list-marks", method === "GET" ? undefined : {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      let json: any = null;
      try { json = await r.json(); } catch { /* not JSON */ }
      return { ok: r.ok, status: r.status, json };
    } catch { return null; }
  };

  /** The deck's value into localStorage, and the readers told. Never sent back. */
  const apply = (key: ListMarkKey, value: unknown, at: number) => {
    if (at > (rev.get(key) ?? -1)) rev.set(key, at);
    if (value === null || value === undefined) return;
    baseline.set(key, entriesOf(key, value));
    const text = JSON.stringify(value);
    const store = deps.store();
    if (!store) return;
    try {
      if (store.getItem(key) === text) return;
      store.setItem(key, text);
    } catch { return; }
    for (const fn of applied.get(key) ?? []) fn();
  };

  const post = async (key: ListMarkKey, changes: Change[]) => {
    const r = await call("POST", { key, changes });
    if (!r?.ok || !r.json?.ok) return null;
    return r.json as { rev: number; value: unknown };
  };

  const flush = async (key: ListMarkKey) => {
    timers.delete(key);
    if (!on) return;
    const now = entriesOf(key, local(key));
    const changes = changesBetween(key, baseline.get(key) ?? [], now);
    if (changes.length === 0) return;
    const sent = baseline.get(key);
    baseline.set(key, now);
    const answer = await post(key, changes);
    if (!answer) { baseline.set(key, sent ?? []); return; }
    if (answer.rev > (rev.get(key) ?? -1)) rev.set(key, answer.rev);
    // A later local change waits for its own post; only an idle key takes the merge.
    if (!timers.has(key)) apply(key, answer.value, answer.rev);
  };

  const pull = async () => {
    const r = await call("GET");
    if (!r || !r.ok || !r.json?.ok || !r.json.marks) return false;
    seenRev = r.json.rev;
    for (const key of LIST_MARK_KEYS) {
      if (timers.has(key)) continue;
      apply(key, r.json.marks[key], r.json.rev);
    }
    return true;
  };

  const boot = async () => {
    booting = true;
    try {
      const r = await call("GET");
      if (!r || !r.ok || !r.json?.ok || !r.json.marks) return;
      on = true;
      seenRev = r.json.rev;
      for (const key of LIST_MARK_KEYS) {
        const mine = entriesOf(key, local(key));
        baseline.set(key, entriesOf(key, r.json.marks[key]));
        rev.set(key, r.json.rev);
        if (mine.length === 0) { apply(key, r.json.marks[key], r.json.rev); continue; }
        // Everything this browser has, for the deck to fold into what it has.
        const all: Change[] = mine.map(e => (e.data === undefined ? { id: e.id, on: true, at: e.at } : { id: e.id, on: true, at: e.at, data: e.data }));
        const answer = await post(key, all);
        if (answer) apply(key, answer.value, answer.rev);
        else apply(key, r.json.marks[key], r.json.rev);
      }
    } finally { booting = false; }
  };

  return {
    /** Turn on: read the deck and exchange the marks. Resolves with whether it is on. */
    async start(): Promise<boolean> { await boot(); return on; },
    /** The page changed `key` in its own storage. */
    noteWritten(key: ListMarkKey): void {
      if (!on) return;
      const t = timers.get(key);
      if (t !== undefined) deps.clearTimeout(t);
      timers.set(key, deps.setTimeout(() => { void flush(key); }, DEBOUNCE_MS));
    },
    /** The deck's `list-marks` frame (its data, as text or already parsed). */
    onEvent(data: unknown): void {
      if (!on) return;
      let msg: any = data;
      if (typeof data === "string") { try { msg = JSON.parse(data); } catch { return; } }
      const key = msg?.key as ListMarkKey;
      if (!LIST_MARK_KEYS.includes(key) || !Number.isInteger(msg?.rev)) return;
      if (msg.rev <= (rev.get(key) ?? -1)) return;
      // A change of this page's own waiting to go: the deck hears it next and merges.
      if (timers.has(key)) { rev.set(key, msg.rev); return; }
      apply(key, msg.value, msg.rev);
    },
    /** The stream opened again: whatever was said while it was down is asked for. */
    async reopened(): Promise<void> { if (on && !booting) await pull(); },
    onApplied(key: ListMarkKey, fn: () => void): () => void {
      const set = applied.get(key) ?? new Set();
      set.add(fn);
      applied.set(key, set);
      return () => { set.delete(fn); };
    },
    get lastRev() { return seenRev; },
    isOn: () => on,
  };
}

// ─── the page's one instance ─────────────────────────────────────────────
// Created when first asked for, so the writers (list-pinned.ts and its kin) can
// name it before the app has started it: until it is on, a write is not sent
// and the boot exchange sends everything the store holds.
let instance: ReturnType<typeof createListMarksSync> | null = null;
function theSync() {
  return (instance ??= createListMarksSync({
    fetch: (...a) => fetch(...a),
    store: () => localStore(),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: id => window.clearTimeout(id as number),
  }));
}

/** The page changed one of the four keys in its own storage: tell the deck. */
export function noteMarkWritten(key: ListMarkKey): void { theSync().noteWritten(key); }
/** Calls `fn` when the deck changed `key` in localStorage. */
export function onMarkApplied(key: ListMarkKey, fn: () => void): () => void { return theSync().onApplied(key, fn); }

/** Once, when the app boots. Silent whatever happens. */
export function startListMarksSync(): void {
  if (typeof window === "undefined" || typeof fetch !== "function") return;
  const sync = theSync();
  window.addEventListener(LIST_MARKS_EVENT, e => sync.onEvent((e as CustomEvent).detail));
  window.addEventListener(STREAM_OPEN_EVENT, () => { void sync.reopened(); });
  void sync.start().catch(() => {});
}

/** The suite's: a fresh instance. */
export function resetListMarksSyncForTest(): void { instance = null; }
