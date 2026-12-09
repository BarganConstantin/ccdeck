// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RailRow, type RailRowProps } from "../components/RailParts";
import SessionList, { buildRows, type Row } from "../components/SessionList";
import StageHeader, { type StageHeaderProps } from "../components/terminal/StageHeader";
import { ToolRow } from "../components/chat/ChatTurn";
import { ChevronRightGlyph, FileGlyph, SearchGlyph, ToolTerminalGlyph } from "../components/chat/chat-icons";
import type { ChatTurn } from "../components/chat/chat-model";
import { applyEvent, initialState, type GraphState } from "../reducer";
import type { HookPayload } from "../types";
import { resetSessionsSeen } from "../session-seen";
import { setLanguage } from "../i18n";
import type { PaneLink } from "../workspace-split";
import { compactRowContexts } from "../rail-row-copy";

const NOW = new Date(2026, 10, 17, 15, 0, 30).getTime();
const TASK = "Repair keyboard navigation in the workspace";
const noop = () => {};
const row = (over: Partial<Row> = {}): Row => ({
  sessionId: "session-a", label: "Workspace navigation", folder: "web-api",
  task: TASK, state: "active", toolCount: 2, cost: 0,
  startedAt: NOW - 60_000, lastActivity: NOW - 1_000,
  plan: null, planTitle: "", ...over,
});
const drawRow = (over: Partial<RailRowProps> = {}) => renderToStaticMarkup(createElement(RailRow, {
  row: row(), group: 2, now: NOW, compact: true,
  selected: false, removed: false, leaving: false, landNonce: null,
  onSelect: noop, ...over,
}));

// Exclude tooltips and screen-reader-only spans: finding a prompt somewhere in
// the HTML would pass even when the only distinguishing words are invisible.
const text = (html: string) => html.replace(/<[^>]+>/g, "");
const visibleText = (html: string) => text(html
  .replace(/<span class="vis-hidden">[\s\S]*?<\/span>/g, "")
  .replace(/<svg\b[\s\S]*?<\/svg>/g, ""));
const rowButton = (html: string, id: string): string => {
  const found = [...html.matchAll(/<button\b[^>]*data-session="([^"]+)"[^>]*>[\s\S]*?<\/button>/g)]
    .find(match => match[1] === id)?.[0];
  expect(found, `session ${id} has a rendered row`).toBeDefined();
  return found!;
};
const badge = (html: string): string => {
  const found = html.match(/<span class="pane-badge"[^>]*>[\s\S]*?<\/span><\/span>/g) ?? [];
  expect(found).toHaveLength(1);
  return found[0];
};
const drawHeader = (paneLink?: PaneLink) => renderToStaticMarkup(createElement(StageHeader, {
  identity: "session:session-a", name: "Workspace navigation", provider: "claude",
  status: { state: "working", phrase: "working" }, keysOwner: "board",
  chordLabel: "Ctrl+]", canType: true, expanded: false, takeover: false,
  onKeys: noop, onExpand: noop, onClose: noop, paneLink,
} satisfies StageHeaderProps));

beforeEach(() => {
  setLanguage("en");
  resetSessionsSeen();
});

