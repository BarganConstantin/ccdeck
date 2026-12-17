// An agent card measures its foot again when the foot or its clock changes
// width (AgentNode.tsx, "THE FOOT STAYS ONE LINE").
//
// The change of state is flushed before paint, so the card never shows a foot
// cut at its edge for a frame.
//
// ONE OBSERVER FOR EVERY CARD, ONE FLUSH FOR EVERY RESIZE (#185). Each card had
// an observer of its own, and each observer flushed on its own: a theme change,
// a drag or a burst of events resizes every card on the board at once, and the
// board paid one commit per card in a single task. Measured on a board of 60
// sessions in the browser: about 660 commits in one task, where 9 sessions
// made 17. React gives up after 50 commits in a row that each leave a
// synchronous update behind, so the count growing with the board was the risk.
// Now every card shares one observer, whose callback reads every card that
// changed and flushes them all together: one commit, at any board size.
import { useEffect, type RefObject } from "react";
import { flushSync } from "react-dom";

/** What changed: the foot's width before and after, and whether the clock's
 *  width moved too. */
export interface FootChange { from: number; to: number; clockMoved: boolean }

/** Reads one card's widths and queues its change of state, if any. */
type Watch = () => void;

const watched = new Map<Element, Watch>();
let shared: ResizeObserver | null = null;

function observer(): ResizeObserver | null {
  if (shared) return shared;
  if (typeof ResizeObserver === "undefined") return null;
  shared = new ResizeObserver(entries => {
    // A card can be named twice (its foot and its clock); it reads once.
    const due = new Set<Watch>();
    for (const entry of entries) {
      const watch = watched.get(entry.target);
      if (watch) due.add(watch);
    }
    if (due.size === 0) return;
    // Every card reads its widths before any of them renders, and the state
    // they queue goes out in one commit.
    flushSync(() => { for (const watch of due) watch(); });
  });
  return shared;
}

function watch(elements: Element[], w: Watch): () => void {
  const ro = observer();
  if (!ro) return () => {};
  for (const el of elements) { watched.set(el, w); ro.observe(el); }
  return () => {
    for (const el of elements) {
      if (watched.get(el) !== w) continue;
      watched.delete(el);
      ro.unobserve(el);
    }
    // The last card off the board lets the observer go.
    if (watched.size === 0 && shared === ro) { ro.disconnect(); shared = null; }
  };
}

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
    if (!el) return;
    let width = el.clientWidth;
    let clockWidth = clock.current?.offsetWidth ?? 0;
    const time = clock.current;
    return watch(time ? [el, time] : [el], () => {
      const to = el.clientWidth;
      const now = clock.current?.offsetWidth ?? 0;
      const from = width;
      width = to;
      const clockMoved = now !== clockWidth;
      clockWidth = now;
      if (to === from && !clockMoved) return;
      resized({ from, to, clockMoved });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
