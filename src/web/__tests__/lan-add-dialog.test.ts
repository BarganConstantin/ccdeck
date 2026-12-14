// `+ add a deck` is two methods and three tasks, and for one release it drew
// them as two methods and a stray button.
//
// The dialog held BY ADDRESS (heading, field, three lines of prose) and WITH AN
// INVITE (heading, field, one line of prose), and then `make an invite for
// them` — full width, bordered, centred, at the foot of the invite section,
// directly under that section's help. Which is the position a form puts its
// submit and the heaviest mark in the dialog, spent on the one action that does
// not add a deck at all: it is the OTHER DIRECTION of the invite method, where
// they add this deck rather than this deck adding them.
//
// This file pins what the rewrite decided, in the two places a regression would
// actually land: the shape of the dialog, and the sentences that carry the one
// difference a reader is choosing between.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { addressFault, faultLine } from "../components/LanAddDeckModal";
import { parseAddress } from "../lan-add-deck";
import { writeFailure } from "../use-lan-section";
import { sheetText } from "./sheet-source";
import { english } from "./lan-english-source";

/** The dialog, with its comments taken out, so no rule here can be satisfied by
 *  a paragraph that describes it. */
const ADD = english(readFileSync(
  fileURLToPath(new URL("../components/LanAddDeckModal.tsx", import.meta.url)),
  "utf8",
)).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");

const CSS = sheetText();

