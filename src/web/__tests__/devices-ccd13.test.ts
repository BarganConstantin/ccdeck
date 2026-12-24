// CCD-13 on the page's side: a device added with Name left empty is saved under
// the host name it reported, a typed Name wins, and a device that said "no
// ccdeck" is asked again when it is shown. The dialog's markup needs a
// browser, so the decisions are the helpers' and the dialog is read for the
// calls that use them.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { namedDraft } from "../device-form";
import { recheckOnShow } from "../device-groups";

const dialog = readFileSync(fileURLToPath(new URL("../components/DevicesDialog.tsx", import.meta.url)), "utf8");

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
