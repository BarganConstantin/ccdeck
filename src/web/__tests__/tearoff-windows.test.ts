// A Workspace pane moved out into a window of its own: which
// window a page is, what the windows say to one another, what a claim leaves in
// a split, and what a window that is gone gives back.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { StageTarget } from "../stage-shell";
import {
  MAX_DETACHED, WINDOWS_KEY, addWindow, detachedUrl, isDetachedWindow, newWindowId, parseRegistry, parseWindowId, readRegistry, registryIds,
  removeWindow, setWindowIdForTests, splitKeyFor, windowId, writeRegistry, MAIN_SPLIT_KEY,
} from "../window-role";
import { CENSUS_WAIT_MS, RELOAD_GRACE_MS, claimWins, joinWindows, parseMessage, type WindowChannelLike } from "../window-channel";
import { detachedMayWrite, guardedStore } from "../detached-writes";
import { addSessionsAsTabs, claimedSessions, detachedSplit, isMovable, movableTabs, removeSessions } from "../split-windows";
import { canOpenAnother, deadWindows, detachedStartup, heldBy, orphanSplitKeys, splitKeyWindow, takeWindows, type DockIo } from "../window-dock";
import { computeHolds, resetHoldsForTests, setHolds, windowHolding } from "../window-holds";
import {
  MAX_TABS, SPLIT_KEY, heldId, insertPane, targetOfHeld, loadSplit, paneIds, paneSessions, paneTabs, parseSplit, saveSplit, serializeSplit, singleSplit, withFocusedTarget,
  type SplitState,
} from "../workspace-split";
import { isDetachChord, detachChordLabel, terminalKeyOutcome } from "../terminal-keys";
import { readView, writeView } from "../use-view";
import { noteFeature } from "../feature-use";
import {
  EXIT_EDGE_PX, EXIT_SETTLE_MS, FOREIGN_DRAG_ID, MOVE_DRAG, PANE_DRAG, SESSION_DRAG, beginDrag, canDragOut, clientPoint, createExitWatch, currentDrag, endDrag,
  finishDrag, foreignDrag, isMoveDrag, isOurDrag, onDragOut, parseMovePayload, pointerOutsideWindow, windowPlaceUnknown, type Dragged,
} from "../split-drag";

const src = (name: string) => readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), "utf8");
const S = (id: string): StageTarget => ({ kind: "session", id });
const withTabs = (ids: string[], shown = ids[0]!): SplitState => {
  let s = singleSplit();
  for (const id of ids) s = withFocusedTarget(s, S(id));
  return withFocusedTarget(s, S(shown));
};
/** Two panes: p0 holds a, b; p1 holds c. */
function twoPanes(): SplitState {
  const s = withTabs(["a", "b"], "a");
  return insertPane(s, "p0", "right", S("c"))!.state;
}

afterEach(() => { setWindowIdForTests(null); resetHoldsForTests(); vi.unstubAllGlobals(); });

describe("which window this page is", () => {
  it("reads the id from the hash, alone or among other parts", () => {
    expect(parseWindowId("#window=w-abc123")).toBe("w-abc123");
    expect(parseWindowId("#x=1&window=w-zz9900aa")).toBe("w-zz9900aa");
    expect(parseWindowId("")).toBeNull();
    expect(parseWindowId("#window=main")).toBeNull();
    expect(parseWindowId("#window=w-ab")).toBeNull();
    expect(parseWindowId("#window=w-ABCDEF")).toBeNull();
    expect(parseWindowId("#window=w-abcdefghijklm")).toBeNull();
  });

  it("is the main window with no id, and keeps the layout key every version kept", () => {
    expect(isDetachedWindow()).toBe(false);
    expect(windowId()).toBe("main");
    expect(splitKeyFor()).toBe("agent-dag.workspace.split");
    expect(SPLIT_KEY).toBe(MAIN_SPLIT_KEY);
    setWindowIdForTests("w-abc123");
    expect(isDetachedWindow()).toBe(true);
    expect(windowId()).toBe("w-abc123");
    expect(splitKeyFor()).toBe("agent-dag.workspace.split.w-abc123");
  });

  it("makes ids that match, and never one that is taken", () => {
    const taken = new Set<string>();
    for (let i = 0; i < 50; i++) { const id = newWindowId(taken); expect(id).toMatch(/^w-[a-z0-9]{6,12}$/); taken.add(id); }
    // The first draw lands on a taken id (all "a"), the next does not.
    let n = 0;
    const draws = () => (n++ < 8 ? 0 : 0.5);
    expect(newWindowId(["w-aaaaaaaa"], draws)).not.toBe("w-aaaaaaaa");
    expect(detachedUrl("w-abc123", "http://127.0.0.1:4317")).toBe("http://127.0.0.1:4317/#window=w-abc123");
    expect(MAX_DETACHED).toBe(3);
  });

  it("never shows Workspace as a choice and never writes the browser's", () => {
    const writes: string[] = [];
    expect(readView(() => "board")).toBe("board");
    setWindowIdForTests("w-abc123");
    expect(readView(() => "board")).toBe("workspace");
    writeView("board", (k, v) => writes.push(`${k}=${v}`));
    expect(writes).toEqual([]);
    setWindowIdForTests(null);
    writeView("board", (k, v) => writes.push(`${k}=${v}`));
    expect(writes).toEqual(["agent-dag.view=board"]);
  });
});

