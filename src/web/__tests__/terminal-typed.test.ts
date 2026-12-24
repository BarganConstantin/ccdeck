// The line a terminal the Devices dialog opened types once it is up: taken
// once, by its launch key, so a reconnect or a Try again that reaches the
// same shell never types it again, and only a few are kept at a time.
import { afterEach, describe, expect, it, vi } from "vitest";
import { takeTyped, typeOnce } from "../terminal-typed";
import { readFileSync } from "node:fs";

describe("a line typed once into a new terminal", () => {
  it("is taken once, by its terminal's key", () => {
    typeOnce("launch-a", "ssh home\r");
    expect(takeTyped("launch-b")).toBeNull();
    expect(takeTyped("launch-a")).toBe("ssh home\r");
    expect(takeTyped("launch-a")).toBeNull();
  });

  it("keeps the newest few, and nothing empty", () => {
    typeOnce("", "ssh x\r");
    typeOnce("launch-empty", "");
    expect(takeTyped("")).toBeNull();
    expect(takeTyped("launch-empty")).toBeNull();
    for (let i = 0; i < 10; i++) typeOnce(`launch-${i}`, `ssh ${i}\r`);
    expect(takeTyped("launch-0")).toBeNull();
    expect(takeTyped("launch-1")).toBeNull();
    expect(takeTyped("launch-9")).toBe("ssh 9\r");
  });

  it("is typed by the pane the first time a plain terminal is live, and only there", () => {
    const session = readFileSync(new URL("../use-terminal-session.ts", import.meta.url), "utf8");
    expect(session).toMatch(/subject\.kind === "launch" && subject\.agent === "shell" && !readOnly\) \{\s*const line = takeTyped\(subject\.key\);\s*if \(line\) \{ typeLine = line; typeBy = deps\.now\(\) \+ TYPE_LATEST_MS; typeSoon\(\); \}/);
    // After the prompt: each output the shell draws first puts the line off again.
    expect(session).toMatch(/onData: bytes => \{\s*if \(my !== gen\) return;\s*if \(typeLine !== null\) typeSoon\(\);/);
    expect(session.match(/takeTyped\(/g)).toHaveLength(1);
    const stage = readFileSync(new URL("../use-stage.ts", import.meta.url), "utf8");
    expect(stage).toMatch(/if \(agent === "shell" && how\?\.typed\) typeOnce\(key, how\.typed\);/);
  });
});

describe("the device a terminal reaches", () => {
  it("names that terminal's tab, by its key, and nothing else", async () => {
    const { nameTerminal, terminalDevice } = await import("../terminal-typed");
    nameTerminal("launch-dev-1", "home");
    expect(terminalDevice("launch-dev-1")).toBe("home");
    expect(terminalDevice("launch-other")).toBeNull();
    const board = readFileSync(new URL("../components/terminal/stage-board.ts", import.meta.url), "utf8");
    expect(board).toMatch(/return device \? t\("board\.stage\.shell\.device", \{ device \}\) : t\("board\.stage\.shell\.title", \{ folder: folderName\(cwd\) \}\);/);
  });
});

describe("the saved shape of a device terminal's name", () => {
  const KEY = "agent-dag.terminalDevices";
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
  function browser(saved?: string) {
    const store = new Map<string, string>(saved === undefined ? [] : [[KEY, saved]]);
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } } });
    return store;
  }

  it("keeps the device's id with its name, and writes a name with no id as it always was", async () => {
    const store = browser();
    vi.resetModules();
    const m = await import("../terminal-typed");
    m.nameTerminal("launch-a", "home", "dev-1");
    m.nameTerminal("launch-b", "nas");
    expect(m.terminalDevice("launch-a")).toBe("home");
    expect(m.terminalDeviceId("launch-a")).toBe("dev-1");
    expect(m.terminalDeviceId("launch-b")).toBeNull();
    expect(JSON.parse(store.get(KEY)!)).toEqual([["launch-a", "home", "dev-1"], ["launch-b", "nas"]]);
    expect(m.terminalDeviceId("launch-none")).toBeNull();
  });

  it("reads the entries saved before the id was kept, and a reload keeps the id", async () => {
    browser(JSON.stringify([["launch-old", "home"], ["launch-new", "nas", "dev-2"], ["launch-bad", "x", 5]]));
    vi.resetModules();
    const m = await import("../terminal-typed");
    expect(m.terminalDevice("launch-old")).toBe("home");
    expect(m.terminalDeviceId("launch-old"), "an old entry has a name only").toBeNull();
    expect(m.terminalDevice("launch-new")).toBe("nas");
    expect(m.terminalDeviceId("launch-new")).toBe("dev-2");
    expect(m.terminalDevice("launch-bad")).toBe("x");
    expect(m.terminalDeviceId("launch-bad")).toBeNull();
  });
});
