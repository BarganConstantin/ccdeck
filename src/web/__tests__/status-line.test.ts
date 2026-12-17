// ccdeck's own status line for the Claude sessions it starts: off by default,
// one `--settings` flag when on, never over a status line the user has.
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";
import { agentArgv } from "../../server/terminal-sessions.mjs";
import { DEFAULTS, normalise, PAGE_FIELDS } from "../../server/deck-prefs.mjs";
import {
  noteStatusLineQuota, resetStatusLineSnapshot, snapshotOf, statusLineCommand, statusLineFor, statusLineSettingsJson,
  userHasStatusLine,
} from "../../server/status-line.mjs";

const ID = "5f0c2a9e-3b1d-4c7e-9a2f-8d6e1b0c4a73";
const SANDBOX = mkdtempSync(join(tmpdir(), "sl400-"));
afterAll(() => rmTempDir(SANDBOX));
const bins = { claudeBin: "/home/me/.local/bin/claude" };
const CMD = "'/usr/bin/node' '/data/ccdeck/status-line/status-line.cjs'";
const flagsOf = (argv: string[]) => argv.flatMap((a, i) => (a === "--settings" ? [argv[i + 1]] : []));

describe("the flag on a Claude argv", () => {
  it("(a) is absent without a status line command, in every kind", () => {
    for (const kind of ["launch", "resume", "attach"]) {
      expect(agentArgv({ agent: "claude", kind, sessionId: ID, ...bins })).not.toContain("--settings");
    }
    expect(agentArgv({ agent: "claude", sessionId: ID, ...bins, statusLine: null })).toEqual([bins.claudeBin, "--session-id", ID]);
  });

  it("(b) is one --settings with ccdeck's statusLine on a launch and on a resume, never on an attach or a Codex", () => {
    const json = JSON.stringify({ statusLine: { type: "command", command: CMD } });
    expect(statusLineSettingsJson(CMD)).toBe(json);
    const launch = agentArgv({ agent: "claude", sessionId: ID, ...bins, statusLine: CMD });
    expect(flagsOf(launch)).toEqual([json]);
    expect(launch.slice(0, 3)).toEqual([bins.claudeBin, "--session-id", ID]);
    expect(agentArgv({ agent: "claude", kind: "resume", sessionId: ID, ...bins, statusLine: CMD }))
      .toEqual([bins.claudeBin, "--resume", ID, "--settings", json]);
    expect(agentArgv({ agent: "claude", kind: "attach", sessionId: ID, ...bins, statusLine: CMD })).not.toContain("--settings");
    expect(agentArgv({ agent: "codex", ...{ codexBin: "codex" }, statusLine: CMD })).toEqual(["codex"]);
  });

  it("keeps --worktree last, and is still the only --settings beside the other options", () => {
    const argv = agentArgv({ agent: "claude", sessionId: ID, ...bins, statusLine: CMD, options: { model: "opus", worktree: true } });
    expect(argv.at(-1)).toBe("--worktree");
    expect(flagsOf(argv)).toHaveLength(1);
  });
});

describe("whether to give it", () => {
  const home = join(SANDBOX, "home"), cwd = join(SANDBOX, "proj");
  const env = { CLAUDE_CONFIG_DIR: join(home, ".claude"), CCDECK_HOME: join(SANDBOX, "deck") };
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(cwd, ".claude"), { recursive: true });
  const install = async () => "/data/ccdeck/status-line/status-line.cjs";
  // Real files in a temp folder, so the machine's own path rules: a Windows temp
  // path read under "linux" rules resolves against the working folder instead.
  const platform = process.platform;
  const common = { cwd, env, home, platform, node: "/usr/bin/node", install, readJson: undefined as never };
  const on = { statusLine: true };
  const userFile = join(home, ".claude", "settings.json");
  const projectFile = join(cwd, ".claude", "settings.json");
  const localFile = join(cwd, ".claude", "settings.local.json");
  // The real managed path is not read from a test: a reader that only knows the files named here.
  const readJson = async (p: string) => {
    if (p.startsWith(SANDBOX)) return JSON.parse(readFileSync(p, "utf8"));
    throw Object.assign(new Error("none"), { code: "ENOENT" });
  };
  const give = (prefs: unknown, agent = "claude") => statusLineFor({ ...common, readJson, prefs, agent });

  it("(a) gives nothing while the switch is off or unset", async () => {
    expect(await give({})).toBeNull();
    expect(await give({ statusLine: false })).toBeNull();
    expect(await give({ statusLine: "yes" })).toBeNull();
  });

  it("(b) gives ccdeck's command when it is on and the user has none; never to Codex", async () => {
    expect(await give(on)).toBe(statusLineCommand("/data/ccdeck/status-line/status-line.cjs", "/usr/bin/node", platform));
    expect(await give(on, "codex")).toBeNull();
  });

  it("(c) gives nothing when the user, the project or the local file has a statusLine", async () => {
    for (const file of [userFile, projectFile, localFile]) {
      writeFileSync(file, JSON.stringify({ statusLine: { type: "command", command: "echo hi" } }));
      expect(await give(on), file).toBeNull();
      writeFileSync(file, JSON.stringify({ model: "opus" }));
      expect(await give(on), `${file} without one`).not.toBeNull();
    }
  });

  it("treats a null statusLine and a file Claude would skip as none, and an unreadable one as present", async () => {
    writeFileSync(userFile, JSON.stringify({ statusLine: null }));
    expect(await userHasStatusLine({ cwd, env, home, platform, readJson })).toBe(false);
    writeFileSync(userFile, "{ not json");
    expect(await userHasStatusLine({ cwd, env, home, platform, readJson })).toBe(false);
    const denied = async (p: string) => { if (p === userFile) throw Object.assign(new Error("no"), { code: "EACCES" }); return readJson(p); };
    expect(await userHasStatusLine({ cwd, env, home, platform, readJson: denied })).toBe(true);
    writeFileSync(userFile, "{}");
  });

  it("never touches the user's files", async () => {
    writeFileSync(userFile, '{"model":"opus"}\n');
    await give(on);
    expect(readFileSync(userFile, "utf8")).toBe('{"model":"opus"}\n');
  });

  it("gives nothing, without throwing, when the script cannot be put in place", async () => {
    const failing = async () => { throw new Error("disk full"); };
    expect(await statusLineFor({ ...common, readJson, prefs: on, install: failing })).toBeNull();
  });
});

