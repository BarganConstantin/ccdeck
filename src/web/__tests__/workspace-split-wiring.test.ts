// Internal #102, the pieces around the split's model (workspace-split.test.ts)
// and the stage's (use-stage.test.ts "side by side"): ⇧↵ on a row, the page's
// own drag, where the list and the panes are wired, the sheet, and the words
// in every language.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openBesideOnShiftEnter } from "../components/RailParts";
import { beginDrag, currentDrag, endDrag, foreignDrag, isMoveDrag, isOurDrag, parseMovePayload, MOVE_DRAG, PANE_DRAG, SESSION_DRAG } from "../split-drag";
import { sourceOf } from "./client-source";
import { withoutComments } from "./tsx-scan";
import { sheetParts, sheetText } from "./sheet-source";
import { cascade, el, selects, type El } from "./sheet-cascade";
import { en } from "../i18n/en";
import ro from "../i18n/areas/board/ro";
import de from "../i18n/areas/board/de";
import fr from "../i18n/areas/board/fr";
import es from "../i18n/areas/board/es";
import ptBR from "../i18n/areas/board/pt-BR";
import ja from "../i18n/areas/board/ja";
import ko from "../i18n/areas/board/ko";
import zhCN from "../i18n/areas/board/zh-CN";
import zhTW from "../i18n/areas/board/zh-TW";

