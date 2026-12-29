// The HTTP questions the terminal panel asks the deck before, and instead of,
// opening a socket.
//
//   GET  /api/terminal/status     is tmux here, and new enough?
//   GET  /api/terminal/target     can this session be attached to, and how?
//   GET  /api/terminal/hosts      sessions still on an older session host
//   POST /api/terminal/open       attach — answered with a ticket, or with why not
//   POST /api/terminal/adopt      reopen a session started outside the deck, here
//   POST /api/terminal/launch     start a new agent, or a plain shell, in a deck-owned session
//   POST /api/terminal/end        end a plain shell, or by session id a Claude or Codex the deck started
//   GET  /api/terminal/shells     the plain shells the deck started, to reopen one
//   POST /api/terminal/claim      is this new Codex the one a launch started?
//   POST /api/terminal/hosts/end  end the sessions the reader reviewed on one host
//
// THE TWO HOSTS ROUTES ARE WINDOWS'. A session host that the engine has moved
// on from (a newer engine, a security update) keeps its sessions running until
// they end or the reader ends them. GET /api/terminal/hosts answers
//
//   { ok: true, hosts: [{ generation, state, sessions: [{ id, name, agent,
//     cwd, conversation, started }] }], launchesRefused: null | sentence }
//
// with only the older hosts that still run sessions, and only those sessions;
// `state` is "stranded", "security" or "draining". POST
// /api/terminal/hosts/end `{ generation, sessions }` ends exactly those ids on
// that host: `{ ok: true, ended }`, or 409 `consent-outdated` when its
// sessions changed since the reader looked, or 409 `host-gone` when it no
// longer runs. An engine with no session host — Linux, macOS — refuses both
// `no-terminal`, which the panel reads as nothing to show.
//
// Same-origin fetches with relative paths, like every other call this page
// makes: the deck's request gates recognise its own page by Origin on a POST
// and by Sec-Fetch-Site on a GET, and a relative path is what keeps both
// truthful. Nothing here adds a header of its own beyond the JSON content type.
//
// EVERY ANSWER IS A VALUE, NEVER A THROW. The panel draws each of these
// outcomes as a state — tmux missing is a fact, a session started elsewhere is
// an offer, a refusal is a sentence — so a rejected promise would only be one
// more shape for it to catch and translate. A network failure, a gate's 403,
// the 404 every route gives while the flag is off and a body this page cannot
// read all come back as one `ApiFailure`, with the status when there was one.
//
// A REFUSAL KEEPS ITS CODE. When the Command Panel's engine cannot take a
// question, the deck answers one of the codes below beside its sentence
// (docs/contracts/pro-engine-host-v1.md, Refusals). The panel needs the code
// to tell a state of this machine — no engine, one that did not verify, a
// platform with no panel — from a moment the deck is waiting out, so the
// failure carries it. Any other code a route answers stays the route's own.
//
// "NOT ATTACHABLE" IS NOT A FAILURE. POST /api/terminal/open answers a session
// it cannot attach to with HTTP 200 and `{ ok: false, target }`: the deck did
// its job, and the target says what the panel should offer instead. That is
// passed through as its own shape, distinguishable by having a `target`.
//
// The fetch is injectable so the suite can answer these without a server; the
// panel never passes one.
import { t } from "./i18n";

export const TERMINAL_ROUTES = {
  status: "/api/terminal/status",
  target: "/api/terminal/target",
  open: "/api/terminal/open",
  adopt: "/api/terminal/adopt",
  launch: "/api/terminal/launch",
  end: "/api/terminal/end",
  shells: "/api/terminal/shells",
  sessions: "/api/terminal/sessions",
  claim: "/api/terminal/claim",
  hosts: "/api/terminal/hosts",
  endHosts: "/api/terminal/hosts/end",
} as const;

/** New session's folder question (internal #106). Not one of the routes above:
 *  those are the terminal's version 1 contract, answered by the engine; this
 *  one the deck answers itself, behind the same switch and gates. */
export const FOLDER_ROUTE = "/api/terminal/folder";
export const PROJECTS_ROUTE = "/api/terminal/projects";
/** Did the Codex that just ended update itself? The deck answers this one
 *  itself too (codex-update.mjs), behind the same switch and gates. */
export const CODEX_UPDATED_ROUTE = "/api/terminal/codex-updated";
/** Stop there and resume here: end the Claude that holds a session in a
 *  terminal outside the deck (stop-elsewhere.mjs). The deck answers it
 *  itself, from this machine only, behind the same switch and gates. */
export const STOP_ELSEWHERE_ROUTE = "/api/terminal/stop-elsewhere";
/** A picture pasted into Chat, kept by the deck for its path (chat-image.mjs).
 *  The deck answers it itself, behind the same switch and gates. */
export const CHAT_IMAGE_ROUTE = "/api/terminal/image";

