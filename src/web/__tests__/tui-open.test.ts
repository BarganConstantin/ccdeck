// The decisions of `ccdeck tui`'s one open flow, the GUI's (tui-open.mjs).
import { describe, expect, it } from "vitest";
import { en } from "../i18n/en";

// @ts-expect-error — plain .mjs module, no types
const open = await import("../../server/tui-open.mjs");
// @ts-expect-error — plain .mjs module, no types
const { glyphs } = await import("../../server/term.mjs");
// @ts-expect-error — plain .mjs module, no types
const { textWidth } = await import("../../server/cli-lines.mjs");

const g = glyphs(true);
const ans = (body: unknown, status = 200) => ({ ok: status < 400, status, body });
const ID = "8f3a1c2d-0000-4000-8000-000000000000";

describe("the short lines", () => {
  // A notice is drawn as "  ✗  <text>" and keeps the row's last column free:
  // on a 45-column phone over SSH a short line has 44 cells with its mark.
  it("fit a 45-column screen, every one of them", () => {
    const shorts: string[] = [];
    for (const ssh of [true, false]) {
      const l = open.elevatedLines(ssh);
      shorts.push(l.refused.short, l.noDeck.short);
    }
    for (const platform of ["win32", "darwin", "linux"]) shorts.push(open.tmuxMissingShort(platform));
    shorts.push(open.openPlan(ans({ ok: false, target: { kind: "C", adoptable: false, label: "x" } }), { g, platform: "win32" }).short);
    shorts.push(open.openPlan(ans({ ok: false, target: { kind: "C", adoptable: false, label: "x" } }), { g, platform: "win32", provider: "codex" }).short);
    for (const s of shorts) {
      expect(typeof s).toBe("string");
      expect(textWidth(`  ✗  ${s}`), s).toBeLessThanOrEqual(44);
    }
  });
});

describe("openPlan", () => {
  it("names the switch when the deck's terminal routes are off (their 404 is a missing path's)", () => {
    const plan = open.openPlan(ans({ error: "not found" }, 404), { g });
    expect(plan.say).toMatch(/Command Panel/);
    expect(plan.say).toMatch(/Settings, under Experimental/);
    expect(plan.say).not.toMatch(/not found/);
  });
  it("finds a session live in a deck pane", () => {
    expect(open.openPlan(ans({ ok: true, ticket: "t", target: { kind: "A" } }), { g })).toEqual({ find: "agent" });
  });
  it("goes in with the ticket where the panes are the engine's (stream), whatever the target kind", () => {
    for (const kind of ["A", "D"]) {
      expect(open.openPlan(ans({ ok: true, ticket: "tk", target: { kind } }), { g, platform: "win32", stream: true })).toEqual({ ticket: "tk" });
    }
    // Not for an answer with no ticket, nor for one that is not ok.
    expect(open.openPlan(ans({ ok: true, target: { kind: "A" } }), { g, stream: true })).toEqual({ find: "agent" });
    expect(open.openPlan(ans({ ok: false, ticket: "tk", target: { kind: "C", label: "x" } }), { g, stream: true }).say).toMatch(/own terminal/);
    // What ended is reopened, not attached to, ticket or not.
    expect(open.openPlan(ans({ ok: true, ticket: "tk", target: { kind: "gone", adoptable: true } }), { g, stream: true })).toEqual({ adopt: true });
    // The tmux path ignores a ticket.
    expect(open.openPlan(ans({ ok: true, ticket: "tk", target: { kind: "D" } }), { g })).toEqual({ find: "attach" });
  });
  it("finds the attach wrapper of a Claude background session (D)", () => {
    expect(open.openPlan(ans({ ok: true, ticket: "t", target: { kind: "D" } }), { g })).toEqual({ find: "attach" });
  });
  it("adopts what ended, whether the route said ok (a frozen frame) or not", () => {
    const gone = { kind: "gone", adoptable: true };
    expect(open.openPlan(ans({ ok: false, target: gone }), { g })).toEqual({ adopt: true });
    expect(open.openPlan(ans({ ok: true, ticket: "t", target: gone }), { g })).toEqual({ adopt: true });
  });
  it("says the GUI's label when an ended session cannot be reopened", () => {
    const label = "This session has ended, and its project folder is no longer there to reopen it in.";
    expect(open.openPlan(ans({ ok: false, target: { kind: "gone", adoptable: false, label } }), { g })).toEqual({ say: label });
  });
  it("never adopts one running in another terminal (C), or in the person's own tmux (B)", () => {
    expect(open.openPlan(ans({ ok: false, target: { kind: "C", adoptable: false, label: "x" } }), { g }).say).toMatch(/own terminal/);
    expect(open.openPlan(ans({ ok: true, target: { kind: "B" } }), { g }).say).toMatch(/own tmux/);
  });
  it("on Windows says ccdeck reopens only the Claude sessions it started, never 'quit it there, then open it here'", () => {
    // The engine answers C for any id it did not start since the PC last
    // started: quitting elsewhere would not help.
    for (const stream of [true, false]) {
      for (const provider of ["claude", undefined] as const) {
        const plan = open.openPlan(ans({ ok: false, target: { kind: "C", adoptable: false, label: "x" } }), { g, platform: "win32", stream, provider });
        expect(plan.say).toBe("On Windows, ccdeck reopens only the Claude sessions it started since this PC last started. Resume this one in a terminal with claude --resume.");
        expect(plan.say).not.toMatch(/quit it there|not yet/i);
        expect(plan.short).toBe("Resume it with claude --resume.");
      }
    }
    // Linux and macOS keep theirs: there, quitting it elsewhere lets it be reopened here.
    expect(open.openPlan(ans({ ok: false, target: { kind: "C", adoptable: true, label: "x" } }), { g, platform: "linux", provider: "claude" }).say).toMatch(/quit it there, then open it here/);
  });
  it("on Windows an ended Claude console the deck started is adopted, like on Linux", () => {
    const gone = { kind: "gone", adoptable: true, label: "x" };
    for (const stream of [true, false]) {
      expect(open.openPlan(ans({ ok: false, target: gone }), { g, platform: "win32", stream, provider: "claude" })).toEqual({ adopt: true });
    }
  });
  it("on Windows says plainly that Codex cannot be reopened, whether it is C or ended", () => {
    const line = "ccdeck can't reopen Codex sessions on Windows yet.";
    for (const target of [{ kind: "C", adoptable: false, label: "x" }, { kind: "gone", adoptable: false, label: "x" }]) {
      const plan = open.openPlan(ans({ ok: false, target }), { g, platform: "win32", provider: "codex" });
      expect(plan).toEqual({ say: line, short: "No Codex reopen on Windows yet." });
    }
    // Elsewhere an ended Codex keeps the deck's own label.
    expect(open.openPlan(ans({ ok: false, target: { kind: "gone", adoptable: false, label: "L" } }), { g, platform: "linux", provider: "codex" })).toEqual({ say: "L" });
  });
  it("says the label of unsupported or uncertain, and the route's own error otherwise", () => {
    expect(open.openPlan(ans({ ok: false, target: { kind: "unsupported", label: "No tmux." } }), { g })).toEqual({ say: "No tmux." });
    expect(open.openPlan(ans({ ok: false, error: "Claude Code is not installed on this machine." }, 500), { g }))
      .toEqual({ say: "Claude Code is not installed on this machine." });
  });
});

