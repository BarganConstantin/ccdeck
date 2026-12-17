/**
 * Windows' refusals that name `claude --resume` keep the command on one line:
 * a narrow card broke it after its "--" ("claude --" / "resume."), which reads
 * as a different command. The words around it still wrap.
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StateCard, type StageBodyProps } from "../components/terminal/StageBody";
import type { StagePhase } from "../components/terminal/stage-model";
import { en } from "../i18n/en";
import { catalogFor } from "../i18n/catalogs";

const KEPT = '<span class="ts-keep">claude --resume</span>';

function card(phase: StagePhase): string {
  const props: StageBodyProps = { hostRef: { current: null }, phase, onAdopt: vi.fn(), onNotNow: vi.fn(), onRetry: vi.fn(), onNewSession: vi.fn() };
  return renderToStaticMarkup(createElement(StateCard, props));
}

describe("claude --resume stays on one line", () => {
  it("in the line for a Claude the deck did not start on this PC", () => {
    const out = card({ kind: "not-attachable", target: { kind: "C", label: "External session", adoptable: false }, stillRunning: false, busy: false, noReopen: "claude" });
    expect(out).toContain(KEPT);
    expect(out.split(KEPT).join("claude --resume"), "the words around it are the sentence's").toContain(en["board.stage.reopenNo.notLaunched"]);
  });

  it("in a refused Reopen whose sentence names it, and nowhere else", () => {
    const named = card({ kind: "error", message: en["board.stage.reopenNo.unreadable"], reopen: true });
    expect(named).toContain(KEPT);
    const plain = card({ kind: "error", message: en["board.stage.reopenNo.elsewhere"], reopen: true });
    expect(plain).not.toContain("ts-keep");
    expect(plain).toContain(en["board.stage.reopenNo.elsewhere"]);
  });

  it("every language keeps the command as it is typed", () => {
    for (const lang of ["de", "es", "fr", "ja", "ko", "pt-BR", "ro", "zh-CN", "zh-TW"] as const) {
      const c = catalogFor(lang);
      for (const key of ["board.stage.reopenNo.notLaunched", "board.stage.reopenNo.unreadable"] as const) {
        expect(c[key], `${lang} ${key}`).toContain("claude --resume");
      }
    }
  });
});
