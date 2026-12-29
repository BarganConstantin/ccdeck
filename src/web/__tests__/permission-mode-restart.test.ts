// CCD-43: a running Claude's permission mode, from its pane's ⋯ menu.
//
// The pure rules (permission-mode.ts), the menu's five choices
// (PermissionMenu.tsx), the restart the controller runs (end, then the same
// conversation reopened with the mode: use-terminal-session.ts restartWith) and
// the stage that asks first (TerminalStage.tsx, PermissionConfirm.tsx).
//
// The stage runs under fake-react with a fake deck API, connection and
// terminal, as auto-reopen.test.ts runs it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

vi.mock("react", async () => (await import("./fake-react")).react);

import { all, flush, mount, one, textOf, type Drawn } from "./fake-react";
import TerminalStage, { type StageShow, type TerminalStageProps } from "../components/terminal/TerminalStage";
import StageHeader, { type StageHeaderProps } from "../components/terminal/StageHeader";
import StageBody, { type StageBodyProps } from "../components/terminal/StageBody";
import PermissionConfirm, { PermissionAsk } from "../components/terminal/PermissionConfirm";
import PermissionMenuRows, { PERMISSION_CHOICES } from "../components/terminal/PermissionMenu";
import { MODE_CHOICES, SKIP_PERMISSIONS_HINT_MSG, SKIP_PERMISSIONS_MSG } from "../components/terminal/NewSessionPopover";
import type { StagePhase } from "../components/terminal/stage-model";
import { ASSUMED_CELL, stageGeometry } from "../stage-geometry";
import type { ConnectOptions, TerminalConnection } from "../terminal-protocol";
import { createTerminalSession, DEFAULT_DEPS, type SessionDeps, type StageTerminal, type StageTerminalEvents } from "../use-terminal-session";
import { adoptOptionsFor, askBefore, permissionIdOf, PERMISSION_IDS } from "../permission-mode";
import { en } from "../i18n/en";

const geometry = stageGeometry({ appW: 1440, bodyH: 848, cellW: 8, cellH: 18, expanded: false, narrow: false, storedCols: null });
const NAME = "ccdeck-claude-0a1b2c3d";
type Ref = { sessionId: string; provider: "claude" | "codex"; cwd: string };
const CLAUDE: Ref = { sessionId: "6f1d2c3b-4a5e-4f60-8a9b-0c1d2e3f4a5b", provider: "claude", cwd: "/w/paycore" };
const CODEX: Ref = { sessionId: "019a1b2c-3d4e-7f50-8a9b-0c1d2e3f4a5b", provider: "codex", cwd: "/w/ledger" };
const sessionShow = (ref: Ref, state = "idle", extra: Record<string, unknown> = {}): StageShow => ({
  kind: "session",
  session: { ref: ref as never, name: "paycore", hue: 270, status: { state, phrase: state, ...extra } as never },
});
const GONE = { ok: false, target: { kind: "gone", label: "This session has ended.", adoptable: true } };
const OPENED = { ok: true, ticket: "t-open", target: { kind: "A", label: "" } };
/** A reopen's answer: a target of kind A and no session name, as the engine answers it. */
const ADOPTED = (kind = "A") => ({ ok: true, ticket: "t-adopt", target: { kind, label: "" } });

type Doc = { body: unknown; activeElement: unknown };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); delete (globalThis as Record<string, unknown>).document; });

// ---------------------------------------------------------------------------
describe("permission-mode.ts", () => {
  it("lists five choices, Default first and Skip permission checks last", () => {
    expect(PERMISSION_IDS).toEqual(["default", "auto", "acceptEdits", "plan", "skip"]);
  });

  it("says each choice as a reopen's options: nothing for Default, one key for the others, never a model or a worktree", () => {
    expect(adoptOptionsFor("default")).toEqual({});
    expect(adoptOptionsFor("auto")).toEqual({ permissionMode: "auto" });
    expect(adoptOptionsFor("acceptEdits")).toEqual({ permissionMode: "acceptEdits" });
    expect(adoptOptionsFor("plan")).toEqual({ permissionMode: "plan" });
    expect(adoptOptionsFor("skip")).toEqual({ skipPermissions: true });
  });

  it("reads the mode a launch's options stand for", () => {
    expect(permissionIdOf(undefined)).toBe("default");
    expect(permissionIdOf({})).toBe("default");
    expect(permissionIdOf({ permissionMode: "plan" })).toBe("plan");
    expect(permissionIdOf({ skipPermissions: true })).toBe("skip");
  });

  it("asks only for Skip, or for a session that is not at rest: idle and ready go straight ahead", () => {
    const at = (state: string, more: Record<string, unknown> = {}) => ({ state, ...more });
    for (const id of ["default", "auto", "acceptEdits", "plan"] as const) {
      expect(askBefore(id, at("idle")), `${id} idle`).toBeNull();
      expect(askBefore(id, at("ready")), `${id} ready`).toBeNull();
      expect(askBefore(id, at("working")), `${id} working`).toEqual({ skip: false, busy: true });
      expect(askBefore(id, at("waiting")), `${id} waiting (a permission or a question)`).toEqual({ skip: false, busy: true });
      expect(askBefore(id, at("idle", { background: true })), `${id} idle with background work`).toEqual({ skip: false, busy: true });
      expect(askBefore(id, null), `${id} unknown`).toEqual({ skip: false, busy: true });
      expect(askBefore(id, undefined), `${id} unknown`).toEqual({ skip: false, busy: true });
      expect(askBefore(id, at("attaching")), `${id} not yet known`).toEqual({ skip: false, busy: true });
    }
  });

  it("asks Skip every time, and once only when the session is busy too", () => {
    expect(askBefore("skip", { state: "idle" })).toEqual({ skip: true, busy: false });
    expect(askBefore("skip", { state: "idle" })).toEqual({ skip: true, busy: false });
    expect(askBefore("skip", { state: "working" })).toEqual({ skip: true, busy: true });
    expect(askBefore("skip", null)).toEqual({ skip: true, busy: true });
  });
});

