// The Sessions list's look asks each row a few questions: is it one line, is
// it open or selected, how many acts does it have, does one of them wait for
// the pointer, is the keyboard on it, does its group fold, does its name have
// a suffix. The row answers them itself, as data attributes React writes when
// it draws the row; the sheet never asks with `:has()`.
//
// With `:has()` rules on the list's rows, one element added anywhere in the
// app made the browser ask every row again: 26 to 317 ms of style work for a
// single added <div> on a 2800-element page, against 0.1 to 1 ms once those
// rules were turned off. The deck adds elements all the time while agents
// work, so that was the stall.
//
// Run, not read: RailRow, ShellRow and GroupHead are called under fake-react,
// and the sheet's own cascade is asked what the attributes they write give.

vi.mock("react", async () => (await import("./fake-react")).react);

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mount, one, type Drawn } from "./fake-react";
import { cascade, el, selects } from "./sheet-cascade";
import { GroupHead, RailRow, ShellRow } from "../components/RailParts";

const CSS = readFileSync(fileURLToPath(new URL("../styles/session-list.css", import.meta.url)), "utf8");
const T0 = 1_700_000_000_000;
const NOW = T0 + 2 * 60_000;
const row = {
  sessionId: "d1", label: "Write the changelog", state: "done", startedAt: T0, lastActivity: T0 + 30_000,
  folder: "one", cwdBasename: "one", provider: "claude", task: "Write the changelog",
};
const hide = { kind: "hide" as const, run: () => {} };
const show = { kind: "show" as const, run: () => {} };
const pin = { pinned: false, run: () => {} };

/** A control the browser calls :focus-visible (the keyboard's) or not (a press). */
const control = (keyboard: boolean) => ({ matches: (sel: string) => sel === ":focus-visible" && keyboard });

function drawRow(extra: Record<string, unknown> = {}) {
  const m = mount(RailRow as (p: Record<string, unknown>) => unknown, {
    row, group: 3, now: NOW, selected: false, removed: false, leaving: false, landNonce: null,
    onSelect: () => {}, compact: true, ...extra,
  });
  const inner = () => one(m.tree, e => e.props.className === "sl-row-in")!;
  const button = () => one(m.tree, e => e.type === "button" && String(e.props.className).startsWith("sl-row") && !String(e.props.className).includes("sl-row-act"))!;
  const call = (name: string, ev: Record<string, unknown>) => (inner().props[name] as (e: unknown) => void)(ev);
  return { m, inner, button, call };
}

const attrs = (d: Drawn) => Object.fromEntries(Object.entries(d.props)
  .filter(([k, v]) => k.startsWith("data-") && v !== undefined && v !== false)
  .map(([k, v]) => [k, v === true ? "" : String(v)]));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubGlobal("document", { activeElement: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the Sessions list's sheet", () => {
  it("asks its rows nothing with :has()", () => {
    const rules = CSS.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules).not.toContain(":has(");
  });
});

describe("a session's row says what the list's look asks of it", () => {
  it("the eye and the pin: two acts, both waiting for the pointer, and a pin", () => {
    const { inner } = drawRow({ act: hide, pin });
    expect(attrs(inner())).toMatchObject({ "data-acts": "2", "data-hover-acts": "", "data-pin": "" });
    expect(inner().props["data-current"]).toBeUndefined();
  });

  it("Show in list on the Hidden line's row: one act, always there", () => {
    const { inner } = drawRow({ act: show });
    expect(inner().props["data-acts"]).toBe(1);
    expect(inner().props["data-hover-acts"]).toBeUndefined();
    expect(inner().props["data-pin"]).toBeUndefined();
  });

  it("no act: nothing to make room for", () => {
    const { inner } = drawRow();
    expect(inner().props["data-acts"]).toBeUndefined();
    expect(inner().props["data-hover-acts"]).toBeUndefined();
  });

  it("is one line exactly when its button is, compact or wide", () => {
    for (const compact of [true, false]) {
      const { inner, button } = drawRow({ compact, act: hide });
      expect(inner().props["data-one-line"], `compact ${compact}`).toBe(button().props["data-one-line"]);
    }
  });

  it("is current when selected, or open in the pane in focus", () => {
    expect(drawRow({ selected: true, act: hide }).inner().props["data-current"]).toBe(true);
    expect(drawRow({ pane: { number: 1, active: true }, act: hide }).inner().props["data-current"]).toBe(true);
    expect(drawRow({ pane: { number: 2, active: false }, act: hide }).inner().props["data-current"]).toBeUndefined();
  });

  it("says the keyboard is on it as the browser does: focus by the keyboard, not by a press", () => {
    const { inner, call } = drawRow({ act: hide, pin });
    call("onFocus", { target: control(false) });
    expect(inner().props["data-key-focus"]).toBeUndefined();
    // Chromium turns a pressed button :focus-visible once a key is down on it.
    call("onKeyUp", { target: control(true) });
    expect(inner().props["data-key-focus"]).toBe(true);
    // From the row to its own act: still in the row.
    const self = { contains: () => true };
    call("onBlur", { target: control(true), currentTarget: self, relatedTarget: {} });
    expect(inner().props["data-key-focus"]).toBe(true);
    // Away from the row, or out of the window.
    call("onBlur", { target: control(true), currentTarget: { contains: () => false }, relatedTarget: {} });
    expect(inner().props["data-key-focus"]).toBeUndefined();
    call("onFocus", { target: control(true) });
    call("onBlur", { target: control(true), currentTarget: self, relatedTarget: null });
    expect(inner().props["data-key-focus"]).toBeUndefined();
  });

  it("names a suffixed name, so the label gives way to the suffix", () => {
    const twin = drawRow({ row: { ...row, twin: "b" }, context: { twin: "b", idTail: "a1b2" } });
    const name = one(twin.m.tree, e => e.props.className === "sl-name")!;
    expect(name.props["data-suffix"]).toBe(true);
    const plain = one(drawRow().m.tree, e => e.props.className === "sl-name")!;
    expect(plain.props["data-suffix"]).toBeUndefined();
  });
});

