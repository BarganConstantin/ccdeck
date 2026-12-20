// An integration panel (Jira, GitHub, GitLab) in a window of its own, for a
// second monitor: which page is a panel window, what the windows say, which
// panels the main window counts as out, how one moves out and comes back,
// what the header's drag carries, and the desktop app's half of the windows.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  MAIN_TAB_KEY, isDetachedWindow, mainTab, panelKindOf, panelOpener, panelUrl, panelWindowId, panelWindowKind, parsePanelKind, parsePanelTab, parseWindowId,
  resetMainTabForTests, samePair, setPanelKindForTests, setWindowIdForTests, windowId, windowTab,
} from "../window-role";
import { RELOAD_GRACE_MS, joinWindows, parseMessage, type Say, type WindowChannelLike, type WindowMessage } from "../window-channel";
import { INTEGRATIONS } from "../integrations/registry";
import {
  PANEL_DRAG, PANEL_PLACES_KEY, PANEL_WINDOW_SIZE, beginPanelDrag, kindsOut, mainAnswers, panelDropPlace, parsePanelAsk, parsePanelPlaces, popupFeatures,
  rememberPlace, rememberedPlace, startsPanelDrag, type PanelAsk,
} from "../panel-windows";
import { createPanelWindows, type PanelWindowsIo } from "../use-panel-windows";
import { isOurDrag, MOVE_DRAG } from "../split-drag";
import type { CcdeckWindows } from "../desktop-windows";
import {
  DETACHED_CAP, PANEL_CAP, PANEL_KINDS, canOpen, isDetachedId, isPanelId, isWindowId, keepPanelPlace, placePanel, readDetached, readPanelPlaces, windowUrl,
} from "../../../desktop/detached-windows.mjs";

const src = (name: string) => readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), "utf8");
const desktopSrc = (name: string) => readFileSync(fileURLToPath(new URL(`../../../desktop/${name}`, import.meta.url)), "utf8");
const LANGS = ["en", "de", "es", "fr", "ja", "ko", "pt-BR", "ro", "zh-CN", "zh-TW"];

afterEach(() => { setWindowIdForTests(null); setPanelKindForTests(null); resetMainTabForTests(); vi.unstubAllGlobals(); });

/** This main tab's token in the bookkeeping below, and another tab's. */
const TAB = "tabaaaa01";
const OTHER_TAB = "tabbbbb02";

describe("which page is a panel's window", () => {
  it("reads the kind from the hash, alone or among other parts, and nothing else", () => {
    expect(parsePanelKind("#panel=jira")).toBe("jira");
    expect(parsePanelKind("#x=1&panel=github")).toBe("github");
    expect(parsePanelKind("")).toBeNull();
    expect(parsePanelKind("#panel=")).toBeNull();
    expect(parsePanelKind("#panel=j")).toBeNull();
    expect(parsePanelKind("#panel=Jira")).toBeNull();
    expect(parsePanelKind("#panel=../x")).toBeNull();
    expect(parsePanelKind("#panel=abcdefghijklmnopq")).toBeNull();
    // A detached terminal window is that window, whatever else its hash says.
    expect(parsePanelKind("#window=w-abc123&panel=jira")).toBeNull();
    expect(parseWindowId("#panel=jira")).toBeNull();
  });

  it("names its window p-<kind> and opens at /#panel=<kind>", () => {
    expect(panelWindowId("gitlab")).toBe("p-gitlab");
    expect(panelKindOf("p-gitlab")).toBe("gitlab");
    expect(panelKindOf("w-abc123")).toBeNull();
    expect(panelKindOf("main")).toBeNull();
    expect(panelKindOf("p-")).toBeNull();
    expect(panelKindOf(undefined)).toBeNull();
    expect(panelUrl("jira", "http://127.0.0.1:4317")).toBe("http://127.0.0.1:4317/#panel=jira");
  });

  it("is not a detached window, and speaks on the channel as p-<kind>", () => {
    expect(panelWindowKind()).toBeNull();
    expect(windowId()).toBe("main");
    setPanelKindForTests("jira");
    expect(panelWindowKind()).toBe("jira");
    expect(isDetachedWindow()).toBe(false);
    expect(windowId()).toBe("p-jira");
    // A detached window's role wins over a panel's.
    setWindowIdForTests("w-abc123");
    expect(panelWindowKind()).toBeNull();
    expect(windowId()).toBe("w-abc123");
  });

  it("draws the panel alone, never the deck", () => {
    const main = src("main.tsx");
    expect(main).toContain("const panel = panelWindowKind();");
    expect(main).toContain("root.render(panel ? <PanelWindow kind={panel} /> : <App />);");
    const page = src("components/PanelWindow.tsx");
    expect(page).not.toMatch(/from "\.\.\/App"/);
    expect(page).toContain('import("./IntegrationModal").then(m => ({ default: m.IntegrationWindow }))');
  });
});

