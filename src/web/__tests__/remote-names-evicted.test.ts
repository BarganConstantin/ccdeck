// A session another deck shows in Devices was named by its folder ("tmp") where
// this deck's own page named it ("manager"). The name goes out once, near the
// session's start; on a busy deck that event falls off the ring's head while
// the session's later events are still held. The page is handed the kept value
// on connect, GET /api/sessions folded the ring alone. It now folds the kept
// values first (withKeptEnrichment), and a name typed in this deck stands in
// for a row that still has none (withDeckNames).
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { toRemoteRow } from "../device-groups";
import { rmTempDir } from "./rm-temp-dir";
// @ts-expect-error — plain .mjs server module, no types
import * as kept from "../../server/evicted-enrichment.mjs";
// @ts-expect-error — plain .mjs server module, no types
import * as deckNames from "../../server/session-deck-names.mjs";
// @ts-expect-error — plain .mjs server module, no types
const { summarizeSessions } = await import("../../server/session-summary.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { remoteSessions } = await import("../../server/device-remote.mjs");

type Envelope = { seq: number; epoch: string; receivedAt: number; source: string; payload: Record<string, unknown> };
type SummaryRow = { id: string; provider: string; name: string | null; project: string | null; model: string | null };

const T0 = 5_000_000;
const NOW = T0 + 60_000;
const SID = "0b7c1d2e-aaaa-4bbb-8ccc-000000000001";
const OTHER = "0b7c1d2e-aaaa-4bbb-8ccc-000000000002";
const DIR = mkdtempSync(join(tmpdir(), "ccdeck-remote-names-"));

const env = (seq: number, payload: Record<string, unknown>, source = "hook"): Envelope =>
  ({ seq, epoch: "e1", receivedAt: T0 + seq * 1000, source, payload });
const named = (seq: number, sid = SID, extra: Record<string, unknown> = { sessionName: "manager" }) =>
  env(seq, { hook_event_name: "SessionNamed", session_id: sid, ...extra }, "internal");
const hook = (seq: number, name: string, sid = SID, extra: Record<string, unknown> = {}) =>
  env(seq, { hook_event_name: name, session_id: sid, cwd: "/home/u/tmp", ...extra });

/** What the ring still holds: the session's later traffic, not its name. */
const ring = (sid = SID) => [hook(10, "UserPromptSubmit", sid, { prompt: "go on" }), hook(11, "Stop", sid)];
const rowOf = (envelopes: Envelope[], sid = SID): SummaryRow =>
  summarizeSessions(envelopes, { now: NOW }).find((r: SummaryRow) => r.id === sid);

beforeEach(() => {
  kept.clearEvicted();
  deckNames.resetDeckNamesForTest();
});
afterAll(() => {
  deckNames.resetDeckNamesForTest();
  rmTempDir(DIR);
});

describe("GET /api/sessions folds what the ring evicted", () => {
  it("names a session whose name fell off the ring", () => {
    kept.noteEvicted(named(3));
    expect(rowOf(ring()).name).toBeNull();
    expect(rowOf(kept.withKeptEnrichment(ring())).name).toBe("manager");
  });

  it("keeps the model and the title the same way", () => {
    kept.noteEvicted(env(2, { hook_event_name: "ModelObserved", session_id: SID, model: "claude-opus-5-5" }, "internal"));
    kept.noteEvicted(named(3, SID, { sessionTitle: "Release chain" }));
    const row = rowOf(kept.withKeptEnrichment(ring()));
    expect(row.model).toBe("claude-opus-5-5");
    expect(row.name).toBe("Release chain");
  });

  it("lets a newer name still in the ring win", () => {
    kept.noteEvicted(named(3));
    const row = rowOf(kept.withKeptEnrichment([...ring(), named(12, SID, { sessionName: "deploys" })]));
    expect(row.name).toBe("deploys");
  });

  it("adds nothing for a session the ring no longer names", () => {
    kept.noteEvicted(named(3, OTHER, { sessionName: "gone" }));
    const list = ring();
    expect(kept.withKeptEnrichment(list)).toBe(list);
    expect(summarizeSessions(kept.withKeptEnrichment(list), { now: NOW }).map((r: SummaryRow) => r.id)).toEqual([SID]);
  });

  it("puts what was kept ahead of the ring, oldest first", () => {
    kept.noteEvicted(env(2, { hook_event_name: "ModelObserved", session_id: SID, model: "m1" }, "internal"));
    kept.noteEvicted(named(3));
    const out = kept.withKeptEnrichment(ring()) as Envelope[];
    expect(out.map(e => e.seq)).toEqual([2, 3, 10, 11]);
  });

  it("hands back what it was given when nothing was kept, or on anything odd", () => {
    const list = ring();
    expect(kept.withKeptEnrichment(list)).toBe(list);
    kept.noteEvicted(named(3));
    expect(kept.withKeptEnrichment([])).toEqual([]);
    expect(kept.withKeptEnrichment(null)).toBeNull();
    const odd = [{ seq: "x", payload: { session_id: SID, hook_event_name: "Stop" } }];
    expect(kept.withKeptEnrichment(odd)).toHaveLength(2);
  });

  it("forgets the kept name with a Clear", () => {
    kept.noteEvicted(named(3));
    kept.clearEvicted();
    expect(rowOf(kept.withKeptEnrichment(ring())).name).toBeNull();
  });
});

describe("a name typed in this deck stands in for a row with none", () => {
  const load = async (names: Record<string, { name: string; at: number }>) => {
    const path = join(DIR, `names-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(path, JSON.stringify({ names }));
    await deckNames.loadDeckNames(path);
  };

  it("names a row the ring left unnamed", async () => {
    await load({ [`claude:${SID}`]: { name: "manager", at: 1 } });
    const [row] = deckNames.withDeckNames([rowOf(ring())]);
    expect(row.name).toBe("manager");
  });

  it("leaves a named row, and a row with no kept name, as they were", async () => {
    await load({ [`claude:${SID}`]: { name: "typed here", at: 1 } });
    const rows = [{ ...rowOf(ring()), name: "from Claude" }, rowOf(ring(OTHER), OTHER)];
    const out = deckNames.withDeckNames(rows);
    expect(out[0]).toBe(rows[0]);
    expect(out[1]).toBe(rows[1]);
    expect(out[1].name).toBeNull();
  });

  it("matches the provider too", async () => {
    await load({ [`codex:${SID}`]: { name: "codex one", at: 1 } });
    expect(deckNames.withDeckNames([rowOf(ring())])[0].name).toBeNull();
  });

  it("passes anything that is not a list through", () => {
    expect(deckNames.withDeckNames(null)).toBeNull();
    expect(deckNames.withDeckNames([null])).toEqual([null]);
  });
});

describe("the other deck's Devices row", () => {
  const device = { id: "dev-1", name: "Laptop" };
  const remoteLabel = (rows: SummaryRow[]) =>
    toRemoteRow(remoteSessions(JSON.parse(JSON.stringify(rows)), device)[0], NOW, NOW).label;

  it("reads the folder when the name fell off the ring (before)", () => {
    kept.noteEvicted(named(3));
    expect(remoteLabel(summarizeSessions(ring(), { now: NOW }))).toBe("tmp");
  });

  it("reads the session's own name (after)", () => {
    kept.noteEvicted(named(3));
    const rows = deckNames.withDeckNames(summarizeSessions(kept.withKeptEnrichment(ring()), { now: NOW }));
    expect(remoteLabel(rows)).toBe("manager");
  });
});
