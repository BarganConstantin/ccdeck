import type { TerminalProvider } from "./terminal-api";

export interface SavedSession {
  id: string;
  provider: TerminalProvider;
  cwd: string;
  title: string;
  updatedAt: number;
  unavailable: "folder" | "profile" | null;
  /** Which profile or account holds it; only sent when there is more than one. */
  profile?: string;
}

export interface SessionHistoryPage {
  rows: SavedSession[];
  /** Where the next page starts: the position after the last row, not a count. */
  next: string | null;
  limited: boolean;
}

export async function sessionHistory(query: string, provider: TerminalProvider | "all", after: string | null, signal: AbortSignal): Promise<SessionHistoryPage> {
  const params = new URLSearchParams({ q: query, provider });
  if (after) params.set("after", after);
  const response = await fetch(`/api/session/history?${params}`, { signal });
  if (!response.ok) throw new Error("History unavailable");
  const body = await response.json();
  if (body?.ok !== true || !Array.isArray(body.rows)) throw new Error("History unavailable");
  return body;
}
