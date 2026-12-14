// The question the app asks the first time it runs, as dialog.showMessageBox
// options. Kept apart from main.mjs (which imports electron at its first line)
// so it can be run in a test, and so that every word of it is in one place for
// the string table the app's other dialogs will move to. English for now.
const NAME = "ccdeck";

/** Where the app lives once its window is closed: the menu bar on macOS, the
 *  system tray (the notification area) on Windows and Linux. */
export function homeOf(platform) {
  return platform === "darwin" ? "menu bar" : "tray";
}

export function firstRunQuestion(platform) {
  return {
    type: "question",
    message: `${NAME} lives in the ${homeOf(platform)}`,
    detail: "It tells you when a session needs you, even with the window closed.",
    checkboxLabel: "Start ccdeck when I log in",
    checkboxChecked: true,
    buttons: ["OK"],
  };
}
