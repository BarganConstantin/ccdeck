// Tabs of a Workspace pane stay connected (warm-tabs.ts, StageShell.tsx).
//
// Before, a pane had ONE stage and its tabs only switched what it showed: every
// switch dropped the socket, reset the terminal and attached again, and the
// reader waited for the screen to come back before typing. Now each tab the
// pane showed lately keeps a stage of its own, hidden and attached (`away`),
// three at most, the one shown least recently let go.
//
// The stages run under fake-react with a fake deck API, connection and
// terminal (use-terminal-session's seam), as reopen-here-focus.test.ts does.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);

import { flush, mount, one, type Drawn } from "./fake-react";
import TerminalStage, { type StageShow, type TerminalStageProps } from "../components/terminal/TerminalStage";
import StageBody, { type StageBodyProps } from "../components/terminal/StageBody";
import { ASSUMED_CELL, stageGeometry } from "../stage-geometry";
import { createWarmRegistry, freshMemory, requestFor, warmKeys, WARM_TABS } from "../warm-tabs";
import { RESIZE_SETTLE_MS, type SessionDeps, type StageTerminal, type StageTerminalEvents } from "../use-terminal-session";
import type { ConnectOptions, TerminalConnection } from "../terminal-protocol";

const geometry = stageGeometry({ appW: 1440, bodyH: 848, cellW: 8, cellH: 18, expanded: false, narrow: false, storedCols: null });
const taller = { ...geometry, rows: geometry.rows - 3 };
const showOf = (id: string): StageShow => ({
  kind: "session",
  session: { ref: { sessionId: id, provider: "claude", cwd: "/w/app" }, name: id, hue: 270, status: { state: "idle", phrase: "idle" } as never },
});
const OPENED = { ok: true, ticket: "t-open", target: { kind: "A", label: "" } };

type Doc = { body: unknown; activeElement: unknown };
const doc = () => (globalThis as unknown as { document: Doc }).document;
afterEach(() => { delete (globalThis as Record<string, unknown>).document; });

/** One tab's stage on a fake deck, counting what the deck would see of it. */
function tab(id: string, over: Partial<TerminalStageProps> = {}) {
  const body = { id: "body" };
  if (!(globalThis as Record<string, unknown>).document) (globalThis as Record<string, unknown>).document = { body, activeElement: body };
  const textarea = { id: `pane-${id}` };
  let events: StageTerminalEvents | null = null;
  const resets = vi.fn();
  const term: StageTerminal & { focus: ReturnType<typeof vi.fn> } = {
    cols: 80, rows: 24,
    write: (_d, done) => { done?.(); },
    reset: resets, resize() {}, setTheme() {}, tmuxVersion() {}, viewAnswers() {},
    focus: vi.fn(() => { doc().activeElement = textarea; events?.onFocusChange(true); }),
    blur: () => { doc().activeElement = body; events?.onFocusChange(false); },
    hasFocus: () => doc().activeElement === textarea,
    applicationCursorKeys: () => false,
    scrollForInput() {}, setFontSize() {}, cell: () => null, dispose() {},
  };
  const conns: ConnectOptions[] = [];
  const open = vi.fn(async () => OPENED);
  const sizes: Array<[number, number]> = [];
  const closed = vi.fn();
  const connection: TerminalConnection = {
    sendInput: () => true, sendSize: (c, r) => { sizes.push([c, r]); return true; }, sendPaste: () => true,
    sendColours: () => true, sendClaim: () => true, sendAck: () => true, close: closed,
  };
  const deps: Partial<SessionDeps> = {
    api: { status: vi.fn(), open, adopt: vi.fn(), launch: vi.fn() } as never,
    connect: o => { conns.push(o); return connection; },
    mount: (_h, _i, ev) => { events = ev; return Promise.resolve(term); },
    now: () => Date.now(),
  };
  const props: TerminalStageProps = {
    show: showOf(id), geometry, cell: ASSUMED_CELL, readToken: () => "", expanded: false, firstRun: false, asksWaiting: false,
    onClose: vi.fn(), onToggleExpand: vi.fn(), onFirstRunDone: vi.fn(), onNewSession: vi.fn(),
    onCols: vi.fn(), onColsReset: vi.fn(), onWantKeys: vi.fn(), takeTypeAhead: () => "", holdsTypeAhead: () => null,
    sessionDeps: deps, ...over,
  };
  const view = mount(TerminalStage, props, {
    commit: tree => {
      const stageBody = one(tree, el => el.type === StageBody) as Drawn | null;
      const host = (stageBody?.props as unknown as StageBodyProps | undefined)?.hostRef;
      if (host && !host.current) host.current = {} as HTMLDivElement;
    },
  });
  const set = (next: Partial<TerminalStageProps>) => view.rerender({ ...props, ...next, ...Object.fromEntries(Object.entries(next)) });
  const live = (i = 0) => conns[i].onReset?.({ cols: 80, rows: 24, seed: new Uint8Array(0) });
  const card = () => (one(view.tree, el => el.type === StageBody)!.props as unknown as StageBodyProps).phase;
  const busy = () => conns[conns.length - 1].onExit?.({ reason: "error", code: "busy", message: "" } as never);
  return { view, props, set, conns, sizes, closed, term, resets, textarea, live, open, card, busy };
}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

