// "Notify only after a session has waited at least N" (#2050).
//
// What is pinned: a prompt answered before N sends nothing, one still standing
// past N sends exactly once, sessions are timed each on their own, Off is
// today's behaviour, the closed-window notifier (block-notify.mjs) and the
// page's two surfaces (the OS notice of a hidden tab, the needs-input tone)
// honour the same wait, and a muted session stays muted.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBlockNotifier } from "../../server/block-notify.mjs";
import { NOTIFY_WAIT_CHOICES as SERVER_CHOICES, normalise, normaliseNotifyWait } from "../../server/deck-prefs.mjs";
import { noticesFor } from "../notify";
import { createChimeDelay, notifyWaitOf, NOTIFY_WAIT_CHOICES, waitLeftMs } from "../notify-wait";
import type { BlockedSession } from "../ambient-counts";

const prompt = (session_id: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name: "Notification",
  notification_type: "permission_prompt",
  session_id,
  cwd: `/work/${session_id}`,
  message: "Claude needs your permission to use Bash",
  ...extra,
});
const answered = (session_id: string) => ({ hook_event_name: "PostToolUse", session_id });
const ALONE = { clients: 0, replay: false };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); });
afterEach(() => { vi.useRealTimers(); });

function closed(opts: { waitSec?: number; muted?: string[]; pages?: () => number; enabled?: () => boolean } = {}) {
  const notify = vi.fn(async () => {});
  const n = createBlockNotifier({
    notify, product: "ccdeck", now: () => Date.now(),
    enabled: opts.enabled ?? (() => true),
    muted: () => opts.muted ?? [],
    pages: opts.pages ?? (() => 0),
    wait: () => (opts.waitSec ?? 0) * 1000,
  });
  return { n, notify };
}