describe("compact session rows", () => {
  it("holds replayed rows until the initial history is complete", () => {
    const state = initialState();
    addSession(state, "replayed", "History row", TASK, "claude", "/repo/web-api");
    const draw = (historyReady: boolean) => renderToStaticMarkup(createElement(SessionList, {
      state, now: NOW, historyReady, selectedIds: new Set<string>(), onSelect: noop, onClose: noop,
    }));
    const loading = draw(false);
    expect(loading).toContain('aria-busy="true"');
    expect(loading).not.toContain('data-session="replayed"');
    expect(loading).not.toContain('class="sl-empty');
    expect(rowButton(draw(true), "replayed")).toContain("History row");
  });

  it("uses group headings instead of technical suffixes until look-alikes share a group", () => {
    const rows = [row({ sessionId: "same-aude" }), row({ sessionId: "same-ting" })];
    const groups = new Map([["same-aude", 2 as const], ["same-ting", 0 as const]]);
    const apart = compactRowContexts(rows, groups);
    for (const context of apart.values()) {
      expect(context.detail).toBe("none");
      expect(context.twin).toBeUndefined();
      expect(context.idTail).toBeUndefined();
    }
    const drawn = drawRow({ row: rows[0], context: apart.get("same-aude") });
    expect(visibleText(drawn)).not.toContain("web-api");
    expect(drawn).not.toContain('class="sl-suffix"');
    groups.set("same-ting", 2);
    const together = compactRowContexts(rows, groups);
    expect(together.get("same-aude")?.idTail).toBe("aude");
    expect(together.get("same-ting")?.idTail).toBe("ting");
  });
  it("keeps a named session on one line, with project and task accessible", () => {
    const out = drawRow();
    expect(out).toContain('data-compact="true"');
    expect(out).toContain('data-one-line="true"');
    expect(out).not.toContain("sl-line2");
    expect(visibleText(out)).toContain("Workspace navigation");
    expect(visibleText(out)).not.toContain("web-api");
    expect(visibleText(out)).not.toContain(TASK);
    expect(out).toContain(`<span class="vis-hidden">web-api · ${TASK}</span>`);
    expect(out).not.toContain('class="sl-project"');
    expect(out).toMatch(/title="[^"]*Repair keyboard navigation in the workspace/);
    expect(text(out).split(TASK)).toHaveLength(2);
    expect(text(out).split("web-api")).toHaveLength(2);
  });

  it("does not repeat project labels when provider avatars distinguish equal titles", () => {
    const state = initialState();
    addSession(state, "claude-api", "Rate limiter", TASK, "claude", "/repo/web-api");
    addSession(state, "codex-mobile", "Rate limiter", TASK, "codex", "/repo/mobile-app");
    const out = renderToStaticMarkup(createElement(SessionList, { state, now: NOW,
      selectedIds: new Set<string>(), onSelect: noop, onClose: noop, onOpenKeys: noop }));
    for (const id of ["claude-api", "codex-mobile"]) {
      const button = rowButton(out, id);
      expect(button).toContain('data-one-line="true"');
      expect(button).not.toContain('class="sl-line2');
      expect(button).toContain("provider-avatar");
      expect(visibleText(button)).not.toMatch(/web-api|mobile-app/);
    }
  });

  it("retains explicitly requested context on the wide row", () => {
    const out = drawRow({ compact: false, showContext: true });
    expect(out).toContain('class="sl-line2"');
    expect(out).not.toContain('data-one-line="true"');
    expect(visibleText(out)).toContain(`web-api · ${TASK}`);
    expect(text(out).split(TASK)).toHaveLength(2);
    expect(text(out).split("web-api")).toHaveLength(2);
    expect(out).not.toContain(`<span class="vis-hidden">web-api · ${TASK}</span>`);
  });

  it("keeps the compact row on one line even when context is requested", () => {
    const out = drawRow({ compact: true, showContext: true });
    expect(out).not.toContain("sl-line2");
    expect(out).toContain('data-one-line="true"');
    expect(visibleText(out)).not.toContain(TASK);
    expect(out).toContain(`<span class="vis-hidden">web-api · ${TASK}</span>`);
  });

  it("preserves the wide row's task detail when compact is omitted", () => {
    const out = drawRow({ compact: undefined });
    expect(out).not.toContain('data-compact="true"');
    expect(out).toContain('class="sl-line2"');
    expect(visibleText(out)).toContain(`web-api · ${TASK}`);
  });

  it("says a waiting tool and its argument in the tooltip and to a screen reader, not on a second line", () => {
    const out = drawRow({ group: 0, row: row({ waiting: {
      kind: "permission", message: "Allow the test command?", since: NOW - 5_000,
      tool: { name: "Bash", preview: "npm test -- workspace" },
    } }) });
    expect(out).not.toContain("sl-line2");
    expect(out).toContain('data-one-line="true"');
    expect(visibleText(out)).not.toContain("npm test -- workspace");
    expect(out).toMatch(/class="vis-hidden">[^<]*Bash · npm test -- workspace</);
    expect(out.match(/\btitle="([^"]*)"/)?.[1]).toContain("npm test -- workspace");
  });

  it.each([false, true])("keeps a true waiting twin's clock after its name and its command spoken in pane 3 when active=%s", active => {
    const startedAt = NOW - 30 * 60_000;
    const clock = new Date(startedAt).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const out = drawRow({ group: 0, pane: { number: 3, active }, row: row({
      provider: "codex", twin: "second", startedAt,
      waiting: {
        kind: "permission", message: "Allow the test command?", since: NOW - 27 * 60_000,
        tool: { name: "Bash", preview: "npm test -- workspace" },
      },
    }) });
    expect(out).not.toContain("sl-line2");
    expect(out).toMatch(/class="vis-hidden">[^<]*Bash · npm test -- workspace</);
    expect(out).toContain("sl-suffix");
    expect(out).not.toContain("pane-badge");
    expect(visibleText(out)).toContain(clock);
    expect(visibleText(out)).toContain("27m");
    const tooltip = out.match(/\btitle="([^"]*)"/)?.[1];
    expect(tooltip).toContain("Started ");
    expect(tooltip).toContain(clock);
    expect(tooltip).toContain(active ? "Active pane 3" : "Pane 3");
    expect(out).toContain(`<span class="vis-hidden">${active ? "Active pane 3" : "Pane 3"}</span>`);
    expect(out).toContain('data-one-line="true"');
  });

  it("says a waiting question in the tooltip and to a screen reader, not on a second line", () => {
    const out = drawRow({ group: 0, row: row({ waiting: {
      kind: "asked", message: "Which pane should receive the session?", since: NOW - 5_000,
    } }) });
    expect(out).not.toContain("sl-line2");
    expect(visibleText(out)).not.toContain("Which pane should receive the session?");
    expect(out).toMatch(/class="vis-hidden">[^<]*Which pane should receive the session\?/);
    expect(out.match(/\btitle="([^"]*)"/)?.[1]).toContain("Which pane should receive the session?");
  });

  it("keeps partial failure counts after the name, muted, on the one line", () => {
    const out = drawRow({ group: 3, row: row({ state: "done", toolErrorCount: 2 }) });
    expect(out).toContain('data-glyph="partial"');
    expect(out).not.toContain("sl-line2");
    expect(out).toMatch(/class="sl-suffix">Done · <span class="sl-failed">2 failed<\/span><\/span>/);
    expect(visibleText(out)).not.toContain(TASK);
    expect(out).toContain(`<span class="vis-hidden">web-api · ${TASK}</span>`);
  });

  it("keeps an errored session on one line, its task spoken", () => {
    const out = drawRow({ group: 3, row: row({ state: "err", toolErrorCount: 0 }) });
    expect(out).toContain('data-glyph="error"');
    expect(out).not.toContain("sl-line2");
    expect(out).toContain('data-one-line="true"');
    expect(out).toContain(`<span class="vis-hidden">web-api · ${TASK}</span>`);
  });

  it("puts a twin's distinguishing start time after its name, not under it", () => {
    const out = drawRow({ row: row({ twin: "second" }) });
    expect(out).not.toContain("sl-line2");
    expect(out).toContain('data-one-line="true"');
    expect(out).toMatch(/<span class="sl-label">Workspace navigation<\/span><span class="sl-suffix">[^<]+<\/span>/);
    expect(visibleText(out)).not.toContain(TASK);
    expect(out).toContain(`<span class="vis-hidden">web-api · ${TASK}</span>`);
  });

  it("keeps a removed session's status after its name, on the one line", () => {
    const out = drawRow({ removed: true });
    expect(out).not.toContain("sl-line2");
    expect(out).toContain('data-one-line="true"');
    expect(out).toMatch(/class="sl-suffix"><span class="sl-off">off the board<\/span><\/span>/);
    expect(visibleText(out)).not.toContain(TASK);
  });

  it("speaks the prompt when the session has only its folder as a title", () => {
    const out = drawRow({ row: row({ label: "web-api", folder: undefined }) });
    expect(out).not.toContain("sl-line2");
    expect(out).toContain('data-one-line="true"');
    expect(visibleText(out)).not.toContain(TASK);
    expect(out).toContain(`<span class="vis-hidden">${TASK}</span>`);
  });
});

