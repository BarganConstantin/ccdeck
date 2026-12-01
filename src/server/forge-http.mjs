// The one road the GitHub and GitLab clients take to their forge (#2179).
//
// github-api.mjs and gitlab-api.mjs say WHAT to ask; this file is HOW, and it
// is where the promises about the token are kept, so they are kept once:
//
// THE TOKEN GOES ONLY WHERE IT WAS GIVEN FOR. A transport is made for one
// connection with the origins that connection's provider allowed — GitLab's
// own instance, api.github.com — and the token is attached to a request only
// when its URL is on one of them. Redirects are followed by hand, never by
// fetch, so a hop to another origin (GitHub sends a job's log to a signed
// blob-storage URL) goes out WITHOUT it. A token never rides to a host the
// user did not type.
//
// NOR DOES THE DECK GO WHERE A FORGE POINTS IT. A JSON or GraphQL read follows
// a redirect only on the connection's own origins; a job log's tail may leave
// them for a public https host only. No forge can send the deck to this
// machine, the LAN or a cloud metadata address (off-origin redirects) — not by
// naming one, and not by a public name whose DNS answers one: a request to a
// host off the connection's own goes through forge-public-fetch.mjs, whose
// socket connects only to an address it resolved and checked.
//
// NOTHING HERE SAYS THE TOKEN. Errors carry the forge's own words and the
// status; never a header, never the request. The messages are diagnostic —
// the panel picks its sentence from `kind`.
//
// ONE VOCABULARY FOR FAILURE. Every failure leaves as a ForgeError whose kind
// is one of forge-types.ts's ForgeErrorKind, because each kind has a different
// recovery on screen: auth and expired send the user to the connection,
// permission names the missing scope, unreachable and tls are about the
// network or the instance, rate-limit says when to try again.
import { cappedText } from "./provider-status.mjs";
import { isPrivateHost } from "./integrations/proxy.mjs";
import { NOT_PUBLIC, publicFetch } from "./forge-public-fetch.mjs";

const DEFAULT_TIMEOUT_MS = 20_000;
// A page of fifty merge requests with their reviewers is ~200 KB; a GraphQL
// detail query with every discussion, well under 2 MB. Sixteen is room for a
// big one without letting a wrong address stream a disk image into memory.
const DEFAULT_MAX_BYTES = 16 << 20;
const MAX_REDIRECTS = 3;
// The forge's own error body is read for its message only.
const ERROR_BODY_BYTES = 64 << 10;
// Lines a log tail keeps beyond what it was asked for, while it streams.
const TAIL_SLACK = 32;
// An avatar is a few KB, a pasted screenshot a few MB.
const ASSET_MAX_BYTES = 8 << 20;
// Raster images only: an SVG served from the deck's own origin and opened as
// a page could run script there.
// The four the integrations core's asset route passes on (#2178).
const RASTER = /^image\/(?:png|jpeg|gif|webp)$/;

/** A failure, in the panel's vocabulary. */
export class ForgeError extends Error {
  /**
   * @param {string} kind
   * @param {string} message
   * @param {{ status?: number, retryAfter?: number }} [extra]
   */
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = "ForgeError";
    this.kind = kind;
    if (extra.status) this.status = extra.status;
    if (Number.isFinite(extra.retryAfter)) this.retryAfter = extra.retryAfter;
  }

  toJSON() {
    return {
      kind: this.kind,
      message: this.message,
      ...(this.status ? { status: this.status } : {}),
      ...(Number.isFinite(this.retryAfter) ? { retryAfter: this.retryAfter } : {}),
    };
  }
}

/** Any thrown thing as the route answers it. A non-ForgeError is a bug of
 *  ours, and says so without passing its message through. */
export function forgeErrorInfo(err) {
  if (err instanceof ForgeError) return err.toJSON();
  return { kind: "upstream", message: "unexpected error reading the forge" };
}

// What Node's fetch (undici) puts in `cause.code` when the certificate is the
// problem. ERR_TLS_* and ERR_SSL_* are matched by prefix below.
const TLS_CODES = new Set([
  "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "CERT_REVOKED", "CERT_UNTRUSTED", "CERT_REJECTED",
  "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "HOSTNAME_MISMATCH",
]);

/** The first error code anywhere down an error's causes — undici wraps the
 *  socket's error in `cause`, and a dual-stack connect in an AggregateError. */
