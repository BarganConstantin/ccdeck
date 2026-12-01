import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, link, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error The server modules are untyped.
import { activeClaudeProfiles, attributeClaudeEvent, authorizeClaudeProfile, profileForSession, profileSessionId,
  profileTranscriptPath, readClaudeProfiles, setClaudeProfiles } from "../../server/claude-profiles.mjs";
// @ts-expect-error The server modules are untyped.
import { updateClaudeProfileHooks } from "../../server/installer.mjs";
// @ts-expect-error The server modules are untyped.
import { discoveryPath, ensureDiscovery, writeDiscovery } from "../../server/discovery.mjs";
// @ts-expect-error The server modules are untyped.
import { handleHookChallenge } from "../../server/hook-challenge.mjs";

const NATIVE = "73bd6ed0-cba3-4b22-9a25-525255085010";
let temp: string;

beforeEach(async () => { temp = await realpath(await mkdtemp(join(tmpdir(), "ccdeck-claude-profiles-"))); });
afterEach(async () => {
  setClaudeProfiles([]);
  vi.unstubAllEnvs();
  await rm(temp, { force: true, recursive: true });
});

async function fixtures() {
  const teams = join(temp, "teams");
  const foundry = join(temp, "foundry");
  await Promise.all([mkdir(teams), mkdir(foundry)]);
  vi.stubEnv("CLAUDE_CONFIG_DIR", teams);
  return [
    { id: "teams", name: "Claude Teams", provider: "anthropic", configDir: teams, command: process.execPath, args: [], enabled: true },
    { id: "foundry", name: "Azure Foundry", provider: "azure", configDir: foundry, command: process.execPath, args: [], enabled: true },
  ];
}

async function load(entries: unknown) {
  const file = join(temp, "profiles.json");
  await writeFile(file, JSON.stringify({ version: 1, profiles: entries }));
  return readClaudeProfiles(file);
}

