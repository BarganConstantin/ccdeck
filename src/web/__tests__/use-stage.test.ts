// The terminal stage as App holds it (use-stage.ts): the flag, every way in —
// a click on a card, a session list row, the Terminal button, the asks run,
// the keys — and the rules it keeps with the rest of the deck: the detail
// panel and the stage evict each other, a rail panel asked for takes the right
// of the deck back, the stage is sized to the room the canvas has and no more,
// the board under the stage is inert only once a double-click can no longer
// be aimed at it, and with the flag off it answers "not mine" to everything.
//
// Run as a hook under the suite's stand-in React (fake-react.ts), against a
// canvas made of the few element methods the hook calls.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BlockedSession } from "../ambient-counts";
import { DOUBLE_CLICK_MS } from "../focus-hold";
import type { GraphState } from "../reducer";
import type { AgentNodeData } from "../types";
import {
  useRailPanel, useStage, useStageAsks, PREFS_WAIT_MS, RESTORE_FRESH_MS, RESTORE_WAIT_MS, SHELL_UNAVAILABLE_MSG, STAGE_RESTORE_KEY, TERMINAL_SWITCHED_KEY as STAGE_SWITCHED,
  type StageDeps,
} from "../use-stage";
import { TYPE_AHEAD_MS } from "../type-ahead";
import { SPLIT_KEY, paneIds, paneTabs, paneTarget } from "../workspace-split";
import { en } from "../i18n/en";
import { settingsFailure, setSettingsFailure } from "../settings-failure";
import { mount } from "./fake-react";
import { setWindowIdForTests } from "../window-role";

vi.mock("react", async () => (await import("./fake-react")).react);

const rect = (x: number, y: number, w: number, h: number) =>
  ({ left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y });

/** The canvas the hook reads: React Flow's element (which it makes inert),
 *  one card per id, a navigator tile per id, and its own size. */
function makeCanvas() {
  const flow = {
    inert: false,
    toggleAttribute: vi.fn((name: string, on: boolean) => { if (name === "inert") flow.inert = on; }),
    hasAttribute: (name: string) => name === "inert" && flow.inert,
    removeAttribute: vi.fn((name: string) => { if (name === "inert") flow.inert = false; }),
  };
  const nameEl = { getBoundingClientRect: () => rect(412, 210, 60, 15) };
  const card = {
    classList: { contains: (c: string) => c === "react-flow__node" },
    getBoundingClientRect: () => rect(400, 200, 240, 90),
    querySelector: (s: string) => (s === ".lod-name" ? nameEl : null),
  };
  const tile = { id: "tile" };
  /** The canvas's box as layout drew it, which may be a fraction of a pixel
   *  off the whole numbers clientWidth and clientHeight round to. */
  const box = { w: 1440, h: 848 };
  const canvas = {
    clientWidth: 1440,
    clientHeight: 848,
    box,
    getBoundingClientRect: () => rect(0, 52, box.w, box.h),
    querySelector: vi.fn((sel: string) => {
      if (sel === ":scope > .react-flow") return flow;
      if (sel.startsWith(".react-flow__node")) return card;
      if (sel.startsWith(".board-nav [data-nav-session")) return tile;
      return null;
    }),
    querySelectorAll: () => [],
  };
  return { canvas, flow, card };
}

function root(id: string, extra: Partial<AgentNodeData> = {}): AgentNodeData {
  return { id, sessionId: id, kind: "root", label: id, state: "active", tools: [], prompts: [], startedAt: 0, ...extra } as AgentNodeData;
}

let page: ReturnType<typeof makeCanvas>;
let focused: string | null;
let session: Map<string, string>;
let pagehide: (() => void)[];
let storage: ((e: unknown) => void)[];
let local: Map<string, string>;
let localArea: Record<string, unknown>;
/** The window's capture listeners for keys and presses, the type-ahead's. */
let captured: Record<string, ((e: unknown) => void)[]>;

beforeEach(() => {
  vi.useFakeTimers();
  page = makeCanvas();
  focused = null;
  const g = globalThis as Record<string, unknown>;
  session = new Map();
  pagehide = [];
  storage = [];
  local = new Map();
  captured = { keydown: [], pointerdown: [], focusin: [] };
  localArea = {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => { local.set(k, v); },
    removeItem: (k: string) => { local.delete(k); },
  };
  g.window = {
    setTimeout, clearTimeout, innerWidth: 1440,
    localStorage: localArea,
    addEventListener(type: string, fn: () => void) {
      if (type === "pagehide") pagehide.push(fn);
      if (type === "storage") storage.push(fn);
      if (type in captured) captured[type]!.push(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      if (type === "pagehide") pagehide = pagehide.filter(f => f !== fn);
      if (type === "storage") storage = storage.filter(f => f !== fn);
      if (type in captured) captured[type] = captured[type]!.filter(f => f !== fn);
    },
    sessionStorage: {
      getItem: (k: string) => session.get(k) ?? null,
      setItem: (k: string, v: string) => { session.set(k, v); },
      removeItem: (k: string) => { session.delete(k); },
    },
  };
  g.CSS = { escape: (s: string) => s };
  g.document = {
    body: {},
    activeElement: null,
    querySelector: (sel: string) => (sel.includes("react-flow__node") ? { focus: () => { focused = sel; } } : null),
  };
});

afterEach(() => {
  vi.useRealTimers();
  const g = globalThis as Record<string, unknown>;
  delete g.window;
  delete g.CSS;
  delete g.document;
});

interface Props {
  deps: StageDeps;
  waiting: BlockedSession[];
}

function Harness({ deps, waiting }: Props) {
  const stage = useStage(deps);
  const asks = useStageAsks(stage, waiting, deps.canvasRef);
  return { stage, asks };
}

function setup(opts: { detailOpen?: boolean; selected?: string | null; agents?: AgentNodeData[]; view?: "board" | "workspace"; phone?: boolean; ready?: boolean } = {}) {
  const agents = new Map((opts.agents ?? [root("s1"), root("s2"), { ...root("s1::a"), sessionId: "s1", kind: "subagent" } as AgentNodeData])
    .map(a => [a.id, a]));
  const setDetailOpen = vi.fn();
  const selectAgent = vi.fn();
  const clearSelection = vi.fn();
  const deps: StageDeps = {
    stateRef: { current: { agents, panelLaunches: new Map(), revision: 0 } as unknown as GraphState },
    canvasRef: { current: page.canvas as unknown as HTMLElement },
    detailOpen: opts.detailOpen ?? false,
    detailShown: false,
    setDetailOpen,
    primarySelectedIdRef: { current: opts.selected ?? null },
    selectAgent,
    ...(opts.view ? { view: opts.view } : {}),
    ...(opts.phone ? { phone: true } : {}),
    ...(opts.ready ? { ready: true } : {}),
    clearSelection,
  };
  const props: Props = { deps, waiting: [] };
  const view = mount(Harness, props);
  const now = () => view.tree as { stage: ReturnType<typeof useStage>; asks: ReturnType<typeof useStageAsks> };
  const turnOn = () => now().stage.loadTerminalPrefs({ terminalOn: true });
  return { view, now, deps, props, setDetailOpen, selectAgent, clearSelection, turnOn, agents };
}

describe("with the terminal flag off", () => {
  it("leaves a click on a card to the deck: the stage answers false and nothing opens", () => {
    const { now, setDetailOpen } = setup({ detailOpen: true });
    expect(now().stage.enabled).toBe(false);
    expect(now().stage.onNodeClick("s1", page.card as unknown as Element)).toBe(false);
    expect(now().stage.shell.phase).toBe("closed");
    expect(setDetailOpen, "the click's own line closes the panel, not the stage").not.toHaveBeenCalled();
  });

  it("claims no key, follows no session list row, and never touches the board", () => {
    const { now } = setup();
    now().stage.switchTo("s1", { focusPane: true });
    now().stage.openFromButton(null);
    expect(now().stage.followSession("s1")).toBe(false);
    expect(now().stage.shell.phase).toBe("closed");
    expect(now().stage.keysRef.current).toBeNull();
    expect(page.flow.toggleAttribute).not.toHaveBeenCalled();
  });

  it("turns on only for a prefs answer that says so", () => {
    const { now } = setup();
    now().stage.loadTerminalPrefs({ terminalOn: "yes" });
    expect(now().stage.enabled).toBe(false);
    now().stage.loadTerminalPrefs({ terminalOn: true });
    expect(now().stage.enabled).toBe(true);
  });
});

describe("a click on a card, with the flag on", () => {
  it("puts the card's session on the stage, growing out of the card that was clicked", () => {
    const { now, turnOn } = setup();
    turnOn();
    expect(now().stage.onNodeClick("s1::a", page.card as unknown as Element)).toBe(true);
    const { shell } = now().stage;
    expect(shell.phase, "unseen while the pane attaches").toBe("waiting");
    expect(shell.target).toEqual({ kind: "session", id: "s1" });
    expect(shell.origin).toEqual({ x: 400, y: 200, w: 240, h: 90 });
    expect(shell.originName).toEqual({ x: 412, y: 210, w: 60, h: 15 });
    expect(shell.grace, "a double-click's second press is still on its way").toBe(true);
    expect(shell.focusRequest, "a pointer that picked a session is about to type to it").not.toBeNull();
  });

  it("evicts the detail panel as it opens", () => {
    const { now, turnOn, setDetailOpen } = setup({ detailOpen: true });
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    expect(setDetailOpen).toHaveBeenCalledWith(false);
  });

  it("is closed at once by the detail panel appearing, with no morph", () => {
    const { view, now, turnOn, props } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    view.rerender({ ...props, deps: { ...props.deps, detailShown: true } });
    expect(now().stage.shell.phase).toBe("closed");
  });

  it("gives the card the focus the stage held when the detail panel evicts it — D pressed on a navigator tile", () => {
    const { view, now, turnOn, props } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    now().stage.reveal();
    const doc = (globalThis as Record<string, any>).document;
    doc.activeElement = { closest: (sel: string) => (sel.includes(".stage-nav") ? {} : null) };
    view.rerender({ ...props, deps: { ...props.deps, detailShown: true } });
    expect(now().stage.shell.phase).toBe("closed");
    expect(focused, "the tile went with the stage; <body> is not a place to leave it").toBe('.react-flow__node[data-id="s1"]');
  });

  it("switches the stage when it is already open, without moving where it grew from", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    now().stage.reveal();
    now().stage.revealed();
    now().stage.onNodeClick("s2", page.card as unknown as Element);
    expect(now().stage.shell.phase).toBe("open");
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s2" });
  });
});

describe("the switch in Settings", () => {
  /** The deck's answer to the POST, or a refusal, or no answer at all. */
  const answer = (out: { ok: boolean; body?: unknown } | Error) => {
    const fetch = vi.fn(async () => {
      if (out instanceof Error) throw out;
      return { ok: out.ok, json: async () => out.body };
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  afterEach(() => vi.unstubAllGlobals());

  it("turns the terminal on at the press, and keeps what the deck answers", async () => {
    const fetch = answer({ ok: true, body: { ok: true, terminalOn: true, terminalSupported: true } });
    const { now } = setup();
    now().stage.toggleTerminal();
    expect(now().stage.enabled, "at the press, not a round trip later").toBe(true);
    expect(fetch).toHaveBeenCalledWith("/api/prefs", expect.objectContaining({ method: "POST", body: JSON.stringify({ terminal: true }) }));
    await flush();
    expect(now().stage.enabled).toBe(true);
    expect(now().stage.supported).toBe(true);
  });

  it("turns it off with the stage taken down at once and the board given back", async () => {
    const fetch = answer({ ok: true, body: { ok: true, terminalOn: false, terminalSupported: true } });
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    now().stage.reveal();
    vi.advanceTimersByTime(DOUBLE_CLICK_MS);
    expect(page.flow.inert).toBe(true);
    now().stage.toggleTerminal();
    expect(now().stage.enabled).toBe(false);
    expect(now().stage.shell.phase, "no morph: Settings is in front of it").toBe("closed");
    expect(page.flow.inert, "a board left inert would be a deck nobody can use").toBe(false);
    expect(fetch).toHaveBeenCalledWith("/api/prefs", expect.objectContaining({ body: JSON.stringify({ terminal: false }) }));
    await flush();
    expect(now().stage.enabled).toBe(false);
  });

  it("puts the switch back where the file has it when the deck refuses the write", async () => {
    answer({ ok: false, body: { ok: false, reason: "unwritable" } });
    const { now } = setup();
    now().stage.toggleTerminal();
    expect(now().stage.enabled).toBe(true);
    await flush();
    expect(now().stage.enabled).toBe(false);
    // And Settings says why under its page head, as for every setting.
    expect(settingsFailure()?.line.text).toBe("Could not save that setting. Try again.");
    setSettingsFailure(null);
  });

  it("puts it back when the deck does not answer at all", async () => {
    answer(new TypeError("Failed to fetch"));
    const { now, turnOn } = setup();
    turnOn();
    now().stage.toggleTerminal();
    expect(now().stage.enabled).toBe(false);
    await flush();
    expect(now().stage.enabled).toBe(true);
  });

  it("keeps only the latest press's answer when two cross on the way back", async () => {
    const answers: ((v: unknown) => void)[] = [];
    vi.stubGlobal("fetch", vi.fn(() => new Promise(resolve => answers.push(resolve))));
    const { now } = setup();
    now().stage.toggleTerminal();
    now().stage.toggleTerminal();
    expect(now().stage.enabled, "on, then off again").toBe(false);
    const reply = (on: boolean) => ({ ok: true, json: async () => ({ ok: true, terminalOn: on, terminalSupported: true }) });
    answers[1](reply(false));
    await flush();
    answers[0](reply(true));
    await flush();
    expect(now().stage.enabled, "the first press's late answer is about a state already gone").toBe(false);
  });

  it("asks the deck what it holds when a write is refused, rather than guessing", async () => {
    const fetch = vi.fn(async (_url: string, init?: { method?: string }) => init?.method === "POST"
      ? { ok: false, json: async () => ({ ok: false, reason: "unwritable" }) }
      : { ok: true, json: async () => ({ ok: true, terminalOn: true, terminalSupported: true }) });
    vi.stubGlobal("fetch", fetch);
    const { now } = setup();
    now().stage.toggleTerminal();
    await flush();
    expect(fetch).toHaveBeenLastCalledWith("/api/prefs");
    expect(now().stage.enabled, "the write landed after all: the deck says on").toBe(true);
  });

  it("tells the other tabs, which ask the deck and take the stage down when it is off", async () => {
    answer({ ok: true, body: { ok: true, terminalOn: true, terminalSupported: true } });
    const { now } = setup();
    now().stage.toggleTerminal();
    await flush();
    expect(local.has(STAGE_SWITCHED), "this tab's press, told through storage").toBe(true);

    // Another tab, with its stage up, hears of it.
    const other = setup();
    other.turnOn();
    other.now().stage.onNodeClick("s1", page.card as unknown as Element);
    other.now().stage.reveal();
    expect(other.now().stage.shell.phase).not.toBe("closed");
    answer({ ok: true, body: { ok: true, terminalOn: false, terminalSupported: true } });
    for (const fn of storage) fn({ storageArea: localArea, key: STAGE_SWITCHED, newValue: "1" });
    await flush();
    expect(other.now().stage.enabled).toBe(false);
    expect(other.now().stage.shell.phase).toBe("closed");
  });

  it("gives the card back the focus the stage held when another tab turns it off", async () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    now().stage.reveal();
    // The stage has left the page before the hook hears of it, so the focus it
    // held is on the body by then — what a real browser shows.
    const doc = (globalThis as Record<string, any>).document;
    doc.activeElement = doc.body;
    answer({ ok: true, body: { ok: true, terminalOn: false, terminalSupported: true } });
    for (const fn of storage) fn({ storageArea: localArea, key: STAGE_SWITCHED, newValue: "1" });
    await flush();
    expect(now().stage.shell.phase).toBe("closed");
    expect(focused).toBe('.react-flow__node[data-id="s1"]');
  });

  it("leaves the focus on the switch in the tab that pressed it", async () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    now().stage.reveal();
    const doc = (globalThis as Record<string, any>).document;
    doc.activeElement = { closest: () => null };
    answer({ ok: true, body: { ok: true, terminalOn: false, terminalSupported: true } });
    now().stage.toggleTerminal();
    await flush();
    expect(focused).toBeNull();
  });

  it("forgets the session a reload would have put back once it goes off", async () => {
    answer({ ok: true, body: { ok: true, terminalOn: false, terminalSupported: true } });
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    now().stage.reveal();
    expect(session.has(STAGE_RESTORE_KEY)).toBe(true);
    now().stage.toggleTerminal();
    expect(session.has(STAGE_RESTORE_KEY)).toBe(false);
  });

  it("forgets nothing on the first read, before the prefs said anything", () => {
    session.set(STAGE_RESTORE_KEY, JSON.stringify({ id: "s1", at: Date.now() }));
    const { now } = setup();
    now().stage.loadTerminalPrefs({ terminalOn: false });
    expect(session.has(STAGE_RESTORE_KEY), "a reload's restore is still to come").toBe(true);
  });

  it("says whether the deck's platform has the panel, from the read every page makes, and nothing until it has said", () => {
    const { now } = setup();
    expect(now().stage.supported, "before the deck has answered").toBeNull();
    now().stage.loadTerminalPrefs({ terminalOn: false, terminalSupported: false });
    expect([now().stage.enabled, now().stage.supported]).toEqual([false, false]);
    now().stage.loadTerminalPrefs({ terminalOn: true, terminalSupported: true });
    expect([now().stage.enabled, now().stage.supported]).toEqual([true, true]);
    now().stage.loadTerminalPrefs({ terminalOn: true, terminalSupported: "yes" });
    expect(now().stage.supported, "only a boolean is an answer").toBeNull();
    // A deck from before the field, or a launch variable from before the switch: neither turns anything on.
    now().stage.loadTerminalPrefs({ terminalForced: true } as never);
    expect([now().stage.enabled, now().stage.supported]).toEqual([false, null]);
  });
});

describe("the board under the stage", () => {
  it("stays reachable through the double-click window, then goes inert, and comes back when the stage goes", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    now().stage.reveal();
    expect(page.flow.inert, "the second press of a double-click must reach the card").toBe(false);
    vi.advanceTimersByTime(DOUBLE_CLICK_MS);
    expect(now().stage.shell.grace).toBe(false);
    expect(page.flow.inert).toBe(true);
    now().stage.close();
    expect(now().stage.shell.phase).toBe("closing");
    expect(page.flow.inert, "the board is what the close lands on").toBe(false);
  });

  it("is inert at once for a stage opened by anything but a click", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: true });
    now().stage.reveal();
    expect(page.flow.inert).toBe(true);
    expect(now().stage.shell.focusRequest).not.toBeNull();
  });
});