describe("the registry of detached windows", () => {
  it("adds, removes and reads back what it wrote", () => {
    let reg = addWindow(parseRegistry(null), "w-aaaaaa", 5);
    reg = addWindow(reg, "w-bbbbbb", 6);
    reg = addWindow(reg, "w-aaaaaa", 7);
    expect(reg.windows).toEqual([{ id: "w-bbbbbb", at: 6 }, { id: "w-aaaaaa", at: 7 }]);
    expect(registryIds(removeWindow(reg, "w-bbbbbb"))).toEqual(["w-aaaaaa"]);
    expect(addWindow(reg, "not an id", 1)).toBe(reg);
    const store = new Map<string, string>();
    writeRegistry(reg, (k, v) => store.set(k, v), k => store.delete(k));
    expect(registryIds(readRegistry(k => store.get(k) ?? null))).toEqual(["w-bbbbbb", "w-aaaaaa"]);
    writeRegistry({ v: 1, windows: [] }, (k, v) => store.set(k, v), k => store.delete(k));
    expect(store.has(WINDOWS_KEY)).toBe(false);
  });

  it("drops what it cannot read: bad json, other versions, bad ids, twins", () => {
    expect(parseRegistry("{").windows).toEqual([]);
    expect(parseRegistry(JSON.stringify({ v: 2, windows: [{ id: "w-aaaaaa", at: 1 }] })).windows).toEqual([]);
    expect(parseRegistry(JSON.stringify({ v: 1, windows: [{ id: "w-aaaaaa", at: 1 }, { id: "w-aaaaaa", at: 2 }, { id: "bad", at: 3 }, null] })).windows)
      .toEqual([{ id: "w-aaaaaa", at: 1 }]);
  });
});

/** An in-memory BroadcastChannel hub: every channel hears the others' posts, never its own. */
function hub() {
  const members = new Set<Fake>();
  class Fake implements WindowChannelLike {
    listeners = new Set<(e: { data: unknown }) => void>();
    constructor() { members.add(this); }
    postMessage(msg: unknown) { for (const m of [...members]) if (m !== this) for (const l of [...m.listeners]) l({ data: msg }); }
    addEventListener(_: "message", fn: (e: { data: unknown }) => void) { this.listeners.add(fn); }
    removeEventListener(_: "message", fn: (e: { data: unknown }) => void) { this.listeners.delete(fn); }
    close() { members.delete(this); }
  }
  return () => new Fake();
}
const now = (fn: () => void) => { fn(); };

describe("what the windows say to one another", () => {
  it("reads only messages of ours", () => {
    expect(parseMessage({ v: 1, from: "main", kind: "claim", sessions: ["a"], at: 7 })).toEqual({ v: 1, from: "main", kind: "claim", sessions: ["a"], at: 7 });
    expect(parseMessage({ v: 1, from: "main", kind: "claim", sessions: ["a"] })).toMatchObject({ at: 0 });
    expect(parseMessage({ v: 1, from: "w-aaaaaa", kind: "leaving", intent: "back" })).toMatchObject({ kind: "leaving", intent: "back" });
    expect(parseMessage({ v: 1, from: "w-aaaaaa", kind: "leaving", intent: "bye" })).toBeNull();
    expect(parseMessage({ v: 1, from: "main", kind: "claim", sessions: [1] })).toBeNull();
    expect(parseMessage({ v: 2, from: "main", kind: "hello" })).toBeNull();
    expect(parseMessage({ v: 1, kind: "hello" })).toBeNull();
    expect(parseMessage({ v: 1, from: "main", kind: "focus" })).toBeNull();
    expect(parseMessage(null)).toBeNull();
  });

  it("delivers a claim to the others and never to its sender", () => {
    const channel = hub();
    const main = joinWindows(channel(), "main");
    const other = joinWindows(channel(), "w-aaaaaa");
    const heardMain: string[] = [], heardOther: string[] = [];
    main.on(m => heardMain.push(m.kind));
    other.on(m => heardOther.push(`${m.kind}:${m.from}`));
    main.post({ kind: "claim", sessions: ["a"], at: 1 });
    other.post({ kind: "hello" });
    expect(heardOther).toEqual(["claim:main"]);
    expect(heardMain).toEqual(["hello"]);
  });

  it("asks who is there and hears the other windows, not itself", async () => {
    const channel = hub();
    joinWindows(channel(), "w-aaaaaa");
    joinWindows(channel(), "w-bbbbbb");
    const main = joinWindows(channel(), "main");
    expect((await main.census(600, now)).sort()).toEqual(["w-aaaaaa", "w-bbbbbb"]);
  });

  it("finds nobody where a window has closed", async () => {
    const channel = hub();
    const gone = joinWindows(channel(), "w-aaaaaa");
    const main = joinWindows(channel(), "main");
    gone.leave();
    expect(await main.census(600, now)).toEqual([]);
  });
});

describe("what a claim leaves in a split", () => {
  it("takes the tabs out and keeps the sessions of the rest", () => {
    const done = removeSessions(twoPanes(), ["a"], null);
    expect(done.removed).toEqual(["a"]);
    expect(paneTabs(done.state, "p0", null).map(t => t.kind === "session" && t.id)).toEqual(["b"]);
    expect(done.state.targets.p0).toEqual(S("b"));
    expect(paneSessions(done.state, null)).toEqual(["b", "c"]);
  });

  it("closes a pane left with no tab, and the keys go to its neighbour", () => {
    const done = removeSessions(twoPanes(), ["c"], null);
    expect(paneIds(done.state.root)).toEqual(["p0"]);
    expect(done.state.focused).toBe("p0");
  });

  it("empties the last pane instead of removing it", () => {
    const done = removeSessions(withTabs(["a", "b"]), ["a", "b"], null);
    expect(paneIds(done.state.root)).toEqual(["p0"]);
    expect(done.state.targets.p0).toEqual({ kind: "empty" });
    expect(paneTabs(done.state, "p0", null)).toEqual([]);
    expect(claimedSessions(done.state, null)).toEqual([]);
  });

  it("reads what the pane in focus shows from the shell's target", () => {
    const s = twoPanes();
    const done = removeSessions(s, ["b"], S("b"));
    expect(done.removed).toEqual(["b"]);
    expect(done.state.targets.p0).toEqual(S("a"));
  });

  it("is the same state, and says nothing, for sessions it does not hold", () => {
    const s = twoPanes();
    const done = removeSessions(s, ["zzz"], null);
    expect(done.state).toBe(s);
    expect(done.removed).toEqual([]);
  });
});

