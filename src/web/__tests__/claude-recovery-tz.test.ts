import { afterAll, afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rmTempDir } from "./rm-temp-dir";
// @ts-expect-error server module
import { createClaudeRecovery, claudeProcessStarts, sameProcessStart } from "../../server/claude-recovery.mjs";
// @ts-expect-error server module
import { parseProcStat } from "../../server/process-identity.mjs";

const realTz = process.env.TZ;
afterEach(() => { if (realTz === undefined) delete process.env.TZ; else process.env.TZ = realTz; });

// Same cases under a zone behind UTC with DST and under UTC itself.
describe.each(["America/Chicago", "UTC"])("sameProcessStart under TZ=%s", tz => {
  it("matches a UTC record against ps output in UTC (the issue's case)", () => {
    process.env.TZ = tz;
    expect(sameProcessStart("Thu Dec 10 16:22:56 2026", "Thu Dec 10 16:22:56 2026")).toBe(true);
    expect(sameProcessStart("Thu Dec 10 16:22:56 2026", "Thu Dec 10 16:22:57 2026")).toBe(false);
  });
  it("still matches an older record written in local time", () => {
    process.env.TZ = tz;
    // Winter: Chicago is UTC-6. Summer: UTC-5.
    const winter = tz === "UTC" ? "Thu Dec 10 16:22:56 2026" : "Thu Dec 10 10:22:56 2026";
    expect(sameProcessStart("Thu Dec 10 16:22:56 2026", winter)).toBe(true);
    const summer = tz === "UTC" ? "Wed Jul 15 16:22:56 2026" : "Wed Jul 15 11:22:56 2026";
    expect(sameProcessStart("Wed Jul 15 16:22:56 2026", summer)).toBe(true);
  });
  it("collapses padded days", () => {
    process.env.TZ = tz;
    expect(sameProcessStart("Tue Dec  1 08:00:00 2026", "Tue Dec 1 08:00:00 2026")).toBe(true);
    expect(sameProcessStart(" Tue Dec 1 08:00:00 2026 ", "Tue Dec  1 08:00:00 2026")).toBe(true);
  });
  it("compares Linux clock ticks as exact strings and never against lstart", () => {
    process.env.TZ = tz;
    expect(sameProcessStart("21528170", "21528170")).toBe(true);
    expect(sameProcessStart("21528170", "21528171")).toBe(false);
    expect(sameProcessStart("21528170", "Thu Dec 10 16:22:56 2026")).toBe(false);
    expect(sameProcessStart("Thu Dec 10 16:22:56 2026", "21528170")).toBe(false);
  });
  it("matches Linux ticks against an older lstart record through the boot-time second", () => {
    process.env.TZ = tz;
    const second = Date.UTC(2026, 11, 10, 16, 22, 56) / 1000;
    const local = tz === "UTC" ? "Thu Dec 10 16:22:56 2026" : "Thu Dec 10 10:22:56 2026";
    expect(sameProcessStart("21528170", "Thu Dec 10 16:22:56 2026", second)).toBe(true);
    expect(sameProcessStart("21528170", local, second)).toBe(true);
    expect(sameProcessStart("21528170", local, second + 1)).toBe(true);
    expect(sameProcessStart("21528170", local, second + 3)).toBe(false);
    expect(sameProcessStart("21528170", local, undefined)).toBe(false);
  });
  it("fails closed on empty or garbage values", () => {
    process.env.TZ = tz;
    for (const bad of ["", "   ", "garbage", "Thu Foo 10 16:22:56 2026", undefined, null, 5])
      expect(sameProcessStart("Thu Dec 10 16:22:56 2026", bad)).toBe(false);
    expect(sameProcessStart(undefined, "Thu Dec 10 16:22:56 2026")).toBe(false);
    expect(sameProcessStart("garbage", "garbage")).toBe(false);
  });
});

const dir = mkdtempSync(join(tmpdir(), "ccdeck-claude-recovery-tz-"));
const sessions = join(dir, "sessions"); mkdirSync(sessions);
afterAll(() => rmTempDir(dir));
let nextPid = 500;
function register(extras: Record<string, unknown>) {
  const pid = nextPid++;
  const sessionId = `s${pid}`;
  writeFileSync(join(sessions, `${pid}.json`), JSON.stringify({ pid, sessionId, cwd: dir, status: "idle", updatedAt: 1, ...extras }));
  return { pid, sessionId };
}
async function recover(platform: string, starts: Map<number, string>, domain = () => ({ machine: "", ns: "" })) {
  const events: any[] = [], enriched: any[] = [];
  const recovery = createClaudeRecovery({ home: dir, platform, domain, enabled: () => true, starts: async () => starts,
    emit: (e: any) => events.push(e), enrich: (raw: any) => enriched.push(raw) });
  await recovery.scan(); recovery.stop();
  return { events, enriched };
}

