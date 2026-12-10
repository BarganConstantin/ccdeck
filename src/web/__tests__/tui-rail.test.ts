// The Sessions tab's sections, marks and keys against the desktop list's rules
// (rail-model.ts, SessionList.tsx rank/compareRows, list-hidden.ts, session-seen.ts).
import { describe, expect, it } from "vitest";

// @ts-expect-error — plain .mjs module, no types
const view = await import("../../server/tui-view.mjs");
// @ts-expect-error — plain .mjs module, no types
const sess = await import("../../server/tui-sessions.mjs");
// @ts-expect-error — plain .mjs module, no types
const rail = await import("../../server/tui-rail.mjs");
// @ts-expect-error — plain .mjs module, no types
const { glyphs, palette, stripAnsi } = await import("../../server/term.mjs");

type State = Record<string, any>;
const NOW = 1_800_000_000_000;
const MIN = 60_000;
const U = glyphs(true);

const api = (id: string, over: Record<string, unknown> = {}) => ({
  id, provider: "claude", cwd: `/work/${id}`, project: id, name: null, task: "do the thing", model: null, state: "idle",
  since: NOW - 5 * MIN, startedAt: NOW - 60 * MIN, lastEventAt: NOW - 5 * MIN, waiting: null, ...over,
});
const tmux = (name: string, sessionId: string) => ({ name, agent: "claude", sessionId, cwd: "/work/x", created: NOW - 60 * MIN, dead: false, attached: 0 });
const marks = (m: Record<string, unknown> | null) => (m === null ? { unsupported: true } : { rev: 1, marks: { [rail.KEY_PINNED]: null, [rail.KEY_HIDDEN]: null, [rail.KEY_SEEN]: null, ...m } });

function deck(sessions: any[], over: State = {}): State {
  return {
    ...view.initialState(), deck: { port: 4317, version: "4.24.2" }, source: "deck", readAt: NOW - 2_000, platform: "linux",
    sessions, deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: [tmux("ccdeck-claude-aaaaaaaa", sessions[0]?.id ?? "")] },
    shells: [], shellNames: {}, listMarks: marks({}), ...over,
  };
}
const rowsOf = (s: State) => sess.sessionRows(s, NOW);
const press = (s: State, str: string | null, key: Record<string, unknown> = {}) => view.tuiKey(s, str ?? "", key, { now: NOW, g: U });
const frame = (s: State, columns = 45, rows = 30, unicode = true) =>
  view.tuiFrame(s, { columns, rows, tone: palette(unicode ? "none" : "none"), g: glyphs(unicode), unicode, now: NOW, profile: "none" });
const text = (s: State, c = 45, r = 30, u = true) => frame(s, c, r, u).lines.map((l: string) => stripAnsi(l));

const SEEN = rail.KEY_SEEN, PINNED = rail.KEY_PINNED, HIDDEN = rail.KEY_HIDDEN;
const mixed = (over: State = {}) => deck([
  api("a", { state: "waiting", since: NOW - 12 * MIN, name: "manager", waiting: { kind: "permission", message: "", since: NOW - 12 * MIN, tool: null } }),
  api("b", { state: "working", since: NOW - 20_000, name: "ccdeck v4" }),
  api("c", { state: "idle", since: NOW - 2 * MIN, project: "tmp" }),
  api("d", { state: "idle", since: NOW - 9 * MIN, project: "constantin" }),
  api("p", { state: "idle", since: NOW - 40 * MIN, name: "pinned one" }),
  api("r", { state: "idle", task: undefined, project: "fresh" }),
], { listMarks: marks({ [PINNED]: ["p"], [SEEN]: { c: NOW - 3 * MIN, d: NOW } }), ...over });