const press = (over: Partial<{ key: string; repeat: boolean; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) => ({
  key: "Enter", repeat: false, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false, preventDefault: vi.fn(), ...over,
});

describe("⇧↵ on a row opens the session beside the pane in focus", () => {
  it("opens it, and is the row's only use of the press", () => {
    const beside = vi.fn();
    const e = press();
    expect(openBesideOnShiftEnter("s1", beside)!(e)).toBe(true);
    expect(beside).toHaveBeenCalledWith("s1");
    expect(e.preventDefault).toHaveBeenCalled();
  });

  it("leaves the bare Enter (openKeysOnEnter's), a held one and other chords alone", () => {
    const beside = vi.fn();
    const handler = openBesideOnShiftEnter("s1", beside)!;
    for (const over of [{ shiftKey: false }, { repeat: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { key: "j" }]) {
      const e = press(over);
      expect(handler(e), JSON.stringify(over)).toBe(false);
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
    expect(beside).not.toHaveBeenCalled();
  });

  it("is nothing on the Board, where the list has no beside", () => {
    expect(openBesideOnShiftEnter("s1", undefined)).toBeUndefined();
  });
});

describe("the page's own drag", () => {
  afterEach(() => endDrag());
  const transfer = () => {
    const set = new Map<string, string>();
    return { set, dt: { setData: (t: string, d: string) => { set.set(t, d); }, effectAllowed: "" } };
  };

  it("carries our type and the id, never plain text a terminal would type", () => {
    const { set, dt } = transfer();
    beginDrag({ dataTransfer: dt }, { kind: "session", id: "s1", name: "Fix login" }, undefined);
    // And the move payload other windows read, never text either.
    expect([...set.keys()]).toEqual([SESSION_DRAG, MOVE_DRAG]);
    expect(set.get(SESSION_DRAG)).toBe("s1");
    expect(dt.effectAllowed).toBe("move");
    expect(currentDrag()).toEqual({ kind: "session", id: "s1", name: "Fix login" });
  });

  it("knows a pane's drag from a session's, and a file from the desktop is not ours", () => {
    const { set, dt } = transfer();
    beginDrag({ dataTransfer: dt }, { kind: "pane", id: "p1", name: "Fix login" }, undefined);
    expect([...set.keys()]).toEqual([PANE_DRAG, MOVE_DRAG]);
    expect(isOurDrag([PANE_DRAG])).toBe(true);
    expect(isOurDrag([SESSION_DRAG])).toBe(true);
    expect(isOurDrag(["Files"])).toBe(false);
    expect(isOurDrag(["text/plain"])).toBe(false);
    expect(isOurDrag(null)).toBe(false);
  });

  it("carries a session of another machine by its row id, with the move type another window takes", () => {
    const { set, dt } = transfer();
    beginDrag({ dataTransfer: dt }, { kind: "session", id: "remote:dev1:abc", name: "Mac mini" }, undefined);
    expect([...set.keys()]).toEqual([SESSION_DRAG, MOVE_DRAG]);
    expect(set.get(SESSION_DRAG)).toBe("remote:dev1:abc");
    expect(parseMovePayload(set.get(MOVE_DRAG))).toMatchObject({ sessions: ["remote:dev1:abc"], pane: false });
    expect(currentDrag()).toEqual({ kind: "session", id: "remote:dev1:abc", name: "Mac mini" });
    // The page's own panes read it, and another window sees a move (it reads a
    // drag it did not start as a foreign one).
    expect(isOurDrag([...set.keys()])).toBe(true);
    expect(isMoveDrag([...set.keys()])).toBe(true);
    endDrag();
    expect(foreignDrag([...set.keys()], "x")).toMatchObject({ kind: "session" });
  });

  it("offers the move for a pane that holds a session of another machine, remote id and all", () => {
    const remote = transfer();
    beginDrag({ dataTransfer: remote.dt }, { kind: "pane", id: "p1", name: "x", sessions: ["s1", "remote:dev1:abc"] }, undefined);
    expect([...remote.set.keys()]).toEqual([PANE_DRAG, MOVE_DRAG]);
    expect(parseMovePayload(remote.set.get(MOVE_DRAG))).toMatchObject({ sessions: ["s1", "remote:dev1:abc"], pane: true });
    endDrag();
    const local = transfer();
    beginDrag({ dataTransfer: local.dt }, { kind: "pane", id: "p1", name: "x", sessions: ["s1", "s2"] }, undefined);
    expect(parseMovePayload(local.set.get(MOVE_DRAG))?.sessions).toEqual(["s1", "s2"]);
  });

  it("a local row's drag is as it was: both types, the move payload with its id", () => {
    const { set, dt } = transfer();
    beginDrag({ dataTransfer: dt }, { kind: "session", id: "s1", name: "x" }, undefined);
    expect([...set.keys()]).toEqual([SESSION_DRAG, MOVE_DRAG]);
    expect(parseMovePayload(set.get(MOVE_DRAG))).toMatchObject({ sessions: ["s1"], pane: false });
  });

  it("ends with the drag, dropped or not", () => {
    const { dt } = transfer();
    beginDrag({ dataTransfer: dt }, { kind: "session", id: "s1", name: "x" }, undefined);
    endDrag();
    expect(currentDrag()).toBeNull();
  });
});

describe("where the list and the panes are wired", () => {
  const parts = withoutComments(sourceOf("components/RailParts.tsx"));
  const list = withoutComments(sourceOf("components/SessionList.tsx"));
  const app = withoutComments(sourceOf("App.tsx"));
  const shell = withoutComments(sourceOf("components/terminal/StageShell.tsx"));

  it("drags a row only where it can open beside, and never a row off the board", () => {
    expect(parts).toContain("const beside = removed ? undefined : onOpenBeside;");
    expect(parts).toContain("draggable={beside || reorder ? true : undefined}");
    expect(parts).toContain('beginDrag(e, { kind: "session", id: r.sessionId, name: r.label });');
    expect(parts).toContain("onDragEnd={beside || reorder ? () => { setDragging(false); if (beside) endDrag(); reorder?.end(); } : undefined}");
    expect(list).toContain("onOpenBeside={e.ghost ? undefined : onOpenBeside}");
  });

  it("drags a row of another machine the same way, and keeps what it needs after a drop or ⇧↵", () => {
    // CHANGED ON PURPOSE (pinned rows of another device): a pinned row its
    // device does not list (offline, ended, still connecting) has nothing to
    // open beside, so it is not dragged to a pane.
    expect(list).toContain("onOpenBeside={leaving || away ? undefined : onOpenBeside}");
    expect(shell).toContain('if (dragged.kind === "session" && isRemoteRowId(dragged.id)) keepRemotePane(dragged.id);');
    expect(app).toContain("if (isRemoteRowId(sessionId)) keepRemotePane(sessionId);");
  });

  it("gives the list a beside only in Workspace, with the Command Panel on", () => {
    expect(app).toContain("onOpenBeside={inWorkspace && stage.enabled ? openSessionBeside : undefined}");
    // A row off the board comes back first, as Enter's does.
    expect(app).toMatch(/const openSessionBeside = useCallback\(\(sessionId: string\) => \{\s*if \(removedAgentIds\.has\(sessionId\)\) bringBack\(\[sessionId\]\);\s*(?:if \(isRemoteRowId\(sessionId\)\) keepRemotePane\(sessionId\);\s*)?stage\.openBeside\(sessionId\);/);
    // A kept split closes the panes whose session the deck no longer has, once it has heard its history.
    expect(app).toContain("ready: historyReplayed");
  });

  it("drops a pane where it is, a session already open on its pane, and a new one beside", () => {
    expect(shell).toContain('if (dragged.kind === "pane") stage.movePaneTo(dragged.id, view.pane, view.zone);');
    // CHANGED ON PURPOSE (pane tabs): already in a pane, in any tab, that tab
    // comes back (dropHere finds it, never a second one).
    expect(shell).toContain("else if (view.already || view.move) stage.dropHere(view.pane, dragged.id, { history });");
    // INTERNAL #168: on a pane's edge, an open session moves there (out of its
    // tabs, or its lone pane), as the overlay said; else its tab comes back.
    expect(shell).toContain('if (edge !== "here" && stage.sessionMove && stage.sessionMove(dragged.id, over.pane.id, edge)) {');
    expect(shell).toContain('if ((dragged.kind === "session" || dragged.kind === "shell") && view.move && stage.moveSessionTo(dragged.id, view.pane, view.zone)) return;');
    // With no room for another pane, the overlay says the session opens as a tab.
    expect(shell).toContain('label: t(full ? "board.stage.split.fullTab" : "board.stage.split.noRoomTab", { name: dragged.name })');
    expect(shell).toContain('const has = panes.find(x2 => x2.tabs.some(tab => tab.target?.kind === "session" && terminalSessionId(agents, tab.target.id) === draggedId));');
    expect(shell).toContain('else if (view.zone === "here") stage.dropHere(view.pane, dragged.id, { history });');
    expect(shell).toContain("else stage.openBeside(dragged.id, { at: view.pane, zone: view.zone, history });");
    // Only on the Workspace's cell, never the Board's stage.
    expect(shell).toContain("onDropCapture={fill ? onDrop : undefined}");
  });

  it("closes a tab alone, then the last tab's pane alone when panes stand side by side", () => {
    expect(shell).toMatch(/const close = !fill \? stage\.close\s*: held \? \(\) => stage\.closeTab\(id, held\)\s*: multi \? \(\) => stage\.closePane\(id\) : p\.onBoard \?\? stage\.close;/);
  });

  it("shows, not only speaks, why a fifth session took the pane in focus", () => {
    expect(shell).toContain('<p className="wsp-note" role="status" aria-atomic="true" data-on={stage.splitNote ? true : undefined}>');
    const hook = withoutComments(sourceOf("use-stage.ts"));
    expect(hook).toContain('const why = added ? "board.stage.split.noRoom" : "board.stage.split.full";');
    expect(hook).toContain("setSplitNote(n => ({ text: t(why), n: (n?.n ?? 0) + 1 }));");
    expect(hook).toContain("const id = setTimeout(() => setSplitNote(null), SPLIT_NOTE_MS);");
    expect(sheetText()).toContain(".wsp-note[data-on] { opacity: 1; }");
  });

  it("says why the strip shows tabs when the Workspace is too narrow, and what makes room", () => {
    expect(shell).toContain('{arrangement.why === "narrow" && (');
    expect(shell).toContain('<span className="wsp-why" title={t("board.stage.split.narrowHint")}>');
    expect(shell).toContain('{t("board.stage.split.narrow")}');
  });
});

describe("a pane's tabs", () => {
  const shell = withoutComments(sourceOf("components/terminal/StageShell.tsx"));
  const stage = withoutComments(sourceOf("components/terminal/TerminalStage.tsx"));

  it("draws one stage a pane, switched in place, so a tab not on show holds no terminal socket", () => {
    // The deck keeps 16 terminal sockets at most (terminal-socket.mjs): one a pane,
    // eight panes in each of the main window and a window of its own (CCD-64).
    expect(readFileSync(new URL("../../server/terminal-socket.mjs", import.meta.url), "utf8")).toContain("export const MAX_TERMINALS = 16;");
    expect(shell).toMatch(/\{pane\.tabs\.map\(tab => <LaunchWatch key=\{tab\.key\} target=\{tab\.target\} agents=\{agents\} onFound=\{onFound\} \/>\)\}\s*\{stageFor\(pane\)\}\s*<\/SplitPane>/);
    // A Codex launch in a tab not on show is still found as its own.
    expect(shell).toMatch(/useCodexLaunch\(p\.target, p\.agents, p\.onFound\);\s*return null;/);
    expect(stage).not.toMatch(/\bp\.behind\b/);
  });

  it("names each tab and the pane's stage, the panel they all show, after each other (tablist-contract.test.ts)", () => {
    expect(shell).toContain("id: paneTabId(id, x.key),");
    expect(shell).toContain("const panel = own ? WORKSPACE_PANE_ID : panePanelId(id);");
    expect(shell).toContain("panelId={tabsView ? panel : undefined}");
    expect(shell).toContain("tabbedBy={tabsView ? paneTabId(id, shownTab.key) : undefined}");
    expect(stage).toContain('role={p.tabbedBy ? "tabpanel" : "region"}');
    expect(stage).toContain("aria-labelledby={p.tabbedBy}");
  });

  it("answers a focus request in the pane it was asked for, as one stage always did", () => {
    // CHANGED ON PURPOSE (warm tabs): the pane's request goes to the tab on
    // show only; a tab switched away from is given none (warm-tabs.ts).
    expect(shell).toContain('const asked = multi ? stage.requestFor(pane.id) : shell.phase === "waiting" ? null : shell.focusRequest;');
    expect(shell).toContain("focusRequest={away ? null : request}");
    expect(shell).toContain("onAnnounce={stage.announce}");
  });
});

describe("the sheet", () => {
  const css = sheetText();

  it("is loaded after Workspace's own", () => {
    const order = sheetParts().map(([path]) => path);
    expect(order.indexOf("styles/workspace-split.css")).toBeGreaterThan(order.indexOf("styles/workspace.css"));
    expect(order.indexOf("styles/workspace.css")).toBeGreaterThan(-1);
  });

  it("hides a pane behind the strip without unmounting it, and marks the pane with the keys", () => {
    expect(css).toContain(".wsp-pane[data-hidden],\n.wsp-pane[data-hidden] * { visibility: hidden; pointer-events: none; }");
    expect(css).toContain(".stage-in[data-split] .wsp-pane[data-focused] .ts-head { background: color-mix(in srgb, var(--text) 5%, var(--panel)); }");
    expect(css).toContain(".stage-in[data-split] .wsp-pane:not([data-focused]) .ts-name { color: var(--text-secondary); }");
  });

  it("keeps a hidden pane's terminal out of sight and out of reach, not only the pane", () => {
    // The terminal's host says `visibility: visible` of its own once a frame
    // is drawn, or while one is held. Inheriting the pane's hidden was not
    // enough: at a narrow window the terminal of a tab not on show was drawn
    // over the pane on show. Read as the cascade gives it, so a heavier or
    // later host rule fails here too.
    const chain = (hidden: boolean, host: Record<string, string>, inside: El[] = []): El[] => [
      el("div", ["app"], { attrs: { "data-view": "workspace" } }),
      el("div", ["stage-in"], { attrs: { "data-split": "strip" } }),
      el("div", ["wsp-pane"], { attrs: hidden ? { "data-pane": "p1", "data-hidden": "true", inert: "" } : { "data-pane": "p0" } }),
      el("section", ["ts-stage"], { attrs: { "data-fill": "true" } }),
      el("div", ["ts-body"], { attrs: { "data-frame": "true" } }),
      el("div", ["ts-host"], { attrs: host }),
      ...inside,
    ];
    const at = (c: El[], prop: string) => cascade(sel => selects(sel, c), prop, 1440);
    const hosts = [{ "data-shown": "" }, { "data-held": "" }, { "data-shown": "", "data-after-hold": "" }];
    for (const host of hosts) {
      expect(at(chain(true, host), "visibility"), JSON.stringify(host)).toBe("hidden");
      expect(at(chain(true, host), "pointer-events"), JSON.stringify(host)).toBe("none");
      // The pane on show keeps its terminal in sight.
      expect(at(chain(false, host), "visibility"), JSON.stringify(host)).toBe("visible");
    }
    // And what xterm draws in the host, and where its keys go.
    for (const inner of [el("div", ["xterm-screen"]), el("textarea", ["xterm-helper-textarea"])]) {
      const c = chain(true, { "data-shown": "" }, [el("div", ["terminal", "xterm"]), inner]);
      expect(at(c, "visibility"), inner.classes[0]).toBe("hidden");
      expect(at(c, "pointer-events"), inner.classes[0]).toBe("none");
    }
    // Hidden, never removed: the terminal keeps its size and its socket.
    expect(css).not.toMatch(/\.wsp-pane\[data-hidden\][^{]*\{[^}]*display:\s*none/);
  });

  it("gives the line between panes a hold wider than its pixel, and the cursor that says which way", () => {
    expect(css).toContain('.wsp-divider[data-dir="row"] { cursor: col-resize; }');
    expect(css).toContain('.wsp-divider[data-dir="col"] { cursor: row-resize; }');
    expect(css).toContain('.wsp-divider[data-dir="row"]::before { inset: 0 -4px; }');
  });
});

describe("the words, in every language", () => {
  const KEYS = ["full", "noRoom", "fullTab", "noRoomTab", "maximize", "restore", "strip", "divider", "showAll", "narrow", "narrowHint", "already", "showHere", "openBeside", "openAbove", "openBelow", "moveSwap", "moveBeside", "moveAbove", "moveBelow"]
    .map(k => `board.stage.split.${k}`)
    .concat(["board.stage.tabs.label", "board.stage.tabs.all", "board.keys.firstWorkspaceTab"]);
  const langs: Record<string, Record<string, string>> = { ro, de, fr, es, "pt-BR": ptBR, ja, ko, "zh-CN": zhCN, "zh-TW": zhTW };
  const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();

  it("has every key in English", () => {
    for (const k of KEYS) expect(en[k], k).toBeTruthy();
    expect(en["board.stage.split.openBeside"]).toBe("Open {name} beside");
  });

  for (const [lang, cat] of Object.entries(langs)) {
    it(`says them in ${lang}, with the same {placeholders}`, () => {
      for (const k of KEYS) {
        expect(cat[k], `${lang} ${k}`).toBeTruthy();
        expect(cat[k], `${lang} ${k} is translated`).not.toBe(en[k]);
        expect(holes(cat[k]!), `${lang} ${k}`).toEqual(holes(en[k]!));
      }
    });
  }
});
