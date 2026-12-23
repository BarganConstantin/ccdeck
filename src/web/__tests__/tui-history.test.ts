// `ccdeck tui`'s History: the keys, the rows at 45 columns, the paging and the
// older-deck path, all pure. Glyphs are pinned as in tui-sessions.test.ts.
import { describe, expect, it } from "vitest";

// @ts-expect-error — plain .mjs module, no types
const view = await import("../../server/tui-view.mjs");
// @ts-expect-error — plain .mjs module, no types
const hist = await import("../../server/tui-history.mjs");
// @ts-expect-error — plain .mjs module, no types
const { textWidth } = await import("../../server/cli-lines.mjs");
// @ts-expect-error — plain .mjs module, no types
const { glyphs, palette, stripAnsi } = await import("../../server/term.mjs");

type State = Record<string, any>;
const NOW = 1_800_000_000_000;
const U = glyphs(true);
const A = glyphs(false);
const HOUR = 3_600_000;

const saved = (n: number, over: Record<string, unknown> = {}) => ({
  id: `0000000${n}-0000-4000-8000-000000000000`, provider: "claude", cwd: `/work/proj-${n}`, title: `Session ${n}`,
  updatedAt: NOW - n * HOUR, unavailable: null, ...over,
});
const base = (): State => ({ ...view.initialState(), deck: { port: 4317, version: "4.24.1" }, source: "deck", platform: "linux", side: "sessions" });
const press = (s: State, str: string | null, key: Record<string, unknown> = {}) => view.tuiKey(s, str ?? "", key, { now: NOW, g: U });
const frame = (s: State, columns = 45, rows = 30, unicode = true) =>
  view.tuiFrame(s, { columns, rows, tone: palette(unicode ? "ansi16" : "none"), g: unicode ? U : A, unicode, now: NOW, profile: unicode ? "ansi16" : "none" });
const loaded = (s: State, rows: any[], extra: Record<string, unknown> = {}) => {
  const h = s.hist;
  return hist.historyLoaded(s, { q: h.q, provider: h.provider, after: null }, { ok: true, status: 200, body: { ok: true, rows, next: null, limited: false, ...extra } }, { now: NOW, g: U });
};
const open = (str = "/") => press(base(), str).state;
const typed = (s: State, text: string) => Array.from(text).reduce((st, ch) => press(st, ch).state, s);

describe("opening", () => {
  it("/ opens with the field active and asks for page one", () => {
    const r = press(base(), "/");
    expect(r.state.hist).toMatchObject({ q: "", provider: "all", focus: "field", status: "loading" });
    expect(r.effect).toEqual({ type: "history-fetch", q: "", provider: "all", after: null, wait: 0 });
  });
  it("o opens with the list", () => {
    expect(press(base(), "o").state.hist.focus).toBe("list");
  });
  it("is a modal: q and Esc close it and never quit", () => {
    const s = loaded(open("o"), [saved(1)]);
    for (const k of [["q", {}], [null, { name: "escape" }]] as const) {
      const r = press(s, k[0], k[1]);
      expect(r.state.hist).toBeNull();
      expect(r.effect).toBeNull();
    }
  });
  it("says one line instead of opening on a deck without the route", () => {
    let s = open();
    s = hist.historyLoaded(s, { q: "", provider: "all", after: null }, { ok: false, status: 404, body: null }, { now: NOW, g: U });
    expect(s.hist).toBeNull();
    expect(s.notice.text).toBe("History needs a newer deck — update it (u)");
    const again = press(s, "/");
    expect(again.state.hist).toBeNull();
    expect(again.effect).toBeNull();
    expect(again.state.notice.text).toContain("newer deck");
  });
  it("needs the deck", () => {
    const r = press({ ...base(), deck: null }, "/");
    expect(r.state.hist).toBeFalsy();
  });
  it("does not open over the new-session picker, which types a / of its own", () => {
    const s = { ...base(), sessPick: { step: "type", at: 0, agent: "claude", text: "" } };
    const r = press(s, "/");
    expect(r.state.hist).toBeFalsy();
    expect(r.state.sessPick.text).toBe("/");
  });
});

