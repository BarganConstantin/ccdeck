// The main window's side of an integration panel in a window of its own
// (panel-windows.ts): which panels are out, moving one out, bringing its
// window forward, taking it back, and doing what the panel windows ask.
//
// THE WINDOWS ARE THE TERMINAL TEAR-OFF'S. In the desktop app a panel's window
// is one of `ccdeckWindows`' (desktop-windows.ts), opened with the id
// `p-<kind>`, which the app keeps beside the detached terminal windows,
// remembers the place of per panel and opens again after a restart. In a
// browser it is a pop-up named `p-<kind>`. Either way the page in it is the
// deck at `/#panel=<kind>` and speaks on the windows' channel.
//
// WHO IS OUT is asked, not assumed, as use-windows.ts asks who is there: a
// census at load (both kinds of window answer it), a `hello` from a panel
// window that loads, and its `leaving`. Closed with Back it is opened here; a
// plain close gives it back quietly, and its door opens the modal again.
//
// ONE TAB EACH. In a browser every tab at `/` is a main window; a pop-up
// carries the token of the tab that opened it, and a tab heeds only the panel
// windows of its own token (window-role.ts samePair): another tab never
// counts them out, never starts their sessions, never opens their Back.
//
// The rules are createPanelWindows, with the browser and the app handed in,
// so the suite drives them without a page; usePanelWindows wires them to one.
import { useEffect, useMemo, useRef, useState } from "react";
import { desktopWindows, type CcdeckWindows } from "./desktop-windows";
import { t } from "./i18n";
import { kindsOut, PANEL_WINDOW_SIZE, popupFeatures, rememberedPlace, type PanelAsk, type PanelPlace, type RememberedPlace } from "./panel-windows";
import { useMirroredRef } from "./use-mirrored-ref";
import { RELOAD_GRACE_MS, windowBus, type Say, type WindowMessage } from "./window-channel";
import { focusWindow, forgetWindow, rememberWindow } from "./window-holds";
import { isDetachedWindow, mainTab, panelKindOf, panelUrl, panelWindowId, samePair } from "./window-role";

/** How long a failed move says why. */
export const NOTE_MS = 6000;

/** What the rules need of the page: the channel, the app or the browser. */
export interface PanelWindowsIo {
  post(say: Say): void;
  desktop(): CcdeckWindows | null;
  /** A browser's pop-up, opened inside the press; null when it was blocked. */
  popup(url: string, name: string, features: string): { closed: boolean; focus(): void } | null;
  remembered(kind: string): RememberedPlace | null;
  /** This window's place on the screen, for a pop-up opened beside it. */
  screen(): { screenX?: number; screenY?: number };
  /** Keep a pop-up's handle, to bring it forward later; forget it. */
  keep(id: string, win: { closed: boolean; focus(): void }): void;
  forget(id: string): void;
  /** Bring a window forward by the channel (a browser) when there is no handle. */
  raise(id: string): void;
  /** This window to the front: a Back, an ask. */
  raiseSelf(): void;
  later(fn: () => void, ms: number): void;
  now(): number;
  /** This main tab's token (window-role.ts mainTab). */
  tab(): string;
}

/** What the rules tell the page. */
export interface PanelWindowsEvents {
  changed(out: ReadonlySet<string>): void;
  /** Back to ccdeck from a panel's window, or a door pressed for one that is gone. */
  openHere(kind: string): void;
  ask(ask: PanelAsk): void;
  note(text: string): void;
}

export interface PanelWindowsCore {
  /** Whether a message (or a census answer) is from a panel window of this
   *  tab's, or not from a panel window at all. */
  owns(m: { from: string; tab?: string }): boolean;
  isOut(kind: string): boolean;
  out(): ReadonlySet<string>;
  /** Say whether a session can start here (on change, and to each new panel window). */
  host(canStart: boolean): void;
  /** This window is going: the panel windows keep what they ask. */
  bye(): void;
  /** Who answered a census. */
  census(ids: Iterable<string>): void;
  hear(m: WindowMessage): void;
  /** The app says one of its windows closed. */
  closed(id: string, intent?: "back" | "close"): void;
  moveOut(kind: string, place?: PanelPlace): void;
  focus(kind: string): void;
}

