// CCD-44: "Always deliver for this session" is a toggle in the session's ⋯
// menus (the card's, the Workspace pane's, Quick open), right after Mute, so it
// can be turned on before the first held message. Local Claude sessions only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, one, all, textOf, flush, type Drawn } from "./fake-react";
vi.mock("react", async () => (await import("./fake-react")).react);
const captured = vi.hoisted(() => ({ commands: [] as Array<{ id: string; label: string; run(): void }> }));
vi.mock("../pane-commands", async importOriginal => ({
  ...await importOriginal<typeof import("../pane-commands")>(),
  registerPaneCommands: (_el: unknown, commands: Array<{ id: string; label: string; run(): void }>) => { captured.commands = [...commands]; },
}));
const { DetailActions } = await import("../components/Detail");
const { default: StageHeader } = await import("../components/terminal/StageHeader");
const held = await import("../held-deliver");
import type { AgentNodeData } from "../types";

const ON = "Always deliver for this session";
const OFF = "Stop always delivering";
const TIP = "Messages from your other sessions reach Claude here without your review, until this session ends or ccdeck restarts. Needs ccdeck open.";
const AGENT = { id: "s", sessionId: "sess-1", label: "api", kind: "root", state: "done" } as unknown as AgentNodeData;

let fetchMock: ReturnType<typeof vi.fn>;
let anchor: { focus: ReturnType<typeof vi.fn>; getClientRects: () => unknown[] };
beforeEach(() => {
  held.resetHeldDeliverForTest();
  fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, sessions: ["sess-1"] }) });
  vi.stubGlobal("fetch", fetchMock);
  anchor = { focus: vi.fn(), getClientRects: () => [{}], closest: () => ({ querySelector: () => null }) } as never;
  vi.stubGlobal("window", {
    localStorage: { getItem: () => null, setItem: () => {} },
    requestAnimationFrame: (run: () => void) => { run(); return 1; },
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
    innerWidth: 1280, innerHeight: 800,
  });
  vi.stubGlobal("document", { getElementById: () => anchor, activeElement: null, body: { nodeType: 1 } });
});
afterEach(() => vi.unstubAllGlobals());

const posted = () => fetchMock.mock.calls.filter(c => c[0] === "/api/held-deliver" && c[1]?.method === "POST").map(c => JSON.parse(c[1].body));
const press = (el: Drawn) => (el.props.onClick as () => void)();

describe("the row itself", () => {
  it("off: names the choice, carries the tooltip, and turns it on", () => {
    const row = held.deliverRow("sess-1", false);
    expect(row).toMatchObject({ label: ON, title: TIP, on: false });
    row.run();
    expect(posted()).toEqual([{ sessionId: "sess-1", on: true }]);
  });

  it("on: reads Stop always delivering and turns it off; the menu flips after the choice", async () => {
    held.deliverRow("sess-1", false).run();
    await flush();
    expect(held.heldDeliverState().sessions.has("sess-1")).toBe(true);
    const row = held.deliverRow("sess-1", held.heldDeliverState().sessions.has("sess-1"));
    expect(row).toMatchObject({ label: OFF, title: TIP, on: true });
    row.run();
    expect(posted()).toEqual([{ sessionId: "sess-1", on: true }, { sessionId: "sess-1", on: false }]);
  });

  it("a refused POST slides the label back", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ ok: false }) });
    held.deliverRow("sess-1", false).run();
    expect(held.heldDeliverState().sessions.has("sess-1")).toBe(true);
    await flush();
    expect(held.heldDeliverState().sessions.has("sess-1")).toBe(false);
    expect(held.deliverRow("sess-1", held.heldDeliverState().sessions.has("sess-1")).label).toBe(ON);
  });
});

describe("who gets the row", () => {
  it("a local Claude session does; the provider left out counts as Claude", () => {
    expect(held.deliverRowFor("sess-1", "claude", false)?.label).toBe(ON);
    expect(held.deliverRowFor("sess-1", undefined, true)?.label).toBe(OFF);
  });

  it("Codex and the other agents, a plain terminal, a remote row and an unnamed session do not", () => {
    expect(held.deliverRowFor("sess-1", "codex", false)).toBeNull();
    expect(held.deliverRowFor("sess-1", "opencode", false)).toBeNull();
    expect(held.deliverRowFor(null, "claude", false)).toBeNull();
    expect(held.deliverRowFor("", "claude", false)).toBeNull();
    expect(held.deliverRowFor("remote:imac:abc", "claude", false)).toBeNull();
  });
});

