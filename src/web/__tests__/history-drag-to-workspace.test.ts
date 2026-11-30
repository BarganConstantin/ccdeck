// A saved session dragged from the Session history dialog onto the Workspace:
// the drag it makes (the page's own session drag, with the row's provider,
// profile and id), the dialog stepping aside and coming back, and the sheet
// that lets the pointer through. Where a drop lands, and the tab that is
// reused, are use-stage.test.ts's "saved session" cases.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginDrag, currentDrag, endDrag, subscribeDrag, SESSION_DRAG } from "../split-drag";
import { sheetText } from "./sheet-source";
import { mount, all, one, flush, type Drawn } from "./fake-react";

vi.mock("react", async () => (await import("./fake-react")).react);
vi.mock("react-dom", async orig => ({ ...(await orig<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));
vi.mock("../components/use-modal-dismiss", async orig => ({
  ...(await orig<typeof import("../components/use-modal-dismiss")>()),
  useModalDismiss: () => ({ current: null }),
}));
const { default: SessionHistoryDialog, historyDrag } = await import("../components/SessionHistoryDialog");

const row = (over: Record<string, unknown> = {}) => ({
  id: "c1", provider: "claude", cwd: "/work/app", title: "Claude one", updatedAt: 1_700_000_000_000, unavailable: null, ...over,
});
const rows = [
  row(),
  row({ id: "x1", provider: "codex", title: "Codex one", profile: "Work" }),
  row({ id: "gone", title: "Gone", unavailable: "folder" }),
];

function transfer() {
  const data: Record<string, string> = {};
  return { data, dt: { setData: (k: string, v: string) => { data[k] = v; }, effectAllowed: "", dropEffect: "none" } };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, rows, next: null, limited: false }) })));
  vi.stubGlobal("window", Object.assign(Object.create(globalThis), { addEventListener() {}, removeEventListener() {}, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }));
  vi.stubGlobal("document", { createElement: () => ({}), body: { appendChild() {} } });
});
afterEach(() => { endDrag(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function open(props: Partial<{ draggable: boolean; onClose: () => void; onOpen: (r: unknown) => void }> = {}) {
  const onClose = props.onClose ?? vi.fn();
  const view = mount(SessionHistoryDialog as never, { onClose, onOpen: props.onOpen ?? vi.fn(), draggable: props.draggable ?? true } as never);
  await vi.advanceTimersByTimeAsync(200);
  await flush();
  return { view, onClose };
}
const items = (view: { tree: unknown }) => all(view.tree, el => el.type === "li");
const backdrop = (view: { tree: unknown }) => one(view.tree, el => (el.props.className as string | undefined)?.startsWith("modal-backdrop") === true)!;

describe("the drag a history row makes", () => {
  it("carries the row's provider, profile and session id, and the page's own session type", () => {
    const d = historyDrag(rows[1] as never);
    expect(d).toMatchObject({ kind: "session", id: "x1", name: "Codex one", history: { provider: "codex", profile: "Work", id: "x1", cwd: "/work/app" } });
    const { data, dt } = transfer();
    beginDrag({ dataTransfer: dt }, d, undefined);
    expect(data[SESSION_DRAG]).toBe("x1");
    expect(currentDrag()).toBe(d);
  });

  it("tells the panes when a drag starts and ends, so they outline at once", () => {
    const heard = vi.fn();
    const off = subscribeDrag(heard);
    beginDrag({ dataTransfer: transfer().dt }, historyDrag(rows[0] as never), undefined);
    expect(heard).toHaveBeenCalledTimes(1);
    endDrag();
    endDrag();
    expect(heard, "a second end says nothing").toHaveBeenCalledTimes(2);
    off();
  });
});

describe("the dialog while a row is carried", () => {
  it("makes available rows draggable only, and none when Workspace is not on show", async () => {
    const { view } = await open();
    expect(items(view).map(li => li.props.draggable)).toEqual([true, true, undefined]);
    view.unmount();
    const off = await open({ draggable: false });
    expect(items(off.view).every(li => li.props.draggable === undefined && li.props.onDragStart === undefined)).toBe(true);
    off.view.unmount();
  });

  it("steps aside one frame after pick-up, then returns on a cancelled drag with search, filter and rows intact", async () => {
    const { view, onClose } = await open();
    const li = items(view)[1];
    const { dt } = transfer();
    (li.props.onDragStart as (e: unknown) => void)({ dataTransfer: dt });
    expect(currentDrag()).toMatchObject({ history: { id: "x1" } });
    expect(backdrop(view).props["data-carrying"], "not inside dragstart").toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(backdrop(view).props["data-carrying"]).toBe(true);
    expect(items(view), "still mounted: the list stays").toHaveLength(3);
    dt.dropEffect = "none";
    (items(view)[1].props.onDragEnd as (e: unknown) => void)({ dataTransfer: dt });
    expect(backdrop(view).props["data-carrying"]).toBeUndefined();
    expect(currentDrag()).toBeNull();
    expect(onClose, "a cancelled drag keeps the dialog").not.toHaveBeenCalled();
    expect(items(view)).toHaveLength(3);
    view.unmount();
  });

  it("closes like a click does once a pane took the row", async () => {
    const { view, onClose } = await open();
    const { dt } = transfer();
    (items(view)[0].props.onDragStart as (e: unknown) => void)({ dataTransfer: dt });
    await vi.advanceTimersByTimeAsync(1);
    dt.dropEffect = "move";
    (items(view)[0].props.onDragEnd as (e: unknown) => void)({ dataTransfer: dt });
    expect(onClose).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("keeps the click path: an available row opens, an unavailable one does not", async () => {
    const onOpen = vi.fn();
    const { view } = await open({ onOpen });
    const buttons = all(view.tree, el => el.type === "button" && String(el.props.className).includes("session-history-row"));
    (buttons[0].props.onClick as () => void)();
    (buttons[2].props.onClick as () => void)();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0]).toMatchObject({ id: "c1" });
    expect(buttons[2].props["aria-disabled"]).toBe(true);
    view.unmount();
  });
});

describe("the sheet", () => {
  const css = sheetText();
  it("lets the pointer through the whole dialog while carrying, without unmounting it", () => {
    expect(css).toMatch(/\.modal-backdrop\[data-carrying\]\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none/);
    expect(css).toMatch(/\.modal-backdrop\[data-carrying\] \*\s*\{\s*pointer-events:\s*none/);
    expect(css).not.toMatch(/\[data-carrying\][^{]*\{[^}]*display:\s*none/);
  });
  it("outlines every pane while a session is carried", () => {
    expect(css).toMatch(/\.stage-in\[data-carrying\] \.wsp-pane::after/);
  });
});
