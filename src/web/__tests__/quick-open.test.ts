// Quick open (⌘K on a Mac, Ctrl+K elsewhere): what the field finds and in what
// order, what it remembers, the chord through the deck's one keydown handler,
// and that every row runs the press its door, setting or action already had.
// How it looks and moves is checked in a browser; this holds the rules.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuickItem, ShiftTapKey } from "../quick-open";
import type { RailItem } from "../components/EdgeRails";
import type { RailItems } from "../rail-items";
import type { Row } from "../components/SessionList";
import type { AgentNodeData } from "../types";

vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), useEffect: (run: () => void) => { run(); } }));

const { BODY, mountDeckKeys } = await import("./deck-keys-harness");
const { modalStack } = await import("../modal-dismiss");
const {
  EMPTY_SESSIONS, RECENT_KEY, SECTION_CAP, SHIFT_TAP_MS, flatGroupRows, fuzzyMatch, groupQuick, isQuickOpenChord, quickOpenAnswers,
  quickOpenChordLabel, rankQuick, readRecent, rememberRecent, shiftTaps, startRow, stepRow, withRecent,
} = await import("../quick-open");
const { quickOpenItems, sessionLine, startFolder } = await import("../quick-open-items");
const { indexFor } = await import("../settings-search");
const { nameTerminal } = await import("../terminal-typed");
const { openedAt, SETTINGS_CLOSED } = await import("../settings");
const { keyHelpFor } = await import("../key-help");
const { sourceOf } = await import("./client-source");

afterEach(() => { vi.unstubAllGlobals(); });

const noop = () => {};

function item(id: string, section: QuickItem["section"], title: string, extra: Partial<QuickItem> = {}): QuickItem {
  return { id, section, title, tag: "Tag", verb: "Open", run: noop, ...extra };
}

// ── matching ────────────────────────────────────────────────────────────────

describe("what a few letters find", () => {
  it("puts a run at the start of the title ahead of the same run later in it", () => {
    expect(fuzzyMatch("set", "Settings")!.score).toBeGreaterThan(fuzzyMatch("set", "Data settings")!.score);
    expect(fuzzyMatch("set", "Data settings")!.score).toBeGreaterThan(fuzzyMatch("set", "Reset calendar")!.score);
    expect(fuzzyMatch("usage", "Usage")!.score).toBeGreaterThan(fuzzyMatch("usage", "Usage history")!.score);
    expect(fuzzyMatch("USA", "usage")?.hits).toEqual([0, 1, 2]);
  });

  it("reads initials, taking each letter at the start of a word where it can", () => {
    expect(fuzzyMatch("ta", "Tool activity")?.hits).toEqual([0, 5]);
    expect(fuzzyMatch("rb", "Rider Black")?.hits).toEqual([0, 6]);
    expect(fuzzyMatch("rid bl", "Rider Black")?.hits).toEqual([0, 1, 2, 6, 7]);
  });

  it("finds nothing when the letters are not there in order", () => {
    expect(fuzzyMatch("zq", "Usage")).toBeNull();
    expect(fuzzyMatch("egasu", "Usage")).toBeNull();
  });

  it("does not scatter letters that start no word: the first must start one", () => {
    expect(fuzzyMatch("us", "Claude accounts")).toBeNull();
    expect(fuzzyMatch("ca", "Claude accounts")?.hits).toEqual([0, 7]);
  });
});

// ── the list ────────────────────────────────────────────────────────────────

describe("the list an empty field shows", () => {
  const sessions = Array.from({ length: 7 }, (_, n) => item(`session:${n}`, "sessions", `session ${n}`));
  const items = [
    ...sessions,
    item("door:usage", "open", "Usage"),
    item("settings:section:sounds", "settings", "Sounds"),
    item("settings:text-size", "settings", "Text size", { queryOnly: true }),
    item("action:fit", "actions", "Fit every agent on screen"),
    item("theme:rider-black", "themes", "Rider Black", { queryOnly: true }),
  ];

  it("is the map of the deck: the first sessions, the doors, Settings' sections and the actions", () => {
    const list = rankQuick(items, "");
    expect(list.map(s => s.section)).toEqual(["sessions", "open", "settings", "actions"]);
    expect(list[0].items).toHaveLength(EMPTY_SESSIONS);
    expect(list.flatMap(s => s.items.map(r => r.item.id))).not.toContain("settings:text-size");
    expect(list.flatMap(s => s.items.map(r => r.item.id))).not.toContain("theme:rider-black");
  });

  it("opens with what was opened last, a theme or a setting among them, and lists none of it twice", () => {
    const list = rankQuick(items, "", ["door:usage", "gone:since", "theme:rider-black"]);
    expect(list[0].section).toBe("recent");
    expect(list[0].items.map(r => r.item.id)).toEqual(["door:usage", "theme:rider-black"]);
    expect(list.find(s => s.section === "open")).toBeUndefined();
  });
});

