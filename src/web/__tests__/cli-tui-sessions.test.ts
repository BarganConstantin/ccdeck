// `ccdeck tui`'s Sessions tab, the app's side: the readings it takes, and the
// terminal handed to tmux and taken back. A fake terminal, a fake deck and a
// fake spawner stand in for all three; the view is the real one with the keys
// of this file added (the effects it asks for are the contract with the view
// of the Sessions tab, which is its own file's business).
//
//   enter   the screen gives the terminal back, the signals are ignored while
//           tmux runs, tmux is started with the deck's binary and socket, and
//           on return the screen is painted whole and the sessions read again;
//   start   POST /api/terminal/launch with a `tui-` key and the size less the
//           hint row, then in at once by the name it answers; Codex is claimed;
//   end     a plain terminal through /api/terminal/end, an agent through
//           /api/tui/end;
//   guards  a session that is gone is said so.
//   stream  where the panes are the engine's (Windows) the same keys go in through the deck's terminal
//           socket, not a tmux client (tui-stream.mjs): see the last describe.
import { describe, it, expect } from "vitest";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";

// @ts-expect-error — plain .mjs module, no types
const realView = await import("../../server/tui-view.mjs");
// @ts-expect-error — plain .mjs module, no types
const { ALT_SCREEN_ON, ALT_SCREEN_OFF } = await import("../../server/tui-screen.mjs");
// @ts-expect-error — plain .mjs module, no types
const { glyphs, palette, stripAnsi } = await import("../../server/term.mjs");
// @ts-expect-error — plain .js module, no types
const { runTui } = await import("../../../bin/cli/tui.js");

type Row = Record<string, unknown>;
// A normal account, whoever runs the tests: a Windows CI runner runs as
// administrator, and what the screen says to an administrator is
// admin-ssh-elevated.test.ts's.
const LOOK = { unicode: true, g: glyphs(true), identity: async () => ({ user: "me", elevated: false }) };
const TMUX = { path: "/opt/ccdeck/tmux", socket: "/tmp/tmux-1000/ccdeck" };
const SOCKS = ["SIGINT", "SIGTERM", "SIGQUIT", "SIGHUP"] as const;

function fakeTerminal(columns = 100, rows = 30) {
  const input = new PassThrough() as PassThrough & { isTTY: boolean; isRaw: boolean; setRawMode: (on: boolean) => void; order: string[] };
  input.isTTY = true;
  input.isRaw = false;
  input.order = [];
  input.setRawMode = (on: boolean) => { input.order.push(`raw ${on}`); input.isRaw = on; };
  const pause = input.pause.bind(input);
  input.pause = () => { input.order.push("pause"); return pause(); };
  let written = "";
  const output = new Writable({ write(chunk, _enc, done) { written += String(chunk); done(); } }) as Writable & { isTTY: boolean; columns: number; rows: number };
  output.isTTY = true;
  output.columns = columns;
  output.rows = rows;
  return { input, output, written: () => written, screenText: () => stripAnsi(written) };
}

/** The real view, with a key of its own for each effect under test. */
function viewWith(keys: Record<string, Row>, seen: { state: Row | null } = { state: null }) {
  return {
    ...realView,
    tuiKey: (state: Row, str: string, key: Row, ctx: unknown) =>
      keys[str] ? { state, effect: keys[str] } : realView.tuiKey(state, str, key, ctx),
    tuiFrame: (state: Row, opts: unknown) => { seen.state = state; return realView.tuiFrame(state, opts); },
  };
}

type Answer = { ok: boolean; status: number; body: unknown; reason?: string };
function fakeDeck(over: { sessions?: () => Row[]; launch?: Row; tmux?: Row | null | (() => Row | null); version?: string; tuiSessions?: () => Answer | null } = {}) {
  const calls: { method: string; path: string; body?: Row }[] = [];
  let finds = 0;
  const source = {
    finds: () => finds,
    find: async () => { finds += 1; return { port: 4999, version: over.version ?? "4.24.0", token: "t" }; },
    silent: async () => [],
    ask: async (_d: unknown, { method = "GET", path, body }: { method?: string; path: string; body?: Row }) => {
      calls.push({ method, path, body });
      const ok = (b: unknown) => ({ ok: true, status: 200, body: b });
      if (path.startsWith("/api/claude-accounts")) return ok({ ok: true, activeNum: 1, accounts: [] });
      if (path === "/api/cswap-auto") return ok({ ok: true, enabled: false, settings: {}, choice: null });
      if (path === "/api/sessions") return ok({ ok: true, now: Date.now(), sessions: over.sessions?.() ?? [] });
      if (path === "/api/tui/sessions") {
        const answer = over.tuiSessions?.();
        if (answer) return answer;
        const tmux = typeof over.tmux === "function" ? over.tmux() : over.tmux === undefined ? TMUX : over.tmux;
        return ok({ ok: true, platform: "linux", tmux, sessions: [] });
      }
      if (path === "/api/terminal/shells") return ok({ ok: true, shells: [{ name: "ccdeck-shell-aaaa1111", cwd: "/w" }] });
      if (path === "/api/terminal/shell-names") return ok({ ok: true, names: { "ccdeck-shell-aaaa1111": "build" } });
      if (path === "/api/terminal/projects") return ok({ ok: true, projects: [{ cwd: "/w/alpha", name: "alpha" }] });
      if (path === "/api/terminal/launch") {
        const r = over.launch ?? { ok: true, name: "ccdeck-claude-bbbb2222", sessionId: "s1" };
        return r.ok === false ? { ok: false, status: 400, body: r } : ok(r);
      }
      if (path === "/api/terminal/claim" || path === "/api/terminal/end" || path === "/api/tui/end") return ok({ ok: true });
      return { ok: false, status: 404, body: null };
    },
    localRoster: async () => ({ ok: false, reason: "no_cswap" }),
    rules: async () => null,
    startDeck: () => {},
    wait: (ms: number) => new Promise(r => setTimeout(r, ms)),
  };
  return { source, calls };
}

/** A spawner that records the run and lets the test end it. */
function fakeSpawner(exitCode: number | null = 0, during: () => void = () => {}) {
  const runs: { command: string; args: string[]; options: Row }[] = [];
  const spawn = (command: string, args: string[], options: Row) => {
    runs.push({ command, args, options });
    const child = new EventEmitter();
    setTimeout(() => { during(); child.emit("exit", exitCode, null); }, 30);
    return child;
  };
  return { spawn, runs };
}

async function until(cond: () => boolean, ms = 5_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise(r => setTimeout(r, 10));
  }
}

const quiet = { json: false, say() {}, done: (_d: unknown, code = 0) => code, fail: (code: number) => code };
const ENTER = { type: "session-enter", name: "ccdeck-claude-aaaa1111", kind: "Claude", project: "alpha" };
function open(term: ReturnType<typeof fakeTerminal>, deck: ReturnType<typeof fakeDeck>, extra: Row = {}) {
  const seen: { state: Row | null } = { state: null };
  const keys = (extra.keys ?? {}) as Record<string, Row>;
  const done = runTui({}, quiet, {
    // Linux unless a test says otherwise: a Windows runner would take the stream path (tui-stream.mjs).
    input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK, platform: "linux",
    view: viewWith({ E: ENTER, S: { type: "session-start", agent: "claude", cwd: "/w/alpha" }, ...keys }, seen), ...extra,
  });
  return { done, seen };
}

describe("the Sessions readings", () => {
  it("reads the deck's sessions, the shells and their names at the start, and the folders on the picker's ask", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck();
    const { done, seen } = open(term, deck, { keys: { F: { type: "session-folders" } } });
    await until(() => seen.state?.shellNames != null);
    expect(seen.state?.platform).toBe("linux");
    expect((seen.state?.deckSessions as Row).tmux).toEqual(TMUX);
    expect(seen.state?.shells).toEqual([{ name: "ccdeck-shell-aaaa1111", cwd: "/w" }]);
    expect(seen.state?.shellNames).toEqual({ "ccdeck-shell-aaaa1111": "build" });
    expect(deck.calls.some(c => c.path === "/api/terminal/projects")).toBe(false);
    term.input.write("F");
    await until(() => seen.state?.folders != null);
    expect(seen.state?.folders).toEqual([{ cwd: "/w/alpha", name: "alpha" }]);
    term.input.write("q");
    expect(await done).toBe(0);
  });
});

