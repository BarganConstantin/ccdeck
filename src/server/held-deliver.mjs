// "Always deliver for this session": the sessions whose held messages the deck
// delivers by itself (the card's tick, src/web/held-deliver.ts), and the claim
// that lets one window of the deck do the pressing.
//
//   GET  /api/held-deliver        → { ok: true, sessions: [<id>] }
//   POST /api/held-deliver        { sessionId, on } → { ok: true, sessions }
//   POST /api/held-deliver/claim  { sessionId, since } → 200 { ok: true } for
//        the first window to ask for that block, else 409 { ok: false,
//        reason: "off" | "before" | "taken" }
//   event: held-deliver   data: { sessions: [<id>] }   (to the pages only)
//
// IN MEMORY ONLY. The list lives in this process: a restart of ccdeck forgets
// it, and so does the session's own end (forgetHeldDeliver, called from the
// event pipeline). Nothing here is written to the prefs, the marks or any file,
// and it never touches Claude Code's own settings: this is not its Ctrl+X A,
// which is computer-wide and permanent.
//
// A deck can be open in several windows, and each would press the same Deliver.
// The claim is per block (`id@since`): the first window to ask presses, the
// others see "taken". A claim lapses after CLAIM_MS, so a window that closed
// between asking and pressing does not hold the block for ever.
//
// Only the held messages that come AFTER the tick was set are pressed. The
// block that stood then is the one whose card set the tick, and that card (or
// Chat's) presses Deliver itself; a claim for it would press it a second time
// from another window, or from the board right after Chat's keys. So the list
// keeps when each session was ticked, on this process's clock, the same clock
// that dates a block (`since` is the time the deck received its notification).
import { readBody, send } from "./http-io.mjs";
import { sseClients, trayClients, writeSse } from "./sse-clients.mjs";

/** The most sessions kept, as the mute list's; the oldest go first. */
export const HELD_MAX = 500;
/** The longest id kept, as the mute list's. */
const ID_MAX = 200;
/** How long a claim stands before another window may take the block. */
export const CLAIM_MS = 20_000;
/** The most claims kept; the oldest go first. */
const CLAIMS_MAX = 500;

/** Session id → when its tick was set. Insertion order is age: the oldest is the first. */
const sessions = new Map();
const claims = new Map();

const validId = id => typeof id === "string" && id.length > 0 && id.length <= ID_MAX;

export const heldDeliverSessions = () => [...sessions.keys()];
export const claimCount = () => claims.size;

/** Forget everything (the suite's). */
export function resetHeldDeliverForTest() {
  sessions.clear();
  claims.clear();
}

/** Tell every open page (the app's tray connection reads no sessions). */
function announce() {
  const frame = `event: held-deliver\ndata: ${JSON.stringify({ sessions: heldDeliverSessions() })}\n\n`;
  for (const res of sseClients) if (!trayClients.has(res)) writeSse(res, frame);
}

/** Put `id` on or off the list; true when that changed it, and the pages were told. */
export function setHeldDeliver(id, on, now = Date.now()) {
  if (!validId(id)) return false;
  if (on) {
    if (sessions.has(id)) return false;
    sessions.set(id, now);
    while (sessions.size > HELD_MAX) sessions.delete(sessions.keys().next().value);
  } else {
    if (!sessions.delete(id)) return false;
    for (const key of [...claims.keys()]) if (key.startsWith(`${id}@`)) claims.delete(key);
  }
  announce();
  return true;
}

/** The session ended: it is not remembered any more. */
export function forgetHeldDeliver(id) {
  return setHeldDeliver(id, false);
}

/** One window's ask to press the block `id@since`. */
export function claimHeldDeliver(id, since, now = Date.now()) {
  const onAt = sessions.get(id);
  if (onAt === undefined) return { ok: false, reason: "off" };
  // The block whose card set the tick: that card presses it.
  if (since <= onAt) return { ok: false, reason: "before" };
  for (const [key, at] of claims) if (now - at >= CLAIM_MS) claims.delete(key);
  const key = `${id}@${since}`;
  if (claims.has(key)) return { ok: false, reason: "taken" };
  claims.set(key, now);
  while (claims.size > CLAIMS_MAX) claims.delete(claims.keys().next().value);
  return { ok: true };
}

async function bodyOf(req, res) {
  const raw = await readBody(req, res).catch(() => null);
  try {
    const body = JSON.parse(raw ?? "");
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch { return null; }
}

export function handleHeldDeliverRead(_req, res) {
  send(res, 200, { ok: true, sessions: heldDeliverSessions() });
}

export async function handleHeldDeliverWrite(req, res) {
  const body = await bodyOf(req, res);
  if (!body || !validId(body.sessionId) || typeof body.on !== "boolean") return send(res, 400, { ok: false, reason: "bad_request" });
  setHeldDeliver(body.sessionId, body.on);
  send(res, 200, { ok: true, sessions: heldDeliverSessions() });
}

export async function handleHeldDeliverClaim(req, res) {
  const body = await bodyOf(req, res);
  if (!body || !validId(body.sessionId) || typeof body.since !== "number" || !Number.isFinite(body.since)) {
    return send(res, 400, { ok: false, reason: "bad_request" });
  }
  const answer = claimHeldDeliver(body.sessionId, body.since);
  send(res, answer.ok ? 200 : 409, answer);
}
