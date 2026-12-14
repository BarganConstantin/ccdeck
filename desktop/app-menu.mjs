// The window's menu: the menu bar on macOS, File / Edit / View / Window on
// Windows and Linux. Every item is Electron's own role but one: Quit.
//
// QUIT ASKS FIRST. Cmd+Q sits beside Cmd+W, Cmd+A and Cmd+Tab, and Electron's
// Quit item ended ccdeck at the first touch: the window, the menu bar icon and
// every notification gone in the middle of work, by a key pressed on the way
// to another. The item here asks before it quits, every time, and Cancel is
// the answer Return gives, so typing on after a slip cannot confirm it. The
// same shortcut pressed again while the question is open is the quick way
// through for someone who meant it.
//
// ONLY THIS ITEM ASKS. The tray's Quit is two deliberate clicks away from the
// keyboard. The Dock's Quit, logging out, Restart to update and the app's own
// restarts never pass through this menu, so none of them waits on a question
// nobody is there to answer.
//
// macOS has no Help menu here: Electron's default one linked to Electron's
// own website, not to anything of ccdeck's.

import { DEFAULT_LANGUAGE, t } from "./messages.mjs";

const NAME = "ccdeck";

/** What the item is called where the platform puts it. */
export function quitLabel(platform, language = DEFAULT_LANGUAGE) {
  if (platform === "darwin") return t(language, "quitApp");
  return t(language, platform === "win32" ? "menu.exit" : "menu.quit");
}

/** The same keys Electron's own Quit item had: Cmd+Q on macOS, Ctrl+Q on
 *  Linux, none on Windows, where Alt+F4 belongs to the window. */
export function quitAccelerator(platform) {
  if (platform === "darwin") return "Command+Q";
  if (platform === "win32") return undefined;
  return "Ctrl+Q";
}

/** The question, as dialog.showMessageBox options. Button 0 quits; Cancel is
 *  both the default and the escape. macOS and Linux keep the agents' terminals
 *  in tmux, which outlives the deck, so there the question can promise that. */
export function quitQuestion(platform, language = DEFAULT_LANGUAGE) {
  const key = platform === "darwin" || platform === "win32" ? platform : "linux";
  return {
    type: "question",
    message: t(language, "quit.message"),
    detail: t(language, `quit.detail.${key}`),
    buttons: [t(language, "quit.quit"), t(language, "quit.cancel")],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
}

/** The Quit item. `onQuit` gets the window the item was used from, which may
 *  be a detached one, or none. */
export function quitItem(platform, onQuit, language = DEFAULT_LANGUAGE) {
  const item = { label: quitLabel(platform, language), click: (_item, window) => onQuit(window ?? null) };
  const accelerator = quitAccelerator(platform);
  if (accelerator) item.accelerator = accelerator;
  return item;
}

/** The whole menu, for Menu.buildFromTemplate. */
export function appMenuTemplate({ platform, onQuit, language = DEFAULT_LANGUAGE }) {
  const quit = quitItem(platform, onQuit, language);
  const word = key => t(language, key);
  if (platform === "darwin") {
    return [
      {
        label: NAME,
        submenu: [
          { role: "about" },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          quit,
        ],
      },
      // Written out: Electron's own File menu carries a Quit item on other
      // platforms, and this menu must hold exactly one, the one that asks.
      { label: word("menu.file"), submenu: [{ role: "close" }] },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ];
  }
  return [
    { label: word("menu.file"), submenu: [{ role: "close" }, quit] },
    { label: word("menu.edit"), submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    { label: word("menu.view"), submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "togglefullscreen" }] },
    { label: word("menu.window"), submenu: [{ role: "minimize" }, { role: "zoom" }] },
  ];
}