describe("closed window: block-notify.mjs", () => {
  it("off sends at once, exactly as before", () => {
    const { n, notify } = closed({ waitSec: 0 });
    expect(n.consider(prompt("a"), ALONE)).toBe("notified");
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("answered before N sends nothing", () => {
    const { n, notify } = closed({ waitSec: 60 });
    expect(n.consider(prompt("a"), ALONE)).toBe("waiting");
    vi.advanceTimersByTime(59_000);
    n.consider(answered("a"), ALONE);
    vi.advanceTimersByTime(10 * 60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("waiting past N sends exactly once, with the tone and the session", () => {
    const { n, notify } = closed({ waitSec: 30 });
    n.consider(prompt("a"), ALONE);
    vi.advanceTimersByTime(29_999);
    expect(notify).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][2]).toMatchObject({ chime: "needs-input", session: "a" });
    vi.advanceTimersByTime(10 * 60_000);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("the same prompt said again does not restart the count", () => {
    const { n, notify } = closed({ waitSec: 30 });
    n.consider(prompt("a"), ALONE);
    vi.advanceTimersByTime(20_000);
    expect(n.consider(prompt("a"), ALONE)).toBe("waiting");
    vi.advanceTimersByTime(10_000);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("times each session on its own", () => {
    const { n, notify } = closed({ waitSec: 60 });
    n.consider(prompt("a"), ALONE);
    vi.advanceTimersByTime(20_000);
    n.consider(prompt("b"), ALONE);
    vi.advanceTimersByTime(20_000);
    n.consider(prompt("c"), ALONE);
    // b is answered; a and c are not.
    n.consider(answered("b"), ALONE);
    vi.advanceTimersByTime(20_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][2]).toMatchObject({ session: "a" });
    vi.advanceTimersByTime(40_000);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[1][2]).toMatchObject({ session: "c" });
    vi.advanceTimersByTime(10 * 60_000);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("another session's answer does not drop this one", () => {
    const { n, notify } = closed({ waitSec: 30 });
    n.consider(prompt("a"), ALONE);
    n.consider(answered("b"), ALONE);
    vi.advanceTimersByTime(30_000);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("a muted session stays muted", () => {
    const { n, notify } = closed({ waitSec: 30, muted: ["a"] });
    expect(n.consider(prompt("a"), ALONE)).toBe("muted");
    vi.advanceTimersByTime(60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("muting while it waits still silences it", () => {
    const muted: string[] = [];
    const notify = vi.fn(async () => {});
    const n = createBlockNotifier({ notify, product: "ccdeck", now: () => Date.now(), muted: () => muted, wait: () => 30_000 });
    n.consider(prompt("a"), ALONE);
    muted.push("a");
    vi.advanceTimersByTime(60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("a deck opened meanwhile, or the switch turned off, says nothing at the end", () => {
    let pages = 0;
    let on = true;
    const { n, notify } = closed({ waitSec: 30, pages: () => pages, enabled: () => on });
    n.consider(prompt("a"), ALONE);
    pages = 1;
    vi.advanceTimersByTime(30_000);
    expect(notify).not.toHaveBeenCalled();
    pages = 0;
    n.consider(prompt("b"), ALONE);
    on = false;
    vi.advanceTimersByTime(30_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("a finished turn is not held, and a replay is never timed", () => {
    const { n, notify } = closed({ waitSec: 120 });
    expect(n.consider({ hook_event_name: "Stop", session_id: "a" }, ALONE)).toBe("notified");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(n.consider(prompt("b"), { clients: 0, replay: true })).toBe("skipped");
    vi.advanceTimersByTime(10 * 60_000);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("the same session blocking again after an answer is timed from its own start", () => {
    const { n, notify } = closed({ waitSec: 30 });
    n.consider(prompt("a"), ALONE);
    vi.advanceTimersByTime(10_000);
    n.consider(answered("a"), ALONE);
    n.consider(prompt("a"), ALONE);
    vi.advanceTimersByTime(29_000);
    expect(notify).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(notify).toHaveBeenCalledTimes(1);
  });
});

describe("the preference", () => {
  it("defaults off and only keeps the offered choices", () => {
    expect(normalise({}).notifyWaitSec).toBe(0);
    for (const sec of SERVER_CHOICES) expect(normalise({ notifyWaitSec: sec }).notifyWaitSec).toBe(sec);
    for (const bad of [45, -1, "60", null, 1e9, NaN]) expect(normaliseNotifyWait(bad)).toBe(0);
  });

  it("is the same list on the page and on the server", () => {
    expect([...NOTIFY_WAIT_CHOICES]).toEqual([...SERVER_CHOICES]);
    expect(notifyWaitOf(120)).toBe(120);
    expect(notifyWaitOf(7)).toBe(0);
  });
});

describe("the page: OS notice of a hidden tab", () => {
  const blocked = (id: string, since: number): BlockedSession => ({
    id, label: id, waiting: { kind: "permission", message: "needs you", since } as BlockedSession["waiting"],
  });

  it("off raises at once", () => {
    expect(noticesFor([blocked("a", 1000)], new Set(), false, true, new Set(), 0, 1000)).toHaveLength(1);
  });

  it("holds a block until it has stood the wait, then raises it", () => {
    const list = [blocked("a", 1000)];
    expect(noticesFor(list, new Set(), false, true, new Set(), 60, 1000 + 59_999)).toHaveLength(0);
    expect(noticesFor(list, new Set(), false, true, new Set(), 60, 1000 + 60_000)).toHaveLength(1);
  });

  it("times each block from its own since, and keeps mutes", () => {
    const list = [blocked("a", 0), blocked("b", 50_000), blocked("c", 0)];
    const out = noticesFor(list, new Set(), false, true, new Set(["c"]), 60, 61_000);
    expect(out.map(n => n.sessionId)).toEqual(["a"]);
  });

  it("measures what is left of the wait", () => {
    expect(waitLeftMs(0, 10_000, 30)).toBe(20_000);
    expect(waitLeftMs(0, 40_000, 30)).toBe(0);
    expect(waitLeftMs(5_000, 0, 30)).toBe(30_000);
    expect(waitLeftMs(0, 0, 0)).toBe(0);
  });
});

describe("the page: the needs-input tone follows the wait", () => {
  function tone(waitSec: number, still = true, muted = false) {
    const play = vi.fn();
    const d = createChimeDelay({ wait: () => waitSec, play, stillWaiting: () => still, isMuted: () => muted });
    return { d, play };
  }

  it("off plays at once, as before", () => {
    const { d, play } = tone(0);
    d.hold("needs-input", "a", 1);
    expect(play).toHaveBeenCalledWith("needs-input");
  });

  it("the done tone is never held", () => {
    const { d, play } = tone(60);
    d.hold("done", "a", 1);
    expect(play).toHaveBeenCalledWith("done");
  });

  it("plays once after the wait if still waiting, and not if answered or muted", () => {
    const a = tone(30);
    a.d.hold("needs-input", "s", 1);
    a.d.hold("needs-input", "s", 1);
    vi.advanceTimersByTime(29_999);
    expect(a.play).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(a.play).toHaveBeenCalledTimes(1);

    const b = tone(30, false);
    b.d.hold("needs-input", "s", 1);
    vi.advanceTimersByTime(30_000);
    expect(b.play).not.toHaveBeenCalled();

    const c = tone(30, true, true);
    c.d.hold("needs-input", "s", 1);
    vi.advanceTimersByTime(30_000);
    expect(c.play).not.toHaveBeenCalled();
  });

  it("each session on its own, a new block restarts its own count", () => {
    const { d, play } = tone(30);
    d.hold("needs-input", "a", 1);
    vi.advanceTimersByTime(20_000);
    d.hold("needs-input", "b", 1);
    vi.advanceTimersByTime(10_000);
    expect(play).toHaveBeenCalledTimes(1);
    d.hold("needs-input", "b", 2);
    vi.advanceTimersByTime(29_000);
    expect(play).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("cancel and clear drop what is held", () => {
    const { d, play } = tone(30);
    d.hold("needs-input", "a", 1);
    d.hold("needs-input", "b", 1);
    d.cancel("a");
    d.clear();
    vi.advanceTimersByTime(60_000);
    expect(play).not.toHaveBeenCalled();
    expect(d.pending()).toBe(0);
  });
});