describe("what a panel window and the main window say", () => {
  const task = { connectionId: "c1", key: "ABC-1", summary: "Fix it", url: "https://jira.example.com/browse/ABC-1", type: "Bug", status: "To Do" };

  it("reads host, where a main window that is gone can start nothing", () => {
    expect(parseMessage({ v: 1, from: "main", kind: "host", here: true, canStart: true })).toEqual({ v: 1, from: "main", kind: "host", here: true, canStart: true });
    expect(parseMessage({ v: 1, from: "main", kind: "host", here: false, canStart: true })).toMatchObject({ here: false, canStart: false });
    expect(parseMessage({ v: 1, from: "main", kind: "host", canStart: true })).toBeNull();
    expect(parseMessage({ v: 1, from: "main", kind: "host", here: "yes", canStart: true })).toBeNull();
  });

  it("reads an ask only with every field it needs, of the right kind and size", () => {
    expect(parseMessage({ v: 1, from: "p-jira", kind: "ask", to: "main", ask: { do: "start", task } }))
      .toEqual({ v: 1, from: "p-jira", kind: "ask", to: "main", ask: { do: "start", task } });
    expect(parseMessage({ v: 1, from: "p-jira", kind: "ask", ask: { do: "start", task } })).toBeNull();
    expect(parsePanelAsk({ do: "reconnect", connectionId: "c1" })).toEqual({ do: "reconnect", connectionId: "c1" });
    expect(parsePanelAsk({ do: "reconnect", connectionId: "" })).toBeNull();
    expect(parsePanelAsk({ do: "start", task: { ...task, url: undefined } })).toBeNull();
    expect(parsePanelAsk({ do: "start", task: { ...task, key: "K".repeat(201) } })).toBeNull();
    expect(parsePanelAsk({ do: "start", task: { ...task, status: 7 } })).toBeNull();
    expect(parsePanelAsk({ do: "start", task: { ...task, token: "secret" } })).toEqual({ do: "start", task });
    expect(parsePanelAsk({ do: "start", task: { connectionId: "c1", key: "A-1", summary: "", url: "u" } }))
      .toEqual({ do: "start", task: { connectionId: "c1", key: "A-1", summary: "", url: "u" } });
    expect(parsePanelAsk({ do: "write", task })).toBeNull();
    expect(parsePanelAsk(null)).toBeNull();
  });

  it("keeps an ask until a main window can do it", () => {
    const start: PanelAsk = { do: "start", task };
    const reconnect: PanelAsk = { do: "reconnect", connectionId: "c1" };
    expect(mainAnswers({ here: false, canStart: false }, reconnect)).toBe(false);
    expect(mainAnswers({ here: true, canStart: false }, reconnect)).toBe(true);
    expect(mainAnswers({ here: true, canStart: false }, start)).toBe(false);
    expect(mainAnswers({ here: true, canStart: true }, start)).toBe(true);
  });
});

// ── the main window's bookkeeping ────────────────────────────────────────────

interface Fake {
  io: PanelWindowsIo;
  posted: Say[];
  opened: Array<{ url: string; name: string; features: string }>;
  popups: Array<{ closed: boolean; focus(): void }>;
  kept: string[];
  forgotten: string[];
  raised: string[];
  selfRaised: number;
  timers: Array<{ fn: () => void; ms: number }>;
  clock: { now: number };
}

function fakeIo({ desktop = null, blocked = false, remembered = null }: { desktop?: CcdeckWindows | null; blocked?: boolean; remembered?: { x: number; y: number; width: number; height: number } | null } = {}): Fake {
  const f: Fake = {
    posted: [], opened: [], popups: [], kept: [], forgotten: [], raised: [], selfRaised: 0, timers: [], clock: { now: 1000 },
    io: null as unknown as PanelWindowsIo,
  };
  f.io = {
    post: say => { f.posted.push(say); },
    desktop: () => desktop,
    popup: (url, name, features) => {
      f.opened.push({ url, name, features });
      if (blocked) return null;
      const win = { closed: false, focus() {} };
      f.popups.push(win);
      return win;
    },
    remembered: () => remembered,
    screen: () => ({ screenX: 100, screenY: 50 }),
    keep: id => { f.kept.push(id); },
    forget: id => { f.forgotten.push(id); },
    raise: id => { f.raised.push(id); },
    raiseSelf: () => { f.selfRaised++; },
    later: (fn, ms) => { f.timers.push({ fn, ms }); },
    now: () => f.clock.now,
    tab: () => TAB,
  };
  return f;
}

function events() {
  const log = { changed: [] as string[][], here: [] as string[], asks: [] as PanelAsk[], notes: [] as string[] };
  return {
    log,
    events: {
      changed: (out: ReadonlySet<string>) => { log.changed.push([...out].sort()); },
      openHere: (kind: string) => { log.here.push(kind); },
      ask: (ask: PanelAsk) => { log.asks.push(ask); },
      note: (text: string) => { log.notes.push(text); },
    },
  };
}