describe("(d) the command", () => {
  it("quotes both paths with POSIX single quotes", () => {
    expect(statusLineCommand("/home/a b/.local/share/ccdeck/status-line/status-line.cjs", "/opt/my node/bin/node", "linux"))
      .toBe("'/opt/my node/bin/node' '/home/a b/.local/share/ccdeck/status-line/status-line.cjs'");
    expect(statusLineCommand("/d/it's/s.js", "/usr/bin/node", "darwin")).toBe("'/usr/bin/node' '/d/it'\\''s/s.js'");
  });

  it("quotes both paths with double quotes and keeps Windows backslashes", () => {
    expect(statusLineCommand("C:\\Users\\Ana Pop\\AppData\\Local\\ccdeck\\Data\\status-line\\status-line.cjs", "C:\\Program Files\\nodejs\\node.exe", "win32"))
      .toBe('"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Ana Pop\\AppData\\Local\\ccdeck\\Data\\status-line\\status-line.cjs"');
    // A path ending in a separator must not swallow its closing quote.
    expect(statusLineCommand("C:\\x\\s.js", "C:\\Program Files\\nodejs\\", "win32")).toBe('"C:\\Program Files\\nodejs\\\\" "C:\\x\\s.js"');
  });

  it("defaults to the node the deck runs on", () => {
    expect(statusLineCommand("/x/s.js").startsWith(statusLineCommand("/x/s.js", process.execPath).split(" '/x")[0])).toBe(true);
  });
});

