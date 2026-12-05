import { describe, it, expect } from "vitest";
// @ts-expect-error plain .mjs
import { utf8Locale, withUtf8Locale } from "../../server/utf8-locale.mjs";
// @ts-expect-error plain .mjs
import { launchCommand } from "../../server/terminal-sessions.mjs";
// @ts-expect-error plain .mjs
import { engineEnv } from "../../server/pro-engine-client.mjs";

describe("a UTF-8 locale for the programs a pane runs (pbcopy reads Mac Roman without one)", () => {
  it("adds one on macOS when the deck has none (Dock, login item, launchd)", () => {
    expect(utf8Locale({}, "darwin")).toEqual({ LC_CTYPE: "UTF-8" });
    expect(utf8Locale({ LANG: "C" }, "darwin")).toEqual({ LC_CTYPE: "UTF-8" });
    expect(utf8Locale({ LANG: "" }, "darwin")).toEqual({ LC_CTYPE: "UTF-8" });
  });
  it("uses a locale glibc knows on Linux", () => {
    expect(utf8Locale({}, "linux")).toEqual({ LC_CTYPE: "C.UTF-8" });
  });
  it("keeps the user's UTF-8 locale, whichever variable carries it", () => {
    expect(utf8Locale({ LANG: "ro_RO.UTF-8" }, "darwin")).toEqual({});
    expect(utf8Locale({ LC_CTYPE: "en_US.utf8" }, "linux")).toEqual({});
    expect(utf8Locale({ LC_ALL: "en_US.UTF-8", LANG: "C" }, "darwin")).toEqual({});
  });
  it("replaces a non-UTF-8 LC_ALL, which would beat LC_CTYPE", () => {
    expect(utf8Locale({ LC_ALL: "C", LANG: "en_US.UTF-8" }, "darwin")).toEqual({ LC_ALL: "UTF-8", LC_CTYPE: "UTF-8" });
  });
  it("leaves Windows alone", () => {
    expect(utf8Locale({}, "win32")).toEqual({});
  });
  it("withUtf8Locale keeps every other variable", () => {
    expect(withUtf8Locale({ PATH: "/bin" }, "darwin")).toEqual({ PATH: "/bin", LC_CTYPE: "UTF-8" });
  });

  it("tmux gets the locale as -e for the pane, and nothing when none is given", () => {
    const base = { name: "n", cwd: "/tmp", cols: 80, rows: 24, argv: ["sh"], agent: "claude", kind: "launch" };
    const withLoc: string[] = launchCommand({ ...base, locale: { LC_CTYPE: "UTF-8" } });
    const i = withLoc.indexOf("LC_CTYPE=UTF-8");
    expect(withLoc[i - 1]).toBe("-e");
    expect(launchCommand(base).some((a: string) => a.startsWith("LC_CTYPE"))).toBe(false);
  });

  it("the engine's environment carries it on a deck without one (macOS only differs by the value)", () => {
    const env = engineEnv({ PATH: "/bin" }, true);
    if (process.platform === "win32") expect(env.LC_CTYPE).toBeUndefined();
    else expect(`${env.LC_CTYPE ?? ""}`).toMatch(/UTF-8/);
    expect(engineEnv({ PATH: "/bin", LANG: "ro_RO.UTF-8" }, true).LC_CTYPE).toBeUndefined();
  });
});
