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
  /** For a locked Codex row kept in another account's own folder: the name
   *  Accounts gives that account. */
  account?: string;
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

/** Why a device's History could not be read: ccdeck there is too old to answer
 *  it, or anything else (the link, the device, a refusal). */
export class HistoryUnavailable extends Error {
  readonly reason: "old" | "failed";
  constructor(reason: "old" | "failed") {
    super("History unavailable");
    this.reason = reason;
  }
}

/** One page of a device's History, read there by its own deck through the
 *  link (device-routes.mjs handleDeviceHistory), with the same search, filter
 *  and cursor as this machine's. Its rows carry the device's own session ids. */
export async function deviceHistory(deviceId: string, query: string, provider: TerminalProvider | "all", after: string | null, signal: AbortSignal): Promise<SessionHistoryPage> {
  const params = new URLSearchParams({ id: deviceId, q: query, provider });
  if (after) params.set("after", after);
  const response = await fetch(`/api/devices/history?${params}`, { signal });
  const body = response.ok ? await response.json().catch(() => null) : null;
  if (body?.type === "version_too_old") throw new HistoryUnavailable("old");
  if (body?.ok !== true || !Array.isArray(body.rows)) throw new HistoryUnavailable("failed");
  return { rows: body.rows, next: typeof body.next === "string" ? body.next : null, limited: body.limited === true };
}
