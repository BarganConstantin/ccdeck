// A session that runs on another device, moved to a window of its own like a
// local one: the pane's menu, the shortcut and a drag out all go through the
// same detach, which keeps what the deck knows of the session for the new
// window and asks it to start nothing on the device.
//
// Run as the hook itself (use-windows.ts) under the suite's stand-in React
// (fake-react.ts), in a page with a browser's window.open and a store.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphState } from "../reducer";
import type { StageTarget } from "../stage-shell";
import { mount } from "./fake-react";

vi.mock("react", async () => (await import("./fake-react")).react);
vi.mock("../remote-panes", async importOriginal => ({ ...(await importOriginal<typeof import("../remote-panes")>()), keepRemotePane: vi.fn() }));

import { keepRemotePane } from "../remote-panes";
import { useWindows, type Windows, type WindowsStage } from "../use-windows";
import { MAX_DETACHED, WINDOWS_KEY, addWindow, readRegistry, registryIds, setWindowIdForTests, writeRegistry } from "../window-role";
import { heldId, parseSplit, paneHeld, singleSplit, withFocusedTarget, type SplitState } from "../workspace-split";

const REMOTE = "remote:dev1:abc";
const S = (id: string): StageTarget => ({ kind: "session", id });
const SHELL: StageTarget = { kind: "launch", agent: "shell", cwd: "/w", key: "launch-x1" };

const split = (...tabs: StageTarget[]): SplitState => {
  let s = singleSplit();
  for (const t of tabs) s = withFocusedTarget(s, t);
  return s;
};

let store: Map<string, string>;
let opened: Array<{ url: string; name: string }>;
let stage: WindowsStage & { notes: string[] };
const mounted: Array<{ unmount(): void }> = [];

function windowsFor(s: SplitState, shown: StageTarget = s.targets[s.focused] as StageTarget): Windows {
  const notes: string[] = [];
  stage = {
    enabled: true, workspace: true, split: s, shell: { phase: "open", target: shown },
    releaseSessions: () => [], adoptSessions: () => ({ added: [], overflow: [] }),
    notePane: text => { notes.push(text); }, notes,
  } as WindowsStage & { notes: string[] };
  let out!: Windows;
  mounted.push(mount(() => { out = useWindows({ stage, stateRef: { current: { agents: new Map(), revision: 0 } as unknown as GraphState }, phone: false, showWorkspace: () => {} }); return null; }, {}));
  return out;
}

beforeEach(() => {
  store = new Map();
  opened = [];
  vi.mocked(keepRemotePane).mockClear();
  vi.stubGlobal("window", {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); }, key: (i: number) => [...store.keys()][i] ?? null, get length() { return store.size; } },
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
    screenX: 100, screenY: 50,
    open: (url: string, name: string) => { opened.push({ url, name }); return {}; },
  });
  vi.stubGlobal("document", { addEventListener: () => {}, removeEventListener: () => {}, title: "" });
  vi.stubGlobal("navigator", { userAgent: "test" });
});
afterEach(() => { for (const m of mounted.splice(0)) m.unmount(); setWindowIdForTests(null); vi.unstubAllGlobals(); });

/** The layout the one window the move opened was handed. */
function handed(): SplitState {
  const keys = [...store.keys()].filter(k => k.startsWith("agent-dag.workspace.split.w-") && !k.endsWith(".reopen"));
  expect(keys).toHaveLength(1);
  return parseSplit(store.get(keys[0]!)!, true)!;
}

describe("what a window knows of a session of another device", () => {
  it("finds the facts another window of this deck kept after this page first read its store", async () => {
    const { remotePaneFacts } = await import("../remote-panes");
    const id = "remote:dev9:zzz";
    expect(remotePaneFacts(id)).toBeNull();
    store.set("agent-dag.remotePanes", JSON.stringify([[id, { device: "Mac mini", provider: "codex", name: "Fix login", cwd: "/w" }]]));
    expect(remotePaneFacts(id)).toMatchObject({ deviceId: "dev9", sessionId: "zzz", device: "Mac mini", provider: "codex", name: "Fix login", cwd: "/w" });
  });
});

describe("a session of another device in a pane", () => {
  it("is offered Move to new window, like a local one", () => {
    const w = windowsFor(split(S(REMOTE)));
    const item = w.menuFor("p0");
    expect(item).not.toBeNull();
    expect(item!.reason).toBeUndefined();
  });

  it("is offered with local tabs beside it, and not for a saved session still to be resumed", () => {
    expect(windowsFor(split(S("a"), S(REMOTE))).menuFor("p0")).not.toBeNull();
    expect(windowsFor(split({ kind: "session", id: REMOTE, history: { id: REMOTE } as never })).menuFor("p0")).toBeNull();
  });

  it("goes to a window of its own through the pane (menu, Ctrl+Shift+O), with its facts kept first", () => {
    const w = windowsFor(split(S(REMOTE)));
    expect(w.menuFor("p0")!.run()).toBeUndefined();
    expect(opened).toHaveLength(1);
    expect(opened[0]!.url).toMatch(/#window=w-[a-z0-9]{6,12}$/);
    expect(paneHeld(handed(), null)).toEqual([REMOTE]);
    expect(keepRemotePane).toHaveBeenCalledTimes(1);
    expect(keepRemotePane).toHaveBeenCalledWith(REMOTE);
    expect(registryIds(readRegistry())).toHaveLength(1);
  });

  it("goes through the shortcut and keeps only the remote tabs' facts", () => {
    const s = split(S("a"), S(REMOTE), SHELL);
    const w = windowsFor(s, S(REMOTE));
    expect(w.detachFocused()).toBe(true);
    expect(paneHeld(handed(), null).sort()).toEqual([REMOTE, "a", heldId(SHELL)!].sort());
    expect(vi.mocked(keepRemotePane).mock.calls.map(c => c[0])).toEqual([REMOTE]);
  });

  it("goes alone by its tab, or by a drag out of the window", () => {
    const w = windowsFor(split(S("a"), S(REMOTE)));
    expect(w.detachSession(REMOTE)).toBe(true);
    expect(paneHeld(handed(), null)).toEqual([REMOTE]);
    expect(keepRemotePane).toHaveBeenCalledWith(REMOTE);
  });

  it("asks nothing of the device: the new window is not told to reopen it, a local one is", () => {
    windowsFor(split(S(REMOTE))).detachPane("p0");
    expect([...store.keys()].filter(k => k.endsWith(".reopen"))).toEqual([]);
    store.clear();
    windowsFor(split(S("a"))).detachPane("p0");
    expect([...store.keys()].filter(k => k.endsWith(".reopen"))).toHaveLength(1);
  });

  it("is refused at the window cap with the cap's sentence, exactly like a local one, and keeps nothing", () => {
    let reg = readRegistry();
    for (let i = 0; i < MAX_DETACHED; i++) reg = addWindow(reg, `w-full0${i}aa`, 1);
    writeRegistry(reg);
    expect(store.has(WINDOWS_KEY)).toBe(true);
    const w = windowsFor(split(S(REMOTE)));
    expect(w.menuFor("p0")!.reason).toBeTruthy();
    expect(w.detachPane("p0")).toBe(false);
    expect(stage.notes).toHaveLength(1);
    expect(opened).toEqual([]);
    const local = windowsFor(split(S("a")));
    expect(local.menuFor("p0")!.reason).toBe(w.menuFor("p0")!.reason);
    expect(local.detachPane("p0")).toBe(false);
    expect(stage.notes).toHaveLength(1);
    expect(keepRemotePane).not.toHaveBeenCalled();
  });
});
