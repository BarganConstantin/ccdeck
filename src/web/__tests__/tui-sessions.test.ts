// `ccdeck tui`'s Sessions tab: the rows, the frames and the keys, all pure.
//
// The glyph set is pinned in every frame (`unicode` and `g` together), as
// cli-tui.test.ts does: a Windows CI runner reads ASCII, and a test that
// follows the environment would follow it there.
import { describe, expect, it } from "vitest";

// @ts-expect-error — plain .mjs module, no types
const view = await import("../../server/tui-view.mjs");
// @ts-expect-error — plain .mjs module, no types
const sess = await import("../../server/tui-sessions.mjs");
// @ts-expect-error — plain .mjs module, no types
const { clipStart, textWidth } = await import("../../server/cli-lines.mjs");
// @ts-expect-error — plain .mjs module, no types
const { glyphs, palette, stripAnsi } = await import("../../server/term.mjs");

type State = Record<string, any>;
const NOW = 1_800_000_000_000;
const U = glyphs(true);
const A = glyphs(false);
const MIN = 60_000;

const api = (id: string, provider: string, over: Record<string, unknown> = {}) => ({
  id, provider, cwd: `/work/${id}`, project: id, name: null, task: "do the thing", model: null, state: "idle",
  since: NOW - 5 * MIN, startedAt: NOW - 60 * MIN, lastEventAt: NOW - 5 * MIN, waiting: null, ...over,
});
const tmux = (name: string, agent: string, over: Record<string, unknown> = {}) => ({
  name, agent, sessionId: "", cwd: "/work/x", created: NOW - 60 * MIN, dead: false, attached: 0, ...over,
});
const CL = "ccdeck-claude-aaaaaaaa";
const CL2 = "ccdeck-claude-bbbbbbbb";
const CX = "ccdeck-codex-cccccccc";
const SH = "ccdeck-shell-dddddddd";

function deckState(over: State = {}): State {
  return {
    ...view.initialState(), deck: { port: 4317, version: "4.23.0" }, source: "deck", readAt: NOW - 2_000, platform: "linux",
    sessions: [
      api("s-wait", "claude", { project: "api-refactor", state: "waiting", since: NOW - 12 * MIN, lastEventAt: NOW - 12 * MIN }),
      api("s-work", "claude", { project: "web", state: "working", lastEventAt: NOW - 20_000, since: NOW - 20_000 }),
      api("s-codex", "codex", { project: "docs", state: "idle", lastEventAt: NOW - 3 * MIN }),
      api("s-own", "claude", { project: "elsewhere", state: "working", lastEventAt: NOW - 1_000, since: NOW - 1_000 }),
    ],
    deckSessions: {
      ok: true, platform: "linux", tmux: { path: "/usr/bin/tmux", socket: "/tmp/tmux-1000/ccdeck" },
      sessions: [
        tmux(CL, "claude", { sessionId: "s-wait" }),
        tmux(CL2, "claude", { sessionId: "s-work" }),
        tmux(CX, "codex", { sessionId: "s-codex", cwd: "/work/s-codex" }),
        tmux(SH, "shell", { cwd: "/home/me/notes" }),
      ],
    },
    shells: [{ name: SH, key: "k", cwd: "/home/me/notes", live: true, created: NOW - 2 * MIN }],
    shellNames: {},
    ...over,
  };
}

const frame = (s: State, columns = 80, rows = 24, unicode = true, profile = unicode ? "ansi16" : "none") =>
  view.tuiFrame(s, { columns, rows, tone: palette(profile), g: unicode ? U : A, unicode, now: NOW, profile });
const text = (lines: string[]) => lines.map(l => stripAnsi(l));
const press = (s: State, str: string | null, key: Record<string, unknown> = {}) =>
  view.tuiKey(s, str ?? "", key, { now: NOW, g: U });
const enter = { name: "return" };
const esc = { name: "escape" };
const down = { name: "down" };
const rowsOf = (s: State) => sess.sessionRows(s, NOW);

const NODECK = { ok: true, tmux: { path: "t", socket: "s" }, sessions: [] };

