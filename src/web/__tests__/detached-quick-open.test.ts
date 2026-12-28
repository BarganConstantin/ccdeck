// CCD-27: Shift Shift and Ctrl/Cmd+K in a SEPARATE ccdeck window (a detached
// Workspace window, the same page at /#window=<id>) open a short Quick open:
// the focused terminal's own commands, then the deck's sessions. The main
// window's Quick open is untouched. This holds the rules; how it looks is
// checked in a browser.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Row } from "../components/SessionList";
import type { PaneCommand } from "../pane-commands";
import type { QuickItem } from "../quick-open";
import type { RailItems } from "../rail-items";

vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), useEffect: (run: () => void) => { run(); } }));

const { BODY, mountDeckKeys, stageKeys } = await import("./deck-keys-harness");
const { modalStack } = await import("../modal-dismiss");
const { groupQuick, rankQuick, SHIFT_TAP_MS } = await import("../quick-open");
const quickItems = await import("../quick-open-items");
const { indexFor } = await import("../settings-search");
const { setWindowIdForTests } = await import("../window-role");
const { sourceOf } = await import("./client-source");

const noop = () => {};
const row = (sessionId: string, o: Partial<Row> = {}) =>
  ({ state: "active" as const, label: `name of ${sessionId}`, sessionId, waiting: null, startedAt: 0, ...o }) as Row;
const command = (id: PaneCommand["id"], label: string, run: () => void = noop): PaneCommand => ({ id, label, run });

afterEach(() => { setWindowIdForTests(null); vi.useRealTimers(); vi.unstubAllGlobals(); });

// ── the keys ─────────────────────────────────────────────────────────────────
describe("Quick open in a separate window: the keys", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("navigator", { platform: "Linux x86_64" }); setWindowIdForTests("w-abc123"); });

  const twice = (deck: ReturnType<typeof mountDeckKeys>, target?: Parameters<ReturnType<typeof mountDeckKeys>["tapShift"]>[0]) => {
    deck.tapShift(target);
    vi.advanceTimersByTime(100);
    deck.tapShift(target);
  };

  it("opens on two Shift taps, from the page and from a text field", () => {
    for (const target of [BODY, { tagName: "INPUT", type: "text" }]) {
      const deck = mountDeckKeys();
      twice(deck, target);
      expect(deck.props.openQuickOpen).toHaveBeenCalledTimes(1);
    }
  });

  it("opens from a terminal pane after the quick-action window, and not before", () => {
    const deck = mountDeckKeys({ stage: stageKeys() });
    const pane = { tagName: "TEXTAREA", inPanel: true };
    deck.tapShift(pane);
    vi.advanceTimersByTime(100);
    const up = deck.tapShift(pane);
    vi.stubGlobal("document", { activeElement: up.target });
    expect(deck.props.openQuickOpen).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(deck.props.openQuickOpen).toHaveBeenCalledTimes(1);
  });

  it("opens on Ctrl+K, and on Cmd+K on a Mac", () => {
    const deck = mountDeckKeys();
    const e = deck.press("k", { ctrlKey: true });
    expect(e.preventDefault).toHaveBeenCalled();
    expect(deck.props.openQuickOpen).toHaveBeenCalledTimes(1);
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const mac = mountDeckKeys();
    mac.press("k", { metaKey: true });
    expect(mac.props.openQuickOpen).toHaveBeenCalledTimes(1);
  });

  it("does not open on one Shift, a slow pair or a held Shift", () => {
    const deck = mountDeckKeys();
    deck.tapShift();
    vi.advanceTimersByTime(1000);
    deck.tapShift();
    vi.advanceTimersByTime(SHIFT_TAP_MS + 1);
    deck.tapShift();
    deck.tapShift(BODY, SHIFT_TAP_MS + 50);
    expect(deck.props.openQuickOpen).not.toHaveBeenCalled();
  });

  it("does not open over a dialog or from a popover that keeps its keys", () => {
    const deck = mountDeckKeys();
    const close = modalStack.push(noop);
    try {
      twice(deck);
      deck.press("k", { ctrlKey: true });
    } finally {
      close();
    }
    const popover = { tagName: "INPUT", type: "text", inPopover: true };
    vi.advanceTimersByTime(1000);
    twice(deck, popover);
    deck.press("k", { ctrlKey: true, target: popover });
    expect(deck.props.openQuickOpen).not.toHaveBeenCalled();
  });

  it("keeps everything else of the main window off: Settings, the board's keys and the panels", () => {
    const deck = mountDeckKeys();
    deck.press(",", { ctrlKey: true });
    deck.press("s");
    deck.press("m");
    deck.press("u");
    expect(deck.props.openSettings).not.toHaveBeenCalled();
    expect(deck.props.toggleSessionList).not.toHaveBeenCalled();
    expect(deck.props.setMachinePanelOpen).not.toHaveBeenCalled();
    expect(deck.usage.set).not.toHaveBeenCalled();
  });

  it("keeps the S and M quick actions off after Shift Shift in a pane, so no main-window panel opens", () => {
    for (const key of ["s", "m"]) {
      const deck = mountDeckKeys({ stage: stageKeys() });
      const pane = { tagName: "TEXTAREA", inPanel: true };
      twice(deck, pane);
      const pressed = deck.press(key, { target: pane });
      expect(pressed.stopPropagation, key).not.toHaveBeenCalled();
      expect(deck.props.toggleSessionList, key).not.toHaveBeenCalled();
      expect(deck.props.setMachinePanelOpen, key).not.toHaveBeenCalled();
    }
  });

  it("keeps the arrow quick action, which only moves between this window's own panes", () => {
    const focusPaneDirection = vi.fn(() => true);
    const deck = mountDeckKeys({ stage: stageKeys({ open: true, focusPaneDirection }) });
    const pane = { tagName: "TEXTAREA", inPanel: true };
    twice(deck, pane);
    deck.press("ArrowDown", { target: pane });
    expect(focusPaneDirection).toHaveBeenCalledWith("down");
    vi.runAllTimers();
    expect(deck.props.openQuickOpen).not.toHaveBeenCalled();
  });

  it("the main window is unchanged: it still opens on two taps and the chord, and still runs S", () => {
    setWindowIdForTests(null);
    const deck = mountDeckKeys();
    twice(deck);
    deck.press("k", { ctrlKey: true });
    expect(deck.props.openQuickOpen).toHaveBeenCalledTimes(2);
    deck.press("s");
    expect(deck.props.toggleSessionList).toHaveBeenCalledTimes(1);
  });
});

