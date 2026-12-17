// A usage or context reading the pages already have is not sent again
// (enrichment-repeats.mjs), and nothing that changes is ever held back.
//
// Two layers. The module's own rules first: per session, per kind, the first
// always goes, any difference goes, a minute of silence lets a repeat through.
// Then the pipeline it sits in: the ring a new page is replayed from, the
// evicted-enrichment fold behind its head, a restarted session and a Clear.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-repeats-"));
const prevEnv = { ...process.env };
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.CODEX_HOME = join(DIR, "codex");
process.env.CCDECK_HOME = join(DIR, "ccdeck");

// @ts-expect-error — plain .mjs server modules, no types
const repeats = await import("../../server/enrichment-repeats.mjs");
// @ts-expect-error — plain .mjs server modules, no types
const { pushEvent } = await import("../../server/event-pipeline.mjs");
// @ts-expect-error — plain .mjs server modules, no types
const { clearEventBuffer, eventsSince } = await import("../../server/event-ring.mjs");
// @ts-expect-error — plain .mjs server modules, no types
const { clearEnrichmentGates, forgetEnrichment } = await import("../../server/session-enrichment.mjs");
// @ts-expect-error — plain .mjs server modules, no types
const { evictedEnrichment } = await import("../../server/evicted-enrichment.mjs");

afterAll(() => {
  for (const k of ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "CCDECK_HOME"]) {
    if (prevEnv[k] === undefined) delete process.env[k];
    else process.env[k] = prevEnv[k];
  }
  rmTempDir(DIR);
});

const usage = (sid: string, input = 10, extra: Record<string, unknown> = {}) => ({
  hook_event_name: "UsageObserved", session_id: sid,
  usage: { input_tokens: input, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, usageByModel: null, ...extra,
});
const context = (sid: string, tokens = 1000) => ({
  hook_event_name: "ContextObserved", session_id: sid, context: { currentContextTokens: tokens, userMessages: 3, memoryFiles: [] },
});

describe("isRepeatedReading", () => {
  beforeEach(() => repeats.forgetAllReadings());

  it("lets the first reading of a session through, and drops the same one again", () => {
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 1000)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 2000)).toBe(true);
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 3000)).toBe(true);
  });

  it("lets any difference through, however small, and compares against the last one sent", () => {
    expect(repeats.isRepeatedReading(usage("s1", 10), "internal", {}, 1000)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s1", 11), "internal", {}, 1100)).toBe(false);
    // 10 again is a change from 11, not a repeat of the first 10.
    expect(repeats.isRepeatedReading(usage("s1", 10), "internal", {}, 1200)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s1", 10, { usageByModel: { m: { input_tokens: 1 } } }), "internal", {}, 1300)).toBe(false);
    expect(repeats.isRepeatedReading(context("s1", 1000), "internal", {}, 1400)).toBe(false);
    expect(repeats.isRepeatedReading(context("s1", 1001), "internal", {}, 1500)).toBe(false);
  });

  it("keeps each session and each kind apart", () => {
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 1000)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s2"), "internal", {}, 1000)).toBe(false);
    expect(repeats.isRepeatedReading(context("s1"), "internal", {}, 1000)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 1100)).toBe(true);
    expect(repeats.isRepeatedReading(usage("s2"), "internal", {}, 1100)).toBe(true);
    expect(repeats.isRepeatedReading(context("s1"), "internal", {}, 1100)).toBe(true);
  });

  it("applies to the Codex watcher's events the same way", () => {
    const codex = { hook_event_name: "UsageObserved", session_id: "c1", provider: "codex", usage: { input_tokens: 3 }, context_tokens: 50, context_sample_at: 7 };
    expect(repeats.isRepeatedReading(codex, "codex", {}, 1000)).toBe(false);
    expect(repeats.isRepeatedReading({ ...codex }, "codex", {}, 1100)).toBe(true);
    expect(repeats.isRepeatedReading({ ...codex, context_sample_at: 8 }, "codex", {}, 1200)).toBe(false);
  });

  it("does not call a reading a repeat when the first was not written to the log and this one will be", () => {
    // Drawn for another deck's election, then this deck holds the log: the log
    // has no copy yet, so the same payload is sent again.
    expect(repeats.isRepeatedReading(usage("s1"), "internal", { persist: false }, 1000, () => false)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s1"), "internal", { persist: false }, 1100, () => false)).toBe(true);
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 1200, () => true)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 1300, () => true)).toBe(true);
  });

  it("sends a repeat again once a minute has passed", () => {
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 1000)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 1000 + repeats.REPEAT_RESEND_MS - 1)).toBe(true);
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 1000 + repeats.REPEAT_RESEND_MS)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 1000 + repeats.REPEAT_RESEND_MS + 5)).toBe(true);
  });

  it("forgets a session on request, and every session on a clear", () => {
    repeats.isRepeatedReading(usage("s1"), "internal", {}, 1000);
    repeats.isRepeatedReading(context("s1"), "internal", {}, 1000);
    repeats.isRepeatedReading(usage("s2"), "internal", {}, 1000);
    repeats.forgetReadings("s1");
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 1100)).toBe(false);
    expect(repeats.isRepeatedReading(context("s1"), "internal", {}, 1100)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s2"), "internal", {}, 1100)).toBe(true);
    repeats.forgetAllReadings();
    expect(repeats.isRepeatedReading(usage("s2"), "internal", {}, 1200)).toBe(false);
  });

  it("weighs only the deck's own events: a hook's post and a replay go through untouched", () => {
    expect(repeats.isRepeatedReading(usage("s1"), "hook", {}, 1000)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s1"), "hook", {}, 1100)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s1"), "internal", { replay: true }, 1200)).toBe(false);
    expect(repeats.isRepeatedReading(usage("s1"), "internal", { replay: true }, 1300)).toBe(false);
    // Neither recorded anything: the first live one still goes.
    expect(repeats.isRepeatedReading(usage("s1"), "internal", {}, 1400)).toBe(false);
  });

  it("leaves other kinds and events with no session alone", () => {
    const model = { hook_event_name: "ModelObserved", session_id: "s1", model: "m" };
    expect(repeats.isRepeatedReading(model, "internal", {}, 1000)).toBe(false);
    expect(repeats.isRepeatedReading(model, "internal", {}, 1100)).toBe(false);
    const nameless = { hook_event_name: "UsageObserved", usage: { input_tokens: 1 } };
    expect(repeats.isRepeatedReading(nameless, "internal", {}, 1000)).toBe(false);
    expect(repeats.isRepeatedReading(nameless, "internal", {}, 1100)).toBe(false);
  });
});