describe("the rows", () => {
  it("joins deck sessions to their API rows and lists the rest in their group, none greyed", () => {
    const rows = rowsOf(deckState());
    expect(rows.map((r: any) => [r.kind, r.project, r.state, r.section, Boolean(r.name)])).toEqual([
      ["Claude", "api-refactor", "waiting", "needs", true],
      ["Claude", "elsewhere", "working", "working", false],
      ["Claude", "web", "working", "working", true],
      ["Codex", "docs", "idle", "done", true],
      ["Terminal", "notes", "open", "terminals", true],
    ]);
    expect(rows[0].name).toBe(CL);
    expect(rows[0].age).toBe("12m");
    expect(rows.every((r: any) => !r.greyed && r.enterable)).toBe(true);
  });

  it("labels a row as the GUI does: the name, else the title, else the folder, else session", () => {
    const named = deckState({ sessions: [
      api("a", "claude", { name: "manager", project: "memory" }),
      api("b", "claude", { name: "ccdeck v4", project: "tmp", state: "working" }),
      api("c", "claude", { name: null, project: "scratchpad", state: "working" }),
      api("d", "claude", { name: null, project: null, cwd: null, state: "working" }),
    ], deckSessions: NODECK, shells: [] });
    const t = rowsOf(named).map((r: any) => r.title);
    expect(t).toEqual(expect.arrayContaining(["manager", "ccdeck v4", "scratchpad"]));
    // The folder stays on the row as `project`, and the task is not the label.
    expect(rowsOf(named).find((r: any) => r.title === "manager")).toMatchObject({ project: "memory", task: "do the thing" });
    expect(rowsOf(named).find((r: any) => r.id === "d").title).toBe("session");
  });

  it("calls a deck session with no row and no folder \"session\", not by its tmux name", () => {
    const bare = deckState({ sessions: [], shells: [], deckSessions: { ...NODECK, sessions: [
      { name: "ccdeck-claude-cccccccc", agent: "claude", cwd: "", created: NOW - 60_000 },
    ] } });
    const row = rowsOf(bare).find((r: any) => r.name === "ccdeck-claude-cccccccc");
    expect(row).toMatchObject({ title: "session", project: "ccdeck-claude-cccccccc" });
  });

  it("orders by the GUI: needs-you longest first, working newest first, done by turn end", () => {
    const s = deckState({
      sessions: [
        api("w1", "claude", { state: "waiting", since: NOW - 1 * MIN, lastEventAt: NOW - 1 * MIN }),
        api("w2", "claude", { state: "waiting", since: NOW - 9 * MIN, lastEventAt: NOW - 9 * MIN }),
        api("g1", "claude", { state: "waiting", since: NOW - 30 * MIN, lastEventAt: NOW - 30 * MIN }),
        api("i1", "claude", { state: "idle", since: NOW - 7 * MIN, lastEventAt: NOW - 7 * MIN }),
        api("i2", "claude", { state: "idle", since: NOW - 2 * MIN, lastEventAt: NOW - 2 * MIN }),
        api("k1", "claude", { state: "working", since: NOW - 8 * MIN }),
        api("k2", "claude", { state: "working", since: NOW - 3 * MIN }),
      ],
      deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: [tmux("ccdeck-claude-00000001", "claude", { sessionId: "w1" })] },
      shells: [],
    });
    expect(rowsOf(s).map((r: any) => r.project)).toEqual(["g1", "w2", "w1", "k2", "k1", "i2", "i1"]);
  });

  // After a /clear the pane goes on as a new session; its tag still names the
  // old one. The deck says which it holds now, and the row of that one gets
  // the pane, so Enter goes straight in.
  it("joins a pane to the session it holds now, not the one its tag names", () => {
    const s = deckState({
      sessions: [
        api("before-clear", "claude", { state: "idle", lastEventAt: NOW - 30 * MIN }),
        api("after-clear", "claude", { state: "working", since: NOW - 1 * MIN }),
      ],
      deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: [tmux(CL, "claude", { sessionId: "before-clear", holds: "after-clear" })] },
      shells: [],
    });
    const rows = rowsOf(s);
    const now = rows.find((r: any) => r.id === "after-clear");
    const old = rows.find((r: any) => r.id === "before-clear");
    expect(now?.name).toBe(CL);
    expect(now?.key).toBe("claude:after-clear");
    expect(old?.name ?? null).toBeNull();
  });

  it("places a session the deck's tmux does not hold by its rank, not greyed", () => {
    const s = deckState({
      sessions: [
        api("own", "claude", { state: "waiting", since: NOW - 4 * MIN }),
        api("bg", "claude", { state: "working", since: NOW - 1 * MIN }),
        api("fresh", "claude", { state: "idle", task: undefined }),
        api("fin", "claude", { state: "idle" }),
      ],
      deckSessions: NODECK, shells: [],
    });
    expect(rowsOf(s).map((r: any) => [r.project, r.section, r.name, r.greyed])).toEqual([
      ["own", "needs", null, false], ["bg", "working", null, false], ["fin", "done", null, false], ["fresh", "ready", null, false],
    ]);
  });

  it("puts ended sessions in Done, six finished in all (an idle one counts), and dead tmux sessions out", () => {
    const ended = Array.from({ length: 8 }, (_, i) => api(`e${i}`, "claude", { state: "ended", lastEventAt: NOW - (i + 1) * 100 * MIN, since: NOW - (i + 1) * 100 * MIN }));
    const s = deckState({
      sessions: [...ended, api("s-wait", "claude", { state: "idle" })],
      deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: [
        tmux(CL, "claude", { sessionId: "s-wait" }), tmux(CL2, "claude", { sessionId: "e0", dead: true }),
      ] },
      shells: [],
    });
    const rows = rowsOf({ ...s, foldOpen: true });
    expect(rows.filter((r: any) => r.ended).map((r: any) => r.id)).toEqual(["e0", "e1", "e2", "e3", "e4"]);
    expect(rows.every((r: any) => r.section === "done")).toBe(true);
    expect(rows.some((r: any) => r.name === CL2)).toBe(false);
  });

  it("matches an unlabelled Codex deck session by folder and the nearest start", () => {
    const s = deckState({
      sessions: [
        api("old", "codex", { cwd: "/work/p", project: "old", startedAt: NOW - 600 * MIN }),
        api("new", "codex", { cwd: "/work/p", project: "new", startedAt: NOW - 61 * MIN, state: "working" }),
        api("other", "codex", { cwd: "/elsewhere", project: "other", startedAt: NOW - 60 * MIN }),
      ],
      deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: [tmux(CX, "codex", { cwd: "/work/p", created: NOW - 60 * MIN })] },
      shells: [],
    });
    const rows = rowsOf(s);
    const mine = rows.find((r: any) => r.name === CX);
    expect(mine.project).toBe("new");
    expect(mine.state).toBe("working");
    expect(rows.filter((r: any) => !r.name).map((r: any) => r.project).sort()).toEqual(["old", "other"]);
  });

  it("names a terminal by its given name, else its folder, and a new session with no row yet as starting", () => {
    const named = deckState({ shellNames: { [SH]: "scratch" } });
    expect(rowsOf(named).find((r: any) => r.agent === "shell").title).toBe("scratch");
    const fresh = deckState({ sessions: [], deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: [tmux(CL, "claude", { cwd: "/w/fresh" })] }, shells: [] });
    expect(rowsOf(fresh)[0]).toMatchObject({ project: "fresh", state: "starting", section: "ready" });
  });

  it("calls other providers by their name", () => {
    const s = deckState({ sessions: [api("o", "opencode", { project: "oc" })], deckSessions: NODECK, shells: [] });
    expect(rowsOf(s)[0]).toMatchObject({ kind: "OpenCode", greyed: false });
  });
});

