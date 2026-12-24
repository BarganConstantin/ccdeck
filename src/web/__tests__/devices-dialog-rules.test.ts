// The Devices dialog's rows: a session's status keeps its own place and its own
// line, and every state is a mark and a word. These read the markup and the
// sheet, because the failure they guard (a status broken across lines beside a
// full-width title) only shows in a browser.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sheetText } from "./sheet-source";

const dialog = readFileSync(fileURLToPath(new URL("../components/DevicesDialog.tsx", import.meta.url)), "utf8");
// A device's word is shared with the Sessions list (device-groups deviceWord).
const groups = readFileSync(fileURLToPath(new URL("../device-groups.ts", import.meta.url)), "utf8");
const css = sheetText();
const rule = (selector: string) => {
  const at = css.indexOf(selector);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
};

describe("Devices dialog rows", () => {
  it("keeps a session's status on one line and gives the title the shrinking", () => {
    expect(rule(".devices-sessions .devices-state")).toMatch(/white-space:\s*nowrap/);
    expect(rule(".devices-sessions li {")).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) auto/);
    expect(rule(".devices-session-main > .devices-session-title, .devices-session-main > .devices-session-meta")).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("moves the whole status under the session in a narrow pane", () => {
    expect(css).toMatch(/@container \(max-width: 380px\)\s*\{\s*\.devices-sessions li \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  });

  it("words every state and marks it, never colour alone", () => {
    for (const tone of ["active", "ok", "done", "warn", "err", "idle"]) expect(css).toContain(`.devices-dot[data-tone="${tone}"]`);
    expect(dialog).toContain("aria-hidden=\"true\"");
    // The Sessions list's words for a session's state, and its device words.
    for (const key of ["board.railGroup.working", "board.railGroup.needs", "board.railGroup.done"]) expect(dialog).toContain(`"${key}"`);
    expect(dialog).toContain("deviceWord(");
    for (const key of ["board.devices.connected", "board.devices.connecting", "board.devices.offline", "board.devices.needsSetup",
      "board.devices.readFailed", "board.devices.unreachableShort", "board.devices.disconnected"]) expect(groups).toContain(`"${key}"`);
  });

  it("tells the selected device from a hovered one and keeps its sessions in place", () => {
    expect(rule(".ui-button.devices-device[aria-current]")).toMatch(/box-shadow:\s*inset 3px 0 0 var\(--accent\)/);
    // A connected device's sessions come from the store the Sessions list
    // reads, so they stay drawn while the next read runs: no Refresh to press.
    expect(dialog).toContain("useDevices(true)");
    expect(dialog).toContain("rows?.length");
  });
});

// CCD-13 gap 17: the key and fingerprint steps say which device they are for,
// the User field does not look like an e-mail address, and a step is as tall
// as what it holds (its flex: 1 had stretched the password field to twice the
// height of the others).
describe("Devices dialog steps", () => {
  it("names the target under the password and the fingerprint headings", () => {
    expect(dialog).toMatch(/passwordTitle"\)\}<\/h3>\s*<p className="devices-hint">\{t\("board\.devices\.forTarget", \{ target: targetLabel\(passwordFor\.draft \?\? passwordFor\.device \?\? \{\}\) \}\)\}<\/p>/);
    expect(dialog).toMatch(/board\.devices\.verify"\)\}<\/h3>\s*<p className="devices-hint">\{t\("board\.devices\.forTarget", \{ target: targetLabel\(challenge\.draft \?\? challenge\.device \?\? \{\}\) \}\)\}<\/p>/);
    expect(rule(".devices-hint {")).toMatch(/font-size: calc\(12px/);
  });

  it("uses a plain user name, not an e-mail address, as the User example", () => {
    expect(dialog).not.toContain("name@example.com");
    expect(dialog).toContain('placeholder={t("board.devices.userPlaceholder")}');
  });

  it("does not stretch a step's rows over the column", () => {
    expect(rule(".devices-trust {")).toMatch(/flex: none;[\s\S]*align-content: start/);
    expect(rule(".devices-form fieldset {")).toMatch(/align-content: start/);
    expect(rule(".devices-form label, .devices-rename label {")).toMatch(/align-content: start/);
  });
});
