// `ccdeck tui` in a pane without tmux (src/server/tui-stream.mjs): the platform
// choice, the keys (Ctrl+Q and F1 leave, Shift+Enter is ESC CR), the pane's
// output kept inside the rows above the hint, the hint row and the scroll
// region (drawn by xterm.js, headless), the size following the terminal typed
// on last, and the ways a pane ends. The socket's own words are held against
// a fake WebSocket; the deck's real socket is tui-stream-engine.test.ts's.
import { describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
// @ts-expect-error — plain .mjs test kit, no types
import { headlessXterm, needed } from "./utf8-frames-kit.mjs";

// @ts-expect-error — plain .mjs module, no types
const stream = await import("../../server/tui-stream.mjs");
// @ts-expect-error — plain .mjs module, no types
const attach = await import("../../server/tui-attach.mjs");

const {
  streamPlatform, createKeyFilter, createPaneOutput, createFrame, createLastWords, hintLine, foreignLine, openPaneStream, connectPane, runPane, refusalWhy, paneRowsOf,
  watchSettledSize, SETTLE_MS,
} = stream;

const bytes = (...s: (string | number[])[]) => Buffer.concat(s.map(x => (typeof x === "string" ? Buffer.from(x, "latin1") : Buffer.from(x))));
const text = (b: Buffer | null) => (b ? b.toString("latin1") : null);
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await delay(5);
  }
}

describe("the platform choice", () => {
  it("is the stream on Windows and tmux everywhere else", () => {
    expect(streamPlatform("win32")).toBe(true);
    for (const p of ["linux", "darwin", "freebsd", undefined]) expect(streamPlatform(p)).toBe(false);
  });
  it("leaves the hint's row to the pane's own one less", () => {
    expect(paneRowsOf(30)).toBe(29);
    expect(paneRowsOf(1)).toBe(1);
  });
});

describe("the size read again after a change (Windows)", () => {
  /** A console whose size Node reads again only through `_refreshSize`, the
   *  way a win32 WriteStream does: `settle` is what the console says next. */
  function fakeConsole(columns: number, rows: number) {
    const out = new EventEmitter() as EventEmitter & { columns: number; rows: number; settle: [number, number] | null; reads: number; _refreshSize: () => void };
    out.columns = columns; out.rows = rows; out.settle = null; out.reads = 0;
    out._refreshSize = () => {
      out.reads += 1;
      const next = out.settle;
      if (!next || (next[0] === out.columns && next[1] === out.rows)) return;
      [out.columns, out.rows] = next;
      out.emit("resize");
    };
    return out;
  }
  function fakeTimers() {
    const due: { fn: () => void; ms: number; live: boolean }[] = [];
    const setTimer = (fn: () => void, ms: number) => { const t = { fn, ms, live: true }; due.push(t); return t; };
    const clearTimer = (t: { live: boolean }) => { t.live = false; };
    const run = () => { const now = due.splice(0).filter(t => t.live).sort((a, b) => a.ms - b.ms); now.forEach(t => t.fn()); return now.length; };
    return { setTimer, clearTimer, run, live: () => due.filter(t => t.live).length };
  }

  it("reads the size again after a change, and follows the console when it settled on another (60x29 then 60x30)", () => {
    const out = fakeConsole(45, 30);
    const timers = fakeTimers();
    const seen: string[] = [];
    out.on("resize", () => seen.push(`${out.columns}x${out.rows}`));
    const stop = watchSettledSize(out, { setTimer: timers.setTimer, clearTimer: timers.clearTimer });
    // What ssh made of a 45x30 window widened to 60: one row short.
    [out.columns, out.rows] = [60, 29];
    out.emit("resize");
    expect(timers.live()).toBe(SETTLE_MS.length);
    out.settle = [60, 30];
    timers.run();
    // The second reading changed the size: a resize of its own, which reads again and finds it settled.
    expect(seen).toEqual(["60x29", "60x30"]);
    expect(timers.run()).toBe(SETTLE_MS.length);
    expect(seen).toEqual(["60x29", "60x30"]);
    expect(timers.live()).toBe(0);
    stop();
  });

  it("asks again only after the last of several changes, and stops cleanly", () => {
    const out = fakeConsole(80, 24);
    const timers = fakeTimers();
    const stop = watchSettledSize(out, { setTimer: timers.setTimer, clearTimer: timers.clearTimer });
    out.emit("resize"); out.emit("resize"); out.emit("resize");
    // Each change clears the readings the one before it asked for.
    expect(timers.live()).toBe(SETTLE_MS.length);
    stop();
    expect(timers.live()).toBe(0);
    expect(out.listenerCount("resize")).toBe(0);
    out.emit("resize");
    expect(timers.live()).toBe(0);
  });

  it("keeps quiet when the console cannot be read any more", () => {
    const out = fakeConsole(80, 24);
    out._refreshSize = () => { throw new Error("EBADF"); };
    const timers = fakeTimers();
    watchSettledSize(out, { setTimer: timers.setTimer, clearTimer: timers.clearTimer });
    out.emit("resize");
    expect(() => timers.run()).not.toThrow();
  });

  it("leaves a stream without Node's console reading alone (a pipe, a test's stream)", () => {
    const plain = new EventEmitter();
    const timers = fakeTimers();
    const stop = watchSettledSize(plain, { setTimer: timers.setTimer, clearTimer: timers.clearTimer });
    expect(plain.listenerCount("resize")).toBe(0);
    plain.emit("resize");
    expect(timers.live()).toBe(0);
    expect(() => stop()).not.toThrow();
    expect(() => watchSettledSize(undefined)()).not.toThrow();
  });
});

