// The deck's windows, from this page's side: a Workspace pane
// moved out to a window of its own, claims between windows, and a detached
// window's terminals coming back.
//
// MOVE, NEVER COPY. A window that puts sessions on screen says so on the
// channel (`claim`), and every other window lets them go: their tabs leave its
// split, nothing is stopped. Moving a pane out is therefore only: write the new
// window's layout, open the window, and wait for its claim. The window the
// pane came from keeps the session until then, so a window that fails to open
// takes nothing away.
//
// COMING BACK is the main window's to do, because only it is always there to
// do it. When a detached window is gone (back, closed, crashed), the main
// window reads what the window had kept, forgets it, and adds the sessions as
// tabs of its focused pane. Who is gone is asked, not assumed: the desktop app
// lists its windows, a browser takes a census over the channel.
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { afterClears } from "./cleared-session";
import { desktopWindows } from "./desktop-windows";
import { isRemoteRowId } from "./device-groups";
import { keepRemotePane } from "./remote-panes";
import { t } from "./i18n";
import { folderName } from "./folder-name";
import { sessionNames } from "./rail-row-copy";
import type { GraphState } from "./reducer";
import { claimedSessions, detachedSplit, isMovable, movableTabs } from "./split-windows";
import type { ShellState, StageTarget } from "./stage-shell";
import { canDragOut, isOurDrag, onDragOut } from "./split-drag";
import { rawLocalStore, readStored, removeStored, writeStored } from "./storage";
import { askReopenInWindow, dropWindowAsks, takeWindowAsks } from "./reopen-intent";
import { terminalSessionId } from "./canvas-session";
import { terminalDevice } from "./terminal-typed";
import { terminalTitle, useTerminalTitles } from "./shell-titles";
import { useMirroredRef } from "./use-mirrored-ref";
import { RELOAD_GRACE_MS, claimWins, windowBus, type LeaveIntent } from "./window-channel";
import { canOpenAnother, deadWindows, detachedStartup, heldBy, orphanSplitKeys, takeWindows } from "./window-dock";
import { computeHolds, forgetWindow, rememberWindow, setHolds } from "./window-holds";
import {
  MAIN_SPLIT_KEY, MAX_DETACHED, WINDOWS_KEY, addWindow, detachedUrl, isDetachedWindow, newWindowId, panelKindOf, readRegistry, registryIds, removeWindow, splitKeyFor,
  windowId, writeRegistry,
} from "./window-role";
import { heldId, serializeSplit, targetOfHeld, type SplitState } from "./workspace-split";

/** What this needs of the stage: its state, and the three things it can do. */
export interface WindowsStage {
  enabled: boolean;
  workspace: boolean;
  split: SplitState;
  shell: Pick<ShellState, "phase" | "target">;
  releaseSessions(ids: readonly string[]): string[];
  adoptSessions(ids: readonly string[]): { added: string[]; overflow: string[] };
  notePane(text: string): void;
}

export interface WindowsDeps {
  stage: WindowsStage;
  stateRef: MutableRefObject<GraphState>;
  phone: boolean;
  /** The main window only: Workspace in front, for a window that came Back. */
  showWorkspace(): void;
}

/** Where a new window goes, and how big, when the mover knows. */
export interface Place {
  at?: { x: number; y: number };
  size?: { width: number; height: number };
}

/** What a pane's ⋯ menu draws: null for a pane that cannot move; `reason` set
 *  when it cannot now (the item is drawn disabled with it as its title). */
export interface MoveOut { reason?: string; run(): void }

export interface Windows {
  /** The pane's Move to new window, or null where it is not offered. */
  menuFor(paneId: string): MoveOut | null;
  /** Ctrl + Shift + O: the pane in focus. */
  detachFocused(): boolean;
  /** A whole pane, or one of its tabs (a session, or a plain terminal by its
   *  held id), to a new window. */
  detachPane(paneId: string, place?: Place): boolean;
  detachSession(sessionId: string, place?: Place): boolean;
  /** A detached window: every terminal back to the main window. */
  backToDeck(): void;
}

const DEFAULT_SIZE = { width: 900, height: 640 };
/** How long a session sent to a new window waits for that window's claim. */
export const PENDING_MS = 10_000;