describe("the other ways in", () => {
  it("lets a session list row move the stage only while it is up", () => {
    const { now, turnOn } = setup();
    turnOn();
    expect(now().stage.followSession("s2"), "closed: the row does what it always did").toBe(false);
    now().stage.switchTo("s1", { focusPane: false });
    expect(now().stage.followSession("s2")).toBe(true);
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s2" });
  });

  it("selects the session the stage moves to, without opening the detail panel that would evict it", () => {
    const { now, turnOn, selectAgent } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    now().stage.openTile("s2");
    expect(selectAgent.mock.calls).toEqual([["s1", false, false], ["s2", false, false]]);
    selectAgent.mockClear();
    now().stage.onNodeClick("s1::a", page.card as unknown as Element);
    expect(selectAgent, "a click on a card has selected the card already").not.toHaveBeenCalled();
    now().stage.switchTo("gone", { focusPane: false });
    expect(selectAgent, "a session the board no longer has cannot be selected").not.toHaveBeenCalled();
  });

  it("opens the Terminal button on the selected card's session", () => {
    const { now, turnOn } = setup({ selected: "s1::a" });
    turnOn();
    now().stage.openFromButton(null);
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s1" });
    expect(now().stage.shell.focusRequest, "the keys with it, as a card's click gives them").not.toBeNull();
  });

  it("gives the Terminal button the focus back when the empty stage it opened closes", () => {
    const { now, turnOn } = setup();
    turnOn();
    const button = { focus: vi.fn(), isConnected: true, getBoundingClientRect: () => rect(20, 400, 32, 32), classList: { contains: () => false } };
    now().stage.openFromButton(button as unknown as Element);
    now().stage.reveal();
    const doc = (globalThis as Record<string, any>).document;
    doc.activeElement = doc.body;
    now().stage.close();
    now().stage.closed("");
    expect(button.focus, "the empty stage has no card to go back to").toHaveBeenCalledTimes(1);
    expect(focused).toBeNull();
  });

  it("opens the Terminal button on the empty stage when nothing is selected or remembered", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.openFromButton(null);
    expect(now().stage.shell.target).toEqual({ kind: "empty" });
    expect(now().stage.shell.focusRequest, "met by the empty stage's New session").not.toBeNull();
  });

  it("starts a run of asks from the chip, on the oldest ask, with the keys in its pane", () => {
    const { view, now, turnOn, props } = setup();
    turnOn();
    const waiting: BlockedSession[] = [
      { id: "s2", label: "s2", waiting: { kind: "permission", message: "", since: 1 } },
      { id: "s1", label: "s1", waiting: { kind: "permission", message: "", since: 2 } },
    ];
    view.rerender({ ...props, waiting });
    now().asks.startAsks();
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s2" });
    expect(now().stage.shell.focusRequest).not.toBeNull();
    expect(now().asks.view.track.map(s => s.id)).toEqual(["s2", "s1"]);
  });

  it("follows a launch to its session once the board has it", () => {
    const { view, now, turnOn, props, deps } = setup();
    turnOn();
    now().stage.openFromButton(null);
    now().stage.launch("claude", "/w/new");
    const key = (now().stage.shell.target as { key: string }).key;
    expect(key).toMatch(/^launch-/);
    now().stage.onLaunched({ sessionId: "s-new" });
    view.rerender(props);
    expect(now().stage.shell.target, "not on the board yet").toMatchObject({ kind: "launch" });
    expect(deps.stateRef.current.panelLaunches.get("s-new"), "the launch waits for its card").toBe(key);
    deps.stateRef.current.agents.set("s-new", root("s-new"));
    view.rerender(props);
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s-new", launch: key });
  });

  it("follows a Codex launch to the session the stage recognised, whichever report comes first", () => {
    // The launch's answer carries no id for a Codex; the stage reports the one
    // the deck recognised on the board (codex-launch.ts). The empty one never
    // undoes it.
    for (const order of [["", "c-new"], ["c-new", ""]]) {
      const { view, now, turnOn, props, deps } = setup();
      turnOn();
      now().stage.openFromButton(null);
      now().stage.launch("codex", "/w/app");
      const key = (now().stage.shell.target as { key: string }).key;
      for (const sessionId of order) now().stage.onLaunched(sessionId ? { sessionId, key } : { sessionId });
      view.rerender(props);
      expect(now().stage.shell.target, "the board has not heard of it yet").toMatchObject({ kind: "launch" });
      deps.stateRef.current.agents.set("c-new", root("c-new"));
      view.rerender(props);
      expect(now().stage.shell.target, order.join(" then ")).toMatchObject({ kind: "session", id: "c-new" });
      expect(now().stage.shell.last).toBe("c-new");
    }
  });

  it("takes no recognition meant for another launch", () => {
    // An answer about the launch before this one, arriving late, is not this
    // launch's session.
    const { view, now, turnOn, props, deps } = setup();
    turnOn();
    now().stage.openFromButton(null);
    now().stage.launch("codex", "/w/app");
    const key = (now().stage.shell.target as { key: string }).key;
    deps.stateRef.current.agents.set("c-old", root("c-old"));
    now().stage.onLaunched({ sessionId: "c-old", key: "launch-before" });
    view.rerender(props);
    expect(now().stage.shell.target).toEqual({ kind: "launch", agent: "codex", cwd: "/w/app", key });
  });

  it("goes back to a launch the board has not heard of yet, from the Terminal button", () => {
    // A new Claude in an untrusted folder asks first, and no hook fires until
    // it is answered: closing the stage then must not lose the session.
    const { now, turnOn } = setup();
    turnOn();
    now().stage.openFromButton(null);
    now().stage.launch("claude", "/w/untrusted");
    now().stage.onLaunched({ sessionId: "s-asks-trust" });
    now().stage.close();
    now().stage.closed("");
    expect(now().stage.shell.phase).toBe("closed");
    now().stage.openFromButton(null);
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s-asks-trust" });
  });
});

describe("the empty board's New session (EmptyHero)", () => {
  const heroButton = () => ({ focus: vi.fn(), isConnected: true, getBoundingClientRect: () => rect(660, 384, 120, 36), classList: { contains: () => false } });

  it("does nothing with the flag off", () => {
    const { now } = setup();
    now().stage.newSessionFromBoard(heroButton() as unknown as HTMLElement);
    expect(now().stage.shell.phase).toBe("closed");
    expect(now().stage.shell.popover).toBeNull();
  });

  it("opens the empty stage out of the hero's button, and the form once the stage has landed", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.newSessionFromBoard(heroButton() as unknown as HTMLElement);
    expect(now().stage.shell.target).toEqual({ kind: "empty" });
    expect(now().stage.shell.origin, "it grows out of the button that was pressed").toEqual({ x: 660, y: 384, w: 120, h: 36 });
    expect(now().stage.shell.focusRequest, "the keys go to the stage, as the Terminal button's do").not.toBeNull();
    // Not while the stage is unseen or still moving: the form is placed
    // against a button that has not reached its place yet.
    expect(now().stage.shell.popover).toBeNull();
    now().stage.reveal();
    expect(now().stage.shell.phase).toBe("opening");
    expect(now().stage.shell.popover).toBeNull();
    now().stage.revealed();
    expect(now().stage.shell.phase).toBe("open");
    expect(now().stage.shell.popover, "off the empty stage's own New session").toBe("ts-empty-new-session");
  });

  it("takes the stage away again when the form is closed unused, and gives the hero's button the focus back", () => {
    const { now, turnOn } = setup();
    turnOn();
    const button = heroButton();
    now().stage.newSessionFromBoard(button as unknown as HTMLElement);
    now().stage.reveal();
    now().stage.revealed();
    now().stage.closePopover();
    expect(now().stage.shell.phase, "the board as it was before the press").toBe("closing");
    const doc = (globalThis as Record<string, any>).document;
    doc.activeElement = doc.body;
    now().stage.closed("");
    expect(now().stage.shell.phase).toBe("closed");
    expect(button.focus, "the empty stage has no card to go back to").toHaveBeenCalledTimes(1);
  });

  it("stays on the launch a Start made, with the form gone", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.newSessionFromBoard(heroButton() as unknown as HTMLElement);
    now().stage.reveal();
    now().stage.revealed();
    // The form's Start: the launch, then the form closes (NewSessionPopover).
    now().stage.launch("claude", "/w/new");
    now().stage.closePopover();
    expect(now().stage.shell.phase).toBe("open");
    expect(now().stage.shell.target).toMatchObject({ kind: "launch", agent: "claude", cwd: "/w/new" });
    expect(now().stage.shell.popover).toBeNull();
  });

  it("forgets the ask when the stage moves to a session before it has landed", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.newSessionFromBoard(heroButton() as unknown as HTMLElement);
    now().stage.switchTo("s1", { focusPane: false });
    now().stage.reveal();
    now().stage.revealed();
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s1" });
    expect(now().stage.shell.popover, "no form over a session the reader chose").toBeNull();
  });

  it("leaves a stage the reader opened from elsewhere alone when its form closes", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.openFromButton(null);
    now().stage.reveal();
    now().stage.revealed();
    now().stage.openPopover("ts-empty-new-session");
    now().stage.closePopover();
    expect(now().stage.shell.phase, "only the hero's press is undone").toBe("open");
  });
});

describe("the keys", () => {
  it("hands use-deck-shortcuts the stage while it is up, and walks the navigator's order", () => {
    const { now, turnOn } = setup();
    turnOn();
    expect(now().stage.keysRef.current?.open).toBe(false);
    now().stage.switchTo("s1", { focusPane: false });
    const keys = now().stage.keysRef.current!;
    expect(keys.open).toBe(true);
    expect(keys.current).toBe("s1");
    expect(keys.order).toEqual([]);
  });

  it("puts the keys in the pane on Enter, as a fresh request each time", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    now().stage.focusPane();
    const first = now().stage.shell.focusRequest;
    now().stage.focusPane();
    expect(first).not.toBeNull();
    expect(now().stage.shell.focusRequest).not.toBe(first);
  });

  it("puts the keys in the pane on Enter on the tile already on the stage, where the release left the focus", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    expect(now().stage.shell.focusRequest).toBeNull();
    now().stage.openTile("s1", { keyboard: true });
    expect(now().stage.shell.focusRequest, "the bar's \"↵ type here\"").not.toBeNull();
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s1" });
  });

  it("leaves the keys on the board for Enter on another tile, so j and k go on walking", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    now().stage.openTile("s2", { keyboard: true });
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s2" });
    expect(now().stage.shell.focusRequest, "another tile is a switch, keys on the board").toBeNull();
  });

  it("puts the keys in the pane for a pointer on any tile, as a click on its card does", () => {
    // Left on the board, the letters typed next to the session the pointer had
    // just picked ran the deck's shortcuts: "us" opened Usage and Machine and
    // closed the stage.
    const { now, turnOn, selectAgent } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    now().stage.openTile("s2", { keyboard: false });
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s2" });
    const first = now().stage.shell.focusRequest;
    expect(first, "another tile").not.toBeNull();
    expect(selectAgent).toHaveBeenLastCalledWith("s2", false, false);
    now().stage.openTile("s2", { keyboard: false });
    expect(now().stage.shell.focusRequest, "the tile on the stage, asked afresh").not.toBe(first);
    expect(now().stage.shell.focusRequest).not.toBeNull();
  });

  it("gives the keys back onto the session's tile in the navigator", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: true });
    const focusTile = vi.fn();
    now().stage.navRef.current = { focusTile, tileRects: () => new Map(), fold: () => Promise.resolve(true) };
    now().stage.release();
    expect(focusTile).toHaveBeenCalledWith("s1");
  });

  it("always lands the release chord somewhere: ⌨, else ✕, else off the pane — never a keyboard trap", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: true });
    // No navigator beside the stage (the takeover, or a launch with no tile).
    const landed: string[] = [];
    const head = (buttons: Record<string, boolean>) => ({
      querySelector: (sel: string) => {
        const name = sel === "button[aria-pressed]" ? "keys" : sel === "button[data-stage-close]" ? "close" : null;
        return name && buttons[name] ? { focus: () => landed.push(name) } : null;
      },
    });
    const blur = vi.fn();
    const doc = globalThis.document as unknown as Record<string, unknown>;
    doc.activeElement = { blur };
    for (const buttons of [{ keys: true, close: true }, { keys: false, close: true }, { keys: false, close: false }]) {
      doc.querySelector = (sel: string) => (sel === ".stage-dock .ts-head" ? head(buttons) : null);
      now().stage.release();
    }
    expect(landed, "⌨ while the pane takes keys, ✕ once it does not").toEqual(["keys", "close"]);
    expect(blur, "with neither drawn, the pane's textarea still lets go").toHaveBeenCalledTimes(1);
  });
});

