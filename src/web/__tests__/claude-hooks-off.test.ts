// Which Claude Code settings layer turns every hook off (claude-settings.mjs'
// claudeHooksOff), against scratch directories and never the real home.
import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error — server module, untyped by design (tsconfig.build.json)
import { claudeHooksOff } from "../../server/claude-settings.mjs";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

type Off = { where: string; file: string } | null;

async function fixture(env: Record<string, string> = {}) {
  const home = await mkdtemp(join(tmpdir(), "hooks-off-")); dirs.push(home);
  const dir = join(home, ".claude"); await mkdir(dir);
  const managed = join(home, "etc-claude-code"); await mkdir(managed);
  const remap = (file: string) => file.startsWith("/etc/claude-code/") ? join(managed, file.slice("/etc/claude-code/".length)) : file;
  const options = {
    home, env, platform: "linux",
    readJson: async (file: string) => JSON.parse(await readFile(remap(file), "utf8")),
    list: async (d: string) => readdir(remap(d)),
  };
  return {
    home, dir, managed,
    put: (file: string, body: unknown) => writeFile(file, typeof body === "string" ? body : JSON.stringify(body)),
    read: () => claudeHooksOff(options) as Promise<Off>,
  };
}

describe("claudeHooksOff", () => {
  it("names the user's settings.json when it holds disableAllHooks: true", async () => {
    const f = await fixture();
    await f.put(join(f.dir, "settings.json"), { disableAllHooks: true });
    expect(await f.read()).toEqual({ where: "user", file: "~/.claude/settings.json" });
  });

  it("follows CLAUDE_CONFIG_DIR for the user layer", async () => {
    const f = await fixture();
    const other = join(f.home, "elsewhere"); await mkdir(other);
    await writeFile(join(other, "settings.json"), JSON.stringify({ disableAllHooks: true }));
    // The override is resolved as a real path, so this case runs on the host's
    // own platform: a Windows temp dir read as a posix path would resolve
    // against the working directory and find nothing.
    const platform = process.platform;
    const sep = platform === "win32" ? "\\" : "/";
    const g = await (async () => {
      const options = { home: f.home, env: { CLAUDE_CONFIG_DIR: other }, platform };
      return claudeHooksOff(options) as Promise<Off>;
    })();
    expect(g).toEqual({ where: "user", file: ["~", "elsewhere", "settings.json"].join(sep) });
  });

  it("names the organization's remote-settings.json", async () => {
    const f = await fixture();
    await f.put(join(f.dir, "remote-settings.json"), { disableAllHooks: true });
    expect(await f.read()).toEqual({ where: "organization", file: "~/.claude/remote-settings.json" });
  });

  it("names managed-settings.json", async () => {
    const f = await fixture();
    await f.put(join(f.managed, "managed-settings.json"), { disableAllHooks: true });
    expect(await f.read()).toEqual({ where: "managed", file: "/etc/claude-code/managed-settings.json" });
  });

  it("names a managed drop-in", async () => {
    const f = await fixture();
    await mkdir(join(f.managed, "managed-settings.d"));
    await f.put(join(f.managed, "managed-settings.d", "10-hooks.json"), { disableAllHooks: true });
    expect(await f.read()).toEqual({ where: "managed", file: "/etc/claude-code/managed-settings.d/10-hooks.json" });
  });

  it("lets managed outrank the organization, and the organization the user", async () => {
    const f = await fixture();
    await f.put(join(f.dir, "settings.json"), { disableAllHooks: true });
    expect((await f.read())?.where).toBe("user");
    await f.put(join(f.dir, "remote-settings.json"), { disableAllHooks: true });
    expect((await f.read())?.where).toBe("organization");
    await f.put(join(f.managed, "managed-settings.json"), { disableAllHooks: true });
    expect((await f.read())?.where).toBe("managed");
  });

  it("is null when the key is false, absent, or not exactly true", async () => {
    const f = await fixture();
    expect(await f.read()).toBeNull();
    await f.put(join(f.dir, "settings.json"), { disableAllHooks: false });
    expect(await f.read()).toBeNull();
    await f.put(join(f.dir, "settings.json"), { disableAllHooks: "true" });
    expect(await f.read()).toBeNull();
    await f.put(join(f.dir, "settings.json"), {});
    expect(await f.read()).toBeNull();
  });

  it("counts invalid JSON and a non-object as not set, and never throws", async () => {
    const f = await fixture();
    await f.put(join(f.dir, "settings.json"), "{ nope");
    expect(await f.read()).toBeNull();
    await f.put(join(f.dir, "settings.json"), "[true]");
    expect(await f.read()).toBeNull();
    expect(await claudeHooksOff({ home: undefined, env: null, platform: "linux" })).toBeNull();
  });
});