export function useWindows({ stage, stateRef, phone, showWorkspace }: WindowsDeps): Windows {
  const detached = isDetachedWindow();
  const bus = windowBus();
  const stageRef = useMirroredRef(stage);
  const showRef = useMirroredRef(showWorkspace);
  const [registered, setRegistered] = useState(() => registryIds(readRegistry()));
  const registeredRef = useMirroredRef(registered);
  const shown = stage.shell.phase !== "closed" ? stage.shell.target : null;
  const shownRef = useMirroredRef(shown);
  const refreshRegistry = useCallback(() => setRegistered(registryIds(readRegistry())), []);

  // Sessions sent to a window that has not claimed them yet: they cannot be sent
  // again until it does (or PENDING_MS has passed), or two windows would each
  // claim one and the claims would cancel each other.
  const pendingRef = useRef<Map<string, number> | null>(null);
  const [pendingTick, setPendingTick] = useState(0);
  const isPending = useCallback((id: string) => {
    const at = pendingRef.current?.get(id);
    return at !== undefined && Date.now() - at < PENDING_MS;
  }, []);
  const clearPending = useCallback((ids: readonly string[]) => {
    const map = pendingRef.current;
    if (!map || !ids.some(id => map.has(id))) return;
    for (const id of ids) map.delete(id);
    setPendingTick(n => n + 1);
  }, []);
  // When each session was last claimed by this window, for the newest claim to win.
  const claimAtRef = useRef<Map<string, number> | null>(null);

  // The main window's reading of what the detached windows hold, for its list.
  const refreshHolds = useCallback(() => {
    if (detached) return;
    const ids = registryIds(readRegistry());
    const held = heldBy(ids);
    setHolds(computeHolds(ids, id => held.get(id) ?? []));
  }, [detached]);

  // ── closing this window ────────────────────────────────────────────────────
  const leave = useCallback((intent: "back" | "close") => {
    // Said on the channel as well as to the app: the main window switches to
    // Workspace for a Back, and the app's own close callback has no intent.
    bus.post({ kind: "leaving", intent });
    const desktop = desktopWindows();
    if (desktop) { void desktop.close(intent).catch(() => {}); return; }
    try { window.close(); } catch { /* a window the user opened by hand stays */ }
  }, [bus]);
  const backToDeck = useCallback(() => leave("back"), [leave]);

  // ── the main window: who is gone, and what they leave ──────────────────────
  const chainRef = useRef<Promise<void> | null>(null);
  const [armed, setArmed] = useState(detached);
  const reconcile = useCallback((forceDead: readonly string[] = [], intent?: LeaveIntent) => {
    if (detached) return;
    const run = async () => {
      // Taking sessions waits for the stage: with the Command Panel's prefs
      // not read yet it has no panes to put them in, and the window would be
      // forgotten with its sessions.
      for (let i = 0; i < 50 && !stageRef.current.enabled; i++) await new Promise(r => setTimeout(r, 200));
      // Still no panes to put anything in: take no window, forget nothing.
      if (!stageRef.current.enabled) return;
      const ids = registryIds(readRegistry());
      let alive = new Set(ids);
      if (ids.length > 0) {
        try {
          const desktop = desktopWindows();
          alive = new Set(desktop ? await desktop.list() : await bus.census());
        } catch { alive = new Set(ids); }
      }
      for (const id of forceDead) alive.delete(id);
      const dead = deadWindows(ids, alive);
      // What a live window holds is its, not this window's: let go of it.
      const theirs = [...heldBy(ids.filter(id => alive.has(id))).values()].flat();
      if (theirs.length) stageRef.current.releaseSessions(theirs);
      if (dead.length) {
        const sessions = takeWindows(dead);
        for (const id of dead) forgetWindow(id);
        if (sessions.length) stageRef.current.adoptSessions(sessions);
      }
      // And the layouts nobody owns.
      const store = rawLocalStore();
      if (store) {
        const keys: string[] = [];
        try { for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k) keys.push(k); } } catch { /* a store that refuses is read as empty */ }
        // The registry read again: a window opened while the census waited is not an orphan.
        const owned = [...ids, ...registryIds(readRegistry())];
        for (const key of orphanSplitKeys(keys, owned, alive)) removeStored(key);
      }
      refreshRegistry();
      refreshHolds();
      setArmed(true);
      if (intent === "back") {
        showRef.current();
        try { window.focus(); } catch { /* the app brings its own window forward */ }
      }
    };
    chainRef.current = (chainRef.current ?? Promise.resolve()).then(run).catch(() => {});
  }, [detached, bus, stageRef, showRef, refreshRegistry, refreshHolds]);

  // At load, once the stage is there to take sessions.
  const startedRef = useRef(false);
  useEffect(() => {
    if (detached || startedRef.current || !stage.enabled) return;
    startedRef.current = true;
    reconcile();
  }, [detached, stage.enabled, reconcile]);

  // ── what the windows say ───────────────────────────────────────────────────
  const claimedRef = useRef<Set<string> | null>(null);
  const helloAtRef = useRef<Map<string, number> | null>(null);
  useEffect(() => {
    bus.post({ kind: "hello" });
    const off = bus.on(m => {
      switch (m.kind) {
        case "claim": {
          clearPending(m.sessions);
          const mine = claimAtRef.current;
          const wins = m.sessions.filter(id => claimWins({ at: m.at, from: m.from }, mine?.get(id), windowId()));
          const gone = stageRef.current.releaseSessions(wins);
          if (gone.length) {
            claimedRef.current = new Set([...(claimedRef.current ?? [])].filter(id => !gone.includes(id)));
            for (const id of gone) mine?.delete(id);
          }
          refreshRegistry();
          refreshHolds();
          return;
        }
        case "focus":
          if (m.to === windowId()) { try { window.focus(); } catch { /* the browser decides */ } }
          return;
        case "hello":
          (helloAtRef.current ??= new Map()).set(m.from, Date.now());
          refreshRegistry();
          refreshHolds();
          return;
        case "leaving": {
          // A panel's own window is use-panel-windows.ts's, and holds no terminal.
          if (detached || panelKindOf(m.from)) return;
          if (m.intent !== "unload") { reconcile([m.from], m.intent); return; }
          // An unload is a reload until a `hello` from the same window says
          // it did not come back.
          const at = Date.now();
          setTimeout(() => { if ((helloAtRef.current?.get(m.from) ?? 0) < at) reconcile(); }, RELOAD_GRACE_MS);
          return;
        }
      }
    });
    const onStorage = (e: StorageEvent) => {
      if (e.key !== null && e.key !== WINDOWS_KEY && !e.key.startsWith(`${MAIN_SPLIT_KEY}.`)) return;
      refreshRegistry();
      refreshHolds();
    };
    window.addEventListener("storage", onStorage);
    const bye = () => { if (detached) bus.post({ kind: "leaving", intent: "unload" }); };
    window.addEventListener("pagehide", bye);
    // The app says whether it was a Back, which a main page made for it learns
    // here and not from the channel.
    const offClosed = detached ? undefined : desktopWindows()?.onClosed((id, intent) => {
      if (!panelKindOf(id)) reconcile([id], intent === "back" ? "back" : undefined);
    });
    return () => {
      off();
      offClosed?.();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pagehide", bye);
    };
  }, [bus, detached, stageRef, reconcile, refreshRegistry, refreshHolds, clearPending]);

  // This window's sessions, said whenever it gains some. The main window waits
  // for the first look at the other windows (it may hold sessions a window
  // took while it was away), so a stale layout never takes them back.
  const onScreen = stage.enabled ? claimedSessions(stage.split, shown).join("\n") : "";
  useEffect(() => {
    if (!stage.enabled || !armed) return;
    const now = new Set(onScreen ? onScreen.split("\n") : []);
    const gained = [...now].filter(id => !claimedRef.current?.has(id));
    claimedRef.current = now;
    if (gained.length) {
      const at = Date.now();
      const times = (claimAtRef.current ??= new Map());
      for (const id of gained) times.set(id, at);
      bus.post({ kind: "claim", sessions: gained, at });
    }
  }, [onScreen, stage.enabled, armed, bus]);

  // A detached window that starts with no layout, or an empty one, was docked or
  // abandoned while it was away (a slow reload, a port that moved): it closes and
  // docks nothing. With sessions it is registered again, whatever the registry says.
  useEffect(() => {
    if (!detached) return;
    const id = windowId();
    // A window that closes at once takes no ask with it: the one left for it
    // goes too.
    if (detachedStartup(readStored(splitKeyFor()), id) === "close") { dropWindowAsks(id); leave("close"); return; }
    // The window that moved these panes here asked for the session on show
    // (reopen-intent.ts): asked again here, once, for the pane that shows it.
    takeWindowAsks(id);
    writeRegistry(addWindow(readRegistry(), id, Date.now()));
    refreshRegistry();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // EVERY CCDECK WINDOW TAKES OUR DRAG ANYWHERE. A drag of a tab or a pane let go
  // over another ccdeck window must be a drop there, answered "move", or the
  // window it came from reads "nobody took it" and opens a new window. The
  // panes' zones answer for themselves first (they stop the event); this is
  // everywhere else, and it does nothing with the drop. Only a release outside
  // every ccdeck window leaves for a window of its own. (Esc outside the window
  // cannot be told from a release there, and opens one: a known limitation.)
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (!isOurDrag(e.dataTransfer?.types)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    };
    const drop = (e: DragEvent) => { if (isOurDrag(e.dataTransfer?.types)) e.preventDefault(); };
    document.addEventListener("dragover", over);
    document.addEventListener("drop", drop);
    return () => { document.removeEventListener("dragover", over); document.removeEventListener("drop", drop); };
  }, []);

  // ── a detached window with nothing left in it ──────────────────────────────
  const hadRef = useRef(false);
  useEffect(() => {
    if (!detached || !stage.enabled) return;
    if (onScreen) { hadRef.current = true; return; }
    if (hadRef.current) leave("close");
  }, [detached, stage.enabled, onScreen, leave]);

  // Its title is the session in focus. A terminal's title is the name it was
  // given, which another window can change.
  const titlesRevision = useTerminalTitles();
  const revision = stateRef.current.revision;
  useEffect(() => {
    if (!detached) return;
    const agents = stateRef.current.agents;
    const root = shown?.kind === "session" ? agents.get(afterClears(agents, shown.id)) : undefined;
    // A plain terminal is named as the stage names it: its device, else its folder.
    const device = shown?.kind === "launch" && shown.agent === "shell" ? terminalDevice(shown.key) : null;
    const given = shown?.kind === "launch" && shown.agent === "shell" ? terminalTitle(shown.key) : null;
    document.title = root ? sessionNames(root).title
      : shown?.kind === "launch" && shown.agent === "shell"
        ? (given ?? (device ? t("board.stage.shell.device", { device }) : t("board.stage.shell.title", { folder: folderName(shown.cwd) })))
        : "ccdeck";
  }, [detached, shown, revision, stateRef, titlesRevision]);

  // ── moving a pane out ──────────────────────────────────────────────────────
  const undo = useCallback((id: string) => {
    removeStored(splitKeyFor(id));
    dropWindowAsks(id);
    writeRegistry(removeWindow(readRegistry(), id));
    forgetWindow(id);
    refreshRegistry();
  }, [refreshRegistry]);

  const open = useCallback((tabs: readonly StageTarget[], on: StageTarget | null, place?: Place): boolean => {
    const sent = tabs.flatMap(x => heldId(x) ?? []);
    if (sent.some(isPending)) return false;
    const reg = readRegistry();
    const ids = registryIds(reg);
    if (!canOpenAnother(ids)) {
      stageRef.current.notePane(t("board.stage.moveWindowCap"));
      // A window that crashed still counts: ask who is there, so the next try is right.
      reconcile();
      return false;
    }
    const id = newWindowId(ids);
    const layout = detachedSplit(tabs, on);
    const raw = serializeSplit(layout, null, true);
    if (!raw) return false;
    // A session of another machine opens in the new window from what this one
    // knows of it (remote-panes.ts), even before that window's devices list
    // has loaded: kept now, as a press or a drop keeps it.
    for (const id of sent) if (isRemoteRowId(id)) keepRemotePane(id);
    // The layout and the registry first: the window reads its own layout the
    // moment it loads, and a window that never comes up is found by the registry.
    writeStored(splitKeyFor(id), raw);
    // Moving a session to a window of its own is opening it there: the new
    // window reopens the session on show if it finds it ended (reopen-intent.ts).
    // Never for a session of another machine: finding it ended there would start
    // a new terminal on the device, which a move does not ask for.
    const shows = layout.targets.p0;
    if (shows?.kind === "session" && !isRemoteRowId(shows.id)) askReopenInWindow(id, [terminalSessionId(stateRef.current.agents, shows.id)]);
    writeRegistry(addWindow(reg, id, Date.now()));
    refreshRegistry();
    const markSent = () => {
      const map = (pendingRef.current ??= new Map());
      const at = Date.now();
      for (const s of sent) map.set(s, at);
      setPendingTick(n => n + 1);
      setTimeout(() => setPendingTick(n => n + 1), PENDING_MS + 50);
    };
    const size = place?.size ?? DEFAULT_SIZE;
    const desktop = desktopWindows();
    if (desktop) {
      markSent();
      const failed = (why: "cap" | "failed") => {
        undo(id);
        clearPending(sent);
        stageRef.current.notePane(t(why === "cap" ? "board.stage.moveWindowCap" : "board.stage.moveWindowFailed"));
      };
      desktop.open(id, place?.at, size).then(async ok => {
        if (ok) return;
        // False is the cap in the app, or something else: the live count says which.
        const live = await desktop.list().catch(() => [] as string[]);
        failed(live.length >= MAX_DETACHED ? "cap" : "failed");
      }, () => failed("failed"));
      return true;
    }
    // Inside the press: a browser opens a pop-up only for a gesture.
    const at = place?.at ?? { x: (window.screenX ?? 0) + 60, y: (window.screenY ?? 0) + 60 };
    const features = `popup,width=${Math.round(size.width)},height=${Math.round(size.height)},left=${Math.round(at.x)},top=${Math.round(at.y)}`;
    const win = window.open(detachedUrl(id), id, features);
    if (!win) {
      undo(id);
      stageRef.current.notePane(t("board.stage.moveWindowBlocked"));
      return false;
    }
    rememberWindow(id, win);
    markSent();
    return true;
  }, [stageRef, stateRef, reconcile, refreshRegistry, undo, isPending, clearPending]);

  const detachPane = useCallback((paneId: string, place?: Place): boolean => {
    const s = stageRef.current;
    if (phone || !s.workspace) return false;
    const tabs = movableTabs(s.split, paneId, shownRef.current);
    if (!tabs) return false;
    const on = paneId === s.split.focused ? shownRef.current : s.split.targets[paneId] ?? null;
    return open(tabs, on, place);
  }, [phone, stageRef, shownRef, open]);

  const detachSession = useCallback((sessionId: string, place?: Place): boolean => {
    const s = stageRef.current;
    if (phone || !s.workspace) return false;
    const tab = targetOfHeld(sessionId);
    if (!tab || !isMovable(tab)) return false;
    return open([tab], tab, place);
  }, [phone, stageRef, open]);

  const detachFocused = useCallback((): boolean => detachPane(stageRef.current.split.focused), [detachPane, stageRef]);

  // A tab or a pane let go outside the window leaves for one of its own (Chromium
  // and the desktop app, which report where a drag ended). At the cap, the open
  // says why, once, as the menu's item does.
  const detachPaneRef = useMirroredRef(detachPane);
  const detachSessionRef = useMirroredRef(detachSession);
  useEffect(() => {
    if (phone || !canDragOut()) return;
    return onDragOut((dragged, at) => {
      // The pointer is where the window's title goes; with no point (Wayland)
      // the window manager places it.
      const place: Place | undefined = at ? { at: { x: at.x - 60, y: at.y - 16 } } : undefined;
      if (dragged.kind === "pane") detachPaneRef.current(dragged.id, place);
      else detachSessionRef.current(dragged.id, place);  // a session, or a plain terminal by its held id
    });
  }, [phone, detachPaneRef, detachSessionRef]);

  const full = !canOpenAnother(registered);
  return useMemo<Windows>(() => ({
    menuFor(paneId) {
      if (phone || !stage.workspace || !stage.enabled) return null;
      const tabs = movableTabs(stage.split, paneId, shown);
      if (!tabs || tabs.some(x => isPending(heldId(x) ?? ""))) return null;
      return { ...(full ? { reason: t("board.stage.moveWindowCap") } : null), run: () => { detachPane(paneId); } };
    },
    detachFocused,
    detachPane,
    detachSession,
    backToDeck,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [phone, stage.workspace, stage.enabled, stage.split, shown, full, detachPane, detachSession, detachFocused, backToDeck, isPending, pendingTick]);
}
