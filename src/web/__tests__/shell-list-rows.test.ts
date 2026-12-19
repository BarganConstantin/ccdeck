// Plain terminals in the Sessions list: a "Terminals" group after the groups,
// drawn only while a terminal exists (open in a pane, or running in the deck
// with no tab); one row each, pressed to focus its pane or reopen it; shut by
// its header and kept; asked of the deck on mount, on a change of open
// terminals, on focus and slowly while open; dropped on unmount.
//
// Run under fake-react like list-collapsed.test.ts; the deck's answer is a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);

const listShells = vi.fn();
vi.mock("../terminal-api", () => ({ listShells: (o: unknown) => listShells(o) }));

import { resetPageReturnForTest } from "../page-return";
import { all, flush, mount, one, type Drawn } from "./fake-react";
import SessionList from "../components/SessionList";
import { GroupHead, ShellRow } from "../components/RailParts";
import { initialState } from "../reducer";
import { LIST_COLLAPSED_KEY, loadCollapsed, loadTerminalsShut, saveCollapsed, saveTerminalsShut } from "../list-collapsed";
import { SHELL_POLL_MS, shellListRows, shellRowWords } from "../shell-list-rows";
import { openShells, shellTab, singleSplit } from "../workspace-split";

const shell = (key: string, cwd: string, live = true) => ({ name: "ccdeck-shell-0123abcd", key, cwd, live, created: 1 });

describe("the rows", () => {
  it("lists the open terminals first, then the running ones with no tab, never an ended one or a twin", () => {
    const rows = shellListRows(
      [{ key: "launch-a", cwd: "/w/a" }],
      [shell("launch-b", "/w/b"), shell("launch-a", "/w/a"), shell("launch-c", "/w/c", false)],
    );
    expect(rows).toEqual([
      { key: "launch-a", cwd: "/w/a", open: true },
      { key: "launch-b", cwd: "/w/b", open: false },
    ]);
  });
  it("names a terminal for its folder and shortens the path", () => {
    const words = shellRowWords({ key: "launch-x", cwd: "/home/ann/code/api", open: true }, d => `SSH · ${d}`);
    expect(words).toEqual({ name: "api", path: "~/code/api" });
    expect(shellRowWords({ key: "launch-x", cwd: "C:\\Users\\ann\\code\\api\\", open: false }, d => d).name).toBe("api");
  });
  it("finds the shell tabs of a split, once each", () => {
    const split = { ...singleSplit(), targets: { p0: { kind: "launch", agent: "shell", cwd: "/w/a", key: "launch-a" } }, tabs: { p0: [{ kind: "launch", agent: "shell", cwd: "/w/a", key: "launch-a" }, { kind: "launch", agent: "claude", cwd: "/w/c", key: "launch-c" }] } } as never;
    expect(openShells(split, null)).toEqual([{ key: "launch-a", cwd: "/w/a" }]);
    expect(shellTab(split, "launch-a", null)?.pane).toBe("p0");
    expect(shellTab(split, "launch-c", null)).toBeNull();
  });
});

describe("kept with the other shut groups", () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } } });
  });
  afterEach(() => vi.unstubAllGlobals());
  it("shut Terminals and a shut Done survive each other's save", () => {
    saveCollapsed(new Set([3]));
    saveTerminalsShut(true);
    expect([...loadCollapsed()]).toEqual([3]);
    expect(loadTerminalsShut()).toBe(true);
    saveCollapsed(new Set());
    expect(loadTerminalsShut()).toBe(true);
    saveTerminalsShut(false);
    expect(window.localStorage.getItem(LIST_COLLAPSED_KEY)).toBe("[]");
  });
});

