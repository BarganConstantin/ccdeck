// New session opens on what the last start chose: the agent, the folder and
// Claude's model, mode and worktree; written only when a start goes through;
// Skip permission checks never; a value the form no longer offers is Default.
// The Devices dialog's form does the same per device.
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("react", async () => (await import("./fake-react")).react);

import { all, flush, mount, one, textOf, type Drawn } from "./fake-react";
import { NewSessionForm, type NewSessionDeps, type NewSessionFormProps } from "../components/terminal/NewSessionPopover";
import {
  DEVICE_MEMORY_KEY, NEW_SESSION_MEMORY_KEY, readDeviceMemory, readNewSessionMemory, saveDeviceMemory, saveNewSessionMemory,
} from "../new-session-memory";
import type { FolderAnswer } from "../terminal-api";

beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 0)); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const PAY = "/home/u/code/paycore", CC = "/home/u/personal/ccdeck";
const memStore = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m }; };
type Store = ReturnType<typeof memStore>;
const folderOk = async (cwd: string): Promise<FolderAnswer> => ({ ok: true, cwd });
const props = (store: Store, over: Partial<NewSessionFormProps> = {}, deps: Partial<NewSessionDeps> = {}): NewSessionFormProps => ({
  projects: [{ cwd: PAY, name: "paycore", hue: 270 }, { cwd: CC, name: "ccdeck", hue: 20 }],
  shell: true, onStart: vi.fn(), onCancel: vi.fn(), ...over,
  deps: { checkFolder: folderOk, loadProjects: undefined, store, now: () => 1_000, apple: false, ...deps },
});
const startButton = (tree: unknown) => one(tree, el => el.type === "button" && /^(Start|Open) /.test(textOf(el)))!;
const agents = (tree: unknown) => one(tree, el => el.props.className === "uh-range ns-agents")!.props.children as Drawn[];
const click = (el: Drawn) => (el.props.onClick as (e?: unknown) => void)({ stopPropagation: vi.fn() });
const strip = (tree: unknown, label: string) => one(tree, el => el.type === "select" && el.props["aria-labelledby"] === label)!;
const selectSetting = (tree: unknown, label: string, value: string) => (strip(tree, label).props.onChange as (e: unknown) => void)({ currentTarget: { value } });
const toggle = (tree: unknown, label: string) => one(tree, el => el.props.role === "switch" && el.props["aria-labelledby"] === label)!;
const pressed = (tree: unknown) => agents(tree).filter(b => b.props["aria-pressed"]).map(b => textOf(b).trim());
const chosenNames = (tree: unknown) => all(tree, el => el.props["data-chosen"]).map(o => textOf(one(o, el => el.props.className === "ns-name")));
const startWith = async (store: Store, over: Partial<NewSessionFormProps> = {}, act: (tree: unknown) => void = () => {}) => {
  const p = props(store, over);
  const m = mount(NewSessionForm, p);
  act(m.tree);
  click(startButton(m.tree));
  await flush();
  m.unmount();
  return p;
};