describe("the sections", () => {
  it("draws Pinned, Needs you, Working, Done, Ready with counts, no Done · new header, unread first in Done", () => {
    const lines = text(mixed());
    const heads = lines.filter((l: string) => /^│ (Pinned|Needs you|Working|Done|Ready|Terminals|Hidden)/.test(l)).map((l: string) => l.replace(/[│ ]+$/g, "").replace(/^│ /, ""));
    expect(heads).toEqual(["Pinned 1", "Needs you 1", "Working 1", "Done 2", "Ready 1"]);
    expect(lines.join("\n")).not.toContain("Done · new");
    expect(lines.some((l: string) => l.includes("Sessions 6"))).toBe(true);
    // c finished after it was last looked at: first in Done, with the dot.
    expect(lines.find((l: string) => /C tmp/.test(l))).toMatch(/•/);
    expect(lines.find((l: string) => /C constantin/.test(l))).not.toMatch(/•/);
    expect(rowsOf(mixed()).map((r: any) => r.section + ":" + r.id)).toEqual(["pinned:p", "needs:a", "working:b", "done:c", "done:d", "ready:r"]);
  });

  it("ranks like the GUI's rank()", () => {
    const m = marks({ [SEEN]: { x: NOW - 10 * MIN } });
    const g = (over: Record<string, unknown>) => rail.groupOf({ id: "x", agent: "claude", state: "idle", task: "t", turnEnd: NOW - MIN, ...over }, rail.readMarks(m).seen);
    expect(g({ state: "waiting" })).toBe(rail.GROUP.needs);
    expect(g({ state: "working" })).toBe(rail.GROUP.working);
    expect(g({})).toBe(rail.GROUP.doneNew);
    expect(g({ turnEnd: NOW - 20 * MIN })).toBe(rail.GROUP.done);
    expect(g({ state: "ended", turnEnd: NOW - MIN })).toBe(rail.GROUP.doneNew);
    expect(g({ task: "" })).toBe(rail.GROUP.ready);
    expect(g({ state: "starting" })).toBe(rail.GROUP.ready);
    expect(g({ agent: "shell", state: "open" })).toBe(rail.GROUP.terminals);
    // A seen map the deck never wrote: nothing is new (the first-run baseline).
    expect(rail.groupOf({ id: "x", agent: "claude", state: "idle", task: "t", turnEnd: NOW }, null)).toBe(rail.GROUP.done);
  });

  it("orders Done-new before Done, each by turn end, and Working newest first", () => {
    const s = deck([
      api("o1", { since: NOW - 30 * MIN }), api("o2", { since: NOW - 10 * MIN }), api("n1", { since: NOW - 20 * MIN }), api("n2", { since: NOW - 40 * MIN }),
      api("w1", { state: "working", since: NOW - 5 * MIN }), api("w2", { state: "working", since: NOW - MIN }),
    ], { listMarks: marks({ [SEEN]: { o1: NOW, o2: NOW } }) });
    expect(rowsOf(s).map((r: any) => r.id)).toEqual(["w2", "w1", "n1", "n2", "o2", "o1"]);
  });

  it("keeps the plain terminals in their own section after Ready", () => {
    const s = mixed({ shells: [{ name: "ccdeck-shell-dddddddd", cwd: "/home/me", live: true }], deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: [tmux("ccdeck-claude-aaaaaaaa", "a"), { ...tmux("ccdeck-shell-dddddddd", ""), agent: "shell", cwd: "/home/me" }] } });
    expect(rowsOf(s).at(-1)).toMatchObject({ section: "terminals", title: "me" });
  });

  it("folds Done and Ready behind `N more` after 8 rows, Needs you and Working never", () => {
    const many = [
      api("w", { state: "working", since: NOW }),
      ...Array.from({ length: 6 }, (_, i) => api(`d${i}`, { since: NOW - (i + 1) * MIN })),
      api("r1", { task: undefined }), api("r2", { task: undefined }),
    ];
    const s = deck(many, { listMarks: marks({ [SEEN]: {} }) });
    const rows = rowsOf(s);
    expect(rows.filter((r: any) => !r.more)).toHaveLength(8);
    expect(rows.filter((r: any) => r.more).map((r: any) => [r.section, r.more])).toEqual([["ready", 1]]);
    const open = press({ ...s, sessSel: "more:ready" }, null, { name: "return" });
    expect(open.state.foldOpen).toBe(true);
    expect(rowsOf(open.state)).toHaveLength(9);
    expect(text(s).some((l: string) => /^│ +1 more/.test(l))).toBe(true);
  });

  it("keeps the newest six finished sessions, pinned ones aside", () => {
    const ended = Array.from({ length: 9 }, (_, i) => api(`e${i}`, { state: "ended", lastEventAt: NOW - (i + 1) * 100 * MIN, since: NOW - (i + 1) * 100 * MIN }));
    const s = deck(ended, { listMarks: marks({ [PINNED]: ["e8"], [SEEN]: {} }), foldOpen: true, deckSessions: { ok: true, tmux: null, sessions: [] } });
    expect(rowsOf(s).map((r: any) => r.id)).toEqual(["e8", "e0", "e1", "e2", "e3", "e4", "e5"]);
  });
});

