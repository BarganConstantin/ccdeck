// When the page asks "How useful is ccdeck to you?" (RatingBanner.tsx), and what
// it does with the answer.
//
// The server decides whether it is time (rating.mjs, through GET /api/rating):
// seven days the deck was used, reports on, not in the minutes after a launch,
// not answered and not put off. The page adds the two things only it knows —
// that this tab is being looked at, and that no dialog is open — and so it
// looks a few minutes after it loads and then now and again, never at once. A
// question that turns up while a dialog is open waits for the next look.
//
// The answer and "Not now" go to the server (POST /api/rating), which keeps
// them and sends the answer on; the page keeps nothing. Two tabs can both be
// asking: the first answer is the one kept, and the other tab's question goes
// at its next look.
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { modalStack } from "./modal-dismiss";
import { canvasModalOpen } from "./shortcuts";
import { isDetachedWindow } from "./window-role";

export type RatingPhase = "hidden" | "asking" | "thanks";

/** The first look, a few minutes after the page loads. */
const FIRST_LOOK_MS = 5 * 60 * 1000;
/** And then this often while the tab is open. */
const LOOK_EVERY_MS = 30 * 60 * 1000;
/** At or under this, the thanks also offers the feedback dialog. */
export const LOW_SCORE = 6;
/** At or over this, the thanks also asks for a star on GitHub. The question is
 *  only ever answered once (rating.mjs), so the ask is only ever shown once. */
export const HIGH_SCORE = 9;

/** What the thanks offers after this score, if anything. */
export function ratingOffer(score: number | null): "feedback" | "star" | null {
  if (score === null) return null;
  if (score <= LOW_SCORE) return "feedback";
  if (score >= HIGH_SCORE) return "star";
  return null;
}

/** How long the thanks stays: long enough to read, and with an offer in it
 *  long enough to take the offer up. */
const THANKS_MS = 8_000;
const THANKS_OFFER_MS = 30_000;

function post(body: unknown) {
  return fetch("/api/rating", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
}

export function useRatingAsk({ modalOpenRef }: {
  /** Whether one of App's dialogs is up — use-dialogs.ts's gate, read at each
   *  look. */
  modalOpenRef: MutableRefObject<boolean>;
}) {
  // Whether ANY dialog is up. App's own dialogs are only some of them: the
  // ones a panel opens — CPU and load history, Busiest processes, the network
  // map, a sign-in, a pairing request — are on the dialog stack and nowhere
  // else, and the question turned up behind their scrims. The same test the
  // canvas's own keys use (#1175).
  const dialogOpen = useCallback(
    () => canvasModalOpen({ appModal: modalOpenRef.current, dialogDepth: modalStack.dialogDepth() }),
    [modalOpenRef],
  );
  const [phase, setPhase] = useState<RatingPhase>("hidden");
  const [score, setScore] = useState<number | null>(null);
  // Whether focus is in the thanks — see holdThanks.
  const [held, setHeld] = useState(false);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  useEffect(() => {
    // Never asked in a detached window: the main window asks.
    if (isDetachedWindow()) return;
    let stopped = false;
    const look = async () => {
      if (phaseRef.current === "thanks") return;
      if (phaseRef.current === "hidden" && (document.hidden || dialogOpen())) return;
      const answer = await fetch("/api/rating")
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null) as { ask?: unknown } | null;
      if (stopped || !answer) return;
      setPhase(p => (p === "thanks" ? p : answer.ask === true ? "asking" : "hidden"));
    };
    const first = window.setTimeout(look, FIRST_LOOK_MS);
    const every = window.setInterval(look, LOOK_EVERY_MS);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, [dialogOpen]);

  // The thanks goes by itself — but never from under somebody. Not while focus
  // is in it: its offer went with a keyboard reader on it, and focus with it.
  // And not while a dialog is open, which may be the feedback dialog the offer
  // opened: that dialog hands focus back to the offer when it closes, and an
  // offer that had gone in the meantime left focus nowhere. Its time starts
  // again once focus has left.
  useEffect(() => {
    if (phase !== "thanks" || held) return;
    const ms = ratingOffer(score) ? THANKS_OFFER_MS : THANKS_MS;
    let t = 0;
    const end = () => {
      if (dialogOpen()) t = window.setTimeout(end, ms);
      else setPhase("hidden");
    };
    t = window.setTimeout(end, ms);
    return () => window.clearTimeout(t);
  }, [phase, score, held, dialogOpen]);

  const answerRating = useCallback((picked: number) => {
    setScore(picked);
    setHeld(false);
    setPhase("thanks");
    void post({ score: picked });
  }, []);

  /** Focus came into the thanks (true), or left it (false). */
  const holdThanks = useCallback((on: boolean) => setHeld(on), []);

  const rateLater = useCallback(() => {
    setPhase("hidden");
    void post({ later: true });
  }, []);

  const closeRating = useCallback(() => setPhase("hidden"), []);

  return { ratingPhase: phase, ratingScore: score, answerRating, rateLater, closeRating, holdThanks };
}
