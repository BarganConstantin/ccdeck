// ccusage 20.1 sends a usage ping once a day unless it is told not to. The deck
// runs ccusage every few minutes to read usage for the user, so the ping would
// go out from every machine running the deck whether or not its user ever chose
// ccusage. Every run the deck starts carries the off switches — both of them,
// because the binary reads CCUSAGE_TELEMETRY_DISABLED and its README documents
// DO_NOT_TRACK — and keeps the rest of the deck's environment as it was.
import { describe, it, expect, afterAll, beforeEach, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { rmTempDir } from "./rm-temp-dir";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnedArgv } from "./spawned-argv";

// Nothing real is executed: every spawn is recorded and answered with a fake
// child that prints an empty usage report.
const { calls, fakeChild } = vi.hoisted(() => {
  type Sub = (v?: unknown) => void;
  return {
    calls: [] as { file: string; args: string[]; opts: Record<string, unknown> }[],
    fakeChild: (stdout: string) => {
      const out: Sub[] = [], err: Sub[] = [], self: Record<string, Sub[]> = {};
      setTimeout(() => {
        out.forEach(cb => cb(stdout));
        self.close?.forEach(cb => cb(0));
      }, 0);
      return {
        pid: 4243,
        stdout: { on: (_ev: string, cb: Sub) => { out.push(cb); } },
        stderr: { on: (_ev: string, cb: Sub) => { err.push(cb); } },
        on: (ev: string, cb: Sub) => { (self[ev] ||= []).push(cb); },
        kill: () => {},
        unref: () => {},
      };
    },
  };
});

vi.mock("node:child_process", () => ({
  spawn: (file: string, args: string[] = [], opts: Record<string, unknown> = {}) => {
    calls.push({ file, args, opts });
    return fakeChild(`{"daily":[],"totals":null}`);
  },
  // npm is unavailable, so the run falls through to the npx fallback — one of
  // the three runners, all of which go through the same spawn.
  spawnSync: (file: string, args: string[] = [], opts: Record<string, unknown> = {}) => {
    calls.push({ file, args, opts });
    return { status: 1, stdout: "", stderr: "test: no npm here" };
  },
  execFile: () => { throw new Error("test: execFile blocked"); },
}));

// A temp HOME before the modules load, so nothing here sees or writes the
// developer's real managed install.
const FAKE_HOME = mkdtempSync(join(tmpdir(), "ccdeck-ccusage-telemetry-"));
const prev = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  NO_INSTALL: process.env.AGENTS_DECK_NO_INSTALL,
  PATH: process.env.PATH,
  CCUSAGE: process.env.AGENTS_DECK_CCUSAGE,
  MARK: process.env.CCDECK_TELEMETRY_TEST_MARK,
};
process.env.HOME = FAKE_HOME;
process.env.USERPROFILE = FAKE_HOME;
delete process.env.AGENTS_DECK_NO_INSTALL;
process.env.PATH = FAKE_HOME;
delete process.env.AGENTS_DECK_CCUSAGE;
// A variable of the deck's own, to show the child still inherits the rest.
process.env.CCDECK_TELEMETRY_TEST_MARK = "kept";

// @ts-expect-error — .mjs server module, no types
const { fetchCcusageDaily } = await import("../../server/ccusage.mjs");
// @ts-expect-error — .mjs server module, no types
const { ccusageEnv } = await import("../../server/ccusage-runner.mjs");

afterAll(() => {
  for (const [key, was] of [["HOME", prev.HOME], ["USERPROFILE", prev.USERPROFILE],
    ["AGENTS_DECK_NO_INSTALL", prev.NO_INSTALL], ["PATH", prev.PATH],
    ["AGENTS_DECK_CCUSAGE", prev.CCUSAGE], ["CCDECK_TELEMETRY_TEST_MARK", prev.MARK]] as const) {
    if (was === undefined) delete process.env[key];
    else process.env[key] = was;
  }
  rmTempDir(FAKE_HOME);
});

beforeEach(() => { calls.length = 0; });

describe("ccusageEnv", () => {
  it("adds both off switches and keeps everything else", () => {
    const env = ccusageEnv({ PATH: "/bin", LANG: "ro_MD.UTF-8" });
    expect(env).toEqual({ PATH: "/bin", LANG: "ro_MD.UTF-8", CCUSAGE_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1" });
  });

  it("does not change the environment it was given", () => {
    const base = { PATH: "/bin" };
    ccusageEnv(base);
    expect(base).toEqual({ PATH: "/bin" });
  });
});

describe("what a usage read spawns", () => {
  it("runs ccusage with its usage ping turned off", async () => {
    rmTempDir(join(FAKE_HOME, ".agents-deck"));

    await fetchCcusageDaily({ since: "20260201" });

    const run = calls.map(c => ({ c, argv: spawnedArgv(c) }))
      .find(({ argv }) => argv.includes("ccusage@latest") && argv.includes("daily"))?.c;
    expect(run).toBeDefined();
    const env = run!.opts.env as Record<string, string> | undefined;
    expect(env?.CCUSAGE_TELEMETRY_DISABLED).toBe("1");
    expect(env?.DO_NOT_TRACK).toBe("1");
    // The rest of the deck's environment still reaches the child.
    expect(env?.CCDECK_TELEMETRY_TEST_MARK).toBe("kept");
    expect(env?.PATH).toBe(process.env.PATH);
    // And the deck's own environment is left as it was.
    expect(process.env.CCUSAGE_TELEMETRY_DISABLED).toBeUndefined();
  });
});