describe("hidden", () => {
  const hid = (m: unknown) => mixed({ listMarks: marks({ [PINNED]: ["p"], [SEEN]: { c: NOW - 3 * MIN, d: NOW }, [HIDDEN]: m }) });
  it("takes a hidden Done row out and counts it on the Hidden line, shut by default", () => {
    const s = hid([["d", NOW - MIN]]);
    expect(rowsOf(s).map((r: any) => r.id)).toEqual(["p", "a", "b", "c", "r", "hiddenline"].map(x => (x === "hiddenline" ? "hiddenline" : x)).filter(x => x !== "hiddenline").concat([undefined as any]));
    expect(rowsOf(s).at(-1)).toMatchObject({ hiddenLine: 1 });
    expect(text(s).some((l: string) => /Hidden · 1/.test(l))).toBe(true);
    const open = press(s, "H").state;
    expect(rowsOf(open).at(-1)).toMatchObject({ id: "d", section: "hidden", hidden: true });
    expect(press(open, "H").state.hiddenOpen).toBe(false);
  });
  it("lifts the mark when the session did something since, or no longer wants nothing; a pin wins", () => {
    expect(rowsOf(hid([["d", NOW - 8 * MIN]])).some((r: any) => r.hiddenLine)).toBe(false);
    expect(rowsOf(hid([["a", NOW + MIN]])).some((r: any) => r.hiddenLine)).toBe(false);
    expect(rowsOf(hid([["p", NOW + MIN]])).some((r: any) => r.hiddenLine)).toBe(false);
  });
  it("Enter on the Hidden line opens it", () => {
    const s = { ...hid([["d", NOW - MIN]]), sessSel: "hiddenline" };
    expect(press(s, null, { name: "return" }).state.hiddenOpen).toBe(true);
  });
});

describe("the keys", () => {
  const sel = (s: State, id: string) => ({ ...s, sessSel: rowsOf(s).find((r: any) => r.id === id).key });
  it("p pins at once and writes; p again unpins (the deck notes the grace itself)", () => {
    const r = press(sel(mixed(), "c"), "p");
    expect(r.effect).toEqual({ type: "marks-write", writes: [{ key: PINNED, changes: [{ id: "c", on: true }] }] });
    expect(r.state.listMarks.marks[PINNED]).toEqual(["p", "c"]);
    expect(rowsOf(r.state).map((x: any) => x.id).slice(0, 2)).toEqual(["p", "c"]);
    const u = press(sel(r.state, "c"), "p");
    expect(u.effect.writes).toEqual([{ key: PINNED, changes: [{ id: "c", on: false }] }]);
    expect(u.state.listMarks.marks[PINNED]).toEqual(["p"]);
  });
  it("h and Delete hide a finished row, move on, and z undoes it within 7 s", () => {
    for (const k of [["h", {}], [null, { name: "delete" }]] as const) {
      const r = press(sel(mixed(), "c"), k[0] as any, k[1] as any);
      expect(r.effect.writes[0]).toMatchObject({ key: HIDDEN, changes: [{ id: "c", on: true, data: NOW }] });
      expect(rowsOf(r.state).some((x: any) => x.id === "c")).toBe(false);
      expect(r.state.notice.text).toBe("tmp hidden from the list  ·  z undo");
      expect(r.state.sessSel).toBe(rowsOf(mixed()).find((x: any) => x.id === "d").key);
      const z = press(r.state, "z");
      expect(z.effect.writes[0]).toEqual({ key: HIDDEN, changes: [{ id: "c", on: false }] });
      expect(rowsOf(z.state).some((x: any) => x.id === "c")).toBe(true);
      expect(view.tuiKey(r.state, "z", {}, { now: NOW + 8_000, g: U }).effect).toBeNull();
    }
  });
  it("h on a row that wants something, or a pinned one, says so; on a hidden one it shows it again", () => {
    for (const id of ["a", "b", "p"]) {
      const r = press(sel(mixed(), id), "h");
      expect(r.effect).toBeNull();
      expect(r.state.notice.text).toBe("Only finished or ready sessions can be hidden.");
    }
    const s = { ...mixed({ listMarks: marks({ [PINNED]: [], [SEEN]: {}, [HIDDEN]: [["d", NOW - MIN]] }) }), hiddenOpen: true };
    const r = press(sel(s, "d"), "h");
    expect(r.effect.writes).toEqual([{ key: HIDDEN, changes: [{ id: "d", on: false }] }]);
    expect(rowsOf(r.state).find((x: any) => x.id === "d").hidden).toBe(false);
  });
  it("on a deck without the route p and h say the one line, and sections still show", () => {
    const s = mixed({ listMarks: { unsupported: true } });
    expect(rowsOf(s).map((r: any) => r.section)).toEqual(["needs", "working", "done", "done", "done", "ready"]);
    for (const k of ["p", "h"]) {
      const r = press(sel(s, "c"), k);
      expect(r.effect).toBeNull();
      expect(r.state.notice.text).toBe("Pin and hide need a newer deck — update it (u)");
    }
    expect(text(s).some((l: string) => l.includes("Done 3"))).toBe(true);
  });
  it("Enter marks a new row seen, and enters it", () => {
    const r = press(sel(mixed(), "c"), null, { name: "return" });
    expect(r.effect).toMatchObject({ type: "session-enter", sessionId: "c", writes: [{ key: SEEN, changes: [{ id: "c", on: true, data: NOW - 2 * MIN }] }] });
    expect(rowsOf(r.state).find((x: any) => x.id === "c").group).toBe(rail.GROUP.done);
    // A row already seen writes nothing; the return hook marks it again.
    expect(press(sel(mixed(), "d"), null, { name: "return" }).effect.writes).toEqual([]);
    expect(sess.seenAfterOpen("d", 7)).toEqual({ type: "marks-write", writes: [{ key: SEEN, changes: [{ id: "d", on: true, data: 7 }] }] });
    expect(sess.seenAfterOpen("")).toBeNull();
  });
  it("shows the keys that apply to the row, within 45 columns", () => {
    const foot = (s: State) => text(s)[29];
    expect(foot(sel(mixed(), "c"))).toBe("  ↵ enter  p pin  h hide  o history  ? help");
    expect(foot(sel(mixed(), "p"))).toBe("  ↵ enter  n new  p unpin  o history  ? help");
    const hidden = { ...mixed({ listMarks: marks({ [PINNED]: [], [SEEN]: {}, [HIDDEN]: [["d", NOW - MIN]] }) }), hiddenOpen: true };
    expect(foot(sel(hidden, "d"))).toBe("  ↵ enter  p pin  h show  o history  ? help");
  });
});