// Design recommendations (2026-11-09): V4 keeps Settings behind a cog at the
// foot of the left stripe, so an empty field names it, with its chord, on its
// own after the sessions. It is never the row Enter runs on an empty field:
// that stays the first session (the one waiting) or what was opened last.
describe("Settings, listed on its own in an empty field", () => {
  const settings = item("door:settings", "open", "Settings", { pinned: true, keyCap: "Ctrl+,", tag: "Dialog" });
  const waiting = item("session:w", "sessions", "web-api", { tone: "waiting" });
  const working = item("session:k", "sessions", "docs-site", { tone: "working" });
  const doors = [item("door:usage", "open", "Usage"), settings];
  const actions = [item("action:fit", "actions", "Fit every agent on screen")];
  const empty = (items: QuickItem[], recent: string[] = []) => groupQuick(rankQuick(items, "", recent), false);
  const ids = (groups: ReturnType<typeof empty>) => groups.map(g => [g.group, g.items.map(r => r.item.id)]);

  it("follows the sessions, in a group of its own with no caption, and leaves the doors", () => {
    const groups = empty([waiting, working, ...doors, ...actions]);
    expect(ids(groups)).toEqual([
      ["needs", ["session:w"]],
      ["sessions", ["session:k"]],
      ["pinned", ["door:settings"]],
      ["do", ["action:fit"]],
      ["open", ["door:usage"]],
    ]);
    const pinned = groups.find(g => g.group === "pinned")!;
    expect(pinned.title).toBe("");
    expect(pinned.items[0].item.keyCap).toBe("Ctrl+,");
  });

  it("leaves the chosen row where it was: the first session, or what was opened last", () => {
    const before = (items: QuickItem[], recent: string[] = []) =>
      flatGroupRows(empty(items.map(i => ({ ...i, pinned: undefined })), recent))[0].item.id;
    const now = (items: QuickItem[], recent: string[] = []) => flatGroupRows(empty(items, recent))[0].item.id;
    for (const [items, recent] of [
      [[waiting, working, ...doors, ...actions], []],
      [[working, ...doors, ...actions], []],
      [[waiting, working, ...doors, ...actions], ["door:usage"]],
      [[...doors, ...actions], []],
      [[settings], []],
    ] as Array<[QuickItem[], string[]]>) {
      expect(now(items, recent)).toBe(before(items, recent));
    }
    expect(now([waiting, working, ...doors, ...actions])).toBe("session:w");
  });

  it("is never the first row, even with no session and nothing opened lately", () => {
    const groups = empty([...doors, ...actions]);
    expect(groups.map(g => g.group)).toEqual(["do", "pinned", "open"]);
    expect(flatGroupRows(groups)[0].item.id).toBe("action:fit");
  });

  it("is listed once: in Recent when it was opened lately, and ranked like any row once something is typed", () => {
    const recent = empty([waiting, ...doors, ...actions], ["door:settings"]);
    expect(ids(recent)[0]).toEqual(["recent", ["door:settings"]]);
    expect(recent.find(g => g.group === "pinned")).toBeUndefined();
    const typed = rankQuick([waiting, ...doors, ...actions], "sett");
    expect(typed.map(s => [s.section, s.items.map(r => r.item.id)])).toEqual([["open", ["door:settings"]]]);
  });
});

describe("the list a query shows", () => {
  it("puts the section with the best answer first, whatever kind it is", () => {
    const list = rankQuick([item("session:a", "sessions", "Bus fix"), item("door:usage", "open", "Usage")], "us");
    expect(list.map(s => s.section)).toEqual(["open", "sessions"]);
  });

  it("finds a door by a word it does not print, from the start of that word, with nothing marked", () => {
    const usage = item("door:usage", "open", "Usage", { keywords: ["cost", "spend"] });
    expect(rankQuick([usage], "cost")[0].items[0]).toEqual({ item: usage, hits: [] });
    expect(rankQuick([usage], "ost")).toEqual([]);
  });

  it("lists the themes and the single settings once something is typed", () => {
    const list = rankQuick([item("theme:rider-black", "themes", "Rider Black", { queryOnly: true })], "rider");
    expect(list[0].items[0].item.id).toBe("theme:rider-black");
  });

  it("keeps one long section from pushing every other answer out of the window", () => {
    const many = Array.from({ length: 20 }, (_, n) => item(`settings:${n}`, "settings", `Sound ${n}`));
    expect(rankQuick(many, "sound")[0].items).toHaveLength(SECTION_CAP);
  });
});

describe("the arrows", () => {
  it("wrap at both ends and start at the end they point to", () => {
    expect(stepRow(-1, 3, 1)).toBe(0);
    expect(stepRow(-1, 3, -1)).toBe(2);
    expect(stepRow(2, 3, 1)).toBe(0);
    expect(stepRow(0, 3, -1)).toBe(2);
    expect(stepRow(0, 0, 1)).toBe(-1);
  });
});

describe("what it remembers", () => {
  it("keeps the last five, newest first, each once", () => {
    expect(withRecent(["a", "b", "c", "d", "e"], "c")).toEqual(["c", "a", "b", "d", "e"]);
    expect(withRecent(["a", "b", "c", "d", "e"], "f")).toEqual(["f", "a", "b", "c", "d"]);
  });

  it("survives a store that holds something else, and one that refuses", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } } });
    rememberRecent("door:usage");
    rememberRecent("theme:gruvbox-dark");
    expect(readRecent()).toEqual(["theme:gruvbox-dark", "door:usage"]);
    store.set(RECENT_KEY, "{not json");
    expect(readRecent()).toEqual([]);
    store.set(RECENT_KEY, JSON.stringify(["door:usage", 4, null]));
    expect(readRecent()).toEqual(["door:usage"]);
    vi.stubGlobal("window", { get localStorage(): Storage { throw new Error("SecurityError"); } });
    expect(readRecent()).toEqual([]);
    expect(() => rememberRecent("door:usage")).not.toThrow();
  });
});

// ── the chord ───────────────────────────────────────────────────────────────

const chord = (o: Partial<{ key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }>) =>
  ({ key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });

