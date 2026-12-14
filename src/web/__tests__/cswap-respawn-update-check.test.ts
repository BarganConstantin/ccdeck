// The daily claude-swap check on a respawn and on the 24-hour timer.
//
// A respawn (every in-app update, every /api/restart) used to run no startup
// work, so a deck kept alive by its supervisor never asked PyPI again. Now it
// runs checkCswapUpdate beside the listen, and cswapQuiet — the promise the
// auto-switch waits on — settles only after the check and any upgrade it fired.
//
// Nothing real runs: `run` answers from a table (an installed claude-swap 1.4.0
// owned by uv, and an upgrade held open by the test), fetch is a fake PyPI, and
// HOME is a temp dir, set before the modules load.
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const { runs, gate, machine } = vi.hoisted(() => ({
  runs: [] as { cmd: string; args: string[] }[],
  gate: { open: () => {}, wait: Promise.resolve() as Promise<void> },
  machine: { installed: true },
}));

const ok = (stdout: string) => ({ ok: true, code: 0, killed: false, stdout, stderr: "" });
const fail = () => ({ ok: false, code: "ENOENT", killed: false, stdout: "", stderr: "" });

vi.mock("../../server/exec.mjs", () => ({
  run: async (cmd: string, args: string[] = []) => {
    runs.push({ cmd, args });
    if (args.includes("upgrade")) { await gate.wait; return ok(""); }
    if (/cswap(\.exe)?$/.test(cmd) && args[0] === "--version") {
      return machine.installed ? ok(upgraded ? "claude-swap 1.6.0" : "claude-swap 1.4.0") : fail();
    }
    if (cmd === "uv" && args[0] === "--version") return ok("uv 0.9.0");
    return fail();
  },
}));
vi.mock("../../server/uv-bootstrap.mjs", () => ({
  existingBootstrappedUv: () => null,
  bootstrapUv: async () => ({ ok: false, reason: "test" }),
}));

let upgraded = false;
const pypi: string[] = [];
vi.stubGlobal("fetch", async (url: string) => {
  pypi.push(String(url));
  return { ok: true, json: async () => ({ info: { version: "1.6.0" }, releases: { "1.6.0": [{ yanked: false }] } }) };
});

const HOME = mkdtempSync(join(tmpdir(), "ccdeck-cswap-respawn-"));
const UV_TOOL_DIR = join(HOME, "uv-tools");
const KEYS = ["HOME", "USERPROFILE", "UV_TOOL_DIR", "PIPX_HOME", "AGENTS_DECK_NO_INSTALL", "AGENTS_DECK_CSWAP"] as const;
const prev = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.env.UV_TOOL_DIR = UV_TOOL_DIR;
process.env.PIPX_HOME = join(HOME, "pipx");
delete process.env.AGENTS_DECK_NO_INSTALL;
delete process.env.AGENTS_DECK_CSWAP;

const DIR = join(HOME, ".agents-deck");
const MARKER = join(DIR, ".cswap-update-check");
const RECORD = join(DIR, "cswap-upgrade.json");

afterAll(() => {
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  rmTempDir(HOME);
});

const days = (n: number) => new Date(Date.now() - n * 86_400_000);
function backdate(n: number) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(MARKER, "x");
  utimesSync(MARKER, days(n), days(n));
}
const upgrades = () => runs.filter(r => r.args.includes("upgrade"));
const rest = (ms: number) => new Promise(r => setTimeout(r, ms));

beforeEach(() => {
  runs.length = 0;
  pypi.length = 0;
  upgraded = false;
  machine.installed = true;
  gate.wait = new Promise<void>(r => { gate.open = () => { upgraded = true; r(); }; });
  rmTempDir(DIR);
  rmTempDir(UV_TOOL_DIR);
  mkdirSync(join(UV_TOOL_DIR, "claude-swap"), { recursive: true });
  vi.resetModules();
});

/** The respawn's own work, as bin/deck.js calls it. */
async function respawn() {
  // @ts-expect-error — plain .js module, no types
  const { respawnCswapQuiet } = await import("../../../bin/cli/startup.js");
  // @ts-expect-error — .mjs server module, no types
  const install = await import("../../server/cswap-install.mjs");
  let settled = false;
  const quiet = respawnCswapQuiet({ wantClaude: true }).then(() => { settled = true; });
  return { quiet, isSettled: () => settled, install };
}