describe("New session opens on the last start", () => {
  it("has the agent, the folder and Claude's choices chosen again", async () => {
    const store = memStore();
    await startWith(store, {}, tree => {
      click(one(tree, el => el.props.role === "option" && /ccdeck/.test(textOf(el)))!);
      selectSetting(tree, "ns-model-label", "opus");
      selectSetting(tree, "ns-mode-label", "plan");
      click(toggle(tree, "ns-worktree-label"));
    });
    const p = props(store);
    const m = mount(NewSessionForm, p);
    expect(pressed(m.tree)).toEqual(["Claude"]);
    expect(chosenNames(m.tree)).toEqual(["ccdeck"]);
    expect(strip(m.tree, "ns-model-label").props.value).toBe("opus");
    expect(strip(m.tree, "ns-mode-label").props.value).toBe("plan");
    expect(toggle(m.tree, "ns-worktree-label").props["aria-checked"]).toBe(true);
    click(startButton(m.tree));
    await flush();
    expect(p.onStart).toHaveBeenCalledWith("claude", CC, { model: "opus", permissionMode: "plan", worktree: true });
    m.unmount();
  });

  it("remembers Codex and a terminal, and keeps Claude's choices for the next Claude", async () => {
    const store = memStore();
    await startWith(store, {}, tree => { selectSetting(tree, "ns-model-label", "haiku"); });
    await startWith(store, {}, tree => click(agents(tree)[1]));
    let m = mount(NewSessionForm, props(store));
    expect(pressed(m.tree)).toEqual(["Codex"]);
    click(agents(m.tree)[0]);
    expect(strip(m.tree, "ns-model-label").props.value).toBe("haiku");
    m.unmount();
    await startWith(store, {}, tree => click(agents(tree)[2]));
    m = mount(NewSessionForm, props(store));
    expect(pressed(m.tree)).toEqual(["Terminal"]);
    m.unmount();
  });

  it("writes only when a start goes through, never for an abandoned form", async () => {
    const store = memStore();
    const p = props(store);
    const m = mount(NewSessionForm, p);
    selectSetting(m.tree, "ns-model-label", "opus");
    click(agents(m.tree)[1]);
    click(one(m.tree, el => el.props.role === "option" && /ccdeck/.test(textOf(el)))!);
    expect(store.m.has(NEW_SESSION_MEMORY_KEY)).toBe(false);
    (p.onCancel as () => void)();
    m.unmount();
    expect(store.m.has(NEW_SESSION_MEMORY_KEY)).toBe(false);
    // A start the deck refuses is not a start either.
    const refused = props(store, {}, { checkFolder: async () => ({ ok: false, code: "missing" }) });
    const r = mount(NewSessionForm, refused);
    click(startButton(r.tree));
    await flush();
    expect(refused.onStart).not.toHaveBeenCalled();
    expect(store.m.has(NEW_SESSION_MEMORY_KEY)).toBe(false);
    r.unmount();
  });

  it("never remembers Skip permission checks: it is not stored and the form opens with it off", async () => {
    const store = memStore();
    const first = await startWith(store, {}, tree => { click(toggle(tree, "ns-skip-label")); });
    expect(first.onStart).toHaveBeenCalledWith("claude", PAY, { skipPermissions: true });
    expect(store.m.get(NEW_SESSION_MEMORY_KEY)).not.toMatch(/skip/i);
    const m = mount(NewSessionForm, props(store));
    expect(toggle(m.tree, "ns-skip-label").props["aria-checked"]).toBe(false);
    expect(strip(m.tree, "ns-mode-label").props.value).toBe("");
    m.unmount();
    // Not even if a store was written by hand with it.
    store.m.set(NEW_SESSION_MEMORY_KEY, JSON.stringify({ agent: "claude", claude: { skipPermissions: true, mode: "skip", model: "opus" } }));
    const h = mount(NewSessionForm, props(store));
    expect(toggle(h.tree, "ns-skip-label").props["aria-checked"]).toBe(false);
    expect(strip(h.tree, "ns-mode-label").props.value).toBe("");
    h.unmount();
  });

  it("falls back to today's defaults for what is stale or unreadable", () => {
    const store = memStore();
    store.m.set(NEW_SESSION_MEMORY_KEY, JSON.stringify({ agent: "claude", cwd: "/gone/elsewhere", claude: { model: "gpt-9", mode: "yolo" } }));
    const m = mount(NewSessionForm, props(store));
    expect(strip(m.tree, "ns-model-label").props.value).toBe("");
    expect(strip(m.tree, "ns-mode-label").props.value).toBe("");
    expect(chosenNames(m.tree)).toEqual(["paycore"]);
    m.unmount();
    store.m.set(NEW_SESSION_MEMORY_KEY, "{not json");
    const b = mount(NewSessionForm, props(store));
    expect(pressed(b.tree)).toEqual(["Claude"]);
    b.unmount();
    expect(readNewSessionMemory({ getItem: () => { throw new Error("refused"); }, setItem: () => {} })).toEqual({});
    expect(() => saveNewSessionMemory({ getItem: () => null, setItem: () => { throw new Error("full"); } }, { agent: "codex", cwd: PAY })).not.toThrow();
  });

  it("does not open on a terminal where none can be opened, or for a task", () => {
    const store = memStore();
    saveNewSessionMemory(store, { agent: "shell", cwd: PAY });
    const noShell = mount(NewSessionForm, props(store, { shell: false }));
    expect(pressed(noShell.tree)).toEqual(["Claude"]);
    noShell.unmount();
    const task = mount(NewSessionForm, props(store, { initialTask: { connectionId: "c", key: "A-1", summary: "s", url: "u", type: "Bug", status: "To Do" } }));
    expect(pressed(task.tree)).toEqual(["Claude"]);
    task.unmount();
  });

  it("opens on a remembered terminal once the deck says one can open, unless an agent was pressed first", () => {
    const store = memStore();
    saveNewSessionMemory(store, { agent: "shell", cwd: PAY });
    // The deck's answer arrives after the form mounts.
    const late = mount(NewSessionForm, props(store, { shell: false }));
    expect(pressed(late.tree)).toEqual(["Claude"]);
    late.rerender(props(store, { shell: true }));
    expect(pressed(late.tree)).toEqual(["Terminal"]);
    late.unmount();
    // A press before the answer is kept.
    const pressedFirst = mount(NewSessionForm, props(store, { shell: false }));
    click(agents(pressedFirst.tree).find(b => textOf(b).trim() === "Codex")!);
    pressedFirst.rerender(props(store, { shell: true }));
    expect(pressed(pressedFirst.tree)).toEqual(["Codex"]);
    pressedFirst.unmount();
  });

  it("lets what the opener asks for win: an agent, and a folder that is gone", async () => {
    const store = memStore();
    await startWith(store, {}, tree => click(agents(tree)[2]));
    const asked = mount(NewSessionForm, props(store, { initialAgent: "codex" }));
    expect(pressed(asked.tree)).toEqual(["Codex"]);
    asked.unmount();
    const gone = mount(NewSessionForm, props(store, { gone: PAY }));
    expect(chosenNames(gone.tree)).toEqual([]);
    expect(startButton(gone.tree).props.disabled).toBe(true);
    gone.unmount();
  });

  it("does not choose a last folder that was taken off the list or is no longer offered", async () => {
    const store = memStore();
    await startWith(store, {}, tree => click(one(tree, el => el.props.role === "option" && /ccdeck/.test(textOf(el)))!));
    const dropped = mount(NewSessionForm, props(store, { projects: [{ cwd: PAY, name: "paycore", hue: 270 }] }));
    // ccdeck is still in the picker's own recents, so it is chosen ...
    expect(chosenNames(dropped.tree)).toEqual(["ccdeck"]);
    dropped.unmount();
    // ... until it is forgotten.
    store.m.set("agent-dag.newSession.forgotten", JSON.stringify([CC]));
    const forgotten = mount(NewSessionForm, props(store));
    expect(chosenNames(forgotten.tree)).toEqual(["paycore"]);
    forgotten.unmount();
  });
});

