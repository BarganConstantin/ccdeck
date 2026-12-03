// What the tab says while the deck is not on screen: a title and a favicon
// that name the sessions waiting on you and running, and whether the stream is
// alive. The rule lives in ambient.ts, where it can be tested; this is the DOM
// write the rule is not allowed to own.
//
// Moved out of App.tsx unchanged.
import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { ambientSignal, FAVICON_FALLBACK_HREF, FAVICON_HREF, type AmbientIcon, type AmbientSignal } from "./ambient";
import { runningSessionCount, type BlockedSession } from "./ambient-counts";
import type { GraphState } from "./reducer";
import { isDetachedWindow } from "./window-role";
import { holdTabIcons, tabIconHref, TAB_ICON_HREFS } from "./tab-icons";

export function useTabAmbient({ stateRef, waitingSessions, live }: {
  stateRef: MutableRefObject<GraphState>;
  /** The sessions blocked on you, as App.tsx counts them for the chip too. */
  waitingSessions: BlockedSession[];
  /** Whether the event stream is connected. */
  live: boolean;
}): void {
  const runningSessions = useMemo(
    () => runningSessionCount(stateRef.current.agents.values()),
    [stateRef.current, stateRef.current.revision],
  );
  // The tab strip — the only surface of this deck that is on screen while the
  // deck is not. The rule lives in ambient.ts, where it can be tested; this is
  // the DOM write the rule is not allowed to own.
  //
  // Comparing before writing is not defensive tidiness. This runs on the SSE
  // path and `running` churns under a title that is standing still: every
  // subagent that spawns or finishes moves it while the tab still says plain
  // ccdeck and still wears the syncing mark. Assigning `document.title` rewrites
  // the <title> node and hands the browser a fresh tab label whether or not the
  // string changed, and a fresh icon href is an icon to fetch and rasterise
  // again. Both cost nothing on the frames where nothing moved, which is nearly
  // all of them.
  const ambientRef = useRef<AmbientSignal | null>(null);
  // Every state's icon, fetched while the deck answers and held in the page,
  // so the offline mark does not have to come from the server that just went
  // away — see tab-icons.ts. Asked again on each reconnect, which costs nothing
  // once they are held.
  useEffect(() => {
    if (live) void holdTabIcons(TAB_ICON_HREFS);
  }, [live]);
  useEffect(() => {
    // A detached window (internal #207) is titled for its focused session instead (use-windows.ts).
    if (isDetachedWindow()) return;
    const next = ambientSignal({ waiting: waitingSessions.length, running: runningSessions, connected: live });
    const prev = ambientRef.current;
    ambientRef.current = next;
    if (prev?.title !== next.title) document.title = next.title;
    if (prev?.icon !== next.icon) showTabIcon(next.icon);
  }, [waitingSessions.length, runningSessions, live]);
}

/** The tab's icon put on `icon`'s mark. The hook's write, and the error
 *  boundary's: a crash takes the hook down with the tree it lives in, and the
 *  tab must not go on wearing the last mark it was given. */
export function showTabIcon(icon: AmbientIcon): void {
  // Mutating href on the existing <link>, not swapping the node. Chrome,
  // Firefox and Safari all re-read the attribute; the replace-the-whole-
  // element dance is a workaround for browsers none of them still are, and
  // it costs a fresh fetch of the icon every time. If some browser in the
  // matrix is ever found ignoring this, THAT is the moment to adopt the
  // heavier version — not before.
  //
  // Both of index.html's icon links, each asked for by what tells it apart
  // — the SVG by its type, the fallback by its size — because both are
  // `rel="icon"` and querySelector returns the first match. The fallback
  // is what a browser without SVG favicons shows, so it changes too.
  const svg = document.querySelector<HTMLLinkElement>('link[rel="icon"][type="image/svg+xml"]');
  //
  // Through the copy held in the page once there is one (tab-icons.ts), so the
  // offline mark never has to come from a deck that has stopped answering.
  if (svg) svg.href = tabIconHref(FAVICON_HREF[icon]);
  const fallback = document.querySelector<HTMLLinkElement>('link[rel="icon"][sizes="32x32"]');
  if (fallback) fallback.href = tabIconHref(FAVICON_FALLBACK_HREF[icon]);
}