describe("what a window that is gone gives back", () => {
  it("adds sessions as tabs at the end of the focused pane", () => {
    const out = addSessionsAsTabs(withTabs(["a"]), ["x", "y"], null);
    expect(out.added).toEqual(["x", "y"]);
    expect(paneSessions(out.state, null)).toEqual(["a", "x", "y"]);
    expect(out.shows).toBeNull();
  });

  it("holds the cap: past 8 tabs the rest are overflow and stay in the list only", () => {
    const six = withTabs(["t1", "t2", "t3", "t4", "t5", "t6"]);
    const out = addSessionsAsTabs(six, ["d1", "d2", "d3", "d4", "d5"], null);
    expect(out.added).toEqual(["d1", "d2"]);
    expect(out.overflow).toEqual(["d3", "d4", "d5"]);
    expect(paneTabs(out.state, "p0", null)).toHaveLength(MAX_TABS);
    expect(addSessionsAsTabs(out.state, ["d3"], null).added).toEqual([]);
  });

  it("skips a session a pane holds already, and counts it neither way", () => {
    const out = addSessionsAsTabs(twoPanes(), ["c", "x"], null);
    expect(out.added).toEqual(["x"]);
    expect(out.overflow).toEqual([]);
  });

  it("shows the first one in a focused pane that showed nothing", () => {
    const out = addSessionsAsTabs(singleSplit(), ["x", "y"], null);
    expect(out.shows).toEqual(S("x"));
    expect(out.state.targets.p0).toEqual(S("x"));
  });

  it("takes each window's sessions in order, each once, and forgets the window FIRST", () => {
    const keptA = serializeSplit(withTabs(["a", "b"]), null, true)!;
    const keptB = serializeSplit(withTabs(["b", "c"]), null, true)!;
    const store = new Map<string, string>([[splitKeyFor("w-aaaaaa"), keptA], [splitKeyFor("w-bbbbbb"), keptB]]);
    const log: string[] = [];
    const io: DockIo = {
      read: k => store.get(k) ?? null,
      remove: k => { log.push(`remove ${k}`); store.delete(k); },
      registry: () => [],
      unregister: id => log.push(`unregister ${id}`),
    };
    expect(takeWindows(["w-aaaaaa", "w-bbbbbb"], io)).toEqual(["a", "b", "c"]);
    expect(log).toEqual([
      `remove ${splitKeyFor("w-aaaaaa")}`, "unregister w-aaaaaa",
      `remove ${splitKeyFor("w-bbbbbb")}`, "unregister w-bbbbbb",
    ]);
    // A second main window, a moment later, finds nothing to take.
    expect(takeWindows(["w-aaaaaa", "w-bbbbbb"], io)).toEqual([]);
  });

  it("gives a session of another machine back like any other, as a tab with its row id", () => {
    const remote = "remote:dev1:abc";
    const kept = serializeSplit(detachedSplit([S(remote), S("a")], S(remote)), null, true)!;
    const store = new Map<string, string>([[splitKeyFor("w-aaaaaa"), kept]]);
    const io: DockIo = { read: k => store.get(k) ?? null, remove: k => { store.delete(k); }, registry: () => [], unregister: () => {} };
    // The main window reads what the live window holds, to let go of it...
    expect(heldBy(["w-aaaaaa"], io).get("w-aaaaaa")).toEqual([remote, "a"]);
    // ...and takes it back once the window is gone.
    const back = takeWindows(["w-aaaaaa"], io);
    expect(back).toEqual([remote, "a"]);
    const out = addSessionsAsTabs(withTabs(["b"]), back, null);
    expect(out.added).toEqual([remote, "a"]);
    expect(paneTabs(out.state, out.state.focused, null).map(heldId)).toEqual(["b", remote, "a"]);
    // A claim of it lets the other window's tab go, and nothing else.
    const gone = removeSessions(out.state, [remote], null);
    expect(gone.removed).toEqual([remote]);
    expect(paneSessions(gone.state, null)).toEqual(["b", "a"]);
  });

  it("forgets a window whose layout is gone, with nothing to give back", () => {
    const log: string[] = [];
    const io: DockIo = { read: () => null, remove: k => log.push(k), registry: () => [], unregister: id => log.push(id) };
    expect(takeWindows(["w-aaaaaa"], io)).toEqual([]);
    expect(log).toEqual([splitKeyFor("w-aaaaaa"), "w-aaaaaa"]);
  });

  it("finds the dead among the registered, never the main window", () => {
    expect(deadWindows(["w-aaaaaa", "w-bbbbbb", "w-cccccc"], new Set(["w-bbbbbb"]))).toEqual(["w-aaaaaa", "w-cccccc"]);
    expect(deadWindows(["main", "w-aaaaaa"], new Set())).toEqual(["w-aaaaaa"]);
  });

  it("reads what the live windows hold without touching it", () => {
    const store = new Map([[splitKeyFor("w-aaaaaa"), serializeSplit(withTabs(["a"]), null, true)!]]);
    const read = (k: string) => store.get(k) ?? null;
    expect([...heldBy(["w-aaaaaa", "w-bbbbbb"], { read })]).toEqual([["w-aaaaaa", ["a"]], ["w-bbbbbb", []]]);
    expect(store.size).toBe(1);
  });

  it("counts the cap from the registered windows", () => {
    expect(canOpenAnother(["w-aaaaaa", "w-bbbbbb"])).toBe(true);
    expect(canOpenAnother(["w-aaaaaa", "w-bbbbbb", "w-cccccc"])).toBe(false);
  });
});

