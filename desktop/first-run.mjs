// The question the app asks the first time it runs, as dialog.showMessageBox
// options. Kept apart from main.mjs (which imports electron at its first line)
// so it can be run in a test. Its words are in messages.mjs with the app's
// other dialogs, in the language the app was handed.
import { DEFAULT_LANGUAGE, t } from "./messages.mjs";

/** Start at login is offered ticked on macOS, where a menu bar app usually
 *  starts with the session, and unticked on Windows and Linux, where the user
 *  opts in. The answer only sets the login item; it can be changed later from
 *  the tray menu. */
export function startsAtLoginByDefault(platform) {
  return platform === "darwin";
}

export function firstRunQuestion(platform, language = DEFAULT_LANGUAGE) {
  return {
    type: "question",
    message: t(language, platform === "darwin" ? "firstRun.message.menuBar" : "firstRun.message.tray"),
    detail: t(language, "firstRun.detail"),
    checkboxLabel: t(language, "firstRun.login"),
    checkboxChecked: startsAtLoginByDefault(platform),
    buttons: [t(language, "common.ok")],
  };
}
