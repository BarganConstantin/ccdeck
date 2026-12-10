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
  api("d", { state: "idle", since: NOW - 9 * MIN, project: "scratchpad" }),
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
    expect(lines.find((l: string) => /✳ tmp/.test(l))).toMatch(/•/);
    expect(lines.find((l: string) => /✳ scratchpad/.test(l))).not.toMatch(/•/);
    expect(rowsOf(mixed()).map((r: any) => r.section + ":" + r.id)).toEqual(["pinned:p", "needs:a", "working:b", "done:c", "done:d", "ready:r"]);
  });

  // 4.24.3: in ASCII the unread mark is "+", apart from Claude's own "*".
  it("marks an unread row with + in ASCII, never the * Claude's rows carry", () => {
    const lines = text(mixed(), 45, 30, false);
    const tmp = lines.find((l: string) => /\* tmp/.test(l)) ?? "";
    const scratch = lines.find((l: string) => /\* scratchpad/.test(l)) ?? "";
    expect(tmp).toMatch(/\* tmp.* \+/);
    expect(scratch).not.toMatch(/ \+/);
    // Exactly one * on the unread row: Claude's mark, not a second one.
    expect(tmp.match(/\*/g)?.length).toBe(1);
    expect(lines.join("\n")).not.toContain("•");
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

  it("orders Done-new before Done, by turn end and by latest activity, and Working newest first", () => {
    const s = deck([
      api("o1", { since: NOW - 30 * MIN, lastEventAt: NOW - 30 * MIN }), api("o2", { since: NOW - 10 * MIN, lastEventAt: NOW - 10 * MIN }), api("n1", { since: NOW - 20 * MIN }), api("n2", { since: NOW - 40 * MIN }),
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

describe("the GUI's rank() and prune rules", () => {
  const seen = rail.readMarks(marks({ [SEEN]: { x: NOW } })).seen;
  const g = (over: Record<string, unknown>) => rail.groupOf({ id: "x", agent: "claude", state: "idle", task: "t", turnEnd: NOW - MIN, ...over }, seen);

  it("ranks a job still going and background agents as Working though the turn ended", () => {
    expect(g({ job: { state: "working" } })).toBe(rail.GROUP.working);
    expect(g({ job: { state: "blocked" } })).toBe(rail.GROUP.working);
    expect(g({ job: { state: "done" } })).toBe(rail.GROUP.done);
    expect(g({ background: 2 })).toBe(rail.GROUP.working);
    expect(g({ background: 0 })).toBe(rail.GROUP.done);
    expect(g({ state: "ended", background: 1 })).toBe(rail.GROUP.done);
    // The deck's own never-prompted flag wins over the typed task.
    expect(g({ neverPrompted: true })).toBe(rail.GROUP.ready);
    expect(g({ state: "working", neverPrompted: true })).toBe(rail.GROUP.ready);
    expect(g({ task: "", neverPrompted: false })).toBe(rail.GROUP.done);
  });

  it("lists a --bg job with an idle turn under Working, ordered by when its turn began", () => {
    const s = deck([
      api("job", { job: { state: "working" }, startedAt: NOW - 50 * MIN, since: NOW - 4 * MIN }),
      api("bg", { background: 1, startedAt: NOW - 10 * MIN, since: NOW - 2 * MIN }),
      api("run", { state: "working", startedAt: NOW - 90 * MIN, since: NOW - 30_000 }),
      api("done", { since: NOW - 3 * MIN }),
    ], { listMarks: marks({ [SEEN]: { done: NOW } }) });
    expect(rowsOf(s).map((r: any) => r.section + ":" + r.id)).toEqual(["working:run", "working:bg", "working:job", "done:done"]);
  });

  it("caps every finished session at six, idle ones included, once past the 2-minute grace", () => {
    const idle = Array.from({ length: 12 }, (_, i) => api(`i${i}`, { since: NOW - (i + 3) * 10 * MIN, lastEventAt: NOW - (i + 3) * 10 * MIN }));
    const s = deck(idle, { listMarks: marks({ [SEEN]: {} }), foldOpen: true });
    expect(rowsOf(s).map((r: any) => r.id)).toEqual(["i0", "i1", "i2", "i3", "i4", "i5"]);
    // Inside the grace nothing is spent yet.
    const fresh = deck(idle.map(r => ({ ...r, since: NOW - MIN, lastEventAt: NOW - MIN })), { listMarks: marks({ [SEEN]: {} }), foldOpen: true });
    expect(rowsOf(fresh)).toHaveLength(12);
    // A pinned one is passed over.
    const pinned = deck(idle, { listMarks: marks({ [PINNED]: ["i11"], [SEEN]: {} }), foldOpen: true });
    expect(rowsOf(pinned).map((r: any) => r.id)).toEqual(["i11", "i0", "i1", "i2", "i3", "i4", "i5"]);
  });

  it("keeps the Done header when the fold budget leaves none of its rows", () => {
    const rows = [
      ...Array.from({ length: 8 }, (_, i) => api(`w${i}`, { state: "working", since: NOW - (i + 1) * 1000 })),
      ...Array.from({ length: 3 }, (_, i) => api(`d${i}`, { since: NOW - (i + 5) * MIN, lastEventAt: NOW - (i + 5) * MIN })),
    ];
    const s = deck(rows, { listMarks: marks({ [SEEN]: {} }) });
    const lines = text(s, 45, 60);
    const at = lines.findIndex((l: string) => /Done 3/.test(l));
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toMatch(/3 more/);
  });

  it("draws an age past a day as whole days", () => {
    const s = deck([api("old", { since: NOW - (51 * 60 + 7) * MIN, lastEventAt: NOW - (51 * 60 + 7) * MIN })], { listMarks: marks({ [SEEN]: { old: NOW } }) });
    const row = text(s).find((l: string) => /✳ old/.test(l));
    expect(row).toMatch(/ 2d ✓/);
    expect(row).not.toMatch(/2d 3h/);
  });
});

describe("the row keys", () => {
  it("keeps a session's key from its tmux start to its adoption, and tells the providers apart", () => {
    const live = deck([api("s1")], { deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: [tmux("ccdeck-claude-aaaaaaaa", "s1")] } });
    const gone = deck([api("s1")], { deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: [] } });
    expect(rowsOf(live)[0]).toMatchObject({ key: "claude:s1", name: "ccdeck-claude-aaaaaaaa" });
    expect(rowsOf(gone)[0]).toMatchObject({ key: "claude:s1", name: null });
    // A deck session whose API row has not come yet is keyed by its tagged id.
    const early = deck([], { deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: [tmux("ccdeck-claude-aaaaaaaa", "s9")] } });
    expect(rowsOf(early)[0].key).toBe("claude:s9");
  });

  it("pins the selection to the row shown, so a row arriving later does not move it", () => {
    const first = deck([api("a", { since: NOW - 10 * MIN }), api("b", { since: NOW - 20 * MIN })], { listMarks: marks({ [SEEN]: { a: NOW, b: NOW } }), deckSessions: { ok: true, tmux: null, sessions: [] } });
    const pinned = sess.pinSessionSelection({ ...first, side: "sessions" }, NOW);
    expect(pinned.sessSel).toBe("claude:a");
    const later = { ...pinned, sessions: [api("n", { state: "working", since: NOW }), ...pinned.sessions] };
    expect(sess.sessionSelected(later, NOW).row.id).toBe("a");
    // Enter acts on that row, and keeps it selected.
    const e = press(later, null, { name: "return" });
    expect(e.effect).toMatchObject({ type: "session-enter", sessionId: "a" });
    expect(e.state.sessSel).toBe("claude:a");
  });
});

describe("the provider marks", () => {
  it("draws Claude, Codex, opencode and Copilot with marks of their own, ASCII when not unicode", () => {
    const s = deck(["claude", "codex", "opencode", "copilot"].map(p => api(`p-${p}`, { provider: p, project: `proj-${p}`, since: NOW - 3 * MIN })), { listMarks: marks({ [SEEN]: {} }), deckSessions: { ok: true, tmux: null, sessions: [] } });
    const u = text(s, 60, 30, true).join("\n");
    expect(u).toMatch(/✳ proj-claude/); expect(u).toMatch(/◆ proj-codex/); expect(u).toMatch(/O proj-opencode/); expect(u).toMatch(/C proj-copilot/);
    const a = text(s, 60, 30, false).join("\n");
    expect(a).toMatch(/\* proj-claude/); expect(a).toMatch(/@ proj-codex/); expect(a).not.toMatch(/[✳◆]/);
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
    expect(rowsOf(hid([["d", NOW - 10 * MIN]])).some((r: any) => r.hiddenLine)).toBe(false);
    expect(rowsOf(hid([["a", NOW + MIN]])).some((r: any) => r.hiddenLine)).toBe(false);
    expect(rowsOf(hid([["p", NOW + MIN]])).some((r: any) => r.hiddenLine)).toBe(false);
  });
  it("the Hidden line's footer says show hidden, then fold", () => {
    const s = hid([["d", NOW - MIN]]);
    const key = rowsOf(s).at(-1).key;
    const words = (st: State) => sess.sessionsFooterKeys({ ...st, sessSel: key }, { unicode: true, now: NOW }).map(([, w]: string[]) => w);
    expect(words(s)).toEqual(["move", "show hidden", "new", "history"]);
    expect(words({ ...s, hiddenOpen: true })).toContain("fold");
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
      expect(r.state.notice.text).toBe("Only finished or ready rows can hide.");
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
    // Nothing is marked seen by the key itself: bin/cli/tui.js writes it once the session was gone into.
    expect(rowsOf(r.state).find((x: any) => x.id === "c").group).toBe(rail.GROUP.doneNew);
    expect(r.state.listMarks).toEqual(mixed().listMarks);
    // A row already seen writes nothing; the return hook marks it again.
    expect(press(sel(mixed(), "d"), null, { name: "return" }).effect.writes).toEqual([]);
    expect(sess.seenAfterOpen("d", 7)).toEqual({ type: "marks-write", writes: [{ key: SEEN, changes: [{ id: "d", on: true, data: 7 }] }] });
    expect(sess.seenAfterOpen("")).toBeNull();
  });
  // 4.24.3: n new stays at 45 columns with colours and without; the row's own
  // h (hide or show) outlasts p pin.
  it("shows the keys that apply to the row, within 45 columns", () => {
    const foot = (s: State) => text(s)[29];
    expect(foot(sel(mixed(), "c"))).toBe("  ↵ enter  n new  h hide  o history  ? help");
    expect(foot(sel(mixed(), "p"))).toBe("  ↵ enter  n new  p unpin  o history  ? help");
    const hidden = { ...mixed({ listMarks: marks({ [PINNED]: [], [SEEN]: {}, [HIDDEN]: [["d", NOW - MIN]] }) }), hiddenOpen: true };
    expect(foot(sel(hidden, "d"))).toBe("  ↵ enter  n new  h show  o history  ? help");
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
    expect(lines.find((l: string) => /✳ short/.test(l))).toMatch(/Done · 2 failed +9m ✓/);
    expect(lines.find((l: string) => /✳ a very/.test(l))).toMatch(/….* 9m ✓ │$/);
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

describe("the pointer stays where it was", () => {
  const fold = () => deck([
    api("w", { state: "working", since: NOW }),
    ...Array.from({ length: 6 }, (_, i) => api(`d${i}`, { since: NOW - (i + 1) * MIN })),
    api("r1", { task: undefined }), api("r2", { task: undefined }),
  ], { listMarks: marks({ [SEEN]: {} }), side: "sessions" });
  it("an 'N more' row says what Enter does there, and offers no pin, hide or end", () => {
    const s = { ...fold(), sessSel: "more:ready" };
    expect(sess.sessionsFooterKeys(s, { unicode: true, now: NOW }).map(([k, w]: string[]) => `${k} ${w}`)).toEqual(["↑↓ move", "↵ show all", "n new", "o history"]);
    expect(text(s).at(-1)).toContain("↵ show all");
    const x = press(s, "x");
    expect(x.effect).toBeNull();
    expect(x.state.sessEnd ?? null).toBeNull();
  });
  it("Enter on an 'N more' row selects the first row it reveals", () => {
    const s = fold();
    const at = rowsOf(s).findIndex((r: any) => r.more);
    const open = press({ ...s, sessSel: "more:ready" }, null, { name: "return" });
    expect(open.state.foldOpen).toBe(true);
    const shown = rowsOf(open.state);
    expect(open.state.sessSel).toBe(shown[at].key);
    expect(shown[at].more).toBeUndefined();
    expect(sess.sessionSelected(open.state, NOW).row.key).toBe(shown[at].key);
  });
  it("keeps the clamped old index, not the first row, when the selected row leaves the list", () => {
    const s = fold();
    const rows = rowsOf(s);
    const at = 3;
    const pinned = sess.pinSessionSelection({ ...s, sessSel: rows[at].key }, NOW);
    expect(pinned.sessAt).toBe(at);
    const gone = { ...pinned, sessions: pinned.sessions.filter((x: any) => `claude:${x.id}` !== rows[at].key), deckSessions: { ok: true, tmux: null, sessions: [] } };
    const after = sess.pinSessionSelection(gone, NOW);
    const now = rowsOf(gone);
    expect(after.sessSel).toBe(now[at].key);
    expect(after.sessSel).not.toBe(now[0].key);
    // Past the end it clamps to the last row.
    const few = sess.pinSessionSelection({ ...gone, sessions: gone.sessions.slice(0, 2), sessSel: "claude:nope", sessAt: 7 }, NOW);
    expect(few.sessSel).toBe(rowsOf({ ...gone, sessions: gone.sessions.slice(0, 2) }).at(-1).key);
  });
});

describe("the order and the age follow the GUI", () => {
  const mk = (over: State[], extra: State = {}) => deck(over, { listMarks: marks({ [SEEN]: {} }), deckSessions: { ok: true, tmux: null, sessions: [] }, ...extra });
  it("Working goes by the last prompt (turnStartedAt) and shows its age, and falls back to the old behaviour without the field", () => {
    const s = mk([
      api("bg", { state: "working", startedAt: NOW - 50 * MIN, turnStartedAt: NOW - 4 * MIN, since: NOW - 30 * MIN, name: "bgjob" }),
      api("fresh", { state: "working", startedAt: NOW - 10 * MIN, turnStartedAt: NOW - 20 * MIN, since: NOW - 3 * MIN, name: "freshone" }),
    ]);
    expect(rowsOf(s).map((r: any) => r.id)).toEqual(["bg", "fresh"]);
    expect(text(s).find((l: string) => /bgjob/.test(l))).toMatch(/ 4m /);
    const old = mk([
      api("bg", { state: "working", startedAt: NOW - 50 * MIN, since: NOW - 30 * MIN, name: "bgjob" }),
      api("fresh", { state: "working", startedAt: NOW - 10 * MIN, since: NOW - 3 * MIN, name: "freshone" }),
    ]);
    expect(rowsOf(old).map((r: any) => r.id)).toEqual(["fresh", "bg"]);
    expect(text(old).find((l: string) => /bgjob/.test(l))).toMatch(/ 30m /);
  });
  it("Done goes by the turn's end, not by lastEventAt, which an idle_prompt moves", () => {
    const s = mk([
      api("x", { since: NOW - 10 * MIN, lastEventAt: NOW - MIN }), api("y", { since: NOW - 5 * MIN, lastEventAt: NOW - 6 * MIN }),
    ]);
    expect(rowsOf(s).map((r: any) => r.id)).toEqual(["y", "x"]);
  });
  it("Ready goes by the start, and a hidden mark is held against the same field", () => {
    const s = mk([
      api("r1", { task: undefined, startedAt: NOW - 10 * MIN, lastEventAt: NOW - MIN }), api("r2", { task: undefined, startedAt: NOW - 5 * MIN, lastEventAt: NOW - 2 * MIN }),
    ]);
    expect(rowsOf(s).map((r: any) => r.id)).toEqual(["r2", "r1"]);
    const h = mk([api("x", { since: NOW - 10 * MIN, lastEventAt: NOW - MIN })], { listMarks: marks({ [SEEN]: {}, [HIDDEN]: [["x", NOW - 3 * MIN]] }) });
    expect(rowsOf(h).some((r: any) => r.hiddenLine)).toBe(true);
    const worked = mk([api("x", { since: NOW - 2 * MIN, lastEventAt: NOW - MIN })], { listMarks: marks({ [SEEN]: {}, [HIDDEN]: [["x", NOW - 3 * MIN]] }) });
    expect(rowsOf(worked).some((r: any) => r.hiddenLine)).toBe(false);
  });
  it("the Done cap spends rows known to be closed first, not every ended one", () => {
    const recent = Array.from({ length: 5 }, (_, i) => api(`k${i}`, { since: NOW - (i + 1) * MIN }));
    const s = mk([
      ...recent,
      api("stale", { state: "ended", turnEndedAt: NOW - 400 * MIN, since: NOW - 400 * MIN, lastEventAt: NOW - 400 * MIN }),
      api("old", { turnEndedAt: NOW - 500 * MIN, since: NOW - 500 * MIN, lastEventAt: NOW - 500 * MIN }),
      api("shut", { state: "ended", closed: true, turnEndedAt: NOW - 100 * MIN, since: NOW - 100 * MIN, lastEventAt: NOW - 100 * MIN }),
    ], { foldOpen: true });
    const ids = rowsOf(s).map((r: any) => r.id);
    expect(ids).not.toContain("shut");
    expect(ids).not.toContain("old");
    expect(ids).toContain("stale");
  });
});

describe("two deck sessions of one id", () => {
  const two = (names: [string, number][]) => deck([api("a")], {
    listMarks: marks({ [SEEN]: {} }),
    deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: names.map(([name, created]) => ({ ...tmux(name, "a"), created })) },
  });
  it("is one row, and the newest created wins", () => {
    const s = two([["ccdeck-claude-aaaaaaaa", NOW - 60 * MIN], ["ccdeck-claude-bbbbbbbb", NOW - 5 * MIN]]);
    const rows = rowsOf(s);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe("ccdeck-claude-bbbbbbbb");
    expect(rowsOf(two([["ccdeck-claude-bbbbbbbb", NOW - 5 * MIN], ["ccdeck-claude-aaaaaaaa", NOW - 60 * MIN]]))[0].name).toBe("ccdeck-claude-bbbbbbbb");
  });
  it("a tagged deck session with no API row yet has its id, so p and h work", () => {
    const s = deck([], { listMarks: marks({ [SEEN]: {} }), deckSessions: { ok: true, tmux: { path: "t", socket: "s" }, sessions: [tmux("ccdeck-claude-cccccccc", "zz")] } });
    expect(rowsOf(s)[0]).toMatchObject({ id: "zz", key: "claude:zz" });
    const r = press(s, "p");
    expect(r.effect).toMatchObject({ type: "marks-write" });
    expect(press(s, "h").state.notice?.text ?? "").not.toMatch(/Not on the list yet/);
  });
});

describe("45 columns", () => {
  const sel = (s: State, id: string) => ({ ...s, sessSel: rowsOf(s).find((r: any) => r.id === id).key });
  it("keeps Enter in the footer without unicode; h and then p go first", () => {
    const foot = (s: State) => text(s, 45, 30, false)[29];
    const f = foot(sel(mixed(), "c"));
    expect(f).toMatch(/enter/);
    expect(f).not.toMatch(/ h hide/);
    expect(f).toMatch(/\? help/);
    expect(f).toMatch(/o history/);
  });
  it("the hide refusal fits the notice's 40 columns", () => {
    const r = press(sel(mixed(), "a"), "h");
    expect(r.state.notice.text.length).toBeLessThanOrEqual(40);
    expect(text(r.state).join("\n")).toContain("Only finished or ready rows can hide.");
  });
  it("the no-tmux line is whole at 45 columns", () => {
    const s = deck([api("a")], { deckSessions: { ok: true, reason: "missing", tmux: null, sessions: [] } });
    expect(text(s).join("\n")).toContain("tmux is not available here.");
    expect(text({ ...s, deckSessions: { ok: true, reason: "too-old", tmux: null, sessions: [] } }).join("\n")).toContain("The tmux here is too old to enter.");
  });
});
