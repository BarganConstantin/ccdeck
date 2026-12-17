// A deck that runs as administrator on Windows (an OpenSSH session of an
// administrator account always does): the engine's trust gate refuses with its
// own code, said once in the log, and `ccdeck tui` tells the person what to do
// instead of "could not be verified". The page's card is engine-install-view.test.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import { PassThrough, Writable } from "node:stream";

// @ts-expect-error — plain .mjs module, no types
import { ELEVATED, trustGate } from "../../server/pro-engine-install.mjs";
// @ts-expect-error — plain .mjs module, no types
const open = await import("../../server/tui-open.mjs");
// @ts-expect-error — plain .mjs module, no types
const realView = await import("../../server/tui-view.mjs");
// @ts-expect-error — plain .mjs module, no types
const { glyphs, stripAnsi } = await import("../../server/term.mjs");
// @ts-expect-error — plain .js module, no types
const { runTui } = await import("../../../bin/cli/tui.js");

const g = glyphs(true);
const ME = "S-1-5-21-1-2-3-1001";
const inspect = async () => ({ owner: ME, writers: [ME], reparsePoint: false, links: 1 });

afterEach(() => vi.restoreAllMocks());

describe("the trust gate on Windows", () => {
  it("refuses an elevated process with its own code, and says so once in the log", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const windowsAcl = { identity: async () => ({ user: ME, elevated: true }), inspect };
    expect(ELEVATED).toBe("elevated");
    await expect(trustGate({ platform: "win32", windowsAcl })).rejects.toMatchObject({ code: "elevated" });
    await expect(trustGate({ platform: "win32", windowsAcl })).rejects.toMatchObject({ code: "elevated" });
    const lines = said.mock.calls.map(c => String(c[0])).filter(l => /administrator/.test(l));
    expect(lines.length).toBeLessThanOrEqual(1);
  });

  it("keeps the plain refusal when elevation is unknown or the reader says nothing", async () => {
    for (const me of [{ user: ME }, { user: ME, elevated: "yes" }, null, undefined]) {
      const error = await trustGate({ platform: "win32", windowsAcl: { identity: async () => me, inspect } }).catch(e => e);
      expect(error).toBeInstanceOf(Error);
      expect(error.code, String(JSON.stringify(me))).toBeUndefined();
    }
  });

  it("lets a normal process through", async () => {
    const gate = await trustGate({ platform: "win32", windowsAcl: { identity: async () => ({ user: ME, elevated: false }), inspect } });
    expect(typeof gate.directory).toBe("function");
  });
});