/** A message from window `from`, with this tab's token unless told otherwise. */
const msg = (from: string, m: Say, tab: string | null = TAB): WindowMessage => ({ v: 1, from, ...(tab ? { tab } : {}), ...m }) as WindowMessage;
const fakeDesktop = (answers: { open?: boolean; focus?: boolean } = {}) => {
  const calls: unknown[][] = [];
  const desktop: CcdeckWindows = {
    open: (...args) => { calls.push(["open", ...args]); return Promise.resolve(answers.open ?? true); },
    focus: id => { calls.push(["focus", id]); return Promise.resolve(answers.focus ?? true); },
    list: () => Promise.resolve([]),
    close: () => Promise.resolve(),
    onClosed: () => () => {},
  };
  return { desktop, calls };
};
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe("moving a panel out", () => {
  it("in a browser, opens /#panel=<kind> as a pop-up named for it, beside the deck at the default size", () => {
    const f = fakeIo();
    const e = events();
    const core = createPanelWindows(f.io, e.events);
    core.moveOut("jira");
    expect(f.opened).toEqual([{ url: `/#panel=jira&tab=${TAB}`, name: "p-jira", features: `popup,width=${PANEL_WINDOW_SIZE.width},height=${PANEL_WINDOW_SIZE.height},left=160,top=110` }]);
    expect(f.kept).toEqual(["p-jira"]);
    expect(core.isOut("jira")).toBe(true);
    expect(e.log.changed).toEqual([["jira"]]);
  });

  it("in a browser, opens where it was last time, or where the header was let go", () => {
    const f = fakeIo({ remembered: { x: 2000, y: 40, width: 900, height: 700 } });
    const core = createPanelWindows(f.io, events().events);
    core.moveOut("github");
    expect(f.opened[0]!.features).toBe("popup,width=900,height=700,left=2000,top=40");
    core.moveOut("gitlab", { at: { x: 3000, y: 10 } });
    expect(f.opened[1]!.features).toBe("popup,width=900,height=700,left=3000,top=10");
  });

  it("says why when the browser blocks the pop-up, and moves nothing", () => {
    const f = fakeIo({ blocked: true });
    const e = events();
    const core = createPanelWindows(f.io, e.events);
    core.moveOut("jira");
    expect(core.isOut("jira")).toBe(false);
    expect(e.log.notes).toHaveLength(1);
    expect(e.log.notes[0]).toMatch(/pop-ups/);
  });

  it("in the desktop app, asks for window p-<kind> and counts it out once the app has opened it", async () => {
    const { desktop, calls } = fakeDesktop();
    const f = fakeIo({ desktop });
    const e = events();
    const core = createPanelWindows(f.io, e.events);
    core.moveOut("jira", { at: { x: 2100, y: 300 } });
    expect(calls).toEqual([["open", "p-jira", { x: 2100, y: 300 }, PANEL_WINDOW_SIZE]]);
    expect(core.isOut("jira")).toBe(false);
    await flush();
    expect(core.isOut("jira")).toBe(true);
    expect(f.opened).toEqual([]);
  });

  it("in the desktop app, says the window could not open when the app refuses", async () => {
    const { desktop } = fakeDesktop({ open: false });
    const f = fakeIo({ desktop });
    const e = events();
    const core = createPanelWindows(f.io, e.events);
    core.moveOut("jira");
    await flush();
    expect(core.isOut("jira")).toBe(false);
    expect(e.log.notes).toEqual(["The new window could not open."]);
  });
});

describe("who is out, as the main window hears it", () => {
  it("counts the panel windows a census finds, never a terminal window or the main one", () => {
    const core = createPanelWindows(fakeIo().io, events().events);
    core.census(["w-abc123", "main", "p-jira", "p-github", "p-"]);
    expect([...core.out()].sort()).toEqual(["github", "jira"]);
    expect([...kindsOut(["p-gitlab", "w-zzzzzz"], panelKindOf)]).toEqual(["gitlab"]);
  });

  it("counts a panel window that says hello, and tells it whether a session can start here", () => {
    const f = fakeIo();
    const core = createPanelWindows(f.io, events().events);
    core.host(true);
    core.hear(msg("p-gitlab", { kind: "hello" }));
    expect(core.isOut("gitlab")).toBe(true);
    expect(f.posted).toEqual([{ kind: "host", here: true, canStart: true }, { kind: "host", here: true, canStart: true }]);
    core.bye();
    expect(f.posted.at(-1)).toEqual({ kind: "host", here: false, canStart: false });
  });

  it("ignores what a terminal window or the main window says", () => {
    const e = events();
    const core = createPanelWindows(fakeIo().io, e.events);
    core.hear(msg("w-abc123", { kind: "hello" }));
    core.hear(msg("w-abc123", { kind: "leaving", intent: "back" }));
    core.hear(msg("main", { kind: "ask", to: "main", ask: { do: "reconnect", connectionId: "c1" } }));
    expect(core.out().size).toBe(0);
    expect(e.log.here).toEqual([]);
    expect(e.log.asks).toEqual([]);
  });
});

