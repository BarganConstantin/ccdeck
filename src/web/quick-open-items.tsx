// What quick open can reach, built where the presses live: the stripes' doors
// as rail-items.tsx defines them, the sessions as the session list orders
// them, Settings' sections and rows as its own search finds them, the canvas
// actions and the themes. Each item says
// what Enter does in words, and carries the key it already has, so the field
// teaches the deck's shortcuts as it is used.
import { liveKey, type RailItem } from "./components/EdgeRails";
import type { RailItems } from "./rail-items";
import { rank, type Row } from "./components/SessionList";
import { ShellMark } from "./components/RailParts";
import { shellRowWords, type ShellListRow } from "./shell-list-rows";
import { terminalDevice } from "./terminal-typed";
import { namesLine, railGlyph, type RailGlyphKind } from "./rail-row-copy";
import { homeRelativePath } from "./account-project-paths";
import type { TerminalProvider } from "./terminal-api";
import type { AgentNodeData } from "./types";
import { SETTINGS_SECTIONS, type SettingsSection } from "./settings";
import { isSectionEntry, resultPlace, type SettingsEntry } from "./settings-search";
import { THEME_DEFINITIONS, THEMES, type Theme } from "./theme";
import type { QuickItem } from "./quick-open";
import { t } from "./i18n";
import SettingsSectionGlyph from "./components/SettingsSectionGlyph";
import { ArrangeGlyph, ClearGlyph, ClockGlyph, FitGlyph, TourGlyph } from "./components/rail-glyphs";
import { KitIcon } from "./components/kit-icons";
import type { PaneCommand } from "./pane-commands";
import { ZEN_EXIT_MSG, ZEN_HINT_MSG, ZEN_TOGGLE_MSG } from "./zen-mode";

/** Words that find a door without being in its name. */
const DOOR_WORDS: Record<string, readonly string[]> = {
  "session-list": ["sessions", "agents"],
  accounts: ["claude", "login", "switch account"],
  "account-capacity": ["limits", "quota", "5h", "7d"],
  "reset-calendar": ["limits", "weekly", "reset"],
  usage: ["cost", "spend", "quota", "tokens", "money"],
  machine: ["cpu", "memory", "ram", "temperature", "system", "load"],
  history: ["cost", "spend", "chart", "days"],
  "tool-activity": ["tools", "commands", "bash", "slow"],
  "skill-activity": ["skills"],
  "browser-watch": ["browser", "history"],
  "traffic-radar": ["telemetry", "network", "connections"],
  radio: ["music", "fm", "stations"],
  settings: ["preferences", "options"],
  feedback: ["bug", "report", "idea", "contact"],
  "explore-integrations": ["jira", "github", "gitlab", "connect"],
};

/** Settings' rows that are doors out to something quick open lists itself:
 *  the field offers the thing, not the button in Settings that opens it. The
 *  themes are listed as themes, for the same reason. */
const OPENED_ELSEWHERE = new Set(["accounts", "browser-watch", "radar-open", "tour", "feedback"]);

function settingItem(entry: SettingsEntry, openSettings: QuickOpenSources["openSettings"]): QuickItem {
  const glyph = <SettingsSectionGlyph section={entry.section} />;
  if (isSectionEntry(entry)) {
    return {
      id: `settings:${entry.id}`, section: "settings", title: entry.label,
      subtitle: SETTINGS_SECTIONS.find(s => s.id === entry.section)?.note,
      keywords: ["settings", ...entry.keywords], tag: t("board.quick.tag.settings"), verb: t("board.quick.verb.openInSettings"), glyph,
      run: () => openSettings(entry.section),
    };
  }
  const place = resultPlace(entry);
  return {
    id: `settings:${entry.id}`, section: "settings", title: entry.label, subtitle: place,
    keywords: [...entry.keywords, ...place.split(" › ")], tag: t("board.quick.tag.setting"), verb: t("board.quick.verb.goSetting"), glyph,
    queryOnly: true,
    run: () => openSettings(entry.section, entry.id),
  };
}

