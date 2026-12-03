import { describe, expect, it } from "vitest";
import { TITLEBAR_HEIGHT, titlebarColors, windowChrome } from "../../../desktop/window-chrome.mjs";

describe("desktop caption chrome", () => {
  it("keeps native controls on Linux and Windows", () => {
    for (const platform of ["linux", "win32"]) {
      expect(windowChrome(platform)).toMatchObject({ titleBarStyle: "hidden", titleBarOverlay: { height: 39 }, autoHideMenuBar: true });
    }
  });
  it("preserves macOS traffic lights", () => {
    expect(windowChrome("darwin")).toEqual({ titleBarStyle: "hidden", trafficLightPosition: { x: 12, y: 12 } });
  });
  it("accepts theme colours without allowing native options from a renderer", () => {
    expect(titlebarColors({ color: "#191a1c", symbolColor: "#D4D4D4", height: 200 })).toEqual({ color: "#191a1c", symbolColor: "#D4D4D4", height: 39 });
    for (const input of [null, {}, { color: "transparent", symbolColor: "#ffffff" }, { color: "#191a1c", symbolColor: "red" }]) expect(titlebarColors(input)).toBeNull();
  });
});

// Exercise the window lifecycle too: closing the old window must finish before
// creating its native replacement, or its closed handler clears the new window.
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import { placeText, WINDOW_MIN, windowPlaceToOpen } from "../../../desktop/window-place.mjs";

it("keeps the desktop modal blocker full size while painting below native chrome", () => {
  const css = readFileSync(join(__dirname, "../styles/dialogs.css"), "utf8");
  const blocker = css.match(/\.modal-backdrop\s*\{([^}]+)\}/)![1];
  expect(blocker).toMatch(/position:\s*fixed/);
  expect(blocker).toMatch(/inset:\s*0\s*;/);
  expect(blocker).toMatch(/z-index:\s*100/);
  expect(blocker).not.toMatch(/pointer-events:\s*none/);
  const paint = css.match(/:root\[data-desktop-chrome="true"\] \.modal-backdrop::before\s*\{([^}]+)\}/)![1];
  expect(paint).toMatch(/inset:\s*var\(--topbar-h\) 0 0/);
  expect(paint).toMatch(/background:\s*var\(--modal-scrim\)/);
  expect(paint).toMatch(/z-index:\s*-1/);
  expect(paint).toMatch(/pointer-events:\s*none/);
});

it("keeps an older deck usable in a visible native window", async () => {
  const windows: FakeWindow[] = [];
  class FakeWindow extends EventEmitter {
    destroyed = false;
    visible = false;
    webContents = Object.assign(new EventEmitter(), {
      isLoading: () => false,
      executeJavaScript: async () => false,
      setWindowOpenHandler: () => {},
      getUserAgent: () => "test",
      setUserAgent: () => {},
    });
    constructor(public options: Record<string, any>) { super(); windows.push(this); }
    isDestroyed() { return this.destroyed; }
    setMenuBarVisibility() {}
    loadURL() {}
    show() { this.visible = true; }
    getBounds() { return { x: 240, y: 66, width: this.options.width, height: this.options.height }; }
    isMaximized() { return false; }
    close() { this.destroyed = true; this.emit("closed"); }
  }
  const main = readFileSync(join(__dirname, "../../../desktop/main.mjs"), "utf8");
  const start = main.indexOf("function openWindow(");
  const body = main.slice(start, main.indexOf("\n}\n", start) + 2);
  const context = {
    win: null, windowOrigin: null, detached: new Map(), detachedRestorePending: false, restoreDetached: () => {}, deck: { port: 4317 },
    BrowserWindow: FakeWindow, windowChrome, join, here: "/desktop",
    process: { platform: "linux" }, app: { getVersion: () => "test", focus: () => {} },
    deckOrigin: (port: number) => `http://127.0.0.1:${port}`,
    setRegular: () => {}, trace: () => {}, offerReadyUpdate: () => {},
    desktopState: { read: () => ({}) }, screen: { getAllDisplays: () => [] }, windowPlaceToOpen, placeText, WINDOW_MIN,
  };
  runInNewContext(`${body}\nopenWindow(false);`, context);
  await windows[0].listeners("ready-to-show")[0]();
  expect(windows).toHaveLength(2);
  expect(windows[0].destroyed).toBe(true);
  expect(context.win).toBe(windows[1]);
  expect(windows[1].options.titleBarStyle).toBeUndefined();
  expect(windows[1].options.webPreferences.additionalArguments).toEqual(["--ccdeck-native-chrome"]);
  await windows[1].listeners("ready-to-show")[0]();
  expect(windows[1].visible).toBe(true);
});

// Native controls paint over renderer content. The toolbar's last pixel
// belongs to its separator and must remain below both overlay entry points.
it("leaves the caption separator visible below native controls", () => {
  for (const platform of ["win32", "linux"]) {
    const overlay = windowChrome(platform).titleBarOverlay;
    expect(overlay.height).toBeLessThanOrEqual(TITLEBAR_HEIGHT - 1);
  }
  expect(titlebarColors({ color: "#191a1c", symbolColor: "#ffffff" })!.height)
    .toBeLessThanOrEqual(TITLEBAR_HEIGHT - 1);
});
