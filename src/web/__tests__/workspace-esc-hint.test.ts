// The hint under a focused Workspace terminal names the way back to the deck
// and leaves Esc out: Esc is the agent's (it can stop a running turn), so it is
// not listed beside a deck shortcut. These cases pin that the shortcut the
// footer shows never puts ESC into a pane's input, in one pane or several, and
// that Escape in an open deck menu or dialog closes it and is not forwarded.
import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import KeysBar from "../components/terminal/KeysBar";
import { en } from "../i18n/en";
import { statusViewFor } from "../status-hints";
import { escapeOutcome, createDismissStack } from "../modal-dismiss";
import { inTerminalPanel, isReleaseChord, releaseChordLabel, terminalKeyHandler, TERMINAL_PANEL_SELECTOR } from "../terminal-keys";
import { TERMINAL_GROUP } from "../key-help";

/** A keyboard event for a chord as the footer spells it ("Ctrl+Shift+X"). */
function eventFor(label: string, type = "keydown") {
  const parts = label.split("+");
  const letter = parts[parts.length - 1]!;
  return {
    type, key: letter, code: `Key${letter}`,
    ctrlKey: parts.includes("Ctrl"), shiftKey: parts.includes("Shift"), altKey: false, metaKey: false,
    preventDefault: vi.fn(),
  } as unknown as KeyboardEvent;
}

const escape = () => ({
  type: "keydown", key: "Escape", code: "Escape", ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
  preventDefault: vi.fn(),
}) as unknown as KeyboardEvent;

describe("the hint names the way back and not Esc", () => {
  it("shows no Esc and no 'goes to the session' beside the chord in the pane's keys bar", () => {
    const out = renderToStaticMarkup(createElement(KeysBar, {
      owner: "pane", name: "web", chordLabel: "Ctrl+Shift+X", canType: true, onTypeHere: () => {}, onFirstRunDone: () => {},
    } as never));
    expect(out).toContain("Ctrl+Shift+X");
    expect(out).not.toContain("Esc");
    expect(out).not.toContain("goes to the session");
  });

  it("names only the release chord in the status bar's terminal layer", () => {
    const v = statusViewFor({ stageOpen: true, pane: "web", onCard: false, zoomedOut: false, singleKeys: true, platform: "Linux" });
    expect(v.layer).toBe("terminal");
    expect(JSON.stringify(v.hints)).not.toContain("Esc");
    expect(v.hints[0]!.caps[0]!.label ?? JSON.stringify(v.hints[0])).toContain("Ctrl+Shift+X");
  });

  it("lists the way back above Esc in the key help, and words Esc as the agent's action", () => {
    const caps = TERMINAL_GROUP.rows.map(r => r.cap);
    expect(caps.indexOf("Ctrl + Shift + X")).toBeLessThan(caps.indexOf("Esc"));
    const row = TERMINAL_GROUP.rows.find(r => r.cap === "Esc")!;
    expect(row.action).toContain("agent");
    expect(row.action).toContain("stop");
    expect(en["board.keys.chordGivesBack"]).toContain("{chord}");
  });
});

describe("the displayed way back never writes ESC to a pane", () => {
  const label = releaseChordLabel("Linux");

  it("is the chord the handler releases on", () => {
    expect(isReleaseChord(eventFor(label))).toBe(true);
  });

  it("sends nothing to the session, on keydown, keypress or keyup, in a single pane", () => {
    const sent: string[] = [];
    const handler = terminalKeyHandler({ sendInput: d => sent.push(d), apple: false });
    for (const type of ["keydown", "keypress", "keyup"]) expect(handler(eventFor(label, type))).toBe(false);
    expect(sent).toEqual([]);
    expect(sent.join("")).not.toContain("\x1b");
  });

  it("sends nothing to any pane of a split, whichever one holds the keys", () => {
    const inputs: string[][] = [[], [], [], []];
    const handlers = inputs.map(sent => terminalKeyHandler({ sendInput: d => sent.push(d), apple: false }));
    for (const h of handlers) h(eventFor(label));
    expect(inputs.flat()).toEqual([]);
  });

  it("still gives a deliberate Escape to the pane that holds the keys", () => {
    const sent: string[] = [];
    const handler = terminalKeyHandler({ sendInput: d => sent.push(d), apple: false });
    const e = escape();
    // true: xterm processes it and sends ESC itself; the handler adds nothing.
    expect(handler(e)).toBe(true);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });
});

describe("Escape in an open menu or dialog closes it and is not the pane's", () => {
  const menu = { closest: (s: string) => (s === TERMINAL_PANEL_SELECTOR ? null : {}) };
  const pane = { closest: (s: string) => (s === TERMINAL_PANEL_SELECTOR ? {} : null) };

  it("sits outside the terminal panel, so no pane handler sees its keydown", () => {
    expect(inTerminalPanel(menu)).toBe(false);
    expect(inTerminalPanel(pane)).toBe(true);
  });

  it("dismisses the topmost overlay once, and does not reach a session", () => {
    const stack = createDismissStack();
    const sent: string[] = [];
    const closeMenu = vi.fn();
    const closeDialog = vi.fn();
    const unmountMenu = stack.push(closeMenu, 0, "popover");
    const unmountDialog = stack.push(closeDialog, 1, "dialog");
    // The deck's window listener: an open overlay is spoken for first.
    expect(escapeOutcome({ overlayOpen: stack.depth() > 0, typing: true })).toBe("dismiss");
    stack.dismissTop();
    expect(closeDialog).toHaveBeenCalledTimes(1);
    expect(closeMenu).not.toHaveBeenCalled();
    unmountDialog();
    stack.dismissTop();
    expect(closeMenu).toHaveBeenCalledTimes(1);
    unmountMenu();
    expect(escapeOutcome({ overlayOpen: stack.depth() > 0, typing: false })).not.toBe("dismiss");
    expect(sent).toEqual([]);
  });
});

describe("the pane's hint in the status bar keeps the chord whole where room is short", () => {
  it("cuts the words after the chord with an ellipsis, and lets the label give way first", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../styles/status-bar.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.statusbar-stage \.ts-keys\[data-owner="pane"\] \.ts-label \{ flex-shrink: 8; \}/);
    expect(css).toMatch(/\.statusbar-stage \.ts-keys\[data-owner="pane"\] \.ts-hint \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/);
  });
});