describe("adoptRefusal on Windows codes", () => {
  it("says the engine's sentence for each refusal code", () => {
    const say = (code: string, error = "x") => open.adoptRefusal(ans({ ok: false, error, code }, 409), "win32");
    expect(say("codex-resume-off")).toBe("ccdeck can't reopen Codex sessions on Windows yet.");
    expect(say("not-launched-here")).toMatch(/^On Windows, ccdeck reopens only the Claude sessions it started since this PC last started\./);
    expect(say("record-never-seen")).toBe(say("not-launched-here"));
    expect(say("running-elsewhere")).toBe("Claude is running this session elsewhere. Quit it there, then try again.");
    // The desktop's sentences (board.stage.reopenNo.*), not the engine's.
    expect(say("may-be-running", "The engine's words.")).toBe(en["board.stage.reopenNo.mayRun"]);
    expect(say("no-session-host", "The engine's words.")).toBe(en["board.stage.reopenNo.noHost"]);
    expect(say("records-unreadable", "The engine's words.")).toBe(en["board.stage.reopenNo.unreadable"]);
    expect(say("running-elsewhere")).toBe(en["board.stage.reopenNo.elsewhere"]);
    // A code it does not know keeps the engine's own sentence.
    expect(say("record-never-seen-x", "The engine's words.")).toBe("The engine's words.");
  });

  it("has a line for a narrow status bar for every code it words, and none for the rest", () => {
    const short = (code: string) => open.adoptShort(ans({ ok: false, error: "x", code }, 409));
    // A 45-column TUI shows "  ✗  " and 39 more before it cuts the line.
    for (const code of ["codex-resume-off", "not-launched-here", "record-never-seen", "running-elsewhere", "may-be-running", "no-session-host", "records-unreadable"]) {
      const line = short(code);
      expect(line, code).toBeTruthy();
      expect(line!.length, `${code}: ${line}`).toBeLessThanOrEqual(39);
    }
    expect(short("may-be-running")).toMatch(/quit it there/);
    expect(short("folder-missing")).toBeNull();
    expect(short("elevated")).toBeNull();
    expect(open.adoptShort(ans({ ok: true }))).toBeNull();
  });
});

