// The saved SSH devices and their sessions, read for the Sessions list.
//
// The list of devices (GET /api/devices) is cheap, it asks nothing of the
// machines: it is read only while the list is drawn and the tab is seen, every
// 15 s, every 5 s while a device is connecting, and once more when the tab
// comes back. A device's sessions (GET /api/devices/sessions) cost an SSH
// command each, so they are read only for a device that is OPEN in the list and
// already CONNECTED, every 15 s (30 s on Windows, which opens a connection for
// every read). An unreachable device is asked again after 5 s, then 10, 20 and
// 30; any other answer that says a person has to act stops the reading until
// they press Connect. One read per device at a time; collapsing the device or
// hiding the tab aborts it.
//
// NOTHING CONNECTS ON ITS OWN. A device that is offline stays offline until
// someone presses Connect (`connect`), on load and after a failure alike.
//
// One store for the page, so a device added, removed or disconnected in the
// Devices dialog shows in the list the moment the dialog says `refresh()`.
import { useEffect, useSyncExternalStore } from "react";
import type { DeviceInfo, DeviceSessions, RemoteSession } from "./device-groups";

export const LIST_MS = 15_000;
export const LIST_CONNECTING_MS = 5_000;
export const READ_MS = 15_000;
export const READ_SLOW_MS = 30_000;
export const BACKOFF_FIRST_MS = 5_000;
export const BACKOFF_MAX_MS = 30_000;

export interface DevicesState {
  /** Whether the device list has been read at least once. */
  loaded: boolean;
  devices: readonly DeviceInfo[];
  sessions: Readonly<Record<string, DeviceSessions | undefined>>;
  /** The device ids a read is running for. */
  reading: readonly string[];
}

type Reply = {
  ok?: boolean;
  type?: string;
  error?: string;
  devices?: DeviceInfo[];
  sessions?: RemoteSession[];
  remoteNow?: number | null;
};

