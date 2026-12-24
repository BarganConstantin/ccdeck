// The saved SSH devices and their sessions, read for the Sessions list.
//
// The list of devices (GET /api/devices) is cheap, it asks nothing of the
// machines: it is read only while the list is drawn and the tab is seen, every
// 15 s, every 5 s while a device is connecting, and once more when the tab
// comes back. A device's sessions (GET /api/devices/sessions) cost an SSH
// command each (one channel on the kept connection), read every 15 s (30 s on
// Windows, which opens a connection for every read).
//
// EVERY SAVED DEVICE IS READ, ON ITS OWN. A remote session that needs you must
// reach the list's Needs you without anybody opening, connecting or watching
// its device first, so a device is asked as soon as the list is drawn, whether
// or not it is connected yet: the read itself connects it. Three kinds are
// left alone until a person acts —
//   · one a person disconnected (link.paused): until Connect;
//   · one whose last answer needs a person (NEEDS_SETUP: a host key to check,
//     a password, ccdeck missing or too old there, a Tailscale approval):
//     until Connect or Retry;
//   · one whose read just failed that way, here (the reader is `stopped`).
// An unreachable device is asked again after 5 s, then 10, 20, 40… up to two
// minutes, so a sleeping laptop costs one SSH attempt every two minutes. One
// read per device at a time; hiding the tab aborts it.
//
// One store for the page, so a device added, removed or disconnected in the
// Devices dialog shows in the list the moment the dialog says `refresh()`.
//
// INSTALL AND START ARE PRESSES, carried out here so the list and the dialog
// show the same thing while they run (`settingUp`), from the moment of the
// press: the deck's own `link.busy` says it too, but only once its list is
// read again. Neither is ever asked for on the store's own initiative.
import { useEffect, useSyncExternalStore } from "react";
import { NEEDS_SETUP, type DeviceInfo, type DeviceSessions, type RemoteSession } from "./device-groups";
import { onPageReturn, RETURN_ORDER } from "./page-return";

export const LIST_MS = 15_000;
export const LIST_CONNECTING_MS = 5_000;
export const READ_MS = 15_000;
export const READ_SLOW_MS = 30_000;
export const BACKOFF_FIRST_MS = 5_000;
export const BACKOFF_MAX_MS = 120_000;
/** How long a read of a device that was unreachable runs before the list is asked too. */
export const PEEK_MS = 3_000;

export interface DevicesState {
  /** Whether the device list has been read at least once. */
  loaded: boolean;
  devices: readonly DeviceInfo[];
  sessions: Readonly<Record<string, DeviceSessions | undefined>>;
  /** The device ids a read is running for. */
  reading: readonly string[];
  /** The devices a press on Install or Start is setting up now, from this page. */
  settingUp: Readonly<Record<string, "installing" | "starting">>;
  /** The last Install or Start that did not bring a device up, until the next press. */
  setUpFailed: Readonly<Record<string, SetUpReply>>;
}

export type SetUpReply = {
  ok?: boolean;
  type?: string;
  error?: string;
  detail?: string;
};

type Reply = {
  ok?: boolean;
  type?: string;
  error?: string;
  devices?: DeviceInfo[];
  sessions?: RemoteSession[];
  remoteNow?: number | null;
};