describe("adoptRefusal", () => {
  it("is empty when it went through", () => {
    expect(open.adoptRefusal(ans({ ok: true }))).toBe("");
  });
  it("names the folder problems and the 409 sentences", () => {
    expect(open.adoptRefusal(ans({ ok: false, code: "folder-missing" }, 409))).toBe("Project folder unavailable");
    expect(open.adoptRefusal(ans({ ok: false, error: "The saved session or its provider profile is unavailable. Open Session history again to refresh it." }, 409)))
      .toMatch(/provider profile is unavailable/);
  });
});

describe("findOpened", () => {
  const body = { sessions: [
    { name: "ccdeck-claude-aaaaaaaa", agent: "claude", sessionId: ID.toUpperCase(), dead: false },
    { name: "ccdeck-claude-bbbbbbbb", agent: "claude", sessionId: ID, dead: true },
    { name: "ccdeck-codex-cccccccc", agent: "codex", sessionId: ID, dead: false },
    { name: "ccdeck-att-8f3a1c2d", agent: "", kind: "attach", sessionId: "", dead: false },
  ] };
  it("matches the live session of the provider by id, case apart", () => {
    expect(open.findOpened(body, { sessionId: ID, provider: "claude" }, "agent")).toBe("ccdeck-claude-aaaaaaaa");
    expect(open.findOpened(body, { sessionId: ID, provider: "codex" }, "agent")).toBe("ccdeck-codex-cccccccc");
  });
  it("matches an attach wrapper by the name the deck derives", () => {
    expect(open.attNameOf(ID)).toBe("ccdeck-att-8f3a1c2d");
    expect(open.findOpened(body, { sessionId: ID, provider: "claude" }, "attach")).toBe("ccdeck-att-8f3a1c2d");
  });
  it("is null before it shows, and never a dead pane", () => {
    expect(open.findOpened({ sessions: [body.sessions[1]] }, { sessionId: ID, provider: "claude" }, "agent")).toBeNull();
    expect(open.findOpened(null, { sessionId: ID, provider: "claude" }, "attach")).toBeNull();
  });
});

describe("openedPane", () => {
  const ref = { sessionId: ID, provider: "claude" };
  // H2: after a /clear the pane's tag still names the session it started; the
  // deck reads which one its process holds now.
  it("finds a pane by the session its process holds now, whatever its tag says", () => {
    const body = { sessions: [{ name: "ccdeck-claude-11111111", agent: "claude", sessionId: "old-id", holds: ID, dead: false }] };
    expect(open.openedPane(body, ref, "agent")).toEqual({ name: "ccdeck-claude-11111111", dead: false });
    expect(open.findOpened(body, ref, "agent")).toBe("ccdeck-claude-11111111");
  });
  it("takes the pane that holds the session before one that only carries its tag", () => {
    const tagged = { name: "ccdeck-claude-11111111", agent: "claude", sessionId: ID, holds: "new-id", dead: false };
    const holder = { name: "ccdeck-claude-22222222", agent: "claude", sessionId: "other", holds: ID, dead: false };
    expect(open.openedPane({ sessions: [tagged, holder] }, ref, "agent")).toEqual({ name: "ccdeck-claude-22222222", dead: false });
  });
  // The conversation before a /clear: the deck answers with the pane that
  // still carries its tag (as it does for the desktop), so the TUI goes there
  // rather than waiting for a pane that will never hold it.
  it("falls back to the live pane tagged with the session when none holds it", () => {
    const tagged = { name: "ccdeck-claude-11111111", agent: "claude", sessionId: ID, holds: "new-id", dead: false };
    expect(open.openedPane({ sessions: [tagged] }, ref, "agent")).toEqual({ name: "ccdeck-claude-11111111", dead: false });
    expect(open.openedPane({ sessions: [{ ...tagged, dead: true }] }, ref, "agent")).toBeNull();
    expect(open.openedPane({ sessions: [{ ...tagged, agent: "codex" }] }, ref, "agent")).toBeNull();
  });
  // H1: a wrapper whose `claude attach` left at once is still listed, stopped.
  it("names a stopped pane rather than none, the newest of them, and a live one before any", () => {
    const wrapper = { name: "ccdeck-att-8f3a1c2d", agent: "", kind: "attach", sessionId: "", dead: true, created: 5 };
    expect(open.openedPane({ sessions: [wrapper] }, ref, "attach")).toEqual({ name: "ccdeck-att-8f3a1c2d", dead: true });
    expect(open.findOpened({ sessions: [wrapper] }, ref, "attach")).toBeNull();
    const two = { sessions: [
      { name: "ccdeck-claude-aaaaaaaa", agent: "claude", sessionId: ID, dead: true, created: 1 },
      { name: "ccdeck-claude-bbbbbbbb", agent: "claude", sessionId: ID, dead: true, created: 9 },
    ] };
    expect(open.openedPane(two, ref, "agent")).toEqual({ name: "ccdeck-claude-bbbbbbbb", dead: true });
    const live = { sessions: [...two.sessions, { name: "ccdeck-claude-cccccccc", agent: "claude", sessionId: ID, dead: false, created: 0 }] };
    expect(open.openedPane(live, ref, "agent")).toEqual({ name: "ccdeck-claude-cccccccc", dead: false });
  });
});

