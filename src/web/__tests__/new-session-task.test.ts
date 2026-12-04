// New session's Task row: drawn only where Jira tasks can be read and only for
// an agent that can be told about one; a start on a task carries the first
// message and the name (session-task.ts), a plain terminal carries nothing.
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);

import { all, flush, mount, one, textOf, type Drawn } from "./fake-react";
import NewSessionTask from "../components/terminal/NewSessionTask";
import { NewSessionForm, type NewSessionDeps, type NewSessionFormProps } from "../components/terminal/NewSessionPopover";
import type { FolderAnswer } from "../terminal-api";
import type { TaskRef } from "../session-task";

beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 0)); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const PAY: TaskRef = { connectionId: "c1", key: "PAY-123", summary: "Fix the checkout total", url: "https://jira.example.test/browse/PAY-123", type: "Bug", status: "In Progress" };
const OTHER: TaskRef = { connectionId: "c1", key: "PAY-9", summary: "Refund email", url: "https://jira.example.test/browse/PAY-9", type: "Story", status: "To Do" };

const memStore = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };
const folderOk = async (cwd: string): Promise<FolderAnswer> => ({ ok: true, cwd });
const props = (over: Partial<NewSessionFormProps> = {}, deps: Partial<NewSessionDeps> = {}): NewSessionFormProps => ({
  projects: [{ cwd: "/home/u/code/paycore", name: "paycore", hue: 270 }],
  onStart: vi.fn(), onCancel: vi.fn(), ...over,
  deps: { checkFolder: folderOk, loadProjects: undefined, store: memStore(), now: () => 1_000, apple: false, ...deps },
});
const taskRow = (tree: unknown) => one(tree, el => el.type === NewSessionTask);
const startButton = (tree: unknown) => one(tree, el => el.type === "button" && /^(Start|Open) /.test(textOf(el)))!;
const agents = (tree: unknown) => one(tree, el => el.props.className === "uh-range ns-agents")!.props.children as Drawn[];
const click = (el: Drawn) => (el.props.onClick as (e?: unknown) => void)({ stopPropagation: vi.fn() });
const withTasks = { searchTasks: async () => [PAY, OTHER], readDescription: async () => "Totals drop the tax line.\nSee the cart." };

describe("the Task row in New session", () => {
  it("is not drawn without a Jira connection to read", () => {
    const m = mount(NewSessionForm, props());
    expect(taskRow(m.tree)).toBeNull();
    m.unmount();
  });

  it("is one row for Claude and for Codex, and gone for a plain terminal", () => {
    const m = mount(NewSessionForm, props({ shell: true }, withTasks));
    expect(taskRow(m.tree)!.props.task).toBeNull();
    click(agents(m.tree)[1]);
    expect(taskRow(m.tree)).not.toBeNull();
    click(agents(m.tree)[2]);
    expect(taskRow(m.tree)).toBeNull();
    m.unmount();
  });

  it("shows a task it was opened on, with its key and title", () => {
    const m = mount(NewSessionForm, props({ initialTask: PAY }, withTasks));
    expect(taskRow(m.tree)!.props.task).toEqual(PAY);
    m.unmount();
  });

  it("takes the task the row picks, and lets it go again", () => {
    const m = mount(NewSessionForm, props({}, withTasks));
    (taskRow(m.tree)!.props.onTask as (t: TaskRef | null) => void)(OTHER);
    expect(taskRow(m.tree)!.props.task).toEqual(OTHER);
    (taskRow(m.tree)!.props.onTask as (t: TaskRef | null) => void)(null);
    expect(taskRow(m.tree)!.props.task).toBeNull();
    m.unmount();
  });

  it("starts the agent on the task: first message with the key, title, link and description, and the task's name", async () => {
    const p = props({ initialTask: PAY }, withTasks);
    const m = mount(NewSessionForm, p);
    click(startButton(m.tree));
    await flush();
    expect(p.onStart).toHaveBeenCalledTimes(1);
    const [agent, cwd, options, task] = (p.onStart as ReturnType<typeof vi.fn>).mock.calls[0];
    expect([agent, cwd, options]).toEqual(["claude", "/home/u/code/paycore", undefined]);
    expect(task.name).toBe("PAY-123 Fix the checkout total");
    expect(task.prompt).toBe([
      "Work on Jira task PAY-123: Fix the checkout total", "", "Type: Bug · Status: In Progress",
      "https://jira.example.test/browse/PAY-123", "", "Description:", "Totals drop the tax line.\nSee the cart.",
    ].join("\n"));
    m.unmount();
  });

  it("starts Codex on the task too, and keeps Claude's options with Claude", async () => {
    const p = props({ initialTask: PAY, initialAgent: "codex" }, withTasks);
    const m = mount(NewSessionForm, p);
    click(startButton(m.tree));
    await flush();
    const call = (p.onStart as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[0]).toBe("codex");
    expect(call[2]).toBeUndefined();
    expect(call[3].prompt).toMatch(/^Work on Jira task PAY-123: /);
    m.unmount();
  });

  it("still starts on the task when its description cannot be read", async () => {
    const p = props({ initialTask: PAY }, { ...withTasks, readDescription: async () => { throw new Error("offline"); } });
    const m = mount(NewSessionForm, p);
    click(startButton(m.tree));
    await flush();
    const task = (p.onStart as ReturnType<typeof vi.fn>).mock.calls[0][3];
    expect(task.prompt).toBe(["Work on Jira task PAY-123: Fix the checkout total", "", "Type: Bug · Status: In Progress", "https://jira.example.test/browse/PAY-123"].join("\n"));
    m.unmount();
  });

  it("starts a plain terminal with no task, and an agent with none picked as before", async () => {
    const a = props({ initialTask: PAY, shell: true }, withTasks);
    const m = mount(NewSessionForm, a);
    click(agents(m.tree)[2]);
    click(startButton(m.tree));
    await flush();
    expect(a.onStart).toHaveBeenCalledWith("shell", "/home/u/code/paycore");
    m.unmount();
    const b = props({}, withTasks);
    const n = mount(NewSessionForm, b);
    click(startButton(n.tree));
    await flush();
    expect(b.onStart).toHaveBeenCalledWith("claude", "/home/u/code/paycore");
    n.unmount();
  });
});