describe("switching away from a tab and back", () => {
  it("opens no new socket and does no terminal reset", async () => {
    const a = tab("a");
    await flush();
    a.live();
    const resetsWhenLive = a.resets.mock.calls.length;
    expect(a.conns).toHaveLength(1);

    // b comes on show: a stays mounted, away.
    a.set({ away: true });
    const b = tab("b");
    await flush();
    b.live();
    // ...and a comes back.
    b.set({ away: true });
    a.set({ away: false });
    await flush();

    expect(a.conns, "a keeps the one socket it had").toHaveLength(1);
    expect(a.closed, "and never let it go").not.toHaveBeenCalled();
    expect(a.resets.mock.calls.length, "no reset, no seed drawn again").toBe(resetsWhenLive);
    expect(b.conns).toHaveLength(1);
    expect(b.closed).not.toHaveBeenCalled();
    a.view.unmount(); b.view.unmount();
  });

  it("is what ONE stage could not do: it switched its subject, dropped the socket and attached again", async () => {
    const a = tab("a");
    await flush();
    a.live();
    a.set({ show: showOf("b") });
    await flush();
    a.set({ show: showOf("a") });
    await flush();
    expect(a.conns.length, "the old single stage opened a socket for every switch").toBeGreaterThanOrEqual(3);
    a.view.unmount();
  });
});

describe("a tab that is away", () => {
  it("takes no focus, even for a request, and none while the keys bar is its own", async () => {
    const a = tab("a");
    await flush();
    a.live();
    a.set({ away: true, focusRequest: 7 });
    await flush();
    expect(a.term.focus).not.toHaveBeenCalled();

    // Shown again with a new request, it takes the keys.
    a.set({ away: false, focusRequest: 8 });
    await flush();
    expect(a.term.focus).toHaveBeenCalledTimes(1);
    a.view.unmount();
  });

  it("is not resized while hidden, and is fitted when it is shown again", async () => {
    const a = tab("a");
    await flush();
    a.live();
    await wait(RESIZE_SETTLE_MS + 60);
    a.sizes.length = 0;

    a.set({ away: true });
    a.set({ away: true, geometry: taller });
    await wait(RESIZE_SETTLE_MS + 60);
    expect(a.sizes, "no size sent for a stage nobody sees").toEqual([]);

    a.set({ away: false, geometry: taller });
    await wait(RESIZE_SETTLE_MS + 60);
    expect(a.sizes.at(-1)).toEqual([taller.cols, taller.rows]);
    a.view.unmount();
  });

  it("never sends a zero size, which is what a box that is not drawn measures", async () => {
    const a = tab("a");
    await flush();
    a.live();
    await wait(RESIZE_SETTLE_MS + 60);
    a.sizes.length = 0;

    a.set({ away: true, geometry: { ...geometry, cols: 0, rows: 0 } });
    await wait(RESIZE_SETTLE_MS + 60);
    a.set({ away: false, geometry: { ...geometry, cols: 0, rows: 0 } });
    await wait(RESIZE_SETTLE_MS + 60);
    expect(a.sizes.some(([c, r]) => !(c > 0 && r > 0))).toBe(false);
    a.view.unmount();
  });

  it("is hidden and inert, with no id of the pane's panel to share", async () => {
    const a = tab("a", { away: true });
    await flush();
    const section = one(a.view.tree, el => el.type === "section")!;
    expect(section.props["data-away"]).toBe(true);
    expect(section.props["aria-hidden"]).toBe(true);
    expect(section.props.inert).toBe("");
    expect(section.props.id, "two stages never share the pane's id").toBeUndefined();
    a.view.unmount();
  });
});

