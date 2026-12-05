// What the deck's windows say to one another: the main window
// and the detached ones on one BroadcastChannel.
//
// A channel is not a connection, so a window that has closed or crashed says
// nothing. Who is there is asked, as tab-census.ts asks which tabs are
// streaming: a `who`, and every window answers `here` within a short wait.
// Messages are plain data, `v: 1` and who they are from; anything else on the
// channel is ignored, so a later version can add kinds without breaking this.
//
// A panel in a window of its own (panel-windows.ts) says the same hello, who
// and leaving, and two things more: the main window says whether it can start
// a session (`host`), and the panel window asks it to (`ask`), since a session
// opens in the main window's Workspace, never in the panel's window. Every
// message also says its page's tab token where it has one (window-role.ts),
// so a panel window and the main tab that opened it can heed only each other.
import { parsePanelAsk, type PanelAsk } from "./panel-windows";
import { TAB_TOKEN, windowId, windowTab } from "./window-role";

export const WINDOWS_CHANNEL = "ccdeck-windows";

/** How long a census waits for answers: a window busy with a terminal still
 *  answers a message in a frame or two. */
export const CENSUS_WAIT_MS = 1000;
/** How long the main window waits for a `hello` from a window that said it was
 *  unloading, before it counts it gone: a reload comes back within this. */
export const RELOAD_GRACE_MS = 3000;

export type LeaveIntent = "back" | "close" | "unload";

export type WindowMessage = { v: 1; from: string; tab?: string } & (
  | { kind: "hello" }
  | { kind: "who" }
  | { kind: "here"; to: string }
  | { kind: "claim"; sessions: string[]; at: number }
  | { kind: "leaving"; intent: LeaveIntent }
  | { kind: "focus"; to: string }
  | { kind: "host"; here: boolean; canStart: boolean }
  | { kind: "ask"; to: string; ask: PanelAsk }
);

/** What a caller says: who it is from and the version are added. */
export type Say = WindowMessage extends infer M ? (M extends WindowMessage ? Omit<M, "v" | "from" | "tab"> : never) : never;

/** A message as it came off the channel, or null when it is not one of ours.
 *  A tab token that is not one is dropped, not the message. */
export function parseMessage(data: unknown): WindowMessage | null {
  const m = parseBody(data);
  const tab = (data as { tab?: unknown } | null)?.tab;
  if (m && typeof tab === "string" && TAB_TOKEN.test(tab)) m.tab = tab;
  return m;
}

function parseBody(data: unknown): WindowMessage | null {
  const m = data as { v?: unknown; kind?: unknown; from?: unknown; to?: unknown; sessions?: unknown; intent?: unknown; at?: unknown; here?: unknown; canStart?: unknown; ask?: unknown } | null;
  if (!m || typeof m !== "object" || m.v !== 1 || typeof m.from !== "string" || !m.from) return null;
  switch (m.kind) {
    case "hello": case "who": return { v: 1, from: m.from, kind: m.kind };
    case "here": case "focus": return typeof m.to === "string" ? { v: 1, from: m.from, kind: m.kind, to: m.to } : null;
    case "claim":
      return Array.isArray(m.sessions) && m.sessions.every(s => typeof s === "string")
        ? { v: 1, from: m.from, kind: "claim", sessions: m.sessions as string[], at: typeof m.at === "number" && Number.isFinite(m.at) ? m.at : 0 } : null;
    case "leaving":
      return m.intent === "back" || m.intent === "close" || m.intent === "unload"
        ? { v: 1, from: m.from, kind: "leaving", intent: m.intent } : null;
    case "host":
      return typeof m.here === "boolean" && typeof m.canStart === "boolean"
        ? { v: 1, from: m.from, kind: "host", here: m.here, canStart: m.here && m.canStart } : null;
    case "ask": {
      const ask = parsePanelAsk(m.ask);
      return typeof m.to === "string" && ask ? { v: 1, from: m.from, kind: "ask", to: m.to, ask } : null;
    }
    default: return null;
  }
}