function addSession(state: GraphState, id: string, title: string, prompt: string, provider?: HookPayload["provider"], cwd = "/repo/web-api"): void {
  const send = (payload: HookPayload) => applyEvent(state, {
    seq: state.lastSeq + 1, receivedAt: NOW - 1_000 + state.lastSeq,
    source: "hook", payload: { session_id: id, ...payload },
  });
  send({ hook_event_name: "SessionStart", cwd, provider });
  send({ hook_event_name: "UserPromptSubmit", prompt });
  send({ hook_event_name: "SessionNamed", sessionName: null, sessionTitle: title });
}

describe("compact session provider identity", () => {
  it.each([
    { provider: "claude" as const, name: "Claude Code", asset: "claude-code.svg", title: "Review Codex support" },
    { provider: "codex" as const, name: "Codex", asset: "codex.svg", title: "Review Claude support" },
  ])("carries the actual $provider provider through buildRows to the avatar", ({ provider, name, asset, title }) => {
    const state = initialState();
    addSession(state, "provider-session", title, TASK, provider);
    expect(buildRows(state, NOW).find(r => r.sessionId === "provider-session")?.provider).toBe(provider);
    const out = renderToStaticMarkup(createElement(SessionList, {
      state, now: NOW, selectedIds: new Set<string>(), onSelect: noop,
      onClose: noop, onOpenKeys: noop,
    }));
    const button = rowButton(out, "provider-session");
    const avatar = button.match(/<span\b[^>]*class="provider-avatar"[^>]*>/g) ?? [];
    expect(avatar).toHaveLength(1);
    expect(avatar[0]).toContain(`data-provider="${provider}"`);
    expect(avatar[0]).toContain('role="img"');
    expect(avatar[0]).toContain(`aria-label="${name}"`);
    expect(avatar[0]).toContain(`title="${name}"`);
    const style = avatar[0].match(/\bstyle="([^"]+)"/)?.[1];
    expect(style).toContain("--provider-mark:url(");
    expect(style).toContain(`/assets/providers/${asset}`);
    expect(style).not.toMatch(/https?:\/\//);
    expect(button).not.toMatch(/<img\b/);
    expect(button.indexOf(avatar[0])).toBeLessThan(button.indexOf('class="sl-text"'));
    expect(button.match(/data-glyph=/g)).toHaveLength(1);
    expect(button.indexOf('data-glyph="working"')).toBeGreaterThan(button.indexOf('class="sl-row-status"'));
    expect(visibleText(button)).toContain(title);
  });

  it("uses Claude Code for legacy rows without a provider", () => {
    const out = drawRow();
    const avatar = out.match(/<span\b[^>]*class="provider-avatar"[^>]*>/g) ?? [];
    expect(avatar).toHaveLength(1);
    expect(avatar[0]).toContain('data-provider="claude"');
    expect(avatar[0]).toContain('role="img"');
    expect(avatar[0]).toContain('aria-label="Claude Code"');
    expect(avatar[0]).toContain('title="Claude Code"');
    expect(avatar[0]).toMatch(/style="[^"]*--provider-mark:url\([^\n]*\/assets\/providers\/claude-code\.svg/);
    expect(out).not.toMatch(/<img\b/);
  });

  it("keeps the Board row's leading status mark", () => {
    const out = drawRow({ compact: false, row: row({ provider: "codex" }) });
    expect(out).not.toContain("provider-avatar");
    expect(out.match(/data-glyph=/g)).toHaveLength(1);
    expect(out.indexOf('data-glyph="working"')).toBeLessThan(out.indexOf('class="sl-text"'));
  });
});