// After a reopen the TUI knows the panes the deck listed just before it. The
// one the reopen made is found by being new, even when its label or holds do
// not name the id the row asked for; a pane that stopped as it opened is
// named with its last line, never "No terminal showed up".
describe("openedPane for a background session's wrapper", () => {
  const ref = { sessionId: ID, provider: "claude" };
  it("finds the wrapper by the session it carries when its name is not the one derived from the id", () => {
    const wrapper = { name: "ccdeck-att-6d2e90b4", kind: "attach", agent: "", sessionId: ID, dead: false };
    expect(open.openedPane({ sessions: [wrapper] }, ref, "attach")).toEqual({ name: "ccdeck-att-6d2e90b4", dead: false });
  });
  it("still finds it by the derived name, and leaves another session's wrapper alone", () => {
    const named = { name: open.attNameOf(ID), kind: "attach", agent: "", sessionId: "", dead: false };
    expect(open.openedPane({ sessions: [named] }, ref, "attach")).toEqual({ name: open.attNameOf(ID), dead: false });
    const other = { name: "ccdeck-att-11111111", kind: "attach", agent: "", sessionId: "other", dead: false };
    expect(open.openedPane({ sessions: [other] }, ref, "attach")).toBeNull();
    // An agent pane carrying the id is not a wrapper.
    const agent = { name: "ccdeck-claude-22222222", kind: "claude", agent: "claude", sessionId: ID, dead: false };
    expect(open.openedPane({ sessions: [agent] }, ref, "attach")).toBeNull();
  });
});

describe("stopsAsItOpens", () => {
  const sleep = async () => {};
  it("says stopped at the first stopped reading, asking at once", async () => {
    const reads: boolean[] = [true];
    let asked = 0;
    expect(await open.stopsAsItOpens({ isDead: () => { asked++; return reads.shift() ?? false; }, sleep })).toBe(true);
    expect(asked).toBe(1);
  });
  it("keeps asking through the window and says running once it passed", async () => {
    let asked = 0;
    expect(await open.stopsAsItOpens({ isDead: () => { asked++; return false; }, sleep, windowMs: 1_000, everyMs: 250 })).toBe(false);
    expect(asked).toBe(5);
    asked = 0;
    expect(await open.stopsAsItOpens({ isDead: () => ++asked === 3, sleep, windowMs: 1_000, everyMs: 250 })).toBe(true);
    expect(asked).toBe(3);
  });
  it("stops asking once the terminal came back from the pane", async () => {
    let asked = 0;
    let back = false;
    const isDead = () => { asked++; back = true; return false; };
    expect(await open.stopsAsItOpens({ isDead, sleep, left: () => back })).toBe(false);
    expect(asked).toBe(1);
  });
  it("counts a reading that fails as running", async () => {
    expect(await open.stopsAsItOpens({ isDead: () => { throw new Error("no server"); }, sleep, windowMs: 0 })).toBe(false);
    expect(await open.stopsAsItOpens({ isDead: async () => { throw new Error("no server"); }, sleep, windowMs: 0 })).toBe(false);
  });
});

