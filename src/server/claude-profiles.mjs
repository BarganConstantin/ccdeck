import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { constants, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { lstat, open, realpath, unlink } from "node:fs/promises";
import { createTemp, renameWithRetry } from "./atomic-write.mjs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { claudeConfigDir } from "./claude-dir.mjs";
import { deckDataDir } from "./deck-home.mjs";

const PROFILE_ID = /^[a-z][a-z0-9-]{0,31}$/;
const NATIVE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MAX_PROFILES = 24;
const profiles = new Map();

function invalid() {
  return new Error("Invalid Claude profile registry");
}

function isInside(parent, child) {
  const path = relative(parent, child);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function text(value, max) {
  return typeof value === "string" && value.trim() !== "" && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
}

export function claudeProfilePath() {
  return join(deckDataDir(), "claude-profiles.json");
}

export function readClaudeProfiles(file = claudeProfilePath()) {
  let raw;
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > 64 * 1024) throw invalid();
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  let doc;
  try { doc = JSON.parse(raw); } catch { throw invalid(); }
  if (doc?.version !== 1 || !Array.isArray(doc.profiles) || doc.profiles.length > MAX_PROFILES) throw invalid();

  const ids = new Set();
  const canonical = path => {
    try { return realpathSync(path); } catch { return resolve(path); }
  };
  const effectiveRoot = canonical(claudeConfigDir());
  const fallbackRoot = canonical(join(homedir(), ".claude"));
  const roots = new Set(effectiveRoot === fallbackRoot ? [] : [fallbackRoot]);
  return doc.profiles.map(item => {
    if (!item || typeof item.id !== "string" || !PROFILE_ID.test(item.id) || ids.has(item.id) || !text(item.name, 80)
      || !text(item.provider, 32) || !PROFILE_ID.test(item.provider)
      || !text(item.configDir, 1024) || !text(item.command, 1024)
      || typeof item.enabled !== "boolean" || !Array.isArray(item.args ?? [])
      || (item.args?.length ?? 0) > 32 || (item.args ?? []).some(arg => !text(arg, 512))
      || !isAbsolute(item.command) || item.args?.some(arg => /^--(?:resume|session-id|continue|settings|setting-sources)(?:=|$)/.test(arg) || ["--", "-r", "-c"].includes(arg))) throw invalid();
    const path = item.configDir.startsWith("~/") ? join(homedir(), item.configDir.slice(2)) : item.configDir;
    if (!isAbsolute(path)) throw invalid();
    let configDir;
    try {
      configDir = realpathSync(path);
      if (!statSync(configDir).isDirectory()) throw invalid();
    } catch (error) {
      if (error.code !== "ENOENT") throw invalid();
      configDir = resolve(path);
    }
    if ((effectiveRoot !== configDir && (isInside(effectiveRoot, configDir) || isInside(configDir, effectiveRoot)))
      || [...roots].some(root => root === configDir || isInside(root, configDir) || isInside(configDir, root))) throw invalid();
    roots.add(configDir);
    ids.add(item.id);
    return { id: item.id, name: item.name, provider: item.provider, configDir, command: item.command, args: item.args ?? [], enabled: item.enabled, primary: effectiveRoot === configDir };
  });
}

export function setClaudeProfiles(entries) {
  profiles.clear();
  for (const entry of entries) {
    profiles.set(entry.id, { ...entry, token: randomBytes(32).toString("hex") });
  }
}

export function primaryClaudeProfile() {
  return [...profiles.values()].find(profile => profile.primary) ?? null;
}

export function activeClaudeProfiles() {
  return [...profiles.values()].filter(profile => profile.enabled);
}

export function claudeProfileById(id) {
  const profile = profiles.get(id);
  return profile?.enabled ? profile : null;
}

export function authorizeClaudeProfile(id, token) {
  const profile = claudeProfileById(id);
  if (!profile || typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
  return timingSafeEqual(Buffer.from(profile.token, "hex"), Buffer.from(token, "hex")) ? profile : null;
}

function bindingOf(profile) {
  return createHash("sha256").update(JSON.stringify([profile.configDir, profile.provider])).digest("hex").slice(0, 24);
}

export function profileSessionId(profile, sessionId) {
  return profile && typeof profile.id === "string" && PROFILE_ID.test(profile.id)
    && typeof sessionId === "string" && NATIVE_ID.test(sessionId)
    ? `claude_${profile.id}_${bindingOf(profile)}_${sessionId.toLowerCase()}` : null;
}

export function splitProfileSessionId(id) {
  if (typeof id !== "string" || !id.startsWith("claude_")) return null;
  const [, profileId, binding, nativeId, extra] = id.split("_");
  return extra === undefined && PROFILE_ID.test(profileId ?? "") && /^[a-f0-9]{24}$/.test(binding ?? "")
    && NATIVE_ID.test(nativeId ?? "") ? { profileId, nativeId } : null;
}

export function profileForSession(id) {
  const parts = splitProfileSessionId(id);
  const profile = parts && claudeProfileById(parts.profileId);
  return profileSessionId(profile, parts?.nativeId) === id ? profile : null;
}

export function profileTranscriptPath(profile, path, nativeId) {
  if (!profile || typeof path !== "string" || !isAbsolute(path) || !/\.jsonl$/i.test(path)) return null;
  if (nativeId && basename(path).toLowerCase() !== `${nativeId.toLowerCase()}.jsonl`) return null;
  try {
    const root = join(profile.configDir, "projects");
    const safe = realpathSync(path);
    const info = lstatSync(path);
    return realpathSync(root) === root && safe === resolve(path) && isInside(root, safe) && info.isFile() && info.nlink === 1 ? safe : null;
  } catch {
    return null;
  }
}

export function attributeClaudeEvent(payload, profile) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return profile ? null : payload;
  const { claude_profile_id, claude_profile_name, claude_profile_provider, native_session_id, ...event } = payload;
  if (!profile) return splitProfileSessionId(event.session_id) ? null : event;
  const sessionId = profileSessionId(profile, event.session_id);
  if (!sessionId || event.provider !== "claude") return null;
  event.native_session_id = event.session_id;
  event.session_id = sessionId;
  event.claude_profile_id = profile.id;
  event.claude_profile_name = profile.name;
  event.claude_profile_provider = profile.provider;
  if (event.parent_session_id !== undefined) {
    const parent = profileSessionId(profile, event.parent_session_id);
    if (parent) event.parent_session_id = parent;
    else delete event.parent_session_id;
  }
  const transcript = profileTranscriptPath(profile, event.transcript_path, event.native_session_id);
  if (transcript) event.transcript_path = transcript;
  else delete event.transcript_path;
  return event;
}

async function checkedRegularFile(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || await realpath(path) !== path) {
    throw new Error("Unsafe Claude profile file");
  }
  return info;
}

export async function openClaudeProfileFile(path, flags = constants.O_RDONLY) {
  const before = await checkedRegularFile(path);
  const handle = await open(path, flags | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const after = await handle.stat();
    if (!after.isFile() || after.nlink !== 1 || before.dev !== after.dev || before.ino !== after.ino
      || await realpath(path) !== path) throw new Error("Claude profile file changed");
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** Stage a private file and replace its directory entry without following links. */
export async function writeClaudeProfileFile(path, content, beforeCommit = null) {
  const parent = dirname(path);
  const safeParent = async () => {
    if (await realpath(parent) !== parent) throw new Error("Unsafe Claude profile directory");
  };
  const existing = () => checkedRegularFile(path).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  await safeParent();
  const old = await existing();
  const { tmp, handle } = await createTemp(path, { mode: 0o600 });
  try {
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await safeParent();
    const current = await existing();
    if (old?.dev !== current?.dev || old?.ino !== current?.ino) throw new Error("Claude profile file changed");
    await beforeCommit?.();
    await renameWithRetry(tmp, path);
  } finally {
    if (await realpath(parent).catch(() => null) === parent) await unlink(tmp).catch(() => {});
  }
}
