// /api/devices: the machines this deck reaches over SSH, and what is running
// on them.
//
//   GET  /api/devices             every saved device, with its connection state
//   POST /api/devices/add         save one: { name?, alias } or { name?, host, user, port? }
//   POST /api/devices/remove      { id, removeKey? } — forget it and close its connection; with
//                                 removeKey, also take ccdeck's key out of the device first
//                                 (answers key: removed | unreachable | failed | none)
//   POST /api/devices/rename      { id, name } — show it under another name
//   GET  /api/devices/ssh-hosts   the concrete Host aliases of ~/.ssh/config, to pick from
//   POST /api/devices/test        { id } or { draft } — connect and read, without saving
//                           { draft, password, enrollKey: true } — enroll an SSH key
//   POST /api/devices/trust       { confirm } — trust the host key a test showed, and test again
//   POST /api/devices/workspace   open, launch or adopt (continue an ended session) on a
//                                 saved device, returning a local ticket
//   POST /api/devices/disconnect  { id } — close the connection; nothing on the device changes
//   POST /api/devices/install     { id } — install ccdeck there with npm, start it, read it
//   POST /api/devices/start       { id } — start the ccdeck installed there, read it
//   POST /api/devices/session-name { id, provider, sessionId, name|null } — name a session on that device
//   POST /api/devices/image?id=   a picture's raw bytes: kept by the deck on that device, its path there answered
//   POST /api/devices/terminal    { id } — the ssh command a terminal here types to reach it
//   GET  /api/devices/sessions?id=   that device's live sessions, each tied to it
//   GET  /api/devices/history?id=&provider=&q=&after=   one page of that device's
//                                 session History (its older conversations)
//
// BEHIND THE GATES EVERY OTHER ROUTE IS. The reads are in GUARDED_READS
// (request-gates.mjs): which machines the user reaches, as whom, and what runs
// there is the user's own, and the deck's page is the only caller. The POSTs
// are mutations, so only that page or a client holding the deck's token gets
// past isAuthorizedMutation. None of this is offered to paired decks: the LAN
// listener is its own socket with its own protocol and never reaches here.
//
// A test or a read ANSWERS 200 WITH A TYPE, whatever happened on the far side:
// `{ ok, type, … }` where `type` is one of ok, host_key_unknown,
// host_key_changed, auth_failed, unreachable, no_remote_ccdeck,
// version_too_old, ssh_missing, trust_expired or failed (device-link.mjs and
// device-ssh.mjs say what each carries). A 4xx is a request this deck will not
// act on: a body it cannot read, a device it does not have, input it refuses.
// No sentence for a person is written here; the page words each type.
import { deviceStore } from "./device-store.mjs";
import { createDeviceLinks } from "./device-link.mjs";
import { destinationKey, parseDeviceInput } from "./device-input.mjs";
import { createDeviceIdentities } from "./device-identity.mjs";
import { REMOTE_MIN_VERSION } from "./device-remote.mjs";
import { homedir } from "node:os";
import { readBody, readBytes, send } from "./http-io.mjs";
import { CHAT_IMAGE_MAX_BYTES, chatImageKind } from "./chat-image.mjs";
import { sshConfigHosts } from "./device-ssh-hosts.mjs";

/** The largest body a device route reads: a few short fields. */
export const DEVICE_BODY_LIMIT = 12 * 1024;

let shared = null;
/** The deck's own store and connections, made the first time a route needs them. */
function deckDeps() {
  if (!shared) {
    const identities = createDeviceIdentities();
    shared = { store: deviceStore, identities, links: createDeviceLinks({ store: deviceStore, identities }) };
  }
  return shared;
}

