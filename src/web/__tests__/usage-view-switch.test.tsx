// The Usage panel's quota switch: Both | Claude | Codex, drawn in the header on
// a deck with both CLIs and nowhere else, remembered between reloads, and never
// rewritten by what the deck happens to detect.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const store = vi.hoisted(() => ({ value: null as string | null, writes: [] as [string, string][] }));

vi.mock("../storage", async importOriginal => ({
  ...(await importOriginal<typeof import("../storage")>()),
  readStored: (key: string) => (key === "agent-dag.usageView" ? store.value : null),
  writeStored: (key: string, value: string) => { store.writes.push([key, value]); },
}));
vi.mock("../use-usage-range", () => ({
  useUsageRange: () => ({ data: null, shown: "today", stale: false, loading: false, baseline: null, tried: true }),
}));

const { default: UsagePanel } = await import("../components/UsagePanel");
const { default: UsageViewSwitch } = await import("../components/UsageViewSwitch");
const { valueForKey } = await import("../components/AccountsSwitch");
const { initialState } = await import("../reducer");
const { loadUsageView, saveUsageView, quotaSections, USAGE_VIEWS } = await import("../usage-prefs");
const { en } = await import("../i18n/en");

const providers = (claude: boolean, codex: boolean) => ({ kind: "reported" as const, claude, codex });
const panel = (p: ReturnType<typeof providers>, dock?: object) => renderToStaticMarkup(createElement(UsagePanel, {
  state: initialState(), now: 0, providers: p, onClose: () => {}, ...(dock ? { dock: dock as never } : {}),
})).replace(/<!-- -->/g, "");
const sees = (html: string) => ({
  switch: html.includes("up-view"),
  claude: html.includes(en["usage.quota.claude.title"]),
  codex: html.includes(en["usage.quota.codex.title"]),
});

beforeEach(() => { store.value = null; store.writes = []; });

describe("the saved choice", () => {
  it("reads as Both when nothing is saved", () => expect(loadUsageView()).toBe("both"));

  it("reads each of the three spellings", () => {
    for (const view of USAGE_VIEWS) { store.value = view; expect(loadUsageView()).toBe(view); }
  });

  it("reads anything else as Both", () => {
    for (const bad of ["", "BOTH", "Claude", "gemini", "{}", "toString", "1"]) {
      store.value = bad;
      expect(loadUsageView()).toBe("both");
    }
  });

  it("is saved under its own key, spelled as read", () => {
    saveUsageView("codex");
    expect(store.writes).toEqual([["agent-dag.usageView", "codex"]]);
  });
});

describe("the panel", () => {
  it("draws the switch and both sections by default, with both CLIs", () => {
    expect(sees(panel(providers(true, true)))).toEqual({ switch: true, claude: true, codex: true });
  });

  it("names what it switches and keeps the title for a reader", () => {
    const html = panel(providers(true, true));
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain(`aria-label="${en["usage.view.label"]}"`);
    expect(html).toContain('<h2 class="vis-hidden">Usage</h2>');
    expect(html.match(/role="radio"/g)).toHaveLength(3);
  });

  it("shows only Claude's section when Claude is chosen, the switch staying", () => {
    store.value = "claude";
    const html = panel(providers(true, true));
    expect(sees(html)).toEqual({ switch: true, claude: true, codex: false });
    expect(html).toMatch(/aria-checked="true"[^>]*tabindex="0"[^>]*(?:(?!<\/button>).)*>Claude</);
    expect(html).toContain("Refresh Claude quota and usage");
  });

  it("shows only Codex's section when Codex is chosen, the switch staying", () => {
    store.value = "codex";
    const html = panel(providers(true, true));
    expect(sees(html)).toEqual({ switch: true, claude: false, codex: true });
    expect(html).toContain("Refresh Codex quota and usage");
  });

  it("an invalid saved value shows both", () => {
    store.value = "nonsense";
    expect(sees(panel(providers(true, true)))).toEqual({ switch: true, claude: true, codex: true });
  });

  it("draws no switch with one CLI, and shows that CLI whatever was saved", () => {
    store.value = "codex";
    expect(sees(panel(providers(true, false)))).toEqual({ switch: false, claude: true, codex: false });
    store.value = "claude";
    expect(sees(panel(providers(false, true)))).toEqual({ switch: false, claude: false, codex: true });
    expect(panel(providers(true, false))).toContain('<h2 class="up-title">Usage</h2>');
  });

  it("never rewrites the saved choice because a CLI is missing", () => {
    store.value = "codex";
    panel(providers(true, false));
    expect(store.writes).toEqual([]);
    // And it applies again once both are back.
    expect(sees(panel(providers(true, true)))).toEqual({ switch: true, claude: false, codex: true });
  });

  it("draws no switch while folded in the column", () => {
    const dock = { mode: "docked", folded: true, fold() {}, unfold() {}, dock() {}, refold: undefined };
    expect(sees(panel(providers(true, true), dock)).switch).toBe(false);
  });

  it("leaves the shared cost and period strip in every choice", () => {
    for (const view of USAGE_VIEWS) {
      store.value = view;
      expect(panel(providers(true, true))).toContain("up-period");
    }
  });
});