describe("a detached window's own layout", () => {
  it("is kept at one pane and one tab, as every window's is (saveSplit asks for it)", () => {
    const one = detachedSplit([S("a")]);
    expect(serializeSplit(one, null)).toBeNull();
    const raw = serializeSplit(one, null, true)!;
    expect(parseSplit(raw)).toBeNull();
    const back = parseSplit(raw, true)!;
    expect(paneSessions(back, null)).toEqual(["a"]);
    expect(back.focused).toBe("p0");
  });

  it("keeps nothing for a window with no tab", () => {
    expect(serializeSplit(singleSplit(), null, true)).toBeNull();
  });

  it("shows the tab it was handed, else the first", () => {
    expect(detachedSplit([S("a"), S("b")], S("b")).targets.p0).toEqual(S("b"));
    expect(detachedSplit([S("a"), S("b")], S("zz")).targets.p0).toEqual(S("a"));
  });

  it("is saved and loaded under its own key, the main window's under the old one", () => {
    const store = new Map<string, string>();
    const write = (k: string, v: string) => store.set(k, v);
    const remove = (k: string) => store.delete(k);
    setWindowIdForTests("w-abc123");
    saveSplit(detachedSplit([S("a")]), null, write, remove);
    expect([...store.keys()]).toEqual(["agent-dag.workspace.split.w-abc123"]);
    expect(paneSessions(loadSplit(k => store.get(k) ?? null)!, null)).toEqual(["a"]);
    setWindowIdForTests(null);
    expect(loadSplit(k => store.get(k) ?? null)).toBeNull();
    saveSplit(twoPanes(), null, write, remove);
    expect(store.has(SPLIT_KEY)).toBe(true);
  });

  it("moves sessions of this deck, of other devices and plain terminals: an agent's launch and a saved session stay", () => {
    expect(isMovable(S("a"))).toBe(true);
    expect(isMovable({ kind: "session", id: "remote:dev:s1" })).toBe(true);
    expect(isMovable({ kind: "session", id: "remote:dev:s1", history: { id: "remote:dev:s1" } as never })).toBe(false);
    // A pane with a remote tab among local ones moves whole.
    expect(movableTabs(withTabs(["a", "remote:dev:s1"], "remote:dev:s1"), "p0", null)).toHaveLength(2);
    expect(isMovable({ kind: "launch", agent: "shell", cwd: "/w", key: "launch-x" })).toBe(true);
    expect(isMovable({ kind: "launch", agent: "shell", cwd: "", key: "launch-x" })).toBe(false);
    expect(isMovable({ kind: "launch", agent: "shell", cwd: "/w", key: "bad key" })).toBe(false);
    expect(isMovable({ kind: "launch", agent: "claude", cwd: "/w", key: "launch-y" })).toBe(false);
    expect(movableTabs(twoPanes(), "p0", null)).toHaveLength(2);
    const shell: StageTarget = { kind: "launch", agent: "shell", cwd: "/w", key: "launch-x" };
    expect(movableTabs(withFocusedTarget(twoPanes(), shell), "p0", null)).toHaveLength(3);
    const starting: StageTarget = { kind: "launch", agent: "claude", cwd: "/w", key: "launch-y" };
    expect(movableTabs(withFocusedTarget(twoPanes(), starting), "p0", null)).toBeNull();
    expect(movableTabs(twoPanes(), "p9", null)).toBeNull();
  });

  it("claims, removes, adds and keeps a plain terminal by its held id", () => {
    const shell: StageTarget = { kind: "launch", agent: "shell", cwd: "/w/proj", key: "launch-x1" };
    const id = heldId(shell)!;
    expect(id).toBe("sh:launch-x1:/w/proj");
    expect(heldId(S("a"))).toBe("a");
    expect(heldId({ kind: "launch", agent: "codex", cwd: "/w", key: "launch-y" })).toBeNull();
    const split = withFocusedTarget(withTabs(["a", "b"], "a"), shell);
    expect(claimedSessions(split, shell)).toEqual(["a", "b", id]);
    // Out of the first window...
    const out = removeSessions(split, [id], shell);
    expect(out.removed).toEqual([id]);
    expect(claimedSessions(out.state, null)).toEqual(["a", "b"]);
    // ...into a detached one, which keeps it across a reload.
    const win = detachedSplit([shell], shell);
    const raw = serializeSplit(win, null, true)!;
    expect(claimedSessions(parseSplit(raw, true)!, null)).toEqual([id]);
    expect(detachedStartup(raw, "w-abc123")).toBe("keep");
    // And back, once, as a tab with the same key and folder.
    const back = addSessionsAsTabs(out.state, [id, id, "sh:bad"], null);
    expect(back.added).toEqual([id]);
    expect(paneTabs(back.state, back.state.focused, null).at(-1)).toEqual(shell);
    expect(targetOfHeld("sh:bad")).toBeNull();
    // A tab drag carries it to another window.
    expect(parseMovePayload(JSON.stringify({ v: 1, from: "w-abc123", sessions: [id], pane: false }))?.sessions).toEqual([id]);
  });

  it("says a claim of a terminal in the message every window already reads", () => {
    const id = "sh:launch-x1:/w/proj";
    expect(parseMessage({ v: 1, from: "w-abc123", kind: "claim", sessions: [id, "a"], at: 5 })).toEqual({ v: 1, from: "w-abc123", kind: "claim", sessions: [id, "a"], at: 5 });
  });
});

