// A pinned Sessions row stays when its events leave the ring, and across a
// restart into an update (pinned-history.mjs, pinned-history-file.mjs): what
// the deck keeps of a session, what it sends a page in front of the ring, what
// it writes to disk and reads back, and that only an Unpin or a Clear ends it.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";
// @ts-expect-error — plain .mjs server module, no types
import * as history from "../../server/pinned-history.mjs";
// @ts-expect-error — plain .mjs server module, no types
import * as disk from "../../server/pinned-history-file.mjs";
// @ts-expect-error — plain .mjs server module, no types
import * as evicted from "../../server/evicted-enrichment.mjs";
// @ts-expect-error — plain .mjs server module, no types
import { admitEvent, clearEventBuffer, ringSnapshot } from "../../server/event-ring.mjs";
// @ts-expect-error — plain .mjs server module, no types
import { readListMarks, unpinAllSessions, writeListMarks } from "../../server/list-marks.mjs";
// @ts-expect-error — plain .mjs server module, no types
import { MAX_BUFFER } from "../../server/ring-bounds.mjs";

type Env = { seq: number; epoch?: string; receivedAt: number; source: string; payload: Record<string, unknown> };

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-pinned-history-"));
afterAll(() => rmTempDir(DIR));

let seq = 0;
let clock = 1_700_000_000_000;
/** One envelope noted by the store as the ring would note it. */
const note = (payload: Record<string, unknown>, charged = 100): Env => {
  const e = { seq: ++seq, epoch: "e1", receivedAt: ++clock, source: "hook", payload };
  history.noteAdmitted(e, charged);
  return e;
};
const names = (envs: Env[]) => envs.map(e => e.payload.hook_event_name);
/** Through the real ring, the way pushEvent admits. */
const admit = (payload: Record<string, unknown>) => admitEvent(payload, "hook", ++clock);
/** Enough other traffic that everything older leaves the ring. */
function flood(n = MAX_BUFFER + 50) {
  for (let i = 0; i < n; i++) admit({ hook_event_name: "PostToolUse", session_id: `other-${i % 40}`, cwd: "/o", tool_name: "Bash" });
}

beforeEach(() => {
  clearEventBuffer();
  history.resetPinnedHistoryForTest();
  evicted.clearEvicted();
  seq = 0;
});

describe("what is kept of a session", () => {
  it("keeps its first event, first prompt, newest recap and newest few events, each once, oldest first", () => {
    const start = note({ hook_event_name: "SessionStart", session_id: "s", cwd: "/w" });
    const ask = note({ hook_event_name: "UserPromptSubmit", session_id: "s", prompt: "fix the login" });
    note({ hook_event_name: "SessionRecapped", session_id: "s", recap: "old" });
    for (let i = 0; i < history.TAIL + 4; i++) note({ hook_event_name: "PostToolUse", session_id: "s", tool_name: "Bash" });
    const recap = note({ hook_event_name: "SessionRecapped", session_id: "s", recap: "new" });
    const stop = note({ hook_event_name: "Stop", session_id: "s" });
    const kept = history.keptFor("s") as Env[];
    expect(kept[0].seq).toBe(start.seq);
    expect(kept[1].seq).toBe(ask.seq);
    expect(kept.filter(e => e.payload.hook_event_name === "SessionRecapped").map(e => e.payload.recap)).toEqual(["new"]);
    expect(kept.at(-1)!.seq).toBe(stop.seq);
    expect(kept.find(e => e.seq === recap.seq)).toBeTruthy();
    // first + prompt + recap + TAIL newest (the newest of which is the Stop)
    expect(kept).toHaveLength(3 + history.TAIL);
    expect(kept.map(e => e.seq)).toEqual([...kept.map(e => e.seq)].sort((a, b) => a - b));
  });

  it("cuts a long prompt and never keeps a derived event, enrichment, a marker or an event with no session", () => {
    note({ hook_event_name: "UserPromptSubmit", session_id: "s", prompt: "x".repeat(history.PROMPT_CHARS * 3) });
    note({ hook_event_name: "OutputObserved", session_id: "s", kind: "text" });
    note({ hook_event_name: "SessionHolders", session_id: "s" });
    note({ hook_event_name: "CodexApprovalState", session_id: "s" });
    note({ hook_event_name: "ModelObserved", session_id: "s", model: "m" });
    note({ hook_event_name: "__clear", session_id: "s" });
    note({ hook_event_name: "Stop" });
    const kept = history.keptFor("s") as Env[];
    expect(names(kept)).toEqual(["UserPromptSubmit"]);
    expect((kept[0].payload.prompt as string).length).toBe(history.PROMPT_CHARS);
  });

  it("drops the least recently heard unpinned sessions past the cap, never a pinned one", () => {
    history.setPinnedSessions(["pinned"]);
    note({ hook_event_name: "SessionStart", session_id: "pinned", cwd: "/p" });
    for (let i = 0; i < history.MAX_SESSIONS + 5; i++) note({ hook_event_name: "SessionStart", session_id: `u${i}`, cwd: "/u" });
    expect(history.keptFor("pinned")).toHaveLength(1);
    expect(history.keptFor("u0")).toHaveLength(0);
    expect(history.keptFor(`u${history.MAX_SESSIONS + 4}`)).toHaveLength(1);
    expect(history.keptHistoryStats().sessions).toBe(history.MAX_SESSIONS + 1);
  });

  it("forgets everything with the ring on a Clear", () => {
    admit({ hook_event_name: "SessionStart", session_id: "s", cwd: "/w" });
    expect(history.keptFor("s")).toHaveLength(1);
    clearEventBuffer();
    expect(history.keptHistoryStats()).toEqual({ sessions: 0, entries: 0, chars: 0 });
  });
});

