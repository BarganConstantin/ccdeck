// Terminal panes coming back with the page, one at a time.
//
// While the page is hidden a pane parses nothing (use-terminal-session.ts holds
// what the deck sends), and after a long absence it has let go of its WebGL
// renderer. When the page is shown again each pane has some catching up to do:
// write what it held, take its renderer back. Done by every pane in the same
// instant, that catching up was one long stall right when somebody started to
// type. Here each pane takes its turn on its own frame, the one with the
// keyboard first, so the first key after a return waits behind one pane's work
// at most, and every turn after it is a separate task the page can answer
// input between.

interface Turn {
  /** Whether this pane goes before the others: it has the keyboard. */
  first: () => boolean;
  run: () => void;
}

const turns: Turn[] = [];
let pending: { cancel(): void } | null = null;

const later = (fn: () => void): { cancel(): void } => {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(fn);
    return { cancel: () => cancelAnimationFrame(id) };
  }
  const id = setTimeout(fn, 16);
  return { cancel: () => clearTimeout(id) };
};

function next() {
  pending = null;
  const at = turns.findIndex(t => {
    try { return t.first(); } catch { return false; }
  });
  const [turn] = turns.splice(Math.max(0, at), 1);
  if (turns.length) pending = later(next);
  // One pane failing leaves the rest to come back.
  try { turn?.run(); } catch { /* reported by the pane's own paths */ }
}

/** `run` on a frame of its own, after the panes already waiting, unless
 *  `first` says this pane has the keyboard. The returned function takes the
 *  turn back, when it has not run yet. */
export function paneTurn(first: () => boolean, run: () => void): () => void {
  const turn: Turn = { first, run };
  turns.push(turn);
  if (!pending) pending = later(next);
  return () => {
    const at = turns.indexOf(turn);
    if (at >= 0) turns.splice(at, 1);
    if (!turns.length && pending) { pending.cancel(); pending = null; }
  };
}

/** Panes still waiting for their turn. For tests. */
export function paneTurnsWaiting(): number {
  return turns.length;
}
