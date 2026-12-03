// The pane's own zoom: the steps, the keys that take them, where the value is
// kept, and the header control that shows it (terminal-text-size.ts,
// TextSizeControl.tsx).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  BASE_FONT_SIZE,
  DEFAULT_STEP,
  MAX_PANE_SIZES,
  TERM_TEXT_SIZE_KEY,
  TERM_TEXT_SIZE_PANES_KEY,
  TEXT_STEPS,
  canGoLarger,
  canGoSmaller,
  fontSizeFor,
  forgetTerminalTextStep,
  nextTextStep,
  resolveTextStep,
  setTerminalTextStep,
  applySizeToAllTerminals,
  setTerminalTextStepFor,
  sizeForAllWouldChange,
  stepTerminalText,
  stepTerminalTextFor,
  terminalTextStepFor,
  subscribeTerminalText,
  terminalTextStep,
  textSizeChord,
  textSizeKeysLabel,
} from "../terminal-text-size";
import { STAGE_FONT_SIZE } from "../use-terminal-session";
import { terminalKeyOutcome, type TerminalKey } from "../terminal-keys";
import { en } from "../i18n/en";
import { AREA_FILES } from "../i18n/catalogs";

const chord = (over: Partial<TerminalKey>) =>
  ({ type: "keydown", key: "a", ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...over });

describe("the steps", () => {
  it("100% is the 13.3px the stage has always drawn at", () => {
    expect(BASE_FONT_SIZE).toBe(STAGE_FONT_SIZE);
    expect(fontSizeFor(DEFAULT_STEP)).toBe(13.3);
  });

  it("are the browser's own zoom steps between two thirds and twice", () => {
    expect([...TEXT_STEPS]).toEqual([67, 75, 80, 90, 100, 110, 125, 150, 175, 200]);
    expect(fontSizeFor(200)).toBe(26.6);
    expect(fontSizeFor(110)).toBe(14.63);
  });

  it("go one at a time, and stop at either end", () => {
    expect(nextTextStep(100, "larger")).toBe(110);
    expect(nextTextStep(100, "smaller")).toBe(90);
    expect(nextTextStep(200, "larger")).toBe(200);
    expect(nextTextStep(67, "smaller")).toBe(67);
    expect(nextTextStep(175, "reset")).toBe(100);
    expect(canGoLarger(200)).toBe(false);
    expect(canGoSmaller(67)).toBe(false);
    expect(canGoLarger(67) && canGoSmaller(200)).toBe(true);
  });

  it("read a stored value as the nearest step, and anything else as 100", () => {
    expect(resolveTextStep("125")).toBe(125);
    expect(resolveTextStep("112")).toBe(110);
    expect(resolveTextStep("999")).toBe(200);
    expect(resolveTextStep("10")).toBe(67);
    for (const junk of [null, undefined, "", "big", NaN, {}]) expect(resolveTextStep(junk)).toBe(100);
  });
});

