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
