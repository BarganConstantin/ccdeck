// Stop there and resume here, on the card: the not-attachable card of a
// Claude session running in a terminal outside the deck, where Resume here
// after exit is offered. The button asks the deck which process holds the
// session and, once it found it, sends the stop (use-terminal-session's
// stopAndResumeHere): one press, no second confirmation. The offer says what
// will happen, the progress shows in the same card, and it waits as Resume
// here after exit waits, saying Claude is being stopped. Resume here after exit
// is the way by hand, shown when the stop did not happen. stop-elsewhere.test.ts holds the deck's side, and
// use-terminal-session.test.ts the controller's steps; this file holds the
// card, the stage's wiring and the words in every language.
import { describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { all, one, textOf, type Drawn } from "./fake-react";
import { withoutComments } from "./tsx-scan";
import { AFTER_EXIT_OFFER_MSG, StateCard, type StageBodyProps, type StopElsewhereOffer } from "../components/terminal/StageBody";
import {
  AFTER_EXIT_HOW_MSG, AFTER_EXIT_MSG, AFTER_EXIT_WAITING_MSG, 
  STOP_ELSEWHERE_MSG, STOP_FINAL, STOP_ISSUE_MSG, STOP_OFFER_MSG, STOP_SLOW_MSG, STOP_STOPPING_MSG, STOP_WARN_QUESTION_MSG,
  STOP_WARN_TURN_MSG, STOP_WARN_UNSENT_MSG, type StagePhase,
} from "../components/terminal/stage-model";
import type { StopElsewhereReason } from "../terminal-api";
import { en } from "../i18n/en";
import { catalogFor } from "../i18n/catalogs";

const html = (el: ReactElement) => renderToStaticMarkup(el);
const buttons = (tree: unknown) => all(tree, el => el.type === "button");
const named = (tree: unknown) => buttons(tree).map(b => textOf(b).trim());
const button = (tree: unknown, name: string) => one(tree, el => el.type === "button" && textOf(el).trim() === name);
const read = (path: string) => withoutComments(readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"));
/** The actions row's children as the card lays them out, placeholders kept:
 *  a button keeps its DOM node (and the focus on it) only at the same index. */
const actsOf = (tree: unknown) => (one(tree, el => el.props.className === "ts-acts")?.props.children ?? []) as unknown[];
const slotOf = (tree: unknown, value: string) =>
  actsOf(tree).findIndex(c => !!c && typeof c === "object" && "props" in c && (c as Drawn).props["data-stop-elsewhere"] === value);

const target = { kind: "C" as const, label: "External session", adoptable: true };
const elsewhere = { kind: "not-attachable" as const, target, stillRunning: true, busy: false };
const armed = { ...elsewhere, awaitingExit: true };
const stopping = { ...armed, stopping: true };

function stopOffer(over: Partial<StopElsewhereOffer> = {}): StopElsewhereOffer {
  return { checking: false, stop: vi.fn(), ...over };
}
function bodyProps(phase: StagePhase, over: Partial<StageBodyProps> = {}): StageBodyProps {
  return {
    hostRef: { current: null }, phase,
    context: { prompt: "Refactor mailbox controller" },
    onAdopt: vi.fn(), onNotNow: vi.fn(), onRetry: vi.fn(), onNewSession: vi.fn(), ...over,
  };
}
const ways = (stop?: StopElsewhereOffer) => ({ arm: vi.fn(), cancel: vi.fn(), ...(stop ? { stop } : {}) });

describe("the offer", () => {
  it("leads with one primary, says what will happen, and keeps Not now; no Resume here after exit yet", () => {
    const stop = stopOffer();
    const props = bodyProps(elsewhere, { afterExit: ways(stop) });
    const tree = StateCard(props);
    expect(named(tree)).toEqual([en[STOP_ELSEWHERE_MSG], "Not now"]);
    expect(all(tree, el => el.type === "button" && el.props.className === "btn primary")).toHaveLength(1);
    expect(button(tree, en[STOP_ELSEWHERE_MSG])?.props.className).toBe("btn primary");
    const out = html(createElement(StateCard, props));
    expect(out).toContain(en[STOP_OFFER_MSG]);
    expect(en[STOP_OFFER_MSG], "the line explains the handoff").toMatch(/stop Claude there and continue the same conversation here/);
    expect(out, "one line").not.toContain(en[AFTER_EXIT_OFFER_MSG]);
    expect(button(tree, en[AFTER_EXIT_MSG]), "the way by hand waits for a failure").toBeNull();
    // One press does it all: no confirmation, no second step.
    (button(tree, en[STOP_ELSEWHERE_MSG])!.props.onClick as () => void)();
    expect(stop.stop).toHaveBeenCalledOnce();
    expect(out).not.toContain("data-stop-confirm");
  });

  it("warns of what is lost by what the board says Claude is doing", () => {
    const warnings = (boardState: StageBodyProps["boardState"]) => {
      const tree = StateCard(bodyProps(elsewhere, { afterExit: ways(stopOffer()), boardState }));
      return all(tree, el => el.props.className === "ts-note").map(el => textOf(el));
    };
    expect(warnings("working")).toEqual([en[STOP_WARN_TURN_MSG], en[STOP_WARN_UNSENT_MSG]]);
    expect(warnings("waiting")).toEqual([en[STOP_WARN_QUESTION_MSG], en[STOP_WARN_UNSENT_MSG]]);
    expect(warnings("idle")).toEqual([en[STOP_WARN_UNSENT_MSG]]);
    expect(warnings(null)).toEqual([en[STOP_WARN_UNSENT_MSG]]);
  });

  it("is nowhere Resume here after exit is not: no offer, armed, a move under way or on offer, an ended session", () => {
    // Without the stage's offer the card is the one it was: Resume here after exit leads.
    const plain = StateCard(bodyProps(elsewhere, { afterExit: ways() }));
    expect(named(plain)).toEqual([en[AFTER_EXIT_MSG], "Not now"]);
    expect(button(plain, en[AFTER_EXIT_MSG])?.props.className).toBe("btn primary");
    expect(html(createElement(StateCard, bodyProps(elsewhere, { afterExit: ways() })))).toContain(en[AFTER_EXIT_OFFER_MSG]);
    expect(button(StateCard(bodyProps(elsewhere)), en[STOP_ELSEWHERE_MSG])).toBeNull();
    // Resume here after exit armed by its own press: its Cancel only.
    expect(named(StateCard(bodyProps(armed, { afterExit: ways(stopOffer()) })))).toEqual(["Cancel"]);
    // A move under way, or one that may be tried again: the move leads, and
    // the card keeps one primary.
    const moving = StateCard(bodyProps(elsewhere, { afterExit: ways(stopOffer()), handoff: { moving: true, toggle: vi.fn() } }));
    expect(button(moving, en[STOP_ELSEWHERE_MSG])).toBeNull();
    const busy = StateCard(bodyProps(elsewhere, { afterExit: ways(stopOffer()), handoff: { moving: false, reason: "claude-not-ready", toggle: vi.fn() } }));
    expect(button(busy, en[STOP_ELSEWHERE_MSG])).toBeNull();
    expect(all(busy, el => el.type === "button" && el.props.className === "btn primary")).toHaveLength(1);
    // Ghostty 1.3, no move at all: the stop leads again.
    const old = StateCard(bodyProps(elsewhere, { afterExit: ways(stopOffer()), handoff: { moving: false, reason: "ghostty-unsupported", toggle: vi.fn() } }));
    expect(button(old, en[STOP_ELSEWHERE_MSG])?.props.className).toBe("btn primary");
    // A session that ended there, or one the deck cannot reopen.
    const ended = { ...elsewhere, target: { ...target, kind: "gone" as const }, stillRunning: false };
    expect(button(StateCard(bodyProps(ended, { afterExit: ways(stopOffer()) })), en[STOP_ELSEWHERE_MSG])).toBeNull();
    const notOurs = { ...elsewhere, target: { ...target, adoptable: false } };
    expect(button(StateCard(bodyProps(notOurs, { afterExit: ways(stopOffer()) })), en[STOP_ELSEWHERE_MSG])).toBeNull();
  });
});

describe("the press under way", () => {
  it("shows the progress in the same card, with the working glyph, and keeps the button enabled (aria-busy)", () => {
    const props = bodyProps(elsewhere, { afterExit: ways(stopOffer({ checking: true })) });
    const out = html(createElement(StateCard, props));
    expect(out).toMatch(new RegExp(`<p class="ts-text ts-wait" role="status">.*<span>${en[STOP_STOPPING_MSG]}</span></p>`));
    expect(out, "the offer's line and warnings go").not.toContain(en[STOP_OFFER_MSG]);
    expect(out).not.toContain("ts-note");
    const tree = StateCard(props);
    const busy = button(tree, en[STOP_ELSEWHERE_MSG]);
    expect(busy?.props["aria-busy"]).toBe(true);
    expect(busy?.props.disabled).toBeUndefined();
    expect(busy?.props["data-stop-elsewhere"]).toBe("stop");
    expect(button(tree, en[AFTER_EXIT_MSG]), "no way by hand while it runs").toBeNull();
  });

  it("keeps the focus on the pressed button: the stop becomes the wait's Cancel in the same slot", () => {
    const offered = StateCard(bodyProps(elsewhere, { afterExit: ways(stopOffer()) }));
    const checking = StateCard(bodyProps(elsewhere, { afterExit: ways(stopOffer({ checking: true })) }));
    const waiting = StateCard(bodyProps(stopping, { afterExit: ways(stopOffer()) }));
    expect(slotOf(offered, "stop")).toBeGreaterThanOrEqual(0);
    expect(slotOf(checking, "stop")).toBe(slotOf(offered, "stop"));
    expect(slotOf(waiting, "cancel")).toBe(slotOf(offered, "stop"));
    expect(actsOf(waiting)).toHaveLength(actsOf(offered).length);
  });
});

describe("the wait it arms", () => {
  it("says Claude is being stopped there, with the working glyph and Cancel as its one button", () => {
    const after = ways(stopOffer());
    const props = bodyProps(stopping, { afterExit: after });
    const out = html(createElement(StateCard, props));
    expect(out).toMatch(new RegExp(`<p class="ts-text ts-wait" role="status">.*<span>${en[STOP_STOPPING_MSG]}</span></p>`));
    expect(out, "no line asking the reader to exit it there").not.toContain(en[AFTER_EXIT_HOW_MSG]);
    expect(out).not.toContain(en[AFTER_EXIT_WAITING_MSG]);
    const tree = StateCard(props);
    expect(named(tree)).toEqual(["Cancel"]);
    const cancel = button(tree, "Cancel")!;
    expect(cancel.props["data-stage-land"]).toBe(true);
    const press = { detail: 1 };
    (cancel.props.onClick as (e: unknown) => void)(press);
    expect(after.cancel, "the wait's own Cancel").toHaveBeenCalledWith(press);
  });

  it("says Claude has not stopped yet once it is slow, and keeps waiting", () => {
    const out = html(createElement(StateCard, bodyProps({ ...stopping, slowStop: true }, { afterExit: ways(stopOffer()) })));
    expect(out).toMatch(new RegExp(`<p class="ts-text ts-wait" role="status">.*<span>${en[STOP_SLOW_MSG]}</span></p>`));
    expect(named(StateCard(bodyProps({ ...stopping, slowStop: true }, { afterExit: ways(stopOffer()) })))).toEqual(["Cancel"]);
  });

  it("leaves Resume here after exit's own wait as it was", () => {
    const out = html(createElement(StateCard, bodyProps(armed, { afterExit: ways(stopOffer()) })));
    expect(out).toContain(en[AFTER_EXIT_WAITING_MSG]);
    expect(out).toContain(en[AFTER_EXIT_HOW_MSG]);
    expect(out).not.toContain(en[STOP_STOPPING_MSG]);
  });
});

describe("a stop that did not happen", () => {
  const reasons = Object.keys(STOP_ISSUE_MSG) as StopElsewhereReason[];

  it("says why in one line, with Resume here after exit now shown as the way by hand", () => {
    expect(new Set(reasons)).toEqual(new Set([
      "unsupported", "not-elsewhere", "unverifiable", "not-found", "ambiguous", "background", "shared-parent", "changed", "signal-failed", "network",
    ]));
    for (const reason of reasons) {
      const props = bodyProps({ ...elsewhere, stopIssue: reason }, { afterExit: ways(stopOffer()) });
      const out = html(createElement(StateCard, props));
      expect(out, reason).toContain(`<p class="ts-text" role="status">${en[STOP_ISSUE_MSG[reason]]}</p>`);
      expect(out, `${reason}: the one line`).not.toContain(en[STOP_OFFER_MSG]);
      const tree = StateCard(props);
      expect(button(tree, en[AFTER_EXIT_MSG]), reason).not.toBeNull();
      expect(button(tree, "Not now"), reason).not.toBeNull();
      // Only where pressing it again could go another way does the stop stay.
      if (STOP_FINAL.has(reason)) {
        expect(button(tree, en[STOP_ELSEWHERE_MSG]), reason).toBeNull();
        expect(button(tree, en[AFTER_EXIT_MSG])?.props.className, `${reason}: the fallback leads`).toBe("btn primary");
      } else {
        expect(button(tree, en[STOP_ELSEWHERE_MSG])?.props.className, reason).toBe("btn primary");
        expect(button(tree, en[AFTER_EXIT_MSG])?.props.className, reason).toBe("btn");
      }
    }
  });

  it("names each reason as the deck means it", () => {
    expect(en[STOP_ISSUE_MSG.unverifiable]).toBe(en[STOP_ISSUE_MSG["not-found"]]);
    expect(en[STOP_ISSUE_MSG.unverifiable]).toBe(en[STOP_ISSUE_MSG.ambiguous]);
    expect(en[STOP_ISSUE_MSG.unverifiable]).toContain("stopped nothing");
    expect(en[STOP_ISSUE_MSG.background]).toContain("background");
    expect(en[STOP_ISSUE_MSG["shared-parent"]]).toContain("inside that Claude session");
    expect(en[STOP_ISSUE_MSG.changed]).toContain("Try again");
    for (const plain of ["unsupported", "signal-failed", "network", "not-elsewhere"] as const) {
      expect(en[STOP_ISSUE_MSG[plain]], plain).toBe("Could not stop it here. Use Resume here after exit instead.");
    }
  });

  it("is said only while nothing is armed", () => {
    const out = html(createElement(StateCard, bodyProps({ ...armed, stopIssue: "changed" }, { afterExit: ways(stopOffer()) })));
    expect(out).not.toContain(en[STOP_ISSUE_MSG.changed]);
  });
});

describe("the stage's wiring", () => {
  it("hands the stop to the card beside Resume here after exit, which is wired as it was", () => {
    const stage = read("../components/terminal/TerminalStage.tsx");
    // Resume here after exit, untouched.
    expect(stage).toMatch(/arm: \(\) => \{ armedAt\.current = Date\.now\(\); session\.resumeAfterExit\(\); \}/);
    expect(stage).toMatch(/if \(!repeatedPress\(e, Date\.now\(\) - armedAt\.current\)\) session\.stopWaitingForExit\(\);/);
    expect(stage).toMatch(/afterExit=\{afterExit\}/);
    // The stop rides on that offer, so it is shown exactly where it is.
    expect(stage).toMatch(/\.\.\.\(stopElsewhere \? \{ stop: stopElsewhere \} : \{\}\)/);
    expect(stage).toMatch(/void session\.stopAndResumeHere\(\)\.then\(/);
    // One press, once: a press while one is under way sends nothing, and the
    // wait's Cancel ignores the rest of the double-click that armed it.
    expect(stage).toMatch(/if \(stopAsked\) return;\s*const source = resumeSource;\s*armedAt\.current = Date\.now\(\);/);
    expect(stage, "no second step").not.toMatch(/confirmStopElsewhere|cancelStopElsewhere/);
  });

  it("puts the focus back on the card's way on when a stop's wait ends with Claude still there", () => {
    const stage = read("../components/terminal/TerminalStage.tsx");
    // The wait's Cancel is the stop button in the same slot; once the wait
    // ends (Cancel, or the stop refused) the focus it held could be the page's
    // when the button changed. Only from there: focus taken elsewhere stays.
    expect(stage).toMatch(/const stopWait = phase\.kind === "not-attachable" && phase\.awaitingExit === true && phase\.stopping === true;/);
    expect(stage).toMatch(/const ended = wasStopWait\.current && !stopWait;/);
    expect(stage).toMatch(/if \(!ended\) return;\n\s*const active = document\.activeElement;\n\s*if \(active && active !== document\.body\) return;/);
    expect(stage).toMatch(/querySelector<HTMLElement>\('\.ts-card \[data-stop-elsewhere="stop"\], \.ts-card \[data-after-exit="arm"\]'\)\?\.focus\(\);/);
  });
});

describe("the words", () => {
  const keys = [
    STOP_ELSEWHERE_MSG, STOP_OFFER_MSG, STOP_WARN_TURN_MSG, STOP_WARN_QUESTION_MSG,
    STOP_WARN_UNSENT_MSG, STOP_STOPPING_MSG, STOP_SLOW_MSG, ...new Set(Object.values(STOP_ISSUE_MSG)),
  ];

  it("says every new line in all ten languages", () => {
    expect(keys).toHaveLength(12);
    for (const lang of ["en", "de", "es", "fr", "ja", "ko", "pt-BR", "ro", "zh-CN", "zh-TW"] as const) {
      const catalog = catalogFor(lang) as Record<string, string>;
      for (const key of keys) {
        expect(catalog[key], `${lang} ${key}`).toBeTruthy();
        if (lang !== "en") expect(catalog[key], `${lang} ${key} is translated`).not.toBe(en[key]);
      }
      // The lines that send the reader to the other way name its button, and
      // to Sessions by its title; the confirmation's lines are gone.
      expect(catalog["board.stage.stopElsewhere.title"], lang).toBeUndefined();
      expect(catalog["board.stage.stopElsewhere.confirm"], lang).toBeUndefined();
      expect(catalog[STOP_ISSUE_MSG.changed], lang).toContain(catalog[AFTER_EXIT_MSG]);
      expect(catalog[STOP_ISSUE_MSG.unverifiable], lang).toContain(catalog[AFTER_EXIT_MSG]);
      expect(catalog[STOP_ISSUE_MSG.network], lang).toContain(catalog[AFTER_EXIT_MSG]);
      expect(catalog[STOP_ISSUE_MSG.background], lang).toContain(catalog["board.list.title"]);
    }
  });
});
