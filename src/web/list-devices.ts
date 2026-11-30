// Which devices of the Sessions list are open, kept across reloads, as the
// groups shut in list-collapsed.ts are: one agent-dag.* key in this browser.
//
// A device's group starts shut, because opening it reads its sessions over SSH,
// so what is stored is the devices a person OPENED, by id. This device starts
// open, so what is stored for it is whether it was shut. Nothing stored, a
// blocked store or anything unreadable is the defaults.
import { readStored, writeStored } from "./storage";

export const LIST_DEVICES_KEY = "agent-dag.listDevices";

export interface DevicesOpen {
  /** The ids of the devices a person opened. */
  open: ReadonlySet<string>;
  /** This device's own group, shut by a person. */
  localShut: boolean;
}

export const NONE_OPEN: DevicesOpen = { open: new Set(), localShut: false };

export function loadDevicesOpen(): DevicesOpen {
  const raw = readStored(LIST_DEVICES_KEY);
  if (!raw) return NONE_OPEN;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return NONE_OPEN;
    const { open, localShut } = value as { open?: unknown; localShut?: unknown };
    return {
      open: new Set(Array.isArray(open) ? open.filter((id): id is string => typeof id === "string" && id.length <= 64) : []),
      localShut: localShut === true,
    };
  } catch { return NONE_OPEN; }
}

export function saveDevicesOpen(state: DevicesOpen): void {
  writeStored(LIST_DEVICES_KEY, JSON.stringify({ open: [...state.open].sort(), localShut: state.localShut }));
}

/** `state` with a device opened or shut: the SAME object when nothing changes. */
export function withDeviceOpen(state: DevicesOpen, id: string, on: boolean): DevicesOpen {
  if (state.open.has(id) === on) return state;
  const open = new Set(state.open);
  if (on) open.add(id); else open.delete(id);
  return { ...state, open };
}

export function withLocalShut(state: DevicesOpen, shut: boolean): DevicesOpen {
  return state.localShut === shut ? state : { ...state, localShut: shut };
}