describe("the frames", () => {
  it("opens on the Sessions tab, first among the tabs", () => {
    expect(view.initialState().side).toBe("sessions");
    const top = text(frame(deckState(), 80, 24).lines)[0];
    expect(top.indexOf("Sessions")).toBeLessThan(top.indexOf("Claude"));
  });

  for (const [columns, rows] of [[45, 30], [80, 24], [45, 12], [40, 12], [120, 40]]) {
    for (const unicode of [true, false]) {
      for (const profile of ["truecolor", "ansi16", "none"]) {
        it(`draws inside ${columns}x${rows} (${unicode ? "unicode" : "ascii"}, ${profile}), tabs and keys intact`, () => {
          for (const extra of [{}, { sessSel: rowsOf(deckState()).at(-1).key }, { deckSessions: null }, { sessions: [], shells: [] }, { deckSessions: { reason: "missing", tmux: null, sessions: [] } }]) {
            const s = deckState({ lan: null, ...extra });
            const { lines } = frame(s, columns, rows, unicode, profile);
            expect(lines).toHaveLength(rows);
            lines.forEach((l: string) => expect(textWidth(l)).toBeLessThan(columns));
            const plain = text(lines);
            expect(plain[0]).toContain("Sessions");
            if (!unicode) for (const l of plain) expect(l).toMatch(/^[\x20-\x7e]*$/);
            if (profile === "none") for (const l of lines) expect(l).not.toContain("\x1b");
            expect(plain[rows - 1]).toContain("?");
          }
        });
      }
    }
  }

  it("keeps every tab on the title bar at 45 and 40 columns, with the Codex and Network tabs too", () => {
    const withAll = deckState({ codex: { profiles: [{ id: "x", email: "a@b.c", active: true }], revision: 1, live: null }, lan: { enabled: true, name: "me", pending: [{}, {}] } });
    for (const columns of [45, 40]) {
      const top = text(frame(withAll, columns, 30).lines)[0];
      for (const word of ["Sessions", "Claude", "Codex"]) expect(top).toContain(word);
      expect(top).toMatch(/Net/);
    }
  });

  it("draws the list in the GUI's sections at 45x30 and 80x24, with ages and glyphs", () => {
    const wide = text(frame(deckState(), 80, 24).lines);
    expect(wide.some(l => /Needs you 1/.test(l))).toBe(true);
    expect(wide.some(l => /› ✳ api-refactor +12m ⚠/.test(l))).toBe(true);
    expect(wide.some(l => /✳ elsewhere +now ●/.test(l))).toBe(true);
    const narrow = text(frame(deckState(), 45, 30).lines);
    for (const head of ["Needs you 1", "Working 2", "Done 1", "Terminals 1"]) expect(narrow.some(l => l.includes(head))).toBe(true);
    expect(narrow.some(l => /T notes/.test(l))).toBe(true);
    expect(narrow[0]).toContain("Sessions");
    expect(narrow.some(l => l.includes("Sessions 5"))).toBe(true);
    expect(text(frame(deckState(), 45, 30, true, "none").lines)[29]).toBe("  ↵ enter  n new  p pin  o history  ? help");
    // A terminal has no id to pin or hide.
    expect(text(frame(press(deckState(), "G").state, 45, 30, true, "none").lines)[29]).toBe("  ↵ enter  n new  o history  ? help  q quit");
  });

  it("elides the title first on a long line", () => {
    const s = deckState({ sessions: [api("s-wait", "claude", { project: "a-very-long-project-name-indeed-yes-and-more", state: "waiting" })] });
    const line = text(frame(s, 45, 30).lines).find(l => /⚠/.test(l))!;
    expect(line).toContain("…");
    expect(textWidth(line)).toBeLessThanOrEqual(45);
  });

  it("keeps the selected row on a short screen", () => {
    const many = Array.from({ length: 12 }, (_, i) => api(`p${i}`, "claude", { project: `proj${i}`, state: "working", since: NOW - (i + 1) * MIN, lastEventAt: NOW - (i + 1) * MIN }));
    const deckList = many.map((m, i) => tmux(`ccdeck-claude-0000000${i.toString(16)}`, "claude", { sessionId: m.id }));
    const s0 = deckState({ sessions: many, deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: deckList }, shells: [] });
    let s = s0;
    for (let i = 0; i < 9; i++) s = press(s, null, down).state;
    const first = frame(s, 45, 12);
    const shown = text(first.lines);
    expect(shown.some(l => l.includes("proj9"))).toBe(true);
    // The scroll kept by the app is the frame's own `top`.
    const again = frame({ ...s, top: first.top }, 45, 12);
    expect(text(again.lines).some(l => l.includes("proj9"))).toBe(true);
    expect(shown.join("\n")).toMatch(/of 13/);
  });

  it("says why the sessions could not be read, at a phone's width and in ASCII", () => {
    const old = (over: State = {}) => deckState({ deckSessions: null, sessionsTrouble: { status: 404, timeout: false, reason: null }, ...over });
    // The panel's text as one line: the reason wraps inside the box.
    const flat = (lines: string[]) => text(lines).map(l => l.replace(/[│|╭╮╰╯+]/g, " ").trim()).join(" ").replace(/\s+/g, " ");
    for (const [unicode, dash] of [[true, "—"], [false, "-"]] as const) {
      const said = flat(frame(old(), 80, 24, unicode).lines);
      expect(said).toContain(`This deck is v4.23.0, older than the Sessions list ${dash} it needs ${sess.SESSIONS_SINCE} or newer.`);
      expect(said).toContain("Check for updates");
      expect(said).not.toContain("Reading sessions");
    }
    // A phone over SSH: every word there, wrapped, none past the panel.
    const narrow = frame(old(), 45, 24);
    expect(flat(narrow.lines)).toContain("the list follows by itself.");
    for (const l of narrow.lines) expect(textWidth(stripAnsi(l))).toBeLessThanOrEqual(45);
    expect(flat(frame(old({ deck: { port: 4317, version: null } })).lines)).toContain("This deck is older than the Sessions list");
    // The desktop app's deck checks for no update itself: u is not the way there.
    const app = flat(frame(old({ update: { checkDisabled: true } } as State)).lines);
    expect(app).toContain("Update the desktop app (Check for updates in its menu)");
    expect(app).not.toContain("u here");
    expect(flat(frame(old()).lines)).toContain("u here");

    const lines = (t: State) => flat(frame(deckState({ deckSessions: null, sessionsTrouble: t })).lines);
    expect(lines({ status: 0, timeout: true, reason: null })).toContain("The deck did not list its sessions in time — asking again.");
    expect(lines({ status: 403, timeout: false, reason: "tmux tui talks only here." })).toContain("could not list its sessions — tmux tui talks only here. Asking again.");
    expect(lines({ status: 500, timeout: false, reason: null })).toContain("could not list its sessions — it answered 500. Asking again.");
  });

  it("keeps the last list a failed read left, with why above it, and calls a failed tmux no empty list", () => {
    const kept = text(frame(deckState({ sessionsTrouble: { status: 0, timeout: true, reason: null } })).lines).join("\n");
    expect(kept).toContain("did not list its sessions in time");
    expect(kept).toContain("api-refactor");
    const failed = text(frame(deckState({ sessions: [], shells: [], deckSessions: { ok: true, reason: "tmux-failed", tmux: null, sessions: [] } })).lines).join("\n");
    expect(failed).toContain("The deck's tmux did not answer — asking again.");
    expect(failed).not.toContain("No sessions yet");
  });

  it("says what is missing instead of an empty list", () => {
    expect(text(frame(deckState({ deckSessions: null })).lines).join("\n")).toContain("Reading sessions…");
    expect(text(frame(deckState({ sessions: [], shells: [], deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: [] } })).lines).join("\n")).toContain("No sessions yet — n starts one.");
    const miss = text(frame(deckState({ deckSessions: { ok: true, reason: "missing", tmux: null, sessions: [] } })).lines).join("\n");
    expect(miss).toContain("tmux is needed to run sessions here.");
    expect(miss).toContain("apt install tmux");
    expect(text(frame(deckState({ deckSessions: { ok: true, reason: "too-old", tmux: null, sessions: [] } })).lines).join("\n")).toContain("The tmux here is too old to enter.");
    expect(text(frame(deckState({ deck: null })).lines).join("\n")).toContain("d starts one");
  });

  it("says the app's note and the confirmation on the line above the keys", () => {
    expect(text(frame(deckState({ sessionsNote: "That session has ended." })).lines).join("\n")).toContain("That session has ended.");
    const asked = press(deckState(), "x").state;
    const line = text(frame(asked, 80, 24).lines)[22];
    expect(line).toContain("End Claude · api-refactor? y ends it, any other key keeps it.");
    expect(text(frame(asked, 45, 30).lines)[28]).toMatch(/End Claude · .*y/);
    expect(text(frame(asked, 45, 30, true, "none").lines)[29]).toBe("  y end it  esc keep");
  });

  it("shows the help for sessions", () => {
    const help = text(frame(press(deckState(), "?").state, 80, 24).lines).join("\n");
    expect(help).toContain("go into the session");
    expect(help).toContain("ctrl+q");
    expect(help).toContain("f1");
  });

  // 4.24.3: the help on a short screen, the boxes inside the frame, one footer
  // drop order, the version at 45 columns.
  describe("4.24.3 polish", () => {
    const helpOpen = () => press(deckState(), "?").state;
    /** The help's frame as the app paints it: the scroll limit handed back. */
    const helpFrame = (s: State, columns: number, rows: number, unicode = true, profile = "ansi16") => {
      const f = frame(s, columns, rows, unicode, profile);
      return { f, s: { ...s, helpMax: f.helpMax } };
    };
    const doubled = /╭╭|╮╮|╰╰|╯╯|││|\+\+-|-\+\+|\|\|/;

    it("keeps q quit on screen in the help at 40x20, 40x12 and 45x12, the rest scrolling by whole keys", () => {
      for (const [columns, rows] of [[40, 20], [40, 12], [45, 12]]) {
        for (const unicode of [true, false]) {
          let { f, s } = helpFrame(helpOpen(), columns, rows, unicode);
          expect(f.helpMax).toBeGreaterThan(0);
          const plain = () => text(f.lines);
          expect(plain().some(l => /\bq +quit\b/.test(l))).toBe(true);
          expect(plain().join("\n")).toMatch(unicode ? /↓ more/ : /down more/);
          // Down walks to the last key; q stays, and the arrows never close it.
          for (let i = 0; i < 20; i++) {
            s = press(s, null, down).state;
            expect(s.help).toBe(true);
            ({ f, s } = helpFrame(s, columns, rows, unicode));
            expect(plain().some(l => /\bq +quit\b/.test(l))).toBe(true);
          }
          expect(s.helpAt).toBe(f.helpMax);
          expect(plain().some(l => /ctrl\+l +draw the screen/.test(l))).toBe(true);
          expect(plain().join("\n")).toMatch(unicode ? /↑ more/ : /up more/);
          // Any other key closes it, and the next ? opens it at the top.
          const closed = press(s, "x").state;
          expect(closed.help).toBe(false);
          expect(press(closed, "?").state.helpAt).toBe(0);
        }
      }
    });

    it("keeps the Accounts help whole at 80x24, the legend and the closing sentence too", () => {
      const s = press({ ...deckState(), side: "claude" }, "?").state;
      for (const unicode of [true, false]) {
        const f = frame(s, 80, 24, unicode);
        expect(f.helpMax).toBe(0);
        const flat = text(f.lines).map(l => l.replace(/^[│|]\s?|\s?[│|]\s*$/g, "").trim()).join(" ").replace(/\s+/g, " ");
        expect(flat).toMatch(/\bq +quit\b/);
        expect(flat).toContain("in use");
        expect(flat).toContain("Every running Claude session uses the new account from its next message.");
      }
    });

    it("fits the whole help at 45x30 and 80x24 without scrolling, q quit last among the keys", () => {
      for (const [columns, rows] of [[45, 30], [80, 24]]) {
        const { f } = helpFrame(helpOpen(), columns, rows);
        expect(f.helpMax).toBe(0);
        const plain = text(f.lines);
        expect(plain.some(l => /\bq +quit\b/.test(l))).toBe(true);
        expect(plain.join("\n")).toContain("any key closes");
        expect(plain.join("\n")).not.toMatch(/more · any key/);
      }
      // Arrows close it when nothing scrolls, as any key does.
      const s = { ...helpOpen(), helpMax: 0 };
      expect(press(s, null, down).state.help).toBe(false);
    });

    it("draws the help and the pickers inside the frame: no doubled corners or borders at any size", () => {
      for (const [columns, rows] of [[45, 30], [40, 20], [40, 12], [45, 12], [80, 24], [120, 40]]) {
        for (const unicode of [true, false]) {
          for (const s of [helpOpen(), press(deckState(), "n").state]) {
            const plain = text(frame(s, columns, rows, unicode, "none").lines);
            for (const l of plain) expect(l).not.toMatch(doubled);
            // The box sits inside the frame, or takes its whole place: the
            // title bar and the footer stay, one frame border on each row.
            expect(plain[0]).toContain("ccdeck");
            expect(plain[1]).toMatch(unicode ? /^╭─ (Sessions|Keys)/ : /^\+- (Sessions|Keys)/);
            expect(plain[rows - 3]).toMatch(unicode ? /^╰─.*╯\s*$/ : /^\+-.*\+\s*$/);
            for (const l of plain.slice(2, rows - 3)) expect(l).toMatch(unicode ? /^[│├╭╰].*[│┤╮╯]\s*$/ : /^[|+].*[|+]\s*$/);
          }
        }
      }
    });

    it("offers the same footer keys with colours and without, at every width, within the width", () => {
      const keysOf = (l: string) => [...l.matchAll(/(?:^|\s)(\S+) +(new|pin|unpin|hide|show|enter|open|history|end|help|keys|quit|tabs|move|switch|actions|best|add|share|refresh)\b/g)].map(m => `${m[1]} ${m[2]}`);
      const states = [deckState(), deckState({ sessSel: rowsOf(deckState()).at(-1).key }), { ...deckState(), side: "claude" }];
      for (const s of states) {
        for (let columns = 36; columns <= 120; columns++) {
          for (const unicode of [true, false]) {
            const coloured = text(frame(s, columns, 30, unicode, "ansi16").lines)[29];
            const plain = text(frame(s, columns, 30, unicode, "none").lines)[29];
            expect(keysOf(coloured)).toEqual(keysOf(plain));
            if (keysOf(plain).length > 2) expect(textWidth(coloured)).toBeLessThanOrEqual(columns);
          }
        }
      }
      // 40 and 45 columns keep n new with colours, as without them.
      for (const columns of [40, 45]) {
        expect(text(frame(deckState(), columns, 30, true, "ansi16").lines)[29]).toMatch(/\bn +new\b/);
        expect(text(frame(deckState(), columns, 30, true, "none").lines)[29]).toMatch(/\bn new\b/);
      }
    });

    it("names the version on the title bar at 45 columns with four tabs, and live where it fits", () => {
      const four = deckState({ codex: { profiles: [{ id: "x", email: "a@b.c", active: true }], revision: 1, live: null }, lan: { enabled: true, name: "me", pending: [] } });
      for (const profile of ["ansi16", "none"]) {
        for (const unicode of [true, false]) {
          const top = text(frame(four, 45, 30, unicode, profile).lines)[0];
          expect(top).toContain("ccdeck 4.23.0");
          for (const word of ["Sessions", "Claude", "Codex", "Net"]) expect(top).toContain(word);
          expect(textWidth(top)).toBeLessThan(45);
          const two = text(frame(deckState({ lan: null }), 45, 30, unicode, profile).lines)[0];
          expect(two).toContain("ccdeck 4.23.0");
          expect(two).toMatch(unicode ? /● live\s*$/ : /\* live\s*$/);
          expect(textWidth(two)).toBeLessThan(45);
        }
      }
      // Wide, the whole right side as before.
      expect(text(frame(four, 80, 24).lines)[0]).toMatch(/Network .*● live · deck 4317/);
    });
  });
});

