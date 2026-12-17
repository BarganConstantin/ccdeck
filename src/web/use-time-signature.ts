// Render when what a clock PRINTS changes, not when the clock beats.
//
// A component that shows "12s" or "5m ago" used to re-render on every beat of
// the board's clock whether or not the words had moved. This hook asks, once
// a second (use-now.ts, one shared timer), for a string made of exactly the
// time-dependent words the component draws, and re-renders only when that
// string is different from the last. A row that says "5m" renders once a
// minute; a row that says "12s" renders each second; a deck with nothing
// moving renders nothing.
//
// The component reads `Date.now()` itself when it renders. useSyncExternalStore
// compares the strings by value, so an unchanged signature is no render at all.
import { useCallback, useRef, useSyncExternalStore } from "react";
import { subscribeNow } from "./use-now";

export function useTimeSignature(compute: (now: number) => string, intervalMs = 1000): string {
  const latest = useRef(compute);
  latest.current = compute;
  const subscribe = useCallback((listener: () => void) => subscribeNow(intervalMs, listener), [intervalMs]);
  const snapshot = useCallback(() => latest.current(Date.now()), []);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * The time a component should draw with, for one that is handed the board's
 * `now` AND renders on its own signature. A render the parent caused uses the
 * parent's time (so a draw is repeatable from its props); a render only the
 * signature caused has none that is newer than the last, so it reads the clock.
 */
export function useRenderNow(signature: string, handed: number | undefined): number {
  const seen = useRef<{ signature: string; handed: number | undefined; now: number } | null>(null);
  const prev = seen.current;
  let now: number;
  if (prev === null || prev.handed !== handed) now = handed ?? Date.now();
  else if (prev.signature !== signature) now = Date.now();
  else now = prev.now;
  seen.current = { signature, handed, now };
  return now;
}