describe("compact SessionList title collisions", () => {
  const title = "Review the shared workspace navigation and keyboard behavior";
  it.each([title, `  ${title.toUpperCase()}  `])("keeps matching full titles on one line, each task spoken: %s", otherTitle => {
    const state = initialState();
    addSession(state, "first", title, "Repair keyboard focus");
    addSession(state, "second", otherTitle, "Fix pane resizing");
    const out = renderToStaticMarkup(createElement(SessionList, {
      state, now: NOW, selectedIds: new Set<string>(), onSelect: noop,
      onClose: noop, onOpenKeys: noop,
    }));
    for (const [id, prompt] of [["first", "Repair keyboard focus"], ["second", "Fix pane resizing"]]) {
      const button = rowButton(out, id);
      expect(button).toContain('data-compact="true"');
      expect(button).not.toContain("sl-line2");
      expect(button).toContain('data-one-line="true"');
      expect(visibleText(button)).not.toContain(prompt);
      expect(button).toContain(`<span class="vis-hidden">web-api · ${prompt}</span>`);
      expect(button).not.toContain("sl-suffix"); // Different tasks are not twins.
      expect(text(button).split(prompt)).toHaveLength(2);
    }
  });

  it("uses provider identity for cross-project titles and keeps exact context in the tooltip", () => {
    const state = initialState();
    const prompt = "Synthesize the rate limiter\nKeep this complete second line accessible.";
    addSession(state, "first", "Rate limiter", prompt, "claude", "/repo/web-api");
    addSession(state, "second", "Rate limiter", prompt, "codex", "/repo/mobile-app");
    const rows = buildRows(state, NOW);
    const draw = (workspace: boolean) => renderToStaticMarkup(createElement(SessionList, {
      state, now: NOW, selectedIds: new Set<string>(), onSelect: noop, onClose: noop,
      ...(workspace ? { onOpenKeys: noop } : {}),
    }));
    for (const r of rows) {
      const button = rowButton(draw(true), r.sessionId);
      expect(visibleText(button)).not.toContain(r.folder);
      expect(visibleText(button)).not.toContain("Synthesize");
      expect(button).not.toContain("sl-suffix");
      expect(button).toContain('data-one-line="true"');
      expect(button).toContain(`<span class="vis-hidden">${r.folder} · ${prompt}</span>`);
      expect(button.match(/\btitle="([^"]*)"/)?.[1]).toContain(r.exactHover);
      expect(button).toMatch(/title="[^"]*Keep this complete second line accessible/);
      // CHANGED ON PURPOSE (#2637): the Board draws the same compact row as
      // Workspace; it was the legacy two-line row with its start time.
      const board = rowButton(draw(false), r.sessionId);
      expect(visibleText(board)).toBe(visibleText(button));
      expect(board).toContain('data-compact="true"');
      expect(board).toContain('data-one-line="true"');
      expect(board).not.toContain("sl-suffix");
      expect(board).toContain(`<span class="vis-hidden">${r.folder} · ${prompt}</span>`);
      expect(board.match(/\btitle="([^"]*)"/)?.[1]).toBe(button.match(/\btitle="([^"]*)"/)?.[1]);
    }
  });

  it("uses distinct suffixes instead of repeated identical clocks on true twins", () => {
    const state = initialState();
    addSession(state, "first", "Rate limiter", TASK, "claude");
    addSession(state, "second", "Rate limiter", TASK, "claude");
    const out = renderToStaticMarkup(createElement(SessionList, {
      state, now: NOW, selectedIds: new Set<string>(), onSelect: noop,
      onClose: noop, onOpenKeys: noop,
      openPanes: new Map([["first", { number: 1, active: true }]]),
    }));
    const starts = [];
    for (const id of ["first", "second"]) {
      const button = rowButton(out, id);
      expect(button).not.toContain("sl-line2");
      expect(visibleText(button)).not.toContain(TASK);
      expect(button).toContain(TASK); // Full task stays accessible and in its tooltip.
      const start = button.match(/class="sl-suffix">([^<]+)</)?.[1];
      expect(start).not.toMatch(/\d{2}:\d{2}:\d{2}/);
      expect(start).toContain(id.slice(-4));
      expect(button).toContain(buildRows(state, NOW).find(r => r.sessionId === id)!.exactHover);
      starts.push(start);
    }
    // These fixtures start within the same second; id tails disambiguate them.
    expect(new Set(starts).size).toBe(2);
  });

  it("keeps a waiting twin on one line: its unique suffix after the name, project and command spoken", () => {
    const out = drawRow({ group: 0,
      context: { detail: "task", text: "web-api", twin: "second", idTail: "a123" },
      row: row({ waiting: { kind: "permission", message: "Allow tests?", since: NOW - 5_000,
        tool: { name: "Bash", preview: "npm test" } } }),
    });
    expect(out).not.toContain("sl-line2");
    expect(out).toContain('<span class="sl-suffix">a123</span>');
    expect(out).toMatch(/class="vis-hidden">web-api · [^<]*Bash · npm test</);
    expect(out).toMatch(/title="[^"]*Started /);
  });

  it("does not treat different providers or full multiline tasks as true twins", () => {
    const state = initialState();
    addSession(state, "first", "Rate limiter", "Shared first line\nRepair focus", "claude");
    addSession(state, "second", "Rate limiter", "Shared first line\nRepair resizing", "claude");
    addSession(state, "third", "Rate limiter", "Shared first line\nRepair focus", "codex");
    const out = renderToStaticMarkup(createElement(SessionList, {
      state, now: NOW, selectedIds: new Set<string>(), onSelect: noop,
      onClose: noop, onOpenKeys: noop,
    }));
    for (const id of ["first", "second", "third"]) {
      const button = rowButton(out, id);
      expect(button).not.toContain("sl-suffix");
      expect(button).toContain('data-one-line="true"');
      expect(visibleText(button)).not.toMatch(/Repair (focus|resizing)/);
      expect(button).toMatch(/class="vis-hidden">(?:web-api · )?Shared first line\nRepair (focus|resizing)</);
    }
  });

  it("does not expand distinct full titles just because their beginning matches", () => {
    const state = initialState();
    addSession(state, "first", `${title} in the list`, "Repair keyboard focus");
    addSession(state, "second", `${title} in the terminal`, "Fix pane resizing");
    const out = renderToStaticMarkup(createElement(SessionList, {
      state, now: NOW, selectedIds: new Set<string>(), onSelect: noop,
      onClose: noop, onOpenKeys: noop,
    }));
    for (const id of ["first", "second"]) {
      const button = rowButton(out, id);
      expect(button).toContain('data-one-line="true"');
      expect(button).not.toContain("sl-line2");
    }
  });
});

