// CCD-30: copying in a terminal whose program runs on ANOTHER machine (a
// device's session, the Devices workspace, a terminal that ssh'd away). Claude
// Code copies by itself when it owns the selection, and one of its three ways
// is OSC 52 — the only one that can reach the machine the reader sits at. The
// stage's xterm takes that write and puts it on this machine's clipboard
// (terminal-program-copy.ts).
//
// The parser cases run through a real xterm (@xterm/headless), because whether
// the tmux-wrapped form reaches a handler is a fact about xterm's parser.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/headless";
import { OSC52_MAX_BASE64, osc52Text, programCopy, registerProgramCopy } from "../terminal-program-copy";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const BEL = "\x07";

describe("osc52Text", () => {
  it("decodes a write to the clipboard", () => {
    expect(osc52Text("c;" + b64("hello"))).toBe("hello");
  });

  it("takes any target, or none", () => {
    for (const t of ["", "p", "q", "s", "s0", "c7"]) expect(osc52Text(t + ";" + b64("hello"))).toBe("hello");
  });

  it("round-trips UTF-8", () => {
    expect(osc52Text("c;" + b64("intră în folosește"))).toBe("intră în folosește");
    expect(osc52Text("c;" + b64("copy 👍🏽 done"))).toBe("copy 👍🏽 done");
  });

  it("never takes a read request", () => {
    expect(osc52Text("c;?")).toBeNull();
    expect(osc52Text(";?")).toBeNull();
  });

  it("refuses empty, invalid and oversized payloads", () => {
    expect(osc52Text("c;")).toBeNull();
    expect(osc52Text("c")).toBeNull();
    expect(osc52Text("")).toBeNull();
    expect(osc52Text("c;!!not base64!!")).toBeNull();
    expect(osc52Text("c;" + "A".repeat(OSC52_MAX_BASE64 + 4))).toBeNull();
  });
});

describe("registerProgramCopy on a real xterm parser", () => {
  const term = () => new Terminal({ allowProposedApi: true, cols: 40, rows: 5 });
  const feed = (t: Terminal, data: string) => new Promise<void>(r => t.write(data, r));

  it("gets the raw form, ended by BEL", async () => {
    const t = term(), spy = vi.fn();
    registerProgramCopy(t.parser, spy);
    await feed(t, `\x1b]52;c;${b64("raw bel")}${BEL}`);
    expect(spy).toHaveBeenCalledWith("raw bel");
  });

  it("gets the raw form, ended by ST", async () => {
    const t = term(), spy = vi.fn();
    registerProgramCopy(t.parser, spy);
    await feed(t, `\x1b]52;c;${b64("raw st")}\x1b\\`);
    expect(spy).toHaveBeenCalledWith("raw st");
  });

  it("gets the tmux-wrapped form", async () => {
    const t = term(), spy = vi.fn();
    registerProgramCopy(t.parser, spy);
    await feed(t, `\x1bPtmux;\x1b\x1b]52;c;${b64("wrapped")}${BEL}\x1b\\`);
    expect(spy).toHaveBeenCalledWith("wrapped");
  });

  it("is sent nothing back for a read request, and does not write", async () => {
    const t = term(), spy = vi.fn(), sent: string[] = [];
    t.onData(d => sent.push(d));
    registerProgramCopy(t.parser, spy);
    await feed(t, `\x1b]52;c;?${BEL}`);
    expect(spy).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("stops when disposed", async () => {
    const t = term(), spy = vi.fn();
    registerProgramCopy(t.parser, spy).dispose();
    await feed(t, `\x1b]52;c;${b64("late")}${BEL}`);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("programCopy", () => {
  interface El { connected: boolean; focus: ReturnType<typeof vi.fn> }
  let focused: boolean, active: El, other: El, written: string[], clock: number;

  const el = (): El => ({ connected: true, focus: vi.fn() });
  beforeEach(() => {
    focused = true; active = el(); other = el(); written = []; clock = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: async (t: string) => {
          written.push(t);
          // The browser's fallback steals focus; the writer must undo it.
          doc.activeElement = other;
        },
      },
    });
    vi.stubGlobal("window", { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) });
    const doc: { activeElement: El; hasFocus: () => boolean } = {
      get activeElement() { return cur; }, set activeElement(v) { cur = v; }, hasFocus: () => focused,
    } as never;
    let cur = active;
    vi.stubGlobal("document", doc);
    // `isConnected` is read off the element; mirror it.
    Object.defineProperty(active, "isConnected", { get: () => active.connected });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("copies when the page has focus", async () => {
    await programCopy("one");
    expect(written).toEqual(["one"]);
  });

  it("does nothing while the page is not focused", async () => {
    focused = false;
    await programCopy("two");
    expect(written).toEqual([]);
  });

  it("puts the focus back where it was", async () => {
    await programCopy("three");
    expect(active.focus).toHaveBeenCalledTimes(1);
  });

  it("leaves a detached element alone", async () => {
    active.connected = false;
    await programCopy("four");
    expect(active.focus).not.toHaveBeenCalled();
  });

  it("skips the same text twice within a second, not after", async () => {
    await programCopy("five");
    clock += 500;
    await programCopy("five");
    expect(written).toEqual(["five"]);
    clock += 1_500;
    await programCopy("five");
    expect(written).toEqual(["five", "five"]);
  });

  it("copies different text right away", async () => {
    await programCopy("six");
    await programCopy("seven");
    expect(written).toEqual(["six", "seven"]);
  });
});

describe("mountXterm takes the program's copy in every pane", () => {
  it("registers a handler for 52, with nothing to ask for it", async () => {
    vi.resetModules();
    const idents: number[] = [];
    vi.doMock("@xterm/xterm", () => {
      class T {
        rows = 24; cols = 80; options: Record<string, unknown> = {};
        element = null; textarea = undefined;
        modes = { mouseTrackingMode: "none", applicationCursorKeysMode: false };
        buffer = { active: { type: "normal", viewportY: 0, baseY: 0, getLine: () => undefined } };
        parser = {
          registerCsiHandler: () => ({ dispose() {} }),
          registerDcsHandler: () => ({ dispose() {} }),
          registerOscHandler: (n: number) => { idents.push(n); return { dispose() {} }; },
        };
        loadAddon() {} attachCustomWheelEventHandler() {} attachCustomKeyEventHandler() {} open() {}
        onData() { return { dispose() {} }; } onBinary() { return { dispose() {} }; }
        onRender() { return { dispose() {} }; } onScroll() { return { dispose() {} }; }
        refresh() {} dispose() {}
      }
      return { Terminal: T };
    });
    vi.doMock("@xterm/addon-unicode-graphemes", () => ({ UnicodeGraphemesAddon: class {} }));
    vi.doMock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
    vi.doMock("@xterm/addon-webgl", () => ({ WebglAddon: class { onContextLoss() {} dispose() {} } }));
    vi.doMock("../xterm-sheet", () => ({}));
    const host = () => ({ addEventListener() {}, removeEventListener() {} }) as unknown as HTMLElement;
    const events = new Proxy({}, { get: () => () => {} }) as never;
    const base = { cols: 80, rows: 24, theme: {}, fontFamily: "monospace" };
    const { mountXterm } = await import("../use-terminal-session");
    await mountXterm(host(), base, events);
    expect(idents.filter(n => n === 52)).toHaveLength(1);
    vi.doUnmock("@xterm/xterm");
  });
});
