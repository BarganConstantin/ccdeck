// Terminal tear-off, desktop half: the pure rules of detached windows
// (desktop/detached-windows.mjs) and, read off the sources the way the other
// desktop bridges are pinned, the preload's door and main.mjs's gates.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  addDetached, canOpen, DETACHED_CAP, DETACHED_SIZE, isCloseIntent, isDetachedId, placeNew, placeRestored,
  pointOf, readDetached, removeDetached, sizeOf, updateDetached,
} from "../../../desktop/detached-windows.mjs";

const desktop = (name: string) => readFileSync(fileURLToPath(new URL(`../../../desktop/${name}`, import.meta.url)), "utf8");

const left = { x: 0, y: 0, width: 1920, height: 1040 };
const right = { x: 1920, y: 0, width: 1280, height: 1000 };

describe("ids, intents and arguments from the page", () => {
  it("accepts only ids the web side makes", () => {
    expect(isDetachedId("w-abc123")).toBe(true);
    expect(isDetachedId("w-abcdefghij123")).toBe(false);
    expect(isDetachedId("w-abc12")).toBe(false);
    expect(isDetachedId("w-ABC123")).toBe(false);
    expect(isDetachedId("main")).toBe(false);
    expect(isDetachedId("w-abc123\n")).toBe(false);
    expect(isDetachedId(12)).toBe(false);
    expect(isDetachedId(undefined)).toBe(false);
  });

  it("knows two close intents", () => {
    expect(isCloseIntent("back")).toBe(true);
    expect(isCloseIntent("close")).toBe(true);
    expect(isCloseIntent("unload")).toBe(false);
    expect(isCloseIntent(undefined)).toBe(false);
  });

  it("reads points and sizes only when their numbers are finite", () => {
    expect(pointOf({ x: 1, y: -2 })).toEqual({ x: 1, y: -2 });
    expect(pointOf({ x: NaN, y: 0 })).toBeNull();
    expect(pointOf({ x: "1", y: 0 })).toBeNull();
    expect(pointOf(null)).toBeNull();
    expect(sizeOf({ width: 800, height: 500 })).toEqual({ width: 800, height: 500 });
    expect(sizeOf({ width: 0, height: 500 })).toBeNull();
    expect(sizeOf({ width: Infinity, height: 500 })).toBeNull();
    expect(sizeOf({ width: 1e9, height: 500 })).toBeNull();
  });
});

describe("the cap", () => {
  it("is three, and opening one that is already open is not a new window", () => {
    expect(DETACHED_CAP).toBe(3);
    expect(canOpen("w-aaaaaa", [])).toEqual({ ok: true, existing: false });
    expect(canOpen("w-dddddd", ["w-aaaaaa", "w-bbbbbb", "w-cccccc"])).toEqual({ ok: false, reason: "cap" });
    expect(canOpen("w-bbbbbb", ["w-aaaaaa", "w-bbbbbb", "w-cccccc"])).toEqual({ ok: true, existing: true });
    expect(canOpen("nope", [])).toEqual({ ok: false, reason: "id" });
  });
});

describe("where a new window opens", () => {
  it("puts its top-left at the point, on the display that point is on", () => {
    expect(placeNew({ x: 2100, y: 200 }, undefined, [left, right], null, left)).toEqual({ x: 2100, y: 200, ...DETACHED_SIZE });
  });

  it("clamps it into that display's work area", () => {
    const b = placeNew({ x: 3150, y: 950 }, { width: 900, height: 600 }, [left, right], null, left);
    expect(b).toEqual({ x: 3200 - 900, y: 1000 - 600, width: 900, height: 600 });
    const c = placeNew({ x: -300, y: -50 }, undefined, [left, right], null, left);
    expect(c.x).toBe(0);
    expect(c.y).toBe(0);
  });

  it("uses the nearest display for a point in the gap, and never grows past the display", () => {
    const b = placeNew({ x: 99999, y: 10 }, { width: 5000, height: 5000 }, [left, right], null, left);
    expect(b).toEqual({ x: 1920, y: 0, width: 1280, height: 1000 });
  });

  it("falls back to the cursor, then to the primary display's middle", () => {
    expect(placeNew(undefined, undefined, [left, right], { x: 2000, y: 100 }, left).x).toBe(2000);
    expect(placeNew("garbage", undefined, [left], null, left)).toEqual({ x: 510, y: 220, ...DETACHED_SIZE });
  });

  it("leaves x and y out when there is no display at all", () => {
    expect(placeNew(undefined, undefined, [], null, null)).toEqual({ ...DETACHED_SIZE });
  });
});

