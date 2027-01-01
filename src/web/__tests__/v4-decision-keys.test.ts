// The Decision card's keys, held against the one function that reads them, the
// way v4-status-bar.test.ts holds the bar's table against its handler: a row
// in the sheet or a hint in the bar cannot outlive its key. And the two
// promises that keep a stray key harmless: the digits follow Settings ›
// Keyboard's switch, and the card never takes focus by itself.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  DECISION_HINTS, DECISION_KEY_GROUP, decisionEventFor, decisionKeyGroup, decisionStatusView,
} from "../components/decision/decision-keys";
import { KEY_HELP, documentedKeys, keyHelpFor } from "../key-help";
import { BOARD_HINTS, DECK_HINTS, statusViewFor } from "../status-hints";
import { isCharacterKey } from "../single-key-shortcuts";

const web = fileURLToPath(new URL("..", import.meta.url));
const read = (rel: string) => readFileSync(join(web, rel), "utf8");

describe("every key the tables name does what it says", () => {
  const binds = (rows: ReadonlyArray<{ binds: readonly string[] }>) => rows.flatMap(r => r.binds);

  it("the sheet's rows and the bar's hints name the same keys", () => {
    expect([...new Set(binds(DECISION_KEY_GROUP.rows))].sort()).toEqual([...new Set(binds(DECISION_HINTS))].sort());
  });

  // CHANGED ON PURPOSE (herdr's keys): the digits go to 9, for a card of up to nine rows.
  it("each bound key is read by decisionEventFor (with nine rows, and the switch on)", () => {
    for (const key of binds(DECISION_KEY_GROUP.rows)) {
      expect(decisionEventFor({ key }, true, 9), key).not.toBeNull();
    }
  });

  it("reads digits as picks, the arrows and Tab as moves, Enter as submit, Esc as escape", () => {
    expect(decisionEventFor({ key: "1" }, true, 3)).toEqual({ type: "pick", index: 0 });
    expect(decisionEventFor({ key: "3" }, true, 3)).toEqual({ type: "pick", index: 2 });
    expect(decisionEventFor({ key: "ArrowDown" }, true, 3)).toEqual({ type: "move", by: 1 });
    expect(decisionEventFor({ key: "ArrowUp" }, true, 3)).toEqual({ type: "move", by: -1 });
    expect(decisionEventFor({ key: "Tab" }, true, 3)).toEqual({ type: "move", by: 1 });
    expect(decisionEventFor({ key: "Tab", shiftKey: true }, true, 3)).toEqual({ type: "move", by: -1 });
    expect(decisionEventFor({ key: "Enter" }, true, 3)).toEqual({ type: "submit" });
    expect(decisionEventFor({ key: "Escape" }, true, 3)).toEqual({ type: "escape" });
  });

  it("reads nothing else, and no chord", () => {
    for (const key of ["4", "9", "0", "a", " ", "Delete", "j", "k", "n"]) expect(decisionEventFor({ key }, true, 3), key).toBeNull();
    expect(decisionEventFor({ key: "1", ctrlKey: true }, true, 3)).toBeNull();
    expect(decisionEventFor({ key: "1", metaKey: true }, true, 3)).toBeNull();
    expect(decisionEventFor({ key: "1", altKey: true }, true, 3)).toBeNull();
  });

  it("reads a digit only for a row that exists", () => {
    expect(decisionEventFor({ key: "3" }, true, 2)).toBeNull();
    expect(decisionEventFor({ key: "2" }, true, 2)).toEqual({ type: "pick", index: 1 });
  });
});

describe("the single-key switch", () => {
  it("silences the digits and keeps the named keys", () => {
    for (const key of ["1", "2", "3", "9"]) expect(decisionEventFor({ key }, false, 9), key).toBeNull();
    for (const key of ["ArrowUp", "ArrowDown", "Tab", "Enter", "Escape"]) expect(decisionEventFor({ key }, false, 3), key).not.toBeNull();
  });

  it("takes the digits out of the bar and the sheet too, so neither names a dead key", () => {
    expect(decisionStatusView(false).hints.flatMap(h => h.binds).some(isCharacterKey)).toBe(false);
    expect(decisionKeyGroup(false).rows.flatMap(r => r.binds).some(isCharacterKey)).toBe(false);
    expect(decisionStatusView(true).hints).toHaveLength(4);
    expect(decisionKeyGroup(true).rows).toHaveLength(4);
  });

  // CHANGED ON PURPOSE (herdr's keys, and the tables keyed): 1 to 9 pick, Esc
  // answers No, in the reader's language.
  it("says the bar's words: 1 to 9 pick, Esc no, move, send", () => {
    const hints = decisionStatusView(true).hints;
    expect(hints.map(h => h.word)).toEqual(["pick", "no", "move", "send"]);
    expect(hints[0].caps[0]).toEqual({ text: "1–9", spoken: "1 to 9" });
    expect(decisionStatusView(true).label).toBe("Keys on the question");
  });
});

