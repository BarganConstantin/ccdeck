// The panel window's side of an integration panel in a window of its own
// (panel-windows.ts, use-panel-windows.ts for the main window's).
//
// It says `hello` as it loads and `leaving` as it goes, answers every census
// (window-channel.ts does that for every window), and comes forward when the
// main window asks. It hears from the main window whether a session can start
// there, and asks it to: a session opens in the main window's Workspace, never
// here. An ask made while no main window is listening (the desktop app's main
// window closed to the tray) waits until one says it is there.
//
// In a browser it heeds only the tab that opened it (window-role.ts samePair):
// every message this page says carries that tab's token, and a `host` from
// another tab is not its main window's.
import { useCallback, useEffect, useRef, useState } from "react";
import { desktopWindows } from "./desktop-windows";
import { mainAnswers, rememberPlace, type PanelAsk } from "./panel-windows";
import { windowBus } from "./window-channel";
import { focusWindow } from "./window-holds";
import { panelOpener, samePair, windowId } from "./window-role";

/** How long an ask waits for a main window to say it is there. */
export const ASK_WAIT_MS = 15_000;

/** What a panel window knows of the main window before it has heard from it. */
const NO_MAIN: { here: boolean; canStart: boolean } = { here: false, canStart: false };

export interface PanelWindowLink {
  /** The main window is there and can start a session now. */
  canStart: boolean;
  /** Ask the main window, and bring it forward. */
  ask(ask: PanelAsk): void;
  /** Close this window: "back" opens the panel in the main window. */
  leave(intent: "back" | "close"): void;
}

export function usePanelWindow(kind: string): PanelWindowLink {
  const bus = windowBus();
  const [canStart, setCanStart] = useState(false);
  // What the main window last said of itself.
  const mainRef = useRef(NO_MAIN);
  /** Whether the main window can do `ask` now. */
  const answers = useCallback((a: PanelAsk) => mainAnswers(mainRef.current, a), []);
  const pendingRef = useRef<{ ask: PanelAsk; at: number } | null>(null);

  const send = useCallback((ask: PanelAsk) => bus.post({ kind: "ask", to: "main", ask }), [bus]);

  useEffect(() => {
    bus.post({ kind: "hello" });
    const off = bus.on(m => {
      if (!samePair(panelOpener(), m.tab, desktopWindows() !== null)) return;
      if (m.kind === "focus" && m.to === windowId()) { try { window.focus(); } catch { /* the browser decides */ } return; }
      if (m.from !== "main" || m.kind !== "host") return;
      mainRef.current = { here: m.here, canStart: m.canStart };
      setCanStart(m.canStart);
      const pending = pendingRef.current;
      if (pending && answers(pending.ask)) {
        pendingRef.current = null;
        if (Date.now() - pending.at < ASK_WAIT_MS) send(pending.ask);
      }
    });
    const bye = () => bus.post({ kind: "leaving", intent: "unload" });
    window.addEventListener("pagehide", bye);
    return () => { off(); window.removeEventListener("pagehide", bye); };
  }, [bus, send, answers]);

  // A browser remembers where this window was, for the next time it opens
  // (the desktop app keeps its own windows' places).
  useEffect(() => {
    if (desktopWindows()) return;
    const keep = () => {
      try {
        rememberPlace(kind, { x: window.screenX, y: window.screenY, width: window.innerWidth, height: window.innerHeight });
      } catch { /* a window that cannot say where it is keeps nothing */ }
    };
    let timer: number | null = null;
    const later = () => { if (timer !== null) window.clearTimeout(timer); timer = window.setTimeout(keep, 400); };
    window.addEventListener("resize", later);
    window.addEventListener("pagehide", keep);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener("resize", later);
      window.removeEventListener("pagehide", keep);
    };
  }, [kind]);

  const ask = useCallback((a: PanelAsk) => {
    focusWindow("main");
    if (answers(a)) send(a);
    else pendingRef.current = { ask: a, at: Date.now() };
  }, [send, answers]);

  const leave = useCallback((intent: "back" | "close") => {
    // Said on the channel as well as to the app, as a detached window does:
    // the app's own close callback reaches only the desktop's main page.
    bus.post({ kind: "leaving", intent });
    const desktop = desktopWindows();
    if (desktop) { void desktop.close(intent).catch(() => {}); return; }
    try { window.close(); } catch { /* refused below */ }
    // A tab somebody opened at this address by hand cannot be closed by the
    // page: it becomes the deck instead.
    window.setTimeout(() => { if (!window.closed) window.location.replace(`${window.location.origin}/`); }, 300);
  }, [bus]);

  return { canStart, ask, leave };
}