export interface ProjectWorktree { projectCwd: string; projectName: string; branch?: string }
export interface DiscoveredProject { cwd: string; name: string; worktree?: ProjectWorktree }
export function discoverProjectFolders(options: ApiOptions = {}): Promise<{ ok: true; projects: DiscoveredProject[]; truncated: boolean } | ApiFailure> {
  return ask(PROJECTS_ROUTE, {}, options, body => {
    if (!isObject(body) || body.ok !== true || !Array.isArray(body.projects) || body.projects.length > 150) return null;
    const projects: DiscoveredProject[] = [];
    for (const p of body.projects) {
      if (!isObject(p) || typeof p.cwd !== 'string' || !p.cwd || typeof p.name !== 'string' || !p.name) return null;
      const tree = p.worktree;
      if (isObject(tree) && typeof tree.projectCwd === "string" && tree.projectCwd &&
        typeof tree.projectName === "string" && tree.projectName && tree.projectCwd !== p.cwd) {
        projects.push({ cwd: p.cwd, name: p.name, worktree: {
          projectCwd: tree.projectCwd,
          projectName: tree.projectName,
          ...(typeof tree.branch === "string" && tree.branch ? { branch: tree.branch } : {}),
        } });
      } else projects.push({ cwd: p.cwd, name: p.name });
    }
    return { ok: true, projects, truncated: body.truncated === true };
  });
}

export type TerminalProvider = "claude" | "codex";
/** What a launch starts: an agent, or a plain shell in a folder. */
export type LaunchAgent = TerminalProvider | "shell";

/** What the deck can say about tmux. No paths: the panel shows a fact and,
 *  when tmux is missing, the one line that installs it on this platform. */
export interface TmuxStatus {
  ok: boolean;
  version?: string | number[];
  /** "missing", "too-old" or "unsupported-platform" when `ok` is false, or
   *  "installing" while the deck fetches its own tmux — ask again. */
  reason?: string;
  install?: string;
  /** Why the deck's own tmux could not be fetched, when it tried and failed:
   *  download_failed, checksum_mismatch, too_large, extract_failed or
   *  does_not_run; or not_used, when its build is in place and the engine
   *  still finds no tmux it can use. */
  download?: string;
  /** While "installing": how far the download has got, once it has said. */
  progress?: TmuxProgress;
}

/** The deck's own tmux on its way: bytes so far (`total` null when the server
 *  did not say how many), then the check before it is used. */
export type TmuxProgress =
  | { stage: "downloading"; received: number; total: number | null }
  | { stage: "checking" };

/** A progress the deck sent, or nothing for anything that is not one. */
function progressOf(value: unknown): TmuxProgress | null {
  if (!isObject(value)) return null;
  if (value.stage === "checking") return { stage: "checking" };
  const count = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  if (value.stage !== "downloading" || !count(value.received)) return null;
  return { stage: "downloading", received: value.received as number, total: count(value.total) && (value.total as number) > 0 ? value.total as number : null };
}

export interface TerminalStatus {
  ok: true;
  platform: string;
  tmux: TmuxStatus;
  /** The engine can open a plain terminal here (absent: it cannot). */
  shell?: true;
}

/** Which way a session can be reached — see terminal-target.mjs on the server
 *  for what each letter means. The panel needs only `label`, the one sentence
 *  it shows, and whether a "Reopen here" is on offer. */
export type TerminalTargetKind = "A" | "B" | "C" | "D" | "gone" | "unsupported";

/** Who started a case C session, as the deck recorded it (the server's
 *  panel-provenance.mjs): its Command Panel, something outside the deck, or
 *  the deck cannot tell. */
export type TerminalProvenance = "panel" | "external" | "unknown";

export interface TerminalTarget {
  kind: TerminalTargetKind;
  label: string;
  adoptable?: boolean;
  reason?: string;
  provenance?: TerminalProvenance;
}

/** A session on the board, as the routes that act on one want it named.
 *  `provider` is the board's (types.ts Provider, spelled out so this module
 *  keeps to its one import): an opencode or Copilot session is named so too,
 *  and the stage asks the engine nothing about one (use-terminal-session.ts),
 *  which knows Claude and Codex only. */
export interface SessionRef {
  sessionId: string;
  provider: TerminalProvider | "opencode" | "copilot";
  /** The session's working directory, absolute. */
  cwd: string;
  saved?: true;
}

export interface TargetAnswer {
  ok: true;
  target: TerminalTarget;
}

/** Whether a session runs in the pane a launch started, and where it is. */
export interface ClaimAnswer {
  ok: true;
  claimed: boolean;
  target: TerminalTarget;
}

/** A ticket for /api/terminal/attach, single-use and short-lived, and the
 *  target it was minted for. */
export interface Ticketed {
  ok: true;
  ticket: string;
  target: TerminalTarget;
}

/** The deck answered, and the answer is that this session has no pane to
 *  attach to. A state to draw, not an error. */
export interface NotAttachable {
  ok: false;
  target: TerminalTarget;
}

export interface Launched {
  ok: true;
  /** The new session's id, or "" for Codex, which names its session only once
   *  it has started writing a rollout. */
  sessionId: string;
  /** The deck-owned tmux session it runs in. */
  name: string;
  ticket: string;
}

/** Anything short of an answer the panel can act on. `status` is null when the
 *  deck did not answer at all. `error` is the deck's own short reason when it
 *  gave one (`still-running`, a sentence), else one written here. */
export interface ApiFailure {
  ok: false;
  status: number | null;
  error: string;
  /** The deck's refusal code, when the Command Panel's engine refused. */
  code?: PanelRefusal;
  /** With a folder refusal (FOLDER_REFUSALS): the folder, as the deck was asked it. */
  cwd?: string;
}

/** Refusals that are a state of this machine (HTTP 409): the panel says so
 *  and stops there, until the reader asks it to check again. */
