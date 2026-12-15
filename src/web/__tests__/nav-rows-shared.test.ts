// The three lower navigation rows of the Accounts panel — the Other accounts
// fold, Auto-switch and the way into Local network — are one design. These
// render each of them and pin that they share the one structure (icon slot,
// name, state, chevron), the one set of sizes, and that each keeps its own
// aria wiring.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import OtherAccounts from "../components/OtherAccounts";
import LanEntryRow from "../components/LanEntryRow";
import AutoSwitchPolicy from "../components/AutoSwitchPolicy";
import type { Peer } from "../other-accounts";
import type { AutoStatus } from "../claude-accounts";
import { sheetText } from "./sheet-source";

const noop = () => {};
const peer = (key: string): Peer => ({ key, name: `${key}@northwind.example`, ready: true, why: null, warn: false, headroom: 50 });
const auto: AutoStatus = {
  ok: true, enabled: true, external: false, lastTick: null,
  settings: { "autoswitch.threshold": { value: "90", isDefault: false } }, choice: { next: "room", home: null },
};

const fold = (open: boolean) => renderToStaticMarkup(createElement(OtherAccounts, {
  peers: [peer("a"), peer("b")], strained: false, armed: false, threshold: null,
  open, onToggle: noop, allOpen: false, onToggleAll: noop,
}));
const policy = renderToStaticMarkup(createElement(AutoSwitchPolicy, {
  auto, threshold: "90", thresholdPick: "90", thresholdCtl: { sends: false, label: "save", done: "saved", swaps: false, title: "" },
  thresholdSaved: false, thresholdRef: null, thresholdSaveRef: null, thresholdFieldRef: null, thresholdCustom: false,
  thresholdRefusal: null, proposeThreshold: noop, typeThreshold: noop, cancelThreshold: noop, leaveThreshold: noop,
  doThreshold: noop, pressProps: () => ({}), post: async () => null, settingPost: async () => null, settingFailure: null,
  clearSettingFailure: noop, load: async () => {}, boundaryId: "ap-scroll",
} as never));
const lan = renderToStaticMarkup(createElement(LanEntryRow, {
  entry: { text: "On · 2 online", tone: "ok", live: true }, rows: [], onOpen: noop,
  peek: false, openPeek: noop, shutPeek: noop, holdPeek: noop, dropPeek: noop,
} as never));

/** The row's own button, from its opening tag to its closing one. */
const button = (html: string, id: RegExp) => new RegExp(`<button type="button" id="${id.source}"[^]*?</button>`).exec(html)?.[0] ?? "";
const rows = {
  fold: button(fold(false), /ap-rest-entry/),
  policy: /<button type="button" id="ap-auto-open-[^"]*"[^]*?<\/button>/.exec(policy)?.[0] ?? "",
  lan: button(lan, /ap-lan-entry/),
};

describe("one face for the three rows", () => {
  for (const [name, html] of Object.entries(rows)) {
    it(`${name}: icon slot, then the name, then the chevron, inside one .ap-nav button`, () => {
      expect(html).toMatch(/^<button type="button" id="[^"]+" class="ap-nav"/);
      const at = (needle: string) => html.indexOf(needle);
      expect(at('class="ap-nav-ico"')).toBeGreaterThan(0);
      expect(at('class="ap-nav-name"')).toBeGreaterThan(at('class="ap-nav-ico"'));
      expect(at('class="ap-nav-chev"')).toBeGreaterThan(at('class="ap-nav-name"'));
      // The same 14px stroke icon, hidden from the tree.
      expect(html).toMatch(/<span class="ap-nav-ico" data-glyph="[a-z]+" aria-hidden="true"><svg width="14" height="14"/);
    });
  }

  it("each row has its own glyph and the same chevron", () => {
    expect(rows.fold).toContain('data-glyph="accounts"');
    expect(rows.policy).toContain('data-glyph="auto"');
    expect(rows.lan).toContain('data-glyph="network"');
    const chevrons = Object.values(rows).map(h => /<svg[^>]*class="ap-nav-chev"[^>]*>[^]*?<\/svg>/.exec(h)?.[0]);
    expect(new Set(chevrons).size).toBe(1);
  });

  it("puts the short state after the name, where there is one", () => {
    expect(rows.policy).toMatch(/class="ap-nav-name">Auto-switch<\/span><span class="ap-nav-state"[^>]*>at 90%<\/span>/);
    expect(rows.lan).toMatch(/class="ap-nav-name">Local network<\/span><span class="ap-nav-state"[^>]*>[^]*2 online/);
    // The fold says no state, as before: the count was taken out of it on purpose.
    expect(rows.fold).not.toContain("ap-nav-state");
  });
});

describe("what each row keeps", () => {
  it("the fold unfolds in place: aria-expanded, and aria-controls only while the box is there", () => {
    expect(rows.fold).toContain('aria-expanded="false"');
    expect(rows.fold).not.toContain("aria-controls");
    const open = button(fold(true), /ap-rest-entry/);
    expect(open).toContain('aria-expanded="true" aria-controls="ap-rest-panel"');
  });

  it("Auto-switch opens its dialog, and its switch is a sibling of the row, not inside it", () => {
    expect(rows.policy).toContain('aria-haspopup="dialog"');
    expect(rows.policy).toContain('aria-expanded="false"');
    expect(rows.policy).not.toContain('role="switch"');
    expect(policy).toMatch(/<\/h3><button type="button" class="switch ap-auto-state" role="switch" aria-checked="true"/);
  });

  it("Local network is the same button, named by its id", () => {
    expect(rows.lan).toContain('id="ap-lan-entry"');
  });
});

describe("one set of rules", () => {
  const css = sheetText();
  it("sizes, type and colours come from the shared .ap-nav rules, in tokens", () => {
    for (const sel of [".ap-nav-ico", ".ap-nav-name", ".ap-nav-state", ".ap-nav-chev"]) {
      const body = new RegExp(`\\n${sel.replace(".", "\\.")} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";
      expect(body, sel).not.toBe("");
      expect(body, sel).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
    }
  });

  it("no row restyles the shared parts: the old per-row faces are gone", () => {
    expect(css).not.toMatch(/\.ap-lan-nav|\.ap-sum \.ap-nav-name|\.ap-sum \.ap-nav-chev|\.ap-auto-at|\.ap-auto-open/);
  });

  it("the row is 36 high, 44 under a fingertip, and the chevron is 14", () => {
    expect(css).toMatch(/\n\.ap-nav \{[^}]*min-height: 36px;/);
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*\.ap-nav \{ min-height: 44px; \}/);
    expect(css).toMatch(/\n\.ap-nav-chev \{[^}]*width: 14px;[^}]*height: 14px;/);
  });

  it("the text wraps and the state never shrinks or is cut: it drops whole under the name instead", () => {
    const text = /\n\.ap-nav-text \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(text).toMatch(/flex-wrap: wrap;/);
    expect(text).toMatch(/justify-content: space-between;/);
    const state = /\n\.ap-nav-state \{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(state).toMatch(/flex: 0 0 auto;/);
    expect(state).toMatch(/max-width: 100%;/);
    expect(state).not.toMatch(/text-overflow|white-space: nowrap/);
  });

  it("the fold turns the chevron down while open; the rows that open a dialog keep it right", () => {
    expect(css).toMatch(/\.ap-nav\[aria-expanded="true"\] \.ap-nav-chev \{ transform: rotate\(90deg\); \}/);
  });
});
