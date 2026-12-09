// tmux-control.mjs against a real tmux, on a private socket, with real programs
// in the panes.
//
// tmux-control.test.ts pins the protocol against a scripted peer; this file
// asks the question that peer cannot answer: does the panel show what tmux
// shows? The control is tmux itself, as in the phase-0 spike: `capture-pane`
// reads back tmux's own idea of the pane, and an emulator fed only by this
// module's seed and its 'output' stream is compared with it — text row by row,
// every attribute cell by cell, and the cursor — after typing, bursts, resizes,
// a reseed in the middle of a burst and a forced %pause. The rest of the file is
// the behaviour the panel leans on: bytes typed arrive exactly, a paste is
// bracketed only when the program asked, quoting survives tmux's parser,
// ignore-size leaves the user's window alone, and closing the panel leaves the
// session running.
//
// NO SKIP GATE, ON PURPOSE. Every case starts by checking for tmux and returns
// when there is none, rather than `skipIf` — a register entry in
// skip-gates.mjs, and a skipped case CI would have to account for on every leg
// (see codex-compressed-rollout.test.ts for the house reasoning). tmux comes
// from CCDECK_TMUX or PATH and must be 3.2 or newer. The emulator is
// @xterm/headless with the graphemes addon the stage itself loads (headless is
// not a dependency of the deck): it is resolved from CCDECK_TEST_XTERM (a
// directory whose node_modules holds both) or from this checkout. Without it
// the screen comparisons fall back to checks that need no emulator and say
// NOT TESTED on stderr; in CI, whose `npm ci` installs both, a case that would
// compare screens fails instead (utf8-frames-kit.mjs, needed(), as in the
// sibling files). To run the whole of it:
//
//   CCDECK_TMUX=/path/to/tmux CCDECK_TEST_XTERM=/dir/with/node_modules \
//     npx vitest run tmux-control-tmux
//
// Each run gets its own `-L ccdeck-test-tc-*` server, started with no config
// file and killed afterwards, so neither the user's tmux nor the deck's own
// `-L ccdeck` server is ever touched. The programs in the panes come from
// tmux-control-tui.mjs.
import { describe, it, expect, afterAll, afterEach } from "vitest";
import { execFileSync, spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rmTempDir } from "./rm-temp-dir";
// @ts-expect-error — plain .mjs server module, no types
import { openControl, quoteTmuxArg } from "../../server/tmux-control.mjs";
// @ts-expect-error — plain .mjs server module, no types
import { liveChildPids } from "../../server/exec-children.mjs";
// @ts-expect-error — plain .mjs test kit, no types
import { needed, requireGraphemes } from "./utf8-frames-kit.mjs";

/** A tmux this file may use, or null: CCDECK_TMUX, else `tmux` on PATH, 3.2+. */
function realTmux(): string | null {
  if (process.platform === "win32") return null;
  for (const bin of [process.env.CCDECK_TMUX, "tmux"]) {
    if (!bin) continue;
    const r = spawnSync(bin, ["-V"], { encoding: "utf8", timeout: 5000 });
    const m = /^tmux (?:next-)?(\d+)\.(\d+)/.exec(r.stdout ?? "");
    if (r.status === 0 && m && (Number(m[1]) > 3 || (Number(m[1]) === 3 && Number(m[2]) >= 2))) return bin;
  }
  return null;
}

interface Xterm { Terminal: new (o: object) => any; Widths: new () => object }
/** Why the emulator did not load from the last place tried, for the failure below. */
let xtermError = "";
/** @xterm/headless and the graphemes addon, if this machine has them. */
function headlessXterm(): Xterm | null {
  const roots = [process.env.CCDECK_TEST_XTERM, fileURLToPath(new URL("../../../", import.meta.url))];
  for (const root of roots) {
    if (!root) continue;
    try {
      const req = createRequire(join(root, "resolve-from-here.js"));
      // The addon as a browser loads it, or Node's Buffer pool decides its widths (requireGraphemes says how).
      return { Terminal: req("@xterm/headless").Terminal, Widths: requireGraphemes(req) };
    } catch (e) { xtermError = (e instanceof Error ? e.message : String(e)).split("\n")[0]; }
  }
  return null;
}

const TMUX = realTmux();
/** What TMUX says it is ("tmux 3.4"), for messages. */
const TMUX_V = TMUX ? (spawnSync(TMUX, ["-V"], { encoding: "utf8", timeout: 5000 }).stdout ?? "").trim() : "";
/** TMUX's version as major * 100 + minor: "tmux 3.4" is 304, "tmux 3.6a" 306, "tmux next-3.7" 307. */
const TMUX_VERSION = (() => {
  const m = /^tmux (?:next-)?(\d+)\.(\d+)/.exec(TMUX_V);
  return m ? Number(m[1]) * 100 + Number(m[2]) : null;
})();
// COMPATIBILITY RULE, tmux 3.2 to 3.5 only — for review. Those keep a wide
// glyph in column 1 whose right half a run of ASCII from column 2 overwrote,
// and put the run after it, so their screen is one cell off from the bytes
// the pane wrote, until column 1 is written again; xterm.js and tmux 3.6 on
// blank the glyph (upstream 9c07903a, "Correctly remove overwritten wide
// characters at column 1", 2025-07-18, first in 3.6). The stress TUI does
// exactly that now and then (four times in its first 240 frames at 100x30),
// so on those versions the comparison found tmux's mistake, not the panel's,
// and a reseed copied the shifted row into the panel (the %pause case failed
// on every run on 3.4). There, and only there, the stress TUI leaves that one
// write out (`stress pre-3.6`, tmux-control-tui.mjs), as it leaves out the two
// things every tmux and xterm.js draw differently; nothing in the comparison
// is relaxed. The "half" case below checks, on every tmux, that this rule and
// the tmux at hand agree.
const BEFORE_36 = TMUX_VERSION !== null && TMUX_VERSION < 306;
const BEFORE_37 = TMUX_VERSION !== null && TMUX_VERSION < 307;
const STRESS = BEFORE_36 ? ["stress", "pre-3.6"] : ["stress"];
const X = headlessXterm();
/** Whether the screen comparisons can run: no emulator gives the checks that
 *  need none outside CI (and NOT TESTED), and fails the case in CI. */
