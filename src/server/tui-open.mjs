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
//      answers; neither route says its name (findOpened).
//
// The words are the GUI's: terminal-target.mjs describeTarget's labels and the
// routes' own 409 sentences.

/** `ccdeck-att-<first 8 of the id>`: the name the deck gives a background session's wrapper (terminal-sessions.mjs deckSessionName). */
export const attNameOf = (sessionId) => `ccdeck-att-${String(sessionId ?? "").slice(0, 8).toLowerCase()}`;

/** The one line for "the deck truly found no tmux". */
export const TMUX_MISSING = "tmux is not available here.";

const STILL_ELSEWHERE = (g) => `It is running in its own terminal ${g.dash} quit it there, then open it here.`;

/**
 * What to do with the open route's answer `{ status, body }`:
 *   { find: "agent" | "attach" }   look for the deck session in the list
 *   { adopt: true }                reopen it, then look
 *   { say: text }                  one line, and stop
 */
export function openPlan(answer, { g }) {
  // The deck's terminal routes are not there while Command Panel is off: the
  // same 404 as a path that never was.
  if (answer?.status === 404) return { say: `Opening sessions needs Command Panel on ${g.dash} turn it on in the desktop app's Settings, under Experimental.` };
  const body = answer?.body && typeof answer.body === "object" ? answer.body : {};
  const target = body.target && typeof body.target === "object" ? body.target : null;
  const label = typeof target?.label === "string" ? target.label : "";
  if (target?.kind === "gone") {
    // An ended session whose last frame the deck still holds answers ok too;
    // either way it is reopened, not attached to.
    return target.adoptable === true ? { adopt: true } : { say: label || "That session has ended and cannot be reopened here." };
  }
  if (body.ok === true && target?.kind === "A") return { find: "agent" };
  if (body.ok === true && target?.kind === "D") return { find: "attach" };
  // The deck found no tmux at all: the one case that says so.
  if (target?.kind === "unsupported" && target.reason === "missing") return { say: TMUX_MISSING };
  if (target?.kind === "C") return { say: STILL_ELSEWHERE(g) };
  if (target?.kind === "B") return { say: "It runs in your own tmux, not the deck's " + g.dash + " attach to it there." };
  if (target) return { say: label || "That session cannot be opened here." };
  return { say: String(body.error ?? body.detail ?? body.reason ?? "That session cannot be opened here.") };
}

/** The deck's answer to adopt, as the line to say, or "" when it went through. */
export function adoptRefusal(answer) {
  const body = answer?.body && typeof answer.body === "object" ? answer.body : {};
  if (answer?.ok && body.ok !== false) return "";
  if (body.code === "folder-missing" || body.code === "folder-unreachable") return "Project folder unavailable";
  if (body.code === "folder-denied") return "The deck may not open that project folder.";
  const said = String(body.error ?? body.detail ?? body.code ?? "That session could not be reopened.");
  // The adopt route's own words for a missing tmux.
  return /tmux/i.test(said) && /not installed|not found|missing/i.test(said) ? TMUX_MISSING : said;
}

/**
 * The deck session of `ref` in `/api/tui/sessions`' body, or null: the live
 * one of its provider that carries its id (`via: "agent"`), or its attach
 * wrapper by name (`via: "attach"`).
 */
export function findOpened(body, ref, via) {
  const sessions = Array.isArray(body?.sessions) ? body.sessions : [];
  const id = String(ref.sessionId ?? "").toLowerCase();
  if (via === "attach") {
    const name = attNameOf(id);
    return sessions.find(d => d && !d.dead && d.name === name)?.name ?? null;
  }
  return sessions.find(d => d && !d.dead && d.kind !== "attach" && d.agent === ref.provider && String(d.sessionId ?? "").toLowerCase() === id)?.name ?? null;
}

/**
 * Why no tmux can be entered, in a person's words, from the list's body:
 * "tmux is not available here" only when the deck found no tmux at all.
 */
export function tmuxLine(body, g) {
  switch (body?.reason) {
    case "missing": return "tmux is not available here.";
    case "too-old": return "The tmux found here is too old to enter sessions.";
    case "windows": return "Entering sessions is not on Windows yet.";
    case "no-server": return `The deck's tmux has not started yet ${g.dash} open a session first.`;
    case "tmux-failed": return `The deck's tmux did not answer ${g.dash} try again.`;
    default: return `The deck's tmux did not answer ${g.dash} try again.`;
  }
}