describe("what a page is sent in front of the ring", () => {
  it("brings back a pinned session the ring has let go: its own events and its newest values, oldest first", () => {
    history.setPinnedSessions(["mine"]);
    admit({ hook_event_name: "SessionStart", session_id: "mine", cwd: "/w" });
    admit({ hook_event_name: "UserPromptSubmit", session_id: "mine", prompt: "ship it" });
    admit({ hook_event_name: "ModelObserved", session_id: "mine", model: "m1" });
    admit({ hook_event_name: "SessionNamed", session_id: "mine", sessionName: "Ship" });
    admit({ hook_event_name: "Stop", session_id: "mine" });
    flood();
    const ring = ringSnapshot() as Env[];
    expect(ring.some(e => e.payload.session_id === "mine")).toBe(false);
    const lost = evicted.beforeTheRing({ after: 0, before: ring[0].seq }, new Set()) as Env[];
    const mine = lost.filter(e => e.payload.session_id === "mine");
    expect(names(mine)).toEqual(["SessionStart", "UserPromptSubmit", "ModelObserved", "SessionNamed", "Stop"]);
    expect(lost.map(e => e.seq)).toEqual([...lost.map(e => e.seq)].sort((a, b) => a - b));
    expect(new Set(lost.map(e => e.seq)).size).toBe(lost.length);
  });

  it("sends nothing of it to a page that was already sent it, and nothing of an unpinned session's own events", () => {
    history.setPinnedSessions(["mine"]);
    admit({ hook_event_name: "SessionStart", session_id: "mine", cwd: "/w" });
    admit({ hook_event_name: "SessionStart", session_id: "loose", cwd: "/w" });
    flood();
    const head = (ringSnapshot() as Env[])[0].seq;
    expect(evicted.beforeTheRing({ after: head - 1, before: head }, new Set())).toEqual([]);
    const all = evicted.beforeTheRing({ after: 0, before: head }, new Set(["loose"])) as Env[];
    expect(all.map(e => e.payload.session_id)).toEqual(["mine"]);
  });

  it("is what GET /api/sessions folds: the ring with the pinned session in front", () => {
    history.setPinnedSessions(["mine"]);
    admit({ hook_event_name: "SessionStart", session_id: "mine", cwd: "/w" });
    flood();
    const ring = ringSnapshot() as Env[];
    const read = evicted.withKeptEnrichment(ring, { pinned: true }) as Env[];
    expect(read[0].payload.session_id).toBe("mine");
    expect(read.length).toBe(ring.length + 1);
    // Unpinned, the reader is handed the ring as it is.
    history.setPinnedSessions([]);
    expect(evicted.withKeptEnrichment(ring, { pinned: true })).toBe(ring);
  });

  it("keeps a pinned session's values past the cap on evicted values", () => {
    history.setPinnedSessions(["mine"]);
    const e = (sid: string) => ({ seq: ++seq, epoch: "e1", receivedAt: ++clock, source: "internal", payload: { hook_event_name: "ModelObserved", session_id: sid, model: "m" } });
    evicted.noteEvicted(e("mine"));
    for (let i = 0; i < evicted.MAX_EVICTED_SESSIONS + 10; i++) evicted.noteEvicted(e(`u${i}`));
    expect(evicted.keptEnrichmentFor("mine")).toHaveLength(1);
    expect(evicted.keptEnrichmentFor("u0")).toHaveLength(0);
  });
});

