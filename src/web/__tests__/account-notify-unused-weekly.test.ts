// The unused-weekly-quota reminder (account-notify.mjs): once per account per
// weekly window, within a day of its reset, with at least half of it unused.
// Every case drives the real factory with an injected clock, disk and OS call,
// so nothing here waits, raises a notification or touches a file.
import { describe, it, expect } from "vitest";
import {
  claudeWindows, codexWindows, createAccountNotifier, claudeAccountKey, codexAccountKey,
} from "../../server/account-notify.mjs";
import { accountNotifySettings } from "../../server/deck-prefs.mjs";

const H = 3600;
const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
type Settings = { swap: boolean; quota: boolean; reset: boolean; stopped?: boolean };

function harness({ settings = { swap: true, quota: true, reset: true } as Settings, saved = null as unknown } = {}) {
  const said: { title: string; body: string }[] = [];
  const clock = { now: T0 };
  const disk = { records: saved };
  const cfg = { settings };
  const n = createAccountNotifier({
    notify: (title: string, body: string) => { said.push({ title, body }); },
    settings: () => cfg.settings,
    product: "ccdeck",
    now: () => clock.now,
    load: async () => disk.records,
    save: async (r: unknown) => { disk.records = r; },
    later: () => 0,
  });
  return { n, said, clock, cfg, disk };
}

const WORK = { key: claudeAccountKey("work@x.com", "org-2")!, name: "work" };

/** A Claude reading with the weekly window at `pct`, resetting `hoursLeft` after the harness clock. */
const week = (pct: number, hoursLeft: number, nowMs = T0) => claudeWindows({
  ok: true, source: "claude-swap",
  session5hPct: 5, session5hWindowSec: 5 * H, session5hResetAt: nowMs / 1000 + 2 * H,
  week7dPct: pct, week7dWindowSec: 7 * 24 * H, week7dResetAt: nowMs / 1000 + hoursLeft * H,
  fetchedAt: nowMs,
});

const reminders = (said: { body: string }[]) => said.map(s => s.body).filter(b => b.includes("weekly limit"));

describe("the unused weekly quota reminder", () => {
  it("fires once when the reset is a day away and half or more is unused", async () => {
    const { n, said } = harness();
    await n.observe("claude", WORK, week(38, 18));
    await n.observe("claude", WORK, week(38, 18));
    expect(said).toEqual([{ title: "Claude · work — ccdeck", body: "62% of the weekly limit is unused and it resets in 18h" }]);
  });

  it("fires at exactly 50% unused and exactly 24 h before", async () => {
    const { n, said } = harness();
    await n.observe("claude", WORK, week(50, 24));
    expect(reminders(said)).toEqual(["50% of the weekly limit is unused and it resets in 1d"]);
  });

  it("is quiet when less than half is unused", async () => {
    const { n, said } = harness();
    await n.observe("claude", WORK, week(50.5, 10));
    await n.observe("claude", WORK, week(80, 10));
    expect(reminders(said)).toEqual([]);
  });

  it("is quiet while the reset is more than a day away, and fires when it comes within", async () => {
    const { n, said, clock } = harness();
    await n.observe("claude", WORK, week(20, 30));
    expect(reminders(said)).toEqual([]);
    clock.now = T0 + 10 * H * 1000;
    await n.observe("claude", WORK, week(20, 20, clock.now));
    expect(reminders(said)).toEqual(["80% of the weekly limit is unused and it resets in 20h"]);
  });

  it("is quiet for a window with no reset instant and for the 5-hour window", async () => {
    const { n, said } = harness();
    await n.observe("claude", WORK, claudeWindows({ ok: true, session5hPct: 1, session5hResetAt: T0 / 1000 + H, session5hWindowSec: 5 * H, week7dPct: 1, week7dWindowSec: 7 * 24 * H, weekSonnetPct: 1, fetchedAt: T0 }));
    expect(reminders(said)).toEqual([]);
  });

  it("does not say it twice in one window, whatever the usage does after", async () => {
    const { n, said, clock } = harness();
    await n.observe("claude", WORK, week(30, 20));
    clock.now = T0 + 2 * H * 1000;
    await n.observe("claude", WORK, week(10, 18, clock.now));
    await n.observe("claude", WORK, week(10, 18, clock.now));
    expect(reminders(said)).toHaveLength(1);
  });

  it("says it again in the next window", async () => {
    const { n, said, clock } = harness();
    await n.observe("claude", WORK, week(30, 20));
    // The window reset a week on; the new one is a day from its end 6 days later.
    clock.now = T0 + 20 * H * 1000 + 1000;
    await n.observe("claude", WORK, week(5, 7 * 24, clock.now));
    expect(reminders(said)).toHaveLength(1);
    clock.now += 6 * 24 * H * 1000 + 2 * H * 1000;
    await n.observe("claude", WORK, week(30, 22, clock.now));
    expect(reminders(said)).toEqual([
      "70% of the weekly limit is unused and it resets in 20h",
      "70% of the weekly limit is unused and it resets in 22h",
    ]);
  });

  it("is kept per account: one account's reminder does not silence another's", async () => {
    const { n, said } = harness();
    const other = { key: claudeAccountKey("home@x.com", "org-1")!, name: "home" };
    await n.observe("claude", WORK, week(30, 20));
    await n.observe("claude", other, week(30, 20));
    expect(said.map(s => s.title)).toEqual(["Claude · work — ccdeck", "Claude · home — ccdeck"]);
  });

  it("does not say it again after a restart", async () => {
    const first = harness();
    await first.n.observe("claude", WORK, week(30, 20));
    await first.n.settled();
    expect(reminders(first.said)).toHaveLength(1);
    const second = harness({ saved: JSON.parse(JSON.stringify(first.disk.records)) });
    await second.n.observe("claude", WORK, week(30, 19));
    expect(second.said).toEqual([]);
  });

  it("with the quota switch off says nothing and keeps the reminder for when it is turned on", async () => {
    const { n, said, cfg } = harness({ settings: { swap: true, quota: false, reset: true } });
    await n.observe("claude", WORK, week(30, 20));
    expect(said).toEqual([]);
    cfg.settings = { swap: true, quota: true, reset: true };
    await n.observe("claude", WORK, week(30, 20));
    expect(reminders(said)).toHaveLength(1);
  });

  it("is silenced with the other account notifications by the machine's veto", async () => {
    const { n, said } = harness({ settings: accountNotifySettings({ notifyQuota: true }, { AGENTS_DECK_NO_NOTIFY: "1" }) as Settings });
    await n.observe("claude", WORK, week(30, 20));
    expect(said).toEqual([]);
  });

  it("covers a Codex weekly lane, and not its extra limit families", async () => {
    const { n, said } = harness();
    const me = { key: codexAccountKey("acc-1", "a@x.com")!, name: "a@x.com" };
    await n.observe("codex", me, codexWindows({
      ok: true,
      windows: [
        { id: "session", label: "5-hour window", pct: 1, windowSec: 18000, resetAt: T0 / 1000 + H },
        { id: "weekly", label: "7-day window", pct: 40, windowSec: 604800, resetAt: T0 / 1000 + 12 * H },
      ],
      extraWindows: [{ id: "codex-spark-weekly", label: "Codex Spark · 7-day window", pct: 0, windowSec: 604800, resetAt: T0 / 1000 + 12 * H }],
    }));
    expect(said).toEqual([{ title: "Codex · a@x.com — ccdeck", body: "60% of the weekly limit is unused and it resets in 12h" }]);
  });
});