describe("the chord", () => {
  it("is ⌘K on a Mac, where Ctrl+K belongs to the text field, and Ctrl+K elsewhere", () => {
    expect(isQuickOpenChord(chord({ metaKey: true }), true)).toBe(true);
    expect(isQuickOpenChord(chord({ ctrlKey: true }), true)).toBe(false);
    expect(isQuickOpenChord(chord({ ctrlKey: true }), false)).toBe(true);
    expect(isQuickOpenChord(chord({ metaKey: true }), false)).toBe(false);
    expect(isQuickOpenChord(chord({ ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(isQuickOpenChord(chord({ ctrlKey: true, altKey: true }), false)).toBe(false);
    expect(isQuickOpenChord(chord({ key: "K", ctrlKey: true }), false)).toBe(true);
    // A layout with no Latin letters still has the key where K is.
    expect(isQuickOpenChord(chord({ key: "л", code: "KeyK", ctrlKey: true }), false)).toBe(true);
    expect(quickOpenChordLabel(true)).toBe("⌘K");
    expect(quickOpenChordLabel(false)).toBe("Ctrl+K");
  });

  it("opens the field from the canvas and from a field, once for a held chord", () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const deck = mountDeckKeys();
    expect(deck.press("k", { ctrlKey: true }).preventDefault).toHaveBeenCalled();
    deck.press("k", { ctrlKey: true, repeat: true });
    deck.press("k", { ctrlKey: true, target: { tagName: "INPUT", type: "text" } });
    expect(deck.props.openQuickOpen).toHaveBeenCalledTimes(2);
  });

  it("answers with the single-key shortcuts off, and the bare letter stays the canvas's", () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const deck = mountDeckKeys({ singleKeys: false });
    deck.press("k", { ctrlKey: true });
    expect(deck.props.openQuickOpen).toHaveBeenCalledTimes(1);
    const on = mountDeckKeys();
    on.press("k");
    expect(on.props.openQuickOpen).not.toHaveBeenCalled();
  });

  it("opens nothing behind a dialog, and leaves the browser the keystroke there", () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const deck = mountDeckKeys();
    const closeDialog = modalStack.push(noop);
    try {
      expect(deck.press("k", { ctrlKey: true }).preventDefault).not.toHaveBeenCalled();
    } finally {
      closeDialog();
    }
    expect(deck.props.openQuickOpen).not.toHaveBeenCalled();
  });

  it("is ⌘K on a Mac, and Ctrl+K there is the field's", () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const deck = mountDeckKeys();
    deck.press("k", { ctrlKey: true, target: { tagName: "INPUT", type: "text" } });
    expect(deck.props.openQuickOpen).not.toHaveBeenCalled();
    deck.press("k", { metaKey: true });
    expect(deck.props.openQuickOpen).toHaveBeenCalledTimes(1);
  });

  it("is on the shortcuts sheet, and stays there with the letters off as the one way to the panels", () => {
    const row = keyHelpFor(true).flatMap(g => g.rows).find(r => r.cap === "Ctrl + K");
    expect(row).toMatchObject({ macCap: "⌘ K", chord: true });
    // CHANGED ON PURPOSE (V4's Figma): Quick open is still alone in the panels group with the letters off, which V4 names Panels.
    // CHANGED ON PURPOSE (first use of Workspace): F2 joins it there, the list's rename; it opens no panel, so
    // Ctrl + K is still the one way to the panels.
    // CHANGED ON PURPOSE: with its other way in, two Shift taps, beside it.
    expect(keyHelpFor(false).find(g => g.title === "Panels")?.rows.map(r => r.cap)).toEqual(["Ctrl + K", "Shift ×2", "F2"]);
    const taps = keyHelpFor(true).find(g => g.title === "Panels")?.rows.find(r => r.cap === "Shift ×2");
    expect(taps).toMatchObject({ action: "the same search, from anywhere — also with the keys in the terminal", binds: ["Shift"], chord: true });
    expect(taps?.macCap).toBeUndefined();
  });
});

// ── two Shift taps ──────────────────────────────────────────────────────────

const shift = (o: Partial<ShiftTapKey> = {}): ShiftTapKey => ({ key: "Shift", ...o });

describe("what counts as two clean Shift taps", () => {
  /** A tap pressed at `at` and let go `hold` later; true when it was the second. */
  const tap = (taps: ReturnType<typeof shiftTaps>, at: number, hold = 60) => {
    taps.down(shift(), at);
    return taps.up(shift(), at + hold);
  };

  it("is Shift pressed and let go on its own, twice, each quick and close to the last", () => {
    const taps = shiftTaps();
    expect(tap(taps, 0)).toBe(false);
    expect(tap(taps, 200)).toBe(true);
    // The run starts again after it: a third tap is a first one.
    expect(tap(taps, 400)).toBe(false);
    expect(tap(taps, 600)).toBe(true);
  });

  it("is not Shift typing a capital, nor Shift with Ctrl, Alt or ⌘, nor a key between the taps", () => {
    const taps = shiftTaps();
    // Shift + A, twice: the letter ends each press.
    for (const at of [0, 200]) {
      taps.down(shift(), at);
      taps.down({ key: "A" }, at + 20);
      taps.up({ key: "A" }, at + 40);
      expect(taps.up(shift(), at + 60)).toBe(false);
    }
    for (const mod of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
      expect(tap(taps, 1000)).toBe(false);
      taps.down(shift(mod), 1200);
      expect(taps.up(shift(), 1260), JSON.stringify(mod)).toBe(false);
    }
    // A key pressed between two clean taps ends the run.
    expect(tap(taps, 3000)).toBe(false);
    taps.down({ key: "x" }, 3100);
    taps.up({ key: "x" }, 3120);
    expect(tap(taps, 3200)).toBe(false);
  });

  it("is not a held Shift: one held past the window, or one the keyboard repeats", () => {
    const taps = shiftTaps();
    expect(tap(taps, 0)).toBe(false);
    expect(tap(taps, 200, SHIFT_TAP_MS + 1)).toBe(false);
    // Repeat arrives sooner than the window on a fast keyboard: still held.
    expect(tap(taps, 1000)).toBe(false);
    taps.down(shift(), 1100);
    taps.down(shift({ repeat: true }), 1130);
    expect(taps.up(shift(), 1160)).toBe(false);
  });

  it("is not two taps further apart than the window", () => {
    const taps = shiftTaps();
    expect(tap(taps, 0)).toBe(false);
    expect(tap(taps, 60 + SHIFT_TAP_MS + 1)).toBe(false);
    // The slow second tap counts as a first one, so a quick third completes a pair.
    expect(tap(taps, 600)).toBe(true);
  });

  it("is not Shift with a mouse button, pressed during a tap or held through both", () => {
    const taps = shiftTaps();
    expect(tap(taps, 0)).toBe(false);
    taps.down(shift(), 200);
    taps.pointer(true);
    taps.pointer(false);
    expect(taps.up(shift(), 260)).toBe(false);
    taps.pointer(true);
    expect(tap(taps, 1000)).toBe(false);
    expect(tap(taps, 1200)).toBe(false);
    taps.pointer(false);
    expect(tap(taps, 2000)).toBe(false);
    expect(tap(taps, 2200)).toBe(true);
  });

  it("starts again on a reset, and never while a character is being composed", () => {
    const taps = shiftTaps();
    expect(tap(taps, 0)).toBe(false);
    taps.reset();
    expect(tap(taps, 200)).toBe(false);
    taps.down(shift({ isComposing: true }), 400);
    expect(taps.up(shift(), 460)).toBe(false);
    taps.down(shift({ keyCode: 229 }), 600);
    expect(taps.up(shift(), 660)).toBe(false);
  });
});