describe("the field", () => {
  it("takes typed text, diacritics included, and asks again after the debounce", () => {
    const r = press(open(), "ă");
    expect(r.state.hist.q).toBe("ă");
    expect(r.effect).toEqual({ type: "history-fetch", q: "ă", provider: "all", after: null, wait: 150 });
    expect(typed(open(), "ședința ț").hist.q).toBe("ședința ț");
  });
  it("takes q, j, f and / as text", () => {
    expect(typed(open(), "qjf/").hist.q).toBe("qjf/");
  });
  it("Backspace removes one character, Ctrl+U all", () => {
    const s = typed(open(), "aăb");
    expect(press(s, null, { name: "backspace" }).state.hist.q).toBe("aă");
    expect(press(s, "u", { ctrl: true, name: "u" }).state.hist.q).toBe("");
  });
  it("ignores control keys and clears the rows for a new query", () => {
    const s = loaded(open(), [saved(1)]);
    expect(press(s, "\x07", {}).state).toBe(s);
    expect(press(s, "x").state.hist.rows).toEqual([]);
  });
  it("Enter or Down leave the field; Esc leaves it, and a second Esc closes", () => {
    const s = open();
    expect(press(s, null, { name: "return" }).state.hist.focus).toBe("list");
    expect(press(s, null, { name: "down" }).state.hist.focus).toBe("list");
    const first = press(s, null, { name: "escape" }).state;
    expect(first.hist.focus).toBe("list");
    expect(press(first, null, { name: "escape" }).state.hist).toBeNull();
  });
  it("cuts the query at the server's 160", () => {
    expect(typed(open(), "x".repeat(165)).hist.q.length).toBe(160);
  });
  it("takes pasted text as the field's", () => {
    expect(view.takesText(open())).toBe(true);
    expect(view.takesText(open("o"))).toBe(false);
  });
});

describe("the list", () => {
  const list = () => loaded(open("o"), [saved(1), saved(2), saved(3)]);
  const at = (s: State) => hist.historySelected(s.hist).at;
  it("moves with j/k, arrows and g/G", () => {
    let s = list();
    s = press(s, "j").state; expect(at(s)).toBe(1);
    s = press(s, null, { name: "down" }).state; expect(at(s)).toBe(2);
    s = press(s, "k").state; expect(at(s)).toBe(1);
    s = press(s, "G").state; expect(at(s)).toBe(2);
    s = press(s, "g").state; expect(at(s)).toBe(0);
    s = press(s, null, { name: "up" }).state; expect(at(s)).toBe(0);
  });
  it("/ goes back to the field", () => {
    expect(press(list(), "/").state.hist.focus).toBe("field");
  });
  it("f cycles All, Claude, Codex and starts again from page one", () => {
    const seen: string[] = [];
    let s = list();
    for (let i = 0; i < 3; i++) {
      const r = press(s, "f");
      s = r.state;
      seen.push(s.hist.provider);
      expect(r.effect).toEqual({ type: "history-fetch", q: "", provider: s.hist.provider, after: null, wait: 0 });
      expect(s.hist.rows).toEqual([]);
    }
    expect(seen).toEqual(["claude", "codex", "all"]);
  });
  it("Enter resumes the selected row", () => {
    const s = press(list(), "j").state;
    const r = press(s, null, { name: "return" });
    expect(r.effect).toMatchObject({ type: "history-open", row: { title: "Session 2" } });
    expect(r.state.hist.opening).toBe(true);
    // A second Enter while it opens does nothing.
    expect(press(r.state, null, { name: "return" }).effect).toBeNull();
  });
  it("opens and resumes on a Windows host as it does elsewhere: no note about Windows, the same effects", () => {
    const win = { ...base(), platform: "win32" };
    const opened = press(win, "o");
    expect(opened.effect).toEqual({ type: "history-fetch", q: "", provider: "all", after: null, wait: 0 });
    expect(opened.state.notice).toBeNull();
    const withRows = loaded(opened.state, [saved(1), saved(2)]);
    const r = press(withRows, null, { name: "return" });
    expect(r.effect).toMatchObject({ type: "history-open", row: { title: "Session 1" } });
    expect(r.state.hist.opening).toBe(true);
    expect(r.state.notice).toBeFalsy();
    // And "/" too.
    expect(press(win, "/").effect).toMatchObject({ type: "history-fetch" });
  });
  it("Enter on an unavailable row says why, in the GUI's words", () => {
    const s = loaded(open("o"), [saved(1, { unavailable: "folder" }), saved(2, { unavailable: "profile" })]);
    const a = press(s, null, { name: "return" });
    expect(a.effect).toBeNull();
    expect(a.state.notice.text).toBe("Project folder unavailable");
    const b = press(press(s, "j").state, null, { name: "return" });
    expect(b.state.notice.text).toBe("Open ccdeck with this provider profile to resume");
    expect(textWidth(`  → ${b.state.notice.short}`)).toBeLessThan(45);
  });
  it("Enter on a row saved under another Codex account names that account, in the GUI's words", () => {
    const row = saved(1, { provider: "codex", unavailable: "profile", account: "Work" });
    const s = loaded(open("o"), [row]);
    const a = press(s, null, { name: "return" });
    expect(a.effect).toBeNull();
    expect(a.state.notice.text).toBe("Saved under Work in its own Codex folder. ccdeck can’t resume it yet.");
    expect(hist.reasonOf(row)).toBe(a.state.notice.text);
    expect(textWidth(`  → ${a.state.notice.short}`)).toBeLessThan(45);
    // The border names the account while it fits, and says less when it does not.
    const drawn = (st: State) => frame(st).lines.map((l: string) => stripAnsi(l));
    expect(drawn(s).join("\n")).toContain("Saved under Work");
    const long = loaded(open("o"), [{ ...row, account: "Work · someone@example.com · 1a2b3c4d" }]);
    expect(drawn(long).join("\n")).toContain("Other Codex account");
    for (const l of drawn(long)) expect(textWidth(l)).toBeLessThanOrEqual(45);
  });
});

