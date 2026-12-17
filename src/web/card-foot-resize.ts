// An agent card measures its foot again when the foot or its clock changes
// width (AgentNode.tsx, "THE FOOT STAYS ONE LINE").
//
// The change of state is flushed before paint, so the card never shows a foot
// cut at its edge for a frame.
import { useEffect, type RefObject } from "react";
import { flushSync } from "react-dom";

/** What changed: the foot's width before and after, and whether the clock's
 *  width moved too. */
export interface FootChange { from: number; to: number; clockMoved: boolean }

/** Calls `resized` when the foot (or the clock inside it) changes width.
 *  `resized` is read once, at mount: give it state setters only, which React
 *  keeps the same for the card's whole life. */
export function useFootResize(
  foot: RefObject<HTMLElement | null>,
  clock: RefObject<HTMLElement | null>,
  resized: (change: FootChange) => void,
): void {
  useEffect(() => {
    const el = foot.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    let clockWidth = clock.current?.offsetWidth ?? 0;
    const ro = new ResizeObserver(() => {
      const to = el.clientWidth;
      const now = clock.current?.offsetWidth ?? 0;
      const from = width;
      width = to;
      const clockMoved = now !== clockWidth;
      clockWidth = now;
      if (to === from && !clockMoved) return;
      flushSync(() => resized({ from, to, clockMoved }));
    });
    ro.observe(el);
    if (clock.current) ro.observe(clock.current);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
