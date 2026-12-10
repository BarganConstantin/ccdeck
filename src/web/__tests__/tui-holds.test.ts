// Which Claude session a live deck pane holds now (tui-holds.mjs): the tag the
// deck set on the pane names the session it started; after a /clear the same
// process goes on as a new one, and Claude Code's own record says which. A
// fake /proc and fake records stand in for this computer's.
import { describe, expect, it } from "vitest";

// @ts-expect-error — plain .mjs module, no types
const { heldSessions } = await import("../../server/tui-holds.mjs");

type Proc = { pid: number; ppid: number; start: string; cmd: string };

/** `/proc/<pid>/stat` with the parent as field 4 and the start as field 22. */
const stat = (p: Proc) => `${p.pid} (x) S ${p.ppid} ${Array(17).fill(0).join(" ")} ${p.start} 0 0`;

function io(procs: Proc[], records: Record<string, unknown>[], extra: { machine?: string } = {}) {
  const byPid = new Map(procs.map(p => [p.pid, p]));
  const files = new Map(records.map(r => [`/c/sessions/${r.pid}.json`, JSON.stringify(r)]));
  // The module joins paths with the host's separator; Windows gives `\c\sessions`.
  const slash = (p: string) => p.replace(/\\/g, "/");
  return {
    platform: "linux",
    claudeDir: "/c",
    readdir: (raw: string) => {
      const p = slash(raw);
      if (p === "/c/sessions") return records.map(r => `${r.pid}.json`);
      throw new Error("ENOENT");
    },
    readFile: (raw: string) => {
      const p = slash(raw);
      if (files.has(p)) return files.get(p);
      if (p === "/etc/machine-id" && extra.machine) return `${extra.machine}\n`;
      const m = /^\/proc\/(\d+)\/(stat|cmdline)$/.exec(p);
      const proc = m && byPid.get(Number(m[1]));
      if (!proc) throw new Error("ENOENT");
      return m![2] === "stat" ? stat(proc) : proc.cmd.split(" ").join("\0");
    },
    readlink: () => { throw new Error("ENOENT"); },
  };
}

const PANE = { name: "ccdeck-claude-aaaaaaaa", agent: "claude", sessionId: "old-id", panePid: 90, dead: false };
const SHELL = { pid: 90, ppid: 1, start: "100", cmd: "/bin/sh -c claude" };
const CLAUDE = { pid: 100, ppid: 90, start: "555", cmd: "/usr/local/bin/claude --resume old-id" };

describe("heldSessions", () => {
  it("names the session the pane's Claude process holds now, after a /clear", async () => {
    const held = await heldSessions([PANE], io([SHELL, CLAUDE], [{ pid: 100, sessionId: "new-id", procStart: "555", startedAt: 2 }]));
    expect([...held]).toEqual([["ccdeck-claude-aaaaaaaa", "new-id"]]);
  });

  it("finds it under the pane's process when Claude is its own pane process too", async () => {
    const pane = { ...PANE, panePid: 100 };
    const held = await heldSessions([pane], io([{ ...CLAUDE, ppid: 1 }], [{ pid: 100, sessionId: "new-id", procStart: "555" }]));
    expect(held.get(PANE.name)).toBe("new-id");
  });

  it("takes no record whose pid is now another process (a start time that differs)", async () => {
    const held = await heldSessions([PANE], io([SHELL, CLAUDE], [{ pid: 100, sessionId: "new-id", procStart: "999" }]));
    expect(held.size).toBe(0);
  });

  it("takes no background session, no `claude attach`, no record from another machine", async () => {
    const attach = { ...CLAUDE, cmd: "/usr/local/bin/claude attach x" };
    expect((await heldSessions([PANE], io([SHELL, CLAUDE], [{ pid: 100, sessionId: "n", procStart: "555", kind: "bg" }]))).size).toBe(0);
    expect((await heldSessions([PANE], io([SHELL, attach], [{ pid: 100, sessionId: "n", procStart: "555" }]))).size).toBe(0);
    const foreign = { pid: 100, sessionId: "n", procStart: "555", pidDomain: "linux:bbbb:pid:[4026531836]" };
    expect((await heldSessions([PANE], io([SHELL, CLAUDE], [foreign], { machine: "aaaa" }))).size).toBe(0);
  });

  it("looks only into live panes that are not attach wrappers, and reads nothing with none", async () => {
    const seen: string[] = [];
    const base = io([SHELL, CLAUDE], [{ pid: 100, sessionId: "new-id", procStart: "555" }]);
    const watch = { ...base, readdir: (p: string) => { seen.push(p); return base.readdir(p); } };
    expect((await heldSessions([{ ...PANE, dead: true }, { ...PANE, kind: "attach" }, { ...PANE, panePid: null }], watch)).size).toBe(0);
    expect(seen).toEqual([]);
  });

  it("takes the newest of two records under one pane", async () => {
    const child = { pid: 101, ppid: 100, start: "600", cmd: "/usr/local/bin/claude" };
    const held = await heldSessions([PANE], io([SHELL, CLAUDE, child], [
      { pid: 100, sessionId: "older", procStart: "555", startedAt: 1 },
      { pid: 101, sessionId: "newer", procStart: "600", startedAt: 5 },
    ]));
    expect(held.get(PANE.name)).toBe("newer");
  });
});