describe("the list", () => {
  let store: Map<string, string>;
  const draw = (shells: unknown) => {
    const props = { state: initialState(), now: 1, historyReady: true, selectedIds: new Set<string>(), onSelect: () => {}, onClose: () => {}, removedIds: new Set<string>(), landed: null, shells };
    return mount(SessionList as (p: typeof props) => unknown, props);
  };
  const nodes = (m: { tree: unknown }) => ([] as unknown[]).concat(one(m.tree, e => e.props.className === "sl-rows")!.props.children as unknown[]).flat()
    .filter((n): n is Drawn => !!n && typeof n === "object");
  const termHead = (m: { tree: unknown }) => nodes(m).find(n => n.type === GroupHead && n.props.group === "terminals");
  const shellRows = (m: { tree: unknown }) => all(m.tree, e => e.type === ShellRow);

  beforeEach(() => {
    vi.useFakeTimers();
    resetPageReturnForTest();
    listShells.mockReset();
    store = new Map();
    const listeners = new Map<string, () => void>();
    vi.stubGlobal("document", { activeElement: null, hidden: false, visibilityState: "visible", documentElement: {}, addEventListener: (n: string, f: () => void) => listeners.set(`d:${n}`, f), removeEventListener: (n: string) => listeners.delete(`d:${n}`) });
    vi.stubGlobal("window", {
      localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
      setTimeout, clearTimeout, setInterval, clearInterval,
      addEventListener: (n: string, f: () => void) => listeners.set(`w:${n}`, f), removeEventListener: (n: string) => listeners.delete(`w:${n}`),
      fire: (n: string) => listeners.get(`w:${n}`)?.(),
    });
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    vi.stubGlobal("CSS", { escape: (s: string) => s });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("draws nothing for terminals while there are none, or where there is no Workspace", async () => {
    listShells.mockResolvedValue({ ok: true, shells: [] });
    const m = draw({ open: [], activeKey: null, onPress: () => {} });
    await flush();
    expect(termHead(m)).toBeUndefined();
    expect(shellRows(m)).toHaveLength(0);
    const phone = draw(undefined);
    await flush();
    expect(termHead(phone)).toBeUndefined();
    expect(listShells).toHaveBeenCalledTimes(1);
  });

  it("draws the group after the groups with one row per terminal, open before running", async () => {
    listShells.mockResolvedValue({ ok: true, shells: [shell("launch-b", "/w/b"), shell("launch-a", "/w/a")] });
    const press = vi.fn();
    const m = draw({ open: [{ key: "launch-a", cwd: "/w/a" }], activeKey: "launch-a", onPress: press });
    await flush();
    expect([termHead(m)!.props.label, termHead(m)!.props.count]).toEqual(["Terminals", 2]);
    const rows = shellRows(m);
    expect(rows.map(r => [r.props.name, r.props.state, r.props.active])).toEqual([["a", "open", true], ["b", "running", false]]);
    (rows[1]!.props.onPress as () => void)();
    expect(press).toHaveBeenCalledWith("launch-b", "/w/b");
  });

  it("marks only terminals that share a name as twins, so only they get a folder line", async () => {
    listShells.mockResolvedValue({ ok: true, shells: [shell("launch-b", "/w/api"), shell("launch-c", "/x/api"), shell("launch-d", "/w/web")] });
    const m = draw({ open: [], activeKey: null, onPress: () => {} });
    await flush();
    expect(shellRows(m).map(r => [r.props.name, r.props.twin])).toEqual([["api", true], ["api", true], ["web", false]]);
  });

  it("draws a terminal on one line, its folder and state in the tooltip and for a screen reader", () => {
    const m = mount(ShellRow as (p: Record<string, unknown>) => unknown, { shellKey: "launch-a", name: "api", path: "~/w/api", state: "running", active: true, onPress: () => {} });
    const btn = one(m.tree, e => e.type === "button")!;
    expect(btn.props["data-one-line"]).toBe(true);
    expect(btn.props.title).toContain("~/w/api");
    expect(btn.props["aria-current"]).toBe("true");
    expect(all(m.tree, e => e.props.className === "sl-line2")).toHaveLength(0);
    expect(all(m.tree, e => e.props.className === "vis-hidden")).toHaveLength(1);
  });

  it("tells a twin terminal apart by its folder after the name, on the same one line", () => {
    const m = mount(ShellRow as (p: Record<string, unknown>) => unknown, { shellKey: "launch-a", name: "api", path: "~/w/api", state: "open", active: false, twin: true, onPress: () => {} });
    const btn = one(m.tree, e => e.type === "button")!;
    expect(btn.props["data-one-line"]).toBe(true);
    expect(all(m.tree, e => e.props.className === "sl-line2")).toHaveLength(0);
    const suffix = all(m.tree, e => e.props.className === "sl-suffix");
    expect(suffix).toHaveLength(1);
    expect(suffix[0].props.children).toBe("~/w/api");
  });

  it("says nothing yet only while no session and no terminal runs", async () => {
    const empty = (m: { tree: unknown }) => all(m.tree, e => e.props.className === "sl-empty");
    listShells.mockResolvedValue({ ok: true, shells: [] });
    const none = draw({ open: [], activeKey: null, onPress: () => {} });
    await flush();
    expect(empty(none)).toHaveLength(1);
    const open = draw({ open: [{ key: "launch-a", cwd: "/w/a" }], activeKey: null, onPress: () => {} });
    await flush();
    expect(empty(open)).toHaveLength(0);
    expect(shellRows(open)).toHaveLength(1);
    listShells.mockResolvedValue({ ok: true, shells: [shell("launch-b", "/w/b")] });
    const running = draw({ open: [], activeKey: null, onPress: () => {} });
    await flush();
    expect(empty(running)).toHaveLength(0);
  });

  it("shows only the open ones where the deck refuses, and counts them", async () => {
    listShells.mockResolvedValue({ ok: false, error: "no" });
    const m = draw({ open: [{ key: "launch-a", cwd: "/w/a" }], activeKey: null, onPress: () => {} });
    await flush();
    expect(shellRows(m)).toHaveLength(1);
  });

  it("shuts from its header, keeps it, and stops the slow ask while shut", async () => {
    listShells.mockResolvedValue({ ok: true, shells: [shell("launch-b", "/w/b")] });
    const m = draw({ open: [], activeKey: null, onPress: () => {} });
    await flush();
    expect(shellRows(m)).toHaveLength(1);
    const fold = termHead(m)!.props.fold as { open: boolean; onToggle: () => void };
    expect(fold.open).toBe(true);
    fold.onToggle();
    expect(shellRows(m)).toHaveLength(0);
    expect(termHead(m)!.props.count).toBe(1);
    expect(JSON.parse(store.get(LIST_COLLAPSED_KEY)!)).toEqual(["terminals"]);
    const calls = listShells.mock.calls.length;
    await vi.advanceTimersByTimeAsync(SHELL_POLL_MS * 2);
    expect(listShells.mock.calls.length).toBe(calls);
    (termHead(m)!.props.fold as { onToggle: () => void }).onToggle();
    await vi.advanceTimersByTimeAsync(SHELL_POLL_MS);
    expect(listShells.mock.calls.length).toBeGreaterThan(calls);
    expect(shellRows(m)).toHaveLength(1);
  });

  it("asks again on focus, drops what is in flight on unmount", async () => {
    let signal: AbortSignal | undefined;
    listShells.mockImplementation((o: { signal: AbortSignal }) => { signal = o.signal; return new Promise(() => {}); });
    const m = draw({ open: [], activeKey: null, onPress: () => {} });
    const first = signal!;
    (window as unknown as { fire: (n: string) => void }).fire("focus");
    await vi.advanceTimersByTimeAsync(0);
    expect(first.aborted).toBe(true);
    expect(listShells).toHaveBeenCalledTimes(2);
    const second = signal!;
    m.unmount();
    expect(second.aborted).toBe(true);
  });
});