export const PANEL_UNAVAILABLE = ["unsupported", "not-installed", "not-verified", "unsafe-folder", "elevated", "no-terminal", "failed"] as const;
/** Refusals of a moment (HTTP 503): an engine restarting, busy, or slow to
 *  answer, which the panel waits out where waiting is safe. */
export const PANEL_RECOVERING = ["restarting", "busy", "no-answer"] as const;
/** The engine's own refusals of a session it was asked to start (HTTP 409),
 *  none of them tmux's: the agent not installed, a pane already attached,
 *  as many sessions as it can run, the engine stopping, sessions still on
 *  older session hosts. Said as the engine says it, with Try again; so the
 *  launch it refused is not asked about tmux, and it is not a state the card
 *  checks again by itself. A 409 with any other code may be tmux missing. */
export const PANEL_SAID_REFUSALS = ["agent-missing", "exists", "full", "stopping", "host-generations"] as const;
/** The engine's refusals of an end of an older host's sessions: the sessions
 *  on it changed since the reader looked, or it has gone (HTTP 409), or the
 *  end itself failed (HTTP 500), which the reader may press again. */
export const HOSTS_REFUSALS = ["consent-outdated", "host-gone", "end-failed"] as const;
/** The deck's refusals of a launch or an adopt whose folder is not one to
 *  start in (HTTP 409, terminal-routes.mjs): gone — deleted, moved, renamed, a
 *  removed worktree — not this account's to open, or not reachable right now
 *  (a disconnected drive or network folder). The failure carries the folder
 *  (`cwd`), so the stage can name it; never asked again by itself. */
export const FOLDER_REFUSALS = ["folder-missing", "folder-denied", "folder-unreachable"] as const;
/** The deck's refusal of a launch that asked to skip Claude's permission
 *  checks, answered for an engine that does not know that option yet (HTTP
 *  409, terminal-routes.mjs). Nothing was started; the stage says it in the
 *  language on show, with Try again, and never asks about tmux for it. */
export const LAUNCH_OPTION_REFUSALS = ["skip-permissions-unsupported"] as const;
/** The refusals of a plain terminal: no shell could be started here (the
 *  engine's, HTTP 409), the engine is older than plain terminals (the deck's,
 *  409), and a request from anywhere but this computer's own page (the deck's,
 *  403). The stage says each in the language on show, with Try again. */
export const SHELL_REFUSALS = ["shell-missing", "shell-unsupported", "shell-local-only"] as const;
/** An end by session id that found no live session the deck started. */
export const END_REFUSALS = ["no-console"] as const;
/** The engine's refusals of an adopt (HTTP 409) on Windows, where it reopens only
 *  the Claude sessions it started since this PC last started. Each is said in
 *  the language on show, by its code; an unknown code keeps the engine's own
 *  sentence. */
export const ADOPT_REFUSAL_MSG = {
  "codex-resume-off": "board.stage.reopenNo.codex",
  "not-launched-here": "board.stage.reopenNo.notLaunched",
  "record-never-seen": "board.stage.reopenNo.notLaunched",
  "no-session-host": "board.stage.reopenNo.noHost",
  "records-unreadable": "board.stage.reopenNo.unreadable",
  "running-elsewhere": "board.stage.reopenNo.elsewhere",
  "may-be-running": "board.stage.reopenNo.mayRun",
} as const;
export const ADOPT_REFUSALS = Object.keys(ADOPT_REFUSAL_MSG) as (keyof typeof ADOPT_REFUSAL_MSG)[];
export type AdoptRefusal = keyof typeof ADOPT_REFUSAL_MSG;
export type FolderRefusal = typeof FOLDER_REFUSALS[number];
export type PanelUnavailable = typeof PANEL_UNAVAILABLE[number];
export type PanelRefusal = PanelUnavailable | typeof PANEL_RECOVERING[number] | typeof PANEL_SAID_REFUSALS[number] | typeof HOSTS_REFUSALS[number] | FolderRefusal
  | typeof LAUNCH_OPTION_REFUSALS[number] | typeof SHELL_REFUSALS[number] | typeof END_REFUSALS[number] | AdoptRefusal;

const REFUSALS: ReadonlySet<string> = new Set([...PANEL_UNAVAILABLE, ...PANEL_RECOVERING, ...PANEL_SAID_REFUSALS, ...HOSTS_REFUSALS, ...FOLDER_REFUSALS, ...LAUNCH_OPTION_REFUSALS, ...SHELL_REFUSALS, ...END_REFUSALS, ...ADOPT_REFUSALS]);

/** Whether `code` is the deck saying the folder is not one to start in. */
export const folderRefusal = (code?: string | null): code is FolderRefusal =>
  (FOLDER_REFUSALS as readonly string[]).includes(code ?? "");

/** The JS backend's word for a folder that is not one (terminal-sessions.mjs
 *  checkCwd), read as the deck's own folder-missing. */
const JS_BAD_FOLDER = "bad-cwd";

/** Whether `code` is a state of this machine rather than of a moment. */
export const panelUnavailable = (code?: string | null): code is PanelUnavailable =>
  (PANEL_UNAVAILABLE as readonly string[]).includes(code ?? "");

/** Why an older session host is still listed: the engine has moved on from
 *  it, a security update replaces it, or it closes once its sessions end. */
export type HostState = "stranded" | "security" | "draining";