describe("recovery across platforms", () => {
  const machine = "0123abcdef0123abcdef0123abcdef01", ns = "pid:[4026531836]";
  const here = () => ({ machine, ns: `${ns}` });

  it("recovers a Linux record (ticks, linux:<machine>:pid:[ns]) from this host", async () => {
    const { pid, sessionId } = register({ pidDomain: `linux:${machine}:pid:[4026531836]`, procStart: "21528170" });
    const { events, enriched } = await recover("linux", new Map([[pid, "21528170"]]), here);
    expect(events).toEqual([expect.objectContaining({ hook_event_name: "ClaudeSessionRecovered", session_id: sessionId, recovery_active: false })]);
    expect(enriched).toEqual([expect.objectContaining({ session_id: sessionId })]);
  });

  it("skips a Linux record from another machine, another namespace, or with other ticks", async () => {
    const otherMachine = register({ pidDomain: "linux:ffffffffffffffffffffffffffffffff:pid:[4026531836]", procStart: "7" });
    const otherNs = register({ pidDomain: `linux:${machine}:pid:[4026532000]`, procStart: "7" });
    const reused = register({ pidDomain: `linux:${machine}:pid:[4026531836]`, procStart: "7" });
    const { events } = await recover("linux", new Map([[otherMachine.pid, "7"], [otherNs.pid, "7"], [reused.pid, "8"]]), here);
    expect(events).toEqual([]);
  });

  it("recovers an older Linux record (bare platform, lstart in local time) through boot seconds", async () => {
    process.env.TZ = "America/Chicago";
    const { pid, sessionId } = register({ pidDomain: "linux", procStart: "Thu Dec 10 10:22:56 2026" });
    const starts = Object.assign(new Map([[pid, "21528170"]]), { seconds: new Map([[pid, Date.UTC(2026, 11, 10, 16, 22, 56) / 1000]]) });
    const { events } = await recover("linux", starts, here);
    expect(events).toEqual([expect.objectContaining({ session_id: sessionId })]);
  });

  it("recovers a macOS record written in UTC while the deck runs in Chicago time", async () => {
    process.env.TZ = "America/Chicago";
    const { pid, sessionId } = register({ pidDomain: "darwin:abc", procStart: "Thu Dec 10 16:22:56 2026" });
    const { events } = await recover("darwin", new Map([[pid, "Thu Dec 10 16:22:56 2026"]]));
    expect(events).toEqual([expect.objectContaining({ session_id: sessionId })]);
  });

  it("recovers an older macOS record written in local time", async () => {
    process.env.TZ = "America/Chicago";
    const { pid, sessionId } = register({ pidDomain: "darwin", procStart: "Thu Dec 10 10:22:56 2026" });
    const { events } = await recover("darwin", new Map([[pid, "Thu Dec 10 16:22:56 2026"]]));
    expect(events).toEqual([expect.objectContaining({ session_id: sessionId })]);
  });
});

// A real child process, on the two platforms Claude Code writes these records
// on: Linux reads /proc, macOS asks ps for lstart in UTC. Windows records are
// left to the live hooks, so there is nothing to read there.
describe("a real child process", () => {
  it.skipIf(!['darwin', 'linux'].includes(process.platform))("reads its start the way this platform's records write it", async () => {
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      const pid = child.pid!;
      const found = await claudeProcessStarts([pid]);
      expect(found.complete).toBe(true);
      if (process.platform === "linux") {
        expect(found.get(pid)).toBe(parseProcStat(readFileSync(`/proc/${pid}/stat`, "utf8")).start);
        expect(found.get(pid)).toMatch(/^\d+$/);
      } else {
        const utc = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC0" } });
        expect(found.get(pid)).toBe(utc.toString().trim().replace(/\s+/g, " "));
      }
    } finally { child.kill(); }
  });
  it.skipIf(!['darwin', 'linux'].includes(process.platform))("matches what ps prints as lstart, in local time and in UTC", async () => {
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      const pid = child.pid!;
      const found = await claudeProcessStarts([pid]);
      for (const TZ of [process.env.TZ ?? "", "UTC0", "America/Chicago"]) {
        const lstart = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { env: { ...process.env, LC_ALL: "C", TZ } }).toString();
        if (TZ) process.env.TZ = TZ; else delete process.env.TZ;
        expect(sameProcessStart(found.get(pid), lstart, found.seconds?.get(pid))).toBe(true);
      }
    } finally { child.kill(); }
  });
});