describe("openedPane after a reopen (before)", () => {
  const ref = { sessionId: ID, provider: "claude" };
  const old = { name: "ccdeck-claude-00000000", agent: "claude", sessionId: "other-id", dead: false, created: 1 };
  const before = new Set([old.name]);
  it("takes the new pane of the provider when no label or holds names the id", () => {
    const born = { name: "ccdeck-claude-bbbbbbbb", agent: "claude", sessionId: "relabelled-id", dead: false, created: 9 };
    expect(open.openedPane({ sessions: [old, born] }, ref, "agent", before)).toEqual({ name: born.name, dead: false });
    // without the list from before, nothing names it, as until now
    expect(open.openedPane({ sessions: [old, born] }, ref, "agent")).toBeNull();
  });
  it("knows a new pane by its name when its agent tag is missing, and never one of another provider", () => {
    const untagged = { name: "ccdeck-claude-cccccccc", agent: "", sessionId: "", dead: false, created: 9 };
    expect(open.openedPane({ sessions: [old, untagged] }, ref, "agent", before)).toEqual({ name: untagged.name, dead: false });
    const codex = { name: "ccdeck-codex-dddddddd", agent: "codex", sessionId: "x", dead: false, created: 9 };
    expect(open.openedPane({ sessions: [old, codex] }, ref, "agent", before)).toBeNull();
    const wrapper = { name: "ccdeck-att-eeeeeeee", agent: "", kind: "attach", sessionId: "", dead: false, created: 9 };
    expect(open.openedPane({ sessions: [old, wrapper] }, ref, "agent", before)).toBeNull();
  });
  it("still prefers the pane labelled with the id over any other new one", () => {
    const tagged = { name: "ccdeck-claude-aaaaaaaa", agent: "claude", sessionId: ID, dead: false, created: 5 };
    const other = { name: "ccdeck-claude-ffffffff", agent: "claude", sessionId: "else", dead: false, created: 9 };
    expect(open.openedPane({ sessions: [old, other, tagged] }, ref, "agent", before)).toEqual({ name: tagged.name, dead: false });
  });
  it("names a new pane that stopped as it opened, and never an earlier run's frame", () => {
    const earlier = { name: "ccdeck-claude-11111111", agent: "claude", sessionId: ID, dead: true, created: 1 };
    const was = new Set([old.name, earlier.name]);
    const bornDead = { name: "ccdeck-claude-22222222", agent: "claude", sessionId: "relabelled-id", dead: true, created: 9 };
    expect(open.openedPane({ sessions: [old, earlier, bornDead] }, ref, "agent", was)).toEqual({ name: bornDead.name, dead: true });
    expect(open.openedPane({ sessions: [old, earlier] }, ref, "agent", was)).toBeNull();
    const taggedDead = { name: "ccdeck-claude-33333333", agent: "claude", sessionId: ID, dead: true, created: 9 };
    expect(open.openedPane({ sessions: [earlier, bornDead, taggedDead] }, ref, "agent", was)).toEqual({ name: taggedDead.name, dead: true });
  });
  it("waitForPane passes it on: a new pane that died is said stopped after three readings", async () => {
    const bornDead = { name: "ccdeck-claude-22222222", agent: "claude", sessionId: "relabelled-id", dead: true, created: 9 };
    let n = 0;
    const r = await open.waitForPane({
      read: async () => { n++; return { sessions: [old, bornDead] }; },
      sleep: async () => {}, ref, via: "agent", tries: 40, before,
    });
    expect(r.pane).toEqual({ name: bornDead.name, dead: true });
    expect(n).toBe(3);
    expect(open.noPaneLine(r.pane, "No conversation found with session ID: x", { g })).toBe(`It stopped as it opened ${g.dash} No conversation found with session ID: x`);
  });
});

describe("waitForPane", () => {
  const ref = { sessionId: ID, provider: "claude" };
  const pane = (dead = false) => ({ name: "ccdeck-claude-aaaaaaaa", agent: "claude", sessionId: ID, dead });
  const run = async (readings: (object | null)[], opts: object = {}) => {
    let n = 0;
    const slept: number[] = [];
    const r = await open.waitForPane({
      read: async () => readings[Math.min(n++, readings.length - 1)],
      sleep: async (ms: number) => { slept.push(ms); }, ref, via: "agent", everyMs: 400, ...opts,
    });
    return { ...r, reads: n, slept };
  };
  // H3: a reopen starts the agent before its tmux session is listed.
  it("waits for a pane that shows late, within the window it is given", async () => {
    const late = [...Array(30).fill({ sessions: [] }), { sessions: [pane()] }];
    expect((await run(late, { tries: 20 })).pane).toBeNull();
    const r = await run(late, { tries: 40 });
    expect(r.pane).toEqual({ name: "ccdeck-claude-aaaaaaaa", dead: false });
    expect(r.reads).toBe(31);
    expect(r.slept.every(ms => ms === 400)).toBe(true);
  });
  it("stops at a pane read stopped three times in a row, and says so", async () => {
    const r = await run([{ sessions: [pane(true)] }], { tries: 20 });
    expect(r.pane).toEqual({ name: "ccdeck-claude-aaaaaaaa", dead: true });
    expect(r.reads).toBe(3);
  });
  it("goes on through readings that gave no list, and keeps the last body", async () => {
    const r = await run([null, null, { sessions: [] }], { tries: 4 });
    expect(r.pane).toBeNull();
    expect(r.body).toEqual({ sessions: [] });
  });
});