/** A session still running on an older session host. `conversation` is the
 *  agent's own id for it, or "" before it has one; `started` is when, in ms. */
export interface HostSession {
  id: string;
  name: string;
  agent: TerminalProvider;
  /** Its project folder, absolute. */
  cwd: string;
  conversation: string;
  started: number;
}

export interface OlderHost {
  generation: number;
  state: HostState;
  sessions: HostSession[];
}

export interface HostsAnswer {
  ok: true;
  hosts: OlderHost[];
  /** The engine's sentence while it refuses new sessions, else null. */
  launchesRefused: string | null;
}

export interface HostsEnded {
  ok: true;
  ended: number;
}

/** What New session may ask of a new Claude: Claude Code's own flags, from
 *  the lists the deck's launcher accepts (terminal-sessions.mjs). Absent is
 *  the reader's own settings. `skipPermissions` is sent only as `true`, only
 *  for the one launch the reader turned it on for, and never beside a
 *  `permissionMode`: the deck starts that Claude with
 *  `--dangerously-skip-permissions` (terminal-routes.mjs
 *  skipPermissionsRefusal says who may ask it). */
/** What a reopen of Claude may take: a permission mode or skipped checks, each
 *  on its own, and never a model or a worktree (terminal-routes.mjs
 *  adoptOptionsRefusal). Default is no key at all. */
export interface AdoptOptions {
  permissionMode?: "auto" | "acceptEdits" | "plan";
  skipPermissions?: true;
}

/** `ApiOptions` for adoptTerminal, with the reopen's `options`. */
export interface AdoptApiOptions extends ApiOptions {
  options?: AdoptOptions;
}

export interface LaunchOptions {
  model?: "opus" | "sonnet" | "haiku";
  permissionMode?: "auto" | "acceptEdits" | "plan";
  skipPermissions?: true;
  worktree?: boolean;
}

/** The size the panel will show a session at, so it starts there. */
export interface PaneSize {
  cols: number;
  rows: number;
}

/** The panel's theme colours, `#rrggbb`, so a session starts answering a
 *  program that asks its terminal's colours with the deck's. */
export interface PaneColours {
  fg: string;
  bg: string;
}

/** Adopt's refusal when the session's original process is still alive: it
 *  must stop there before it can continue here, or two agents write one log. */
export const STILL_RUNNING = "still-running";

export interface ApiOptions {
  signal?: AbortSignal;
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
}

// Keys, read with `t` when the failure is made, so the line follows the language.
const UNREACHABLE_MSG = "board.api.unreachable";
const CANCELLED_MSG = "board.api.cancelled";
const SWITCHED_OFF_MSG = "board.api.switchedOff";
const REFUSED_MSG = "board.api.refused";
const UNREADABLE_MSG = "board.api.unreadable";
const SHELL_LOCAL_ONLY_MSG = "board.stage.shell.localOnly";
const FOLDER_MISSING_MSG = "board.stage.folderGone.title";
const FOLDER_DENIED_MSG = "board.stage.folderGone.denied";
const FOLDER_UNREACHABLE_MSG = "board.stage.folderGone.unreachable";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A target as the deck describes one, or null when the body is not one. */
function targetOf(v: unknown): TerminalTarget | null {
  if (!isObject(v) || typeof v.kind !== "string" || typeof v.label !== "string") return null;
  const out: TerminalTarget = { kind: v.kind as TerminalTargetKind, label: v.label };
  if (typeof v.adoptable === "boolean") out.adoptable = v.adoptable;
  if (typeof v.reason === "string") out.reason = v.reason;
  if (v.provenance === "panel" || v.provenance === "external" || v.provenance === "unknown") out.provenance = v.provenance;
  return out;
}

const ticketOf = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** What the deck answers for any /api path it has no route for — which is
 *  exactly what every terminal route answers while the flag is off. */
const UNMATCHED_API = "not found";

/** The failure for an answer that was not one the route's reader accepted. */
function failureFrom(status: number, body: unknown): ApiFailure {
  const said = isObject(body) && typeof body.error === "string" ? body.error : "";
  // Both checked before the deck's own words, because these answers HAVE
  // words — the router's generic "not found", the request gate's
  // "unauthenticated" and "cross-site request blocked" — and they are
  // diagnostics for a log, not sentences for the panel. The terminal routes
  // themselves never answer 401 or 403; only the gate in front of them does.
  if (status === 404 && (!said || said === UNMATCHED_API)) return { ok: false, status, error: t(SWITCHED_OFF_MSG) };
  // A plain terminal asked for from another device is refused in words of its own.
  if (status === 403 && isObject(body) && body.code === "shell-local-only") return { ok: false, status, error: t(SHELL_LOCAL_ONLY_MSG), code: "shell-local-only" };
  if (status === 401 || status === 403) return { ok: false, status, error: t(REFUSED_MSG) };
  // A launch the deck's tmux refused may say what to do about it.
  const hint = isObject(body) && typeof body.hint === "string" ? body.hint : "";
  const raw = isObject(body) && typeof body.code === "string" ? (body.code === JS_BAD_FOLDER ? "folder-missing" : body.code) : "";
  const code = REFUSALS.has(raw) ? raw as PanelRefusal : null;
  // A folder refusal has no sentence of its own: the stage names the folder
  // in the language on show (stage-model.ts). The words here are for anyone
  // who reads the failure as a sentence.
  if (folderRefusal(code)) {
    const cwd = isObject(body) && typeof body.cwd === "string" && body.cwd ? body.cwd : null;
    const error = said || t(code === "folder-denied" ? FOLDER_DENIED_MSG : code === "folder-unreachable" ? FOLDER_UNREACHABLE_MSG : FOLDER_MISSING_MSG);
    return { ok: false, status, error, code, ...(cwd ? { cwd } : {}) };
  }
  // Windows' refusals of an adopt: said by code, in the language on show.
  if (code && Object.hasOwn(ADOPT_REFUSAL_MSG, code)) return { ok: false, status, error: t(ADOPT_REFUSAL_MSG[code as AdoptRefusal]), code };
  if (said) return { ok: false, status, error: hint ? `${said} ${hint}` : said, ...(code ? { code } : {}) };
  return { ok: false, status, error: t(UNREADABLE_MSG) };
}