describe("the tabs a pane keeps warm", () => {
  /** What a pane mounts as tabs come on show, and what it asks of the deck. */
  function pane() {
    let kept: string[] = [];
    const mounted = new Map<string, ReturnType<typeof tab>>();
    const sockets: Record<string, number> = {};
    return {
      show(key: string, live: string[]) {
        kept = warmKeys(kept, key, live);
        for (const [k, t] of [...mounted]) if (!kept.includes(k)) { t.view.unmount(); sockets[k] = t.conns.length; mounted.delete(k); }
        for (const k of kept) {
          const t = mounted.get(k);
          if (t) t.set({ away: k !== key });
          else mounted.set(k, tab(k, { away: k !== key }));
        }
        return [...kept];
      },
      mounted,
      sockets,
    };
  }

  it("lets go of the least recently shown when a fourth is opened, and attaches it cold when shown again", async () => {
    expect(WARM_TABS).toBe(3);
    const all = ["a", "b", "c", "d"];
    const p = pane();
    p.show("a", ["a"]);
    await flush();
    p.show("b", ["a", "b"]);
    p.show("c", ["a", "b", "c"]);
    await flush();
    // a is shown again: b is now the least recent.
    p.show("a", ["a", "b", "c"]);
    expect([...p.mounted.keys()].sort()).toEqual(["a", "b", "c"]);
    // The fourth: b goes, a and c stay warm.
    p.show("d", all);
    await flush();
    expect([...p.mounted.keys()].sort()).toEqual(["a", "c", "d"]);
    expect(p.mounted.get("a")!.conns, "a stayed attached").toHaveLength(1);
    expect(p.mounted.get("c")!.conns).toHaveLength(1);
    expect(p.sockets.b, "b had its one socket, now closed").toBe(1);

    // b shown again: a new stage, a new socket, as every switch once was.
    p.show("b", all);
    await flush();
    expect(p.mounted.get("b")!.conns, "cold: it attaches afresh").toHaveLength(1);
    expect([...p.mounted.keys()].sort(), "and c, the least recent now, let go").toEqual(["a", "b", "d"]);
    for (const t of p.mounted.values()) t.view.unmount();
  });

  it("keeps the order of recent use, never more than the cap, and drops a closed tab at once", () => {
    let kept: string[] = [];
    for (const k of ["a", "b", "c", "d", "b", "e"]) kept = warmKeys(kept, k, ["a", "b", "c", "d", "e"]);
    expect(kept).toEqual(["e", "b", "d"]);
    expect(warmKeys(kept, "e", ["e", "d"])).toEqual(["e", "d"]);
    expect(warmKeys(kept, "e", ["e", "b", "d"]), "the same inputs, the same answer").toEqual(kept);
  });
});

describe("the request for the keys", () => {
  it("is not answered again by the tab that comes on show later", () => {
    const mem = freshMemory();
    expect(requestFor(mem, "a", 5), "the tab it was made for answers it").toBe(5);
    // The reader switches tabs by the strip: no new request.
    expect(requestFor(mem, "b", 5), "an old request is not the new tab's").toBeNull();
    expect(requestFor(mem, "b", 5)).toBeNull();
    // A press that asks for the keys makes a new one.
    expect(requestFor(mem, "b", 6)).toBe(6);
    // Switching by keys: the tab and the request change together.
    expect(requestFor(mem, "a", 7)).toBe(7);
  });
});

describe("the Workspace's wiring", () => {
  it("draws a stage for each tab the pane keeps warm, away unless it is on show, with one focus request for the one on show", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const src = readFileSync(fileURLToPath(new URL("../components/terminal/StageShell.tsx", import.meta.url)), "utf8");
    expect(src).toContain("warmKeys(warm.current[pane.id]");
    expect(src).toContain("pane.tabs.filter(x => kept.includes(x.key)).map(x => stageOf(pane, x, x.key !== tab.key, request))");
    expect(src).toContain("focusRequest={away ? null : request}");
    expect(src).toContain("key={fill ? at.key : \"board\"}");
  });
});


// ── the deck is full ────────────────────────────────────────────────────────
// 16 sockets for all windows: a stage on show that is refused for room has a
// warm tab let go (here, else in another window) and attaches again, once.

/** Two windows' channels, linked: what one posts, the others hear, a moment later. */
function linkedChannels(n: number) {
  const all: Array<{ listeners: Array<(e: { data: unknown }) => void>; posted: unknown[] }> = [];
  const make = () => {
    const me = { listeners: [] as Array<(e: { data: unknown }) => void>, posted: [] as unknown[] };
    all.push(me);
    return {
      postMessage(data: unknown) { me.posted.push(data); for (const o of all) if (o !== me) queueMicrotask(() => o.listeners.forEach(l => l({ data }))); },
      addEventListener(_t: "message", fn: (e: { data: unknown }) => void) { me.listeners.push(fn); },
    };
  };
  return { chans: Array.from({ length: n }, make), all };
}
const fast = { releaseWaitMs: 15, peerWaitMs: 60 };
let tick = 0;
const clock = () => ++tick;