describe("a terminal's row and a group's head say it too", () => {
  const shell = (extra: Record<string, unknown> = {}) => mount(ShellRow as (p: Record<string, unknown>) => unknown, {
    shellKey: "t1", name: "zsh", path: "~/code", state: "open", active: false, onPress: () => {}, ...extra,
  });

  it("a terminal's row is one line, with End terminal as its one act", () => {
    const m = shell({ end: () => {} });
    const inner = one(m.tree, e => e.props.className === "sl-row-in")!;
    expect(attrs(inner)).toMatchObject({ "data-one-line": "", "data-acts": "1", "data-hover-acts": "" });
    expect(inner.props["data-current"]).toBeUndefined();
    const current = one(shell({ active: true }).tree, e => e.props.className === "sl-row-in")!;
    expect(current.props["data-current"]).toBe(true);
    expect(current.props["data-acts"]).toBeUndefined();
  });

  it("a terminal named like another names its folder after the name", () => {
    const name = one(shell({ twin: true }).tree, e => e.props.className === "sl-name")!;
    expect(name.props["data-suffix"]).toBe(true);
  });

  it("a group that folds says so; Pinned and Devices do not", () => {
    const folding = mount(GroupHead as (p: Record<string, unknown>) => unknown, {
      group: 2, count: 3, spaced: false, fold: { open: true, motion: "instant", onToggle: () => {} },
    });
    expect(one(folding.tree, e => e.type === "li")!.props["data-fold"]).toBe(true);
    const still = mount(GroupHead as (p: Record<string, unknown>) => unknown, { group: "pinned", count: 1, spaced: false });
    expect(one(still.tree, e => e.type === "li")!.props["data-fold"]).toBeUndefined();
  });
});

// What the attributes give, through the sheet's own cascade, under a mouse.
describe("what the sheet gives a row for what it says", () => {
  const list = [el("html", [], { states: ["root"] }), el("body"), el("div", ["app"]), el("aside", ["session-list"]), el("ul", ["sl-rows"]), el("li", ["sl-row-item"])];
  const rowIn = (a: Record<string, string>) => el("div", ["sl-row-in"], { attrs: a });
  const at = (chain: ReturnType<typeof el>[], prop: string) => cascade(s => selects(s, chain), prop, 1440);

  it("keeps room for an act that is always there, and gives it back for those that wait for the pointer", () => {
    expect(at([...list, rowIn({ "data-acts": "1" }), el("button", ["sl-row"])], "padding-right")).toBe("32px");
    expect(at([...list, rowIn({ "data-acts": "1", "data-hover-acts": "" }), el("button", ["sl-row"])], "padding-right")).toBe("8px");
    expect(at([...list, rowIn({ "data-acts": "2", "data-hover-acts": "", "data-pin": "" }), el("button", ["sl-row"])], "padding-right")).toBe("8px");
  });

  it("sets the eye one act in from the pin, and the pin at the edge", () => {
    const two = rowIn({ "data-acts": "2", "data-hover-acts": "", "data-pin": "" });
    expect(at([...list, two, el("button", ["sl-row-act", "sl-row-hide"])], "right")).toBe("29px");
    expect(at([...list, two, el("button", ["sl-row-act", "sl-row-pin"])], "right")).toBe("3px");
    expect(at([...list, rowIn({ "data-acts": "1", "data-hover-acts": "" }), el("button", ["sl-row-act", "sl-row-hide"])], "right")).toBe("3px");
  });

  it("centres the acts on a one-line row and lays the selected wash under them", () => {
    expect(at([...list, rowIn({ "data-one-line": "", "data-acts": "1" }), el("button", ["sl-row-act"])], "translate")).toBe("0 -50%");
    expect(at([...list, rowIn({ "data-acts": "1" }), el("button", ["sl-row-act"])], "translate")).not.toBe("0 -50%");
    expect(at([...list, rowIn({ "data-current": "", "data-acts": "1" }), el("button", ["sl-row-act"])], "background-color")).toBe("var(--selected)");
  });

  it("shows the acts the keyboard reaches, over the row's status", () => {
    const keyed = rowIn({ "data-key-focus": "", "data-acts": "1", "data-hover-acts": "" });
    expect(at([...list, keyed, el("button", ["sl-row-act", "sl-row-hide"])], "opacity")).toBe("1");
    expect(at([...list, rowIn({ "data-acts": "1", "data-hover-acts": "" }), el("button", ["sl-row-act", "sl-row-hide"])], "opacity")).toBe("0");
    expect(at([...list, keyed, el("button", ["sl-row"]), el("span", ["sl-text"]), el("span", ["sl-line1"]), el("span", ["sl-row-status"])], "opacity")).toBe("0");
  });

  it("draws a folding group's head as its 28px button, and the others' label past the chevron", () => {
    const rows = list.slice(0, -1);
    expect(at([...rows, el("li", ["sl-group-head"], { attrs: { "data-fold": "" } })], "height")).toBe("28px");
    expect(at([...rows, el("li", ["sl-group-head"])], "padding-left")).toBe("24px");
  });
});
