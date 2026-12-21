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
// A deck without the route (404, an older deck) turns the sync off for this
// page, silently: the marks work from localStorage as they always did. A read
// that does not get through (no answer, a 5xx) is tried again, later each time
// and at once when the stream opens again.
//
// NOTHING THE DECK SAYS IS WRITTEN OVER MARKS IT HAS NOT TAKEN. Until a key's
// whole list has reached the deck (the boot exchange, or the exchange a new
// deck file asks for) the deck's frames and reads wait, and a mark taken off
// meanwhile goes with the list as taken off.
import { STREAM_OPEN_EVENT } from "./account-events";
import { localStore } from "./storage";
import { cleanSnapshot, isRemotePinId, type RemotePinSnapshot } from "./remote-pin";

export const LIST_MARKS_EVENT = "ccdeck:list-marks";
export const LIST_MARK_KEYS = [
  "agent-dag.listPinned",
  "agent-dag.listUnpinned",
  "agent-dag.listHidden",
  "agent-dag.sessionsSeen",
  "agent-dag.listPinnedRemote",
] as const;
export type ListMarkKey = typeof LIST_MARK_KEYS[number];

const PINNED: ListMarkKey = "agent-dag.listPinned";
const SEEN: ListMarkKey = "agent-dag.sessionsSeen";
const REMOTE: ListMarkKey = "agent-dag.listPinnedRemote";
const DEBOUNCE_MS = 250;
/** A send that did not reach the deck is tried again after this, doubling. */
const RETRY_MS = 2_000;
const RETRY_MAX_MS = 60_000;

/** `data` is a time for most keys, and a remote pin's snapshot for the last. */
interface Entry { id: string; at: number; data?: number | RemotePinSnapshot }
type Change = { id: string; on: boolean; at?: number; data?: number | RemotePinSnapshot };
type Deps = {
  fetch: typeof fetch;
  /** The page's storage, or null where it has none. */
  store: () => Pick<Storage, "getItem" | "setItem"> | null;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
};