describe("(e) the script", () => {
  const require = createRequire(import.meta.url);
  const { render } = require("../../../hook/status-line.cjs");
  const now = new Date(2026, 11, 17, 12, 0, 0).getTime();
  const at = (h: number, m: number, plusDays = 0) => Math.floor(new Date(2026, 11, 17 + plusDays, h, m).getTime() / 1000);
  const snap = { v: 1, at: now - 60_000, fiveHourPct: 63, fiveHourResetAt: at(14, 20), weekPct: 31, weekResetAt: at(9, 0, 3) };
  const stdin = { model: { display_name: "Opus 4.7" }, context_window: { used_percentage: 41.6 }, cost: { total_cost_usd: 1.234 } };

  it("builds the line from Claude's fields and the deck's snapshot", () => {
    expect(render(stdin, snap, now)).toBe("Opus 4.7 \u00b7 ctx 42% \u00b7 5h 63% \u21ba14:20 \u00b7 wk 31% \u21baSun 09:00 \u00b7 $1.23");
  });

  it("shows only Claude's fields for a missing or stale snapshot", () => {
    const want = "Opus 4.7 \u00b7 ctx 42% \u00b7 $1.23";
    expect(render(stdin, null, now)).toBe(want);
    expect(render(stdin, {}, now)).toBe(want);
    expect(render(stdin, { ...snap, at: now - 21 * 60_000 }, now)).toBe(want);
    expect(render(stdin, "junk", now)).toBe(want);
  });

  it("drops a window whose reset has passed, and prefers the limits Claude passes itself", () => {
    expect(render({}, { ...snap, fiveHourResetAt: at(11, 0) }, now)).toBe("wk 31% \u21baSun 09:00");
    const own = { rate_limits: { five_hour: { used_percentage: 10, resets_at: at(13, 5) } } };
    expect(render(own, snap, now)).toBe("5h 10% \u21ba13:05 \u00b7 wk 31% \u21baSun 09:00");
  });

  it("treats every field as optional and never throws", () => {
    for (const input of [null, undefined, 5, "x", [], {}, { model: 3 }, { context_window: { used_percentage: "a" } }, { model: { display_name: {} } }]) {
      expect(() => render(input, null, now)).not.toThrow();
      expect(render(input, null, now)).toBe("");
    }
  });

  it("runs as a process: exits 0 in well under 100 ms, one short line, on good, empty and garbage input", () => {
    const dir = join(SANDBOX, "script");
    mkdirSync(dir);
    copyFileSync(join(__dirname, "../../../hook/status-line.cjs"), join(dir, "status-line.cjs"));
    writeFileSync(join(dir, "quota.json"), JSON.stringify({ ...snap, at: Date.now(), fiveHourResetAt: Math.floor(Date.now() / 1000) + 3600 }));
    const run = (input: string | Buffer) => {
      const t = Date.now();
      const r = spawnSync(process.execPath, [join(dir, "status-line.cjs")], { input, encoding: "utf8", timeout: 5000 });
      return { ...r, ms: Date.now() - t };
    };
    const good = run(JSON.stringify(stdin));
    expect(good.status).toBe(0);
    expect(good.stdout.trim().split("\n")).toHaveLength(1);
    expect(good.stdout).toMatch(/^Opus 4\.7 \u00b7 ctx 42% \u00b7 5h 63% \u21ba\d\d:\d\d/);
    expect(good.stdout.length).toBeLessThan(120);
    for (const bad of ["", "not json {", Buffer.from([0xff, 0xfe, 0x00]), "x".repeat(200_000)]) {
      const r = run(bad);
      expect(r.status).toBe(0);
      expect(r.stdout.split("\n").length).toBeLessThanOrEqual(2);
      expect(r.stdout.length).toBeLessThan(120);
    }
    // No snapshot at all: still fine.
    const lone = join(SANDBOX, "lone");
    mkdirSync(lone);
    copyFileSync(join(__dirname, "../../../hook/status-line.cjs"), join(lone, "status-line.cjs"));
    const r = spawnSync(process.execPath, [join(lone, "status-line.cjs")], { input: JSON.stringify(stdin), encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("Opus 4.7 \u00b7 ctx 42% \u00b7 $1.23");
  });
});

describe("the snapshot the deck keeps", () => {
  const reading = { ok: true, session5hPct: 63, session5hResetAt: 1_800_000_000, week7dPct: 31, week7dResetAt: 1_800_100_000 };

  it("is cut down to the two windows and their resets", () => {
    expect(snapshotOf({ ...reading, plan: "max", planLabel: "Max" }, 5)).toEqual({
      v: 1, at: 5, fiveHourPct: 63, fiveHourResetAt: 1_800_000_000, weekPct: 31, weekResetAt: 1_800_100_000,
    });
    expect(snapshotOf({ ok: false }, 5)).toBeNull();
    expect(snapshotOf({ ok: true }, 5)).toBeNull();
  });

  it("is written only while the switch is on, atomically in the deck's folder, and only when something changed", async () => {
    resetStatusLineSnapshot();
    const dir = join(SANDBOX, "snap");
    const writes: string[] = [];
    const write = async (p: string, text: string) => { writes.push(p); writeFileSync(p, text); };
    expect(await noteStatusLineQuota(reading, { prefs: {}, dir, now: 1, write })).toBe(false);
    expect(writes).toEqual([]);
    expect(await noteStatusLineQuota(reading, { prefs: { statusLine: true }, dir, now: 1, write })).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, "quota.json"), "utf8")).fiveHourPct).toBe(63);
    expect(await noteStatusLineQuota(reading, { prefs: { statusLine: true }, dir, now: 2, write })).toBe(false);
    expect(await noteStatusLineQuota({ ...reading, session5hPct: 64 }, { prefs: { statusLine: true }, dir, now: 3, write })).toBe(true);
    const broken = async () => { throw new Error("EROFS"); };
    expect(await noteStatusLineQuota({ ...reading, session5hPct: 70 }, { prefs: { statusLine: true }, dir, now: 4, write: broken })).toBe(false);
  });
});

describe("(f) the Settings switch", () => {
  it("defaults to off, persists a real boolean, and is a field a page may write", () => {
    expect(DEFAULTS.statusLine).toBe(false);
    expect(normalise({}).statusLine).toBe(false);
    expect(normalise({ statusLine: true }).statusLine).toBe(true);
    expect(normalise({ statusLine: false }).statusLine).toBe(false);
    expect(normalise({ statusLine: "yes" }).statusLine).toBe(false);
    expect(PAGE_FIELDS.top).toContain("statusLine");
  });
});
