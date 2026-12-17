// `ccdeck tui` entering sessions through the deck's terminal socket, against a
// REAL deck and the REAL engine package that ships with it (the
// @ccdeck/engine-<platform> optional dependency, verified and started by the
// deck exactly as a user's deck does), on every OS CI runs. On Windows that is
// the engine's ConPTY session host, the one path `ccdeck tui` has there (no
// tmux). GitHub's hosted Windows runner cannot run it: see `elevatedWindows`
// below. A Windows PC with a normal user runs it.
//
// The TUI is the real one (bin/cli/tui.js runTui) on a fake terminal whose
// bytes are drawn by xterm.js (headless), told it is on `win32` so that it takes
// the stream path wherever it runs. The agents are never real: the one session
// here is a plain terminal, the shell of the machine, which is what a plain
// terminal is.
//
//   n    new Terminal in a folder  -> entered at once (the hint row at the bottom)
//   work bytes typed reach the shell, its output comes back, on the screen
//   Ctrl+Q  back to the list; the terminal is a row there
//   Enter   on that row: the same shell, its earlier output in the seed
//   Ctrl+Q  back; x, y   ends it: the row goes, the shell is ended
//
//   x on a Claude or Codex row   the deck asks the engine to end it by its session id (tui-routes.mjs).
//        The agents here are never real, so no such row is drawn: the second case asks the deck's
//        end route with an id no console holds. On Windows the engine is the one that ends agents
//        and must say `no-console` (0.1.17; 0.1.16 refused the id as `bad-name`, said as
//        `engine-cannot-end`). On Linux and macOS the deck ends agents with tmux; the engine's
//        tmux path ends only plain terminals, so there the same question is `engine-cannot-end`.
//        tui-routes.test.ts holds the route and the screen's lines for every answer.
//
// ONE SKIP GATE, `elevatedWindows`, registered in skip-gates.mjs. Anywhere
// else, where the engine cannot run the case (no tmux on Linux and macOS, which
// the workflow installs; no engine package) it says so on stderr and passes
// locally, and FAILS in CI (utf8-frames-kit.mjs `needed`): a check that cannot
// run there must not pass there.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PassThrough, Writable } from "node:stream";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rmTempDir } from "./rm-temp-dir";
// @ts-expect-error — plain .mjs test kit, no types
import { headlessXterm, needed } from "./utf8-frames-kit.mjs";

// The engine never runs terminals in an elevated process: the deck passes its
// refusal on as "ccdeck is running as administrator, so its terminals stay
// off". GitHub's hosted Windows runner runs every step as an elevated
// administrator, so there the cases cannot run, and skip-gates.mjs expects them
// skipped on win32: if that runner stops being elevated, the workflow's audit
// says so. `whoami /groups` lists the process token's integrity level; High
// (S-1-16-12288) or System (S-1-16-16384) is an elevated process. A failed
// probe answers false, so the cases run and say what is wrong.
const elevatedWindows = process.platform === "win32" && (() => {
  try {
    return /S-1-16-(12288|16384)\b/.test(execFileSync("whoami", ["/groups"], { encoding: "utf8", windowsHide: true, timeout: 15_000 }));
  } catch { return false; }
})();

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-tui-stream-engine-"));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.CODEX_HOME = join(DIR, "codex");
process.env.CCDECK_HOME = join(DIR, "deck");
process.env.XDG_CONFIG_HOME = join(DIR, "config");
process.env.XDG_DATA_HOME = join(DIR, "data");
process.env.XDG_STATE_HOME = join(DIR, "state");
process.env.CLAUDE_SWAP_BACKUP = join(DIR, "claude-swap");
for (const k of ["NO_INSTALL", "NO_DOWNLOAD", "NO_LAN", "NO_UPDATE_CHECK", "NO_RADAR", "NO_REPORTS", "NO_NOTIFY", "NO_FRESHEN", "NO_CODEX_LIVE", "NO_STATUS"]) process.env[`AGENTS_DECK_${k}`] = "1";
if (!resolve(process.env.CLAUDE_CONFIG_DIR).startsWith(resolve(DIR))) throw new Error("sandbox escaped");
const PROJECT = join(DIR, "project");
mkdirSync(PROJECT, { recursive: true });