async function readJson(req, res) {
  const raw = await readBody(req, res, DEVICE_BODY_LIMIT).catch(() => null);
  if (raw !== null) {
    try {
      const value = JSON.parse(raw);
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch { /* answered below */ }
  }
  // A no-op when readBody has already answered 413.
  send(res, 400, { ok: false, error: "bad_body" });
  return null;
}

/** A device as the page sees it: the record, without what only the deck
 *  needs, and how its connection stands. */
async function forPage(device, { links, identities }) {
  const where = device.alias ? { alias: device.alias } : { host: device.host, user: device.user, port: device.port };
  // managedKey: ccdeck made a key for this device, so Remove may take it out.
  const managed = identities ? Boolean(await identities.lookup(device).catch(() => null)) : false;
  return { id: device.id, name: device.name, ...where, addedAt: device.addedAt, link: links.status(device), ...(managed ? { managedKey: true } : {}) };
}

const typed = (res, result) => send(res, 200, { ...result, ok: result.type === "ok" });
const notFound = (res) => send(res, 404, { ok: false, error: "not_found" });
const idOf = (value) => (typeof value === "string" && value.length <= 64 ? value : "");

export async function handleDeviceList(req, res, deps = deckDeps()) {
  const devices = await deps.store.list();
  return send(res, 200, { ok: true, minimumVersion: REMOTE_MIN_VERSION, devices: await Promise.all(devices.map(d => forPage(d, deps))) });
}

export async function handleDeviceAdd(req, res, deps = deckDeps()) {
  const body = await readJson(req, res);
  if (!body) return;
  const saved = await deps.store.add(body);
  if (!saved.ok) {
    const status = saved.code === "duplicate" || saved.code === "full" ? 409 : 400;
    return send(res, status, { ok: false, error: saved.code, field: saved.field });
  }
  return send(res, 200, { ok: true, device: await forPage(saved.device, deps) });
}

export async function handleDeviceRemove(req, res, deps = deckDeps()) {
  const body = await readJson(req, res);
  if (!body) return;
  const device = await deps.store.get(idOf(body.id));
  if (!device) return notFound(res);
  // One key folder belongs to one destination: if another saved record shares
  // it, the key is that record's too, and neither the device nor the folder is touched.
  const target = destinationKey(device);
  const shared = (await deps.store.list()).some(d => d.id !== device.id && destinationKey(d) === target);
  let key = { type: "none" };
  if (body.removeKey === true && !shared && deps.identities && await deps.identities.lookup(device)) {
    key = await deps.links.removeKey(device).catch(() => ({ type: "failed" }));
  }
  // Whatever the key did, the device goes: the record, the connection, the local key.
  const removed = await deps.store.remove(device.id);
  if (!removed) return notFound(res);
  deps.links.forget(removed);
  if (!shared) await deps.identities?.remove(removed).catch(() => {});
  const showLine = (key.type === "unreachable" || key.type === "failed") && key.publicKey;
  return send(res, 200, { ok: true, key: key.type, ...(showLine ? { publicKey: key.publicKey } : {}) });
}

export async function handleDeviceRename(req, res, deps = deckDeps()) {
  const body = await readJson(req, res);
  if (!body) return;
  const renamed = await deps.store.rename(idOf(body.id), typeof body.name === "string" ? body.name : "");
  if (!renamed.ok) {
    if (renamed.code === "not_found") return notFound(res);
    return send(res, 400, { ok: false, error: renamed.code, field: renamed.field });
  }
  return send(res, 200, { ok: true, device: await forPage(renamed.device, deps) });
}

/** The aliases a person can add with one press: the concrete `Host` names of
 *  their own ssh configuration that no saved device uses yet. Names only —
 *  never the host, user or anything else a block says. */
export async function handleDeviceSshHosts(req, res, deps = deckDeps(), read = sshConfigHosts) {
  const [hosts, devices] = await Promise.all([read().catch(() => []), deps.store.list()]);
  const saved = new Set(devices.map(d => d.alias).filter(Boolean));
  return send(res, 200, { ok: true, hosts: hosts.filter(alias => !saved.has(alias)) });
}

export async function handleDeviceTest(req, res, deps = deckDeps()) {
  const body = await readJson(req, res);
  if (!body) return;
  let device;
  if (body.draft !== undefined) {
    // Not saved yet: the same rules as a save, and no id, so nothing is
    // remembered about it but the connection itself.
    const parsed = parseDeviceInput(body.draft);
    if (!parsed.ok) return send(res, 400, { ok: false, error: parsed.code, field: parsed.field });
    device = { ...parsed.value, launcher: null };
  } else {
    device = await deps.store.get(idOf(body.id));
    if (!device) return notFound(res);
  }
  if (Object.hasOwn(body, "password")) {
    if (body.enrollKey !== true) return send(res, 400, { ok: false, error: "bad_body" });
    return typed(res, await deps.links.enroll(device, body.password));
  }
  return typed(res, await deps.links.check(device));
}

export async function handleDeviceTrust(req, res, deps = deckDeps()) {
  const body = await readJson(req, res);
  if (!body) return;
  return typed(res, await deps.links.trust(typeof body.confirm === "string" ? body.confirm : ""));
}

export async function handleDeviceDisconnect(req, res, deps = deckDeps()) {
  const body = await readJson(req, res);
  if (!body) return;
  const device = await deps.store.get(idOf(body.id));
  if (!device) return notFound(res);
  await deps.links.disconnect(device);
  return send(res, 200, { ok: true, link: deps.links.status(device) });
}

/** The saved device a POST names by `{ id }`, or null once it has answered. */
async function postedDevice(req, res, deps) {
  const body = await readJson(req, res);
  if (!body) return null;
  const device = await deps.store.get(idOf(body.id));
  if (!device) { notFound(res); return null; }
  return device;
}

// INSTALL AND START CHANGE THE DEVICE, so each is a person's press on this
// computer's page (a mutation, behind isAuthorizedMutation like every POST
// here), answered as a read is: `{ ok, type, … }` with the device's sessions
// when it came up, and how its connection stands now.
export async function handleDeviceInstall(req, res, deps = deckDeps()) {
  const device = await postedDevice(req, res, deps);
  if (!device) return;
  const result = await deps.links.install(device);
  return typed(res, { ...result, link: deps.links.status(device) });
}

export async function handleDeviceStart(req, res, deps = deckDeps()) {
  const device = await postedDevice(req, res, deps);
  if (!device) return;
  const result = await deps.links.start(device);
  return typed(res, { ...result, link: deps.links.status(device) });
}

/** The command a plain terminal on this computer types to reach the device,
 *  and the folder that terminal opens in: this user's home. Nothing runs
 *  here; the page opens the terminal and types it, as a person would. */
export async function handleDeviceTerminal(req, res, deps = deckDeps(), home = homedir) {
  const device = await postedDevice(req, res, deps);
  if (!device) return;
  const command = await deps.links.terminalCommand(device);
  if (!command) return typed(res, { type: "failed", detail: "terminal_command" });
  return typed(res, { type: "ok", command, cwd: home() });
}

export async function handleDeviceSessions(req, res, url, deps = deckDeps()) {
  const device = await deps.store.get(idOf(url.searchParams.get("id")));
  if (!device) return notFound(res);
  return typed(res, await deps.links.sessions(device));
}

/** Name a session on the device, there: the deck on that machine renames the
 *  provider's conversation and keeps its own name, through the one SSH command
 *  the Workspace already uses (device-link.mjs renameSession). The answer is
 *  typed as every device answer is; an old ccdeck there is
 *  `rename_unsupported`, never a quiet success. The name is cleaned and the ids
 *  checked in renameSession, and travel as JSON on stdin. */
export async function handleDeviceSessionName(req, res, deps = deckDeps()) {
  const body = await readJson(req, res);
  if (!body) return;
  const id = idOf(body.id);
  if (!id || typeof body.sessionId !== "string" || body.sessionId.length > 200 ||
      !(body.name === null || typeof body.name === "string" && body.name.length <= 4096)) {
    return send(res, 400, { ok: false, error: "bad_body" });
  }
  const reply = await deps.links.renameSession(id, { provider: body.provider, sessionId: body.sessionId, name: body.name });
  if (reply.type === "not_found") return notFound(res);
  if (reply.type === "bad_request") return send(res, 400, { ok: false, error: "bad_body" });
  return typed(res, reply);
}

/** One page of the device's History, read there by its deck's own route
 *  through the Workspace's SSH command (device-link.mjs history). The search
 *  is cleaned and the cursor checked there; an old ccdeck on the device is
 *  `version_too_old`, typed as every device answer is. */
export async function handleDeviceHistory(req, res, url, deps = deckDeps()) {
  const id = idOf(url.searchParams.get("id"));
  if (!id) return notFound(res);
  const reply = await deps.links.history(id, {
    provider: url.searchParams.get("provider") || "all",
    q: url.searchParams.get("q") ?? "",
    after: url.searchParams.get("after") || null,
  });
  if (reply.type === "not_found") return notFound(res);
  if (reply.type === "bad_request") return send(res, 400, { ok: false, error: "bad_query" });
  return typed(res, reply);
}

export async function handleDeviceWorkspace(req, res, terminal, deps = deckDeps()) {
  if (!terminal.enabled()) return send(res, 404, { ok: false, error: "not_found" });
  const body = await readJson(req, res);
  if (!body) return;
  const id = idOf(body.id);
  if (!id || !["open", "launch", "adopt"].includes(body.action)) return send(res, 400, { ok: false, error: "bad_body" });
  if (!terminal.enabled()) return send(res, 404, { ok: false, error: "not_found" });
  const reply = await deps.links.workspace(id, body);
  if (!terminal.enabled()) return send(res, 404, { ok: false, error: "not_found" });
  if (reply.type !== "ok") return typed(res, reply);
  const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim().toLowerCase() : "";
  const ticket = terminal.tickets.mint({
    remote: { port: reply.port, ticket: reply.ticket, connect: () => deps.links.workspaceStream(id, reply.port) },
    ...(origin ? { origin } : {}),
  });
  return send(res, 200, { ok: true, type: "ok", ticket, sessionId: reply.sessionId });
}

/**
 * POST /api/devices/image?id=<deviceId>, a picture's raw bytes as the body.
 *
 * A picture pasted into a session that runs on ANOTHER device cannot be a file
 * path here, so it is sent to that device over the SSH link it already has
 * (device-link.mjs image): its deck keeps it in its own chat-images folder and
 * the path THERE comes back, for the page to paste. The bytes travel only over
 * that link and the device's token never leaves it. An older ccdeck there is
 * answered 409 `version_too_old`, so the page can say "update", rather than
 * the picture being lost quietly.
 *
 * Checked here, before any SSH: the size (413 `too-large`, the cap of
 * /api/terminal/image) and the picture's kind (415 `not-image`). Answers:
 *
 *   200 { ok: true, path, platform }   path checked (device-remote.mjs)
 *   404 { ok: false, code: "not_found" }
 *   409 { ok: false, code: "version_too_old" | "terminal_unavailable" | "engine-unavailable" }
 *   413 / 415                          too-large / not-image
 *   502 { ok: false, code: "failed" }
 *   200 { ok: false, code, type, … }   a link failure, typed as every device
 *                                      route answers one (unreachable,
 *                                      auth_failed, host_key_*, no_remote_ccdeck,
 *                                      no_deck, …)
 */
export async function handleDeviceImage(req, res, url, deps = deckDeps()) {
  let bytes;
  try { bytes = await readBytes(req, res, CHAT_IMAGE_MAX_BYTES, { ok: false, code: "too-large" }); } catch { return; } // answered 413 already
  if (bytes.length > CHAT_IMAGE_MAX_BYTES) return send(res, 413, { ok: false, code: "too-large" });
  if (!chatImageKind(bytes)) return send(res, 415, { ok: false, code: "not-image" });
  const id = idOf(url.searchParams.get("id"));
  if (!id) return send(res, 404, { ok: false, code: "not_found" });
  const reply = await deps.links.image(id, bytes);
  if (reply.type === "ok") return send(res, 200, { ok: true, path: reply.path, platform: reply.platform });
  if (reply.type === "not_found") return send(res, 404, { ok: false, code: "not_found" });
  if (reply.type === "image_refused") {
    const code = reply.code;
    if (code === "not-image") return send(res, 415, { ok: false, code });
    if (code === "too-large") return send(res, 413, { ok: false, code });
    if (code === "terminal_unavailable" || code === "engine-unavailable") return send(res, 409, { ok: false, code });
    if (code === "no_deck") return send(res, 200, { ok: false, type: "no_deck", code });
    return send(res, 502, { ok: false, code: "failed" });
  }
  if (reply.type === "version_too_old") return send(res, 409, { ...reply, ok: false, code: "version_too_old" });
  if (reply.type === "failed" || reply.type === "bad_request") return send(res, 502, { ok: false, code: "failed" });
  // The link types the other device routes answer: 200 with the type.
  return send(res, 200, { ...reply, ok: false, code: reply.type });
}
