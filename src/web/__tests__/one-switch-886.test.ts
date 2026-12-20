// #886: the four on/off switches were four implementations with 35 CSS rules
// between them — `.ap-auto-state`, `.ver-auto`, `.sm-toggle` and `.bw-toggle` —
// so every fix to a switch, its focus, its press or its reduced-motion answer
// had to land four times, and their geometry had drifted apart unmeasured.
// There is one `.switch` now, and it owns the track, the knob, the on-state
// (read off aria-checked), hover, press, focus and disabled.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { sheetText } from "./sheet-source";

const web = fileURLToPath(new URL("..", import.meta.url));
const read = (rel: string) => readFileSync(join(web, rel), "utf8");
const css = sheetText().replace(/\/\*[\s\S]*?\*\//g, "");
const SOURCES = ["App.tsx", ...readdirSync(join(web, "components"))
  .filter(f => f.endsWith(".tsx")).map(f => `components/${f}`)]
  // Comments stripped: several of these files still explain the old classes by name.
  .map(rel => [rel, read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")] as const);

const count = (re: RegExp) => SOURCES.reduce((n, [, src]) => n + (src.match(re)?.length ?? 0), 0);

/** The body of the rule written for exactly this selector. */
function body(selector: string): string {
  const m = new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(css);
  return m?.[1] ?? "";
}

describe("every switch is the one switch (#886)", () => {
  it("draws each role=switch as .switch with a knob inside it", () => {
    const switches = count(/role="switch"/g);
    // Thirteen since discovery over Tailscale added its own switch and the two
    // permissions under it; fourteen since Claude FM's mute (#1208), which is a
    // switch and not a speaker glyph because it is an on/off setting that is
    // remembered, and it sits in the Appearance menu under the character switch;
    // fifteen since invite-only pairing (#1236), which was two native radios
    // before it was made one of these.
    // Sixteen with #1853's "Send usage reports" in Appearance, and fifteen
    // again since that switch went with its section (2026-10-01).
    // Sixteen in the source again with the sound menu's account notifications
    // (#1312), which are three switches drawn by one `role="switch"` from one
    // list — this counts the markup that draws them, not what it draws.
    // Seventeen with Settings › General's "Single-key shortcuts" (WCAG 2.1.4).
    // Sixteen after Music left Settings; Radio Explorer owns music controls.
    // Seventeen with the editable telemetry flags in Radar.
    // Eighteen with Settings › General's "Update when idle" (#2176), the
    // banner's auto-restart preference drawn where it can be found at rest.
    // Nineteen with the shared Codex/Claude startup-recovery switch markup.
    // Twenty with Local network's "Send the login this deck is using too"
    // (#2192), under the switch that says which one that is.
    // Twenty-two with Settings › Radar's "Monitor automatically", and Radar's own "With
    // prompt", an on/off filter over its activity list.
    // Twenty-three with Claude sessions' "Continue stopped background sessions"
    // (#2193), off until it is turned on.
    // Twenty-two since Settings › Radar's "Monitor automatically" went
    // (2026-10-23): Radar monitors by itself, always.
    // Twenty-three with Settings › Claude Code, whose on/off rows are drawn by
    // one `role="switch"` from its short list of Claude Code settings.
    // Twenty-four with the Command Panel's switch (TerminalSection.tsx), in
    // Settings › Experimental.
    // CHANGED ON PURPOSE (V4's Figma): twenty-three since the version banner's
    // auto-restart switch went; the banner says its countdown in a sentence
    // and the preference is Settings › General's "Update when idle".
    // Twenty-four since the Local network dialog took a switch for letting
    // paired decks ask this one to sign in again.
    // Twenty-five since Settings › Sessions took ccdeck's own status line row.
    expect(switches, "the twenty-five switches in the source").toBe(25);
    expect(count(/className="switch(?: ap-auto-state)?"/g)).toBe(switches);
    expect(count(/<span className="switch-knob" \/>/g)).toBe(switches);
  });

  it("leaves no second implementation in the markup", () => {
    for (const [rel, src] of SOURCES) {
      expect(src, rel).not.toMatch(/sm-toggle|bw-toggle/);
      // No class restating the ARIA state the sheet reads for itself.
      expect(src, rel).not.toMatch(/ap-auto-state\$\{|ver-auto\$\{/);
    }
  });

  it("leaves no second implementation in the sheet", () => {
    for (const gone of [".sm-toggle", ".bw-toggle", ".ap-auto-state.live", ".ap-auto-state::after", ".ver-auto i", ".ver-auto.on"]) {
      expect(css, gone).not.toContain(gone);
    }
    // What `.ap-auto-state` still says is only where the switch sits.
    expect(body(".ap-auto-state").trim()).toBe("margin-left: auto;");
  });
});

describe("the one switch owns its states (#886)", () => {
  it("reads on from aria-checked", () => {
    expect(body('.switch[aria-checked="true"]')).toMatch(/background:\s*var\(--accent\)/);
    expect(body('.switch[aria-checked="true"] .switch-knob')).toMatch(/translateX\(14px\)/);
  });

  it("answers hover, press, focus and disabled in one place", () => {
    // Hover is the pointer's feedback, drawn in the foreground like every
    // other control's; the accent stays for the on state and the focus ring.
    expect(body(".switch:hover:not(:disabled)")).toMatch(/border-color:\s*var\(--text\)/);
    // V4: the press is the knob stretching to 18px, not the track scaling.
    expect(body(".switch:active:not(:disabled):not(:focus-visible) .switch-knob")).toMatch(/width:\s*18px/);
    expect(body(".switch:active:not(:disabled)")).toBe("");
    // V4's Figma: the switch is a box and takes the one global ring (1.5px
    // accent inside); it no longer restates it, so no rule of its own remains.
    expect(body(".switch:focus-visible")).not.toMatch(/outline/);
    expect(body(".switch:disabled")).toMatch(/opacity:\s*var\(--dim-off\)/);
  });

  it("keeps the geometry the LAN dialog's spacing was argued from", () => {
    const track = body(".switch");
    // V4's switch: a 32x18 track and a 14px knob (the target stays 24px).
    expect(track).toMatch(/width:\s*32px/);
    expect(track).toMatch(/height:\s*18px/);
    const knob = body(".switch-knob");
    expect(knob).toMatch(/width:\s*14px/);
    expect(knob).toMatch(/height:\s*14px/);
  });

  // CHANGED ON PURPOSE (V4's Figma): the version banner's armed switch is gone
  // with the switch, so no context draws a switch differently any more.
  it("lets nothing draw a switch differently", () => {
    expect(body('.ver-banner .switch[aria-checked="true"]')).toBe("");
    // The forced-colours block (#871) restates the switch in system colours.
    // That is the same switch answering a Contrast theme, not a second context
    // drawing it differently, so its cascade is read separately.
    const open = "@media (forced-colors: active) {";
    const at = css.indexOf(open);
    let close = at;
    for (let depth = 0, i = at + open.length - 1; at > -1 && i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) { close = i; break; }
    }
    const normal = at > -1 ? css.slice(0, at) + css.slice(close + 1) : css;
    const overrides = [...normal.matchAll(/(?:^|\n)([^{}\n]*\.switch\b[^{}\n]*)\{/g)].map(m => m[1].trim())
      .filter(sel => !sel.startsWith(".switch"));
    // Radar enlarges only the invisible mobile hit area; the track and knob
    // retain the shared geometry and states.
    expect(body('.tr-flag-action .switch::after')).toMatch(/width:\s*44px;\s*height:\s*44px/);
    // A Settings row with no note sets its switch on the name's line, 1px up:
    // where the switch sits, never how it is drawn. It names the switch by its
    // class so an insert does not restyle every element with a role.
    const settingsRow = '.settings-row:not(:has(> .settings-row-note)) > .settings-row-control > .switch[role="switch"]';
    expect(body(settingsRow)).toMatch(/^\s*margin-top:\s*0;\s*$/);
    expect(overrides.sort()).toEqual([settingsRow, '.tr-flag-action .switch::after'].sort());
  });
});
