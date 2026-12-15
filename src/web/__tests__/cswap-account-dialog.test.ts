// Claude Code's account dialog is turned off through claude-swap, once per
// machine, by the same quiet step the respawn and the boot already run.
//
// Nothing real runs: `run` answers from a table and records every call, fetch
// is a fake PyPI, PATH is an empty directory and HOME is a temp dir set before
// the modules load.
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const { runs, fake } = vi.hoisted(() => ({
  runs: [] as { cmd: string; args: string[] }[],
  fake: {
    version: "1.7.0",
    upgraded: "1.7.0",
    // What `config get` prints; null = not the JSON; "fail" = the call fails.
    get: { isSet: false, value: false } as { isSet: boolean; value: boolean } | null | "fail",
    setOk: true,
  },
}));

const ok = (stdout: string) => ({ ok: true, code: 0, killed: false, stdout, stderr: "" });
const fail = () => ({ ok: false, code: 1, killed: false, stdout: "", stderr: "" });

vi.mock("../../server/exec.mjs", () => ({
  run: async (cmd: string, args: string[] = []) => {
    runs.push({ cmd, args });
    if (args.includes("upgrade")) { fake.version = fake.upgraded; return ok(""); }
    if (/cswap(\.exe)?$/.test(cmd) && args[0] === "--version") return ok(`claude-swap ${fake.version}`);
    if (cmd === "uv" && args[0] === "--version") return ok("uv 0.9.0");
    if (/cswap(\.exe)?$/.test(cmd) && args[0] === "config" && args[1] === "get") {
      if (fake.get === "fail") return fail();
      if (fake.get === null) return ok("claude.disableAccountDialog = false\n");
      return ok(JSON.stringify({ schemaVersion: 1, key: "claude.disableAccountDialog", ...fake.get }));
    }
    if (/cswap(\.exe)?$/.test(cmd) && args[0] === "config" && args[1] === "set") return fake.setOk ? ok("") : fail();
    return fail();
  },
}));
vi.mock("../../server/uv-bootstrap.mjs", () => ({
  existingBootstrappedUv: () => null,
  bootstrapUv: async () => ({ ok: false, reason: "test" }),
}));

vi.stubGlobal("fetch", async () => ({
  ok: true,
  json: async () => ({ info: { version: "1.7.0" }, releases: { "1.7.0": [{ yanked: false }] } }),
}));

const HOME = mkdtempSync(join(tmpdir(), "ccdeck-cswap-dialog-"));
const BIN_DIR = mkdtempSync(join(tmpdir(), "ccdeck-cswap-dialog-path-"));
const UV_TOOL_DIR = join(HOME, "uv-tools");
const KEYS = ["HOME", "USERPROFILE", "PATH", "UV_TOOL_DIR", "PIPX_HOME", "AGENTS_DECK_NO_INSTALL", "AGENTS_DECK_CSWAP", "CLAUDE_CONFIG_DIR", "CODEX_HOME"] as const;
const prev = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.env.PATH = BIN_DIR;
process.env.UV_TOOL_DIR = UV_TOOL_DIR;
process.env.PIPX_HOME = join(HOME, "pipx");
delete process.env.AGENTS_DECK_NO_INSTALL;
delete process.env.AGENTS_DECK_CSWAP;
process.env.CLAUDE_CONFIG_DIR = join(HOME, ".claude");
process.env.CODEX_HOME = join(HOME, ".codex");

const DIR = join(HOME, ".agents-deck");
const RECORD = join(DIR, "cswap-account-dialog.json");

afterAll(() => {
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  rmTempDir(HOME);
  rmTempDir(BIN_DIR);
});

const configCalls = () => runs.filter(r => r.args[0] === "config");
const sets = () => configCalls().filter(r => r.args[1] === "set");
const record = () => JSON.parse(readFileSync(RECORD, "utf8"));

