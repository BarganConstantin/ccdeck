// The deck's happiest readers were never asked to tell anybody. A 9 or a 10
// now ends in one line: the thanks, and a link to star ccdeck on GitHub —
// About's own Source address, opened in the browser. Nothing for 8 or under,
// no dialog, and never again: the question is answered once (rating.mjs never
// asks after a score), so its thanks is seen once.
//
// Run, not read: the row is drawn on fake-react.ts's React.
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error — plain JS module, no types
import { RATING_AFTER_DAYS, ratingDue } from "../../server/rating.mjs";

import { all, mount, one, textOf, type Drawn } from "./fake-react";

vi.mock("react", async () => (await import("./fake-react")).react);

const { HIGH_SCORE, LOW_SCORE, ratingOffer } = await import("../use-rating-ask");
const { default: RatingBanner } = await import("../components/RatingBanner");
const { SOURCE_URL } = await import("../components/AboutSection");

const noop = () => {};
const thanks = (score: number) => mount(RatingBanner, {
  phase: "thanks", score, onAnswer: noop, onLater: noop, onClose: noop, onFeedback: noop, onHold: noop,
}).tree as Drawn;
const links = (tree: Drawn) => all(tree, el => el.type === "a");
const buttons = (tree: Drawn) => all(tree, el => el.type === "button").map(el => String(el.props["aria-label"] ?? textOf(el)));

describe("what the thanks offers", () => {
  it("feedback for 0 to 6, nothing for 7 and 8, a star for 9 and 10", () => {
    expect(LOW_SCORE).toBe(6);
    expect(HIGH_SCORE).toBe(9);
    expect(Array.from({ length: 11 }, (_, n) => ratingOffer(n))).toEqual([
      "feedback", "feedback", "feedback", "feedback", "feedback", "feedback", "feedback",
      null, null, "star", "star",
    ]);
    expect(ratingOffer(null)).toBe(null);
  });
});

describe("the thanks after a 9 or a 10", () => {
  it.each([9, 10])("after %i: one link to the repository, opened in the browser, beside the thanks and its ×", score => {
    const tree = thanks(score);
    const [star, ...more] = links(tree);
    expect(more).toEqual([]);
    expect(star.props.href).toBe(SOURCE_URL);
    expect(star.props.target).toBe("_blank");
    expect(star.props.rel).toBe("noreferrer");
    expect(star.props.className).toBe("ver-act");
    // The words, and what a screen reader also hears: where it goes.
    expect(textOf(star)).toBe("Star ccdeck on GitHub, opens in your browser");
    expect(one(star, el => String(el.props.className) === "vis-hidden")).not.toBe(null);
    expect(textOf(one(tree, el => el.type === "strong"))).toBe("Thanks, that helps.");
    // No feedback offer beside it: the × is the only button.
    expect(buttons(tree)).toEqual(["Dismiss"]);
  });
});

describe("once followed", () => {
  it("the row goes after the click — not during it, so the browser still has the link to follow", () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("document", { activeElement: null, getElementById: () => null });
    try {
      const onClose = vi.fn();
      const tree = mount(RatingBanner, {
        phase: "thanks", score: 10, onAnswer: noop, onLater: noop, onClose, onFeedback: noop, onHold: noop,
      }).tree as Drawn;
      (links(tree)[0].props.onClick as () => void)();
      expect(onClose).not.toHaveBeenCalled();
      vi.advanceTimersByTime(0);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe("nothing for 8 or under", () => {
  it.each([7, 8])("after %i: the thanks and its × alone", score => {
    const tree = thanks(score);
    expect(links(tree)).toEqual([]);
    expect(buttons(tree)).toEqual(["Dismiss"]);
  });

  it.each([0, 3, 6])("after %i: the feedback offer, and no star", score => {
    const tree = thanks(score);
    expect(links(tree)).toEqual([]);
    expect(buttons(tree)).toEqual(["Tell us what would make it better.", "Dismiss"]);
  });

  it("and never while the question is being asked", () => {
    const tree = mount(RatingBanner, {
      phase: "asking", score: null, onAnswer: noop, onLater: noop, onClose: noop, onFeedback: noop, onHold: noop,
    }).tree as Drawn;
    expect(links(tree)).toEqual([]);
  });
});

describe("once", () => {
  it("an answered question is never asked again, so its thanks is never seen again", () => {
    const up = 60 * 60 * 1000;
    for (const score of [9, 10]) {
      expect(ratingDue({ score }, RATING_AFTER_DAYS * 10, new Date(), up)).toBe(false);
      expect(ratingDue({ score, sent: true }, RATING_AFTER_DAYS * 10, new Date(), up)).toBe(false);
    }
  });
});
