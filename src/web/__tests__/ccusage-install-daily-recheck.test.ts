// ccusage's daily upgrade check in a process that stays up for days.
//
// `_checkedThisRun` was a one-way flag: the first check in a process was the
// last, so a deck kept alive by its supervisor never asked npm again. It is a
// timestamp now, and the next getRunner after a day asks again, through the
// same marker file. A respawn is a new process and was never affected.
//
// Nothing real runs: spawn and fetch are counted fakes, HOME is a temp dir.
import { describe, it, expect, vi, afterAll, afterEach } from "vitest";
import { mkdtempSync, statSync, utimesSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const { asked } = vi.hoisted(() => ({ asked: { n: 0 } }));

vi.mock("node:child_process", () => ({
  spawn: (_file: string, args: string[] = []) => {
    // On Windows npm runs through cmd.exe, so `view` sits inside one quoted
    // `/c "…npm.cmd view ccusage version"` argument rather than on its own.
    if (args.some(a => /(^|[\s"])view([\s"]|$)/.test(a))) asked.n++;
    const subs: Record<string, ((v?: unknown) => void)[]> = {};
    setTimeout(() => subs.close?.forEach(cb => cb(0)), 0);
    return {
      pid: 1, stdout: { on: (_e: string, cb: (v: unknown) => void) => { cb("1.0.0"); } }, stderr: { on: () => {} },
      on: (ev: string, cb: () => void) => { (subs[ev] ||= []).push(cb); }, kill: () => {}, unref: () => {},
    };
  },
  execFile: () => { throw new Error("test: execFile blocked"); },
}));
vi.stubGlobal("fetch", async () => { asked.n++; return { ok: true, json: async () => ({ "dist-tags": { latest: "1.0.0" } }) }; });

const HOME = mkdtempSync(join(tmpdir(), "ccdeck-ccusage-recheck-"));
const prev = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, NI: process.env.AGENTS_DECK_NO_INSTALL };
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
delete process.env.AGENTS_DECK_NO_INSTALL;

afterEach(() => { vi.useRealTimers(); });
afterAll(() => {
  if (prev.HOME === undefined) delete process.env.HOME; else process.env.HOME = prev.HOME;
  if (prev.USERPROFILE === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prev.USERPROFILE;
  if (prev.NI !== undefined) process.env.AGENTS_DECK_NO_INSTALL = prev.NI;
  rmTempDir(HOME);
});

describe("ccusage daily check", () => {
  it("asks once, stays quiet the same day, and asks again a day later in the same process", async () => {
    // @ts-expect-error — .mjs server module, no types
    const mod = await import("../../server/ccusage-install.mjs");
    const marker = join(HOME, ".agents-deck", "ccusage", ".last-update-check");

    mod.maybeBackgroundUpdate("1.0.0");
    await new Promise(r => setTimeout(r, 30));
    expect(asked.n, "the first check never asked").toBe(1);
    expect(statSync(marker).mtimeMs).toBeGreaterThan(Date.now() - 10_000);

    mod.maybeBackgroundUpdate("1.0.0");
    await new Promise(r => setTimeout(r, 30));
    expect(asked.n, "asked twice in one day").toBe(1);

    // A day and a bit later: the marker says due, and so does the process.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 25 * 3600_000);
    expect(mod.backgroundUpdateDue()).toBe(true);
    mod.maybeBackgroundUpdate("1.0.0");
    vi.useRealTimers();
    await new Promise(r => setTimeout(r, 30));
    expect(asked.n, "never asked again in a long-running process").toBe(2);
  });

  it("is off with AGENTS_DECK_NO_INSTALL=1", async () => {
    process.env.AGENTS_DECK_NO_INSTALL = "1";
    try {
      // @ts-expect-error — .mjs server module, no types
      const mod = await import("../../server/ccusage-install.mjs");
      const before = asked.n;
      mod.maybeBackgroundUpdate("1.0.0");
      await new Promise(r => setTimeout(r, 30));
      expect(asked.n).toBe(before);
    } finally { delete process.env.AGENTS_DECK_NO_INSTALL; }
  });
});
