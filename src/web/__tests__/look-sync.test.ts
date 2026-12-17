import { describe, expect, it } from "vitest";
import { followLook, type LookSetters } from "../look-sync";
import { CHARACTER_ENABLED_KEY } from "../appearance";
import { CHARACTER_KEY } from "../character";
import { DENSITY_KEY, TEXT_SIZE_KEY } from "../reading-preferences";
import { THEME_KEY } from "../theme";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function recorder() {
  const calls: [string, unknown][] = [];
  const set: LookSetters = {
    setTextSize: v => calls.push(["textSize", v]),
    setDensity: v => calls.push(["density", v]),
    setTheme: v => calls.push(["theme", v]),
    setCharacterEnabled: v => calls.push(["characterEnabled", v]),
    setCharacter: v => calls.push(["character", v]),
  };
  return { calls, set };
}

describe("the look follows the other windows", () => {
  it("applies a theme another window chose, and only that", () => {
    const { calls, set } = recorder();
    followLook({ key: THEME_KEY, newValue: "light" }, set);
    expect(calls).toEqual([["theme", "light"]]);
  });

  it("applies each of the other global look keys", () => {
    for (const [key, value, name, want] of [
      [TEXT_SIZE_KEY, "larger", "textSize", "larger"],
      [DENSITY_KEY, "comfortable", "density", "comfortable"],
      [CHARACTER_ENABLED_KEY, "0", "characterEnabled", false],
      [CHARACTER_KEY, "fox", "character", "fox"],
    ] as const) {
      const { calls, set } = recorder();
      followLook({ key, newValue: value }, set);
      expect(calls).toEqual([[name, want]]);
    }
  });

  it("ignores keys that are not the look", () => {
    const { calls, set } = recorder();
    followLook({ key: "agent-dag.layout", newValue: "x" }, set);
    expect(calls).toEqual([]);
  });

  it("falls back to the defaults when a stored value is cleared or unknown", () => {
    const { calls, set } = recorder();
    followLook({ key: THEME_KEY, newValue: "nonsense" }, set);
    followLook({ key: null, newValue: null }, set);
    const themes = calls.filter(c => c[0] === "theme").map(c => c[1]);
    expect(themes).toHaveLength(2);
    expect(themes[0]).toBe(themes[1]);
    expect(calls.map(c => c[0]).sort()).toEqual(["character", "characterEnabled", "density", "textSize", "theme", "theme"]);
  });

  it("is wired through the theme's own setter and never writes", () => {
    const src = readFileSync(fileURLToPath(new URL("../look-sync.ts", import.meta.url)), "utf8");
    expect(src).not.toMatch(/writeStored|setItem/);
    const hook = readFileSync(fileURLToPath(new URL("../use-appearance.ts", import.meta.url)), "utf8");
    expect(hook).toContain("followLook(event, { setTextSize, setDensity, setTheme, setCharacterEnabled, setCharacter })");
  });
});
