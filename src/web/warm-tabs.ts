// Tabs that stay connected (Workspace panes).
//
// A pane holds a stage for each tab it has shown lately, not one for the
// pane: the tab on show and the ones switched away from stay mounted, hidden
// and attached, so coming back draws the terminal as it was, with no
// reconnect and no reseed. A socket nobody looks at is a tmux client, so the
// number is capped: the tabs shown least recently let go of theirs, and
// showing one of those again attaches it cold, as every switch once did.

/** The most stages a pane keeps mounted, the one on show among them. */
export const WARM_TABS = 3;

/**
 * The tab keys a pane keeps mounted after `active` came on show, most recently
 * shown first. `kept` is what it kept before; `live` the keys of the tabs the
 * pane still has (a closed tab is let go at once). Pure: the same inputs give
 * the same answer, so a render that runs twice changes nothing.
 */
export function warmKeys(kept: readonly string[], active: string, live: readonly string[], cap = WARM_TABS): string[] {
  const rest = kept.filter(k => k !== active && live.includes(k));
  return [active, ...rest].slice(0, Math.max(1, cap));
}

/**
 * A focus request is the shell's answer to a press that asked for the keys,
 * and means something only on the render it arrives in. A tab that comes on
 * show later would see the pane's last request, long answered, as a new one
 * and take the keys from wherever they went since (the tab strip, for one).
 * This remembers, per pane, the request that was already there when the tab
 * changed and hides it from the stage until a new one is made.
 */
export interface RequestMemory { tab: string | null; request: number | string | null; stale: number | string | null }

export const freshMemory = (): RequestMemory => ({ tab: null, request: null, stale: null });

/** The request the tab on show may answer; updates `mem` as it goes (idempotent for one render). */
export function requestFor(mem: RequestMemory, tab: string, request: number | string | null): number | string | null {
  if (mem.tab !== null && tab !== mem.tab) mem.stale = request != null && request === mem.request ? request : null;
  else if (request !== mem.request) mem.stale = null;
  mem.tab = tab;
  mem.request = request;
  return request != null && request === mem.stale ? null : request;
}

// ── Letting go when the deck is full ────────────────────────────────────────
//
// The deck keeps at most 16 terminal sockets for all its windows (the server's
// MAX_TERMINALS, and the engine's), and a window with eight panes holds eight
// on show before any warm tab behind them. A hidden tab nobody can see or close must never be what
// fills the deck, so a stage on show that is refused for room ("busy") asks
// for one to be let go: first from its own window, then from any other window
// of this origin, and attaches again once, by itself. A stage away never asks.

/** How long a release waits for the socket of the stage it let go to close. */
export const RELEASE_WAIT_MS = 500;
/** How long a window waits for another to answer a request. */
export const PEER_WAIT_MS = 1000;
export const RELEASE_CHANNEL = "ccdeck-warm-release";

export interface AwayStage {
  /** Lets this stage go: it is taken out of its pane's warm list and unmounted, which closes its socket. */
  release(): void;
}

interface ChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", fn: (e: { data: unknown }) => void): void;
  close?(): void;
}

export interface WarmRegistryOptions {
  channel?: (name: string) => ChannelLike | null;
  now?: () => number;
  releaseWaitMs?: number;
  peerWaitMs?: number;
}

type Entry = { stage: AwayStage; since: number; gone: Promise<void>; done: () => void; releasing?: boolean };

export interface WarmRegistry {
  /** A stage that is away, from now on until the returned function is called (it came on show, or unmounted). */
  register(stage: AwayStage): () => void;
  /** Lets go of the least recently shown away stage of this window; true when there was one. Resolves once its socket closed, or after a moment. */
  releaseOldest(): Promise<boolean>;
  /** A stage on show was refused for room: free one here, else in another window. True when something was let go. */
  freeRoom(): Promise<boolean>;
  count(): number;
}

export function createWarmRegistry(opts: WarmRegistryOptions = {}): WarmRegistry {
  const now = opts.now ?? Date.now;
  const releaseWait = opts.releaseWaitMs ?? RELEASE_WAIT_MS;
  const peerWait = opts.peerWaitMs ?? PEER_WAIT_MS;
  const away = new Map<AwayStage, Entry>();
  let channel: ChannelLike | null | undefined;
  const waiting = new Map<string, () => void>();
  let seq = 0;
  const me = `${now()}-${Math.random().toString(36).slice(2)}`;

  const open = (): ChannelLike | null => {
    if (channel !== undefined) return channel;
    try {
      channel = opts.channel ? opts.channel(RELEASE_CHANNEL)
        : typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(RELEASE_CHANNEL) : null;
    } catch { channel = null; }
    channel?.addEventListener("message", e => {
      const m = e.data as { type?: string; id?: string; from?: string } | null;
      if (!m || typeof m !== "object") return;
      if (m.type === "request" && m.from !== me && m.id) {
        // Only an away stage is ever let go for a peer: a stage on show is not in the registry.
        if (away.size === 0) return;
        void releaseOldest().then(did => { if (did) channel?.postMessage({ type: "released", id: m.id, from: me }); });
      } else if (m.type === "released" && m.id) {
        waiting.get(m.id)?.();
      }
    });
    return channel;
  };

  const releaseOldest = async (): Promise<boolean> => {
    let oldest: Entry | null = null;
    // One that is already on its way out is not let go twice: several stages
    // refused at once each free a stage of their own.
    for (const e of away.values()) if (!e.releasing && (!oldest || e.since < oldest.since)) oldest = e;
    if (!oldest) return false;
    const entry = oldest;
    entry.releasing = true;
    entry.stage.release();
    await Promise.race([entry.gone, new Promise<void>(r => setTimeout(r, releaseWait))]);
    return true;
  };

  const askPeers = (): Promise<boolean> => {
    const ch = open();
    if (!ch) return Promise.resolve(false);
    const id = `${me}:${++seq}`;
    return new Promise<boolean>(resolve => {
      const finish = (v: boolean) => { clearTimeout(timer); waiting.delete(id); resolve(v); };
      const timer = setTimeout(() => finish(false), peerWait);
      waiting.set(id, () => finish(true));
      ch.postMessage({ type: "request", id, from: me });
    });
  };

  return {
    register(stage) {
      open();
      let done = () => {};
      const gone = new Promise<void>(r => { done = r; });
      away.set(stage, { stage, since: now(), gone, done });
      return () => { const e = away.get(stage); away.delete(stage); e?.done(); };
    },
    releaseOldest,
    async freeRoom() {
      if (await releaseOldest()) return true;
      return askPeers();
    },
    count: () => away.size,
  };
}

/** This window's registry. */
export const warmRegistry: WarmRegistry = createWarmRegistry();