describe("where a remembered window opens again", () => {
  it("opens where it was while its display is connected", () => {
    const saved = { x: 2000, y: 100, width: 1000, height: 700 };
    expect(placeRestored(saved, [left, right], left)).toEqual(saved);
  });

  it("moves one that is partly off its display inside", () => {
    expect(placeRestored({ x: 3000, y: 100, width: 1000, height: 700 }, [left, right], left))
      .toEqual({ x: 2200, y: 100, width: 1000, height: 700 });
  });

  it("goes to the middle of the primary display when its display is gone, keeping its size", () => {
    expect(placeRestored({ x: 5000, y: 100, width: 1000, height: 700 }, [left], left))
      .toEqual({ x: 460, y: 170, width: 1000, height: 700 });
  });

  it("uses the default size for a window with no usable bounds", () => {
    expect(placeRestored(null, [left], left)).toEqual({ x: 510, y: 220, ...DETACHED_SIZE });
  });
});

describe("the remembered list", () => {
  const a = { id: "w-aaaaaa", bounds: { x: 1, y: 2, width: 800, height: 600 }, maximized: false };
  const b = { id: "w-bbbbbb", bounds: { x: 3, y: 4, width: 900, height: 500 }, maximized: true };

  it("drops what is not a window, duplicates and anything past the cap", () => {
    const junk = [a, a, { id: "bad" }, null, 5, b, { id: "w-cccccc" }, { id: "w-dddddd" }];
    expect(readDetached(junk).map(e => e.id)).toEqual(["w-aaaaaa", "w-bbbbbb", "w-cccccc"]);
    expect(readDetached("nope")).toEqual([]);
    expect(readDetached([{ id: "w-cccccc", bounds: { x: NaN } }])[0]).toEqual({ id: "w-cccccc", bounds: null, maximized: false });
  });

  it("adds, replaces, removes and updates by id", () => {
    let list = addDetached([], a);
    list = addDetached(list, b);
    expect(list).toEqual([a, b]);
    expect(addDetached(list, { ...a, maximized: true })[0].maximized).toBe(true);
    expect(removeDetached(list, "w-aaaaaa")).toEqual([b]);
    expect(updateDetached(list, "w-bbbbbb", { maximized: false, bounds: { x: 9, y: 9, width: 700, height: 500 } })[1])
      .toEqual({ id: "w-bbbbbb", bounds: { x: 9, y: 9, width: 700, height: 500 }, maximized: false });
  });

  it("does not bring back a window that was removed when it reports a late move", () => {
    expect(updateDetached([a], "w-bbbbbb", { maximized: true })).toEqual([a]);
  });

  it("holds the cap when a fourth is added", () => {
    const four = ["w-aaaaaa", "w-bbbbbb", "w-cccccc", "w-dddddd"].reduce((l, id) => addDetached(l, { id }), [] as unknown[]);
    expect(four).toHaveLength(3);
  });
});