describe("a reload of the same tab", () => {
  const saved = (id: string, at = Date.now()) => session.set(STAGE_RESTORE_KEY, JSON.stringify({ id, at }));

  it("keeps the session on the stage, stamped again as the page goes, and forgets it once the stage closes", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    expect(JSON.parse(session.get(STAGE_RESTORE_KEY)!)).toMatchObject({ id: "s1" });
    vi.advanceTimersByTime(RESTORE_FRESH_MS * 2);
    for (const f of pagehide) f();
    expect(JSON.parse(session.get(STAGE_RESTORE_KEY)!).at, "fresh at the reload").toBe(Date.now());
    now().stage.close();
    now().stage.closed("");
    expect(session.has(STAGE_RESTORE_KEY)).toBe(false);
  });

  it("comes back on the same session once the board knows it, keys left on the board (S3)", () => {
    saved("s2");
    const { now, turnOn, deps, view, props } = setup({ agents: [root("s1")] });
    turnOn();
    expect(now().stage.shell.phase, "the board has not heard of s2 yet").toBe("closed");
    (deps.stateRef.current.agents as Map<string, AgentNodeData>).set("s2", root("s2"));
    view.rerender(props);
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s2" });
    expect(now().stage.shell.focusRequest, "a reload never types for anyone").toBeNull();
  });

  it("does not open on a stale tab, a session the board never hears of, or with the flag off", () => {
    saved("s1", Date.now() - RESTORE_FRESH_MS);
    const stale = setup();
    stale.turnOn();
    expect(stale.now().stage.shell.phase).toBe("closed");

    saved("gone");
    const gone = setup();
    gone.turnOn();
    vi.advanceTimersByTime(RESTORE_WAIT_MS + 1);
    (gone.deps.stateRef.current.agents as Map<string, AgentNodeData>).set("gone", root("gone"));
    gone.view.rerender(gone.props);
    expect(gone.now().stage.shell.phase, "too late: the reader has moved on").toBe("closed");

    saved("s1");
    const off = setup();
    off.view.rerender(off.props);
    expect(off.now().stage.shell.phase).toBe("closed");
    expect(session.has(STAGE_RESTORE_KEY), "the flag off touches nothing").toBe(true);
  });
});

describe("closing", () => {
  it("says the session keeps running and gives the card back its focus once the board is back", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    now().stage.reveal();
    now().stage.revealed();
    now().stage.close();
    now().stage.closed("Command Panel closed. s1 keeps running.");
    expect(now().stage.shell.phase).toBe("closed");
    expect(now().stage.said).toBe("Command Panel closed. s1 keeps running.");
    expect(focused).toBe('.react-flow__node[data-id="s1"]');
  });

  it("closes at once, and says why, when the stage's chunk will not load", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    now().stage.failed();
    expect(now().stage.shell.phase).toBe("closed");
    // CHANGED ON PURPOSE (the UI in every language): the sentence is a key,
    // and English maps it to the same words.
    expect(now().stage.said).toBe(en[SHELL_UNAVAILABLE_MSG]);
    expect(en[SHELL_UNAVAILABLE_MSG]).toBe("The Command Panel could not be loaded. Reload the page to use it.");
  });
});

describe("the room the stage is given", () => {
  // The stage is sized from the canvas it shares, and stage-shell.css is what
  // keeps the canvas the cell's own size rather than the stage's: a dock that
  // could widen its grid track was read back as room it did not have, and a
  // window taken from 1440 to 900 in one step kept a stage 24px too wide for
  // good. That half lives in the sheet (stage-shell-view.test.ts holds it);
  // these hold the hook's: it follows whatever the canvas measures, down and
  // back, never past it, and the reader's column count survives the trip.
  let observers: (() => void)[];
  beforeEach(() => {
    observers = [];
    (globalThis as Record<string, unknown>).ResizeObserver = class {
      private fn: () => void;
      constructor(fn: () => void) { this.fn = fn; observers.push(fn); }
      observe() {}
      disconnect() { observers = observers.filter(f => f !== this.fn); }
    };
  });
  afterEach(() => { delete (globalThis as Record<string, unknown>).ResizeObserver; });

  /** The window resized to `win`, the canvas cell with it to `w` (which
   *  clientWidth reports rounded, as a browser does), the observer told. */
  const resize = (w: number, win: number) => {
    page.canvas.box.w = w;
    page.canvas.clientWidth = Math.round(w);
    (globalThis as Record<string, any>).window.innerWidth = win;
    for (const fn of [...observers]) fn();
  };

  it("follows a window taken straight down and back, and gives the reader's own width back with the room", () => {
    local.set("agent-dag.terminal.cols", "112");
    resize(1360, 1440);
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    expect(now().stage.geometry).toMatchObject({ cols: 112, stageW: 940, takeover: false });
    expect(observers.length, "the stage watches the canvas while it is up").toBe(1);

    resize(820, 900);
    const small = now().stage.geometry!;
    expect(small.takeover, "not even 80 columns fit beside a rail: the stage is the cell").toBe(true);
    expect(small.stageW, "the cell, never the width the stage had").toBe(820);
    expect(small.cols * 8 + 44).toBeLessThanOrEqual(820);

    resize(1360, 1440);
    expect(now().stage.geometry, "the 112 the reader chose, not what the small window could fit")
      .toMatchObject({ cols: 112, stageW: 940, takeover: false });
    expect(local.get("agent-dag.terminal.cols"), "a resize stores nothing").toBe("112");
  });

  it("measures the cell rounded down, so a fractional cell at a browser zoom is never asked for half a pixel more", () => {
    resize(820.6, 900);
    expect(page.canvas.clientWidth, "what clientWidth says").toBe(821);
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    expect(now().stage.geometry?.takeover).toBe(true);
    expect(now().stage.geometry?.stageW).toBe(820);
  });

  it("uses the old footer space while desktop hints remain in the global status bar", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    const plain = now().stage.geometry!;
    expect(plain.rows).toBe(Math.floor((848 - plain.headH - 12) / 18));
    now().stage.onBarH(51);
    expect(now().stage.geometry).toEqual(plain);
    now().stage.onBarH(32);
    expect(now().stage.geometry).toEqual(plain);
  });

  it("fits the rows to the header as the stage draws it (onHeadH), and back", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    const plain = now().stage.geometry!;
    now().stage.onHeadH(36);
    const compact = now().stage.geometry!;
    expect(compact.headH).toBe(36);
    expect(compact.termTop + compact.rows * 18).toBeLessThanOrEqual(848 - 36);
    now().stage.onHeadH(44);
    expect(now().stage.geometry).toEqual(plain);
  });

  it("fits the first desktop rows to the header without reserving a second hint bar", () => {
    // Compact, V4's default, draws a 36px header and a fingertip a 36px bar:
    // the first attach is fitted to those, not to a guess the stage's own
    // measure corrects a frame later with a resize.
    const g = globalThis as Record<string, unknown>;
    (g.document as Record<string, unknown>).documentElement = { tagName: "HTML", dataset: { density: "compact" } };
    g.matchMedia = (q: string) => ({ matches: q === "(pointer: coarse)" });
    try {
      const { now, turnOn } = setup();
      turnOn();
      now().stage.switchTo("s1", { focusPane: false });
      const first = now().stage.geometry!;
      expect(first.headH).toBe(36);
      expect(first.rows).toBe(Math.floor((848 - 36 - 12) / 18));
      expect(first.termTop + first.rows * 18, "fills the pane above the global footer").toBeLessThanOrEqual(848 - 36);
      // The stage then measures what was assumed, and nothing moves.
      now().stage.onHeadH(36);
      now().stage.onBarH(36);
      expect(now().stage.geometry).toEqual(first);
    } finally {
      delete g.matchMedia;
    }
  });

  it("stops watching once the stage has gone", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    expect(observers.length).toBe(1);
    now().stage.failed();
    expect(observers.length).toBe(0);
  });
});

describe("a rail panel asked for while the stage is up", () => {
  // Usage and Machine float over the right of the cell, where the stage is.
  // Open before the stage came, they stand aside under it (stage-shell.css);
  // asked for while it is up — the stripe's button, U, S — one takes the right
  // of the deck back, as the detail panel does, and the stage goes at once.

  interface RailProps { deps: StageDeps; open: boolean; setOpen: ReturnType<typeof vi.fn> }
  function RailHarness({ deps, open, setOpen }: RailProps) {
    const stage = useStage(deps);
    const rail = useRailPanel(stage, open, setOpen);
    return { stage, rail };
  }

  /** The deck with one rail panel, `open` or not, and the stage open on s1
   *  unless `phase` says how far it got. What the document would do when the
   *  stage's DOM goes is said in `commit`: focus inside it falls to <body>. */
  function railSetup(opts: { open?: boolean; phase?: "waiting" | "open"; target?: "s1" | "empty"; focus?: "stage" | "button" | null } = {}) {
    const base = setup();
    const doc = (globalThis as Record<string, any>).document;
    const inStage = { closest: (sel: string) => (sel.includes(".stage-nav") ? {} : null) };
    const setOpen = vi.fn();
    let props: RailProps = { deps: base.deps, open: opts.open ?? false, setOpen };
    const view = mount(RailHarness, props, {
      commit: tree => {
        const t = tree as { stage: ReturnType<typeof useStage> };
        if (t.stage.shell.phase === "closed" && doc.activeElement === inStage) doc.activeElement = doc.body;
      },
    });
    const now = () => view.tree as { stage: ReturnType<typeof useStage>; rail: ReturnType<typeof useRailPanel> };
    now().stage.loadTerminalPrefs({ terminalOn: true });
    if (opts.target === "empty") now().stage.openFromButton(null);
    else now().stage.switchTo("s1", { focusPane: false });
    if ((opts.phase ?? "open") === "open") {
      now().stage.reveal();
      now().stage.revealed();
    }
    if (opts.focus === "stage") doc.activeElement = inStage;
    if (opts.focus === "button") doc.activeElement = { closest: () => null };
    const rerender = (over: Partial<RailProps>) => { props = { ...props, ...over }; view.rerender(props); };
    return { now, setOpen, rerender, doc };
  }

  it("reads as closed while the stage hides it, though its flag is kept for when the stage goes", () => {
    const { now, rerender } = railSetup({ open: true });
    expect(now().rail.shown, "stood aside under the stage: aria-expanded must not promise it").toBe(false);
    now().stage.close();
    rerender({});
    expect(now().rail.shown, "closing, the stage still covers the right").toBe(false);
    now().stage.closed("");
    rerender({});
    expect(now().rail.shown, "back with the board").toBe(true);
  });

  it("takes the right back on its button's toggle: the stage goes at once, and the panel is opened", () => {
    const { now, setOpen } = railSetup({ open: false });
    now().rail.set(o => !o);
    expect(now().stage.shell.phase, "no morph: the panel is already drawing where the stage was").toBe("closed");
    expect(setOpen).toHaveBeenCalledWith(true);
  });

  it("shows a panel the stage was hiding on the same press, rather than closing what nobody could see", () => {
    const { now, setOpen } = railSetup({ open: true });
    now().rail.set(o => !o);
    expect(setOpen, "a toggle answered from what is on screen").toHaveBeenCalledWith(true);
    expect(setOpen).not.toHaveBeenCalledWith(false);
    expect(now().stage.shell.phase).toBe("closed");
  });

  it("takes a stage still waiting unseen for its pane down too, which would hide the panel a moment later", () => {
    const { now, setOpen } = railSetup({ open: false, phase: "waiting" });
    expect(now().stage.shell.phase).toBe("waiting");
    now().rail.set(true);
    expect(now().stage.shell.phase).toBe("closed");
    expect(setOpen).toHaveBeenCalledWith(true);
  });

  it("leaves the stage up for a panel being closed", () => {
    const { now, setOpen } = railSetup({ open: false });
    now().rail.set(false);
    expect(now().stage.shell.phase).toBe("open");
    expect(setOpen).toHaveBeenCalledWith(false);
  });

  it("gives the focus the stage held back to the card — U pressed on a navigator tile", () => {
    const { now } = railSetup({ focus: "stage" });
    now().rail.set(o => !o);
    expect(focused).toBe('.react-flow__node[data-id="s1"]');
  });

  it("leaves the focus where the reader put it: on the stripe's button that was pressed", () => {
    const { now } = railSetup({ focus: "button" });
    now().rail.set(o => !o);
    expect(now().stage.shell.phase).toBe("closed");
    expect(focused).toBeNull();
  });

  it("puts the focus on the canvas when the stage showed no session, never on <body>", () => {
    const canvasFocus = vi.fn();
    (page.canvas as Record<string, unknown>).focus = canvasFocus;
    const { now } = railSetup({ focus: "stage", target: "empty" });
    expect(now().stage.shell.target).toEqual({ kind: "empty" });
    now().rail.set(true);
    expect(now().stage.shell.phase).toBe("closed");
    expect(canvasFocus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("is one setter for the life of the deck: the keys' listener keeps the first one it is given", () => {
    const { now, rerender } = railSetup({ open: false });
    const first = now().rail.set;
    rerender({ open: true });
    now().stage.close();
    expect(now().rail.set).toBe(first);
  });

  it("is the panel's own setter, called as it always was, with the terminal off", () => {
    const base = setup();
    const setOpen = vi.fn();
    const view = mount(RailHarness, { deps: base.deps, open: true, setOpen });
    const rail = (view.tree as { rail: ReturnType<typeof useRailPanel> }).rail;
    expect(rail.shown).toBe(true);
    const toggle = (o: boolean) => !o;
    rail.set(toggle);
    expect(setOpen, "the updater itself, for React to run on the latest state").toHaveBeenCalledWith(toggle);
  });
});

describe("keys typed before the pane can take them", () => {
  /** A keydown as the window's capture phase sees it: on the body, the board
   *  having gone inert under the stage, unless a target is given. */
  function press(key: string, extra: Record<string, unknown> = {}) {
    const e = {
      key, ctrlKey: false, metaKey: false, altKey: false, target: (globalThis as Record<string, any>).document.body,
      preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), ...extra,
    };
    for (const fn of captured.keydown!) fn(e);
    return e;
  }
  const held = (e: ReturnType<typeof press>) => e.preventDefault.mock.calls.length > 0 && e.stopImmediatePropagation.mock.calls.length > 0;
  const pointer = (onStage: boolean) => {
    for (const fn of captured.pointerdown!) fn({ target: { closest: (sel: string) => (onStage && sel === ".stage-dock" ? {} : null) } });
  };
  const type = (keys: string[]) => keys.map(k => held(press(k)));

  it("holds what is typed after a click on a card, out of the deck's shortcuts, and hands it to that click's request once", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    expect(type(["j", "k", " ", "é", "Enter", "Backspace"]), "j and k would have walked the stage to another session").toEqual([true, true, true, true, true, true]);
    const request = now().stage.shell.focusRequest;
    expect(now().stage.takeTypeAhead(request), "Enter and Backspace as xterm sends them").toBe("jk é\r\x7f");
    expect(now().stage.takeTypeAhead(request), "handed over once").toBe("");
    expect(held(press("x")), "and the keys go where they always went after").toBe(false);
  });

  it("holds after the Terminal button and the asks run too: both ask for the pane", () => {
    const { now, turnOn } = setup({ selected: "s1" });
    turnOn();
    now().stage.openFromButton(null);
    expect(held(press("a"))).toBe(true);
    now().stage.switchTo("s2", { focusPane: true });
    expect(held(press("b"))).toBe(true);
    expect(now().stage.takeTypeAhead(now().stage.shell.focusRequest), "what was typed for s1 went with s1").toBe("b");
  });

  it("holds after the stage itself asks for the keys again: Try again, Check again, Attach again, i", () => {
    // Try again brings the pane back a moment later; meanwhile its card had
    // gone, the focus was on the body, and the deck's shortcuts had the keys.
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    expect(held(press("x")), "nothing asked yet").toBe(false);
    now().stage.focusPane();
    const request = now().stage.shell.focusRequest;
    expect(now().stage.holdsTypeAhead(request), "holding, nothing typed yet").toBe("empty");
    expect(type(["o", "k"])).toEqual([true, true]);
    expect(now().stage.holdsTypeAhead(request), "still holding, for a card that answers it to catch").toBe("typed");
    expect(now().stage.holdsTypeAhead(-1)).toBeNull();
    expect(now().stage.takeTypeAhead(request)).toBe("ok");
    expect(now().stage.holdsTypeAhead(request), "handed over: nothing held").toBeNull();

    // Enter on the tile already on stage asks for the keys the same way.
    now().stage.openTile("s1", { keyboard: true });
    expect(held(press("z"))).toBe(true);
  });

  it("lets a key it cannot send go where it always went, and delivers nothing after one", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    expect(held(press("h"))).toBe(true);
    expect([
      press("c", { ctrlKey: true }), press("k", { metaKey: true }), press("ArrowUp"), press("F5"), press("Process", { keyCode: 229 }),
    ].map(held)).toEqual([false, false, false, false, false]);
    expect(held(press("j")), "still kept from the deck's shortcuts").toBe(true);
    expect(now().stage.takeTypeAhead(now().stage.shell.focusRequest), "h, then a key it could not send: not what was typed").toBe("");
  });

  it("keeps a held Enter on the Terminal button from typing a stream of answers", () => {
    const { now, turnOn } = setup({ selected: "s1" });
    turnOn();
    const button = { tagName: "BUTTON", focus: vi.fn() };
    (globalThis as Record<string, any>).document.activeElement = button;
    now().stage.openFromButton(button as unknown as Element);
    expect([press("Enter", { target: button, repeat: true }), press("Enter", { target: button, repeat: true })].map(held)).toEqual([true, true]);
    expect(now().stage.takeTypeAhead(now().stage.shell.focusRequest)).toBe("");
  });

  it("holds where the press left the focus, on the body, and in the pane's own textarea", () => {
    const { now, turnOn } = setup();
    turnOn();
    const doc = (globalThis as Record<string, any>).document;
    const card = { tagName: "DIV" };
    doc.activeElement = card;
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    expect(held(press("a", { target: card })), "the card that was clicked").toBe(true);
    expect(held(press("b")), "the body, the board having gone inert").toBe(true);
    doc.documentElement = { tagName: "HTML" };
    expect(held(press("c", { target: doc.documentElement }))).toBe(true);
    const pane = { tagName: "TEXTAREA", classList: { contains: (c: string) => c === "xterm-helper-textarea" } };
    expect(held(press("d", { target: pane })), "the pane's own textarea, between two sessions, is the hold's").toBe(true);
    expect(now().stage.takeTypeAhead(now().stage.shell.focusRequest)).toBe("abcd");
  });

  it("ends once the reader has moved the focus: an Enter on a tile or on ✕ is the control's, not the session's", () => {
    // Tab, then the arrows, to the next session's tile, and Enter: held, that
    // Enter would have answered the session the reader was leaving.
    for (const control of [{ tagName: "BUTTON", className: "nav-tile" }, { tagName: "BUTTON", className: "ts-close" }, { tagName: "INPUT" }]) {
      const { now, turnOn } = setup();
      turnOn();
      now().stage.onNodeClick("s1", page.card as unknown as Element);
      press("a");
      expect(held(press("Enter", { target: control })), control.className ?? control.tagName).toBe(false);
      expect(held(press("c")), "ended, not paused").toBe(false);
      expect(now().stage.takeTypeAhead(now().stage.shell.focusRequest)).toBe("");
    }
  });

  it("ends on Esc, which goes on to the deck, and on a press anywhere but the stage", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    expect(held(press("Escape"))).toBe(false);
    expect(held(press("a")), "Esc took the keys back").toBe(false);
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    pointer(true);
    expect(held(press("a")), "a press on the stage is still this session").toBe(true);
    pointer(false);
    expect(held(press("b"))).toBe(false);
    expect(now().stage.takeTypeAhead(now().stage.shell.focusRequest), "what it held goes with it").toBe("");
  });

  it("takes the request back with the keys: the pane, once it can, no longer reaches for them", () => {
    // Esc then ?, and the pane took the focus from under the key help sheet
    // half a second later (the hands-on run).
    const control = { tagName: "BUTTON", closest: () => null };
    const onStage = { tagName: "BUTTON", closest: (sel: string) => (sel === ".stage-dock" ? {} : null) };
    const ways: [string, () => void][] = [
      ["Esc", () => press("Escape")],
      ["the release chord", () => press("X", { ctrlKey: true, shiftKey: true, code: "KeyX" })],
      ["a press off the stage", () => pointer(false)],
      ["a key on a control the reader moved to", () => press("Enter", { target: control })],
      ["focus moved by the reader", () => { for (const fn of captured.focusin!) fn({ target: control }); }],
    ];
    for (const [how, take] of ways) {
      const { now, turnOn } = setup();
      turnOn();
      now().stage.onNodeClick("s1", page.card as unknown as Element);
      take();
      expect(now().stage.shell.focusRequest, how).toBeNull();
    }
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    const request = now().stage.shell.focusRequest;
    for (const fn of captured.focusin!) fn({ target: onStage });
    pointer(true);
    press("ArrowUp");
    expect(now().stage.shell.focusRequest, "the stage's own focus, a press on it, a key that only spoils the hold").toBe(request);
    vi.advanceTimersByTime(TYPE_AHEAD_MS + 1);
    press("a");
    expect(now().stage.shell.focusRequest, "nor a hold that ran out: nobody said not to type").toBe(request);
  });

  it("is started by a pointer on a tile, as by a click on a card", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    now().stage.openTile("s2", { keyboard: false });
    expect(held(press("u")), "the first letter for s2, not the Usage key").toBe(true);
    expect(now().stage.takeTypeAhead(now().stage.shell.focusRequest)).toBe("u");
  });

  it("is ended by any answer to its request, and only that request's answer is handed the text", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    const request = now().stage.shell.focusRequest;
    press("a");
    expect(now().stage.takeTypeAhead("an older request")).toBe("");
    expect(held(press("b")), "still waiting on its own").toBe(true);
    expect(now().stage.takeTypeAhead(request)).toBe("ab");
  });

  it("goes with the stage moving to another session or closing, and with the flag going off", () => {
    const { now, turnOn, view, props } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    now().stage.switchTo("s2", { focusPane: false });
    expect(held(press("a")), "a tile or j/k moved the stage: the letters were not for s2").toBe(false);
    now().stage.switchTo("s2", { focusPane: true });
    now().stage.close();
    expect(held(press("a"))).toBe(false);
    now().stage.switchTo("s1", { focusPane: true });
    now().stage.loadTerminalPrefs({ terminalOn: false });
    view.rerender({ ...props });
    expect(captured.keydown, "off, nothing listens").toEqual([]);
  });

  it("lets keys through again when the pane never came", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    press("a");
    vi.advanceTimersByTime(TYPE_AHEAD_MS + 1);
    expect(held(press("b"))).toBe(false);
    expect(now().stage.takeTypeAhead(now().stage.shell.focusRequest)).toBe("");
  });

  it("is not started by a way in that leaves the keys on the board, nor by a launch", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    now().stage.openTile("s2", { keyboard: true });
    expect(held(press("j"))).toBe(false);
    now().stage.launch("claude", "/work");
    expect(held(press("h")), "a launch asks for the pane, but its welcome screen is seconds away").toBe(false);
  });
});

