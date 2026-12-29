// What takes the places when the deck cannot start another session (CCD-42).
//
// A session host caps its live sessions and outlives the deck, so the sessions
// of earlier runs take places too. When a start is refused `full`, the stage
// lists them: the Claude and Codex sessions the deck started that run in the
// host (terminal-api.ts listSessions), and the plain terminals that are live
// (listShells). Each row has the name the board already gives the session, its
// agent, its folder and what the board says it is doing, and an End.
//
// WHAT ENDING ASKS. A session that is working, waiting for an answer (a
// permission or a question), or that the board does not know, is ended only
// after a question: ending it loses a turn, an answer, or work nobody can see.
// An idle one is ended at once. A plain terminal is ended as it is everywhere
// else (shell-list-rows.ts endListedShell), with no question. "End idle
// sessions" ends the idle ones together, offered for two or more.
//
// Pure, so the suite calls it as it is: the component (components/terminal/
// FullSessions.tsx) only draws and presses.
import type { HostedSession, StartedShell } from "./terminal-api";

/** What the board says a session is doing, in the words the rows use. The
 *  board's `idle` and `ready` (nothing asked of it yet) are one: idle. A
 *  session the board does not have, or has as ended, is `unknown`. */
export type FullState = "working" | "waiting" | "idle" | "unknown";

/** What the board knows of one session: its name as every list says it, and
 *  what it is doing. */
export interface FullFact { name: string; state: FullState }

export interface FullRow {
  /** Stable for the row: the name `end` takes. */
  id: string;
  kind: "agent" | "terminal";
  /** The name `/api/terminal/end` takes. */
  end: string;
  /** The row's own name: the board's, else the folder's last segment. */
  name: string;
  /** "claude", "codex", an attach's own value as it came; empty for a terminal. */
  agent: string;
  cwd: string;
  /** Null for a plain terminal: it has no state the board follows. */
  state: FullState | null;
}

/** The folder's last name, either separator, trailing ones ignored. */
export function folderLast(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1]! : path;
}

/**
 * The rows, in the order drawn: the agent sessions as the host listed them
 * (newest first), then the plain terminals that run. `facts` is the board's
 * word for a conversation id; `shellName` names a terminal as the Sessions
 * list does.
 */
export function fullRows(
  sessions: readonly HostedSession[],
  shells: readonly StartedShell[],
  facts: ((sessionId: string) => FullFact | null) | undefined,
  shellName: (shell: StartedShell) => string,
): FullRow[] {
  const rows: FullRow[] = [];
  for (const s of sessions) {
    const fact = s.sessionId ? facts?.(s.sessionId) ?? null : null;
    rows.push({
      id: s.name, kind: "agent", end: s.name,
      name: fact?.name || folderLast(s.cwd) || s.agent, agent: s.agent, cwd: s.cwd,
      state: fact?.state ?? "unknown",
    });
  }
  for (const sh of shells) {
    if (!sh.live) continue;
    rows.push({ id: sh.name, kind: "terminal", end: sh.name, name: shellName(sh), agent: "", cwd: sh.cwd, state: null });
  }
  return rows;
}

/** Whether ending this row asks first: any agent session that is not idle. */
export const asksBeforeEnd = (row: FullRow): boolean => row.kind === "agent" && row.state !== "idle";

/** The agent sessions that are idle by the board: never working, never
 *  waiting, never unknown. */
export const idleRows = (rows: readonly FullRow[]): FullRow[] => rows.filter(r => r.kind === "agent" && r.state === "idle");

/** "End idle sessions (N)" is offered for two or more. */
export const BULK_MIN = 2;
