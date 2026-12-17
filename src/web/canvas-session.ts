import type { AgentNodeData } from "./types";
import { afterClears, clearPath } from "./cleared-session";

/** Grouping is a view concern: never change a Codex thread's sessionId. */
export function canvasSessions(agents: Iterable<AgentNodeData>): Map<string, string> {
  const rows = [...agents], byId = new Map(rows.map(a => [a.id, a]));
  const groups = new Map<string, string>();
  for (const row of rows) groups.set(row.id, conversationOf(row, byId).sessionId);
  return groups;
}

/** Native terminals belong to the main conversation. Child threads retain
 * their own IDs in the graph and tools, including when a saved pane names one.
 * A Claude session a /clear left behind names the session its terminal went
 * on as (cleared-session.ts), so Term and Chat show one conversation. */
export function terminalSessionId(agents: ReadonlyMap<string, AgentNodeData>, id: string): string {
  const row = agents.get(id) ?? [...agents.values()].find(a => a.sessionId === id);
  return row ? afterClears(agents, conversationOf(row, agents).sessionId) : id;
}

/**
 * The sessions the board keeps for the Workspace tabs holding `ids`, whatever
 * the caps say (board-sweeps.ts): each held session, the conversation it
 * belongs to, and every session a /clear took its terminal on to. A tab names
 * itself from the session terminalSessionId finds; once the sweep had let that
 * one go, the tab fell back to the first eight characters of its id. A window
 * of its own met it within a second of opening, as it hears the day's whole
 * history at once.
 */
export function tabKeeps(agents: ReadonlyMap<string, AgentNodeData>, ids: Iterable<string>): Set<string> {
  const keep = new Set<string>();
  for (const id of ids) {
    keep.add(id);
    const row = agents.get(id) ?? [...agents.values()].find(a => a.sessionId === id);
    if (!row) continue;
    for (const sid of clearPath(agents, conversationOf(row, agents).sessionId)) keep.add(sid);
  }
  return keep;
}

function conversationOf(row: AgentNodeData, agents: ReadonlyMap<string, AgentNodeData>): AgentNodeData {
  let current = row;
  const seen = new Set<string>();
  while (current.provider === "codex" && current.parentId) {
    if (seen.has(current.id)) return row;
    seen.add(current.id);
    const parent = agents.get(current.parentId);
    if (!parent || parent.provider !== "codex") break;
    current = parent;
  }
  return current;
}