/**
 * One request, read into the route's own answer or into an ApiFailure.
 *
 * `accept` sees the parsed body only for a 2xx, and returns null for a body it
 * does not recognise — which is then a failure carrying the real status, so a
 * 200 with a mangled body is never mistaken for the deck saying no.
 */
async function ask<T>(
  path: string,
  init: RequestInit,
  options: ApiOptions,
  accept: (body: unknown) => T | null,
): Promise<T | ApiFailure> {
  const fetchFn = options.fetchFn ?? ((input: string, req?: RequestInit) => fetch(input, req));
  let res: Response;
  try {
    res = await fetchFn(path, options.signal ? { ...init, signal: options.signal } : init);
  } catch {
    return { ok: false, status: null, error: t(options.signal?.aborted ? CANCELLED_MSG : UNREACHABLE_MSG) };
  }
  const body: unknown = await res.json().catch(() => null);
  if (res.ok) {
    const answer = accept(body);
    if (answer) return answer;
  }
  return failureFrom(res.status, body);
}

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const HOST_STATES: ReadonlySet<string> = new Set(["stranded", "security", "draining"]);
const SESSION_ID = /^[0-9a-f]{32}$/;

/** A session as the deck lists one, or null for anything that is not one. */
function hostSessionOf(v: unknown): HostSession | null {
  if (!isObject(v) || typeof v.id !== "string" || !SESSION_ID.test(v.id) || typeof v.name !== "string" || !v.name) return null;
  if ((v.agent !== "claude" && v.agent !== "codex") || typeof v.cwd !== "string" || typeof v.conversation !== "string") return null;
  if (typeof v.started !== "number" || !Number.isFinite(v.started)) return null;
  return { id: v.id, name: v.name, agent: v.agent, cwd: v.cwd, conversation: v.conversation, started: v.started };
}

/** A host as the deck lists one, or null — and a host with one session that
 *  is not one is not read at all: what the reader reviews is all of it. */
function olderHostOf(v: unknown): OlderHost | null {
  if (!isObject(v) || !Number.isInteger(v.generation) || typeof v.state !== "string" || !HOST_STATES.has(v.state)) return null;
  if (!Array.isArray(v.sessions)) return null;
  const sessions = v.sessions.map(hostSessionOf);
  if (sessions.some(x => x === null)) return null;
  return { generation: v.generation as number, state: v.state as HostState, sessions: sessions as HostSession[] };
}

/** Whether tmux is usable here. Asked once, when the panel first opens. */
export function terminalStatus(options: ApiOptions = {}): Promise<TerminalStatus | ApiFailure> {
  return ask<TerminalStatus>(TERMINAL_ROUTES.status, { method: "GET" }, options, body => {
    if (!isObject(body) || body.ok !== true || !isObject(body.tmux) || typeof body.tmux.ok !== "boolean") return null;
    const { progress, ...rest } = body.tmux;
    const sent = progressOf(progress);
    const tmux = { ...rest, ...(sent ? { progress: sent } : {}) } as unknown as TmuxStatus;
    return { ok: true, platform: typeof body.platform === "string" ? body.platform : "", tmux, ...(body.shell === true ? { shell: true as const } : {}) };
  });
}

/** How a session could be reached, without attaching to it. */
export function terminalTarget(ref: SessionRef, options: ApiOptions = {}): Promise<TargetAnswer | ApiFailure> {
  const query = new URLSearchParams({ session: ref.sessionId, provider: ref.provider, cwd: ref.cwd });
  return ask<TargetAnswer>(`${TERMINAL_ROUTES.target}?${query}`, { method: "GET" }, options, body => {
    const target = isObject(body) && body.ok === true ? targetOf(body.target) : null;
    return target ? { ok: true, target } : null;
  });
}

/** Whether `ref` is the session the launch named `key` started: how a Codex,
 *  which picks its own id, is recognised as the launch it came from. A yes
 *  also labels the pane with the session's id (terminal-routes, claim). */
export function claimLaunch(ref: SessionRef, key: string, options: ApiOptions = {}): Promise<ClaimAnswer | ApiFailure> {
  const { sessionId, provider, cwd } = ref;
  return ask<ClaimAnswer>(TERMINAL_ROUTES.claim, post({ key, sessionId, provider, cwd }), options, body => {
    if (!isObject(body) || body.ok !== true || typeof body.claimed !== "boolean") return null;
    const target = targetOf(body.target);
    return target ? { ok: true, claimed: body.claimed, target } : null;
  });
}

