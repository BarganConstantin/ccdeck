// The auto-switch must not tick while claude-swap is being upgraded.
//
// `after` (cswapQuiet) only covers the boot or respawn upgrade. The daily timer
// can fire one hours later, long after that promise settled, so every tick also
// waits for the upgrade in flight (upgradeSettled) before it runs
// `cswap auto --once`, which moves the user's live Claude credentials.
//
// Nothing is spawned: `run` records argv, cswap-install is replaced by a handle
// on a promise the test holds, and HOME is a temp dir.
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const { calls, held } = vi.hoisted(() => ({
  calls: [] as string[][],
  held: { upgrade: null as Promise<unknown> | null },
}));

vi.mock("../../server/exec.mjs", () => ({
  run: async (cmd: string, args: string[] = []) => {
    calls.push([cmd, ...args]);
    return { ok: true, code: 0, killed: false, stdout: args[0] === "config" ? "{}" : "", stderr: "" };
  },
  runDetached: () => {},
}));
vi.mock("../../server/cswap-install.mjs", async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  cswapBin: async () => "cswap",
  upgradeSettled: () => held.upgrade,
}));
vi.mock("../../server/swap-log.mjs", () => ({ recordSwap: async () => {} }));

const HOME = mkdtempSync(join(tmpdir(), "cswap-auto-hold-"));
const KEYS = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "XDG_DATA_HOME", "CLAUDE_SWAP_BACKUP", "AGENTS_DECK_CSWAP"] as const;
const prev = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.env.CLAUDE_CONFIG_DIR = join(HOME, ".claude");
process.env.XDG_DATA_HOME = join(HOME, ".local", "share");
process.env.CLAUDE_SWAP_BACKUP = join(HOME, "claude-swap");
process.env.AGENTS_DECK_CSWAP = join(HOME, "fake-cswap");

const mod = await import("../../server/cswap-auto.mjs");
const autoRuns = () => calls.filter(c => c.includes("auto"));
const rest = (ms: number) => new Promise(r => setTimeout(r, ms));

beforeEach(async () => {
  held.upgrade = null;
  mod.invalidateCswapAutoCache();
  await mod.setAutoEnabled(false);
  calls.length = 0;
});

afterAll(async () => {
  await mod.setAutoEnabled(false);
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  rmTempDir(HOME);
});

describe("an auto-switch tick and an upgrade in flight", () => {
  it("waits for the upgrade, then runs", async () => {
    let done: () => void = () => {};
    held.upgrade = new Promise<void>(r => { done = r; });

    await mod.setAutoEnabled(true);
    await rest(80);
    expect(autoRuns(), "a tick ran while claude-swap was being upgraded").toEqual([]);

    done();
    await rest(80);
    expect(autoRuns().length, "the tick never ran after the upgrade settled").toBe(1);
  });

  it("runs at once when no upgrade has been started", async () => {
    await mod.setAutoEnabled(true);
    await rest(80);
    expect(autoRuns().length).toBe(1);
  });
});
