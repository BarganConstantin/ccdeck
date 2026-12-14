import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { matchesReadyUpdate, restartReadyUpdate } from "../../../desktop/window-update.mjs";
import { MESSAGES } from "../../../desktop/messages.mjs";
import { clientText } from "./client-source";
import shellEn from "../i18n/areas/shell/en";
import {
  desktopAppVersion,
  readDesktopUpdate,
  readyChipCopy,
  readyDesktopUpdate,
  RESTART_TO_UPDATE_MSG,
  trayMenuName,
  UPDATE_RESTART_WAIT_MS,
  updateRestartFailureText,
  updateRestartRefusal,
  type UpdateRestartFailure,
} from "../desktop-update";

// CHANGED ON PURPOSE (the UI in every language): the label is a key now, read
// here through the English catalog.
const RESTART_TO_UPDATE = shellEn[RESTART_TO_UPDATE_MSG];

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

// Read across the whole client rather than App.tsx: the updater's state, its
// press rule and the stream event that releases a press moved to
// use-desktop-update.ts, and what these cases pin is the discipline, not the file.

describe("desktop update state in the window", () => {
  it("accepts known states and requires a version for ready", () => {
    expect(readDesktopUpdate({ status: "downloading", version: " 3.28.0 " }))
      .toEqual({ status: "downloading", version: "3.28.0" });
    expect(readDesktopUpdate({ status: "ready", version: "3.28.0" }))
      .toEqual({ status: "ready", version: "3.28.0" });
    expect(readDesktopUpdate({ status: "ready", version: "" })).toBeNull();
    expect(readDesktopUpdate({ status: "invented", version: "3.28.0" })).toBeNull();
    expect(readDesktopUpdate(null)).toBeNull();
  });

  it("only exposes an actionable update when Electron reported ready", () => {
    expect(readyDesktopUpdate({ status: "ready", version: "3.28.0" }))
      .toEqual({ version: "3.28.0" });
    expect(readyDesktopUpdate({ status: "downloading", version: "3.28.0" })).toBeNull();
    expect(readyDesktopUpdate(null)).toBeNull();
  });

  it("names the app's own version as the one being updated, not the deck's", () => {
    // The app may be attached to an npm deck at another version entirely.
    expect(desktopAppVersion("Mozilla/5.0 Chrome/140 Electron/38 ccdeck-desktop/3.28.1")).toBe("3.28.1");
    expect(desktopAppVersion("Mozilla/5.0 ccdeck-desktop/3.29.0-beta.1 extra")).toBe("3.29.0-beta.1");
    expect(desktopAppVersion("Mozilla/5.0 Chrome/140")).toBeNull();
  });
});

describe("the native restart gate", () => {
  it("restarts only the exact version Electron still considers ready", () => {
    const restartNow = vi.fn();
    const updater = { state: { status: "ready", version: "3.28.0" }, restartNow };

    expect(restartReadyUpdate(updater, "3.28.0")).toBe(true);
    expect(restartNow).toHaveBeenCalledTimes(1);

    restartNow.mockClear();
    expect(restartReadyUpdate(updater, "3.28.1")).toBe(false);
    expect(restartReadyUpdate({ ...updater, state: { status: "downloading", version: "3.28.0" } }, "3.28.0")).toBe(false);
    expect(restartNow).not.toHaveBeenCalled();
  });

  it("holds the window's 'shown' notice to the same exact-version test", () => {
    const updater = { state: { status: "ready", version: "3.28.0" } };
    expect(matchesReadyUpdate(updater, " 3.28.0 ")).toBe(true);
    expect(matchesReadyUpdate(updater, "3.28.1")).toBe(false);
    expect(matchesReadyUpdate(updater, "")).toBe(false);
    expect(matchesReadyUpdate(updater, 3.28)).toBe(false);
    expect(matchesReadyUpdate({ state: { status: "downloading", version: "3.28.0" } }, "3.28.0")).toBe(false);
    expect(matchesReadyUpdate(null, "3.28.0")).toBe(false);
  });
});

