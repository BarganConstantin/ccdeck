// "For the remote sessions the names are not correct" (owner feedback,
// 2026-12-07). A session of this machine reads title + the task a person last
// asked it; one read over SSH read the folder alone, so every remote session of
// a project looked the same. The answering deck now sends `task`, and a remote
// row is named by the same rule (sessionNames) as a local one.
import { describe, expect, it } from "vitest";
import { applyEvent, initialState } from "../reducer";
import type { HookEnvelope } from "../types";
import { toRemoteRow, type RemoteSession } from "../device-groups";
import { namesLine, sessionNames, sessionTask } from "../rail-row-copy";
import { railLine } from "../rail-row-copy";
import { remotePaneName } from "../remote-panes";
// @ts-expect-error — plain .mjs module, no types
const { summarizeSessions } = await import("../../server/session-summary.mjs");
// @ts-expect-error — plain .mjs module, no types
const { remoteSessions } = await import("../../server/device-remote.mjs");

const T0 = 3_000_000;
const SID = "sess-task";
type Step = Record<string, unknown> & { hook_event_name: string; at?: number };

function envs(steps: Step[], sid = SID): HookEnvelope[] {
  return steps.map(({ at, ...step }, i) => ({
    seq: i + 1, receivedAt: T0 + (at ?? i * 1000), source: "hook", payload: { session_id: sid, cwd: "/r/proj", ...step },
  }) as HookEnvelope);
}
const rowOf = (list: HookEnvelope[], sid = SID) =>
  summarizeSessions(list, { now: T0 + 60_000 }).find((r: { id: string }) => r.id === sid);
const prompt = (text: string, at?: number): Step => ({ hook_event_name: "UserPromptSubmit", prompt: text, ...(at != null ? { at } : {}) });
const NOTICE = "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command done</summary>\n</task-notification>";
const AGENT = '<agent-message from="Lens B">\nreport\n</agent-message>';

describe("a summary row's task", () => {
  it("is the newest prompt a person typed", () => {
    const row = rowOf(envs([{ hook_event_name: "SessionStart" }, prompt("fix login"), prompt("now the logout page")]));
    expect(row.task).toBe("now the logout page");
  });
  it("skips an injected notice or agent message", () => {
    expect(rowOf(envs([prompt("fix login"), prompt(NOTICE), prompt(AGENT)])).task).toBe("fix login");
    expect(rowOf(envs([prompt(NOTICE)])).task).toBeUndefined();
  });
  it("is the first non-blank line, whitespace collapsed", () => {
    expect(rowOf(envs([prompt("\n\n  refactor   the   api \nand more lines\nand more")])).task).toBe("refactor the api");
  });
  it("is capped at 160 characters like the web's promptLine", () => {
    const task = rowOf(envs([prompt("x".repeat(400))])).task;
    expect(task).toHaveLength(160);
    expect(task.endsWith("…")).toBe(true);
  });
  it("is absent, and every other field the same, for a session nobody typed to", () => {
    const row = rowOf(envs([{ hook_event_name: "SessionStart" }]));
    expect("task" in row).toBe(false);
    expect(Object.keys(row)).toEqual(["id", "provider", "cwd", "project", "name", "model", "state", "since", "startedAt", "lastEventAt", "waiting", "turnEndedAt", "turnStartedAt", "closed", "neverPrompted", "toolErrorCount", "stopFailure", "job", "background"]);
  });
});

describe("the task rule is the canvas's own (mirror)", () => {
  const streams: Record<string, Step[]> = {
    plain: [{ hook_event_name: "SessionStart" }, prompt("one"), prompt("two")],
    notices: [prompt("real ask"), prompt(NOTICE), prompt(AGENT), prompt('Another Claude session sent a message while you were working:\n<cross-session-message from="x">hi</cross-session-message>')],
    onlyNotices: [prompt(NOTICE), prompt(AGENT)],
    multiline: [prompt("\n\n   first   line  \nsecond line")],
    long: [prompt("é".repeat(300) + " tail")],
    outOfOrder: [prompt("newer", 5000), prompt("older", 1000)],
    mentionsTag: [prompt("what does <task-notification> mean in the docs?")],
    redelivered: [prompt("same", 1000), prompt("same", 1500), prompt("next", 9000)],
    ties: [prompt("a", 4000), prompt("b", 4000)],
  };
  for (const [name, steps] of Object.entries(streams)) {
    it(`agrees after every event: ${name}`, () => {
      let state = initialState();
      const list = envs(steps);
      const seen: HookEnvelope[] = [];
      for (const env of list) {
        seen.push(env);
        state = applyEvent(state, env);
        const web = sessionTask(state.agents.get(SID)!);
        const server = rowOf(seen)?.task ?? "";
        expect(server).toBe(web);
      }
    });
  }
});