describe("a reading of the deck's sessions that gives no list", () => {
  // The deck answered something other than a list: an older deck has no such
  // route, a deck can refuse or fail, and an answer can come too late. Each
  // is said after the first failed read, never "Reading sessions…" again;
  // the poll keeps asking, and the list comes once the deck answers.
  const REFUSED = "ccdeck tui talks only to the deck on this machine.";
  const cases: { name: string; answer: Answer; says: string }[] = [
    { name: "a deck older than the route (404)", answer: { ok: false, status: 404, body: { error: "not found" } }, says: "This deck is v4.23.0, older than the Sessions list" },
    { name: "a refusal, with the deck's reason", answer: { ok: false, status: 403, body: { ok: false, error: REFUSED, code: "tui-local-only" } }, says: `could not list its sessions — ${REFUSED.slice(0, -1)}. Asking again.` },
    { name: "an answer of ok: false", answer: { ok: true, status: 200, body: { ok: false, reason: "tmux-failed" } }, says: "could not list its sessions — tmux-failed. Asking again." },
    { name: "an answer that did not come in time", answer: { ok: false, status: 0, body: null, reason: "timeout" }, says: "did not list its sessions in time" },
  ];
  // The poll's own cadence, three seconds, run fifty times as fast.
  const start = Date.now();
  const fast = () => start + (Date.now() - start) * 50;
  // The panel's text as one line: a long reason wraps inside the box.
  const shown = (state: Row) => stripAnsi(realView.tuiFrame(state, { columns: 100, rows: 30, tone: palette("none"), g: LOOK.g, unicode: true, now: Date.now(), profile: "none" }).lines
    .map((l: string) => l.replace(/[│╭╮╰╯]/g, " ").trim()).join(" ")).replace(/\s+/g, " ");

  for (const c of cases) {
    it(`says ${c.name} at once, keeps asking, and lists the sessions when the deck answers`, async () => {
      const term = fakeTerminal();
      let failing = 2;
      const deck = fakeDeck({ version: "4.23.0", tuiSessions: () => (failing-- > 0 ? c.answer : null) });
      const reads = () => deck.calls.filter(x => x.path === "/api/tui/sessions").length;
      const { done, seen } = open(term, deck, { now: fast });
      await until(() => seen.state?.sessionsTrouble != null);
      expect(reads()).toBe(1);
      expect(seen.state?.deckSessions).toBeNull();
      const first = shown(seen.state as Row);
      expect(first).toContain(c.says);
      expect(first).not.toContain("Reading sessions");
      // A timeout is not a lost deck: it stays, and is not looked for again.
      expect(seen.state?.deck).not.toBeNull();
      expect(deck.source.finds()).toBe(1);

      await until(() => seen.state?.deckSessions != null);
      expect(reads()).toBe(3);
      expect(seen.state?.sessionsTrouble).toBeNull();
      expect((seen.state?.deckSessions as Row).tmux).toEqual(TMUX);
      expect(shown(seen.state as Row)).not.toContain(c.says);
      term.input.write("q");
      expect(await done).toBe(0);
    });
  }

  it("still drops a deck that is not there at all, as every other reading does", async () => {
    const term = fakeTerminal();
    let failing = 1;
    const deck = fakeDeck({ tuiSessions: () => (failing-- > 0 ? { ok: false, status: 0, body: null, reason: "ECONNREFUSED" } : null) });
    const { done, seen } = open(term, deck, { now: fast });
    await until(() => deck.source.finds() >= 2 && seen.state?.deckSessions != null);
    expect(seen.state?.sessionsTrouble ?? null).toBeNull();
    term.input.write("q");
    expect(await done).toBe(0);
  });
});

