// The first click on a ccdeck window that sits behind another app.
//
// On macOS a window that is not in front takes the first click only to come
// forward, unless it asks for that click too (`acceptFirstMouse`). The page
// then hands the keys back to the pane that had them last, so a person who
// came back by clicking another terminal typed into the old one until they
// clicked a second time. Both kinds of window ask for the click: the main one
// and a session or terminal moved to a window of its own.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const main = readFileSync(fileURLToPath(new URL("../../../desktop/main.mjs", import.meta.url)), "utf8");

/** The option object of each `new BrowserWindow({ … })` in main.mjs. */
function windowOptions(): string[] {
  return [...main.matchAll(/new BrowserWindow\(\{([\s\S]*?)\n {2}\}\);/g)].map(m => m[1]);
}

describe("the first click on a window behind another app", () => {
  it("reaches the page in every window the app opens", () => {
    const windows = windowOptions();
    // The main window and the window a session or terminal moves to.
    expect(windows.length).toBe(2);
    for (const options of windows) expect(options).toMatch(/\n {4}acceptFirstMouse: true,/);
  });

  it("is not turned off anywhere else", () => {
    expect(main).not.toMatch(/acceptFirstMouse:\s*false/);
  });
});