describe("the keys", () => {
  it("moves with the arrows and j k, by the row's key", () => {
    let s = deckState();
    const rows = rowsOf(s);
    s = press(s, "j").state;
    expect(s.sessSel).toBe(rows[1].key);
    s = press(s, null, down).state;
    expect(s.sessSel).toBe(rows[2].key);
    s = press(s, "k").state;
    expect(s.sessSel).toBe(rows[1].key);
    s = press(s, "G").state;
    expect(s.sessSel).toBe(rows.at(-1).key);
    s = press(s, "j").state;
    expect(s.sessSel).toBe(rows[0].key);
    expect(press(s, "g").state.sessSel).toBe(rows[0].key);
    expect(press(s, null, { name: "up" }).state.sessSel).toBe(rows.at(-1).key);
  });

  it("enter goes into a row, with what the open flow needs", () => {
    const { effect } = press(deckState(), null, enter);
    expect(effect).toEqual({ type: "session-enter", name: CL, kind: "Claude", project: "api-refactor", sessionId: "s-wait", provider: "claude", cwd: "/work/s-wait", writes: [] });
    let s = press(deckState(), "G").state;
    expect(press(s, null, enter).effect).toMatchObject({ type: "session-enter", name: SH, kind: "Terminal", project: "notes" });
  });

  it("enter on a session the deck's tmux does not hold still tries, and x says why not", () => {
    const s = press(deckState(), "j").state;
    expect(rowsOf(s)[1].name).toBeNull();
    expect(press(s, null, enter).effect).toMatchObject({ type: "session-enter", name: null, sessionId: "s-own" });
    const r = press(s, "x");
    expect(r.effect).toBeNull();
    expect(r.state.sessEnd).toBeFalsy();
    expect(r.state.notice.text).toBe("Not in the deck's tmux — ccdeck didn't start it.");
  });

  it("on a Windows host enter, n and x work as everywhere: the same effects, never a line about Windows", () => {
    const s = deckState({ platform: "win32", stream: true });
    const enterRow = press(s, null, enter);
    expect(enterRow.effect).toMatchObject({ type: "session-enter", name: CL, sessionId: "s-wait", provider: "claude" });
    expect(enterRow.state.notice).toBeFalsy();
    const n = press(s, "n");
    expect(n.effect).toBeNull();
    expect(n.state.sessPick).toMatchObject({ step: "kind" });
    expect(n.state.notice).toBeFalsy();
    // x on a plain terminal asks, and y ends it.
    const shellRow = rowsOf(s).findIndex((r: any) => r.name === SH);
    let at = s;
    for (let i = 0; i < shellRow; i++) at = press(at, "j").state;
    const x = press(at, "x");
    expect(x.state.sessEnd).toMatchObject({ name: SH, agent: "shell" });
    expect(press(x.state, "y").effect).toEqual({ type: "session-end", name: SH, agent: "shell" });
    expect(text(frame(s).lines).join("\n")).toContain("api-refactor");
  });

  it("on Windows an agent row has no tmux name, and x asks to end it by its session", () => {
    const s = deckState({ platform: "win32", stream: true, deckSessions: { ok: true, platform: "win32", tmux: null, reason: "windows", sessions: [] }, shells: [] });
    const r = press(s, "x");
    expect(r.state.sessEnd).toMatchObject({ name: null, agent: "claude", id: "s-wait" });
    expect(r.state.notice).toBeFalsy();
    expect(press(r.state, "y").effect).toEqual({ type: "session-end", name: null, agent: "claude", sessionId: "s-wait" });
    // A row with no id yet has nothing to end by.
    const bare = deckState({ platform: "win32", stream: true, sessions: [], deckSessions: { ok: true, platform: "win32", tmux: null, sessions: [] }, shells: [] });
    expect(press(bare, "x").effect).toBeNull();
    expect(press(bare, "x").state.sessEnd).toBeFalsy();
    // Off Windows nothing changes: a row outside the deck's tmux still says so.
    expect(press(press(deckState(), "j").state, "x").state.notice.text).toBe("Not in the deck's tmux — ccdeck didn't start it.");
    // A named row off Windows asks as before, with no session id for the tmux route.
    const named = press(deckState(), "x");
    expect(press(named.state, "y").effect).toEqual({ type: "session-end", name: CL, agent: "claude" });
    // A row with an id and no name still opens by its session.
    expect(press(s, null, enter).effect).toMatchObject({ type: "session-enter", name: null, sessionId: "s-wait" });
  });

  it("n without tmux says so", () => {
    const r = press(deckState({ deckSessions: { ok: true, reason: "missing", tmux: null, sessions: [] } }), "n");
    expect(r.state.sessPick).toBeFalsy();
    expect(r.state.notice.text).toBe("tmux is needed to run sessions here. Install it (apt install tmux, dnf install tmux or your package manager's), or start sessions from the deck in your browser.");
    expect(r.state.notice.short).toBe("tmux is missing. apt install tmux");
  });

  it("n without tmux names the install by platform, and a too-old tmux keeps its own line", () => {
    const miss = (platform: string) => press(deckState({ platform, deckSessions: { ok: true, reason: "missing", tmux: null, sessions: [] } }), "n").state.notice;
    expect(miss("darwin").text).toContain("brew install tmux");
    expect(miss("darwin").short).toBe("tmux is missing. brew install tmux");
    expect(miss("linux").text).toContain("apt install tmux");
    // A Windows deck that says it has no engine names the browser and the app, never tmux or "not yet".
    const win = press(deckState({ platform: "win32", deckSessions: { ok: true, reason: "missing", tmux: null, sessions: [] } }), "n").state.notice;
    expect(win.text).toBe("The deck has no terminal engine here. Use the deck in your browser or the desktop app.");
    const old = press(deckState({ deckSessions: { ok: true, reason: "too-old", tmux: null, sessions: [] } }), "n").state.notice;
    expect(old.text).toBe("Starting sessions needs tmux — this one is too old.");
  });

  it("the list line wraps whole at 45 columns and names the install by platform", () => {
    const at = (platform: string, width: number) => text(frame(deckState({ platform, deckSessions: { ok: true, reason: "missing", tmux: null, sessions: [] } }), width).lines);
    for (const width of [45, 80]) {
      for (const l of at("darwin", width)) expect(textWidth(l)).toBeLessThanOrEqual(width);
    }
    expect(at("darwin", 80).join("\n")).toContain("brew install tmux");
    expect(at("linux", 45).join("\n")).toContain("apt install tmux");
    expect(at("linux", 45).join("\n")).toContain("tmux is missing.");
  });

  it("x asks, y ends it, any other key keeps it", () => {
    const asked = press(deckState(), "x");
    expect(asked.state.sessEnd).toEqual({ name: CL, agent: "claude", kind: "Claude", project: "api-refactor" });
    expect(asked.effect).toBeNull();
    const yes = press(asked.state, "y");
    expect(yes.effect).toEqual({ type: "session-end", name: CL, agent: "claude" });
    expect(yes.state.sessEnd).toBeNull();
    for (const k of [["n", {}], [null, esc], ["Y", {}], [null, enter], ["q", {}]] as const) {
      const no = press(asked.state, k[0] as any, k[1] as any);
      expect(no.effect).toBeNull();
      expect(no.state.sessEnd).toBeNull();
    }
    const shell = press(press(deckState(), "G").state, "x").state;
    expect(press(shell, "y").effect).toEqual({ type: "session-end", name: SH, agent: "shell" });
  });

  it("n opens the picker: the kind, then the folder with recents first, then a typed folder", () => {
    let r = press(deckState(), "n");
    expect(r.state.sessPick.step).toBe("kind");
    expect(r.effect).toBeNull();
    const kinds = text(frame(r.state, 80, 24).lines).join("\n");
    for (const w of ["New session", "Claude", "Codex", "Terminal"]) expect(kinds).toContain(w);
    r = press(r.state, "j");
    r = press(r.state, null, enter);
    expect(r.effect).toEqual({ type: "session-folders" });
    expect(r.state.sessPick).toMatchObject({ step: "folder", agent: "codex", at: 0 });
    const s = { ...r.state, folders: [{ cwd: "/work/s-codex", name: "docs" }, { cwd: "/projects/zeta", name: "zeta" }] };
    const choices = sess.folderChoices(s);
    // Recents: sessions by lastEventAt desc (s-own first), then terminal folders; deduped; the deck's projects after.
    expect(choices.map((c: any) => c.cwd ?? "type")).toEqual([
      "/work/s-own", "/work/s-work", "/work/s-codex", "/work/s-wait", "/home/me/notes", "/projects/zeta", "type",
    ]);
    const picked = press(press(s, "j").state, null, enter);
    expect(picked.effect).toEqual({ type: "session-start", agent: "codex", cwd: "/work/s-work" });
    expect(picked.state.sessPick).toBeNull();
  });

  it("the selection stays on its folder when the deck's folders fill in after the picker opened", () => {
    // A fresh deck: no session and no terminal, so the folder step offers only
    // "Type a folder…" until the deck's projects arrive. G then Enter, with the
    // projects landing in between, must not start in the first project.
    const fresh = deckState({ sessions: [], shells: [], deckSessions: { ok: true, platform: "linux", tmux: null, reason: "no-server", sessions: [] } });
    let r = press(fresh, "n");
    r = press(r.state, null, enter);
    r = press(r.state, "G");
    const filled = { ...r.state, folders: [{ cwd: "/home/me/.codex", name: ".codex" }, { cwd: "/srv/app", name: "app" }] };
    const lines = text(frame(filled, 80, 24).lines).join("\n");
    expect(lines).toMatch(/› Type a folder/);
    expect(lines).not.toMatch(/› \.codex/);
    const next = press(filled, null, enter);
    expect(next.effect).toBeNull();
    expect(next.state.sessPick.step).toBe("type");
  });

  it("the selection stays on its folder when the recent folders reorder, and holds its place once that folder is gone", () => {
    let r = press(deckState(), "n");
    r = press(r.state, null, enter);
    r = press(r.state, "j");
    expect(sess.folderChoices(r.state)[1].cwd).toBe("/work/s-work");
    // s-codex works now: it moves to the top and the rows below it shift down.
    const moved = { ...r.state, sessions: r.state.sessions.map((x: any) => (x.id === "s-codex" ? { ...x, lastEventAt: NOW } : x)) };
    expect(sess.folderChoices(moved).map((c: any) => c.cwd).slice(0, 3)).toEqual(["/work/s-codex", "/work/s-own", "/work/s-work"]);
    expect(text(frame(moved, 80, 24).lines).join("\n")).toMatch(/› web/);
    expect(press(moved, null, enter).effect).toEqual({ type: "session-start", agent: "claude", cwd: "/work/s-work" });
    // Moving goes on from where the selection is now.
    expect(press(press(moved, "j").state, null, enter).effect).toEqual({ type: "session-start", agent: "claude", cwd: "/work/s-wait" });
    // The folder left the list: the selection keeps its place.
    const gone = { ...r.state, sessions: r.state.sessions.filter((x: any) => x.id !== "s-work") };
    const at = sess.folderChoices(gone)[1].cwd;
    expect(press(gone, null, enter).effect).toEqual({ type: "session-start", agent: "claude", cwd: at });
  });

  it("caps the recents at eight", () => {
    const many = Array.from({ length: 14 }, (_, i) => api(`p${i}`, "claude", { cwd: `/r/${i}`, lastEventAt: NOW - i }));
    const c = sess.folderChoices(deckState({ sessions: many, shells: [], folders: [{ cwd: "/r/99", name: "x" }] }));
    expect(c).toHaveLength(8 + 1 + 1);
  });

  it("a Terminal in a recent folder starts a shell there", () => {
    let r = press(deckState(), "n");
    r = press(r.state, "G");
    r = press(r.state, null, enter);
    expect(r.state.sessPick.agent).toBe("shell");
    expect(press(r.state, null, enter).effect).toEqual({ type: "session-start", agent: "shell", cwd: "/work/s-own" });
  });

  it("types a folder: letters go to the input, not to the global keys; enter accepts; esc goes back", () => {
    let r = press(deckState(), "n");
    r = press(r.state, null, enter);
    r = press(r.state, "G");
    r = press(r.state, null, enter);
    expect(r.state.sessPick.step).toBe("type");
    expect(view.takesText(r.state)).toBe(true);
    for (const ch of "q?x/tmp/a b") r = press(r.state, ch);
    expect(r.state.sessPick.text).toBe("q?x/tmp/a b");
    expect(r.state.help).toBe(false);
    expect(r.effect).toBeNull();
    expect(text(frame(r.state, 45, 30).lines).join("\n")).toContain("> q?x/tmp/a b");
    r = press(r.state, null, { name: "backspace" });
    expect(r.state.sessPick.text).toBe("q?x/tmp/a ");
    r = press(r.state, null, { name: "u", ctrl: true });
    expect(r.state.sessPick.text).toBe("");
    expect(press(r.state, null, enter).effect).toBeNull();
    expect(press(r.state, null, enter).state.sessPick.step).toBe("type");
    r = press(r.state, "/srv/app");
    const done = press(r.state, null, enter);
    expect(done.effect).toEqual({ type: "session-start", agent: "claude", cwd: "/srv/app" });
    expect(done.state.sessPick).toBeNull();
    const back = press(r.state, null, esc);
    expect(back.state.sessPick).toMatchObject({ step: "folder" });
    expect(back.effect).toBeNull();
  });

  it("esc closes the picker at the kind step and at the folder step", () => {
    const kind = press(deckState(), "n").state;
    expect(press(kind, null, esc)).toEqual({ state: { ...kind, sessPick: null }, effect: null });
    const folder = press(kind, null, enter).state;
    const closed = press(folder, null, esc);
    expect(closed.state.sessPick).toBeNull();
    expect(closed.effect).toBeNull();
  });

  it("the global keys keep working beside the list", () => {
    const s = deckState({ lan: null });
    expect(press(s, "q").effect).toEqual({ type: "quit" });
    expect(press(s, null, esc).effect).toBeNull();
    expect(press(s, null, { name: "c", ctrl: true }).effect).toEqual({ type: "quit" });
    expect(press(s, "?").state.help).toBe(true);
    expect(press(s, null, { name: "right" }).state.side).toBe("claude");
    expect(press(press(s, null, { name: "right" }).state, null, { name: "left" }).state.side).toBe("sessions");
    expect(press(s, "c").state.side).toBe("claude");
    expect(press(s, "r").effect).toEqual({ type: "refresh" });
    // An account's key does nothing on this tab.
    expect(press(s, "+")).toEqual({ state: s, effect: null });
    // ctrl+c quits from the picker too.
    expect(press(press(s, "n").state, null, { name: "c", ctrl: true }).effect).toEqual({ type: "quit" });
  });

  it("the Claude tab keeps its keys", () => {
    const s = view.showSide(deckState({ roster: { ok: true, accounts: [] } }), "claude");
    expect(s.side).toBe("claude");
    expect(press(s, "x").state.sessEnd).toBeFalsy();
  });

  it("clears the app's note on the next key", () => {
    const s = deckState({ sessionsNote: "That session has ended." });
    expect(press(s, "j").state.sessionsNote).toBeNull();
  });
});