describe("paging", () => {
  const page = (n: number, from = 1) => Array.from({ length: n }, (_, i) => saved(from + i));
  it("Down past the last row, or m, loads older sessions with after=next, once", () => {
    let s = loaded(open("o"), page(2), { next: "123:claude:abc" });
    s = press(s, "G").state;
    const r = press(s, null, { name: "down" });
    expect(r.effect).toEqual({ type: "history-fetch", q: "", provider: "all", after: "123:claude:abc", wait: 0 });
    expect(press(r.state, "m").effect).toBeNull();
  });
  it("de-duplicates by provider:id", () => {
    let s = loaded(open("o"), page(2), { next: "n" });
    s = press(press(s, "G").state, "m").state;
    s = hist.historyLoaded(s, { q: "", provider: "all", after: "n" }, { ok: true, status: 200, body: { ok: true, rows: page(3, 2), next: null, limited: true } }, { now: NOW, g: U });
    expect(s.hist.rows.map((r: any) => r.title)).toEqual(["Session 1", "Session 2", "Session 3", "Session 4"]);
    expect(s.hist.next).toBeNull();
    expect(s.hist.limited).toBe(true);
  });
  it("m with no next page does nothing", () => {
    expect(press(loaded(open("o"), page(2)), "m").effect).toBeNull();
  });
  it("an answer for an old query is dropped", () => {
    const s = typed(open(), "ab");
    const late = hist.historyLoaded(s, { q: "a", provider: "all", after: null }, { ok: true, status: 200, body: { ok: true, rows: page(1), next: null } }, { now: NOW, g: U });
    expect(late).toBe(s);
  });
});

describe("errors", () => {
  it("shows the GUI's line and r tries again", () => {
    let s = open("o");
    s = hist.historyLoaded(s, { q: "", provider: "all", after: null }, { ok: false, status: 500, body: null }, { now: NOW, g: U });
    expect(s.hist.status).toBe("error");
    expect(frame(s).lines.map((l: string) => stripAnsi(l)).join("\n")).toContain("Could not load saved sessions.");
    const r = press(s, "r");
    expect(r.effect).toMatchObject({ type: "history-fetch", after: null });
    expect(r.state.hist.status).toBe("loading");
  });
});

