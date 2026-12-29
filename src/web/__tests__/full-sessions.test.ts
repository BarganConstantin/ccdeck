// CCD-42: the stage's screen for a start refused `full`.
//
// The deck is running as many sessions as it can. The stage lists what takes
// the places (the Claude and Codex sessions the session host runs, from
// GET /api/terminal/sessions, and the plain terminals that run), lets the
// reader end one — asking first for any that is working, waiting, has a
// question pending or that the board does not know — and, after an End that
// was answered ok, asks the refused start again, once.
//
// The component runs under fake-react with a stand-in for the deck's three
// calls, as the dialogs' tests run (fake-react.ts).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);

import { all, flush, mount, one, textOf, type Drawn } from "./fake-react";
import FullSessions, { type FullSessionsApi, type FullSessionsProps } from "../components/terminal/FullSessions";
import { asksBeforeEnd, fullRows, idleRows, type FullFact } from "../full-sessions";
import type { HostedSession, StartedShell } from "../terminal-api";
import { en } from "../i18n/en";

const sess = (n: string, over: Partial<HostedSession> = {}): HostedSession => ({
  name: `ccdeck-claude-${n.repeat(8)}`, agent: "claude", sessionId: `sid-${n}`, cwd: `/w/${n}`, created: 1, ...over,
});
const shell = (n: string, live = true): StartedShell => ({ name: `ccdeck-shell-${n.repeat(8)}`, key: `k-${n}`, cwd: `/w/term-${n}`, live, created: 1 });

/** What the board says of each conversation id. */
const FACTS: Record<string, FullFact> = {
  "sid-a": { name: "api", state: "idle" },
  "sid-b": { name: "billing", state: "working" },
  "sid-c": { name: "checkout", state: "waiting" },
  "sid-e": { name: "email", state: "idle" },
  "sid-f": { name: "fonts", state: "idle" },
};
const facts = (id: string) => FACTS[id] ?? null;

function deck({ sessions = [] as HostedSession[], shells = [] as StartedShell[], others = 0 } = {}) {
  return {
    listSessions: vi.fn(async () => ({ ok: true as const, sessions, others })),
    listShells: vi.fn(async () => ({ ok: true as const, shells })),
    endTerminal: vi.fn(async (_name: string) => ({ ok: true as const, ended: true })),
  };
}
const asApi = (d: ReturnType<typeof deck>) => d as unknown as FullSessionsApi;

async function stage(d: ReturnType<typeof deck>, over: Partial<FullSessionsProps> = {}) {
  const onRetry = vi.fn();
  const props: FullSessionsProps = {
    onRetry, facts, api: asApi(d),
    children: createChildren(),
    ...over,
  };
  const view = mount(FullSessions, props);
  await flush();
  return { view, onRetry, props };
}
/** What the stage draws beside the list: Try again and Not now. */
function createChildren() {
  return { type: "div", props: { className: "ts-acts", children: ["Try again", "Not now"] } } as unknown as Drawn;
}

const endButton = (tree: unknown, name: string) =>
  one(tree, el => el.type === "button" && el.props["aria-label"] === `End ${name}`);
const named = (tree: unknown, text: string) =>
  one(tree, el => el.type === "button" && textOf(el).trim() === text);
const press = (el: Drawn | null) => {
  expect(el, "the control is drawn").not.toBeNull();
  (el!.props.onClick as () => void)();
};
const rowsOf = (tree: unknown) => all(tree, el => el.type === "li").map(li => textOf(li));
const said = (tree: unknown) => textOf(tree);

beforeEach(() => { vi.clearAllMocks(); });

