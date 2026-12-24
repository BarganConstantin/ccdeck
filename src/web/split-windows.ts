// The Workspace's panes moving between windows, decided here
// without React, a window or a store, so the suite can walk every claim, dock
// and detach.
//
// MOVE, NEVER COPY. A session is on screen in one window at a time: a window
// that is handed one removes its tab from its own split and nothing more. The
// session itself runs on; no function here ends one.
import type { StageTarget } from "./stage-shell";
import {
  MAX_TABS, emptyPaneTabs, heldId, isShellId, isTab, paneCount, paneHeld, paneIds, paneTabs, removePane, sameTab, shellFromStored, singleSplit,
  targetOfHeld, withFocusedTarget,
  type SplitState,
} from "./workspace-split";

const EMPTY: StageTarget = { kind: "empty" };

type Movable = Extract<StageTarget, { kind: "session" | "launch" }>;

/** A tab another window can show: a session this deck's board knows by id, a
 *  session of another machine (the new window opens it through the same device
 *  link, from the facts kept for it: remote-panes.ts), or a plain terminal (it
 *  re-attaches there by its key). A launch of an agent that has not become a
 *  session, and a saved session still to be resumed, stay where they are. */
export function isMovable(t: StageTarget): t is Movable {
  if (t.kind === "launch") return heldId(t) !== null;
  return t.kind === "session" && !t.history;
}

/** The pane's tabs when every one of them can move to another window, else
 *  null (and none at all is null too). */
export function movableTabs(s: SplitState, paneId: string, focusedTarget: StageTarget | null): Movable[] | null {
  if (!paneIds(s.root).includes(paneId)) return null;
  const tabs = paneTabs(s, paneId, paneId === s.focused ? focusedTarget : null);
  if (tabs.length === 0 || !tabs.every(isMovable)) return null;
  return tabs as Movable[];
}

/** `s` without the tabs of `ids` (held ids: sessions and plain terminals), and
 *  the ones it let go. A pane left with
 *  no tab closes (the last pane empties instead); one that showed a session
 *  that left shows its neighbour. What the pane in focus shows is written back
 *  first, so the caller reads the new shown target off the result. */
export function removeSessions(s: SplitState, ids: Iterable<string>, focusedTarget: StageTarget | null): { state: SplitState; removed: string[] } {
  const drop = new Set(ids);
  const base = focusedTarget ? withFocusedTarget(s, focusedTarget) : s;
  let out = base;
  const removed = new Set<string>();
  for (const id of paneIds(base.root)) {
    const held = paneTabs(out, id, null);
    const goes = (t: StageTarget) => { const h = heldId(t); return h !== null && drop.has(h); };
    const keep = held.filter(t => !goes(t));
    if (keep.length === held.length) continue;
    for (const t of held) if (goes(t)) removed.add(heldId(t)!);
    if (keep.length === 0) {
      out = paneCount(out) > 1 ? removePane(out, id) : emptyPaneTabs(out, id);
      continue;
    }
    const shown = out.targets[id];
    const gone = !!shown && isTab(shown) && goes(shown);
    const at = held.findIndex(t => sameTab(t, shown));
    const shows = gone ? keep[Math.min(Math.max(at, 0), keep.length - 1)]! : shown ?? EMPTY;
    out = { ...out, targets: { ...out.targets, [id]: shows }, tabs: { ...out.tabs, [id]: keep } };
  }
  return { state: removed.size ? out : s, removed: [...removed] };
}

/** `ids` (held ids) as tabs at the end of the focused pane, at most MAX_TABS in
 *  all. The ones that do not fit are `overflow` (they stay in the rail only), and
 *  one a pane holds already is neither. A focused pane that showed nothing
 *  shows the first one added. */
export function addSessionsAsTabs(s: SplitState, ids: readonly string[], focusedTarget: StageTarget | null): { state: SplitState; added: string[]; overflow: string[]; shows: StageTarget | null } {
  const base = focusedTarget ? withFocusedTarget(s, focusedTarget) : s;
  const pane = base.focused;
  const held = paneTabs(base, pane, null);
  const have = new Set(paneHeld(base, null));
  const fresh = [...new Set(ids)].filter(id => !have.has(id) && (!isShellId(id) || shellFromStored(id) !== null));
  const free = Math.max(0, MAX_TABS - held.length);
  const added = fresh.slice(0, free);
  const overflow = fresh.slice(free);
  if (added.length === 0) return { state: s, added, overflow, shows: null };
  const tabs = [...held, ...added.map((id): StageTarget => targetOfHeld(id)!)];
  const shown = base.targets[pane];
  const shows = shown && isTab(shown) ? null : tabs[held.length]!;
  const state = { ...base, targets: shows ? { ...base.targets, [pane]: shows } : base.targets, tabs: { ...base.tabs, [pane]: tabs } };
  return { state, added, overflow, shows };
}

/** A detached window's first arrangement: one pane holding `tabs`, showing
 *  `shown` (else the first). */
export function detachedSplit(tabs: readonly StageTarget[], shown?: StageTarget | null): SplitState {
  const one = singleSplit("p0");
  const on = shown && tabs.some(t => sameTab(t, shown)) ? shown : tabs[0] ?? EMPTY;
  return { ...one, targets: { p0: on }, tabs: { p0: tabs } };
}

/** The sessions and plain terminals an arrangement shows, for the claim a
 *  window posts. */
export function claimedSessions(s: SplitState, focusedTarget: StageTarget | null): string[] {
  return paneHeld(s, focusedTarget);
}