describe("the preload and main.mjs", () => {
  const preload = desktop("preload.cjs");
  const main = desktop("main.mjs");

  it("exposes ccdeckWindows whatever the chrome, with the contract's calls", () => {
    expect(preload).toMatch(/\nconst closedListeners = new Set\(\);/);
    const at = preload.indexOf('exposeInMainWorld("ccdeckWindows"');
    expect(at).toBeGreaterThan(0);
    // The only line that tests for native chrome guards ccdeckWindow, not this.
    expect(preload).toMatch(/if \(!process\.argv\.includes\("--ccdeck-native-chrome"\)\) contextBridge\.exposeInMainWorld\("ccdeckWindow"/);
    expect(preload.slice(at)).not.toContain("--ccdeck-native-chrome");
    for (const call of ["open", "focus", "list", "close", "onClosed"]) expect(preload.slice(at)).toContain(`${call}:`);
    for (const channel of ["open", "focus", "list", "close"]) expect(preload).toContain(`"ccdeck:windows:${channel}"`);
    expect(preload).toContain('"ccdeck:windows:closed"');
  });

  it("restores the saved windows from the main window's shown path, one at a time, without taking focus", () => {
    const afterLoad = main.slice(main.indexOf("win.loadURL(`${windowOrigin}/`)"), main.indexOf("// ── detached windows"));
    expect(afterLoad).not.toContain("restoreDetached()");
    const shown = main.indexOf("created.show();\n    trace(`open: shown at");
    expect(shown).toBeGreaterThan(0);
    const restore = main.indexOf("restoreDetached();", shown);
    expect(restore).toBeGreaterThan(shown);
    expect(main.slice(shown, restore)).toContain("detachedRestorePending = false;");
    expect(main).toContain("restoreInSequence(entries");
    expect(main).toContain("created.showInactive()");
    expect(main).toContain("for (const id of restoreQueue)");
  });

  it("tells the main page why a window closed, and holds what was said before anyone listened", () => {
    // The preload listens from the start and keeps a few, for a main page made
    // for a Back (the window was closed to the tray).
    expect(preload).toMatch(/ipcRenderer\.on\("ccdeck:windows:closed", \(_event, note\) =>/);
    expect(preload).toContain("const MAX_HELD_CLOSED = 8;");
    expect(preload).toContain("heldClosed.splice(0)");
    expect(preload).toContain("cb(id, intent)");
    expect(main).toContain('sendClosed({ id, intent: each.intent === "back" ? "back" : "close" });');
    // Until the main page has loaded, the note waits.
    expect(main).toContain("const pendingClosed = [];");
    expect(main).toMatch(/win\.webContents\.on\("did-finish-load", \(\) => \{[\s\S]*?pendingClosed\.splice\(0\)/);
  });

  it("keeps the main-page-only handlers behind fromMainPage", () => {
    expect(main).toMatch(/function fromMainPage\(event\) \{\n\s+return fromDeckPage\(event\) && isMainSender\(event\);/);
    expect(main).toMatch(/SESSION_TAKE_CHANNEL, event => \{\n\s+if \(!fromMainPage\(event\)/);
    expect(main).toMatch(/"ccdeck:window:colors", \(event, value\) => \{\n\s+if \(!fromMainPage\(event\)/);
    expect(main).toMatch(/"ccdeck:window:menu", event => \{\n\s+if \(!fromMainPage\(event\)/);
    expect(main.match(/"ccdeck:folder:choose"[\s\S]*?choosingFolder\) return null/)?.[0]).toContain("if (!isMainSender(event)) return null;");
    expect(main).toMatch(/if \(!fromMainPage\(event\)\) throw new Error\("Notification audio/);
  });

  it("opens detached windows natively, never on top, and records the list before quitting", () => {
    const open = main.match(/function openDetached\([\s\S]*?\n\}\n/)?.[0] ?? "";
    expect(open).toContain('additionalArguments: ["--ccdeck-native-chrome", `--ccdeck-detached=${id}`]');
    expect(open).not.toContain("windowChrome");
    expect(open).not.toMatch(/alwaysOnTop|setAlwaysOnTop/);
    expect(open).toContain("created.removeMenu()");
    expect(open).toContain("showInactive");
    expect(main).toMatch(/if \(!appQuitting\) \{\n\s+appQuitting = true;\n\s+keepAllDetached\(\);/);
    expect(open).toMatch(/if \(appQuitting\) return;/);
  });
});
