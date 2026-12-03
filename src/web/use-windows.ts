// The deck's windows, from this page's side (internal #207): a Workspace pane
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
import { t } from "./i18n";
import { sessionNames } from "./rail-row-copy";
import type { GraphState } from "./reducer";
import { claimedSessions, detachedSplit, isMovable, movableTabs } from "./split-windows";
import type { ShellState, StageTarget } from "./stage-shell";
import { canDragOut, onDragOut } from "./split-drag";
import { removeStored, writeStored } from "./storage";
import { useMirroredRef } from "./use-mirrored-ref";
import { RELOAD_GRACE_MS, windowBus, type LeaveIntent } from "./window-channel";
import { canOpenAnother, deadWindows, heldBy, takeWindows } from "./window-dock";
import { computeHolds, forgetWindow, rememberWindow, setHolds } from "./window-holds";
import {
  MAIN_SPLIT_KEY, WINDOWS_KEY, addWindow, detachedUrl, isDetachedWindow, newWindowId, readRegistry, registryIds, removeWindow, splitKeyFor,
  windowId, writeRegistry,
} from "./window-role";
import { serializeSplit, type SplitState } from "./workspace-split";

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
  /** A whole pane, or one of its tabs (a session), to a new window. */
  detachPane(paneId: string, place?: Place): boolean;
  detachSession(sessionId: string, place?: Place): boolean;
  /** A detached window: every terminal back to the main window. */
  backToDeck(): void;
}

const DEFAULT_SIZE = { width: 900, height: 640 };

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
          const gone = stageRef.current.releaseSessions(m.sessions);
          if (gone.length) claimedRef.current = new Set([...(claimedRef.current ?? [])].filter(id => !gone.includes(id)));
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
          if (detached) return;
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
    const offClosed = detached ? undefined : desktopWindows()?.onClosed(id => reconcile([id]));
    return () => {
      off();
      offClosed?.();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pagehide", bye);
    };
  }, [bus, detached, stageRef, reconcile, refreshRegistry, refreshHolds]);

  // This window's sessions, said whenever it gains some. The main window waits
  // for the first look at the other windows (it may hold sessions a window
  // took while it was away), so a stale layout never takes them back.
  const onScreen = stage.enabled ? claimedSessions(stage.split, shown).join("\n") : "";
  useEffect(() => {
    if (!stage.enabled || !armed) return;
    const now = new Set(onScreen ? onScreen.split("\n") : []);
    const gained = [...now].filter(id => !claimedRef.current?.has(id));
    claimedRef.current = now;
    if (gained.length) bus.post({ kind: "claim", sessions: gained });
  }, [onScreen, stage.enabled, armed, bus]);

  // ── a detached window with nothing left in it ──────────────────────────────
  const hadRef = useRef(false);
  useEffect(() => {
    if (!detached || !stage.enabled) return;
    if (onScreen) { hadRef.current = true; return; }
    if (hadRef.current) leave("close");
  }, [detached, stage.enabled, onScreen, leave]);

  // Its title is the session in focus.
  const revision = stateRef.current.revision;
  useEffect(() => {
    if (!detached) return;
    const agents = stateRef.current.agents;
    const root = shown?.kind === "session" ? agents.get(afterClears(agents, shown.id)) : undefined;
    document.title = root ? sessionNames(root).title : "ccdeck";
  }, [detached, shown, revision, stateRef]);

  // ── moving a pane out ──────────────────────────────────────────────────────
  const undo = useCallback((id: string) => {
    removeStored(splitKeyFor(id));
    writeRegistry(removeWindow(readRegistry(), id));
    forgetWindow(id);
    refreshRegistry();
  }, [refreshRegistry]);

  const open = useCallback((tabs: readonly StageTarget[], on: StageTarget | null, place?: Place): boolean => {
    const reg = readRegistry();
    const ids = registryIds(reg);
    if (!canOpenAnother(ids)) {
      stageRef.current.notePane(t("board.stage.moveWindowCap"));
      // A window that crashed still counts: ask who is there, so the next try is right.
      reconcile();
      return false;
    }
    const id = newWindowId(ids);
    const raw = serializeSplit(detachedSplit(tabs, on), null, true);
    if (!raw) return false;
    // The layout and the registry first: the window reads its own layout the
    // moment it loads, and a window that never comes up is found by the registry.
    writeStored(splitKeyFor(id), raw);
    writeRegistry(addWindow(reg, id, Date.now()));
    refreshRegistry();
    const size = place?.size ?? DEFAULT_SIZE;
    const desktop = desktopWindows();
    if (desktop) {
      desktop.open(id, place?.at, size).then(ok => {
        if (ok) return;
        undo(id);
        stageRef.current.notePane(t("board.stage.moveWindowCap"));
      }, () => undo(id));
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
    return true;
  }, [stageRef, reconcile, refreshRegistry, undo]);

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
    const tab: StageTarget = { kind: "session", id: sessionId };
    if (!isMovable(tab)) return false;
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
      // The pointer is where the window's title goes.
      const place: Place = { at: { x: at.x - 60, y: at.y - 16 } };
      if (dragged.kind === "pane") detachPaneRef.current(dragged.id, place);
      else detachSessionRef.current(dragged.id, place);
    });
  }, [phone, detachPaneRef, detachSessionRef]);

  const full = !canOpenAnother(registered);
  return useMemo<Windows>(() => ({
    menuFor(paneId) {
      if (phone || !stage.workspace || !stage.enabled) return null;
      if (!movableTabs(stage.split, paneId, shown)) return null;
      return { ...(full ? { reason: t("board.stage.moveWindowCap") } : null), run: () => { detachPane(paneId); } };
    },
    detachFocused,
    detachPane,
    detachSession,
    backToDeck,
  }), [phone, stage.workspace, stage.enabled, stage.split, shown, full, detachPane, detachSession, detachFocused, backToDeck]);
}