const xterm = () => needed(`@xterm/headless with its graphemes addon${X ? "" : ` (${xtermError || "not found"})`}`, X);
/** Output a stopped reader must leave tmux holding, well past any pipe or socket buffer. */
const HELD_BACK = 512 * 1024;
const SOCKET = `ccdeck-test-tc-${process.pid}-${randomBytes(3).toString("hex")}`;
const FIXTURE = fileURLToPath(new URL("./tmux-control-tui.mjs", import.meta.url));
const NODE = process.execPath;
const DIR = mkdtempSync(join(tmpdir(), "ccdeck-tc-"));
// The tmux server's environment, which every pane inherits. Not nested in the
// developer's own tmux, and no $ENV for `sh` to source.
const ENV: NodeJS.ProcessEnv = { ...process.env, PS1: "$ " };
delete ENV.TMUX;
delete ENV.TMUX_PANE;
delete ENV.ENV;

/** Run tmux on this file's own server. `-u` so a capture is never degraded for
 *  a client tmux thinks cannot show UTF-8; `-f /dev/null` so no user config. */
function tm(...args: string[]): string {
  return execFileSync(TMUX!, ["-u", "-L", SOCKET, "-f", "/dev/null", ...args], { env: ENV, encoding: "utf8", timeout: 5000 });
}

const opened: any[] = [];
function open(opts: Record<string, unknown>) {
  const c = openControl({ tmux: TMUX, socket: { name: SOCKET }, ...opts });
  opened.push(c);
  return c;
}
afterEach(async () => { await Promise.all(opened.splice(0).map(c => c.close())); });
afterAll(() => {
  if (TMUX) {
    // tmux leaves its socket file behind when the server is killed, so it is
    // asked where that is first and the file is removed after — this run's
    // socket and nothing else.
    let socketPath = "";
    try { socketPath = tm("list-sessions", "-F", "#{socket_path}").split("\n")[0]; } catch { /* no server */ }
    try { tm("kill-server"); } catch { /* already gone */ }
    if (basename(socketPath) === SOCKET) rmSync(socketPath, { force: true });
  }
  rmTempDir(DIR);
});

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function waitFor(cond: () => boolean, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}
const onAlt = (target: string) => tm("display-message", "-p", "-t", target, "#{alternate_on}").trim() === "1";
const paneOf = (target: string) => tm("display-message", "-p", "-t", target, "#{pane_id}").trim();

// ── the comparison with tmux's own screen ────────────────────────────────────

function makeTerm(cols: number, rows: number, scrollback = 0) {
  const t = new X!.Terminal({ cols, rows, scrollback, allowProposedApi: true });
  // The widths the stage draws with (use-terminal-session.ts): an emoji
  // sequence is one cluster, as tmux and Claude Code count it.
  t.loadAddon(new X!.Widths());
  return t;
}
const write = (t: any, data: string | Uint8Array) => new Promise<void>(r => t.write(data, r));

function cellKey(cell: any): string {
  if (!cell) return "∅";
  return [cell.getChars() || " ", cell.getWidth(), cell.getFgColorMode(), cell.getFgColor(), cell.getBgColorMode(),
    cell.getBgColor(), cell.isBold(), cell.isItalic(), cell.isDim(), cell.isUnderline(), cell.isInverse(),
    cell.isStrikethrough()].join("|");
}

const isBlank = (cell: any) => !!cell && (cell.getChars() === "" || cell.getChars() === " ") && cell.getWidth() === 1;

/** Where the live emulator and tmux disagree about `pane`, if anywhere. */
async function differences(live: any, pane: string): Promise<string[]> {
  const [cx, cy, w, h] = tm("display-message", "-p", "-t", pane, "#{cursor_x} #{cursor_y} #{pane_width} #{pane_height}")
    .trim().split(" ").map(Number);
  const plain = tm("capture-pane", "-p", "-t", pane).split("\n").slice(0, h);
  const sgr = tm("capture-pane", "-p", "-e", "-N", "-t", pane).split("\n").slice(0, h);
  // tmux's rows written into an emulator of the same make, so attributes are
  // compared in one emulator's terms. Placed per row with no reset between
  // rows, because capture-pane carries attributes across a line end.
  const truth = makeTerm(w, h);
  let s = "\x1b[0m\x1b[H\x1b[2J";
  sgr.forEach((row, y) => { s += `\x1b[${y + 1};1H${row}`; });
  await write(truth, `${s}\x1b[0m\x1b[${cy + 1};${cx + 1}H`);
  const out: string[] = [];
  if (live.cols !== w || live.rows !== h) out.push(`size: live ${live.cols}x${live.rows}, tmux ${w}x${h}`);
  const lb = live.buffer.active, tb = truth.buffer.active;
  for (let y = 0; y < h && out.length < 8; y++) {
    const ll = lb.getLine(lb.baseY + y), tl = tb.getLine(tb.baseY + y);
    const liveText = (ll ? ll.translateToString(true) : "").replace(/\s+$/, "");
    const tmuxText = (plain[y] ?? "").replace(/\s+$/, "");
    if (liveText !== tmuxText) out.push(`row ${y}\n  live: ${JSON.stringify(liveText)}\n  tmux: ${JSON.stringify(tmuxText)}`);
    for (let x = 0; x < w; x++) {
      const lc = ll?.getCell(x), tc = tl?.getCell(x);
      const a = cellKey(lc), b = cellKey(tc);
      if (a === b) continue;
      // ONE KNOWN DISAGREEMENT, AND IT IS THE EMULATORS'. When a narrow glyph
      // overwrites half of a wide one (世, 🚀), the orphaned half becomes a
      // blank: xterm.js gives it the CURRENT pen, tmux the default. The stress
      // TUI does that constantly, so blank cells may differ in colour — and
      // only blank cells: with the wide glyphs taken out of the fixture, every
      // cell of these comparisons matched, attributes included. A byte lost on
      // the wire moves or changes glyphs, which the text and non-blank checks
      // still catch.
      if (isBlank(lc) && isBlank(tc)) continue;
      out.push(`cell ${x},${y}: live ${a} tmux ${b}`);
      break;
    }
  }
  if (lb.cursorX !== cx || lb.cursorY !== cy) out.push(`cursor: live ${lb.cursorX},${lb.cursorY} tmux ${cx},${cy}`);
  truth.dispose();
  return out;
}