export function createPanelWindows(io: PanelWindowsIo, events: PanelWindowsEvents): PanelWindowsCore {
  let out: ReadonlySet<string> = new Set();
  let canStart = false;
  const helloAt = new Map<string, number>();
  // Each move out of a panel, counted per window: an unload heard before it
  // is the window that left, never the one opened since.
  const opened = new Map<string, number>();
  // The pop-ups this page opened, to tell one closed under it.
  const popups = new Map<string, { closed: boolean }>();
  const owns = (m: { from: string; tab?: string }) => !panelKindOf(m.from) || samePair(m.tab, io.tab(), io.desktop() !== null);
  const moved = (kind: string) => {
    const id = panelWindowId(kind);
    opened.set(id, (opened.get(id) ?? 0) + 1);
    add(kind);
  };
  const change = (fn: (s: Set<string>) => void) => {
    const next = new Set(out);
    fn(next);
    if (next.size === out.size && [...next].every(k => out.has(k))) return;
    out = next;
    events.changed(out);
  };
  const add = (kind: string) => change(s => { s.add(kind); });
  const drop = (kind: string) => {
    io.forget(panelWindowId(kind));
    popups.delete(panelWindowId(kind));
    change(s => { s.delete(kind); });
  };
  const back = (kind: string) => {
    drop(kind);
    events.openHere(kind);
    io.raiseSelf();
  };
  const sayHost = () => io.post({ kind: "host", here: true, canStart });
  return {
    owns,
    isOut: kind => out.has(kind),
    out: () => out,
    host(next) { canStart = next; sayHost(); },
    bye() { io.post({ kind: "host", here: false, canStart: false }); },
    census(ids) {
      const found = kindsOut(ids, panelKindOf);
      if (found.size) change(s => { for (const k of found) s.add(k); });
    },
    hear(m) {
      const kind = panelKindOf(m.from);
      if (!kind || !owns(m)) return;
      switch (m.kind) {
        case "hello":
          helloAt.set(m.from, io.now());
          add(kind);
          sayHost();
          return;
        case "leaving": {
          if (m.intent === "back") { back(kind); return; }
          if (m.intent === "close") { drop(kind); return; }
          // An unload is a reload until a `hello` from the same window says
          // it did not come back, unless the panel has moved out again since.
          const at = io.now();
          const generation = opened.get(m.from) ?? 0;
          io.later(() => {
            if ((opened.get(m.from) ?? 0) === generation && (helloAt.get(m.from) ?? -1) < at) drop(kind);
          }, RELOAD_GRACE_MS);
          return;
        }
        case "ask":
          if (m.to !== "main") return;
          events.ask(m.ask);
          io.raiseSelf();
          return;
      }
    },
    closed(id, intent) {
      const kind = panelKindOf(id);
      if (!kind) return;
      if (intent === "back") back(kind); else drop(kind);
    },
    moveOut(kind, place) {
      const id = panelWindowId(kind);
      const desktop = io.desktop();
      if (desktop) {
        // The app remembers each panel's place and size; this size is for a
        // panel it has never shown.
        desktop.open(id, place?.at, place?.size ?? PANEL_WINDOW_SIZE).then(
          ok => { if (ok) moved(kind); else events.note(t("board.stage.moveWindowFailed")); },
          () => events.note(t("board.stage.moveWindowFailed")),
        );
        return;
      }
      // Inside the press: a browser opens a pop-up only for a gesture.
      const win = io.popup(panelUrl(kind, undefined, io.tab()), id, popupFeatures(place, io.remembered(kind), io.screen()));
      if (!win) { events.note(t("board.stage.moveWindowBlocked")); return; }
      io.keep(id, win);
      popups.set(id, win);
      moved(kind);
    },
    focus(kind) {
      const id = panelWindowId(kind);
      const gone = () => { drop(kind); events.openHere(kind); };
      const desktop = io.desktop();
      if (desktop) { desktop.focus(id).then(ok => { if (!ok) gone(); }, gone); return; }
      // A pop-up closed under this page (killed, or its unload never heard).
      if (popups.get(id)?.closed) { gone(); return; }
      io.raise(id);
    },
  };
}