describe("with the flags off nothing names a Decision key", () => {
  // CHANGED ON PURPOSE (the tables keyed): the group is known by its id, and
  // its words by their message keys, in whatever language is on.
  it("the deck's own tables carry no Decision group, hint or word", () => {
    expect(KEY_HELP.map(g => g.id)).not.toContain(DECISION_KEY_GROUP.id);
    expect(KEY_HELP.map(g => g.title)).not.toContain(DECISION_KEY_GROUP.title);
    expect(keyHelpFor(true, undefined, true).map(g => g.id)).not.toContain(DECISION_KEY_GROUP.id);
    const bar = statusViewFor({ stageOpen: true, pane: null, onCard: false, zoomedOut: false, singleKeys: true, platform: "linux", viewChord: "workspace" });
    expect(bar.layer).not.toBe("decision");
    for (const view of [BOARD_HINTS, DECK_HINTS, bar.hints]) {
      expect(view.flatMap(h => h.caps.map(c => c.text))).not.toContain("1–9");
    }
  });

  it("the sheet and the bar get the Decision words only by prop; first-load files do not name them", () => {
    for (const file of ["key-help.ts", "status-hints.ts", "components/StatusBar.tsx", "components/KeyboardHelp.tsx", "screen-keys.ts"]) {
      const text = read(file);
      expect(text, file).not.toMatch(/decision-keys|components\/decision|board\.chat\.compose\.keys/);
    }
    expect(read("components/StatusBar.tsx")).toContain("extra?:");
    expect(read("components/KeyboardHelp.tsx")).toContain("extraGroups?:");
    // The card hands them over itself, while it is drawn (screen-keys.ts).
    expect(read("components/decision/DecisionCard.tsx")).toMatch(/showScreenKeys\(keysOwner\.current, keysLive/);
    expect(read("App.tsx")).toContain("extra={screenKeys?.status}");
    expect(read("components/DeckDialogs.tsx")).toContain("extraGroups={screenKeys ? [screenKeys.group] : undefined}");
  });

  // CHANGED ON PURPOSE (first use of Workspace): the deck's own 1 to 4, which
  // move the keys between Workspace's panes (use-deck-shortcuts.ts), are on
  // the sheet now, in the Workspace group where the Command Panel is on. The
  // digits stay unclaimed by every other row, and by the Decision card.
  // CHANGED ON PURPOSE (CCD-64): eight panes a window, so 1 to 8.
  it("the documented keys of the deck claim the digits only as Workspace's 1 to 8", () => {
    expect(KEY_HELP.flatMap(g => g.rows).flatMap(r => r.binds).filter(b => /^\d$/.test(b))).toEqual([]);
    const digits = keyHelpFor(true, undefined, true).flatMap(g => g.rows)
      .filter(r => !r.chord && r.binds.some(b => /^\d$/.test(b)));
    expect(digits.map(r => [r.cap, r.binds])).toEqual([["1 – 8", ["1", "2", "3", "4", "5", "6", "7", "8"]]]);
    expect(digits[0].action).not.toContain("pick");
    expect(documentedKeys().has("9")).toBe(false);
  });
});

describe("the card does not take focus", () => {
  it("never focuses an element on its own: focus() is called only after a key or a field opening", () => {
    const card = read("components/decision/DecisionCard.tsx").replace(/\/\/.*$/gm, "");
    const calls = [...card.matchAll(/\.focus\(\)/g)].length;
    expect(calls).toBe(3);
    // The row's focus follows the ring only once a key moved it (ring.current), and the field's only when the
    // reader moves INTO free mode; the third call gives the row focus back after Esc in the field.
    expect(card).toMatch(/if \(state\.focus != null && ring\.current\) rows\.current\[state\.focus\]\?\.focus\(\);/);
    expect(card).toMatch(/if \(state\.mode === "free" && was !== "free"\) input\.current\?\.focus\(\);/);
    expect(card).toMatch(/was === "free" && state\.mode !== "free" && backToRow\.current/);
    expect(card).not.toMatch(/autoFocus/);
  });

  it("answers keys only from inside its own group, and stops the ones it handles", () => {
    const card = read("components/decision/DecisionCard.tsx");
    expect(card).toMatch(/role="group"\s+aria-labelledby=\{titleId\}\s+onKeyDown=\{onKeyDown\}/);
    expect(card).not.toMatch(/addEventListener\("keydown"/);
    expect(card).toMatch(/e\.preventDefault\(\);\s*e\.stopPropagation\(\);/);
  });
});