describe("the TUI's lines", () => {
  const answer = (body: unknown) => ({ ok: false, status: 409, body });
  const refused = { ok: false, code: "elevated", error: "ccdeck is running as administrator, so its terminals stay off." };

  it("says the SSH line for a refused open over SSH, and the local line otherwise", () => {
    const over = open.openPlan(answer(refused), { g, platform: "win32", ssh: true });
    expect(over.say).toBe("ccdeck can't run its terminals from an administrator SSH session. Run ccdeck --stop here, start ccdeck on that PC (the desktop app, or ccdeck in a normal terminal), then run ccdeck tui again: it connects to the running deck.");
    expect(over.short).toMatch(/ccdeck --stop; start it on that PC/);
    const here = open.openPlan(answer(refused), { g, platform: "win32" });
    expect(here.say).toBe("ccdeck can't run its terminals as administrator. Run ccdeck --stop, start ccdeck without administrator rights (the desktop app, or ccdeck in a normal terminal), then run ccdeck tui again.");
    expect(open.adoptRefusal(answer(refused), "win32", true)).toBe(over.say);
    expect(open.adoptRefusal(answer(refused), "win32")).toBe(here.say);
  });

  it("reads SSH from the environment sshd sets", () => {
    expect(open.overSsh({ SSH_CONNECTION: "1.2.3.4 5 6.7.8.9 22" })).toBe(true);
    expect(open.overSsh({ SSH_CLIENT: "1.2.3.4 5 22" })).toBe(true);
    expect(open.overSsh({})).toBe(false);
  });

  function terminal() {
    const input = new PassThrough() as PassThrough & { isTTY: boolean; isRaw: boolean; setRawMode: (on: boolean) => void };
    input.isTTY = true; input.isRaw = false; input.setRawMode = (on: boolean) => { input.isRaw = on; };
    let written = "";
    const output = new Writable({ write(chunk, _e, done) { written += String(chunk); done(); } }) as Writable & { isTTY: boolean; columns: number; rows: number };
    output.isTTY = true; output.columns = 200; output.rows = 30;
    return { input, output, text: () => stripAnsi(written) };
  }
  const until = async (cond: () => boolean) => {
    const end = Date.now() + 5_000;
    while (!cond()) { if (Date.now() > end) throw new Error("timed out"); await new Promise(r => setTimeout(r, 10)); }
  };
  function noDeck(platform: string, identity: () => Promise<unknown>, env: Record<string, string> = {}) {
    const started = vi.fn();
    const source = {
      find: async () => null, silent: async () => [], ask: async () => ({ ok: false, status: 0, body: null, reason: "no_reply" }),
      localRoster: async () => ({ ok: false, reason: "no_cswap" }), rules: async () => null,
      startDeck: () => { started(); }, wait: (ms: number) => new Promise(r => setTimeout(r, ms)),
    };
    const seen: { state: Record<string, unknown> | null } = { state: null };
    const view = { ...realView, tuiFrame: (state: Record<string, unknown>, o: unknown) => { seen.state = state; return realView.tuiFrame(state, o); } };
    const term = terminal();
    const quiet = { json: false, say() {}, done: (_d: unknown, code = 0) => code, fail: (code: number) => code };
    const done = runTui({}, quiet, { input: term.input, output: term.output, source, tickMs: 20, unicode: true, g, platform, identity, env, view });
    return { term, started, seen, done };
  }

  it("on Windows, elevated, with no deck: says it cannot start one, and d starts none", async () => {
    const identity = vi.fn(async () => ({ user: ME, elevated: true }));
    const a = noDeck("win32", identity, { SSH_CONNECTION: "1 2 3 4" });
    await until(() => typeof a.seen.state?.startBlocked === "string");
    expect(a.seen.state?.startBlocked).toBe("ccdeck can't start its deck from an administrator SSH session. Start ccdeck on that PC (the desktop app, or ccdeck in a normal terminal), then run ccdeck tui again: it connects to the running deck.");
    a.term.input.write("d");
    await until(() => /administrator SSH session/.test(JSON.stringify((a.seen.state?.notice as { text?: string } | null) ?? "")));
    expect(a.started).not.toHaveBeenCalled();
    expect(identity).toHaveBeenCalledTimes(1);
    a.term.input.write("q");
    await a.done;
    expect(a.started).not.toHaveBeenCalled();
  });

  it("not over SSH, the same says it without the SSH words", async () => {
    const a = noDeck("win32", async () => ({ user: ME, elevated: true }));
    await until(() => typeof a.seen.state?.startBlocked === "string");
    expect(a.seen.state?.startBlocked).toBe("ccdeck can't start its deck as administrator. Start ccdeck without administrator rights (the desktop app, or ccdeck in a normal terminal), then run ccdeck tui again.");
    a.term.input.write("q");
    await a.done;
  });

  it("a normal Windows process, or a reading that fails, still starts a deck with d", async () => {
    for (const identity of [async () => ({ user: ME, elevated: false }), async () => { throw new Error("no whoami"); }]) {
      const a = noDeck("win32", identity);
      await new Promise(r => setTimeout(r, 100));
      expect(a.seen.state?.startBlocked ?? null).toBeNull();
      a.term.input.write("d");
      await until(() => a.started.mock.calls.length > 0);
      a.term.input.write("q");
      await a.done;
    }
  });

  it("never asks for the identity off Windows", async () => {
    const identity = vi.fn(async () => ({ user: ME, elevated: true }));
    const a = noDeck("linux", identity);
    await new Promise(r => setTimeout(r, 100));
    a.term.input.write("d");
    await until(() => a.started.mock.calls.length > 0);
    a.term.input.write("q");
    await a.done;
    expect(identity).not.toHaveBeenCalled();
  });
});
