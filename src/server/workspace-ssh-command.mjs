// The SSH transport's one-request command on the destination. The caller
// sends JSON on stdin and keeps the response inside its own ccdeck server.
// The destination's deck token stays in this process.
//
// A PICTURE PASTED INTO A SESSION THAT RUNS HERE (action `image`) comes in as
// base64 on the same stdin, over the SSH link the other deck already has: no
// new door, nothing listens on the network. This process hands the bytes to
// the deck on this machine through its own POST /api/terminal/image with its
// token, so the deck keeps the file in its own chat-images folder and the token
// never leaves this machine. Only the picture's path here comes back. An older
// ccdeck has no such action and answers `bad_request`, which the other deck
// reads as "update ccdeck on this device" rather than losing the picture
// silently.
import { isAbsolute } from "node:path";
import { CHAT_IMAGE_MAX_BYTES, chatImageKind } from "./chat-image.mjs";
import { askDeck, findDeck } from "./deck-client.mjs";
import { cleanDeckName, deckNameKey } from "./session-deck-names.mjs";

const MAX_INPUT = 8 * 1024;
/** What an `image` question may weigh: the base64 of the largest picture the
 *  deck keeps, and a little room for the JSON around it. Every other action
 *  keeps MAX_INPUT. */
export const IMAGE_INPUT_MAX = Math.ceil(CHAT_IMAGE_MAX_BYTES / 3) * 4 + 1024;
// Flat, so that a 27 MB string does not overflow the regex engine's stack.
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const strictBase64 = (text) => text.length % 4 === 0 && BASE64.test(text);
const validText = (value, max) => typeof value === "string" && value.length > 0 &&
  value.length <= max && !/[\x00-\x1f\x7f]/u.test(value);
const provider = value => value === "claude" || value === "codex";
const fail = code => ({ version: 1, ok: false, code });

function readQuestion(data) {
  let value;
  try { value = JSON.parse(data); } catch { return null; }
  if (value?.version !== 1) return null;
  if (value.action === "open" && provider(value.provider) && validText(value.sessionId, 200)) {
    return { action: "open", sessionId: value.sessionId, provider: value.provider };
  }
  if (value.action === "launch" && provider(value.agent) &&
      validText(value.cwd, 4096) && isAbsolute(value.cwd) &&
      typeof value.key === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.key)) {
    return { action: "launch", agent: value.agent, cwd: value.cwd, key: value.key };
  }
  // A rename (the deck on the other side of the link names one of ITS
  // sessions). The id is held to the pattern the deck's own name store keeps,
  // the name is cleaned as that store cleans it (one line, 120 characters), and
  // null clears the deck's name. It is data until the deck there is asked.
  if (value.action === "rename" && provider(value.provider) && deckNameKey(value.provider, value.sessionId)) {
    const name = cleanDeckName(value.name === "" ? null : value.name);
    if (name !== undefined) return { action: "rename", provider: value.provider, sessionId: value.sessionId, name };
  }
  // A picture: strict base64 of its bytes. Whether they are a picture, and not
  // too large, is judged on the decoded bytes in workspaceSshRequest.
  if (value.action === "image" && typeof value.data === "string" && value.data.length > 0 && strictBase64(value.data)) {
    return { action: "image", data: value.data };
  }
  return null;
}

// The cap is the small one unless the question's first bytes say `image`: a
// question that is not an image is refused past 8 KiB as before.
const IMAGE_HEAD = /^\s*\{\s*"version"\s*:\s*1\s*,\s*"action"\s*:\s*"image"/;

async function readInput(input) {
  if (input.isTTY) return null;
  const chunks = [];
  let size = 0;
  let cap = MAX_INPUT;
  try {
    for await (const chunk of input) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      chunks.push(bytes);
      // Past the small cap: only an image question may go on.
      if (size > MAX_INPUT && cap === MAX_INPUT) {
        if (!IMAGE_HEAD.test(Buffer.concat(chunks).subarray(0, 256).toString("latin1"))) return null;
        cap = IMAGE_INPUT_MAX;
      }
      if (size > cap) return null;
    }
  } catch { return null; }
  return readQuestion(Buffer.concat(chunks).toString("utf8"));
}

