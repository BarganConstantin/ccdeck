// Quit from the window's menu, and its shortcut, asks before it quits
// (desktop/app-menu.mjs). Cmd+Q pressed by mistake ended ccdeck at once;
// Electron's own Quit item gave no way to stop it, so the menu spells that one
// item itself. Run rather than read, except the wiring in main.mjs, which
// imports electron at its first line.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { appMenuTemplate, quitAccelerator, quitItem, quitLabel, quitQuestion } from "../../../desktop/app-menu.mjs";

type Item = { label?: string; role?: string; type?: string; accelerator?: string; submenu?: Item[]; click?: (item: unknown, window?: unknown) => unknown };

const desktop = (file: string) => readFileSync(fileURLToPath(new URL(`../../../desktop/${file}`, import.meta.url)), "utf8");
const PLATFORMS = ["darwin", "linux", "win32"] as const;

/** Every item of a menu template, depth first. */
function walk(items: Item[]): Item[] {
  return items.flatMap(item => [item, ...walk(item.submenu ?? [])]);
}
const quitOf = (items: Item[]) => walk(items).find(item => /^(Quit|Exit)/.test(item.label ?? ""));

describe("the question", () => {
  it("quits on its first button and cancels on Return and Escape", () => {
    for (const platform of PLATFORMS) {
      const q = quitQuestion(platform);
      expect(q.buttons).toEqual(["Quit", "Cancel"]);
      expect(q.defaultId).toBe(1);
      expect(q.cancelId).toBe(1);
      expect(q.message).toBe("Quit ccdeck?");
    }
  });

  it("names what closes in the platform's words", () => {
    expect(quitQuestion("darwin").detail).toContain("menu bar icon");
    expect(quitQuestion("linux").detail).toContain("tray icon");
    expect(quitQuestion("win32").detail).toContain("tray icon");
  });

  it("promises the agents keep running only where tmux keeps them", () => {
    expect(quitQuestion("darwin").detail).toContain("Your agents keep running");
    expect(quitQuestion("linux").detail).toContain("Your agents keep running");
    expect(quitQuestion("win32").detail).not.toContain("agents");
  });
});

describe("the Quit item", () => {
  it("keeps the keys Electron's own item had", () => {
    expect(quitAccelerator("darwin")).toBe("Command+Q");
    expect(quitAccelerator("linux")).toBe("Ctrl+Q");
    expect(quitAccelerator("win32")).toBeUndefined();
    expect(quitItem("win32", vi.fn())).not.toHaveProperty("accelerator");
  });

  it("is called what the platform calls it", () => {
    expect(quitLabel("darwin")).toBe("Quit ccdeck");
    expect(quitLabel("linux")).toBe("Quit");
    expect(quitLabel("win32")).toBe("Exit");
  });

  it("asks through onQuit with the window it was used from, never quitting by itself", () => {
    const onQuit = vi.fn();
    const item = quitItem("darwin", onQuit) as Item;
    expect(item.role).toBeUndefined();
    const window = { id: 7 };
    item.click?.({}, window);
    expect(onQuit).toHaveBeenLastCalledWith(window);
    item.click?.({}, undefined);
    expect(onQuit).toHaveBeenLastCalledWith(null);
  });
});

describe("the menu", () => {
  it("has no Electron Quit role left anywhere, on any platform", () => {
    for (const platform of PLATFORMS) {
      const items = walk(appMenuTemplate({ platform, onQuit: vi.fn() }) as Item[]);
      expect(items.filter(item => item.role === "quit" || item.role === "appMenu")).toEqual([]);
      expect(items.filter(item => /^(Quit|Exit)/.test(item.label ?? ""))).toHaveLength(1);
    }
  });

  it("macOS: the app menu Electron gave, with the asking Quit last, and the usual menus after it", () => {
    const menu = appMenuTemplate({ platform: "darwin", onQuit: vi.fn() }) as Item[];
    expect(menu[0].label).toBe("ccdeck");
    expect(menu[0].submenu?.map(i => i.role ?? i.type ?? i.label)).toEqual(
      ["about", "separator", "services", "separator", "hide", "hideOthers", "unhide", "separator", "Quit ccdeck"]);
    expect(menu.slice(1).map(i => i.role ?? i.label)).toEqual(["File", "editMenu", "viewMenu", "windowMenu"]);
    // Written out, not role "fileMenu": Electron's File menu holds a Quit role
    // everywhere but macOS, and that would be a second, silent Quit.
    expect(menu[1].submenu?.map(i => i.role)).toEqual(["close"]);
    expect(quitOf(menu)?.accelerator).toBe("Command+Q");
  });

  it("Windows and Linux: the same four menus as before, Quit in File after Close", () => {
    for (const platform of ["linux", "win32"] as const) {
      const menu = appMenuTemplate({ platform, onQuit: vi.fn() }) as Item[];
      expect(menu.map(i => i.label)).toEqual(["File", "Edit", "View", "Window"]);
      expect(menu[0].submenu?.[0].role).toBe("close");
      expect(menu[0].submenu?.[1].label).toBe(quitLabel(platform));
    }
  });

  it("the shortcut reaches the same asking item as a click", () => {
    const onQuit = vi.fn();
    quitOf(appMenuTemplate({ platform: "darwin", onQuit }) as Item[])?.click?.({}, null);
    expect(onQuit).toHaveBeenCalledTimes(1);
  });
});

describe("main.mjs", () => {
  const main = desktop("main.mjs");
  const ask = main.slice(main.indexOf("async function askToQuit("), main.indexOf("// Quit stops this app's own deck"));

  it("builds the menu from app-menu.mjs on every platform, with askToQuit", () => {
    expect(main).toMatch(/Menu\.setApplicationMenu\(Menu\.buildFromTemplate\(appMenuTemplate\(\{ platform: process\.platform, onQuit: askToQuit, language: language\(\) \}\)\)\)/);
    expect(main).not.toMatch(/role: "quit"/);
    expect(main).not.toMatch(/if \(process\.platform !== "darwin"\) \{\s*Menu\.setApplicationMenu/);
  });

  it("quits only on the first button, and a second Quit while asking goes through", () => {
    expect(ask).toMatch(/if \(response === 0\) app\.quit\(\);/);
    expect(ask).toMatch(/if \(askingToQuit\) \{ app\.quit\(\); return; \}/);
    expect(ask).toMatch(/if \(appQuitting\) return;/);
  });

  it("counts as a question on screen while it asks, so the window is not closed under it", () => {
    expect(ask).toMatch(/asking \+= 1;/);
    expect(ask).toMatch(/finally \{\s*asking -= 1;\s*askingToQuit = false;/);
  });

  it("leaves the tray's Quit and the app's own quits as they were", () => {
    expect(main).toMatch(/quit: \(\) => app\.quit\(\),/);
    expect(desktop("tray-menu.mjs")).toMatch(/\{ label: say\("quitApp"\), click: \(\) => on\.quit\(\) \}/);
  });

  it("ships app-menu.mjs in the packaged app", () => {
    expect(desktop("electron-builder.config.cjs")).toContain('"app-menu.mjs"');
  });
});
