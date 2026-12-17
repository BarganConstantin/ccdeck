// How `ccdeck tui` opens one session, whatever list it was picked from: the
// decisions of the GUI's flow (use-terminal-session.ts), pure, so that the
// Sessions list and History open a row the same way. bin/cli/tui.js asks the
// routes and carries the decisions out (openSession).
//
//   1. POST /api/terminal/open { sessionId, provider, cwd, cols, rows }
//   2. its answer says where the session is (openPlan):
//        A  a deck tmux session of its own   -> find it by id, go in
//        D  a Claude background session      -> the deck runs `claude attach`
//                                               in ccdeck-att-<8>; find it, go in
//        gone (ended, or only its last frame is left) -> adopt it, then find it
//        B  the person's own tmux, C another terminal, unsupported -> one line
//   3. the tmux session shows in /api/tui/sessions a moment after the route
//      answers; neither route says its name (waitForPane, openedPane). A pane
//      that stopped as it started (a wrapper whose `claude attach` left at
//      once, a reopen that failed) is named with its last line (lastLine),
//      not waited for.
//
// The words are the GUI's: terminal-target.mjs describeTarget's labels and the
// routes' own 409 sentences.

/** `ccdeck-att-<first 8 of the id>`: the name the deck gives a background session's wrapper (terminal-sessions.mjs deckSessionName). */
export const attNameOf = (sessionId) => `ccdeck-att-${String(sessionId ?? "").slice(0, 8).toLowerCase()}`;

/**
 * The line for "the deck truly found no tmux": what is wrong and the next step.
 * `platform` is process.platform of the machine the deck runs on. Windows
 * enters sessions through the engine's own terminals (tui-stream.mjs), not
 * tmux, so a deck that says it has no terminal there is the engine's absence:
 * it is pointed at the browser or the desktop app instead of an install.
 * English only: `ccdeck tui` has no locale mechanism, its strings are literals.
 */
export function tmuxMissingText(platform) {
  if (platform === "win32") return "The deck has no terminal engine here. Use the deck in your browser or the desktop app.";
  const how = platform === "darwin" ? "brew install tmux" : "apt install tmux, dnf install tmux or your package manager's";
  return `tmux is needed to run sessions here. Install it (${how}), or start sessions from the deck in your browser.`;
}

/** The same for a narrow screen, where the notice would be cut: it keeps the install command. */
export function tmuxMissingShort(platform) {
  if (platform === "win32") return "The deck has no terminal engine here.";
  return `tmux is missing. ${platform === "darwin" ? "brew install tmux" : "apt install tmux"}`;
}

/** Whether the screen runs in an SSH session: sshd sets one of these. */
export const overSsh = (env) => Boolean(env && (env.SSH_CONNECTION || env.SSH_CLIENT));

/**
 * The lines for a deck that runs as administrator (the engine never runs in
 * an elevated process; an OpenSSH session of a Windows administrator always
 * is one). `refused` is what a session open meets, `noDeck` what the screen
 * says when none is running and it cannot start one itself. Each is
 * `{ text, short }`; `short` is for a screen too narrow for `text`.
 */
export function elevatedLines(ssh) {
  return ssh ? {
    refused: {
      text: "ccdeck can't run its terminals from an administrator SSH session. Run ccdeck --stop here, start ccdeck on that PC (the desktop app, or ccdeck in a normal terminal), then run ccdeck tui again: it connects to the running deck.",
      short: "Run ccdeck --stop; start it on that PC.",
    },
    noDeck: {
      text: "ccdeck can't start its deck from an administrator SSH session. Start ccdeck on that PC (the desktop app, or ccdeck in a normal terminal), then run ccdeck tui again: it connects to the running deck.",
      short: "Start ccdeck on that PC, then retry.",
    },
  } : {
    refused: {
      text: "ccdeck can't run its terminals as administrator. Run ccdeck --stop, start ccdeck without administrator rights (the desktop app, or ccdeck in a normal terminal), then run ccdeck tui again.",
      short: "Run ccdeck --stop; start without admin.",
    },
    noDeck: {
      text: "ccdeck can't start its deck as administrator. Start ccdeck without administrator rights (the desktop app, or ccdeck in a normal terminal), then run ccdeck tui again.",
      short: "Start ccdeck without admin rights.",
    },
  };
}

const STILL_ELSEWHERE = (g) => `It is running in its own terminal ${g.dash} quit it there, then open it here.`;

