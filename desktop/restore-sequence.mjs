// Bringing the remembered torn-off windows back calmly. Opening them all in
// the same instant made the app look like several ccdecks starting at once,
// in any order, some before the main window. So they come one at a time,
// after the main window is on screen, each fading in. This file holds only
// the timing, with every clock and window call passed in, so it can be tested
// without Electron (main.mjs wires it).

/** The longest to wait for one window to show before the next is started. */
export const SHOWN_CAP_MS = 1500;
/** The pause between one window showing and the next one starting. */
export const GAP_MS = 120;
/** How long a restored window takes to fade in, and in how many steps. */
export const FADE_MS = 180;
export const FADE_STEPS = 8;

/** The opacities of a fade-in after the first (0): ending exactly at 1. */
export function fadeSteps(steps = FADE_STEPS) {
  const out = [];
  for (let i = 1; i <= steps; i++) out.push(i === steps ? 1 : i / steps);
  return out;
}

/** Fade a window in: opacity 0 now, then step up to 1. `show` puts it on
 *  screen (inactive) once it is transparent. With reduced motion it is just
 *  shown. `window` needs setOpacity and isDestroyed; setOpacity does nothing
 *  on Linux, which is fine. */
export function fadeIn(window, show, { reducedMotion = false, setTimer = setTimeout } = {}) {
  if (reducedMotion) { show(); return; }
  try { window.setOpacity(0); } catch { /* no opacity here */ }
  show();
  const steps = fadeSteps();
  const each = FADE_MS / steps.length;
  steps.forEach((opacity, i) => {
    setTimer(() => {
      if (window.isDestroyed()) return;
      try { window.setOpacity(opacity); } catch { /* no opacity here */ }
    }, each * (i + 1));
  });
}

/** Open each entry in order. `open(entry)` returns a promise that settles when
 *  that window has been shown. The next one starts after it settled, or after
 *  the cap, whichever comes first, plus a short gap. */
export async function restoreInSequence(entries, open, {
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  capMs = SHOWN_CAP_MS,
  gapMs = GAP_MS,
} = {}) {
  const sleep = ms => new Promise(resolve => setTimer(resolve, ms));
  for (let i = 0; i < entries.length; i++) {
    let capTimer;
    const cap = new Promise(resolve => { capTimer = setTimer(resolve, capMs); });
    let shown;
    try { shown = Promise.resolve(open(entries[i])).catch(() => {}); } catch { shown = Promise.resolve(); }
    await Promise.race([shown, cap]);
    clearTimer(capTimer);
    if (i < entries.length - 1) await sleep(gapMs);
  }
}