describe("two Shift taps through the deck's keys", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("navigator", { platform: "Linux x86_64" }); });
  afterEach(() => { vi.useRealTimers(); });

  const twice = (deck: ReturnType<typeof mountDeckKeys>, target?: Parameters<ReturnType<typeof mountDeckKeys>["tapShift"]>[0]) => {
    deck.tapShift(target);
    vi.advanceTimersByTime(100);
    deck.tapShift(target);
  };

  it("open Quick open at once from the canvas, a card, the session list, a side column, Chat and a text field", () => {
    const surfaces = {
      canvas: { tagName: "BODY" },
      card: { tagName: "DIV", role: "button" },
      row: { tagName: "BUTTON" },
      column: { tagName: "BUTTON", inPanel: false },
      chat: { tagName: "TEXTAREA", inPanel: false, inPopover: false },
      filter: { tagName: "INPUT", type: "text" },
    };
    for (const [name, target] of Object.entries(surfaces)) {
      const deck = mountDeckKeys();
      twice(deck, target);
      expect(deck.props.openQuickOpen, name).toHaveBeenCalledTimes(1);
    }
  });

  it("leave every key they did not use where it was going: no Shift is taken from anyone", () => {
    const deck = mountDeckKeys();
    const down = deck.press("Shift", { shiftKey: true, target: { tagName: "INPUT", type: "text" } });
    expect(down.preventDefault).not.toHaveBeenCalled();
    expect(down.stopPropagation).not.toHaveBeenCalled();
  });

  it("open it with the single-key shortcuts off, as the chord does", () => {
    const deck = mountDeckKeys({ singleKeys: false });
    twice(deck);
    expect(deck.props.openQuickOpen).toHaveBeenCalledTimes(1);
  });

  it("open nothing over a dialog, the key sheet among them, as the chord opens nothing there", () => {
    const deck = mountDeckKeys();
    const closeDialog = modalStack.push(noop);
    try {
      twice(deck, { tagName: "INPUT", type: "text" });
      expect(deck.press("k", { ctrlKey: true, target: { tagName: "INPUT", type: "text" } }).preventDefault).not.toHaveBeenCalled();
    } finally {
      closeDialog();
    }
    deck.keyHelp.value = true;
    twice(deck);
    deck.press("k", { ctrlKey: true });
    expect(deck.props.openQuickOpen).not.toHaveBeenCalled();
  });

  it("open nothing from a popover that keeps its keys, where the chord asks the same question", () => {
    const deck = mountDeckKeys();
    const inPopover = { tagName: "INPUT", type: "text", inPopover: true };
    twice(deck, inPopover);
    deck.press("k", { ctrlKey: true, target: inPopover });
    expect(deck.props.openQuickOpen).not.toHaveBeenCalled();
    expect(quickOpenAnswers({ dialogOpen: false, inPopover: true })).toBe(false);
    expect(quickOpenAnswers({ dialogOpen: true, inPopover: false })).toBe(false);
    expect(quickOpenAnswers({ dialogOpen: false, inPopover: false })).toBe(true);
    // The popover is the one that keeps the chord's K, and carries the class asked for.
    const popover = sourceOf("components/AnchoredPopover.tsx");
    expect(popover).toContain("if (e.key.length === 1) e.stopPropagation();");
    expect(popover).toContain("className={`anchored-popover");
  });

  it("open one menu per activation: a third tap starts again, and taps over the open field leave it", () => {
    const deck = mountDeckKeys();
    twice(deck);
    vi.advanceTimersByTime(100);
    deck.tapShift();
    expect(deck.props.openQuickOpen).toHaveBeenCalledTimes(1);
    // Quick open is a dialog once drawn: two more taps in its field do nothing.
    const field = modalStack.push(noop);
    try {
      vi.advanceTimersByTime(100);
      deck.tapShift({ tagName: "INPUT", type: "text" });
      vi.advanceTimersByTime(100);
      deck.tapShift({ tagName: "INPUT", type: "text" });
    } finally {
      field();
    }
    expect(deck.props.openQuickOpen).toHaveBeenCalledTimes(1);
  });

  it("do nothing for Shift typing, a held Shift, Shift with another key or a slow pair", () => {
    const deck = mountDeckKeys();
    const field = { tagName: "INPUT", type: "text" };
    // Shift + H, Shift + I.
    for (const letter of ["H", "I"]) {
      deck.press("Shift", { shiftKey: true, target: field });
      deck.press(letter, { shiftKey: true, target: field });
      deck.release(letter, field);
      deck.release("Shift", field);
    }
    // Held, with the keyboard's repeat.
    deck.tapShift();
    deck.press("Shift", { shiftKey: true });
    deck.press("Shift", { shiftKey: true, repeat: true });
    deck.release("Shift");
    // Held past the window, without repeat.
    deck.tapShift();
    deck.tapShift(BODY, SHIFT_TAP_MS + 50);
    // Ctrl + Shift, twice; then an arrow with Shift between two taps.
    for (let i = 0; i < 2; i++) {
      deck.press("Shift", { shiftKey: true, ctrlKey: true });
      deck.release("Shift");
    }
    deck.tapShift();
    deck.press("ArrowDown", { shiftKey: true });
    deck.tapShift();
    // Two taps, a pause longer than the window between them.
    vi.advanceTimersByTime(1000);
    deck.tapShift();
    vi.advanceTimersByTime(SHIFT_TAP_MS + 1);
    deck.tapShift();
    expect(deck.props.openQuickOpen).not.toHaveBeenCalled();
    // Shift + M is still the sound, S and M still their panels.
    deck.press("M", { shiftKey: true });
    deck.press("s");
    deck.press("m");
    expect(deck.props.activateSoundRef.current).toHaveBeenCalledTimes(1);
    expect(deck.props.toggleSessionList).toHaveBeenCalledTimes(1);
    expect(deck.props.setMachinePanelOpen).toHaveBeenCalledTimes(1);
    expect(deck.props.openQuickOpen).not.toHaveBeenCalled();
  });

  it("start again when the window loses focus, focus moves, a mouse button goes down or the wheel turns", () => {
    for (const type of ["blur", "focusout", "pointerdown", "wheel"]) {
      const deck = mountDeckKeys();
      deck.tapShift();
      deck.fire(type);
      vi.advanceTimersByTime(100);
      deck.tapShift();
      expect(deck.props.openQuickOpen, type).not.toHaveBeenCalled();
      if (type === "pointerdown") deck.fire("pointerup");
      // And the next clean pair opens it.
      vi.advanceTimersByTime(100);
      twice(deck);
      expect(deck.props.openQuickOpen, type).toHaveBeenCalledTimes(1);
    }
  });

  it("count no tap while a mouse button is held, as in a Shift-drag", () => {
    const deck = mountDeckKeys();
    deck.fire("pointerdown");
    twice(deck);
    deck.fire("pointerup");
    expect(deck.props.openQuickOpen).not.toHaveBeenCalled();
  });
});