/**
 * Windows: the engine reopens only the Claude sessions the deck started since
 * this PC last started (an ended console it still holds a record of: gone and
 * adoptable). A session it does not know answers C whether it runs in another
 * terminal or ended long ago, so the line says what the deck can reopen, not
 * that quitting it elsewhere would help. Codex is not reopened on Windows yet.
 */
const WINDOWS_NOT_LAUNCHED = "On Windows, ccdeck reopens only the Claude sessions it started since this PC last started. Resume this one in a terminal with claude --resume.";
const WINDOWS_NOT_LAUNCHED_SHORT = "Resume it with claude --resume.";
const WINDOWS_NO_CODEX = "ccdeck can't reopen Codex sessions on Windows yet.";
const WINDOWS_NO_CODEX_SHORT = "No Codex reopen on Windows yet.";

/** The engine's adopt refusals on Windows, by code: the desktop's sentences
 *  (board.stage.reopenNo.*), so the two say the same. */
const ADOPT_CODES = {
  "codex-resume-off": WINDOWS_NO_CODEX,
  "not-launched-here": WINDOWS_NOT_LAUNCHED,
  "record-never-seen": WINDOWS_NOT_LAUNCHED,
  "running-elsewhere": "Claude is running this session elsewhere. Quit it there, then try again.",
  "may-be-running": "ccdeck cannot tell whether Claude is still running this session elsewhere. Quit it there, then try again.",
  "no-session-host": "The Command Panel has no session host on this PC, so it cannot reopen this session.",
  "records-unreadable": "ccdeck could not read its record of the sessions it started, so it cannot reopen this one. Resume it in a terminal with claude --resume.",
};
/** The same, for a status line too narrow for the sentence. */
const ADOPT_SHORT = {
  "codex-resume-off": WINDOWS_NO_CODEX_SHORT,
  "not-launched-here": WINDOWS_NOT_LAUNCHED_SHORT,
  "record-never-seen": WINDOWS_NOT_LAUNCHED_SHORT,
  "running-elsewhere": "Running elsewhere: quit it there.",
  "may-be-running": "May run elsewhere: quit it there.",
  "no-session-host": "No session host on this PC.",
  "records-unreadable": WINDOWS_NOT_LAUNCHED_SHORT,
};

/**
 * What to do with the open route's answer `{ status, body }`:
 *   { find: "agent" | "attach" }   look for the deck session in the list
 *   { adopt: true }                reopen it, then look
 *   { ticket }                     (`stream`) go in through the terminal socket with it
 *   { say: text }                  one line, and stop
 */
export function openPlan(answer, { g, platform, stream = false, ssh = false, provider }) {
  // The deck's terminal routes are not there while Command Panel is off: the
  // same 404 as a path that never was.
  if (answer?.status === 404) return { say: `Opening sessions needs Command Panel on ${g.dash} turn it on in the desktop app's Settings, under Experimental.` };
  const body = answer?.body && typeof answer.body === "object" ? answer.body : {};
  const target = body.target && typeof body.target === "object" ? body.target : null;
  const label = typeof target?.label === "string" ? target.label : "";
  if (body.code === "elevated") return { say: elevatedLines(ssh).refused.text, short: elevatedLines(ssh).refused.short };
  if (target?.kind === "gone") {
    // An ended session whose last frame the deck still holds answers ok too;
    // either way it is reopened, not attached to.
    if (target.adoptable === true) return { adopt: true };
    if (platform === "win32" && provider === "codex") return { say: WINDOWS_NO_CODEX, short: WINDOWS_NO_CODEX_SHORT };
    return { say: label || "That session has ended and cannot be reopened here." };
  }
  // Panes the engine keeps (no tmux to look them up in): the open route's own
  // answer is the way in, a ticket for the terminal socket (tui-stream.mjs).
  if (stream && body.ok === true && typeof body.ticket === "string" && body.ticket) return { ticket: body.ticket };
  if (body.ok === true && target?.kind === "A") return { find: "agent" };
  if (body.ok === true && target?.kind === "D") return { find: "attach" };
  // The deck found no tmux at all: the one case that says so.
  if (target?.kind === "unsupported" && target.reason === "missing") return { say: tmuxMissingText(platform), short: tmuxMissingShort(platform) };
  if (target?.kind === "C") {
    if (platform !== "win32") return { say: STILL_ELSEWHERE(g) };
    return provider === "codex" ? { say: WINDOWS_NO_CODEX, short: WINDOWS_NO_CODEX_SHORT } : { say: WINDOWS_NOT_LAUNCHED, short: WINDOWS_NOT_LAUNCHED_SHORT };
  }
  if (target?.kind === "B") return { say: "It runs in your own tmux, not the deck's " + g.dash + " attach to it there." };
  if (target) return { say: label || "That session cannot be opened here." };
  return { say: String(body.error ?? body.detail ?? body.reason ?? "That session cannot be opened here.") };
}