function doorItem(door: RailItem, singleKeys: boolean): QuickItem {
  const panel = door.kind === "panel";
  return {
    id: `door:${door.id}`,
    section: "open",
    title: door.hint ?? door.menu ?? door.label,
    subtitle: door.detail?.split("\n")[0],
    keywords: [door.label, door.short, ...(DOOR_WORDS[door.id] ?? []), ...(door.detail ? [door.detail] : [])],
    tag: panel ? (door.open ? t("board.quick.tag.shown") : t("board.quick.tag.panel")) : t("board.quick.tag.dialog"),
    tagIsState: panel && door.open ? true : undefined,
    verb: panel ? (door.open ? t("board.quick.verb.hidePanel") : t("board.quick.verb.showPanel")) : t("board.quick.verb.open"),
    keyCap: liveKey(door.key, singleKeys)?.cap,
    glyph: door.glyph,
    // Settings is listed on its own in an empty field, after the sessions,
    // with its chord beside it: V4 keeps it as a cog at the foot of the left
    // stripe, and this is where it is found by name without a word added to
    // the top bar. Send feedback is pinned beside it: listed last among the
    // doors, below the fold of an empty field, it was found by nobody who did
    // not already type its name.
    ...(door.id === "settings" || door.id === "feedback" ? { pinned: true as const } : {}),
    run: door.onPress,
  };
}

/** A session's state as its rail row draws it (the same 14px glyph, from the
 *  same rule), and its row's second line under the name: "folder · task", the
 *  task alone under a folder's name, nothing before anything was asked
 *  (rail-row-copy.ts namesLine). The state is the glyph's to say. */
export function sessionLine(row: Row): { line: string; tone: RailGlyphKind } {
  return { line: namesLine({ title: row.label, folder: row.folder, task: row.task }), tone: railGlyph(row, rank(row)) };
}

/** Where the Start rows put a new session: the folder of the session in focus,
 *  else the one heard from last (the New session popover's first choice). */
export interface StartFolder {
  cwd: string;
  name: string;
}

/** The folder for the Start rows, picked as the New session popover orders its
 *  projects (projectChoices): the focused session's first, then the latest
 *  heard from. The rule is written out here rather than imported because the
 *  stage's model loads only with the terminal, and the menu loads on every
 *  visit. Only an absolute folder counts, as the deck starts agents in no
 *  other; null when no session on the board ran in one. */
export function startFolder(agents: Iterable<AgentNodeData>, focusSessionId: string | null): StartFolder | null {
  let pick: AgentNodeData | null = null;
  for (const a of agents) {
    if (a.kind !== "root" || !a.cwd || !/^(\/|[A-Za-z]:[\\/])/.test(a.cwd)) continue;
    if (a.sessionId === focusSessionId) { pick = a; break; }
    if (!pick || (a.lastEventAt ?? a.startedAt) > (pick.lastEventAt ?? pick.startedAt)) pick = a;
  }
  if (!pick?.cwd) return null;
  return { cwd: pick.cwd, name: pick.cwdBasename || pick.cwd.split(/[\\/]+/).filter(Boolean).pop() || pick.cwd };
}

export interface QuickOpenSources {
  rails: RailItems;
  /** In the session list's order: who needs you first. */
  sessions: readonly Row[];
  openSession: (sessionId: string) => void;
  /** The plain terminals (the Sessions list's Terminals group rows), after the
   *  sessions, and the press a row has there. Absent where the list draws none. */
  shells?: { rows: readonly ShellListRow[]; open: (key: string, cwd: string) => void };
  /** Settings' search index as this deck draws it (indexFor): its sections,
   *  and every row a search can land on. */
  settings: readonly SettingsEntry[];
  openSettings: (section?: SettingsSection, landOn?: string) => void;
  singleKeys: boolean;
  fit: () => void;
  rearrange: () => void;
  /** The phone layout: its Board is a stack of cards, where nothing moves a
   *  camera, so Fit all and Re-arrange are not offered. */
  phone?: boolean;
  paused: boolean;
  togglePause: () => void;
  /** Absent while the canvas has nothing to clear. */
  clear?: () => void;
  /** N's move, to the session that has waited longest (then the next one).
   *  Absent while nobody waits, when N does nothing either. */
  nextWaiting?: () => void;
  /** Zen Mode, on or off (zen-mode.ts). Absent where it is not offered:
   *  anywhere but Workspace with its panes. */
  zen?: { on: boolean; toggle: () => void };
  /** Starting Claude or Codex in a folder, as the New session popover's Start
   *  does. Absent where the deck has no way to start one (the Command Panel is
   *  off) or no folder to start it in. */
  start?: { folder: StartFolder; launch: (agent: TerminalProvider, cwd: string) => void };
  /** The commands of the terminal pane the keyboard focus was in as the field
   *  opened (pane-commands.ts): the rows its header's ⋯ menu already has.
   *  Absent from anywhere else. */
  paneCommands?: readonly PaneCommand[];
  keyHelp: () => void;
  tour: () => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
}

