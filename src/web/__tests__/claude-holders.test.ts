// How many live Claude Code processes hold a session: read off the records
// Claude Code writes for each live session (<config dir>/sessions/<pid>.json),
// which follow the process through /clear, /resume and /branch. A record
// counts only while the process under its pid is the one that wrote it.
// Everything is a fixture: no real record, process table or pid is read.
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { claudeHolderCount } from "../../server/claude-holders.mjs";

const SID = "3f0e8a52-6c1d-4b7e-9a2f-5d4c3b2a1f00";
const OTHER = "3f0e8a52-6c1d-4b7e-9a2f-5d4c3b2a1f01";
const DIR = "/fixture/claude";
const START = "Fri Dec  4 08:23:23 2026";

type Rec = { pid: number; sessionId: string; procStart?: string; kind?: string };
function deps(records: Rec[], table: Array<{ pid: number; start: string; cmd: string }>, platform = "darwin") {
  const files = new Map(records.map(r => [join(DIR, "sessions", `${r.pid}.json`), JSON.stringify(r)]));
  return {
    platform,
    claudeDir: DIR,
    readdir: (p: string) => {
      if (p !== join(DIR, "sessions")) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return [...records.map(r => `${r.pid}.json`), `${records[0]?.pid ?? 1}.ab12cd.key`];
    },
    readFile: (p: string) => {
      const text = files.get(p);
      if (text === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return text;
    },
    processTable: async () => table.map(t => ({ pid: t.pid, ppid: 1, tty: "/dev/ttys001", start: t.start, cmd: t.cmd })),
  };
}

describe("the live Claude processes that hold a session", () => {
  it("counts each process whose record names the session and whose start time matches", async () => {
    const d = deps(
      [{ pid: 501, sessionId: SID, procStart: START }, { pid: 502, sessionId: SID, procStart: START }],
      [{ pid: 501, start: START, cmd: "claude" }, { pid: 502, start: START, cmd: "claude --resume x" }],
    );
    expect(await claudeHolderCount(SID, d)).toBe(2);
  });

  it("leaves out a record left by an ended Claude, a recycled pid and another session's record", async () => {
    const d = deps(
      [
        { pid: 501, sessionId: SID, procStart: START },
        { pid: 503, sessionId: SID, procStart: START },
        { pid: 504, sessionId: SID, procStart: START },
        { pid: 505, sessionId: OTHER, procStart: START },
      ],
      [
        { pid: 501, start: START, cmd: "claude" },
        { pid: 504, start: "Sat Dec  5 01:00:00 2026", cmd: "vim" },
        { pid: 505, start: START, cmd: "claude" },
      ],
    );
    expect(await claudeHolderCount(SID, d)).toBe(1);
  });

  it("matches the id whatever its case, and answers 0 with no records at all", async () => {
    const d = deps([{ pid: 501, sessionId: SID.toUpperCase(), procStart: START }], [{ pid: 501, start: START, cmd: "claude" }]);
    expect(await claudeHolderCount(SID, d)).toBe(1);
    expect(await claudeHolderCount(SID, { ...d, readdir: () => { throw new Error("ENOENT"); } })).toBe(0);
  });

  it("counts a record without a start time only while its pid runs Claude", async () => {
    const d = deps(
      [{ pid: 501, sessionId: SID }, { pid: 502, sessionId: SID }],
      [{ pid: 501, start: START, cmd: "/home/u/.local/share/claude/versions/2.1.336" }, { pid: 502, start: START, cmd: "bash" }],
    );
    expect(await claudeHolderCount(SID, d)).toBe(1);
  });

  it("on Windows, where there is no process table here, counts a record while its pid is alive", async () => {
    const d = deps([{ pid: 501, sessionId: SID, procStart: START }, { pid: 502, sessionId: SID, procStart: START }], [], "win32");
    const alive = (pid: number) => pid === 501;
    expect(await claudeHolderCount(SID, { ...d, alive })).toBe(1);
  });
});
