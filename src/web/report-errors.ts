// Errors the page caught, handed to the deck's own server, which sends them on
// (scrubbed) unless usage reports are switched off or vetoed (#1853). The
// page never talks to anything but its own server; see reports-routes.mjs.
//
// Ten a page at most, each message once: a render loop that throws on every
// frame is one report, not a flood. The server has its own hourly cap too.

import { isDetachedWindow } from "./window-role";

const MAX_PER_PAGE = 10;
const MESSAGE_MAX = 500;
const STACK_MAX = 4000;
/** Noise every browser raises and no bug of ours causes. */
const IGNORED = [/ResizeObserver loop/i, /^Script error\.?$/i];

/** Where a browser extension's scripts live: Chrome's, Edge's and Brave's
 *  `chrome-extension://`, Firefox's `moz-extension://`, Safari's
 *  `safari-web-extension://` and older `safari-extension://`, and the
 *  `webkit-masked-url://` Safari writes in a stack in place of an extension
 *  script's address. */
const EXTENSION_SCRIPT = /^(?:[a-z][\w+.-]*-extension|webkit-masked-url):\/\//i;
const SCRIPT_URL = /[a-z][\w+.-]*:\/\/[^\s()]+/gi;

/**
 * Whether an error is a browser extension's and not the deck's (#2163): a
 * content script that throws in the deck's tab raises the same window events
 * the page's own errors do, and its report was a new kind in Errors that nobody
 * here can fix. It is the extension's when every script its stack's frames
 * name is an extension's — V8's `at fn (url:1:2)` and `at url:1:2`, Firefox's
 * and Safari's `fn@url:1:2`; `<anonymous>` and `[native code]` name none — or,
 * with a stack that names none, when the script the event says threw it is.
 * One frame of the page's own anywhere keeps it ours: an extension that calls
 * into the deck can still run into a bug of ours. A V8 stack opens with the
 * message, which can hold an address of its own, so only its `at` lines count.
 * With nothing to go on, a rejection's bare reason, it stays ours.
 */
function fromExtension(stack: unknown, filename?: unknown): boolean {
  const lines = typeof stack === "string" ? stack.split("\n") : [];
  const v8 = lines.some(line => /^\s*at\s/.test(line));
  const scripts = lines.flatMap(line => (!v8 || /^\s*at\s/.test(line) ? line.match(SCRIPT_URL) ?? [] : []));
  if (scripts.length) return scripts.every(url => EXTENSION_SCRIPT.test(url));
  return typeof filename === "string" && EXTENSION_SCRIPT.test(filename);
}

/** What a frame of code evaluated in the page from outside it is called: by
 *  Puppeteer, which chrome-devtools-mcp drives the browser with (`pptr:…`, and
 *  `__puppeteer_evaluation_script__` before it), by Playwright (its
 *  `UtilityScript`), and by DevTools' console or a bare CDP evaluate, which
 *  name no script at all (`<anonymous>:1:221`). `(<anonymous>)` with no line
 *  and column is a native frame, `Array.map`'s, and says nothing. */
const AUTOMATION_SCRIPT = /\bpptr:|__puppeteer_evaluation_script__|\bUtilityScript\./;
const EVALUATED = /<anonymous>:\d+:\d+/;

/**
 * Whether an error was raised by a script driving the page rather than by
 * anyone using it. A test, or an agent working the deck through DevTools, that
 * dispatches a synthetic keydown on `document` trips a handler that expects an
 * element behind it (`n.hasAttribute is not a function`, in React Flow's): a
 * report of that is a bug no user hits, and a new kind in Errors. It is the
 * script's when the last `at` line of a V8 stack — where the chain of calls
 * began — is code evaluated from outside the bundle (AUTOMATION_SCRIPT,
 * EVALUATED). Code the bundle evaluated itself names the bundle's address in
 * that frame (`eval at f (http://…)`), and stays ours; so does an error whose
 * chain began in the deck, whatever ran above it.
 */
function fromAutomation(stack: unknown): boolean {
  const frames = typeof stack === "string" ? stack.split("\n").filter(line => /^\s*at\s/.test(line)) : [];
  const origin = frames[frames.length - 1];
  if (!origin) return false;
  return AUTOMATION_SCRIPT.test(origin) || (EVALUATED.test(origin) && !origin.match(SCRIPT_URL));
}