// ── what each row runs ──────────────────────────────────────────────────────

function door(id: string, extra: Partial<RailItem> = {}): RailItem {
  return { id, label: id, short: id, ariaLabel: id, glyph: null, kind: "panel", onPress: vi.fn(), ...extra };
}

function sources(extra: Partial<Parameters<typeof quickOpenItems>[0]> = {}) {
  const rails = {
    left: [door("session-list", { label: "Sessions", key: { cap: "S", aria: "S", single: true }, open: true })],
    leftStripe: [],
    capacity: [door("account-capacity", { label: "Capacity", kind: "dialog" })],
    right: [[door("usage", { label: "Usage", key: { cap: "U", aria: "U", single: true } })]],
    integrations: [],
    explore: [],
    utilities: [
      door("settings", { label: "Settings", kind: "dialog", key: { cap: "Ctrl+,", aria: "Control+,", single: false } }),
      door("feedback", { label: "Feedback", menu: "Send feedback", kind: "dialog" }),
    ],
    search: door("quick-open", { label: "Search", kind: "dialog" }),
  } as unknown as RailItems;
  const src = {
    rails,
    sessions: [] as Row[],
    openSession: vi.fn(),
    settings: indexFor(true),
    openSettings: vi.fn(),
    singleKeys: true,
    fit: vi.fn(), rearrange: vi.fn(), paused: false, togglePause: vi.fn(),
    keyHelp: vi.fn(), tour: vi.fn(), theme: "rider-black" as const, setTheme: vi.fn(),
    ...extra,
  };
  return { src, rails, items: quickOpenItems(src) };
}

const byId = (items: QuickItem[], id: string) => items.find(i => i.id === id);