describe("the rows at 45 columns", () => {
  it("fit, cutting the suffix, the letter, then the title", () => {
    const s = deck([
      api("f", { name: "a very long session name that must be cut somewhere", since: NOW - 9 * MIN, toolErrorCount: 2 }),
      api("g", { name: "short", since: NOW - 9 * MIN, toolErrorCount: 2 }),
      api("h", { name: "x", state: "waiting", since: NOW - 3 * 3600_000, waiting: { kind: "asked", message: "Which one?", since: NOW } }),
    ], { listMarks: marks({ [SEEN]: { f: NOW, g: NOW } }) });
    const lines = text(s);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(45);
    expect(lines.find((l: string) => /C short/.test(l))).toMatch(/Done · 2 failed +9m ✓/);
    expect(lines.find((l: string) => /C a very/.test(l))).toMatch(/….* 9m ✓ │$/);
  });
});

describe("the marks", () => {
  it("applies a change the way the deck holds it", () => {
    const m = marks({ [PINNED]: ["x"], [HIDDEN]: [["h", 1]], [SEEN]: { s: 5 } });
    expect(rail.applyChanges(m, PINNED, [{ id: "y", on: true }, { id: "x", on: false }], NOW).marks[PINNED]).toEqual(["y"]);
    expect(rail.applyChanges(m, HIDDEN, [{ id: "z", on: true }], NOW).marks[HIDDEN]).toEqual([["h", 1], ["z", NOW]]);
    expect(rail.applyChanges(m, SEEN, [{ id: "s2", on: true }], NOW).marks[SEEN]).toEqual({ s: 5, s2: NOW });
  });
  it("baselines a seen map the deck never wrote, once, with the turns already ended", () => {
    const rows = [{ id: "a", state: "idle", turnEnd: 5 }, { id: "b", state: "working", turnEnd: 0 }, { id: "c", state: "ended", turnEnd: 9 }];
    expect(rail.baselineChanges(marks({}), rows)).toEqual([{ id: "a", on: true, data: 5 }, { id: "c", on: true, data: 9 }]);
    expect(rail.baselineChanges(marks({ [SEEN]: {} }), rows)).toEqual([]);
    expect(rail.baselineChanges({ unsupported: true }, rows)).toEqual([]);
  });
});