// What a hands-on walk of the 4.24.2 candidate asked for.
describe("the walk's fixes", () => {
  it("help lists History and its search, and q alone quits", () => {
    const help = text(frame(press(deckState(), "?").state, 80, 40).lines).join("\n");
    expect(help).toMatch(/o {2}\/ +History: saved sessions {2}· {2}\/ searches(?! it)/);
    expect(help).toMatch(/\bq +quit/);
    expect(help).not.toContain("q  esc");
  });

  it("in ASCII a working row ends with ~, never the * Claude's own mark is", () => {
    const a = text(frame(deckState(), 80, 24, false).lines);
    const web = a.find(l => /\* web /.test(l));
    expect(web).toMatch(/~[ |]*$/);
    expect(text(frame(press(deckState(), "?").state, 80, 40, false).lines).join("\n")).toMatch(/~ {2}working/);
    // Unicode keeps the pulse.
    expect(text(frame(deckState(), 80, 24).lines).find(l => /✳ web /.test(l))).toMatch(/●[ │]*$/);
  });

  it("a waiting session's strip says what it waits for, in the words the app's rows say", () => {
    const at = (waiting: Record<string, unknown>) => {
      const s = deckState({ sessions: [api("s-wait", "claude", { project: "api", state: "waiting", since: NOW - MIN, waiting: { since: NOW - MIN, ...waiting } })] });
      const row = sess.sessionRows(s, NOW).find((r: any) => r.id === "s-wait");
      return { s, row };
    };
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ kind: "permission", message: "Claude needs your permission to use Bash", tool: "Bash" }, "Allow this command?"],
      [{ kind: "permission", message: "Claude needs your permission to use Edit", tool: null }, "Allow this edit?"],
      [{ kind: "permission", message: "", tool: null }, "Allow this step?"],
      [{ kind: "permission", message: "Claude needs your permission to use ExitPlanMode", tool: null }, "Approve the plan?"],
      [{ kind: "permission", message: "Claude needs your permission to use AskUserQuestion", tool: null }, "Choose an answer"],
      [{ kind: "asked", message: "Which branch?", tool: null }, "Which branch?"],
      [{ kind: "asked", message: "", tool: null }, "Choose an answer"],
    ];
    for (const [waiting, want] of cases) {
      const { s, row } = at(waiting);
      expect(sess.detailOf(row, U)).toBe(want);
      // On a real terminal size, Unicode and ASCII alike, and on a narrow one.
      for (const [columns, rows, unicode] of [[80, 24, true], [80, 24, false], [45, 30, true]] as const) {
        const lines = text(frame({ ...s, sessSel: row.key }, columns, rows, unicode).lines);
        expect(lines.some(l => l.includes(want)), `${want} at ${columns}x${rows} ${unicode ? "unicode" : "ascii"}`).toBe(true);
        for (const l of lines) expect(textWidth(l)).toBeLessThanOrEqual(columns);
      }
    }
  });

  it("a job session's strip says the job's own line, as the GUI row does", () => {
    const s = deckState({ sessions: [api("s-work", "claude", { project: "web", state: "working", since: NOW - 20_000, job: { state: "working", detail: "Running the tests" } })] });
    const row = sess.sessionRows(s, NOW).find((r: any) => r.id === "s-work");
    expect(sess.detailOf(row, U)).toBe("s-work · Running the tests");
    expect(sess.detailOf({ ...row, job: { state: "blocked", detail: "Running the tests", needs: "Which branch?" } }, U)).toBe("s-work · Which branch?");
    expect(sess.detailOf({ ...row, job: { state: "working" } }, U)).toBe("s-work · do the thing");
    expect(text(frame({ ...s, sessSel: row.key }, 80, 24).lines).some(l => l.includes("s-work · Running the tests"))).toBe(true);
  });

  it("the folder picker cuts a path from the left and keeps the folder", () => {
    const deep = "/srv/somewhere/deep/inside/projects/proj/alpha";
    const s = deckState({ sessions: [api("s-a", "claude", { cwd: deep, project: "alpha" })] });
    const folder = press(press(s, "n").state, null, enter).state;
    const look = { tone: palette("none"), g: U, unicode: true };
    const spec = sess.pickerSpec(folder, 30, 10, look);
    const row = spec.lines.map((l: string) => stripAnsi(l)).find((l: string) => l.includes("alpha"));
    expect(row).toMatch(/alpha {2}…\/projects\/proj\/alpha$/);
    const typed = { ...folder, sessPick: { ...folder.sessPick, step: "type", text: `${deep}/and/more` } };
    expect(stripAnsi(sess.pickerSpec(typed, 30, 10, look).lines[1])).toMatch(/^> ….*alpha\/and\/more▏$/);
  });

  it("clipStart keeps the end, by cells", () => {
    expect(clipStart("abc", 5)).toBe("abc");
    expect(clipStart("/home/me/proj/alpha", 12)).toBe("…/proj/alpha");
    expect(clipStart("日本語のフォルダ", 5)).toBe("…ルダ");
    expect(clipStart("abcdef", 1)).toBe("f");
    expect(clipStart("abcdef", 4, "...")).toBe("...f");
  });
});
