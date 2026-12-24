// CCD-13 on the page's side: a device added with Name left empty is saved under
// the host name it reported, a typed Name wins, and a device that said "no
// ccdeck" is asked again when it is shown. The dialog's markup needs a
// browser, so the decisions are the helpers' and the dialog is read for the
// calls that use them.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { namedDraft } from "../device-form";
import { autoStartKey, deviceStatus, deviceWord, recheckOnShow } from "../device-groups";

const dialog = readFileSync(fileURLToPath(new URL("../components/DevicesDialog.tsx", import.meta.url)), "utf8");
const sessionList = readFileSync(fileURLToPath(new URL("../components/SessionList.tsx", import.meta.url)), "utf8");
const BOARD = ["en", "de", "fr", "es", "ja", "ko", "pt-BR", "ro", "zh-TW", "zh-CN"];

describe("the name a new device is saved under", () => {
  const where = { host: "10.0.0.7", user: "ana" };

  it("is the host name the device reported when Name was left empty", () => {
    expect(namedDraft(where, { hostName: "build-box" })).toEqual({ ...where, name: "build-box" });
    expect(namedDraft({ ...where, name: "" }, { hostName: "build-box" })).toMatchObject({ name: "build-box" });
    expect(namedDraft({ ...where, name: "   " }, { hostName: " build-box " })).toMatchObject({ name: "build-box" });
  });

  it("is never replaced when the person typed one", () => {
    const typed = { ...where, name: "Studio" };
    expect(namedDraft(typed, { hostName: "build-box" })).toBe(typed);
  });

  it("is left to the address when the device reported nothing usable", () => {
    const draft = { alias: "studio" };
    expect(namedDraft(draft, {})).toBe(draft);
    expect(namedDraft(draft, { hostName: "" })).toBe(draft);
    expect(namedDraft(draft, { hostName: 7 })).toBe(draft);
  });

  it("is applied on every way a draft gets saved after its test", () => {
    const saves = dialog.match(/await save\(([^,]+),/g) ?? [];
    // The test, the host-key confirmation, the key enrolment and the Tailscale approval.
    expect(saves).toHaveLength(4);
    for (const call of saves) expect(call).toContain("namedDraft(");
  });
});

describe("ccdeck started again by this computer, said on the device's row", () => {
  it("has words for a try that worked and one that did not, and none otherwise", () => {
    expect(autoStartKey({ state: "connected", autoStart: { at: 1, ok: true } })).toBe("board.devices.autoStarted");
    expect(autoStartKey({ state: "offline", autoStart: { at: 1, ok: false } })).toBe("board.devices.autoStartFailed");
    expect(autoStartKey({ state: "connected", autoStart: null })).toBeNull();
    expect(autoStartKey({ state: "connected" })).toBeNull();
    expect(autoStartKey(null)).toBeNull();
  });

  it("shows the same busy state as a pressed Start while it runs, and keeps Start after a failure", () => {
    const running = deviceStatus({ state: "offline", last: "no_remote_ccdeck", detail: "not_running", busy: "starting" });
    expect(running).toEqual({ status: "setting-up", reason: "starting" });
    expect(deviceWord(running).key).toBe("board.devices.starting");
    const failed = deviceStatus({ state: "offline", last: "no_remote_ccdeck", detail: "not_running", autoStart: { at: 1, ok: false } });
    expect(failed).toMatchObject({ status: "needs-setup", reason: "no_remote_ccdeck", detail: "not_running" });
    expect(deviceWord(failed).key).toBe("board.devices.ccdeckStopped");
  });

  it("is worded in the dialog's row and only in the list line's title", () => {
    expect(dialog).toContain("autoStartKey(linkOf(device))");
    expect(dialog).toContain('auto === "board.devices.autoStarted"');
    expect(dialog).toContain('auto === "board.devices.autoStartFailed" ? auto : "board.devices.notRunningHere"');
    expect(sessionList).toContain("hint={hintKey ? t(hintKey) : undefined}");
    expect(sessionList).toContain("autoStartKey(v.link)");
  });

  it("is translated in every board language", () => {
    for (const lang of BOARD) {
      const text = readFileSync(fileURLToPath(new URL(`../i18n/areas/board/${lang}.ts`, import.meta.url)), "utf8");
      for (const key of ["board.devices.autoStarted", "board.devices.autoStartFailed"]) {
        expect(text.match(new RegExp(`"${key}": "[^"]{12,}"`)), `${lang} ${key}`).not.toBeNull();
      }
    }
  });
});

describe("asking a device that said no ccdeck again", () => {
  it("is done for that answer only, and never behind a person's decision", () => {
    expect(recheckOnShow({ state: "connected", last: "no_remote_ccdeck", detail: "not_installed" })).toBe(true);
    expect(recheckOnShow({ state: "offline", last: "no_remote_ccdeck", detail: "not_running" })).toBe(true);
    for (const last of ["ok", "auth_failed", "host_key_unknown", "host_key_changed", "version_too_old", "unreachable", "failed", null]) {
      expect(recheckOnShow({ state: "offline", last }), String(last)).toBe(false);
    }
    expect(recheckOnShow(null)).toBe(false);
  });

  it("waits while something runs on that device, or a person disconnected it", () => {
    expect(recheckOnShow({ state: "connecting", last: "no_remote_ccdeck" })).toBe(false);
    expect(recheckOnShow({ state: "connected", last: "no_remote_ccdeck", busy: "installing" })).toBe(false);
    expect(recheckOnShow({ state: "offline", last: "no_remote_ccdeck", paused: true })).toBe(false);
  });

  it("is what showing a device in the dialog does, once per showing, through Retry's own read", () => {
    expect(dialog).toContain("recheckOnShow(linkOf(remote))");
    expect(dialog).toMatch(/recheckedFor\.current = remote\.id;\s*void connect\(remote\);/);
    expect(dialog).toMatch(/recheckedFor\.current = null;\s*setSelected\(id\)/);
  });
});
