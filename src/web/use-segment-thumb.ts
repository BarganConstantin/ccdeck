import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** The selected segment of a group: what the sliding thumb sits under. */
const SELECTED = '[aria-checked="true"], [aria-pressed="true"], [aria-selected="true"]';

/** Puts the thumb of V4's segmented control (styles/segmented.css) under the
 *  selected segment of `group`: writes --thumb-x, --thumb-y, --thumb-w and --thumb-h on it after every
 *  render. Each first placement (the mount, or a selection that comes back after
 *  there was none) is data-thumb="set" (no transition, so it never slides in);
 *  the next frame turns it "live" and later changes move. */
export function useSegmentThumb(group: RefObject<HTMLElement | null>) {
  const frame = useRef(0);
  const place = () => {
    const el = group.current;
    if (!el) return;
    const on = el.querySelector<HTMLElement>(SELECTED);
    if (!on) { el.removeAttribute("data-thumb"); return; }
    el.style.setProperty("--thumb-x", `${on.offsetLeft}px`);
    el.style.setProperty("--thumb-w", `${on.offsetWidth}px`);
    el.style.setProperty("--thumb-y", `${on.offsetTop}px`);
    el.style.setProperty("--thumb-h", `${on.offsetHeight}px`);
    if (el.hasAttribute("data-thumb")) return;
    el.setAttribute("data-thumb", "set");
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => { if (el.getAttribute("data-thumb") === "set") el.setAttribute("data-thumb", "live"); });
  };
  useLayoutEffect(place);
  useEffect(() => {
    const el = group.current;
    if (!el) return;
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    watch?.observe(el);
    return () => { cancelAnimationFrame(frame.current); watch?.disconnect(); };
  }, []);
}

/** For a group whose words go when its row is too narrow (the Usage switch,
 *  `fit` on SegmentGroup): sets data-narrow on `group` while its words would not
 *  fit beside the row's next control, and clears it once they would again. Under
 *  data-narrow the words of the segments not chosen stay laid out but out of
 *  flow and unseen (usage-panel.css), so their widths can still be read here.
 *  Measured, not a breakpoint, so a longer word (Les deux, Ambele) or a larger
 *  text size goes narrow exactly when it would have been cut.
 *  `enabled` "all" is for a group whose stylesheet takes out the words of every
 *  segment when narrow (the Accounts switch: marks only), not just those not
 *  chosen: the words to wait for are then all of them. */
export function useSegmentFit(group: RefObject<HTMLElement | null>, enabled: boolean | "all") {
  const check = () => {
    const el = group.current;
    if (!enabled || !el) return;
    const names = [...el.querySelectorAll<HTMLElement>(".ap-side-name")];
    if (!el.hasAttribute("data-narrow")) {
      if (names.some(name => name.scrollWidth > name.clientWidth + 1)) el.setAttribute("data-narrow", "");
      return;
    }
    const row = el.parentElement;
    if (!row) return;
    const rowStyle = getComputedStyle(row);
    const next = el.nextElementSibling;
    const limit = next
      ? next.getBoundingClientRect().left - (parseFloat(rowStyle.columnGap) || 0)
      : row.getBoundingClientRect().right - (parseFloat(rowStyle.paddingRight) || 0);
    // Each word back takes its own width and the gap before it. The words
    // taken out are those of the sides not chosen (the narrow rule's selector).
    const hidden = enabled === "all" ? names : names.filter(name => name.closest('[aria-checked="false"]'));
    const gap = hidden[0]?.parentElement ? parseFloat(getComputedStyle(hidden[0].parentElement).columnGap) || 0 : 0;
    const back = hidden.reduce((sum, name) => sum + name.offsetWidth + gap, 0);
    if (el.getBoundingClientRect().right + back <= limit + 0.5) el.removeAttribute("data-narrow");
  };
  useLayoutEffect(check);
  useEffect(() => {
    const el = group.current;
    if (!enabled || !el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(check);
    watch.observe(el);
    if (el.parentElement) watch.observe(el.parentElement);
    return () => watch.disconnect();
  }, [enabled]);
}
