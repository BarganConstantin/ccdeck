import { readBody, send } from "./http-io.mjs";
import { isAuthorizedDataRead, isLoopbackHost } from "./request-gates.mjs";
import { claudeProfileById, readClaudeProfiles } from "./claude-profiles.mjs";
import { changeClaudeProfile } from "./claude-profile-registry-edit.mjs";
import { updateClaudeProfileHooks } from "./installer.mjs";

const registryActions = new Set(["add", "update", "enable", "disable", "forget"]);
const hookActions = new Set(["install", "remove"]);
const localAddresses = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

async function listProfiles() {
  return Promise.all(readClaudeProfiles().map(async profile => {
    const active = claudeProfileById(profile.id);
    const { installed } = await updateClaudeProfileHooks(profile, "status").catch(() => ({ installed: null }));
    return {
      ...profile,
      hooksInstalled: installed,
      loaded: active?.configDir === profile.configDir && active.provider === profile.provider,
    };
  }));
}

/** The standard mutation gate runs before dispatch. Profile setup stays on the
 *  local deck, including when a paired device can read other dashboard data. */
export async function handleClaudeProfiles(req, res) {
  if (!localAddresses.has(req.socket?.remoteAddress) || !isLoopbackHost(req.headers.host)) {
    return send(res, 403, { ok: false });
  }
  if (req.method === "GET") {
    if (!isAuthorizedDataRead(req)) return send(res, 401, { ok: false });
    try { return send(res, 200, { ok: true, profiles: await listProfiles() }); }
    catch { return send(res, 409, { ok: false }); }
  }
  if (req.method !== "POST") return send(res, 405, { ok: false });
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") {
    return send(res, 415, { ok: false });
  }

  let body;
  try { body = JSON.parse(await readBody(req, res, 20_000)); }
  catch { return send(res, 400, { ok: false }); }
  const { action, id, args = [] } = body ?? {};
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(id)
    || !Array.isArray(args) || args.length > 36 || args.some(arg => typeof arg !== "string")) {
    return send(res, 400, { ok: false });
  }
  try {
    if (registryActions.has(action)) {
      const valid = action === "add" ? args.length >= 4 : action === "update" ? args.length >= 2
        : args.length === 0;
      if (!valid) return send(res, 400, { ok: false });
      await changeClaudeProfile(action, id, args);
    } else if (hookActions.has(action) && !args.length) {
      const profile = readClaudeProfiles().find(entry => entry.id === id);
      if (!profile) return send(res, 404, { ok: false });
      await updateClaudeProfileHooks(profile, action);
    } else return send(res, 400, { ok: false });
    return send(res, 200, { ok: true, restartRequired: registryActions.has(action) });
  } catch {
    return send(res, 409, { ok: false });
  }
}