describe("the keys", () => {
  it("Ctrl+Q and F1 leave; what was typed before them goes on, nothing after", () => {
    for (const key of ["\x11", "\x1bOP", "\x1b[11~", "\x1b[113;5u", "\x1b[113;5:1u"]) {
      const f = createKeyFilter();
      const r = f.push(bytes("ab", key, "cd"));
      expect(r.detach).toBe(true);
      expect(text(r.forward)).toBe("ab");
    }
    const alone = createKeyFilter().push(bytes("\x11"));
    expect(alone).toEqual({ forward: null, detach: true });
  });

  it("does not take Shift+F1 or another key for F1, and leaves plain keys as they are", () => {
    const f = createKeyFilter();
    for (const k of ["\x1b[1;2P", "\x1b[A", "\x1bOQ", "q", "\r", "\x1b\r", "\x03"]) {
      const r = f.push(bytes(k));
      expect(r.detach).toBe(false);
      expect(text(r.forward)).toBe(k);
    }
  });

  it("turns Shift+Enter, in the forms a terminal sends it, into ESC CR, as tmux's S-Enter binding does", () => {
    // The binding the Linux path uses: send-keys -H 1b 0d.
    const argv: string[] = attach.attachArgv({ tmux: { path: "tmux", socket: "/s" }, name: "n", kind: "Claude", project: "p" });
    const at = argv.indexOf("S-Enter");
    expect(argv.slice(at, at + 2)).toEqual(["S-Enter", "send-keys -H 1b 0d"]);
    for (const seq of ["\x1b[13;2u", "\x1b[13;2:1u", "\x1b[27;2;13~", "\x1b[13;3u", "\x1b[27;3;13~"]) {
      const r = createKeyFilter().push(bytes("a", seq, "b"));
      expect(r.detach).toBe(false);
      expect(text(r.forward)).toBe("a\x1b\rb");
    }
    // The release of the key is not a key.
    expect(text(createKeyFilter().push(bytes("\x1b[13;2:3u")).forward)).toBeNull();
    // Enter stays Enter: it submits.
    expect(text(createKeyFilter().push(bytes("\r")).forward)).toBe("\r");
  });

  it("reads a bracketed paste as text: Ctrl+Q and Shift+Enter inside it are not keys", () => {
    const f = createKeyFilter();
    const paste = "\x1b[200~x\x11y\x1b[13;2uz\x1b[201~";
    const r = f.push(bytes(paste));
    expect(r.detach).toBe(false);
    expect(text(r.forward)).toBe(paste);
    // After it, keys are keys again.
    expect(f.push(bytes("\x11")).detach).toBe(true);
  });

  it("waits for the rest of a sequence the read cut, and gives a lone Esc up as typed", () => {
    const f = createKeyFilter();
    expect(f.push(bytes("a\x1b[13")).forward?.toString("latin1")).toBe("a");
    expect(f.holding).toBe(true);
    const r = f.push(bytes(";2ub"));
    expect(text(r.forward)).toBe("\x1b\rb");
    expect(f.holding).toBe(false);
    const g = createKeyFilter();
    expect(g.push(bytes("\x1b")).forward).toBeNull();
    expect(g.holding).toBe(true);
    expect(text(g.flushHeld())).toBe("\x1b");
    expect(g.flushHeld()).toBeNull();
    // An F1 cut in two.
    const h = createKeyFilter();
    h.push(bytes("\x1bO"));
    expect(h.push(bytes("P")).detach).toBe(true);
  });
});

