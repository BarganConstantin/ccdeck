// The names the engine gave the agent consoles the deck started, by the session
// they carry: `ccdeck tui` ends a Claude or Codex session by that name where
// there is no tmux to list it from (Windows), and no engine answer to an open
// says it. Learnt only from the engine's own launch, adopt and claim answers,
// in this process's memory; a deck that restarted since has forgotten, and the
// session's end is then not guessed (tui-routes.mjs says so).
const MAX = 256;
const CONSOLE = /^ccdeck-(?:claude|codex)-[0-9a-f]{8}$/;
const byId = new Map();
const byKey = new Map();
const keep = (map, key, value) => {
  if (!key || typeof key !== "string") return;
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX) map.delete(map.keys().next().value);
};
const lower = (v) => (typeof v === "string" ? v.toLowerCase() : "");

/** Note what an engine answer to `method` says of a console's name. */
export function noteConsoleName(method, question, said) {
  const body = said?.body;
  if (said?.status < 200 || said?.status >= 300 || !body || typeof body !== "object" || body.ok !== true) return;
  if (method === "launch" && CONSOLE.test(String(body.name ?? ""))) {
    keep(byKey, question?.key, body.name);
    keep(byId, lower(body.sessionId), body.name);
  } else if (method === "adopt" && CONSOLE.test(String(body.name ?? ""))) {
    keep(byId, lower(question?.sessionId), body.name);
  } else if (method === "claim" && body.claimed === true) {
    const name = byKey.get(question?.key);
    if (name) keep(byId, lower(question?.sessionId), name);
  }
}

/** The console name of session `id`, or null when none was learnt. */
export const consoleNameOf = (id) => byId.get(lower(id)) ?? null;