// ── WORKSPACE: what the V4 PR5 review found ─────────────────────────────────
// (use-view.ts, workspace.css). The view is the hook's `view` dependency; the
// browser's memory of it is the key below.
const VIEW = "agent-dag.view";

describe("Workspace: a reload puts back the session it named (review 1)", () => {
  for (const later of [false, true]) {
    it(`ends with one session on the pane, the restored one, selected too, with the prefs ${later ? "later than" : "sooner than"} PREFS_WAIT_MS`, () => {
      session.set(STAGE_RESTORE_KEY, JSON.stringify({ id: "s2", at: Date.now() }));
      const { now, selectAgent, turnOn } = setup({ view: "workspace", selected: null, ready: true });
      // The board has heard of both sessions already; the prefs have not come.
      if (later) vi.advanceTimersByTime(PREFS_WAIT_MS + 1);
      turnOn();
      const { shell } = now().stage;
      expect(shell.phase).not.toBe("closed");
      expect(shell.target, "the entry rule's empty pane did not replace the restore").toEqual({ kind: "session", id: "s2" });
      expect(selectAgent.mock.calls.length).toBeGreaterThan(0);
      for (const call of selectAgent.mock.calls) expect(call[0], "the Inspector and the rail agree with the pane").toBe("s2");
    });
  }
});

describe("Workspace: entering while a Board stage is closing (review 3b)", () => {
  it("waits for the close, then does the entry rule: the selected session, else the last one", () => {
    const { view, now, props, deps, turnOn } = setup({ selected: "s2" });
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    now().stage.reveal();
    now().stage.revealed();
    now().stage.close();
    expect(now().stage.shell.phase).toBe("closing");
    view.rerender({ ...props, deps: { ...deps, view: "workspace" } });
    expect(now().stage.workspace).toBe(true);
    expect(now().stage.shell.phase, "nothing is opened under a close that is still running").toBe("closing");
    now().stage.closed("");
    const { shell } = now().stage;
    expect(shell.phase, "the pane is opened once the stage is closed").not.toBe("closed");
    expect(shell.target).toEqual({ kind: "session", id: "s2" });
  });

  it("opens the empty pane when there is nothing to put on it", () => {
    const { view, now, props, deps, turnOn } = setup();
    turnOn();
    now().stage.close();
    now().stage.closed("");
    view.rerender({ ...props, deps: { ...deps, view: "workspace" } });
    expect(now().stage.shell.target).toEqual({ kind: "empty" });
  });
});

describe("Workspace: the stage's chunk would not load (review 3c)", () => {
  it("is not on offer: the Board is drawn, the switch and the chord go, the stored view stays", () => {
    local.set(VIEW, "workspace");
    const { now, turnOn } = setup({ view: "workspace" });
    turnOn();
    expect(now().stage.workspace).toBe(true);
    expect(now().stage.workspaceOffered).toBe(true);
    now().stage.failed();
    expect(now().stage.workspace).toBe(false);
    expect(now().stage.workspaceOffered).toBe(false);
    expect(now().stage.chunkFailed).toBe(true);
    expect(now().stage.shell.phase).toBe("closed");
    expect(local.get(VIEW), "the choice is the reader's, kept for the next load").toBe("workspace");
  });
});

describe("Workspace: ⤢ and Zoom are not carried across a change of view (review 4)", () => {
  it("resets expanded on the way in", () => {
    const { view, now, props, deps, turnOn } = setup();
    turnOn();
    now().stage.toggleExpand();
    expect(now().stage.expanded).toBe(true);
    view.rerender({ ...props, deps: { ...deps, view: "workspace" } });
    expect(now().stage.workspace).toBe(true);
    expect(now().stage.expanded, "the Board's wide stage is not Zoom").toBe(false);
  });

  it("and on the way out", () => {
    const { view, now, props, deps, turnOn } = setup({ view: "workspace" });
    turnOn();
    now().stage.toggleExpand();
    expect(now().stage.expanded).toBe(true);
    view.rerender({ ...props, deps: { ...deps, view: "board" } });
    expect(now().stage.workspace).toBe(false);
    expect(now().stage.expanded).toBe(false);
  });
});

describe("Workspace: a gate the deck knows is off is forgotten by the browser (review 5)", () => {
  it("rewrites the stored view to the Board once the prefs say the Command Panel is off", () => {
    local.set(VIEW, "workspace");
    const { now } = setup({ view: "workspace" });
    expect(local.get(VIEW), "held until the deck has answered").toBe("workspace");
    now().stage.loadTerminalPrefs({ terminalOn: false });
    expect(local.get(VIEW)).toBe("board");
  });

  it("and when the platform has no panel at all", () => {
    local.set(VIEW, "workspace");
    const { now } = setup({ view: "workspace" });
    now().stage.loadTerminalPrefs({ terminalOn: true, terminalSupported: false });
    expect(local.get(VIEW)).toBe("board");
  });

  it("not while the gate is on", () => {
    local.set(VIEW, "workspace");
    const { now } = setup({ view: "workspace" });
    now().stage.loadTerminalPrefs({ terminalOn: true, terminalSupported: true });
    expect(local.get(VIEW)).toBe("workspace");
  });

  it("not on a phone, which says nothing about the gate", () => {
    local.set(VIEW, "workspace");
    const { now } = setup({ view: "workspace", phone: true });
    now().stage.loadTerminalPrefs({ terminalOn: false });
    expect(local.get(VIEW)).toBe("workspace");
  });

  it("not when the prefs were never read: the window keeps Workspace from its own copy, and the key is left alone", () => {
    local.set(VIEW, "workspace");
    const { now } = setup({ view: "workspace", ready: true });
    vi.advanceTimersByTime(PREFS_WAIT_MS + 1);
    expect(now().stage.workspace, "the switch is on from the browser's copy until the deck says otherwise").toBe(true);
    expect(local.get(VIEW)).toBe("workspace");
  });
});

describe("Workspace: a session the board has not heard of leaves the Inspector empty (review 7)", () => {
  it("clears the selection for an unknown session on the pane, and selects it once the board hears of it", () => {
    const { view, now, selectAgent, clearSelection, agents, turnOn } = setup({ view: "workspace" });
    turnOn();
    selectAgent.mockClear();
    clearSelection.mockClear();
    now().stage.openInPane("fresh");
    expect(clearSelection).toHaveBeenCalledTimes(1);
    expect(selectAgent).not.toHaveBeenCalled();
    agents.set("fresh", root("fresh"));
    view.rerender();
    expect(selectAgent).toHaveBeenCalledWith("fresh", false, false);
  });

  it("does not select it if the pane has moved on before the board heard", () => {
    const { view, now, selectAgent, agents, turnOn } = setup({ view: "workspace" });
    turnOn();
    now().stage.openInPane("fresh");
    now().stage.openInPane("s2");
    selectAgent.mockClear();
    agents.set("fresh", root("fresh"));
    view.rerender();
    expect(selectAgent).not.toHaveBeenCalledWith("fresh", false, false);
  });

  it("does the same for a new launch: nothing in focus, then the session the launch became", () => {
    const { view, now, selectAgent, clearSelection, agents, turnOn } = setup({ view: "workspace" });
    turnOn();
    clearSelection.mockClear();
    selectAgent.mockClear();
    now().stage.launch("claude", "/work");
    expect(clearSelection).toHaveBeenCalledTimes(1);
    const target = now().stage.shell.target as { kind: "launch"; key: string };
    now().stage.onLaunched({ sessionId: "new1", key: target.key });
    agents.set("new1", root("new1"));
    view.rerender();
    expect(now().stage.shell.target).toMatchObject({ kind: "session", id: "new1" });
    expect(selectAgent).toHaveBeenCalledWith("new1", false, false);
  });

  it("leaves the Board as it was: the selection is untouched by an unknown session or a launch", () => {
    const { now, clearSelection, selectAgent, turnOn } = setup();
    turnOn();
    now().stage.switchTo("fresh", { focusPane: true });
    now().stage.launch("claude", "/work");
    expect(clearSelection).not.toHaveBeenCalled();
    expect(selectAgent).not.toHaveBeenCalled();
  });
});

