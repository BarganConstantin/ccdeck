// `claude --print /usage` writes a transcript of its own. Where the CLI takes
// --no-session-persistence the quota poll asks for none; elsewhere the call is
// the one it always was, and what comes back is read the same way.
import { describe, expect, it } from "vitest";
// @ts-expect-error — .mjs server module, no types
import { NO_SESSION_PERSISTENCE_SINCE, claudeVersionOf, forgetClaudeVersions, runUsageOnce } from "../../server/quota-cli.mjs";

const OUTPUT = "Claude Code usage\nSubscription: Max\nCurrent session: 12% used (resets 4:09pm)\nCurrent week (all models): 34% used (resets Dec 4 at 9am)\n";

function probe(version: string | undefined) {
  const calls: string[][] = [];
  const runImpl = async (_bin: string, args: string[]) => {
    calls.push(args);
    return { ok: true, code: 0, stdout: OUTPUT, stderr: "" };
  };
  return { calls, run: () => runUsageOnce("claude", { versionOf: async () => version, runImpl }) };
}

describe("quota probe session persistence", () => {
  it("asks for no saved session from the first version that has the flag", async () => {
    for (const v of [NO_SESSION_PERSISTENCE_SINCE, "2.1.116", "3.0.0"]) {
      const p = probe(v);
      await p.run();
      expect(p.calls).toEqual([["--print", "/usage", "--no-session-persistence"]]);
    }
    expect(NO_SESSION_PERSISTENCE_SINCE).toBe("2.0.63");
  });

  it("keeps the old call for an older or unknown version", async () => {
    for (const v of ["2.0.62", "1.0.126", undefined]) {
      const p = probe(v);
      await p.run();
      expect(p.calls).toEqual([["--print", "/usage"]]);
    }
  });

  it("reads the quota output the same either way", async () => {
    const a = await probe("2.1.116").run();
    const b = await probe(undefined).run();
    expect(a).toEqual(b);
    expect(a.cliOk).toBe(true);
    expect(a.parsed).toBeTruthy();
  });

  it("learns a version from the install layout first, then from --version, once", async () => {
    forgetClaudeVersions();
    expect(await claudeVersionOf("/a/claude", { installs: () => [{ bin: "/a/claude", version: "2.1.5" }], runImpl: async () => { throw new Error("no"); } })).toBe("2.1.5");
    let asked = 0;
    const runImpl = async () => { asked++; return { ok: true, stdout: "2.1.116 (Claude Code)\n" }; };
    expect(await claudeVersionOf("claude", { installs: () => [], runImpl })).toBe("2.1.116");
    expect(await claudeVersionOf("claude", { installs: () => [], runImpl })).toBe("2.1.116");
    expect(asked).toBe(1);
    forgetClaudeVersions();
    expect(await claudeVersionOf("odd", { installs: () => [], runImpl: async () => ({ ok: false, stdout: "" }) })).toBeUndefined();
    forgetClaudeVersions();
  });

  it("falls back to the old call, once and for good, when the CLI refuses the flag", async () => {
    forgetClaudeVersions();
    const calls: string[][] = [];
    const runImpl = async (_bin: string, args: string[]) => {
      calls.push(args);
      return args.includes("--no-session-persistence")
        ? { ok: false, code: 1, stdout: "", stderr: "error: unknown option '--no-session-persistence'\n" }
        : { ok: true, code: 0, stdout: OUTPUT, stderr: "" };
    };
    const once = () => runUsageOnce("refuses", { versionOf: async () => "9.0.0", runImpl });
    const first = await once();
    expect(first.cliOk).toBe(true);
    expect(first.parsed).toBeTruthy();
    await once();
    expect(calls).toEqual([
      ["--print", "/usage", "--no-session-persistence"],
      ["--print", "/usage"],
      ["--print", "/usage"],
    ]);
    forgetClaudeVersions();
  });

  it("does not retry a run that failed for another reason", async () => {
    forgetClaudeVersions();
    const calls: string[][] = [];
    const runImpl = async (_bin: string, args: string[]) => {
      calls.push(args);
      return { ok: false, code: 1, stdout: "", stderr: "Not logged in\n" };
    };
    await runUsageOnce("offline", { versionOf: async () => "2.1.116", runImpl });
    expect(calls).toEqual([["--print", "/usage", "--no-session-persistence"]]);
    forgetClaudeVersions();
  });
});
