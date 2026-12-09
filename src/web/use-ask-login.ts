// "Ask {deck} to log in": the press on an expired shared login, and what it
// said back. The server decides and enforces — ten minutes per deck and
// account, and every other condition (lan-login-ask.mjs) — so this only sends,
// words the answer, and keeps the button still until the server would let it
// go again.
import { useCallback, useRef, useState } from "react";
import type { AskDeck } from "./account-lan";

export type AskSaid =
  | { kind: "sending" }
  | { kind: "sent" | "recent" | "off" | "failed"; names: string[]; until: number };

/** What one deck answered to the request, for the words. */
type One = { name: string; out: "sent" | "recent" | "off" | "failed"; until: number };

const worst: Array<One["out"]> = ["sent", "recent", "off", "failed"];

/** The outcome of asking every deck, as one sentence's worth: the decks that
 *  took it, else the decks that were asked a moment ago, else those that are
 *  not accepting, else the ones that could not be reached. */
export function sumUp(ones: readonly One[]): Exclude<AskSaid, { kind: "sending" }> {
  for (const kind of worst) {
    const hit = ones.filter(o => o.out === kind);
    if (hit.length) return { kind, names: hit.map(o => o.name), until: Math.max(...hit.map(o => o.until)) };
  }
  return { kind: "failed", names: [], until: 0 };
}

export function useAskLogin(onAsked?: () => void) {
  const [said, setSaid] = useState<ReadonlyMap<string, AskSaid>>(() => new Map());
  const busy = useRef(new Set<string>());
  const put = (key: string, v: AskSaid | null) => setSaid(prev => {
    const next = new Map(prev);
    if (v) next.set(key, v); else next.delete(key);
    return next;
  });

  const ask = useCallback(async (key: string, decks: readonly AskDeck[]) => {
    if (busy.current.has(key) || !decks.length) return;
    busy.current.add(key);
    put(key, { kind: "sending" });
    const ones = await Promise.all(decks.map(async (d): Promise<One> => {
      try {
        const res = await fetch("/api/lan/peer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "ask-login", fp: d.fp, key }),
        });
        const out = await res.json().catch(() => null);
        const until = typeof out?.retryAt === "number" ? out.retryAt : 0;
        if (out?.ok === true && out.delivered === true) return { name: d.name, out: "sent", until };
        if (out?.ok === true && out.why === "off") return { name: d.name, out: "off", until };
        if (out?.ok === true && out.why === "limit") return { name: d.name, out: "recent", until };
        if (out?.ok === true) return { name: d.name, out: "failed", until };
        if (out?.reason === "cooldown") return { name: d.name, out: "recent", until };
        return { name: d.name, out: "failed", until: 0 };
      } catch {
        return { name: d.name, out: "failed", until: 0 };
      }
    }));
    busy.current.delete(key);
    put(key, sumUp(ones));
    onAsked?.();
  }, [onAsked]);

  /** What to say for `key` at `now`: nothing once the server's pause is over
   *  (or at once after a failure, which asks again). */
  const saidFor = (key: string, now = Date.now()): AskSaid | null => {
    const v = said.get(key);
    if (!v || v.kind === "sending") return v ?? null;
    if (v.kind === "failed") return v;
    return v.until > now || v.until === 0 ? v : null;
  };
  return { ask, saidFor };
}
