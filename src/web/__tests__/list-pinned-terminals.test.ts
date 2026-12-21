// A plain terminal can be pinned like a session: its row has the pin, a pinned
// one is drawn in Pinned (in pin order, among the pinned sessions) and not in
// Terminals, the pin is the id `shell:<launch key>` in the same pins list, it
// goes only with End terminal or an Unpin (a board Clear keeps it), and the
// pinned rows can be put in another order, which is stored and told to the deck
// as the pins are.
//
// Run, not read: SessionList is called under fake-react with the deck's answers
// stubbed; the rules on their own are plain function calls.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("react", async () => (await import("./fake-react")).react);

const listShells = vi.fn();
const endTerminal = vi.fn();
vi.mock("../terminal-api", () => ({ listShells: (o: unknown) => listShells(o), endTerminal: (n: string) => endTerminal(n) }));

import { rmTempDir } from "./rm-temp-dir";
import { resetPageReturnForTest } from "../page-return";
import { flush, mount, one, type Drawn } from "./fake-react";
import SessionList from "../components/SessionList";
import { GroupHead, RailRow, ShellRow, stepOnKey, type RowPin, type RowReorder } from "../components/RailParts";
import { applyEvent, initialState, type GraphState } from "../reducer";
import type { HookEnvelope, HookPayload } from "../types";
import { LIST_PINNED_KEY, isShellPinId, movePinned, pinStepOf, shellPinId, stepPinned } from "../list-pinned";
import { RAIL_PINNED, inPinOrder } from "../rail-model";
import { changesBetween, entriesOf } from "../list-marks-sync";
// @ts-expect-error — plain .mjs server module, no types
import { applyChanges, readListMarks, resetListMarksForTest, unpinAllSessions, writeListMarks } from "../../server/list-marks.mjs";
// @ts-expect-error — plain .mjs server module, no types
import * as history from "../../server/pinned-history.mjs";

const PINS = "agent-dag.listPinned";

describe("the pin id of a terminal", () => {
  it("is `shell:` and the launch key, which no session id looks like", () => {
    expect(shellPinId("launch-a")).toBe("shell:launch-a");
    expect(isShellPinId("shell:launch-a")).toBe(true);
    expect(isShellPinId("0b7c1c1e-6a53-4f06-9a3a-1f2f6f0c2d11")).toBe(false);
  });
});

describe("moving a pin", () => {
  const ids = ["a", "b", "c", "d"];
  it("puts a pin before or after another, and keeps the rest in order", () => {
    expect(movePinned(ids, "d", "b", "before")).toEqual(["a", "d", "b", "c"]);
    expect(movePinned(ids, "a", "c", "after")).toEqual(["b", "c", "a", "d"]);
    expect(movePinned(ids, "b", "d", "after")).toEqual(["a", "c", "d", "b"]);
  });
  it("is the same array when nothing moves, or a row is not pinned", () => {
    expect(movePinned(ids, "b", "b", "before")).toBe(ids);
    expect(movePinned(ids, "b", "c", "before")).toBe(ids);
    expect(movePinned(ids, "c", "b", "after")).toBe(ids);
    expect(movePinned(ids, "x", "a", "before")).toBe(ids);
    expect(movePinned(ids, "a", "x", "before")).toBe(ids);
  });
  it("leaves a pin that is not drawn where it was among the others", () => {
    expect(movePinned(["a", "shell:gone", "b"], "b", "a", "before")).toEqual(["b", "a", "shell:gone"]);
  });
  it("steps over the drawn neighbour, and stops at the ends", () => {
    expect(stepPinned(["a", "b", "c"], "b", -1)).toEqual({ target: "a", edge: "before" });
    expect(stepPinned(["a", "b", "c"], "b", 1)).toEqual({ target: "c", edge: "after" });
    expect(stepPinned(["a", "b", "c"], "a", -1)).toBeNull();
    expect(stepPinned(["a", "b", "c"], "c", 1)).toBeNull();
    expect(stepPinned(["a"], "x", 1)).toBeNull();
  });
  it("is Alt+Up and Alt+Down, and nothing else", () => {
    const k = (key: string, over: object = {}) => pinStepOf({ key, altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, ...over });
    expect(k("ArrowUp")).toBe(-1);
    expect(k("ArrowDown")).toBe(1);
    expect(k("ArrowDown", { altKey: false })).toBe(0);
    expect(k("ArrowDown", { shiftKey: true })).toBe(0);
    expect(k("ArrowDown", { ctrlKey: true })).toBe(0);
    expect(k("p")).toBe(0);
  });
  it("a held order does not keep a pinned row from its new place", () => {
    const held = [{ id: "a", group: RAIL_PINNED }, { id: "b", group: RAIL_PINNED }, { id: "x", group: 2 }];
    expect(inPinOrder(held, ["b", "a"]).map(s => s.id)).toEqual(["b", "a", "x"]);
  });
  it("the key steps the row it is on, and ignores a held key", () => {
    const step = vi.fn();
    const reorder = { step } as unknown as RowReorder;
    const e = (key: string, repeat = false) => ({ key, repeat, shiftKey: false, ctrlKey: false, altKey: true, metaKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() });
    expect(stepOnKey(reorder)!(e("ArrowUp"))).toBe(true);
    expect(step).toHaveBeenCalledWith(-1);
    stepOnKey(reorder)!(e("ArrowDown", true));
    expect(step).toHaveBeenCalledTimes(1);
    expect(stepOnKey(reorder)!({ ...e("x"), altKey: false })).toBe(false);
    expect(stepOnKey(undefined)).toBeUndefined();
  });
});

