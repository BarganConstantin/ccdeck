// The deck explains itself in pictures now, and this is the rule that keeps
// them pictures.
//
// The welcome was a changelog and Local network was a sentence in a panel and
// three dialogs of controls; both were reported the same way — "there is
// value here and it is not clear", and "a lot of text is tiring". A guide is
// one drawing at a time with one line under it, and the failure mode of a
// guide is that the line grows back into the paragraph it replaced. So the
// budget is counted, per step, against the steps that ship.
//
// No DOM, as everywhere else in this suite: the steps are data, the drawings
// are read as source, and the sheet is read as text.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LAN_STEPS, SHORT_WELCOME_STEPS, WELCOME_STEPS } from "../components/guide-art";
import { sheetText } from "./sheet-source";

const WEB = fileURLToPath(new URL("..", import.meta.url));
const read = (rel: string) => readFileSync(`${WEB}${rel}`, "utf8");
const bare = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
const css = sheetText();
const art = bare(read("components/guide-art.tsx"));
const modal = bare(read("components/GuideModal.tsx"));
const lan = bare(read("components/LanSyncSection.tsx"));
/** The section's poll and its writes, which moved into a hook of their own. */
const lanHook = bare(read("use-lan-section.ts"));
// The empty-board heroes moved to components/EmptyHero.tsx, and the dialogs to
// components/DeckDialogs.tsx; App.tsx and they are read as one.
const app = bare(read("App.tsx")) + "\n" + bare(read("components/EmptyHero.tsx"))
  + "\n" + bare(read("components/DeckDialogs.tsx"));

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

