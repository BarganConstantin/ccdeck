// The desktop app's menu and the terminal pane's keys (#23's first half). On
// Windows and Linux the app's menu binds Ctrl+R (reload), Ctrl+W, Ctrl+Q and,
// through Edit, Ctrl+C, Ctrl+V, Ctrl+A and Ctrl+Z, and a menu shortcut is taken
// before the page sees the key: in the pane, Ctrl+R reloaded the deck instead
// of reaching Claude Code's history search. While the pane has the keys, the
// window ignores the menu's shortcuts. Read off the source, the way the other
// desktop bridges are pinned (notification-audio-store-1207.test.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { askDesktopPaste, tellDesktopKeys } from "../desktop-keys";

const desktop = (name: string) => readFileSync(fileURLToPath(new URL(`../../../desktop/${name}`, import.meta.url)), "utf8");
const web = (name: string) => readFileSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), "utf8");

describe("the bridge", () => {
  const preload = desktop("preload.cjs");
  const main = desktop("main.mjs");

  it("exposes one call that carries a boolean and nothing else", () => {
    expect(preload.match(/exposeInMainWorld\("ccdeckTerminal"/g)).toHaveLength(1);
    expect(preload).toMatch(/keys: owned => ipcRenderer\.invoke\("ccdeck:terminal:keys", owned === true\)/);
  });

  it("answers only the deck's own page, in its main frame, and leaves macOS menus alone", () => {
    const handler = main.match(/function installTerminalKeysIpc\(\) \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(handler).toMatch(/if \(!fromDeckPage\(event\) \|\| event\.senderFrame !== event\.sender\.mainFrame\) return;/);
    expect(handler).toMatch(/if \(process\.platform === "darwin"\) return;/);
    expect(handler).toMatch(/event\.sender\.setIgnoreMenuShortcuts\(owned === true\)/);
    expect(main).toMatch(/installWindowChromeIpc\(\);\n\s+installTerminalKeysIpc\(\);/);
  });

  it("gives the menu its keys back when the page goes, not on a same-page navigation", () => {
    expect(main).toMatch(/contents\.on\("did-start-navigation", \(details\) => \{\n\s+if \(details\?\.isMainFrame && !details\.isSameDocument\) contents\.setIgnoreMenuShortcuts\(false\);/);
  });

  it("is told by the stage whenever the pane's keys change hands, and given back when the stage goes", () => {
    // CHANGED ON PURPOSE (internal #102): with panes side by side each stage
    // says it through pane-keys.ts, which tells the app once for all of them:
    // held while any pane holds the keys, so the pane they left cannot hand
    // the menu's shortcuts back while the pane they went to types. With one
    // pane it tells the app what the stage itself used to (pane-keys.test.ts).
    const stage = web("components/terminal/TerminalStage.tsx");
    expect(stage).toMatch(/useEffect\(\(\) => \{ paneHoldsKeys\(keysToken\.current, session\.keysOwner === "pane"\); \}, \[session\.keysOwner\]\);/);
    expect(stage).toMatch(/useEffect\(\(\) => \{ const me = keysToken\.current; return \(\) => paneHoldsKeys\(me, false\); \}, \[\]\);/);
    const panes = web("pane-keys.ts");
    expect(panes).toContain('import { tellDesktopKeys } from "./desktop-keys";');
    expect(panes).toMatch(/tell: tellDesktopKeys,/);
    expect(panes).toMatch(/const now = holders\.size > 0;\n\s+deps\.tell\(now\);/);
  });
});

describe("tellDesktopKeys", () => {
  const g = globalThis as Record<string, unknown>;
  afterEach(() => { delete g.window; });

  it("passes the pane's ownership to the app as a boolean", () => {
    const keys = vi.fn(() => Promise.resolve());
    g.window = { ccdeckTerminal: { keys } };
    tellDesktopKeys(true);
    tellDesktopKeys(false);
    expect(keys.mock.calls).toEqual([[true], [false]]);
  });

  it("does nothing in a browser, and swallows an app that refuses", async () => {
    g.window = {};
    expect(() => tellDesktopKeys(true)).not.toThrow();
    g.window = { ccdeckTerminal: { keys: () => Promise.reject(new Error("no handler")) } };
    expect(() => tellDesktopKeys(true)).not.toThrow();
    g.window = { ccdeckTerminal: { keys: () => { throw new Error("old app"); } } };
    expect(() => tellDesktopKeys(true)).not.toThrow();
    await Promise.resolve();
  });
});

// CTRL+V ON A MAC KEYBOARD (ctrl-v-paste.ts). A Mac's browser pastes on Cmd+V
// only, so the pane asks the app to paste, as Cmd+V would. The app pastes only
// for a Ctrl+V the person pressed in that same window a moment before: a page
// can ask, but cannot make the app read the clipboard on its own.
describe("Ctrl+V's paste in the desktop app on a Mac", () => {
  const preload = desktop("preload.cjs");
  const main = desktop("main.mjs");
  const handler = main.match(/function installTerminalPasteIpc\(\) \{[\s\S]*?\n\}/)?.[0] ?? "";

  it("exposes a call that carries nothing from the page", () => {
    expect(preload).toMatch(/paste: \(\) => ipcRenderer\.invoke\("ccdeck:terminal:paste"\),/);
  });

  it("is a Mac's only, and installed with the other terminal bridges", () => {
    expect(handler).toMatch(/if \(process\.platform !== "darwin"\) return;/);
    expect(main).toMatch(/installFolderPickerIpc\(\);\n\s+installTerminalPasteIpc\(\);/);
  });

  it("pastes only for the deck's own page, its main frame, focused, after a Ctrl+V of the person's own, once", () => {
    expect(main).toMatch(/const CTRL_V_FRESH_MS = 1000;/);
    expect(handler).toMatch(/contents\.on\("before-input-event", \(_e, input\) => \{\n\s+if \(input\?\.type === "keyDown" && isCtrlV\(input\)\) ctrlVAt\.set\(contents, Date\.now\(\)\);/);
    expect(handler).toMatch(/if \(!fromDeckPage\(event\) \|\| event\.senderFrame !== event\.sender\.mainFrame\) return false;/);
    expect(handler).toMatch(/const at = ctrlVAt\.get\(event\.sender\);\n\s+ctrlVAt\.delete\(event\.sender\);/);
    expect(handler).toMatch(/if \(typeof at !== "number" \|\| Date\.now\(\) - at > CTRL_V_FRESH_MS\) return false;/);
    expect(handler).toMatch(/if \(!event\.sender\.isFocused\(\)\) return false;\n\s+event\.sender\.paste\(\);\n\s+return true;/);
  });

  it("counts Ctrl+V alone: not Cmd+V, Ctrl+Shift+V or Ctrl+Option+V", () => {
    const isCtrlV = main.match(/function isCtrlV\(input\) \{[\s\S]*?\n\}/)?.[0] ?? "";
    // eslint-disable-next-line no-new-func
    const run = new Function(`${isCtrlV}; return isCtrlV;`)() as (input: Record<string, unknown>) => boolean;
    expect(run({ control: true, key: "v" })).toBe(true);
    expect(run({ control: true, key: "V" }), "Caps Lock").toBe(true);
    expect(run({ control: true, key: "м", code: "KeyV" }), "a Cyrillic layout's V key").toBe(true);
    expect(run({ meta: true, key: "v" })).toBe(false);
    expect(run({ control: true, shift: true, key: "v" })).toBe(false);
    expect(run({ control: true, alt: true, key: "v" })).toBe(false);
    expect(run({ control: true, meta: true, key: "v" })).toBe(false);
    expect(run({ control: true, key: "c" })).toBe(false);
    expect(run({})).toBe(false);
  });
});

describe("askDesktopPaste", () => {
  const g = globalThis as Record<string, unknown>;
  afterEach(() => { delete g.window; });

  it("is true only when the app answers that it pasted", async () => {
    g.window = { ccdeckTerminal: { keys: vi.fn(), paste: () => Promise.resolve(true) } };
    expect(await askDesktopPaste()).toBe(true);
    g.window = { ccdeckTerminal: { keys: vi.fn(), paste: () => Promise.resolve(false) } };
    expect(await askDesktopPaste(), "no Ctrl+V of the person's own").toBe(false);
    g.window = { ccdeckTerminal: { keys: vi.fn(), paste: () => Promise.resolve("yes") } };
    expect(await askDesktopPaste()).toBe(false);
  });

  it("is false in a browser and in an app older than the call, and never throws", async () => {
    g.window = {};
    expect(await askDesktopPaste()).toBe(false);
    g.window = { ccdeckTerminal: { keys: vi.fn() } };
    expect(await askDesktopPaste(), "an app with the keys bridge only").toBe(false);
    g.window = { ccdeckTerminal: { keys: vi.fn(), paste: () => Promise.reject(new Error("no handler")) } };
    expect(await askDesktopPaste()).toBe(false);
    g.window = { ccdeckTerminal: { keys: vi.fn(), paste: () => { throw new Error("old app"); } } };
    expect(await askDesktopPaste()).toBe(false);
  });
});
