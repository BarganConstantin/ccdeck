// POST /api/session-name: a reader names a session in the deck, or clears the
// name they gave it (internal #101). With `syncProvider`, the provider's own
// session is renamed first (provider-session-name.mjs). The name is kept in
// session-names.json (session-deck-names.mjs) and announced on SessionNamed as
// `deckName`, and as `sessionName` too once the provider took it, so the list,
// the card, the Workspace header, the Inspector and quick open all read it
// from the one field they already read a session's name from.
//
//   { provider: "claude" | "codex", sessionId, name: string | null }
//
// An empty name, or null, clears it: the session reads by the provider's name
// again. Answers { ok: true, name } with the name as kept (cut to
// DECK_NAME_MAX, one line), or { ok: false, reason } — `bad_request` for a
// body that names no session or holds no name, `not_saved` when the file could
// not be written and `provider_name_not_saved` when the provider could not be
// renamed. Nothing is announced unless the write landed, so a page that saw an
// error still shows the name the deck has.
//
// A Claude session that Claude runs is not written to: Claude would write its
// own name back over it. The name waits for the session's next prompt instead,
// which renames it in Claude (claude-pending-name.mjs), and the answer says
// `pending: true`. Every page is told the new name at once all the same.
//
// It is behind the same three gates as every other route (index.mjs): a page
// of this deck, or a caller with its token.
import { PRODUCT } from "./brand.mjs";
import { readBody, send } from "./http-io.mjs";
import { cleanDeckName, deckNameKey, heldDeckNames, writeDeckName } from "./session-deck-names.mjs";
import { announceDeckName } from "./session-enrichment.mjs";
import { renameProviderSession } from "./provider-session-name.mjs";
import { holdPendingName } from "./claude-pending-name.mjs";

/**
 * At boot, after the log's replay: each kept name whose session the replay put
 * back in the ring, announced once and not logged again. The log normally
 * holds the write that set it already; this is for the log a rotation or a
 * size cap cut it out of, where the session's later events survived. A name
 * for a session not in the ring is left for that session's first live event
 * (session-enrichment.mjs, maybeAnnounceDeckName). Answers how many it told.
 */
export function announceKeptNames(envelopes, announce = announceDeckName) {
  const seen = new Set();
  for (const e of envelopes) {
    const sid = e?.payload?.session_id;
    if (typeof sid === "string" && sid) seen.add(sid);
  }
  let told = 0;
  for (const [, sid, name] of heldDeckNames()) {
    if (!seen.has(sid)) continue;
    announce(sid, name, { persist: false });
    told++;
  }
  return told;
}

export async function handleSessionNameWrite(req, res, { write = writeDeckName, announce = announceDeckName, renameProvider = renameProviderSession, holdPending = holdPendingName } = {}) {
  const raw = await readBody(req, res).catch(() => null);
  let body = null;
  try { body = JSON.parse(raw ?? ""); } catch { /* answered below */ }
  if (!body || typeof body !== "object") return send(res, 400, { ok: false, reason: "bad_request" });
  const provider = body.provider ?? "claude";
  const { sessionId } = body;
  const name = cleanDeckName(body.name === "" ? null : body.name);
  if (!deckNameKey(provider, sessionId) || name === undefined) {
    return send(res, 400, { ok: false, reason: "bad_request" });
  }
  let kept;
  let pending = false;
  const synced = body.syncProvider === true && name !== null;
  if (synced) {
    try { await renameProvider(provider, sessionId, name); }
    catch (err) {
      if (provider !== "claude" || err?.code !== "provider_session_live") {
        return send(res, 409, { ok: false, reason: "provider_name_not_saved" });
      }
      pending = true;
    }
  }
  try {
    kept = await write(provider, sessionId, name);
  } catch (err) {
    // A data folder this user cannot write is the machine's to fix. The
    // error's code only: never the path, never the name.
    console.error(`${PRODUCT}: a session name was not saved (${err?.code ?? "error"})`);
    return send(res, 500, { ok: false, reason: "not_saved" });
  }
  // A name the provider took, or will take at its next prompt, is the
  // provider's name from now on: said with the deck's, so a tab reads it
  // before the transcript's next pass, and for a session that is not running,
  // which has no next pass.
  if (pending) holdPending(sessionId, kept);
  if (synced) announce(sessionId, kept, undefined, { sessionName: kept });
  else announce(sessionId, kept);
  return send(res, 200, pending ? { ok: true, name: kept, pending: true } : { ok: true, name: kept });
}