/** The terminal you are in, ahead of everything: its own header's actions. */
function paneItems(commands: readonly PaneCommand[] | undefined): QuickItem[] {
  return (commands ?? []).map(cmd => ({
    id: `pane:${cmd.id}`, section: "pane" as const, title: cmd.label,
    tag: t("board.quick.tag.action"), verb: t("board.quick.verb.run"), run: cmd.run,
  }));
}

/** The sessions, in the order the caller gives them. */
function sessionItems(rows: readonly Row[], openSession: (sessionId: string) => void): QuickItem[] {
  return rows.map(row => {
    const { line, tone } = sessionLine(row);
    return {
      id: `session:${row.sessionId}`,
      section: "sessions" as const,
      title: row.label,
      ...(line ? { subtitle: line } : null),
      ...(row.hover ? { hint: row.hover } : null),
      keywords: [row.cwdBasename ?? "", row.task ?? "", row.modelId ?? ""].filter(Boolean),
      ids: [row.sessionId],
      tag: t("board.quick.tag.session"),
      verb: t("board.quick.verb.goSession"),
      tone,
      run: () => openSession(row.sessionId),
    };
  });
}

/** The plain terminals, after the sessions. */
function shellItems(shells: QuickOpenSources["shells"]): QuickItem[] {
  return (shells?.rows ?? []).map(row => {
    const words = shellRowWords(row, device => t("board.stage.shell.device", { device }));
    const device = terminalDevice(row.key);
    return {
      id: `shell:${row.key}`,
      section: "terminals" as const,
      title: words.name,
      subtitle: homeRelativePath(row.cwd),
      keywords: [row.cwd, homeRelativePath(row.cwd), ...(device ? [device, "ssh"] : [])],
      tag: t("board.stage.shell.name"),
      verb: t("board.quick.verb.open"),
      glyph: <ShellMark size={14} />,
      run: () => shells!.open(row.key, row.cwd),
    };
  });
}

/** A separate window's short Quick open (CCD-27): the commands of the terminal
 *  in focus there, then the deck's sessions, then its plain terminals, built by
 *  the same three builders the main list uses. No doors, Settings, actions, themes or new sessions: those
 *  belong to the main window's board. Every pane command acts on that pane
 *  alone (rename, mute, text size, move to a new window, close, end), so all
 *  of them work from a detached window. */
export function detachedQuickItems(src: Pick<QuickOpenSources, "sessions" | "paneCommands" | "shells"> & { openSession: (sessionId: string) => void }): QuickItem[] {
  return [...paneItems(src.paneCommands), ...sessionItems(src.sessions, src.openSession), ...shellItems(src.shells)];
}

/** What choosing a session does in a separate window. It never ends, closes or
 *  restarts a session, and never takes a pane from another window. */
export interface DetachedPicks {
  /** A pane of this window shows the session. */
  here(sessionId: string): boolean;
  /** Another window (the main one or a separate one) holds it: its id. */
  holder(sessionId: string): string | null;
  /** Bring that pane of this window forward, with the keys. */
  focusHere(sessionId: string): void;
  /** Ask a window to come forward (the app's own focus message). */
  focusWindow(windowId: string): void;
  /** Open it in this window's Workspace, as a pane is added to it. */
  openHere(sessionId: string): void;
}

export function pickDetachedSession(sessionId: string, to: DetachedPicks): void {
  if (to.here(sessionId)) { to.focusHere(sessionId); return; }
  const there = to.holder(sessionId);
  if (there) { to.focusWindow(there); return; }
  to.openHere(sessionId);
}

