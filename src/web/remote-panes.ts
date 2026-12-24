// A session on another machine, in a Workspace pane like one of this
// machine's: its tab, its split, its place in the arrangement, reopened after a
// reload. The pane knows it by its Sessions list row id (`remote:<device
// id>:<session id>`, device-groups.ts), which no local session id can equal,
// and asks the deck for its terminal through the device's SSH connection
// (POST /api/devices/workspace) instead of this machine's engine.
//
// WHAT A PANE NEEDS TO SAY ABOUT IT, from the devices store while the device
// is read, and otherwise from what was last seen of it in this browser: a
// pane restored after a reload is drawn before the device has answered, and
// opening it needs the session's provider. A per-viewer convenience, kept
// small; without storage a restored pane names the session by its id.
import { parseRemoteRowId, remoteRowId, type RemoteSession } from "./device-groups";
import type { SavedSession } from "./session-history";
import { distinctIdTail } from "./session-id-tail";
import { sameWords } from "./rail-row-copy";
import { SEP } from "./cluster-header";
import { readStored, writeStored } from "./storage";
import { devicesStore } from "./use-devices";

export interface RemotePaneFacts {
  deviceId: string;
  sessionId: string;
  device: string;
  provider: "claude" | "codex";
  name: string;
  cwd: string;
  model: string | null;
  state: "waiting" | "working" | "idle" | "ended" | null;
}

const SEEN_KEY = "agent-dag.remotePanes";
const MAX_SEEN = 24;
type Seen = Pick<RemotePaneFacts, "device" | "provider" | "name" | "cwd">;
let seen: Map<string, Seen> | null = null;

function loadSeen(): Map<string, Seen> {
  if (seen) return seen;
  seen = new Map();
  try {
    const raw = JSON.parse(readStored(SEEN_KEY) ?? "[]") as unknown;
    if (Array.isArray(raw)) {
      for (const entry of raw.slice(-MAX_SEEN)) {
        if (!Array.isArray(entry) || typeof entry[0] !== "string" || !entry[1] || typeof entry[1] !== "object") continue;
        const v = entry[1] as Record<string, unknown>;
        if ((v.provider !== "claude" && v.provider !== "codex") || typeof v.device !== "string" || typeof v.name !== "string") continue;
        seen.set(entry[0], { device: v.device.slice(0, 64), provider: v.provider, name: v.name.slice(0, 256), cwd: typeof v.cwd === "string" ? v.cwd.slice(0, 4096) : "" });
      }
    }
  } catch { /* not what was written: nothing remembered */ }
  return seen;
}

/** How much of a task follows a shared title in a tab before it is cut
 *  (stage-board.ts STAGE_TASK_CHARS). */
const TAB_TASK_CHARS = 32;
const cutTask = (task: string) =>
  task.length > TAB_TASK_CHARS ? `${task.slice(0, TAB_TASK_CHARS - 1).trimEnd()}…` : task;

/**
 * A remote session's tab name, by the rule a local one's has (stageNameOf):
 * its name, else its folder; two sessions of one title are told apart by their
 * task, and only when those read alike too by the tail of the id. The id is
 * the name only of a session that has neither a name, a folder nor a task.
 */
export function remotePaneName(row: RemoteSession, peers: readonly RemoteSession[]): string {
  const folder = row.project ?? row.cwd?.split(/[\\/]+/).filter(Boolean).pop() ?? null;
  const title = row.name ?? folder;
  if (!title) return row.task ? cutTask(row.task) : row.id.slice(0, 8);
  const titleOf = (r: RemoteSession) => r.name ?? r.project ?? r.cwd?.split(/[\\/]+/).filter(Boolean).pop() ?? null;
  const twins = peers.filter(r => r.id !== row.id && r.state !== "ended" && sameWords(titleOf(r) ?? "", title));
  if (!twins.length) return title;
  const task = cutTask(row.task ?? "");
  const alike = twins.filter(r => sameWords(cutTask(r.task ?? ""), task));
  if (task && !alike.length) return `${title}${SEP}${task}`;
  return `${title}${SEP}${distinctIdTail(row.id, alike.map(r => r.id))}`;
}

/** A saved session of a device's History as the pane that resumes it on that
 *  device: its remote row id, with the names a remote pane is drawn with kept
 *  for it (stage-board.ts), so the tab says the session and the device. */
export function deviceSavedSession(device: { id: string; name: string }, row: SavedSession): SavedSession {
  const id = remoteRowId(`${device.id}:${row.id}`);
  if (row.provider === "claude" || row.provider === "codex") rememberRemotePane(id, { device: device.name, provider: row.provider, name: row.title, cwd: row.cwd });
  return { ...row, id };
}

/** Keep what a pane needs to reopen `rowId` after a reload. */
export function rememberRemotePane(rowId: string, facts: Seen): void {
  if (!parseRemoteRowId(rowId)) return;
  const all = loadSeen();
  all.delete(rowId);
  all.set(rowId, { device: facts.device.slice(0, 64), provider: facts.provider, name: facts.name.slice(0, 256), cwd: facts.cwd.slice(0, 4096) });
  while (all.size > MAX_SEEN) all.delete(all.keys().next().value!);
  writeStored(SEEN_KEY, JSON.stringify([...all]));
}

/** Keep what is known of `rowId` now, so a pane a drop or ⇧↵ opens for it is
 *  reopened after a reload as one a press opens (openRemotePane). Nothing is
 *  kept for an id that is not a remote row or that no device has shown. */
export function keepRemotePane(rowId: string): void {
  const facts = remotePaneFacts(rowId);
  if (facts) rememberRemotePane(rowId, { device: facts.device, provider: facts.provider, name: facts.name, cwd: facts.cwd });
}

/** Everything a pane says about the remote session `rowId`: live from the
 *  devices store while its device is read, else as last seen here; null
 *  when neither knows it. */
export function remotePaneFacts(rowId: string): RemotePaneFacts | null {
  const ids = parseRemoteRowId(rowId);
  if (!ids) return null;
  const snapshot = devicesStore().getSnapshot();
  const device = snapshot.devices.find(d => d.id === ids.deviceId);
  const row = snapshot.sessions[ids.deviceId]?.rows.find(r => r.id === ids.sessionId);
  if (device && row && (row.provider === "claude" || row.provider === "codex")) {
    return {
      ...ids, device: device.name, provider: row.provider, name: remotePaneName(row, snapshot.sessions[ids.deviceId]?.rows ?? []),
      cwd: row.cwd ?? "", model: row.model, state: row.state,
    };
  }
  // A miss reads the store again: another window of this deck (one a pane was
  // moved from) may have kept the session after this page first read it.
  let kept = loadSeen().get(rowId);
  if (!kept) {
    const before = loadSeen();
    seen = null;
    const fresh = loadSeen();
    for (const [id, v] of before) if (!fresh.has(id)) fresh.set(id, v);
    kept = fresh.get(rowId);
  }
  if (!kept) return null;
  return { ...ids, device: device?.name ?? kept.device, provider: kept.provider, name: kept.name, cwd: kept.cwd, model: null, state: null };
}