/**
 * An emulator fed the way the panel feeds one: reset and seeded from seed(),
 * then every 'output' in order, resized at each 'size' at its place in the
 * stream. `settle` waits for the pane to go quiet and the writes to land.
 */
function mirror(c: any) {
  const term = makeTerm(80, 24, 3000);
  let chain: Promise<unknown> = Promise.resolve();
  let last = Date.now();
  c.on("output", (d: Buffer) => {
    last = Date.now();
    const copy = Buffer.from(d);
    chain = chain.then(() => write(term, copy));
  });
  c.on("size", ({ cols, rows }: { cols: number; rows: number }) => {
    last = Date.now();
    chain = chain.then(() => term.resize(cols, rows));
  });
  return {
    term,
    touch() { last = Date.now(); },
    async seed() {
      const s = await c.seed();
      // Queued before anything else can run, as seed() requires.
      chain = chain.then(async () => { term.reset(); term.resize(s.cols, s.rows); await write(term, s.bytes); });
      last = Date.now();
      await chain;
      return s;
    },
    /** The screen's rows once every write queued so far has landed, before
     *  anything queued after this call (a seed's reset). */
    snapshot(): Promise<string[]> {
      const p = chain.then(() => {
        const b = term.buffer.active;
        return Array.from({ length: term.rows }, (_, y) => b.getLine(b.baseY + y)?.translateToString(true) ?? "");
      });
      chain = p;
      return p;
    },
    async settle(quietMs = 400, maxMs = 8000) {
      const start = Date.now();
      while (Date.now() - start < maxMs && Date.now() - last < quietMs) await sleep(50);
      await chain;
    },
  };
}

// ── the cases ────────────────────────────────────────────────────────────────