describe("quotaSections", () => {
  it("applies the choice only where there are two CLIs", () => {
    expect(quotaSections(providers(true, true), "claude")).toMatchObject({ both: true, claude: true, codex: false });
    expect(quotaSections(providers(true, true), "codex")).toMatchObject({ claude: false, codex: true });
    expect(quotaSections(providers(true, false), "codex")).toMatchObject({ both: false, claude: true, codex: false });
    expect(quotaSections(providers(false, false), "both")).toMatchObject({ claude: false, codex: false });
  });
});

describe("the switch", () => {
  const draw = (shown: "both" | "claude" | "codex") =>
    renderToStaticMarkup(createElement(UsageViewSwitch, { shown, onPick() {} }));

  it("is one radio group with one tab stop, on the choice showing", () => {
    const html = draw("both");
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-checked="true"[^>]*tabindex="0"[^>]*(?:(?!<\/button>).)*>Both</);
  });

  it("wears the marks: Claude's and Codex's on their own, both on Both, all hidden from a reader", () => {
    const html = draw("claude");
    const marks = html.match(/<span class="provider-avatar"[^>]*>/g) ?? [];
    expect(marks).toHaveLength(4);
    for (const mark of marks) {
      expect(mark).toContain('aria-hidden="true"');
      expect(mark).not.toContain("title=");
    }
    expect(html).toMatch(/<span class="ap-side-pair" aria-hidden="true"><span class="provider-avatar"[^>]*data-provider="claude"[^>]*><\/span><span class="provider-avatar"[^>]*data-provider="codex"[^>]*><\/span><\/span><span class="ap-side-name">Both<\/span>/);
    // The button's name is the word, never the mark's.
    for (const name of ["Both", "Claude", "Codex"]) expect(html).toContain(`aria-label="${name}"`);
  });

  it("in a header too narrow for its words keeps only the marks of the two not chosen", () => {
    const css = readFileSync(new URL("../styles/usage-panel.css", import.meta.url), "utf8");
    const rule = css.match(/\.up-view\[data-narrow\] \.ap-side\[aria-checked="false"\] \.ap-side-name \{([^}]*)\}/)?.[1] ?? "";
    // Out of flow and unseen, not removed: the switch reads their widths to know when they fit again.
    expect(rule).toContain("position: absolute");
    expect(rule).toContain("visibility: hidden");
    expect(rule).not.toContain("display: none");
    // The chosen word is never hidden.
    expect(css).not.toMatch(/data-narrow\][^{]*aria-checked="true"[^{]*\.ap-side-name/);
  });

  it("walks Both, Claude, Codex with the arrows, wrapping, and Home and End go to the ends", () => {
    expect(valueForKey(USAGE_VIEWS, "both", "ArrowRight")).toBe("claude");
    expect(valueForKey(USAGE_VIEWS, "claude", "ArrowDown")).toBe("codex");
    expect(valueForKey(USAGE_VIEWS, "codex", "ArrowRight")).toBe("both");
    expect(valueForKey(USAGE_VIEWS, "both", "ArrowLeft")).toBe("codex");
    expect(valueForKey(USAGE_VIEWS, "codex", "Home")).toBe("both");
    expect(valueForKey(USAGE_VIEWS, "both", "End")).toBe("codex");
    expect(valueForKey(USAGE_VIEWS, "both", "Tab")).toBeNull();
    expect(valueForKey(USAGE_VIEWS, "both", "toString")).toBeNull();
  });
});