describe("the pane's output", () => {
  const out = (rows = 29) => createPaneOutput({ rows });
  const data = (r: { data: Buffer }) => r.data.toString("latin1");

  it("passes text and ordinary sequences as they are, and says nothing is dirty", () => {
    const r = out().feed(bytes("hello \x1b[1;32mgreen\x1b[0m\r\n"));
    expect(data(r)).toBe("hello \x1b[1;32mgreen\x1b[0m\r\n");
    expect(r).toMatchObject({ dirty: false, safe: true });
  });

  it("turns a reset and a screen switch into a clear, so the alternate screen the TUI owns is kept", () => {
    const o = out();
    for (const seq of ["\x1bc", "\x1b[?1049h", "\x1b[?1049l", "\x1b[?1047h", "\x1b[?47l"]) {
      const r = o.feed(bytes("a", seq, "b"));
      expect(data(r)).toBe("a\x1b[0m\x1b[2J\x1b[Hb");
      expect(r.dirty).toBe(true);
    }
  });

  it("keeps a console's win32-input-mode request off this terminal, and every other private mode on it", () => {
    // What a new ConPTY writes first: win32-input-mode, then focus reports.
    const o = out();
    expect(data(o.feed(bytes("\x1b[?9001h\x1b[?1004h$ ")))).toBe("\x1b[?1004h$ ");
    expect(data(o.feed(bytes("\x1b[?9001l")))).toBe("");
    // In a list of modes only 9001 goes; a list of nothing else goes whole.
    expect(data(o.feed(bytes("\x1b[?9001;1004h")))).toBe("\x1b[?1004h");
    expect(data(o.feed(bytes("\x1b[?25;9001;2004l")))).toBe("\x1b[?25;2004l");
    expect(data(o.feed(bytes("\x1b[?9001;9001h")))).toBe("");
    // Other modes, 9001 inside a longer number, and a string are left alone.
    expect(data(o.feed(bytes("\x1b[?25l\x1b[?2004h\x1b[?90011h")))).toBe("\x1b[?25l\x1b[?2004h\x1b[?90011h");
    expect(data(o.feed(bytes("\x1b]0;\x1b[?9001h\x07")))).toBe("\x1b]0;\x1b[?9001h\x07");
    // Cut by the end of a read, it still goes.
    const p = out();
    expect(data(p.feed(bytes("a\x1b[?90")))).toBe("a");
    expect(data(p.feed(bytes("01hb")))).toBe("b");
    // A screen switch in the same list is still a clear.
    expect(data(out().feed(bytes("\x1b[?9001;1049h")))).toBe("\x1b[0m\x1b[2J\x1b[H");
  });

  it("holds a scroll region to the pane's rows and fills the defaults", () => {
    const o = out(29);
    expect(data(o.feed(bytes("\x1b[r")))).toBe("\x1b[1;29r");
    expect(data(o.feed(bytes("\x1b[3;r")))).toBe("\x1b[3;29r");
    expect(data(o.feed(bytes("\x1b[2;10r")))).toBe("\x1b[2;10r");
    expect(data(o.feed(bytes("\x1b[1;40r")))).toBe("\x1b[1;29r");
    o.resize(10);
    expect(data(o.feed(bytes("\x1b[r")))).toBe("\x1b[1;10r");
    expect(o.feed(bytes("\x1b[r")).dirty).toBe(true);
  });

  it("marks what can clear the hint's row dirty", () => {
    for (const seq of ["\x1b[2J", "\x1b[J", "\x1b[0J", "\x1b[3J", "\x1b[!p"]) expect(out().feed(bytes("x", seq)).dirty).toBe(true);
    for (const seq of ["\x1b[K", "\x1b[2K", "\x1b[H", "\x1b[10;5H", "\x1b[?25l"]) expect(out().feed(bytes("x", seq)).dirty).toBe(false);
  });

  it("holds back a sequence the write cut, and says it is not safe to draw", () => {
    const o = out();
    const first = o.feed(bytes("ab\x1b[1;"));
    expect(data(first)).toBe("ab");
    expect(first.safe).toBe(false);
    const second = o.feed(bytes("29r"));
    expect(data(second)).toBe("\x1b[1;29r");
    expect(second.safe).toBe(true);
    // A reset cut after its ESC is still a reset.
    const p = out();
    expect(data(p.feed(bytes("x\x1b")))).toBe("x");
    expect(data(p.feed(bytes("cy")))).toBe("\x1b[0m\x1b[2J\x1b[Hy");
  });

  it("leaves a string alone (a title, a link, the 3008 context marks) and is not safe inside one", () => {
    const o = out();
    const mid = o.feed(bytes("a\x1b]0;a title \\ with c\x1b[r in it"));
    expect(data(mid)).toBe("a\x1b]0;a title \\ with c\x1b[r in it");
    expect(mid.safe).toBe(false);
    const end = o.feed(bytes("\x07tail"));
    expect(data(end)).toBe("\x07tail");
    expect(end.safe).toBe(true);
    expect(data(o.feed(bytes("\x1b]3008;start=1;type=shell\x1b\\x")))).toBe("\x1b]3008;start=1;type=shell\x1b\\x");
  });

  it("is not safe in the middle of a UTF-8 character", () => {
    const euro = Buffer.from("€"); // e2 82 ac
    const o = out();
    expect(o.feed(euro.subarray(0, 2)).safe).toBe(false);
    expect(o.feed(euro.subarray(2)).safe).toBe(true);
  });
});