describe("through pushEvent", () => {
  const readings = (sid: string, kind: string) =>
    (eventsSince(0) as { seq: number; payload: Record<string, any> }[]).filter(e => e.payload.session_id === sid && e.payload.hook_event_name === kind);

  beforeEach(() => {
    clearEventBuffer();
    repeats.forgetAllReadings();
  });

  it("broadcasts and records one of two identical readings, and the changed one after them", () => {
    pushEvent(usage("p1"), "internal");
    pushEvent(usage("p1"), "internal");
    pushEvent(usage("p1"), "internal");
    expect(readings("p1", "UsageObserved")).toHaveLength(1);
    pushEvent(usage("p1", 11), "internal");
    const sent = readings("p1", "UsageObserved");
    expect(sent.map(e => e.payload.usage.input_tokens)).toEqual([10, 11]);
  });

  it("does not hold one session's reading against another's", () => {
    pushEvent(context("p1"), "internal");
    pushEvent(context("p2"), "internal");
    pushEvent(context("p1"), "internal");
    expect(readings("p1", "ContextObserved")).toHaveLength(1);
    expect(readings("p2", "ContextObserved")).toHaveLength(1);
  });

  it("returns the envelope for what it sent and null for what it dropped", () => {
    expect(pushEvent(usage("p1"), "internal")).toMatchObject({ payload: { session_id: "p1" } });
    expect(pushEvent(usage("p1"), "internal")).toBeNull();
  });

  it("sends the next reading whole after the session starts again or ends", () => {
    pushEvent(usage("p1"), "internal");
    pushEvent({ hook_event_name: "SessionStart", session_id: "p1", cwd: "/w" }, "hook");
    pushEvent(usage("p1"), "internal");
    expect(readings("p1", "UsageObserved")).toHaveLength(2);
    pushEvent({ hook_event_name: "SessionEnd", session_id: "p1", cwd: "/w" }, "hook");
    pushEvent(usage("p1"), "internal");
    expect(readings("p1", "UsageObserved")).toHaveLength(3);
  });

  it("sends the next reading whole after a Clear or after the session is forgotten", () => {
    pushEvent(context("p1"), "internal");
    clearEnrichmentGates();
    clearEventBuffer();
    pushEvent(context("p1"), "internal");
    expect(readings("p1", "ContextObserved")).toHaveLength(1);
    forgetEnrichment("p1");
    pushEvent(context("p1"), "internal");
    expect(readings("p1", "ContextObserved")).toHaveLength(2);
  });

  it("does not swallow a context that drops and then returns to an earlier figure", () => {
    for (const tokens of [90_000, 12, 90_000]) pushEvent(context("p1", tokens), "internal");
    expect(readings("p1", "ContextObserved").map(e => e.payload.context.currentContextTokens)).toEqual([90_000, 12, 90_000]);
  });

  it("leaves a late-connecting page the current reading in the ring", () => {
    pushEvent({ hook_event_name: "SessionStart", session_id: "p1", cwd: "/w" }, "hook");
    pushEvent(usage("p1", 42), "internal");
    pushEvent({ hook_event_name: "PreToolUse", session_id: "p1", tool_name: "Bash", tool_use_id: "t1" }, "hook");
    pushEvent(usage("p1", 42), "internal");
    const replay = eventsSince(0) as { payload: Record<string, any> }[];
    const seen = replay.filter(e => e.payload.hook_event_name === "UsageObserved");
    expect(seen).toHaveLength(1);
    expect(seen[0].payload.usage.input_tokens).toBe(42);
  });

  it("keeps the current reading behind the ring's head once the ring has rolled past it", () => {
    pushEvent(usage("p1", 42), "internal");
    pushEvent(usage("p1", 42), "internal");
    for (let i = 0; i < 2100; i++) pushEvent({ hook_event_name: "PreToolUse", session_id: "p1", tool_name: "Bash", tool_use_id: `t${i}` }, "hook");
    const behind = evictedEnrichment({ after: 0, before: Infinity, sessions: new Set(["p1"]) }) as { payload: Record<string, any> }[];
    const kept = behind.filter(e => e.payload.hook_event_name === "UsageObserved");
    expect(kept).toHaveLength(1);
    expect(kept[0].payload.usage.input_tokens).toBe(42);
  });
});
