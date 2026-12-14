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
