// The Decision card's tick for "Always deliver for this session", drawn.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import DecisionCard, { type DecisionCardProps } from "../components/decision/DecisionCard";
import { promptDecision } from "../prompt-decision";
import { readScreenPrompt } from "../screen-prompt";
import { PERMISSION } from "./screens-fixtures";
import { t } from "../i18n";

const draw = (props: DecisionCardProps) => renderToStaticMarkup(createElement(DecisionCard, props));
const SCREEN = [
  " Held message from another session", "", " Another Claude session sent a message: from uds:/tmp/peer.sock", "",
  " Deliver by default: /config → Messaging → Messages from your other sessions", "",
  " ❯ Deny — drop it and tell the sender it was declined", "   Deliver this message to Claude", "", " ctrl+x a to always deliver › · esc to cancel",
].join("\n");
const MESSAGE = promptDecision(readScreenPrompt(SCREEN)!, [], "peer");

describe("the tick on Chat's Decision card", () => {
  it("is drawn for a held message, between its words and its rows, as a real checkbox", () => {
    const html = draw({ model: MESSAGE, always: { checked: false, onChange: () => {} } });
    expect(html).toContain(t("board.chat.alert.alwaysDeliver"));
    expect(html).toMatch(/<input[^>]*type="checkbox"/);
    expect(html).not.toMatch(/<input[^>]*type="checkbox"[^>]*checked/);
    expect(html.indexOf(t("board.chat.alert.alwaysDeliver"))).toBeLessThan(html.indexOf("dc-opts"));
    expect(html.indexOf(MESSAGE.caption)).toBeLessThan(html.indexOf(t("board.chat.alert.alwaysDeliver")));
  });

  it("is checked when it is on", () => {
    expect(draw({ model: MESSAGE, always: { checked: true, onChange: () => {} } })).toMatch(/<input[^>]*type="checkbox"[^>]*checked/);
  });

  it("is not drawn without the prop, nor for any prompt but a held message", () => {
    expect(draw({ model: MESSAGE })).not.toContain(t("board.chat.alert.alwaysDeliver"));
    expect(draw({ model: PERMISSION, always: { checked: false, onChange: () => {} } })).not.toContain(t("board.chat.alert.alwaysDeliver"));
  });
});