describe("the rows the deck offers", () => {
  it("are the stripes' own doors, each running the press its button runs, and not the field itself", () => {
    const { rails, items } = sources();
    expect(byId(items, "door:session-list")).toMatchObject({ title: "Sessions", tag: "Shown", verb: "Hide panel", keyCap: "S" });
    expect(byId(items, "door:usage")).toMatchObject({ tag: "Panel", verb: "Show panel", keyCap: "U" });
    expect(byId(items, "door:feedback")).toMatchObject({ title: "Send feedback", tag: "Dialog", verb: "Open" });
    expect(byId(items, "door:usage")?.run).toBe(rails.right[0][0].onPress);
    expect(byId(items, "door:quick-open")).toBeUndefined();
  });

  it("print only the keys that work: no letters with the single-key shortcuts off, the chords still", () => {
    const { items } = sources({ singleKeys: false });
    expect(byId(items, "door:usage")?.keyCap).toBeUndefined();
    expect(byId(items, "action:fit")?.keyCap).toBeUndefined();
    expect(byId(items, "door:settings")?.keyCap).toBe("Ctrl+,");
  });

  it("pin Settings and Send feedback, and only those, for an empty field", () => {
    const { items } = sources();
    expect(items.filter(i => i.pinned).map(i => i.id)).toEqual(["door:settings", "door:feedback"]);
  });

  it("open Settings at a section, or land on the one setting that was asked for", () => {
    const { src, items } = sources();
    byId(items, "settings:section:sounds")!.run();
    expect(src.openSettings).toHaveBeenLastCalledWith("sounds");
    expect(byId(items, "settings:section:sounds")?.queryOnly).toBeUndefined();
    const textSize = byId(items, "settings:text-size")!;
    expect(textSize).toMatchObject({ title: "Text size", subtitle: "Text & density", tag: "Setting", queryOnly: true });
    textSize.run();
    expect(src.openSettings).toHaveBeenLastCalledWith("reading", "text-size");
  });

  it("offer the thing rather than the button in Settings that opens it", () => {
    const ids = sources().items.map(i => i.id);
    for (const id of ["settings:accounts", "settings:browser-watch", "settings:radar-open", "settings:tour", "settings:feedback"]) {
      expect(ids).not.toContain(id);
    }
    expect(ids.filter(id => id.startsWith("settings:theme"))).toEqual(["settings:theme"]);
  });

  it("follow the Settings a deck draws: no Claude Code or Integrations where there is none", () => {
    const ids = sources({ settings: indexFor(false, "none") }).items.map(i => i.id);
    expect(ids).not.toContain("settings:section:claude");
    expect(ids).not.toContain("settings:section:integrations");
    expect(ids).toContain("settings:section:sounds");
  });

  it("list every theme for a query, the one in use said as such", () => {
    const { src, items } = sources();
    const themes = items.filter(i => i.section === "themes");
    expect(themes.length).toBeGreaterThan(5);
    expect(themes.every(t => t.queryOnly)).toBe(true);
    expect(byId(items, "theme:rider-black")?.tag).toBe("Current");
    byId(items, "theme:gruvbox-dark")!.run();
    expect(src.setTheme).toHaveBeenCalledWith("gruvbox-dark");
  });

  it("offer Clear only while there is something to clear, and say that it asks first", () => {
    expect(byId(sources().items, "action:clear")).toBeUndefined();
    const clear = vi.fn();
    expect(byId(sources({ clear }).items, "action:clear")).toMatchObject({ subtitle: "Asks first", verb: "Ask first", run: clear });
  });

  it("offer Next waiting as Do's first row while someone waits, on N's cap, running N's move", () => {
    expect(byId(sources().items, "action:next-waiting")).toBeUndefined();
    const nextWaiting = vi.fn();
    const { items } = sources({ nextWaiting });
    expect(byId(items, "action:next-waiting")).toMatchObject({ title: "Next waiting", subtitle: "the longest wait first", keyCap: "n", run: nextWaiting });
    expect(items.filter(i => i.section === "actions")[0].id).toBe("action:next-waiting");
    expect(byId(sources({ nextWaiting, singleKeys: false }).items, "action:next-waiting")?.keyCap).toBeUndefined();
    expect(sourceOf("App.tsx")).toContain("stepWaiting(stateRef.current, waitingCursorRef, focusSessionOnView)");
    expect(sourceOf("use-deck-shortcuts.ts")).toContain("stepWaiting(stateRef.current, waitingCursorRef, focusSession, e.shiftKey)");
  });

  it("offer Toggle Zen Mode only while Workspace has its panes, saying which way a press goes", () => {
    expect(byId(sources().items, "action:zen")).toBeUndefined();
    const toggle = vi.fn();
    const off = byId(sources({ zen: { on: false, toggle } }).items, "action:zen");
    expect(off).toMatchObject({ section: "actions", title: "Toggle Zen Mode", subtitle: "Only the panes, over the whole window", tag: "Action", run: toggle });
    expect(off?.keywords).toEqual(expect.arrayContaining(["zen", "full screen", "focus"]));
    expect(off?.keyCap, "no key of its own: Quick Open is the way in from Zen").toBeUndefined();
    expect(byId(sources({ zen: { on: true, toggle } }).items, "action:zen")?.subtitle).toBe("Exit Zen Mode");
    // What App hands it: only in Workspace with a pane open, Zen's own toggle.
    expect(sourceOf("App.tsx")).toContain("zen: inWorkspace && paneOpen ? { on: zen.on, toggle: zen.toggle } : undefined,");
  });

  it("offer a new Claude and a new Codex in the focused folder only where the deck can start one", () => {
    expect(sources().items.filter(i => i.section === "start")).toEqual([]);
    const launch = vi.fn();
    const { items } = sources({ start: { folder: { cwd: "/home/me/work/web-api", name: "web-api" }, launch } });
    const start = items.filter(i => i.section === "start");
    expect(start.map(i => [i.title, i.subtitle])).toEqual([
      ["New Claude session", "in web-api, ~/work/web-api"],
      ["New Codex session", "in web-api, ~/work/web-api"],
    ]);
    start[1].run();
    expect(launch).toHaveBeenCalledWith("codex", "/home/me/work/web-api");
    const app = sourceOf("App.tsx");
    expect(app).toMatch(/const quickStart = \(\) => \{\s*if \(!stage\.enabled\) return undefined;/);
    expect(app).toContain("folder ? { folder, launch: stage.launch } : undefined");
  });

  it("pick the Start folder as the New session popover does: the focused session's, else the latest", () => {
    const root = (sessionId: string, cwd: string, at: number) => ({ id: sessionId, sessionId, kind: "root", cwd, startedAt: at }) as unknown as AgentNodeData;
    const agents = [root("a", "/home/me/work/web-api", 10), root("b", "/home/me/work/infra", 20), root("c", "relative/path", 30)];
    expect(startFolder(agents, null)).toEqual({ cwd: "/home/me/work/infra", name: "infra" });
    expect(startFolder(agents, "a")).toEqual({ cwd: "/home/me/work/web-api", name: "web-api" });
    expect(startFolder([], null)).toBeNull();
    expect(startFolder([root("r", "relative/path", 1)], "r")).toBeNull();
    expect(startFolder([root("w", "C:\\Users\\me\\proj", 1)], null)).toEqual({ cwd: "C:\\Users\\me\\proj", name: "proj" });
  });

  it("offers no Board pause or resume action", () => {
    expect(byId(sources().items, "action:pause")).toBeUndefined();
    expect(byId(sources({ paused: true }).items, "action:pause")).toBeUndefined();
  });
});

describe("the plain terminals", () => {
  const open = vi.fn();
  const rows = [
    { key: "launch-a", cwd: "/home/u/work/ccdeck", open: true },
    { key: "launch-b", cwd: "/srv/api", open: false },
  ];
  const withShells = () => sources({ shells: { rows, open } }).items;

  it("are listed after the sessions, one row each, with the terminal tag and the folder as the title", () => {
    const items = sources({ sessions: [{ state: "active", label: "fix login", sessionId: "s1", waiting: null, startedAt: 0 } as Row], shells: { rows, open } }).items;
    const ids = items.map(i => i.id);
    expect(ids.indexOf("shell:launch-a")).toBeGreaterThan(ids.indexOf("session:s1"));
    expect(byId(items, "shell:launch-a")).toMatchObject({ section: "terminals", title: "ccdeck", tag: "Terminal", verb: "Open" });
    expect(byId(items, "shell:launch-b")).toMatchObject({ title: "api" });
    expect(sources().items.some(i => i.section === "terminals")).toBe(false);
  });

  it("are found by folder name and by path, and an empty field lists them in their own group", () => {
    const items = withShells();
    expect(rankQuick(items, "ccdeck").flatMap(s => s.items.map(r => r.item.id))).toContain("shell:launch-a");
    expect(rankQuick(items, "srv").flatMap(s => s.items.map(r => r.item.id))).toContain("shell:launch-b");
    const groups = groupQuick(rankQuick(items, ""), false);
    expect(groups.find(g => g.group === "terminals")!.items.map(r => r.item.id)).toEqual(["shell:launch-a", "shell:launch-b"]);
    expect(groups.find(g => g.group === "terminals")!.title).toBe("Terminals");
  });

  it("are found by the device a terminal reaches, and open as the list's row does", () => {
    nameTerminal("launch-c", "homelab");
    const device = { key: "launch-c", cwd: "/home/u", open: true };
    const items = sources({ shells: { rows: [device, ...rows], open } }).items;
    expect(byId(items, "shell:launch-c")!.title).toBe("SSH · homelab");
    expect(rankQuick(items, "homelab")[0].items[0].item.id).toBe("shell:launch-c");
    byId(items, "shell:launch-b")!.run();
    expect(open).toHaveBeenCalledWith("launch-b", "/srv/api");
  });
});

// CHANGED ON PURPOSE (owner's critique, 2026-11-11): the line said the ask, the
// turn's time or the summary, then the folder. A session is named one way on
// every surface now: its title, then folder · task (rail-row-copy.ts namesLine),
// and when it started with its id's tail in the hover.
describe("a session's line", () => {
  const row = (o: Partial<Row>) => ({ state: "active" as const, label: "fix login", sessionId: "s1", waiting: null, startedAt: 0, ...o }) as Row;

  it("says folder · task under a title of its own, the task alone under a title that is the folder", () => {
    expect(sessionLine(row({ folder: "api", task: "rotate the deploy keys" }))).toEqual({ line: "api · rotate the deploy keys", tone: "working" });
    expect(sessionLine(row({ label: "api", task: "rotate the deploy keys" })).line).toBe("rotate the deploy keys");
    expect(sessionLine(row({ folder: "api" })).line).toBe("api");
  });

  it("has no line when there is neither, and keeps the rail's glyph as its tone", () => {
    expect(sessionLine(row({ label: "api" })).line).toBe("");
    expect(sessionLine(row({ neverPrompted: true })).tone).toBe("idle");
    expect(sessionLine(row({ state: "err" })).tone).toBe("error");
    expect(sessionLine(row({ waiting: { kind: "permission", since: 1 } as Row["waiting"] })).tone).toBe("waiting");
  });

  it("puts the line under the title, and when it started in the hover, never on the row", () => {
    const hover = "Started 14:32 · 4efa";
    const items = sources({ sessions: [row({ folder: "api", task: "rotate the deploy keys", hover })] }).items;
    const item = items.find(i => i.title === "fix login")!;
    expect(item.subtitle).toBe("api · rotate the deploy keys");
    expect(item.hint).toBe(hover);
    expect(JSON.stringify({ title: item.title, subtitle: item.subtitle })).not.toContain("4efa");
    const bare = sources({ sessions: [row({ label: "api" })] }).items.find(i => i.title === "api")!;
    expect(bare).not.toHaveProperty("subtitle");
  });
});

describe("a session found by its id", () => {
  const ID = "7db5ef92-31a3-4b01-8a90-16c4015729bc";
  const row = (o: Partial<Row>) => ({ state: "active" as const, label: "fix login", sessionId: ID, waiting: null, startedAt: 0, ...o }) as Row;
  const found = (q: string) => rankQuick(sources({ sessions: [row({})] }).items, q)
    .flatMap(s => s.items).some(r => r.item.id === `session:${ID}`);

  it("from four of its first characters, four of its last (the ones its hover shows), or the whole of it", () => {
    expect(found("7db5")).toBe(true);
    expect(found("29bc")).toBe(true);
    expect(found("5729BC")).toBe(true);
    expect(found(ID)).toBe(true);
  });

  it("never from fewer than four: a letter or two starts half the ids on a board", () => {
    expect(found("7db")).toBe(false);
    expect(found("9bc")).toBe(false);
    expect(found("d")).toBe(false);
  });
});

// ── where it is wired ───────────────────────────────────────────────────────

describe("where the deck draws it", () => {
  it("is a door on the bar ahead of Settings, and the first row under the phone's More", () => {
    const app = sourceOf("App.tsx");
    // CHANGED ON PURPOSE (V4): Search ends the bar's end group; Feedback has
    // the corner cell after it.
    expect(app).toContain("<UtilityRun items={[rails.search]} />");
    expect(app).toMatch(/more=\{\[rails\.search, /);
    expect(app).toMatch(/\{quickOpenOpen && \(\s*<QuickOpen /);
  });

  it("asks for its chord ahead of Settings', so the two never compete", () => {
    const keys = sourceOf("use-deck-shortcuts.ts");
    expect(keys.indexOf("isQuickOpenChord(e")).toBeGreaterThan(0);
    expect(keys.indexOf("isQuickOpenChord(e")).toBeLessThan(keys.indexOf('e.key === "," && isSettingsChord(e)'));
  });

  it("keeps focus in the field and names the chosen row to a screen reader", () => {
    const view = sourceOf("components/QuickOpen.tsx");
    expect(view).toContain("useModalDismiss(leave, { focusRef: inputRef })");
    expect(view).toMatch(/role="combobox"[\s\S]*aria-activedescendant=/);
    expect(view).toMatch(/role="listbox"/);
  });

  it("lands Settings on the setting a door named, once", () => {
    expect(openedAt(SETTINGS_CLOSED, "reading", "text-size")).toStrictEqual({ open: true, section: "reading", landOn: "text-size" });
    expect(openedAt({ open: false, section: "reading", landOn: "text-size" })).toStrictEqual({ open: true, section: "reading" });
    expect(sourceOf("components/SettingsModal.tsx")).toContain("useEffect(() => { if (landOn) jumpTo(landOn); }, [landOn, jumpTo]);");
  });
});

describe("the terminal you are in", () => {
  const rename = vi.fn();
  const move = vi.fn();
  const commands = [
    { id: "rename" as const, label: "Rename", run: rename },
    { id: "move-window" as const, label: "Move to new window", run: move },
    { id: "text-larger" as const, label: "Larger text", run: vi.fn() },
  ];

  it("has no such rows from anywhere else", () => {
    const { items } = sources();
    expect(items.some(i => i.section === "pane")).toBe(false);
    expect(rankQuick(items, "").map(s => s.section)).not.toContain("pane");
  });

  it("lists its commands first in an empty field, each running the pane's own handler", () => {
    const { items } = sources({ paneCommands: commands });
    const list = rankQuick(items, "", ["door:usage"]);
    expect(list[0].section).toBe("pane");
    expect(list[0].title).toBe("This terminal");
    expect(list[0].items.map(r => r.item.title)).toEqual(["Rename", "Move to new window", "Larger text"]);
    expect(groupQuick(list, false)[0].group).toBe("pane");
    byId(items, "pane:rename")!.run();
    expect(rename).toHaveBeenCalledTimes(1);
    byId(items, "pane:move-window")!.run();
    expect(move).toHaveBeenCalledTimes(1);
  });

  it("leaves the row an empty field starts on where it was, so Enter still opens what it opened", () => {
    const start = (paneCommands: typeof commands | undefined, recent: string[], query = "") => {
      const { items } = sources(paneCommands ? { paneCommands } : {});
      const rows = flatGroupRows(groupQuick(rankQuick(items, query, recent), query !== ""));
      return rows[startRow(rows, query !== "")].item.id;
    };
    for (const recent of [[], ["door:usage"]]) expect(start(commands, recent)).toBe(start(undefined, recent));
    expect(start(commands, [])).not.toMatch(/^pane:/);
    expect(start(commands, [], "renam")).toBe("pane:rename");
    expect(startRow([], false)).toBe(-1);
  });

  it("ranks like any row once something is typed", () => {
    const { items } = sources({ paneCommands: commands });
    const typed = rankQuick(items, "renam");
    expect(typed[0].section).toBe("pane");
    expect(typed[0].items.map(r => r.item.id)).toEqual(["pane:rename"]);
    expect(rankQuick(items, "usage")[0].section).toBe("open");
  });

  it("is read off the pane the focus was in, and gone with the pane", async () => {
    const { paneCommandsOf, paneInFocus, registerPaneCommands } = await import("../pane-commands");
    const stage = { closest: () => null } as unknown as Element;
    const header = { isConnected: true, closest: (sel: string) => (sel === ".ts-stage" ? stage : null) } as unknown as Element;
    registerPaneCommands(header, commands);
    const focused = paneInFocus({ closest: (sel: string) => (sel === ".ts-stage" ? stage : null) });
    expect(paneCommandsOf(focused).map(c => c.id)).toEqual(["rename", "move-window", "text-larger"]);
    expect(paneInFocus({ closest: () => null })).toBeNull();
    expect(paneCommandsOf(null)).toEqual([]);
    (header as { isConnected: boolean }).isConnected = false;
    expect(paneCommandsOf(focused)).toEqual([]);
  });
});
