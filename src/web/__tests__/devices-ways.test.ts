// The two ways to a device in the Devices dialog, read off the source: Sessions
// through ccdeck there, with Install where it is missing and Start where it is
// stopped, and a plain Terminal here that types `ssh` to it. A device SSH
// reaches is saved whatever it has of ccdeck, so both ways are there for it.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { deviceStatus, deviceWord } from "../device-groups";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const dialog = read("../components/DevicesDialog.tsx");
const list = read("../components/SessionList.tsx");
const app = read("../App.tsx");

describe("a device without ccdeck", () => {
  it("is saved once SSH reaches it, and its body says what ccdeck lacks there", () => {
    expect(dialog).toMatch(/const reachedOverSsh = \(reply: Reply\) => reply\.ok \|\| reply\.type === "no_remote_ccdeck" \|\| reply\.type === "version_too_old";/);
    // Every step that used to save only a device with ccdeck running there.
    expect(dialog.match(/if \(reachedOverSsh\((reply|result)\)( && draft)?\) (await save\(namedDraft\(draft, (reply|result)\), signal\);|\{\n\s+if \(draft\) await save\(namedDraft\(draft, (reply|result)\), signal\);)/g)?.length).toBeGreaterThanOrEqual(3);
    expect(dialog).toMatch(/else if \(reply\.type === "no_remote_ccdeck"\) \{ \/\* said in the body \*\/ \}/);
  });

  it("offers Install where ccdeck is missing and Start where it is stopped, nothing on its own", () => {
    expect(dialog).toMatch(/missing \? <Button variant="primary"[^>]*\n?\s*onClick=\{\(\) => void setUp\(device, "install"\)\}>\{t\("board\.devices\.install"\)\}/);
    expect(dialog).toMatch(/stopped \? <Button variant="primary"[^>]*onClick=\{\(\) => void setUp\(device, "start"\)\}>\{t\("board\.devices\.start"\)\}/);
    expect(dialog).toMatch(/aria-describedby="devices-install-hint"/);
    // The list starts a stopped one with a press; a missing one is installed from the dialog only.
    expect(list).toMatch(/devicesStore\(\)\.setUp\(v\.id, "start"\)/);
    expect(list).not.toMatch(/setUp\(v\.id, "install"\)/);
  });

  it("says what ccdeck lacks there in the list and the dialog alike, not just Needs setup", () => {
    const missing = deviceStatus({ state: "connected", last: "no_remote_ccdeck", detail: "not_installed" });
    const stopped = deviceStatus({ state: "connected", last: "no_remote_ccdeck", detail: "not_running" });
    expect(deviceWord(missing)).toEqual({ key: "board.devices.noCcdeck", tone: "warn" });
    expect(deviceWord(stopped)).toEqual({ key: "board.devices.ccdeckStopped", tone: "warn" });
    expect(deviceWord(deviceStatus({ state: "offline", last: "auth_failed" }))).toEqual({ key: "board.devices.needsSetup", tone: "warn" });
    expect(list).toMatch(/deviceWord\(\{ status, reason, detail: v\.link\.detail \}\)/);
  });

  it("says Installing… and Starting… in the list and the dialog alike", () => {
    expect(deviceStatus({ state: "connected", last: "no_remote_ccdeck", detail: "not_installed", busy: "installing" }))
      .toEqual({ status: "setting-up", reason: "installing" });
    expect(deviceWord({ status: "setting-up", reason: "installing" })).toEqual({ key: "board.devices.installing", tone: "active" });
    expect(deviceWord({ status: "setting-up", reason: "starting" })).toEqual({ key: "board.devices.starting", tone: "active" });
    expect(list).toMatch(/const setting = devs\.settingUp\[v\.id\];/);
    expect(dialog).toMatch(/const setting = live\.settingUp\[device\.id\];/);
  });
});

describe("adding a device", () => {
  it("is what the + beside Devices opens: the add form, not the first device", () => {
    expect(list).toMatch(/add=\{onOpenDevices \? \{ label: t\("board\.devices\.add"\), run: \(\) => onOpenDevices\(\{ add: true \}\) \}/);
    expect(app).toMatch(/startAdd=\{devicesTarget\?\.add\}/);
    expect(dialog).toMatch(/else if \(startAdd\) setAdding\(true\);/);
  });
});

describe("the terminal to a device", () => {
  it("is offered only where this deck's engine opens a plain terminal and the page can show one", () => {
    expect(dialog).toMatch(/\{shell && onTerminal && <div className="devices-way" role="group" aria-labelledby="devices-way-terminal">/);
    expect(dialog).toMatch(/const shell = useShellAvailable\(\);/);
  });

  it("is a local plain terminal that types the device's ssh line once, with Enter", () => {
    expect(dialog).toMatch(/await request\("\/terminal", signal, \{ id: device\.id \}\)/);
    expect(app).toMatch(/onTerminal=\{stage\.enabled \? \(\{ cwd, command, device, deviceId \}\) => \{ closeDevices\(\); openDeviceTerminal\(cwd, command, device, deviceId\); \} : undefined\}/);
    // The device's id is kept with its name: pictures pasted there go to that device.
    expect(app).toMatch(/stage\.launch\("shell", cwd, undefined, \{ typed: `\$\{command\}\\r`, device, deviceId \}\);/);
    // It is this machine's terminal: another machine's Workspace makes way for it.
    expect(app).toMatch(/const openDeviceTerminal = useCallback\(\(cwd: string, command: string, device: string, deviceId: string\) => \{\n\s*setDeviceWorkspace\(null\);/);
  });
});
