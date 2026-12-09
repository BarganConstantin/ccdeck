// @vitest-environment node
// The Sessions list draws every row on ONE line: the name, then (only where it
// tells rows apart or explains a removed or failed row) a muted suffix after
// it. The task, the project and a waiting row's question are the tooltip's and
// a screen reader's, never a second line (a user's feedback: "only the name").
import { beforeEach, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RailRow, ShellRow, type RailRowProps } from "../components/RailParts";
import type { Row } from "../components/SessionList";
import { resetSessionsSeen } from "../session-seen";
import { setLanguage } from "../i18n";

const NOW = new Date(2026, 10, 17, 15, 0, 30).getTime();
const noop = () => {};
const row = (over: Partial<Row> = {}): Row => ({
  sessionId: "session-a", label: "Release notes", folder: "docs-site",
  task: "Draft the changelog", state: "active", toolCount: 1, cost: 0,
  startedAt: NOW - 60_000, lastActivity: NOW - 1_000,
  plan: null, planTitle: "", ...over,
});
const draw = (over: Partial<RailRowProps> = {}) => renderToStaticMarkup(createElement(RailRow, {
  row: row(), group: 2, now: NOW, compact: true,
  selected: false, removed: false, leaving: false, landNonce: null, onSelect: noop, ...over,
}));
const visible = (html: string) => html
  .replace(/<span class="vis-hidden">[\s\S]*?<\/span>/g, "").replace(/<svg\b[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "");
const title = (html: string) => html.match(/\btitle="([^"]*)"/)?.[1] ?? "";

beforeEach(() => { setLanguage("en"); resetSessionsSeen(); });

describe("one line per row", () => {
  it("a row carrying a task draws its name alone; the task is in the tooltip and spoken", () => {
    const out = draw();
    expect(out).toContain('data-one-line="true"');
    expect(out).not.toContain("sl-line2");
    expect(out).not.toContain("sl-suffix");
    expect(visible(out)).not.toContain("Draft the changelog");
    expect(title(out)).toContain("Draft the changelog");
    expect(out).toContain('<span class="vis-hidden">docs-site · Draft the changelog</span>');
  });

  it("a waiting row keeps its question and its tool out of a second line", () => {
    const asked = draw({ group: 0, row: row({ waiting: { kind: "asked", message: "Use the short form?", since: NOW - 5_000 } }) });
    const tool = draw({ group: 0, row: row({ waiting: { kind: "permission", message: "Allow it?", since: NOW - 5_000, tool: { name: "Bash", preview: "npm run build" } } }) });
    for (const out of [asked, tool]) {
      expect(out).not.toContain("sl-line2");
      expect(out).toContain('data-one-line="true"');
      expect(out).toContain("sl-time"); // the wait stays on line 1
    }
    expect(title(asked)).toContain("Use the short form?");
    expect(visible(asked)).not.toContain("Use the short form?");
    expect(tool).toMatch(/class="vis-hidden">[^<]*Bash · npm run build</);
    expect(title(tool)).toContain("npm run build");
  });

  it("twin sessions are told apart by a suffix after the name, before the status", () => {
    const out = draw({ row: row({ twin: "second" }), context: { detail: "none", twin: "second", idTail: "x7k2" } });
    expect(out).not.toContain("sl-line2");
    expect(out).toContain('data-one-line="true"');
    expect(out).toContain('<span class="sl-label">Release notes</span><span class="sl-suffix">x7k2</span>');
    expect(out.indexOf("sl-suffix")).toBeLessThan(out.indexOf("sl-row-status"));
  });

  it("twin terminals are told apart by their folder after the name, never a second line", () => {
    const out = renderToStaticMarkup(createElement(ShellRow, { shellKey: "launch-a", name: "zsh", path: "~/code/api", state: "open", active: false, twin: true, onPress: noop }));
    expect(out).toContain('data-one-line="true"');
    expect(out).not.toContain("sl-line2");
    expect(out).toContain('<span class="sl-label">zsh</span><span class="sl-suffix" aria-hidden="true">~/code/api</span>');
    expect(title(out)).toContain("~/code/api");
    expect(out).toMatch(/class="vis-hidden">~\/code\/api · /);
  });

  it("a removed row and a failed row keep their words, as a suffix on the same line", () => {
    const removed = draw({ removed: true });
    expect(removed).not.toContain("sl-line2");
    expect(removed).toContain('<span class="sl-suffix"><span class="sl-off">off the board</span></span>');
    const failed = draw({ group: 3, row: row({ state: "done", toolErrorCount: 2 }) });
    expect(failed).not.toContain("sl-line2");
    expect(failed).toMatch(/class="sl-suffix">Done · <span class="sl-failed">2 failed<\/span>/);
  });

  it("the wide row (compact omitted) keeps its second line", () => {
    const out = draw({ compact: false });
    expect(out).toContain("sl-line2");
    expect(out).not.toContain("sl-suffix");
  });
});
