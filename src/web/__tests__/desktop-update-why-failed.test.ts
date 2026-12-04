// A desktop update that failed for a reason the person can fix is said as
// what to do, not as a generic failure that every press of Check for updates
// would repeat.
import { describe, expect, it } from "vitest";
import { Readable } from "node:stream";
import { readDesktopUpdate } from "../desktop-update";
import { updateCheckState, type UpdateCheckFacts } from "../update-check";
import { en } from "../i18n/en";
import { handleDesktopUpdateRead, handleDesktopUpdateReport } from "../../server/desktop-update-routes.mjs";
import { HOOK_TOKEN } from "../../server/request-gates.mjs";

const facts = (update: unknown): UpdateCheckFacts => ({
  version: { name: "ccdeck", running: "4.9.0", installed: "4.9.0", latest: null, notice: null, command: "", checkDisabled: true },
  running: "4.9.0", checking: false, answered: false, unreachable: false, now: 0,
  upgradeState: "idle", copied: false, restarting: false,
  app: { inApp: true, update: readDesktopUpdate(update), version: "4.9.0", menu: "the ccdeck menu in the menu bar" },
});

describe("the page reads why an app update failed", () => {
  it("keeps a known kind on an error and drops it elsewhere or when unknown", () => {
    expect(readDesktopUpdate({ status: "error", version: "4.12.0", kind: "unwritable-app" })).toEqual({ status: "error", version: "4.12.0", kind: "unwritable-app" });
    expect(readDesktopUpdate({ status: "error", version: null, kind: "other" })).toEqual({ status: "error", version: null });
    expect(readDesktopUpdate({ status: "current", version: null, kind: "unwritable-app" })).toEqual({ status: "current", version: null });
  });

  it("tells a copy that cannot replace itself to move", () => {
    const s = updateCheckState(facts({ status: "error", version: "4.12.0", kind: "unwritable-app" }), {});
    expect(s?.line.said).toBe(en["shell.update.appMove"]);
    expect(s?.line.tone).toBe("warn");
    expect(s?.canCheck).toBe(true);
  });

  it("names the AppImage and the skipped release", () => {
    expect(updateCheckState(facts({ status: "error", version: null, kind: "unwritable-appimage" }), {})?.line.said).toBe(en["shell.update.appMoveImage"]);
    expect(updateCheckState(facts({ status: "error", version: "4.12.0", kind: "skipped-release" }), {})?.line.said)
      .toBe(en["shell.update.appSkipped"].replace("{version}", "4.12.0"));
  });

  it("keeps the generic line for any other failure", () => {
    const s = updateCheckState(facts({ status: "error", version: null }), {});
    expect(s?.line.said).toBe(en["shell.update.appError"]);
    expect(s?.line.tone).toBe("note");
  });
});

describe("the deck relays the kind", () => {
  it("passes an allowed kind through and refuses to invent one", async () => {
    const send = async (body: object) => {
      const req = Object.assign(Readable.from([JSON.stringify(body)]), { headers: { "x-ccdeck-token": HOOK_TOKEN } });
      await handleDesktopUpdateReport(req, { writeHead() {}, end() {} });
      let out = ""; handleDesktopUpdateRead({}, { writeHead() {}, end(b: string) { out = b; } });
      return JSON.parse(out);
    };
    expect(await send({ status: "error", version: "4.12.0", kind: "unwritable-app", canCheck: true })).toEqual({ status: "error", version: "4.12.0", kind: "unwritable-app", canCheck: true });
    expect(await send({ status: "error", version: null, kind: "<script>" })).toEqual({ status: "error", version: null });
  });
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import StatusBar from "../components/StatusBar";
import { updateTarget } from "../version-chip";

describe("the status bar names a newer version", () => {
  const none = { readyAppUpdate: null, appUpdate: null, notice: null };
  it("picks the ready update, then a download or a fixable failure, then npm's notice", () => {
    expect(updateTarget(none)).toBeNull();
    expect(updateTarget({ ...none, readyAppUpdate: { version: "4.12.0" } })).toBe("4.12.0");
    expect(updateTarget({ ...none, appUpdate: { status: "downloading", version: "4.12.0" } })).toBe("4.12.0");
    expect(updateTarget({ ...none, appUpdate: { status: "error", version: "4.12.0", kind: "unwritable-app" } })).toBe("4.12.0");
    expect(updateTarget({ ...none, appUpdate: { status: "error", version: null } })).toBeNull();
    expect(updateTarget({ ...none, appUpdate: { status: "current", version: null }, notice: { to: "4.13.0" } })).toBe("4.13.0");
  });
  it("draws the arrow only when there is one", () => {
    const html = (updateTo: string | null) => renderToStaticMarkup(createElement(StatusBar, { stageOpen: false, zoomedOut: false, version: "4.9.0", updateTo, onVersion: () => {} }));
    expect(html("4.12.0")).toContain("v4.9.0 → v4.12.0");
    expect(html("4.12.0")).toContain("data-update");
    expect(html(null)).not.toContain("→");
  });
});