export function quickOpenItems(src: QuickOpenSources): QuickItem[] {
  const key = (cap: string) => (src.singleKeys ? cap : undefined);
  const doors = [
    ...src.rails.left, ...(src.rails.codexDoor ?? []), ...src.rails.capacity, ...src.rails.right.flat(),
    ...src.rails.integrations, ...src.rails.explore, ...(src.rails.devices ?? []), ...src.rails.utilities,
  ];
  const items: QuickItem[] = [...paneItems(src.paneCommands), ...sessionItems(src.sessions, src.openSession)];

  items.push(...shellItems(src.shells));

  if (src.start) {
    const { folder, launch } = src.start;
    const where = t("board.quick.start.where", { name: folder.name, path: homeRelativePath(folder.cwd) });
    for (const [agent, title] of [["claude", t("board.quick.start.claude")], ["codex", t("board.quick.start.codex")]] as const) {
      items.push({
        id: `start:${agent}`, section: "start", title, subtitle: where,
        keywords: ["new", "start", "launch", agent, folder.name],
        tag: t("board.quick.tag.action"), verb: t("board.quick.verb.start"),
        glyph: <KitIcon name="plus" className="glyph" />,
        run: () => launch(agent, folder.cwd),
      });
    }
  }

  for (const door of doors) items.push(doorItem(door, src.singleKeys));

  for (const entry of src.settings) {
    if (entry.id.startsWith("theme-") || OPENED_ELSEWHERE.has(entry.id)) continue;
    items.push(settingItem(entry, src.openSettings));
  }

  // Do's first row, while someone waits: the deck's N, named.
  if (src.nextWaiting) {
    items.push({ id: "action:next-waiting", section: "actions", title: t("board.quick.action.nextWaiting"), subtitle: t("board.quick.action.nextWaitingHint"),
      keywords: ["waiting", "needs you", "next", "blocked", "queue"], tag: t("board.quick.tag.action"), verb: t("board.quick.verb.goSession"),
      keyCap: key("n"), glyph: <ClockGlyph />, run: src.nextWaiting });
  }
  // Zen Mode, in Workspace: one command both ways. Its line says which way
  // Enter goes now.
  if (src.zen) {
    items.push({ id: "action:zen", section: "actions", title: t(ZEN_TOGGLE_MSG), subtitle: t(src.zen.on ? ZEN_EXIT_MSG : ZEN_HINT_MSG),
      keywords: ["zen", "focus", "full screen", "fullscreen", "distraction free", "hide panels"], tag: t("board.quick.tag.action"),
      verb: t("board.quick.verb.run"), glyph: <KitIcon name="zoom" className="glyph" />, run: src.zen.toggle });
  }
  if (!src.phone) {
    items.push(
      { id: "action:fit", section: "actions", title: t("board.quick.action.fit"), keywords: ["zoom", "view", "recenter"],
        tag: t("board.quick.tag.action"), verb: t("board.quick.verb.run"), keyCap: key("F"), glyph: <FitGlyph />, run: src.fit },
      { id: "action:rearrange", section: "actions", title: t("board.controls.arrangeLabel"), keywords: ["layout", "tidy", "pins"],
        tag: t("board.quick.tag.action"), verb: t("board.quick.verb.run"), keyCap: key("R"), glyph: <ArrangeGlyph />, run: src.rearrange },
    );
  }
  items.push(
    { id: "action:keys", section: "actions", title: t("board.controls.keys"), keywords: ["keys", "help", "?"],
      tag: t("board.quick.tag.action"), verb: t("board.quick.verb.open"), keyCap: key("?"), glyph: <SettingsSectionGlyph section="keyboard" />, run: src.keyHelp },
    { id: "action:tour", section: "actions", title: t("board.hero.tour"), keywords: ["help", "guide", "intro", "start"],
      tag: t("board.quick.tag.action"), verb: t("board.quick.verb.start"), glyph: <TourGlyph />, run: src.tour },
  );
  if (src.clear) {
    items.push({ id: "action:clear", section: "actions", title: t("board.quick.action.clear"), subtitle: t("board.quick.asksFirst"),
      keywords: ["clear", "reset", "empty", "delete"], tag: t("board.quick.tag.action"), verb: t("board.quick.verb.askFirst"), keyCap: key("C"), glyph: <ClearGlyph />, run: src.clear });
  }

  for (const theme of THEMES) {
    const def = THEME_DEFINITIONS[theme];
    items.push({
      id: `theme:${theme}`,
      section: "themes",
      title: def.name,
      keywords: ["theme", def.colorScheme],
      tag: theme === src.theme ? t("board.quick.tag.current") : t("board.quick.tag.theme"),
      tagIsState: theme === src.theme ? true : undefined,
      verb: t("board.quick.verb.useTheme"),
      queryOnly: true,
      glyph: <span className="appearance-preview qo-swatch" data-swatch={theme} />,
      run: () => src.setTheme(theme),
    });
  }
  return items;
}