describe("the card's ⋯ menu", () => {
  const base = () => ({ agent: AGENT, onExportSession: vi.fn(), onRemove: vi.fn(), singleKeys: true });
  const more = (tree: unknown) => one(tree, e => e.type === "button" && String(e.props.className).includes("hero-more"))!;
  const items = (tree: unknown) => all(tree, e => e.props?.role === "menuitem");

  it("shows the row right after Mute, with the title, and runs it", () => {
    const toggle = vi.fn();
    const view = mount(DetailActions, { ...base(), mute: { muted: false, toggle, deliver: held.deliverRow("sess-1", false) } });
    press(more(view.tree));
    expect(items(view.tree).map(textOf)).toEqual(["Mute notifications", ON, "Export JSON", "Remove from board"]);
    expect(items(view.tree)[1].props.title).toBe(TIP);
    press(items(view.tree)[1]);
    expect(posted()).toEqual([{ sessionId: "sess-1", on: true }]);
    view.unmount();
  });

  it("reads Stop always delivering while on, and that choice posts on: false", () => {
    const view = mount(DetailActions, { ...base(), mute: { muted: false, toggle: vi.fn(), deliver: held.deliverRow("sess-1", true) } });
    press(more(view.tree));
    expect(textOf(items(view.tree)[1])).toBe(OFF);
    press(items(view.tree)[1]);
    expect(posted()).toEqual([{ sessionId: "sess-1", on: false }]);
    view.unmount();
  });

  it("has no row when the session is not eligible", () => {
    const view = mount(DetailActions, { ...base(), mute: { muted: false, toggle: vi.fn(), deliver: held.deliverRowFor("sess-1", "codex", false) } });
    press(more(view.tree));
    expect(items(view.tree).map(textOf)).toEqual(["Mute notifications", "Export JSON", "Remove from board"]);
    view.unmount();
  });
});

describe("the Workspace pane's ⋯ menu and Quick open", () => {
  const header = (deliver: ReturnType<typeof held.deliverRow> | null) => mount(StageHeader, {
    identity: "session:sess-1", name: "api", provider: "claude", workspace: "pane", split: true,
    status: { state: "idle", phrase: "idle" }, keysOwner: "board", chordLabel: "Ctrl+Shift+X",
    canType: true, canFull: true, expanded: false, takeover: false, onKeys() {}, onExpand() {}, onClose() {},
    mute: { id: "sess-1", muted: false, toggle: vi.fn(), deliver },
  } as never);
  /** This React attaches no refs: hand the header element to its ref, as the document would. */
  const attach = (tree: unknown) => {
    captured.commands = [];
    const head = one(tree, e => e.props?.className === "ts-head")!;
    (head.ref as (el: unknown) => void)({});
  };
  const paneMenu = (tree: unknown) => {
    const el = one(tree, e => Array.isArray(e.props.items))!;
    const menu = mount(el.type as (p: unknown) => unknown, { ...el.props });
    const open = one(menu.tree, e => e.type === "button" && e.props["aria-haspopup"] === "menu")!;
    press(open);
    return all(menu.tree, e => e.props?.role === "menuitem");
  };

  it("lists the row right after Mute with the title, and runs the same handler", () => {
    const view = header(held.deliverRow("sess-1", false));
    const rows = paneMenu(view.tree);
    const labels = rows.map(textOf);
    expect(labels.indexOf(ON)).toBe(labels.indexOf("Mute notifications") + 1);
    expect(rows[labels.indexOf(ON)].props.title).toBe(TIP);
    // Other rows keep the existing title rule: none for a label that shows whole.
    expect(rows[labels.indexOf("Mute notifications")].props.title).toBeUndefined();
    press(rows[labels.indexOf(ON)]);
    expect(posted()).toEqual([{ sessionId: "sess-1", on: true }]);
    view.unmount();
  });

  it("reads Stop always delivering while on", () => {
    const view = header(held.deliverRow("sess-1", true));
    const labels = paneMenu(view.tree).map(textOf);
    expect(labels).toContain(OFF);
    expect(labels).not.toContain(ON);
    view.unmount();
  });

  it("Quick open lists it right after Mute with the right label, and runs the same handler", () => {
    const view = header(held.deliverRow("sess-1", false));
    attach(view.tree);
    const ids = captured.commands.map(c => c.id);
    expect(ids.indexOf("always-deliver")).toBe(ids.indexOf("mute") + 1);
    const cmd = captured.commands[ids.indexOf("always-deliver")];
    expect(cmd.label).toBe(ON);
    cmd.run();
    expect(posted()).toEqual([{ sessionId: "sess-1", on: true }]);
    view.unmount();
    const on = header(held.deliverRow("sess-1", true));
    attach(on.tree);
    expect(captured.commands.find(c => c.id === "always-deliver")?.label).toBe(OFF);
    on.unmount();
  });

  it("draws no row, in the menu or in Quick open, without one", () => {
    const view = header(null);
    attach(view.tree);
    expect(paneMenu(view.tree).map(textOf)).not.toContain(ON);
    expect(captured.commands.map(c => c.id)).not.toContain("always-deliver");
    view.unmount();
  });
});