describe("Workspace: ✕ on a pane asks for the keys of the pane it leaves (review 10)", () => {
  it("empties the pane through the stage's own request, so the focus lands on the empty pane's action", () => {
    const { now, clearSelection, turnOn } = setup({ view: "workspace" });
    turnOn();
    now().stage.openInPane("s1");
    const before = now().stage.shell.focusRequest;
    now().stage.emptyPane();
    expect(now().stage.shell.target).toEqual({ kind: "empty" });
    expect(now().stage.shell.focusRequest, "landFocus answers it on the empty pane's action").not.toBe(before);
    expect(now().stage.shell.focusRequest).not.toBeNull();
    expect(clearSelection).toHaveBeenCalled();
  });
});

describe("Workspace: Enter on a row asks for the keys (review 9)", () => {
  it("opens the session with a focus request, the way a card click does", () => {
    const { now, turnOn } = setup({ view: "workspace" });
    turnOn();
    now().stage.openInPane("s2", { focusPane: true });
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s2" });
    expect(now().stage.shell.focusRequest).not.toBeNull();
  });
});

describe("Workspace: a row opens its session whatever the pane is doing (review 3a)", () => {
  it("opens the pane on it when the stage is closed, as the plan's first row says", () => {
    const { now, turnOn } = setup({ view: "workspace" });
    turnOn();
    now().stage.close();
    now().stage.closed("");
    expect(now().stage.shell.phase).toBe("closed");
    now().stage.openInPane("s2");
    expect(now().stage.shell.phase).not.toBe("closed");
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s2" });
  });
});

describe("the gate, the hook and j and k, run (beside the source pins of v4-workspace-*.test.ts)", () => {
  it("with the Command Panel off Workspace is not on offer and the layout is the Board's, once the deck has said so", () => {
    const { now } = setup({ view: "workspace" });
    expect(now().stage.workspace, "from the browser's copy, until the deck answers").toBe(true);
    expect(now().stage.workspaceOffered).toBe(true);
    now().stage.loadTerminalPrefs({ terminalOn: false });
    expect(now().stage.workspace).toBe(false);
    expect(now().stage.workspaceOffered).toBe(false);
    expect(now().stage.shell.phase).toBe("closed");
    expect(now().stage.keysRef.current, "claims no key").toBeNull();
  });

  it("never offers it on a phone, whatever is stored", () => {
    const { now, turnOn } = setup({ view: "workspace", phone: true });
    turnOn();
    expect(now().stage.workspaceOffered).toBe(false);
    expect(now().stage.workspace).toBe(false);
  });

  it("does not close the Inspector for the pane, or the pane for the Inspector, in Workspace", () => {
    const { now, setDetailOpen, turnOn } = setup({ view: "workspace", detailOpen: true });
    turnOn();
    expect(now().stage.shell.phase).not.toBe("closed");
    expect(setDetailOpen).not.toHaveBeenCalled();
    now().stage.openInPane("s2");
    expect(setDetailOpen).not.toHaveBeenCalled();
    expect(now().stage.shell.phase).not.toBe("closed");
  });

  it("evicts them each other on the Board, as it always did", () => {
    const { now, setDetailOpen, turnOn } = setup({ detailOpen: true });
    turnOn();
    now().stage.onNodeClick("s1", page.card as unknown as Element);
    expect(setDetailOpen).toHaveBeenCalledWith(false);
  });

  it("leaves the Board in the same update that changes the view: the stage goes at once, Zoom given back", () => {
    const { now, turnOn } = setup({ view: "workspace" });
    turnOn();
    now().stage.toggleExpand();
    expect(now().stage.expanded).toBe(true);
    now().stage.leaveWorkspace();
    expect(now().stage.expanded).toBe(false);
    expect(now().stage.shell.phase).toBe("closed");
  });

  it("walks the list's rows with j and k in Workspace and the navigator's tiles on the Board", () => {
    const rows = ["s2", "s1"].map(id => ({
      getClientRects: () => [{}],
      closest: () => null,
      getAttribute: (name: string) => (name === "data-session" ? id : null),
    }));
    const g = globalThis as unknown as { document: Record<string, unknown> };
    g.document.querySelectorAll = (sel: string) => (sel.includes(".session-list .sl-row[data-session]") ? rows : []);
    const ws = setup({ view: "workspace" });
    ws.turnOn();
    const keys = ws.now().stage.keysRef.current!;
    expect(keys.mode).toBe("rail");
    expect(keys.order).toEqual(["s2", "s1"]);
    ws.now().stage.toggleExpand();
    expect(ws.now().stage.keysRef.current!.order, "Zoom folds the list away: no rows to walk").toEqual([]);
    const board = setup();
    board.turnOn();
    expect(board.now().stage.keysRef.current!.mode).toBeUndefined();
  });
});

describe("Workspace: before the deck answers, from the browser's own copy", () => {
  // A window left in Workspace was left with the switch on (loadTerminalPrefs
  // forgets Workspace when the deck says off), so it starts with the switch on:
  // its pane opens, and its kept tabs come back, without waiting for the
  // prefs, which at start-up can come seconds after the deck's sessions. The
  // answer confirms it or takes it down.
  it("starts with the switch on: Workspace is drawn and its pane opens at once, however long the deck takes", () => {
    const { now } = setup({ view: "workspace", ready: true });
    expect(now().stage.enabled).toBe(true);
    expect(now().stage.workspace).toBe(true);
    expect(now().stage.workspaceOffered).toBe(true);
    expect(now().stage.shell.phase, "the pane is there before the answer").not.toBe("closed");
    vi.advanceTimersByTime(PREFS_WAIT_MS * 20);
    expect(now().stage.workspace, "no Board while the deck has not answered").toBe(true);
  });

  it("the answer that says on keeps the pane it opened, once however many answers come", () => {
    const { now, turnOn } = setup({ view: "workspace", ready: true });
    const first = now().stage.shell;
    expect(first.target).toEqual({ kind: "empty" });
    turnOn();
    now().stage.loadTerminalPrefs({ terminalOn: true, terminalSupported: true });
    expect(now().stage.shell, "the same pane, not reopened").toBe(first);
  });

  it("the answer that says off takes it down at once: the Board, the stage closed, Workspace forgotten", () => {
    local.set(VIEW, "workspace");
    const { now } = setup({ view: "workspace", ready: true });
    now().stage.openInPane("s1", { focusPane: true });
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "s1" });
    now().stage.loadTerminalPrefs({ terminalOn: false });
    expect(now().stage.enabled).toBe(false);
    expect(now().stage.workspace).toBe(false);
    expect(now().stage.shell.phase).toBe("closed");
    expect(now().stage.keysRef.current, "claims no key").toBeNull();
    expect(local.get(VIEW)).toBe("board");
  });

  it("a window left on the Board, or a phone, waits for the answer with the switch off", () => {
    expect(setup().now().stage.enabled).toBe(false);
    expect(setup({ view: "workspace", phone: true }).now().stage.enabled).toBe(false);
  });

  it("a detached window, always Workspace, starts with the switch on and never draws the Board", () => {
    setWindowIdForTests("w-abc123");
    try {
      const { now, turnOn } = setup({ view: "workspace", ready: true });
      expect(now().stage.enabled).toBe(true);
      vi.advanceTimersByTime(PREFS_WAIT_MS * 20);
      expect(now().stage.workspace).toBe(true);
      expect(now().stage.shell.phase).not.toBe("closed");
      turnOn();
      expect(now().stage.workspace).toBe(true);
    } finally {
      setWindowIdForTests(null);
    }
  });
});

describe("Workspace: the one-time gate hold (PREFS_WAIT_MS)", () => {
  // Left for a window whose switch starts off with Workspace stored: one opened
  // phone-sized and widened before the deck answered. It holds Workspace while
  // the deck has not said whether the Command Panel is on, gives the hold up
  // PREFS_WAIT_MS after the deck is there, and opens nothing before the answer.
  function widened(ready = true) {
    const t = setup({ view: "workspace", phone: true, ready });
    t.view.rerender({ ...t.props, deps: { ...t.props.deps, phone: false } });
    const widen = (deps: Partial<StageDeps>) => t.view.rerender({ ...t.props, deps: { ...t.props.deps, phone: false, ...deps } });
    return { ...t, widen };
  }

  it("pins the hold: Workspace is drawn before the answer, with nothing on the pane, for PREFS_WAIT_MS", () => {
    const { now } = widened();
    expect(PREFS_WAIT_MS).toBe(3000);
    expect(now().stage.enabled).toBe(false);
    expect(now().stage.workspace, "held").toBe(true);
    expect(now().stage.shell.phase, "nothing opens before the deck has answered").toBe("closed");
    vi.advanceTimersByTime(PREFS_WAIT_MS - 1);
    expect(now().stage.workspace, "still held a beat before the end").toBe(true);
    vi.advanceTimersByTime(1);
    expect(now().stage.workspace, "given up at PREFS_WAIT_MS").toBe(false);
    expect(now().stage.shell.phase).toBe("closed");
  });

  it("counts the wait from the deck being there, not from the page's load: a deck still starting keeps the hold", () => {
    const { now, widen } = widened(false);
    vi.advanceTimersByTime(PREFS_WAIT_MS * 5);
    expect(now().stage.workspace, "no history yet: the deck is still starting, the layout is held").toBe(true);
    widen({ ready: true });
    vi.advanceTimersByTime(PREFS_WAIT_MS - 1);
    expect(now().stage.workspace, "the wait starts with the history").toBe(true);
    vi.advanceTimersByTime(1);
    expect(now().stage.workspace, "given up PREFS_WAIT_MS after the deck was there").toBe(false);
  });

  it("a late answer after the wait ran out puts Workspace back", () => {
    const { now, turnOn } = widened();
    vi.advanceTimersByTime(PREFS_WAIT_MS + 1);
    expect(now().stage.workspace).toBe(false);
    turnOn();
    expect(now().stage.workspace, "the answer that came late still counts").toBe(true);
  });

  it("opens the pane once however many presses and answers come during the hold", () => {
    const { now, turnOn } = widened(false);
    // Presses while the flag is not known to be on are not the stage's.
    now().stage.openInPane("s1");
    now().stage.openInPane("s1", { focusPane: true });
    now().stage.emptyPane();
    expect(now().stage.shell.phase).toBe("closed");
    turnOn();
    const first = now().stage.shell;
    expect(first.phase).not.toBe("closed");
    // The same answer again (two tabs, or a press that crossed the first): no second open.
    now().stage.loadTerminalPrefs({ terminalOn: true });
    now().stage.loadTerminalPrefs({ terminalOn: true, terminalSupported: true });
    expect(now().stage.shell, "the same pane, not reopened").toBe(first);
  });
});

describe("Workspace: a rail panel asked for while Zoom is on", () => {
  // Zoom folds Usage and Machine with the list and the Inspector. A panel asked
  // for during it (U, S, the panel bar, the menu) ends Zoom, so the panel is
  // on screen where it belongs and the press is answered.
  interface Rail { deps: StageDeps; open: boolean; setOpen: ReturnType<typeof vi.fn> }
  function ZoomRail({ deps, open, setOpen }: Rail) {
    const stage = useStage(deps);
    const rail = useRailPanel(stage, open, setOpen);
    return { stage, rail };
  }
  function railInWorkspace(open: boolean) {
    const base = setup({ view: "workspace" });
    const setOpen = vi.fn();
    const view = mount(ZoomRail, { deps: base.deps, open, setOpen });
    const now = () => view.tree as { stage: ReturnType<typeof useStage>; rail: ReturnType<typeof useRailPanel> };
    now().stage.loadTerminalPrefs({ terminalOn: true });
    return { now, setOpen, view, deps: base.deps };
  }

  it("leaves Zoom and opens the panel", () => {
    const { now, setOpen } = railInWorkspace(false);
    now().stage.toggleExpand();
    expect(now().stage.expanded).toBe(true);
    now().rail.set(o => !o);
    expect(now().stage.expanded, "asking for a panel ends Zoom").toBe(false);
    expect(setOpen).toHaveBeenCalledWith(true);
  });

  it("treats a panel that was open and folded as closed, so the press brings it back instead of closing it", () => {
    const { now, setOpen, view, deps } = railInWorkspace(true);
    expect(now().rail.shown).toBe(true);
    now().stage.toggleExpand();
    view.rerender({ deps, open: true, setOpen });
    expect(now().rail.shown, "folded: aria-expanded must not promise it").toBe(false);
    now().rail.set(o => !o);
    expect(now().stage.expanded).toBe(false);
    expect(setOpen).toHaveBeenCalledWith(true);
  });

  it("does nothing to Zoom when the panel is being closed", () => {
    const { now, setOpen } = railInWorkspace(true);
    now().rail.set(false);
    expect(setOpen).toHaveBeenCalledWith(false);
    expect(now().stage.expanded).toBe(false);
  });
});