describe("coming back", () => {
  it("with Back to ccdeck, the panel opens here and this window comes forward", () => {
    const f = fakeIo();
    const e = events();
    const core = createPanelWindows(f.io, e.events);
    core.census(["p-jira"]);
    core.hear(msg("p-jira", { kind: "leaving", intent: "back" }));
    expect(core.isOut("jira")).toBe(false);
    expect(e.log.here).toEqual(["jira"]);
    expect(f.selfRaised).toBe(1);
    expect(f.forgotten).toEqual(["p-jira"]);
  });

  it("closed, the panel is given back quietly: its door opens the modal again", () => {
    const e = events();
    const core = createPanelWindows(fakeIo().io, e.events);
    core.census(["p-jira"]);
    core.hear(msg("p-jira", { kind: "leaving", intent: "close" }));
    expect(core.isOut("jira")).toBe(false);
    expect(e.log.here).toEqual([]);
  });

  it("an unload is a reload until the grace passes with no hello", () => {
    const f = fakeIo();
    const core = createPanelWindows(f.io, events().events);
    core.census(["p-jira", "p-github"]);
    core.hear(msg("p-jira", { kind: "leaving", intent: "unload" }));
    core.hear(msg("p-github", { kind: "leaving", intent: "unload" }));
    expect(f.timers.map(x => x.ms)).toEqual([RELOAD_GRACE_MS, RELOAD_GRACE_MS]);
    // Jira reloads and says hello again; GitHub's window was closed.
    f.clock.now += 500;
    core.hear(msg("p-jira", { kind: "hello" }));
    for (const timer of f.timers) timer.fn();
    expect(core.isOut("jira")).toBe(true);
    expect(core.isOut("github")).toBe(false);
  });

  it("a panel moved out again before the grace passes is never dropped by the old window's unload", () => {
    const f = fakeIo();
    const e = events();
    const core = createPanelWindows(f.io, e.events);
    core.moveOut("jira");
    core.hear(msg("p-jira", { kind: "hello" }));
    // Back, and the closing window's own unload right after it.
    core.hear(msg("p-jira", { kind: "leaving", intent: "back" }));
    f.clock.now += 10;
    core.hear(msg("p-jira", { kind: "leaving", intent: "unload" }));
    // Opened again at once; its hello is slower than the grace.
    core.moveOut("jira");
    for (const timer of f.timers) timer.fn();
    expect(core.isOut("jira")).toBe(true);
  });

  it("the app's own close note does the same, for panel windows only", () => {
    const e = events();
    const core = createPanelWindows(fakeIo().io, e.events);
    core.census(["p-jira", "p-gitlab"]);
    core.closed("p-jira", "back");
    core.closed("p-gitlab", "close");
    core.closed("w-abc123", "back");
    expect(core.out().size).toBe(0);
    expect(e.log.here).toEqual(["jira"]);
  });
});