const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** An id the deck keeps (list-marks.mjs' isId): never a name every object has. */
const isId = (v: unknown): v is string => typeof v === "string" && v !== "" && !(v in Object.prototype);

/** The entries a stored value holds, in the shape each key keeps. A pin's time
 *  is its place in the list, which is all a pin from before the deck kept them
 *  has. */
export function entriesOf(key: ListMarkKey, value: unknown): Entry[] {
  const out: Entry[] = [];
  if (key === PINNED) {
    if (Array.isArray(value)) value.forEach((id, i) => { if (isId(id)) out.push({ id, at: i }); });
  } else if (key === REMOTE) {
    // A snapshot's time is nothing: the deck stamps its own, and an entry the
    // deck holds already is never older than 0.
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [id, v] of Object.entries(value)) {
        const snap = cleanSnapshot(v);
        if (isRemotePinId(id) && snap) out.push({ id, at: 0, data: snap });
      }
    }
  } else if (key === "agent-dag.listHidden") {
    if (Array.isArray(value)) {
      for (const e of value) if (Array.isArray(e) && isId(e[0]) && isTime(e[1])) out.push({ id: e[0], at: e[1], data: e[1] });
    }
  } else if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [id, at] of Object.entries(value)) if (isId(id) && isTime(at)) out.push({ id, at, data: at });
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
  if (key === PINNED) {
    // A pin's place is its time at the deck, so a new order is told by pinning
    // again, in the new order, every id from the first one that is not where
    // it was: the deck stamps them one after another, and they end up behind
    // the ones that stayed. A new pin is the same thing, at the end.
    const kept = before.filter(e => now.has(e.id));
    const first = after.findIndex((e, i) => kept[i]?.id !== e.id);
    if (first >= 0) for (const e of after.slice(first)) out.push({ id: e.id, on: true });
  } else for (const e of after) {
    const old = had.get(e.id);
    if (old && JSON.stringify(old.data) === JSON.stringify(e.data)) continue;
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
  /** A change waiting to go, or a send to try again, per key. */
  const timers = new Map<ListMarkKey, unknown>();
  /** Keys whose change is on its way to the deck, with the newest frame the
   *  deck sent for each meanwhile: storage keeps the page's own value until
   *  the answer, and the newer of the two is written then. */
  const posting = new Map<ListMarkKey, { value: unknown; rev: number } | null>();
  /** Keys changed while their post or the boot exchange was still going: they
   *  go once it is done, measured from its answer. */
  const again = new Set<ListMarkKey>();
  /** Keys whose live change did not reach the deck: storage keeps it, and it is
   *  sent again. */
  const unsent = new Set<ListMarkKey>();
  /** Keys whose boot exchange did not reach the deck: storage keeps every mark
   *  this browser had, nothing the deck says is written over them, and the
   *  whole exchange is tried again. */
  const unseeded = new Set<ListMarkKey>();
  /** Keys the deck said no to (a 4xx): sent again on the page's next change or
   *  when the stream opens again, never on each frame the deck sends. */
  const refused = new Set<ListMarkKey>();
  /** Per key, every mark this page held since the deck last took its whole
   *  list: one gone from storage before the deck took the list was taken off
   *  here, and goes with the list as taken off (else the deck, which may hold
   *  it from the terminal or another browser, would give it back). */
  const offered = new Map<ListMarkKey, Map<string, Entry>>();
  const tries = new Map<ListMarkKey, number>();
  /** The newest frame the deck sent for a key whose own change was waiting to
   *  go: the change's answer is weighed against it, and it is written if the
   *  page had nothing to send after all. */
  const held = new Map<ListMarkKey, { value: unknown; rev: number }>();
  let on = false;
  /** The boot exchange is going. */
  let booting = false;
  /** A boot exchange is owed: it did not reach the deck, and until it does
   *  nothing the deck says is written (its list may be one this page has not
   *  given its marks to). */
  let owed = false;
  /** The deck's file changed while the boot exchange went: it goes again after. */
  let rebootAfter = false;
  /** A frame came while the boot exchange was going or owed: read again after. */
  let missed = false;
  let bootTimer: unknown;
  let bootTries = 0;
  let epoch: string | null = null;
  let seenRev = 0;

  const parse = (raw: string | null): unknown => { try { return raw === null ? null : JSON.parse(raw); } catch { return null; } };
  const local = (key: ListMarkKey): unknown => {
    try { return parse(deps.store()?.getItem(key) ?? null); } catch { return null; }
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  /** Nothing the deck says is written while its list may not hold this page's marks. */
  const blocked = () => booting || owed;
  const backoff = (n: number) => Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (n - 1));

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

  const remember = (key: ListMarkKey, entries: Entry[]) => {
    if (key === SEEN || entries.length === 0) return;
    const had = offered.get(key) ?? new Map<string, Entry>();
    for (const e of entries) had.set(e.id, e);
    offered.set(key, had);
  };
  /** The marks this page took off before the deck took its list. */
  const takenOff = (key: ListMarkKey, mine: Entry[]): Entry[] => {
    const had = offered.get(key);
    if (!had) return [];
    const now = new Set(mine.map(e => e.id));
    return [...had.values()].filter(e => !now.has(e.id));
  };

  /** The deck's file, by its epoch. A new one (the deck lost its file) starts
   *  its revs again from 0: the revs held are forgotten and this browser's
   *  marks are given to it again by a new boot exchange. Answers whether that
   *  exchange is now owed: the caller then writes nothing the deck said. */
  const sawEpoch = (e: unknown): boolean => {
    if (typeof e !== "string" || e === "") return false;
    const moved = epoch !== null && e !== epoch;
    epoch = e;
    if (!moved) return false;
    rev.clear();
    if (booting) rebootAfter = true;
    else void boot();
    return true;
  };

  /** The deck's value into localStorage, and the readers told. Never sent back.
   *  The readers are told whenever what the deck holds moved, even when this
   *  browser's storage already says it (another tab wrote it): a tab whose own
   *  copy is older would otherwise measure its next change from a list it
   *  never showed. */
  const apply = (key: ListMarkKey, value: unknown, at: number) => {
    if (at > (rev.get(key) ?? -1)) rev.set(key, at);
    if (value === null || value === undefined) return;
    const next = entriesOf(key, value);
    const moved = !same(baseline.get(key) ?? null, next);
    baseline.set(key, next);
    const text = JSON.stringify(value);
    const store = deps.store();
    if (!store) return;
    try {
      if (store.getItem(key) !== text) store.setItem(key, text);
      else if (!moved) return;
    } catch { return; }
    for (const fn of applied.get(key) ?? []) fn();
  };

  /** The deck's merge; `lost` when it was not reached or could not keep it (no
   *  answer, a 5xx), tried again a little later; `refused` when it said no (a
   *  4xx), tried again only when something else happens; `moved` when the
   *  answer came from a new file, whose boot exchange is now owed. Whatever
   *  the answer, the change stays in storage. */
  const post = async (key: ListMarkKey, changes: Change[]): Promise<{ rev: number; value: unknown } | "lost" | "refused" | "moved"> => {
    const r = await call("POST", { key, changes });
    if (!r || r.status === 0 || r.status >= 500) return "lost";
    if (!r.ok || !r.json?.ok) return "refused";
    if (sawEpoch(r.json.epoch)) return "moved";
    return r.json as { rev: number; value: unknown };
  };

  const schedule = (key: ListMarkKey, ms = DEBOUNCE_MS) => {
    const t = timers.get(key);
    if (t !== undefined) deps.clearTimeout(t);
    timers.set(key, deps.setTimeout(() => { void flush(key); }, ms));
  };
  /** Again later, a little later each time, at most a minute apart. */
  const retry = (key: ListMarkKey) => {
    const n = (tries.get(key) ?? 0) + 1;
    tries.set(key, n);
    if (!timers.has(key)) schedule(key, backoff(n));
  };
  /** A send that did not get through: storage keeps it; a lost one is tried
   *  again later, a refused one when something else happens. */
  const failed = (key: ListMarkKey, answer: "lost" | "refused") => {
    again.delete(key);
    if (answer === "lost") { refused.delete(key); retry(key); } else refused.add(key);
  };
  const delivered = (key: ListMarkKey) => { refused.delete(key); tries.delete(key); };
  /** After a post: a change made meanwhile goes next; else `merged` is written. */
  const settle = (key: ListMarkKey, merged: { value: unknown; rev: number }, before: string) => {
    const busy = again.delete(key) || timers.has(key) || JSON.stringify(local(key)) !== before;
    if (!busy) { apply(key, merged.value, merged.rev); return; }
    if (merged.rev > (rev.get(key) ?? -1)) rev.set(key, merged.rev);
    if (merged.value !== null && merged.value !== undefined) baseline.set(key, entriesOf(key, merged.value));
    if (!timers.has(key)) schedule(key);
  };
  const newer = (heard: { value: unknown; rev: number } | null, answer: { value: unknown; rev: number }) =>
    (heard && heard.rev > answer.rev ? heard : answer);
  const take = (key: ListMarkKey) => { const h = held.get(key) ?? null; held.delete(key); return h; };

  /** Everything this browser has for `key`, for the deck to fold into what it
   *  has (pins with their place in the list as their time), and the marks it
   *  took off before the deck had its list. `inBoot`: the boot exchange's own. */
  const seed = async (key: ListMarkKey, inBoot = false) => {
    const mine = entriesOf(key, local(key));
    const off = takenOff(key, mine);
    if (mine.length === 0 && off.length === 0) {
      unseeded.delete(key);
      delivered(key);
      offered.delete(key);
      baseline.set(key, []);
      const h = take(key);
      if (h) apply(key, h.value, h.rev);
      return;
    }
    remember(key, mine);
    const before = JSON.stringify(local(key));
    const all: Change[] = [
      ...mine.map(e => (e.data === undefined ? { id: e.id, on: true, at: e.at } : { id: e.id, on: true, at: e.at, data: e.data })),
      ...off.map(e => ({ id: e.id, on: false })),
    ];
    posting.set(key, take(key));
    const answer = await post(key, all);
    const heard = posting.get(key) ?? null;
    posting.delete(key);
    if (answer === "lost" || answer === "refused") { unseeded.add(key); failed(key, answer); return; }
    // A new file, or a boot exchange that started meanwhile: that exchange
    // gives this page's marks (still in storage) to the deck again.
    if (answer === "moved" || (booting && !inBoot)) { unseeded.add(key); return; }
    unseeded.delete(key);
    delivered(key);
    offered.delete(key);
    settle(key, newer(heard, answer), before);
  };

  const flush = async (key: ListMarkKey) => {
    timers.delete(key);
    if (!on) return;
    if (blocked() || posting.has(key)) { again.add(key); return; }
    if (unseeded.has(key)) { await seed(key); return; }
    const now = entriesOf(key, local(key));
    const changes = changesBetween(key, baseline.get(key) ?? [], now);
    if (changes.length === 0) {
      unsent.delete(key);
      delivered(key);
      const h = take(key);
      if (h) apply(key, h.value, h.rev);
      return;
    }
    const before = JSON.stringify(local(key));
    const sent = baseline.get(key) ?? [];
    baseline.set(key, now);
    posting.set(key, take(key));
    const answer = await post(key, changes);
    const heard = posting.get(key) ?? null;
    posting.delete(key);
    if (answer === "lost" || answer === "refused") {
      baseline.set(key, sent);
      // A boot exchange started meanwhile: it gives storage to the deck, and
      // with it what this change took off.
      if (blocked()) { remember(key, sent); return; }
      unsent.add(key);
      failed(key, answer);
      return;
    }
    unsent.delete(key);
    delivered(key);
    // It got through, to a new file or with a boot exchange going: that
    // exchange gives the rest, and writes what the deck then holds.
    if (answer === "moved" || blocked()) return;
    settle(key, newer(heard, answer), before);
  };

  /** The deck said `key` is `value`: written, unless the page's own change to it
   *  is still to be merged, in which case that change goes (again) first. */
  const hear = (key: ListMarkKey, value: unknown, at: number) => {
    // The deck's list may not hold this page's marks yet: read again after.
    if (blocked()) { missed = true; return; }
    if (posting.has(key)) {
      const was = posting.get(key);
      if (!was || at > was.rev) posting.set(key, { value, rev: at });
      return;
    }
    // Its own marks are still to reach the deck: they go first (on the retry
    // already waiting, if one is), and the deck's answer is written then. A
    // send the deck refused waits for the page's next change or a reopen.
    if (unseeded.has(key) || unsent.has(key)) {
      if (!timers.has(key) && !refused.has(key)) schedule(key);
      return;
    }
    if (timers.has(key)) {
      const was = held.get(key);
      if (!was || at > was.rev) held.set(key, { value, rev: at });
      return;
    }
    apply(key, value, at);
  };

  const pull = async () => {
    const r = await call("GET");
    if (!r || !r.ok || !r.json?.ok || !r.json.marks) return false;
    // A new file starts a boot exchange, which reads the deck itself.
    if (sawEpoch(r.json.epoch)) return true;
    if (blocked()) { missed = true; return true; }
    seenRev = r.json.rev;
    for (const key of LIST_MARK_KEYS) hear(key, r.json.marks[key], r.json.rev);
    return true;
  };

  /** Read the deck and give it this page's marks. Not reached (no answer, a
   *  5xx): tried again a little later each time, and at once when the stream
   *  opens again. Said no (a 404 from an older deck, any 4xx): the sync stays
   *  off for this page, or, once on, the exchange is tried again later. */
  async function boot() {
    if (booting) return;
    if (bootTimer !== undefined) { deps.clearTimeout(bootTimer); bootTimer = undefined; }
    booting = true;
    owed = false;
    missed = false;
    rebootAfter = false;
    for (const key of LIST_MARK_KEYS) remember(key, entriesOf(key, local(key)));
    let done = false;
    try {
      const r = await call("GET");
      const lost = !r || r.status === 0 || r.status >= 500;
      if (lost || !r.ok || !r.json?.ok || !r.json.marks) {
        if (lost || on) {
          owed = true;
          bootTries += 1;
          bootTimer = deps.setTimeout(() => { bootTimer = undefined; void boot(); }, backoff(bootTries));
        }
        return;
      }
      bootTries = 0;
      on = true;
      epoch = typeof r.json.epoch === "string" && r.json.epoch ? r.json.epoch : epoch;
      seenRev = r.json.rev;
      for (const key of LIST_MARK_KEYS) {
        rev.set(key, Math.max(rev.get(key) ?? -1, r.json.rev));
        const mine = entriesOf(key, local(key));
        if (mine.length === 0 && takenOff(key, mine).length === 0) { offered.delete(key); apply(key, r.json.marks[key], r.json.rev); continue; }
        await seed(key, true);
      }
      done = true;
    } finally { booting = false; }
    if (!done) return;
    if (rebootAfter) { await boot(); return; }
    // What was said while the exchange went, and what was changed meanwhile.
    if (missed) { missed = false; await pull(); }
    for (const key of [...again]) { again.delete(key); if (!timers.has(key)) schedule(key); }
  }

  return {
    /** Turn on: read the deck and exchange the marks. Resolves with whether it is on. */
    async start(): Promise<boolean> { await boot(); return on; },
    /** The page changed `key` in its own storage. */
    noteWritten(key: ListMarkKey): void {
      if (!on) return;
      schedule(key);
    },
    /** The deck's `list-marks` frame (its data, as text or already parsed). */
    onEvent(data: unknown): void {
      if (!on) return;
      let msg: any = data;
      if (typeof data === "string") { try { msg = JSON.parse(data); } catch { return; } }
      const key = msg?.key as ListMarkKey;
      if (!LIST_MARK_KEYS.includes(key) || !Number.isInteger(msg?.rev)) return;
      sawEpoch(msg.epoch);
      // During the boot exchange (or while one is owed) nothing is written over
      // marks not yet given to the deck: the deck is read again, whole, after.
      if (blocked()) { missed = true; return; }
      if (msg.rev <= (rev.get(key) ?? -1)) return;
      hear(key, msg.value, msg.rev);
    },
    /** The stream opened again: what did not get through goes now, and whatever
     *  was said while it was down is asked for. */
    async reopened(): Promise<void> {
      if (booting) return;
      // A boot exchange that did not get through goes now, not on its timer.
      if (owed) { bootTries = 0; await boot(); return; }
      if (!on) return;
      for (const key of new Set([...unseeded, ...unsent])) { tries.delete(key); refused.delete(key); schedule(key); }
      await pull();
    },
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
