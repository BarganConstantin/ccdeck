// The stage's terminal holds a WebGL renderer only while it can be seen. A
// kept terminal that is switched away from, or under Chat, lets go of its GPU
// context; shown again it takes one and redraws every row at once, so the
// first frame back is whole. A hidden page is a pause, not a goodbye: the
// shown terminals keep theirs for GL_KEEP_AWAY_MS, and only a longer absence
// lets it go. Driven through the real mountXterm with xterm and its WebGL
// addon faked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GL_KEEP_AWAY_MS } from "../use-terminal-session";

const world = vi.hoisted(() => ({
  terms: [] as Array<{ refreshed: Array<[number, number]>; loaded: unknown[]; rows: number; options: Record<string, unknown> }>,
  gls: [] as Array<{ disposed: boolean; lose: () => void }>,
  failGl: false,
}));

vi.mock("@xterm/xterm", () => {
  class Terminal {
    rows: number; cols: number; options: Record<string, unknown>;
    refreshed: Array<[number, number]> = []; loaded: unknown[] = [];
    element = null; textarea = undefined;
    modes = { mouseTrackingMode: "none", applicationCursorKeysMode: false };
    buffer = { active: { type: "normal", viewportY: 0, baseY: 0, getLine: () => undefined } };
    parser = { registerCsiHandler: () => ({ dispose() {} }), registerOscHandler: () => ({ dispose() {} }), registerDcsHandler: () => ({ dispose() {} }) };
    constructor(o: Record<string, unknown>) { this.options = o; this.rows = o.rows as number; this.cols = o.cols as number; world.terms.push(this); }
    loadAddon(a: unknown) { this.loaded.push(a); }
    attachCustomWheelEventHandler() {}
    attachCustomKeyEventHandler() {}
    open() {}
    onData() { return { dispose() {} }; }
    onBinary() { return { dispose() {} }; }
    onRender() { return { dispose() {} }; }
    onScroll() { return { dispose() {} }; }
    refresh(a: number, b: number) { this.refreshed.push([a, b]); }
    dispose() {}
  }
  return { Terminal };
});
vi.mock("@xterm/addon-unicode-graphemes", () => ({ UnicodeGraphemesAddon: class {} }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("../xterm-sheet", () => ({}));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    disposed = false; handlers: Array<() => void> = [];
    constructor() {
      if (world.failGl) throw new Error("no webgl2");
      const me = this;
      world.gls.push({ get disposed() { return me.disposed; }, lose: () => me.handlers.forEach(h => h()) });
    }
    onContextLoss(h: () => void) { this.handlers.push(h); }
    dispose() { this.disposed = true; }
  },
}));

const host = () => ({ addEventListener() {}, removeEventListener() {} }) as unknown as HTMLElement;
const events = new Proxy({}, { get: () => () => {} }) as never;
const init = { cols: 80, rows: 24, theme: {}, fontFamily: "monospace" };
const flush = () => new Promise<void>(r => setTimeout(r, 0));

beforeEach(() => { world.terms.length = 0; world.gls.length = 0; world.failGl = false; });

async function open() {
  const { mountXterm } = await import("../use-terminal-session");
  const t = await mountXterm(host(), init, events);
  return { t, term: world.terms[world.terms.length - 1] };
}

