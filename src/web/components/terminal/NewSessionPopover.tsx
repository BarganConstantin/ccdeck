// "New session": start Claude or Codex in a project, in the deck's own tmux —
// on Windows, in the session host — and put it on the stage (v3, the Claude
// app's "New chat" place).
//
// FIRST THE FOLDER, THEN THE AGENT, THEN A BUTTON THAT SAYS WHAT IT WILL DO
// (internal #106). One field, "Search projects or enter a path", holds the
// keyboard: empty, the list under it is the reader's recent projects — the
// folders sessions on the board ran in, the stage's own first, the ones
// chosen here before, and bounded local Git discovery (project-picker.ts); typed into,
// the list keeps the projects whose name or path holds every word, and a full
// path is offered as itself ("Use /srv/api"). ↑ and ↓ walk the list, Enter
// CHOOSES — it never starts an agent — and Shift+Delete takes a project off
// the list without touching its folder. "Choose another folder…" opens the
// desktop app's own folder dialog; in a browser, which cannot hand over a
// path on the deck's machine, it asks for the folder's full path in the field.
// Then the agent, Claude's own choices, and "Start Claude in paycore" — or
// Ctrl+Enter from the field.
//
// IT OPENS ON WHAT WAS CHOSEN LAST (new-session-memory.ts). When a start goes
// through, the agent, the folder and Claude's model, permission mode and
// worktree are kept; the next opening has them chosen, so the button already
// says what it will do and one press repeats it, while the search still holds
// the keyboard for anything else. A folder that is no longer offered, or was
// taken off the list, is not chosen, and a model or mode this form no longer
// has is Default. What the opener asks for outright — an agent (a Jira row's
// Start session, the empty stage), a folder that is gone — wins over memory.
// Never remembered: Skip permission checks, below.
//
// THE FOLDER IS ASKED ABOUT BEFORE THE START. The deck says whether an agent
// can start there (terminal-api.ts checkFolder): a folder that went away, one
// this account may not open, a file, or a deck that cannot be reached is said
// here, with the folder still chosen and Start there to press again — never
// as a stage that failed after the picker closed, and never by starting
// somewhere else. Once Start has gone through, the form takes no second press:
// one press, one agent.
//
// Shared Button/Input controls adapt shadcn/ui to the deck's theme tokens.
// The agent is the
// usage modal's range strip (.uh-range, a pair of pressed buttons), the
// projects are quick open's rows (.qo-row's height, radius and --selected
// fill, drawn as .ns-option: Settings' station list they once borrowed went
// with its styles), and the search is the shared text field, as a combobox:
// it holds focus and names the highlighted option through
// aria-activedescendant.
//
// A POPOVER, NOT A DIALOG. It hangs off the control that opened it — "+ New
// session" at the top of the navigator, or the empty stage's own button — and
// is AnchoredPopover's: portalled, placed against the window, Escape and the
// outside press close it and focus goes back to the anchor (Escape in a
// search clears the search first). It opens opaque from the first frame (a
// scale from 0.97, no fade), because a translucent form over a running
// terminal is two things read at once.
//
// CLAUDE'S OWN CHOICES, for a new Claude only: the model, how it asks for
// permission, and whether it works in a new git worktree — the choices the
// Claude app's new chat offers, as Claude Code's own flags. Each starts at
// "Default", which passes nothing and leaves the reader's settings in charge;
// no permission mode on the list stops it asking.
//
// SKIP PERMISSION CHECKS is the one that does, and so it is a switch of its
// own, never a mode on that list: off every time the form opens (it is not
// among what is remembered) and whenever
// the agent leaves Claude, said beside the switch in one plain sentence, and
// named in the collapsed summary while it is on. On, it stands in for the
// permission mode — the select is held at it, and the mode chosen before
// comes back when it is turned off — and the launch carries
// `skipPermissions: true` and no mode (terminal-api.ts LaunchOptions). It
// applies to the session this Start launches and to nothing after it.
// Codex is started as it is.
//
// A TASK, when a Jira connection can be read: one optional row under the
// agent (NewSessionTask.tsx). A Claude or a Codex started on a task is told
// about it as its first message (session-task.ts) and named for it; a plain
// terminal takes no task, and without a connection the row is not drawn.
//
// The form is its own component with no portal, so the suite can render it
// whole and press its controls without a DOM; what it asks of the world
// (the deck, the dialog, the storage, the clock) comes in through `deps`.
import { useEffect, useRef, useState, type KeyboardEvent, type MutableRefObject } from "react";
import AnchoredPopover from "../AnchoredPopover";
import { checkFolder, discoverProjectFolders, listShells, type DiscoveredProject, type FolderAnswer, type FolderProblem, type LaunchAgent, type LaunchOptions, type StartedShell } from "../../terminal-api";
import { useShellAvailable } from "../../use-shell-available";
import { sessionHue } from "../../session-hue";
import { canChooseFolder, chooseFolder } from "../../desktop-folder";
import { isApplePlatform, platformName } from "../../platform";
import { elidePath, folderName, type ProjectChoice } from "./stage-model";
import {
  browserStore, groupProjects, looksRelative, matchProjects, pickerProjects, projectIdentity, projectKey, projectPaths, readKept, saveKept, typedFolder,
  withRecent, withoutRecent, type KeptProjects, type ProjectStore,
} from "./project-picker";
import { readNewSessionMemory, saveNewSessionMemory } from "../../new-session-memory";
import { ProviderGlyph, ShellGlyph } from "./stage-icons";
import SelectShell from "../SelectShell";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { KitIcon } from "../kit-icons";
import NewSessionTask from "./NewSessionTask";
import { taskOf, taskStart, htmlToText, type TaskRef, type TaskStart } from "../../session-task";
import { askedTask, clearAskedTask } from "../../terminal-task";
import { connectionApi, connectionsOf, kindOpenable, useIntegrations } from "../../integrations/client";
import { readIssue, searchIssues } from "../../jira-api";
import type { IntegrationConnection } from "../../integrations/types";
import { t as tNow, useT } from "../../i18n";