/** Attach to a session: a ticket for the socket, or the reason there is no pane.
 *  With the pane's size and colours, as adopt sends them: an open the engine
 *  answers by starting a client for the session (a Codex conversation loaded
 *  in the local Codex app server) starts it at that size and in those colours. */
export function openTerminal(ref: SessionRef, options: ApiOptions = {}, size?: PaneSize, colours?: PaneColours): Promise<Ticketed | NotAttachable | ApiFailure> {
  const { sessionId, provider, cwd } = ref;
  const extra = { ...(size ? { cols: size.cols, rows: size.rows } : {}), ...(colours ? { colours } : {}) };
  return ask<Ticketed | NotAttachable>(TERMINAL_ROUTES.open, post({ sessionId, provider, cwd, ...extra }), options, body => {
    if (!isObject(body)) return null;
    const target = targetOf(body.target);
    if (!target) return null;
    if (body.ok === false) return { ok: false, target };
    const ticket = ticketOf(body.ticket);
    return body.ok === true && ticket ? { ok: true, ticket, target } : null;
  });
}

/** The older session hosts that still run sessions, and whether new sessions
 *  are refused while they do. A deck with no session host refuses it
 *  (`no-terminal`), as it does while the panel is off (404). */
export function terminalHosts(options: ApiOptions = {}): Promise<HostsAnswer | ApiFailure> {
  return ask<HostsAnswer>(TERMINAL_ROUTES.hosts, { method: "GET" }, options, body => {
    if (!isObject(body) || body.ok !== true || !Array.isArray(body.hosts)) return null;
    const hosts = body.hosts.map(olderHostOf);
    if (hosts.some(h => h === null)) return null;
    const said = body.launchesRefused;
    const refused = said === null ? null : typeof said === "string" && said ? said : undefined;
    if (refused === undefined) return null;
    return { ok: true, hosts: hosts as OlderHost[], launchesRefused: refused };
  });
}

/** End exactly `sessions` on the host of `generation`: the ids the reader
 *  was shown, never more. Asked once per press; a refusal is said, not
 *  asked again. */
export function endHostSessions(
  { generation, sessions }: { generation: number; sessions: readonly string[] },
  options: ApiOptions = {},
): Promise<HostsEnded | ApiFailure> {
  return ask<HostsEnded>(TERMINAL_ROUTES.endHosts, post({ generation, sessions: [...sessions] }), options, body =>
    isObject(body) && body.ok === true && Number.isInteger(body.ended) ? { ok: true, ended: body.ended as number } : null);
}

/** Reopen a session started outside the deck, in a deck-owned tmux session.
 *  Refused with STILL_RUNNING (HTTP 409) while its original process lives. */
export function adoptTerminal(ref: SessionRef, api: AdoptApiOptions = {}, size?: PaneSize, colours?: PaneColours): Promise<Ticketed | ApiFailure> {
  const { sessionId, provider, cwd } = ref;
  const { options: reopen, ...options } = api;
  const extra = {
    ...(size ? { cols: size.cols, rows: size.rows } : {}),
    ...(colours ? { colours } : {}),
    ...(reopen && Object.keys(reopen).length ? { options: reopen } : {}),
  };
  return ask<Ticketed>(TERMINAL_ROUTES.adopt, post({ sessionId, provider, cwd, ...extra, ...(ref.saved ? { saved: true } : {}) }), options, body => {
    if (!isObject(body) || body.ok !== true) return null;
    const ticket = ticketOf(body.ticket);
    const target = targetOf(body.target);
    return ticket && target ? { ok: true, ticket, target } : null;
  });
}

/** The name a launch answers for a Claude session the deck started. */
export const DECK_CLAUDE_NAME = /^ccdeck-claude-[0-9a-f]{8}$/;

/** Why a folder is not one to start an agent in: the deck's own five
 *  (terminal-folder.mjs; `unreachable` for a disconnected drive or network
 *  folder), `offline` when the deck could not be reached, and `unavailable`
 *  when it gave no answer this page reads (a deck without the question, a
 *  refusal at the gates). */
export type FolderProblem = "relative" | "missing" | "denied" | "not-folder" | "unreachable" | "offline" | "unavailable";
export type FolderAnswer = { ok: true; cwd: string } | { ok: false; code: FolderProblem };
const FOLDER_PROBLEMS: ReadonlySet<string> = new Set(["relative", "missing", "denied", "not-folder", "unreachable"]);

/** Ask the deck whether an agent can start in `cwd` — the New session
 *  picker's question before it starts one, so a folder that is gone is said
 *  in the picker, with the folder still chosen. Never throws. */
export async function checkFolder(cwd: string, options: ApiOptions = {}): Promise<FolderAnswer> {
  const fetchFn = options.fetchFn ?? ((input: string, req?: RequestInit) => fetch(input, req));
  let res: Response;
  try {
    res = await fetchFn(FOLDER_ROUTE, post({ cwd }));
  } catch {
    return { ok: false, code: "offline" };
  }
  const body: unknown = await res.json().catch(() => null);
  if (res.ok && isObject(body)) {
    if (body.ok === true && typeof body.cwd === "string" && body.cwd) return { ok: true, cwd: body.cwd };
    if (body.ok === false && typeof body.code === "string" && FOLDER_PROBLEMS.has(body.code)) return { ok: false, code: body.code as FolderProblem };
  }
  return { ok: false, code: "unavailable" };
}