/** The deck's answer to adopt, as the line to say, or "" when it went through. */
export function adoptRefusal(answer, platform, ssh = false) {
  const body = answer?.body && typeof answer.body === "object" ? answer.body : {};
  if (answer?.ok && body.ok !== false) return "";
  if (body.code === "elevated") return elevatedLines(ssh).refused.text;
  if (body.code === "folder-missing" || body.code === "folder-unreachable") return "Project folder unavailable";
  if (body.code === "folder-denied") return "The deck may not open that project folder.";
  // Windows' refusals, by code: the engine's sentence, kept as it is worded here.
  if (typeof body.code === "string" && Object.hasOwn(ADOPT_CODES, body.code)) return ADOPT_CODES[body.code];
  const said = String(body.error ?? body.detail ?? body.code ?? "That session could not be reopened.");
  // The adopt route's own words for a missing tmux.
  return /tmux/i.test(said) && /not installed|not found|missing/i.test(said) ? tmuxMissingText(platform) : said;
}

/** adoptRefusal's line for a narrow status line, or null when it has none. */
export function adoptShort(answer) {
  const code = answer?.body && typeof answer.body === "object" ? answer.body.code : undefined;
  return typeof code === "string" && Object.hasOwn(ADOPT_SHORT, code) ? ADOPT_SHORT[code] : null;
}

const lower = (v) => (typeof v === "string" ? v.toLowerCase() : "");

/**
 * The deck pane of `ref` in `/api/tui/sessions`' body, as `{ name, dead }`,
 * or null. `via: "attach"`: its attach wrapper, by name. `via: "agent"`: a
 * pane of its provider that stands for it now: the one whose process holds
 * its id (`holds`, the deck's reading after a /clear), else the one labelled
 * with it and holding nothing else, else the live one labelled with it that
 * holds another id now (the conversation before a /clear: the deck answers
 * with that pane, as it does for the desktop, so the TUI goes there too). A
 * live pane wins; of the stopped ones, the newest, so its last line can be
 * said. `before`, after a reopen: the pane names the deck listed just before
 * it, so the one pane the reopen made is found even when its label or holds
 * do not name the id (see inside).
 */
export function openedPane(body, ref, via, before = null) {
  const sessions = Array.isArray(body?.sessions) ? body.sessions.filter(d => d && typeof d.name === "string" && d.name) : [];
  const id = lower(ref?.sessionId);
  if (!id) return null;
  const agentPanes = sessions.filter(d => d.kind !== "attach" && d.agent === ref.provider);
  const mine = via === "attach"
    ? sessions.filter(d => d.name === attNameOf(id) || (d.kind === "attach" && lower(d.sessionId) === id))
    : agentPanes.filter(d => lower(d.holds || d.sessionId) === id);
  const live = mine.find(d => !d.dead)
    ?? (via === "attach" ? undefined : agentPanes.find(d => !d.dead && lower(d.sessionId) === id));
  if (live) return { name: live.name, dead: false };
  const newest = (a, b) => (Number(b.created) || 0) - (Number(a.created) || 0);
  if (before instanceof Set && via === "agent") {
    // A reopen: the deck made one new pane for it. Where none carries or
    // holds the id, the new one of the provider is it, whatever its label
    // says. A stopped pane listed before the reopen is an earlier run's last
    // frame, never what this one did.
    const prefix = `ccdeck-${ref.provider}-`;
    const born = sessions
      .filter(d => d.kind !== "attach" && !before.has(d.name) && (d.agent === ref.provider || (!d.agent && d.name.startsWith(prefix))))
      .sort(newest);
    const bornLive = born.find(d => !d.dead);
    if (bornLive) return { name: bornLive.name, dead: false };
    const stopped = mine.filter(d => d.dead && !before.has(d.name)).sort(newest)[0] ?? born.find(d => d.dead);
    return stopped ? { name: stopped.name, dead: true } : null;
  }
  const stopped = mine.filter(d => d.dead).sort(newest)[0];
  return stopped ? { name: stopped.name, dead: true } : null;
}

/** The live deck pane of `ref`, by name, or null (openedPane). */
export function findOpened(body, ref, via) {
  const pane = openedPane(body, ref, via);
  return pane && !pane.dead ? pane.name : null;
}

