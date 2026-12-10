// The page's mirror of the deck's list marks (list-marks-sync.ts), driven with a
// fake deck that merges the way list-marks.mjs does (the real store).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createListMarksSync, changesBetween, entriesOf, type ListMarkKey } from "../list-marks-sync";
// @ts-expect-error — plain .mjs module, no types
const marksStore = await import("../../server/list-marks.mjs");

const PIN: ListMarkKey = "agent-dag.listPinned";
const HIDE: ListMarkKey = "agent-dag.listHidden";
const SEEN: ListMarkKey = "agent-dag.sessionsSeen";

/** A deck: the real merge rules over an in-memory file, answering the route. */
function fakeDeck() {
  let rev = 0;
  let entries: Record<string, Record<string, any>> = Object.fromEntries(marksStore.LIST_MARK_KEYS.map((k: string) => [k, {}]));
  let clock = 1_000_000;
  const posts: any[] = [];
  const events: any[] = [];
  const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init) {
      const marks = Object.fromEntries(marksStore.LIST_MARK_KEYS.map((k: string) => [k, marksStore.materialize(k, entries[k])]));
      return { ok: true, status: 200, json: async () => ({ ok: true, rev, marks }) };
    }
    const body = JSON.parse(String(init.body));
    posts.push(body);
    const applied = marksStore.applyChanges(entries[body.key], body.changes, ++clock);
    if (applied.changed) { entries = { ...entries, [body.key]: applied.entries }; rev++; }
    const value = marksStore.materialize(body.key, entries[body.key]);
    if (applied.changed) events.push({ key: body.key, value, rev });
    return { ok: true, status: 200, json: async () => ({ ok: true, rev, value }) };
  }) as unknown as typeof fetch;
  return { fetchFn, posts, events, get rev() { return rev; } };
}

function fakeBrowser(initial: Record<string, unknown> = {}) {
  const data = new Map<string, string>(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  const timers: Array<() => void> = [];
  const get = (k: string) => (data.has(k) ? JSON.parse(data.get(k)!) : null);
  const clientOf = (fetchFn: typeof fetch) => createListMarksSync({
    fetch: fetchFn, store: () => store,
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout: () => {},
  });
  /** The page writes a key, as a writer in list-pinned.ts does. */
  const write = (k: string, v: unknown) => { data.set(k, JSON.stringify(v)); };
  const runTimers = async () => { while (timers.length) timers.shift()!(); await new Promise(r => setTimeout(r, 0)); };
  return { store, get, clientOf, write, runTimers };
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