describe("telling the deck", () => {
  const entries = (ids: string[]) => entriesOf(PINS, ids);
  it("a new order pins again, in that order, every id from the first that moved", () => {
    expect(changesBetween(PINS, entries(["a", "b", "c", "d"]), entries(["a", "d", "b", "c"]))).toEqual([
      { id: "d", on: true }, { id: "b", on: true }, { id: "c", on: true },
    ]);
  });
  it("a new pin is told alone, and an unpin as off", () => {
    expect(changesBetween(PINS, entries(["a", "b"]), entries(["a", "b", "shell:k"]))).toEqual([{ id: "shell:k", on: true }]);
    expect(changesBetween(PINS, entries(["a", "b", "c"]), entries(["a", "c"]))).toEqual([{ id: "b", on: false }]);
    expect(changesBetween(PINS, entries(["a", "b"]), entries(["a", "b"]))).toEqual([]);
  });
  it("the deck keeps the order of a batch, even in one tick", () => {
    const first = applyChanges(Object.create(null), [{ id: "a", on: true }, { id: "b", on: true }, { id: "c", on: true }], 1000).entries;
    const re = applyChanges(first, [{ id: "c", on: true }, { id: "a", on: true }], 1000).entries;
    const order = Object.entries(re).sort((x: any, y: any) => x[1].at - y[1].at).map(([id]) => id);
    expect(order).toEqual(["b", "c", "a"]);
  });
});

describe("a board Clear", () => {
  const DIR = mkdtempSync(join(tmpdir(), "ccdeck-pinned-terminals-"));
  afterAll(() => rmTempDir(DIR));
  beforeEach(() => { resetListMarksForTest(); history.resetPinnedHistoryForTest(); });

  it("takes every session's pin off and keeps a terminal's", async () => {
    const path = join(DIR, "list-marks.json");
    writeFileSync(path, JSON.stringify({ rev: 1, epoch: "x", entries: {} }));
    await writeListMarks(PINS, [{ id: "s1", on: true }, { id: "shell:k1", on: true }, { id: "s2", on: true }], { path, now: 1_000 });
    const announce = vi.fn();
    expect(await unpinAllSessions({ path, announce, now: 2_000 })).toBe(2);
    expect((await readListMarks({ path })).marks[PINS]).toEqual(["shell:k1"]);
    // The pin the deck keeps history for is a session's: never a terminal's.
    expect([...history.pinnedSessions()]).toEqual([]);
    expect(announce.mock.calls[0]![1]).toEqual(["shell:k1"]);
    // Only a terminal's pin left: a second Clear has nothing to take.
    announce.mockClear();
    expect(await unpinAllSessions({ path, announce, now: 3_000 })).toBe(0);
    expect(announce).not.toHaveBeenCalled();
  });
});

