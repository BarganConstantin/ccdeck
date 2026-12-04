// Two live Claude Code processes on one conversation (session-holders.mjs):
// the pane says so where the session is named, after its name in the header
// and on its tab, with a mark and a word and the whole sentence as the mark's
// name and tooltip. One process says nothing.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import StageHeader, { type StageHeaderProps } from "../components/terminal/StageHeader";
import { StripTab, type PaneTabItem } from "../components/terminal/PaneTabs";
import { stageShowFor } from "../components/terminal/stage-board";
import { applyEvent, initialState } from "../reducer";
import type { HookPayload } from "../types";
import { en } from "../i18n/en";

const SID = "4b6d8f10-2c3e-4a5b-9c7d-8e9f0a1b2c3d";
const sentence = (n: number) => en["board.stage.shared.sentence.other"].replace("{count}", String(n));
const word = (n: number) => en["board.stage.shared.word.other"].replace("{count}", String(n));

const header = (sharedBy?: number) => renderToStaticMarkup(createElement(StageHeader, {
  identity: `session:${SID}`, name: "ledger import", provider: "claude", workspace: "pane",
  status: { state: "idle", phrase: "idle" }, keysOwner: "board", chordLabel: "Ctrl+Shift+X",
  canType: true, expanded: false, takeover: false, onKeys() {}, onExpand() {}, onClose() {},
  ...(sharedBy ? { sharedBy } : {}),
} satisfies StageHeaderProps));

const tab = (sharedBy?: number) => renderToStaticMarkup(createElement(StripTab, {
  x: {
    key: `s:${SID}`, id: "wsp-ptab-p0-s", name: "ledger import", sessionId: SID,
    status: { state: "idle", phrase: "idle" }, on: false, panel: "workspace-pane", ...(sharedBy ? { sharedBy } : {}),
  } satisfies PaneTabItem,
  w: { glyph: null, word: null, sentence: "" },
  stop: null,
  view: { onSelect() {}, onClose() {} },
  closeName: "Close ledger import",
}));

describe("a conversation two terminals write", () => {
  it("is said after the name in the pane's header, with what to do", () => {
    const out = header(2);
    expect(out).toContain('class="ts-shared"');
    expect(out).toContain(`aria-label="${sentence(2)}"`);
    expect(out).toContain(word(2));
    expect(out.indexOf("ledger import")).toBeLessThan(out.indexOf("ts-shared"));
  });

  it("is said on the session's tab, whichever tab is on show, as the mark and the count a 200-wide tab has room for", () => {
    const out = tab(3);
    expect(out).toContain('class="ts-tab-shared"');
    expect(out).toContain(`aria-label="${sentence(3)}"`);
    expect(out).toContain('<span aria-hidden="true">3</span>');
    expect(out).not.toContain(`>${word(3)}<`);
  });

  it("is not said for a session one process holds", () => {
    expect(header()).not.toContain("ts-shared");
    expect(header(1)).not.toContain("ts-shared");
    expect(tab()).not.toContain("ts-tab-shared");
  });

  it("reaches the stage from the board's count", () => {
    let seq = 0;
    const send = (state: ReturnType<typeof initialState>, payload: HookPayload) =>
      applyEvent(state, { seq: ++seq, receivedAt: 1_800_000_000_000 + seq, source: "hook", payload: { provider: "claude", cwd: "/w/ledger", ...payload } });
    let s = send(initialState(), { hook_event_name: "SessionStart", session_id: SID, source: "startup" });
    s = send(s, { hook_event_name: "SessionHolders", session_id: SID, holders: 2 });
    const show = stageShowFor({ kind: "session", id: SID }, s.agents, 1_800_000_010_000);
    expect(show.kind === "session" && show.session.sharedBy).toBe(2);
  });
});