describe("Workspace: sessions side by side (internal #102)", () => {
  const five = ["s1", "s2", "s3", "s4", "s5"].map(id => root(id));
  function inWorkspace() {
    const t = setup({ view: "workspace", agents: five, selected: "s1" });
    t.turnOn();
    t.now().stage.switchTo("s1", { focusPane: true });
    return t;
  }
  const panes = (t: ReturnType<typeof inWorkspace>) => paneIds(t.now().stage.split.root);
  /** What each pane shows, in pane order. */
  const shows = (t: ReturnType<typeof inWorkspace>) => {
    const st = t.now().stage;
    return panes(t).map(id => {
      const target = paneTarget(st.split, id, st.shell.phase !== "closed" ? st.shell.target : null);
      return target.kind === "session" ? target.id : target.kind;
    });
  };

  it("opens a second session beside the first, with the keys in the new pane", () => {
    const t = inWorkspace();
    expect(panes(t)).toHaveLength(1);
    t.now().stage.openBeside("s2");
    expect(panes(t)).toHaveLength(2);
    expect(shows(t)).toEqual(["s1", "s2"]);
    expect(t.now().stage.shell.target, "the new pane has the keys").toEqual({ kind: "session", id: "s2" });
    expect(t.now().stage.split.focused).toBe(panes(t)[1]);
  });

  // A row of another machine dragged in: its row id goes where a local id goes
  // (the pane then asks the device for its terminal, remote-panes.ts).
  it.each([
    ["right", "right", 2], ["left", "left", 2], ["top", "top", 2], ["bottom", "bottom", 2],
  ] as const)("drops a remote row on a pane's %s edge as a new pane there", (_, zone, count) => {
    const t = inWorkspace();
    const pane = panes(t)[0];
    t.now().stage.openBeside("remote:dev1:abc", { at: pane, zone });
    expect(panes(t)).toHaveLength(count);
    expect(shows(t)).toContain("remote:dev1:abc");
    expect(t.now().stage.shell.target).toEqual({ kind: "session", id: "remote:dev1:abc" });
    // The local pane is untouched, and sits on the other side of the new one.
    const order = shows(t);
    expect(order.indexOf("s1") < order.indexOf("remote:dev1:abc")).toBe(zone === "right" || zone === "bottom");
  });

  it("drops a remote row into a pane as a tab, and a second drop finds that tab", () => {
    const t = inWorkspace();
    const pane = panes(t)[0];
    t.now().stage.dropHere(pane, "remote:dev1:abc");
    expect(t.now().stage.shell.target).toEqual({ kind: "session", id: "remote:dev1:abc" });
    expect(panes(t)).toHaveLength(1);
    t.now().stage.openBeside("remote:dev1:abc");
    expect(panes(t), "never a second tab or pane").toHaveLength(1);
  });

  it("a local row dropped on an edge still opens beside, unchanged", () => {
    const t = inWorkspace();
    t.now().stage.openBeside("s2", { at: panes(t)[0], zone: "right" });
    expect(shows(t)).toEqual(["s1", "s2"]);
  });

  // A saved session dragged from the history dialog (the same drop as a list row, with the row's facts).
  const saved = (over: Partial<import("../session-history").SavedSession> = {}) =>
    ({ id: "saved-1", provider: "codex" as const, cwd: "/work/app", title: "Fix the build", updatedAt: 1, unavailable: null, profile: "Work", ...over });

  it("drops a saved session in a pane as a tab that resumes once, with its provider and profile", () => {
    const t = inWorkspace();
    const pane = panes(t)[0];
    t.now().stage.dropHere(pane, "saved-1", { history: saved() });
    const target = t.now().stage.shell.target;
    expect(target).toMatchObject({ kind: "session", id: "saved-1", history: { provider: "codex", profile: "Work", id: "saved-1" } });
    expect(panes(t), "a tab, not a new pane").toHaveLength(1);
    const resume = (target as { resumeSaved: () => boolean }).resumeSaved;
    expect([resume(), resume()], "one resume only").toEqual([true, false]);
  });

  it("drops a saved session on an edge into a new pane by the normal split rules", () => {
    const t = inWorkspace();
    t.now().stage.openBeside("saved-2", { at: panes(t)[0], zone: "right", history: saved({ id: "saved-2", provider: "claude", profile: undefined }) });
    expect(panes(t)).toHaveLength(2);
    expect(shows(t)).toEqual(["s1", "saved-2"]);
    expect(t.now().stage.shell.target).toMatchObject({ kind: "session", id: "saved-2", history: { provider: "claude" } });
  });

  it("reuses the tab of a saved session that is already open, never a second one", () => {
    const t = inWorkspace();
    t.now().stage.dropHere(panes(t)[0], "saved-1", { history: saved() });
    t.now().stage.openBeside("saved-1", { at: panes(t)[0], zone: "right", history: saved() });
    t.now().stage.dropHere(panes(t)[0], "saved-1", { history: saved() });
    expect(panes(t)).toHaveLength(1);
    const tabs = paneTabs(t.now().stage.split, panes(t)[0], t.now().stage.shell.phase !== "closed" ? t.now().stage.shell.target : null);
    expect(tabs.filter(x => x.kind === "session" && x.id === "saved-1")).toHaveLength(1);
  });

  it("opens nothing for an unavailable saved session", () => {
    const t = inWorkspace();
    const before = t.now().stage.shell.target;
    t.now().stage.dropHere(panes(t)[0], "saved-3", { history: saved({ id: "saved-3", unavailable: "folder" }) });
    t.now().stage.openBeside("saved-3", { zone: "right", history: saved({ id: "saved-3", unavailable: "profile" }) });
    expect(t.now().stage.shell.target).toEqual(before);
    expect(panes(t)).toHaveLength(1);
  });

  it("never opens a session twice: one already in a pane gets the keys there", () => {
    const t = inWorkspace();
    t.now().stage.openBeside("s2");
    t.now().stage.openBeside("s1");
    expect(panes(t), "no third pane, no second attach").toHaveLength(2);
    expect(shows(t)).toEqual(["s1", "s2"]);
    expect(t.now().stage.split.focused).toBe(panes(t)[0]);
    expect(t.now().stage.shell.target).toEqual({ kind: "session", id: "s1" });
    // A click on a card for a session in another pane does the same (openOn).
    t.now().stage.switchTo("s2", { focusPane: true });
    expect(panes(t)).toHaveLength(2);
    expect(shows(t)).toEqual(["s1", "s2"]);
    expect(t.now().stage.split.focused).toBe(panes(t)[1]);
  });

  // A card's click on the Board puts its session on the stage before the view
  // turns to Workspace, and a Board stage is carried into the pane in focus.
  // Both went into the pane in focus, over the session it showed, though
  // another pane already had theirs: one session in two panes, one gone.
  it.each([
    ["a card's click", (t: ReturnType<typeof inWorkspace>) => t.now().stage.openInPane("s1", { focusPane: true })],
    ["a Board stage carried in", (t: ReturnType<typeof inWorkspace>) => t.now().stage.switchTo("s1", { focusPane: true })],
  ])("comes back from the Board to the pane that has the session, by %s", (_, wayIn) => {
    const t = inWorkspace();
    t.now().stage.openBeside("s2");
    const [first, second] = panes(t);
    expect(t.now().stage.split.focused).toBe(second);
    t.now().stage.leaveWorkspace();
    t.view.rerender({ ...t.props, deps: { ...t.deps, view: "board" } });
    expect(t.now().stage.shell.phase).toBe("closed");
    wayIn(t);
    t.view.rerender({ ...t.props, deps: { ...t.deps, view: "workspace" } });
    expect(shows(t), "no second pane on s1, and s2 still in its own").toEqual(["s1", "s2"]);
    expect(t.now().stage.split.focused, "the keys go to the pane that had it").toBe(first);
    expect(t.now().stage.shell.target).toEqual({ kind: "session", id: "s1" });
    t.now().stage.reveal();
    t.now().stage.revealed();
    expect(t.now().stage.requestFor(first!), "the keyboard goes into that pane").not.toBeNull();
    expect(t.now().stage.requestFor(second!)).toBeNull();
  });

  it("leaves the panes alone when a session no pane shows comes from the Board: it opens in the pane in focus", () => {
    const t = inWorkspace();
    t.now().stage.openBeside("s2");
    t.now().stage.leaveWorkspace();
    t.view.rerender({ ...t.props, deps: { ...t.deps, view: "board" } });
    t.now().stage.openInPane("s3", { focusPane: true });
    t.view.rerender({ ...t.props, deps: { ...t.deps, view: "workspace" } });
    expect(shows(t)).toEqual(["s1", "s3"]);
  });

  it("holds eight at most: a ninth opens in the pane in focus, and the deck says why (CCD-64)", () => {
    const nine = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9"].map(id => root(id));
    const t = setup({ view: "workspace", agents: nine, selected: "s1" });
    t.turnOn();
    t.now().stage.switchTo("s1", { focusPane: true });
    // The 2×2 grid, then each of its panes cut in two side by side: four
    // across and two down, which the 1440 × 848 canvas holds at 40 × 8 each.
    t.now().stage.openBeside("s2");
    const [left, right] = panes(t);
    t.now().stage.openBeside("s3", { at: left!, zone: "bottom" });
    t.now().stage.openBeside("s4", { at: right!, zone: "bottom" });
    panes(t).forEach((at, i) => t.now().stage.openBeside(`s${5 + i}`, { at, zone: "right" }));
    expect(panes(t)).toHaveLength(8);
    expect([...shows(t)].sort()).toEqual(["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"]);
    const focused = t.now().stage.split.focused;
    t.now().stage.openBeside("s9");
    expect(panes(t)).toHaveLength(8);
    expect(t.now().stage.split.focused).toBe(focused);
    expect(t.now().stage.shell.target).toEqual({ kind: "session", id: "s9" });
    expect(t.now().stage.splitNote).toBe(en["board.stage.split.full"]);
  });

  it("closes one pane alone: the others keep their sessions, the keys go beside it", () => {
    const t = inWorkspace();
    t.now().stage.openBeside("s2");
    t.now().stage.openBeside("s3");
    expect(shows(t)).toEqual(["s1", "s2", "s3"]);
    const [, middle] = panes(t);
    // A pane without the keys: the pane with them keeps them.
    const keys = t.now().stage.split.focused;
    t.now().stage.closePane(middle!);
    expect(shows(t)).toEqual(["s1", "s3"]);
    expect(t.now().stage.split.focused).toBe(keys);
    // The pane with the keys: they go to the pane left.
    t.now().stage.closePane(keys);
    expect(shows(t)).toEqual(["s1"]);
    expect(t.now().stage.shell.target).toEqual({ kind: "session", id: "s1" });
    // The last pane empties, as the one pane always did.
    t.now().stage.closePane(panes(t)[0]!);
    expect(panes(t)).toHaveLength(1);
    expect(t.now().stage.shell.target).toEqual({ kind: "empty" });
  });

  it("fills the Workspace with one pane and gives the others their room back", () => {
    const t = inWorkspace();
    t.now().stage.openBeside("s2");
    const [first] = panes(t);
    t.now().stage.toggleMax(first!);
    expect(t.now().stage.split.max).toBe(first);
    expect(t.now().stage.split.focused, "the filled pane has the keys").toBe(first);
    t.now().stage.showAll();
    expect(t.now().stage.split.max).toBeNull();
    expect(shows(t)).toEqual(["s1", "s2"]);
  });

  it("moves a pane by its header: same pane id, so the same terminal, in its new place", () => {
    const t = inWorkspace();
    t.now().stage.openBeside("s2");
    const [a, b] = panes(t);
    t.now().stage.movePaneTo(b!, a!, "left");
    expect(panes(t)).toEqual([b, a]);
    expect(shows(t)).toEqual(["s2", "s1"]);
  });

  it("on the Board there is one stage: beside is the stage as it was", () => {
    const t = setup({ agents: five });
    t.turnOn();
    t.now().stage.openBeside("s2");
    expect(panes(t as unknown as ReturnType<typeof inWorkspace>)).toHaveLength(1);
    expect(t.now().stage.shell.target).toEqual({ kind: "session", id: "s2" });
  });
});


