// A session left idle keeps its name across a restart of the deck.
//
// A restart replays only the newest part of the event log, so the name a
// session was given early in a long day can fall outside it, and an idle
// session sends no hook until its next prompt. Its row read as its folder or
// its first prompt until then (owner, 2026-12-03). Recovery now reads an idle
// session's transcript as it reads a busy one's, so the name comes back at
// once. The fixtures are built here; no real transcript is read.
import { afterAll, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rmTempDir } from "./rm-temp-dir";
import { applyEvent, initialState } from "../reducer";
import { sessionNames } from "../rail-row-copy";
// @ts-expect-error server module
import { createClaudeRecovery } from "../../server/claude-recovery.mjs";
// @ts-expect-error server module
import { ccProjectSlug } from "../../server/claude-dir.mjs";
// @ts-expect-error server module
import { connectEventSink } from "../../server/event-sink.mjs";

const dir = mkdtempSync(join(tmpdir(), "ccdeck-recovery-idle-name-"));
mkdirSync(join(dir, "sessions"));
const transcripts = join(dir, "projects", ccProjectSlug(dir));
mkdirSync(transcripts, { recursive: true });
afterAll(() => rmTempDir(dir));
const fingerprint = "Thu Dec 3 09:00:00 2026";

it("names an idle recovered session from its transcript, before its next prompt", async () => {
  const sid = "idle-named";
  writeFileSync(join(dir, "sessions", "41.json"), JSON.stringify({
    pid: 41, sessionId: sid, cwd: dir, procStart: fingerprint, pidDomain: process.platform, status: "idle", updatedAt: 5,
  }));
  writeFileSync(join(transcripts, `${sid}.jsonl`), [
    { type: "user", message: { content: "as a client app, add the login page" } },
    { type: "custom-title", customTitle: "client login", sessionId: sid },
    { type: "assistant", message: { model: "claude-test" } },
  ].map(r => JSON.stringify(r) + "\n").join(""));

  const pushed: any[] = [];
  connectEventSink((raw: any) => { pushed.push(raw); });
  const recovered: any[] = [];
  const recovery = createClaudeRecovery({ home: dir, enabled: () => true,
    starts: async () => new Map([[41, fingerprint]]), emit: (e: any) => recovered.push(e) });
  await recovery.scan();
  recovery.stop();

  expect(recovered).toEqual([expect.objectContaining({ session_id: sid, recovery_active: false })]);
  await vi.waitFor(() => expect(pushed).toContainEqual(expect.objectContaining({
    hook_event_name: "SessionNamed", session_id: sid, sessionName: "client login",
  })));

  // The row as the replay left it (its naming event older than the replay),
  // then the recovery, then the name: the row reads the name, not the folder.
  const state = initialState();
  const at = Date.now();
  applyEvent(state, { seq: 1, receivedAt: at - 60_000, source: "hook", payload: { hook_event_name: "SessionStart", session_id: sid, cwd: dir } });
  applyEvent(state, { seq: 2, receivedAt: at - 50_000, source: "hook", payload: { hook_event_name: "Stop", session_id: sid, cwd: dir } });
  expect(sessionNames(state.agents.get(sid)!).title).not.toBe("client login");
  applyEvent(state, { seq: 3, receivedAt: at, source: "hook", payload: recovered[0] });
  const named = pushed.find(e => e.hook_event_name === "SessionNamed");
  applyEvent(state, { seq: 4, receivedAt: at + 1, source: "internal", payload: named });
  expect(sessionNames(state.agents.get(sid)!).title).toBe("client login");
});