/** Hands the picture to the deck on this machine and answers where it kept it.
 *  Judged here first (kind, size) so a bad picture never reaches the deck. */
async function imageOnDeck(deck, question, ask) {
  const bytes = Buffer.from(question.data, "base64");
  if (bytes.length > CHAT_IMAGE_MAX_BYTES) return fail("too-large");
  if (!chatImageKind(bytes)) return fail("not-image");
  const reply = await ask(deck, { method: "POST", path: "/api/terminal/image", rawBody: bytes, timeoutMs: 60_000 });
  if (reply.status === 404) return fail("terminal_unavailable");
  if (reply.status === 409) return fail("engine-unavailable");
  if (reply.status === 413) return fail("too-large");
  if (reply.status === 415) return fail("not-image");
  if (reply.ok && reply.body?.ok === true && typeof reply.body.path === "string" && isAbsolute(reply.body.path)) {
    return { version: 1, ok: true, path: reply.body.path, platform: process.platform };
  }
  return fail("failed");
}

const ROUTE_FAILURES = new Set([
  "folder-missing", "folder-denied", "folder-unreachable", "engine-unavailable",
  "no-terminal", "bad-cwd", "bad-agent",
]);

/** Names the session through this machine's deck, by the route the page there
 *  uses (POST /api/session-name): the provider's own conversation first, and
 *  the deck's name with it. A Claude session the provider refuses to rename is
 *  kept under the deck's name alone, as the page does it. */
async function renameOnDeck(deck, question, ask) {
  const { provider: who, sessionId, name } = question;
  const write = syncProvider => ask(deck, {
    method: "POST", path: "/api/session-name", body: { provider: who, sessionId, name, syncProvider }, timeoutMs: 15_000,
  });
  let reply = await write(true);
  if (who === "claude" && name !== null && reply.status === 409 && reply.body?.reason === "provider_name_not_saved") {
    reply = await write(false);
  }
  if (reply.ok && reply.body?.ok === true) {
    return { version: 1, ok: true, name: typeof reply.body.name === "string" ? reply.body.name : null };
  }
  const reason = reply.body?.reason;
  return fail(reason === "provider_name_not_saved" || reason === "not_saved" || reason === "bad_request" ? reason : "rename_failed");
}

export async function workspaceSshRequest(input, { discover = findDeck, ask = askDeck } = {}) {
  const question = await readInput(input);
  if (!question) return fail("bad_request");

  const deck = await discover();
  if (!deck) return fail("no_deck");

  if (question.action === "image") return imageOnDeck(deck, question, ask);
  if (question.action === "rename") return renameOnDeck(deck, question, ask);

  let body;
  if (question.action === "open") {
    const inventory = await ask(deck, { path: "/api/sessions" });
    if (!inventory.ok || !Array.isArray(inventory.body?.sessions)) return fail("sessions_unavailable");
    const session = inventory.body.sessions.find(row => row?.id === question.sessionId && row.provider === question.provider);
    if (!session || !validText(session.cwd, 4096) || !isAbsolute(session.cwd)) return fail("session_unavailable");
    body = { sessionId: session.id, provider: session.provider, cwd: session.cwd };
  } else {
    const { agent, cwd, key } = question;
    body = { agent, cwd, key };
  }

  const reply = await ask(deck, { method: "POST", path: `/api/terminal/${question.action}`, body, timeoutMs: 15_000 });
  if (reply.status === 404) return fail("terminal_unavailable");
  if (reply.body?.ok === false && reply.body.target) return fail("not_attachable");
  if (!reply.ok || reply.body?.ok !== true || typeof reply.body.ticket !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(reply.body.ticket)) {
    return fail(ROUTE_FAILURES.has(reply.body?.code) ? reply.body.code : "terminal_unavailable");
  }

  const result = { version: 1, ok: true, port: deck.port, ticket: reply.body.ticket };
  if (question.action === "open") return { ...result, sessionId: question.sessionId };
  // A new Codex pane can exist before Codex writes a conversation ID. Keep
  // the launch key so that reconnecting uses the same pane during that gap.
  return {
    ...result,
    sessionId: validText(reply.body.sessionId, 200) ? reply.body.sessionId : null,
    launchKey: question.key,
  };
}
