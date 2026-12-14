// The first-run question (desktop/first-run.mjs) names where ccdeck lives in
// the platform's words: the menu bar on macOS, the tray elsewhere. Run rather
// than read, except the wiring in main.mjs and the packaging list, which
// cannot be imported (electron at its first line).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { firstRunQuestion } from "../../../desktop/first-run.mjs";

const desktop = (file: string) => readFileSync(fileURLToPath(new URL(`../../../desktop/${file}`, import.meta.url)), "utf8");

describe("the first-run question", () => {
  it("says menu bar on macOS and tray on Windows and Linux", () => {
    expect(firstRunQuestion("darwin").message).toBe("ccdeck lives in the menu bar");
    expect(firstRunQuestion("win32").message).toBe("ccdeck lives in the tray");
    expect(firstRunQuestion("linux").message).toBe("ccdeck lives in the tray");
  });

  it("ticks Start at login on macOS only; Windows and Linux opt in", () => {
    const ticked = { darwin: true, win32: false, linux: false } as const;
    for (const platform of ["darwin", "win32", "linux"] as const) {
      const q = firstRunQuestion(platform);
      expect(q.checkboxLabel).toBe("Start ccdeck when I log in");
      expect(q.checkboxChecked).toBe(ticked[platform]);
      expect(q.buttons).toEqual(["OK"]);
    }
  });

  it("is what main.mjs asks, and ships in the package", () => {
    expect(desktop("main.mjs")).toContain("ask(firstRunQuestion(process.platform, language()))");
    expect(desktop("electron-builder.config.cjs")).toContain('"first-run.mjs"');
    expect(desktop("electron-builder.config.cjs")).toContain('"messages.mjs"');
  });
});