describe("the one-button window wiring", () => {
  it("publishes updater state and routes the window request through the native gate", () => {
    const main = read("../../../desktop/main.mjs");
    const config = read("../../../desktop/electron-builder.config.cjs");
    // CHANGED ON PURPOSE: the post also carries why an update could not be
    // taken (`kind`), only when the updater knows it.
    expect(main).toContain('deckJson(deck, "/api/desktop-update", { method: "POST", body: { status, version, ...(kind ? { kind } : {}), canCheck: true } })');
    expect(main).toContain("restartReadyUpdate(updater, version)");
    // The window having shown the offer counts as this version's one notice,
    // so the native sheet does not ask again on top of it (#1182).
    expect(main).toMatch(/updateSeen: request => \{[\s\S]*?rememberUpdateNotice\(/);
    expect(config).toContain('"window-update.mjs"');
  });

  it("shows the verified target version and one Restart to update action", () => {
    const app = clientText();
    const modal = read("../components/ReleaseNotesModal.tsx");
    // Three links, each in the file that owns it: the stream hands the frame
    // on, App.tsx binds it to the updater's handler, and the handler ignores it
    // outside the desktop app. This used to be one lazy match from the
    // subscription to the guard, which held only because the two files it
    // spanned happened to sort in that order.
    expect(app).toContain('es.addEventListener("desktop-update", (e) => desktopUpdateRef.current((e as MessageEvent).data));');
    expect(app).toContain("desktopUpdateRef.current = onDesktopUpdateEvent;");
    expect(app).toMatch(/const onDesktopUpdateEvent = useCallback\(\(data: string\) => \{\s*if \(!inDesktopApp\(\)\) return;/);
    expect(app).toContain('fetch("/api/desktop-update/restart"');
    expect(app).toContain("readyChipCopy(desktopAppVersion() ?? chipVersion, readyAppUpdate.version, updateRestarting)");
    // One restart door: the deck's own Restart is not offered beside it.
    expect(app).toContain("onRestart={!readyAppUpdate && version?.canRestart");
    expect(modal).toContain('t("shell.notes.downloaded", { version: updateVersion })');
    expect(shellEn["shell.notes.downloaded"]).toBe("ccdeck v{version} is downloaded and verified.");
    expect(modal).toContain('{updateBusy ? t("shell.notes.restarting") : restartToUpdate()}');
    // Busy but never disabled (#620); the guard is App's ref.
    expect(modal).toContain("onClick={onUpdateRestart} aria-busy={updateBusy || undefined}>");
    expect(app).toContain("if (!selfPressAccepted(desktopUpdateAskedRef.current)) return;");
  });

  it("puts the update first and holds the tour back while it is ready", () => {
    const modal = read("../components/ReleaseNotesModal.tsx");
    const body = modal.slice(modal.indexOf('<section className="modal-body"'));
    // The verified update is the body's first line, ahead of the context line
    // and of every release in the editorial digest...
    const ready = body.indexOf('{updateVersion ? <div className="rn-ready">');
    expect(ready).toBeGreaterThan(-1);
    expect(ready).toBeLessThan(body.indexOf('<p className="rn-context">'));
    expect(ready).toBeLessThan(body.indexOf("<ReleaseSection"));
    // ...and its restart takes Done's place as the footer's one primary action.
    expect(body).toMatch(/\{updateVersion && onUpdateRestart \? <button className="btn primary" type="button" onClick=\{onUpdateRestart\}/);
    // The tour and the deck's own Restart are held back while it is ready.
    // CHANGED ON PURPOSE (V4's Figma): Take the tour is a bordered quiet button (btn rn-tour) in the footer, not a text button.
    expect(body).toMatch(/\{onTour && !updateVersion && <button className="btn rn-tour" type="button" onClick=\{onTour\}>\{t\("shell\.notes\.tour"\)\}<\/button>\}/);
    expect(modal).toContain("const canRestart = onRestart && !updateVersion && !updating;");
  });

  it("wears its own chip, not the stale chip's warning", () => {
    const app = clientText();
    const at = app.indexOf("readyChipCopy(desktopAppVersion()");
    const chip = app.slice(at, app.indexOf("</button>", at));
    expect(chip).toContain('className="v ready"');
    expect(chip).not.toContain("stale");
  });

  it("tells the app when the dialog has offered the update", () => {
    const app = clientText();
    expect(app).toContain("const offeredAppUpdate = releaseNotes && readyAppUpdate ? readyAppUpdate.version : null;");
    expect(app).toContain('fetch("/api/desktop-update/seen"');
  });

  it("asks for the app's state again on every reconnect, not only on load", () => {
    const app = clientText();
    expect(app).toMatch(/if \(!live \|\| !inDesktopApp\(\)\) return;[\s\S]*?fetch\("\/api\/desktop-update"\)[\s\S]*?\}, \[live\]\);/);
  });
});

describe("the ready chip's words (#1187)", () => {
  // CHANGED ON PURPOSE (V4's Figma): the ready update is one chip that is the
  // restart, reading "Restart to finish", with the versions in its tooltip.
  // It used to print the versions and open What's new, with a second button
  // beside it for the restart.
  it("prints what a press does, and its accessible name is what it prints (WCAG 2.5.3)", () => {
    const copy = readyChipCopy("1.63.0", "1.64.0");
    expect(copy.text).toBe("Restart to finish");
    expect(copy).not.toHaveProperty("label");
  });

  it("keeps the versions and what a restart does in the tooltip", () => {
    const { title } = readyChipCopy("1.63.0", "1.64.0");
    expect(title.startsWith("v1.63.0 → v1.64.0 · ")).toBe(true);
    expect(title).toContain("Install ccdeck v1.64.0 now");
    expect(title).toContain("Your Claude Code and Codex sessions keep running.");
    const app = clientText();
    expect(app).not.toContain("click to update and restart");
  });

  it("says it is restarting while its press is out", () => {
    expect(readyChipCopy("1.63.0", "1.64.0", true).text).toBe(shellEn["shell.notes.restarting"]);
  });
});

describe("one phrase and one version spelling on all three surfaces (#1187)", () => {
  const main = read("../../../desktop/main.mjs");
  /** The tray's rows, which main.mjs draws through trayMenuItems. */
  const trayMenu = read("../../../desktop/tray-menu.mjs");
  /** Everything the desktop app says, for the assertions that say what it does not. */
  const desktop = `${main}\n${trayMenu}`;
  const modal = read("../components/ReleaseNotesModal.tsx");

  it("says Restart to update in the window, the native sheet and the tray", () => {
    expect(RESTART_TO_UPDATE).toBe("Restart to update");
    expect(modal).toContain("restartToUpdate()");
    // The sheet and the tray read their words from desktop/messages.mjs.
    expect(main).toContain("buttons: [words.action, words.later]");
    expect(MESSAGES.en["updateReady.restart"]).toBe(RESTART_TO_UPDATE);
    expect(MESSAGES.en["tray.update.ready"]).toBe(`${RESTART_TO_UPDATE} to v{version}`);
    expect(trayMenu).toContain('"tray.update.ready"');
    for (const src of [desktop, modal, clientText()]) {
      expect(src).not.toMatch(/"Update and restart"|"Restart now", "Later"/);
    }
  });

  it("spells the version with its v everywhere the update is named", () => {
    expect(main).toContain('message: t(lang, "updateReady.message", { version }),');
    expect(MESSAGES.en["updateReady.message"]).toBe("ccdeck v{version} is ready");
    expect(MESSAGES.en["tray.update.downloading"]).toBe("Downloading ccdeck v{version}…");
    expect(trayMenu).toContain('"tray.update.downloading"');
    expect(trayMenu).toContain("`ccdeck v${appVersion}");
    expect(main).toContain("appVersion: app.getVersion(),");
    expect(modal).toContain('t("shell.notes.downloaded", { version: updateVersion })');
    expect(shellEn["shell.notes.downloaded"]).toBe("ccdeck v{version} is downloaded and verified.");
    // No bare version after "ccdeck " or "update to " in the desktop copy.
    expect(desktop).not.toMatch(/(?:ccdeck|update to|deck) \$\{(?:u\.version|version|appVersion|app\.getVersion\(\)|deck\.version)\}/);
  });

  it("names the tray menu the way the native sheet does", () => {
    expect(trayMenuName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ccdeck-desktop/1.63.0")).toBe("the ccdeck menu in the menu bar");
    expect(trayMenuName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) ccdeck-desktop/1.63.0")).toBe("the ccdeck tray menu");
    expect(trayMenuName("Mozilla/5.0 (X11; Linux x86_64) ccdeck-desktop/1.63.0")).toBe("the ccdeck tray menu");
    expect(main).toContain('process.platform === "darwin" ? "updateReady.menu.darwin" : "updateReady.menu.other"');
    expect(MESSAGES.en["updateReady.menu.darwin"]).toBe("in the ccdeck menu in the menu bar");
    expect(MESSAGES.en["updateReady.menu.other"]).toBe("in the ccdeck tray menu");
  });
});

describe("a restart that did not happen says so (#1187)", () => {
  const linux = "Mozilla/5.0 (X11; Linux x86_64) ccdeck-desktop/1.63.0";

  it("reads the server's two refusals and calls anything else refused", () => {
    expect(updateRestartRefusal({ ok: false, reason: "app_disconnected" })).toBe("app_disconnected");
    expect(updateRestartRefusal({ ok: false, reason: "update_not_ready" })).toBe("update_not_ready");
    expect(updateRestartRefusal({ ok: false, reason: "app_token_required" })).toBe("refused");
    expect(updateRestartRefusal(null)).toBe("refused");
  });

  it("says what happened and names the tray's Restart to update, every time", () => {
    const all: UpdateRestartFailure[] = ["app_disconnected", "update_not_ready", "refused", "unreachable", "timeout"];
    const said = all.map(f => updateRestartFailureText(f, "1.64.0", linux));
    expect(new Set(said).size).toBe(all.length);
    for (const text of said) {
      expect(text).toContain(RESTART_TO_UPDATE);
      expect(text).toContain("the ccdeck tray menu");
    }
    expect(updateRestartFailureText("app_disconnected", "1.64.0", linux)).toMatch(/not connected to this deck/);
    expect(updateRestartFailureText("update_not_ready", "1.64.0", linux)).toMatch(/no longer has v1\.64\.0 ready/);
    expect(updateRestartFailureText("timeout", "1.64.0", linux)).toContain(`${UPDATE_RESTART_WAIT_MS / 1000} seconds`);
  });

  it("hands the press back with a reason, into a live region the dialog already has", () => {
    const app = clientText();
    const modal = read("../components/ReleaseNotesModal.tsx");
    expect(app).toContain("handBack(updateRestartRefusal(await response.json().catch(() => null)))");
    expect(app).toContain('return handBack("unreachable");');
    expect(app).toContain('desktopUpdateTimerRef.current = window.setTimeout(() => handBack("timeout"), UPDATE_RESTART_WAIT_MS);');
    expect(app).toContain("setDesktopUpdateFailure({ failure, version: updateVersion });");
    expect(app).toContain("updateFailure={desktopUpdateFailure");
    // Mounted with the door, empty until a press fails: beside the ready
    // update, and in its place once the app has none ready, so a failure for a
    // version that is still on offer is said either way.
    const said = '<p className="rn-update-said" role="status">{updateFailure}</p>';
    expect(modal.split(said).length - 1).toBe(2);
  });

  it("never lets an older press's clock or answer hand back a newer one", () => {
    const app = clientText();
    const start = app.indexOf("const askDesktopUpdateRestart = useCallback(");
    const ask = app.slice(start, app.indexOf("}, []);", start));
    // Each press takes a number and stops whatever clock is still running.
    expect(ask).toMatch(/const press = \+\+desktopUpdatePressRef\.current;\s*window\.clearTimeout\(desktopUpdateTimerRef\.current\);/);
    // A hand-back for any press but the latest is ignored, and one that is
    // taken stops the clock.
    expect(ask).toMatch(/const handBack = \(failure: UpdateRestartFailure\) => \{\s*if \(press !== desktopUpdatePressRef\.current\) return;\s*window\.clearTimeout\(desktopUpdateTimerRef\.current\);/);
    // The clock is armed only for a press that is still the current one, and
    // its id is kept so it can be stopped.
    expect(ask).toMatch(/if \(press !== desktopUpdatePressRef\.current\) return;\s*desktopUpdateTimerRef\.current = window\.setTimeout\(/);
    expect(ask).not.toMatch(/window\.setTimeout\(\(\) => \{ if \(desktopUpdateAskedRef\.current\)/);
    // The stream releasing the press ends it too: new number, clock stopped.
    expect(app).toMatch(/if \(next\.status !== "ready"\) \{[\s\S]*?desktopUpdatePressRef\.current\+\+;\s*window\.clearTimeout\(desktopUpdateTimerRef\.current\);\s*desktopUpdateAskedRef\.current = false;/);
    // And the page going away takes the clock with it.
    expect(app).toContain("useEffect(() => () => window.clearTimeout(desktopUpdateTimerRef.current), []);");
  });
});