// ── the short list ───────────────────────────────────────────────────────────
describe("the short list a separate window draws", () => {
  const sessions = [row("s1", { label: "web api", folder: "api", task: "rotate keys" }), row("s2", { label: "docs site" }), row("s3", { label: "worker", waiting: { kind: "permission", since: 1 } as Row["waiting"] })];
  const rename = command("rename", "Rename terminal");
  const mute = command("mute", "Mute terminal");
  const make = (extra: Record<string, unknown> = {}) =>
    quickItems.detachedQuickItems({ sessions, openSession: vi.fn(), paneCommands: [rename, mute], ...extra } as never);

  it("is the terminal's commands, then the sessions, and nothing else", () => {
    const items = make();
    expect(items.map(i => i.id)).toEqual(["pane:rename", "pane:mute", "session:s1", "session:s2", "session:s3"]);
    expect(new Set(items.map(i => i.section))).toEqual(new Set(["pane", "sessions"]));
  });

  it("has no This terminal group when no terminal had focus", () => {
    expect(make({ paneCommands: undefined }).map(i => i.id)).toEqual(["session:s1", "session:s2", "session:s3"]);
    expect(make({ paneCommands: [] }).every(i => i.section === "sessions")).toBe(true);
  });

  it("draws two groups only, whatever the sessions need and whatever was opened lately", () => {
    const items = make();
    // The component hands rankQuick no recent list when it is short.
    expect(sourceOf("components/QuickOpen.tsx")).toMatch(/short \? \[\] : readRecent\(\)/);
    const empty = groupQuick(rankQuick(items, ""), false, undefined, true);
    expect(empty.map(g => g.group)).toEqual(["pane", "sessions"]);
    expect(empty[1].items.map(r => r.item.id)).toEqual(["session:s1", "session:s2", "session:s3"]);
    const typed = groupQuick(rankQuick(items, "w"), true, undefined, true);
    expect(typed.map(g => g.group).every(g => g === "pane" || g === "sessions")).toBe(true);
  });

  it("lists the sessions as the main list does: the same ids, titles, lines, keywords and order", () => {
    const main = quickItems.quickOpenItems({
      rails: { left: [], leftStripe: [], capacity: [], right: [], integrations: [], explore: [], utilities: [] } as unknown as RailItems,
      sessions, openSession: noop, settings: indexFor(true), openSettings: noop, singleKeys: true,
      fit: noop, rearrange: noop, paused: false, togglePause: noop, keyHelp: noop, tour: noop, theme: "rider-black", setTheme: noop,
      paneCommands: [rename, mute],
    });
    const strip = (items: QuickItem[]) => items.map(({ run: _run, ...rest }) => rest);
    expect(strip(make())).toEqual(strip(main.filter(i => i.section === "pane" || i.section === "sessions")));
  });

  it("narrows both groups when a query is typed", () => {
    const items = make();
    const hit = (q: string) => rankQuick(items, q).flatMap(s => s.items.map(r => r.item.id));
    expect(hit("rename")).toEqual(["pane:rename"]);
    expect(hit("docs")).toEqual(["session:s2"]);
    expect(hit("rotate")).toEqual(["session:s1"]);
    expect(hit("zzzz")).toEqual([]);
  });

  it("keeps every command of the terminal's own header, which all act on that pane", () => {
    const all = (["rename", "mute", "move-window", "text-larger", "text-smaller", "close", "end-terminal"] as const).map(id => command(id, id));
    expect(make({ paneCommands: all }).filter(i => i.section === "pane").map(i => i.id)).toEqual(all.map(c => `pane:${c.id}`));
  });

  it("runs a terminal command exactly as the main list does", () => {
    const run = vi.fn();
    const items = make({ paneCommands: [command("rename", "Rename terminal", run)] });
    items[0].run();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

// ── the plain terminals ──────────────────────────────────────────────────────
describe("the plain terminals in the short list", () => {
  const shells = [
    { key: "launch-a", cwd: "/home/u/work/ccdeck", open: true },
    { key: "launch-b", cwd: "/srv/api", open: false },
  ];
  const sessions = [row("s1"), row("s2")];
  const rename = command("rename", "Rename terminal");
  const make = (extra: Record<string, unknown> = {}) =>
    quickItems.detachedQuickItems({ sessions, openSession: vi.fn(), paneCommands: [rename], shells: { rows: shells, open: vi.fn() }, ...extra } as never);

  it("follow the sessions, as a third group, and nothing else is added", () => {
    const items = make();
    expect(items.map(i => i.id)).toEqual(["pane:rename", "session:s1", "session:s2", "shell:launch-a", "shell:launch-b"]);
    const groups = groupQuick(rankQuick(items, ""), false, undefined, true);
    expect(groups.map(g => g.group)).toEqual(["pane", "sessions", "terminals"]);
    expect(groups[2].title).toBe("Terminals");
  });

  it("are absent where the window offers none, and are found by folder", () => {
    expect(make({ shells: undefined }).some(i => i.section === "terminals")).toBe(false);
    expect(rankQuick(make(), "srv").flatMap(s => s.items.map(r => r.item.id))).toEqual(["shell:launch-b"]);
  });

  it("are the same rows the main list builds", () => {
    const strip = (items: QuickItem[]) => items.map(({ run: _run, glyph: _g, ...rest }) => rest);
    const main = quickItems.quickOpenItems({
      rails: { left: [], leftStripe: [], capacity: [], right: [], integrations: [], explore: [], utilities: [] } as unknown as RailItems,
      sessions, openSession: noop, shells: { rows: shells, open: noop }, settings: indexFor(true), openSettings: noop, singleKeys: true,
      fit: noop, rearrange: noop, paused: false, togglePause: noop, keyHelp: noop, tour: noop, theme: "rider-black", setTheme: noop,
    });
    expect(strip(make({ paneCommands: undefined }))).toEqual(strip(main.filter(i => ["sessions", "terminals"].includes(i.section))));
  });

  it("main list keeps its shell rows after the sessions, before the doors", () => {
    const main = quickItems.quickOpenItems({
      rails: { left: [], leftStripe: [], capacity: [], right: [], integrations: [], explore: [], utilities: [] } as unknown as RailItems,
      sessions, openSession: noop, shells: { rows: shells, open: noop }, settings: indexFor(true), openSettings: noop, singleKeys: true,
      fit: noop, rearrange: noop, paused: false, togglePause: noop, keyHelp: noop, tour: noop, theme: "rider-black", setTheme: noop,
    });
    expect(main.slice(0, 4).map(i => i.id)).toEqual(["session:s1", "session:s2", "shell:launch-a", "shell:launch-b"]);
  });

  it("are picked by the three-way rule, and never ended, closed or restarted", () => {
    const d = {
      here: vi.fn(() => false), holder: vi.fn((): string | null => null),
      focusHere: vi.fn(), focusWindow: vi.fn(), openHere: vi.fn(),
    };
    const held = "sh:launch-a:/home/u/work/ccdeck";
    d.here.mockReturnValue(true);
    quickItems.pickDetachedSession(held, d);
    expect(d.focusHere).toHaveBeenCalledWith(held);
    d.here.mockReturnValue(false);
    d.holder.mockReturnValue("w-other123");
    quickItems.pickDetachedSession(held, d);
    expect(d.focusWindow).toHaveBeenCalledWith("w-other123");
    d.holder.mockReturnValue(null);
    quickItems.pickDetachedSession(held, d);
    expect(d.openHere).toHaveBeenCalledWith(held);
    expect([d.focusHere, d.focusWindow, d.openHere].map(f => f.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it("are wired in App through openShell, with no view switch, and behind the same gate", () => {
    const app = sourceOf("App.tsx");
    const at = app.indexOf("const pickShellInDetachedWindow");
    expect(at).toBeGreaterThan(0);
    const body = app.slice(at, app.indexOf("\n  };", at));
    expect(body).toContain("stage.openShell(");
    expect(body).toContain("shellStored(");
    expect(body).not.toMatch(/switchView|end|close|kill|restart/i);
    expect(app).toMatch(/detachedQuickItems\(\{[^}]*shells: quickShellsOn/s);
  });
});

// ── choosing a session ───────────────────────────────────────────────────────
describe("choosing a session in a separate window", () => {
  const deps = (o: { here?: boolean; holder?: string | null } = {}) => ({
    here: vi.fn(() => o.here ?? false),
    holder: vi.fn(() => o.holder ?? null),
    focusHere: vi.fn(),
    focusWindow: vi.fn(),
    openHere: vi.fn(),
  });
  const untouched = (d: ReturnType<typeof deps>, ...but: Array<keyof ReturnType<typeof deps>>) =>
    (Object.keys(d) as Array<keyof typeof d>).filter(k => !but.includes(k) && k !== "here" && k !== "holder")
      .forEach(k => expect(d[k], k).not.toHaveBeenCalled());

  it("focuses the pane of this window that shows it", () => {
    const d = deps({ here: true, holder: "w-other123" });
    quickItems.pickDetachedSession("s1", d);
    expect(d.focusHere).toHaveBeenCalledWith("s1");
    untouched(d, "focusHere");
  });

  it("asks the window that holds it to come forward, and opens nothing here", () => {
    const d = deps({ holder: "w-other123" });
    quickItems.pickDetachedSession("s1", d);
    expect(d.focusWindow).toHaveBeenCalledWith("w-other123");
    untouched(d, "focusWindow");
  });

  it("opens it in this window's Workspace when no window shows it", () => {
    const d = deps();
    quickItems.pickDetachedSession("s1", d);
    expect(d.openHere).toHaveBeenCalledWith("s1");
    untouched(d, "openHere");
  });

  it("never ends, closes or kills a session on any path", () => {
    const src = sourceOf("quick-open-items.tsx");
    const body = src.slice(src.indexOf("export function pickDetachedSession"));
    expect(body.slice(0, body.indexOf("\n}\n"))).not.toMatch(/end|close|kill|restart|remove/i);
  });
});

// ── the main window's list ───────────────────────────────────────────────────
describe("the main window's Quick open does not change", () => {
  it("lists the terminal's commands, the sessions, then the doors, settings, actions and themes, in that order", () => {
    const sessions = [row("s1"), row("s2")];
    const items = quickItems.quickOpenItems({
      rails: { left: [], leftStripe: [], capacity: [], right: [], integrations: [], explore: [], utilities: [] } as unknown as RailItems,
      sessions, openSession: noop, settings: indexFor(true), openSettings: noop, singleKeys: true,
      fit: noop, rearrange: noop, paused: false, togglePause: noop, keyHelp: noop, tour: noop, theme: "rider-black", setTheme: noop,
      paneCommands: [command("rename", "Rename")],
    });
    const sections = items.map(i => i.section).filter((s, n, all) => s !== all[n - 1]);
    expect(sections).toEqual(["pane", "sessions", "settings", "actions", "themes"]);
    expect(items.slice(0, 3).map(i => i.id)).toEqual(["pane:rename", "session:s1", "session:s2"]);
    expect(items.some(i => i.id === "action:keys" && i.section === "actions")).toBe(true);
  });

  it("is drawn by one component that takes the list, not a forked one", () => {
    const app = sourceOf("App.tsx");
    expect(app.match(/<QuickOpen\b/g)).toHaveLength(1);
    expect(app).toContain("detachedQuickItems(");
  });
});
