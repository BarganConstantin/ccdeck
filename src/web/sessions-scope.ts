// Which machine's sessions the Sessions list shows: all of them, this one, or
// one device saved over SSH.
//
// The list mixes this machine's rows with the rows read from every saved
// device. That is the right default, since one place says what needs you; but
// someone working "as if on that device" wants only its rows, and this
// machine's alone is just as useful. So the list can be narrowed to one scope.
// It is a view of the list and nothing else: no session moves, and the
// Board, quick open and the panes keep reaching every session.
//
// A DEVICE'S SCOPE IS ITS ID, kept as "device:<id>" so no device can be named
// "all" or "local" by accident. A scope naming a device that is no longer saved
// is "all": the list never comes up empty because of a device that was removed.
//
// STORED under one agent-dag.* key, as the list's other view choices are
// (list-collapsed.ts). A store that is missing, blocked or holds anything else
// reads as "all", which is the list as it was.
import { readStored, writeStored } from "./storage";

export const SESSIONS_SCOPE_KEY = "agent-dag.sessionsScope";

export type SessionsScope = "all" | "local" | `device:${string}`;

const DEVICE = "device:";

export const deviceScope = (id: string): SessionsScope => `${DEVICE}${id}`;

/** The device a scope names, or null for "all" and "local". */
export const scopeDevice = (scope: SessionsScope): string | null =>
  scope.startsWith(DEVICE) ? scope.slice(DEVICE.length) : null;

/** The stored scope as it was left, or "all". Whether its device still exists
 *  is resolveScope's to say once the devices are known. */
export function loadScope(): SessionsScope {
  const raw = readStored(SESSIONS_SCOPE_KEY);
  if (raw === "local") return "local";
  if (raw && raw.startsWith(DEVICE) && raw.length > DEVICE.length) return raw as SessionsScope;
  return "all";
}

export function saveScope(scope: SessionsScope): void {
  writeStored(SESSIONS_SCOPE_KEY, scope);
}

/** The scope the list draws: a device scope whose device is gone is "all". */
export function resolveScope(stored: SessionsScope, devices: readonly { id: string }[]): SessionsScope {
  const id = scopeDevice(stored);
  return id !== null && !devices.some(d => d.id === id) ? "all" : stored;
}

/** Whether a row belongs to the scope. A remote row carries its device; this
 *  machine's rows never do. */
export function rowInScope(row: { device?: { id: string } }, scope: SessionsScope): boolean {
  if (scope === "all") return true;
  if (scope === "local") return !row.device;
  return row.device?.id === scopeDevice(scope);
}