describe("Workspace: a pane holds tabs", () => {
  const six = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9", "s10"].map(id => root(id));
  type T = ReturnType<typeof setup>;
  function inWorkspace(): T {
    const t = setup({ view: "workspace", agents: six, selected: "s1" });
    t.turnOn();
    t.now().stage.switchTo("s1", { focusPane: true });
    return t;
  }
  const S = (id: string) => ({ kind: "session" as const, id });
  const panes = (t: T) => paneIds(t.now().stage.split.root);
  const live = (t: T) => (t.now().stage.shell.phase !== "closed" ? t.now().stage.shell.target : null);
  /** What each pane shows, in pane order. */
  const shows = (t: T) => panes(t).map(id => {
    const target = paneTarget(t.now().stage.split, id, live(t));
    return target.kind === "session" ? target.id : target.kind;
  });
  /** Each pane's tabs, in pane order. */
  const tabs = (t: T) => panes(t).map(id => paneTabs(t.now().stage.split, id, live(t)).map(x => (x.kind === "session" ? x.id : x.kind)));
  /** Two columns: s1 on the left, s2 on the right with the keys. */
  function twoColumns(): T {
    const t = inWorkspace();
    t.now().stage.openBeside("s2");
    expect(shows(t)).toEqual(["s1", "s2"]);
    return t;
  }
  /** From two panes to eight (CCD-64): each cut in two, one above the other,
   *  then each of the four cut in two side by side. Four across and two down,
   *  which the 1440 × 848 canvas holds at 40 × 8 each. */
  function toEight(t: T, ids = ["s3", "s4", "s5", "s6", "s7", "s8"]): void {
    const [left, right] = panes(t);
    t.now().stage.openBeside(ids[0]!, { at: left!, zone: "bottom" });
    t.now().stage.openBeside(ids[1]!, { at: right!, zone: "bottom" });
    panes(t).forEach((at, i) => t.now().stage.openBeside(ids[2 + i]!, { at, zone: "right" }));
    expect(panes(t), "eight panes").toHaveLength(8);
  }

  it("opens a third session as a tab of the column in focus: two columns stay, and the original comes back as it was", () => {
    const t = twoColumns();
    const [, right] = panes(t);
    t.now().stage.openInPane("s3", { focusPane: true });
    expect(panes(t), "still two columns").toHaveLength(2);
    expect(tabs(t)).toEqual([["s1"], ["s2", "s3"]]);
    expect(shows(t)).toEqual(["s1", "s3"]);
    expect(t.now().stage.split.focused).toBe(right);
    // The original again: the same tab, no third one, no new pane.
    t.now().stage.openInPane("s2", { focusPane: true });
    expect(tabs(t)).toEqual([["s1"], ["s2", "s3"]]);
    expect(shows(t)).toEqual(["s1", "s2"]);
    expect(t.now().stage.shell.target).toEqual(S("s2"));
  });

  it("does the same for a session opened on the Board, back in Workspace", () => {
    const t = twoColumns();
    t.now().stage.leaveWorkspace();
    t.view.rerender({ ...t.props, deps: { ...t.deps, view: "board" } });
    t.now().stage.openInPane("s3", { focusPane: true });
    t.view.rerender({ ...t.props, deps: { ...t.deps, view: "workspace" } });
    expect(panes(t)).toHaveLength(2);
    expect(tabs(t)).toEqual([["s1"], ["s2", "s3"]]);
    expect(shows(t)).toEqual(["s1", "s3"]);
  });

  it("brings back a session from a tab behind, in another pane, with the keys, and moves no tab", () => {
    const t = twoColumns();
    const [left, right] = panes(t);
    t.now().stage.openInPane("s3", { focusPane: true });
    t.now().stage.switchTo("s1", { focusPane: true });
    expect(t.now().stage.split.focused).toBe(left);
    // s2 is a tab behind s3 in the right pane.
    t.now().stage.switchTo("s2", { focusPane: true });
    expect(t.now().stage.split.focused).toBe(right);
    expect(tabs(t)).toEqual([["s1"], ["s2", "s3"]]);
    expect(shows(t)).toEqual(["s1", "s2"]);
    t.now().stage.reveal();
    t.now().stage.revealed();
    const asked = t.now().stage.requestFor(right!);
    expect(asked, "the keyboard goes into that tab's terminal").not.toBeNull();
    expect(t.now().stage.requestFor(left!)).toBeNull();
    // A click on a row asks for no keys: the pane's one stage switches in
    // place and is handed the request it already answered, not a new one.
    t.now().stage.openInPane("s3");
    expect(shows(t)).toEqual(["s1", "s3"]);
    expect(t.now().stage.requestFor(right!)).toBe(asked);
    t.now().stage.openInPane("s2");
    expect(t.now().stage.requestFor(right!)).toBe(asked);
    // ⇧↵ (beside) on a session already in a tab does the same: no new pane.
    t.now().stage.openBeside("s3");
    expect(panes(t)).toHaveLength(2);
    expect(shows(t)).toEqual(["s1", "s3"]);
  });

  it("switches tabs from the strip: with the keys on a press, on the strip by the arrows", () => {
    const t = twoColumns();
    const [left, right] = panes(t);
    t.now().stage.openInPane("s3", { focusPane: true });
    t.now().stage.activateTab(right!, S("s2"), { keys: false });
    expect(shows(t)).toEqual(["s1", "s2"]);
    expect(tabs(t)).toEqual([["s1"], ["s2", "s3"]]);
    // A tab of a pane without the keys: that pane takes them.
    t.now().stage.activateTab(left!, S("s1"), { keys: true });
    expect(t.now().stage.split.focused).toBe(left);
    expect(shows(t)).toEqual(["s1", "s2"]);
    // A tab the pane does not hold is no switch.
    t.now().stage.activateTab(left!, S("s3"), { keys: true });
    expect(shows(t)).toEqual(["s1", "s2"]);
  });

  it("closes a tab alone: the neighbour comes on, the session runs on, the last tab closes its pane", () => {
    const t = twoColumns();
    const [left, right] = panes(t);
    t.now().stage.openInPane("s3", { focusPane: true });
    t.now().stage.openInPane("s4", { focusPane: true });
    t.now().stage.activateTab(right!, S("s3"), { keys: true });
    expect(tabs(t)).toEqual([["s1"], ["s2", "s3", "s4"]]);
    // The tab on show: its right-hand neighbour comes on, with the keys.
    t.now().stage.closeTab(right!, S("s3"));
    expect(tabs(t)).toEqual([["s1"], ["s2", "s4"]]);
    expect(shows(t)).toEqual(["s1", "s4"]);
    expect(t.now().stage.split.focused).toBe(right);
    // A tab behind: the one on show stays.
    t.now().stage.closeTab(right!, S("s2"));
    expect(tabs(t)).toEqual([["s1"], ["s4"]]);
    expect(shows(t)).toEqual(["s1", "s4"]);
    // Nothing was ended: the board still has every session.
    for (const id of ["s2", "s3"]) expect(t.agents.has(id)).toBe(true);
    // The last tab of a pane beside another: its pane closes, the keys go beside.
    t.now().stage.closeTab(right!, S("s4"));
    expect(panes(t)).toEqual([left]);
    expect(t.now().stage.shell.target).toEqual(S("s1"));
    // The last tab of the one pane: the pane empties, as it always did.
    t.now().stage.closeTab(left!, S("s1"));
    expect(panes(t)).toHaveLength(1);
    expect(t.now().stage.shell.target).toEqual({ kind: "empty" });
    expect(tabs(t)).toEqual([[]]);
  });

  it("at eight panes, beside opens as a tab of the pane it was asked beside, and says why (CCD-64)", () => {
    const t = twoColumns();
    toEight(t);
    const focused = t.now().stage.split.focused;
    const before = tabs(t);
    t.now().stage.openBeside("s9");
    expect(panes(t)).toHaveLength(8);
    expect(t.now().stage.split.focused).toBe(focused);
    const at = panes(t).indexOf(focused);
    expect(tabs(t)[at]).toEqual([...before[at]!, "s9"]);
    expect(t.now().stage.splitNote).toBe(en["board.stage.split.full"]);
    // A drop on another pane's edge: a tab of that pane, which takes the keys.
    const other = panes(t).find(id => id !== focused)!;
    t.now().stage.openBeside("s10", { at: other, zone: "right" });
    expect(t.now().stage.split.focused).toBe(other);
    expect(tabs(t)[panes(t).indexOf(other)]).toContain("s10");
    expect(panes(t)).toHaveLength(8);
  });

  it("with no room for another pane, opens a tab in the pane in focus, and says so", () => {
    // Measured as the pane opens, which a window left in Workspace does as it
    // mounts: the cell is set first.
    const min = setup().now().stage.paneMin;
    // A cell that holds one pane, and not two side by side nor one above the
    // other; measured as the pane opens.
    page.canvas.clientWidth = page.canvas.box.w = 2 * min.w;
    page.canvas.clientHeight = page.canvas.box.h = 2 * min.h;
    const t = setup({ view: "workspace", agents: six, selected: "s1" });
    t.turnOn();
    t.now().stage.switchTo("s1", { focusPane: true });
    expect(t.now().stage.roomBeside(t.now().stage.split.focused, "right")).toBe(false);
    t.now().stage.openBeside("s2");
    expect(panes(t)).toHaveLength(1);
    expect(tabs(t)).toEqual([["s1", "s2"]]);
    expect(shows(t)).toEqual(["s2"]);
    expect(t.now().stage.splitNote).toBe(en["board.stage.split.noRoom"]);
  });

  // INTERNAL #168: since a click keeps a session as a tab, a drag of it onto
  // an edge only ever brought its tab back: four panes could not be made.
  it("takes an open session dragged onto a pane's edge out of its tabs into a new pane there, with the keys", () => {
    const t = inWorkspace();
    t.now().stage.openInPane("s2", { focusPane: true });
    expect(tabs(t)).toEqual([["s1", "s2"]]);
    const [only] = panes(t);
    // s1, a tab behind s2: the overlay names the move, the drop makes it.
    expect(t.now().stage.sessionMove("s1", only!, "right")).toBe("tab");
    expect(t.now().stage.moveSessionTo("s1", only!, "right")).toBe(true);
    expect(tabs(t)).toEqual([["s2"], ["s1"]]);
    expect(t.now().stage.split.focused, "the keys go with it").toBe(panes(t)[1]);
    expect(t.now().stage.shell.target).toEqual(S("s1"));
    // The tab on show, dragged out: the pane it leaves shows its neighbour.
    t.now().stage.openInPane("s3", { focusPane: true });
    expect(tabs(t)).toEqual([["s2"], ["s1", "s3"]]);
    const [left] = panes(t);
    expect(t.now().stage.moveSessionTo("s3", left!, "bottom")).toBe(true);
    expect(tabs(t)).toEqual([["s2"], ["s3"], ["s1"]]);
    expect(shows(t)).toEqual(["s2", "s3", "s1"]);
    expect(t.now().stage.shell.target).toEqual(S("s3"));
    // And a fourth: every session in one tab, none twice, none ended.
    t.now().stage.openInPane("s4", { focusPane: true });
    expect(t.now().stage.moveSessionTo("s4", panes(t)[2]!, "bottom")).toBe(true);
    expect(panes(t)).toHaveLength(4);
    expect(tabs(t).flat().sort()).toEqual(["s1", "s2", "s3", "s4"]);
    for (const id of ["s1", "s2", "s3", "s4"]) expect(t.agents.has(id)).toBe(true);
  });

  it("moves the whole pane, the same terminal, when the session dragged is its pane's only tab", () => {
    const t = twoColumns();
    const [left, right] = panes(t);
    expect(t.now().stage.sessionMove("s1", right!, "bottom")).toBe("pane");
    expect(t.now().stage.moveSessionTo("s1", right!, "bottom")).toBe(true);
    expect(panes(t), "the same pane ids, so the same terminals").toEqual([right, left]);
    expect(shows(t)).toEqual(["s2", "s1"]);
    expect(t.now().stage.split.focused).toBe(left);
    expect(t.now().stage.shell.target).toEqual(S("s1"));
  });

  it("only brings the tab back when the open session cannot move: its own lone pane, eight panes, no room", () => {
    const t = twoColumns();
    const [left] = panes(t);
    expect(t.now().stage.sessionMove("s1", left!, "right"), "its own lone pane").toBeNull();
    expect(t.now().stage.moveSessionTo("s1", left!, "right")).toBe(false);
    expect(tabs(t)).toEqual([["s1"], ["s2"]]);
    toEight(t);
    t.now().stage.openInPane("s9", { focusPane: true });
    expect(panes(t)).toHaveLength(8);
    const before = tabs(t);
    expect(t.now().stage.sessionMove("s9", left!, "right"), "a ninth pane").toBeNull();
    expect(t.now().stage.moveSessionTo("s9", left!, "right")).toBe(false);
    expect(tabs(t)).toEqual(before);
  });

  it("with no room for another pane, an open session dragged onto an edge stays in its tab", () => {
    // Measured as the pane opens, which a window left in Workspace does as it
    // mounts: the cell is set first.
    const min = setup().now().stage.paneMin;
    page.canvas.clientWidth = page.canvas.box.w = 2 * min.w;
    page.canvas.clientHeight = page.canvas.box.h = 2 * min.h;
    const t = setup({ view: "workspace", agents: six, selected: "s1" });
    t.turnOn();
    t.now().stage.switchTo("s1", { focusPane: true });
    t.now().stage.openInPane("s2", { focusPane: true });
    const at = t.now().stage.split.focused;
    expect(t.now().stage.sessionMove("s1", at, "right"), "no room for a pane of 40 × 8").toBeNull();
    expect(t.now().stage.moveSessionTo("s1", at, "right")).toBe(false);
    expect(tabs(t)).toEqual([["s1", "s2"]]);
  });

  // A plain terminal's tab moves among the panes as a session's does; it is the
  // same tab, the same key, so the same shell.
  describe("a plain terminal's tab", () => {
    /** s1 | s2 + a shell tab on the right, on show with the keys. */
    function withShell() {
      const t = twoColumns();
      t.now().stage.launch("shell", "/w/api");
      const target = t.now().stage.shell.target as { kind: "launch"; agent: "shell"; cwd: string; key: string };
      return { t, target, id: `sh:${target.key}:/w/api` };
    }
    const held = (t: T) => panes(t).map(id => paneTabs(t.now().stage.split, id, live(t)).map(x => (x.kind === "launch" ? "shell" : x.kind === "session" ? x.id : "empty")));

    it("leaves its pane's tabs for a new pane on an edge, still the one terminal, with the keys", () => {
      const { t, target, id } = withShell();
      const [, right] = panes(t);
      expect(held(t)).toEqual([["s1"], ["s2", "shell"]]);
      expect(t.now().stage.sessionMove(id, right!, "bottom")).toBe("tab");
      expect(t.now().stage.moveSessionTo(id, right!, "bottom")).toBe(true);
      expect(held(t)).toEqual([["s1"], ["s2"], ["shell"]]);
      expect(t.now().stage.split.focused, "the keys go with it").toBe(panes(t)[2]);
      expect(t.now().stage.shell.target, "the same key: no new shell").toEqual(target);
      expect(held(t).flat().filter(x => x === "shell")).toHaveLength(1);
    });

    it("joins another pane's tabs when dropped in its middle", () => {
      const { t, target, id } = withShell();
      const [left] = panes(t);
      expect(t.now().stage.sessionMove(id, left!, "here")).toBe("tab");
      expect(t.now().stage.moveSessionTo(id, left!, "here")).toBe(true);
      expect(held(t)).toEqual([["s1", "shell"], ["s2"]]);
      expect(t.now().stage.shell.target).toEqual(target);
      expect(t.now().stage.split.focused).toBe(left);
    });

    it("moves its pane when it is the pane's only tab", () => {
      const { t, target, id } = withShell();
      const [left, right] = panes(t);
      t.now().stage.closeTab(right!, { kind: "session", id: "s2" });
      expect(held(t)).toEqual([["s1"], ["shell"]]);
      expect(t.now().stage.sessionMove(id, left!, "top")).toBe("pane");
      expect(t.now().stage.moveSessionTo(id, left!, "top")).toBe(true);
      expect(panes(t), "the same pane ids").toEqual([right, left]);
      expect(t.now().stage.shell.target).toEqual(target);
    });

    it("only comes back when it cannot move: its own lone pane, eight panes", () => {
      const { t, id } = withShell();
      const [, right] = panes(t);
      t.now().stage.closeTab(right!, { kind: "session", id: "s2" });
      expect(t.now().stage.sessionMove(id, right!, "right"), "its own lone pane").toBeNull();
      expect(t.now().stage.moveSessionTo(id, right!, "right")).toBe(false);
      expect(held(t)).toEqual([["s1"], ["shell"]]);
      t.now().stage.openInPane("s2", { focusPane: true });
      toEight(t);
      const before = held(t);
      expect(t.now().stage.sessionMove(id, panes(t)[0]!, "right"), "a ninth pane").toBeNull();
      expect(t.now().stage.moveSessionTo(id, panes(t)[0]!, "right")).toBe(false);
      expect(held(t)).toEqual(before);
    });

    // A terminal's row dragged from the list lands as a session's row does:
    // the panes' drop calls the same openBeside and dropHere with its held id.
    describe("a terminal's row dragged from the list", () => {
      const LISTED = "sh:launch-listed1:/w/web";
      const tabKinds = (t: T) => held(t).flat();
      it("on a pane's edge, opens in a new pane there, with the keys, as a session's row does", () => {
        const t = twoColumns();
        t.now().stage.openBeside(LISTED, { at: panes(t)[0]!, zone: "right" });
        expect(panes(t)).toHaveLength(3);
        expect(held(t)).toEqual([["s1"], ["shell"], ["s2"]]);
        expect(t.now().stage.shell.target).toEqual({ kind: "launch", agent: "shell", cwd: "/w/web", key: "launch-listed1" });
        expect(t.now().stage.split.focused).toBe(panes(t)[1]);
      });
      it("in a pane's middle, opens as a new tab of that pane", () => {
        const t = twoColumns();
        const [left] = panes(t);
        t.now().stage.dropHere(left!, LISTED);
        expect(held(t)).toEqual([["s1", "shell"], ["s2"]]);
        expect(t.now().stage.split.focused).toBe(left);
        expect(t.now().stage.shell.target).toMatchObject({ kind: "launch", key: "launch-listed1" });
      });
      it("is never a second one when a pane holds it: its tab comes back with the keys", () => {
        const t = twoColumns();
        t.now().stage.dropHere(panes(t)[0]!, LISTED);
        t.now().stage.openInPane("s2", { focusPane: true });
        t.now().stage.openBeside(LISTED, { at: panes(t)[1]!, zone: "bottom" });
        t.now().stage.dropHere(panes(t)[1]!, LISTED);
        expect(held(t)).toEqual([["s1", "shell"], ["s2"]]);
        expect(tabKinds(t).filter(x => x === "shell")).toHaveLength(1);
        expect(t.now().stage.split.focused).toBe(panes(t)[0]);
      });
      it("with eight panes, opens as a tab of the pane asked and says why, as a session does", () => {
        const t = twoColumns();
        toEight(t);
        t.now().stage.openBeside(LISTED, { at: panes(t)[0]!, zone: "right" });
        expect(panes(t)).toHaveLength(8);
        expect(tabKinds(t).filter(x => x === "shell")).toHaveLength(1);
        expect(t.now().stage.splitNote).toBe(en["board.stage.split.full"]);
      });
      it("a malformed terminal id opens nothing", () => {
        const t = twoColumns();
        const before = held(t);
        t.now().stage.openBeside("sh:not-a-launch-key:/w", { at: panes(t)[0]!, zone: "right" });
        t.now().stage.dropHere(panes(t)[0]!, "sh:nope");
        expect(held(t)).toEqual(before);
      });
    });
  });

  it("keeps the tabs through a reload, the pane in focus on what it showed", () => {
    const first = twoColumns();
    first.now().stage.openInPane("s3", { focusPane: true });
    expect(JSON.parse(local.get(SPLIT_KEY)!).tabs).toEqual({ p0: ["s1"], [panes(first)[1]!]: ["s2", "s3"] });
    first.view.unmount();
    // The page again: the stage puts back the session it showed.
    session.set(STAGE_RESTORE_KEY, JSON.stringify({ id: "s3", at: Date.now() }));
    const t = setup({ view: "workspace", agents: six, selected: null });
    t.turnOn();
    expect(panes(t)).toHaveLength(2);
    expect(tabs(t)).toEqual([["s1"], ["s2", "s3"]]);
    expect(shows(t)).toEqual(["s1", "s3"]);
  });

  it("keeps a plain terminal's tab through a reload beside sessions, shown or not, under the same key", () => {
    const first = inWorkspace();
    first.now().stage.openInPane("s2", { focusPane: true });
    first.now().stage.launch("shell", "/w/api");
    const shell = first.now().stage.shell.target as { key: string };
    expect(JSON.parse(local.get(SPLIT_KEY)!).tabs.p0).toEqual(["s1", "s2", `sh:${shell.key}:/w/api`]);
    first.view.unmount();
    // The reload with the shell on show: the page puts it back, and the strip holds all three.
    session.set(STAGE_RESTORE_KEY, JSON.stringify({ shell: { key: shell.key, cwd: "/w/api" }, at: Date.now() }));
    const t = setup({ view: "workspace", agents: six, selected: null });
    t.turnOn();
    expect(paneTabs(t.now().stage.split, "p0", t.now().stage.shell.target)).toEqual([
      S("s1"), S("s2"), { kind: "launch", agent: "shell", cwd: "/w/api", key: shell.key },
    ]);
    expect(t.now().stage.shell.target).toEqual({ kind: "launch", agent: "shell", cwd: "/w/api", key: shell.key });
  });

  it("keeps one pane's tabs through a reload too, down to its last tab", () => {
    const first = inWorkspace();
    first.now().stage.openInPane("s2", { focusPane: true });
    expect(JSON.parse(local.get(SPLIT_KEY)!).tabs).toEqual({ p0: ["s1", "s2"] });
    first.view.unmount();
    session.set(STAGE_RESTORE_KEY, JSON.stringify({ id: "s2", at: Date.now() }));
    const t = setup({ view: "workspace", agents: six, selected: null });
    t.turnOn();
    expect(tabs(t)).toEqual([["s1", "s2"]]);
    expect(shows(t)).toEqual(["s2"]);
    t.now().stage.closeTab(panes(t)[0]!, S("s1"));
    expect(JSON.parse(local.get(SPLIT_KEY)!).tabs).toEqual({ p0: ["s2"] });
  });

  it("brings the main window's one terminal back when the app starts again, the page's own memory gone", () => {
    const first = inWorkspace();
    expect(JSON.parse(local.get(SPLIT_KEY)!).tabs).toEqual({ p0: ["s1"] });
    first.view.unmount();
    // The app quit: what the page itself kept (sessionStorage) went with it.
    session.clear();
    const t = setup({ view: "workspace", agents: six, selected: null });
    t.turnOn();
    expect(tabs(t), "not an empty pane").toEqual([["s1"]]);
    expect(shows(t)).toEqual(["s1"]);
  });

  it("brings a plain terminal alone in the main window back the same way", () => {
    const first = setup({ view: "workspace", agents: six, selected: null });
    first.turnOn();
    first.now().stage.launch("shell", "/w/api");
    const shell = first.now().stage.shell.target as { key: string };
    expect(JSON.parse(local.get(SPLIT_KEY)!).tabs).toEqual({ p0: [`sh:${shell.key}:/w/api`] });
    first.view.unmount();
    session.clear();
    const t = setup({ view: "workspace", agents: six, selected: null });
    t.turnOn();
    expect(t.now().stage.shell.target).toEqual({ kind: "launch", agent: "shell", cwd: "/w/api", key: shell.key });
  });
});