export const NEW_SESSION_POPOVER_ID = "ns-pop";
const TITLE_ID = "ns-title";
const FIELD_ID = "ns-search";
const LIST_ID = "ns-projects";
const RUNNING_ID = "ns-running-label";
const KEYS_ID = "ns-keys";
const WORKTREE_ID = "ns-worktree-label";
const SKIP_ID = "ns-skip-label";
const SKIP_HINT_ID = "ns-skip-hint";
const START_WHY_ID = "ns-start-why";
/** The permission select's value while Skip permission checks holds it: not
 *  a mode, and never sent as one. */
const SKIP_VALUE = "skip";
const optionId = (i: number) => `ns-opt-${i}`;
const DISCOVERY_MSG = {
  loading: "board.newSession.discovery.loading",
  partial: "board.newSession.discovery.partial",
  unavailable: "board.newSession.discovery.unavailable",
};

/** The one sentence under the choices: where the session runs, and that
 *  closing the panel never stops it. */
export const NEW_SESSION_NOTE_MSG = "board.newSession.note";
/** The same on Windows, which has no tmux: the panel's sessions run in its session host. */
export const NEW_SESSION_NOTE_WINDOWS_MSG = "board.newSession.noteWindows";

/** What the form asks of the world. The product passes nothing. */
export interface NewSessionDeps {
  /** Whether an agent can start in this folder (the deck's answer). */
  checkFolder(cwd: string): Promise<FolderAnswer>;
  loadProjects?(signal: AbortSignal): Promise<{ projects: DiscoveredProject[]; truncated?: boolean }>;
  /** The desktop app's folder dialog: a path, null when closed without one,
   *  undefined when it could not be asked. Left out where there is none. */
  chooseFolder?: () => Promise<string | null | undefined>;
  store: ProjectStore | null;
  /** The tasks matching `words`, through the Jira connection. */
  searchTasks?(words: string, signal: AbortSignal): Promise<TaskRef[]>;
  /** A task's description as plain text; "" when it cannot be read. */
  readDescription?(task: TaskRef): Promise<string>;
  now(): number;
  /** ⌘ rather than Ctrl in what the keys hint says. */
  apple: boolean;
}

function productDeps(): NewSessionDeps {
  return {
    checkFolder: cwd => checkFolder(cwd),
    loadProjects: async signal => {
      const answer = await discoverProjectFolders({ signal });
      if (!answer.ok) throw new Error("Project discovery unavailable");
      return answer;
    },
    ...(canChooseFolder() ? { chooseFolder } : {}),
    store: browserStore(),
    now: () => Date.now(),
    apple: isApplePlatform(platformName()),
  };
}

export interface NewSessionFormProps {
  /** The board's folders, the stage's own first (stage-board.ts boardProjects). */
  projects: ProjectChoice[];
  initialAgent?: LaunchAgent;
  /** A folder that is not there any more (a pane's folder-gone Choose
   *  folder…): left out of the rows, and no folder chosen to begin with, so
   *  the reader picks another one rather than Start in the one that is gone. */
  gone?: string;
  /** The deck's sessions run in the Windows session host, not tmux. */
  windows?: boolean;
  /** The Jira connection tasks are read through. Left out, no Task row. */
  taskConnection?: IntegrationConnection | null;
  /** A task the form opens on (a Jira row's Start session). */
  initialTask?: TaskRef | null;
  /** The engine can open a plain terminal here (the status says so): the
   *  agent choice then has Terminal as its third. Left out, the choice is
   *  Claude and Codex. */
  shell?: boolean;
  /** Plain terminals still running whose tab was closed, newest first: shown
   *  while Terminal is chosen, a press reopens one (onReopen). */
  running?: readonly StartedShell[];
  onReopen?(shell: StartedShell): void;
  onStart(agent: LaunchAgent, cwd: string, options?: LaunchOptions, task?: TaskStart): void;
  onCancel(): void;
  deps?: Partial<NewSessionDeps>;
  searchRef?: MutableRefObject<HTMLInputElement | null>;
}