describe("the Task row itself", () => {
  const rowOf = (over: { task?: TaskRef | null; onTask?: (t: TaskRef | null) => void; search?: (w: string, s: AbortSignal) => Promise<TaskRef[]> } = {}) =>
    ({ task: null, onTask: vi.fn(), search: vi.fn(async () => [PAY, OTHER]), ...over });
  const summary = (tree: unknown) => textOf(one(tree, el => el.type === "summary")!);
  const openIt = (m: { tree: unknown }) => (one(m.tree, el => el.type === "details")!.props.onToggle as (e: unknown) => void)({ currentTarget: { open: true } });
  const options = (tree: unknown) => all(tree, el => el.props.role === "option");
  const field = (tree: unknown) => one(tree, el => el.type === "input")!;

  it("reads as one closed line: its name and what it holds", () => {
    expect(summary(mount(NewSessionTask, rowOf()).tree)).toBe("TaskLink a Jira task");
    expect(summary(mount(NewSessionTask, rowOf({ task: PAY })).tree)).toBe("TaskPAY-123 Fix the checkout total");
  });

  it("lists the reader's tasks when opened, and picking one chooses it and closes the row", async () => {
    const p = rowOf();
    const m = mount(NewSessionTask, p);
    openIt(m);
    await vi.advanceTimersByTimeAsync(10);
    await flush();
    expect(p.search).toHaveBeenCalledWith("", expect.anything());
    expect(options(m.tree).map(o => textOf(o))).toEqual(["Fix the checkout totalPAY-123 · Bug · In Progress", "Refund emailPAY-9 · Story · To Do"]);
    click(options(m.tree)[1]);
    expect(p.onTask).toHaveBeenCalledWith(OTHER);
    expect(one(m.tree, el => el.type === "details")!.props.open).toBe(false);
  });

  it("searches the typed words once typing rests, and Enter takes the highlighted task", async () => {
    const p = rowOf();
    const m = mount(NewSessionTask, p);
    openIt(m);
    await vi.advanceTimersByTimeAsync(10);
    (field(m.tree).props.onChange as (e: unknown) => void)({ target: { value: "refund" } });
    await vi.advanceTimersByTimeAsync(100);
    expect(p.search).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300);
    await flush();
    expect(p.search).toHaveBeenLastCalledWith("refund", expect.anything());
    const down = { key: "ArrowDown", preventDefault: vi.fn(), stopPropagation: vi.fn() };
    (field(m.tree).props.onKeyDown as (e: unknown) => void)(down);
    (field(m.tree).props.onKeyDown as (e: unknown) => void)({ key: "Enter", preventDefault: vi.fn(), stopPropagation: vi.fn() });
    expect(p.onTask).toHaveBeenCalledWith(OTHER);
  });

  it("says when nothing matched or Jira did not answer, and offers Remove task once one is chosen", async () => {
    const none = mount(NewSessionTask, rowOf({ search: async () => [] }));
    openIt(none);
    await vi.advanceTimersByTimeAsync(10);
    await flush();
    expect(textOf(one(none.tree, el => el.props.role === "status")!)).toBe("No tasks found");
    const bad = mount(NewSessionTask, rowOf({ search: async () => { throw new Error("down"); } }));
    openIt(bad);
    await vi.advanceTimersByTimeAsync(10);
    await flush();
    expect(textOf(one(bad.tree, el => el.props.role === "status")!)).toBe("Could not read Jira");
    const onTask = vi.fn();
    const chosen = mount(NewSessionTask, rowOf({ task: PAY, onTask }));
    click(one(chosen.tree, el => el.type === "button" && textOf(el) === "Remove task")!);
    expect(onTask).toHaveBeenCalledWith(null);
  });
});