describe("what takes the places", () => {
  it("says the sentence, then each session with its name, agent, folder and what the board says it is doing", async () => {
    const d = deck({ sessions: [sess("a"), sess("b"), sess("c"), sess("d", { agent: "codex", sessionId: "" })], shells: [shell("1"), shell("2", false)] });
    const { view } = await stage(d);
    expect(said(view.tree)).toContain(en["board.stage.full.lead"]);
    const rows = rowsOf(view.tree);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toContain("api");
    expect(rows[0]).toContain("Claude Code");
    expect(rows[0]).toContain("/w/a");
    expect(rows[0]).toContain("idle");
    expect(rows[1]).toContain("working");
    expect(rows[2]).toContain("waiting");
    // Not on the board (no conversation id yet): the folder's last name, the agent, and unknown.
    expect(rows[3]).toContain("d");
    expect(rows[3]).toContain("Codex");
    expect(rows[3]).toContain(en["board.stage.full.state.unknown"]);
    // A plain terminal that runs: named as the Sessions list names it, no state word; one that ended is not listed.
    expect(rows[4]).toContain("Terminal");
    expect(rows[4]).toContain("/w/term-1");
    expect(rows[4]).not.toContain("idle");
    expect(said(view.tree)).not.toContain("term-2");
  });

  it("keeps Try again and Not now under it, and scrolls by its own list (one list element)", async () => {
    const { view } = await stage(deck({ sessions: [sess("a")] }));
    expect(said(view.tree)).toContain("Try again");
    expect(said(view.tree)).toContain("Not now");
    expect(all(view.tree, el => el.type === "ul")).toHaveLength(1);
  });

  it("lists nothing, and no pointer, until the deck has answered", async () => {
    let answer!: (v: { ok: true; sessions: HostedSession[]; others: number }) => void;
    const d = deck();
    d.listSessions.mockImplementation(() => new Promise(res => { answer = res; }));
    const { view } = await stage(d);
    expect(said(view.tree)).toContain(en["board.stage.full.lead"]);
    expect(said(view.tree)).not.toContain(en["board.stage.full.where"]);
    answer({ ok: true, sessions: [sess("a")], others: 0 });
    await flush();
    expect(rowsOf(view.tree)).toHaveLength(1);
  });
});