export interface DevicesEnv {
  fetch: (url: string, init: { signal: AbortSignal; cache: "no-store" }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
  hidden: () => boolean;
  /** A platform where every read opens a connection (Windows). */
  slow: boolean;
}

const EMPTY: DevicesState = { loaded: false, devices: [], sessions: {}, reading: [] };

const browserEnv = (): DevicesEnv => ({
  fetch: (url, init) => fetch(url, init),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
  hidden: () => typeof document !== "undefined" && document.hidden,
  slow: typeof navigator !== "undefined" && /win/i.test(navigator.platform ?? ""),
});

interface Reader {
  timer: unknown;
  controller: AbortController | null;
  failures: number;
  /** An answer that needs a person: no more reads until Connect. */
  stopped: boolean;
}

export function createDevicesStore(overrides: Partial<DevicesEnv> = {}) {
  const env: DevicesEnv = { ...browserEnv(), ...overrides };
  const listeners = new Set<() => void>();
  const readers = new Map<string, Reader>();
  let state = EMPTY;
  let active = false;
  let expanded: ReadonlySet<string> = new Set();
  let listTimer: unknown = null;
  let listController: AbortController | null = null;

  function set(next: Partial<DevicesState>) {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }
  const setReading = () => set({ reading: [...readers].filter(([, r]) => r.controller).map(([id]) => id) });

  async function ask(path: string, signal: AbortSignal): Promise<Reply | null> {
    try {
      const response = await env.fetch(`/api/devices${path}`, { signal, cache: "no-store" });
      const reply = await response.json() as Reply;
      return response.ok ? reply : { ok: false, error: reply.error };
    } catch {
      return signal.aborted ? null : { ok: false, type: "unreachable" };
    }
  }

  function scheduleList() {
    env.clearTimer(listTimer);
    listTimer = null;
    if (!active) return;
    const connecting = state.devices.some(device => device.link.state === "connecting");
    listTimer = env.setTimer(() => { listTimer = null; void readList(); }, connecting ? LIST_CONNECTING_MS : LIST_MS);
  }

  async function readList(): Promise<void> {
    if (!active || env.hidden() || listController) return;
    const controller = new AbortController();
    listController = controller;
    const reply = await ask("", controller.signal);
    if (listController !== controller) return;
    listController = null;
    if (reply?.ok && Array.isArray(reply.devices)) {
      const known = new Set(reply.devices.map(device => device.id));
      const sessions = Object.fromEntries(Object.entries(state.sessions).filter(([id]) => known.has(id)));
      set({ loaded: true, devices: reply.devices, sessions });
      sync();
    }
    scheduleList();
  }

  const interval = () => (env.slow ? READ_SLOW_MS : READ_MS);

  function release(id: string) {
    const reader = readers.get(id);
    if (!reader) return;
    env.clearTimer(reader.timer);
    reader.controller?.abort();
    readers.delete(id);
  }

  /** Keep a reader for every open, connected device and none for the others,
   *  except one that is in the middle of a press on Connect. */
  function sync() {
    const connected = new Set(state.devices.filter(d => d.link.state === "connected").map(d => d.id));
    let changed = false;
    for (const id of [...readers.keys()]) {
      if (!expanded.has(id) || (!connected.has(id) && !readers.get(id)!.controller)) { release(id); changed = true; }
    }
    for (const id of expanded) {
      if (!active || !connected.has(id)) continue;
      const reader = readers.get(id);
      if (reader) continue;
      readers.set(id, { timer: null, controller: null, failures: 0, stopped: false });
      changed = true;
      void read(id);
    }
    if (changed) setReading();
  }

  async function read(id: string): Promise<void> {
    const reader = readers.get(id);
    if (!reader || reader.controller || env.hidden()) return;
    env.clearTimer(reader.timer);
    reader.timer = null;
    const controller = new AbortController();
    reader.controller = controller;
    setReading();
    const reply = await ask(`/sessions?${new URLSearchParams({ id })}`, controller.signal);
    if (readers.get(id) !== reader || reader.controller !== controller) return;
    reader.controller = null;
    let delay: number | null;
    if (reply?.ok && Array.isArray(reply.sessions)) {
      reader.failures = 0;
      reader.stopped = false;
      delay = interval();
      set({ sessions: { ...state.sessions, [id]: { rows: reply.sessions, remoteNow: reply.remoteNow ?? null, error: null } } });
    } else {
      const type = reply?.type ?? reply?.error ?? "failed";
      const previous = state.sessions[id];
      set({ sessions: { ...state.sessions, [id]: { rows: previous?.rows ?? [], remoteNow: previous?.remoteNow ?? null, error: type } } });
      if (type === "unreachable") {
        reader.failures += 1;
        delay = Math.min(BACKOFF_FIRST_MS * 2 ** (reader.failures - 1), BACKOFF_MAX_MS);
      } else {
        reader.stopped = true;
        delay = null;
      }
    }
    setReading();
    if (delay != null && active) reader.timer = env.setTimer(() => { reader.timer = null; void read(id); }, delay);
    // The link's own state moved with that read: ask the list too.
    void readList();
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    /** The list is drawn and the tab seen (true), or not (false: everything in flight is aborted). */
    setActive(next: boolean) {
      if (next === active) return;
      active = next;
      if (active) void readList();
      else {
        env.clearTimer(listTimer);
        listTimer = null;
        listController?.abort();
        listController = null;
        for (const id of [...readers.keys()]) release(id);
        setReading();
      }
    },

    /** The devices open in the list. */
    setExpanded(ids: ReadonlySet<string>) {
      expanded = ids;
      if (active) sync();
    },

    /** The tab is seen again, or the window has focus: read what paused. */
    wake() {
      if (!active || env.hidden()) return;
      void readList();
      for (const [id, reader] of readers) if (!reader.timer && !reader.controller && !reader.stopped) void read(id);
    },

    /** Read the device list now: a device was added, removed or disconnected. */
    refresh() {
      env.clearTimer(listTimer);
      listTimer = null;
      listController?.abort();
      listController = null;
      return readList();
    },

    /** A press on Connect or Retry: the one way an offline device is asked. */
    connect(id: string) {
      if (!active) return Promise.resolve();
      release(id);
      readers.set(id, { timer: null, controller: null, failures: 0, stopped: false });
      return read(id);
    },

    stop() {
      this.setActive(false);
      listeners.clear();
      state = EMPTY;
    },
  };
}

export type DevicesStore = ReturnType<typeof createDevicesStore>;

let shared: DevicesStore | null = null;
/** The page's one store. */
export function devicesStore(): DevicesStore {
  return (shared ??= createDevicesStore());
}

const serverSnapshot = () => EMPTY;

/** The devices and their sessions while `active` (the list is drawn); `expanded`
 *  are the device ids open in it. */
export function useDevices(active: boolean, expanded: ReadonlySet<string>): DevicesState {
  const store = devicesStore();
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, serverSnapshot);
  useEffect(() => {
    store.setActive(active);
    return () => store.setActive(false);
  }, [store, active]);
  useEffect(() => { store.setExpanded(expanded); }, [store, expanded]);
  useEffect(() => {
    if (!active) return;
    const wake = () => store.wake();
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [store, active]);
  return state;
}