// The path and project-folder patterns of `scrub` in server/reports.mjs, the
// same text (error-report-paths.test.ts holds the two together): see there.
const NAME = String.raw`[^\s\\/:'"\`<>|?*;,]`;
const MIDDLE = String.raw`${NAME}(?:[^\\/\r\n:'"\`<>|?*;,]*${NAME})?[\\/]`;
const LAST = String.raw`[^\s\\/:'"\`<>|?*;,()]+`;
const TAIL = String.raw`(?:${MIDDLE})*(?:${LAST})?`;
export const PATH_PATTERN = String.raw`(?<![\w.~/\\\]-]|<(?:deck|host)>)(?:file://(?:/[A-Za-z]:)?[^\s:'"\`<>()]*|~[\\/]${TAIL}|[A-Za-z]:[\\/]${TAIL}|\\\\(?:[?.]\\)?(?:[A-Za-z]:\\)?${TAIL}|/(?=${NAME})${TAIL}|(?<!:)//(?=${NAME})${TAIL})`;
export const PROJECT_PATTERN = String.raw`(?<![\w-])(?:[A-Za-z]--|-[A-Za-z0-9][\w.]*-)[\w.-]*`;
const KEPT_HOME_FOLDERS = new Set([".claude", ".codex"]);

/** `<path>`, or `~/<path>` and `~/.claude/<path>` for one under a home folder. */
function hidePath(path: string): string {
  if (!path.startsWith("~")) return "<path>";
  const sep = path[1];
  const [top, ...rest] = path.slice(2).split(/[\\/]/);
  if (!top) return path;
  if (!KEPT_HOME_FOLDERS.has(top)) return `~${sep}<path>`;
  return rest.join("") ? `~${sep}${top}${sep}<path>` : path;
}

/** The address pattern of `scrub`, the same text (error-report-origins.test.ts
 *  holds the two together): an address's scheme and host, and whether the
 *  bundle's `/assets/` follows it. Its backtick is `\x60`, so this file's
 *  backticks stay paired for the tests that read quoted spans out of the page. */
export const ORIGIN_PATTERN = String.raw`\b(https?|wss?)://[^\s/?#\\'"\x60<>(),;]+(?=(/assets/)?)`;

/** `<deck>/assets/…` for the page's own scripts, `https://<host>/…` for any other address. */
function hideOrigin(_origin: string, scheme: string, assets?: string): string {
  return assets ? "<deck>" : `${scheme}://<host>`;
}

// The bare-address and host-name patterns of `scrub`, the same text
// (error-report-addresses.test.ts holds the two together): see there.
const OCTET = String.raw`(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)`;
const IPV4 = String.raw`${OCTET}(?:\.${OCTET}){3}`;
const HEX = String.raw`[0-9A-Fa-f]{1,4}`;
const IPV6 = String.raw`(?=[0-9A-Fa-f:]*\d)(?=[0-9A-Fa-f:]*::|(?:${HEX}:){7})(?:(?:${HEX})?:)+(?:${IPV4}|${HEX})?`;
const ZONE = String.raw`%[\w-]+(?:\.[\w-]+)*`;
const KEPT_IPV6 = String.raw`(?:::1?|::ffff:(?:127(?:\.\d{1,3}){3}|0\.0\.0\.0))`;
export const ADDRESS_PATTERN = String.raw`(?<![\w:.%-])(?:\[(?!${KEPT_IPV6}\])${IPV6}(?:${ZONE})?\]|(?!${KEPT_IPV6}(?::\d{1,5})?(?![\w:%]|\.\d))${IPV6}(?:${ZONE})?(?![\w%]|\.\d))|(?<![\w./-])(?!127\.|0\.0\.0\.0\b)${IPV4}(?![\w-]|\.\d)`;
const HOST = String.raw`(?=[\w.-]*[A-Za-z])[A-Za-z0-9][\w-]*(?:\.[\w-]+)*`;
export const HOST_PATTERN = String.raw`(?<![\w.@/\\%-])(?!localhost(?![\w-]|\.\w))(?:(?<=\b(?:(?:getaddrinfo|connect) E[A-Z_]+|ENOTFOUND|EAI_AGAIN) )${HOST}|${HOST}(?=:\d{1,5}(?![\w:-]|\.\w))|${HOST}\.(?:local|lan|home|internal|ts\.net)(?![\w-]|\.\w))`;

// How `scrub` in server/reports.mjs reads back a path written percent-encoded
// (`file%3A%2F%2F%2FUsers%2Falice%2F…`, the way Puppeteer names the code it
// evaluates), the same steps (error-report-encoded-paths.test.ts runs both on
// the same text): see there.
const KEPT_ESCAPED = /[\s"\x60<>|?;,]/g;
function decodeEscapes(text: string): string {
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, run => {
    try {
      return decodeURIComponent(run).replace(KEPT_ESCAPED, c => encodeURIComponent(c));
    } catch {
      return run;
    }
  });
}

