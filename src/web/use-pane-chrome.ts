// The chrome drawn over the board's pane, measured when it changes rather than
// after every render.
//
// SessionClusters renders on every camera frame and on every render above it,
// one per live event. It used to read the pane and every PANE_CHROME element's
// box after each of those renders, before paint: a forced style and layout
// pass per render, paid in full by every `:has()` rule on the page, while the
// chrome it read had almost never moved.
//
// The chrome moves for a handful of reasons, and each one is watched:
//   - the pane changes size (the store's width and height, passed in);
//   - an element appears or goes (the filter bar, Undo, a panel opened or
//     closed): after a render the elements are listed, which reads no layout,
//     and a different list is measured again;
//   - an element changes size (a panel resized, the minimap shown): a
//     ResizeObserver on each one;
//   - an element changes place (a panel dragged, docked or moved to another
//     edge, the minimap to the other corner): those writes are attributes —
//     its inline style, its class, its data-place / data-dock — so a
//     MutationObserver on each one's attributes.
// Whatever asks, the measure runs once, in the next frame, and a measure that
// has not changed is the same state, so it costs no render.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { PANE_CHROME, paneChrome, sameBoxes, type PaneBox } from "./cluster-label-room";

/** Whether two lists hold the same elements in the same order. */
export function sameElements(a: readonly Element[], b: readonly Element[]): boolean {
  return a.length === b.length && a.every((el, i) => el === b[i]);
}

const idle = (): void => {};

/**
 * The chrome over the pane that `layerRef`'s parent is, in pane px.
 * `width` and `height` are the pane's size as React Flow measured it.
 */
export function usePaneChrome(layerRef: RefObject<HTMLElement | null>, width: number, height: number): PaneBox[] {
  const [chrome, setChrome] = useState<PaneBox[]>([]);
  const seen = useRef<Element[]>([]);
  const frame = useRef(0);
  const watch = useRef<{ resize: ResizeObserver | null; attrs: MutationObserver | null } | null>(null);

  // One measure in the next frame, however many things asked for it.
  const soon = useRef(idle);
  soon.current = () => {
    if (frame.current || typeof requestAnimationFrame !== "function") return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const host = layerRef.current?.parentElement;
      if (!host) return;
      const next = paneChrome(host);
      setChrome(prev => (sameBoxes(prev, next) ? prev : next));
    });
  };

  // Made on first use: the listing below is a layout effect, and runs before
  // any passive effect of the same mount would.
  const observers = () => {
    if (watch.current) return watch.current;
    const ask = () => soon.current();
    watch.current = {
      resize: typeof ResizeObserver === "function" ? new ResizeObserver(ask) : null,
      attrs: typeof MutationObserver === "function" ? new MutationObserver(ask) : null,
    };
    return watch.current;
  };
  useEffect(() => () => {
    watch.current?.resize?.disconnect();
    watch.current?.attrs?.disconnect();
    watch.current = null;
    seen.current = [];
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
  }, []);

  // After every render: which chrome is there. Listing reads no layout; only a
  // different list is watched again and measured.
  useLayoutEffect(() => {
    const host = layerRef.current?.parentElement;
    if (!host) return;
    const now = Array.from(host.ownerDocument.querySelectorAll(PANE_CHROME));
    if (sameElements(now, seen.current)) return;
    seen.current = now;
    const w = observers();
    w.resize?.disconnect();
    w.attrs?.disconnect();
    for (const el of now) {
      w.resize?.observe(el);
      w.attrs?.observe(el, { attributes: true, attributeFilter: ["style", "class", "data-place", "data-dock", "hidden"] });
    }
    soon.current();
  });

  // The pane's own size.
  useEffect(() => { soon.current(); }, [width, height]);

  return chrome;
}