describe("full, End, and the launch asked again once (CCD-42)", () => {
  it("ends an idle row at once with its name, and the refused launch is asked once more, and starts", async () => {
    const d = deck({ sessions: [sess("a"), sess("b")] });
    // The stage's launch: refused `full` the first time, started the second.
    const outcomes: string[] = [];
    const launch = vi.fn(async () => { outcomes.push(launch.mock.calls.length === 1 ? "full" : "started"); });
    await launch();
    expect(outcomes).toEqual(["full"]);
    const { view } = await stage(d, { onRetry: () => { void launch(); } });
    press(endButton(view.tree, "api"));
    await flush();
    expect(d.endTerminal).toHaveBeenCalledTimes(1);
    expect(d.endTerminal).toHaveBeenCalledWith("ccdeck-claude-aaaaaaaa");
    expect(launch, "asked again exactly once").toHaveBeenCalledTimes(2);
    expect(outcomes).toEqual(["full", "started"]);
  });

  it("shows a fresh list when the retry is refused `full` again, and never retries by itself", async () => {
    const d = deck({ sessions: [sess("a"), sess("b")] });
    const { view, onRetry, props } = await stage(d);
    press(endButton(view.tree, "api"));
    await flush();
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(d.listSessions).toHaveBeenCalledTimes(1);
    // The stage works on the retry (a Reopen's card stays up, busy): nothing is asked of the deck meanwhile.
    view.rerender({ ...props, busy: true });
    await flush();
    expect(d.listSessions).toHaveBeenCalledTimes(1);
    // Refused `full` again: the same card, no longer busy, asks afresh.
    d.listSessions.mockImplementation(async () => ({ ok: true as const, sessions: [sess("b")], others: 0 }));
    view.rerender({ ...props, busy: false });
    await flush();
    expect(d.listSessions).toHaveBeenCalledTimes(2);
    expect(d.listShells).toHaveBeenCalledTimes(2);
    expect(rowsOf(view.tree)).toHaveLength(1);
    expect(rowsOf(view.tree)[0]).toContain("billing");
    await new Promise(r => setTimeout(r, 30));
    expect(onRetry, "no timer, no second retry").toHaveBeenCalledTimes(1);
  });

  it("does not retry, and says so, when the End was refused; the list stays", async () => {
    const d = deck({ sessions: [sess("a"), sess("e")] });
    d.endTerminal.mockResolvedValue({ ok: false } as never);
    const { view, onRetry } = await stage(d);
    press(endButton(view.tree, "api"));
    await flush();
    expect(onRetry).not.toHaveBeenCalled();
    expect(said(view.tree)).toContain(en["board.stage.full.endFailed"]);
    expect(rowsOf(view.tree)).toHaveLength(2);
    // Pressing again is allowed.
    d.endTerminal.mockResolvedValue({ ok: true, ended: true } as never);
    press(endButton(view.tree, "api"));
    await flush();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("treats an End that throws as refused", async () => {
    const d = deck({ sessions: [sess("a")] });
    d.endTerminal.mockRejectedValue(new Error("offline"));
    const { view, onRetry } = await stage(d);
    press(endButton(view.tree, "api"));
    await flush();
    expect(onRetry).not.toHaveBeenCalled();
    expect(said(view.tree)).toContain(en["board.stage.full.endFailed"]);
  });
});

describe("ending one that is not idle asks first", () => {
  const cases: Array<[string, HostedSession, string, string]> = [
    ["working", sess("b"), "billing", en["board.stage.full.ask.working"].replace("{name}", "billing")],
    ["waiting (a permission or a question)", sess("c"), "checkout", en["board.stage.full.ask.waiting"].replace("{name}", "checkout")],
    ["unknown to the board", sess("d"), "d", en["board.stage.full.ask.unknown"].replace("{name}", "d")],
  ];
  for (const [what, session, name, sentence] of cases) {
    it(`${what}: the End asks, Cancel does nothing, the confirmation ends it and the launch is asked once more`, async () => {
      const d = deck({ sessions: [session, sess("a")] });
      const { view, onRetry } = await stage(d);
      press(endButton(view.tree, name));
      await flush();
      expect(d.endTerminal, "asked, not ended").not.toHaveBeenCalled();
      expect(said(view.tree)).toContain(sentence);
      press(named(view.tree, en["common.cancel"]));
      await flush();
      expect(d.endTerminal).not.toHaveBeenCalled();
      expect(onRetry).not.toHaveBeenCalled();
      expect(rowsOf(view.tree), "the list is back").toHaveLength(2);
      press(endButton(view.tree, name));
      press(named(view.tree, en["board.stage.full.confirm"]));
      await flush();
      expect(d.endTerminal).toHaveBeenCalledTimes(1);
      expect(d.endTerminal).toHaveBeenCalledWith(session.name);
      expect(onRetry).toHaveBeenCalledTimes(1);
    });
  }

  it("a plain terminal ends at once through the same route as the list's, with no question", async () => {
    const d = deck({ shells: [shell("1")] });
    const { view, onRetry } = await stage(d);
    press(endButton(view.tree, "Terminal · term-1"));
    await flush();
    expect(d.endTerminal).toHaveBeenCalledWith("ccdeck-shell-11111111");
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("End idle sessions (N)", () => {
  it("is offered for two idle ones or more, never for one", async () => {
    expect(named((await stage(deck({ sessions: [sess("a")] }))).view.tree, "End idle sessions (1)")).toBeNull();
    const one1 = await stage(deck({ sessions: [sess("a"), sess("b"), sess("c")] }));
    expect(all(one1.view.tree, el => el.type === "button" && textOf(el).startsWith("End idle")), "one idle among working and waiting").toHaveLength(0);
    const two = await stage(deck({ sessions: [sess("a"), sess("e")] }));
    expect(named(two.view.tree, "End idle sessions (2)")).not.toBeNull();
  });

  it("names N in one confirmation, ends only the idle ones, never a working, waiting or unknown one, and asks once more", async () => {
    const d = deck({ sessions: [sess("a"), sess("b"), sess("c"), sess("d"), sess("e"), sess("f")], shells: [shell("1")] });
    const { view, onRetry } = await stage(d);
    press(named(view.tree, "End idle sessions (3)"));
    await flush();
    expect(d.endTerminal).not.toHaveBeenCalled();
    expect(said(view.tree)).toContain(en["board.stage.full.askIdle"].replace("{count}", "3"));
    press(named(view.tree, en["common.cancel"]));
    await flush();
    expect(d.endTerminal, "Cancel ends nothing").not.toHaveBeenCalled();
    expect(onRetry).not.toHaveBeenCalled();
    press(named(view.tree, "End idle sessions (3)"));
    press(named(view.tree, "End 3 sessions"));
    await flush();
    expect(d.endTerminal.mock.calls.map(c => c[0]).sort()).toEqual([
      "ccdeck-claude-aaaaaaaa", "ccdeck-claude-eeeeeeee", "ccdeck-claude-ffffffff",
    ]);
    expect(onRetry, "one retry for the whole batch").toHaveBeenCalledTimes(1);
  });

  it("stops at the first End the deck refuses, and still asks once more when one place was freed", async () => {
    const d = deck({ sessions: [sess("a"), sess("e"), sess("f")] });
    d.endTerminal.mockResolvedValueOnce({ ok: true, ended: true }).mockResolvedValueOnce({ ok: false } as never);
    const { view, onRetry } = await stage(d);
    press(named(view.tree, "End idle sessions (3)"));
    press(named(view.tree, "End 3 sessions"));
    await flush();
    expect(d.endTerminal).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("when nothing can be ended", () => {
  it("an empty list: the sentence, where to end sessions, Try again and Not now", async () => {
    const { view } = await stage(deck());
    expect(rowsOf(view.tree)).toHaveLength(0);
    expect(said(view.tree)).toContain(en["board.stage.full.lead"]);
    expect(said(view.tree)).toContain(en["board.stage.full.where"]);
    expect(said(view.tree)).not.toContain(en["board.stage.full.others"].split("{count}")[0]!);
    expect(said(view.tree)).toContain("Try again");
  });

  it("says how many other sessions use places that the deck cannot end", async () => {
    const { view } = await stage(deck({ others: 4 }));
    expect(said(view.tree)).toContain(en["board.stage.full.others"].replace("{count}", "4"));
    expect(said(view.tree)).toContain(en["board.stage.full.where"]);
  });

  it("a list the deck would not give (a remote or LAN viewer, an old deck, no answer) reads as empty", async () => {
    const d = deck({ others: 9 });
    d.listSessions.mockResolvedValue({ ok: false, status: 403, error: "no", code: "shell-local-only" } as never);
    d.listShells.mockRejectedValue(new Error("offline"));
    const { view } = await stage(d);
    expect(rowsOf(view.tree)).toHaveLength(0);
    expect(said(view.tree)).toContain(en["board.stage.full.where"]);
    expect(said(view.tree), "nothing is claimed about others it could not read").not.toContain("9");
  });

  it("a terminal that runs is still something to end when the host lists no session", async () => {
    const { view } = await stage(deck({ shells: [shell("1")] }));
    expect(rowsOf(view.tree)).toHaveLength(1);
    expect(said(view.tree)).not.toContain(en["board.stage.full.where"]);
  });
});

describe("the rows' rules (full-sessions.ts)", () => {
  const rows = fullRows(
    [sess("a"), sess("b"), sess("c"), sess("d"), sess("e", { sessionId: "" })],
    [shell("1"), shell("2", false)],
    facts,
    s => `T ${s.key}`,
  );

  it("builds a row for each hosted session, then each live terminal; a session the board lacks is unknown, named by its folder", () => {
    expect(rows.map(r => [r.name, r.state])).toEqual([
      ["api", "idle"], ["billing", "working"], ["checkout", "waiting"], ["d", "unknown"], ["e", "unknown"], ["T k-1", null],
    ]);
  });

  it("asks before ending anything an agent is not idle in, and never for a terminal", () => {
    expect(rows.map(asksBeforeEnd)).toEqual([false, true, true, true, true, false]);
  });

  it("calls idle only what the board says is idle", () => {
    expect(idleRows(rows).map(r => r.name)).toEqual(["api"]);
  });
});
