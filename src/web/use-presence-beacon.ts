// Saying whether somebody is actually looking at this deck.
//
// Lifted out of App.tsx's `Inner` unchanged, and it is the cleanest thing in
// there: one effect with an empty dependency list, no state, no refs, nothing
// read from the component and nothing handed back. It had no business being
// inside a five-thousand-line component and nothing depended on it being there.
import { useEffect } from "react";

import { isDetachedWindow } from "./window-role";
import { onPageReturn, returnQueued, RETURN_ORDER } from "./page-return";
import { newTabId, PRESENCE_BEAT_MS, presenceShouldSend, tabLooking } from "./presence";

/**
 * The server updates the deck on its own while nobody is looking at it
 * (auto-update.mjs), and only a page can say whether somebody is. So each tab
 * says so on every focus change, and again every PRESENCE_BEAT_MS while it
 * holds focus, because the claim expires on the server rather than being
 * trusted forever. A tab that closes takes its claim back on the way out;
 * one that cannot is forgotten when its last beat runs out.
 */
export function usePresenceBeacon(): void {
  useEffect(() => {
    // A detached window is the same deck on another screen: the
    // main window says whether somebody is looking.
    if (isDetachedWindow()) return;
    const tab = newTabId();
    let last: boolean | null = null;
    const say = (looking: boolean) => {
      fetch("/api/presence", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tab, looking }),
        // keepalive, so the goodbye sent from `pagehide` still leaves.
        keepalive: true,
      }).catch(() => {});
    };
    const tick = () => {
      const looking = tabLooking(document);
      if (presenceShouldSend(last, looking)) say(looking);
      last = looking;
    };
    const bye = () => {
      if (last) say(false);
      last = false;
    };
    tick();
    // A beat that lands while the return's tick waits in line leaves it to that tick.
    const iv = window.setInterval(() => { if (!returnQueued(tick)) tick(); }, PRESENCE_BEAT_MS);
    // Leaving is told at once; coming back goes in line with the page's other
    // returns, and only there, so a return says so once.
    const left = () => { if (document.visibilityState === "hidden") tick(); };
    window.addEventListener("blur", tick);
    document.addEventListener("visibilitychange", left);
    const unreturn = onPageReturn(tick, { order: RETURN_ORDER.presence });
    window.addEventListener("pagehide", bye);
    return () => {
      window.clearInterval(iv);
      unreturn();
      window.removeEventListener("blur", tick);
      document.removeEventListener("visibilitychange", left);
      window.removeEventListener("pagehide", bye);
      bye();
    };
  }, []);
}