describe("the screen at 45 columns", () => {
  const lines = (s: State, rows = 30, unicode = true) => frame(s, 45, rows, unicode).lines.map((l: string) => stripAnsi(l));
  it("an empty list says only sessions with a conversation are saved, wrapped to fit", () => {
    const out = lines(loaded(open("o"), []));
    for (const l of out) expect(textWidth(l)).toBeLessThanOrEqual(45);
    const flat = out.map(l => l.replace(/^[│ ]+|[│ ]+$/g, "")).join(" ").replace(/\s+/g, " ");
    expect(flat).toContain("No matching saved sessions.");
    expect(flat).toContain("Only sessions with a conversation are saved.");
  });
  it("fits every row, with title, project, provider and age", () => {
    let s = loaded(open("o"), [
      saved(1, { title: "A very long session title that cannot fit in forty columns at all", cwd: "/work/some-long-project-name" }),
      saved(2, { provider: "codex", title: "Ședința de întâlnire" }),
      saved(3, { unavailable: "folder" }),
    ]);
    s = press(s, "G").state;
    const out = lines(s);
    for (const l of out) expect(textWidth(l)).toBeLessThanOrEqual(45);
    const text = out.join("\n");
    expect(text).toContain("Session history");
    expect(text).toContain("Search by title, project or ID");
    expect(text).toMatch(/Claude {2}Codex/);
    expect(text).toMatch(/Ședința.*Codex.*2h/);
    expect(text).toMatch(/◌ Session 3/);
    expect(text).toContain("Project folder unavailable");
    // The same keys as without colours: / search stays at 45 columns.
    expect(text).toMatch(/↵\s+resume\s+\/\s+search\s+f\s+provider\s+esc\s+close/);
  });
  it("says what it is waiting for, in the GUI's words", () => {
    expect(lines(open("o")).join("\n")).toContain("Loading saved sessions…");
    expect(lines(typed(open(), "zz")).join("\n")).toContain("Searching…");
    expect(lines(loaded(typed(open(), "zz"), [])).join("\n")).toContain("No matching saved sessions.");
    expect(lines(loaded(open("o"), [saved(1)], { limited: true })).join("\n")).toContain("Some older sessions may not appear.");
  });
  it("draws in ASCII and keeps the field on screen with many rows", () => {
    const rows = Array.from({ length: 40 }, (_, i) => saved(i + 1));
    let s = loaded(open("o"), rows);
    s = press(s, "G").state;
    const out = lines(s, 24, false);
    for (const l of out) expect(textWidth(l)).toBeLessThanOrEqual(45);
    const text = out.join("\n");
    expect(text).toContain("Session 40");
    expect(text).toContain("All  Claude  Codex");
  });
  it("shows the field's keys while typing", () => {
    expect(lines(open()).join("\n")).toMatch(/↵\s+apply\s+esc\s+list/);
  });
  // 4.24.3: no keys for rows that are not there.
  it("offers no resume or provider over an empty list, and f once a provider is picked", () => {
    let s = press(loaded(typed(open(), "zz"), []), null, { name: "escape" }).state;
    expect(s.hist.focus).not.toBe("field");
    const foot = (st: State, unicode = true) => lines(st, 30, unicode).at(-1) ?? "";
    for (const unicode of [true, false]) {
      expect(foot(s, unicode)).not.toMatch(/resume|provider/);
      expect(foot(s, unicode)).toMatch(/\/\s+search\s+esc\s+close/);
    }
    // Picked Codex and nothing there: f stays, to get back to All.
    s = loaded({ ...s, hist: { ...s.hist, provider: "codex" } }, []);
    expect(foot(s)).toMatch(/f\s+provider/);
    expect(foot(s)).not.toMatch(/resume/);
    // With rows both come back.
    expect(foot(loaded(open("o"), [saved(1)]))).toMatch(/↵\s+resume\s+(?:\/\s+search\s+)?f\s+provider\s+esc\s+close/);
  });
});
