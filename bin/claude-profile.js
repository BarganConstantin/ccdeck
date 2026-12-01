#!/usr/bin/env node
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  claudeProfilePath, openClaudeProfileFile, profileForSession, readClaudeProfiles, setClaudeProfiles, splitProfileSessionId,
} from "../src/server/claude-profiles.mjs";
import { challengeProof } from "../src/server/deck-probe.mjs";
import { randomBytes } from "node:crypto";
import { updateClaudeProfileHooks } from "../src/server/installer.mjs";
import { editClaudeProfiles } from "../src/server/claude-profile-registry-edit.mjs";

const usage = [
  "Usage: ccdeck claude-profile <command>",
  "  path | status [profile]",
  "  add <id> <name> <provider> <config-dir> <executable> [args...]",
  "  rename <profile> <name> | command <profile> <executable> [args...]",
  "  enable <profile> | disable <profile> | forget <profile>",
  "  install <profile> | remove <profile> | resume <session-key>",
].join("\n");
const registryActions = new Set(["add", "rename", "command", "enable", "disable", "forget"]);

async function editRegistry(action, id, args) {
  const count = args.length;
  if (!id || (action === "add" ? count < 4 : action === "command" ? count < 1 : count !== (action === "rename" ? 1 : 0))) {
    throw new Error(usage);
  }
  const result = await editClaudeProfiles(entries => {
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
    if (action === "enable" || action === "disable") updated.enabled = action === "enable";
    return { profiles: entries.map(profile => profile.id === id ? updated : profile), result: { id, enabled: updated.enabled } };
  });
  console.log(JSON.stringify({ ...result, restartRequired: true }));
}

async function registered(profile) {
  const root = join(profile.configDir, "agent-dag");
  try {
    if (await realpath(root) !== root) return false;
    const entries = (await readdir(root)).filter(name => /^\d+\.json$/.test(name)).slice(0, 32);
    return (await Promise.all(entries.map(async name => {
      try {
        const file = join(root, name);
        const handle = await openClaudeProfileFile(file);
        let row;
        try {
          if ((await handle.stat()).size > 16 * 1024) return false;
          row = JSON.parse(await handle.readFile("utf8"));
        } finally {
          await handle.close();
        }
        if (row.claudeProfileId !== profile.id || typeof row.claudeProfileToken !== "string" || !/^[a-f0-9]{64}$/.test(row.claudeProfileToken)
          || !Number.isInteger(row.port) || row.port < 1 || row.port > 65535) return false;
        const nonce = randomBytes(16).toString("hex");
        const query = new URLSearchParams({ nonce, claudeProfile: profile.id });
        const result = await fetch(`http://127.0.0.1:${row.port}/api/hook-challenge?${query}`, {
          redirect: "error", signal: AbortSignal.timeout(800),
        });
        return result.ok && (await result.json()).proof === challengeProof(row.claudeProfileToken, nonce);
      } catch { return false; }
    }))).some(Boolean);
  } catch { return false; }
}

async function main([action, id, ...extra]) {
  if (action === "--help" && id === undefined) {
    console.log(usage);
    return;
  }
  if (action === "path" && id === undefined) {
    console.log(claudeProfilePath());
    return;
  }
  if (registryActions.has(action)) return editRegistry(action, id, extra);
  if (!["status", "install", "remove", "resume"].includes(action) || extra.length || (!id && action !== "status")) {
    throw new Error(usage);
  }
  const entries = readClaudeProfiles();
  if (action === "resume") {
    setClaudeProfiles(entries);
    const profile = profileForSession(id);
    if (!profile) throw new Error("This session's Claude profile is unavailable");
    const { nativeId } = splitProfileSessionId(id);
    const info = await lstat(profile.command);
    if (!info.isFile() && !info.isSymbolicLink()) throw new Error("Claude profile command is not an executable file");
    await access(profile.command, constants.X_OK);
    // Keep the wrapper responsible for selecting its own credentials.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(?:ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN$|CLAUDE_CODE_USE_|AZURE_(?:CLIENT_SECRET|CLIENT_ID|TENANT_ID|FEDERATED_TOKEN_FILE)$)/i.test(key)));
    env.CLAUDE_CONFIG_DIR = profile.configDir;
    const child = spawn(profile.command, [...profile.args, "--resume", nativeId], { env, stdio: "inherit", shell: false });
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve(code ?? (signal === "SIGINT" ? 130 : 1)));
    });
    return;
  }
  const profiles = id ? entries.filter(profile => profile.id === id) : entries;
  if (id && !profiles.length) throw new Error("Unknown Claude profile");
  for (const profile of profiles) {
    if (action === "status") {
      let installed = null;
      try { ({ installed } = await updateClaudeProfileHooks(profile, action)); } catch { /* profile directory unavailable */ }
      console.log(JSON.stringify({
        id: profile.id, name: profile.name, provider: profile.provider,
        enabled: profile.enabled, hooksInstalled: installed, registered: profile.enabled && await registered(profile),
      }));
    } else {
      const result = await updateClaudeProfileHooks(profile, action);
      console.log(JSON.stringify({ id: profile.id, ...result }));
    }
  }
}

export async function runClaudeProfile(args) {
  try {
    await main(args);
  } catch (error) {
    console.error(error?.code ? "Claude profile action failed." : error.message);
    process.exitCode = 1;
  }
}