function errorCode(err, depth = 0) {
  if (!err || depth > 4) return null;
  if (typeof err.code === "string" && err.code !== "UND_ERR") return err.code;
  if (Array.isArray(err.errors)) {
    for (const e of err.errors) {
      const c = errorCode(e, depth + 1);
      if (c) return c;
    }
  }
  return errorCode(err.cause, depth + 1);
}

/** A request that got no answer at all, as a ForgeError. */
export function networkError(err, origin) {
  if (err instanceof ForgeError) return err;
  if (err?.name === "TimeoutError" || err?.name === "AbortError") {
    return new ForgeError("unreachable", `${origin} did not answer in time`);
  }
  const code = errorCode(err);
  if (code && (TLS_CODES.has(code) || /^ERR_(?:TLS|SSL)_/.test(code))) {
    return new ForgeError("tls", `${origin}: the certificate is not trusted (${code})`);
  }
  return new ForgeError("unreachable", `${origin}: ${code ?? "no answer"}`);
}

/**
 * Seconds until the forge will answer again, from whichever header it sent:
 * Retry-After (seconds or a date), GitHub's x-ratelimit-reset or GitLab's
 * RateLimit-Reset (both epoch seconds). Undefined when it said nothing.
 */
export function retryAfterSeconds(headers, nowMs) {
  const get = (name) => headers?.get?.(name) ?? null;
  const retry = get("retry-after");
  if (retry != null) {
    const s = Number(retry);
    if (Number.isFinite(s)) return Math.max(0, Math.ceil(s));
    const at = Date.parse(retry);
    if (Number.isFinite(at)) return Math.max(0, Math.ceil((at - nowMs) / 1000));
  }
  const reset = Number(get("x-ratelimit-reset") ?? get("ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) return Math.max(0, Math.ceil(reset - nowMs / 1000));
  return undefined;
}

/** The forge's own sentence out of an error body: GitHub says `message`,
 *  GitLab `message` or `error_description` or `error`. */
function bodyMessage(body, fallback) {
  if (body && typeof body === "object") {
    const m = body.error_description ?? body.message ?? body.error;
    if (typeof m === "string" && m.trim()) return m.trim().slice(0, 300);
    // GitLab sends validation failures as { message: { field: [..] } }.
    if (m && typeof m === "object") return JSON.stringify(m).slice(0, 300);
  }
  if (typeof body === "string" && body.trim() && !/^\s*</.test(body)) return body.trim().slice(0, 300);
  return fallback;
}

/** A response that is not 2xx, as a ForgeError. Reads (a capped piece of) the
 *  body for the forge's message. */
export async function httpError(res, nowMs) {
  let body = null;
  try {
    const text = await cappedText(res, ERROR_BODY_BYTES);
    try { body = JSON.parse(text); } catch { body = text; }
  } catch { /* the status alone will do */ }
  const status = res.status;
  const message = bodyMessage(body, `http ${status}`);
  const retryAfter = retryAfterSeconds(res.headers, nowMs);
  if (status === 401) {
    // GitLab: { error: "invalid_token", error_description: "Token is expired…" }.
    return new ForgeError(/expired/i.test(message) ? "expired" : "auth", message, { status });
  }
  if (status === 429) return new ForgeError("rate-limit", message, { status, retryAfter });
  if (status === 403) {
    // GitHub answers an exhausted limit with 403, not 429: the remaining
    // count says which 403 this is, and its secondary limit says so in words.
    const limited = res.headers?.get?.("x-ratelimit-remaining") === "0"
      || /rate limit/i.test(message)
      || res.headers?.get?.("retry-after") != null;
    return limited
      ? new ForgeError("rate-limit", message, { status, retryAfter })
      : new ForgeError("permission", message, { status });
  }
  if (status === 404) return new ForgeError("not-found", message, { status });
  // A self-hosted instance that is down usually answers through its proxy.
  if (status === 502 || status === 503 || status === 504) return new ForgeError("unreachable", message, { status });
  return new ForgeError("upstream", message, { status });
}

/** The ForgeError for a GraphQL answer with errors and no data. GitHub types
 *  its errors; GitLab says it in words. */
export function graphqlError(errors) {
  const list = Array.isArray(errors) ? errors : [];
  const message = list.map(e => e?.message).filter(m => typeof m === "string").join("; ").slice(0, 300)
    || "the forge answered without data";
  const types = new Set(list.map(e => e?.type ?? e?.extensions?.code).filter(Boolean));
  if (types.has("RATE_LIMITED") || /rate limit/i.test(message)) return new ForgeError("rate-limit", message);
  if (types.has("INSUFFICIENT_SCOPES") || types.has("FORBIDDEN") || /insufficient.scope|not have permission/i.test(message)) {
    return new ForgeError("permission", message);
  }
  if (types.has("NOT_FOUND") || /does not exist|could not resolve/i.test(message)) return new ForgeError("not-found", message);
  return new ForgeError("upstream", message);
}

/** The URL of the next page from a Link header, or null. */
export function nextLink(headers) {
  const link = headers?.get?.("link");
  if (!link) return null;
  for (const part of link.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part);
    if (m) return m[1];
  }
  return null;
}

/** An ISO time as epoch ms, or null. */
export function epoch(s) {
  if (typeof s !== "string" || !s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/** Run `fn` over `items` with at most `limit` at once, in order. Used where a
 *  forge needs one call per row (GitLab's ahead/behind per branch). */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// CSI and OSC escape sequences, and the two-byte ones — what CI runners colour
// and move the cursor with.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
// GitLab's collapsible-section markers: `section_start:1700000000:step_script[collapsed=true]`.
const GITLAB_SECTION = /section_(?:start|end):\d+:[A-Za-z0-9_.-]+(?:\[[^\]]*\])?/g;

/**
 * One raw log line as a person reads it. A carriage return inside a line is a
 * progress bar redrawn — the text after the last one is what the terminal
 * showed — and GitLab puts its section markers before one too.
 */
export function cleanLogLine(line) {
  let s = String(line ?? "").replace(/\r+$/, "");
  const cr = s.lastIndexOf("\r");
  if (cr >= 0) s = s.slice(cr + 1);
  return s.replace(GITLAB_SECTION, "").replace(ANSI, "").trimEnd();
}

/**
 * A transport for one connection.
 *
 * @param {object} opts
 * @param {string} opts.token
 * @param {(token: string) => Record<string, string>} opts.authHeaders  how this forge wants the token
 * @param {string[]} opts.allowedOrigins  where the token may go
 * @param {typeof fetch} [opts.fetchImpl]  every request to the allowed origins, and every `allow`ed one
 * @param {typeof fetch} [opts.publicFetchImpl]  every other request — a redirect hop off the
 *   allowed origins. Connects only to public addresses (forge-public-fetch.mjs).
 * @param {() => number} [opts.now]
 * @param {number} [opts.timeoutMs]
 * @param {number} [opts.maxBytes]
 */
export function createForgeTransport({
  token,
  authHeaders,
  allowedOrigins,
  fetchImpl = (...a) => fetch(...a),
  publicFetchImpl = publicFetch(),
  now = () => Date.now(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBytes = DEFAULT_MAX_BYTES,
  githubRateLimits = false,
}) {
  const origins = new Set((allowedOrigins ?? []).map(o => new URL(o).origin));

  const cooldowns = new Map();

  function rememberLimit(key, seconds) {
    const until = now() + Math.max(1, seconds ?? 60) * 1000;
    cooldowns.set(key, Math.max(until, cooldowns.get(key) ?? 0));
  }

  function checkLimit(key) {
    const until = Math.max(cooldowns.get(key) ?? 0, cooldowns.get("secondary") ?? 0);
    if (until > now()) throw new ForgeError("rate-limit", "GitHub is rate limiting this connection.", {
      status: 429, retryAfter: Math.ceil((until - now()) / 1000),
    });
  }

  function headersFor(url, extra) {
    const h = { accept: "application/json", "user-agent": "ccdeck", ...extra };
    if (token && origins.has(new URL(url).origin)) Object.assign(h, authHeaders(token));
    return h;
  }

  /** Whether a redirect may take a read to `next` (off-origin redirects): on the
   *  connection's own origins, always; elsewhere only for `offOrigin:
   *  "public"` (a job log's signed blob address), and then only a public
   *  https host — never plain http, credentials in the address, this machine
   *  or a private network. A forge can thus never point the deck at the
   *  machine it runs on, the LAN or a cloud metadata address. */
  function mayFollow(next, offOrigin) {
    if (origins.has(next.origin)) return true;
    if (offOrigin !== "public") return false;
    return next.protocol === "https:" && !next.username && !next.password && !isPrivateHost(next.hostname);
  }

  /** One request, redirects followed by hand: the token is re-decided at
   *  every hop, so a hop off the allowed origins drops it. `allow`, when
   *  given, is asked about the address and every hop after it; otherwise a
   *  hop must pass mayFollow, which refuses any off the connection's origins
   *  unless `offOrigin` is "public" — and such a hop is made by
   *  publicFetchImpl, which refuses a name that resolves to a private
   *  address. `signal` gives up early, as well as the timeout. */
  async function send(url, { method = "GET", headers, body, timeout = timeoutMs, allow, offOrigin = "refuse", signal: caller } = {}) {
    let target = String(url);
    const signal = caller ? anySignal(caller, AbortSignal.timeout(timeout)) : AbortSignal.timeout(timeout);
    for (let hop = 0; ; hop++) {
      if (allow && !allow(new URL(target))) {
        throw new ForgeError("permission", `${new URL(target).origin} is not a host this connection reads from`, { status: 403 });
      }
      const origin = new URL(target).origin;
      const rateKey = githubRateLimits && origins.has(origin) ? (method === "POST" ? "graphql" : "rest") : null;
      if (rateKey) checkLimit(rateKey);
      const road = allow || origins.has(origin) ? fetchImpl : publicFetchImpl;
      let res;
      try {
        res = await road(target, { method, headers: headersFor(target, headers), body, redirect: "manual", signal });
      } catch (err) {
        if (errorCode(err) === NOT_PUBLIC) {
          throw new ForgeError("permission", `${origin} is not a host this connection reads from`, { status: 403 });
        }
        throw networkError(err, origin);
      }
      if (rateKey) {
        const retryAfter = retryAfterSeconds(res.headers, now());
        if (res.headers?.get?.("x-ratelimit-remaining") === "0") rememberLimit(rateKey, retryAfter);
        else if (res.status === 429 || (res.status === 403 && res.headers?.get?.("retry-after") != null)) {
          rememberLimit("secondary", retryAfter);
        }
      }
      const location = res.status >= 300 && res.status < 400 ? res.headers?.get?.("location") : null;
      if (!location) return res;
      res.body?.cancel?.().catch(() => {});
      if (hop >= MAX_REDIRECTS) throw new ForgeError("upstream", "too many redirects", { status: res.status });
      const next = new URL(location, target);
      if (!allow && !mayFollow(next, offOrigin)) {
        // A read of the API sent off it is not the API answering (a sign-in
        // page on another host, a proxy): as a 2xx that is not JSON reads.
        throw offOrigin === "public"
          ? new ForgeError("permission", `${next.origin} is not a host this connection reads from`, { status: 403 })
          : new ForgeError("incompatible", `${new URL(target).origin} sent this read to ${next.origin}, not to this connection's address`, { status: res.status });
      }
      target = next.toString();
      // A redirect is a GET from here on (303, and what browsers do for 302).
      if (method !== "GET" && res.status !== 307 && res.status !== 308) {
        method = "GET";
        body = undefined;
      }
    }
  }

  /** GET (or send) and parse JSON. A 2xx that is not JSON is the wrong
   *  address — a login page, a proxy's splash — and says so as incompatible. */
  async function json(url, opts = {}) {
    const res = await send(url, opts);
    if (!res.ok) throw await httpError(res, now());
    const type = res.headers?.get?.("content-type") ?? "";
    if (!/json/i.test(type)) {
      res.body?.cancel?.().catch(() => {});
      throw new ForgeError("incompatible", `${new URL(url).origin} answered ${type || "without a content type"}, not the API`, { status: res.status });
    }
    let text;
    try {
      text = await cappedText(res, maxBytes);
    } catch (err) {
      throw new ForgeError("upstream", err?.message === "body too large" ? "answer too large" : "answer cut off", { status: res.status });
    }
    try {
      return { data: JSON.parse(text), headers: res.headers, status: res.status };
    } catch {
      throw new ForgeError("upstream", "unreadable JSON", { status: res.status });
    }
  }

  /** POST a GraphQL query. Errors WITH data are returned for the caller to
   *  weigh (a field the token cannot see); errors without data throw. */
  async function graphql(url, query, variables = {}) {
    const { data: body, headers } = await json(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    const errors = Array.isArray(body?.errors) ? body.errors : [];
    if (!body?.data) {
      const error = graphqlError(errors);
      if (githubRateLimits && error.kind === "rate-limit") {
        const seconds = retryAfterSeconds(headers, now()) ?? 60;
        rememberLimit("graphql", seconds);
        throw new ForgeError("rate-limit", "GitHub is rate limiting this connection.", { retryAfter: seconds });
      }
      throw error;
    }
    return { data: body.data, errors };
  }

  /**
   * The last `lines` lines of a text resource — a job's log. Asks for only the
   * end first (a suffix Range); a server that ignores Range sends it all, and
   * that is streamed with only the last lines kept, up to `maxBytes`.
   */
  async function tail(url, { lines = 80, tailBytes = 256 << 10, maxBytes: cap = 64 << 20, clean = cleanLogLine } = {}) {
    // GitHub answers a job's log with a redirect to a signed blob address on
    // another host: a tail may follow one, to a public https host only.
    const res = await send(url, { headers: { accept: "text/plain, */*", range: `bytes=-${tailBytes}` }, timeout: 60_000, offOrigin: "public" });
    if (!res.ok) throw await httpError(res, now());
    // A suffix range starts mid-line: the first line is a fragment.
    let fragment = res.status === 206;
    let kept = [];
    // Blank lines (once cleaned) since the last real one. They are kept only
    // when a real line follows them: the blank lines a log ends on are not
    // shown, and must never take the place of real ones — however many there
    // are, and wherever the body was cut into chunks.
    let blanks = 0;
    let dropped = false;
    let carry = "";
    let bytes = 0;
    const decoder = new TextDecoder();
    const keep = (raw) => {
      if (fragment) {
        fragment = false;
        dropped = true;
        return;
      }
      const line = clean(raw);
      if (line === "") {
        blanks++;
        return;
      }
      if (blanks > 0) {
        // More than the trim below keeps could never be shown.
        const room = lines + TAIL_SLACK;
        if (blanks > room) dropped = true;
        for (let i = Math.min(blanks, room); i > 0; i--) kept.push("");
        blanks = 0;
      }
      kept.push(line);
      // Trimmed with room to spare while it streams.
      if (kept.length > lines * 2 + TAIL_SLACK) {
        kept = kept.slice(-(lines + TAIL_SLACK));
        dropped = true;
      }
    };
    const take = (text, final) => {
      const parts = (carry + text).split("\n");
      carry = final ? "" : parts.pop();
      for (const p of parts) keep(p);
    };
    const reader = res.body?.getReader?.();
    if (!reader) {
      take(await res.text(), true);
    } else {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > cap) {
          reader.cancel().catch(() => {});
          throw new ForgeError("upstream", "log too large to read the end of");
        }
        take(decoder.decode(value, { stream: true }), false);
      }
      take(decoder.decode(), true);
    }
    let out = kept;
    if (out.length > lines) {
      out = out.slice(-lines);
      dropped = true;
    }
    return { lines: out, truncated: dropped };
  }

  /**
   * An image for the panel — an avatar, a screenshot in a description — for
   * the deck to pass on from its own origin. `allow` names the hosts the
   * forge serves images from and is asked again at every redirect, so the
   * deck is never sent off to fetch an arbitrary address; the token rides
   * only where it always may. What comes back must be a raster image under
   * `maxBytes`.
   *
   * @returns {Promise<{ contentType: string, bytes: Buffer }>}
   */
  async function asset(url, { allow, maxBytes: cap = ASSET_MAX_BYTES, signal }) {
    const res = await send(url, { headers: { accept: "image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1" }, timeout: 15_000, allow, signal });
    if (!res.ok) throw await httpError(res, now());
    const type = (res.headers?.get?.("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const declared = Number(res.headers?.get?.("content-length") ?? NaN);
    if (!RASTER.test(type) || declared > cap) {
      res.body?.cancel?.().catch(() => {});
      throw RASTER.test(type)
        ? new ForgeError("upstream", "image too large", { status: res.status })
        : new ForgeError("incompatible", `not an image (${type || "no content type"})`, { status: res.status });
    }
    try {
      return { contentType: type, bytes: await cappedBytes(res, cap) };
    } catch (err) {
      throw new ForgeError("upstream", err?.message === "body too large" ? "image too large" : "image cut off", { status: res.status });
    }
  }

  return { send, json, graphql, tail, asset };
}

/** Aborted when either is: AbortSignal.any where Node has it (20.3+). */
function anySignal(a, b) {
  if (typeof AbortSignal.any === "function") return AbortSignal.any([a, b]);
  const controller = new AbortController();
  for (const s of [a, b]) {
    if (s.aborted) controller.abort(s.reason);
    else s.addEventListener("abort", () => controller.abort(s.reason), { once: true });
  }
  return controller.signal;
}

/** The body as bytes, refused past `max` while it is still arriving. */
async function cappedBytes(res, max) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > max) throw new Error("body too large");
    return buf;
  }
  const chunks = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > max) {
      reader.cancel().catch(() => {});
      throw new Error("body too large");
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return Buffer.concat(chunks);
}
