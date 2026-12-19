// Endless motion holds still while nobody is looking at this window.
//
// The Board's flowing edges, the tool bursts and the navigator's marching
// lines are CSS animations that never end, and most of them repaint on every
// frame. A browser already stops drawing a hidden tab, but a window that is
// on screen and merely not in front — the deck on a second monitor, a
// terminal torn off into its own window, the main window behind the editor —
// keeps painting all of them for nobody. Each window holds its own loops
// still from the moment it is not being looked at (presence.ts says what that
// means) and lets them go on, from where they stood, the moment it is.
//
// Only loops. An animation with an end is left alone: some of them are
// awaited (a card landing, a run finishing), and a paused one would never
// finish. A loop that was already paused by its own component is left alone
// too, and so is one that its own component resumed or removed meanwhile.
import { tabLooking } from "./presence";

/** How long the window has to stay out of sight before its loops hold
 *  still. Switching windows passes through a blur for an instant, and a
 *  click into an embedded frame blurs this window before focus lands
 *  inside it; neither should stop anything. */
export const IDLE_SETTLE_MS = 300;

/** How often, while nobody is looking, the window looks again for loops that
 *  started after it went still. A CSS loop says when it starts (animationstart)
 *  and is held at once; this round is for the ones started from script, which
 *  say nothing. */
export const IDLE_RESCAN_MS = 2_000;

type Timer = ReturnType<typeof setTimeout>;

export interface IdleMotionDoc {
  visibilityState: string;
  hasFocus(): boolean;
  getAnimations?: () => Animation[];
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
}

export interface IdleMotionWin {
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
  setTimeout(fn: () => void, ms: number): Timer | number;
  clearTimeout(id: Timer | number | undefined): void;
  setInterval(fn: () => void, ms: number): Timer | number;
  clearInterval(id: Timer | number | undefined): void;
}

/** An animation that never ends on its own. */
export function endless(anim: Animation): boolean {
  try {
    return anim.effect?.getTiming().iterations === Infinity;
  } catch {
    return false;
  }
}

/** Starts holding this window's loops while nobody looks at it. Returns the
 *  way to stop, which lets every held loop go on. */
export function startIdleMotion(
  doc: IdleMotionDoc = document,
  win: IdleMotionWin = window,
): () => void {
  if (typeof doc.getAnimations !== "function") return () => {};
  const held = new Set<Animation>();
  let settle: Timer | number | undefined;
  let rescan: Timer | number | undefined;
  let caught: Timer | number | undefined;

  const hold = () => {
    for (const animation of held) {
      // Removed by its own element meanwhile: nothing left to let go of.
      if (animation.playState === "idle") held.delete(animation);
    }
    for (const animation of doc.getAnimations!()) {
      if (held.has(animation) || !endless(animation)) continue;
      if (animation.playState !== "running" && !animation.pending) continue;
      const time = animation.currentTime;
      animation.pause();
      // A pause that is still pending can land a frame later; pin it here.
      if (time !== null) animation.currentTime = time;
      held.add(animation);
    }
  };

  // An agent that wakes up while nobody looks sets its edge flowing: hold the
  // new loop before it draws a second of frames. Starts that come together
  // (a whole column of cards) are held in one round.
  //
  // While the page is hidden nothing is painted, and asking for every
  // animation of the document makes the browser bring all styles up to date
  // for nobody. The loops started meanwhile are held by the first look after
  // the page is shown without being looked at, or simply play on when it is.
  const started = () => {
    if (rescan === undefined || caught !== undefined || doc.visibilityState === "hidden") return;
    caught = win.setTimeout(() => {
      caught = undefined;
      if (rescan !== undefined && doc.visibilityState !== "hidden") hold();
    }, 0);
  };

  const release = () => {
    for (const animation of held) {
      if (animation.playState === "paused") animation.play();
    }
    held.clear();
  };

  const away = () => {
    settle = undefined;
    if (tabLooking(doc)) return;
    hold();
    if (rescan === undefined) rescan = win.setInterval(() => { if (doc.visibilityState !== "hidden") hold(); }, IDLE_RESCAN_MS);
  };

  const changed = () => {
    if (tabLooking(doc)) {
      if (settle !== undefined) win.clearTimeout(settle);
      settle = undefined;
      if (rescan !== undefined) win.clearInterval(rescan);
      rescan = undefined;
      if (caught !== undefined) win.clearTimeout(caught);
      caught = undefined;
      release();
    } else if (settle === undefined && rescan === undefined) {
      settle = win.setTimeout(away, IDLE_SETTLE_MS);
    }
  };

  win.addEventListener("focus", changed);
  win.addEventListener("blur", changed);
  doc.addEventListener("visibilitychange", changed);
  doc.addEventListener("animationstart", started);
  changed();

  return () => {
    win.removeEventListener("focus", changed);
    win.removeEventListener("blur", changed);
    doc.removeEventListener("visibilitychange", changed);
    doc.removeEventListener("animationstart", started);
    if (settle !== undefined) win.clearTimeout(settle);
    if (rescan !== undefined) win.clearInterval(rescan);
    if (caught !== undefined) win.clearTimeout(caught);
    settle = rescan = caught = undefined;
    release();
  };
}