/** The body of the first rule whose selector matches, comments stripped. */
function rule(selector: string): string {
  const at = CSS.indexOf(selector + " {");
  if (at < 0) throw new Error(`no rule for ${selector}`);
  return CSS.slice(at, CSS.indexOf("}", at)).replace(/\/\*[\s\S]*?\*\//g, " ");
}

describe("two ways in, drawn as two of a kind", () => {
  it("keeps the mint off the field it is not the submit of: its own outlined button under the paste field", () => {
    // THE DEFECT. `lan-add-mint` was `width: 100%` and centred, so the strongest
    // thing on screen was the action that does not add a deck — and it sat
    // where a form's submit sits, one line under the paste field's help, so it
    // read as the commit for the field above it.
    //
    // CHANGED ON PURPOSE (V4's Figma): the mint left the heading's row for an
    // outlined `Make an invite` button under the paste field, at the left edge
    // — the kit's quiet button, not a primary and not full width. What this
    // test protects is unchanged: it is drawn outside the field's own row, so
    // it is not read as that field's commit, and it is not the heaviest mark
    // in the dialog.
    expect(ADD).not.toContain("lan-add-mint");
    expect(CSS).not.toContain("lan-add-mint");
    const make = /<button type="button" className="btn lan-make"[\s\S]*?invite\("make"\)/.exec(ADD);
    expect(make, "the mint is an outlined kit button").not.toBeNull();
    expect(make?.[0]).not.toMatch(/primary/);
    expect(make?.[0]).not.toMatch(/ap-manage-btn/);
    // Not inside the paste field's own row, where its commit lives.
    const joinRow = /htmlFor="lan-add-join"[\s\S]*?<\/div>\s*<\/div>/.exec(ADD)?.[0] ?? "";
    expect(joinRow).not.toBe("");
    expect(joinRow).not.toMatch(/invite\("make"\)/);
    // It goes away while one is live, because the card below is then the thing
    // to act on and a deck may only offer one token at a time.
    expect(ADD).toMatch(/\{!live && \(/);
  });

  it("gives each method the same three parts, so the pair reads as a pair", () => {
    // Identical rhythm twice is the whole of "there are two ways in" — no card,
    // no rule, no word spent saying it. The prose used to be three lines under
    // one field and one under the other, which made them look like a main way
    // and an afterthought.
    const sections = [...ADD.matchAll(/<h3 className="lan-h">([\s\S]*?)<\/div>\s*<p className="lan-note">([\s\S]*?)<\/p>/g)];
    expect(sections.length).toBe(2);
    for (const [, , note] of sections) {
      // The By address note may carry the VPN sentence after its own: that
      // one answers a different question, so the length rule reads the first.
      const words = note.replace(/\s*WireGuard or another VPN.*$/, "").trim().split(/\s+/).length;
      expect(words, note.trim()).toBeLessThan(14);
    }
    // And the sentence each one spends is the SAME question answered two ways,
    // because that is the difference a reader is choosing between. Pinned by
    // meaning rather than verbatim, so an honest rewording is not a regression.
    expect(sections[0][2]).toMatch(/accepts/);
    expect(sections[1][2]).toMatch(/nobody has to accept/);
  });

  it("leaves no gutter open for a verb that is not there", () => {
    // The alternative was tried and measured. Holding 70px open for the verb
    // #620 keeps out of an empty row stops the field shrinking once on the
    // first keystroke, and charges for it a permanent ragged right edge: both
    // fields inset from the one the heading's own verb sits on, every time the
    // dialog opens. The resting composition is the one a reader always sees.
    expect(ADD).not.toMatch(/ap-lan-verb/);
    expect(CSS).not.toMatch(/ap-lan-verb/);
    // The gap BETWEEN the two methods has to beat every gap inside one of them,
    // or distance stops grouping anything. A heading sits 6px off its field.
    //
    // CHANGED ON PURPOSE (V4's Figma): a 1px rule now divides the methods, with
    // 16 above it (the body's gap) and 16 below (the second method's padding).
    // The distance between the methods is still the sum, and that is what has
    // to beat the gaps inside one.
    const gap = /gap:\s*(\d+)px/.exec(rule(".modal.lan-add .modal-body"))?.[1];
    const pad = /padding-top:\s*(\d+)px/.exec(rule(".modal.lan-add .modal-section + .modal-section"))?.[1];
    expect(Number(gap) + Number(pad)).toBeGreaterThan(20);
    expect(rule(".modal.lan-add .modal-section + .modal-section")).toMatch(/border-top: 1px solid var\(--line-soft\)/);
  });
});

describe("a refusal says what to do about it", () => {
  it("names which of the three mistakes an address is, because each has its own correction", () => {
    // One sentence covered a missing port, a typo and an IPv6 address written
    // without brackets — three mistakes with three different fixes. The shape
    // is shown rather than described: a person fixing a typed address copies
    // the example.
    expect(addressFault("")).toMatch(/192\.168\.1\.5:54340/);
    expect(addressFault("192.168.1.5")).toMatch(/port/);
    expect(addressFault("192.168.1.5")).toMatch(/192\.168\.1\.5:54340/);
    expect(addressFault("10.0.0.1:")).toMatch(/missing its port/);
    expect(addressFault("192.168.1.5:abc")).toMatch(/number/);
    expect(addressFault("192.168.1.5:70000")).toMatch(/1 to 65535/);
    expect(addressFault("fe80::1:54340")).toMatch(/colons/);
    // And it promises nothing about IPv6, because nothing downstream delivers
    // it: lan-dials splits a stored entry on its last colon too.
    expect(addressFault("fe80::1:54340")).not.toMatch(/\[/);
  });

  it("refuses an unbracketed IPv6 address rather than dialling its last group", () => {
    // `fe80::1` parsed as the host `fe80:` on port 1 — a well-formed entry
    // pointing at nothing, which the list then reports as a failure every
    // minute and no correction fixes, because nothing looks wrong with what was
    // typed.
    expect(parseAddress("fe80::1")).toBeNull();
    expect(parseAddress("fe80::1:54340")).toBeNull();
    expect(parseAddress("[fe80::1]:54340")).toEqual({ addr: "[fe80::1]", port: 54340 });
    expect(parseAddress("192.168.1.5:54340")).toEqual({ addr: "192.168.1.5", port: 54340 });
  });

  it("says what an engine reason means, and still prints one it has never seen", () => {
    // `the deck refused it (expired)` is a code where a next move belongs. A
    // reason this dialog does not know still falls through whole, so a new one
    // is reported rather than swallowed by a guess.
    const known = { expired: "That invite has run out. Ask them for a fresh one." };
    expect(faultLine(known, { ok: false, reason: "expired" }, "use that invite"))
      .toBe(known.expired);
    expect(faultLine(known, { ok: false, reason: "wedged" }, "use that invite"))
      .toBe(writeFailure("use that invite", { ok: false, reason: "wedged" }));
    expect(faultLine(known, null, "use that invite")).toBe(writeFailure("use that invite", null));
  });

  it("ties the message to the field that caused it", () => {
    // One alert box at the top of a dialog with two fields cannot say which one
    // it is about to somebody who is not looking at the top of the dialog.
    expect(ADD).toMatch(/id="lan-add-failure"/);
    expect(ADD).toMatch(/"aria-describedby": "lan-add-failure"/);
    expect(ADD).toMatch(/"aria-invalid": true/);
  });

  it("does not add an address the list already has, or a deck already paired", () => {
    // Both wrote, both closed the dialog, and the list behind it looked exactly
    // as it had — so typing the address of a deck you are already paired with
    // was indistinguishable from typing one that has not answered yet.
    expect(ADD).toMatch(/Already paired with/);
    expect(ADD).toMatch(/already calls that address/);
  });

  it("reports an unreachable invite once, in the list of what was tried", () => {
    // The alert said "nothing answered" at the top of the dialog and the block
    // under the field said it again, with the dialog's whole body pushed down
    // between the two.
    expect(ADD).toMatch(/out\?\.reason === "unreachable"/);
    expect(ADD).toMatch(/setTried\(out\.tried\);\s*setFailure\(null\)/);
  });
});

// The number the other person has to type, which this dialog asks for and,
// for one release, never printed. Their deck shows it in the same place.
describe("this deck's own address", () => {
  it("is printed under the address field, with the port on it", () => {
    expect(ADD).toContain("status.addrs");
    expect(ADD).toMatch(/They type this deck/);
    // Built from the port the listener actually holds, never from a constant:
    // a hard-coded number here would be the placeholder problem again.
    expect(ADD).toMatch(/\$\{a\}:\$\{status\.port\}/);
  });

  it("is drawn only while there is a port to draw", () => {
    // A deck that is switched off has no address to give, and half an address
    // is worse than none: it would be typed and dialled and time out.
    expect(ADD).toMatch(/status\.port != null/);
  });

  // A machine on a tailnet and a wifi has two, and neither side can tell which
  // one the other can route to.
  it("offers every address rather than choosing one", () => {
    expect(ADD).toMatch(/mine\.map/);
  });
});

/** The block both surfaces draw. It was written out inside this dialog and is
 *  now one component, because the panel draws it too — under the switch, where
 *  somebody finds out before concluding the feature is broken. The rules below
 *  are about the block's substance, so they followed it; that there is exactly
 *  one of it is pinned in lan-blocked-inbound. */
const NOTE = english(readFileSync(
  fileURLToPath(new URL("../components/LanReachNote.tsx", import.meta.url)),
  "utf8",
)).replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");

describe("where the firewall lines are pasted", () => {
  // PowerShell is Windows' word. Saying it to somebody on Arch reads as a
  // dialog meant for a different machine, and the rest of it goes with it.
  it("asks the verdict which shell it wrote for instead of assuming one", () => {
    expect(NOTE).toContain('reach.shell === "sh"');
    expect(NOTE).toMatch(/Run this in a terminal/);
    expect(NOTE).toMatch(/Run this in PowerShell/);
  });

  it("carries what the Linux verdict could not check", () => {
    expect(NOTE).toContain("reach.unsure");
  });

  // And this dialog still draws it: it is where somebody who has already gone
  // looking for a way round the firewall lands, and the way round — the field
  // that makes this deck dial out — is directly under it.
  it("is still drawn here, above the field that is the way round it", () => {
    expect(ADD).toMatch(/<LanReachNote reach=\{status\.reach\} where="dialog" \/>/);
  });
});