describe("the keys, as a native terminal has them", () => {
  it("Ctrl and = or + make the text larger, - smaller, 0 goes back to 100%", () => {
    expect(textSizeChord(chord({ key: "=", ctrlKey: true }), false)).toBe("larger");
    expect(textSizeChord(chord({ key: "+", ctrlKey: true, shiftKey: true }), false)).toBe("larger");
    expect(textSizeChord(chord({ key: "+", code: "NumpadAdd", ctrlKey: true }), false)).toBe("larger");
    expect(textSizeChord(chord({ key: "-", ctrlKey: true }), false)).toBe("smaller");
    expect(textSizeChord(chord({ key: "-", code: "NumpadSubtract", ctrlKey: true }), false)).toBe("smaller");
    expect(textSizeChord(chord({ key: "0", ctrlKey: true }), false)).toBe("reset");
  });

  it("Shift with minus is Ctrl+_, the session's undo, and never zooms", () => {
    expect(textSizeChord(chord({ key: "_", ctrlKey: true, shiftKey: true }), false)).toBeNull();
    expect(textSizeChord(chord({ key: "-", ctrlKey: true, shiftKey: true }), false)).toBeNull();
  });

  it("Alt is never part of it: AltGr arrives as Ctrl+Alt on Windows", () => {
    expect(textSizeChord(chord({ key: "=", ctrlKey: true, altKey: true }), false)).toBeNull();
  });

  it("on a Mac only ⌘ zooms; Control there stays the session's", () => {
    expect(textSizeChord(chord({ key: "=", metaKey: true }), true)).toBe("larger");
    expect(textSizeChord(chord({ key: "-", metaKey: true }), true)).toBe("smaller");
    expect(textSizeChord(chord({ key: "0", metaKey: true }), true)).toBe("reset");
    expect(textSizeChord(chord({ key: "=", ctrlKey: true }), true)).toBeNull();
    expect(textSizeChord(chord({ key: "=", ctrlKey: true, metaKey: true }), true)).toBeNull();
    expect(textSizeChord(chord({ key: "=", metaKey: true }), false), "⌘ is not Control elsewhere").toBeNull();
  });

  // CHANGED ON PURPOSE (German): the Control key's name comes from the reader's
  // language, so a German keyboard reads Strg, as everywhere else in the deck.
  it("are named for the keyboard they are on", () => {
    expect(textSizeKeysLabel("Ctrl", true)).toBe("⌘+ · ⌘− · ⌘0");
    expect(textSizeKeysLabel("Strg", true), "a Mac keyboard has no Control name to translate").toBe("⌘+ · ⌘− · ⌘0");
    expect(textSizeKeysLabel("Ctrl", false)).toBe("Ctrl++ · Ctrl+− · Ctrl+0");
    expect(textSizeKeysLabel("Strg", false)).toBe("Strg++ · Strg+− · Strg+0");
  });

  it("take the Control key's name from each language: Strg in German, Ctrl in the rest", () => {
    expect(en["board.stage.textKeyCtrl"]).toBe("Ctrl");
    const board = AREA_FILES.filter(f => f.area === "board");
    expect(board.length).toBeGreaterThanOrEqual(10);
    for (const f of board) expect(f.catalog["board.stage.textKeyCtrl"], f.code).toBe(f.code === "de" ? "Strg" : "Ctrl");
  });

  it("are kept from the pane (outcome zoom) after Escape and the release chord, before anything that sends", () => {
    expect(terminalKeyOutcome(chord({ key: "=", ctrlKey: true }), false)).toBe("zoom");
    expect(terminalKeyOutcome(chord({ key: "0", ctrlKey: true }), false)).toBe("zoom");
    expect(terminalKeyOutcome(chord({ key: "=", metaKey: true }), true)).toBe("zoom");
    expect(terminalKeyOutcome(chord({ key: "_", ctrlKey: true, shiftKey: true }), false)).not.toBe("zoom");
    expect(terminalKeyOutcome(chord({ key: "Escape", ctrlKey: true }), false)).toBe("pass");
    expect(terminalKeyOutcome(chord({ key: "x", code: "KeyX", ctrlKey: true, shiftKey: true }), false)).toBe("release");
  });
});

describe("the one value, kept per browser", () => {
  const store = new Map<string, string>();
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  beforeEach(() => {
    store.clear();
    listeners.clear();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
      },
      addEventListener: (type: string, fn: (e: unknown) => void) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)!.add(fn); },
      removeEventListener: (type: string, fn: (e: unknown) => void) => { listeners.get(type)?.delete(fn); },
      dispatchEvent: () => true,
    });
    forgetTerminalTextStep();
  });
  afterEach(() => { vi.unstubAllGlobals(); forgetTerminalTextStep(); });

  it("starts at 100%, and is kept under the agent-dag namespace", () => {
    expect(terminalTextStep()).toBe(100);
    stepTerminalText("larger");
    expect(store.get(TERM_TEXT_SIZE_KEY)).toBe("110");
    expect(TERM_TEXT_SIZE_KEY.startsWith("agent-dag.")).toBe(true);
  });

  it("is read back on the next page", () => {
    store.set(TERM_TEXT_SIZE_KEY, "150");
    expect(terminalTextStep()).toBe(150);
  });

  it("tells every pane that listens, once per change", () => {
    const heard: number[] = [];
    const off = subscribeTerminalText(() => heard.push(terminalTextStep()));
    stepTerminalText("larger");
    stepTerminalText("larger");
    setTerminalTextStep(125);
    stepTerminalText("reset");
    off();
    stepTerminalText("larger");
    expect(heard).toEqual([110, 125, 100]);
  });

  it("follows another tab of the same deck through the storage event", () => {
    const heard: number[] = [];
    const off = subscribeTerminalText(() => heard.push(terminalTextStep()));
    store.set(TERM_TEXT_SIZE_KEY, "175");
    for (const fn of listeners.get("storage") ?? []) fn({ key: TERM_TEXT_SIZE_KEY });
    for (const fn of listeners.get("storage") ?? []) fn({ key: "agent-dag.theme" });
    off();
    expect(heard).toEqual([175]);
    // CHANGED ON PURPOSE (a window with no terminal open still hears another
    // window's size): the window listener stays after the last pane leaves.
    expect(listeners.get("storage")?.size ?? 0, "one window listener, kept for the page's life").toBe(1);
  });
});