/** An away stage offered for release; letting it go unmounts it, as the shell does. */
function awayStage(registry: ReturnType<typeof createWarmRegistry>, id: string) {
  const t: ReturnType<typeof tab> = tab(id, {
    away: true,
    warm: { registry, release: () => { released.push(id); t.view.unmount(); } },
  });
  const released: string[] = [];
  return Object.assign(t, { released });
}

describe("a stage on show that the deck has no room for", () => {
  it("lets go of the least recently shown away stage of its own window, and attaches again once", async () => {
    const reg = createWarmRegistry({ ...fast, now: clock, channel: () => null });
    const oldest = awayStage(reg, "a");
    const newer = awayStage(reg, "b");
    const shown = tab("c", { warm: { registry: reg, release: vi.fn() } });
    await flush();
    shown.busy();
    await wait(60);
    expect(oldest.released, "the least recently shown is let go").toEqual(["a"]);
    expect(newer.released).toEqual([]);
    expect(shown.open, "and the shown one asked again, once").toHaveBeenCalledTimes(2);
    expect(shown.conns).toHaveLength(2);
    // Refused again: no second retry, the card says so.
    shown.busy();
    await wait(60);
    expect(shown.open).toHaveBeenCalledTimes(2);
    expect(shown.card()).toMatchObject({ kind: "error" });
    shown.view.unmount(); newer.view.unmount();
  });

  it("lets go of a different stage for each of several refused at once", async () => {
    const reg = createWarmRegistry({ ...fast, now: clock, channel: () => null });
    const a1 = awayStage(reg, "a1");
    const a2 = awayStage(reg, "a2");
    const s1 = tab("s1", { warm: { registry: reg, release: vi.fn() } });
    const s2 = tab("s2", { warm: { registry: reg, release: vi.fn() } });
    await flush();
    s1.busy(); s2.busy();
    await wait(80);
    expect([...a1.released, ...a2.released].sort(), "each freed its own").toEqual(["a1", "a2"]);
    expect(s1.open).toHaveBeenCalledTimes(2);
    expect(s2.open).toHaveBeenCalledTimes(2);
    s1.view.unmount(); s2.view.unmount();
  });

  it("asks the other windows when it has nothing to let go, and attaches once one answers", async () => {
    const { chans } = linkedChannels(2);
    const here = createWarmRegistry({ ...fast, now: clock, channel: () => chans[0] });
    const there = createWarmRegistry({ ...fast, now: clock, channel: () => chans[1] });
    const theirs = awayStage(there, "p");
    const shown = tab("c", { warm: { registry: here, release: vi.fn() } });
    await flush();
    shown.busy();
    await wait(80);
    expect(theirs.released, "the other window let go of its away stage").toEqual(["p"]);
    expect(shown.open).toHaveBeenCalledTimes(2);
    shown.view.unmount();
  });

  it("shows the busy card when nothing could be let go anywhere, after asking once", async () => {
    const { chans, all } = linkedChannels(2);
    const here = createWarmRegistry({ ...fast, now: clock, channel: () => chans[0] });
    createWarmRegistry({ ...fast, now: clock, channel: () => chans[1] }).register({ release() {} })(); // a window with nothing away
    const shown = tab("c", { warm: { registry: here, release: vi.fn() } });
    await flush();
    shown.busy();
    expect(shown.card().kind, "waits while it asks").not.toBe("error");
    await wait(120);
    expect(shown.card()).toMatchObject({ kind: "error" });
    expect((shown.card() as { message: string }).message).toContain("most terminals");
    expect(all[0].posted, "one request, no loop").toHaveLength(1);
    expect(shown.open, "no attach again").toHaveBeenCalledTimes(1);
    shown.view.unmount();
  });

  it("is never what an answer lets go of, and an away stage never asks", async () => {
    const { chans, all } = linkedChannels(2);
    const here = createWarmRegistry({ ...fast, now: clock, channel: () => chans[0] });
    const there = createWarmRegistry({ ...fast, now: clock, channel: () => chans[1] });
    const onShowThere = vi.fn();
    const shownThere = tab("s", { warm: { registry: there, release: onShowThere } });
    const awayHere = awayStage(here, "a");
    await flush();
    // The away stage is refused too: it asks nobody.
    awayHere.busy();
    await wait(80);
    expect(all[0].posted).toEqual([]);
    expect(all[1].posted).toEqual([]);
    // A request from this window finds only a stage on show over there: no answer, no release.
    const asker = tab("c", { warm: { registry: createWarmRegistry({ ...fast, now: clock, channel: () => chans[0] }), release: vi.fn() } });
    await flush();
    asker.busy();
    await wait(120);
    expect(onShowThere, "a stage on show is not let go").not.toHaveBeenCalled();
    expect(all[1].posted, "and nothing was answered").toEqual([]);
    shownThere.view.unmount(); asker.view.unmount(); awayHere.view.unmount();
  });
});
