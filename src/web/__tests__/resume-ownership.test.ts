// The card for a session the deck could not tell is still running elsewhere
// (an ownership refusal): Try again looks again in place, View conversation
// shows the saved conversation read-only, Not now leaves. The controller's
// steps are in use-terminal-session.test.ts; this file holds the card.
import { describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StateCard, type StageBodyProps } from "../components/terminal/StageBody";
import type { StagePhase } from "../components/terminal/stage-model";
import { en } from "../i18n/en";

const html = (el: ReactElement) => renderToStaticMarkup(el);
const props = (phase: StagePhase, over: Partial<StageBodyProps> = {}): StageBodyProps => ({
  hostRef: { current: null }, phase,
  onAdopt: vi.fn(), onNotNow: vi.fn(), onRetry: vi.fn(), onNewSession: vi.fn(), ...over,
});
const unsure: StagePhase = { kind: "error", message: "The deck cannot tell whether this session is still running in another terminal.", ownership: true };
const at = (out: string, text: string) => out.indexOf(`>${text}</button>`);

describe("the ownership card", () => {
  it("offers Try again, View conversation and Not now, in that order, with the deck's sentence", () => {
    const out = html(createElement(StateCard, props(unsure, { onViewConversation: vi.fn() })));
    expect(out).toContain("cannot tell whether this session is still running");
    const [again, view, now] = [at(out, en["board.stage.tryAgain"]), at(out, en["board.stage.viewConversation"]), at(out, en["common.notNow"])];
    expect(again).toBeGreaterThan(-1);
    expect(again).toBeLessThan(view);
    expect(view).toBeLessThan(now);
    expect(out, "a busy control is aria-disabled, never disabled").not.toMatch(/\sdisabled[\s=>]/);
  });

  it("keeps the keys on Try again", () => {
    const out = html(createElement(StateCard, props(unsure, { onViewConversation: vi.fn() })));
    const buttons = out.match(/<button[^>]*>/g) ?? [];
    expect(buttons[0]).toContain("data-stage-land");
    expect(buttons.filter(b => b.includes("data-stage-land"))).toHaveLength(1);
  });

  it("offers no View conversation where the deck reads no conversation, or for any other error", () => {
    expect(html(createElement(StateCard, props(unsure)))).not.toContain(en["board.stage.viewConversation"]);
    const plain: StagePhase = { kind: "error", message: "tmux is not answering right now." };
    expect(html(createElement(StateCard, props(plain, { onViewConversation: vi.fn() })))).not.toContain(en["board.stage.viewConversation"]);
  });
});