describe("a step is a picture with one line under it", () => {
  it("keeps every line under the budget, in both guides", () => {
    // Fourteen words is the longest a caption stays a caption. The step that
    // needs more gets a `tip`, which is one more line and never a paragraph.
    for (const [name, steps] of [["welcome", WELCOME_STEPS], ["short", SHORT_WELCOME_STEPS], ["lan", LAN_STEPS]] as const) {
      expect(steps.length, name).toBeGreaterThanOrEqual(3);
      for (const step of steps) {
        expect(words(step.line), `${name}: ${step.line}`).toBeLessThanOrEqual(14);
        expect(step.line, name).toMatch(/[.!]$/);
        if (step.tip) expect(words(step.tip), `${name} tip: ${step.tip}`).toBeLessThanOrEqual(16);
      }
    }
  });

  it("tells the story it was written for, in the order it happens", () => {
    // The Local network guide is the answer to "what do I do on the other
    // machine": the problem, both switches, the share list, the repair.
    expect(LAN_STEPS.map(s => s.line)).toEqual([
      expect.stringMatching(/expire/),
      // "both decks" since 3.22.7: the step no longer tells anybody to switch
      // the feature on, because it now arrives on. What it still has to say is
      // that it takes two of them, and that pairing is asked for rather than
      // assumed.
      expect.stringMatching(/both decks/i),
      expect.stringMatching(/Tick/),
      expect.stringMatching(/copied/),
    ]);
    // And the welcome is the product: who is waiting, and where you answer
    // them, then the rest of the layout a reader meets — the Workspace, the
    // Inspector, the two edges — and the accounts with the network that keeps
    // their logins working.
    // CHANGED ON PURPOSE (V4's tour): seven steps for V4's layout. The tree,
    // the cost and the machine stopped being steps of their own: the Inspector
    // step carries agents, tool calls, cost and time, the edges step names
    // Usage and This machine, and the network folded into the accounts step.
    // Starting the first session is LAST: it is the one step a reader acts on
    // when they press Done, so it is the step Done is under.
    expect(WELCOME_STEPS.map(s => s.line)).toEqual([
      expect.stringMatching(/waiting/),
      // CHANGED ON PURPOSE (#2637, 4.0.2): with the terminal on, a card's click
      // opens its session in Workspace, no longer in a pane beside the board.
      expect.stringMatching(/Click a card: its terminal opens in Workspace/),
      expect.stringMatching(/^Workspace .*eight/),
      expect.stringMatching(/Inspector.*agent.*tool call.*cost/),
      expect.stringMatching(/^Left edge: .*Right: /),
      expect.stringMatching(/Claude and Codex accounts.*repair each other's expired logins/),
      expect.stringMatching(/^Run claude/),
    ]);
  });

  it("opens a three-step tour by itself and keeps the full one behind every Take the tour", () => {
    // Start a session, a session waiting on you, accounts — and nothing else.
    expect(SHORT_WELCOME_STEPS).toHaveLength(3);
    expect(SHORT_WELCOME_STEPS.map(s => s.line)).toEqual([
      expect.stringMatching(/^Run claude or codex in any folder, or use New session/),
      expect.stringMatching(/waiting on you.*Needs you/),
      expect.stringMatching(/^Open Accounts on the left edge to switch between your Claude and Codex accounts/),
    ]);
    // Its pictures are the full tour's: no new drawing, no <Board> of its own.
    expect(SHORT_WELCOME_STEPS.map(s => s.art)).toEqual([
      expect.objectContaining({ type: WELCOME_STEPS[6].art.type }),
      expect.objectContaining({ type: WELCOME_STEPS[0].art.type }),
      expect.objectContaining({ type: WELCOME_STEPS[5].art.type }),
    ]);
    expect(WELCOME_STEPS).toHaveLength(7);
    // Automatic open asks for the short one; the hand-opened tour is the full one.
    expect(app).toMatch(/steps=\{tourShort \? SHORT_WELCOME_STEPS : WELCOME_STEPS\}/);
    expect(bare(read("use-welcome-and-notes.ts"))).toMatch(/if \(plan\.tour\) \{ setTourShort\(true\); setTourOpen\(true\); \}/);
    expect(bare(read("use-welcome-and-notes.ts"))).toMatch(/const openTour = useCallback\(\(\) => \{ setTourShort\(false\); setTourOpen\(true\); \}, \[\]\);/);
  });

  it("draws every step on one board, so the dialog never changes height between steps", () => {
    const boards = [...art.matchAll(/viewBox="([^"]+)"/g)].map(m => m[1]);
    const stage = boards.filter(b => b === "0 0 440 200");
    // Eleven steps, eleven boards; the twelfth is the panel-sized intro.
    expect(stage).toHaveLength(1);
    expect(art).toMatch(/function Board\(/);
    expect((art.match(/<Board>/g) ?? []).length).toBe(WELCOME_STEPS.length + LAN_STEPS.length);
  });

  it("hides every drawing from the tree, because the line says the same thing", () => {
    for (const m of art.matchAll(/<svg[^>]*>/g)) {
      expect(m[0]).toContain("aria-hidden");
      expect(m[0]).toContain('focusable="false"');
    }
    expect(modal).toMatch(/<p className="guide-line" aria-live="polite">/);
  });

  it("colours nothing outside the sheet's tokens, so the drawings are right in both themes", () => {
    // Not one literal colour in the drawings or in their rules: a hex or an
    // rgb() here is a drawing that is right in one theme and a mystery in the
    // other. Everything reads a token, and a token is what the theme swaps.
    expect(art).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    const rules = css.slice(css.indexOf("/* ---------------- guides"));
    for (const m of rules.matchAll(/\.ga-[\w-]+[^{]*\{([^}]*)\}/g)) {
      expect(m[1], m[0]).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    }
  });

  it("stops its own arrows at the dialog, and takes no other key", () => {
    // Escape belongs to the dismiss queue and Tab to its trap; a guide that
    // read either would be the fourth spelling modal-dismiss.test.ts exists to
    // prevent. The arrows are the guide's own, and they stop here so nothing
    // behind the dialog pans the canvas on the same press.
    expect(modal).toMatch(/if \(e\.key !== "ArrowRight" && e\.key !== "ArrowLeft"\) return;/);
    expect(modal).toMatch(/e\.stopPropagation\(\);\s*go\(/);
    expect(modal).not.toMatch(/"Escape"|"Tab"|"Enter"/);
  });
});

describe("where the guides open from", () => {
  it("is a press in every case, and never a flag", () => {
    // The LAN section already keeps this rule for its setup dialog, and the
    // reason holds here twice over: a guide that opened on `enabled` would open
    // on every reload of a deck that is on.
    // Every effect in the section and its hook, each one exactly: a one-line
    // effect to the end of its line, a block to its own closing line. The
    // poll's is among them, or the scan is passing on nothing.
    const effects = [...`${lan}\n${lanHook}`.matchAll(/useEffect\((?:[^\n]*\]\);$|[\s\S]*?\n  \}, \[[^\]]*\]\);)/gm)].map(m => m[0]);
    expect(effects.some(e => /setTimeout\(tick, every\.current\)/.test(e))).toBe(true);
    for (const effect of effects) {
      expect(effect).not.toMatch(/setGuideOpen/);
    }
    // The card while it is off, and the word under an empty list.
    expect(lan).toMatch(/className="ap-lan-intro" onClick=\{\(\) => setGuideOpen\(true\)\}/);
    // CHANGED ON PURPOSE (V4's Figma): the word under an empty list is the
    // kit's outlined button now; it still opens the guide on a press.
    expect(lan).toMatch(/className="btn ap-lan-how" onClick=\{\(\) => setGuideOpen\(true\)\}/);
    expect([...lan.matchAll(/setGuideOpen\(true\)/g)]).toHaveLength(2);
  });

  it("ends the LAN guide on the switch it was describing, through the same toggle", () => {
    // `Turn it on` goes through `toggle`, so the setup dialog still opens on
    // the press that puts this deck on the network — the guide is a longer
    // road to the same switch, not a way round what the switch does.
    expect(lan).toMatch(/finish=\{on \? undefined : \{ label: t\("lan\.sync\.turnOn"\), act: \(\) => \{ setGuideOpen\(false\); void toggle\(\); \} \}\}/);
  });

  it("keeps two doors to the tour that are there whatever is on the canvas", () => {
    // The empty canvas is a door nobody with agents running ever sees. The
    // version chip's dialog and the `?` sheet are always reachable, and each
    // closes itself as it opens the tour, so no two dialogs stand at once.
    const notes = bare(read("components/ReleaseNotesModal.tsx"));
    const keys = bare(read("components/KeyboardHelp.tsx"));
    // CHANGED ON PURPOSE (V4's Figma): the `?` sheet's door is its intro line
    // in the body and the link in its footer, after the header: the × stays the
    // first stop.
    expect(keys).toMatch(/\{onTour && <p className="kh-intro">\{t\("settings\.key\.tourText"\)\}<\/p>\}/);
    expect(keys).toMatch(/\{onTour && <button type="button" className="kh-tour" onClick=\{onTour\}>\{t\("settings\.key\.tour"\)\}<\/button>\}/);
    expect(keys.indexOf("kh-tour")).toBeGreaterThan(keys.indexOf('aria-label={t("settings.key.close")}'));
    // What's new's is a word in its footer, beside Release history (the
    // editorial digest). Held back while the app's update is ready: the chip
    // opens that dialog for the update then, and a second door competes with
    // the one it came for (#1187). Every other time it is there, and after the
    // header too.
    expect(notes).toMatch(/\{onTour && !updateVersion && <button className="btn rn-tour" type="button" onClick=\{onTour\}>\{t\("shell\.notes\.tour"\)\}<\/button>\}/);
    expect(notes.indexOf('t("shell.notes.tour")')).toBeGreaterThan(notes.indexOf('aria-label={t("shell.closeEsc")}'));
    // The notes close and the tour opens through named operations now. Both
    // doors are in components/DeckDialogs.tsx, which App.tsx hands the welcome
    // hook whole.
    expect(bare(read("App.tsx"))).toMatch(/<DeckDialogs\b[^>]*\bwelcome=\{welcome\}/);
    expect(app).toMatch(/onTour=\{\(\) => \{ closeReleaseNotes\(\); openTour\(\); \}\}/);
    expect(app).toMatch(/onTour=\{\(\) => \{ setKeyHelpOpen\(false\); openTour\(\); \}\}/);
  });

  it("gives the empty canvas its way back, and only while the server is there", () => {
    expect(app).toMatch(/\{!offline && \(\s*<div className="empty-actions"[^>]*>\s*<button type="button" className="btn empty-tour" onClick=\{onTour\}>\{t\("board\.hero\.tour"\)\}<\/button>/);
    // The hero is pointer-transparent so a drag starting on it pans; the one
    // control on it has to be given its pointer back or it is a drawing of a
    // button.
    expect(css).toMatch(/\.empty-hero \.empty-tour \{[^}]*pointer-events: auto/);
  });
});

describe("the README shows the same pictures", () => {
  // assets/guide-svg.mjs renders every step to a standalone .svg and the
  // README embeds them, so the front page shows exactly what a new install
  // shows. This is what keeps the two from drifting: a step whose line has
  // changed since the last render fails here until the script is run again.
  const readme = read("../../README.md");

  it("has one rendered picture per step, named by the step's own line", () => {
    for (const [name, steps] of [["welcome", WELCOME_STEPS], ["lan", LAN_STEPS]] as const) {
      steps.forEach((step, i) => {
        const svg = read(`../../assets/guide/${name}-${i + 1}.svg`);
        expect(svg, `${name}-${i + 1}`).toContain(`aria-label=${JSON.stringify(step.line)}`);
        // Themed by the sheet's own tokens, pinned inside the file, and not by
        // a colour somebody typed into the script.
        expect(svg).toContain("--accent:#7dd3fc");
        expect(svg).not.toContain("aria-hidden");
      });
    }
  });

  it("embeds all eleven, each captioned with its line", () => {
    for (const [name, steps] of [["welcome", WELCOME_STEPS], ["lan", LAN_STEPS]] as const) {
      steps.forEach((step, i) => {
        expect(readme).toContain(`<img src="assets/guide/${name}-${i + 1}.svg" width="440" alt="${step.line}">`);
      });
    }
    expect(readme).toContain("## Local network");
    expect(readme).toContain("[Local network](#local-network)");
  });
});