// What the wait tells apart: a list that never came, and a pane that read
// stopped and was then cleared away (an attach wrapper's close timer).
describe("waitForPane: answered and cleared away", () => {
  const ref = { sessionId: ID, provider: "claude" };
  const wrapper = (dead: boolean) => ({ name: "ccdeck-att-8f3a1c2d", agent: "", kind: "attach", sessionId: "", dead, created: 5 });
  const wait = (readings: (object | null)[], opts: object = {}) => {
    let n = 0;
    return open.waitForPane({ read: async () => readings[Math.min(n++, readings.length - 1)], sleep: async () => {}, ref, via: "attach", tries: 6, ...opts });
  };
  it("says the list never answered apart from a list without the pane", async () => {
    const none = await wait([null]);
    expect(none).toMatchObject({ pane: null, answered: false });
    expect(open.noPaneLine(none.pane, "", { g, listed: none.answered })).toBe(`The deck did not list its sessions ${g.dash} press Enter to try again.`);
    const empty = await wait([{ sessions: [] }]);
    expect(empty).toMatchObject({ pane: null, answered: true });
    expect(open.noPaneLine(empty.pane, "", { g, listed: empty.answered, what: "app (8f3a1c2d)" })).toMatch(/^No terminal showed up for app \(8f3a1c2d\)/);
  });
  it("says a wrapper that stopped and was cleared away stopped, with the line it took when it first read stopped", async () => {
    const taken: string[] = [];
    const r = await wait([{ sessions: [wrapper(true)] }, { sessions: [] }], {
      capture: async (p: { name: string }) => { taken.push(p.name); return "No session with that id"; },
    });
    expect(r.pane).toEqual({ name: "ccdeck-att-8f3a1c2d", dead: true });
    expect(r.said).toBe("No session with that id");
    expect(taken).toEqual(["ccdeck-att-8f3a1c2d"]);
    expect(open.noPaneLine(r.pane, r.said, { g })).toBe(`It stopped as it opened ${g.dash} No session with that id`);
  });
  it("takes the line once per pane, however often it reads stopped", async () => {
    let calls = 0;
    const r = await wait([{ sessions: [wrapper(true)] }], { capture: async () => { calls++; return "x"; } });
    expect(r.pane?.dead).toBe(true);
    expect(calls).toBe(1);
  });
});

describe("lastLine and noPaneLine", () => {
  it("takes the last line with words, its escapes and control characters out", () => {
    expect(open.lastLine("Welcome\n\x1b[31mError: not logged in\x1b[0m\r\n\n   \n")).toBe("Error: not logged in");
    expect(open.lastLine("")).toBe("");
    expect(open.lastLine("x".repeat(200), { max: 10, ellipsis: "..." })).toBe("xxxxxxx...");
    // the cut counts code points, so it keeps an emoji whole
    const cut = open.lastLine(`${"a".repeat(8)}\u{1F600}\u{1F600}\u{1F600}`, { max: 10, ellipsis: "\u2026" });
    expect(cut).toBe(`${"a".repeat(8)}\u{1F600}\u2026`);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut)).toBe(false);
  });
  it("names a stopped pane with its last line, and never sends anyone to look under Sessions", () => {
    expect(open.noPaneLine({ name: "x", dead: true }, "Error: not logged in", { g })).toBe(`It stopped as it opened ${g.dash} Error: not logged in`);
    expect(open.noPaneLine({ name: "x", dead: true }, "", { g })).toBe("It stopped as it opened.");
    const none = open.noPaneLine(null, "", { g });
    expect(none).toMatch(/No terminal showed up/);
    expect(none).not.toMatch(/look under Sessions|not in the list yet/);
  });
  it("names which session it was about, once the list has moved on", () => {
    const what = open.sessionWhat({ project: "", cwd: "/work/shop-api/", sessionId: ID });
    expect(what).toBe("shop-api (8f3a1c2d)");
    expect(open.noPaneLine(null, "", { g, what })).toBe(`No terminal showed up for shop-api (8f3a1c2d) ${g.dash} press Enter to try again.`);
    expect(open.sessionWhat({ project: "Shop", cwd: "C:\\work\\shop", sessionId: ID })).toBe("Shop (8f3a1c2d)");
    expect(open.sessionWhat({ project: "", cwd: "", sessionId: "" })).toBe("");
    expect(open.noPaneLine(null, "", { g, what: "" })).toBe(`No terminal showed up for it ${g.dash} press Enter to try again.`);
  });
});

