// The page's mirror of the deck's list marks (list-marks-sync.ts), driven with a
// fake deck that merges the way list-marks.mjs does (the real store).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createListMarksSync, changesBetween, entriesOf, type ListMarkKey } from "../list-marks-sync";
// @ts-expect-error — plain .mjs module, no types
const marksStore = await import("../../server/list-marks.mjs");

const PIN: ListMarkKey = "agent-dag.listPinned";
const HIDE: ListMarkKey = "agent-dag.listHidden";
const SEEN: ListMarkKey = "agent-dag.sessionsSeen";

/** A deck: the real merge rules over an in-memory file, answering the route.
 *  With `epoch`, it names its file as a deck from 4.24.2 does, and `lose()`
 *  drops the file (rev 0 again, under a new epoch). */
function fakeDeck({ epoch: named = false } = {}) {
  let rev = 0;
  let epoch = "e0e0e0e0";
  let entries: Record<string, Record<string, any>> = {};
  const wipe = () => { entries = Object.fromEntries(marksStore.LIST_MARK_KEYS.map((k: string) => [k, {}])); };
  wipe();
  let clock = 1_000_000;
  const posts: any[] = [];
  const events: any[] = [];
  const withEpoch = (o: any) => (named ? { ...o, epoch } : o);
  const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init) {
      const marks = Object.fromEntries(marksStore.LIST_MARK_KEYS.map((k: string) => [k, marksStore.materialize(k, entries[k])]));
      return { ok: true, status: 200, json: async () => withEpoch({ ok: true, rev, marks }) };
    }
    const body = JSON.parse(String(init.body));
    posts.push(body);
    const applied = marksStore.applyChanges(entries[body.key], body.changes, ++clock);
    if (applied.changed) { entries = { ...entries, [body.key]: applied.entries }; rev++; }
    const value = marksStore.materialize(body.key, entries[body.key]);
    if (applied.changed) events.push(withEpoch({ key: body.key, value, rev }));
    return { ok: true, status: 200, json: async () => withEpoch({ ok: true, rev, value }) };
  }) as unknown as typeof fetch;
  const marks = async (key: string) => (await (await fetchFn("/api/list-marks")).json()).marks[key];
  const lose = () => { wipe(); rev = 0; epoch = "e1e1e1e1"; };
  return { fetchFn, posts, events, marks, lose, get rev() { return rev; } };
}

/** `deck`'s route, where a POST or a read can be made to fail: `down` gives no
 *  answer (offline), a status gives that status. */
function gated(deck: ReturnType<typeof fakeDeck>) {
  const gate = { post: "up" as "up" | "down" | number, get: "up" as "up" | "down" | number, onPost: null as null | (() => void) };
  const fetchFn = (async (url: string, init?: RequestInit) => {
    if (init) {
      const before = gate.onPost;
      gate.onPost = null;
      before?.();
    }
    const how = init ? gate.post : gate.get;
    if (how === "down") throw new TypeError("Failed to fetch");
    if (typeof how === "number") return { ok: false, status: how, json: async () => ({ ok: false, reason: "x" }) };
    return deck.fetchFn(url, init);
  }) as unknown as typeof fetch;
  return { gate, fetchFn };
}

function fakeBrowser(initial: Record<string, unknown> = {}) {
  const data = new Map<string, string>(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  // A browser's timers: cleared ones never run; each is run once, in order,
  // when the suite says the time has come (its delay is kept, not waited).
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextId = 0;
  const get = (k: string) => (data.has(k) ? JSON.parse(data.get(k)!) : null);
  const clientOf = (fetchFn: typeof fetch) => createListMarksSync({
    fetch: fetchFn, store: () => store,
    setTimeout: (fn, ms) => { timers.set(++nextId, { fn, ms }); return nextId; },
    clearTimeout: id => { timers.delete(id as number); },
  });
  /** The page writes a key, as a writer in list-pinned.ts does. */
  const write = (k: string, v: unknown) => { data.set(k, JSON.stringify(v)); };
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); };
  /** Runs what is due now, then lets the answers come in. */
  const runTimers = async () => {
    for (const [id, t] of [...timers]) { timers.delete(id); t.fn(); }
    await settle();
  };
  /** The delays now waiting, in ms. */
  const pending = () => [...timers.values()].map(t => t.ms);
  return { store, get, clientOf, write, runTimers, pending, settle };
}

