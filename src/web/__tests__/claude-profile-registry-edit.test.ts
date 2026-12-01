import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../../../bin/agent-dag.js", import.meta.url));

test("editing profiles is explicit and preserves hooks and the prior registry after invalid input", async () => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), "ccdeck-claude-registry-")));
  const data = join(temp, "data");
  const config = join(temp, "profile");
  const registry = join(data, "claude-profiles.json");
  const settings = join(config, "settings.json");
  const env = { ...process.env, CCDECK_HOME: data, CLAUDE_CONFIG_DIR: join(temp, "default") };
  const run = (...args: string[]) => exec(process.execPath, [cli, "claude-profile", ...args], { env });
  try {
    await mkdir(config);
    await writeFile(settings, '{}\n');
    const launch = process.execPath;
    const add = await run("add", "foundry", "Foundry Fixture", "azure", config, launch, "literal & value");
    expect(JSON.parse(add.stdout)).toEqual({ id: "foundry", enabled: false, restartRequired: true });
    const mode = (await stat(registry)).mode & 0o777;
    expect(process.platform === "win32" ? 0o600 : mode).toBe(0o600);

    await run("enable", "foundry");
    await run("rename", "foundry", "Workspace Fixture");
    const before = await readFile(registry, "utf8");
    expect(JSON.parse(before).profiles[0]).toMatchObject({
      id: "foundry", name: "Workspace Fixture", enabled: true, args: ["literal & value"],
    });
    await expect(run("command", "foundry", launch, "--resume")).rejects.toMatchObject({ code: 1 });
    await expect(run("add", "foundry", "Duplicate", "azure", config, launch)).rejects.toMatchObject({ code: 1 });
    expect(await readFile(registry, "utf8")).toBe(before);

    await run("command", "foundry", launch, "--version");
    await run("disable", "foundry");
    expect(JSON.parse(await readFile(registry, "utf8")).profiles[0]).toMatchObject({ args: ["--version"], enabled: false });
    await run("forget", "foundry");
    expect(JSON.parse(await readFile(registry, "utf8")).profiles).toEqual([]);
    expect(await readFile(settings, "utf8")).toBe('{}\n');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