/** `label` is a catalog key where the choice is a word (Default), the model's own name otherwise. */
export const MODEL_CHOICES: Array<{ value: LaunchOptions["model"] | null; label: string; named?: true }> = [
  { value: null, label: "board.newSession.default" },
  { value: "opus", label: "Opus", named: true },
  { value: "sonnet", label: "Sonnet", named: true },
  { value: "haiku", label: "Haiku", named: true },
];

/** `label` and `title` are catalog keys. */
export const MODE_CHOICES: Array<{ value: LaunchOptions["permissionMode"] | null; label: string; title: string }> = [
  { value: null, label: "board.newSession.default", title: "board.newSession.modeDefaultTip" },
  { value: "auto", label: "board.newSession.modeAuto", title: "board.newSession.modeAutoTip" },
  { value: "acceptEdits", label: "board.newSession.modeEdits", title: "board.newSession.modeEditsTip" },
  { value: "plan", label: "board.newSession.modePlan", title: "board.newSession.modePlanTip" },
];

/** Skip permission checks: the switch's name, which is also what the summary
 *  and the held permission select say while it is on; and its sentence. */
export const SKIP_PERMISSIONS_MSG = "board.newSession.skipPermissions";
export const SKIP_PERMISSIONS_HINT_MSG = "board.newSession.skipPermissionsHint";

/** The options a start passes: only what was chosen, so Default is nothing.
 *  `skip` stands in for the permission mode, which is then left out. */
export function launchOptions(model: LaunchOptions["model"] | null, mode: LaunchOptions["permissionMode"] | null, worktree: boolean, skip = false): LaunchOptions | undefined {
  const o: LaunchOptions = {};
  if (model) o.model = model;
  if (skip) o.skipPermissions = true;
  else if (mode) o.permissionMode = mode;
  if (worktree) o.worktree = true;
  return Object.keys(o).length ? o : undefined;
}

/** `label` is the product's own name, or a catalog key for Terminal. */
const AGENTS: Array<{ agent: LaunchAgent; label: string; word?: true }> = [
  { agent: "claude", label: "Claude" },
  { agent: "codex", label: "Codex" },
  { agent: "shell", label: "board.newSession.agentTerminal", word: true },
];

/** The start button's words: what it will do, named. */
export function startLabel(agent: LaunchAgent, target: { name: string } | null): string {
  if (agent === "shell") {
    return target ? tNow("board.newSession.openTerminalIn", { project: target.name }) : tNow("board.newSession.openTerminal");
  }
  const who = agent === "codex" ? "Codex" : "Claude";
  return target ? tNow("board.newSession.startIn", { agent: who, project: target.name }) : tNow("board.newSession.start", { agent: who });
}

/** The catalog key for why a folder cannot be started in. */
export const FOLDER_PROBLEM_MSG: Record<Exclude<FolderProblem, "unavailable">, string> = {
  relative: "board.newSession.problemRelative",
  missing: "board.newSession.problemMissing",
  denied: "board.newSession.problemDenied",
  "not-folder": "board.newSession.problemNotFolder",
  unreachable: "board.newSession.problemUnreachable",
  offline: "board.newSession.problemOffline",
};

/** A path to show for an example of "a full path" on this deck. */
const pathExample = (windows: boolean) => (windows ? "C:\\path\\to\\project" : "/path/to/project");

interface Chosen { cwd: string; name: string }

/** How long Start waits for a task's description before it starts without. */
export const TASK_READ_MS = 8_000;

/** The task search and description read through a Jira connection. */
function jiraTaskDeps(conn: IntegrationConnection): Pick<NewSessionDeps, "searchTasks" | "readDescription"> {
  const api = connectionApi(conn);
  return {
    searchTasks: async (words, signal) => (await searchIssues(api, words, signal)).issues.map(issue => taskOf(conn.id, issue)),
    readDescription: async task => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TASK_READ_MS);
      try { return htmlToText((await readIssue(api, task.key, controller.signal)).issue.descriptionHtml); } catch { return ""; } finally { clearTimeout(timer); }
    },
  };
}

