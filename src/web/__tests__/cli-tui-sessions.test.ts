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
//   guards  never a spawn on Windows; a session that is gone is said so.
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
const LOOK = { unicode: true, g: glyphs(true) };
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
    // Linux unless a test says otherwise: a Windows runner would answer Enter with "not on Windows yet".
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

  it("does not spawn when the deck names no tmux, and never on Windows", async () => {
    const none = fakeTerminal();
    const sp1 = fakeSpawner();
    const a = open(none, fakeDeck({ tmux: null }), { spawn: sp1.spawn });
    await until(() => a.seen.state?.deckSessions != null);
    none.input.write("E");
    await until(() => a.seen.state?.sessionsNote != null);
    expect(sp1.runs).toHaveLength(0);
    none.input.write("q");
    await a.done;

    const win = fakeTerminal();
    const deck = fakeDeck();
    const sp2 = fakeSpawner();
    const b = open(win, deck, { spawn: sp2.spawn, platform: "win32" });
    await until(() => b.seen.state?.deckSessions != null);
    win.input.write("E");
    win.input.write("S");
    win.input.write("q");
    await b.done;
    expect(sp2.runs).toHaveLength(0);
    expect(deck.calls.some(c => c.path === "/api/terminal/launch")).toBe(false);
    expect(b.seen.state?.platform).toBe("win32");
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
