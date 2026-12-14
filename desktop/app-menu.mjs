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

const NAME = "ccdeck";

/** What the item is called where the platform puts it. */
export function quitLabel(platform) {
  if (platform === "darwin") return `Quit ${NAME}`;
  if (platform === "win32") return "Exit";
  return "Quit";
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
export function quitQuestion(platform) {
  const icon = platform === "darwin" ? "menu bar icon" : "tray icon";
  const keeps = platform === "win32" ? "" : " Your agents keep running, and they are here again when you open it.";
  return {
    type: "question",
    message: `Quit ${NAME}?`,
    detail: `${NAME} closes, with its ${icon} and notifications.${keeps}`,
    buttons: ["Quit", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
}

/** The Quit item. `onQuit` gets the window the item was used from, which may
 *  be a detached one, or none. */
export function quitItem(platform, onQuit) {
  const item = { label: quitLabel(platform), click: (_item, window) => onQuit(window ?? null) };
  const accelerator = quitAccelerator(platform);
  if (accelerator) item.accelerator = accelerator;
  return item;
}

/** The whole menu, for Menu.buildFromTemplate. */
export function appMenuTemplate({ platform, onQuit }) {
  const quit = quitItem(platform, onQuit);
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
      { label: "File", submenu: [{ role: "close" }] },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ];
  }
  return [
    { label: "File", submenu: [{ role: "close" }, quit] },
    { label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    { label: "View", submenu: [{ role: "reload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { role: "togglefullscreen" }] },
    { label: "Window", submenu: [{ role: "minimize" }, { role: "zoom" }] },
  ];
}