describe("which window holds which session", () => {
  it("keeps the first window's claim and tells the watchers once", () => {
    const holds = computeHolds(["w-aaaaaa", "w-bbbbbb"], id => (id === "w-aaaaaa" ? ["a", "b"] : ["b", "c"]));
    expect(Object.fromEntries(holds)).toEqual({ a: "w-aaaaaa", b: "w-aaaaaa", c: "w-bbbbbb" });
    setHolds(holds);
    expect(windowHolding("c")).toBe("w-bbbbbb");
    expect(windowHolding("zz")).toBeNull();
    setHolds(new Map());
    expect(windowHolding("c")).toBeNull();
  });
});

describe("Ctrl + Shift + O", () => {
  const key = (over: object) => ({ key: "o", code: "KeyO", ctrlKey: true, shiftKey: true, altKey: false, metaKey: false, ...over });
  it("is the chord, by letter or by position, and nothing else", () => {
    expect(isDetachChord(key({}))).toBe(true);
    expect(isDetachChord(key({ key: "O" }))).toBe(true);
    expect(isDetachChord(key({ key: "щ", code: "KeyO" }))).toBe(true);
    expect(isDetachChord(key({ shiftKey: false }))).toBe(false);
    expect(isDetachChord(key({ altKey: true }))).toBe(false);
    expect(isDetachChord(key({ key: "x", code: "KeyX" }))).toBe(false);
    expect(detachChordLabel("MacIntel")).toBe("⌃⇧O");
    expect(detachChordLabel("Linux x86_64")).toBe("Ctrl+Shift+O");
  });

  it("is kept from the session, like the release chord", () => {
    expect(terminalKeyOutcome(key({}) as never, false)).toBe("view");
  });
});