describe("tmuxLine", () => {
  it("says no tmux only when the deck found none", () => {
    expect(open.tmuxLine({ reason: "missing" }, g, "linux")).toBe(open.tmuxMissingText("linux"));
    expect(open.tmuxLine({ reason: "missing", platform: "darwin" }, g, "linux")).toContain("brew install tmux");
    expect(open.tmuxLine({ reason: "no-server" }, g)).not.toMatch(/not available/);
    expect(open.tmuxLine({ reason: "tmux-failed" }, g)).not.toMatch(/not available/);
    expect(open.tmuxLine(null, g)).not.toMatch(/not available/);
  });
  it("says a list it cannot read apart from a tmux that has not started", () => {
    expect(open.tmuxLine({ reason: "unread" }, g)).toBe(`The deck cannot read its tmux sessions ${g.dash} try again.`);
    expect(open.tmuxLine({ reason: "no-server" }, g)).toMatch(/has not started yet/);
  });
});

describe("blindWhy", () => {
  it("says why nothing showed when the list named no tmux right after an open", () => {
    expect(open.blindWhy("unread")).toBe("the deck cannot read its tmux sessions");
    expect(open.blindWhy("no-server")).toBe("the deck lists no tmux, though it just opened one");
    expect(open.blindWhy("tmux-failed")).toBe("the deck's tmux did not answer");
    expect(open.blindWhy(undefined)).toBe("the deck lists no tmux");
    expect(open.noPaneLine(null, "", { g, what: "alpha (0b5f2a52)", why: open.blindWhy("no-server") }))
      .toBe(`No terminal showed up for alpha (0b5f2a52) ${g.dash} the deck lists no tmux, though it just opened one. Press Enter to try again.`);
  });
});

describe("tmux missing, said once", () => {
  it("openPlan says it for an unsupported target whose reason is missing, and not for too-old", () => {
    expect(open.openPlan(ans({ ok: false, target: { kind: "unsupported", reason: "missing", label: "The terminal runs on tmux, which is not installed on this machine." } }), { g })).toEqual({ say: open.tmuxMissingText(undefined), short: open.tmuxMissingShort(undefined) });
    expect(open.openPlan(ans({ ok: false, target: { kind: "unsupported", reason: "missing", label: "x" } }), { g, platform: "darwin" }).say).toContain("brew install tmux");
    expect(open.openPlan(ans({ ok: false, target: { kind: "unsupported", reason: "too-old", label: "needs 3.2" } }), { g })).toEqual({ say: "needs 3.2" });
  });
  it("adoptRefusal says it when the adopt error says tmux is not installed", () => {
    expect(open.adoptRefusal(ans({ ok: false, error: "tmux is not installed on this machine." }, 409), "darwin")).toBe(open.tmuxMissingText("darwin"));
  });

  it("names the tmux install by platform, and Windows the browser and the app (a deck there that has no engine)", () => {
    expect(open.tmuxMissingText("darwin")).toBe("tmux is needed to run sessions here. Install it (brew install tmux), or start sessions from the deck in your browser.");
    expect(open.tmuxMissingText("linux")).toBe("tmux is needed to run sessions here. Install it (apt install tmux, dnf install tmux or your package manager's), or start sessions from the deck in your browser.");
    expect(open.tmuxMissingText("win32")).toBe("The deck has no terminal engine here. Use the deck in your browser or the desktop app.");
    // Never the old words: Windows enters sessions through the engine, not tmux.
    for (const text of [open.tmuxMissingText("win32"), open.tmuxMissingShort("win32"), open.tmuxLine({ reason: "windows" }, g, "win32")]) expect(text).not.toMatch(/not on Windows|does not run on Windows|not yet/i);
    expect(open.tmuxMissingShort("darwin")).toBe("tmux is missing. brew install tmux");
    expect(open.tmuxMissingShort("linux")).toBe("tmux is missing. apt install tmux");
    expect(open.tmuxMissingShort("win32")).toBe("The deck has no terminal engine here.");
    for (const p of ["darwin", "linux", "win32"]) expect(open.tmuxMissingShort(p).length).toBeLessThanOrEqual(40);
    expect(open.adoptRefusal(ans({ ok: false, error: "Something else broke." }, 409))).toBe("Something else broke.");
  });
});

// A wrapper the deck's list never showed: found in tmux by the session it
// carries, whatever its name, or else the line says what is known.
describe("labelledPane", () => {
  const T = (rows: string[][]) => rows.map(r => r.join("\t")).join("\n") + "\n";
  it("finds a pane by the session it carries, whatever its name, a live one first", () => {
    const text = T([
      ["ccdeck-claude-11111111", "0", "11111111-aaaa", "claude"],
      ["att-other-name", "1", ID.toUpperCase(), "attach"],
      ["ccdeck-att-8f3a1c2d", "0", ID, "attach"],
    ]);
    expect(open.labelledPane(text, ID, "attach")).toEqual({ name: "ccdeck-att-8f3a1c2d", dead: false });
    expect(open.labelledPane(T([["att-other-name", "1", ID, "attach"]]), ID, "attach")).toEqual({ name: "att-other-name", dead: true });
  });
  it("keeps to the kind asked for, and finds nothing without the label", () => {
    expect(open.labelledPane(T([["ccdeck-claude-8f3a1c2d", "0", ID, "claude"]]), ID, "attach")).toBeNull();
    expect(open.labelledPane(T([["ccdeck-att-8f3a1c2d", "0", "", ""]]), ID, "attach")).toBeNull();
    expect(open.labelledPane("", ID)).toBeNull();
    expect(open.labelledPane(T([["x", "0", ID, "attach"]]), "")).toBeNull();
  });
});