/**
 * Take out of an error text what could say who someone is, for text that is
 * shown or seeded on the page rather than sent — the crash report the error
 * boundary opens the feedback dialog with (#1853). It mirrors the passes
 * `scrub` in server/reports.mjs makes: home folders, every other path (made
 * `<path>`), project folders in Claude Code's encoding (`<project>`), the host
 * of every address (`<deck>`, `<host>`), every bare IP address and the machine
 * name a network error carries (`<host>`, the loopback kept), email addresses
 * and strings shaped like keys or tokens, each found in a percent-encoded path
 * too, read back first. That server scrub is still the one that runs on every
 * error the page forwards, and the one the README's promise rests on; this is
 * the same shape done in the browser for the words a person reads before Send —
 * feedback is not scrubbed on its way through the server, so a path must never
 * reach the box in the first place. The browser cannot know the home folder or
 * where the deck is installed, so the home patterns carry the first, and every
 * path goes — the page's own frames are addresses, which keep their place in
 * the bundle (`<deck>/assets/…`).
 */
export function scrubReport(text: string): string {
  return decodeEscapes(String(text ?? ""))
    .replace(/\/(?:home|Users)\/[^/\s:'"]+/g, "~")
    .replace(/[A-Za-z]:\\(?:Users|Documents and Settings)\\[^\\\r\n:'"]+/gi, "~")
    .replace(new RegExp(PATH_PATTERN, "g"), hidePath)
    .replace(new RegExp(PROJECT_PATTERN, "g"), "<project>")
    .replace(new RegExp(ORIGIN_PATTERN, "g"), hideOrigin)
    .replace(new RegExp(ADDRESS_PATTERN, "g"), "<host>")
    .replace(new RegExp(HOST_PATTERN, "g"), "<host>")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<email>")
    .replace(
      /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gl(?:pat|dt|rt|cbt|ptt|ft|imt|agent|oas|soat)-[A-Za-z0-9_.-]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|[A-Fa-f0-9]{40,}|[A-Za-z0-9+_=-]{48,})/g,
      "<secret>",
    );
}

export interface ErrorTarget {
  addEventListener(type: string, listener: (event: any) => void): void;
  removeEventListener(type: string, listener: (event: any) => void): void;
}

type Send = (body: { message: string; stack?: string }) => void;

const post: Send = body => {
  void fetch("/api/client-error", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => {});
};

/**
 * Forward one error the app's React tree threw and an error boundary caught
 * (ErrorBoundary.tsx). React does not raise a window `error` event for what a
 * boundary handles, so `forwardPageErrors` above never hears it — this hands the
 * same `/api/client-error` route the same shape of body, sliced the same way.
 * The server decides again whether anything leaves the machine and scrubs it,
 * so this stays true to "sent on only while reports are on" without the page
 * having to read the switch. Nothing is sent for an error with no message.
 */
export function forwardCaughtError(message: unknown, stack?: unknown, send: Send = post): void {
  const text = String(message ?? "").slice(0, MESSAGE_MAX).trim();
  if (!text) return;
  send({ message: text, stack: typeof stack === "string" ? stack.slice(0, STACK_MAX) : undefined });
}

/** Start forwarding while `isOn()` says so; returns the function that stops it. */
export function forwardPageErrors(isOn: () => boolean, target: ErrorTarget = window, send: Send = post): () => void {
  let sent = 0;
  const seen = new Set<string>();
  const forward = (message: unknown, stack: unknown, filename?: unknown) => {
    const text = String(message ?? "").slice(0, MESSAGE_MAX).trim();
    // Never a detached window's (internal #207): the main window reports for the deck.
    if (isDetachedWindow() || !isOn() || !text || sent >= MAX_PER_PAGE || seen.has(text) || IGNORED.some(re => re.test(text))) return;
    if (fromExtension(stack, filename) || fromAutomation(stack)) return;
    seen.add(text);
    sent++;
    send({ message: text, stack: typeof stack === "string" ? stack.slice(0, STACK_MAX) : undefined });
  };
  const onError = (event: { message?: string; filename?: string; error?: { message?: string; stack?: string } }) =>
    forward(event.error?.message ?? event.message, event.error?.stack, event.filename);
  const onRejection = (event: { reason?: { message?: string; stack?: string } | string }) =>
    typeof event.reason === "object" && event.reason !== null
      ? forward(event.reason.message, event.reason.stack)
      : forward(event.reason, undefined);
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}