describe("on disk, across a restart", () => {
  it("writes only the pinned sessions, and reads back what it wrote", async () => {
    history.setPinnedSessions(["mine"]);
    admit({ hook_event_name: "SessionStart", session_id: "mine", cwd: "/w" });
    admit({ hook_event_name: "SessionNamed", session_id: "mine", sessionName: "Ship" });
    admit({ hook_event_name: "SessionStart", session_id: "loose", cwd: "/w" });
    flood(10);
    const snap = disk.pinnedHistorySnapshot();
    expect(Object.keys(snap.sessions)).toEqual(["mine"]);
    // The value the ring still holds is written too, not only what eviction kept.
    expect(snap.sessions.mine.values.map((v: Env) => v.payload.sessionName)).toEqual(["Ship"]);
    const path = join(DIR, "round-trip.json");
    writeFileSync(path, JSON.stringify(snap));
    const back = await disk.readPinnedHistory(path);
    expect([...back.keys()]).toEqual(["mine"]);
    expect(names(back.get("mine").own)).toEqual(["SessionStart"]);
    expect(names(back.get("mine").values)).toEqual(["SessionNamed"]);
  });

  it("reads a missing, broken or foreign file as nothing, and drops what does not belong to its session", async () => {
    expect((await disk.readPinnedHistory(join(DIR, "none.json"))).size).toBe(0);
    const broken = join(DIR, "broken.json");
    writeFileSync(broken, "{nope");
    expect((await disk.readPinnedHistory(broken)).size).toBe(0);
    const other = join(DIR, "v2.json");
    writeFileSync(other, JSON.stringify({ version: 2, sessions: {} }));
    expect((await disk.readPinnedHistory(other)).size).toBe(0);
    const mixed = join(DIR, "mixed.json");
    writeFileSync(mixed, JSON.stringify({ version: 1, sessions: { s: {
      own: [
        { receivedAt: 1, source: "hook", payload: { hook_event_name: "SessionStart", session_id: "s" } },
        { receivedAt: 2, source: "hook", payload: { hook_event_name: "SessionStart", session_id: "someone-else" } },
        { receivedAt: 3, source: "hook", payload: { hook_event_name: "__clear", session_id: "s" } },
        { source: "hook", payload: { hook_event_name: "Stop", session_id: "s" } },
      ],
      values: [
        { receivedAt: 4, source: "internal", payload: { hook_event_name: "PostToolUse", session_id: "s" } },
        { receivedAt: 5, source: "internal", payload: { hook_event_name: "ModelObserved", session_id: "s", model: "m" } },
      ],
    } } }));
    const read = (await disk.readPinnedHistory(mixed)).get("s");
    expect(read.own.map((e: Env) => e.receivedAt)).toEqual([1]);
    expect(read.values.map((e: Env) => e.receivedAt)).toEqual([5]);
  });

  it("puts back, oldest first, every value and the own events older than the replay, for the sessions still pinned", () => {
    const file = new Map([
      ["mine", {
        own: [{ receivedAt: 10, source: "hook", payload: { hook_event_name: "SessionStart", session_id: "mine" } },
              { receivedAt: 50, source: "hook", payload: { hook_event_name: "Stop", session_id: "mine" } }],
        values: [{ receivedAt: 60, source: "internal", payload: { hook_event_name: "ModelObserved", session_id: "mine", model: "m" } }],
      }],
      ["unpinned-since", {
        own: [{ receivedAt: 5, source: "hook", payload: { hook_event_name: "SessionStart", session_id: "unpinned-since" } }],
        values: [],
      }],
    ]);
    const pushed: [string, number][] = [];
    const push = (p: Record<string, unknown>, _s: string, at: number) => pushed.push([p.hook_event_name as string, at]);
    // The replay's oldest event is at 50: the Stop at 50 comes back with it.
    expect(disk.restorePinnedHistory(file, 50, push, new Set(["mine"]))).toBe(2);
    expect(pushed).toEqual([["SessionStart", 10], ["ModelObserved", 60]]);
    pushed.length = 0;
    // Nothing replayed: everything kept comes back.
    disk.restorePinnedHistory(file, Infinity, push, new Set(["mine"]));
    expect(pushed).toEqual([["SessionStart", 10], ["Stop", 50], ["ModelObserved", 60]]);
    pushed.length = 0;
    expect(disk.restorePinnedHistory(file, Infinity, push, new Set())).toBe(0);
  });

  it("writes a few seconds after a pinned session changes, at once on the way out, and empties when the pins go", async () => {
    vi.useFakeTimers();
    try {
      const path = join(DIR, "kept.json");
      const writes: string[] = [];
      const writeFile = async (_p: string, text: string) => { writes.push(text); writeFileSync(path, text); };
      const keeper = disk.keepPinnedHistory(path, { writeFile, delayMs: 5_000 });
      // The write itself touches the real disk, which the fake clock does not
      // run: past the delay, wait for whatever write it started.
      const later = async () => { await vi.advanceTimersByTimeAsync(5_000); await keeper.flush(); };
      history.setPinnedSessions(["mine"]);
      admit({ hook_event_name: "SessionStart", session_id: "mine", cwd: "/w" });
      admit({ hook_event_name: "PostToolUse", session_id: "loose", cwd: "/w" });
      expect(writes).toHaveLength(0);
      await later();
      expect(writes).toHaveLength(1);
      expect(Object.keys(JSON.parse(writes[0]).sessions)).toEqual(["mine"]);
      // Another session's traffic does not write.
      admit({ hook_event_name: "PostToolUse", session_id: "loose", cwd: "/w" });
      await later();
      expect(writes).toHaveLength(1);
      // The way out writes what is pending at once.
      admit({ hook_event_name: "Stop", session_id: "mine" });
      await keeper.flush();
      expect(writes).toHaveLength(2);
      expect(names(JSON.parse(writes[1]).sessions.mine.own)).toEqual(["SessionStart", "Stop"]);
      // Unpinned: the file is emptied, once.
      history.setPinnedSessions([]);
      await later();
      expect(JSON.parse(readFileSync(path, "utf8")).sessions).toEqual({});
      history.setPinnedSessions([]);
      await later();
      expect(writes).toHaveLength(3);
      keeper.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the pins the deck holds", () => {
  it("are told to the store when read and when written, and a Clear takes every one off the way an Unpin does", async () => {
    const path = join(DIR, "list-marks.json");
    writeFileSync(path, JSON.stringify({ rev: 1, epoch: "x", entries: {} }));
    await readListMarks({ path });
    expect([...history.pinnedSessions()]).toEqual([]);
    await writeListMarks("agent-dag.listPinned", [{ id: "a", on: true }, { id: "b", on: true }], { path, now: 1_000 });
    expect([...history.pinnedSessions()].sort()).toEqual(["a", "b"]);
    const announce = vi.fn();
    expect(await unpinAllSessions({ path, announce, now: 2_000 })).toBe(2);
    expect([...history.pinnedSessions()]).toEqual([]);
    expect((await readListMarks({ path })).marks["agent-dag.listPinned"]).toEqual([]);
    expect(announce.mock.calls.map(c => c[0])).toContain("agent-dag.listPinned");
    // Nothing pinned: nothing written, nothing said.
    announce.mockClear();
    expect(await unpinAllSessions({ path, announce, now: 3_000 })).toBe(0);
    expect(announce).not.toHaveBeenCalled();
  });
});