/**
 * Waits for the pane of `ref` to show in the deck's list: `read()` is one
 * reading of /api/tui/sessions (its body, or null when it gave none),
 * `sleep(ms)` the pause between two. Stops at the first live pane; at a
 * stopped one once it has been read stopped `deadReads` times in a row (the
 * open route answers once the pane is made, so one that is stopped then
 * stays so); else after `tries` readings. A pane read stopped and then gone
 * is said stopped at once. Returns `{ pane, body, answered, said }`: `pane`
 * null when none showed, `answered` false when no reading gave a list, and
 * `said` the stopped pane's text as `capture(pane, body)` took it when it
 * first read stopped (null without `capture`).
 */
export async function waitForPane({ read, sleep, ref, via, tries = 20, everyMs = 400, deadReads = 3, before = null, capture = null }) {
  let body = null;
  let answered = false;
  let stopped = 0;
  let last = null;
  // The last line of a stopped pane, taken the first time it reads stopped:
  // a pane can be cleared away before the wait ends (a wrapper's close timer).
  const said = new Map();
  const done = (pane) => ({ pane, body, answered, said: pane?.dead ? said.get(pane.name) ?? null : null });
  for (let n = 0; n < tries; n++) {
    if (n) await sleep(everyMs);
    const b = await read();
    if (!b) continue;
    body = b;
    answered = true;
    const pane = openedPane(b, ref, via, before);
    if (pane && !pane.dead) return done(pane);
    if (pane?.dead) {
      if (capture && !said.has(pane.name)) said.set(pane.name, await Promise.resolve(capture(pane, b)).catch(() => ""));
      stopped = last?.name === pane.name ? stopped + 1 : 1;
      last = pane;
      if (stopped >= deadReads) return done(pane);
    } else if (last) {
      // Read stopped, then gone: it stopped as it opened and was cleared away.
      return done(last);
    }
  }
  return done(last);
}

/**
 * Whether a pane just entered stops as it opens: asks `isDead()` at once and
 * then every `everyMs`, for `windowMs`. True at the first stopped reading;
 * false once the window has passed or `left()` says the terminal already came
 * back from the pane. A reading that fails counts as running.
 */
export async function stopsAsItOpens({ isDead, sleep, left = () => false, windowMs = 5_000, everyMs = 250 }) {
  for (let waited = 0; waited <= windowMs; waited += everyMs) {
    if (waited) await sleep(everyMs);
    if (left()) return false;
    if (await Promise.resolve().then(isDead).catch(() => false)) return true;
  }
  return false;
}

/**
 * The last line a stopped pane shows (`tmux capture-pane -p`'s text), fit to
 * be said on one line: escapes and control characters out, blanks squeezed,
 * at most `max` characters, cut with `ellipsis` (the look's glyph: ASCII
 * where the terminal has no Unicode). "" when it shows nothing.
 */