describe("remoteSessions reads task", () => {
  const dev = { id: "d1", name: "Mac" };
  const base = { id: "s1", provider: "claude", state: "idle", cwd: "/a/app", project: "app" };
  it("keeps it, without what cannot be shown, capped", () => {
    expect(remoteSessions([{ ...base, task: "fix\u0007 the ‮bug" }], dev)[0].task).toBe("fix the bug");
    expect(remoteSessions([{ ...base, task: "y".repeat(900) }], dev)[0].task).toHaveLength(300);
  });
  it("is null from a deck that sends none, or sends rubbish", () => {
    expect(remoteSessions([base], dev)[0].task).toBeNull();
    expect(remoteSessions([{ ...base, task: 42 }], dev)[0].task).toBeNull();
    expect(remoteSessions([{ ...base, task: "" }], dev)[0].task).toBeNull();
  });
});

const NOW = 1_700_000_000_000;
const remote = (over: Partial<RemoteSession> = {}): RemoteSession => ({
  key: "d1:s1", id: "s1", device: { id: "d1", name: "Mac" }, provider: "claude", cwd: "/home/me/app", project: "app",
  name: null, task: null, model: null, state: "idle", since: null, startedAt: null, lastEventAt: null, waiting: null, ...over,
});

describe("a remote row is named as a local one", () => {
  it("reads title + task, as sessionNames says it for the same session", () => {
    const row = toRemoteRow(remote({ task: "fix the login redirect" }), null, NOW);
    const local = sessionNames({ label: "app", cwdBasename: "app", prompts: [{ at: 1, text: "fix the login redirect" }] as never, firstPrompt: undefined });
    expect(row.label).toBe(local.title);
    expect(row.task).toBe(local.task);
    expect(row.folder).toBe(local.folder);
    expect(railLine(row, 1)).toEqual({ kind: "words", text: "fix the login redirect" });
  });
  it("a named session keeps its folder and adds the task", () => {
    const row = toRemoteRow(remote({ name: "retention job", task: "check the cron" }), null, NOW);
    expect(row.label).toBe("retention job");
    expect(namesLine({ title: row.label, folder: row.folder, task: row.task })).toBe("app · check the cron");
  });
  it("a task that only says the title again is left out", () => {
    expect(toRemoteRow(remote({ name: "Release", task: "release" }), null, NOW).task).toBeUndefined();
  });
  it("an old deck's row (no task) is exactly what it was", () => {
    const old = toRemoteRow(remote({ task: undefined }), null, NOW);
    expect(old.label).toBe("app");
    expect(old.task).toBeUndefined();
    expect(old.fullTask).toBeUndefined();
    expect(old.folder).toBeUndefined();
    const named = toRemoteRow(remote({ name: "ops", task: undefined }), null, NOW);
    expect(named.label).toBe("ops");
    expect(named.folder).toBe("app");
    expect(named.task).toBeUndefined();
    expect(toRemoteRow(remote({ cwd: null, project: null }), null, NOW).label).toBe("s1");
  });
  it("two sessions of one folder with different prompts read differently", () => {
    const a = toRemoteRow(remote({ key: "d1:a", id: "a", task: "fix login" }), null, NOW);
    const b = toRemoteRow(remote({ key: "d1:b", id: "b", task: "write the docs" }), null, NOW);
    expect(a.label).toBe(b.label);
    expect(railLine(a, 1)).not.toEqual(railLine(b, 1));
  });
});

describe("a remote pane's tab name", () => {
  const a = remote({ key: "d1:a", id: "aaaa1111-0000", task: "fix login" });
  const b = remote({ key: "d1:b", id: "bbbb2222-0000", task: "write the docs" });
  const c = remote({ key: "d1:c", id: "cccc3333-0000", task: "fix login" });
  it("is the title alone when nothing else reads the same", () => {
    expect(remotePaneName(a, [a])).toBe("app");
    expect(remotePaneName(remote({ name: "ops" }), [])).toBe("ops");
  });
  it("adds the task among sessions of one title, as a local tab does", () => {
    expect(remotePaneName(a, [a, b])).toBe("app · fix login");
    expect(remotePaneName(b, [a, b])).toBe("app · write the docs");
  });
  it("falls to the id tail only when the tasks read alike too", () => {
    expect(remotePaneName(a, [a, c])).toMatch(/^app · [0-9a-z]+$/);
    expect(remotePaneName(a, [a, c])).not.toBe(remotePaneName(c, [a, c]));
  });
  it("is never an 8-character id when a task or folder exists", () => {
    expect(remotePaneName(remote({ cwd: null, project: null, task: "fix login" }), [])).toBe("fix login");
    expect(remotePaneName(remote({ cwd: "/x/y/proj", project: null }), [])).toBe("proj");
    expect(remotePaneName(remote({ id: "abcdef0123456", cwd: null, project: null }), [])).toBe("abcdef01");
  });
});