describe("the hint and the frame", () => {
  it("says what tmux's status line says on Linux, in Unicode and in ASCII", () => {
    for (const unicode of [true, false]) {
      const here = hintLine({ kind: "Claude", project: "alpha", unicode });
      expect(here).toBe(attach.hintText({ kind: "Claude", project: "alpha", unicode }));
    }
    expect(hintLine({ kind: "Claude", project: "alpha", unicode: true })).toBe(" Claude · alpha — Ctrl+Q/F1 ← list ");
    expect(hintLine({ kind: "Terminal", project: "a#b%c", unicode: false })).toBe(" Terminal . a#b%c - Ctrl+Q/F1 <- list ");
  });

  const kit = headlessXterm();
  function drawn(cols = 40, rows = 12) {
    needed("@xterm/headless", kit !== null);
    const screen = new kit.Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
    let size = { columns: cols, rows };
    const pending: Promise<void>[] = [];
    const write = (s: string | Buffer) => { pending.push(new Promise(r => screen.write(s, r))); };
    const frame = createFrame({ write, size: () => size, hint: hintLine({ kind: "Claude", project: "alpha" }) });
    const lines = async () => {
      await Promise.all(pending);
      const b = screen.buffer.active;
      return Array.from({ length: rows }, (_, y) => b.getLine(y)?.translateToString(true) ?? "");
    };
    return { screen, frame, write, lines, setSize: (c: number, r: number) => { size = { columns: c, rows: r }; screen.resize(c, r); } };
  }

  it("draws the hint on the last row and keeps the pane's scrolling above it", async () => {
    if (!kit) return;
    const d = drawn(40, 12);
    d.frame.begin();
    // More lines than the pane has rows: they scroll within the region, the hint stays.
    for (let n = 1; n <= 30; n++) d.write(`line ${n}\r\n`);
    const rows = await d.lines();
    expect(rows[11].trimEnd()).toBe(" Claude · alpha — Ctrl+Q/F1 ← list");
    expect(rows[10]).toBe("");
    expect(rows[9]).toBe("line 30");
    expect(rows[8]).toBe("line 29");
    expect(rows.slice(0, 11).every(r => !r.includes("Ctrl+Q"))).toBe(true);
  });

  it("puts the hint back after a clear, without moving the pane's cursor", async () => {
    if (!kit) return;
    const d = drawn(40, 12);
    d.frame.begin();
    d.write("abc\x1b[2J\x1b[3;5Hxy");
    d.frame.restore();
    d.write("Z");
    const rows = await d.lines();
    expect(rows[11]).toContain("Ctrl+Q/F1");
    // The cursor was where the pane put it (row 3, after xy at column 7), and Z went there.
    expect(rows[2]).toBe("    xyZ");
  });

  it("starts the alternate screen, and gives the terminal back as it was found", async () => {
    if (!kit) return;
    const d = drawn(40, 12);
    d.write("main screen");
    d.frame.begin();
    expect((await d.lines())[0]).toBe("");
    d.write("\x1b[?1000h\x1b[?2004h\x1b[?25l");
    d.frame.end();
    const rows = await d.lines();
    expect(rows[0]).toBe("main screen");
    expect(rows[11]).toBe("");
    let written = "";
    createFrame({ write: (s: string) => { written += s; }, size: () => ({ columns: 40, rows: 12 }), hint: "h" }).end();
    for (const off of ["\x1b[r", "\x1b[?1000l", "\x1b[?1006l", "\x1b[?2004l", "\x1b[?25h", "\x1b[?1049l"]) expect(written).toContain(off);
  });

  it("clips the hint to the width and draws it on the row after a resize", async () => {
    if (!kit) return;
    const d = drawn(20, 12);
    d.frame.begin();
    expect((await d.lines())[11]).toBe(" Claude · alpha — …");
    d.setSize(40, 8);
    d.frame.resized();
    const rows = await d.lines();
    expect(rows[7]).toContain("Ctrl+Q/F1");
  });
});

describe("what a pane said last", () => {
  it("reads lines, carriage returns, backspaces and erase-in-line, and skips the rest", () => {
    const w = createLastWords();
    w.feed(bytes("\x1b]0;title\x07\x1b[31mfirst\x1b[0m\r\nsecond line\r\nloading 10%\rloading 90%\x1b[K\r\n"));
    expect(w.text()).toBe("first\nsecond line\nloading 90%\n");
    expect(w.last()).toBe("loading 90%");
    w.feed(Buffer.from("claude: session é not found"));
    expect(w.last()).toBe("claude: session é not found");
    // A character cut across two reads is whole.
    const e = Buffer.from("€");
    const x = createLastWords();
    x.feed(Buffer.concat([Buffer.from("cost "), e.subarray(0, 1)]));
    x.feed(e.subarray(1));
    expect(x.last()).toBe("cost €");
    w.reset();
    expect(w.last()).toBe("");
  });
  it("is said short with the look's ellipsis", () => {
    const w = createLastWords();
    w.feed(Buffer.from(`${"x".repeat(200)}\r\n`));
    expect(w.last({ max: 20, ellipsis: "..." })).toBe(`${"x".repeat(17)}...`);
  });
});

// ── the socket ──────────────────────────────────────────────────────────────

class FakeWebSocket extends EventEmitter {
  static made: FakeWebSocket[] = [];
  sent: (string | Buffer)[] = [];
  closed: number | null = null;
  binaryType = "";
  constructor(public url: string, public options: { headers: Record<string, string> }) { super(); FakeWebSocket.made.push(this); }
  send(frame: string | Buffer) { this.sent.push(frame); }
  close(code?: number) { this.closed = code ?? 1005; setTimeout(() => this.emit("close", code ?? 1005), 0); }
  open() { this.emit("open"); }
  text(obj: unknown) { this.emit("message", Buffer.from(JSON.stringify(obj)), false); }
  bin(b: string | Buffer) { this.emit("message", Buffer.from(b), true); }
}
const sockets = () => FakeWebSocket.made;

