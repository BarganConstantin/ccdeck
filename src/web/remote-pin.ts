// The pin of a session that runs on another device (list-pinned.ts says what a
// pin is; this is what is particular to a remote row).
//
// THE PIN ID is the row's own list id, `remote:<device id>:<session id>`
// (device-groups.ts remoteRowId): a prefix no local session id and no terminal
// (`shell:`) id has, and one that names the device, so the same session id on
// two machines is two pins. `isRemotePinId` is the strict shape; the deck keeps
// the same rule (list-marks.mjs isRemotePin), so a malformed id is never pinned
// and never stored.
//
// A REMOTE PIN OUTLIVES ITS ROW. The device can be asleep, unreachable, or
// have ended the session from its side, and the pin stays until Unpin (a board
// Clear never touches it). To draw the row without the device, a small
// snapshot of it is kept beside the pin (agent-dag.listPinnedRemote, synced
// through the deck like the pins): its name, device, tool and last known state,
// refreshed whenever the live row is seen. The snapshot is read back as
// untrusted data: each string is length-capped, a field of another shape makes
// the whole snapshot unusable, and an unusable snapshot draws no row (the pin
// itself stays).
import type { Row } from "./components/SessionList";
import { deviceStatus, type DeviceInfo, type DeviceSessions } from "./device-groups";
import type { MessageKey } from "./i18n";
import type { Provider } from "./types";

export const REMOTE_PIN_PREFIX = "remote:";
export const LIST_PINNED_REMOTE_KEY = "agent-dag.listPinnedRemote";

/** The caps: a snapshot is a few hundred bytes. */
export const REMOTE_PIN_ID_MAX = 300;
export const SNAPSHOT_NAME_MAX = 200;
export const SNAPSHOT_DEVICE_ID_MAX = 64;
export const SNAPSHOT_DEVICE_NAME_MAX = 100;

const PIN_ID = /^remote:[A-Za-z0-9_-]{1,64}:[^\s]{1,200}$/;
/** `remote:<device id>:<session id>`, strictly: no blanks, no empty part. */
export const isRemotePinId = (id: unknown): id is string =>
  typeof id === "string" && id.length <= REMOTE_PIN_ID_MAX && PIN_ID.test(id);

export type SnapshotState = "working" | "waiting" | "done";

export interface RemotePinSnapshot {
  name: string;
  folder?: string;
  provider?: Provider;
  state: SnapshotState;
  device: { id: string; name: string };
}

const isText = (v: unknown, max: number): v is string => typeof v === "string" && v !== "" && v.length <= max;

/** The snapshot `value` holds, or null: anything of another shape, a string
 *  over its cap or a field that is not known is not a snapshot. */
export function cleanSnapshot(value: unknown): RemotePinSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const device = v.device as Record<string, unknown> | null | undefined;
  if (!device || typeof device !== "object" || !isText(device.id, SNAPSHOT_DEVICE_ID_MAX) || !isText(device.name, SNAPSHOT_DEVICE_NAME_MAX)) return null;
  if (!isText(v.name, SNAPSHOT_NAME_MAX)) return null;
  if (v.state !== "working" && v.state !== "waiting" && v.state !== "done") return null;
  if (v.folder !== undefined && !isText(v.folder, SNAPSHOT_NAME_MAX)) return null;
  if (v.provider !== undefined && v.provider !== "claude" && v.provider !== "codex") return null;
  return {
    name: v.name, state: v.state,
    ...(v.folder !== undefined ? { folder: v.folder as string } : null),
    ...(v.provider !== undefined ? { provider: v.provider as Provider } : null),
    device: { id: device.id as string, name: device.name as string },
  };
}

const cut = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max));

/** The snapshot of a live remote row, always within the caps; null for a row
 *  that is not a pinnable remote one. */
export function snapshotOf(row: Row): RemotePinSnapshot | null {
  if (!row.device || !isRemotePinId(row.sessionId) || !row.label || !row.device.id || !row.device.name) return null;
  const waiting = row.waiting && row.waiting.kind !== "idle";
  return {
    name: cut(row.label, SNAPSHOT_NAME_MAX),
    ...(row.folder ? { folder: cut(row.folder, SNAPSHOT_NAME_MAX) } : null),
    ...(row.provider ? { provider: row.provider } : null),
    state: waiting ? "waiting" : row.state === "active" ? "working" : "done",
    device: { id: cut(row.device.id, SNAPSHOT_DEVICE_ID_MAX), name: cut(row.device.name, SNAPSHOT_DEVICE_NAME_MAX) },
  };
}

/** The row drawn for a pin whose session is not listed now. It is drawn as a
 *  finished, quiet row whatever it last did: what it was doing is not known
 *  any more, and a spinner on a device that is away would say it is. */
export function offlineRowOf(id: string, snap: RemotePinSnapshot, now: number): Row {
  const row: Row = {
    sessionId: id,
    ...(snap.provider ? { provider: snap.provider } : null),
    label: snap.name,
    state: "done",
    waiting: null,
    toolCount: 0,
    cost: 0,
    startedAt: now,
    lastActivity: now,
    plan: null,
    planTitle: "",
    device: snap.device,
    remoteId: id.slice(REMOTE_PIN_PREFIX.length + snap.device.id.length + 1),
  };
  if (snap.folder) row.folder = snap.folder;
  return row;
}

export const sameSnapshot = (a: RemotePinSnapshot | undefined, b: RemotePinSnapshot): boolean => !!a && JSON.stringify(a) === JSON.stringify(b);

/** What a pinned row whose device does not list its session says where the
 *  clock would be, and why the row is dimmed:
 *  - "connecting": nothing is known yet: the page has not read the device list
 *    (its first seconds), the deck is reaching the device, or the device is
 *    connected and has not listed its sessions yet;
 *  - "ended": the device is connected and has listed its sessions, and this
 *    one is not among them: it ended there;
 *  - "offline": the device is away, cannot be read, or is gone from Devices.
 *  The connection words are the Devices dialog's own (deviceStatus). */
export type AwayWord = "connecting" | "ended" | "offline";

export function awayWord(loaded: boolean, device: DeviceInfo | undefined, read: DeviceSessions | undefined): AwayWord {
  if (!loaded) return "connecting";
  if (!device) return "offline";
  const { status } = deviceStatus(device.link);
  if (status === "connecting" || status === "setting-up") return "connecting";
  if (status !== "connected") return "offline";
  if (!read) return "connecting";
  return read.error ? "offline" : "ended";
}

export const AWAY_WORD_KEY: Readonly<Record<AwayWord, MessageKey>> = {
  connecting: "board.devices.connecting",
  ended: "board.devices.sessionEnded",
  offline: "board.devices.offline",
};
