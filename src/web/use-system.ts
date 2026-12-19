// The machine panel's poll of /api/system: one reading per server sample,
// only while the panel is open, and none while the tab is hidden.
//
// Lifted out of MachinePanel.tsx unchanged. The panel mounts only while it is
// open, so this polls only then — the server samples on its own timers and
// keeps the history, and nothing is lost by stopping.
import { useEffect, useRef, useState } from "react";

import type { Snapshot } from "./machine-snapshot";
import { onPageReturn, RETURN_ORDER } from "./page-return";

/** Matches the server's CPU cadence, so the panel advances one reading per poll
 *  rather than redrawing the same frame or skipping one. */
const POLL_MS = 3_000;

/**
 * Poll /api/system on our own timer, and stop while the tab is hidden.
 *
 * A background tab has nobody looking at it, and browsers throttle its timers
 * to once a minute anyway — which would leave the sparkline full of holes on
 * return. Dropping the poll and refetching on the way back gives a clean read
 * instead of a ragged one.
 */
export function useSystem(): Snapshot | null {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const res = await fetch("/api/system");
        if (!res.ok) return;
        const data = await res.json();
        if (alive && data?.ok) setSnap(data);
      } catch { /* the deck is down; the connection pill already says so */ }
    };
    const start = () => {
      if (timer.current != null) return;
      load();
      timer.current = window.setInterval(load, POLL_MS);
    };
    const stop = () => {
      if (timer.current == null) return;
      window.clearInterval(timer.current);
      timer.current = null;
    };
    // Coming back deserves a reading now, not on the next tick. `start()` is a
    // no-op while the interval is alive, so without this explicit load a tab
    // that regained focus showed its last pre-hidden value for up to POLL_MS.
    const onHide = () => { if (document.visibilityState === "hidden") stop(); };
    const back = () => {
      if (timer.current == null) timer.current = window.setInterval(load, POLL_MS);
      load();
    };
    start();
    document.addEventListener("visibilitychange", onHide);
    const unreturn = onPageReturn(back, { order: RETURN_ORDER.system, afterHidden: true });
    return () => {
      alive = false;
      stop();
      document.removeEventListener("visibilitychange", onHide);
      unreturn();
    };
  }, []);

  return snap;
}