beforeEach(() => {
  runs.length = 0;
  fake.version = "1.7.0";
  fake.upgraded = "1.7.0";
  fake.get = { isSet: false, value: false };
  fake.setOk = true;
  delete process.env.AGENTS_DECK_NO_INSTALL;
  rmTempDir(DIR);
  rmTempDir(UV_TOOL_DIR);
  mkdirSync(join(UV_TOOL_DIR, "claude-swap"), { recursive: true });
  vi.resetModules();
});

/** The respawn's own work, as bin/deck.js calls it. */
async function respawn() {
  // @ts-expect-error — plain .js module, no types
  const { respawnCswapQuiet } = await import("../../../bin/cli/startup.js");
  await respawnCswapQuiet({ wantClaude: true });
}

describe("the account dialog default", () => {
  it("turns it on when claude-swap 1.7.0 says it was never set, with exactly one set call", async () => {
    await respawn();
    expect(sets().map(r => r.args)).toEqual([["config", "set", "claude.disableAccountDialog", "true"]]);
    expect(record()).toMatchObject({ outcome: "turned-on", done: true, version: "1.7.0" });
  });

  it("leaves an explicit false alone", async () => {
    fake.get = { isSet: true, value: false };
    await respawn();
    expect(sets()).toEqual([]);
    expect(record()).toMatchObject({ outcome: "left-as-set", done: true });
  });

  it("does nothing on claude-swap 1.5.x", async () => {
    fake.version = "1.5.2";
    fake.upgraded = "1.5.2";
    await respawn();
    expect(configCalls()).toEqual([]);
    expect(record()).toMatchObject({ outcome: "too-old", done: false });
  });

  it("does not spawn cswap for it at all once done", async () => {
    await respawn();
    expect(configCalls().length).toBe(2);
    runs.length = 0;
    vi.resetModules();
    fake.get = { isSet: false, value: false };
    await respawn();
    expect(configCalls()).toEqual([]);
  });

  it("tries again next time when the set call fails", async () => {
    fake.setOk = false;
    await respawn();
    expect(record()).toMatchObject({ outcome: "set-failed", done: false });
    fake.setOk = true;
    runs.length = 0;
    vi.resetModules();
    await respawn();
    expect(sets().length).toBe(1);
    expect(record()).toMatchObject({ outcome: "turned-on", done: true });
  });

  it("changes nothing when the get answer is not the JSON, and tries again next time", async () => {
    fake.get = null;
    await respawn();
    expect(sets()).toEqual([]);
    expect(record()).toMatchObject({ outcome: "unreadable", done: false });
  });

  it("does nothing under AGENTS_DECK_NO_INSTALL=1 and writes no record", async () => {
    process.env.AGENTS_DECK_NO_INSTALL = "1";
    await respawn();
    expect(configCalls()).toEqual([]);
    expect(existsSync(RECORD)).toBe(false);
  });

  it("runs after an upgrade from 1.4.0 and sees the new version", async () => {
    fake.version = "1.4.0";
    fake.upgraded = "1.7.0";
    await respawn();
    const upgradeAt = runs.findIndex(r => r.args.includes("upgrade"));
    const firstConfig = runs.findIndex(r => r.args[0] === "config");
    expect(upgradeAt).toBeGreaterThanOrEqual(0);
    expect(firstConfig).toBeGreaterThan(upgradeAt);
    expect(sets().length).toBe(1);
    expect(record()).toMatchObject({ outcome: "turned-on", version: "1.7.0" });
  });

  it("is also run by the boot job's quiet promise", async () => {
    // @ts-expect-error — plain .js module, no types
    const { startupWork } = await import("../../../bin/cli/startup.js");
    const jobs = startupWork({
      wantClaude: true,
      installHooks: async () => ({}),
      leftoverCodexHooks: async () => null,
    });
    await jobs.cswapQuiet;
    expect(sets().length).toBe(1);
  });
});
