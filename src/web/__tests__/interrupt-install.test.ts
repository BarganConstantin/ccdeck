// The Interrupt entry, and the version gate in front of it.
//
// Claude Code fires `Interrupt` when a turn is cut short (Esc, Ctrl+C), which
// it does INSTEAD of `Stop`, and has since 2.1.335. An older Claude Code does
// not skip an event name it does not know: until 2.1.101 one made it ignore the
// whole settings.json. So the installer adds the entry only where every Claude
// Code it finds is 2.1.335 or newer, and takes its own entry back out where
// that stops being so. Run against a temp HOME with the versions handed in.
import { describe, it, expect, afterAll, beforeEach } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

// ------------------------------------------------------------- the installer

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-interrupt-install-"));
const FAKE_CLAUDE = join(DIR, ".claude");
const prevEnv = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  CODEX_HOME: process.env.CODEX_HOME,
};
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_CONFIG_DIR = FAKE_CLAUDE;
process.env.CODEX_HOME = join(DIR, "codex");

// @ts-expect-error — plain .mjs module, no types
const installer = await import("../../server/installer.mjs");
const { CLAUDE_DIR, installHooks, uninstallHooks } = installer as {
  CLAUDE_DIR: string;
  installHooks: (o: { provider: string; claudeVersions?: string[] }) => Promise<{ changed: boolean; events: string[] }>;
  uninstallHooks: (o: { provider: string }) => Promise<{ ok: boolean; changed: boolean }>;
};

// An installer that stopped honouring the environment would be rewriting the
// developer's own settings.json from here.
if (!resolve(CLAUDE_DIR).startsWith(resolve(DIR))) {
  throw new Error(`refusing to run: installer resolved ${CLAUDE_DIR}, outside ${DIR}`);
}

const SETTINGS = join(CLAUDE_DIR, "settings.json");

afterAll(() => {
  for (const [key, was] of Object.entries(prevEnv)) {
    if (was === undefined) delete process.env[key];
    else process.env[key] = was;
  }
  rmTempDir(DIR);
});

type Hook = { type?: string; command?: unknown };
type Group = { matcher?: string; hooks?: Hook[]; [k: string]: unknown };
type Settings = { model?: string; hooks: Record<string, Group[]> };

const read = (): Settings => JSON.parse(readFileSync(SETTINGS, "utf8"));
const write = (s: unknown) => writeFileSync(SETTINGS, JSON.stringify(s, null, 2) + "\n");
const commands = (groups: Group[] = []) => groups.flatMap(g => (g.hooks ?? []).map(h => String(h.command)));
const forwarders = (groups: Group[] = []) => commands(groups).filter(c => /agent-dag[\\/]hook\.js/.test(c));
const install = (claudeVersions: string[]) => installHooks({ provider: "claude", claudeVersions });

const MINE = { type: "command", command: "/usr/local/bin/notify-me.sh" };

beforeEach(() => {
  rmSync(SETTINGS, { force: true });
  mkdirSync(CLAUDE_DIR, { recursive: true });
  write({ model: "opus" });
});

describe("the Interrupt entry", () => {
  it("is installed beside Stop where Claude Code is 2.1.335 or newer", async () => {
    for (const v of ["2.1.335", "2.1.336", "2.2.0"]) {
      write({ model: "opus" });
      const r = await install([v]);
      expect(r.events, v).toContain("Interrupt");
      expect(forwarders(read().hooks.Interrupt), v).toHaveLength(1);
      expect(forwarders(read().hooks.Stop), v).toHaveLength(1);
      expect(read().model).toBe("opus");
    }
  });

  it("is left out where any Claude Code found is older, or none says which it is", async () => {
    for (const versions of [["2.1.334"], ["2.1.80"], ["2.1.400", "2.1.300"], []]) {
      write({ model: "opus" });
      const r = await install(versions);
      expect(r.events, versions.join(",")).not.toContain("Interrupt");
      expect(read().hooks.Interrupt, versions.join(",")).toBeUndefined();
      expect(forwarders(read().hooks.Stop)).toHaveLength(1);
    }
  });

  it("arrives on the first start after Claude Code is updated past the gate, and goes if it is rolled back", async () => {
    await install(["2.1.300"]);
    expect(read().hooks.Interrupt).toBeUndefined();
    await install(["2.1.340"]);
    expect(forwarders(read().hooks.Interrupt)).toHaveLength(1);
    expect(await install(["2.1.340"])).toMatchObject({ changed: false });
    await install(["2.1.300"]);
    // The key is the part an older Claude Code cannot read, so it goes too.
    expect(Object.keys(read().hooks)).not.toContain("Interrupt");
    expect(forwarders(read().hooks.Stop)).toHaveLength(1);
  });

  it("leaves the user's own Interrupt hook where it was, when ours goes", async () => {
    await install(["2.1.340"]);
    const s = read();
    s.hooks.Interrupt.unshift({ matcher: "user", hooks: [MINE] });
    write(s);
    await install(["2.1.300"]);
    expect(read().hooks.Interrupt).toEqual([{ matcher: "user", hooks: [MINE] }]);
  });

  it("goes with --uninstall like every other entry of ours", async () => {
    write({ model: "opus", hooks: { Interrupt: [{ hooks: [MINE] }] } });
    await install(["2.1.340"]);
    expect(forwarders(read().hooks.Interrupt)).toHaveLength(1);
    expect(await uninstallHooks({ provider: "claude" })).toMatchObject({ ok: true, changed: true });
    expect(read().hooks.Interrupt).toEqual([{ hooks: [MINE] }]);
    expect(forwarders(Object.values(read().hooks).flat())).toEqual([]);
  });
});