describe("the header's Aa", () => {
  const control = readFileSync(fileURLToPath(new URL("../components/terminal/TextSizeControl.tsx", import.meta.url)), "utf8");
  const header = readFileSync(fileURLToPath(new URL("../components/terminal/StageHeader.tsx", import.meta.url)), "utf8");
  const stage = readFileSync(fileURLToPath(new URL("../components/terminal/TerminalStage.tsx", import.meta.url)), "utf8");

  it("leads the header's tools, and is two rows of the ⋯ menu in the takeover", () => {
    const tools = header.slice(header.indexOf('<div className="ts-tools">'));
    expect(tools.indexOf("<TextSizeControl")).toBeGreaterThan(-1);
    expect(tools.indexOf("<TextSizeControl")).toBeLessThan(tools.indexOf("<KeyboardGlyph"));
    expect(header).toContain('id: "text-larger"');
    expect(header).toContain('id: "text-smaller"');
  });

  it("is drawn only while there is a terminal to size: not on the empty pane, a card, or Chat", () => {
    // CHANGED ON PURPOSE (missing folder): a card is `paneless(phase)` now,
    // which is the same cards, and a folder-gone pane only without its frame.
    expect(stage).toContain('textSize={p.show.kind === "empty" || paneless(phase) || chatOn ? undefined');
    expect(stage).toContain("fontSize: fontSizeFor(textStep)");
  });

  it("says the size it is at, and is filled while that is not 100%", () => {
    expect(control).toContain("data-changed={changed || undefined}");
    expect(control).toContain('t("board.stage.textSizeTip", { percent })');
    expect(en["board.stage.textSizeTip"]).toBe("Text size · {percent}");
  });

  it("keeps the focus at either end: aria-disabled, never disabled", () => {
    expect(control).not.toMatch(/\sdisabled=/);
    expect(control.match(/aria-disabled=/g)).toHaveLength(4);
  });

  it("names the keys, so the reader learns they exist", () => {
    // CHANGED ON PURPOSE (German): the chords get the Control key's name from the catalog.
    expect(control).toContain('t("board.stage.textKeys", { keys: unbroken(textSizeKeysLabel(t("board.stage.textKeyCtrl"))) })');
    // The chords as one run, so a narrow line breaks before them, not between them.
    // CHANGED ON PURPOSE: the line also broke after a "+" ("Strg+" / "− · Strg+0"),
    // so a word joiner follows each "+".
    expect(control).toContain('keys.replace(/ /g, "\\u00a0").replace(/\\+/g, "+\\u2060")');
    expect(en["board.stage.textKeys"]).toBe("While you type: {keys}");
  });

  it("has one item for all terminals, after the reset and before the keys line", () => {
    expect(control.indexOf('t("board.stage.textReset"')).toBeLessThan(control.indexOf('t("board.stage.textAll")'));
    expect(control.indexOf('t("board.stage.textAll")')).toBeLessThan(control.indexOf('t("board.stage.textKeys"'));
    expect(control).toContain("aria-disabled={size.allDisabled || undefined}");
    expect(en["board.stage.textAll"]).toBe("Use for all terminals");
  });

  it("sizes the terminal it is in: the header and the keys are keyed by the session", () => {
    expect(stage).toContain("useTerminalTextStepFor(key)");
    expect(stage).toContain("onStep: d => stepTerminalTextFor(key, d)");
    expect(readFileSync(fileURLToPath(new URL("../use-terminal-session.ts", import.meta.url)), "utf8"))
      .toContain("stepTerminalTextFor(subjectKey(subject), direction)");
  });
});

