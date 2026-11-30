// A terminal connection opened for one alert answer (alert-answer.ts), for a
// session no pane shows. It is the pane's own session controller on an
// element nobody sees: the same attach, the same screen, the same checked
// keys, and no pane, tab or focus of the reader's touched. Closed as soon as
// the answer has gone; a session that cannot be attached to this way (not
// running in the deck's terminal, read only, a connection refused) is simply
// not reached, and the alert says so.
import { createTerminalSession, DEFAULT_DEPS, STAGE_FONT_SIZE, TERMINAL_FONT_TOKEN, subjectKey, type StageSubject } from "./use-terminal-session";
import type { SessionRef } from "./terminal-api";
import { paletteReader, type Palette } from "./palette";
import { terminalTheme } from "./terminal-palette";
import type { OpenedLink } from "./alert-answer";
import { terminalSessionId } from "./canvas-session";
import type { AgentNodeData } from "./types";

/** How long the session is given to attach. */
export const LINK_ATTACH_MS = 8000;
const SIZE = { cols: 100, rows: 30 };

export interface LinkOptions {
  palette: Palette;
  /** The deck runs sessions on Windows' session host. */
  windows?: boolean;
}

/** A hidden attach to `ref`, or null when it does not go live in time. */
export function openHiddenLink(ref: SessionRef, o: LinkOptions): Promise<OpenedLink | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  const subject: StageSubject = { kind: "session", ref };
  const key = subjectKey(subject);
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.setAttribute("inert", "");
  host.style.cssText = "position:fixed;left:-10000px;top:0;width:800px;height:480px;overflow:hidden;visibility:hidden;pointer-events:none";
  document.body.appendChild(host);
  let live = false;
  let dead = false;
  let settle: (opened: OpenedLink | null) => void = () => {};
  let made: OpenedLink | null = null;
  const ctl = createTerminalSession({ ...DEFAULT_DEPS }, {
    onChange: snap => {
      live = snap.subject === key && snap.phase.kind === "live" && !snap.phase.readOnly;
      if (live && made) settle(made);
      else if (snap.subject === key && (snap.phase.kind === "error" || snap.phase.kind === "ended" || snap.phase.kind === "not-attachable")) { dead = true; settle(null); }
    },
  }, { windows: o.windows === true });
  const close = () => {
    ctl.dispose();
    host.remove();
  };
  const opened: OpenedLink = made = {
    link: {
      readScreen: () => (live ? ctl.readScreen(key) : null),
      sendAsk: steps => ctl.sendAsk(steps, key),
    },
    close,
  };
  return new Promise<OpenedLink | null>(resolve => {
    let done = false;
    const timer = setTimeout(() => settle(null), LINK_ATTACH_MS);
    settle = result => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!result || dead) close();
      resolve(result && !dead ? result : null);
    };
    const read = paletteReader(o.palette);
    ctl.resize(SIZE.cols, SIZE.rows, true);
    ctl.setTheme(terminalTheme(read, "--sunken"));
    ctl.mount(host, { theme: terminalTheme(read, "--sunken"), fontFamily: read(TERMINAL_FONT_TOKEN).trim() || "monospace", fontSize: STAGE_FONT_SIZE });
    ctl.show(subject);
  });
}

/** A hidden attach to the session `sessionId` is on the board as: the one its
 *  pane would show (a /clear moves it on), Claude's only, since the deck
 *  answers no other provider's prompt from an alert. */
export function hiddenLinkFor(agents: ReadonlyMap<string, AgentNodeData>, sessionId: string, o: LinkOptions): Promise<OpenedLink | null> {
  const id = terminalSessionId(agents, sessionId);
  const agent = agents.get(id) ?? agents.get(sessionId);
  if (!agent || (agent.provider ?? "claude") !== "claude") return Promise.resolve(null);
  return openHiddenLink({ sessionId: id, provider: "claude", cwd: agent.cwd ?? "" }, o);
}