describe("what is sent", () => {
  it("reads each key's entries; a pin's time is its place in the list", () => {
    expect(entriesOf(PIN, ["a", "b"])).toEqual([{ id: "a", at: 0 }, { id: "b", at: 1 }]);
    expect(entriesOf(HIDE, [["h", 5], ["bad"]])).toEqual([{ id: "h", at: 5, data: 5 }]);
    expect(entriesOf(SEEN, { s: 9, t: "x" })).toEqual([{ id: "s", at: 9, data: 9 }]);
  });

  it("diffs a live change to the ids that changed, never trimming the seen marks", () => {
    expect(changesBetween(PIN, entriesOf(PIN, ["a", "b"]), entriesOf(PIN, ["b", "c"]))).toEqual([{ id: "c", on: true }, { id: "a", on: false }]);
    expect(changesBetween(SEEN, entriesOf(SEEN, { a: 1 }), entriesOf(SEEN, { b: 2 }))).toEqual([{ id: "b", on: true, data: 2 }]);
  });
});

describe("boot", () => {
  let deck: ReturnType<typeof fakeDeck>;
  beforeEach(() => { deck = fakeDeck(); });

  it("a browser with 3 pins and an empty deck: the deck gets the 3, the browser keeps them in order", async () => {
    const b = fakeBrowser({ [PIN]: ["a", "b", "c"] });
    const c = b.clientOf(deck.fetchFn);
    expect(await c.start()).toBe(true);
    const held = await (await deck.fetchFn("/api/list-marks")).json();
    expect(held.marks[PIN]).toEqual(["a", "b", "c"]);
    expect(b.get(PIN)).toEqual(["a", "b", "c"]);
    // No key had marks but pins: the others were not sent.
    expect(deck.posts.map(p => p.key)).toEqual([PIN]);
  });

  it("two browsers with different pins end with the union, on the deck and in both", async () => {
    const one = fakeBrowser({ [PIN]: ["a", "b"] });
    const two = fakeBrowser({ [PIN]: ["c"] });
    await one.clientOf(deck.fetchFn).start();
    const second = two.clientOf(deck.fetchFn);
    await second.start();
    const held = (await (await deck.fetchFn("/api/list-marks")).json()).marks[PIN];
    expect([...held].sort()).toEqual(["a", "b", "c"]);
    expect([...two.get(PIN)].sort()).toEqual(["a", "b", "c"]);
    // The first learns of it by the deck's event.
    const first = one.clientOf(deck.fetchFn);
    await first.start();
    expect([...one.get(PIN)].sort()).toEqual(["a", "b", "c"]);
  });

  it("an unpin at a later time is not brought back by a late seed of the pin", async () => {
    const one = fakeBrowser({ [PIN]: ["a"] });
    const c1 = one.clientOf(deck.fetchFn);
    await c1.start();
    one.write(PIN, []);
    c1.noteWritten(PIN);
    await one.runTimers();
    expect((await (await deck.fetchFn("/api/list-marks")).json()).marks[PIN]).toEqual([]);
    // A browser that still has the pin from before the unpin, seeding it with its place in the list.
    const stale = fakeBrowser({ [PIN]: ["a"] });
    await stale.clientOf(deck.fetchFn).start();
    expect((await (await deck.fetchFn("/api/list-marks")).json()).marks[PIN]).toEqual([]);
    expect(stale.get(PIN)).toEqual([]);
  });

  it("takes the deck's marks when the browser has none, and tells the readers", async () => {
    await fakeBrowser({ [PIN]: ["x"] }).clientOf(deck.fetchFn).start();
    const b = fakeBrowser();
    const c = b.clientOf(deck.fetchFn);
    const heard = vi.fn();
    c.onApplied(PIN, heard);
    await c.start();
    expect(b.get(PIN)).toEqual(["x"]);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("a deck without the route (404), a refused read and a thrown one leave the page on localStorage, silently", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const f of [
      vi.fn(async () => ({ ok: false, status: 404, json: async () => { throw new Error("html"); } })),
      vi.fn(async () => { throw new Error("offline"); }),
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: false }) })),
    ]) {
      const b = fakeBrowser({ [PIN]: ["a"] });
      const c = b.clientOf(f as unknown as typeof fetch);
      expect(await c.start()).toBe(false);
      b.write(PIN, ["a", "b"]);
      c.noteWritten(PIN);
      await b.runTimers();
      c.onEvent({ key: PIN, value: ["zzz"], rev: 5 });
      expect(b.get(PIN)).toEqual(["a", "b"]);
      expect((f as any).mock.calls.every((call: any[]) => call.length === 1 || call[1] === undefined)).toBe(true);
    }
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("live", () => {
  it("sends only the changed ids, without a time, after the debounce, and does not echo what the deck said", async () => {
    const deck = fakeDeck();
    const b = fakeBrowser({ [PIN]: ["a"] });
    const c = b.clientOf(deck.fetchFn);
    await c.start();
    deck.posts.length = 0;
    b.write(PIN, ["a", "b"]);
    c.noteWritten(PIN);
    c.noteWritten(PIN);
    expect(deck.posts).toEqual([]);
    await b.runTimers();
    expect(deck.posts).toEqual([{ key: PIN, changes: [{ id: "b", on: true }] }]);

    // The deck says another client unpinned a: applied, readers told, nothing sent back.
    const heard = vi.fn();
    c.onApplied(PIN, heard);
    deck.posts.length = 0;
    c.onEvent(JSON.stringify({ key: PIN, value: ["b"], rev: 50 }));
    expect(b.get(PIN)).toEqual(["b"]);
    expect(heard).toHaveBeenCalledTimes(1);
    await b.runTimers();
    expect(deck.posts).toEqual([]);
  });

  it("ignores an event that is not newer than the last one applied", async () => {
    const deck = fakeDeck();
    const b = fakeBrowser({ [PIN]: ["a"] });
    const c = b.clientOf(deck.fetchFn);
    await c.start();
    c.onEvent({ key: PIN, value: ["new"], rev: 10 });
    c.onEvent({ key: PIN, value: ["older"], rev: 9 });
    c.onEvent({ key: PIN, value: ["same"], rev: 10 });
    expect(b.get(PIN)).toEqual(["new"]);
    c.onEvent({ key: "agent-dag.tourSeen", value: ["x"], rev: 99 });
    c.onEvent("not json");
    expect(b.get(PIN)).toEqual(["new"]);
  });

  it("holds an event for a key whose own change is waiting to go, so the merge decides", async () => {
    const deck = fakeDeck();
    const b = fakeBrowser({ [PIN]: ["a"] });
    const c = b.clientOf(deck.fetchFn);
    await c.start();
    b.write(PIN, ["a", "mine"]);
    c.noteWritten(PIN);
    c.onEvent({ key: PIN, value: ["theirs"], rev: 77 });
    expect(b.get(PIN)).toEqual(["a", "mine"]);
    await b.runTimers();
    expect(await (await deck.fetchFn("/api/list-marks")).json()).toMatchObject({ marks: { [PIN]: ["a", "mine"] } });
  });
});