// ---------------------------------------------------------------------------
describe("the menu's rows", () => {
  const draw = (current: Parameters<typeof PermissionMenuRows>[0]["view"]["current"] = "default") => {
    const picked: Array<() => void> = [];
    const choose = vi.fn();
    const m = mount(PermissionMenuRows, { view: { current, choose }, pick: (run: () => void) => { picked.push(run); } });
    return { m, picked, choose };
  };
  const rows = (tree: unknown) => all(tree, el => el.props.role === "menuitemradio");

  it("is five choices in New session's words, Default, Auto, Edits, Plan and Skip permission checks", () => {
    const { m } = draw();
    expect(rows(m.tree).map(r => r.props["data-mode"])).toEqual(["default", "auto", "acceptEdits", "plan", "skip"]);
    expect(rows(m.tree).map(r => textOf(r))).toEqual([
      en["board.newSession.default"], en["board.newSession.modeAuto"], en["board.newSession.modeEdits"], en["board.newSession.modePlan"], en[SKIP_PERMISSIONS_MSG],
    ]);
    // The titles are New session's own: the four modes' tips, and Skip's hint.
    expect(rows(m.tree).map(r => r.props.title)).toEqual([...MODE_CHOICES.map(c => en[c.title as keyof typeof en]), en[SKIP_PERMISSIONS_HINT_MSG]]);
    expect(PERMISSION_CHOICES.map(c => c.id)).toEqual(["default", "auto", "acceptEdits", "plan", "skip"]);
    expect(one(m.tree, el => el.props.role === "group")!.props["aria-label"]).toBe(en["board.stage.permission.name"]);
  });

  it("marks the session's own mode with the check, and no other", () => {
    const unknown = draw(null);
    expect(rows(unknown.m.tree).filter(r => r.props["aria-checked"] === true)).toHaveLength(0);
    expect(all(unknown.m.tree, el => el.props.className === "ts-perm-check")).toHaveLength(0);
    for (const current of ["default", "auto", "acceptEdits", "plan", "skip"] as const) {
      const { m } = draw(current);
      expect(rows(m.tree).filter(r => r.props["aria-checked"] === true).map(r => r.props["data-mode"]), current).toEqual([current]);
      expect(all(m.tree, el => el.props.className === "ts-perm-check"), current).toHaveLength(1);
    }
  });

  it("hands a press to the menu, which closes before the choice runs; pressing the mode it already has does nothing", () => {
    const { m, picked, choose } = draw("plan");
    (rows(m.tree)[1].props.onClick as () => void)();
    expect(picked).toHaveLength(1);
    expect(choose).not.toHaveBeenCalled();
    picked[0]();
    expect(choose).toHaveBeenCalledWith("auto");
    (rows(m.tree)[3].props.onClick as () => void)();
    picked[1]();
    expect(choose, "the current mode").toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
/** The controller alone, on a fake deck. */
function controllerOn({ adopt, end, launch, open }: { adopt?: ReturnType<typeof vi.fn>; end?: ReturnType<typeof vi.fn>; launch?: ReturnType<typeof vi.fn>; open?: ReturnType<typeof vi.fn> } = {}) {
  const s = { snap: null as null | { phase: StagePhase; deckClaude?: { mode: string | null } | null } };
  const clock = { t: 1_000_000 };
  const notices: string[] = [];
  const conns: ConnectOptions[] = [];
  const api = {
    status: vi.fn(), codexUpdated: vi.fn(async () => false),
    open: open ?? vi.fn(async () => OPENED),
    adopt: adopt ?? vi.fn(async () => ADOPTED()),
    launch: launch ?? vi.fn(async (a: { agent: string }) => ({ ok: true, sessionId: a.agent === "claude" ? CLAUDE.sessionId : "", name: a.agent === "claude" ? NAME : "ccdeck-shell-0a1b2c3d", ticket: "t-launch" })),
    endSession: end ?? vi.fn(async () => ({ ok: true, ended: true })),
  };
  const term = {
    cols: 80, rows: 24, write: (_d: unknown, done?: () => void) => { done?.(); }, reset() {}, resize() {}, setTheme() {},
    tmuxVersion() {}, viewAnswers() {}, focus() {}, blur() {}, hasFocus: () => false, applicationCursorKeys: () => false,
    scrollForInput() {}, setFontSize() {}, cell: () => null, screen: () => "", dispose() {},
  } as unknown as StageTerminal;
  const ctl = createTerminalSession({
    ...DEFAULT_DEPS,
    api: api as never,
    connect: o => { conns.push(o); return { sendInput: () => true, sendPaste: () => true, sendSize: () => true, sendColours: () => true, sendClaim: () => true, sendAck: () => true, close() {} } as unknown as TerminalConnection; },
    mount: () => Promise.resolve(term),
    now: () => clock.t,
  }, { onChange: snap => { s.snap = snap as never; }, onNotice: n => { notices.push(n); } }, { asks: true });
  ctl.mount({} as HTMLElement, { theme: {}, fontFamily: "mono" });
  const live = (i: number) => conns[i].onReset?.({ cols: 80, rows: 24, seed: new Uint8Array(0) });
  const hello = (i: number, readOnly: boolean) => conns[i].onHello?.({ sizeOwner: "dock", readOnly } as never);
  return { ctl, s, api, conns, notices, live, hello, clock };
}

const launchClaude = async (c: ReturnType<typeof controllerOn>, options?: Record<string, unknown>) => {
  c.ctl.show({ kind: "launch", agent: "claude", cwd: CLAUDE.cwd, key: "k1", ...(options ? { options } : {}) } as never);
  await flush();
  c.live(0);
  await flush();
};

describe("the restart, in the controller", () => {
  it("is offered for a Claude the deck launched, with the mode it was started in; never for Codex or a plain terminal", async () => {
    const claude = controllerOn();
    await launchClaude(claude, { permissionMode: "plan", model: "opus" });
    expect(claude.s.snap?.deckClaude).toEqual({ mode: "plan" });
    const skipping = controllerOn();
    await launchClaude(skipping, { skipPermissions: true });
    expect(skipping.s.snap?.deckClaude).toEqual({ mode: "skip" });
    const plain = controllerOn();
    await launchClaude(plain);
    expect(plain.s.snap?.deckClaude).toEqual({ mode: "default" });

    for (const agent of ["codex", "shell"]) {
      const c = controllerOn();
      c.ctl.show({ kind: "launch", agent, cwd: "/w", key: "k2" } as never);
      await flush();
      c.live(0);
      await flush();
      expect(c.s.snap?.deckClaude ?? null, agent).toBeNull();
      c.ctl.restartWith({ permissionMode: "plan" });
      await flush();
      expect(c.api.endSession, agent).not.toHaveBeenCalled();
    }
  });

  it("is offered after a reload, for an open of kind A, with no current mode", async () => {
    const c = controllerOn();
    c.ctl.show({ kind: "session", ref: CLAUDE } as never);
    await flush();
    c.hello(0, false);
    c.live(0);
    await flush();
    expect(c.s.snap?.deckClaude).toEqual({ mode: null });
    c.ctl.restartWith({ permissionMode: "plan" });
    await flush(); await flush();
    expect(c.api.endSession).toHaveBeenCalledWith(CLAUDE.sessionId);
    expect(c.s.snap?.deckClaude).toEqual({ mode: "plan" });
  });

  it("is not offered for an open of kind B or D, a read-only open, or a Codex", async () => {
    for (const [what, opened, readOnly, ref] of [
      ["kind B", { ...OPENED, target: { kind: "B", label: "" } }, false, CLAUDE],
      ["kind D", { ...OPENED, target: { kind: "D", label: "" } }, false, CLAUDE],
      ["read-only", OPENED, true, CLAUDE],
      ["Codex", OPENED, false, CODEX],
    ] as const) {
      const c = controllerOn({ open: vi.fn(async () => opened) });
      c.ctl.show({ kind: "session", ref } as never);
      await flush();
      c.hello(0, readOnly);
      c.live(0);
      await flush();
      expect(c.s.snap?.deckClaude ?? null, what).toBeNull();
      c.ctl.restartWith({ permissionMode: "plan" });
      await flush();
      expect(c.api.endSession, what).not.toHaveBeenCalled();
    }
  });

  it("is not offered for another device's session, though its open answers kind A", async () => {
    const c = controllerOn();
    c.ctl.show({ kind: "session", ref: { ...CLAUDE, sessionId: `remote:dev1:${CLAUDE.sessionId}` } } as never);
    await flush();
    c.hello(0, false);
    c.live(0);
    await flush();
    expect(c.s.snap?.deckClaude ?? null).toBeNull();
    c.ctl.restartWith({ permissionMode: "plan" });
    await flush();
    expect(c.api.endSession).not.toHaveBeenCalled();
  });

  it("is still offered after a restart whose answer names no session, and a second restart ends by the same id", async () => {
    const c = controllerOn();
    await launchClaude(c);
    c.ctl.restartWith({ permissionMode: "auto" });
    await flush(); await flush();
    c.live(1);
    await flush();
    expect(c.s.snap?.deckClaude).toEqual({ mode: "auto" });
    c.ctl.restartWith({ permissionMode: "plan" });
    await flush(); await flush();
    expect((c.api.endSession.mock.calls as unknown[][]).map(a => a[0])).toEqual([CLAUDE.sessionId, CLAUDE.sessionId]);
    expect(c.s.snap?.deckClaude).toEqual({ mode: "plan" });
  });

  it("is not offered for a reopen whose target is not kind A", async () => {
    const c = controllerOn({ adopt: vi.fn(async () => ADOPTED("D")) });
    await launchClaude(c);
    c.ctl.restartWith({ permissionMode: "auto" });
    await flush(); await flush();
    expect(c.s.snap?.deckClaude ?? null).toBeNull();
  });

  it("ends the pane's session by its id, waits for the answer, then reopens the SAME conversation with the mode and nothing else", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const end = vi.fn(async (id: string) => { order.push(`end ${id}`); await gate; order.push("ended"); return { ok: true, ended: true }; });
    const adopt = vi.fn(async (...a: unknown[]) => { order.push(`adopt ${JSON.stringify(a[1])}`); return ADOPTED(); });
    const c = controllerOn({ end, adopt });
    await launchClaude(c, { model: "opus", worktree: true, permissionMode: "auto" });
    c.ctl.restartWith({ permissionMode: "plan" });
    await flush();
    expect(end).toHaveBeenCalledWith(CLAUDE.sessionId);
    expect(adopt, "not before the end has answered").not.toHaveBeenCalled();
    expect(c.s.snap?.phase.kind, "the pane is left as it was meanwhile").toBe("live");
    release();
    await flush();
    await flush();
    expect(order).toEqual([`end ${CLAUDE.sessionId}`, "ended", `adopt ${JSON.stringify({ options: { permissionMode: "plan" } })}`]);
    const [ref, api] = adopt.mock.calls[0] as [Ref, { options: Record<string, unknown> }];
    expect(ref).toMatchObject({ sessionId: CLAUDE.sessionId, provider: "claude", cwd: CLAUDE.cwd });
    expect(Object.keys(api.options), "never a model or a worktree").toEqual(["permissionMode"]);
    expect(c.conns).toHaveLength(2);
    expect(c.s.snap?.deckClaude).toEqual({ mode: "plan" });
  });

  it("reopens with no options at all for Default, and with skipPermissions for Skip", async () => {
    const adopt = vi.fn(async () => ADOPTED());
    const c = controllerOn({ adopt });
    await launchClaude(c, { permissionMode: "plan" });
    c.ctl.restartWith({});
    await flush(); await flush();
    expect(adopt.mock.calls[0][1]).toEqual({});
    expect(c.s.snap?.deckClaude?.mode).toBe("default");
    c.live(1);
    await flush();
    c.ctl.restartWith({ skipPermissions: true });
    await flush(); await flush();
    expect(adopt.mock.calls[1][1]).toEqual({ options: { skipPermissions: true } });
    expect(c.s.snap?.deckClaude?.mode).toBe("skip");
  });

  it("goes on when the session was gone already (ended: false) and on a 409 no-console", async () => {
    for (const answer of [{ ok: true, ended: false }, { ok: false, status: 409, error: "No session.", code: "no-console" }]) {
      const adopt = vi.fn(async () => ADOPTED());
      const c = controllerOn({ end: vi.fn(async () => answer), adopt });
      await launchClaude(c);
      c.ctl.restartWith({ permissionMode: "auto" });
      await flush(); await flush();
      expect(adopt, JSON.stringify(answer)).toHaveBeenCalledTimes(1);
    }
  });

  it("does not adopt when the end fails: the pane stays live and says so in its notice", async () => {
    for (const failure of [
      { ok: false, status: 500, error: "boom" }, { ok: false, status: 403, error: "no" }, { ok: false, status: null, error: "unreachable" },
      { ok: false, status: 409, error: "no", code: "no-terminal" }, { ok: false, status: 409, error: "no code" }, { ok: false, status: 400, error: "bad" },
    ]) {
      const adopt = vi.fn(async () => ADOPTED());
      const c = controllerOn({ end: vi.fn(async () => failure), adopt });
      await launchClaude(c);
      c.ctl.restartWith({ permissionMode: "auto" });
      await flush(); await flush();
      expect(adopt, JSON.stringify(failure)).not.toHaveBeenCalled();
      expect(c.notices, JSON.stringify(failure)).toEqual([en["board.stage.full.endFailed"]]);
      expect(c.s.snap?.phase.kind).toBe("live");
      expect(c.s.snap?.deckClaude).toEqual({ mode: "default" });
    }
    const thrown = controllerOn({ end: vi.fn(async () => { throw new Error("network"); }) });
    await launchClaude(thrown);
    thrown.ctl.restartWith({ permissionMode: "auto" });
    await flush(); await flush();
    expect(thrown.api.adopt).not.toHaveBeenCalled();
    expect(thrown.notices).toEqual([en["board.stage.full.endFailed"]]);
  });

  it("tells the user of an adopt that is refused (409) and does not try again by itself", async () => {
    const refused = { ok: false, status: 409, error: "The Command Panel is full.", code: "full" };
    const adopt = vi.fn(async () => refused);
    const c = controllerOn({ adopt });
    await launchClaude(c);
    c.ctl.restartWith({ permissionMode: "plan" });
    await flush(); await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(adopt).toHaveBeenCalledTimes(1);
    expect(c.api.endSession).toHaveBeenCalledTimes(1);
    const phase = c.s.snap!.phase as StagePhase & { message?: string };
    expect(phase.kind, "the pane says it, as any refused reopen").not.toBe("live");
    expect(c.conns, "no connection to the refused reopen").toHaveLength(1);
  });

  it("asks again for a moment while the ended program is on its way out: still running, then reopened in the mode", async () => {
    const answers = [
      { ok: false, status: 409, error: "still-running" },
      { ok: false, status: 409, error: "The terminal is not available here." },
      ADOPTED(),
    ];
    const adopt = vi.fn(async () => answers.shift()!);
    const c = controllerOn({ adopt });
    await launchClaude(c);
    c.ctl.restartWith({ permissionMode: "plan" });
    await flush(); await flush();
    expect(adopt).toHaveBeenCalledTimes(1);
    expect(c.s.snap?.phase.kind, "no card while it asks again").not.toBe("error");
    await vi.advanceTimersByTimeAsync(2_000);
    await flush(); await flush();
    expect(adopt).toHaveBeenCalledTimes(3);
    for (const call of adopt.mock.calls) expect((call as unknown[])[1]).toEqual({ options: { permissionMode: "plan" } });
    expect(c.api.endSession, "ended once").toHaveBeenCalledTimes(1);
    expect(c.conns, "the reopened pane").toHaveLength(2);
    expect(c.s.snap?.deckClaude).toEqual({ mode: "plan" });
  });

  it("stops asking again after a few seconds and tells the user, as any refused reopen", async () => {
    const adopt = vi.fn(async () => ({ ok: false, status: 409, error: "still-running" }));
    const c = controllerOn({ adopt });
    await launchClaude(c);
    c.ctl.restartWith({ permissionMode: "plan" });
    await flush(); await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    await flush(); await flush();
    const asked = adopt.mock.calls.length;
    expect(asked, "more than once").toBeGreaterThan(1);
    expect(asked, "a bounded number of times").toBeLessThanOrEqual(10);
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(adopt.mock.calls.length, "and then never again by itself").toBe(asked);
  });

  it("asks again only within a restart: a Reopen here refused as still running is not asked again", async () => {
    const adopt = vi.fn(async () => ({ ok: false, status: 409, error: "still-running" }));
    const c = controllerOn({ adopt, open: vi.fn(async () => GONE) });
    c.ctl.show({ kind: "session", ref: CLAUDE } as never);
    await flush(); await flush();
    expect(c.s.snap?.phase.kind, "an ended session's card").toBe("not-attachable");
    c.ctl.adopt();
    await flush(); await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(adopt).toHaveBeenCalledTimes(1);
  });

  it("does nothing for a pane that is not live", async () => {
    const c = controllerOn();
    await launchClaude(c);
    c.conns[0].onExit?.({ reason: "ended" });
    await flush();
    c.ctl.restartWith({ permissionMode: "plan" });
    await flush();
    expect(c.api.endSession).not.toHaveBeenCalled();
  });

  it("forgets it when the session ends", async () => {
    const c = controllerOn();
    await launchClaude(c);
    c.conns[0].onExit?.({ reason: "ended" });
    await flush();
    expect(c.s.snap?.deckClaude ?? null).toBeNull();
  });

  it("forgets the last pane's session when another is shown", async () => {
    const c = controllerOn();
    await launchClaude(c);
    expect(c.s.snap?.deckClaude).not.toBeNull();
    c.ctl.show({ kind: "session", ref: CODEX } as never);
    await flush();
    expect(c.s.snap?.deckClaude ?? null).toBeNull();
  });

  it("takes only a deck Claude's name from a reopen's answer, never another word", async () => {
    for (const name of [null, "ccdeck-codex-0a1b2c3d", "ccdeck-shell-0a1b2c3d", "x", "ccdeck-claude-0A1B2C3D"]) {
      const c = controllerOn({ adopt: vi.fn(async () => ADOPTED(name)) });
      await launchClaude(c);
      c.ctl.restartWith({ permissionMode: "auto" });
      await flush(); await flush();
      expect(c.s.snap?.deckClaude ?? null, String(name)).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
/** The stage on a fake deck, showing `show`. */
function stageOn(show: StageShow, { adopt, end, open }: { adopt?: () => Promise<unknown>; end?: () => Promise<unknown>; open?: () => Promise<unknown> } = {}) {
  const body = { id: "body" };
  const slot = { id: "ccdeck-stage-status" };
  (globalThis as Record<string, unknown>).document = { body, activeElement: body, getElementById: (id: string) => (id === slot.id ? slot : null) } as Doc;
  const pressed = { tagName: "BUTTON", focus() {} };
  const rootEl = { contains: (n: unknown) => n === pressed, querySelector: (sel: string) => (sel === "[data-stage-land]" ? pressed : null) };
  let events: StageTerminalEvents | null = null;
  const clock = { t: 1_000_000 };
  const term = {
    cols: 80, rows: 24, write: (_d: unknown, done?: () => void) => { done?.(); }, reset() {}, resize() {}, setTheme() {}, tmuxVersion() {},
    viewAnswers() {}, focus() { events?.onFocusChange(true); }, blur() {}, hasFocus: () => false, applicationCursorKeys: () => false,
    scrollForInput() {}, setFontSize() {}, cell: () => null, screen: () => "", dispose() {},
  } as unknown as StageTerminal;
  const conns: ConnectOptions[] = [];
  const api = {
    status: vi.fn(),
    open: vi.fn(open ?? (async () => OPENED)),
    adopt: vi.fn(adopt ?? (async () => ADOPTED())),
    launch: vi.fn(async (a: { agent: string }) => ({ ok: true, sessionId: a.agent === "claude" ? CLAUDE.sessionId : "", name: a.agent === "claude" ? NAME : "ccdeck-shell-0a1b2c3d", ticket: "t-launch" })),
    endSession: vi.fn(end ?? (async () => ({ ok: true, ended: true }))),
    codexUpdated: vi.fn(async () => false),
  };
  const deps: Partial<SessionDeps> = {
    api: api as never,
    connect: o => { conns.push(o); return { sendInput: () => true, sendPaste: () => true, sendSize: () => true, sendColours: () => true, sendClaim: () => true, sendAck: () => true, close() {} } as unknown as TerminalConnection; },
    mount: (_host, _init, ev) => { events = ev; return Promise.resolve(term); },
    now: () => clock.t,
  };
  const props = {
    show, geometry, cell: ASSUMED_CELL, readToken: () => "", expanded: false, firstRun: false, asksWaiting: false,
    onClose: vi.fn(), onToggleExpand: vi.fn(), onFirstRunDone: vi.fn(), onNewSession: vi.fn(),
    onCols: vi.fn(), onColsReset: vi.fn(), onWantKeys: vi.fn(), takeTypeAhead: () => "", holdsTypeAhead: () => null,
    onStartNew: vi.fn(), onStartIn: vi.fn(), onLaunched: vi.fn(),
    ...(show.kind === "launch" ? { onLaunchAgain: vi.fn() } : {}),
    sessionDeps: deps,
  } as TerminalStageProps;
  const view = mount(TerminalStage, props, {
    commit: tree => {
      const section = one(tree, el => el.type === "section") as Drawn | null;
      const ref = section?.ref as { current: unknown } | undefined;
      if (ref && !ref.current) ref.current = rootEl;
      const stageBody = one(tree, el => el.type === StageBody) as Drawn | null;
      const host = (stageBody?.props as unknown as StageBodyProps | undefined)?.hostRef;
      if (host && !host.current) host.current = {} as HTMLDivElement;
    },
  });
  const header = () => one(view.tree, el => el.type === StageHeader)!.props as unknown as StageHeaderProps;
  const confirm = () => all(view.tree, el => el.type === PermissionConfirm);
  const live = (i: number) => conns[i].onReset?.({ cols: 80, rows: 24, seed: new Uint8Array(0) });
  const show_ = (next: StageShow) => view.rerender({ ...props, show: next });
  return { view, api, conns, header, confirm, live, show: show_, props, clock };
}

const launchShow = (options?: Record<string, unknown>): StageShow =>
  ({ kind: "launch", agent: "claude", cwd: CLAUDE.cwd, name: "paycore", hue: 1, key: "k1", ...(options ? { options } : {}) } as never);

/** A Claude the deck launched, live, which has since arrived on the board in `state`. */
async function deckStage(state: string | null, extra: Record<string, unknown> = {}, deck: Parameters<typeof stageOn>[1] = {}, options?: Record<string, unknown>) {
  const s = stageOn(launchShow(options), deck);
  await flush();
  s.live(0);
  await flush();
  if (state !== null) {
    s.show({ kind: "session", launch: "k1", session: { ref: CLAUDE as never, name: "paycore", hue: 270, status: { state, phrase: state, ...extra } as never } } as never);
    await flush();
  }
  return s;
}

const press = async (s: Awaited<ReturnType<typeof deckStage>>, id: Parameters<typeof adoptOptionsFor>[0]) => {
  s.header().permission!.choose(id);
  await flush();
};
const answer = async (s: Awaited<ReturnType<typeof deckStage>>, yes: boolean) => {
  const props = s.confirm()[0].props as unknown as { onConfirm(): void; onCancel(): void };
  (yes ? props.onConfirm : props.onCancel)();
  await flush(); await flush();
};
const adoptedWith = (s: Awaited<ReturnType<typeof deckStage>>, i = 0) => (s.api.adopt.mock.calls[i] as unknown as [Ref, Record<string, unknown>])[1];

describe("the stage's menu", () => {
  it("offers it, with no mode marked, to a pane that re-attached to a kind A session; none for kind D, Codex or a plain terminal", async () => {
    const attached = stageOn(sessionShow(CLAUDE));
    await flush();
    attached.live(0);
    await flush();
    expect(attached.header().permission?.current).toBeNull();

    const background = stageOn(sessionShow(CLAUDE), { open: async () => ({ ...OPENED, target: { kind: "D", label: "" } }) });
    await flush();
    background.live(0);
    await flush();
    expect(background.header().permission).toBeUndefined();

    const codex = stageOn({ kind: "launch", agent: "codex", cwd: "/w/ledger", name: "ledger", hue: 1, key: "c1" });
    await flush();
    codex.live(0);
    await flush();
    expect(codex.header().permission).toBeUndefined();

    const shell = stageOn({ kind: "launch", agent: "shell", cwd: "/w", name: "shell", hue: 1, key: "s1" });
    await flush();
    shell.live(0);
    await flush();
    expect(shell.header().permission).toBeUndefined();
  });

  it("offers the choices on a Claude the deck launched, its mode marked, and none before the pane is live or after it ends", async () => {
    const s = stageOn(launchShow({ permissionMode: "acceptEdits" }));
    await flush();
    expect(s.header().permission, "still starting").toBeUndefined();
    s.live(0);
    await flush();
    expect(s.header().permission?.current).toBe("acceptEdits");
    s.conns[0].onExit?.({ reason: "ended" });
    await flush();
    expect(s.header().permission, "an ended pane restarts nothing").toBeUndefined();
  });

  it("is kept when the launch arrives on the board as a session", async () => {
    const s = await deckStage("idle", {}, {}, { permissionMode: "plan" });
    expect(s.header().permission?.current).toBe("plan");
  });
});

describe("what asks first", () => {
  it("nothing, for an idle session: Default, Auto, Accept edits and Plan go straight to end, then adopt, with the right options", async () => {
    for (const [id, options] of [["default", {}], ["auto", { options: { permissionMode: "auto" } }], ["acceptEdits", { options: { permissionMode: "acceptEdits" } }], ["plan", { options: { permissionMode: "plan" } }]] as const) {
      const s = await deckStage("idle", {}, {}, { permissionMode: id === "plan" ? "auto" : "plan" });
      await press(s, id);
      expect(s.confirm(), id).toHaveLength(0);
      expect(s.api.endSession, id).toHaveBeenCalledWith(CLAUDE.sessionId);
      await flush();
      expect(s.api.adopt, id).toHaveBeenCalledTimes(1);
      expect(adoptedWith(s), id).toEqual(options);
    }
  });

  it("an idle session that is ready for its first prompt is idle too", async () => {
    const s = await deckStage("ready");
    await press(s, "plan");
    expect(s.confirm()).toHaveLength(0);
    expect(s.api.endSession).toHaveBeenCalledTimes(1);
  });

  it("a working, waiting, background or unknown session asks first, that the session restarts; Cancel starts nothing", async () => {
    const cases: Array<[string, string | null, Record<string, unknown>?]> = [
      ["working", "working"], ["waiting (a permission or a question)", "waiting"], ["background work", "idle", { background: true }],
      ["unknown to the board", "none"], ["not on the board at all", null],
    ];
    for (const [what, state, extra] of cases) {
      const s = await deckStage(state, extra);
      await press(s, "auto");
      expect(s.confirm(), what).toHaveLength(1);
      expect((s.confirm()[0].props as { ask: unknown }).ask, what).toEqual({ skip: false, busy: true });
      expect(s.api.endSession, `${what}: nothing before the answer`).not.toHaveBeenCalled();
      await answer(s, false);
      expect(s.confirm(), `${what}: the question closes`).toHaveLength(0);
      expect(s.api.endSession, what).not.toHaveBeenCalled();
      expect(s.api.adopt, what).not.toHaveBeenCalled();
      await press(s, "auto");
      await answer(s, true);
      expect(s.api.endSession, what).toHaveBeenCalledWith(CLAUDE.sessionId);
      expect(adoptedWith(s), what).toEqual({ options: { permissionMode: "auto" } });
    }
  });

  it("Skip asks every time, with New session's words and a danger button, even for an idle session", async () => {
    const s = await deckStage("idle");
    await press(s, "skip");
    expect(s.confirm()).toHaveLength(1);
    expect((s.confirm()[0].props as { ask: unknown }).ask).toEqual({ skip: true, busy: false });
    expect(s.api.endSession).not.toHaveBeenCalled();
    await answer(s, true);
    expect(adoptedWith(s)).toEqual({ options: { skipPermissions: true } });
    // Never remembered: the same choice, again, asks again.
    s.live(1);
    await flush();
    await press(s, "plan");
    expect(s.confirm(), "no memory of Skip carries to the next choice").toHaveLength(0);
    await flush();
    s.live(2);
    await flush();
    await press(s, "skip");
    expect(s.confirm(), "asked again").toHaveLength(1);
    await answer(s, false);
    expect(s.api.adopt).toHaveBeenCalledTimes(2);
  });

  it("is ONE confirm when Skip is chosen on a working session, with both sentences", async () => {
    const s = await deckStage("working");
    await press(s, "skip");
    expect(s.confirm()).toHaveLength(1);
    expect((s.confirm()[0].props as { ask: unknown }).ask).toEqual({ skip: true, busy: true });
    await answer(s, true);
    expect(s.confirm()).toHaveLength(0);
    expect(s.api.endSession).toHaveBeenCalledTimes(1);
    expect(s.api.adopt).toHaveBeenCalledTimes(1);
  });

  it("draws the dialog with the Skip words as title and sentence, a danger button and Cancel first; a plain restart has a plain button", () => {
    const skip = mount(PermissionAsk, { ask: { skip: true, busy: true }, onConfirm: vi.fn(), onCancel: vi.fn() });
    const text = textOf(skip.tree);
    expect(text).toContain(en[SKIP_PERMISSIONS_MSG]);
    expect(text).toContain(en[SKIP_PERMISSIONS_HINT_MSG]);
    expect(text).toContain(en["board.stage.permission.restartAsk"]);
    const buttons = all(skip.tree, el => el.type === "button" && typeof el.props.className === "string" && /\bbtn\b/.test(el.props.className as string));
    expect(buttons.map(b => b.props.className)).toEqual(["btn", "btn danger"]);
    expect(textOf(buttons[0])).toBe(en["board.clear.cancel"]);
    expect(textOf(buttons[1])).toBe(en[SKIP_PERMISSIONS_MSG]);
    expect(text).not.toMatch(/ask again|remember/i);
    const plain = mount(PermissionAsk, { ask: { skip: false, busy: true }, onConfirm: vi.fn(), onCancel: vi.fn() });
    expect(textOf(plain.tree)).not.toContain(en[SKIP_PERMISSIONS_HINT_MSG]);
    expect(textOf(plain.tree)).toContain(en["board.stage.permission.restartAsk"]);
    expect(all(plain.tree, el => el.props.className === "btn primary").map(b => textOf(b))).toEqual([en["board.stage.permission.restart"]]);
  });
});

describe("failures", () => {
  it("a failed end does not adopt, and the pane stays live", async () => {
    const s = await deckStage("idle", {}, { end: async () => ({ ok: false, status: 500, error: "boom" }) });
    await press(s, "plan");
    await flush();
    expect(s.api.endSession).toHaveBeenCalledTimes(1);
    expect(s.api.adopt).not.toHaveBeenCalled();
    expect(s.header().permission?.current, "still the old mode").toBe("default");
  });

  it("an adopt refused with 409 is told to the user and is not retried", async () => {
    const s = await deckStage("idle", {}, { adopt: async () => ({ ok: false, status: 409, error: "The Command Panel is full.", code: "full" }) });
    await press(s, "plan");
    await flush(); await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(s.api.adopt).toHaveBeenCalledTimes(1);
    expect(s.api.endSession).toHaveBeenCalledTimes(1);
  });
});

describe("nothing is remembered", () => {
  it("writes nothing to any storage over a whole Skip flow, and the code names none of New session's memory", async () => {
    const writes: string[] = [];
    const store = { getItem: () => null, setItem: (k: string) => { writes.push(k); }, removeItem: (k: string) => { writes.push(k); } };
    vi.stubGlobal("localStorage", store);
    try {
      const s = await deckStage("working");
      await press(s, "skip");
      await answer(s, true);
      expect(s.api.adopt).toHaveBeenCalledTimes(1);
      expect(writes).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
    for (const file of ["../permission-mode.ts", "../components/terminal/PermissionMenu.tsx", "../components/terminal/PermissionConfirm.tsx"]) {
      const src = readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
      expect(src, file).not.toMatch(/new-session-memory|localStorage|sessionStorage|saveNewSessionMemory/);
    }
  });
});

// The pane's socket may say `ended` before the restart has finished: that
// ending is the restart's own, never the agent exiting cleanly (which closes
// the pane).
const CLEAN_EXIT = { reason: "ended" as const, exitStatus: 0 };
const LONG = 600_000; // well past CLEAN_END_MIN_LIVE_MS
const held = <T,>() => { let release!: (v: T) => void; const gate = new Promise<T>(r => { release = r; }); return { gate, release }; };

describe("an ending during a restart, in the controller", () => {
  const clean = (c: ReturnType<typeof controllerOn>) => (c.s.snap?.phase as { clean?: boolean }).clean;

  it("(a) ended with status 0 before the end answers: not clean, and reopens once with the chosen options", async () => {
    const end = held<unknown>();
    const c = controllerOn({ end: vi.fn(() => end.gate) });
    await launchClaude(c);
    c.clock.t += LONG;
    c.ctl.restartWith({ permissionMode: "plan" });
    c.conns[0].onExit?.(CLEAN_EXIT);
    await flush();
    expect(clean(c)).toBeUndefined();
    end.release({ ok: true, ended: true });
    await flush(); await flush();
    expect(c.api.adopt).toHaveBeenCalledTimes(1);
    expect((c.api.adopt.mock.calls[0] as unknown[])[1]).toEqual({ options: { permissionMode: "plan" } });
    c.live(1);
    await flush();
    expect(c.s.snap?.phase.kind).toBe("live");
  });

  it("(b) ended with status 0 after the end answered and before the adopt does: the same", async () => {
    const adopt = held<unknown>();
    const c = controllerOn({ adopt: vi.fn(() => adopt.gate) });
    await launchClaude(c);
    c.clock.t += LONG;
    c.ctl.restartWith({ permissionMode: "plan" });
    await flush(); await flush();
    c.conns[0].onExit?.(CLEAN_EXIT);
    await flush();
    expect(clean(c)).toBeUndefined();
    adopt.release(ADOPTED());
    await flush();
    expect(c.api.adopt).toHaveBeenCalledTimes(1);
    c.live(1);
    await flush();
    expect(c.s.snap?.phase.kind).toBe("live");
  });

  it("(c) without a restart an ending with status 0 is clean, as it was", async () => {
    const c = controllerOn();
    await launchClaude(c);
    c.clock.t += LONG;
    c.conns[0].onExit?.(CLEAN_EXIT);
    await flush();
    expect(c.s.snap?.phase).toEqual({ kind: "ended", clean: true });
  });

  it("a failed end after the socket said ended leaves the ended pane, not a clean one", async () => {
    const end = held<unknown>();
    const c = controllerOn({ end: vi.fn(() => end.gate) });
    await launchClaude(c);
    c.clock.t += LONG;
    c.ctl.restartWith({ permissionMode: "plan" });
    c.conns[0].onExit?.(CLEAN_EXIT);
    end.release({ ok: false, status: 500, error: "boom" });
    await flush();
    expect(c.s.snap?.phase).toEqual({ kind: "ended" });
    expect(c.notices).toEqual([en["board.stage.full.endFailed"]]);
    expect(c.api.adopt).not.toHaveBeenCalled();
  });

  it("is forgotten once the restart is over: the next clean ending is clean", async () => {
    const failed = controllerOn({ end: vi.fn(async () => ({ ok: false, status: 500, error: "boom" })) });
    await launchClaude(failed);
    failed.clock.t += LONG;
    failed.ctl.restartWith({ permissionMode: "plan" });
    await flush();
    failed.conns[0].onExit?.(CLEAN_EXIT);
    await flush();
    expect(clean(failed), "after a failed end").toBe(true);

    for (const adopted of [ADOPTED(), { ok: false, status: 409, error: "full", code: "full" }]) {
      const c = controllerOn({ adopt: vi.fn(async () => adopted) });
      await launchClaude(c);
      c.ctl.restartWith({ permissionMode: "plan" });
      await flush(); await flush();
      // A pane reopened after the restart, or reopened by hand after a refusal.
      if (!adopted.ok) continue;
      c.live(1);
      await flush();
      c.clock.t += LONG;
      c.conns[1].onExit?.(CLEAN_EXIT);
      await flush();
      expect(clean(c), "after a reopen").toBe(true);
    }

    const end = held<unknown>();
    const moved = controllerOn({ end: vi.fn(() => end.gate) });
    await launchClaude(moved);
    moved.ctl.restartWith({ permissionMode: "plan" });
    moved.ctl.show({ kind: "session", ref: CODEX } as never);
    await flush();
    moved.live(1);
    await flush();
    moved.clock.t += LONG;
    moved.conns[1].onExit?.(CLEAN_EXIT);
    await flush();
    expect(clean(moved), "after another subject").toBe(true);
  });
});

describe("an ending during a restart, on the stage", () => {
  const onClose = (s: Awaited<ReturnType<typeof deckStage>>) => s.props.onClose as ReturnType<typeof vi.fn>;

  it("(a) keeps the pane open when ended with status 0 arrives before the end answers, and reopens", async () => {
    const end = held<unknown>();
    const s = await deckStage("idle", {}, { end: () => end.gate });
    s.clock.t += LONG;
    await press(s, "plan");
    s.conns[0].onExit?.(CLEAN_EXIT);
    await flush(); await flush();
    expect(onClose(s)).not.toHaveBeenCalled();
    end.release({ ok: true, ended: true });
    await flush(); await flush();
    expect(s.api.adopt).toHaveBeenCalledTimes(1);
    expect(adoptedWith(s)).toEqual({ options: { permissionMode: "plan" } });
    expect(onClose(s)).not.toHaveBeenCalled();
  });

  it("(b) keeps the pane open when it arrives after the end answered and before the adopt does", async () => {
    const adopt = held<unknown>();
    const s = await deckStage("idle", {}, { adopt: () => adopt.gate });
    s.clock.t += LONG;
    await press(s, "plan");
    await flush();
    s.conns[0].onExit?.(CLEAN_EXIT);
    await flush(); await flush();
    adopt.release(ADOPTED());
    await flush(); await flush();
    expect(s.api.adopt).toHaveBeenCalledTimes(1);
    expect(onClose(s)).not.toHaveBeenCalled();
  });

  it("(c) without a restart closes the pane on a clean ending, as before", async () => {
    const s = await deckStage("idle");
    s.clock.t += LONG;
    s.conns[0].onExit?.(CLEAN_EXIT);
    await flush(); await flush();
    expect(onClose(s)).toHaveBeenCalledTimes(1);
  });
});
