// A pinned row across a restart into an update, and a Clear (pinned-history-file.mjs,
// clear-route.mjs): the boot replay is told where it starts before it pushes
// anything, so what the deck kept on disk of a pinned session goes in front of
// it; and a Clear takes every pin off, and answers only after it has.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-pinned-restart-"));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CCDECK_HOME = join(DIR, "deck");
process.env.XDG_DATA_HOME = join(DIR, "data");
process.env.XDG_STATE_HOME = join(DIR, "state");
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.CODEX_HOME = join(DIR, "codex");
process.env.XDG_CONFIG_HOME = join(DIR, "config");
if (!resolve(process.env.CCDECK_HOME).startsWith(resolve(DIR))) throw new Error("sandbox escaped");

// @ts-expect-error — plain .mjs server module, no types
const mod = await import("../../server/index.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { handleClear } = await import("../../server/clear-route.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { restorePinnedHistory } = await import("../../server/pinned-history-file.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { pushEvent } = await import("../../server/event-pipeline.mjs");
const replayLog = mod.replayLog as (p: string, w?: string, o?: Record<string, unknown>) => Promise<number>;
type Env = { seq: number; receivedAt: number; payload: { hook_event_name?: string; session_id?: string } };
const eventsSince = mod.eventsSince as (seq: number) => Env[];

afterAll(() => rmTempDir(DIR));

let file = 0;
function log(lines: { at: number; payload: Record<string, unknown> }[]): string {
  const path = join(DIR, `events-${file++}.jsonl`);
  writeFileSync(path, lines.map((l, i) => JSON.stringify({ seq: i + 1, epoch: "old", receivedAt: l.at, source: "hook", payload: l.payload })).join("\n") + (lines.length ? "\n" : ""), "utf8");
  return path;
}

describe("the boot replay and what was kept on disk", () => {
  it("is told the oldest time it will replay, once, before it pushes anything, and what it puts back comes first", async () => {
    const path = log([
      { at: 5_000, payload: { hook_event_name: "PostToolUse", session_id: "busy", cwd: "/b", tool_name: "Bash" } },
      { at: 6_000, payload: { hook_event_name: "Stop", session_id: "mine" } },
      { at: 7_000, payload: { hook_event_name: "PostToolUse", session_id: "busy", cwd: "/b", tool_name: "Bash" } },
    ]);
    const kept = new Map([["mine", {
      own: [
        { receivedAt: 1_000, source: "hook", payload: { hook_event_name: "SessionStart", session_id: "mine", cwd: "/m" } },
        { receivedAt: 2_000, source: "hook", payload: { hook_event_name: "UserPromptSubmit", session_id: "mine", prompt: "ship it" } },
        // Also in the log: the replay brings it back, so it is not put back twice.
        { receivedAt: 6_000, source: "hook", payload: { hook_event_name: "Stop", session_id: "mine" } },
      ],
      values: [{ receivedAt: 3_000, source: "internal", payload: { hook_event_name: "SessionNamed", session_id: "mine", sessionName: "Ship" } }],
    }]]);
    const before = eventsSince(0).length;
    const calls: { oldest: number; held: number }[] = [];
    await replayLog(path, "", {
      beforeFirst: (oldest: number) => {
        calls.push({ oldest, held: eventsSince(0).length });
        restorePinnedHistory(kept, oldest, (payload: Record<string, unknown>, source: string, receivedAt: number) =>
          pushEvent(payload, source, { receivedAt, replay: true }), new Set(["mine"]));
      },
    });
    expect(calls).toEqual([{ oldest: 5_000, held: before }]);
    const added = eventsSince(0).slice(before).filter(e => e.payload.session_id === "mine");
    expect(added.map(e => e.payload.hook_event_name)).toEqual(["SessionStart", "UserPromptSubmit", "SessionNamed", "Stop"]);
    expect(added.map(e => e.seq)).toEqual([...added.map(e => e.seq)].sort((a, b) => a - b));
  });

  it("is not told anything when there is nothing to replay", async () => {
    const calls: number[] = [];
    await replayLog(log([]), "", { beforeFirst: (oldest: number) => calls.push(oldest) });
    await replayLog(join(DIR, "missing.jsonl"), "", { beforeFirst: (oldest: number) => calls.push(oldest) });
    expect(calls).toEqual([]);
  });
});

describe("a Clear", () => {
  function response() {
    const seen: string[] = [];
    const res = { headersSent: false, writeHead: () => { seen.push("answer"); res.headersSent = true; }, end: () => {}, setHeader: () => {} };
    return { res, seen };
  }

  it("takes every pin off, and answers once it has", async () => {
    const { res, seen } = response();
    const unpinAll = () => new Promise<number>(done => setTimeout(() => { seen.push("unpinned"); done(2); }, 20));
    await handleClear(res, { unpinAll });
    expect(seen).toEqual(["unpinned", "answer"]);
  });

  it("is still a Clear when the pins could not be taken off", async () => {
    const { res, seen } = response();
    await handleClear(res, { unpinAll: () => Promise.resolve(0) });
    await handleClear(res, {});
    expect(seen).toEqual(["answer"]);
  });
});