describe("entering a session", () => {
  it("gives the terminal back, ignores the signals while tmux runs, then repaints whole and reads again", async () => {
    const baseline = Object.fromEntries(SOCKS.map(s => [s, process.listeners(s)]));
    const term = fakeTerminal();
    const deck = fakeDeck();
    const snap: Row = {};
    const sp = fakeSpawner(0, () => {
      snap.order = term.input.order.slice();
      snap.screenOff = term.written().lastIndexOf(ALT_SCREEN_OFF) > term.written().lastIndexOf(ALT_SCREEN_ON);
      snap.added = SOCKS.map(s => process.listeners(s).filter(l => !baseline[s].includes(l)));
    });
    process.env.TMUX = "/tmp/outer,1,0";
    const { done, seen } = open(term, deck, { spawn: sp.spawn });
    await until(() => seen.state?.deckSessions != null);
    const reads = deck.calls.filter(c => c.path === "/api/tui/sessions").length;
    const ons = term.written().split(ALT_SCREEN_ON).length;
    term.input.write("E");
    await until(() => sp.runs.length === 1 && deck.calls.filter(c => c.path === "/api/tui/sessions").length > reads);
    delete process.env.TMUX;

    const run = sp.runs[0];
    expect(run.command).toBe(TMUX.path);
    expect(run.args.slice(0, 3)).toEqual(["-u", "-S", TMUX.socket]);
    expect(run.args.slice(-2)).toEqual(["-t", "=ccdeck-claude-aaaa1111"]);
    expect(run.args.at(-3)).toBe("attach-session");
    expect(run.options.stdio).toBe("inherit");
    expect((run.options.env as Row).TMUX).toBeUndefined();

    // While it ran: the keys no longer read, raw mode off, the screen left,
    // and one ignoring listener per signal, the screen's own taken off.
    expect((snap.order as string[]).slice(-2)).toEqual(["pause", "raw false"]);
    expect(snap.screenOff).toBe(true);
    for (const added of snap.added as Function[][]) {
      expect(added).toHaveLength(1);
      expect(() => added[0]()).not.toThrow();
    }
    // After it: the screen taken again from the top, and the signals as the loop wants them.
    expect(term.input.order.slice(-1)).toEqual(["raw true"]);
    expect(term.written().split(ALT_SCREEN_ON).length).toBe(ons + 1);
    expect(seen.state?.sessionsNote ?? null).toBeNull();
    for (const s of SOCKS.filter(s => s !== "SIGQUIT")) expect(process.listeners(s).length).toBe(baseline[s].length + 1);
    expect(process.listeners("SIGQUIT").length).toBe(baseline.SIGQUIT.length);

    term.input.write("q");
    expect(await done).toBe(0);
    for (const s of SOCKS) expect(process.listeners(s)).toEqual(baseline[s]);
  });

  // The desktop app's view of the same session fit the window to itself
  // under the person at the terminal. While tmux has the terminal the window
  // keeps this terminal's size; once tmux lets go it goes back to the view.
  it("pins the window to this terminal's size before tmux takes it, again on a resize, and unpins it after", async () => {
    const term = fakeTerminal(120, 40);
    const deck = fakeDeck();
    const asked: string[][] = [];
    const capture = async (argv: string[]) => { asked.push(argv); return ""; };
    let atSpawn = -1;
    const runs: string[][] = [];
    const spawn = (_command: string, args: string[]) => {
      runs.push(args);
      atSpawn = asked.length;
      const child = new EventEmitter();
      setTimeout(() => { term.output.columns = 90; term.output.rows = 25; term.output.emit("resize"); }, 10);
      setTimeout(() => child.emit("exit", 0, null), 80);
      return child;
    };
    const { done, seen } = open(term, deck, { spawn, capture });
    await until(() => seen.state?.deckSessions != null);
    const listening = term.output.listenerCount("resize");
    term.input.write("E");
    await until(() => asked.some(a => a.includes("window-size")));
    const at = "=ccdeck-claude-aaaa1111:";
    const pin = (cols: string, rows: string) => [TMUX.path, "-u", "-S", TMUX.socket, "resize-window", "-t", at, "-x", cols, "-y", rows, ";", "set-hook", "-t", at, "client-detached[91]", expect.stringContaining("#{hook_client}"), ";", "set-hook", "-t", at, "client-active[92]", expect.stringContaining("run-shell -C")];
    expect(asked).toEqual([
      // 120 x 40, the status row less, before tmux has the terminal...
      pin("120", "39"),
      // ...90 x 25 after the terminal was resized while it had it...
      pin("90", "24"),
      // ...and given back once it let go.
      [TMUX.path, "-u", "-S", TMUX.socket, "set-option", "-w", "-u", "-t", at, "window-size", ";", "set-hook", "-u", "-t", at, "client-detached[91]", ";", "set-hook", "-u", "-t", at, "client-active[92]"],
    ]);
    expect(atSpawn).toBe(1);
    expect(runs).toHaveLength(1);
    // Back on the list: a resize redraws it and pins nothing.
    expect(term.output.listenerCount("resize")).toBe(listening);
    term.output.emit("resize");
    await new Promise(r => setTimeout(r, 50));
    expect(asked).toHaveLength(3);
    expect(seen.state?.sessionsNote ?? null).toBeNull();
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("goes in all the same when tmux refuses the pin", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck();
    const asked: string[][] = [];
    const capture = async (argv: string[]) => {
      asked.push(argv);
      if (argv.includes("resize-window")) throw new Error("no such window");
      return "";
    };
    const sp = fakeSpawner(0);
    const { done, seen } = open(term, deck, { spawn: sp.spawn, capture });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("E");
    await until(() => sp.runs.length === 1 && asked.some(a => a.includes("window-size")));
    expect(sp.runs[0].args.at(-3)).toBe("attach-session");
    expect(seen.state?.sessionsNote ?? null).toBeNull();
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("says that session has ended when tmux leaves with an error, or cannot be started", async () => {
    for (const code of [1, null]) {
      const term = fakeTerminal();
      const deck = fakeDeck();
      const sp = fakeSpawner(code);
      const { done, seen } = open(term, deck, { spawn: sp.spawn });
      await until(() => seen.state?.deckSessions != null);
      term.input.write("E");
      await until(() => seen.state?.sessionsNote === "That session has ended.");
      term.input.write("q");
      expect(await done).toBe(0);
    }
  });

  it("does not spawn when the deck names no tmux, and never a tmux client on Windows", async () => {
    const none = fakeTerminal();
    const sp1 = fakeSpawner();
    const a = open(none, fakeDeck({ tmux: null }), { spawn: sp1.spawn });
    await until(() => a.seen.state?.deckSessions != null);
    none.input.write("E");
    await until(() => a.seen.state?.sessionsNote != null);
    expect(sp1.runs).toHaveLength(0);
    none.input.write("q");
    await a.done;

    // Windows: the keys are the same and none of them starts a tmux; they go to the deck's own routes.
    const win = fakeTerminal();
    const deck = fakeDeck();
    const sp2 = fakeSpawner();
    const b = open(win, deck, { spawn: sp2.spawn, platform: "win32" });
    await until(() => b.seen.state?.deckSessions != null);
    win.input.write("S");
    await until(() => deck.calls.some(c => c.path === "/api/terminal/launch"));
    win.input.write("q");
    await b.done;
    expect(sp2.runs).toHaveLength(0);
    expect(b.seen.state?.platform).toBe("win32");
    expect(b.seen.state?.stream).toBe(true);
  });
});

describe("opening a row the deck holds no tmux session for", () => {
  const OPEN = { type: "session-enter", name: null, kind: "Claude", project: "alpha", sessionId: "0b5f2a52-6c4e-4d61-9a0e-1f7c2b9d3e11", provider: "claude", cwd: "/w/alpha" };

  it("asks the open route once for two quick Enters", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck();
    const ask = deck.source.ask;
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: Row }) => {
      if (o.path === "/api/terminal/open") {
        deck.calls.push({ method: o.method ?? "GET", path: o.path, body: o.body });
        await new Promise(r => setTimeout(r, 150));
        return { ok: true, status: 200, body: { ok: false, target: { kind: "none", label: "gone", reason: "ended" } } };
      }
      return ask(d, o as any);
    };
    const sp = fakeSpawner();
    const { done, seen } = open(term, deck, { spawn: sp.spawn, keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    term.input.write("D");
    await until(() => seen.state?.busy == null && deck.calls.some(c => c.path === "/api/terminal/open"));
    await new Promise(r => setTimeout(r, 300));
    expect(deck.calls.filter(c => c.path === "/api/terminal/open")).toHaveLength(1);
    expect(sp.runs).toHaveLength(0);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("says 'Already opening a session.' to a second Enter while the first still asks", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck();
    const ask = deck.source.ask;
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: Row }) => {
      if (o.path === "/api/terminal/open") {
        await new Promise(r => setTimeout(r, 300));
        return { ok: true, status: 200, body: { ok: false, target: { kind: "none", label: "gone", reason: "ended" } } };
      }
      return ask(d, o as any);
    };
    const { done, seen } = open(term, deck, { keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await new Promise(r => setTimeout(r, 50));
    term.input.write("D");
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("Already opening a session."));
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("marks nothing seen when the open was refused, and the mark is written only after a real entry", async () => {
    const WRITES = [{ key: "agent-dag.sessionsSeen", changes: [{ id: OPEN.sessionId, on: true, data: 5 }] }];
    const seenWrites = (deck: ReturnType<typeof fakeDeck>) => deck.calls.filter(c => c.method === "POST" && c.path === "/api/list-marks");
    // Command Panel off: the open route is a 404 and nothing was opened.
    {
      const term = fakeTerminal();
      const deck = fakeDeck();
      const { done, seen } = open(term, deck, { keys: { D: { ...OPEN, writes: WRITES } } });
      await until(() => seen.state?.deckSessions != null);
      term.input.write("D");
      await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("Command Panel"));
      await new Promise(r => setTimeout(r, 100));
      expect(seenWrites(deck)).toHaveLength(0);
      term.input.write("q");
      expect(await done).toBe(0);
    }
    // Entered: the mark is written as tmux takes the terminal, not once the
    // person leaves the session, which can be hours later.
    {
      const term = fakeTerminal();
      const deck = fakeDeck();
      let inside = -1;
      const sp = fakeSpawner(0, () => { inside = seenWrites(deck).length; });
      const { done, seen } = open(term, deck, { spawn: sp.spawn, keys: { D: { ...ENTER, sessionId: OPEN.sessionId, writes: WRITES } } });
      await until(() => seen.state?.deckSessions != null);
      term.input.write("D");
      await until(() => inside !== -1);
      expect(inside).toBe(1);
      expect(sp.runs).toHaveLength(1);
      term.input.write("q");
      expect(await done).toBe(0);
    }
  });

  /** A deck whose open route answers `target`, adopt goes through, and whose
   *  list is `list(n)` on its n-th reading after the open was asked. */
  function openDeck(target: Row, list: (n: number) => Row[], blind = "") {
    const deck = fakeDeck();
    const ask = deck.source.ask;
    let opened = false;
    let reads = 0;
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: Row }) => {
      if (o.path === "/api/terminal/open") {
        deck.calls.push({ method: o.method ?? "GET", path: o.path, body: o.body });
        opened = true;
        return { ok: true, status: 200, body: { ok: target.kind !== "gone", ticket: "t", target } };
      }
      if (o.path === "/api/terminal/adopt") {
        deck.calls.push({ method: o.method ?? "GET", path: o.path, body: o.body });
        return { ok: true, status: 200, body: { ok: true } };
      }
      if (o.path === "/api/tui/sessions" && opened) {
        deck.calls.push({ method: "GET", path: o.path });
        ++reads;
        // `blind`: a list that names no tmux, as a deck that cannot read its own says.
        return { ok: true, status: 200, body: blind ? { ok: true, platform: "linux", tmux: null, reason: blind, sessions: [] } : { ok: true, platform: "linux", tmux: TMUX, sessions: list(reads) } };
      }
      return ask(d, o as any);
    };
    return { deck, reads: () => reads };
  }

  // H1: the deck's wrapper for a background session runs `claude attach`,
  // which can leave at once; its pane stays, stopped, with what it said.
  it("says what a stopped wrapper said last, and goes into nothing", async () => {
    const wrapper = { name: "ccdeck-att-0b5f2a52", agent: "", kind: "attach", sessionId: "", dead: true, created: 1 };
    const { deck } = openDeck({ kind: "D" }, () => [wrapper]);
    const captured: string[][] = [];
    const capture = async (argv: string[]) => { captured.push(argv); return "Resuming…\nError: background session not found\n\n"; };
    const term = fakeTerminal();
    const sp = fakeSpawner();
    const { done, seen } = open(term, deck, { spawn: sp.spawn, capture, claimEveryMs: 5, keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("It stopped as it opened"));
    expect(String((seen.state?.notice as Row).text)).toContain("Error: background session not found");
    expect(String((seen.state?.notice as Row).text)).not.toMatch(/look under Sessions/);
    expect(captured).toEqual([[TMUX.path, "-u", "-S", TMUX.socket, "capture-pane", "-p", "-J", "-S", "-50", "-t", "=ccdeck-att-0b5f2a52:"]]);
    expect(sp.runs).toHaveLength(0);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  // H2: after a /clear the pane's tag names the session it started; the deck
  // says which one its process holds now, and Enter goes into that pane.
  it("goes into the pane that holds the session now, whatever its tag says", async () => {
    const pane = { name: "ccdeck-claude-11111111", agent: "claude", sessionId: "old-id", holds: OPEN.sessionId, dead: false };
    const { deck } = openDeck({ kind: "A" }, () => [pane]);
    const term = fakeTerminal();
    const sp = fakeSpawner();
    const { done, seen } = open(term, deck, { spawn: sp.spawn, claimEveryMs: 5, keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => sp.runs.length === 1);
    expect(sp.runs[0].args.slice(-2)).toEqual(["-t", "=ccdeck-claude-11111111"]);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  // H3: a reopen starts the agent before its tmux session is listed.
  it("waits longer for a reopened session than the 20 readings a live one gets", async () => {
    const pane = { name: "ccdeck-claude-0b5f2a52", agent: "claude", sessionId: OPEN.sessionId, dead: false };
    const { deck, reads } = openDeck({ kind: "gone", adoptable: true }, n => n > 30 ? [pane] : []);
    const term = fakeTerminal();
    const sp = fakeSpawner();
    const { done, seen } = open(term, deck, { spawn: sp.spawn, claimEveryMs: 5, keys: { D: { ...OPEN, saved: true } } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => sp.runs.length === 1);
    expect(reads()).toBe(31);
    expect(deck.calls.find(c => c.path === "/api/terminal/adopt")?.body).toMatchObject({ sessionId: OPEN.sessionId, saved: true });
    expect(sp.runs[0].args.slice(-2)).toEqual(["-t", "=ccdeck-claude-0b5f2a52"]);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("says no terminal showed up when none did, and never to look under Sessions", async () => {
    const { deck } = openDeck({ kind: "A" }, () => []);
    const term = fakeTerminal();
    let looked = 0;
    const readTmux = async () => { looked++; return { out: "" }; };
    const { done, seen } = open(term, deck, { claimEveryMs: 5, readTmux, keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("No terminal showed up"));
    expect(String((seen.state?.notice as Row).text)).not.toMatch(/look under Sessions|not in the list yet/);
    // an agent's own session, not a wrapper: nothing more is asked
    expect(looked).toBe(0);
    expect(deck.calls.filter(c => c.path === "/api/terminal/open")).toHaveLength(1);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  // The list itself failing (a slow or refused reading) is a different
  // problem from a list without the pane, and is said apart.
  it("says the deck did not list its sessions when no reading answered", async () => {
    const { deck } = openDeck({ kind: "A" }, () => []);
    const ask = deck.source.ask;
    let opened = false;
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: Row }) => {
      if (o.path === "/api/terminal/open") opened = true;
      if (o.path === "/api/tui/sessions" && opened) return { ok: false, status: 503, body: { ok: false } };
      return ask(d, o as any);
    };
    const term = fakeTerminal();
    const { done, seen } = open(term, deck, { claimEveryMs: 5, keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("did not list its sessions"));
    expect(String((seen.state?.notice as Row).text)).not.toMatch(/No terminal showed up/);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  // A wrapper whose `claude attach` left at once can be cleared away before
  // the wait ends: it still stopped as it opened, with the line it showed.
  it("says what a wrapper said that stopped and was then cleared away", async () => {
    const wrapper = { name: "ccdeck-att-0b5f2a52", agent: "", kind: "attach", sessionId: "", dead: true, created: 1 };
    const { deck } = openDeck({ kind: "D" }, n => n === 1 ? [wrapper] : []);
    const capture = async () => "Error: background session not found\n";
    const term = fakeTerminal();
    const sp = fakeSpawner();
    const { done, seen } = open(term, deck, { spawn: sp.spawn, capture, claimEveryMs: 5, keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("It stopped as it opened"));
    expect(String((seen.state?.notice as Row).text)).toContain("Error: background session not found");
    expect(sp.runs).toHaveLength(0);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  // The owner's case: the wrapper reads running, the terminal goes in, and
  // then `claude attach` leaves. The screen must not stay in a stopped pane.
  function attachSpawner() {
    const runs: { command: string; args: string[] }[] = [];
    let child: (EventEmitter & { pid: number; kill: () => void }) | null = null;
    const spawn = (command: string, args: string[]) => {
      runs.push({ command, args });
      child = Object.assign(new EventEmitter(), { pid: 4242, kill: () => { setTimeout(() => child!.emit("exit", null, "SIGTERM"), 5); } });
      return child;
    };
    return { spawn, runs, leave: () => child?.emit("exit", 0, null) };
  }

  it("comes back from a wrapper that stops as it opens, and says what it said", async () => {
    const wrapper = { name: "ccdeck-att-0b5f2a52", agent: "", kind: "attach", sessionId: OPEN.sessionId, dead: false, created: 1 };
    const { deck } = openDeck({ kind: "D" }, () => [wrapper]);
    const sp = attachSpawner();
    const asked: string[][] = [];
    let reads = 0;
    const capture = async (argv: string[]) => {
      asked.push(argv);
      if (argv.includes("display-message")) return ++reads >= 2 ? "1\n" : "0\n";
      if (argv.includes("capture-pane")) return "The background service has no process for session 0b5f2a52\n\n";
      if (argv.includes("list-clients")) return "1200 /dev/pts/3\n4242 /dev/pts/7\n";
      if (argv.includes("detach-client")) { setTimeout(sp.leave, 5); return ""; }
      return "";
    };
    const term = fakeTerminal();
    const { done, seen } = open(term, deck, { spawn: sp.spawn, capture, claimEveryMs: 5, stopEveryMs: 5, keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("It stopped as it opened"));
    expect(String((seen.state?.notice as Row).text)).toContain("has no process for session 0b5f2a52");
    expect(sp.runs).toHaveLength(1);
    expect(sp.runs[0].args.slice(-2)).toEqual(["-t", "=ccdeck-att-0b5f2a52"]);
    // Its own client only, never the other view's.
    expect(asked.filter(a => a.includes("detach-client"))).toEqual([[TMUX.path, "-u", "-S", TMUX.socket, "detach-client", "-t", "/dev/pts/7"]]);
    expect(seen.state?.sessionsNote ?? null).not.toBe("That session has ended.");
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("stays in a wrapper that runs on, and lets nothing go", async () => {
    const wrapper = { name: "ccdeck-att-0b5f2a52", agent: "", kind: "attach", sessionId: OPEN.sessionId, dead: false, created: 1 };
    const { deck } = openDeck({ kind: "D" }, () => [wrapper]);
    const sp = attachSpawner();
    const asked: string[][] = [];
    const capture = async (argv: string[]) => { asked.push(argv); return argv.includes("display-message") ? "0\n" : ""; };
    const term = fakeTerminal();
    const { done, seen } = open(term, deck, { spawn: sp.spawn, capture, claimEveryMs: 5, stopEveryMs: 5, stopWatchMs: 40, keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => sp.runs.length === 1);
    await until(() => asked.filter(a => a.includes("display-message")).length >= 9);
    await new Promise(r => setTimeout(r, 30));
    sp.leave();
    await until(() => seen.state?.hist === null || seen.state?.hist === undefined);
    expect(String((seen.state?.notice as Row | null)?.text ?? "")).not.toMatch(/stopped as it opened/);
    expect(asked.some(a => a.includes("detach-client") || a.includes("list-clients"))).toBe(false);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  // The wrapper the deck's list never showed (the owner's line "No terminal
  // showed up"): it is looked for in the deck's tmux by the session it
  // carries, and the deck is asked once more, before anything is said.
  const LABELS = [TMUX.path, "-u", "-S", TMUX.socket, "list-panes", "-a", "-F", "#{session_name}\t#{pane_dead}\t#{@ccdeck-session}\t#{@ccdeck-kind}"];
  const opens = (deck: ReturnType<typeof fakeDeck>) => deck.calls.filter(c => c.path === "/api/terminal/open").length;

  it("goes into a wrapper the list never showed, found in tmux by the session it carries", async () => {
    const { deck } = openDeck({ kind: "D" }, () => []);
    const looked: string[][] = [];
    const readTmux = async (argv: string[]) => { looked.push(argv); return { out: `ccdeck-claude-11111111\t0\t11111111-0000\tclaude\natt-0b5f2a52-x\t0\t${OPEN.sessionId}\tattach\n` }; };
    const capture = async (argv: string[]) => (argv.includes("display-message") ? "0\n" : "");
    const sp = fakeSpawner();
    const term = fakeTerminal();
    const { done, seen } = open(term, deck, { spawn: sp.spawn, capture, readTmux, claimEveryMs: 5, stopEveryMs: 5, stopWatchMs: 40, keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => sp.runs.length === 1);
    expect(sp.runs[0].args.slice(-2)).toEqual(["-t", "=att-0b5f2a52-x"]);
    expect(looked).toEqual([LABELS]);
    expect(opens(deck)).toBe(1);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("says what a wrapper the list never showed said, when tmux has it stopped", async () => {
    const { deck } = openDeck({ kind: "D" }, () => []);
    const readTmux = async () => ({ out: `ccdeck-att-0b5f2a52\t1\t${OPEN.sessionId}\tattach\n` });
    const captured: string[][] = [];
    const capture = async (argv: string[]) => { captured.push(argv); return "The background service has no process for session 0b5f2a52\n"; };
    const sp = fakeSpawner();
    const term = fakeTerminal();
    const { done, seen } = open(term, deck, { spawn: sp.spawn, capture, readTmux, claimEveryMs: 5, keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("It stopped as it opened"));
    expect(String((seen.state?.notice as Row).text)).toContain("The background service has no process for session 0b5f2a52");
    expect(captured.at(-1)).toEqual([TMUX.path, "-u", "-S", TMUX.socket, "capture-pane", "-p", "-J", "-S", "-50", "-t", "=ccdeck-att-0b5f2a52:"]);
    expect(sp.runs).toHaveLength(0);
    expect(opens(deck)).toBe(1);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("asks the deck once more, then says why no terminal showed up", async () => {
    const { deck } = openDeck({ kind: "D" }, () => []);
    let looks = 0;
    const readTmux = async () => (++looks === 1 ? { err: "no server running on /tmp/tmux-1000/ccdeck\n" } : { out: "" });
    const sp = fakeSpawner();
    const term = fakeTerminal();
    const { done, seen } = open(term, deck, { spawn: sp.spawn, readTmux, claimEveryMs: 5, keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("No terminal showed up"));
    expect(String((seen.state?.notice as Row).text)).toMatch(/^No terminal showed up for alpha \(0b5f2a52\) .+ the deck opened it twice and its tmux kept no terminal for it\. Press Enter to try again\.$/);
    expect(opens(deck)).toBe(2);
    expect(looks).toBe(2);
    expect(sp.runs).toHaveLength(0);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("says the deck's tmux did not answer, in tmux's words, and asks nothing more", async () => {
    const { deck } = openDeck({ kind: "D" }, () => []);
    const readTmux = async () => ({ err: "server version is too old for client\n" });
    const term = fakeTerminal();
    const { done, seen } = open(term, deck, { readTmux, claimEveryMs: 5, keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("No terminal showed up"));
    expect(String((seen.state?.notice as Row).text)).toContain("the deck's tmux did not answer: server version is too old for client.");
    expect(opens(deck)).toBe(1);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  // The owner's line, from a deck run with LC_ALL=C: its list answered yes
  // with no tmux at all, so there was nothing to look in.
  for (const [kind, reason, why] of [
    ["D", "no-server", "the deck lists no tmux, though it just opened one"],
    ["A", "unread", "the deck cannot read its tmux sessions"],
  ] as const) {
    it(`says why when the list names no tmux (${reason}, ${kind}), looking nowhere and opening once`, async () => {
      const { deck } = openDeck({ kind }, () => [], reason);
      let looked = 0;
      const readTmux = async () => { looked++; return { out: "" }; };
      const sp = fakeSpawner();
      const term = fakeTerminal();
      const { done, seen } = open(term, deck, { spawn: sp.spawn, readTmux, claimEveryMs: 5, keys: { D: OPEN } });
      await until(() => seen.state?.deckSessions != null);
      term.input.write("D");
      await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("No terminal showed up"));
      expect(String((seen.state?.notice as Row).text)).toMatch(new RegExp(`^No terminal showed up for alpha \\(0b5f2a52\\) .+ ${why}\\. Press Enter to try again\\.$`));
      expect(looked).toBe(0);
      expect(opens(deck)).toBe(1);
      expect(sp.runs).toHaveLength(0);
      term.input.write("q");
      expect(await done).toBe(0);
    });
  }

  it("says how to get tmux at once when the list said tmux is missing, asking the deck nothing", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck({ tuiSessions: () => ({ ok: true, status: 200, body: { ok: true, platform: "linux", reason: "missing", tmux: null, sessions: [] } }) });
    const { done, seen } = open(term, deck, { keys: { D: OPEN } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "") === "tmux is needed to run sessions here. Install it (apt install tmux, dnf install tmux or your package manager's), or start sessions from the deck in your browser.");
    expect(deck.calls.some(c => c.path === "/api/terminal/open")).toBe(false);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("says so for an opencode or Copilot row, or one with no folder, and asks nothing", async () => {
    for (const [over, words] of [
      [{ provider: "opencode" }, "ccdeck tui opens Claude and Codex sessions"],
      [{ provider: "copilot" }, "ccdeck tui opens Claude and Codex sessions"],
      [{ cwd: "" }, "This session has no folder to open it in"],
    ] as const) {
      const term = fakeTerminal();
      const deck = fakeDeck();
      const { done, seen } = open(term, deck, { keys: { D: { ...OPEN, ...over } } });
      await until(() => seen.state?.deckSessions != null);
      term.input.write("D");
      await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes(words));
      expect(deck.calls.some(c => c.path === "/api/terminal/open")).toBe(false);
      term.input.write("q");
      expect(await done).toBe(0);
    }
  });
});

describe("starting a session", () => {
  it("launches with a tui- key and the screen less the hint row, then enters by the name it answers", async () => {
    const term = fakeTerminal(80, 24);
    const deck = fakeDeck();
    const sp = fakeSpawner();
    const { done } = open(term, deck, { spawn: sp.spawn });
    await until(() => deck.calls.some(c => c.path === "/api/tui/sessions"));
    term.input.write("S");
    await until(() => sp.runs.length === 1);
    const launch = deck.calls.find(c => c.path === "/api/terminal/launch")!;
    expect(launch.method).toBe("POST");
    expect(launch.body).toMatchObject({ agent: "claude", cwd: "/w/alpha", cols: 80, rows: 23 });
    expect(launch.body?.key).toMatch(/^tui-[0-9a-f]{12}$/);
    expect(sp.runs[0].args.slice(-2)).toEqual(["-t", "=ccdeck-claude-bbbb2222"]);
    expect(sp.runs[0].args).toContain(" Claude · alpha — Ctrl+Q/F1 ← list ");
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("enters the first session on a deck that had no tmux server yet: it asks the deck again", async () => {
    // A deck with no session has no tmux server, so its reading names no
    // tmux; the launch starts the server. The reading the screen holds is
    // the old one, and the next poll can still be on its way.
    const term = fakeTerminal(80, 24);
    let launched = false;
    const deck = fakeDeck({ tmux: () => (launched ? TMUX : null) });
    const ask = deck.source.ask;
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: Row }) => {
      if (o.path === "/api/terminal/launch") launched = true;
      return ask(d, o);
    };
    const sp = fakeSpawner();
    const { done, seen } = open(term, deck, { spawn: sp.spawn });
    await until(() => seen.state?.deckSessions != null);
    expect(seen.state?.deckSessions?.tmux).toBeNull();
    term.input.write("S");
    await until(() => sp.runs.length === 1);
    expect(seen.state?.sessionsNote ?? null).toBeNull();
    expect(sp.runs[0].command).toBe(TMUX.path);
    expect(sp.runs[0].args.slice(-2)).toEqual(["-t", "=ccdeck-claude-bbbb2222"]);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("puts the deck's words in the note when the launch is refused, and spawns nothing", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck({ launch: { ok: false, error: "folder-missing", detail: "That folder is not there." } });
    const sp = fakeSpawner();
    const { done, seen } = open(term, deck, { spawn: sp.spawn });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("S");
    await until(() => seen.state?.sessionsNote === "That folder is not there.");
    expect(sp.runs).toHaveLength(0);
    term.input.write("q");
    await done;
  });

  it("claims the Codex session that appears in its folder while the person is in it", async () => {
    let appeared = false;
    const term = fakeTerminal();
    const deck = fakeDeck({
      launch: { ok: true, name: "ccdeck-codex-cccc3333" },
      sessions: () => [{ id: "old", provider: "codex", cwd: "/w/alpha" }, ...(appeared ? [{ id: "new", provider: "codex", cwd: "/w/alpha" }] : [])],
    });
    const sp = fakeSpawner(0, () => { appeared = true; });
    const { done } = open(term, deck, {
      spawn: sp.spawn, claimEveryMs: 10, keys: { C: { type: "session-start", agent: "codex", cwd: "/w/alpha" } },
    });
    await until(() => deck.calls.some(c => c.path === "/api/sessions"));
    term.input.write("C");
    await until(() => deck.calls.some(c => c.path === "/api/terminal/claim"));
    const key = deck.calls.find(c => c.path === "/api/terminal/launch")!.body?.key;
    expect(deck.calls.find(c => c.path === "/api/terminal/claim")?.body).toEqual({ key, sessionId: "new", provider: "codex", cwd: "/w/alpha" });
    expect(sp.runs[0].args.at(-1)).toBe("=ccdeck-codex-cccc3333");
    term.input.write("q");
    await done;
  });
});

describe("ending a session", () => {
  it("ends a plain terminal through /api/terminal/end and an agent through /api/tui/end, then reads again", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck();
    const { done, seen } = open(term, deck, {
      keys: {
        T: { type: "session-end", name: "ccdeck-shell-aaaa1111", agent: "shell" },
        A: { type: "session-end", name: "ccdeck-codex-cccc3333", agent: "codex" },
      },
    });
    await until(() => seen.state?.deckSessions != null);
    const reads = () => deck.calls.filter(c => c.path === "/api/tui/sessions").length;
    const before = reads();
    term.input.write("T");
    await until(() => deck.calls.some(c => c.path === "/api/terminal/end"));
    expect(deck.calls.find(c => c.path === "/api/terminal/end")).toMatchObject({ method: "POST", body: { name: "ccdeck-shell-aaaa1111" } });
    await until(() => reads() > before);
    term.input.write("A");
    await until(() => deck.calls.some(c => c.path === "/api/tui/end"));
    expect(deck.calls.find(c => c.path === "/api/tui/end")).toMatchObject({ method: "POST", body: { name: "ccdeck-codex-cccc3333" } });
    expect(deck.calls.filter(c => c.path === "/api/terminal/end")).toHaveLength(1);
    term.input.write("q");
    expect(await done).toBe(0);
  });
});


// ── the stream path: Windows, where the panes are the engine's ───────────────

/** The deck's terminal socket, played by the test: every stream opened is kept,
 *  with what was sent up it, and its handlers to say what the deck says. */
function fakeStreams() {
  type Stream = { port: number; ticket: string; sent: unknown[]; h: any; closed: boolean };
  const opened: Stream[] = [];
  const open = ({ port, ticket }: { port: number; ticket: string }, h: unknown) => {
    const st: Stream = { port, ticket, sent: [], h, closed: false };
    opened.push(st);
    return {
      sendInput: (b: Buffer) => { st.sent.push(["input", b.toString("latin1")]); return true; },
      sendSize: (c: number, r: number) => { st.sent.push(["size", c, r]); return true; },
      sendAck: (n: number) => { st.sent.push(["ack", n]); return true; },
      close: () => { st.closed = true; },
    };
  };
  const hello = (st: Stream) => st.h.onHello({ kind: "A", sizeOwner: "dock", readOnly: false });
  return { opened, open, hello };
}

/** A deck whose routes answer the engine's tickets: `open` (the open route's
 *  body), `adopt`, `launch`, `shells`. Every call is kept in `calls`. */
function streamDeck(over: { open?: Row | (() => Row); adopt?: Row; launch?: Row; shells?: Row[]; sessions?: () => Row[]; end?: { status: number; body: Row } } = {}) {
  const deck = fakeDeck({
    sessions: over.sessions,
    tuiSessions: () => ({ ok: true, status: 200, body: { ok: true, platform: "win32", tmux: null, reason: "windows", sessions: [] } }),
  });
  const ask = deck.source.ask;
  deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: Row }) => {
    const call = () => deck.calls.push({ method: o.method ?? "GET", path: o.path, body: o.body });
    if (o.path === "/api/terminal/open") { call(); const b = typeof over.open === "function" ? over.open() : over.open ?? { ok: true, ticket: "ticket-open", target: { kind: "A", label: "x" } }; return { ok: true, status: 200, body: b }; }
    if (o.path === "/api/terminal/adopt") { call(); return { ok: true, status: 200, body: over.adopt ?? { ok: true, ticket: "ticket-adopt" } }; }
    if (o.path === "/api/terminal/launch") { call(); return { ok: true, status: 200, body: over.launch ?? { ok: true, sessionId: "s1", name: "ccdeck-claude-bbbb2222", ticket: "ticket-launch" } }; }
    if (o.path === "/api/tui/end") { call(); const a = over.end ?? { status: 200, body: { ok: true, ended: true } }; return { ok: a.status < 400, status: a.status, body: a.body }; }
    if (o.path === "/api/terminal/shells" && over.shells) { call(); return { ok: true, status: 200, body: { ok: true, shells: over.shells } }; }
    return ask(d, o as any);
  };
  return deck;
}

const SESSION = { type: "session-enter", name: null, kind: "Claude", project: "alpha", sessionId: "0b5f2a52-6c4e-4d61-9a0e-1f7c2b9d3e11", provider: "claude", cwd: "/w/alpha" };
const HELLO = (st: { h: any }) => st.h.onHello({ kind: "A", sizeOwner: "dock", readOnly: false });

describe("entering a session through the deck's terminal socket (the stream path)", () => {
  function openWin(term: ReturnType<typeof fakeTerminal>, deck: ReturnType<typeof fakeDeck>, streams: ReturnType<typeof fakeStreams>, extra: Row = {}) {
    const sp = fakeSpawner();
    const r = open(term, deck, { platform: "win32", openStream: streams.open, spawn: sp.spawn, stopWatchMs: 5_000, holdMs: 10, keys: { D: SESSION, ...((extra.keys as Row) ?? {}) }, ...extra });
    return { ...r, sp };
  }

  it("is chosen by the platform: Windows takes the socket, Linux the tmux client, and `stream` overrides either", async () => {
    // Linux (the default of these tests): Enter spawns tmux and opens no socket.
    {
      const term = fakeTerminal();
      const streams = fakeStreams();
      const sp = fakeSpawner();
      const { done, seen } = open(term, fakeDeck(), { spawn: sp.spawn, openStream: streams.open });
      await until(() => seen.state?.deckSessions != null);
      term.input.write("E");
      await until(() => sp.runs.length === 1);
      expect(streams.opened).toHaveLength(0);
      expect(seen.state?.stream).toBe(false);
      term.input.write("q");
      expect(await done).toBe(0);
    }
    // Windows: the socket, and not a spawn.
    {
      const term = fakeTerminal();
      const streams = fakeStreams();
      const deck = streamDeck();
      const { done, seen, sp } = openWin(term, deck, streams);
      await until(() => seen.state?.deckSessions != null);
      expect(seen.state?.stream).toBe(true);
      term.input.write("D");
      await until(() => streams.opened.length === 1);
      expect(sp.runs).toHaveLength(0);
      HELLO(streams.opened[0]);
      await until(() => /Ctrl\+Q\/F1/.test(term.written()));
      term.input.write("\x11");
      await until(() => streams.opened[0].closed);
      term.input.write("q");
      expect(await done).toBe(0);
    }
    // `stream` on a Linux host: the socket too.
    {
      const term = fakeTerminal();
      const streams = fakeStreams();
      const sp = fakeSpawner();
      const { done, seen } = open(term, streamDeck(), { stream: true, openStream: streams.open, spawn: sp.spawn, keys: { D: SESSION } });
      await until(() => seen.state?.deckSessions != null);
      term.input.write("D");
      await until(() => streams.opened.length === 1);
      expect(sp.runs).toHaveLength(0);
      HELLO(streams.opened[0]);
      await until(() => /Ctrl\+Q\/F1/.test(term.written()));
      term.input.write("\x11");
      await until(() => streams.opened[0].closed);
      term.input.write("q");
      await done;
    }
  });

  it("Enter on a row asks the open route for the session at this terminal's size, goes in with the ticket, works, and Ctrl+Q comes back", async () => {
    const baseline = Object.fromEntries(SOCKS.map(s => [s, process.listeners(s)]));
    const term = fakeTerminal(45, 30);
    const streams = fakeStreams();
    const deck = streamDeck();
    const { done, seen } = openWin(term, deck, streams);
    await until(() => seen.state?.deckSessions != null);
    const reads = deck.calls.filter(c => c.path === "/api/tui/sessions").length;
    const ons = term.written().split(ALT_SCREEN_ON).length;
    const modesAt = term.input.order.length;
    term.input.write("D");
    await until(() => streams.opened.length === 1);
    expect(deck.calls.find(c => c.path === "/api/terminal/open")).toMatchObject({ method: "POST", body: { sessionId: SESSION.sessionId, provider: "claude", cwd: "/w/alpha", cols: 45, rows: 29 } });
    // The socket is the deck's own: its port, the ticket the route gave, this terminal's size less the hint row first.
    expect(streams.opened[0]).toMatchObject({ port: 4999, ticket: "ticket-open" });
    expect(streams.opened[0].sent[0]).toEqual(["size", 45, 29]);
    HELLO(streams.opened[0]);
    await until(() => /Ctrl\+Q\/F1/.test(term.written()));

    // Inside: the screen is the pane's, the hint is the last row, keys are raw.
    const inside = term.written().slice(term.written().lastIndexOf(ALT_SCREEN_ON));
    expect(inside).toContain("\x1b[1;29r");
    expect(inside).toContain("\x1b[30;1H");
    expect(inside).toContain(" Claude · alpha — Ctrl+Q/F1 ← list");
    expect(term.input.order.slice(-1)).toEqual(["raw true"]);
    // Bytes in: typed text, Shift+Enter as ESC CR. Bytes out: the pane's output on the terminal.
    term.input.write("hello");
    term.input.write("\x1b[13;2u");
    await until(() => streams.opened[0].sent.filter(x => (x as unknown[])[0] === "input").length === 2);
    expect(streams.opened[0].sent.filter(x => (x as unknown[])[0] === "input")).toEqual([["input", "hello"], ["input", "\x1b\r"]]);
    streams.opened[0].h.onReset({ cols: 45, rows: 29, seed: Buffer.from("SEED") });
    streams.opened[0].h.onData(Buffer.from("pane says hi"));
    await until(() => term.written().includes("pane says hi"));
    expect(term.written()).toContain("SEED");

    // Ctrl+Q: back to the list, the socket closed, the screen taken again whole, the sessions read again.
    term.input.write("\x11");
    await until(() => streams.opened[0].closed);
    await until(() => term.written().split(ALT_SCREEN_ON).length === ons + 2 && deck.calls.filter(c => c.path === "/api/tui/sessions").length > reads);
    expect(term.written()).toContain("\x1b[?1049l");
    expect(term.input.order.slice(-1)).toEqual(["raw true"]);
    // In and out, the keys stayed raw and read: not one pause, not one switch
    // of mode (on Windows such a switch left a read that took the next keys).
    expect(term.input.order.slice(modesAt)).toEqual([]);
    expect(seen.state?.sessionsNote ?? null).toBeNull();
    expect(term.screenText()).not.toMatch(/not on Windows|not yet/i);
    // The very next Enter opens it again (a key comes on a later turn than the one that left).
    await new Promise(r => setImmediate(r));
    term.input.write("D");
    await until(() => streams.opened.length === 2);
    HELLO(streams.opened[1]);
    await until(() => term.written().split(ALT_SCREEN_ON).length === ons + 3);
    term.input.write("again");
    await until(() => streams.opened[1].sent.some(x => (x as unknown[])[0] === "input"));
    expect(streams.opened[1].sent.filter(x => (x as unknown[])[0] === "input")).toEqual([["input", "again"]]);
    term.input.write("\x11");
    await until(() => streams.opened[1].closed);
    await until(() => term.written().split(ALT_SCREEN_ON).length === ons + 4);
    expect(term.input.order.slice(modesAt)).toEqual([]);
    term.input.write("q");
    expect(await done).toBe(0);
    for (const s of SOCKS) expect(process.listeners(s)).toEqual(baseline[s]);
  });

  it("F1 leaves too, and nothing typed after it reaches the pane", async () => {
    const term = fakeTerminal();
    const streams = fakeStreams();
    const { done, seen } = openWin(term, streamDeck(), streams);
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => streams.opened.length === 1);
    HELLO(streams.opened[0]);
    await until(() => /Ctrl\+Q\/F1/.test(term.written()));
    term.input.write("ab\x1bOPcd");
    await until(() => streams.opened[0].closed);
    expect(streams.opened[0].sent.filter(x => (x as unknown[])[0] === "input")).toEqual([["input", "ab"]]);
    term.input.write("q");
    await done;
  });

  it("History's Enter opens the saved session the same way, reopening what ended first (adopt)", async () => {
    const term = fakeTerminal();
    const streams = fakeStreams();
    const deck = streamDeck({ open: { ok: false, target: { kind: "gone", adoptable: true, label: "ended" } }, adopt: { ok: true, ticket: "ticket-adopt" } });
    const row = { id: SESSION.sessionId, provider: "claude", cwd: "/w/alpha", title: "t" };
    const { done, seen } = open(term, deck, { platform: "win32", openStream: streams.open, keys: { H: { type: "history-open", row } } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("H");
    await until(() => streams.opened.length === 1);
    expect(deck.calls.filter(c => c.path === "/api/terminal/open" || c.path === "/api/terminal/adopt").map(c => [c.path, c.body?.saved ?? null])).toEqual([["/api/terminal/open", null], ["/api/terminal/adopt", true]]);
    expect(streams.opened[0].ticket).toBe("ticket-adopt");
    HELLO(streams.opened[0]);
    await until(() => /Claude . alpha/.test(term.written()));
    term.input.write("\x11");
    await until(() => streams.opened[0].closed);
    term.input.write("q");
    await done;
  });

  it("opens a Claude background session's row (kind D) with its ticket, no wrapper to look for", async () => {
    const term = fakeTerminal();
    const streams = fakeStreams();
    const deck = streamDeck({ open: { ok: true, ticket: "ticket-bg", target: { kind: "D", label: "background" } } });
    const { done, seen } = openWin(term, deck, streams);
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => streams.opened.length === 1);
    expect(streams.opened[0].ticket).toBe("ticket-bg");
    expect(deck.calls.some(c => c.path === "/api/tui/sessions" && (c.body as Row | undefined) != null)).toBe(false);
    HELLO(streams.opened[0]);
    await until(() => /Ctrl\+Q\/F1/.test(term.written()));
    term.input.write("\x11");
    await until(() => streams.opened[0].closed);
    term.input.write("q");
    await done;
  });

  it("n starts a session at this terminal's size and goes into it; Codex is claimed meanwhile", async () => {
    const term = fakeTerminal(45, 30);
    const streams = fakeStreams();
    const deck = streamDeck();
    const { done, seen } = openWin(term, deck, streams, { keys: { S: { type: "session-start", agent: "claude", cwd: "/w/alpha" }, C: { type: "session-start", agent: "codex", cwd: "/w/alpha" } } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("S");
    await until(() => streams.opened.length === 1);
    const launch = deck.calls.find(c => c.path === "/api/terminal/launch");
    expect(launch).toMatchObject({ method: "POST", body: { agent: "claude", cwd: "/w/alpha", cols: 45, rows: 29 } });
    expect(String(launch?.body?.key)).toMatch(/^tui-[0-9a-f]{12}$/);
    expect(streams.opened[0].ticket).toBe("ticket-launch");
    HELLO(streams.opened[0]);
    await until(() => /Claude . alpha/.test(term.written()));
    term.input.write("\x11");
    await until(() => streams.opened[0].closed);
    // Codex: the claim route is asked while the person is inside.
    term.input.write("C");
    await until(() => streams.opened.length === 2);
    HELLO(streams.opened[1]);
    await until(() => /Codex . alpha/.test(term.written()));
    term.input.write("\x11");
    await until(() => streams.opened[1].closed);
    term.input.write("q");
    await done;
  });

  it("a plain terminal in the list opens by its launch key, and x ends it through the shells' route", async () => {
    const term = fakeTerminal(45, 30);
    const streams = fakeStreams();
    const SHELL = "ccdeck-shell-aaaa1111";
    const deck = streamDeck({ shells: [{ name: SHELL, key: "kk-1", cwd: "/w/notes", live: true, created: 1 }], launch: { ok: true, sessionId: "", name: SHELL, ticket: "ticket-shell" } });
    const { done, seen } = openWin(term, deck, streams, { keys: { T: { type: "session-enter", name: SHELL, kind: "Terminal", project: "notes", provider: "shell", cwd: "/w/notes" }, X: { type: "session-end", name: SHELL, agent: "shell" } } });
    // The engine's panes are not in a tmux list: the shells' list is what names the terminal's row.
    await until(() => (seen.state?.deckSessions as Row | undefined) != null && ((seen.state?.deckSessions as Row).sessions as Row[]).some(x => x.name === SHELL));
    expect(((seen.state?.deckSessions as Row).sessions as Row[]).find(x => x.name === SHELL)).toMatchObject({ agent: "shell", cwd: "/w/notes", dead: false });
    term.input.write("T");
    await until(() => streams.opened.length === 1);
    expect(deck.calls.find(c => c.path === "/api/terminal/launch")?.body).toEqual({ agent: "shell", cwd: "/w/notes", key: "kk-1", cols: 45, rows: 29 });
    expect(streams.opened[0].ticket).toBe("ticket-shell");
    HELLO(streams.opened[0]);
    await until(() => /Terminal . notes/.test(term.written()));
    term.input.write("\x11");
    await until(() => streams.opened[0].closed);
    term.input.write("X");
    await until(() => deck.calls.some(c => c.path === "/api/terminal/end"));
    expect(deck.calls.find(c => c.path === "/api/terminal/end")?.body).toEqual({ name: SHELL });
    term.input.write("q");
    await done;
  });

  it("x then y on a Claude row ends it through the deck's engine route, by its session, and asks for no tmux", async () => {
    const term = fakeTerminal(60, 30);
    const deck = streamDeck({ sessions: () => [{ id: "s-claude", provider: "claude", cwd: "/w/alpha", project: "alpha", name: null, state: "idle", since: Date.now() - 60_000, startedAt: Date.now() - 120_000, lastEventAt: Date.now() - 60_000 }] });
    const { done, seen } = openWin(term, deck, fakeStreams());
    await until(() => ((seen.state?.sessions as Row[] | undefined) ?? []).length === 1 && seen.state?.deckSessions != null);
    term.input.write("x");
    await until(() => seen.state?.sessEnd != null);
    expect(seen.state?.sessEnd).toMatchObject({ name: null, agent: "claude", id: "s-claude" });
    term.input.write("y");
    await until(() => deck.calls.some(c => c.path === "/api/tui/end"));
    expect(deck.calls.find(c => c.path === "/api/tui/end")).toMatchObject({ method: "POST", body: { sessionId: "s-claude", provider: "claude", via: "engine" } });
    expect(deck.calls.some(c => c.path === "/api/terminal/end")).toBe(false);
    term.input.write("q");
    await done;
  });

  it("says one plain line when the engine cannot end an agent (before 0.1.17), and when no terminal of the deck holds the session", async () => {
    for (const [answer, line] of [
      [{ status: 409, body: { ok: false, code: "engine-cannot-end", error: "x" } }, "ccdeck cannot end this session from here — quit it inside the session."],
      [{ status: 409, body: { ok: false, code: "no-console", error: "x" } }, "No terminal the deck started holds that session — quit it inside the session."],
    ] as const) {
      const term = fakeTerminal(100, 30);
      const deck = streamDeck({ end: answer as any, sessions: () => [{ id: "s-claude", provider: "claude", cwd: "/w/alpha", project: "alpha", name: null, state: "idle", since: Date.now() - 60_000, startedAt: Date.now() - 120_000, lastEventAt: Date.now() - 60_000 }] });
      const { done, seen } = openWin(term, deck, fakeStreams());
      await until(() => ((seen.state?.sessions as Row[] | undefined) ?? []).length === 1 && seen.state?.deckSessions != null);
      term.input.write("x");
      await until(() => seen.state?.sessEnd != null);
      term.input.write("y");
      await until(() => String((seen.state?.notice as Row | null)?.text ?? "") === line);
      expect(String((seen.state?.notice as Row).text)).not.toMatch(/tmux|Windows|not on/i);
      term.input.write("q");
      await done;
    }
  });

  it("says 'The deck did not list its sessions' for a terminal row the shells' list no longer holds", async () => {
    const term = fakeTerminal();
    const streams = fakeStreams();
    const deck = streamDeck();
    const { done, seen } = openWin(term, deck, streams, { keys: { T: { type: "session-enter", name: "ccdeck-shell-aaaa1111", kind: "Terminal", project: "notes", provider: "shell", cwd: "/w/notes" } } });
    await until(() => seen.state?.deckSessions != null);
    term.input.write("T");
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("The deck did not list its sessions"));
    expect(streams.opened).toHaveLength(0);
    term.input.write("q");
    await done;
  });

  it("says 'No terminal showed up for <project> (<id>)' with the reason when the deck gives no terminal", async () => {
    const cases: [string, (st: { h: any }) => void][] = [
      ["the deck already keeps the most terminals it allows", st => st.h.onExit({ reason: "error", code: "busy" })],
      ["the deck could not reach the Command Panel's engine", st => st.h.onExit({ reason: "error", code: "unavailable" })],
      ["the deck no longer had a connection ready for it", st => st.h.onExit({ reason: "error", code: "ticket" })],
      ["the deck has the Command Panel turned off", st => st.h.onError({ kind: "refused", code: 1006, status: 404 })],
    ];
    for (const [why, say] of cases) {
      const term = fakeTerminal();
      const streams = fakeStreams();
      const sp = fakeSpawner();
      const { done, seen } = openWin(term, streamDeck(), streams);
      await until(() => seen.state?.deckSessions != null);
      term.input.write("D");
      await until(() => streams.opened.length === 1);
      say(streams.opened[0]);
      await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("No terminal showed up"));
      expect(String((seen.state?.notice as Row).text)).toBe(`No terminal showed up for alpha (0b5f2a52) — ${why}. Press Enter to try again.`);
      // The terminal was never taken: no alternate screen beyond the list's own, no hint.
      expect(term.written()).not.toContain("Ctrl+Q/F1");
      expect(sp.runs).toHaveLength(0);
      term.input.write("q");
      await done;
    }
  });

  it("says 'It stopped as it opened' with the pane's last line, and goes back to the list at once", async () => {
    const term = fakeTerminal();
    const streams = fakeStreams();
    const { done, seen } = openWin(term, streamDeck(), streams);
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => streams.opened.length === 1);
    HELLO(streams.opened[0]);
    await until(() => /Ctrl\+Q\/F1/.test(term.written()));
    streams.opened[0].h.onData(Buffer.from("Resuming…\r\nError: background session not found\r\n"));
    streams.opened[0].h.onExit({ reason: "ended", exitStatus: 1 });
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("It stopped as it opened"));
    expect(String((seen.state?.notice as Row).text)).toBe("It stopped as it opened — Error: background session not found");
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("says the session has ended when it ended after the first seconds, and the connection lost when it went", async () => {
    const run = async (say: (st: { h: any }) => void) => {
      const term = fakeTerminal();
      const streams = fakeStreams();
      // A watch window of nothing: any ending is a later one.
      const { done, seen } = openWin(term, streamDeck(), streams, { stopWatchMs: -1 });
      await until(() => seen.state?.deckSessions != null);
      term.input.write("D");
      await until(() => streams.opened.length === 1);
      HELLO(streams.opened[0]);
      await until(() => /Ctrl\+Q\/F1/.test(term.written()));
      say(streams.opened[0]);
      await until(() => seen.state?.sessionsNote != null || seen.state?.notice != null);
      const said = String(seen.state?.sessionsNote ?? (seen.state?.notice as Row).text);
      term.input.write("q");
      await done;
      return said;
    };
    expect(await run(st => st.h.onExit({ reason: "ended", exitStatus: 0 }))).toBe("That session has ended.");
    expect(await run(st => st.h.onError({ kind: "lost", code: 1006 }))).toContain("The connection to alpha (0b5f2a52) was lost");
    expect(await run(st => st.h.onExit({ reason: "server-shutdown" }))).toContain("The deck stopped");
  });

  it("puts the pane's size back when another view moved it, before the keys go up", async () => {
    const term = fakeTerminal(45, 30);
    const streams = fakeStreams();
    const { done, seen } = openWin(term, streamDeck(), streams);
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => streams.opened.length === 1);
    HELLO(streams.opened[0]);
    streams.opened[0].h.onReset({ cols: 45, rows: 29, seed: Buffer.from("") });
    await until(() => /Ctrl\+Q\/F1/.test(term.written()));
    streams.opened[0].h.onSize({ cols: 120, rows: 40 });
    term.input.write("x");
    await until(() => streams.opened[0].sent.some(s => (s as unknown[])[0] === "input"));
    expect(streams.opened[0].sent.slice(-2)).toEqual([["size", 45, 29], ["input", "x"]]);
    term.input.write("\x11");
    await until(() => streams.opened[0].closed);
    term.input.write("q");
    await done;
  });

  it("shows one line instead of the pane while another device holds it at its own size, and takes it back on the first key", async () => {
    const term = fakeTerminal(100, 20);
    const streams = fakeStreams();
    const { done, seen } = openWin(term, streamDeck(), streams);
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => streams.opened.length === 1);
    HELLO(streams.opened[0]);
    streams.opened[0].h.onReset({ cols: 100, rows: 19, seed: Buffer.from("SCREEN-ONE") });
    await until(() => term.written().includes("SCREEN-ONE"));
    const st = streams.opened[0];
    st.h.onSize({ cols: 112, rows: 38 });
    await until(() => term.written().includes("Another device is using this session at 112×38 — type to take it back"));
    // What the pane says meanwhile is not drawn, and the hint stays.
    const mark = term.written().length;
    st.h.onData(Buffer.from("WIDE-OUTPUT"));
    expect(term.written().slice(mark)).not.toContain("WIDE-OUTPUT");
    expect(term.written()).toContain("Ctrl+Q/F1");
    // The first key: own size back, drawing resumes, the key goes up.
    term.input.write("k");
    await until(() => st.sent.some(x => (x as unknown[])[0] === "input"));
    expect(st.sent.slice(-2)).toEqual([["size", 100, 19], ["input", "k"]]);
    st.h.onSize({ cols: 100, rows: 19 });
    const after = term.written().length;
    st.h.onData(Buffer.from("DRAWN-AGAIN"));
    expect(term.written().slice(after)).toContain("DRAWN-AGAIN");
    term.input.write("\x11");
    await until(() => st.closed);
    term.input.write("q");
    await done;
  });

  it("goes back to the list on Ctrl+Q or F1 from the notice, sending nothing", async () => {
    for (const key of ["\x11", "\x1bOP"]) {
      const term = fakeTerminal(100, 20);
      const streams = fakeStreams();
      const { done, seen } = openWin(term, streamDeck(), streams);
      await until(() => seen.state?.deckSessions != null);
      term.input.write("D");
      await until(() => streams.opened.length === 1);
      HELLO(streams.opened[0]);
      await until(() => /Ctrl\+Q\/F1/.test(term.written()));
      streams.opened[0].h.onSize({ cols: 90, rows: 30 });
      await until(() => term.written().includes("Another device is using"));
      term.input.write(key);
      await until(() => streams.opened[0].closed);
      expect(streams.opened[0].sent.some(x => (x as unknown[])[0] === "input")).toBe(false);
      term.input.write("q");
      await done;
    }
  });

  it("sends the new size when the terminal is resized inside the pane", async () => {
    const term = fakeTerminal(45, 30);
    const streams = fakeStreams();
    const { done, seen } = openWin(term, streamDeck(), streams);
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    await until(() => streams.opened.length === 1);
    HELLO(streams.opened[0]);
    await until(() => /Ctrl\+Q\/F1/.test(term.written()));
    term.output.columns = 60;
    term.output.rows = 20;
    term.output.emit("resize");
    expect(streams.opened[0].sent.at(-1)).toEqual(["size", 60, 19]);
    expect(term.written()).toContain("\x1b[1;19r");
    term.input.write("\x11");
    await until(() => streams.opened[0].closed);
    term.input.write("q");
    await done;
  });

  it("answers an open the deck refused in the deck's words, with no more notes about Windows", async () => {
    const term = fakeTerminal();
    const streams = fakeStreams();
    const deck = streamDeck({ open: { ok: false, target: { kind: "C", adoptable: false, label: "elsewhere" } } });
    const { done, seen } = openWin(term, deck, streams);
    await until(() => seen.state?.deckSessions != null);
    term.input.write("D");
    // The engine reopens only the Claude sessions the deck started: the line says so, not "quit it there".
    await until(() => String((seen.state?.notice as Row | null)?.text ?? "").includes("ccdeck reopens only the Claude sessions it started since this PC last started"));
    expect(String((seen.state?.notice as Row | null)?.text)).not.toMatch(/own terminal|quit it there|not yet/i);
    expect(streams.opened).toHaveLength(0);
    term.input.write("q");
    await done;
  });
});