describe("one main tab each, in a browser", () => {
  it("names the opener's tab in the pop-up's address, read once like the kind", () => {
    expect(panelUrl("jira", "http://127.0.0.1:4317", "tabaaaa01")).toBe("http://127.0.0.1:4317/#panel=jira&tab=tabaaaa01");
    expect(parsePanelTab("#panel=jira&tab=tabaaaa01")).toBe("tabaaaa01");
    expect(parsePanelTab("#panel=jira")).toBeNull();
    expect(parsePanelTab("#panel=jira&tab=short")).toBeNull();
    expect(parsePanelTab("#panel=jira&tab=BAD-TOKEN1")).toBeNull();
    expect(parsePanelTab("#tab=tabaaaa01")).toBeNull();
    expect(parsePanelTab("#window=w-abc123&panel=jira&tab=tabaaaa01")).toBeNull();
    expect(parsePanelKind("#panel=jira&tab=tabaaaa01")).toBe("jira");
    setPanelKindForTests("jira", "tabaaaa01");
    expect(panelOpener()).toBe("tabaaaa01");
    expect(windowTab()).toBe("tabaaaa01");
    setWindowIdForTests("w-abc123");
    expect(panelOpener()).toBeNull();
    expect(windowTab()).toBeNull();
  });

  it("gives a main tab one token for its life, kept over a reload", () => {
    const store = new Map<string, string>();
    const session = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    const token = mainTab(session, () => 0.5);
    expect(token).toMatch(/^[a-z0-9]{10}$/);
    expect(store.get(MAIN_TAB_KEY)).toBe(token);
    expect(mainTab(session, () => 0.1)).toBe(token);
    // A reload: the page forgets, the tab's store does not.
    resetMainTabForTests();
    expect(mainTab(session, () => 0.1)).toBe(token);
    // A blocked store: a token for this page's life.
    resetMainTabForTests();
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(mainTab(blocked, () => 0)).toBe("aaaaaaaaaa");
  });

  it("pairs a panel window with the tab of its token; the desktop app's panel windows, which carry none, with its one main window", () => {
    expect(samePair("tabaaaa01", "tabaaaa01", false)).toBe(true);
    expect(samePair("tabaaaa01", "tabbbbb02", false)).toBe(false);
    expect(samePair("tabaaaa01", undefined, false)).toBe(false);
    expect(samePair(null, "tabaaaa01", false)).toBe(false);
    expect(samePair(null, "tabaaaa01", true)).toBe(true);
  });

  it("carries every page's token on the channel, and drops one that is not a token", () => {
    expect(parseMessage({ v: 1, from: "p-jira", tab: "tabaaaa01", kind: "hello" })).toEqual({ v: 1, from: "p-jira", tab: "tabaaaa01", kind: "hello" });
    expect(parseMessage({ v: 1, from: "p-jira", tab: "<script>", kind: "hello" })).toEqual({ v: 1, from: "p-jira", kind: "hello" });
    const members = new Set<{ listeners: Set<(e: { data: unknown }) => void> }>();
    const channel = (): WindowChannelLike => {
      const self = { listeners: new Set<(e: { data: unknown }) => void>() };
      members.add(self);
      return {
        postMessage: data => { for (const m of members) if (m !== self) for (const l of m.listeners) l({ data }); },
        addEventListener: (_, fn) => { self.listeners.add(fn); },
        removeEventListener: (_, fn) => { self.listeners.delete(fn); },
      };
    };
    const ours = joinWindows(channel(), "main", TAB);
    joinWindows(channel(), "p-jira", TAB);
    joinWindows(channel(), "p-github", OTHER_TAB);
    joinWindows(channel(), "w-aaaaaa");
    const heard: WindowMessage[] = [];
    const listener = joinWindows(channel(), "p-gitlab", TAB);
    listener.on(m => heard.push(m));
    ours.post({ kind: "host", here: true, canStart: true });
    expect(heard).toEqual([{ v: 1, from: "main", tab: TAB, kind: "host", here: true, canStart: true }]);
    const core = createPanelWindows(fakeIo().io, events().events);
    return ours.census(600, fn => { fn(); }, core.owns).then(ids => {
      // Another tab's panel window is not counted; a terminal window is no panel.
      expect(ids.sort()).toEqual(["p-gitlab", "p-jira", "w-aaaaaa"]);
    });
  });

  it("hears only its own panel windows: another tab's hello, ask and Back are not for it", () => {
    const f = fakeIo();
    const e = events();
    const core = createPanelWindows(f.io, e.events);
    const ask: PanelAsk = { do: "start", task: { connectionId: "c1", key: "ABC-1", summary: "s", url: "u" } };
    core.hear(msg("p-jira", { kind: "hello" }, OTHER_TAB));
    core.hear(msg("p-jira", { kind: "ask", to: "main", ask }, OTHER_TAB));
    // A pop-up nobody opened (an address typed by hand) carries no token.
    core.hear(msg("p-github", { kind: "hello" }, null));
    core.hear(msg("p-github", { kind: "ask", to: "main", ask }, null));
    expect(core.out().size).toBe(0);
    expect(e.log.asks).toEqual([]);
    core.hear(msg("p-jira", { kind: "hello" }));
    core.hear(msg("p-jira", { kind: "leaving", intent: "back" }, OTHER_TAB));
    expect(core.isOut("jira")).toBe(true);
    expect(e.log.here).toEqual([]);
    core.hear(msg("p-jira", { kind: "ask", to: "main", ask }));
    expect(e.log.asks).toEqual([ask]);
    expect(core.owns({ from: "p-jira", tab: OTHER_TAB })).toBe(false);
    expect(core.owns({ from: "w-aaaaaa" })).toBe(true);
  });

  it("in the desktop app, hears its panel windows, which carry no token", () => {
    const { desktop } = fakeDesktop();
    const e = events();
    const core = createPanelWindows(fakeIo({ desktop }).io, e.events);
    core.hear(msg("p-jira", { kind: "hello" }, null));
    expect(core.isOut("jira")).toBe(true);
  });

  it("is what both sides check: the census at load, and the panel window's host and focus", () => {
    expect(src("use-panel-windows.ts")).toContain("void bus.census(undefined, undefined, core.owns).then(ids => { if (live) core.census(ids); });");
    const panel = src("use-panel-window.ts");
    expect(panel).toMatch(/bus\.on\(m => \{\s*if \(!samePair\(panelOpener\(\), m\.tab, desktopWindows\(\) !== null\)\) return;/);
    expect(src("window-channel.ts")).toContain("joinWindows(channel, windowId(), windowTab())");
  });
});

describe("a door pressed while its panel is out", () => {
  it("brings the panel's window forward in the app, and opens the modal when the window is gone", async () => {
    const live = fakeDesktop({ focus: true });
    const e1 = events();
    const core1 = createPanelWindows(fakeIo({ desktop: live.desktop }).io, e1.events);
    core1.census(["p-jira"]);
    core1.focus("jira");
    await flush();
    expect(live.calls).toEqual([["focus", "p-jira"]]);
    expect(core1.isOut("jira")).toBe(true);
    expect(e1.log.here).toEqual([]);

    const gone = fakeDesktop({ focus: false });
    const e2 = events();
    const core2 = createPanelWindows(fakeIo({ desktop: gone.desktop }).io, e2.events);
    core2.census(["p-jira"]);
    core2.focus("jira");
    await flush();
    expect(core2.isOut("jira")).toBe(false);
    expect(e2.log.here).toEqual(["jira"]);
  });

  it("in a browser, raises it by its handle or the channel", () => {
    const f = fakeIo();
    const core = createPanelWindows(f.io, events().events);
    core.focus("github");
    expect(f.raised).toEqual(["p-github"]);
  });

  it("in a browser, opens the modal when the pop-up it opened has closed unheard", () => {
    const f = fakeIo();
    const e = events();
    const core = createPanelWindows(f.io, e.events);
    core.moveOut("jira");
    core.focus("jira");
    expect(f.raised).toEqual(["p-jira"]);
    expect(e.log.here).toEqual([]);
    // Killed or crashed: no leaving was heard, but the handle knows.
    f.popups[0]!.closed = true;
    core.focus("jira");
    expect(f.raised).toEqual(["p-jira"]);
    expect(core.isOut("jira")).toBe(false);
    expect(e.log.here).toEqual(["jira"]);
    expect(f.forgotten).toEqual(["p-jira"]);
  });
});

describe("what a panel window asks", () => {
  it("is done by the main window, which comes forward; an ask for another window is not", () => {
    const f = fakeIo();
    const e = events();
    const core = createPanelWindows(f.io, e.events);
    const ask: PanelAsk = { do: "start", task: { connectionId: "c1", key: "ABC-1", summary: "s", url: "u" } };
    core.hear(msg("p-jira", { kind: "ask", to: "main", ask }));
    core.hear(msg("p-jira", { kind: "ask", to: "w-abc123", ask }));
    expect(e.log.asks).toEqual([ask]);
    expect(f.selfRaised).toBe(1);
  });

  it("opens the session in the main window's Workspace, through the modal's own Start session", () => {
    const app = src("App.tsx");
    expect(app).toMatch(/panelAsksRef\.current = \(ask: PanelAsk\) => \{\s*if \(ask\.do === "reconnect"\) reconnectIntegration\(ask\.connectionId\);\s*else if \(canStartSession\) startSessionOnTask\(ask\.task\);/);
    // The window keeps its panel: Start session there closes nothing.
    const modal = src("components/IntegrationModal.tsx");
    expect(modal).toContain("const tracker = useTrackerPanel({ kind, connections, onClose, close: stay, onReconnect, onStartSession, narrow });");
    expect(src("components/PanelWindow.tsx")).toContain('onStartSession={canStart ? task => ask({ do: "start", task }) : undefined}');
  });
});

describe("the header dragged out of the window", () => {
  it("carries a type of its own, which no pane and no other window takes for a session", () => {
    const data = new Map<string, string>();
    const dt = { setData: (k: string, v: string) => { data.set(k, v); }, effectAllowed: "" };
    beginPanelDrag({ dataTransfer: dt }, "jira", "Jira", undefined);
    expect([...data]).toEqual([[PANEL_DRAG, "jira"]]);
    expect(dt.effectAllowed).toBe("move");
    expect(data.has(MOVE_DRAG)).toBe(false);
    expect(isOurDrag([PANEL_DRAG])).toBe(false);
  });

  it("starts anywhere on the header but its controls", () => {
    const at = (match: string | null) => ({ closest: (sel: string) => (match && sel.includes(match) ? {} : null) });
    expect(startsPanelDrag(at(null))).toBe(true);
    expect(startsPanelDrag(at("button"))).toBe(false);
    expect(startsPanelDrag(at("select"))).toBe(false);
    expect(startsPanelDrag(null)).toBe(true);
  });

  it("leaves for a window where it was let go outside this one, with the title under the pointer", () => {
    const win = { screenX: 0, screenY: 0, outerWidth: 1440, outerHeight: 900 };
    expect(panelDropPlace({ dataTransfer: { dropEffect: "none" }, screenX: 2000, screenY: 300 }, win)).toEqual({ at: { x: 1940, y: 284 } });
    expect(panelDropPlace({ dataTransfer: { dropEffect: "none" }, screenX: 700, screenY: 300 }, win)).toBeNull();
    expect(panelDropPlace({ dataTransfer: { dropEffect: "move" }, screenX: 2000, screenY: 300 }, win)).toBeNull();
    // (0, 0) is a browser that does not know where it ended: no answer.
    expect(panelDropPlace({ dataTransfer: { dropEffect: "none" }, screenX: 0, screenY: 0 }, { ...win, screenX: 100 })).toBeNull();
  });

  it("on Wayland, leaves when the drag went out across an edge, and the window manager places it", () => {
    // The window does not know its place (screenX/Y 0) and the dragend carries
    // the last point seen inside it.
    const win = { screenX: 0, screenY: 0, outerWidth: 1280, outerHeight: 768 };
    const watch = (out: boolean) => ({ over: () => {}, leave: () => {}, reset: () => {}, out: () => out });
    const end = (dropEffect: string) => ({ dataTransfer: { dropEffect }, screenX: 1269, screenY: 70 });
    expect(panelDropPlace(end("none"), win, watch(true))).toEqual({});
    expect(panelDropPlace(end("none"), win, watch(false))).toBeNull();
    expect(panelDropPlace(end("move"), win, watch(true))).toBeNull();
    // A window that knows its place goes by the point alone.
    expect(panelDropPlace(end("none"), { ...win, screenX: 100, screenY: 50 }, watch(true))).toBeNull();
  });

  it("is the modal's header, only where a drag out can be told from one cancelled", () => {
    const modal = src("components/IntegrationModal.tsx");
    expect(modal).toContain("const drag = useMemo(() => (canMove && panelDragOffered() ? {");
    expect(modal).toContain('<div className="ig-head" draggable={drag ? true : undefined} onDragStart={drag?.onDragStart} onDragEnd={drag?.onDragEnd}>');
    expect(src("panel-windows.ts")).toContain("export const panelDragOffered = (): boolean => canDragOut();");
  });
});

describe("a browser's memory of each panel window", () => {
  it("keeps valid places only, per kind", () => {
    expect(parsePanelPlaces(JSON.stringify({ jira: { x: 1, y: 2, width: 900, height: 700 }, Bad: { x: 1, y: 1, width: 900, height: 700 }, github: { x: "1" }, gitlab: { x: 0, y: 0, width: 10, height: 10 } })))
      .toEqual({ jira: { x: 1, y: 2, width: 900, height: 700 } });
    expect(parsePanelPlaces("nope")).toEqual({});
    expect(parsePanelPlaces("[]")).toEqual({});
  });

  it("writes one kind's place beside the others", () => {
    const store = new Map<string, string>([[PANEL_PLACES_KEY, JSON.stringify({ jira: { x: 1, y: 2, width: 900, height: 700 } })]]);
    const read = (k: string) => store.get(k) ?? null;
    const write = (k: string, v: string) => { store.set(k, v); };
    rememberPlace("github", { x: 1920.4, y: 0, width: 1000, height: 800 }, read, write);
    expect(rememberedPlace("github", read)).toEqual({ x: 1920, y: 0, width: 1000, height: 800 });
    expect(rememberedPlace("jira", read)).toEqual({ x: 1, y: 2, width: 900, height: 700 });
    rememberPlace("gitlab", { x: 0, y: 0, width: 5, height: 5 }, read, write);
    expect(rememberedPlace("gitlab", read)).toBeNull();
  });

  it("opens a pop-up where it was, at the point it was let go, or beside the deck", () => {
    expect(popupFeatures(undefined, null, {})).toBe(`popup,width=${PANEL_WINDOW_SIZE.width},height=${PANEL_WINDOW_SIZE.height},left=60,top=60`);
    expect(popupFeatures({ at: { x: 5, y: 6 } }, null, {})).toContain("left=5,top=6");
  });
});

describe("the desktop app's half", () => {
  it("opens a window only for a panel the page has, never any name", () => {
    expect([...PANEL_KINDS].sort()).toEqual(Object.keys(INTEGRATIONS).sort());
    expect(isPanelId("p-linear")).toBe(false);
    expect(isWindowId("p-linear")).toBe(false);
    expect(canOpen("p-linear", [])).toEqual({ ok: false, reason: "id" });
    expect(readPanelPlaces({ "p-linear": { bounds: { x: 0, y: 0, width: 800, height: 600 } } })).toEqual({});
    expect(readDetached([{ id: "p-linear" }, { id: "p-jira" }]).map(e => e.id)).toEqual(["p-jira"]);
  });

  it("knows a panel window's id apart from a terminal window's, and its address", () => {
    expect(isPanelId("p-jira")).toBe(true);
    expect(isPanelId("p-Jira")).toBe(false);
    expect(isPanelId("p-j")).toBe(false);
    expect(isPanelId("w-abc123")).toBe(false);
    expect(isDetachedId("p-jira")).toBe(false);
    expect(isWindowId("p-jira")).toBe(true);
    expect(isWindowId("w-abc123")).toBe(true);
    expect(isWindowId("main")).toBe(false);
    expect(windowUrl("http://127.0.0.1:4317", "p-gitlab")).toBe("http://127.0.0.1:4317/#panel=gitlab");
    expect(windowUrl("http://127.0.0.1:4317", "w-abc123")).toBe("http://127.0.0.1:4317/#window=w-abc123");
  });

  it("caps terminal windows and panel windows apart", () => {
    const three = ["w-aaaaaa", "w-bbbbbb", "w-cccccc"];
    expect(DETACHED_CAP).toBe(3);
    expect(canOpen("p-jira", three)).toEqual({ ok: true, existing: false });
    expect(canOpen("w-dddddd", [...three, "p-jira"])).toEqual({ ok: false, reason: "cap" });
    expect(canOpen("w-dddddd", ["w-aaaaaa", "p-jira", "p-github"])).toEqual({ ok: true, existing: false });
    expect(canOpen("p-jira", ["p-jira"])).toEqual({ ok: true, existing: true });
    const panels = Array.from({ length: PANEL_CAP }, (_, i) => PANEL_KINDS[i % PANEL_KINDS.length] === "gitlab" ? "p-jira" : `p-${PANEL_KINDS[i % PANEL_KINDS.length]}`);
    expect(canOpen("p-gitlab", panels)).toEqual({ ok: false, reason: "cap" });
  });

  it("remembers open panel windows beside terminal ones, each to its own cap", () => {
    const list = readDetached([{ id: "w-aaaaaa" }, { id: "p-jira" }, { id: "w-bbbbbb" }, { id: "w-cccccc" }, { id: "w-dddddd" }, { id: "p-github" }, { id: "p-jira" }]);
    expect(list.map(e => e.id)).toEqual(["w-aaaaaa", "p-jira", "w-bbbbbb", "w-cccccc", "p-github"]);
  });

  it("keeps each panel's place after its window closes, and opens the next one there", () => {
    const left = { x: 0, y: 0, width: 1920, height: 1040 };
    const right = { x: 1920, y: 0, width: 1280, height: 1000 };
    const places = keepPanelPlace({}, "p-jira", { bounds: { x: 2000, y: 50, width: 1100, height: 900 }, maximized: false });
    expect(readPanelPlaces({ ...places, "w-abc123": { bounds: { x: 0, y: 0, width: 800, height: 600 } }, "p-bad": null })).toEqual(places);
    expect(keepPanelPlace(places, "w-abc123", { bounds: { x: 0, y: 0, width: 800, height: 600 } })).toEqual(places);
    const last = readPanelPlaces(places)["p-jira"];
    // From the menu: where it was, on the display it was on.
    expect(placePanel(undefined, PANEL_WINDOW_SIZE, last, [left, right], { x: 10, y: 10 }, left)).toEqual({ x: 2000, y: 50, width: 1100, height: 900 });
    // Dragged out: at the point, at its last size.
    expect(placePanel({ x: 100, y: 100 }, PANEL_WINDOW_SIZE, last, [left, right], null, left)).toEqual({ x: 100, y: 100, width: 1100, height: 900 });
    // Its display gone: the primary's middle, same size.
    expect(placePanel(undefined, PANEL_WINDOW_SIZE, last, [left], null, left)).toEqual({ x: 410, y: 70, width: 1100, height: 900 });
    // Never shown: as a new window, at the size the page asked for.
    expect(placePanel(undefined, PANEL_WINDOW_SIZE, null, [left], { x: 10, y: 10 }, left)).toEqual({ x: 10, y: 10, ...PANEL_WINDOW_SIZE });
  });

  it("opens, focuses and follows panel windows with the terminal windows' own code, and lists only terminal windows", () => {
    const main = desktopSrc("main.mjs");
    const open = main.match(/function openDetached\([\s\S]*?\n\}\n/)?.[0] ?? "";
    expect(open).toContain("if (!deck || !isWindowId(id)) return false;");
    expect(open).toContain("placePanel(at, size, lastPanel, workAreas, screen.getCursorScreenPoint(), primary)");
    expect(open).toContain("created.loadURL(windowUrl(detachedOrigin, id));");
    expect(open).toContain("if (each.shown) keepPanelPlaceOf(id, created);");
    expect(main).toContain("each.win.loadURL(windowUrl(detachedTo, id))");
    expect(main).toContain('const each = isWindowId(id) ? detached.get(id) : null;');
    expect(main).toContain("return detachedIds().filter(isDetachedId);");
    // No new door in the preload: the same five calls carry panel windows.
    const preload = desktopSrc("preload.cjs");
    expect(preload).not.toMatch(/ccdeck:panel|ccdeckPanel/);
  });
});

describe("the terminal windows' code lets panel windows be", () => {
  it("never docks or shows Workspace for a panel window's leaving or close", () => {
    const hook = src("use-windows.ts");
    expect(hook).toContain("if (detached || panelKindOf(m.from)) return;");
    expect(hook).toMatch(/onClosed\(\(id, intent\) => \{\s*if \(!panelKindOf\(id\)\) reconcile/);
  });
});

describe("the main window's doors", () => {
  it("bring an out panel's window forward, and say where it is in their hint", () => {
    const app = src("App.tsx");
    expect(app).toMatch(/const openTracker = \(kind: IntegrationKind\) => \{\s*if \(panelWindows\.isOut\(kind\)\) panelWindows\.focus\(kind\);\s*else setIntegrationOpen\(kind\);/);
    expect(app).toContain("if (def) openTracker(def.kind);");
    expect(app).toContain("onOpen={openTracker}");
    expect(app).toContain("if (integrationOpen && panelWindows.out.has(integrationOpen)) setIntegrationOpen(null);");
    expect(src("rail-items.tsx")).toContain('detail: elsewhere ? `${providerText(t, provider.detail)}\\n${t("integrations.window.elsewhere")}` : providerText(t, provider.detail),');
  });

  it("offer Open in new window as the Size menu's last item, off the phone", () => {
    const resize = src("components/DialogResize.tsx");
    const items = resize.slice(resize.indexOf('item(t("integrations.size.reset")'));
    expect(items.indexOf("windowItem && item(windowItem.label")).toBeGreaterThan(0);
    expect(resize).toContain('t(windowItem ? "integrations.window.menu" : "integrations.size.button")');
    expect(src("App.tsx")).toContain("onMoveOut={panelWindows.enabled ? place => panelWindows.moveOut(kind, place) : undefined}");
    expect(src("App.tsx")).toContain("enabled: !phone,");
  });
});

describe("the panel's own window", () => {
  it("has Back to ccdeck where Close was, and no Size menu", () => {
    const modal = src("components/IntegrationModal.tsx");
    const win = modal.slice(modal.indexOf("export function IntegrationWindow("));
    expect(win).toContain('const back = t("board.stage.backToDeck");');
    expect(win).toContain('onClick={onBack} aria-label={back} title={back}><KitIcon name="chevron-left" /></button>');
    expect(win).not.toContain("DialogSizeMenu");
    expect(win).not.toContain("useModalDismiss");
  });

  it("follows the theme, the text size and the density the main window sets, and answers Escape for its popovers", () => {
    const page = src("components/PanelWindow.tsx");
    expect(page).toContain("const LOOK_KEYS = new Set([THEME_KEY, TEXT_SIZE_KEY, DENSITY_KEY]);");
    expect(page).toContain('window.addEventListener("storage", changed);');
    expect(page).toContain("modalStack.dismissTop();");
  });
});

describe("the words", () => {
  it("are in every language", () => {
    for (const lang of LANGS) {
      const text = readFileSync(fileURLToPath(new URL(`../i18n/areas/integrations/${lang}.ts`, import.meta.url)), "utf8");
      for (const key of ["open", "menu", "elsewhere", "none"]) {
        expect(text, `${lang} ${key}`).toMatch(new RegExp(`"integrations\\.window\\.${key}": "[^"]{4,}"`));
      }
    }
  });
});
