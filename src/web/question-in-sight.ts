// Whether the pane the reader is working in already shows a session's pending
// question, which is when the alert stack leaves that session without a card.
// The session keeps its Waiting indicator everywhere; only the card is held.
//
// THE FOCUSED PANE ONLY. A session on screen in a split pane the reader is
// not working in does not count: the reader may be typing in the other one.
// Nor does a selected tab alone: the question has to be where it can be read.
//   Chat: the Chat view is on, so the Decision card is in front of the reader.
//   Term: the live terminal of that session is attached, not read only, not
//         scrolled back from the screen where the prompt is drawn.
// Both: the pane is drawn (not hidden under another view or folded to
// nothing) and the page is the one in front.
import { setFocusedSight } from "./chat-view-memory";

/** What a pane knows about itself. */
export interface PaneSight {
  /** The Workspace's focused pane: the one the reader is working in. */
  focused: boolean;
  /** The session the pane shows, or null (empty, a launch, a plain terminal). */
  session: string | null;
  view: "chat" | "term";
  /** Term only: its connection is live and the pane takes keys. */
  live: boolean;
  /** Term only: the view is scrolled back from the live screen. */
  scrolledBack: boolean;
  /** The pane has a size on screen, and the page is in front. */
  drawn: boolean;
}

/** The session whose question the pane shows, or null. */
export function questionInSight(s: PaneSight): string | null {
  if (!s.session || !s.focused || !s.drawn) return null;
  if (s.view === "chat") return s.session;
  return s.live && !s.scrolledBack ? s.session : null;
}

/** Pane `pane` says what it shows. */
export function reportSight(pane: object, sight: PaneSight): void {
  setFocusedSight(pane, questionInSight(sight));
}