/** THE NEWEST CLAIM WINS. Two windows that claim one session at once (the chord
 *  pressed twice fast) each hear the other's claim; both letting go would leave
 *  it nowhere. A window lets a session go for a foreign claim only when that is
 *  newer than its own, or the same moment from the greater window id; a session
 *  it has no claim time for goes at once. */
export function claimWins(foreign: { at: number; from: string }, own: number | undefined, self: string): boolean {
  if (own === undefined) return true;
  return foreign.at > own || (foreign.at === own && foreign.from > self);
}

type Listener = (e: { data: unknown }) => void;

/** The part of a BroadcastChannel this needs, so a test can hand it a fake. */
export interface WindowChannelLike {
  postMessage(msg: unknown): void;
  addEventListener(type: "message", fn: Listener): void;
  removeEventListener(type: "message", fn: Listener): void;
  close?(): void;
}

export interface WindowBus {
  readonly id: string;
  post(say: Say): void;
  /** Hear every message from another window. */
  on(fn: (m: WindowMessage) => void): () => void;
  /** The ids of the other windows that answered within `windowMs`, of those
   *  whose answer `accept` takes (every one when it is not given). */
  census(windowMs?: number, wait?: (fn: () => void, ms: number) => unknown, accept?: (m: WindowMessage) => boolean): Promise<string[]>;
  leave(): void;
}

/** Answer every census on `channel` as `id`, and speak and listen for it.
 *  `tab`, when given, goes on everything said. */
export function joinWindows(channel: WindowChannelLike, id: string, tab: string | null = null): WindowBus {
  const envelope = tab ? { v: 1 as const, from: id, tab } : { v: 1 as const, from: id };
  const answer: Listener = e => {
    const m = parseMessage(e.data);
    if (m?.kind === "who" && m.from !== id) channel.postMessage({ ...envelope, kind: "here", to: m.from } satisfies WindowMessage);
  };
  channel.addEventListener("message", answer);
  return {
    id,
    post(say) {
      try { channel.postMessage({ ...envelope, ...say }); } catch { /* a closed channel says nothing */ }
    },
    on(fn) {
      const hear: Listener = e => {
        const m = parseMessage(e.data);
        if (m && m.from !== id) fn(m);
      };
      channel.addEventListener("message", hear);
      return () => channel.removeEventListener("message", hear);
    },
    census(windowMs = CENSUS_WAIT_MS, wait = (fn, ms) => setTimeout(fn, ms), accept = () => true) {
      return new Promise(resolve => {
        const here = new Set<string>();
        const hear: Listener = e => {
          const m = parseMessage(e.data);
          if (m?.kind === "here" && m.to === id && accept(m)) here.add(m.from);
        };
        channel.addEventListener("message", hear);
        try { channel.postMessage({ ...envelope, kind: "who" } satisfies WindowMessage); } catch { /* nobody to ask */ }
        wait(() => {
          channel.removeEventListener("message", hear);
          resolve([...here]);
        }, windowMs);
      });
    },
    leave() {
      channel.removeEventListener("message", answer);
      channel.close?.();
    },
  };
}

let shared: WindowBus | null = null;

/** This page's one bus. Where there is no BroadcastChannel it is inert: it
 *  hears nothing, and a census finds nobody. */
export function windowBus(): WindowBus {
  if (shared) return shared;
  let channel: WindowChannelLike | null = null;
  try {
    if (typeof BroadcastChannel !== "undefined") channel = new BroadcastChannel(WINDOWS_CHANNEL);
  } catch { channel = null; }
  shared = channel ? joinWindows(channel, windowId(), windowTab()) : {
    id: windowId(),
    post() {},
    on() { return () => {}; },
    census: () => Promise.resolve([]),
    leave() {},
  };
  return shared;
}

/** The suite's seam: forget the shared bus. */
export function resetWindowBusForTests(): void {
  shared?.leave();
  shared = null;
}