// @ts-expect-error — plain .mjs server module, no types
const mod = await import("../../server/index.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { HOOK_TOKEN } = await import("../../server/request-gates.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { askDeck } = await import("../../server/deck-client.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { closeAllTerminals } = await import("../../server/terminal-socket.mjs");
// @ts-expect-error — plain .js module, no types
const { runTui, deckSource } = await import("../../../bin/cli/tui.js");
// @ts-expect-error — plain .mjs module, no types
const { glyphs } = await import("../../server/term.mjs");

const COLS = 70;
const ROWS = 24;
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
const xterm = headlessXterm();

let server: any;
let port = 0;
let ready = false;
const askRaw = (path: string, body?: unknown) =>
  askDeck({ port, token: HOOK_TOKEN }, { path, ...(body === undefined ? {} : { method: "POST", body }), timeoutMs: 60_000, client: "tui" });

beforeAll(async () => {
  if (elevatedWindows) return;
  server = await mod.startServer({ port: 0, persist: false, claude: false, codex: false });
  port = server.address().port;
  // The engine's own answer on this machine: it starts, serves terminals and can open a plain one.
  let status: any = null;
  for (let n = 0; n < 40 && !(status?.body?.ok === true); n++) {
    status = await askRaw("/api/terminal/status");
    if (status?.body?.ok === true && (status.body.tmux?.ok === true || process.platform === "win32") && status.body.shell === true) break;
    await delay(250);
  }
  const b = status?.body ?? {};
  ready = needed(
    `the Command Panel's engine with a usable terminal backend (status: ${JSON.stringify(b).slice(0, 200)})`,
    b.ok === true && b.shell === true && (process.platform === "win32" || b.tmux?.ok === true),
  ) && xterm !== null;
  if (!xterm) needed("@xterm/headless", false);
}, 120_000);

afterAll(async () => {
  if (!server) { rmTempDir(DIR); return; }
  try { closeAllTerminals("server-shutdown"); } catch { /* none open */ }
  // Every plain terminal the case left, ended: the engine's session host outlives the deck.
  try {
    const shells = (await askRaw("/api/terminal/shells")).body?.shells ?? [];
    for (const s of shells) if (s.live) await askRaw("/api/terminal/end", { name: s.name });
  } catch { /* the deck is gone */ }
  await new Promise(r => server?.close(r));
  rmTempDir(DIR);
}, 60_000);

/** A terminal: keys in, bytes out drawn by xterm.js, its screen readable. */
function terminal() {
  const input = new PassThrough() as PassThrough & { isTTY: boolean; isRaw: boolean; setRawMode: (on: boolean) => void };
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (on: boolean) => { input.isRaw = on; };
  const screen = new xterm.Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true, scrollback: 0 });
  let chain: Promise<void> = Promise.resolve();
  const output = new Writable({
    write(chunk, _enc, done) { chain = chain.then(() => new Promise<void>(r => screen.write(chunk, r))); chain.then(() => done()); },
  }) as Writable & { isTTY: boolean; columns: number; rows: number };
  output.isTTY = true;
  output.columns = COLS;
  output.rows = ROWS;
  const lines = () => {
    const b = screen.buffer.active;
    const out: string[] = [];
    for (let y = 0; y < ROWS; y++) out.push(b.getLine(y)?.translateToString(true) ?? "");
    return out;
  };
  const text = () => lines().join("\n");
  return { input, output, lines, text, type: (s: string) => input.write(s) };
}

async function until(what: string, cond: () => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await delay(40);
  }
}