const pageIo: PanelWindowsIo = {
  post: say => windowBus().post(say),
  desktop: desktopWindows,
  popup: (url, name, features) => window.open(url, name, features),
  remembered: kind => rememberedPlace(kind),
  screen: () => window,
  keep: rememberWindow,
  forget: forgetWindow,
  raise: focusWindow,
  raiseSelf: () => { try { window.focus(); } catch { /* the app brings its own window forward */ } },
  later: (fn, ms) => { setTimeout(fn, ms); },
  now: () => Date.now(),
  tab: () => mainTab(),
};

export interface PanelWindowsDeps {
  /** Whether a panel may move out from here: not on a phone. */
  enabled: boolean;
  /** Whether this window can start a session now, as the panel windows hear it. */
  canStart: boolean;
  /** Back to ccdeck from a panel's window: the panel opens here. */
  openHere(kind: string): void;
  /** What a panel window asks of the main window. */
  onAsk(ask: PanelAsk): void;
}

export interface PanelWindows {
  /** A panel may move out from this window. */
  enabled: boolean;
  /** The kinds in a window of their own. */
  out: ReadonlySet<string>;
  isOut(kind: string): boolean;
  /** The panel to a window of its own; the modal closes once it is there. */
  moveOut(kind: string, place?: PanelPlace): void;
  /** Bring a panel's window forward; one that is gone opens here instead. */
  focus(kind: string): void;
  /** Why the last move did not happen, for a few seconds; else null. */
  note: string | null;
}

export function usePanelWindows({ enabled, canStart, openHere, onAsk }: PanelWindowsDeps): PanelWindows {
  // A detached terminal window is App too, with its chrome out of sight: it
  // has no doors and hears nothing of the panels. Only the main window does.
  const main = !isDetachedWindow();
  const openHereRef = useMirroredRef(openHere);
  const onAskRef = useMirroredRef(onAsk);
  const [out, setOut] = useState<ReadonlySet<string>>(() => new Set());
  const [note, setNote] = useState<string | null>(null);
  const coreRef = useRef<PanelWindowsCore | null>(null);
  coreRef.current ??= createPanelWindows(pageIo, {
    changed: setOut,
    openHere: kind => openHereRef.current(kind),
    ask: ask => onAskRef.current(ask),
    note: setNote,
  });
  const core = coreRef.current;

  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);

  useEffect(() => { if (main) core.host(canStart); }, [main, core, canStart]);

  useEffect(() => {
    if (!main) return;
    let live = true;
    const bus = windowBus();
    // Who is out already: a reload of this page, or windows the app restored.
    void bus.census(undefined, undefined, core.owns).then(ids => { if (live) core.census(ids); });
    const off = bus.on(m => core.hear(m));
    const offClosed = desktopWindows()?.onClosed((id, intent) => core.closed(id, intent));
    const bye = () => core.bye();
    window.addEventListener("pagehide", bye);
    return () => {
      live = false;
      off();
      offClosed?.();
      window.removeEventListener("pagehide", bye);
    };
  }, [main, core]);

  return useMemo(() => ({
    enabled: main && enabled,
    out,
    isOut: core.isOut,
    moveOut: (kind: string, place?: PanelPlace) => { if (main && enabled) core.moveOut(kind, place); },
    focus: core.focus,
    note,
  }), [main, enabled, out, core, note]);
}