describe("the socket", () => {
  it("opens the deck's own attach path with its own Origin and the ticket, and sends the size first", () => {
    const seen: string[] = [];
    const s = openPaneStream({ port: 4999, ticket: "t k/n", WebSocketImpl: FakeWebSocket }, { onHello: () => seen.push("hello") });
    const ws = sockets().at(-1)!;
    expect(ws.url).toBe("ws://127.0.0.1:4999/api/terminal/attach?ticket=t%20k%2Fn");
    expect(ws.options.headers).toEqual({ Origin: "http://127.0.0.1:4999" });
    s.sendSize(45, 29);
    s.sendInput(Buffer.from("ab"));
    expect(ws.sent).toEqual([]);
    ws.open();
    expect(ws.sent.map(f => (typeof f === "string" ? f : f.toString()))).toEqual([JSON.stringify({ t: "size", cols: 45, rows: 29 }), "ab"]);
    ws.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: false });
    expect(seen).toEqual(["hello"]);
    s.sendAck(65536);
    expect(ws.sent.at(-1)).toBe(JSON.stringify({ t: "ack", bytes: 65536 }));
    s.close();
    expect(ws.closed).toBe(1000);
  });

  it("pairs a reset with the seed after it, hands the rest on as data and keeps the size frames", () => {
    const got: unknown[] = [];
    openPaneStream({ port: 1, ticket: "t", WebSocketImpl: FakeWebSocket }, {
      onReset: (r: any) => got.push(["reset", r.cols, r.rows, r.seed.toString()]),
      onData: (d: Buffer) => got.push(["data", d.toString()]),
      onSize: (s: unknown) => got.push(["size", s]),
    });
    const ws = sockets().at(-1)!;
    ws.open();
    ws.text({ t: "tmux", version: "3.8" });
    ws.text({ t: "reset", cols: 60, rows: 20 });
    ws.bin("seed");
    ws.bin("more");
    ws.text({ t: "size", cols: 100, rows: 30 });
    ws.text({ t: "size", cols: 0, rows: 30 });
    expect(got).toEqual([["reset", 60, 20, "seed"], ["data", "more"], ["size", { cols: 100, rows: 30 }]]);
  });

  it("ends once: an exit the deck says, or one error, and a close of its own is silent", async () => {
    const ends: unknown[] = [];
    const a = openPaneStream({ port: 1, ticket: "t", WebSocketImpl: FakeWebSocket }, { onExit: (x: unknown) => ends.push(["exit", x]), onError: (e: unknown) => ends.push(["error", e]) });
    const wa = sockets().at(-1)!;
    wa.open();
    wa.text({ t: "exit", reason: "ended", exitStatus: 3 });
    wa.emit("close", 1000);
    expect(ends).toEqual([["exit", { reason: "ended", exitStatus: 3 }]]);
    ends.length = 0;
    const b = openPaneStream({ port: 1, ticket: "t", WebSocketImpl: FakeWebSocket }, { onExit: (x: unknown) => ends.push(["exit", x]), onError: (e: unknown) => ends.push(["error", e]) });
    const wb = sockets().at(-1)!;
    wb.open();
    wb.emit("close", 1006);
    expect(ends).toEqual([["error", { kind: "lost", code: 1006 }]]);
    ends.length = 0;
    const c = openPaneStream({ port: 1, ticket: "t", WebSocketImpl: FakeWebSocket }, { onExit: (x: unknown) => ends.push(["exit", x]), onError: (e: unknown) => ends.push(["error", e]) });
    const wc = sockets().at(-1)!;
    wc.emit("unexpected-response", {}, { statusCode: 403, resume() {} });
    expect(ends).toEqual([["error", { kind: "refused", code: 1006, status: 403 }]]);
    ends.length = 0;
    const d = openPaneStream({ port: 1, ticket: "t", WebSocketImpl: FakeWebSocket }, { onExit: (x: unknown) => ends.push(x), onError: (e: unknown) => ends.push(e) });
    d.close();
    await delay(10);
    expect(ends).toEqual([]);
    void a; void b; void c;
  });

  it("drops input when the deck says the pane is read-only", () => {
    const s = openPaneStream({ port: 1, ticket: "t", WebSocketImpl: FakeWebSocket }, {});
    const ws = sockets().at(-1)!;
    ws.open();
    ws.text({ t: "hello", kind: "A", sizeOwner: "dock", readOnly: true });
    expect(s.sendInput(Buffer.from("x"))).toBe(false);
    expect(ws.sent).toEqual([]);
  });

  it("says why the deck gave no terminal, in the words of the line it ends", () => {
    expect(refusalWhy({ code: "busy" })).toBe("the deck already keeps the most terminals it allows");
    expect(refusalWhy({ code: "ticket" })).toBe("the deck no longer had a connection ready for it");
    expect(refusalWhy({ code: "unavailable" })).toBe("the deck could not reach the Command Panel's engine");
    expect(refusalWhy({ code: "failed" })).toBe("the deck could not open it");
    expect(refusalWhy({ status: 404 })).toBe("the deck has the Command Panel turned off");
    expect(refusalWhy({ status: 503 })).toBe("the deck cannot take the terminal right now");
    expect(refusalWhy({ status: 403 })).toBe("the deck refused the connection");
    expect(refusalWhy({})).toBe("the deck did not answer");
  });
});

// ── connecting and running ──────────────────────────────────────────────────

/** A stream the test drives by hand: what was sent up is recorded, `say` plays the deck. */
function fakeOpen() {
  const sent: unknown[] = [];
  let handlers: any = null;
  const open = (_o: unknown, h: unknown) => {
    handlers = h;
    return {
      sendInput: (b: Buffer) => { sent.push(["input", b.toString("latin1")]); return true; },
      sendSize: (c: number, r: number) => { sent.push(["size", c, r]); return true; },
      sendAck: (n: number) => { sent.push(["ack", n]); return true; },
      close: () => { sent.push(["close"]); },
    };
  };
  return { open, sent, get h() { return handlers; } };
}

function tty(columns = 40, rows = 12) {
  const input = new PassThrough() as PassThrough & { isTTY: boolean; isRaw: boolean; setRawMode: (on: boolean) => void; modes: boolean[] };
  input.isTTY = true;
  input.isRaw = false;
  input.modes = [];
  input.setRawMode = (on: boolean) => { input.modes.push(on); input.isRaw = on; };
  const output = new EventEmitter() as EventEmitter & { isTTY: boolean; columns: number; rows: number; data: string; write: (s: string | Buffer, cb?: () => void) => boolean };
  output.isTTY = true;
  output.columns = columns;
  output.rows = rows;
  output.data = "";
  output.write = (s, cb) => { output.data += typeof s === "string" ? s : s.toString("latin1"); cb?.(); return true; };
  return { input, output };
}