describe("a terminal's WebGL renderer follows whether it can be seen", () => {
  it("loads one on a shown terminal and keeps xterm's scrollback at 3,000 lines", async () => {
    const { term } = await open();
    expect(world.gls).toHaveLength(1);
    expect(term.options.scrollback).toBe(3_000);
  });

  it("lets it go when hidden and takes one again, redrawing every row, when shown", async () => {
    const { t, term } = await open();
    term.refreshed.length = 0;
    t.setVisible!(false);
    expect(world.gls[0].disposed).toBe(true);
    expect(term.refreshed, "the DOM renderer draws the rows the GL one held").toEqual([[0, 23]]);
    term.refreshed.length = 0;
    t.setVisible!(true);
    // The addon comes back through a dynamic import, which can take more than
    // one turn of the event loop on a loaded machine: wait for it, so a late
    // one cannot land in the next test.
    await vi.waitFor(() => expect(world.gls, "a second context, made on return").toHaveLength(2));
    expect(world.gls[1].disposed).toBe(false);
    expect(term.refreshed, "a full redraw after the load: no blank frame").toEqual([[0, 23]]);
  });

  it("does nothing for a repeat of the state it is in, and makes no context while hidden", async () => {
    const { t } = await open();
    t.setVisible!(true);
    await flush();
    expect(world.gls).toHaveLength(1);
    t.setVisible!(false);
    t.setVisible!(false);
    await flush();
    expect(world.gls).toHaveLength(1);
    expect(world.gls[0].disposed).toBe(true);
  });

  it("keeps the DOM renderer as the fallback: no WebGL2, or a context that was lost, is not tried again", async () => {
    world.failGl = true;
    const a = await open();
    a.t.setVisible!(false);
    a.t.setVisible!(true);
    await flush();
    expect(world.gls, "the constructor threw; nothing was loaded").toHaveLength(0);
    world.failGl = false;
    a.t.setVisible!(false);
    a.t.setVisible!(true);
    await flush();
    expect(world.gls).toHaveLength(0);

    const b = await open();
    expect(world.gls).toHaveLength(1);
    world.gls[0].lose();
    expect(world.gls[0].disposed).toBe(true);
    b.t.setVisible!(false);
    b.t.setVisible!(true);
    await flush();
    expect(world.gls, "a lost context stays lost").toHaveLength(1);
  });

  it("makes none for a terminal disposed before the addon arrived", async () => {
    const { t } = await open();
    t.setVisible!(false);
    t.dispose();
    t.setVisible!(true);
    await flush();
    expect(world.gls).toHaveLength(1);
  });
});

describe("a hidden page keeps the renderer a while", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("a short absence keeps the context: nothing is built or redrawn on return", async () => {
    const { t, term } = await open();
    term.refreshed.length = 0;
    vi.useFakeTimers();
    t.setAway!(true);
    vi.advanceTimersByTime(GL_KEEP_AWAY_MS - 1);
    expect(world.gls[0].disposed, "kept for the whole grace").toBe(false);
    t.setAway!(false);
    vi.advanceTimersByTime(GL_KEEP_AWAY_MS);
    vi.useRealTimers();
    await flush();
    expect(world.gls, "no second context").toHaveLength(1);
    expect(world.gls[0].disposed).toBe(false);
    expect(term.refreshed, "and no redraw: the frame on screen is still whole").toEqual([]);
  });

  it("a long absence lets it go, and the return takes one again", async () => {
    const { t, term } = await open();
    term.refreshed.length = 0;
    vi.useFakeTimers();
    t.setAway!(true);
    vi.advanceTimersByTime(GL_KEEP_AWAY_MS);
    expect(world.gls[0].disposed).toBe(true);
    expect(term.refreshed, "the DOM renderer draws the rows the GL one held").toEqual([[0, 23]]);
    vi.useRealTimers();
    await flush();
    expect(world.gls, "none is made while the page is still hidden").toHaveLength(1);
    t.setAway!(false);
    await vi.waitFor(() => expect(world.gls).toHaveLength(2));
    expect(world.gls[1].disposed).toBe(false);
  });

  it("a terminal out of sight takes none on return, and one shown while the page is hidden waits for the page", async () => {
    const { t } = await open();
    t.setVisible!(false);
    t.setAway!(true);
    t.setAway!(false);
    await flush();
    expect(world.gls, "still out of sight").toHaveLength(1);
    t.setAway!(true);
    t.setVisible!(true);
    await flush();
    expect(world.gls, "the page is hidden").toHaveLength(1);
    t.setAway!(false);
    await vi.waitFor(() => expect(world.gls).toHaveLength(2));
  });

  it("a terminal disposed while away leaves no timer behind", async () => {
    const { t } = await open();
    vi.useFakeTimers();
    t.setAway!(true);
    t.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
