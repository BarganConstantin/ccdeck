// The reader's asks (reopen-intent.ts): a moment, not a state. Each is taken
// once, within its time, by the pane that shows the session; a pane already on
// it hears it as it is made; and a move to a window of its own carries the ask
// there, beside the layout the new window reads.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  askReopen, askReopenInWindow, dropWindowAsks, forgetReopenAsks, onReopenAsk, REOPEN_ASK_MS, REOPEN_WINDOW_ASK_MS,
  takeReopen, takeWindowAsks, windowAsksKey,
} from "../reopen-intent";
import { splitKeyWindow } from "../window-dock";
import { detachedMayWrite } from "../detached-writes";

let local: Map<string, string>;
beforeEach(() => {
  forgetReopenAsks();
  local = new Map();
  (globalThis as Record<string, unknown>).window = {
    localStorage: {
      getItem: (k: string) => local.get(k) ?? null,
      setItem: (k: string, v: string) => { local.set(k, v); },
      removeItem: (k: string) => { local.delete(k); },
    },
  };
});
afterEach(() => {
  forgetReopenAsks();
  delete (globalThis as Record<string, unknown>).window;
});

describe("an ask in this page", () => {
  it("is taken once, by whoever shows the session first", () => {
    askReopen("s1", 1_000);
    expect(takeReopen("s2", 1_000), "another session's").toBe(false);
    expect(takeReopen("s1", 1_000)).toBe(true);
    expect(takeReopen("s1", 1_000), "spent").toBe(false);
  });

  it("is kept for REOPEN_ASK_MS, and gone after it either way", () => {
    askReopen("s1", 1_000);
    expect(takeReopen("s1", 1_000 + REOPEN_ASK_MS)).toBe(true);
    askReopen("s1", 1_000);
    expect(takeReopen("s1", 1_001 + REOPEN_ASK_MS)).toBe(false);
    expect(takeReopen("s1", 1_000), "an old ask is not kept for later").toBe(false);
  });

  it("is heard as it is made, until the pane stops listening", () => {
    const heard: string[] = [];
    const stop = onReopenAsk(id => heard.push(id));
    askReopen("s1", 1_000);
    askReopen("", 1_000);
    stop();
    askReopen("s2", 1_000);
    expect(heard).toEqual(["s1"]);
  });
});

describe("an ask carried to a new window", () => {
  it("is written beside the window's layout, under a key the window may clear and the orphan sweep leaves alone", () => {
    const key = windowAsksKey("w-abc123");
    expect(key).toBe("agent-dag.workspace.split.w-abc123.reopen");
    expect(splitKeyWindow(key), "never mistaken for a window's layout").toBeNull();
    expect(detachedMayWrite(key, true, "agent-dag.workspace.split.w-abc123")).toBe(true);
  });

  it("is asked again in the new window, once, for what is left of its time", () => {
    askReopenInWindow("w-abc123", ["s1", ""], 1_000);
    expect(JSON.parse(local.get(windowAsksKey("w-abc123"))!)).toEqual({ at: 1_000, ids: ["s1"] });
    expect(takeWindowAsks("w-abc123", 21_000)).toEqual(["s1"]);
    expect(local.has(windowAsksKey("w-abc123")), "taken: a reload of that window reopens nothing").toBe(false);
    expect(takeReopen("s1", 1_000 + REOPEN_WINDOW_ASK_MS)).toBe(true);
    expect(takeWindowAsks("w-abc123", 21_000)).toEqual([]);
  });

  it("is let go when the window came up too late, or never", () => {
    askReopenInWindow("w-late00", ["s1"], 1_000);
    expect(takeWindowAsks("w-late00", 1_000 + REOPEN_WINDOW_ASK_MS + 1)).toEqual([]);
    expect(takeReopen("s1", 1_000)).toBe(false);
    askReopenInWindow("w-never0", ["s2"], 1_000);
    dropWindowAsks("w-never0");
    expect(local.size).toBe(0);
    askReopenInWindow("w-none00", [], 1_000);
    expect(local.size, "nothing asked: nothing written").toBe(0);
  });

  it("reads nothing from a record it cannot read", () => {
    local.set(windowAsksKey("w-bad000"), "{not json");
    expect(takeWindowAsks("w-bad000", 1_000)).toEqual([]);
    local.set(windowAsksKey("w-bad000"), JSON.stringify({ at: "soon", ids: ["s1"] }));
    expect(takeWindowAsks("w-bad000", 1_000)).toEqual([]);
  });
});

// The hook that moves a pane out is read as written, as tearoff-windows.test.ts
// reads it: it needs a desktop app or a second page to run.
describe("a move to a window of its own (use-windows.ts)", () => {
  const hook = readFileSync(fileURLToPath(new URL("../use-windows.ts", import.meta.url)), "utf8");
  it("leaves the ask for the session on show beside the layout, after it", () => {
    const open = hook.slice(hook.indexOf("const open = useCallback("));
    const layout = open.indexOf("writeStored(splitKeyFor(id), raw)");
    expect(layout).toBeGreaterThan(0);
    expect(open.indexOf("askReopenInWindow(id, [terminalSessionId(")).toBeGreaterThan(layout);
  });

  it("takes it as the new window starts, and drops it with a window that never came up or closes at once", () => {
    expect(hook).toMatch(/detachedStartup\(readStored\(splitKeyFor\(\)\), id\) === "close"\) \{ dropWindowAsks\(id\); leave\("close"\); return; \}[\s\S]{0,300}takeWindowAsks\(id\);/);
    const undo = hook.slice(hook.indexOf("const undo = useCallback("), hook.indexOf("const open = useCallback("));
    expect(undo).toContain("dropWindowAsks(id);");
  });
});
