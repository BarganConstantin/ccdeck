import { mkdir, open, realpath, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createTemp } from "./atomic-write.mjs";
import {
  claudeProfilePath, openClaudeProfileFile, readClaudeProfiles, writeClaudeProfileFile,
} from "./claude-profiles.mjs";

async function readSnapshot(path) {
  const handle = await openClaudeProfileFile(path).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!handle) return null;
  try {
    if ((await handle.stat()).size > 64 * 1024) throw new Error("Invalid Claude profile registry");
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

/** Registry edits change deck metadata only. Hooks have their own commands. */
export async function editClaudeProfiles(mutate, file = claudeProfilePath()) {
  const directory = dirname(file);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const target = join(await realpath(directory), basename(file));
  const lockPath = `${target}.lock`;
  const lock = await open(lockPath, "wx", 0o600).catch(error => {
    if (error.code === "EEXIST") throw new Error("Claude profile registry is locked by another edit.");
    throw error;
  });
  try {
    const previous = await readSnapshot(target);
    const entries = readClaudeProfiles(target);
    const { profiles, result } = mutate(entries);
    const content = JSON.stringify({ version: 1, profiles }, null, 2) + "\n";
    if (content === previous) return result;

    const { tmp, handle } = await createTemp(target, { mode: 0o600 });
    try {
      try {
        await handle.writeFile(content, "utf8");
      } finally {
        await handle.close();
      }
      readClaudeProfiles(tmp);
      await writeClaudeProfileFile(target, content, async () => {
        if (await readSnapshot(target) !== previous) throw new Error("Claude profile registry changed during the edit.");
      });
    } finally {
      await unlink(tmp).catch(() => {});
    }
    return result;
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

export async function changeClaudeProfile(action, id, args, file) {
  return editClaudeProfiles(entries => {
    const existing = entries.find(profile => profile.id === id);
    if (action === "add") {
      if (existing) throw new Error("This Claude profile ID is already registered.");
      const [name, provider, configDir, command, ...launchArgs] = args;
      const profile = { id, name, provider, configDir, command, args: launchArgs, enabled: false };
      return { profiles: [...entries, profile], result: { id, enabled: false } };
    }
    if (!existing) throw new Error("Unknown Claude profile");
    if (action === "forget") return { profiles: entries.filter(profile => profile.id !== id), result: { id, forgotten: true } };
    const updated = { ...existing };
    if (action === "rename") [updated.name] = args;
    if (action === "command") [updated.command, ...updated.args] = args;
    if (action === "update") [updated.name, updated.command, ...updated.args] = args;
    if (action === "enable" || action === "disable") updated.enabled = action === "enable";
    return { profiles: entries.map(profile => profile.id === id ? updated : profile), result: { id, enabled: updated.enabled } };
  }, file);
}