describe.skipIf(elevatedWindows)("ccdeck tui through the deck's terminal socket, on the real engine", () => {
  it("n opens a terminal, bytes go in and out, Ctrl+Q goes back, Enter reopens it, x ends it", async () => {
    if (!ready) return;
    const term = terminal();
    const source = { ...deckSource(port), find: async () => ({ port, token: HOOK_TOKEN, version: "0.0.0" }) };
    const quiet = { json: false, say() {}, done: (_d: unknown, code = 0) => code, fail: (code: number) => code };
    const done = runTui({}, quiet, {
      input: term.input, output: term.output, source, tickMs: 50, platform: "win32", unicode: true, g: glyphs(true),
      // A normal account: a Windows CI runner runs as administrator.
      identity: async () => ({ user: "me", elevated: false }),
    });
    // A deck that lists nothing yet: the Sessions tab and its footer.
    await until("the Sessions list", () => /Sessions/.test(term.text()) && /new/.test(term.text()));

    // n → Terminal → a folder typed in.
    term.type("n");
    await until("the kind picker", () => /New session/.test(term.text()));
    term.type("j"); term.type("j"); term.type("\r");
    await until("the folder picker", () => /folder/.test(term.text()));
    // The last choice is "Type a folder…".
    term.type("G"); term.type("\r");
    await until("the folder field", () => /Type a folder/.test(term.text()));
    term.type(PROJECT); term.type("\r");

    // In at once: the pane fills the terminal, the hint is its last row.
    await until("the terminal's hint row", () => /Terminal \S project/.test(term.lines()[ROWS - 1]) && /Ctrl\+Q\/F1/.test(term.lines()[ROWS - 1]));
    expect(term.lines()[ROWS - 1]).toContain("Terminal");
    expect(term.lines()[ROWS - 1]).toContain("project");
    expect(term.text()).not.toMatch(/not on Windows/i);

    // Work: what is typed reaches the shell and what it prints comes back. The
    // line is the echo of the typed text and then the command's output, so
    // the marker is on the screen twice when both ways work.
    await delay(1_500);
    term.type("echo ccdeck-42\r");
    await until("the shell's output", () => (term.text().match(/ccdeck-42/g) ?? []).length >= 2);

    // Ctrl+Q: back to the list, which has the terminal as a row.
    term.type("\x11");
    await until("the list again", () => /Sessions/.test(term.lines()[0]) && /Terminals/.test(term.text()));
    expect(term.lines()[ROWS - 1]).not.toMatch(/Ctrl\+Q\/F1/);

    // Enter on its row: the same shell, what it printed before is on the screen.
    await until("the terminal's row selected", () => /Terminals/.test(term.text()));
    let tries = 0;
    while (!/›.*T project/.test(term.text()) && tries++ < 12) { term.type("j"); await delay(80); }
    term.type("\r");
    await until("the terminal again", () => /Ctrl\+Q\/F1/.test(term.lines()[ROWS - 1]));
    await until("its earlier output in the seed", () => /ccdeck-42/.test(term.text()));
    term.type("\x11");
    await until("the list once more", () => /Terminals/.test(term.text()) && !/Ctrl\+Q\/F1/.test(term.lines()[ROWS - 1]));

    // x, then y: the row goes and the shell is ended.
    tries = 0;
    while (!/›.*T project/.test(term.text()) && tries++ < 12) { term.type("j"); await delay(80); }
    term.type("x");
    await until("the confirmation", () => /End Terminal/.test(term.text()));
    term.type("y");
    await until("the row gone", () => !/T project/.test(term.text()));
    const shells = (await askRaw("/api/terminal/shells")).body?.shells ?? [];
    expect(shells.filter((s: any) => s.live)).toHaveLength(0);

    term.type("q");
    expect(await done).toBe(0);
  }, 180_000);

  it("x on an agent row: the engine answers an end by session id", async () => {
    if (!ready) return;
    const id = "0123abcd-0123-4abc-8def-0123456789ab";
    const said = await askRaw("/api/tui/end", { sessionId: id, via: "engine" });
    if (process.platform === "win32") {
      expect(said.status, JSON.stringify(said.body)).toBe(409);
      expect(said.body?.code).toBe("no-console");
    } else {
      expect(said.status, JSON.stringify(said.body)).toBe(409);
      expect(said.body?.code).toBe("engine-cannot-end");
    }
    // Not an id at all: the deck says so before it asks the engine.
    const bad = await askRaw("/api/tui/end", { sessionId: "nope", via: "engine" });
    expect(bad.status).toBe(400);
    expect(bad.body?.code).toBe("bad-session-id");
  }, 60_000);
});