async function entered(over: { columns?: number; rows?: number } = {}, options: Record<string, unknown> = {}) {
  const t = tty(over.columns, over.rows);
  const f = fakeOpen();
  const c = connectPane({ port: 4999, ticket: "t", size: () => ({ columns: t.output.columns, rows: t.output.rows }), open: f.open, waitMs: 500 });
  f.h.onHello({ kind: "A", sizeOwner: "dock", readOnly: false });
  const connected = await c;
  if (!connected.ok) throw new Error("not connected");
  const ended = runPane({ session: connected.session, input: t.input, output: t.output, kind: "Claude", project: "alpha", unicode: true, color: true, ...options });
  return { ...t, f, ended, h: f.h };
}

describe("connecting", () => {
  it("sends the pane's size less the hint's row first, and answers on the deck's first word", async () => {
    const t = tty(45, 30);
    const f = fakeOpen();
    const c = connectPane({ port: 4999, ticket: "t", size: () => ({ columns: 45, rows: 30 }), open: f.open, waitMs: 500 });
    expect(f.sent[0]).toEqual(["size", 45, 29]);
    f.h.onHello({ kind: "A", sizeOwner: "dock", readOnly: false });
    const r = await c;
    expect(r.ok).toBe(true);
    void t;
  });

  it("answers why when the deck gave no terminal: a refusal code, a refused upgrade, a socket that went, no answer", async () => {
    const run = async (say: (h: any) => void, waitMs = 500) => {
      const f = fakeOpen();
      const c = connectPane({ port: 1, ticket: "t", size: () => ({ columns: 40, rows: 12 }), open: f.open, waitMs });
      say(f.h);
      return c;
    };
    expect(await run(h => h.onExit({ reason: "error", code: "busy" }))).toMatchObject({ ok: false, kind: "exit", code: "busy" });
    expect(await run(h => h.onError({ kind: "refused", code: 1006, status: 404 }))).toMatchObject({ ok: false, kind: "error", status: 404 });
    expect(await run(() => {}, 30)).toMatchObject({ ok: false, kind: "timeout" });
  });

  it("keeps what the pane sent before the screen was handed over and plays it in", async () => {
    const t = tty(40, 12);
    const f = fakeOpen();
    const c = connectPane({ port: 1, ticket: "t", size: () => ({ columns: 40, rows: 12 }), open: f.open, waitMs: 500 });
    f.h.onHello({ kind: "A", sizeOwner: "dock", readOnly: false });
    f.h.onReset({ cols: 40, rows: 11, seed: Buffer.from("seed text") });
    const r: any = await c;
    r.session.run({ reset: (x: any) => { t.output.data += `[reset ${x.cols}x${x.rows} ${x.seed}]`; }, hello: (h: any) => { t.output.data += `[hello ${h.kind}]`; } });
    expect(t.output.data).toBe("[hello A][reset 40x11 seed text]");
  });
});