describe("registered Claude profiles", () => {
  it("adopts the effective root and refuses overlapping roots and missing identifiers", async () => {
    const [teams, foundry] = await fixtures();
    expect((await load([teams, foundry])).map((entry: { primary: boolean }) => entry.primary)).toEqual([true, false]);
    await expect(load([{ ...teams, id: undefined }])).rejects.toThrow("Invalid Claude profile");
    await expect(load([teams, { ...foundry, configDir: teams.configDir }])).rejects.toThrow("Invalid Claude profile");
  });

  it("keeps disabled primary metadata and healthy siblings when another root is missing", async () => {
    const [teams, foundry] = await fixtures();
    const entries = await load([{ ...teams, enabled: false }, foundry,
      { ...foundry, id: "missing", configDir: join(temp, "missing") }]);
    expect(entries[0]).toMatchObject({ primary: true, enabled: false });
    setClaudeProfiles(entries);
    expect(activeClaudeProfiles().map((entry: { id: string }) => entry.id)).toEqual(["foundry", "missing"]);
  });

  it("isolates same-native-ID events, credentials and transcript paths", async () => {
    const entries = await load(await fixtures());
    setClaudeProfiles(entries);
    const [teams, foundry] = activeClaudeProfiles();
    const projects = join(foundry.configDir, "projects", "project");
    await mkdir(projects, { recursive: true });
    const transcript = join(projects, `${NATIVE}.jsonl`);
    await writeFile(transcript, "{}\n");
    const raw = { provider: "claude", session_id: NATIVE, transcript_path: transcript, claude_profile_id: "spoofed" };
    const first = attributeClaudeEvent(raw, teams);
    const second = attributeClaudeEvent(raw, foundry);
    expect(first.session_id).not.toEqual(second.session_id);
    expect(first.transcript_path).toBeUndefined();
    expect(second).toMatchObject({ claude_profile_id: "foundry", native_session_id: NATIVE, transcript_path: transcript });
    expect(attributeClaudeEvent(second, null)).toBeNull();
    expect(authorizeClaudeProfile("foundry", teams.token)).toBeNull();
    expect(authorizeClaudeProfile("foundry", foundry.token)?.id).toBe("foundry");
    expect(profileTranscriptPath(foundry, transcript, "dbfe698e-911e-46d3-aace-3b8287212620")).toBeNull();
    const alternate = join(temp, "alternate");
    await mkdir(alternate);
    setClaudeProfiles(await load([entries[0], { ...entries[1], configDir: alternate }]));
    expect(profileForSession(second.session_id)).toBeNull();
    expect(profileSessionId(entries[1], NATIVE)).toBe(second.session_id);
  });

  it("installs and removes only the selected profile's forwarders", async () => {
    const [teams, foundry] = await load(await fixtures());
    const settings = join(foundry.configDir, "settings.json");
    const thirdParty = { matcher: "Bash", hooks: [{ type: "command", command: "audit-example" }] };
    await writeFile(settings, JSON.stringify({ hooks: { PreToolUse: [thirdParty] } }));
    expect(await updateClaudeProfileHooks(foundry, "install")).toEqual({ changed: true });
    const installed = JSON.parse(await readFile(settings, "utf8"));
    expect(installed.hooks.PreToolUse[0]).toEqual(thirdParty);
    expect(await updateClaudeProfileHooks(foundry, "status")).toEqual({ installed: true });
    expect(await updateClaudeProfileHooks(foundry, "install")).toEqual({ changed: false });
    await expect(stat(join(teams.configDir, "settings.json"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await updateClaudeProfileHooks(foundry, "remove")).toEqual({ changed: true });
    expect(JSON.parse(await readFile(settings, "utf8"))).toEqual({ hooks: { PreToolUse: [thirdParty] } });
    expect(await updateClaudeProfileHooks(foundry, "remove")).toEqual({ changed: false });
  });

  it("refuses hard links when writing profile discovery records", async () => {
    setClaudeProfiles(await load(await fixtures()));
    const [, profile] = activeClaudeProfiles();
    const target = join(temp, "untouched");
    await writeFile(target, "fixture");
    await mkdir(join(profile.configDir, "agent-dag"));
    await chmod(join(profile.configDir, "agent-dag"), 0o700);
    await link(target, discoveryPath(profile));
    await expect(writeDiscovery({ port: 4317, token: profile.token, profile, codex: false })).rejects.toThrow("Unsafe Claude profile file");
    expect(await readFile(target, "utf8")).toBe("fixture");
  });

  it("uses the selected profile's challenge and credential in the real hook", async () => {
    setClaudeProfiles(await load(await fixtures()));
    const [, profile] = activeClaudeProfiles();
    let seen: unknown;
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/api/hook-challenge") { handleHookChallenge(req, res, url); return; }
      const captured = authorizeClaudeProfile(req.headers["x-ccdeck-claude-profile"], req.headers["x-ccdeck-claude-token"]);
      let body = "";
      req.on("data", chunk => { body += chunk; });
      req.on("end", () => {
        if (captured) seen = attributeClaudeEvent(JSON.parse(body), captured);
        res.writeHead(captured ? 200 : 401).end();
      });
    });
    await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing test listener");
      const options = { port: address.port, token: profile.token, profile, codex: false };
      expect((await ensureDiscovery(options)).rewritten).toBe(true);
      expect((await ensureDiscovery(options)).rewritten).toBe(false);
      await updateClaudeProfileHooks(profile, "install");
      const hookScript = join(profile.configDir, "agent-dag", "hook.js");
      const child = spawn(process.execPath, [hookScript, "--provider", "claude"], {
        env: { ...process.env, CLAUDE_CONFIG_DIR: profile.configDir },
        stdio: ["pipe", "ignore", "ignore"],
      });
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify({ session_id: NATIVE, cwd: temp, hook_event_name: "SubagentStart", agent_id: "example" }));
      await new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", code => code === 0 ? resolve() : reject(new Error(`Hook exited ${code}`)));
      });
      expect(seen).toMatchObject({ claude_profile_id: "foundry", hook_event_name: "SubagentStart", agent_id: "example" });
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});
