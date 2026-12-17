import { describe, expect, it } from "vitest";
import { followLook, type LookSetters } from "../look-sync";
import { CHARACTER_ENABLED_KEY } from "../appearance";
import { CHARACTER_KEY } from "../character";
import { DENSITY_KEY, TEXT_SIZE_KEY } from "../reading-preferences";
import { THEME_KEY, nextTheme, type Theme } from "../theme";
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

/** The store as the listener reads it when the event is handled. */
const stored = (entries: Record<string, string>) => (key: string): string | null => entries[key] ?? null;

describe("the look follows the other windows", () => {
  it("applies a theme another window chose, and only that", () => {
    const { calls, set } = recorder();
    followLook(THEME_KEY, stored({ [THEME_KEY]: "light" }), set);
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
      followLook(key, stored({ [key]: value }), set);
      expect(calls).toEqual([[name, want]]);
    }
  });

  it("ignores keys that are not the look", () => {
    const { calls, set } = recorder();
    followLook("agent-dag.layout", stored({ "agent-dag.layout": "x" }), set);
    expect(calls).toEqual([]);
  });

  it("falls back to the defaults when a stored value is cleared or unknown", () => {
    const { calls, set } = recorder();
    followLook(THEME_KEY, stored({ [THEME_KEY]: "nonsense" }), set);
    followLook(null, stored({}), set);
    const themes = calls.filter(c => c[0] === "theme").map(c => c[1]);
    expect(themes).toHaveLength(2);
    expect(themes[0]).toBe(themes[1]);
    expect(calls.map(c => c[0]).sort()).toEqual(["character", "characterEnabled", "density", "textSize", "theme", "theme"]);
  });

  it("applies what is stored when the event is handled, not what an older event carried", () => {
    // The event said "light"; a later write already put "dark" in the store.
    const { calls, set } = recorder();
    followLook(THEME_KEY, stored({ [THEME_KEY]: "dark" }), set);
    expect(calls).toEqual([["theme", "dark"]]);
  });

  it("is wired through the theme's own setter and never writes", () => {
    const src = readFileSync(fileURLToPath(new URL("../look-sync.ts", import.meta.url)), "utf8");
    expect(src).not.toMatch(/writeStored|setItem/);
    const hook = readFileSync(fileURLToPath(new URL("../use-appearance.ts", import.meta.url)), "utf8");
    expect(hook).toContain("followLook(event.key, readStored, { setTextSize, setDensity, setTheme, setCharacterEnabled, setCharacter })");
  });
});

/**
 * Three windows on one store, run the way the browser runs them: a write that
 * changes the stored value queues a `storage` event in every OTHER window, a
 * write of the value already stored raises nothing, and each window's theme
 * effect writes back the theme it shows (use-appearance.ts). The events reach
 * the other windows late — after a burst of T presses — which is what a busy
 * window does with them.
 */
function threeWindows(start: Theme) {
  const store = new Map<string, string>([[THEME_KEY, start]]);
  const shown: Theme[] = [start, start, start];
  const queued: { key: string; newValue: string }[][] = [[], [], []];
  let raised = 0;
  const write = (from: number, value: string) => {
    if (store.get(THEME_KEY) === value) return;
    store.set(THEME_KEY, value);
    queued.forEach((q, i) => { if (i !== from) { q.push({ key: THEME_KEY, newValue: value }); raised++; } });
  };
  const show = (w: number, theme: Theme) => {
    if (shown[w] === theme) return;
    shown[w] = theme;
    write(w, theme);
  };
  const deliverAll = () => {
    for (let step = 0; step < 1000 && queued.some(q => q.length); step++) {
      const w = step % 3;
      const event = queued[w].shift();
      if (!event) continue;
      const { set } = recorder();
      followLook(event.key, key => store.get(key) ?? null, { ...set, setTheme: t => show(w, t) });
    }
  };
  return { store, shown, show, deliverAll, raised: () => raised };
}

describe("fast theme changes settle on the last one in every window", () => {
  it("applies what is stored now, so no window answers with a theme it was told earlier", () => {
    const deck = threeWindows("rider-black");
    let theme: Theme = "rider-black";
    for (let press = 0; press < 4; press++) { theme = nextTheme(theme); deck.show(0, theme); }
    deck.deliverAll();
    expect(deck.shown).toEqual([theme, theme, theme]);
    expect(deck.store.get(THEME_KEY)).toBe(theme);
    // Four presses, two other windows: eight events, and not one more.
    expect(deck.raised()).toBe(8);
  });
});