describe("a respawn", () => {
  it("with a stale marker asks PyPI, upgrades, records it, and settles only after the upgrade", async () => {
    backdate(2);
    const before = statSync(MARKER).mtimeMs;
    const { quiet, isSettled, install } = await respawn();

    await rest(150);
    expect(pypi.length).toBe(1);
    expect(upgrades()).toEqual([{ cmd: "uv", args: ["tool", "upgrade", "claude-swap"] }]);
    expect(statSync(MARKER).mtimeMs).toBeGreaterThan(before);
    expect(isSettled(), "cswapQuiet settled while the upgrade was still running").toBe(false);
    expect(install.upgradeSettled()).not.toBeNull();

    gate.open();
    await quiet;
    expect(isSettled()).toBe(true);
    expect(JSON.parse(readFileSync(RECORD, "utf8"))).toMatchObject({ from: "1.4.0", want: "1.6.0", to: "1.6.0", ok: true });
  });

  it("with a fresh marker does nothing at all", async () => {
    backdate(0);
    const before = statSync(MARKER).mtimeMs;
    const { quiet } = await respawn();
    await quiet;

    expect(pypi).toEqual([]);
    expect(upgrades()).toEqual([]);
    expect(statSync(MARKER).mtimeMs).toBe(before);
    expect(existsSync(RECORD)).toBe(false);
  });

  it("never installs claude-swap when it is absent", async () => {
    machine.installed = false;
    const { quiet } = await respawn();
    await quiet;

    expect(pypi).toEqual([]);
    expect(runs.filter(r => r.args.includes("install"))).toEqual([]);
    expect(existsSync(MARKER)).toBe(false);
  });

  it("does nothing under AGENTS_DECK_NO_INSTALL=1", async () => {
    process.env.AGENTS_DECK_NO_INSTALL = "1";
    try {
      backdate(2);
      const { quiet } = await respawn();
      await quiet;
      expect(pypi).toEqual([]);
      expect(upgrades()).toEqual([]);
    } finally {
      delete process.env.AGENTS_DECK_NO_INSTALL;
    }
  });
});

describe("the 24-hour timer", () => {
  it("runs the same check when due, and the upgrade it fires is the handle the auto-switch waits on", async () => {
    backdate(2);
    // @ts-expect-error — .mjs server module, no types
    const install = await import("../../server/cswap-install.mjs");
    const stop = install.startCswapUpdateTimer({ every: 20 });
    try {
      await rest(200);
      expect(upgrades().length).toBe(1);
      expect(install.upgradeSettled()).not.toBeNull();
      // Still running: further ticks of the timer must not start a second one.
      await rest(100);
      expect(upgrades().length).toBe(1);
      gate.open();
      await install.upgradeSettled();
    } finally {
      stop();
    }
  });

  it("does nothing when the marker is fresh, and nothing once stopped", async () => {
    backdate(0);
    // @ts-expect-error — .mjs server module, no types
    const install = await import("../../server/cswap-install.mjs");
    const stop = install.startCswapUpdateTimer({ every: 20 });
    await rest(100);
    expect(pypi).toEqual([]);
    stop();
    backdate(2);
    await rest(100);
    expect(pypi).toEqual([]);
  });
});

describe("an upgrade and an auto-switch tick never overlap", () => {
  it("a check that comes due while a tick's run is open starts the upgrader only after it", async () => {
    backdate(2);
    // @ts-expect-error — .mjs server module, no types
    const install = await import("../../server/cswap-install.mjs");
    let endTick: () => void = () => {};
    const tick = install.duringTick(() => new Promise<void>(r => { endTick = r; }));

    const check = install.checkCswapUpdate();
    await rest(150);
    expect(pypi.length, "the check should have run up to the upgrade").toBe(1);
    expect(upgrades(), "an upgrade started under a running tick").toEqual([]);

    endTick();
    await tick;
    await check;
    expect(upgrades().length).toBe(1);
    gate.open();
    await install.upgradeSettled();
  });

  it("a tick that starts while an upgrade is open does not run until it ends", async () => {
    backdate(2);
    // @ts-expect-error — .mjs server module, no types
    const install = await import("../../server/cswap-install.mjs");
    await install.checkCswapUpdate();
    expect(upgrades().length).toBe(1);

    let ran = false;
    const tick = install.duringTick(async () => { ran = true; });
    await rest(100);
    expect(ran, "a tick ran while claude-swap was being upgraded").toBe(false);

    gate.open();
    await tick;
    expect(ran).toBe(true);
  });
});