describe("against a real tmux", () => {
  it("draws what tmux draws: seed then stream match tmux's own screen through bursts, resizes and a reseed mid-burst", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "fid", "-x", "120", "-y", "40", NODE, FIXTURE, ...STRESS);
    await waitFor(() => onAlt("fid"), "the TUI to take the alternate screen");
    const c = open({ target: "fid" });
    await c.ready;
    expect(await c.resize(100, 30), "the dock sizes a window nobody else is attached to").toEqual({ ok: true, lines: [] });
    if (!xterm()) {
      // No emulator here: the stream must still flow after a seed that says
      // "alternate screen", and stop being dropped once seeded.
      let bytes = 0;
      c.on("output", (d: Buffer) => { bytes += d.length; });
      const s = await c.seed();
      expect([s.cols, s.rows, s.alternate]).toEqual([100, 30, true]);
      expect(s.bytes.includes("\x1b[?1049h"), "the seed enters the alternate screen").toBe(true);
      await c.input("s");
      await waitFor(() => bytes > 10_000, "a burst of output");
      return;
    }
    const m = mirror(c);
    await m.seed();
    await m.settle();
    expect(await differences(m.term, "fid"), "as seeded").toEqual([]);

    m.touch();
    await c.input("s");
    await m.settle();
    expect(await differences(m.term, "fid"), "after a burst of 60 frames").toEqual([]);

    m.touch();
    await c.input("s");
    await sleep(300);
    await c.resize(80, 24);
    await sleep(300);
    await c.resize(110, 35);
    await m.settle();
    expect(await differences(m.term, "fid"), "after a burst through two resizes").toEqual([]);

    // The boundary rule under load: a second seed taken while the TUI is
    // writing flat out, then the stream that follows it.
    await c.input("r");
    await sleep(300);
    await m.seed();
    await sleep(600);
    m.touch();
    await c.input("q");
    await m.settle();
    expect(await differences(m.term, "fid"), "after a reseed in the middle of a burst").toEqual([]);
  }, 40_000);

  it("leaves out of the stress TUI exactly what this tmux draws wrong: a wide glyph in column 1 half overwritten, before 3.6 only", async () => {
    if (!TMUX) return;
    // 界 in column 1, then Z in column 2 over its right half, then a title.
    tm("new-session", "-d", "-s", "half", "-x", "20", "-y", "3", NODE, FIXTURE, "half");
    await waitFor(() => tm("display-message", "-p", "-t", "half", "#{pane_title}").trim() === "half", "the title written after the glyphs");
    const row = tm("capture-pane", "-p", "-t", "half").split("\n")[0].trimEnd();
    if (BEFORE_36) expect(row, `${TMUX_V} keeps 界 and puts Z after it; if it no longer does, the pre-3.6 rule goes`).toBe("界Z");
    else expect(row, `${TMUX_V} blanks 界, so the stress TUI keeps every write`).toBe(" Z");
    if (xterm()) {
      const t = makeTerm(20, 3);
      await write(t, "\x1b[2J\x1b[1;1H界\x1b[1;2HZ");
      expect(t.buffer.active.getLine(0).translateToString(true).trimEnd(), "what the panel draws from the same bytes").toBe(" Z");
      t.dispose();
    }
  });

  it("seeds the alternate screen with its modes, and the shell under it is there when the program leaves", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "alt", "-x", "100", "-y", "20", "sh");
    await sleep(200);
    // The shell's last output before the program has no line end, so the
    // program starts with the cursor in the middle of a row: what a prompt
    // drawn before the command was typed leaves too (CI typed ahead of sh now
    // and then). On one line, so the order is the same on every run.
    tm("send-keys", "-t", "alt", "-l", `seq 1 30; printf 'no line end'; '${NODE}' '${FIXTURE}' alt`);
    tm("send-keys", "-t", "alt", "Enter");
    await waitFor(() => onAlt("alt"), "the program to take the alternate screen");
    await sleep(200);
    // The panel opens now, late: everything below was set before it attached.
    const c = open({ target: "alt" });
    await c.ready;
    await c.resize(100, 20);
    if (!xterm()) {
      const s = await c.seed();
      const text = s.bytes.toString("utf8");
      const enter = text.indexOf("\x1b[?1049h");
      expect(s.alternate).toBe(true);
      expect(enter, "the seed enters the alternate screen").toBeGreaterThan(0);
      expect(text.slice(0, enter), "after rebuilding the shell's screen under it").toMatch(/\r\n29 *\r\n30 *\r\n/);
      expect(text.slice(enter), "mouse and keypad modes are restated").toContain("\x1b[?1003h");
      return;
    }
    const m = mirror(c);
    await m.seed();
    await m.settle();
    expect(await differences(m.term, "alt"), "the alternate screen, as seeded").toEqual([]);
    expect(m.term.modes.mouseTrackingMode, "any-event mouse, set before the attach, is known").toBe("any");
    expect(m.term.modes.applicationCursorKeysMode, "cursor keys in application mode").toBe(true);
    expect(m.term.modes.applicationKeypadMode, "keypad in application mode").toBe(true);
    // Where ?1049l puts the cursor back: after "no line end", on its row.
    const back = tm("display-message", "-p", "-t", "alt", "#{alternate_saved_x},#{alternate_saved_y}").trim();
    m.touch();
    await c.input("q");
    // alternate_on drops at the program's ?1049l, before it has exited and sh
    // has drawn its prompt; a comparison straight after races the prompt. The
    // prompt moves tmux's cursor on from where ?1049l put it back — whatever
    // the platform's sh draws for one: macOS's never matched a literal "$" —
    // so wait for that, then for the stream to go quiet from there.
    let seen = "";
    await waitFor(() => {
      seen = tm("display-message", "-p", "-t", "alt", "#{alternate_on} #{cursor_x},#{cursor_y}").trim();
      return seen.startsWith("0 ") && seen.slice(2) !== back;
    }, "the program to leave and the shell's prompt").catch((e: Error) => {
      throw new Error(`${e.message}; tmux's alternate_on and cursor: ${seen}, saved ${back}`);
    });
    m.touch();
    await m.settle();
    expect(await differences(m.term, "alt"), "back on the shell, prompt where tmux puts it").toEqual([]);
    expect(m.term.modes.mouseTrackingMode, "and the program's own exit turned the mouse off again").toBe("none");
  }, 30_000);

  it("types raw bytes into the pane exactly, in order across send-keys chunks", async () => {
    if (!TMUX) return;
    const file = join(DIR, "typed.bin");
    tm("new-session", "-d", "-s", "rec", "-x", "80", "-y", "24", NODE, FIXTURE, "record", file);
    await waitFor(() => existsSync(`${file}.ready`), "the recorder");
    const c = open({ target: "rec" });
    await c.ready;
    const long = Buffer.alloc(1300);
    for (let i = 0; i < long.length; i++) long[i] = 0x61 + (i % 26);
    const sent = Buffer.concat([
      Buffer.from([0x03, 0x1b, 0x5b, 0x41, 0x0d, 0x7f, 0x09, 0x1b]),
      Buffer.from("héllo 世界 🚀 —\r", "utf8"),
      long,
    ]);
    expect(await c.input(sent), "1.3 KB is three send-keys commands").toEqual({ ok: true, lines: [] });
    expect(await c.input("tail")).toEqual({ ok: true, lines: [] });
    const want = Buffer.concat([sent, Buffer.from("tail")]);
    await waitFor(() => existsSync(file) && statSync(file).size >= want.length, "every byte to arrive");
    expect(readFileSync(file).equals(want), "Ctrl-C, ESC, DEL, UTF-8 and a long run, byte for byte and in order").toBe(true);
  });

  it("pastes text with newlines bracketed when the program asked for it, and plain when it did not", async () => {
    if (!TMUX) return;
    const asked = join(DIR, "bracketed.bin");
    const plain = join(DIR, "plain.bin");
    tm("new-session", "-d", "-s", "pb", "-x", "80", "-y", "24", NODE, FIXTURE, "record", asked, "bracketed");
    tm("new-session", "-d", "-s", "pp", "-x", "80", "-y", "24", NODE, FIXTURE, "record", plain);
    await waitFor(() => existsSync(`${asked}.ready`) && existsSync(`${plain}.ready`), "the recorders");
    const text = "first line\nsecond \"quoted\" $HOME ~/x ; #{pane_id}\r\nthird \\ end — 世界";
    // tmux turns each LF into CR, as a terminal paste does; CRLF was folded first.
    const body = text.replace(/\r\n/g, "\n").replace(/\n/g, "\r");
    const a = open({ target: "pb" });
    const p = open({ target: "pp" });
    expect(await a.paste(text)).toEqual({ ok: true, lines: [] });
    expect(await p.paste(text)).toEqual({ ok: true, lines: [] });
    await waitFor(() => existsSync(asked) && existsSync(plain) && statSync(plain).size >= Buffer.byteLength(body), "the pastes");
    await waitFor(() => statSync(asked).size >= Buffer.byteLength(body) + 12, "the bracketed paste");
    expect(readFileSync(asked, "utf8"), "the program enabled bracketed paste, so the paste is wrapped")
      .toBe(`\x1b[200~${body}\x1b[201~`);
    expect(readFileSync(plain, "utf8"), "this one did not, so it is not").toBe(body);
    expect(tm("list-buffers", "-F", "#{buffer_name}"), "the staging buffers were deleted after use").not.toContain("ccdeck-paste");
  });

  it("quotes arguments so tmux's own parser hands back exactly the string", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "quote", "-x", "80", "-y", "24", "sh");
    const c = open({ target: "quote" });
    await c.ready;
    const file = join(DIR, "buffer.out");
    const samples = [
      "two words", "say \"hi\" and 'bye'", "$HOME and ${HOME} and $", "a;b; c ;", "~/notes", "~", "x ~y",
      "line\nbreak\n\n  indented", "tab\tand cr\r", "\x01\x1b[31mred\x7f", "héllo 世界 🚀 — ﬁ é",
      "back\\slash\\", "\\n is not a newline", "#{pane_id} #(echo hi) ##", "-looks-like-a-flag", "%if 1", "{ braces }",
    ];
    for (const s of samples) {
      const set = await c.cmd(`set-buffer -b ccdeck-test-quote -- ${quoteTmuxArg(s)}`);
      expect(set.ok, `set-buffer took ${JSON.stringify(s)}: ${set.lines.join(" ")}`).toBe(true);
      const save = await c.cmd(`save-buffer -b ccdeck-test-quote ${quoteTmuxArg(file)}`);
      expect(save.ok, `save-buffer: ${save.lines.join(" ")}`).toBe(true);
      await waitFor(() => existsSync(file), "the saved buffer");
      expect(readFileSync(file, "utf8"), "the buffer holds exactly what was quoted").toBe(s);
    }
  });

  it("with ignoreSize, leaves a 200-column window at 200, reports the pane's size, and does not move the user's window", async () => {
    if (!TMUX) return;
    const idle = join(DIR, "idle.bin");
    tm("new-session", "-d", "-s", "wide", "-x", "200", "-y", "50", NODE, FIXTURE, "record", idle);
    tm("new-window", "-t", "wide", NODE, FIXTURE, "record", `${idle}.2`);
    tm("select-window", "-t", "wide:0");
    // The user's own terminal, 200 columns wide.
    const user = open({ target: "wide" });
    await user.ready;
    await user.resize(200, 50);
    const pane = paneOf("wide:1");
    // Case B: the panel attaches by pane, ignoring size.
    const dock = open({ target: pane, ignoreSize: true });
    const r = await dock.ready;
    expect([r.pane, r.cols, r.rows], "it streams the pane it was given, at that pane's size").toEqual([pane, 200, 50]);
    expect(tm("display-message", "-p", "-t", "wide", "#{window_index}").trim(),
      "attaching by pane would have made window 1 current; attaching by its session does not").toBe("0");
    expect(await dock.resize(80, 24), "the panel's own size is not asked for").toEqual({ ok: true, lines: [] });
    await sleep(200);
    expect(tm("display-message", "-p", "-t", pane, "#{window_width}x#{window_height}").trim(), "the window kept its size")
      .toBe("200x50");
    const seed = await dock.seed();
    expect([seed.cols, seed.rows], "the panel draws at the pane's size").toEqual([200, 50]);

    const sizes: unknown[] = [];
    dock.on("size", (s: unknown) => sizes.push(s));
    tm("resize-window", "-t", "wide:1", "-x", "150", "-y", "40");
    await waitFor(() => sizes.length > 0, "the size event");
    expect(sizes, "a change made elsewhere is reported").toEqual([{ cols: 150, rows: 40 }]);

    // The control this case is measured against: the same attach WITHOUT
    // ignore-size takes the window to its own size.
    tm("resize-window", "-t", "wide:1", "-A");
    const shrinking = open({ target: "wide" });
    await shrinking.ready;
    await shrinking.resize(120, 40);
    await waitFor(() => tm("display-message", "-p", "-t", "wide:0", "#{window_width}").trim() === "120", "the shrink");
  }, 30_000);

  it("leaves the user's session environment as it was: update-environment is not applied from the deck's", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "envs", NODE, FIXTURE, "record", join(DIR, "envs.bin"));
    // What the user's own desktop terminal put there when it made the session.
    tm("set-environment", "-t", "envs", "SSH_AUTH_SOCK", "/run/user/1000/agent.sock");
    tm("set-environment", "-t", "envs", "DISPLAY", ":0");
    const sessionEnv = () => tm("show-environment", "-t", "envs").split("\n").filter(l => /^-?(SSH_AUTH_SOCK|DISPLAY)\b/.test(l)).sort();
    const before = sessionEnv();
    expect(before).toEqual(["DISPLAY=:0", "SSH_AUTH_SOCK=/run/user/1000/agent.sock"]);
    // A deck started by a login item: no agent socket, no display, both of
    // which are on tmux's default update-environment list.
    const deckEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C.UTF-8",
      ...(process.env.TMUX_TMPDIR ? { TMUX_TMPDIR: process.env.TMUX_TMPDIR } : {}) };
    const c = open({ target: paneOf("envs"), pane: paneOf("envs"), ignoreSize: true, env: deckEnv });
    await c.ready;
    await c.seed();
    expect(sessionEnv(), "attaching did not strip or replace them").toEqual(before);
    await c.close();
    expect(sessionEnv(), "nor did leaving").toEqual(before);
  }, 30_000);

  it("answers a pane that asks its terminal's colours with the panel's, once told them, on every tmux", async () => {
    if (!TMUX) return;
    // From the window's style on any tmux, and from the client's report too
    // from 3.5 (tmux-control.mjs's colours).
    // A program that, on Enter, asks OSC 11 and OSC 10 the way Claude Code's
    // auto theme does and writes down whatever its terminal answered.
    const asker = join(DIR, "asker.cjs");
    writeFileSync(asker, [
      "const out = process.argv[2];",
      "process.stdin.setRawMode(true);",
      "let armed = false, got = '';",
      "process.stdin.on('data', d => {",
      "  if (!armed) { armed = true; process.stdout.write('\\x1b]11;?\\x07\\x1b]10;?\\x07'); setTimeout(() => { require('fs').writeFileSync(out, got); process.exit(0); }, 800); return; }",
      "  got += d.toString('latin1');",
      "});",
    ].join("\n"));
    const ask = async (session: string, colours: [string, string] | null) => {
      const out = join(DIR, `${session}.reply`);
      tm("new-session", "-d", "-s", session, "-x", "80", "-y", "24", NODE, asker, out);
      const c = open({ target: session });
      await c.ready;
      await c.resize(80, 24);
      await c.seed();
      if (colours) expect(await c.colours(...colours)).toEqual({ ok: true, lines: [] });
      await c.input("\r");
      await waitFor(() => existsSync(out), `${session}'s reply`);
      return readFileSync(out, "latin1");
    };
    const told = await ask("colours-told", ["#1f2328", "#fafaf8"]);
    expect(told, "the background asked for is the panel's").toContain("\x1b]11;rgb:fafa/fafa/f8f8");
    expect(told, "and the foreground").toContain("\x1b]10;rgb:1f1f/2323/2828");
    // The control this is measured against: nobody told tmux, so it answers
    // something else — black, on 3.8 — which an auto theme reads as dark.
    const untold = await ask("colours-untold", null);
    expect(untold).not.toContain("fafa/fafa/f8f8");
  }, 30_000);

  it("recovers from a %pause: tmux is told to continue, 'reseed' fires, once more when the pane is quiet, and the stream after it matches tmux's screen", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "slow", "-x", "100", "-y", "30", NODE, FIXTURE, ...STRESS);
    await waitFor(() => onAlt("slow"), "the TUI");
    let child: ChildProcess | null = null;
    const c = open({ target: "slow", pauseAfter: 1,
      spawn: (file: string, args: string[], opts: SpawnOptions) => (child = spawn(file, args, opts)) });
    await c.ready;
    await c.resize(100, 30);
    const m = xterm() ? mirror(c) : null;
    let bytes = 0;
    c.on("output", (d: Buffer) => { bytes += d.length; });
    const reseeds: Promise<unknown>[] = [];
    // What the panel does with the event: seed again.
    c.on("reseed", () => { reseeds.push(m ? m.seed() : c.seed()); });
    await (m ? m.seed() : c.seed());
    // A reader that has stopped reading — a stalled browser tab, in effect.
    // tmux pauses the pane only once output it could not hand over is older
    // than pause-after, and output goes unhanded only after the pipe to the
    // reader is full. The pipe's size (the OS) and the pane's write rate (the
    // machine) both differ, so no fixed stall is right everywhere. The stall
    // ends on what can be seen instead: tmux goes on drawing the pane for its
    // other clients, and the TUI prints its frame number on row 1, so the
    // frames drawn while the reader is stopped, times the bytes a frame cost
    // (measured above), say how much tmux has had to hold back.
    // (None before the first frame is drawn.)
    const frame = () => Number(/frame (\d+)/.exec(tm("capture-pane", "-p", "-t", "slow", "-S", "0", "-E", "0"))?.[1] ?? -1);
    const framesThen = frame(), bytesThen = bytes;
    await c.input("r");
    await waitFor(() => frame() >= framesThen + 10, "the pane to draw frames");
    await waitFor(() => bytes > bytesThen, "those frames to arrive");
    const framesNow = frame();
    const perFrame = (bytes - bytesThen) / (framesNow - framesThen);
    expect(perFrame, "bytes the pane sends per frame").toBeGreaterThan(0);
    const wantFrames = Math.ceil(HELD_BACK / perFrame);
    child!.stdout!.pause();
    await waitFor(() => frame() >= framesNow + wantFrames, `${wantFrames} frames to be drawn behind the stopped reader`, 30_000);
    // The one wait that is time: tmux decides a pane is behind by the age of
    // the oldest output it could not hand over, so that data has to be older
    // than pause-after (1 s above), whatever the pane did meanwhile.
    await sleep(1500);
    child!.stdout!.resume();
    await waitFor(() => reseeds.length > 0, "the reseed", 8000);
    await Promise.all(reseeds);
    const after = bytes;
    await waitFor(() => bytes > after + 5000, "output to flow again after the continue");
    m?.touch();
    await c.input("q");
    // That seed can land inside one of the TUI's writes whose start tmux
    // skipped, and the rest then draws as text ("26m"). Once the pane is
    // quiet the client asks for one more seed (tmux-control.mjs, "Flow
    // control"), taken between writes.
    await waitFor(() => reseeds.length > 1, "the second seed, once the pane is quiet", 8000);
    await Promise.all(reseeds);
    if (m) {
      await m.settle();
      expect(await differences(m.term, "slow"), "after the pause and the reseeds").toEqual([]);
      // And the stream that follows is whole: a burst after it lands exactly.
      m.touch();
      await c.input("s");
      await m.settle();
      expect(await differences(m.term, "slow"), "after a burst once the pause is over").toEqual([]);
    }
  }, 40_000);

  // A seed lands between two of tmux's reads of one write whenever the pane
  // is busy: a macOS pty hands tmux a large frame in pieces of about a
  // kilobyte. These two place it there on purpose, between two writes of a
  // program that waits for a key in the middle.
  it("hands a seed taken inside a write the pen and the half character tmux holds, so the rest draws as tmux draws it", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "pen", "-x", "80", "-y", "24", NODE, FIXTURE, "pen");
    await waitFor(() => tm("capture-pane", "-p", "-t", "pen").includes("ready"), "the program");
    const c = open({ target: "pen" });
    await c.ready;
    await c.resize(80, 24);
    const m = xterm() ? mirror(c) : null;
    let reseeds = 0;
    c.on("reseed", () => { reseeds++; });
    await (m ? m.seed() : c.seed());
    m?.touch();
    await c.input("h");
    // A new line, colour 126, AB, and two of 世's three bytes: tmux has
    // drawn AB in that colour and holds the two bytes.
    await waitFor(() => tm("display-message", "-p", "-t", "pen", "#{cursor_x},#{cursor_y}").trim() === "2,1",
      "AB and the start of 世");
    const s = await (m ? m.seed() : c.seed());
    expect(s.bytes.subarray(-13).toString("latin1"), "the seed ends with the pen and the half character")
      .toBe("\x1b[38;5;126m\xe4\xb8");
    m?.touch();
    await c.input("g");
    await waitFor(() => tm("capture-pane", "-p", "-t", "pen").includes("AB世CD"), "the rest of the write");
    if (m) {
      await m.settle();
      expect(await differences(m.term, "pen"), "世 whole and CD in colour 126, as tmux has them").toEqual([]);
    }
    expect(reseeds, "an exact seed needs no other").toBe(0);
  }, 20_000);

  it("hands a seed taken inside an escape sequence its start, so the rest finishes it instead of drawing as text", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "cutlive", "-x", "80", "-y", "24", NODE, FIXTURE, "cut");
    await waitFor(() => tm("capture-pane", "-p", "-t", "cutlive").includes("ready"), "the program");
    const c = open({ target: "cutlive" });
    await c.ready;
    await c.resize(80, 24);
    const m = xterm() ? mirror(c) : null;
    let reseeds = 0;
    c.on("reseed", () => { reseeds++; });
    await (m ? m.seed() : c.seed());
    m?.touch();
    await c.input("h");
    await waitFor(() => tm("display-message", "-p", "-t", "cutlive", "#{cursor_x},#{cursor_y}").trim() === "0,1",
      "the start of the colour change");
    const s = await (m ? m.seed() : c.seed());
    expect(s.bytes.subarray(-8).toString("latin1"), "the seed ends with the start of the sequence").toBe("\x1b[38;5;2");
    m?.touch();
    await c.input("g");
    await waitFor(() => tm("capture-pane", "-p", "-t", "cutlive").includes("CUT"), "the rest of the sequence");
    if (m) {
      await m.settle();
      expect((await m.snapshot()).some(row => row.includes("6m")), "no part of the sequence drew as text").toBe(false);
      expect(await differences(m.term, "cutlive"), "CUT in colour 2, as tmux has it").toEqual([]);
    }
    expect(reseeds, "an exact seed needs no other").toBe(0);
  }, 20_000);

  it("after a %pause whose seed lands inside a write, seeds again once the pane is quiet, and that seed matches tmux's screen", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "cut", "-x", "80", "-y", "24", NODE, FIXTURE, "cut");
    await waitFor(() => tm("capture-pane", "-p", "-t", "cut").includes("ready"), "the program");
    const c = open({ target: "cut" });
    await c.ready;
    await c.resize(80, 24);
    const m = xterm() ? mirror(c) : null;
    const reseeds: Promise<unknown>[] = [];
    const shots: Promise<string[]>[] = [];
    c.on("reseed", () => {
      if (m) shots.push(m.snapshot());
      reseeds.push(m ? m.seed() : c.seed());
    });
    await (m ? m.seed() : c.seed());
    // The program writes only the start of a colour change, and tmux reads
    // it: the new line puts the cursor in column 0.
    await c.input("h");
    await waitFor(() => tm("display-message", "-p", "-t", "cut", "#{cursor_x},#{cursor_y}").trim() === "0,1",
      "the start of the colour change");
    // Then a %pause, the one pause-after sends, asked for here so that the
    // seed after it is taken while tmux is inside that sequence. Without the
    // pause the client would hand the start on (the case above); after one it
    // cannot know it, because tmux may have skipped it.
    const client = tm("list-clients", "-t", "cut", "-F", "#{client_name}").trim();
    const pane = tm("display-message", "-p", "-t", "cut", "#{pane_id}").trim();
    tm("refresh-client", "-t", client, "-A", `${pane}:pause`);
    await waitFor(() => reseeds.length > 0, "the reseed");
    await Promise.all(reseeds);
    // The rest of the colour change comes now, and then the pane is quiet.
    await c.input("g");
    await waitFor(() => reseeds.length > 1, "the second seed, once the pane is quiet");
    await Promise.all(reseeds);
    if (m) {
      expect((await shots[1]).some(row => row.includes("6mCUT")),
        "the first seed could not know tmux was inside a colour change, so its rest drew as text").toBe(true);
      await m.settle();
      expect(await differences(m.term, "cut"), "after the second seed").toEqual([]);
    }
    expect(reseeds.length, "once per %pause").toBe(2);
  }, 30_000);

  it("is reaped with the deck's children while open, and close() detaches without ending the session", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "life", "-x", "80", "-y", "24", NODE, FIXTURE, "record", join(DIR, "life.bin"));
    const c = open({ target: "life" });
    const exits: unknown[] = [];
    c.on("exit", (e: unknown) => exits.push(e));
    await c.ready;
    const pid = c.pid;
    expect(liveChildPids(), "registered with watchChild, so shutdown reaps it").toContain(pid);
    expect(tm("list-clients", "-t", "life").trim(), "attached as a client of that session").not.toBe("");
    await c.close();
    expect(exits).toEqual([{ reason: "closed" }]);
    expect(liveChildPids(), "gone from the set once tmux has gone").not.toContain(pid);
    expect(() => tm("has-session", "-t", "=life"), "the session is still running").not.toThrow();
    expect(tm("list-clients", "-t", "life").trim(), "with nobody attached").toBe("");
  });

  it("reports a program that exits as 'ended', and can still seed its last frame", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "dies", "-x", "80", "-y", "24", NODE, FIXTURE, ...STRESS);
    tm("set-option", "-p", "-t", "dies", "remain-on-exit", "on");
    await waitFor(() => onAlt("dies"), "the TUI");
    const c = open({ target: "dies" });
    const exits: unknown[] = [];
    c.on("exit", (e: unknown) => exits.push(e));
    await c.ready;
    await c.seed();
    await c.input("x");
    await waitFor(() => exits.length > 0, "the exit", 6000);
    // With how the program ended (internal #104): the fixture exits 0. Before
    // 3.7 tmux can say the pane is dead before it has reaped the child, and
    // before 3.6 it may never reap it without another SIGCHLD; the client
    // waits a moment for the status and says the ending without it if it
    // never comes, so there an ending without a status is right too.
    const unreaped = BEFORE_37 && (exits[0] as { exitStatus?: number }).exitStatus === undefined;
    expect(exits, "tmux reports the death within a second, through the subscription")
      .toEqual(unreaped ? [{ reason: "ended" }] : [{ reason: "ended", exitStatus: 0 }]);
    const last = await c.seed();
    expect([last.cols, last.rows], "remain-on-exit kept the pane, and its frame can be read").toEqual([80, 24]);
  });

  it("says the exit status of a program that ends badly, which the stage keeps the pane for (internal #104)", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "bad", "-x", "80", "-y", "24", NODE, "-e", "setTimeout(() => process.exit(3), 1500)");
    tm("set-option", "-p", "-t", "bad", "remain-on-exit", "on");
    const c = open({ target: "bad" });
    const exits: unknown[] = [];
    c.on("exit", (e: unknown) => exits.push(e));
    await c.ready;
    await c.seed();
    await waitFor(() => exits.length > 0, "the exit", 8000);
    if (BEFORE_37) expect([[{ reason: "ended", exitStatus: 3 }], [{ reason: "ended" }]], "a status, or none if tmux had not reaped it").toContainEqual(exits);
    else expect(exits).toEqual([{ reason: "ended", exitStatus: 3 }]);
  });

  it("tells a detach, where the pane lives on, from a session that was killed", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "det", "-x", "80", "-y", "24", NODE, FIXTURE, "record", join(DIR, "det.bin"));
    tm("new-session", "-d", "-s", "kil", "-x", "80", "-y", "24", NODE, FIXTURE, "record", join(DIR, "kil.bin"));
    const d = open({ target: "det" });
    const k = open({ target: "kil" });
    const exits: Record<string, unknown> = {};
    d.on("exit", (e: unknown) => { exits.det = e; });
    k.on("exit", (e: unknown) => { exits.kil = e; });
    await Promise.all([d.ready, k.ready]);
    tm("detach-client", "-s", "det");
    tm("kill-session", "-t", "kil");
    await waitFor(() => Object.keys(exits).length === 2, "both exits");
    expect(exits, "someone else's detach is not the session ending, and vice versa")
      .toEqual({ det: { reason: "detached" }, kil: { reason: "ended" } });
  });

  it("attaches to a session whose name ends in a semicolon, which tmux's command line would split on", async () => {
    if (!TMUX) return;
    // Created with tmux's own escape, as the CLI needs it; opened by its real name.
    tm("new-session", "-d", "-s", "notes\\;", "-x", "80", "-y", "24", "sh");
    tm("new-session", "-d", "-s", "notes", "-x", "80", "-y", "24", "sh");
    const c = open({ target: "notes;" });
    const r = await c.ready;
    expect(tm("display-message", "-p", "-t", r.pane, "#{session_name}").trim(), "the session asked for, not its prefix")
      .toBe("notes;");
  });

  it("rejects ready and reports 'ended' for a session that is not there", async () => {
    if (!TMUX) return;
    tm("new-session", "-d", "-s", "here", "-x", "80", "-y", "24", "sh");
    const c = open({ target: "not-here" });
    const exits: unknown[] = [];
    c.on("exit", (e: unknown) => exits.push(e));
    await expect(c.ready).rejects.toThrow(/can't find session/);
    expect(exits).toEqual([{ reason: "ended", message: expect.stringMatching(/can't find session/) }]);
  });
});