describe("a pane in the terminal", () => {
  it("takes the alternate screen with the hint on the last row, and the keys raw", async () => {
    const p = await entered();
    expect(p.output.data).toContain("\x1b[?1049h");
    expect(p.output.data).toContain("\x1b[1;11r");
    expect(p.output.data).toContain("\x1b[12;1H");
    expect(p.output.data).toContain(" Claude · alpha — Ctrl+Q/F1 ← list");
    expect(p.input.modes).toEqual([true]);
    p.input.write("\x11");
    expect(await p.ended).toEqual({ end: "detached" });
    // Everything it set is undone: region, alternate screen, raw mode.
    expect(p.output.data.endsWith("\x1b[?1049l")).toBe(true);
    expect(p.output.data).toContain("\x1b[r");
    expect(p.input.modes).toEqual([true, false]);
    expect(p.f.sent.at(-1)).toEqual(["close"]);
  });

  it("sends keys up as typed, Shift+Enter as ESC CR, and leaves on F1 with nothing sent after it", async () => {
    const p = await entered();
    p.input.write("hi");
    p.input.write("\x1b[13;2u");
    await until(() => p.f.sent.filter(s => (s as unknown[])[0] === "input").length === 2);
    expect(p.f.sent.filter(s => (s as unknown[])[0] === "input")).toEqual([["input", "hi"], ["input", "\x1b\r"]]);
    p.input.write("yz\x1bOPnever");
    expect(await p.ended).toEqual({ end: "detached" });
    const inputs = p.f.sent.filter(s => (s as unknown[])[0] === "input").map(s => (s as string[])[1]);
    expect(inputs).toEqual(["hi", "\x1b\r", "yz"]);
  });

  it("gives a lone Esc to the pane once nothing follows it", async () => {
    const p = await entered({}, { holdMs: 10 });
    p.input.write("\x1b");
    await until(() => p.f.sent.some(s => (s as unknown[])[0] === "input"));
    expect(p.f.sent.at(-1)).toEqual(["input", "\x1b"]);
    p.input.write("\x11");
    await p.ended;
  });

  it("clears and seeds on a reset, then puts the region and the hint back", async () => {
    const p = await entered();
    p.output.data = "";
    p.h.onReset({ cols: 40, rows: 11, seed: Buffer.from("\x1bcSEEDED") });
    await until(() => p.output.data.includes("SEEDED"));
    // The seed's own reset is a clear, never an ESC c.
    expect(p.output.data).not.toContain("\x1bc");
    expect(p.output.data.indexOf("SEEDED")).toBeLessThan(p.output.data.lastIndexOf("Ctrl+Q/F1"));
    p.input.write("\x11");
    await p.ended;
  });

  it("puts the hint back after output that cleared it, and not after output that did not", async () => {
    const p = await entered();
    p.output.data = "";
    p.h.onData(Buffer.from("plain output\r\n"));
    expect(p.output.data).toBe("plain output\r\n");
    p.h.onData(Buffer.from("x\x1b[2Jy"));
    expect(p.output.data).toContain("Ctrl+Q/F1");
    // Cut mid-sequence: the hint waits for the end of it.
    p.output.data = "";
    p.h.onData(Buffer.from("\x1b[2"));
    expect(p.output.data).toBe("");
    p.h.onData(Buffer.from("J"));
    expect(p.output.data).toContain("Ctrl+Q/F1");
    p.input.write("\x11");
    await p.ended;
  });

  it("keeps a Windows console's key-mode request off the terminal, so Ctrl+Q still reaches the TUI", async () => {
    const p = await entered();
    p.output.data = "";
    // A ConPTY's first bytes, in the seed and in the output after it.
    p.h.onReset({ cols: 40, rows: 11, seed: Buffer.from("\x1b[?9001h\x1b[?1004hPS> ") });
    p.h.onData(Buffer.from("\x1b[?9001;25h"));
    expect(p.output.data).not.toContain("9001");
    expect(p.output.data).toContain("\x1b[?1004h");
    expect(p.output.data).toContain("\x1b[?25h");
    expect(p.output.data).toContain("PS> ");
    p.input.write("\x11");
    expect(await p.ended).toEqual({ end: "detached" });
  });

  it("tells the deck about bytes it took out or held as well as bytes it drew", async () => {
    const p = await entered();
    // 64 KiB of nothing but taken-out requests and a held tail: nothing is drawn, all of it arrived.
    const req = "\x1b[?9001h";
    p.h.onData(Buffer.from(req.repeat(Math.floor(64 * 1024 / req.length))));
    p.h.onData(Buffer.from("\x1b[?9001h\x1b[?9001h\x1b[2"));
    const acks = p.f.sent.filter(s => (s as unknown[])[0] === "ack");
    expect(acks.length).toBe(1);
    expect((acks[0] as number[])[1]).toBeGreaterThanOrEqual(64 * 1024);
    p.input.write("\x11");
    await p.ended;
  });

  it("counts what it has written and tells the deck, a window at a time", async () => {
    const p = await entered();
    p.h.onData(Buffer.alloc(40 * 1024, 0x61));
    expect(p.f.sent.some(s => (s as unknown[])[0] === "ack")).toBe(false);
    p.h.onData(Buffer.alloc(40 * 1024, 0x62));
    expect(p.f.sent.at(-1)).toEqual(["ack", 80 * 1024]);
    p.input.write("\x11");
    await p.ended;
  });

  it("follows the terminal that typed last: another view's size is put back before the keys go up", async () => {
    const p = await entered({ columns: 40, rows: 12 });
    // The deck says another view moved the pane to 100x30.
    p.h.onSize({ cols: 100, rows: 30 });
    p.input.write("a");
    await until(() => p.f.sent.some(s => (s as unknown[])[0] === "input"));
    const after = p.f.sent.slice(p.f.sent.findIndex(s => (s as unknown[])[0] === "size"));
    expect(p.f.sent.slice(-2)).toEqual([["size", 40, 11], ["input", "a"]]);
    void after;
    // Its own size known, the next keys send none again.
    p.input.write("b");
    await until(() => p.f.sent.filter(s => (s as unknown[])[0] === "input").length === 2);
    expect(p.f.sent.slice(-1)).toEqual([["input", "b"]]);
    expect(p.f.sent.filter(s => (s as unknown[])[0] === "size")).toHaveLength(2);
    p.input.write("\x11");
    await p.ended;
  });

  it("sends its size when the terminal is resized, holds the region to it and redraws the hint", async () => {
    const p = await entered({ columns: 40, rows: 12 });
    p.output.data = "";
    p.output.columns = 60;
    p.output.rows = 20;
    p.output.emit("resize");
    expect(p.f.sent.at(-1)).toEqual(["size", 60, 19]);
    expect(p.output.data).toContain("\x1b[1;19r");
    expect(p.output.data).toContain("\x1b[20;1H");
    // The pane's regions are held to the new rows too.
    p.output.data = "";
    p.h.onData(Buffer.from("\x1b[r"));
    expect(p.output.data).toContain("\x1b[1;19r");
    p.input.write("\x11");
    await p.ended;
  });

  it("with keepTerminal, leaves the keys raw and read: no pause, no switch of mode, going in or out", async () => {
    const t = tty();
    t.input.isRaw = true;
    t.input.resume();
    const f = fakeOpen();
    const c = connectPane({ port: 4999, ticket: "t", size: () => ({ columns: t.output.columns, rows: t.output.rows }), open: f.open, waitMs: 500 });
    f.h.onHello({ kind: "A", sizeOwner: "dock", readOnly: false });
    const connected = await c;
    if (!connected.ok) throw new Error("not connected");
    let paused = 0;
    const pause = t.input.pause.bind(t.input);
    t.input.pause = () => { paused += 1; return pause(); };
    const ended = runPane({ session: connected.session, input: t.input, output: t.output, kind: "Claude", project: "alpha", keepTerminal: true });
    t.input.write("hi");
    t.input.write("\x11");
    expect(await ended).toEqual({ end: "detached" });
    expect(f.sent).toContainEqual(["input", "hi"]);
    // On Windows a raw mode ended in the tick of the pause left a line-mode read
    // behind, which took the keys typed after Ctrl+Q: here nothing is switched.
    expect(t.input.modes).toEqual([]);
    expect(paused).toBe(0);
    expect(t.input.isPaused()).toBe(false);
    expect(t.input.listenerCount("data")).toBe(0);
    // The screen is still given back whole.
    expect(t.output.data.endsWith("\x1b[?1049l")).toBe(true);
  });

  it("goes back at once and says the last line when the pane stopped within seconds of going in", async () => {
    let now = 1_000;
    const p = await entered({}, { clock: () => now, stopWatchMs: 5_000 });
    p.h.onData(Buffer.from("claude: no conversation found with session ID abc\r\n"));
    now += 800;
    p.h.onExit({ reason: "ended", exitStatus: 1 });
    expect(await p.ended).toMatchObject({ end: "stopped", said: "claude: no conversation found with session ID abc" });
    expect(p.input.modes).toEqual([true, false]);
  });

  it("says a pane that had ended when it was reached stopped as it opened, whenever that is", async () => {
    let now = 0;
    const p = await entered({}, { clock: () => now });
    p.h.onReset({ cols: 40, rows: 11, seed: Buffer.from("last screen\r\nError: spawn ENOENT\r\n") });
    now += 60_000;
    p.h.onExit({ reason: "ended", atOpen: true });
    expect(await p.ended).toMatchObject({ end: "stopped", said: "Error: spawn ENOENT" });
  });

  it("says ended, not stopped, for a pane that ran for a while", async () => {
    let now = 0;
    const p = await entered({}, { clock: () => now, stopWatchMs: 5_000 });
    now += 20_000;
    p.h.onExit({ reason: "ended", exitStatus: 0 });
    expect(await p.ended).toMatchObject({ end: "ended" });
  });

  it("tells a deck that is stopping, a pane taken away, a lost socket and a signal apart", async () => {
    const a = await entered();
    a.h.onExit({ reason: "server-shutdown" });
    expect(await a.ended).toMatchObject({ end: "shutdown" });
    const b = await entered();
    b.h.onExit({ reason: "detached" });
    expect(await b.ended).toMatchObject({ end: "detached" });
    const c = await entered();
    c.h.onError({ kind: "lost", code: 1006 });
    expect(await c.ended).toMatchObject({ end: "lost" });
    const d = await entered();
    process.emit("SIGHUP" as any);
    expect(await d.ended).toMatchObject({ end: "signal", signal: "SIGHUP" });
    expect(d.f.sent.at(-1)).toEqual(["close"]);
  });
});