export interface DevicesEnv {
  fetch: (url: string, init: { signal?: AbortSignal; cache?: "no-store"; method?: "POST"; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
  hidden: () => boolean;
  /** A platform where every read opens a connection (Windows). */
  slow: boolean;
}

const EMPTY: DevicesState = { loaded: false, devices: [], sessions: {}, reading: [], settingUp: {}, setUpFailed: {} };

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
  /** Started by a press on Connect or Retry: kept even while the device's
   *  record still says it was paused or needed setup, until the list catches up. */
  manual: boolean;
}

export function createDevicesStore(overrides: Partial<DevicesEnv> = {}) {
  const env: DevicesEnv = { ...browserEnv(), ...overrides };
  const listeners = new Set<() => void>();
  const readers = new Map<string, Reader>();
  let state = EMPTY;
  let active = false;
  let holders = 0;
  let listTimer: unknown = null;
  let listController: AbortController | null = null;
  // A name just kept on a device, until a read that began after it says the
  // same: a read already on its way carries the name from before.
  const renames = new Map<string, { name: string | null; at: number }>();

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
    const connecting = state.devices.some(device => device.link.state === "connecting" || device.link.busy)
      || Object.keys(state.settingUp).length > 0;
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

  /** Whether the page asks a device on its own: not one a person
   *  disconnected, nor one whose last answer waits for a person. */
  const automatic = (device: DeviceInfo) => !device.link.paused && !(device.link.last && NEEDS_SETUP.has(device.link.last));

  /** Keep a reader for every device the page asks on its own and none for the
   *  others, except one that is in the middle of a press on Connect. */
  function sync() {
    const wanted = new Set(state.devices.filter(automatic).map(d => d.id));
    const known = new Set(state.devices.map(d => d.id));
    let changed = false;
    for (const [id, reader] of [...readers]) {
      if (!known.has(id) || (!wanted.has(id) && !reader.controller && !reader.manual)) { release(id); changed = true; }
    }
    for (const id of wanted) {
      if (!active || readers.has(id)) continue;
      readers.set(id, { timer: null, controller: null, failures: 0, stopped: false, manual: false });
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
    const began = Date.now();
    setReading();
    // A device that was unreachable and answers again may be started by the
    // deck on its own (a read that takes long): ask the list once soon, so
    // the line says "starting" while it runs, not only after.
    const peek = reader.failures > 0 ? env.setTimer(() => { void readList(); }, PEEK_MS) : null;
    const reply = await ask(`/sessions?${new URLSearchParams({ id })}`, controller.signal);
    if (peek != null) env.clearTimer(peek);
    if (readers.get(id) !== reader || reader.controller !== controller) return;
    reader.controller = null;
    let delay: number | null;
    if (reply?.ok && Array.isArray(reply.sessions)) {
      reader.failures = 0;
      reader.stopped = false;
      reader.manual = false;
      delay = interval();
      const rows = reply.sessions.map(row => {
        const kept = renames.get(`${id}:${row.id}`);
        if (!kept) return row;
        if (kept.at < began) { renames.delete(`${id}:${row.id}`); return row; }
        return { ...row, name: kept.name };
      });
      set({ sessions: { ...state.sessions, [id]: { rows, remoteNow: reply.remoteNow ?? null, error: null } } });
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

    /** A session on `deviceId` was named there (null: its name cleared): show
     *  it at once, and read the device again. */
    renamed(deviceId: string, sessionId: string, name: string | null) {
      renames.set(`${deviceId}:${sessionId}`, { name, at: Date.now() });
      const read_ = state.sessions[deviceId];
      if (read_) {
        set({ sessions: { ...state.sessions, [deviceId]: { ...read_, rows: read_.rows.map(r => (r.id === sessionId ? { ...r, name } : r)) } } });
      }
      const reader = readers.get(deviceId);
      if (reader && !reader.controller) void read(deviceId);
    },

    /** A press on Connect or Retry: asks the device now, whatever stopped
     *  the reads before (a Disconnect, an answer that needed a person). */
    connect(id: string) {
      if (!active) return Promise.resolve();
      release(id);
      readers.set(id, { timer: null, controller: null, failures: 0, stopped: false, manual: true });
      return read(id);
    },

    /** A press on Install or Start: the deck sets ccdeck up on the device
     *  and reads it. The answer is the caller's to word when it did not come
     *  up; when it did, the device is read again as after Connect. */
    async setUp(id: string, verb: "install" | "start"): Promise<SetUpReply> {
      if (state.settingUp[id]) return { ok: false, type: "busy" };
      const { [id]: _before, ...earlier } = state.setUpFailed;
      set({ settingUp: { ...state.settingUp, [id]: verb === "install" ? "installing" : "starting" }, setUpFailed: earlier });
      let reply: SetUpReply;
      try {
        const response = await env.fetch(`/api/devices/${verb}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }),
        });
        const body = await response.json() as SetUpReply;
        reply = response.ok ? body : { ok: false, error: body.error };
      } catch {
        reply = { ok: false, type: "unreachable" };
      }
      const { [id]: _done, ...rest } = state.settingUp;
      set({ settingUp: rest, ...(reply.ok ? {} : { setUpFailed: { ...state.setUpFailed, [id]: reply } }) });
      if (reply.ok) void this.connect(id);
      void this.refresh();
      return reply;
    },

    /** One more reader of the devices (the list, the top bar): active while
     *  any is. The returned function lets this one go. */
    retain() {
      holders += 1;
      this.setActive(true);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        holders -= 1;
        if (holders === 0) this.setActive(false);
      };
    },

    stop() {
      holders = 0;
      this.setActive(false);
      listeners.clear();
      renames.clear();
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

/** One wake per store, so every reader of it hands the page's return the same
 *  function and the store is read once when the window comes back. */
const wakers = new WeakMap<DevicesStore, () => void>();
function wakerOf(store: DevicesStore): () => void {
  let wake = wakers.get(store);
  if (!wake) { wake = () => store.wake(); wakers.set(store, wake); }
  return wake;
}

/** The devices and their sessions while `active` (the list is drawn). */
export function useDevices(active: boolean): DevicesState {
  const store = devicesStore();
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, serverSnapshot);
  useEffect(() => (active ? store.retain() : undefined), [store, active]);
  useEffect(() => {
    if (!active) return;
    return onPageReturn(wakerOf(store), { order: RETURN_ORDER.devices });
  }, [store, active]);
  return state;
}
