// What stands inside every navigation row of the accounts panel: the fold's
// head, the auto-switch policy and the way into Local network.
//
// Three rows that sit in one column had grown three faces — one with its
// chevron in front and no icon, one with a name and a figure and a switch, one
// on two lines. They read as three designs. This is the one face they share:
// an icon in a fixed slot, the name, the short state right-aligned, and the
// chevron. The row's own button, handlers and aria stay with each caller; only
// what is drawn inside the button is here, so there is nothing to keep in step.
import type { ReactNode } from "react";
import { KitIcon } from "./kit-icons";

export type NavGlyphName = "accounts" | "auto" | "network";

/** The strokes of each glyph, on the 14px grid the column's other icons use. */
const GLYPHS: Record<NavGlyphName, ReactNode> = {
  // Two people: the accounts behind the fold.
  accounts: (
    <>
      <circle cx="5" cy="4.9" r="2" />
      <path d="M1.5 11.6c0-1.9 1.5-3 3.5-3s3.5 1.1 3.5 3" />
      <path d="M9.4 3.2a1.8 1.8 0 0 1 0 3.4M10.4 8.8c1.3.3 2.1 1.3 2.1 2.8" />
    </>
  ),
  // Two arrows passing each other: switching between accounts on its own.
  auto: (
    <>
      <path d="M2 4.8h9.4M9.2 2.6l2.2 2.2-2.2 2.2" />
      <path d="M12 9.2H2.6M4.8 7 2.6 9.2l2.2 2.2" />
    </>
  ),
  // A machine on a network: the monitor Local network has always worn.
  network: (
    <>
      <rect x="1.8" y="2.3" width="10.4" height="7.2" rx="1.2" />
      <path d="M5 11.9h4M7 9.5v2.4" />
    </>
  ),
};

export function NavGlyph({ name }: { name: NavGlyphName }) {
  return (
    <span className="ap-nav-ico" data-glyph={name} aria-hidden>
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor"
        strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {GLYPHS[name]}
      </svg>
    </span>
  );
}

export default function NavFace({ glyph, name, state, stateTitle, tone }: {
  glyph: NavGlyphName;
  name: ReactNode;
  /** The short state, right-aligned before the chevron; absent draws none. */
  state?: ReactNode;
  /** The whole state as a tooltip, for the width at which it is cut short. */
  stateTitle?: string;
  tone?: string;
}) {
  return (
    <>
      <NavGlyph name={glyph} />
      <span className="ap-nav-text">
        <span className="ap-nav-name">{name}</span>
        {state != null && state !== false && <span className="ap-nav-state" data-tone={tone} title={stateTitle}>{state}</span>}
      </span>
      <KitIcon name="chevron-right" className="ap-nav-chev" />
    </>
  );
}