// ── the list ────────────────────────────────────────────────────────────────

let seq = 0;
const T0 = 1_700_000_000_000;
const begin = (s: GraphState, sid: string, at: number) => {
  const send = (payload: Record<string, unknown>, t: number) =>
    (s = applyEvent(s, { seq: ++seq, receivedAt: T0 + t, source: "hook", payload: { session_id: sid, ...payload } as HookPayload } as HookEnvelope));
  send({ hook_event_name: "SessionStart", cwd: `/code/${sid}` }, at);
  send({ hook_event_name: "UserPromptSubmit", prompt: `Work on ${sid}` }, at + 1);
  return s;
};

describe("the Sessions list", () => {
  let store: Map<string, string>;
  const shell = (key: string, cwd: string) => ({ name: `ccdeck-shell-${key}`, key, cwd, live: true, created: 1 });
  const draw = (state: GraphState, shells: unknown, extra: Record<string, unknown> = {}) => {
    const props = { state, now: T0 + 60_000, historyReady: true, selectedIds: new Set<string>(), onSelect: () => {}, onClose: () => {}, removedIds: new Set<string>(), landed: null, shells, ...extra };
    return mount(SessionList as (p: typeof props) => unknown, props);
  };
  const nodes = (m: { tree: unknown }) => ([] as unknown[]).concat(one(m.tree, e => e.props.className === "sl-rows")!.props.children as unknown[]).flat()
    .filter((n): n is Drawn => !!n && typeof n === "object");
  /** Each group's header and the rows under it: a session by id, a terminal by `shell:` key. */
  const groups = (m: { tree: unknown }): Array<[string | number, string[]]> => {
    const out: Array<[string | number, string[]]> = [];
    for (const n of nodes(m)) {
      if (n.type === GroupHead) out.push([n.props.group as string | number, []]);
      else if (n.type === RailRow && !n.props.leaving) out.at(-1)![1].push((n.props.row as { sessionId: string }).sessionId);
      else if (n.type === ShellRow) out.at(-1)![1].push(shellPinId(n.props.shellKey as string));
    }
    return out;
  };
  const shellRow = (m: { tree: unknown }, key: string) => nodes(m).find(n => n.type === ShellRow && n.props.shellKey === key)!;
  const stored = () => JSON.parse(store.get(LIST_PINNED_KEY) ?? "[]") as string[];
  const press = (n: Drawn) => (n.props.pin as RowPin).run(n.props.shellKey as string, {} as HTMLElement);
  const reorderOf = (n: Drawn) => n.props.reorder as RowReorder | undefined;

  beforeEach(() => {
    seq = 0;
    vi.useFakeTimers();
    resetPageReturnForTest();
    listShells.mockReset();
    endTerminal.mockReset();
    store = new Map();
    vi.stubGlobal("document", { activeElement: null, hidden: false, visibilityState: "visible", documentElement: {}, addEventListener: () => {}, removeEventListener: () => {} });
    vi.stubGlobal("window", {
      localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
      setTimeout, clearTimeout, setInterval, clearInterval, addEventListener: () => {}, removeEventListener: () => {},
    });
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    vi.stubGlobal("CSS", { escape: (s: string) => s });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  const two = () => listShells.mockResolvedValue({ ok: true, shells: [shell("ka", "/w/a"), shell("kb", "/w/b")] });
  const props = { open: [], activeKey: null, onPress: () => {} };

  it("offers a pin on every terminal row, like a session's", async () => {
    two();
    const m = draw(initialState(), props);
    await flush();
    expect(groups(m)).toEqual([["terminals", ["shell:ka", "shell:kb"]]]);
    expect((shellRow(m, "ka").props.pin as RowPin).pinned).toBe(false);
    expect(reorderOf(shellRow(m, "ka"))).toBeUndefined();
  });

  it("moves a pinned terminal into Pinned, in pin order with the pinned sessions, and out of Terminals", async () => {
    two();
    const s = begin(initialState(), "s1", 0);
    const m = draw(s, props);
    await flush();
    press(shellRow(m, "kb"));
    expect(groups(m)).toEqual([[RAIL_PINNED, ["shell:kb"]], [2, ["s1"]], ["terminals", ["shell:ka"]]]);
    const sessionPin = one(m.tree, e => e.type === RailRow)!.props.pin as RowPin;
    sessionPin.run("s1", {} as HTMLElement);
    press(shellRow(m, "ka"));
    // Pin order, oldest first: kb, s1, ka. No Terminals group once all are pinned.
    expect(groups(m)).toEqual([[RAIL_PINNED, ["shell:kb", "s1", "shell:ka"]]]);
    expect(stored()).toEqual(["shell:kb", "s1", "shell:ka"]);
    expect(nodes(m).find(n => n.type === GroupHead && n.props.group === RAIL_PINNED)!.props.count).toBe(3);
    expect((shellRow(m, "kb").props.pin as RowPin).pinned).toBe(true);
  });

  it("an Unpin puts it back in Terminals", async () => {
    two();
    const m = draw(initialState(), props);
    await flush();
    press(shellRow(m, "ka"));
    press(shellRow(m, "ka"));
    expect(groups(m)).toEqual([["terminals", ["shell:ka", "shell:kb"]]]);
    expect(stored()).toEqual([]);
  });

  it("keeps the pin while its terminal is not listed, draws no ghost, and gives it back pinned", async () => {
    store.set(LIST_PINNED_KEY, JSON.stringify(["shell:ka", "shell:kb"]));
    listShells.mockResolvedValue({ ok: true, shells: [shell("kb", "/w/b")] });
    const m = draw(initialState(), props);
    await flush();
    expect(groups(m)).toEqual([[RAIL_PINNED, ["shell:kb"]]]);
    expect(stored()).toEqual(["shell:ka", "shell:kb"]);
    // The deck does not answer (a refusal, a slow listing): the page draws no
    // terminal, and nothing is dropped from the pins.
    listShells.mockResolvedValue({ ok: false, error: "no" });
    const silent = draw(initialState(), props);
    await flush();
    expect(groups(silent)).toEqual([]);
    expect(stored()).toEqual(["shell:ka", "shell:kb"]);
    // Both listed again: both are back, pinned, in pin order.
    two();
    const back = draw(initialState(), props);
    await flush();
    expect(groups(back)).toEqual([[RAIL_PINNED, ["shell:ka", "shell:kb"]]]);
  });

  it("End terminal takes the pin, once the deck has ended it", async () => {
    two();
    endTerminal.mockResolvedValue({ ok: true, ended: true });
    const m = draw(initialState(), props);
    await flush();
    press(shellRow(m, "ka"));
    const end = shellRow(m, "ka").props.end as (from: HTMLElement) => void;
    end({ closest: () => null } as unknown as HTMLElement);
    await flush();
    expect(endTerminal).toHaveBeenCalledWith("ccdeck-shell-ka");
    expect(stored()).toEqual([]);
    expect(groups(m)).toEqual([["terminals", ["shell:kb"]]]);
  });

  it("a refused End terminal keeps the pin and the row", async () => {
    two();
    endTerminal.mockRejectedValue(new Error("down"));
    const m = draw(initialState(), props);
    await flush();
    press(shellRow(m, "ka"));
    (shellRow(m, "ka").props.end as (from: HTMLElement) => void)({ closest: () => null } as unknown as HTMLElement);
    await flush();
    expect(stored()).toEqual(["shell:ka"]);
    expect(groups(m)).toEqual([[RAIL_PINNED, ["shell:ka"]], ["terminals", ["shell:kb"]]]);
  });

  it("a drag within Pinned changes the pin order, for sessions and terminals alike, and never pins or unpins", async () => {
    two();
    const s = begin(initialState(), "s1", 0);
    const m = draw(s, props);
    await flush();
    press(shellRow(m, "ka"));
    (one(m.tree, e => e.type === RailRow)!.props.pin as RowPin).run("s1", {} as HTMLElement);
    press(shellRow(m, "kb"));
    expect(stored()).toEqual(["shell:ka", "s1", "shell:kb"]);
    // The unpinned rows have no reorder; the pinned ones have.
    const types = ["application/x-ccdeck-pin"];
    const data = new Map<string, string>();
    const startEvent = { dataTransfer: { setData: (t: string, v: string) => data.set(t, v), effectAllowed: "", types } };
    reorderOf(shellRow(m, "kb"))!.start(startEvent as never);
    const target = { getBoundingClientRect: () => ({ top: 0, height: 20 }), contains: () => false };
    const over = (clientY: number) => ({ dataTransfer: { types, dropEffect: "" }, clientY, currentTarget: target, preventDefault: () => {}, stopPropagation: () => {} });
    // Dropped on the upper half of the first row: before it.
    const first = () => nodes(m).find(n => n.type === ShellRow && n.props.shellKey === "ka")!;
    reorderOf(first())!.over(over(2) as never);
    expect(reorderOf(first())!.mark).toBe("before");
    reorderOf(first())!.drop(over(2) as never);
    expect(stored()).toEqual(["shell:kb", "shell:ka", "s1"]);
    expect(groups(m)).toEqual([[RAIL_PINNED, ["shell:kb", "shell:ka", "s1"]]]);
    expect(reorderOf(first())!.mark).toBeNull();
    // Alt+Down on the first row moves it below its neighbour.
    reorderOf(shellRow(m, "kb"))!.step(1);
    expect(stored()).toEqual(["shell:ka", "shell:kb", "s1"]);
    reorderOf(shellRow(m, "kb"))!.step(1);
    expect(stored()).toEqual(["shell:ka", "s1", "shell:kb"]);
    // At the end of the group it stays.
    reorderOf(shellRow(m, "kb"))!.step(1);
    expect(stored()).toEqual(["shell:ka", "s1", "shell:kb"]);
  });

  it("a terminal's row is dragged onto a pane where a session's row is (the list has a beside), by its held id", async () => {
    listShells.mockResolvedValue({ ok: true, shells: [shell("launch-ka", "/w/a"), shell("launch-kb", "/w/b")] });
    const s = begin(initialState(), "s1", 0);
    const m = draw(s, props, { onOpenBeside: () => {} });
    await flush();
    expect(shellRow(m, "launch-ka").props.drag).toEqual({ id: "sh:launch-ka:/w/a", name: "a" });
    expect(shellRow(m, "launch-kb").props.drag).toMatchObject({ id: "sh:launch-kb:/w/b" });
    expect(one(m.tree, e => e.type === RailRow)!.props.onOpenBeside).toBeTypeOf("function");
    // No beside, no drag: the Board's list, as a session's row there.
    const off = draw(s, props);
    await flush();
    expect(shellRow(off, "launch-ka").props.drag).toBeUndefined();
    expect(one(off.tree, e => e.type === RailRow)!.props.onOpenBeside).toBeUndefined();
  });

  it("a drop that is not a pinned row's is not taken", async () => {
    two();
    const m = draw(initialState(), props);
    await flush();
    press(shellRow(m, "ka"));
    press(shellRow(m, "kb"));
    const foreign = { dataTransfer: { types: ["text/plain"] }, clientY: 0, currentTarget: {}, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    reorderOf(shellRow(m, "ka"))!.drop(foreign as never);
    expect(foreign.preventDefault).not.toHaveBeenCalled();
    expect(stored()).toEqual(["shell:ka", "shell:kb"]);
  });
});