describe("pane references in rows and headers", () => {
  it.each([true, false])("keeps the row's pane accessible and the header's badge visible when active=%s", active => {
    const pane: PaneLink = { number: 3, active };
    const inRow = drawRow({ pane });
    const inHeader = badge(drawHeader(pane));
    const label = active ? "Active pane 3" : "Pane 3";
    expect(inRow).not.toContain("pane-badge");
    expect(inRow).toContain(`<span class="vis-hidden">${label}</span>`);
    expect(inRow).toMatch(new RegExp(`title="[^"]*${label}"`));
    expect(visibleText(inRow)).not.toContain(label);
    expect(inRow.includes('data-pane-active="true"')).toBe(active);
    expect(inHeader).toContain(`title="${label}"`);
    expect(inHeader).toContain(`<span class="vis-hidden">${label}</span>`);
    expect(inHeader).toContain('<span aria-hidden="true">3</span>');
    expect(inHeader.includes('data-active="true"')).toBe(active);
    expect(inHeader).not.toMatch(/<button|role="button"|aria-pressed|aria-expanded/);
  });

  it("draws no badge in either surface without a pane link", () => {
    expect(drawRow()).not.toContain("pane-badge");
    expect(drawHeader()).not.toContain("pane-badge");
  });
});

describe("Chat tool information", () => {
  it.each([
    { name: "Read", arg: "src/web/workspace.ts", note: "182 lines", Mark: FileGlyph },
    { name: "Explore", arg: "Find keyboard handlers", note: "4 calls", Mark: SearchGlyph },
    { name: "Bash", arg: "npm test -- workspace", note: "running", running: true, Mark: ToolTerminalGlyph },
    { name: "Custom command", arg: "inspect panes", mark: "terminal" as const, Mark: ToolTerminalGlyph },
  ])("retains $name’s information and tool mark inside a native input disclosure", ({ Mark, ...tool }) => {
    const turn: Extract<ChatTurn, { kind: "tool" }> = { kind: "tool", ...tool };
    const out = renderToStaticMarkup(createElement(ToolRow, { turn }));
    expect(visibleText(out)).toContain(tool.name);
    expect(visibleText(out)).toContain(tool.arg);
    if (turn.note) expect(visibleText(out)).toContain(turn.note);
    expect(out).toContain(`<span class="chat-tool-mark">${renderToStaticMarkup(createElement(Mark))}</span>`);
    expect(out).toMatch(/^<details class="chat-tool-call"><summary class="chat-tool"/);
    const summary = out.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/)?.[1];
    expect(summary).toContain(renderToStaticMarkup(createElement(ChevronRightGlyph)));
    expect(out).toContain(`<pre class="chat-tool-input"><code>${tool.arg}</code></pre></details>`);
    expect(out).not.toMatch(/<details[^>]*\bopen[=> ]/);
    expect(out.match(/<svg\b/g)).toHaveLength(2);
    expect(out.includes('data-running="true"')).toBe(!!turn.running);
    expect(out).not.toMatch(/<button|role="button"|aria-expanded|aria-controls|tabindex=/i);
  });
});
