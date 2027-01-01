// The panel's half of pacing a dear ccusage run (CCD-59).
//
// The server now answers the panel's timed poll from the last reading until
// that reading's cost says another run is due (pollFreshFor in ccusage.mjs).
// Two things on the page make that safe:
//
//   * only the TIMER is a poll. A period switch and a refresh press are someone
//     asking now, and are asked as before, so the server keeps its minute for
//     them;
//   * a poll that hands back the reading already on screen changes nothing.
//     Re-landing it would take a new baseline over the same reading, and the
//     live delta (everything the canvas counted since the reading landed) would
//     drop to zero: the headline would fall back to a reading up to half an
//     hour old, once a minute.
import { describe, it, expect } from "vitest";
import { isSameReading, rangeAsk, type Landed } from "../usage-from-ccusage";
import { rangeUrl } from "../use-usage-range";

const landed = (period: Landed["period"], fetchedAt: unknown): Landed => ({
  period,
  data: { ok: true, days: [], fetchedAt },
  baseline: new Map(),
});

describe("which ask is a poll", () => {
  it("the first ask is not a poll", () => {
    expect(rangeAsk(null, "today", 0)).toEqual({ force: false, poll: false });
  });
  it("a timer tick over the same period and refresh is a poll", () => {
    expect(rangeAsk({ period: "today", refreshKey: 0 }, "today", 0)).toEqual({ force: false, poll: true });
  });
  it("a period switch is not a poll", () => {
    expect(rangeAsk({ period: "today", refreshKey: 0 }, "month", 0)).toEqual({ force: false, poll: false });
  });
  it("a refresh press forces a run and is not a poll", () => {
    expect(rangeAsk({ period: "today", refreshKey: 0 }, "today", 1)).toEqual({ force: true, poll: false });
  });
  it("the tick after a press is a poll again, not a second forced run", () => {
    expect(rangeAsk({ period: "today", refreshKey: 1 }, "today", 1)).toEqual({ force: false, poll: true });
  });
});

describe("the URL each ask sends", () => {
  it("adds poll=1 to a poll only", () => {
    expect(rangeUrl("20261230", { force: false, poll: true })).toBe("/api/ccusage?since=20261230&poll=1");
    expect(rangeUrl("20261230", { force: false, poll: false })).toBe("/api/ccusage?since=20261230");
    expect(rangeUrl("20261230", { force: true, poll: false })).toBe("/api/ccusage?since=20261230&refresh=1");
  });
});

describe("a poll that brings back the reading on screen", () => {
  it("is the same reading when the period and the reading's time match", () => {
    expect(isSameReading(landed("today", 1_000), "today", { ok: true, fetchedAt: 1_000 })).toBe(true);
  });
  it("is a new reading when the server read again", () => {
    expect(isSameReading(landed("today", 1_000), "today", { ok: true, fetchedAt: 61_000 })).toBe(false);
  });
  it("is a new reading when it answers another period", () => {
    expect(isSameReading(landed("today", 1_000), "month", { ok: true, fetchedAt: 1_000 })).toBe(false);
  });
  it("is a new reading when nothing is on screen yet, or a time is missing", () => {
    expect(isSameReading(null, "today", { ok: true, fetchedAt: 1_000 })).toBe(false);
    expect(isSameReading(landed("today", undefined), "today", { ok: true })).toBe(false);
    expect(isSameReading(landed("today", "1000"), "today", { ok: true, fetchedAt: "1000" })).toBe(false);
  });
});