describe("a size for one terminal", () => {
  const store = new Map<string, string>();
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  beforeEach(() => {
    store.clear();
    listeners.clear();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
      },
      addEventListener: (type: string, fn: (e: unknown) => void) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)!.add(fn); },
      removeEventListener: (type: string, fn: (e: unknown) => void) => { listeners.get(type)?.delete(fn); },
      dispatchEvent: () => true,
    });
    forgetTerminalTextStep();
  });
  afterEach(() => { vi.unstubAllGlobals(); forgetTerminalTextStep(); });
  const panes = () => JSON.parse(store.get(TERM_TEXT_SIZE_PANES_KEY) ?? "{}") as Record<string, number>;

  it("is read and written under its own key, apart from the shared one", () => {
    expect(TERM_TEXT_SIZE_PANES_KEY).toBe("agent-dag.term-text-size.panes");
    stepTerminalTextFor("session:a", "larger");
    expect(panes()).toEqual({ "session:a": 110 });
    expect(store.has(TERM_TEXT_SIZE_KEY)).toBe(false);
    forgetTerminalTextStep();
    expect(terminalTextStepFor("session:a"), "read back on the next page").toBe(110);
  });

  it("leaves the other terminals at the shared size, 125% kept without a migration", () => {
    store.set(TERM_TEXT_SIZE_KEY, "125");
    expect(terminalTextStepFor("session:a")).toBe(125);
    stepTerminalTextFor("session:a", "larger");
    expect(terminalTextStepFor("session:a")).toBe(150);
    expect(terminalTextStepFor("session:b")).toBe(125);
    expect(terminalTextStep()).toBe(125);
  });

  it("steps from the shared size when the terminal has none of its own", () => {
    store.set(TERM_TEXT_SIZE_KEY, "125");
    stepTerminalTextFor("session:a", "smaller");
    expect(terminalTextStepFor("session:a")).toBe(110);
  });

  it("puts only this terminal back at 100%", () => {
    store.set(TERM_TEXT_SIZE_KEY, "125");
    stepTerminalTextFor("session:a", "larger");
    stepTerminalTextFor("session:b", "larger");
    stepTerminalTextFor("session:a", "reset");
    expect(terminalTextStepFor("session:a")).toBe(100);
    expect(terminalTextStepFor("session:b")).toBe(150);
    expect(terminalTextStep()).toBe(125);
  });

  it("tells every pane that listens, once per change", () => {
    const heard: number[] = [];
    const off = subscribeTerminalText(() => heard.push(terminalTextStepFor("session:a")));
    stepTerminalTextFor("session:a", "larger");
    stepTerminalTextFor("session:a", "larger");
    setTerminalTextStepFor("session:a", 110);
    off();
    expect(heard).toEqual([110, 125, 110]);
  });

  it("makes this size the shared one and forgets every terminal's own, for all", () => {
    stepTerminalTextFor("session:a", "larger");
    stepTerminalTextFor("session:b", "smaller");
    expect(sizeForAllWouldChange("session:a")).toBe(true);
    const heard: number[] = [];
    const off = subscribeTerminalText(() => heard.push(terminalTextStepFor("session:b")));
    applySizeToAllTerminals("session:a");
    off();
    expect(store.get(TERM_TEXT_SIZE_KEY)).toBe("110");
    expect(panes()).toEqual({});
    expect(terminalTextStepFor("session:b")).toBe(110);
    expect(terminalTextStepFor("session:c")).toBe(110);
    expect(heard.at(-1)).toBe(110);
    expect(sizeForAllWouldChange("session:a"), "nothing left to change").toBe(false);
  });

  it("has nothing to do when the shared size is this one and no terminal has its own", () => {
    expect(sizeForAllWouldChange("session:a")).toBe(false);
    store.set(TERM_TEXT_SIZE_KEY, "125");
    forgetTerminalTextStep();
    expect(sizeForAllWouldChange("session:a")).toBe(false);
    setTerminalTextStepFor("session:a", 125);
    expect(sizeForAllWouldChange("session:a"), "an entry of its own is something to forget").toBe(true);
  });

  it("keeps the last 200 written, dropping the oldest", () => {
    for (let i = 0; i < MAX_PANE_SIZES + 5; i++) setTerminalTextStepFor(`session:${i}`, 150);
    const kept = Object.keys(panes());
    expect(kept).toHaveLength(MAX_PANE_SIZES);
    expect(kept[0]).toBe("session:5");
    expect(kept.at(-1)).toBe(`session:${MAX_PANE_SIZES + 4}`);
    // A terminal sized again is the newest, so it outlives older ones.
    setTerminalTextStepFor("session:5", 175);
    setTerminalTextStepFor("session:new", 175);
    expect(Object.keys(panes())).toContain("session:5");
    expect(Object.keys(panes())).not.toContain("session:6");
  });

  it("reads garbage as no sizes of their own", () => {
    for (const bad of ["not json", "[1,2]", "7", "null", '"x"']) {
      store.set(TERM_TEXT_SIZE_PANES_KEY, bad);
      forgetTerminalTextStep();
      expect(terminalTextStepFor("session:a"), bad).toBe(100);
    }
    store.set(TERM_TEXT_SIZE_PANES_KEY, JSON.stringify({ "session:a": "150", "session:b": 150, "session:c": null, "session:d": 112 }));
    forgetTerminalTextStep();
    expect(terminalTextStepFor("session:a")).toBe(100);
    expect(terminalTextStepFor("session:b")).toBe(150);
    expect(terminalTextStepFor("session:d")).toBe(110);
  });

  it("follows another tab through the storage event", () => {
    const heard: number[] = [];
    const off = subscribeTerminalText(() => heard.push(terminalTextStepFor("session:a")));
    store.set(TERM_TEXT_SIZE_PANES_KEY, JSON.stringify({ "session:a": 175 }));
    for (const fn of listeners.get("storage") ?? []) fn({ key: TERM_TEXT_SIZE_PANES_KEY });
    for (const fn of listeners.get("storage") ?? []) fn({ key: "agent-dag.theme" });
    off();
    expect(heard).toEqual([175]);
  });

  it("hears another window's size with no terminal open here", () => {
    const off = subscribeTerminalText(() => {});
    expect(terminalTextStepFor("session:a")).toBe(100);
    off();
    // Another window sizes the session while none is open here (the Board, or
    // the only session in a window of its own): the event still arrives.
    store.set(TERM_TEXT_SIZE_PANES_KEY, JSON.stringify({ "session:a": 125 }));
    store.set(TERM_TEXT_SIZE_KEY, "110");
    for (const fn of listeners.get("storage") ?? []) fn({ key: TERM_TEXT_SIZE_PANES_KEY });
    for (const fn of listeners.get("storage") ?? []) fn({ key: TERM_TEXT_SIZE_KEY });
    expect(terminalTextStepFor("session:a")).toBe(125);
    expect(terminalTextStepFor("session:b")).toBe(110);
  });

  it("listens from the first read, before any terminal subscribes", () => {
    expect(terminalTextStepFor("session:a")).toBe(100);
    expect(listeners.get("storage")?.size ?? 0).toBe(1);
    store.set(TERM_TEXT_SIZE_PANES_KEY, JSON.stringify({ "session:a": 150 }));
    for (const fn of listeners.get("storage") ?? []) fn({ key: TERM_TEXT_SIZE_PANES_KEY });
    expect(terminalTextStepFor("session:a")).toBe(150);
  });

  it("keeps a size set here where the browser stores nothing", () => {
    vi.stubGlobal("window", {
      localStorage: { getItem: () => null, setItem: () => { throw new Error("quota"); } },
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
    });
    forgetTerminalTextStep();
    stepTerminalTextFor("session:a", "larger");
    expect(terminalTextStepFor("session:a")).toBe(110);
    stepTerminalTextFor("session:a", "larger");
    expect(terminalTextStepFor("session:a")).toBe(125);
  });
});
