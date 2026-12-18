// Board <-> Workspace, as one frame and a crossfade (V4's motion spec).
//
// BY POINTER the browser keeps a picture of the view that was and fades it into
// the live one on Fast (View Transitions): the list, the pane and the Inspector
// are laid out at their final places and sizes before the fade starts, so none
// of them travels, and there is no frame with neither view in it. BY KEY it is
// the same update with no fade: one frame. Reduced motion keeps the pointer's
// fade, which moves nothing. A browser without View Transitions switches at
// once, which is the key's answer.
//
// THE BOARD NEVER NARROWS. Workspace gives the canvas's cell to the pane, so
// the Board's canvas used to be squeezed to the pane's width and back (the
// cards re-fitted over several frames, and the camera with them). It is pinned
// instead: on the way in, the canvas keeps the box it had (a fixed box at the
// same place and size, hidden), and on the way out it is released into the
// cell that gives the same box. The pane measures its own cell (.ws-cell).
//
// NO TRANSITION RUNS ACROSS THE SWITCH. The left column eases its width and a
// panel arrives with its own motion; across a switch they are in their final
// state at once (workspace.css, data-view-switch on the root), or the picture
// of the new view would show them travelling.
import { flushSync } from "react-dom";

/** On the root while a switch is being drawn (workspace.css). */
export const SWITCH_ATTR = "data-view-switch";
/** On the app root while the Board's canvas is held at its box. */
export const PIN_ATTR = "data-pin";

const PIN_VARS = ["--board-l", "--board-t", "--board-w", "--board-h"] as const;

/** Holds the canvas at the box it has now, for the length of Workspace. */
export function pinBoard(app: HTMLElement | null, canvas: HTMLElement | null): void {
  if (!app || !canvas) return;
  const r = canvas.getBoundingClientRect();
  if (!(r.width > 0 && r.height > 0)) return;
  app.style.setProperty("--board-l", `${r.left}px`);
  app.style.setProperty("--board-t", `${r.top}px`);
  app.style.setProperty("--board-w", `${r.width}px`);
  app.style.setProperty("--board-h", `${r.height}px`);
  app.setAttribute(PIN_ATTR, "");
}

/** Gives the canvas back to the grid. */
export function unpinBoard(app: HTMLElement | null): void {
  if (!app) return;
  app.removeAttribute(PIN_ATTR);
  for (const name of PIN_VARS) app.style.removeProperty(name);
}

/** Whether the page can keep a picture of the view that was and fade it away. */
export function canCrossfade(doc: Document = document): boolean {
  return typeof (doc as Document & { startViewTransition?: unknown }).startViewTransition === "function" && !doc.hidden;
}

let current = 0;
let pending: ReturnType<typeof setTimeout> | undefined;

/** The three promises of a view transition that runSwitch listens to. */
interface SwitchTransition {
  ready?: Promise<unknown>;
  updateCallbackDone?: Promise<unknown>;
  finished: Promise<unknown>;
}

/** Whether a view transition failed only because the browser gave the fade up. */
export function isAbortedTransition(error: unknown): boolean {
  const name = error !== null && typeof error === "object" ? (error as { name?: unknown }).name : undefined;
  return name === "AbortError" || name === "InvalidStateError";
}

function rethrowUnlessAborted(error: unknown): void {
  if (!isAbortedTransition(error)) throw error;
}

/**
 * Runs `update` (the state change that switches the view) as one frame: now,
 * rendered before it returns. By pointer the old view is faded into the new on
 * Fast when the page can; by key, or where it cannot, there is no fade.
 * Each switch owns the root's mark: an older one finishing (a view transition
 * skipped by a newer one resolves at once) never clears the newer one's.
 */
export function runSwitch(how: "pointer" | "key", update: () => void, doc: Document = document): void {
  const root = doc.documentElement;
  const mine = ++current;
  if (pending !== undefined) { clearTimeout(pending); pending = undefined; }
  root.setAttribute(SWITCH_ATTR, "");
  const clear = () => { if (mine === current) root.removeAttribute(SWITCH_ATTR); };
  if (how === "pointer" && canCrossfade(doc)) {
    const start = (doc as Document & { startViewTransition: (cb: () => void) => SwitchTransition }).startViewTransition;
    const transition = start.call(doc, () => { flushSync(update); });
    // A fade the browser gives up on (the window hid or lost its size mid-way,
    // a newer switch skipped it) rejects `ready` and `updateCallbackDone` with
    // "Transition was aborted because of invalid state", or an AbortError. The
    // view has switched all the same; only the fade is lost, so that is not an
    // error to report. `ready` fails whenever the fade does, so it is never
    // news on its own; a switch that failed in itself still is, through
    // `updateCallbackDone`.
    transition.ready?.catch(() => {});
    transition.updateCallbackDone?.catch(rethrowUnlessAborted);
    transition.finished.then(clear, clear);
    return;
  }
  flushSync(update);
  // The effects that follow the commit (the list taking the column) have run
  // by now; the mark is kept a beat for the frames they land in.
  pending = setTimeout(() => { pending = undefined; clear(); }, 60);
}
