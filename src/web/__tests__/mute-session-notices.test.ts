// "Mute notifications" for one session: a session whose alerts the user
// silenced raises no chime, no tab notification (blocked or finished), no
// closed-deck desktop notification and no tab count, while the board still
// shows its real state. Each rule is a pure function with the mute as a
// parameter, so this runs in bare node.
import { describe, it, expect, vi } from "vitest";
import { noticesFor } from "../notify";
import { finishedNoticesFor, finishedTurns } from "../notify-finished";
import { chimeFor } from "../sound";
import { unmutedBlocked, type BlockedSession } from "../ambient-counts";
import { muteLabel, mutedFrom, withMuted, MUTED_MAX } from "../muted-sessions";
import type { AgentNodeData } from "../types";
// @ts-expect-error — plain .mjs server module, no types
import { DEFAULTS, MUTED_MAX as SERVER_MAX, normalise, normaliseMuted, pagePatch, publicPrefs } from "../../server/deck-prefs.mjs";
import { createBlockNotifier, isMuted } from "../../server/block-notify.mjs";

const blocked = (id: string): BlockedSession => ({
  id, label: id, waiting: { kind: "permission", message: "Claude needs your permission", since: 1_000 },
});
const MUTED = new Set(["B"]);

describe("the mutedSessions preference", () => {
  it("defaults to none, and a page may write it", () => {
    expect(DEFAULTS.mutedSessions).toEqual([]);
    expect(normalise({}).mutedSessions).toEqual([]);
    expect(pagePatch({ mutedSessions: ["a"], report: { installId: "x" } })).toEqual({ mutedSessions: ["a"] });
    expect(publicPrefs({ mutedSessions: ["a"] }).mutedSessions).toEqual(["a"]);
  });

  it("keeps strings only, once each, in order", () => {
    expect(normaliseMuted(["a", "b", "a", 3, null, "", {}, ["c"], "c"])).toEqual(["a", "b", "c"]);
    expect(normaliseMuted("a")).toEqual([]);
    expect(normaliseMuted(undefined)).toEqual([]);
    expect(normalise({ mutedSessions: ["x", "x"] }).mutedSessions).toEqual(["x"]);
  });

  it("cuts an id that is too long and a list past 500", () => {
    expect(normaliseMuted(["a".repeat(201), "ok"])).toEqual(["ok"]);
    const many = Array.from({ length: 800 }, (_, i) => `s${i}`);
    const kept = normaliseMuted(many);
    expect(kept).toHaveLength(500);
    expect(kept).toHaveLength(SERVER_MAX);
    expect(kept[0]).toBe("s0");
  });
});

describe("the page's list", () => {
  it("adds and removes one id, and keeps the newest past the cap", () => {
    expect(withMuted(["a"], "b", true)).toEqual(["a", "b"]);
    expect(withMuted(["a", "b"], "a", true)).toEqual(["b", "a"]);
    expect(withMuted(["a", "b"], "a", false)).toEqual(["b"]);
    const full = Array.from({ length: MUTED_MAX }, (_, i) => `s${i}`);
    const next = withMuted(full, "new", true);
    expect(next).toHaveLength(MUTED_MAX);
    expect(next.at(-1)).toBe("new");
    expect(next).not.toContain("s0");
  });

  it("reads the list off a prefs answer", () => {
    expect(mutedFrom({ prefs: { mutedSessions: ["a", 1, "b"] } })).toEqual(["a", "b"]);
    expect(mutedFrom({ prefs: {} })).toBeNull();
    expect(mutedFrom(null)).toBeNull();
  });

  it("words the menu row as the action it does", () => {
    expect(muteLabel(false)).toBe("Mute notifications");
    expect(muteLabel(true)).toBe("Unmute notifications");
  });
});

describe("the tab's notifications", () => {
  it("skips a muted blocked session and still raises the others", () => {
    const out = noticesFor([blocked("A"), blocked("B")], new Set(), false, true, MUTED);
    expect(out.map(n => n.sessionId)).toEqual(["A"]);
    // Nothing muted, as every older caller means it.
    expect(noticesFor([blocked("A"), blocked("B")], new Set(), false).map(n => n.sessionId)).toEqual(["A", "B"]);
  });

  it("skips a muted finished turn", () => {
    const root = (id: string) => ({
      id, sessionId: id, label: id, cwdBasename: id, kind: "root", state: "done", startedAt: 1_000, endedAt: 5_000,
      prompts: [{ at: 2_000, text: "Fix it" }], toolCount: 3, tools: [], childCount: 0,
    }) as unknown as AgentNodeData;
    const turns = finishedTurns([root("A"), root("B")]);
    expect(finishedNoticesFor(turns, new Map(), false, true, MUTED).map(n => n.sessionId)).toEqual(["A"]);
    expect(finishedNoticesFor(turns, new Map(), false).map(n => n.sessionId)).toEqual(["A", "B"]);
  });
});

describe("the chime", () => {
  const stop = (sid: string) => ({ payload: { hook_event_name: "Stop", session_id: sid } });
  const ask = (sid: string) => ({ payload: { hook_event_name: "Notification", session_id: sid } });

  it("is silent for a muted session's Stop and Notification, and plays for the rest", () => {
    expect(chimeFor(stop("B"), false, MUTED)).toBeNull();
    expect(chimeFor(ask("B"), false, MUTED)).toBeNull();
    expect(chimeFor(stop("A"), false, MUTED)).toBe("done");
    expect(chimeFor(ask("A"), false, MUTED)).toBe("needs-input");
    expect(chimeFor(stop("B"), false)).toBe("done");
  });
});

describe("the tab's count", () => {
  it("leaves a muted session out, and keeps every one when none is muted", () => {
    const all = [blocked("A"), blocked("B"), blocked("C")];
    expect(unmutedBlocked(all, MUTED).map(b => b.id)).toEqual(["A", "C"]);
    expect(unmutedBlocked(all, new Set())).toEqual(all);
  });
});

describe("the closed-deck notifier", () => {
  const prompt = (sid: string) => ({
    hook_event_name: "Notification", notification_type: "permission_prompt", session_id: sid,
    cwd: "/src/api", message: "Claude needs your permission to use Bash",
  });

  it("knows a muted id, and never mutes an event with none", () => {
    expect(isMuted("B", ["B"])).toBe(true);
    expect(isMuted("A", ["B"])).toBe(false);
    expect(isMuted(undefined, ["B"])).toBe(false);
    expect(isMuted("", [""])).toBe(false);
  });

  it("raises nothing for a muted session, spends no cap on it, and is asked per event", () => {
    const notify = vi.fn();
    let muted: string[] = ["B"];
    const n = createBlockNotifier({ notify, product: "ccdeck", now: () => 0, muted: () => muted });
    expect(n.consider(prompt("B"), { clients: 0 })).toBe("muted");
    expect(notify).not.toHaveBeenCalled();
    expect(n.consider(prompt("A"), { clients: 0 })).toBe("notified");
    // Unmuted, the very next event of that session speaks: the muted one left no cooldown.
    muted = [];
    expect(n.consider(prompt("B"), { clients: 0 })).toBe("notified");
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