describe("subagents open their main conversation's terminal", () => {
  const family = () => [
    root("lead", { provider: "codex" }),
    root("worker", { provider: "codex", parentId: "lead", kind: "subagent" }),
    root("reviewer", { provider: "codex", parentId: "worker", kind: "subagent" }),
  ];
  it.each(["worker", "reviewer"])("opens the main terminal when %s is clicked", id => {
    const { now, turnOn } = setup({ agents: family() });
    turnOn();
    now().stage.onNodeClick(id, page.card as unknown as Element);
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "lead" });
  });
  it("reuses the parent's existing pane when a nested child is opened beside it or dropped", () => {
    const { now, turnOn } = setup({ agents: family(), view: "workspace" });
    turnOn();
    now().stage.switchTo("lead", { focusPane: false });
    now().stage.openBeside("reviewer");
    expect(paneIds(now().stage.split.root)).toHaveLength(1);
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "lead" });
    now().stage.dropHere(now().stage.split.focused, "worker");
    expect(now().stage.shell.target).toEqual({ kind: "session", id: "lead" });
  });
});

describe("a /clear in the terminal of the tab on show", () => {
  // Claude Code's /clear goes on in the same terminal as a NEW session; the
  // pane goes on with it (cleared-session.ts) while its tab keeps the id it
  // was opened on. The session on the stage is the selected one, so the
  // selection goes with the pane: once for each /clear, and never off a
  // session the reader picked since.
  const CWD = "/w/paycore";
  const S = (id: string) => ({ kind: "session" as const, id });
  /** X at work in its folder, B in another. */
  const board = () => [root("X", { cwd: CWD }), root("B", { cwd: "/w/shop" })];
  /** The board hears both ends of a /clear: `from` ends, `to` begins in the same terminal. */
  const clear = (agents: Map<string, AgentNodeData>, from: string, to: string, at: number) => {
    agents.set(from, { ...agents.get(from)!, clearedAt: at, closedAt: at });
    agents.set(to, root(to, { cwd: CWD, clearBeganAt: at + 40 }));
  };
  /** The selection as App keeps it: the one selected last is the primary. */
  function tracked(view: "board" | "workspace") {
    const t = setup({ agents: board(), view });
    t.selectAgent.mockImplementation((id: string) => { (t.deps.primarySelectedIdRef as { current: string | null }).current = id; });
    t.turnOn();
    return t;
  }

  it("moves the selection to the new session once, and on through the next /clear", () => {
    const t = tracked("workspace");
    t.now().stage.openInPane("X");
    expect(t.selectAgent.mock.calls).toEqual([["X", false, false]]);
    t.selectAgent.mockClear();
    clear(t.agents, "X", "Y", 1_000);
    t.view.rerender(t.props);
    expect(t.now().stage.shell.target, "the tab keeps the id it was opened on").toEqual(S("X"));
    expect(t.selectAgent.mock.calls).toEqual([["Y", false, false]]);
    t.view.rerender(t.props);
    t.view.rerender(t.props);
    expect(t.selectAgent.mock.calls, "once for each /clear").toHaveLength(1);
    clear(t.agents, "Y", "Z", 50_000);
    t.view.rerender(t.props);
    expect(t.selectAgent.mock.calls).toEqual([["Y", false, false], ["Z", false, false]]);
  });

  it("leaves a session the reader selected meanwhile, the pane left as it was", () => {
    const t = tracked("workspace");
    t.now().stage.openInPane("X");
    (t.deps.primarySelectedIdRef as { current: string | null }).current = "B";
    t.selectAgent.mockClear();
    clear(t.agents, "X", "Y", 1_000);
    t.view.rerender(t.props);
    expect(t.selectAgent).not.toHaveBeenCalled();
  });

  it("leaves B selected when B went on the pane and the /clear came in X's tab behind it", () => {
    const t = tracked("workspace");
    t.now().stage.openInPane("X");
    t.now().stage.openInPane("B");
    t.selectAgent.mockClear();
    clear(t.agents, "X", "Y", 1_000);
    t.view.rerender(t.props);
    expect(t.selectAgent).not.toHaveBeenCalled();
    expect(t.deps.primarySelectedIdRef.current).toBe("B");
    expect(t.now().stage.shell.target).toEqual(S("B"));
  });

  it("selects the new session, not the ended one, when the cleared tab comes back on show", () => {
    const t = tracked("workspace");
    t.now().stage.openInPane("X");
    t.now().stage.openInPane("B");
    clear(t.agents, "X", "Y", 1_000);
    t.view.rerender(t.props);
    t.selectAgent.mockClear();
    t.now().stage.closeTab(t.now().stage.split.focused, S("B"));
    expect(t.now().stage.shell.target).toEqual(S("X"));
    expect(t.selectAgent.mock.calls).toEqual([["Y", false, false]]);
  });

  it("selects the new session when the ended one is asked for again, on the Board's stage too", () => {
    const t = tracked("board");
    t.now().stage.switchTo("X", { focusPane: false });
    t.now().stage.switchTo("B", { focusPane: false });
    clear(t.agents, "X", "Y", 1_000);
    t.view.rerender(t.props);
    t.selectAgent.mockClear();
    t.now().stage.switchTo("X", { focusPane: false });
    expect(t.selectAgent.mock.calls).toEqual([["Y", false, false]]);
  });
});

// A plain terminal is a launch whose target keeps the key that reaches the
// same shell again: Start again makes a new one, and a reload comes back to it.
describe("a plain terminal on the stage", () => {
  it("opens as a launch of `shell`, with no options, under a key the deck keeps it by", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.openFromButton(null);
    now().stage.launch("shell", "/w/api");
    const target = now().stage.shell.target as { kind: string; agent: string; cwd: string; key: string };
    expect(target).toMatchObject({ kind: "launch", agent: "shell", cwd: "/w/api" });
    expect(target.key).toMatch(/^launch-[a-z0-9]+-\d+-[a-z0-9]+$/);
    expect(target).not.toHaveProperty("options");
  });

  it("starts a new shell under a NEW key for Start again, in the tab's place", () => {
    const { now, turnOn } = setup({ view: "workspace" });
    turnOn();
    now().stage.openFromButton(null);
    now().stage.launch("shell", "/w/api");
    const first = now().stage.shell.target!;
    now().stage.launch("shell", "/w/api", undefined, { replace: first });
    const second = now().stage.shell.target as { key: string; agent: string; cwd: string };
    expect(second).toMatchObject({ agent: "shell", cwd: "/w/api" });
    expect(second.key, "the old key would reach the ended shell again").not.toBe((first as { key: string }).key);
    const s = now().stage.split;
    expect(paneTabs(s, s.focused, now().stage.shell.target).filter(t => t.kind === "launch"), "the ended tab is not left behind").toHaveLength(1);
  });

  it("keeps it for a reload of the same tab, and puts it back on the stage under the same key", () => {
    const first = setup();
    first.turnOn();
    first.now().stage.openFromButton(null);
    first.now().stage.launch("shell", "/w/api");
    const target = first.now().stage.shell.target as { key: string };
    expect(JSON.parse(session.get(STAGE_RESTORE_KEY)!)).toMatchObject({ shell: { key: target.key, cwd: "/w/api" } });
    // The same tab, after the reload: nothing opens until the flag is on, then the shell is there again.
    const reloaded = setup();
    reloaded.turnOn();
    expect(reloaded.now().stage.shell.target).toEqual({ kind: "launch", agent: "shell", cwd: "/w/api", key: target.key });
    expect(reloaded.now().stage.shell.focusRequest, "a reload never types for anyone").toBeNull();
  });

  it("does not put back a stale one, or a key the deck would not keep", () => {
    session.set(STAGE_RESTORE_KEY, JSON.stringify({ shell: { key: "launch-k1", cwd: "/w/api" }, at: Date.now() - RESTORE_FRESH_MS }));
    const stale = setup();
    stale.turnOn();
    expect(stale.now().stage.shell.phase).toBe("closed");
    session.set(STAGE_RESTORE_KEY, JSON.stringify({ shell: { key: "../../etc", cwd: "/w/api" }, at: Date.now() }));
    const odd = setup();
    odd.turnOn();
    expect(odd.now().stage.shell.phase).toBe("closed");
  });
});

describe("Workspace: windows", () => {
  const six = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9", "s10"].map(id => root(id));
  type T = ReturnType<typeof setup>;
  function inWorkspace(): T {
    const t = setup({ view: "workspace", agents: six, selected: "s1" });
    t.turnOn();
    t.now().stage.switchTo("s1", { focusPane: true });
    return t;
  }
  const S = (id: string) => ({ kind: "session" as const, id });
  const tabIds = (t: T) => paneIds(t.now().stage.split.root).map(id => paneTabs(t.now().stage.split, id, t.now().stage.shell.target).map(x => (x.kind === "session" ? x.id : x.kind)));

  it("lets go of the tabs another window claims, and the pane on show moves on to its neighbour", () => {
    const t = inWorkspace();
    t.now().stage.openInPane("s2", { focusPane: true });
    t.now().stage.openBeside("s3");
    expect(tabIds(t)).toEqual([["s1", "s2"], ["s3"]]);
    expect(t.now().stage.releaseSessions(["s3"])).toEqual(["s3"]);
    expect(tabIds(t)).toEqual([["s1", "s2"]]);
    expect(t.now().stage.shell.target, "the keys went to the pane beside it").toEqual(S("s2"));
    expect(t.now().stage.releaseSessions(["s2"])).toEqual(["s2"]);
    expect(t.now().stage.shell.target).toEqual(S("s1"));
    expect(t.now().stage.releaseSessions(["nobody"])).toEqual([]);
  });

  it("empties the last pane, and the stage with it", () => {
    const t = inWorkspace();
    expect(t.now().stage.releaseSessions(["s1"])).toEqual(["s1"]);
    expect(t.now().stage.shell.target).toEqual({ kind: "empty" });
    expect(tabIds(t)).toEqual([[]]);
  });

  it("takes sessions as tabs of the pane in focus, and keeps past 8 only in the list", () => {
    const t = inWorkspace();
    const out = t.now().stage.adoptSessions(["s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9", "s10"]);
    expect(out.added).toEqual(["s2", "s3", "s4", "s5", "s6", "s7", "s8"]);
    expect(out.overflow).toEqual(["s9", "s10"]);
    expect(tabIds(t)[0]).toHaveLength(8);
    expect(t.now().stage.shell.target, "what was on show stays on show").toEqual(S("s1"));
  });

  it("shows the first session it takes in a pane that showed nothing", () => {
    const t = setup({ view: "workspace", agents: six, selected: null });
    t.turnOn();
    expect(t.now().stage.shell.target).toEqual({ kind: "empty" });
    t.now().stage.adoptSessions(["s4", "s5"]);
    expect(t.now().stage.shell.target).toEqual(S("s4"));
    expect(tabIds(t)).toEqual([["s4", "s5"]]);
  });

  it("opens nothing in this window for a session a detached window holds: that window comes forward", async () => {
    const holds = await import("../window-holds");
    const focused: string[] = [];
    (globalThis.window as unknown as { ccdeckWindows: unknown }).ccdeckWindows = {
      open: async () => true, list: async () => [], close: async () => {}, onClosed: () => () => {},
      focus: async (id: string) => { focused.push(id); return true; },
    };
    try {
      const t = inWorkspace();
      holds.setHolds(new Map([["s2", "w-abc123"]]));
      t.now().stage.openInPane("s2", { focusPane: true });
      t.now().stage.openBeside("s2");
      t.now().stage.dropHere(t.now().stage.split.focused, "s2");
      expect(focused).toEqual(["w-abc123", "w-abc123", "w-abc123"]);
      expect(tabIds(t)).toEqual([["s1"]]);
      holds.setHolds(new Map());
      t.now().stage.openInPane("s2", { focusPane: true });
      expect(tabIds(t)).toEqual([["s1", "s2"]]);
    } finally {
      holds.resetHoldsForTests();
      delete (globalThis.window as unknown as { ccdeckWindows?: unknown }).ccdeckWindows;
    }
  });
});

// OPENING AN ENDED SESSION REOPENS IT (reopen-intent.ts): every way the reader
// opens a session on purpose asks for it, and the pane that shows it reopens
// it if it finds it ended. A way that only shows one — j and k, the keyboard
// on a tile, a tab of a pane, a reload's restore — asks for nothing.
describe("the ways in that ask for a session", () => {
  const four = ["s1", "s2", "s3", "s4"].map(id => root(id));
  let heard: string[];
  let stopHearing: () => void;
  beforeEach(async () => {
    const intent = await import("../reopen-intent");
    intent.forgetReopenAsks();
    heard = [];
    stopHearing = intent.onReopenAsk(id => heard.push(id));
  });
  afterEach(async () => {
    stopHearing();
    (await import("../reopen-intent")).forgetReopenAsks();
  });
  function inWorkspace() {
    const t = setup({ view: "workspace", agents: four, selected: "s1" });
    t.turnOn();
    t.now().stage.switchTo("s1", { focusPane: true });
    return t;
  }

  it("asks for a card's click, by the session's root", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.onNodeClick("s1::a", page.card as unknown as Element);
    expect(heard).toEqual(["s1"]);
  });

  it("asks for a row, Quick open, an alert's Open and a pointer on a tile, but not for the keys walking", () => {
    const t = inWorkspace();
    expect(heard, "the first pane, put on by the switch").toEqual([]);
    t.now().stage.openInPane("s2");
    t.now().stage.openInPane("s3", { focusPane: true });
    t.now().stage.openTile("s4");
    expect(heard).toEqual(["s2", "s3", "s4"]);
    heard.length = 0;
    t.now().stage.switchTo("s2", { focusPane: false });
    t.now().stage.openTile("s3", { keyboard: true });
    expect(heard, "j and k, Enter on a tile: shown, not asked").toEqual([]);
  });

  it("asks for a session put beside a pane or dropped on one, never for a tab brought back", () => {
    const t = inWorkspace();
    t.now().stage.openBeside("s2");
    t.now().stage.dropHere(t.now().stage.split.focused, "s3");
    expect(heard).toEqual(["s2", "s3"]);
    heard.length = 0;
    const pane = t.now().stage.split.focused;
    t.now().stage.activateTab(pane, { kind: "session", id: "s3" });
    expect(heard, "a tab of the pane is shown, not asked").toEqual([]);
  });

  it("asks for a session list row while the Board's stage is up", () => {
    const { now, turnOn } = setup();
    turnOn();
    now().stage.switchTo("s1", { focusPane: false });
    now().stage.reveal();
    now().stage.revealed();
    heard.length = 0;
    expect(now().stage.followSession("s2")).toBe(true);
    expect(heard).toEqual(["s2"]);
  });
});