describe("another device holding the pane", () => {
  it("says it in one line, with the size, in Unicode and in ASCII", () => {
    expect(foreignLine({ cols: 112, rows: 38 })).toBe("Another device is using this session at 112×38 — type to take it back");
    expect(foreignLine({ cols: 112, rows: 38, unicode: false })).toBe("Another device is using this session at 112x38 - type to take it back");
    // The wording that fits: a phone's width gets a shorter one, never a cut.
    expect(foreignLine({ cols: 112, rows: 38, width: 58 })).toBe("Another device has it at 112×38 — type to take it back");
    expect(foreignLine({ cols: 112, rows: 38, width: 43 })).toBe("Held at 112×38 — type to take it back");
  });

  const kit = headlessXterm();
  it("draws the line in the middle of the emptied pane, keeps the hint, and gives the rows back", async () => {
    needed("@xterm/headless", kit !== null);
    if (!kit) return;
    const screen = new kit.Terminal({ cols: 80, rows: 13, allowProposedApi: true, scrollback: 0 });
    const pending: Promise<void>[] = [];
    const frame = createFrame({ write: (s: string) => { pending.push(new Promise(r => screen.write(s, r))); }, size: () => ({ columns: 80, rows: 13 }), hint: hintLine({ kind: "Claude", project: "alpha" }) });
    const lines = async () => { await Promise.all(pending); const b = screen.buffer.active; return Array.from({ length: 13 }, (_, y) => b.getLine(y)?.translateToString(true) ?? ""); };
    frame.begin();
    pending.push(new Promise(r => screen.write("old pane text\r\nmore", r)));
    frame.notice(foreignLine({ cols: 112, rows: 38 }));
    let rows = await lines();
    const line = foreignLine({ cols: 112, rows: 38 });
    expect(rows.filter(r => r.includes("Another device"))).toHaveLength(1);
    expect(rows[5].trim()).toBe(line);
    expect(rows[5].indexOf("Another")).toBe(Math.floor((80 - line.length) / 2));
    expect(rows.join("\n")).not.toContain("old pane text");
    expect(rows[12]).toContain("Ctrl+Q/F1");
    frame.resumed();
    rows = await lines();
    expect(rows.slice(0, 12).every(r => r === "")).toBe(true);
    expect(rows[12]).toContain("Ctrl+Q/F1");
  });
});