describe("a detached window is quiet", () => {
  it("sends no feature note", () => {
    const beacon = vi.fn(() => true);
    vi.stubGlobal("navigator", { sendBeacon: beacon });
    setWindowIdForTests("w-abc123");
    noteFeature("workspace");
    expect(beacon).not.toHaveBeenCalled();
    setWindowIdForTests(null);
    noteFeature("workspace-split");
    expect(beacon).toHaveBeenCalledTimes(1);
  });

  it("is gated inside the hooks that notify, sound, report, show dialogs and ask", () => {
    expect(src("use-os-notifications.ts")).toMatch(/isDetachedWindow\(\) \|\| typeof Notification === "undefined"/);
    expect(src("use-chime-player.ts")).toMatch(/if \(isDetachedWindow\(\)\) return;\s*const player = createChimePlayer/);
    expect(src("use-presence-beacon.ts")).toMatch(/if \(isDetachedWindow\(\)\) return;/);
    expect(src("report-errors.ts")).toContain("if (isDetachedWindow() || !isOn() ||");
    expect(src("use-welcome-and-notes.ts")).toMatch(/if \(isDetachedWindow\(\)\) return;\s*if \(releaseNotesDecidedRef\.current\) return;/);
    expect(src("use-rating-ask.ts")).toMatch(/if \(isDetachedWindow\(\)\) return;/);
    expect(src("use-tab-ambient.ts")).toMatch(/if \(isDetachedWindow\(\)\) return;/);
  });

  it("leaves Quick open, Settings, the board's keys and the view chord to the main window", () => {
    const keys = src("use-deck-shortcuts.ts");
    expect(keys).toMatch(/if \(isQuickOpenChord\(e, isApplePlatform\(platformName\(\)\)\)\) \{\s*if \(isDetachedWindow\(\)\) return;/);
    expect(keys).toContain("isDetachedWindow() || isTypingTarget(target)");
    expect(keys).toContain("if (!taps.up(e, Date.now()) || isDetachedWindow()) return;");
    expect(keys).toMatch(/if \(isDetachedWindow\(\)\) \{\s*if \(detachedPaneKey\(/);
    const app = src("App.tsx");
    expect(app).toMatch(/if \(isDetachedWindow\(\)\) return;\s*runSwitch\(/);
    expect(app).toContain('data-detached={isDetachedWindow() ? "" : undefined}');
  });
});

// ── drag between windows ─────────────────────────────────────────────────────

describe("a drag from another window", () => {
  const payload = (over: object = {}) => JSON.stringify({ v: 1, from: "w-aaaaaa", sessions: ["a", "b"], pane: true, ...over });

  it("reads the payload, and nothing that is not one", () => {
    expect(parseMovePayload(payload())).toEqual({ v: 1, from: "w-aaaaaa", sessions: ["a", "b"], pane: true });
    expect(parseMovePayload(payload({ sessions: ["a", "a", "b"] }))!.sessions).toEqual(["a", "b"]);
    expect(parseMovePayload(payload({ sessions: Array.from({ length: 20 }, (_, i) => `s${i}`) }))!.sessions).toHaveLength(8);
    expect(parseMovePayload(payload({ v: 2 }))).toBeNull();
    expect(parseMovePayload(payload({ sessions: [1] }))).toBeNull();
    expect(parseMovePayload(payload({ sessions: [""] }))).toBeNull();
    expect(parseMovePayload(payload({ pane: "yes" }))).toBeNull();
    expect(parseMovePayload("{")).toBeNull();
    expect(parseMovePayload(null)).toBeNull();
  });

  it("is ours by its type, with the page's own drag empty", () => {
    expect(isOurDrag([MOVE_DRAG])).toBe(true);
    expect(isOurDrag(["text/plain", "Files"])).toBe(false);
    expect(isMoveDrag(["Files", MOVE_DRAG])).toBe(true);
    expect(currentDrag()).toBeNull();
    expect(foreignDrag([MOVE_DRAG], "this terminal")).toEqual({ kind: "session", id: FOREIGN_DRAG_ID, name: "this terminal" });
    expect(foreignDrag([SESSION_DRAG], "x")).toBeNull();
  });

  it("is never foreign to the window it started in", () => {
    const dt = { setData: vi.fn(), effectAllowed: "" };
    beginDrag({ dataTransfer: dt }, { kind: "pane", id: "p1", name: "api", sessions: ["a", "b"] }, undefined);
    expect(foreignDrag([MOVE_DRAG], "x")).toBeNull();
    expect(dt.setData).toHaveBeenCalledWith(PANE_DRAG, "p1");
    expect(JSON.parse(dt.setData.mock.calls.find(c => c[0] === MOVE_DRAG)![1] as string)).toEqual({ v: 1, from: "main", sessions: ["a", "b"], pane: true });
    endDrag();
    const one = { setData: vi.fn(), effectAllowed: "" };
    beginDrag({ dataTransfer: one }, { kind: "session", id: "s9", name: "n", fromTab: true }, undefined);
    expect(JSON.parse(one.setData.mock.calls.find(c => c[0] === MOVE_DRAG)![1] as string)).toMatchObject({ sessions: ["s9"], pane: false });
    endDrag();
    const sh = { setData: vi.fn(), effectAllowed: "" };
    beginDrag({ dataTransfer: sh }, { kind: "shell", id: "sh:launch-x1:/w", name: "w" }, undefined);
    expect(JSON.parse(sh.setData.mock.calls.find(c => c[0] === MOVE_DRAG)![1] as string)).toMatchObject({ sessions: ["sh:launch-x1:/w"], pane: false });
    endDrag();
  });
});

describe("a drag let go outside the window", () => {
  const win = { screenX: 100, screenY: 50, outerWidth: 1000, outerHeight: 700 };

  it("tells outside from inside, and no answer from an answer", () => {
    expect(pointerOutsideWindow({ x: 500, y: 300 }, win)).toBe(false);
    expect(pointerOutsideWindow({ x: 1100, y: 300 }, win)).toBe(false);
    expect(pointerOutsideWindow({ x: 1101, y: 300 }, win)).toBe(true);
    expect(pointerOutsideWindow({ x: 99, y: 300 }, win)).toBe(true);
    expect(pointerOutsideWindow({ x: 500, y: 751 }, win)).toBe(true);
    expect(pointerOutsideWindow({ x: 500, y: 49 }, win)).toBe(true);
    expect(pointerOutsideWindow({ x: 0, y: 0 }, win)).toBe(false);
  });

  it("is for Chromium's browsers and the desktop app", () => {
    expect(canDragOut({ userAgentData: { brands: [{ brand: "Not A;Brand" }, { brand: "Chromium" }, { brand: "Brave" }] } })).toBe(true);
    expect(canDragOut({ userAgent: "Mozilla/5.0 Electron ccdeck-desktop/4.11.0" })).toBe(true);
    expect(canDragOut({ userAgent: "Mozilla/5.0 Firefox/130.0" })).toBe(false);
    expect(canDragOut({ userAgent: "Mozilla/5.0 Safari/605.1.15" })).toBe(false);
    expect(canDragOut(undefined)).toBe(false);
  });

  function drag(dragged: Dragged, end: { dropEffect?: string; screenX: number; screenY: number }) {
    const heard: [Dragged, { x: number; y: number }][] = [];
    const off = onDragOut((d, at) => heard.push([d, at]));
    beginDrag({ dataTransfer: { setData: () => {}, effectAllowed: "" } }, dragged, undefined);
    finishDrag({ dataTransfer: { dropEffect: end.dropEffect ?? "none" }, screenX: end.screenX, screenY: end.screenY }, win);
    off();
    return heard;
  }

  it("leaves a tab or a pane for a window of its own, at the point it ended", () => {
    const tab: Dragged = { kind: "session", id: "s1", name: "n", fromTab: true };
    expect(drag(tab, { screenX: 1500, screenY: 400 })).toEqual([[tab, { x: 1500, y: 400 }]]);
    const pane: Dragged = { kind: "pane", id: "p1", name: "n", sessions: ["a"] };
    expect(drag(pane, { screenX: 20, screenY: 400 })).toEqual([[pane, { x: 20, y: 400 }]]);
    const shell: Dragged = { kind: "shell", id: "sh:launch-x1:/w", name: "w", fromTab: true };
    expect(drag(shell, { screenX: 1500, screenY: 400 })).toEqual([[shell, { x: 1500, y: 400 }]]);
    expect(currentDrag()).toBeNull();
  });

  it("does nothing when something took the drop, when it ended inside, or without a point", () => {
    const tab: Dragged = { kind: "session", id: "s1", name: "n", fromTab: true };
    expect(drag(tab, { dropEffect: "move", screenX: 1500, screenY: 400 })).toEqual([]);
    expect(drag(tab, { screenX: 500, screenY: 400 })).toEqual([]);
    expect(drag(tab, { screenX: 0, screenY: 0 })).toEqual([]);
  });

  it("does nothing for a row of the list, which does not leave", () => {
    expect(drag({ kind: "session", id: "s1", name: "n" }, { screenX: 1500, screenY: 400 })).toEqual([]);
  });
});

describe("a drag let go outside a window that does not know its place (Wayland)", () => {
  // Wayland gives the page no window position (screenX/Y 0), and the dragend
  // carries the last point seen inside the window: here the rail at the right
  // edge, where a tab crossed onto the second monitor.
  const win = { screenX: 0, screenY: 0, outerWidth: 1280, outerHeight: 768 };
  const view = () => ({ width: 1280, height: 768 });
  const edge = { x: 1269, y: 70 };

  function watch() {
    let t = 1000;
    const w = createExitWatch(view, () => t);
    return { w, at: (ms: number) => { t = ms; } };
  }

  it("tells a window with no place from one that has one", () => {
    expect(windowPlaceUnknown(win)).toBe(true);
    expect(windowPlaceUnknown({ screenX: 100, screenY: 50 })).toBe(false);
    expect(windowPlaceUnknown({ screenX: 0, screenY: 50 })).toBe(false);
  });

  it("counts a drag out once it left across an edge and stayed out a moment", () => {
    const { w, at } = watch();
    w.over(edge.x, edge.y);
    at(1000); w.leave(null);
    at(1000 + EXIT_SETTLE_MS - 1);
    expect(w.out()).toBe(false);
    at(1000 + EXIT_SETTLE_MS);
    expect(w.out()).toBe(true);
    for (const [x, y] of [[EXIT_EDGE_PX - 1, 400], [640, EXIT_EDGE_PX - 1], [640, 768 - EXIT_EDGE_PX + 1]]) {
      const o = watch();
      o.w.over(x!, y!); o.w.leave(null); o.at(2000);
      expect(o.w.out()).toBe(true);
    }
  });

  it("does not count a drag that left from the middle, came back, only crossed an element, or never was seen", () => {
    const middle = watch();
    middle.w.over(640, 400); middle.w.leave(null); middle.at(5000);
    expect(middle.w.out()).toBe(false);

    const back = watch();
    back.w.over(edge.x, edge.y); back.w.leave(null); back.w.over(1200, 70); back.at(5000);
    expect(back.w.out()).toBe(false);

    const inner = watch();
    inner.w.over(edge.x, edge.y); inner.w.leave({} as EventTarget); inner.at(5000);
    expect(inner.w.out()).toBe(false);

    const unseen = watch();
    unseen.w.leave(null); unseen.at(5000);
    expect(unseen.w.out()).toBe(false);

    const reset = watch();
    reset.w.over(edge.x, edge.y); reset.w.leave(null); reset.w.reset(); reset.at(5000);
    expect(reset.w.out()).toBe(false);
  });

  it("trusts a dragend point outside the page: a maximized window let go over the browser's bar", () => {
    const { w, at } = watch();
    w.over(640, 20); w.leave(null); at(5000);
    // Wayland: the end carries the last point seen inside the page.
    expect(w.out({ x: 640, y: 20 })).toBe(true);
    expect(w.out({ x: 1280, y: 768 })).toBe(true);
    // X11, Windows: a real point above the page (tab strip, toolbar) or beside it.
    expect(w.out({ x: 640, y: -40 })).toBe(false);
    expect(w.out({ x: 1281, y: 400 })).toBe(false);
    expect(clientPoint({ clientX: 640, clientY: -40 })).toEqual({ x: 640, y: -40 });
    expect(clientPoint({})).toBeUndefined();
  });

  function drag(dragged: Dragged, end: { dropEffect?: string; out: boolean; win?: typeof win }) {
    const heard: unknown[][] = [];
    const off = onDragOut((d, at) => heard.push([d, at]));
    beginDrag({ dataTransfer: { setData: () => {}, effectAllowed: "" } }, dragged, undefined);
    const exit = { over: () => {}, leave: () => {}, reset: () => {}, out: () => end.out };
    finishDrag({ dataTransfer: { dropEffect: end.dropEffect ?? "none" }, screenX: edge.x, screenY: edge.y }, end.win ?? win, exit);
    off();
    return heard;
  }

  it("leaves a tab or a pane for a window of its own, with no point: the window manager places it", () => {
    const tab: Dragged = { kind: "session", id: "s1", name: "n", fromTab: true };
    expect(drag(tab, { out: true })).toEqual([[tab, undefined]]);
    const pane: Dragged = { kind: "pane", id: "p1", name: "n", sessions: ["a"] };
    expect(drag(pane, { out: true })).toEqual([[pane, undefined]]);
    expect(currentDrag()).toBeNull();
  });

  it("does nothing for a drag cancelled inside, one something took, a row of the list, or a window that knows its place", () => {
    const tab: Dragged = { kind: "session", id: "s1", name: "n", fromTab: true };
    expect(drag(tab, { out: false })).toEqual([]);
    expect(drag(tab, { out: true, dropEffect: "move" })).toEqual([]);
    expect(drag({ kind: "session", id: "s1", name: "n" }, { out: true })).toEqual([]);
    expect(drag(tab, { out: true, win: { ...win, screenX: 100, screenY: 50 } })).toEqual([]);
  });

  it("places the window at the point when there is one, and leaves it to the window manager when not", () => {
    const hook = src("use-windows.ts");
    expect(hook).toContain("const place: Place | undefined = at ? { at: { x: at.x - 60, y: at.y - 16 } } : undefined;");
  });
});


describe("two windows claiming one session at once", () => {
  it("lets the newest claim win, and the greater id break a tie", () => {
    expect(claimWins({ at: 20, from: "w-aaaaaa" }, 10, "w-bbbbbb")).toBe(true);
    expect(claimWins({ at: 10, from: "w-aaaaaa" }, 20, "w-bbbbbb")).toBe(false);
    expect(claimWins({ at: 10, from: "w-cccccc" }, 10, "w-bbbbbb")).toBe(true);
    expect(claimWins({ at: 10, from: "w-aaaaaa" }, 10, "w-bbbbbb")).toBe(false);
    // A window with no claim of its own on it lets it go.
    expect(claimWins({ at: 1, from: "w-aaaaaa" }, undefined, "main")).toBe(true);
  });

  it("leaves exactly one holder when both hear each other", () => {
    const first = { id: "w-aaaaaa", at: 100 }, second = { id: "w-bbbbbb", at: 101 };
    const firstLetsGo = claimWins({ at: second.at, from: second.id }, first.at, first.id);
    const secondLetsGo = claimWins({ at: first.at, from: first.id }, second.at, second.id);
    expect([firstLetsGo, secondLetsGo]).toEqual([true, false]);
  });

  it("keeps a session just sent to a window from being sent again until it claims", () => {
    const hook = src("use-windows.ts");
    expect(hook).toContain("if (sent.some(isPending)) return false;");
    expect(hook).toContain("if (!tabs || tabs.some(x => isPending(heldId(x) ?? \"\"))) return null;");
    expect(hook).toMatch(/clearPending\(m\.sessions\);/);
    expect(hook).toContain("export const PENDING_MS = 10_000;");
  });
});

describe("a detached window that starts with nothing", () => {
  it("closes when its layout is missing or empty, and goes on with sessions", () => {
    expect(detachedStartup(null, "w-abc123")).toBe("close");
    expect(detachedStartup("{", "w-abc123")).toBe("close");
    expect(detachedStartup(serializeSplit(withTabs(["a"]), null, true), "w-abc123")).toBe("keep");
    expect(detachedStartup(serializeSplit(withTabs(["a"]), null, true), "main")).toBe("close");
  });

  it("waits longer for a reload and for the census", () => {
    expect(RELOAD_GRACE_MS).toBe(3000);
    expect(CENSUS_WAIT_MS).toBe(1000);
  });

  it("is told apart from a layout nobody owns, which the main window removes", () => {
    expect(splitKeyWindow("agent-dag.workspace.split.w-abc123")).toBe("w-abc123");
    expect(splitKeyWindow("agent-dag.workspace.split")).toBeNull();
    expect(splitKeyWindow("agent-dag.workspace.split.junk")).toBeNull();
    const keys = ["agent-dag.workspace.split", "agent-dag.workspace.split.w-aaaaaa", "agent-dag.workspace.split.w-bbbbbb", "agent-dag.workspace.split.w-cccccc", "agent-dag.view"];
    expect(orphanSplitKeys(keys, ["w-aaaaaa"], new Set(["w-bbbbbb"]))).toEqual(["agent-dag.workspace.split.w-cccccc"]);
  });

  it("takes no window while the stage is off, and removes orphans after the census", () => {
    const hook = src("use-windows.ts");
    expect(hook).toMatch(/if \(!stageRef\.current\.enabled\) return;\s*const ids/);
    expect(hook).toContain("orphanSplitKeys(keys, owned, alive)");
    expect(hook).toContain('detachedStartup(readStored(splitKeyFor()), id) === "close"');
  });
});

describe("a release over another ccdeck window", () => {
  it("is taken by every window anywhere on its document, and does nothing", () => {
    const hook = src("use-windows.ts");
    expect(hook).toContain('document.addEventListener("dragover", over)');
    expect(hook).toContain('e.dataTransfer.dropEffect = "move"');
    expect(hook).toContain('document.addEventListener("drop", drop)');
  });

  it("is answered move over the panes too, for a drag from another window", () => {
    expect(src("components/terminal/StageShell.tsx")).toContain('dropEffect = next || foreign ? "move" : "none"');
  });
});

describe("what a detached window may write", () => {
  it("writes its own layout and its panes' memory, never the main window's choices", () => {
    expect(detachedMayWrite("agent-dag.view", false, "x")).toBe(true);
    const own = "agent-dag.workspace.split.w-abc123";
    for (const key of [own, "agent-dag.windows", "agent-dag.workspace.split.w-zzzzzz", "agent-dag.term-text-size", "agent-dag.term-text-size.panes",
      "agent-dag.paneViews", "agent-dag.chatHistory", "agent-dag.sessionsSeen", "agent-dag.newSession.recent"]) {
      expect(detachedMayWrite(key, true, own), key).toBe(true);
    }
    for (const key of ["agent-dag.workspace.split", "agent-dag.view", "agent-dag.theme", "agent-dag.layout", "agent-dag.viewport", "agent-dag.session-list.open",
      "agent-dag.usage.open", "agent-dag.sideColumn", "agent-dag.language", "agent-dag.schema", "agent-dag.handledTurns", "agent-dag.list.pinned"]) {
      expect(detachedMayWrite(key, true, own), key).toBe(false);
    }
  });

  it("gates a store's writes and leaves its reads", () => {
    const data = new Map<string, string>([["agent-dag.theme", "dark"]]);
    const real = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => { data.set(k, v); },
      removeItem: (k: string) => { data.delete(k); },
      clear: () => data.clear(),
    } as unknown as Storage;
    const guarded = guardedStore(real, true);
    guarded.setItem("agent-dag.theme", "light");
    guarded.removeItem("agent-dag.theme");
    guarded.setItem("agent-dag.paneViews", "[]");
    guarded.clear();
    expect(guarded.getItem("agent-dag.theme")).toBe("dark");
    expect(data.get("agent-dag.paneViews")).toBe("[]");
    expect(guardedStore(real, false)).toBe(real);
  });

  it("is the gate of the store's own writers", () => {
    const store = src("storage.ts");
    expect(store).toMatch(/export function writeStored\(key: string, value: string\): void \{\s*if \(typeof window === "undefined" \|\| !detachedMayWrite\(key\)\) return;/);
    expect(store).toMatch(/export function removeStored\(key: string\): void \{\s*if \(typeof window === "undefined" \|\| !detachedMayWrite\(key\)\) return;/);
    expect(store).toContain("guardedStore(window.localStorage)");
    expect(src("use-auto-restart.ts")).toContain("enabled: autoRestart && !isDetachedWindow(),");
  });
});

describe("a desktop open that failed", () => {
  it("says so apart from the cap, in every language", async () => {
    const hook = src("use-windows.ts");
    expect(hook).toContain('live.length >= MAX_DETACHED ? "cap" : "failed"');
    for (const lang of ["en", "de", "es", "fr", "ja", "ko", "pt-BR", "ro", "zh-CN", "zh-TW"]) {
      const text = readFileSync(fileURLToPath(new URL(`../i18n/areas/board/${lang}.ts`, import.meta.url)), "utf8");
      expect(text, lang).toMatch(/"board\.stage\.moveWindowFailed": "[^"]{8,}"/);
    }
  });
});