export function lastLine(text, { max = 120, ellipsis = "\u2026" } = {}) {
  const lines = String(text ?? "")
    .replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .split(/\r?\n/)
    .map(l => l.replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const line = lines.at(-1) ?? "";
  // Whole code points: a cut never leaves half of an emoji's surrogate pair.
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, Math.max(1, max - Array.from(ellipsis).length)).join("")}${ellipsis}` : line;
}

/** What to say when the open found no live pane: `pane` is waitForPane's.
 *  `what` names the session (its project and the start of its id), so the
 *  line says which row it was about once the list has moved on. */
export function noPaneLine(pane, said, { g, what = "", listed = true, why = "" }) {
  if (pane?.dead) return said ? `It stopped as it opened ${g.dash} ${said}` : "It stopped as it opened.";
  // Every reading of the deck's sessions failed or timed out: a different
  // problem from a list that came back without the pane, and said apart.
  if (!listed) return `The deck did not list its sessions ${g.dash} press Enter to try again.`;
  // What seekUnseen found out, first, so a narrow screen still shows it.
  if (why) return `No terminal showed up for ${what || "it"} ${g.dash} ${why}. Press Enter to try again.`;
  return `No terminal showed up for ${what || "it"} ${g.dash} press Enter to try again.`;
}

/**
 * The pane of the deck's tmux that carries session `id`, read off tmux's own
 * list (tui-attach.mjs labelsArgv: `<name>\t<dead>\t<session id>\t<kind>` a
 * line) by the label the deck sets on every session it makes, whatever the
 * name: the deck's list shows only the names it knows, so a wrapper made
 * under another would never show there. `kind`, when given, is the one it
 * must have. A live pane wins; else the last stopped one listed. `{ name,
 * dead }`, or null.
 */
export function labelledPane(text, id, kind = null) {
  const want = lower(id);
  if (!want) return null;
  const rows = String(text ?? "").split("\n").map(l => l.split("\t"))
    .filter(c => c.length >= 3 && c[0] && lower(c[2]) === want && (!kind || c[3] === kind));
  const live = rows.find(c => c[1] === "0");
  if (live) return { name: live[0], dead: false };
  const dead = rows.filter(c => c[1] === "1").pop();
  return dead ? { name: dead[0], dead: true } : null;
}

/**
 * After a wait in which the attach wrapper of session `id` never showed in
 * the deck's list (the line said only "No terminal showed up"): what more
 * can be known. `look()` reads the deck's tmux with labelsArgv, `{ out }` or
 * `{ err }` with tmux's own words; `reopen()` asks the open route once more
 * and answers openPlan's plan; `wait()` waits for the pane again (waitForPane's
 * answer); `capture(pane)` is a stopped pane's last line. Answers `{ pane,
 * said, body? }` when the pane is found after all (by its label, or made by
 * the second open), `{ say }` when the deck now refuses, else `{ why }`.
 */
export async function seekUnseen({ id, look, reopen, wait, capture }) {
  const byLabel = async () => {
    const r = await Promise.resolve().then(look).catch((e) => ({ err: String(e?.message ?? e ?? "") }));
    // tmux with no session at all has no server left, and says so: that is
    // an empty list, not a fault.
    if (r?.err != null && !/no server running|error connecting/i.test(r.err)) return { err: oneLineOf(r.err) };
    const pane = labelledPane(r?.out, id, "attach");
    return pane ? { pane, said: pane.dead ? await Promise.resolve(pane).then(capture).catch(() => "") : null } : {};
  };
  const first = await byLabel();
  if (first.err != null) return { why: first.err ? `the deck's tmux did not answer: ${first.err}` : "the deck's tmux did not answer" };
  if (first.pane) return first;
  const plan = await Promise.resolve().then(reopen).catch(() => null);
  if (plan?.say) return { say: plan.say };
  if (plan?.find === "attach") {
    const w = await Promise.resolve().then(wait).catch(() => null);
    if (w?.pane) return { pane: w.pane, said: w.said ?? null, body: w.body };
    const again = await byLabel();
    if (again.pane) return again;
  }
  return { why: "the deck opened it twice and its tmux kept no terminal for it" };
}

const oneLineOf = (text) => String(text ?? "").split("\n").map(l => l.trim()).find(Boolean) ?? "";

/** The session as noPaneLine names it: "<project> (<first 8 of the id>)". */
export function sessionWhat({ project, cwd, sessionId }) {
  const folder = String(project || "").trim() || String(cwd || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "";
  const id = String(sessionId || "").slice(0, 8);
  return folder && id ? `${folder} (${id})` : folder || id;
}

/**
 * Why no tmux can be entered, in a person's words, from the list's body:
 * "tmux is not installed" only when the deck found no tmux at all.
 */
export function tmuxLine(body, g, platform) {
  switch (body?.reason) {
    case "missing": return tmuxMissingText(body?.platform ?? platform);
    case "too-old": return "The tmux found here is too old to enter sessions.";
    case "windows": return `The deck's terminal engine did not answer ${g.dash} try again.`;
    case "no-server": return `The deck's tmux has not started yet ${g.dash} open a session first.`;
    case "unread": return `The deck cannot read its tmux sessions ${g.dash} try again.`;
    case "tmux-failed": return `The deck's tmux did not answer ${g.dash} try again.`;
    default: return `The deck's tmux did not answer ${g.dash} try again.`;
  }
}

/**
 * Why no terminal showed up when the deck opened the session (its answer was
 * yes) yet its list, read until the wait ran out, named no tmux at all
 * (`reason` is the list's). Nothing can be looked for then; "no-server"
 * right after an open is also what a deck from before 4.24.7 answers when it
 * runs with LC_ALL=C.
 */
export function blindWhy(reason) {
  switch (reason) {
    case "unread": return "the deck cannot read its tmux sessions";
    case "no-server": return "the deck lists no tmux, though it just opened one";
    case "tmux-failed": return "the deck's tmux did not answer";
    default: return "the deck lists no tmux";
  }
}