/** Whether the codex the deck starts was replaced while the pane that just
 *  ended was live: Codex's own "Update now", which exits 0 as /exit does and
 *  asks to be restarted. Said as how long the pane was live, never as a time,
 *  since the page's clock is not the deck's (a phone on the LAN). Never
 *  throws: anything short of the deck's yes is a no. */
export async function codexUpdated(liveForMs: number, options: ApiOptions = {}): Promise<boolean> {
  const fetchFn = options.fetchFn ?? ((input: string, req?: RequestInit) => fetch(input, req));
  try {
    const init = post({ liveForMs: Math.max(0, Math.round(liveForMs)) });
    const res = await fetchFn(CODEX_UPDATED_ROUTE, options.signal ? { ...init, signal: options.signal } : init);
    if (!res.ok) return false;
    const body: unknown = await res.json().catch(() => null);
    return isObject(body) && body.ok === true && body.updated === true;
  } catch {
    return false;
  }
}

/** Hand the deck a picture pasted into Chat, on Send: the path it kept it at,
 *  for the session to be pointed at, or null when it did not keep it. The
 *  bytes go as the body, the picture's own; the deck reads what they are from
 *  them. Never throws. */
export async function saveChatImage(image: Blob, options: ApiOptions = {}): Promise<string | null> {
  const fetchFn = options.fetchFn ?? ((input: string, req?: RequestInit) => fetch(input, req));
  try {
    const init: RequestInit = { method: "POST", headers: { "Content-Type": image.type || "application/octet-stream" }, body: image };
    const res = await fetchFn(CHAT_IMAGE_ROUTE, options.signal ? { ...init, signal: options.signal } : init);
    if (!res.ok) return null;
    const body: unknown = await res.json().catch(() => null);
    return isObject(body) && body.ok === true && typeof body.path === "string" && body.path ? body.path : null;
  } catch {
    return null;
  }
}

/** Start a new agent in `cwd`, inside a deck-owned tmux session, and get a
 *  ticket to attach to it. `key` names the launch, so asking again after an
 *  answer that never came reaches the agent it started instead of a second. */
export function launchTerminal(
  { agent, cwd, size, launch, colours, key }: { agent: LaunchAgent; cwd: string; size?: PaneSize; launch?: LaunchOptions; colours?: PaneColours; key?: string },
  options: ApiOptions = {},
): Promise<Launched | ApiFailure> {
  const extra = {
    ...(key ? { key } : {}),
    ...(size ? { cols: size.cols, rows: size.rows } : {}),
    ...(launch && Object.keys(launch).length ? { options: launch } : {}),
    ...(colours ? { colours } : {}),
  };
  return ask<Launched>(TERMINAL_ROUTES.launch, post({ agent, cwd, ...extra }), options, body => {
    if (!isObject(body) || body.ok !== true) return null;
    const ticket = ticketOf(body.ticket);
    if (!ticket || typeof body.name !== "string" || !body.name) return null;
    return { ok: true, sessionId: typeof body.sessionId === "string" ? body.sessionId : "", name: body.name, ticket };
  });
}

/** The plain terminal under `name` (the `name` a launch of `shell` answered),
 *  ended: its shell stopped. `ended` is false when it was gone already. On the
 *  Windows session host the name of a Claude or Codex session the deck started
 *  (listSessions) is ended the same way — the stage's full screen does that. */
export function endTerminal(name: string, options: ApiOptions = {}): Promise<{ ok: true; ended: boolean } | ApiFailure> {
  return ask<{ ok: true; ended: boolean }>(TERMINAL_ROUTES.end, post({ name }), options, body => {
    if (!isObject(body) || body.ok !== true || typeof body.ended !== "boolean") return null;
    return { ok: true, ended: body.ended };
  });
}

/** The live Claude or Codex session the deck started that holds `sessionId`,
 *  ended (CCD-43): what a running Claude's permission mode restart does. No
 *  such session is 409 `no-console`. */
export function endSession(sessionId: string, options: ApiOptions = {}): Promise<{ ok: true; ended: boolean } | ApiFailure> {
  return ask<{ ok: true; ended: boolean }>(TERMINAL_ROUTES.end, post({ sessionId }), options, body => {
    if (!isObject(body) || body.ok !== true || typeof body.ended !== "boolean") return null;
    return { ok: true, ended: body.ended };
  });
}

/** A plain shell the deck started: its session's name, the launch key that
 *  reaches it again, its folder, whether it still runs, and when it started
 *  (ms). */
export interface StartedShell { name: string; key: string; cwd: string; live: boolean; created: number | null }

const SHELL_SESSION = /^ccdeck-shell-[0-9a-f]{8}$/;

/** The plain shells the deck started, running or ended, newest first. A
 *  closed tab leaves its shell running; this finds it again. A row the page
 *  could not reopen (no key, no folder) is left out. */
export function listShells(options: ApiOptions = {}): Promise<{ ok: true; shells: StartedShell[] } | ApiFailure> {
  return ask<{ ok: true; shells: StartedShell[] }>(TERMINAL_ROUTES.shells, { method: "GET" }, options, body => {
    if (!isObject(body) || body.ok !== true || !Array.isArray(body.shells)) return null;
    const shells: StartedShell[] = [];
    for (const s of body.shells as unknown[]) {
      if (!isObject(s) || typeof s.name !== "string" || !SHELL_SESSION.test(s.name)) continue;
      if (typeof s.key !== "string" || !s.key || typeof s.cwd !== "string" || !s.cwd || typeof s.live !== "boolean") continue;
      shells.push({ name: s.name, key: s.key, cwd: s.cwd, live: s.live, created: typeof s.created === "number" && Number.isFinite(s.created) ? s.created : null });
    }
    return { ok: true, shells };
  });
}