describe("the Devices dialog's form keeps the folder and the agent per device", () => {
  it("stores and reads them under the device's own key", () => {
    const store = memStore();
    saveDeviceMemory(store, "nas", { agent: "codex", cwd: "/srv/api" });
    expect(store.m.has(DEVICE_MEMORY_KEY + "nas")).toBe(true);
    expect(readDeviceMemory(store, "nas")).toEqual({ agent: "codex", cwd: "/srv/api" });
    expect(readDeviceMemory(store, "other")).toEqual({});
    store.m.set(DEVICE_MEMORY_KEY + "bad", JSON.stringify({ agent: "shell", cwd: 7 }));
    expect(readDeviceMemory(store, "bad")).toEqual({});
    expect(readDeviceMemory(null, "nas")).toEqual({});
  });

  it("is read when the form opens and written when Start is pressed, nowhere else", () => {
    const dialog = readFileSync(new URL("../components/DevicesDialog.tsx", import.meta.url), "utf8");
    expect(dialog).toMatch(/readDeviceMemory\(localStore\(\), remote\.id\)/);
    expect(dialog).toMatch(/defaultValue=\{lastStart\.cwd \?\? ""\}/);
    expect(dialog.match(/saveDeviceMemory\(/g)).toHaveLength(1);
    expect(dialog).toMatch(/if \(!cwd\) return;\n\s*saveDeviceMemory\(localStore\(\), remote\.id, \{ agent: launchAgent, cwd \}\);\n\s*onWorkspace\(/);
  });
});