describe("seekUnseen", () => {
  const row = (name: string, dead: string) => `${name}\t${dead}\t${ID}\tattach\n`;
  const never = () => { throw new Error("not asked"); };
  it("goes into a live wrapper found by its label, asking the deck nothing more", async () => {
    const r = await open.seekUnseen({ id: ID, look: () => ({ out: row("att-8f3a1c2d", "0") }), reopen: never, wait: never, capture: never });
    expect(r).toEqual({ pane: { name: "att-8f3a1c2d", dead: false }, said: null });
  });
  it("says what a stopped wrapper found by its label said", async () => {
    const r = await open.seekUnseen({ id: ID, look: () => ({ out: row("att-8f3a1c2d", "1") }), reopen: never, wait: never, capture: () => "The background service has no process for session 8f3a1c2d" });
    expect(r.pane).toEqual({ name: "att-8f3a1c2d", dead: true });
    expect(open.noPaneLine(r.pane, r.said, { g })).toBe(`It stopped as it opened ${g.dash} The background service has no process for session 8f3a1c2d`);
  });
  it("says the deck's tmux did not answer, with its own words", async () => {
    const r = await open.seekUnseen({ id: ID, look: () => ({ err: "open terminal failed: missing or unsuitable terminal\n" }), reopen: never, wait: never, capture: never });
    expect(r.why).toBe("the deck's tmux did not answer: open terminal failed: missing or unsuitable terminal");
    expect(open.noPaneLine(null, "", { g, what: "app (8f3a1c2d)", why: r.why })).toBe(`No terminal showed up for app (8f3a1c2d) ${g.dash} the deck's tmux did not answer: open terminal failed: missing or unsuitable terminal. Press Enter to try again.`);
  });
  it("takes tmux with no server as no sessions, and asks the deck once more", async () => {
    let asked = 0;
    const r = await open.seekUnseen({
      id: ID, look: () => ({ err: "no server running on /tmp/tmux-1000/ccdeck" }),
      reopen: () => { asked++; return { find: "attach" }; },
      wait: () => ({ pane: { name: "ccdeck-att-8f3a1c2d", dead: false }, said: null, body: { tmux: {} } }),
      capture: never,
    });
    expect(asked).toBe(1);
    expect(r.pane).toEqual({ name: "ccdeck-att-8f3a1c2d", dead: false });
  });
  it("says the deck's refusal when it now refuses", async () => {
    const r = await open.seekUnseen({ id: ID, look: () => ({ out: "" }), reopen: () => ({ say: "That session has ended." }), wait: never, capture: never });
    expect(r).toEqual({ say: "That session has ended." });
  });
  it("after a second open that still shows nothing, says so", async () => {
    let looks = 0;
    const r = await open.seekUnseen({ id: ID, look: () => { looks++; return { out: "" }; }, reopen: () => ({ find: "attach" }), wait: () => ({ pane: null }), capture: never });
    expect(looks).toBe(2);
    expect(r.why).toBe("the deck opened it twice and its tmux kept no terminal for it");
  });
  it("finds the second wrapper by its label after the second wait", async () => {
    let looks = 0;
    const r = await open.seekUnseen({ id: ID, look: () => (++looks === 2 ? { out: row("other", "1") } : { out: "" }), reopen: () => ({ find: "attach" }), wait: () => ({ pane: null }), capture: () => "Couldn't wake it" });
    expect(r).toEqual({ pane: { name: "other", dead: true }, said: "Couldn't wake it" });
  });
  it("a look or an open that throws is not a crash", async () => {
    const r = await open.seekUnseen({ id: ID, look: () => { throw new Error("spawn tmux ENOENT"); }, reopen: never, wait: never, capture: never });
    expect(r.why).toBe("the deck's tmux did not answer: spawn tmux ENOENT");
    const r2 = await open.seekUnseen({ id: ID, look: () => ({ out: "" }), reopen: () => { throw new Error("x"); }, wait: never, capture: never });
    expect(r2.why).toMatch(/kept no terminal/);
  });
});