/** A Claude or Codex session the deck started that runs in this computer's
 *  session host now (Windows): the name `end` takes, its agent, the
 *  conversation's id ("" for a Codex that has not said it yet), its folder,
 *  and when it started (ms). */
export interface HostedSession { name: string; agent: string; sessionId: string; cwd: string; created: number | null }

const AGENT_SESSION = /^ccdeck-(?:claude|codex|att)-[0-9a-f]{8}$/;

/** The sessions that take the places of a full session host, newest first,
 *  and how many other live sessions the host runs that the deck can neither
 *  list nor end. Empty where there is no such host (tmux). Never a failure the
 *  page must act on: a refusal reads as nothing to list. */
export function listSessions(options: ApiOptions = {}): Promise<{ ok: true; sessions: HostedSession[]; others: number } | ApiFailure> {
  return ask<{ ok: true; sessions: HostedSession[]; others: number }>(TERMINAL_ROUTES.sessions, { method: "GET" }, options, body => {
    if (!isObject(body) || body.ok !== true || !Array.isArray(body.sessions)) return null;
    const sessions: HostedSession[] = [];
    for (const s of body.sessions as unknown[]) {
      if (!isObject(s) || typeof s.name !== "string" || !AGENT_SESSION.test(s.name)) continue;
      if (typeof s.agent !== "string" || typeof s.cwd !== "string") continue;
      sessions.push({
        name: s.name, agent: s.agent, cwd: s.cwd,
        sessionId: typeof s.sessionId === "string" ? s.sessionId : "",
        created: typeof s.created === "number" && Number.isFinite(s.created) ? s.created : null,
      });
    }
    const others = typeof body.others === "number" && Number.isInteger(body.others) && body.others > 0 ? body.others : 0;
    return { ok: true, sessions, others };
  });
}

/** Why the deck would not stop a session there, as the route says it, and
 *  `network` when it gave no answer this page reads (offline, a refusal at
 *  the gates, a deck without the route). */
export type StopElsewhereReason =
  | "unsupported" | "not-elsewhere" | "unverifiable" | "not-found" | "ambiguous" | "background"
  | "shared-parent" | "changed" | "signal-failed" | "network";
const STOP_REASONS: ReadonlySet<string> = new Set([
  "unsupported", "not-elsewhere", "unverifiable", "not-found", "ambiguous", "background", "shared-parent", "changed", "signal-failed",
]);
export type StopElsewhereRefusal = { ok: false; reason: StopElsewhereReason };
/** The check: a token for the process the deck found, or the session ended already. */
export type StopElsewhereChecked = { ok: true; token: string } | { ok: true; gone: true } | StopElsewhereRefusal;
/** The stop: sent, or the session ended already. */
export type StopElsewhereSent = { ok: true; stopping: true } | { ok: true; gone: true } | StopElsewhereRefusal;

/** One question to the stop route, read into its answer. Never throws. */
async function askStop(body: unknown, options: ApiOptions, accept: (body: Record<string, unknown>) => StopElsewhereChecked | StopElsewhereSent | null) {
  const fetchFn = options.fetchFn ?? ((input: string, req?: RequestInit) => fetch(input, req));
  let res: Response;
  try {
    const init = post(body);
    res = await fetchFn(STOP_ELSEWHERE_ROUTE, options.signal ? { ...init, signal: options.signal } : init);
  } catch {
    return { ok: false, reason: "network" } as const;
  }
  const said: unknown = await res.json().catch(() => null);
  if (!res.ok || !isObject(said)) return { ok: false, reason: "network" } as const;
  if (said.ok === true && said.gone === true) return { ok: true, gone: true } as const;
  const answer = said.ok === true ? accept(said) : null;
  if (answer) return answer;
  if (said.ok === false && typeof said.reason === "string" && STOP_REASONS.has(said.reason)) {
    return { ok: false, reason: said.reason as StopElsewhereReason } as const;
  }
  return { ok: false, reason: "network" } as const;
}

/** Whether the deck can stop `ref` where it runs: a token for the process
 *  it found there, which only the stop reads. Signals nothing. */
export async function stopElsewhereCheck(ref: SessionRef, options: ApiOptions = {}): Promise<StopElsewhereChecked> {
  const { sessionId, provider, cwd } = ref;
  return await askStop({ session: { sessionId, provider, cwd }, check: true }, options,
    body => (typeof body.token === "string" && body.token ? { ok: true, token: body.token } : null)) as StopElsewhereChecked;
}

/** Stop `ref` where it runs: SIGTERM to the process the check found, once
 *  the deck has found it there again. Asked once per press. */
export async function stopElsewhere(ref: SessionRef, token: string, options: ApiOptions = {}): Promise<StopElsewhereSent> {
  const { sessionId, provider, cwd } = ref;
  return await askStop({ session: { sessionId, provider, cwd }, token }, options,
    body => (body.stopping === true ? { ok: true, stopping: true } : null)) as StopElsewhereSent;
}