export function NewSessionForm({ projects, initialAgent, gone, windows = false, taskConnection = null, initialTask = null, shell = false, running = [], onReopen, onStart, onCancel, deps: given, searchRef }: NewSessionFormProps) {
  const t = useT();
  const [deps] = useState<NewSessionDeps>(() => ({ ...productDeps(), ...(taskConnection ? jiraTaskDeps(taskConnection) : {}), ...given }));
  const [task, setTask] = useState<TaskRef | null>(initialTask);
  const [kept, setKept] = useState<KeptProjects>(() => readKept(deps.store));
  const [discovered, setDiscovered] = useState<ProjectChoice[]>([]);
  const [discovery, setDiscovery] = useState<"loading" | "ready" | "partial" | "unavailable">(deps.loadProjects ? "loading" : "ready");
  const goneId = gone ? projectIdentity(gone) : null;
  const all = pickerProjects(projects, kept.recents, kept.forgotten, discovered)
    .filter(project => goneId === null || projectIdentity(project.cwd) !== goneId);
  useEffect(() => {
    const controller = new AbortController();
    void deps.loadProjects?.(controller.signal).then(found => {
      if (controller.signal.aborted) return;
      setDiscovered(found.projects.map(p => ({ ...p, hue: sessionHue(p.cwd) })));
      setDiscovery(found.truncated ? "partial" : "ready");
    }).catch(() => {
      if (!controller.signal.aborted) setDiscovery("unavailable");
    });
    return () => controller.abort();
  }, [deps]);
  // What the last start chose (new-session-memory.ts): a hint, each part
  // checked against what is offered now.
  const [memory] = useState(() => readNewSessionMemory(deps.store));
  const [chosen, setChosen] = useState<Chosen | null>(() => {
    if (gone) return null;
    const last = memory.cwd ? projectIdentity(memory.cwd) : null;
    const start = (last && all.find(project => projectIdentity(project.cwd) === last)) || all[0];
    return start ? { cwd: start.cwd, name: start.name } : null;
  });
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string | null>(() => chosen?.cwd ?? all[0]?.cwd ?? null);
  const [showWorktrees, setShowWorktrees] = useState(false);
  const [agent, setAgent] = useState<LaunchAgent>(() => {
    if (initialAgent) return initialAgent;
    // A task has no use for a plain terminal; one that cannot open here is not offered.
    const last = memory.agent;
    return last && (last !== "shell" || (shell && !initialTask)) ? last : "claude";
  });
  const [model, setModel] = useState<LaunchOptions["model"] | null>(() => MODEL_CHOICES.find(c => c.value && c.value === memory.claude?.model)?.value ?? null);
  const [mode, setMode] = useState<LaunchOptions["permissionMode"] | null>(() => MODE_CHOICES.find(c => c.value && c.value === memory.claude?.mode)?.value ?? null);
  const [worktree, setWorktree] = useState(() => memory.claude?.worktree === true);
  // Off at every open (the popover mounts this form afresh), and off again
  // whenever the agent leaves Claude: only a press turns it on.
  const [skip, setSkip] = useState(false);
  // Whether a plain terminal can open is answered only after the form mounts
  // (use-shell-available.ts): a remembered Terminal waits for that yes, and
  // gives way to any agent pressed first.
  const pickedRef = useRef(false);
  useEffect(() => {
    if (shell && !pickedRef.current && !initialAgent && !initialTask && memory.agent === "shell") setAgent("shell");
  }, [shell]);
  const chooseAgent = (next: LaunchAgent) => {
    pickedRef.current = true;
    setAgent(next);
    if (next !== "claude") setSkip(false);
  };
  // The Task row: only where tasks can be read, and only for an agent that
  // can be told about one.
  const taskRow = !!deps.searchTasks && (agent === "claude" || agent === "codex");
  const [busy, setBusy] = useState<"checking" | "picking" | null>(null);
  const [problem, setProblem] = useState<{ code: FolderProblem; cwd: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const localFieldRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const fieldRef = searchRef ?? localFieldRef;
  // Set once Start has gone through: the form takes no second one.
  const startedRef = useRef(false);
  // A folder question in flight: a second press waits for its answer.
  const askingRef = useRef(false);

  const searching = query.trim() !== "";
  const typed = searching ? typedFolder(all, query) : null;
  const worktreeCount = all.filter(project => project.worktree).length;
  const matches = searching
    ? [...(typed ? [typed] : []), ...matchProjects(all, query)]
    : all.filter(project => showWorktrees || !project.worktree || project.cwd === chosen?.cwd);
  const groups = groupProjects(matches);
  const shown = groups.flatMap(({ main, worktrees }) => main ? [main, ...worktrees] : worktrees);
  const positions = new Map(shown.map((project, index) => [project.cwd, index]));
  const at = shown.length ? positions.get(active ?? "") ?? 0 : -1;
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector('[data-highlighted="true"]');
    if (!list || !row) return;
    const box = list.getBoundingClientRect(), item = row.getBoundingClientRect();
    // Move only this scroller: scrollIntoView can also move the dialog/page.
    if (item.top < box.top) list.scrollTop -= box.top - item.top;
    else if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom;
  }, [at, query, shown[at]?.cwd, shown.length]);
  const paths = projectPaths(all);

  const keep = (change: (k: KeptProjects) => KeptProjects) => {
    setKept(k => {
      const next = change(k);
      saveKept(next, deps.store);
      return next;
    });
  };

  const clearSays = () => { setProblem(null); setNote(null); };

  // A project from the list becomes the folder; the search steps aside so the
  // whole list shows again with it marked.
  const choose = (p: ProjectChoice) => {
    setChosen({ cwd: p.cwd, name: p.name });
    setQuery("");
    setActive(p.cwd);
    clearSays();
  };

  /** Ask the deck about a folder that is not on the list yet — typed in full,
   *  or chosen in the dialog — and take it if an agent can start there. */
  const adopt = async (path: string) => {
    if (askingRef.current) return;
    askingRef.current = true;
    clearSays();
    setBusy("checking");
    const answer = await deps.checkFolder(path);
    askingRef.current = false;
    setBusy(null);
    if (!answer.ok && answer.code !== "unavailable") {
      setProblem({ code: answer.code, cwd: path });
      return;
    }
    const cwd = answer.ok ? answer.cwd : projectKey(path);
    keep(k => withRecent(k, cwd, deps.now()));
    setChosen({ cwd, name: folderName(cwd) });
    setQuery("");
    setActive(cwd);
  };

  const pickOption = (p: ProjectChoice) => {
    if (typed && p.cwd === typed.cwd) void adopt(p.cwd);
    else choose(p);
  };

  const forget = (p: ProjectChoice) => {
    const next = withoutRecent(kept, p.cwd);
    saveKept(next, deps.store);
    setKept(next);
    if (chosen && projectIdentity(chosen.cwd) === projectIdentity(p.cwd)) {
      const rest = pickerProjects(projects, next.recents, next.forgotten, discovered);
      setChosen(rest[0] ? { cwd: rest[0].cwd, name: rest[0].name } : null);
    }
    setProblem(null);
    setNote(t("board.newSession.forgotten", { name: p.name }));
    fieldRef.current?.focus();
  };

  // "Choose another folder…": the app's dialog, or, with none, the field and
  // what to type in it.
  const askForPath = () => {
    setProblem(null);
    setNote(t("board.newSession.typePath", { example: pathExample(windows) }));
    fieldRef.current?.focus();
  };
  const pick = async () => {
    if (busy) return;
    if (!deps.chooseFolder) return askForPath();
    clearSays();
    setBusy("picking");
    let path: string | null | undefined;
    try { path = await deps.chooseFolder(); } catch { path = undefined; }
    setBusy(null);
    if (path === undefined) return askForPath();
    if (path === null) {
      setNote(t("board.newSession.pickCancelled"));
      fieldRef.current?.focus();
      return;
    }
    await adopt(path);
    fieldRef.current?.focus();
  };

  const start = async () => {
    if (!chosen || startedRef.current || askingRef.current) return;
    askingRef.current = true;
    clearSays();
    setBusy("checking");
    const answer = await deps.checkFolder(chosen.cwd);
    askingRef.current = false;
    setBusy(null);
    // A deck that gives no answer this page reads (an older one) still checks
    // the folder at the launch itself; any answer it does give is kept to.
    if (!answer.ok && answer.code !== "unavailable") {
      setProblem({ code: answer.code, cwd: chosen.cwd });
      return;
    }
    const cwd = answer.ok ? answer.cwd : chosen.cwd;
    // A task's description is read just before the start, so the agent is
    // told all of it; a task that cannot be read is still named.
    let first: TaskStart | null = null;
    if (task && taskRow) {
      askingRef.current = true;
      setBusy("checking");
      const description = await (deps.readDescription?.(task) ?? Promise.resolve("")).catch(() => "");
      askingRef.current = false;
      setBusy(null);
      first = taskStart(agent, task, description);
    }
    startedRef.current = true;
    keep(k => withRecent(k, cwd, deps.now()));
    saveNewSessionMemory(deps.store, { agent, cwd, ...(agent === "claude" ? { claude: { model, mode, worktree } } : {}) });
    const options = agent === "claude" ? launchOptions(model, mode, worktree, skip) : undefined;
    if (first) onStart(agent, cwd, options, first);
    else if (options) onStart(agent, cwd, options);
    else onStart(agent, cwd);
  };

  const onFieldKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!shown.length) return;
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : shown.length - 1;
      setActive(shown[(at < 0 ? 0 : at + step) % shown.length].cwd);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) { void start(); return; }
      const p = at >= 0 ? shown[at] : undefined;
      if (p) pickOption(p);
    } else if (e.key === "Delete" && e.shiftKey) {
      const p = at >= 0 ? shown[at] : undefined;
      if (!p || (typed && p.cwd === typed.cwd)) return;
      e.preventDefault();
      forget(p);
    } else if (e.key === "Escape" && query) {
      // The search goes first; a second Escape closes the popover.
      e.preventDefault();
      e.stopPropagation();
      setQuery("");
      setActive(chosen?.cwd ?? null);
    }
  };

  const emptyText = !searching
    ? t("board.newSession.noProjects")
    : looksRelative(query)
      ? t(windows ? "board.newSession.pathHintWindows" : "board.newSession.pathHint")
      : t("board.newSession.noMatches", { query: query.trim() });
  const problemText = problem && problem.code !== "unavailable" ? t(FOLDER_PROBLEM_MSG[problem.code]) : null;
  const keysHint = t("board.newSession.keysHint", { mod: deps.apple ? "⌘" : "Ctrl" });
  // The collapsed options' one line: "Uses your settings" until something is
  // chosen, then the model, how it asks (Skip permission checks while that is
  // on) and the worktree.
  const modeWords = skip ? t(SKIP_PERMISSIONS_MSG) : t(MODE_CHOICES.find(c => c.value === mode)!.label);
  const optionsSaid = !model && !mode && !worktree && !skip
    ? t("board.newSession.usesSettings")
    : `${model ? MODEL_CHOICES.find(c => c.value === model)?.label : t("board.newSession.default")} · ${modeWords}${worktree ? ` · ${t("board.newSession.worktreeShort")}` : ""}`;

  const renderOption = (q: ProjectChoice) => {
    const i = positions.get(q.cwd)!;
    const isTyped = !!typed && q.cwd === typed.cwd;
    const isChosen = !!chosen && chosen.cwd === q.cwd && !isTyped;
    return (
      <div
        key={`${isTyped ? "typed:" : ""}${q.cwd}`}
        id={optionId(i)}
        className="ns-option"
        role="option"
        aria-selected={isChosen}
        data-highlighted={i === at || undefined}
        data-chosen={isChosen || undefined}
        data-worktree={!!q.worktree || undefined}
        title={q.cwd}
        // The field keeps the keyboard: a press on a row is not a press
        // that moves focus out of it.
        onMouseDown={e => e.preventDefault()}
        onClick={() => pickOption(q)}
      >
        <span className="ns-folder" aria-hidden="true"><KitIcon name="folder" /></span>
        <span className="ns-project-copy">
          <span className="ns-name">{isTyped ? t("board.newSession.usePath", { name: q.name }) : q.name}</span>
          <span className="ns-path">
            {q.worktree?.branch && q.worktree.branch !== q.name ? `${q.worktree.branch} · ` : ""}
            {isTyped ? elidePath(q.cwd, 56) : paths.get(q.cwd) ?? elidePath(q.cwd, 56)}
          </span>
        </span>
        {isChosen && (
          <svg className="ns-check" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path d="M2.5 6.5l2.25 2.25L9.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        {!isTyped && (
          <span
            className="ns-forget"
            aria-hidden="true"
            title={t("board.newSession.forget", { name: q.name })}
            onClick={e => { e.stopPropagation(); forget(q); }}
          >
            ×
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="ns-form" data-searching={searching || undefined} aria-busy={busy ? true : undefined}>
      <div className="ns-head">
        <h3 id={TITLE_ID} className="ns-title">{t("board.newSession.title")}</h3>
        <Button variant="ghost" size="icon" className="ns-close" aria-label={t("common.close")} onClick={onCancel}><KitIcon name="close" /></Button>
      </div>
      <div className="ns-project-heading">
        <label className="ns-label" id="ns-project-label" htmlFor={FIELD_ID}>{t("board.newSession.project")}</label>
        {worktreeCount > 0 && !searching && (
          <Button variant="ghost" className="ns-worktree-toggle" aria-pressed={showWorktrees} aria-controls={LIST_ID}
            onClick={() => setShowWorktrees(visible => !visible)}>
            {t("board.newSession.worktrees")} <span className="ns-worktree-count">{worktreeCount}</span>
          </Button>
        )}
      </div>
      <div className="ns-search">
      <KitIcon name="search" />
      <Input
        ref={fieldRef}
        id={FIELD_ID}
        className="ns-field"
        type="text"
        name="project-search"
        role="combobox"
        aria-expanded={shown.length > 0}
        aria-controls={LIST_ID}
        aria-activedescendant={at >= 0 ? optionId(at) : undefined}
        aria-autocomplete="list"
        aria-label={t("board.newSession.searchLabel")}
        aria-describedby={KEYS_ID}
        spellCheck={false}
        autoComplete="off"
        placeholder={t("board.newSession.searchLabel")}
        value={query}
        onChange={e => { setQuery(e.target.value); setActive(null); clearSays(); }}
        onKeyDown={onFieldKey}
      />
      </div>
      <span id={KEYS_ID} className="ns-keys">{keysHint}</span>
      <div ref={listRef} className="ns-list" id={LIST_ID} role="listbox" aria-labelledby="ns-project-label" hidden={shown.length === 0}>
        {groups.map(group => {
          const tree = group.worktrees[0]?.worktree;
          if (!tree) return group.main && renderOption(group.main);
          const label = t("board.newSession.worktreeGroup", { project: tree.projectName });
          return (
            <div className="ns-project-group" role="group" aria-label={label} key={group.key}>
              {group.main && renderOption(group.main)}
              <div className="ns-worktree-heading" aria-hidden="true" title={tree.projectCwd}>{label}</div>
              {group.worktrees.map(renderOption)}
            </div>
          );
        })}
      </div>
      {shown.length === 0 && discovery !== "loading" && <p className="ns-empty" role="status">{emptyText}</p>}
      {discovery !== "ready" && <p className="ns-discovery" role="status">{t(DISCOVERY_MSG[discovery])}</p>}
      {/* Pending is said, never a `disabled` that drops focus (#620): pick()
          takes no second press while the dialog is up. */}
      <Button variant="ghost" className="ns-choose" onClick={() => void pick()} aria-disabled={busy === "picking" || undefined}>
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M1.75 4.25c0-.69.56-1.25 1.25-1.25h3.1l1.5 1.5H13c.69 0 1.25.56 1.25 1.25v6.5c0 .69-.56 1.25-1.25 1.25H3c-.69 0-1.25-.56-1.25-1.25z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        </svg>
        {t("board.newSession.chooseFolder")}
      </Button>
      {problemText ? (
        <p className="ns-problem" role="alert">
          {problemText} <span className="ns-problem-path" title={problem!.cwd}>{elidePath(problem!.cwd, 48)}</span>
        </p>
      ) : chosen ? (
        <p className="ns-where">
          <span className="ns-where-k">{t("board.newSession.folder")}</span>
          <span className="ns-where-v" title={chosen.cwd}>{elidePath(chosen.cwd, 56)}</span>
        </p>
      ) : null}
      <p className="ns-said" role="status">{busy === "checking" ? t("board.newSession.checking") : note ?? ""}</p>
      <span className="ns-label ns-label-gap" id="ns-agent-label">{t("board.newSession.agent")}</span>
      <div className="uh-range ns-agents" role="group" aria-labelledby="ns-agent-label">
        {AGENTS.filter(a => a.agent !== "shell" || shell || agent === "shell").map(a => (
          <Button
            key={a.agent}
            type="button"
            className="uh-range-btn"
            aria-pressed={agent === a.agent}
            onClick={() => chooseAgent(a.agent)}
          >
            {a.agent === "shell" ? <ShellGlyph size={16} /> : <ProviderGlyph provider={a.agent} size={16} />} {a.word ? t(a.label) : a.label}
          </Button>
        ))}
      </div>
      {/* A closed tab leaves its shell running, and whatever runs in it: those
          come back from here, each in a tab of its own, as they were. */}
      {agent === "shell" && running.length > 0 && onReopen && (
        <>
          <span className="ns-label ns-label-gap" id={RUNNING_ID}>{t("board.newSession.runningTerminals")}</span>
          <div className="ns-list ns-running" role="group" aria-labelledby={RUNNING_ID}>
            {running.map(s => (
              <button
                key={s.key}
                type="button"
                className="ns-option"
                title={s.cwd}
                aria-label={t("board.newSession.reopenTerminal", { project: folderName(s.cwd) })}
                onClick={() => onReopen(s)}
              >
                <span className="ns-folder" aria-hidden="true"><ShellGlyph size={16} /></span>
                <span className="ns-project-copy">
                  <span className="ns-name">{folderName(s.cwd)}</span>
                  <span className="ns-path">{elidePath(s.cwd, 56)}</span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
      {taskRow && deps.searchTasks && <NewSessionTask task={task} onTask={setTask} search={deps.searchTasks} />}
      {agent === "claude" && (
        <details className="ns-options">
          <summary className="ns-options-summary">
            <span>{t("board.newSession.options")}</span>
            <span className="ns-options-value">{optionsSaid}</span>
            <svg className="ns-options-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="m3 4.5 3 3 3-3" /></svg>
          </summary>
          <div className="ns-options-fields">
            <label className="ns-setting" htmlFor="ns-model">
              <span className="ns-label" id="ns-model-label">{t("board.newSession.model")}</span>
              <SelectShell><select id="ns-model" aria-labelledby="ns-model-label" className="sm-select" value={model ?? ""} onChange={e => setModel(MODEL_CHOICES.find(c => c.value === e.currentTarget.value)?.value ?? null)}>
                {MODEL_CHOICES.map(c => <option key={c.label} value={c.value ?? ""}>{c.named ? c.label : t(c.label)}</option>)}
              </select></SelectShell>
            </label>
            <label className="ns-setting" htmlFor="ns-mode">
              <span className="ns-label" id="ns-mode-label">{t("board.newSession.permissions")}</span>
              {/* Held at Skip permission checks while that is on: the mode
                  chosen before stays in `mode` and comes back with it off. */}
              <SelectShell><select id="ns-mode" aria-labelledby="ns-mode-label" className="sm-select" value={skip ? SKIP_VALUE : mode ?? ""} disabled={skip}
                title={t(skip ? SKIP_PERMISSIONS_HINT_MSG : MODE_CHOICES.find(c => c.value === mode)!.title)}
                onChange={e => setMode(MODE_CHOICES.find(c => c.value === e.currentTarget.value)?.value ?? null)}>
                {MODE_CHOICES.map(c => <option key={c.label} value={c.value ?? ""}>{t(c.label)}</option>)}
                {skip && <option value={SKIP_VALUE}>{t(SKIP_PERMISSIONS_MSG)}</option>}
              </select></SelectShell>
            </label>
          </div>
          <label className="ns-worktree">
            <span className="ns-worktree-label" id={WORKTREE_ID}>{t("board.newSession.worktree")}</span>
            <button
              type="button"
              role="switch"
              aria-checked={worktree}
              aria-labelledby={WORKTREE_ID}
              className="switch"
              title={t("board.newSession.worktreeTip")}
              onClick={() => setWorktree(w => !w)}
            >
              <span className="switch-knob" />
            </button>
          </label>
          <label className="ns-worktree">
            <span className="ns-skip-copy">
              <span className="ns-worktree-label" id={SKIP_ID}>{t(SKIP_PERMISSIONS_MSG)}</span>
              <span className="ns-skip-hint" id={SKIP_HINT_ID}>{t(SKIP_PERMISSIONS_HINT_MSG)}</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={skip}
              aria-labelledby={SKIP_ID}
              aria-describedby={SKIP_HINT_ID}
              className="switch"
              onClick={() => setSkip(s => !s)}
            >
              <span className="switch-knob" />
            </button>
          </label>
        </details>
      )}
      {/* The note's own line says why Start is out while no folder is chosen,
          and Start points at it; it is the note again once there is one. */}
      <p className="ns-note" id={START_WHY_ID}>{chosen ? t(windows ? NEW_SESSION_NOTE_WINDOWS_MSG : NEW_SESSION_NOTE_MSG) : t("board.newSession.chooseFirst")}</p>
      <div className="ns-acts">
        <Button onClick={onCancel}>{t("common.cancel")}</Button>
        {/* Unavailable with no folder; while a folder is being asked about it
            is pending, said and not disabled (#620): start() takes one press. */}
        <Button variant="primary" className="primary" disabled={!chosen} aria-disabled={busy !== null || undefined} title={chosen?.cwd ?? t("board.newSession.chooseFirst")}
          aria-describedby={chosen ? undefined : START_WHY_ID} onClick={() => void start()}>
          {startLabel(agent, chosen)}
        </Button>
      </div>
    </div>
  );
}

export interface NewSessionPopoverProps {
  /** The id of the control it hangs off. */
  anchorId: string;
  projects: ProjectChoice[];
  initialAgent?: LaunchAgent;
  /** NewSessionForm's `gone`. */
  gone?: string;
  windows?: boolean;
  onStart(agent: LaunchAgent, cwd: string, options?: LaunchOptions, task?: TaskStart): void;
  /** Reopen a plain terminal whose tab was closed, by its launch key. Left
   *  out, no running terminals are asked for or shown. */
  onReopenShell?(key: string, cwd: string): void;
  /** The launch keys of the tabs open now: a terminal with one is not offered. */
  openKeys?(): ReadonlySet<string>;
  onClose(): void;
}

/** The plain terminals still running that no tab holds, newest first: asked
 *  once the engine says it can open one, and only where they can be reopened.
 *  Nothing while it cannot, or the deck does not answer. */
function useRunningShells(shell: boolean, wanted: boolean, openKeys?: () => ReadonlySet<string>): StartedShell[] {
  const [running, setRunning] = useState<StartedShell[]>([]);
  const keysRef = useRef(openKeys);
  keysRef.current = openKeys;
  useEffect(() => {
    if (!shell || !wanted) return;
    const controller = new AbortController();
    void listShells({ signal: controller.signal }).then(said => {
      if (controller.signal.aborted || !said.ok) return;
      const open = keysRef.current?.() ?? new Set<string>();
      setRunning(said.shells.filter(s => s.live && !open.has(s.key)));
    });
    return () => controller.abort();
  }, [shell, wanted]);
  return running;
}

export default function NewSessionPopover(p: NewSessionPopoverProps) {
  const searchRef = useRef<HTMLInputElement | null>(null);
  const shell = useShellAvailable();
  const running = useRunningShells(shell, !!p.onReopenShell, p.openKeys);
  // The Jira connection tasks come from, once the deck has said it can read
  // one; and the task a Jira row asked this form to open on.
  const integrations = useIntegrations();
  const jira = kindOpenable(integrations, "jira") ? connectionsOf(integrations, "jira") : [];
  const [asked] = useState(() => askedTask());
  useEffect(() => { clearAskedTask(); }, []);
  const taskConnection = (asked && jira.find(c => c.id === asked.connectionId)) || jira[0] || null;
  return (
    <AnchoredPopover
      anchorId={p.anchorId}
      id={NEW_SESSION_POPOVER_ID}
      className="ns-pop"
      role="dialog"
      labelledBy={TITLE_ID}
      onClose={p.onClose}
      focusRef={searchRef}
      // Both of its anchors — the navigator's "+ New session" and the empty
      // stage's button — sit at the left end of what they open into; an end
      // aligned popover from the stage's button would hang out over the
      // navigator instead of opening on the stage.
      align="start"
      // The empty stage's button sits halfway down the window, where neither
      // side held the whole form at 1440 × 860 and it scrolled with its title
      // or its closing note out of view. A form is read top to bottom, so it
      // covers that button rather than scroll, wherever the window holds it.
      overAnchor
    >
      <NewSessionForm
        searchRef={searchRef}
        projects={p.projects}
        initialAgent={p.initialAgent}
        gone={p.gone}
        windows={p.windows}
        taskConnection={taskConnection}
        initialTask={asked && taskConnection && asked.connectionId === taskConnection.id ? asked : null}
        shell={shell}
        running={running}
        onReopen={p.onReopenShell ? s => { p.onReopenShell!(s.key, s.cwd); p.onClose(); } : undefined}
        onStart={(agent, cwd, options, task) => { p.onStart(agent, cwd, options, task); p.onClose(); }}
        onCancel={p.onClose}
      />
    </AnchoredPopover>
  );
}
