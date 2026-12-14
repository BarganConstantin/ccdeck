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

/** Start at login is offered ticked on macOS, where a menu bar app usually
 *  starts with the session, and unticked on Windows and Linux, where the user
 *  opts in. The answer only sets the login item; it can be changed later from
 *  the tray menu. */
export function startsAtLoginByDefault(platform) {
  return platform === "darwin";
}

export function firstRunQuestion(platform) {
  return {
    type: "question",
    message: `${NAME} lives in the ${homeOf(platform)}`,
    detail: "It tells you when a session needs you, even with the window closed.",
    checkboxLabel: "Start ccdeck when I log in",
    checkboxChecked: startsAtLoginByDefault(platform),
    buttons: ["OK"],
  };
}