describe("never wipes the browser's marks (the owner's guard rail)", () => {
  const sorted = (v: unknown) => [...(v as string[])].sort();

  it("a boot upload that does not reach the deck keeps all 3 pins, writes nothing of the deck's over them, and sends them later", async () => {
    const deck = fakeDeck();
    await fakeBrowser({ [PIN]: ["x"] }).clientOf(deck.fetchFn).start();
    const { gate, fetchFn } = gated(deck);
    gate.post = "down";
    const b = fakeBrowser({ [PIN]: ["a", "b", "c"] });
    const c = b.clientOf(fetchFn);
    expect(await c.start()).toBe(true);
    expect(b.get(PIN)).toEqual(["a", "b", "c"]);
    // What the deck says meanwhile is not written over them.
    c.onEvent({ key: PIN, value: ["x"], rev: 40 });
    expect(b.get(PIN)).toEqual(["a", "b", "c"]);
    // A retry is waiting; once the deck answers, both hold the union.
    expect(b.pending()).toContain(2_000);
    gate.post = "up";
    await b.runTimers();
    expect(sorted(await deck.marks(PIN))).toEqual(["a", "b", "c", "x"]);
    expect(sorted(b.get(PIN))).toEqual(["a", "b", "c", "x"]);
  });

  it("a 5xx at boot is the same; a refusal (4xx) keeps the pins too and is sent again when the stream reopens, not on a timer", async () => {
    for (const status of [503, 400]) {
      const deck = fakeDeck();
      const { gate, fetchFn } = gated(deck);
      gate.post = status;
      const b = fakeBrowser({ [PIN]: ["a", "b", "c"] });
      const c = b.clientOf(fetchFn);
      await c.start();
      expect(b.get(PIN)).toEqual(["a", "b", "c"]);
      expect(b.pending()).toEqual(status >= 500 ? [2_000] : []);
      gate.post = "up";
      await c.reopened();
      await b.runTimers();
      expect(sorted(await deck.marks(PIN))).toEqual(["a", "b", "c"]);
      expect(b.get(PIN)).toEqual(["a", "b", "c"]);
    }
  });

  it("a frame that comes between the boot read and the upload is not written over the browser's pins, and the deck is read again after", async () => {
    const deck = fakeDeck();
    const { gate, fetchFn } = gated(deck);
    const b = fakeBrowser({ [PIN]: ["a", "b", "c"] });
    const writes: unknown[] = [];
    const setItem = b.store.setItem;
    b.store.setItem = (k: string, v: string) => { if (k === PIN) writes.push(JSON.parse(v)); setItem(k, v); };
    const c = b.clientOf(fetchFn);
    // Another browser pins x and y while this one's upload is on its way.
    gate.onPost = () => {
      void deck.fetchFn("/api/list-marks", { method: "POST", body: JSON.stringify({ key: PIN, changes: [{ id: "x", on: true }, { id: "y", on: true }] }) });
      c.onEvent({ key: PIN, value: ["x", "y"], rev: 1 });
    };
    await c.start();
    await b.settle();
    expect(writes).not.toContainEqual(["x", "y"]);
    expect(sorted(b.get(PIN))).toEqual(["a", "b", "c", "x", "y"]);
    expect(sorted(await deck.marks(PIN))).toEqual(["a", "b", "c", "x", "y"]);
  });

  it("a live change that did not reach the deck stays, is not undone by the deck's frames, and goes once the stream reopens", async () => {
    const deck = fakeDeck();
    const { gate, fetchFn } = gated(deck);
    const b = fakeBrowser({ [PIN]: ["a"] });
    const c = b.clientOf(fetchFn);
    await c.start();
    gate.post = "down";
    b.write(PIN, ["a", "b"]);
    c.noteWritten(PIN);
    await b.runTimers();
    expect(b.get(PIN)).toEqual(["a", "b"]);
    c.onEvent({ key: PIN, value: ["a"], rev: 50 });
    expect(b.get(PIN)).toEqual(["a", "b"]);
    gate.post = "up";
    await c.reopened();
    await b.runTimers();
    expect(await deck.marks(PIN)).toEqual(["a", "b"]);
    expect(b.get(PIN)).toEqual(["a", "b"]);
  });

  it("a send that does not get through is tried again on its own, a little later each time, at most a minute apart", async () => {
    const deck = fakeDeck();
    const { gate, fetchFn } = gated(deck);
    const b = fakeBrowser({ [PIN]: ["a"] });
    const c = b.clientOf(fetchFn);
    await c.start();
    gate.post = "down";
    b.write(PIN, ["a", "b"]);
    c.noteWritten(PIN);
    const waits: number[][] = [];
    for (let i = 0; i < 7; i++) { await b.runTimers(); waits.push(b.pending()); }
    expect(waits.map(w => w[0])).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
    gate.post = "up";
    await b.runTimers();
    expect(await deck.marks(PIN)).toEqual(["a", "b"]);
    expect(b.pending()).toEqual([]);
  });

  it("a frame held while the page's own change waits is written when that change turns out to be nothing", async () => {
    const deck = fakeDeck();
    const b = fakeBrowser({ [PIN]: ["a"] });
    const c = b.clientOf(deck.fetchFn);
    await c.start();
    b.write(PIN, ["a", "tmp"]);
    c.noteWritten(PIN);
    b.write(PIN, ["a"]);
    c.onEvent({ key: PIN, value: ["a", "z"], rev: 60 });
    expect(b.get(PIN)).toEqual(["a"]);
    await b.runTimers();
    expect(b.get(PIN)).toEqual(["a", "z"]);
  });

  it("two tabs on one storage: the second is told of the deck's change the first wrote, and its next change sends only its own", async () => {
    const deck = fakeDeck();
    await fakeBrowser({ [PIN]: ["a", "b"] }).clientOf(deck.fetchFn).start();
    const b = fakeBrowser({ [PIN]: ["a", "b"] });
    const one = b.clientOf(deck.fetchFn);
    const two = b.clientOf(deck.fetchFn);
    await one.start();
    await two.start();
    const heard = vi.fn();
    two.onApplied(PIN, heard);
    // Elsewhere, z was pinned and b unpinned.
    const frame = { key: PIN, value: ["a", "z"], rev: 70 };
    one.onEvent(frame);
    two.onEvent(frame);
    expect(b.get(PIN)).toEqual(["a", "z"]);
    expect(heard).toHaveBeenCalledTimes(1);
    deck.posts.length = 0;
    b.write(PIN, ["a", "z", "c"]);
    two.noteWritten(PIN);
    await b.runTimers();
    expect(deck.posts).toEqual([{ key: PIN, changes: [{ id: "c", on: true }] }]);
  });

  it("a deck that lost its file (a new epoch, rev 0 again) is given this browser's marks again", async () => {
    const deck = fakeDeck({ epoch: true });
    const b = fakeBrowser({ [PIN]: ["a", "b", "c"] });
    const c = b.clientOf(deck.fetchFn);
    await c.start();
    deck.lose();
    // Another browser pins x on the new file: rev 1, lower than this page has seen.
    await fakeBrowser({ [PIN]: ["x"] }).clientOf(deck.fetchFn).start();
    c.onEvent(deck.events.at(-1));
    await b.settle();
    await b.runTimers();
    expect(sorted(await deck.marks(PIN))).toEqual(["a", "b", "c", "x"]);
    expect(sorted(b.get(PIN))).toEqual(["a", "b", "c", "x"]);
  });

  it("a deck that lost its file and two browsers coming back: the second's pins are not written over by the first's, and both end with the union", async () => {
    const deck = fakeDeck({ epoch: true });
    const a = fakeBrowser({ [PIN]: ["a"] });
    const ca = a.clientOf(deck.fetchFn);
    await ca.start();
    const b = fakeBrowser({ [PIN]: ["b"] });
    const cb = b.clientOf(deck.fetchFn);
    await cb.start();
    expect(sorted(b.get(PIN))).toEqual(["a", "b"]);
    expect(a.get(PIN)).toEqual(["a"]);
    deck.lose();
    // A comes back first and gives the new file only its own pin.
    await ca.reopened();
    await a.settle();
    expect(await deck.marks(PIN)).toEqual(["a"]);
    // B comes back: the new file says ["a"], which is not written over B's.
    const writes: unknown[] = [];
    const setItem = b.store.setItem;
    b.store.setItem = (k: string, v: string) => { if (k === PIN) writes.push(JSON.parse(v)); setItem(k, v); };
    await cb.reopened();
    await b.settle();
    expect(writes).not.toContainEqual(["a"]);
    expect(sorted(b.get(PIN))).toEqual(["a", "b"]);
    expect(sorted(await deck.marks(PIN))).toEqual(["a", "b"]);
    ca.onEvent(deck.events.at(-1));
    expect(sorted(a.get(PIN))).toEqual(["a", "b"]);
  });

  it("a live change whose answer comes from a new file is not written over the page's other pins", async () => {
    const deck = fakeDeck({ epoch: true });
    const b = fakeBrowser({ [PIN]: ["a", "b"] });
    const c = b.clientOf(deck.fetchFn);
    await c.start();
    deck.lose();
    await fakeBrowser({ [PIN]: ["x"] }).clientOf(deck.fetchFn).start();
    // c is pinned here; the answer (["x", "c"]) names the new file.
    b.write(PIN, ["a", "b", "c"]);
    c.noteWritten(PIN);
    await b.runTimers();
    await b.settle();
    expect(sorted(b.get(PIN))).toEqual(["a", "b", "c", "x"]);
    expect(sorted(await deck.marks(PIN))).toEqual(["a", "b", "c", "x"]);
  });

  it("an unpin made while the boot upload had not got through goes with it, so the deck does not give the pin back", async () => {
    const deck = fakeDeck();
    // The terminal (or another browser) holds x and y.
    await fakeBrowser({ [PIN]: ["x", "y"] }).clientOf(deck.fetchFn).start();
    const { gate, fetchFn } = gated(deck);
    gate.post = "down";
    const b = fakeBrowser({ [PIN]: ["x", "y"] });
    const c = b.clientOf(fetchFn);
    await c.start();
    b.write(PIN, ["y"]);
    c.noteWritten(PIN);
    gate.post = "up";
    await b.runTimers();
    expect(await deck.marks(PIN)).toEqual(["y"]);
    expect(b.get(PIN)).toEqual(["y"]);
  });

  it("a first read that does not get through is asked again, later each time, and at once on a reopen; an unpin made meanwhile goes as one", async () => {
    const deck = fakeDeck();
    await fakeBrowser({ [PIN]: ["x", "y"] }).clientOf(deck.fetchFn).start();
    const { gate, fetchFn } = gated(deck);
    gate.get = "down";
    const b = fakeBrowser({ [PIN]: ["x", "y"] });
    const c = b.clientOf(fetchFn);
    expect(await c.start()).toBe(false);
    expect(b.pending()).toEqual([2_000]);
    await b.runTimers();
    expect(b.pending()).toEqual([4_000]);
    gate.get = 503;
    await b.runTimers();
    expect(b.pending()).toEqual([8_000]);
    // The page unpins x while the deck cannot be read.
    b.write(PIN, ["y"]);
    c.noteWritten(PIN);
    gate.get = "up";
    await c.reopened();
    await b.settle();
    expect(c.isOn()).toBe(true);
    expect(b.pending()).toEqual([]);
    expect(await deck.marks(PIN)).toEqual(["y"]);
    expect(b.get(PIN)).toEqual(["y"]);
  });

  it("a deck without the route (404) is not asked again", async () => {
    const deck = fakeDeck();
    const { gate, fetchFn } = gated(deck);
    gate.get = 404;
    const b = fakeBrowser({ [PIN]: ["a"] });
    const c = b.clientOf(fetchFn);
    expect(await c.start()).toBe(false);
    expect(b.pending()).toEqual([]);
    await c.reopened();
    expect(c.isOn()).toBe(false);
    expect(deck.posts).toEqual([]);
  });

  it("an upload the deck refused (4xx) is not sent again on each frame, and the frames do not undo the page's pins", async () => {
    const deck = fakeDeck();
    const { gate, fetchFn } = gated(deck);
    gate.post = 400;
    const b = fakeBrowser({ [PIN]: ["a", "b"] });
    const c = b.clientOf(fetchFn);
    await c.start();
    let posts = 0;
    gate.onPost = () => { posts++; };
    for (let rev = 10; rev < 13; rev++) c.onEvent({ key: PIN, value: ["z"], rev });
    await b.runTimers();
    expect(posts).toBe(0);
    expect(b.get(PIN)).toEqual(["a", "b"]);
    gate.post = "up";
    await c.reopened();
    await b.runTimers();
    expect(await deck.marks(PIN)).toEqual(["a", "b"]);
  });

  it("a deck from before 4.24.2 (no epoch) is read as before", async () => {
    const deck = fakeDeck();
    const b = fakeBrowser({ [PIN]: ["a", "b", "c"] });
    expect(await b.clientOf(deck.fetchFn).start()).toBe(true);
    expect(await deck.marks(PIN)).toEqual(["a", "b", "c"]);
    expect(b.get(PIN)).toEqual(["a", "b", "c"]);
  });
});
