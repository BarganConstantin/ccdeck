// #712. The deck now says what changed after an upgrade, and the interesting
// half of that feature is every case in which it says nothing.
//
// #717 then corrected the half of it that was wrong: "nothing stored" was read
// as "a person new to this product", and it is very often the same person on a
// second machine — someone who has missed exactly what anyone skipping a
// version misses, and who got silence at the one moment the deck had something
// to say. A first run now shows the release it just installed, and only that.
//
// Five ways to build it wrong, and one case each below:
//
//   A fresh install is told the whole history. "Nothing stored" and "show
//   everything" are the same null, and the wrong reading of it greets a new
//   user with five releases of notes about controls in an app they have not
//   opened yet. Still wrong, and now one entry away from being right, which is
//   the more dangerous shape of the same mistake.
//
//   A fresh install is told nothing, on a release that had something to say.
//   #717 itself, reported from a real machine: the deck installed on a second
//   PC, opened, and said nothing that had changed.
//
//   Versions are compared as strings. "1.10.0" < "1.9.0" is true of text and
//   false of releases, so a deck on 1.10 would show 1.9's notes and then never
//   show anything again.
//
//   A stored version NEWER than the running one replays history. A downgrade,
//   an `npx ccdeck@1.40` for a bisect, or one browser profile pointed at two
//   machines — all of which must be silent, and none of which must drag the
//   marker back down.
//
//   The store throws instead of answering. A blocked profile then looks like a
//   first run on every single load, and a modal that reappears forever is worse
//   than one that never appears at all. #717 sharpened this one too: a first
//   run is no longer silent by itself, so the silence a blocked profile needs
//   has to be asked for by name.
//
// Plain node, no DOM: the whole decision is a pure function over three values,
// which is the reason it is a module and not a hook.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  compareVersions,
  releaseNotesIntro,
  versionRangeLabel,
  decideReleaseNotes,
  decideWelcome,
  readTourSeen,
  writeTourSeen,
  TOUR_SEEN_KEY,
  TOUR_EDITION,
  TOUR_EDITION_KEY,
  tourEditionOf,
  isVersion,
  notesBetween,
  notesForVersion,
  readNotes,
  readSeen,
  RELEASE_NOTES,
  RELEASE_NOTES_SEEN_KEY,
  remembersSeen,
  splitNoteTitle,
  writeSeen,
  type VersionNotes,
} from "../release-notes";
// The repo's other comparator, and the reason this one is allowed to exist:
// self-update.mjs opens with node:fs and node:child_process, so the browser
// bundle cannot import it. Held against this one below so the two cannot drift.
import { isOlder } from "../../server/self-update.mjs";
import { clientText } from "./client-source";
import { sheetText } from "./sheet-source";

const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

/** The same text with its comments gone — the only form an "appears nowhere"
 *  assertion may read, for the reason duplicated-helpers.test.ts gives: this
 *  repo's prose names the thing it is explaining, so a search over raw source
 *  finds the paragraph saying where a decision lives and calls it the decision. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n").filter(line => !/^\s*\/\//.test(line)).join("\n");
}

const note = (title: string) => ({ title, body: `${title}, at length.` });

/** A file with something to say in three of its releases. */
const NOTES: VersionNotes[] = [
  { version: "1.48.0", notes: [note("c")] },
  { version: "1.45.0", notes: [note("b")] },
  { version: "1.43.0", notes: [note("a")] },
];

const shown = (d: { show: VersionNotes[] }) => d.show.map(v => v.version);

describe("comparing two versions", () => {
  it("orders by number and not by text, which is the whole trap", () => {
    // Every one of these is the wrong way round under a string comparison.
    expect(compareVersions("1.9.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareVersions("1.9.0", "1.100.0")).toBeLessThan(0);
    expect(compareVersions("2.0.0", "10.0.0")).toBeLessThan(0);
    // …and the proof that the trap is real, so the assertions above are not
    // merely restating what `<` would have done anyway.
    expect("1.9.0" < "1.10.0").toBe(false);
  });

  it("reads a missing trailing segment as zero", () => {
    expect(compareVersions("1.30", "1.30.0")).toBe(0);
    expect(compareVersions("1.30", "1.30.1")).toBeLessThan(0);
    expect(compareVersions("1.45.0", "1.45.0")).toBe(0);
  });

  it("treats a prerelease as its release, which the server's copy no longer does", () => {
    // This said "the way the server's copy does", and that stopped being true
    // with #976: `isOlder` needs semver's rule, because a deck stranded on
    // 3.23.0-rc.1 that reads 3.23.0 as older produces no upgrade notice and
    // cannot be brought back off the candidate from inside the product.
    //
    // THIS side keeps the old answer, and it is not inertia. The question here
    // is "which notes has this user already read", and a prerelease of 1.46.0
    // carries 1.46.0's notes — there are no separate rc notes to show and no
    // second copy to withhold. Answering -1 instead would replay 1.46.0's notes
    // at somebody who had just read them on the candidate.
    //
    // Two comparators that genuinely differ on one rule is the thing the sweep
    // below now pins, rather than an equality that has quietly stopped holding.
    expect(compareVersions("1.46.0-rc1", "1.46.0")).toBe(0);
    expect(isOlder("1.46.0-rc1", "1.46.0")).toBe(true);
    expect(compareVersions("1.46.0-rc.2", "1.46.0-rc.1")).toBeGreaterThan(0);
    // A build tag whose parts are numbers reads as extra segments and therefore
    // as NEWER. Pinned as the inherited behaviour rather than as a design: this
    // repo has never published one, and the release it would be attached to is
    // the one whose notes the user would see either way.
    expect(compareVersions("1.46.0+build.7", "1.46.0")).toBeGreaterThan(0);
  });

  it("answers the same as the server's isOlder on every pair that carries no prerelease", () => {
    // The sweep is what keeps two comparators from drifting apart by accident,
    // and it still has to run — it is the only thing standing between this file
    // and the "1.10.0 sorts before 1.9.0" class of bug in either copy. What
    // changed with #976 is that ONE rule is now deliberately different, so the
    // sweep is asked the question it can still answer honestly: everything
    // without a prerelease in it must agree, exactly.
    const parts = ["0", "1", "2", "9", "10", "30", "99", "100"];
    const versions: string[] = [];
    for (const a of parts) for (const b of parts) for (const c of parts) versions.push(`${a}.${b}.${c}`);
    versions.push("1.30", "1.9", "2", "1.0.0+build.7", "", "0.9.11", "0.10.0");
    const moved: Array<[string, string]> = [];
    for (const a of versions) for (const b of versions) {
      if ((compareVersions(a, b) < 0) !== isOlder(a, b)) moved.push([a, b]);
    }
    expect(moved).toEqual([]);
  });

  it("differs from isOlder on prerelease pairs, and only in the direction #976 wanted", () => {
    // The named exception, so that "they disagree" can never be the silent
    // state. Every pair below is one the old shared body got backwards; each is
    // now semver-correct on the server and release-notes-correct here.
    const versions = ["0.1.2", "0.1.2-beta.1", "1.0.0", "1.0.0-rc1", "1.30", "2"];
    const moved: Array<string> = [];
    for (const a of versions) for (const b of versions) {
      if ((compareVersions(a, b) < 0) !== isOlder(a, b)) moved.push(`${a} vs ${b}`);
    }
    expect(moved.sort()).toEqual([
      "0.1.2 vs 0.1.2-beta.1",
      "0.1.2-beta.1 vs 0.1.2",
      "1.0.0-rc1 vs 1.0.0",
    ]);
  });

  it("is written here rather than imported, and the file says why", () => {
    // A second comparator is a thing this repo has a test against
    // (duplicated-helpers.test.ts), so the exception is on the record: the
    // reason is stated in the source, and the equivalence above is what keeps
    // the exception honest.
    expect(src("../release-notes.ts")).toMatch(/self-update\.mjs/);
    expect(src("../release-notes.ts")).toMatch(/node:fs/);
  });
});

describe("what counts as a version at all", () => {
  it("refuses the strings a junk marker is actually made of", () => {
    // "" is the one that matters: it is what getItem answers for a key some
    // other code wrote empty, and it compares OLDER than every release — so
    // reading it as a version replays the entire history on a profile that has
    // seen all of it.
    for (const v of ["", " ", "yes", "1", "1.45", "v1.45.0", null, undefined, 145, {}]) {
      expect(isVersion(v), JSON.stringify(v)).toBe(false);
    }
  });

  it("accepts what package.json actually spells", () => {
    for (const v of ["1.45.0", "0.0.1", "1.46.0-rc.1", "10.0.100"]) {
      expect(isVersion(v), v).toBe(true);
    }
  });
});

describe("the tour is shown once to everyone, and the notes after it", () => {
  const d = (reason: string, show: string[] = []) => ({ reason, show: show.map(version => ({ version, notes: [] })) }) as any;

  it("gives a first run the tour and no changelog", () => {
    expect(decideWelcome({ tourSeen: false, decision: d("welcome", ["3.21.0"]) })).toEqual({ tour: true, notes: "none" });
    expect(decideWelcome({ tourSeen: false, decision: d("first-run") })).toEqual({ tour: true, notes: "none" });
  });

  it("gives an upgrade that has never seen the tour the tour first, then the notes", () => {
    // The defect: 3.21.0 introduced the tour, and everyone who upgraded into
    // it had a version stored, so the decision said "new notes" and opened the
    // changelog — the people the tour was made for never saw it.
    expect(decideWelcome({ tourSeen: false, decision: d("new-notes", ["3.21.0"]) })).toEqual({ tour: true, notes: "after" });
    // And with nothing to say about the release, the tour alone.
    expect(decideWelcome({ tourSeen: false, decision: d("nothing-new") })).toEqual({ tour: true, notes: "none" });
  });

  it("gives every later upgrade the notes alone", () => {
    expect(decideWelcome({ tourSeen: true, decision: d("new-notes", ["3.22.0"]) })).toEqual({ tour: false, notes: "now" });
    expect(decideWelcome({ tourSeen: true, decision: d("seen") })).toEqual({ tour: false, notes: "none" });
    expect(decideWelcome({ tourSeen: true, decision: d("welcome", ["3.21.0"]) })).toEqual({ tour: false, notes: "none" });
  });

  it("opens nothing on its own for a profile that cannot remember, or before the version is known", () => {
    // A tour that cannot be recorded is one that comes back on every load —
    // remembersSeen's reasoning, applied to the second marker.
    expect(decideWelcome({ tourSeen: false, decision: d("cannot-remember") })).toEqual({ tour: false, notes: "none" });
    expect(decideWelcome({ tourSeen: false, decision: d("no-version") })).toEqual({ tour: false, notes: "none" });
  });

  it("keeps the two markers apart, so one cannot answer for the other", () => {
    const store = new Map<string, string>();
    const s = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    expect(readTourSeen(s)).toBe(false);
    writeSeen(s, "3.21.0");
    expect(readTourSeen(s)).toBe(false);
    expect(writeTourSeen(s)).toBe(true);
    expect(readTourSeen(s)).toBe(true);
    expect(readSeen(s)).toBe("3.21.0");
    expect(TOUR_SEEN_KEY).not.toBe(RELEASE_NOTES_SEEN_KEY);
  });
});

describe("a new layout is a new tour (V4)", () => {
  // 4.0 redrew the deck: two stripes, the terminal beside the board, the
  // Workspace and the Inspector. Every 3.x profile has tourSeen "1", and the
  // pictures it was shown are of a deck that no longer exists — so the marker
  // that counts is the edition, and the 3.x one is still written for the
  // older decks that read nothing else. Each case is the whole path the
  // welcome hook takes: decideReleaseNotes, the record, decideWelcome, and
  // the close.
  const V4_NOTES: VersionNotes[] = [
    { version: "4.0.0", notes: [note("V4")] },
    { version: "3.82.4", notes: [note("three")] },
  ];
  const memory = (seed: Record<string, string> = {}) => {
    const map = new Map(Object.entries(seed));
    return { map, store: { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); } } };
  };
  /** One load of the deck on `running`, as useWelcomeAndNotes plays it. */
  const load = (store: ReturnType<typeof memory>["store"] | typeof hostile | null, running: string) => {
    const decision = decideReleaseNotes({ stored: readSeen(store), running, notes: V4_NOTES, remembers: remembersSeen(store) });
    if (decision.record) writeSeen(store, decision.record);
    return { decision, plan: decideWelcome({ tourSeen: readTourSeen(store), decision }) };
  };
  const hostile = {
    getItem(): string | null { throw new DOMException("The operation is insecure.", "SecurityError"); },
    setItem() { throw new DOMException("The operation is insecure.", "SecurityError"); },
  };

  it("is edition 2, kept under its own key", () => {
    // The short tour did not raise it: nobody who saw edition 2 gets a tour again.
    expect(TOUR_EDITION).toBe(2);
    expect(TOUR_EDITION_KEY).toBe("agent-dag.tourEdition");
    expect(TOUR_EDITION_KEY).not.toBe(TOUR_SEEN_KEY);
    expect(TOUR_EDITION_KEY).not.toBe(RELEASE_NOTES_SEEN_KEY);
  });

  it("gives a fresh install the tour and no changelog, and nothing on the next load", () => {
    const { store } = memory();
    expect(load(store, "4.0.0").plan).toEqual({ tour: true, notes: "none" });
    expect(writeTourSeen(store)).toBe(true);
    expect(load(store, "4.0.0").plan).toEqual({ tour: false, notes: "none" });
  });

  it("gives a 3.x profile the V4 tour once, then the notes after it", () => {
    // What 3.82.4 left: the 3.x tour seen and its own release read.
    const { store, map } = memory({ [TOUR_SEEN_KEY]: "1", [RELEASE_NOTES_SEEN_KEY]: "3.82.4" });
    expect(readTourSeen(store)).toBe(false);
    const first = load(store, "4.0.0");
    expect(first.decision.reason).toBe("new-notes");
    expect(shown(first.decision)).toEqual(["4.0.0"]);
    expect(first.plan).toEqual({ tour: true, notes: "after" });
    // Closed: both markers written, the 3.x one as the older decks read it.
    expect(writeTourSeen(store)).toBe(true);
    expect(map.get(TOUR_SEEN_KEY)).toBe("1");
    expect(map.get(TOUR_EDITION_KEY)).toBe(String(TOUR_EDITION));
    // Once: the next load opens nothing.
    expect(load(store, "4.0.0").plan).toEqual({ tour: false, notes: "none" });
  });

  it("gives a 4.0 profile that saw the V4 tour the notes alone", () => {
    const { store } = memory({ [TOUR_SEEN_KEY]: "1", [TOUR_EDITION_KEY]: "2", [RELEASE_NOTES_SEEN_KEY]: "3.82.4" });
    expect(readTourSeen(store)).toBe(true);
    expect(load(store, "4.0.0").plan).toEqual({ tour: false, notes: "now" });
  });

  it("opens nothing on its own where the browser cannot remember", () => {
    // Blocked storage reads as unseen, and a write that did not stick says so;
    // the decision is cannot-remember, so no tour comes back on every load.
    expect(readTourSeen(hostile)).toBe(false);
    expect(writeTourSeen(hostile)).toBe(false);
    expect(load(hostile, "4.0.0").plan).toEqual({ tour: false, notes: "none" });
    expect(readTourSeen(null)).toBe(false);
    expect(writeTourSeen(null)).toBe(false);
    expect(load(null, "4.0.0").plan).toEqual({ tour: false, notes: "none" });
    // A store that reads but refuses the edition's write: not reported as kept.
    const map = new Map<string, string>();
    const half = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { if (k === TOUR_EDITION_KEY) throw new Error("quota"); map.set(k, v); },
    };
    expect(writeTourSeen(half)).toBe(false);
    expect(readTourSeen(half)).toBe(false);
  });

  it("opens nothing by itself on a phone, and leaves the tour for a wider window", () => {
    // A phone has neither edge, no terminal beside the board and no
    // Workspace: every picture would be of somebody else's screen.
    const fresh = memory();
    expect(decideWelcome({ tourSeen: false, decision: load(fresh.store, "4.0.0").decision, phone: true })).toEqual({ tour: false, notes: "none" });
    // A 3.x profile on a phone: the notes now, as if the tour had been seen,
    // and nothing recorded for the tour —
    const old = memory({ [TOUR_SEEN_KEY]: "1", [RELEASE_NOTES_SEEN_KEY]: "3.82.3" });
    const decision = decideReleaseNotes({ stored: readSeen(old.store), running: "4.0.0", notes: V4_NOTES, remembers: true });
    expect(decideWelcome({ tourSeen: readTourSeen(old.store), decision, phone: true })).toEqual({ tour: false, notes: "now" });
    expect(old.map.get(TOUR_EDITION_KEY)).toBeUndefined();
    // — so the same profile, wider, still gets the tour.
    expect(decideWelcome({ tourSeen: readTourSeen(old.store), decision, phone: false })).toEqual({ tour: true, notes: "after" });
    // And a phone that has seen it is any other profile that has.
    expect(decideWelcome({ tourSeen: true, decision, phone: true })).toEqual({ tour: false, notes: "now" });
  });

  it("only rises, so a later deck's tour is not marked unseen by this one", () => {
    const { store, map } = memory({ [TOUR_EDITION_KEY]: "3" });
    expect(readTourSeen(store)).toBe(true);
    expect(writeTourSeen(store)).toBe(true);
    expect(map.get(TOUR_EDITION_KEY)).toBe("3");
  });

  it("reads nothing as an edition that is not a whole number", () => {
    expect(tourEditionOf("2")).toBe(2);
    expect(tourEditionOf(2)).toBe(2);
    for (const junk of [null, undefined, "", "1.5", 1.5, "-1", -1, "0", 0, "two", "99999", true, {}]) {
      expect(tourEditionOf(junk), String(junk)).toBe(0);
    }
    const { store } = memory({ [TOUR_SEEN_KEY]: "1", [TOUR_EDITION_KEY]: "yes" });
    expect(readTourSeen(store)).toBe(false);
  });
});

describe("a deck that has never run here (#717)", () => {
  it("shows the release it just installed, and records it", () => {
    // The defect, from the other side. Nothing stored is usually the same
    // person on a second machine, and 1.45.0 changed something they would
    // notice — so the deck says so once instead of waiting for the next upgrade
    // to mention a release they are already running.
    const d = decideReleaseNotes({ stored: null, running: "1.45.0", notes: NOTES });
    expect(d.reason).toBe("welcome");
    expect(shown(d)).toEqual(["1.45.0"]);
    expect(d.record).toBe("1.45.0");
  });

  it("hands a new install ONE release and not the file behind it", () => {
    // The half #712 got right and #717 keeps: a brand-new install on the newest
    // release, with three releases' worth of notes sitting in the package, is
    // shown the one it is running. The other two describe controls in an app
    // this reader has not looked at yet, and five of those is the changelog in
    // the face the whole feature was designed to avoid.
    const d = decideReleaseNotes({ stored: null, running: "1.48.0", notes: NOTES });
    expect(shown(d)).toEqual(["1.48.0"]);
    expect(shown(d)).not.toContain("1.45.0");
    expect(shown(d)).not.toContain("1.43.0");
  });

  it("stays silent when the release it just installed said nothing", () => {
    // Most releases, and the reason the dialog is worth reading when it does
    // open. 1.47.0 is not in the file, so a fresh install lands on it in
    // exactly the silence #712 gave every first run.
    const d = decideReleaseNotes({ stored: null, running: "1.47.0", notes: NOTES });
    expect(d.reason).toBe("first-run");
    expect(d.show).toEqual([]);
    // Recorded all the same: this is what makes the NEXT upgrade an upgrade
    // rather than a second first run showing 1.48.0 on its own.
    expect(d.record).toBe("1.47.0");
  });

  it("is a different event from having seen these already", () => {
    // The marker is the difference, and conflating the two is how it either
    // never gets written or gets written when it must not be.
    const first = decideReleaseNotes({ stored: null, running: "1.45.0", notes: NOTES });
    const seen = decideReleaseNotes({ stored: "1.45.0", running: "1.45.0", notes: NOTES });
    expect(seen.reason).toBe("seen");
    expect(seen.show).toEqual([]);
    expect(seen.record).toBeNull();
    expect(first.record).not.toBeNull();
  });

  it("treats an unreadable or junk marker as a first run, not as very old", () => {
    // The assertion that matters is the second one. "" compares older than
    // every release, so reading it as a version would replay the entire file —
    // and now that a first run shows SOMETHING, a run of one is the only answer
    // that tells "junk marker" from "very old marker" apart.
    for (const stored of ["", "  ", "null", "undefined", "1.45"]) {
      const d = decideReleaseNotes({ stored, running: "1.48.0", notes: NOTES });
      expect(d.reason, JSON.stringify(stored)).toBe("welcome");
      expect(shown(d), JSON.stringify(stored)).toEqual(["1.48.0"]);
    }
  });

  it("welcomes a prerelease with its release's notes", () => {
    // 1.48.0-rc1 IS 1.48.0 to every comparison in this module, and the notes
    // for 1.48.0 are the notes for the code an rc1 is running.
    const d = decideReleaseNotes({ stored: null, running: "1.48.0-rc1", notes: NOTES });
    expect(shown(d)).toEqual(["1.48.0"]);
  });
});

describe("the one release a first run is shown", () => {
  it("is the running release and nothing adjacent to it", () => {
    expect(notesForVersion(NOTES, "1.48.0").map(v => v.version)).toEqual(["1.48.0"]);
    // Neither the range below it nor the range above: this is not a range.
    expect(notesForVersion(NOTES, "1.44.0")).toEqual([]);
    expect(notesForVersion(NOTES, "1.47.0")).toEqual([]);
  });

  it("is not notesBetween wearing a different name", () => {
    // The mistake worth pinning: `notesBetween(NOTES, null, running)` is what a
    // first run must NOT be handed, and on the newest release it is the whole
    // file. Same input, and the two answers have to differ.
    expect(notesBetween(NOTES, null, "1.48.0").length).toBe(3);
    expect(notesForVersion(NOTES, "1.48.0").length).toBe(1);
  });

  it("reads a missing trailing segment the way every other comparison here does", () => {
    expect(notesForVersion([{ version: "1.30.0", notes: [note("x")] }], "1.30")
      .map(v => v.version)).toEqual(["1.30.0"]);
  });
});

describe("a deck that has been upgraded", () => {
  it("collects every release the user skipped into one appearance", () => {
    const d = decideReleaseNotes({ stored: "1.42.0", running: "1.48.0", notes: NOTES });
    expect(d.reason).toBe("new-notes");
    expect(shown(d)).toEqual(["1.48.0", "1.45.0", "1.43.0"]);
    expect(d.record).toBe("1.48.0");
  });

  it("includes the release it is running and excludes the one already seen", () => {
    // The two ends of the range, and both are load-bearing. Exclusive at the
    // bottom or the same notes come back every upgrade; inclusive at the top or
    // the notes for the release you just took are the ones you never see.
    const d = decideReleaseNotes({ stored: "1.45.0", running: "1.48.0", notes: NOTES });
    expect(shown(d)).toEqual(["1.48.0"]);
    const later = decideReleaseNotes({ stored: "1.48.0", running: "1.48.0", notes: NOTES });
    expect(shown(later)).toEqual([]);
  });

  it("records the new version even when the releases in between said nothing", () => {
    // The normal release, and the reason the modal is worth reading at all.
    const d = decideReleaseNotes({ stored: "1.45.0", running: "1.47.0", notes: NOTES });
    expect(d.reason).toBe("nothing-new");
    expect(d.show).toEqual([]);
    expect(d.record).toBe("1.47.0");
  });

  it("orders a run of releases newest first", () => {
    const jumbled: VersionNotes[] = [
      { version: "1.43.0", notes: [note("a")] },
      { version: "1.48.0", notes: [note("c")] },
      { version: "1.45.0", notes: [note("b")] },
    ];
    const d = decideReleaseNotes({ stored: "1.42.0", running: "1.48.0", notes: readNotes(
      Object.fromEntries(jumbled.map(v => [v.version, v.notes])),
    ) });
    expect(shown(d)).toEqual(["1.48.0", "1.45.0", "1.43.0"]);
  });

  it("does not show a release newer than the one running", () => {
    // dist/web on disk can be newer than the process serving it, and a note
    // about behaviour that is not live yet is a note about nothing.
    const d = decideReleaseNotes({ stored: "1.42.0", running: "1.45.0", notes: NOTES });
    expect(shown(d)).toEqual(["1.45.0", "1.43.0"]);
  });
});

describe("a stored version newer than the running one", () => {
  it("shows nothing rather than replaying history", () => {
    const d = decideReleaseNotes({ stored: "1.48.0", running: "1.45.0", notes: NOTES });
    expect(d.reason).toBe("ahead");
    expect(d.show).toEqual([]);
  });

  it("leaves the marker where it is, so the newer deck stays quiet too", () => {
    // The half a `Math.min`-shaped implementation gets wrong. Dropping the
    // marker to 1.45.0 here would replay 1.46 through 1.48 the next time the
    // same profile opened the newer deck.
    const d = decideReleaseNotes({ stored: "1.48.0", running: "1.45.0", notes: NOTES });
    expect(d.record).toBeNull();
  });

  it("does not throw on any pair of versions it could be handed", () => {
    for (const stored of ["1.48.0", "0.0.1", "99.99.99", "1.45.0-rc1"]) {
      for (const running of ["1.45.0", "2.0.0", "1.45.0"]) {
        expect(() => decideReleaseNotes({ stored, running, notes: NOTES })).not.toThrow();
      }
    }
  });
});

describe("a deck that does not know what it is running", () => {
  it("shows nothing and writes nothing until /api/version answers", () => {
    for (const running of [null, "", "unknown"]) {
      const d = decideReleaseNotes({ stored: "1.42.0", running, notes: NOTES });
      expect(d.reason, JSON.stringify(running)).toBe("no-version");
      expect(d.show).toEqual([]);
      // Writing here would record a version the deck cannot name, and the next
      // real answer would be compared against it.
      expect(d.record).toBeNull();
    }
  });
});

describe("everything up to the running version, for the chip", () => {
  it("is the same range with nothing seen yet", () => {
    expect(notesBetween(NOTES, null, "1.48.0").map(v => v.version))
      .toEqual(["1.48.0", "1.45.0", "1.43.0"]);
    expect(notesBetween(NOTES, null, "1.44.0").map(v => v.version)).toEqual(["1.43.0"]);
  });

  it("is empty on a deck older than everything in the file", () => {
    expect(notesBetween(NOTES, null, "1.0.0")).toEqual([]);
  });
});

describe("a browser that refuses to remember", () => {
  /** Safari with "Block All Cookies", Chrome with site data blocked: the
   *  accessor itself throws, so a try around getItem alone never runs. */
  const hostile = {
    getItem() { throw new DOMException("The operation is insecure.", "SecurityError"); },
    setItem() { throw new DOMException("The operation is insecure.", "SecurityError"); },
  };

  it("reads as 'nothing seen' instead of throwing", () => {
    expect(readSeen(hostile)).toBeNull();
    expect(readSeen(null)).toBeNull();
  });

  it("reports a write that did not stick rather than pretending", () => {
    expect(writeSeen(hostile, "1.45.0")).toBe(false);
    expect(writeSeen(null, "1.45.0")).toBe(false);
  });

  it("is told apart from a profile that simply has nothing stored", () => {
    // Since #717 this is the whole difference between the two, because the
    // marker reads as null for both and one of them now announces a release.
    expect(remembersSeen(hostile)).toBe(false);
    expect(remembersSeen(null)).toBe(false);
    expect(remembersSeen(undefined)).toBe(false);
    const map = new Map<string, string>();
    expect(remembersSeen({ getItem: (k: string) => map.get(k) ?? null, setItem: () => {} })).toBe(true);
  });

  it("lands on silence, not on a modal every single load", () => {
    // The full path, with the store standing in for a locked-down profile.
    // #717 made this the case that needs saying out loud: a first run on a
    // release WITH notes announces it, and this profile cannot record having
    // been shown anything — so announcing here would announce the same release
    // on every load until the next upgrade. A blocked store costs the notes
    // once and never repeats them; the version chip is still the way in.
    const d = decideReleaseNotes({
      stored: readSeen(hostile), running: "1.48.0", notes: NOTES, remembers: remembersSeen(hostile),
    });
    expect(d.reason).toBe("cannot-remember");
    expect(d.show).toEqual([]);
    expect(writeSeen(hostile, d.record!)).toBe(false);
  });

  it("is the only reason that silence is left, on a release with notes", () => {
    // The contrast, so the case above cannot pass because the answer is silent
    // for everybody. Same versions, same file, a store that answers: a dialog.
    const map = new Map<string, string>();
    const store = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); } };
    const d = decideReleaseNotes({
      stored: readSeen(store), running: "1.48.0", notes: NOTES, remembers: remembersSeen(store),
    });
    expect(d.reason).toBe("welcome");
    expect(shown(d)).toEqual(["1.48.0"]);
  });

  it("assumes an ordinary browser when the caller says nothing about storage", () => {
    // The default is what every case in this file that has no opinion about
    // storage is relying on, so it is stated once rather than repeated.
    const spelled = decideReleaseNotes({ stored: null, running: "1.48.0", notes: NOTES, remembers: true });
    const silent = decideReleaseNotes({ stored: null, running: "1.48.0", notes: NOTES });
    expect(silent).toEqual(spelled);
  });

  it("round-trips through a store that works", () => {
    const map = new Map<string, string>();
    const store = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
    expect(writeSeen(store, "1.45.0")).toBe(true);
    expect(map.get(RELEASE_NOTES_SEEN_KEY)).toBe("1.45.0");
    expect(readSeen(store)).toBe("1.45.0");
  });

  it("refuses a stored value that is not a version", () => {
    const map = new Map<string, string>([[RELEASE_NOTES_SEEN_KEY, ""]]);
    const store = { getItem: (k: string) => map.get(k) ?? null, setItem: () => {} };
    expect(readSeen(store)).toBeNull();
  });
});

describe("reading the notes file", () => {
  it("skips the key the file carries its own instructions in", () => {
    const parsed = readNotes({ "//": ["how to write this file"], "1.45.0": [note("x")] });
    expect(parsed.map(v => v.version)).toEqual(["1.45.0"]);
  });

  it("drops what it cannot use rather than failing a running deck", () => {
    const parsed = readNotes({
      "1.45": [note("mis-keyed")],
      "1.46.0": "not a list",
      "1.47.0": [],
      "1.48.0": [{ title: "", body: "no title" }, { title: "no body", body: "  " }],
      "1.49.0": [note("kept")],
    });
    expect(parsed.map(v => v.version)).toEqual(["1.49.0"]);
  });

  it("answers an empty list for anything that is not an object", () => {
    for (const v of [null, undefined, "", 7, []]) expect(readNotes(v)).toEqual([]);
  });

  it("sorts newest first however the file is written", () => {
    const parsed = readNotes({ "1.9.0": [note("old")], "1.10.0": [note("new")] });
    expect(parsed.map(v => v.version)).toEqual(["1.10.0", "1.9.0"]);
  });
});

describe("the notes that actually shipped", () => {
  it("carries the one entry this feature was built for", () => {
    const v145 = RELEASE_NOTES.find(v => v.version === "1.45.0");
    expect(v145).toBeDefined();
    const text = v145!.notes.map(n => `${n.title} ${n.body}`).join(" ");
    expect(text).toMatch(/settings\.json/);
    expect(text).toMatch(/Codex/);
  });

  it("reaches everyone who arrives on it, by either road, and nobody else", () => {
    // Upgraded onto it.
    expect(shown(decideReleaseNotes({ stored: "1.44.1", running: "1.45.0", notes: RELEASE_NOTES })))
      .toContain("1.45.0");
    // Installed straight onto it, on a machine that had never run the deck —
    // #717, against the notes that actually shipped rather than a fixture.
    expect(shown(decideReleaseNotes({ stored: null, running: "1.45.0", notes: RELEASE_NOTES })))
      .toEqual(["1.45.0"]);
    // And nobody else: not a reader who has already seen it…
    expect(decideReleaseNotes({ stored: "1.45.0", running: "1.45.0", notes: RELEASE_NOTES }).show)
      .toEqual([]);
    // …and not a first run on a release that said nothing of its own, which is
    // what most first runs land on.
    expect(decideReleaseNotes({ stored: null, running: "1.44.0", notes: RELEASE_NOTES }).show)
      .toEqual([]);
  });
});

describe("what the dialog says about itself", () => {
  it("names one release on its own and several as a span", () => {
    expect(versionRangeLabel([])).toBe("");
    expect(versionRangeLabel(NOTES.slice(0, 1))).toBe("v1.48.0");
    // Oldest first: a span is read in the direction it was travelled, even
    // though the list beneath it runs newest first.
    expect(versionRangeLabel(NOTES)).toBe("v1.43.0 – v1.48.0");
  });

  it("answers 'why is this here' differently for the two ways in", () => {
    // The deck raised it: the first line has to name what the user has been
    // caught up to, or an unasked-for dialog is just an interruption.
    const auto = releaseNotesIntro({ since: "1.42.0", running: "1.48.0", entries: NOTES });
    expect(auto).toContain("v1.42.0");
    expect(auto).toContain("3 releases");
    // …and the way back, because the dialog being dismissible without regret
    // depends entirely on it. It has to name the control that exists, and since
    // #715 that is the version in the topbar — the separate What's new button
    // this sentence used to send people to is gone, and a dialog pointing at a
    // control that is not there is worse than one that points at nothing.
    expect(auto).toContain("Clicking the version in the topbar brings this back.");
    expect(auto).not.toMatch(/What's new button/);
    // The user opened it: a different sentence, not a missing one.
    const browsed = releaseNotesIntro({ since: null, running: "1.48.0", entries: NOTES });
    expect(browsed).not.toContain("v1.42.0");
    expect(browsed).toMatch(/newest first/i);
  });

  it("counts one release in the singular", () => {
    const one = { since: "1.47.0", running: "1.48.0", entries: NOTES.slice(0, 1) };
    expect(releaseNotesIntro(one)).toContain("one release");
    expect(releaseNotesIntro(one)).not.toContain("1 releases");
  });

  it("has a third sentence for a first run, and it is nobody else's", () => {
    // Three routes, three first lines, and the failure mode is that two of them
    // are the same sentence: a first run reads `since: null` exactly as a
    // browse does, and the browse sentence for a list headed by the running
    // release ends "and everything before it", which a welcome does not show.
    const auto = releaseNotesIntro({ since: "1.42.0", running: "1.48.0", entries: NOTES });
    const browsed = releaseNotesIntro({ since: null, running: "1.48.0", entries: NOTES });
    const welcomed = releaseNotesIntro({
      since: null, running: "1.48.0", entries: NOTES.slice(0, 1), firstRun: true,
    });
    expect(new Set([auto, browsed, welcomed]).size).toBe(3);
  });

  it("has something to say about an empty run rather than an empty box", () => {
    // #715 stopped gating the chip on the run being non-empty, so this sentence
    // is reachable by a click now rather than only by a caller's mistake: a
    // deck older than everything in its own notes file opens this, and has to
    // find a sentence in it rather than an empty dialog.
    for (const since of ["1.45.0", null]) {
      expect(releaseNotesIntro({ since, running: "1.0.0", entries: [] }).length).toBeGreaterThan(30);
    }
  });
});

// ── the sentence the browse route can most easily get wrong (#715) ──────────
//
// The chip opens this on any release, and most releases changed nothing a user
// would notice. What the reader sees then is a list headed by an OLDER version
// than the one in the topbar, and the failure there is not an empty box — it is
// a full one that reads as though v1.45.0's notes describe the v1.47.0 they are
// running.

describe("what the first line says about the release you are actually on", () => {
  const browse = (running: string | null, entries = NOTES) =>
    releaseNotesIntro({ since: null, running, entries });

  it("says so when the running release is the one at the top of the list", () => {
    const line = browse("1.48.0");
    expect(line).toContain("You are running v1.48.0");
    expect(line).toContain("this is what it changed");
  });

  it("names the maintenance release and explains the older notes below", () => {
    // The case that made this function need `running` at all. 1.47.0 is not in
    // NOTES, so the list opens with 1.45.0. "Everything this build has to say"
    // is true here and still misleads, because the number on the chip that
    // opened it says 1.47.0.
    const line = browse("1.47.0", notesBetween(NOTES, null, "1.47.0"));
    expect(line).toContain("v1.47.0");
    expect(line).toContain("🐛 Bug fixes and performance improvements.");
    expect(line).toContain("Earlier release notes are shown below.");
    // And it must not read as an upgrade: nothing is new, nobody was caught up
    // anywhere, and this is the reader asking rather than the deck announcing.
    expect(line).not.toMatch(/caught up/);
    expect(line).not.toMatch(/Since then/);
  });

  it("claims nothing about the running release when it does not know one", () => {
    // /api/version never answered and the bundle's own number is standing in;
    // the browse route still opens, and the sentence stays true by saying less.
    for (const running of [null, "", "unknown"]) {
      const line = browse(running);
      expect(line, JSON.stringify(running)).toMatch(/newest first/);
      expect(line, JSON.stringify(running)).not.toMatch(/You are running/);
      expect(line, JSON.stringify(running)).not.toMatch(/changed nothing/);
    }
  });

  it("does not claim a release ahead of the run is the one you are on", () => {
    // Unreachable through the chip, which never asks for notes past the running
    // version, and reachable by any other caller. The answer stays honest by
    // naming no version at all.
    const line = browse("1.44.0");
    expect(line).not.toContain("You are running v1.44.0");
    expect(line).toMatch(/newest first/);
  });
});

// ── the sentence a first run must not be given (#717) ───────────────────────
//
// The deck now raises this dialog on a profile it has never run in, and that
// route reads `since: null` exactly as the version chip does. The two are not
// the same event and must not read as one: a welcome shows ONE release and the
// browse sentence promises everything behind it, and the upgrade sentence —
// which is the one a careless `since` would reach — names a version this reader
// has never run.

describe("what the first line says on a first run", () => {
  const welcome = (running: string | null, entries = NOTES.slice(0, 1)) =>
    releaseNotesIntro({ since: null, running, entries, firstRun: true });

  it("names the release you just installed, in a sentence of its own", () => {
    const line = welcome("1.48.0");
    expect(line).toContain("v1.48.0");
    // Not the browse sentence, which names the same version and then makes a
    // promise about ordering over a list that has one entry in it. Every browse
    // sentence says "newest first"; a welcome has no order to claim.
    expect(line).not.toMatch(/newest first/);
  });

  it("does not tell somebody they were caught up at a version they never ran", () => {
    // The lie this route can tell, and the one the issue names. There is no
    // "since" for a first run — nothing was stored, nobody was caught up
    // anywhere, and a sentence claiming otherwise is worse than none.
    const line = welcome("1.48.0");
    expect(line).not.toMatch(/caught up/);
    expect(line).not.toMatch(/Since then/);
    // …while the route that really does have a `since` still says it, so this
    // is not passing because the sentence was deleted for everybody.
    expect(releaseNotesIntro({ since: "1.42.0", running: "1.48.0", entries: NOTES }))
      .toMatch(/caught up/);
  });

  it("does not promise the history it is deliberately not showing", () => {
    // The browse sentence for the same shape of list ends "and everything
    // before it, newest first". Below a welcome that is one release, that is a
    // promise the dialog does not keep.
    expect(welcome("1.48.0")).not.toMatch(/everything before it/);
    expect(releaseNotesIntro({ since: null, running: "1.48.0", entries: NOTES }))
      .toMatch(/everything before it/);
  });

  it("says where the releases it is not showing can be found", () => {
    // A welcome withholds the history on purpose, so it owes the reader the way
    // to it — and it is the same control every other route names, because it is
    // the only one there is.
    expect(welcome("1.48.0")).toContain("version in the topbar");
  });

  it("claims nothing about a release the deck cannot name", () => {
    // Unreachable through decideReleaseNotes, which has no first run without a
    // running version. A caller that manages it gets the browse sentence rather
    // than a welcome to "vnull".
    for (const running of [null, "", "unknown"]) {
      const line = welcome(running);
      expect(line, JSON.stringify(running)).not.toMatch(/has not run in this browser/);
      expect(line, JSON.stringify(running)).toMatch(/newest first/);
    }
  });

  it("leaves the two routes that came before it exactly as they were", () => {
    // `firstRun` defaults to absent, and the day it starts leaking into the
    // other two is the day the dialog begins welcoming people who have been
    // running the deck for a year.
    const auto = releaseNotesIntro({ since: "1.42.0", running: "1.48.0", entries: NOTES });
    const browsed = releaseNotesIntro({ since: null, running: "1.48.0", entries: NOTES });
    for (const line of [auto, browsed]) expect(line).not.toMatch(/has not run in this browser/);
    expect(releaseNotesIntro({ since: "1.42.0", running: "1.48.0", entries: NOTES, firstRun: false }))
      .toBe(auto);
  });
});

// ── the emoji that read as flush against the first word (#715) ──────────────
//
// Reported from a screenshot as "🔊Pick a volume". The space is in the JSON,
// survives the bundle and reaches the DOM — Chrome measures it at 3.332px
// against a 3.324px word space at the same size — so nothing strips it and
// nothing is missing from the data. What is missing is the side bearing a
// colour glyph does not have, and supplying that is the renderer's job. This is
// the half of it that can be wrong.

describe("splitting a note title at its leading emoji", () => {
  it("takes the emoji off and leaves the space on the text", () => {
    const { icon, rest } = splitNoteTitle("🔊 Pick a volume");
    expect(icon).toBe("🔊");
    // The space stays in `rest` on purpose: it is what keeps the rendered
    // string identical to the title, so the accessible name, a find-in-page and
    // a copy out of the dialog are all unchanged by the split.
    expect(rest).toBe(" Pick a volume");
  });

  it("is lossless on every string it is given", () => {
    // The invariant the whole thing rests on. A split that dropped a character
    // would be a renderer quietly editing release notes.
    for (const title of [
      "🔊 Pick a volume", "✨ This box is new", "🔕 The deck no longer puts anything there",
      "No emoji at all", "", " ", "🔊", "🔊 ", "🔊  two spaces", "🔊Pick a volume",
      "👍🏽 A skin tone", "👨‍👩‍👧 A joined family", "🇬🇧 A flag", "❤️ A variation selector",
      "1.46.0 is out", "— an em dash", "🔊 🔕 two of them",
    ]) {
      const { icon, rest } = splitNoteTitle(title);
      expect((icon ?? "") + rest, JSON.stringify(title)).toBe(title);
    }
  });

  it("leaves a title that does not open with one exactly as it was", () => {
    for (const title of ["The deck no longer puts anything there", "1.46.0 changed a default", ""]) {
      expect(splitNoteTitle(title), title).toEqual({ icon: null, rest: title });
    }
  });

  it("keeps a multi-codepoint emoji whole rather than splitting it in half", () => {
    // A ZWJ sequence, a skin tone and a flag are each ONE thing on screen.
    // Taking only the first codepoint would strand the rest of the glyph at the
    // head of the sentence, which is a far worse bug than the one being fixed.
    expect(splitNoteTitle("👨‍👩‍👧 A joined family").icon).toBe("👨‍👩‍👧");
    expect(splitNoteTitle("👍🏽 A skin tone").icon).toBe("👍🏽");
    expect(splitNoteTitle("🇬🇧 A flag").icon).toBe("🇬🇧");
    expect(splitNoteTitle("❤️ A variation selector").icon).toBe("❤️");
  });

  it("refuses the two shapes the data must not be written in", () => {
    // No space at all: the one case a reader really WOULD see as flush, and it
    // is a data error. Handing it the optical gap here would hide it from the
    // file test whose job is to fail on it.
    expect(splitNoteTitle("🔊Pick a volume").icon).toBeNull();
    // Two spaces: the paper-over this function exists to make unnecessary. It
    // gains nothing from the split, and the file test refuses it as well.
    expect(splitNoteTitle("🔊  Pick a volume").icon).toBeNull();
  });

  it("does not treat a bare emoji with nothing after it as a title's icon", () => {
    // An icon with no sentence beside it is not a note title, and pulling it
    // into a box of its own would leave the paragraph empty.
    expect(splitNoteTitle("🔊").icon).toBeNull();
    expect(splitNoteTitle("🔊 ").icon).toBeNull();
  });
});

describe("how App.tsx wires it up", () => {
  // The feature's surface: App.tsx, which renders the dialog and the tour, and
  // use-welcome-and-notes.ts, which decides when each opens. Not the whole
  // client — six cases here are negatives, and asking them of release-notes.ts
  // (the pure rules) would be asking the wrong file. The slices taken by indexOf
  // land in the hook's half, where the decision effect is.
  // The empty-board heroes moved to components/EmptyHero.tsx; App.tsx and they are read as one.
  // So are use-dialogs.ts, which hands the notes and the tour to the modal gate,
  // and components/DeckDialogs.tsx, which mounts the dialog and the tour.
  const app = src("../App.tsx") + "\n" + src("../use-welcome-and-notes.ts") + "\n" + src("../components/EmptyHero.tsx")
    + "\n" + src("../components/VersionChip.tsx") + "\n" + src("../components/VersionBanner.tsx")
    + "\n" + src("../use-dialogs.ts") + "\n" + src("../components/DeckDialogs.tsx");
  const modal = src("../components/ReleaseNotesModal.tsx");

  it("decides from the version the SERVER is running, not the bundle's", () => {
    // An upgrade replaces dist/web on disk before the process restarts, so the
    // page can be newer than the code answering it. Announcing behaviour that
    // is not live yet is announcing nothing.
    expect(app).toMatch(/decideReleaseNotes\(\{ stored, running: version\?\.running \?\? null, notes: RELEASE_NOTES,/);
  });

  it("asks whether the profile can remember before deciding to announce (#717)", () => {
    // The field that keeps a blocked profile out of the welcome branch. Left
    // off, the call still compiles and the decision defaults to the ordinary
    // browser — which is a dialog on every load, forever, for the profiles that
    // can do least about it.
    expect(app).toMatch(/remembers: remembersSeen\(store\) \}\);/);
    // From the same store the marker was read out of, not a second one.
    expect(app).toMatch(/const store = localStore\(\);/);
  });

  it("holds the decision open until /api/version has answered", () => {
    // The ref must NOT be stamped on the no-version branch, or a deck whose
    // first poll had not landed would never look again.
    const guard = app.slice(app.indexOf('if (decision.reason === "no-version") return;'));
    expect(guard.slice(0, 200)).toMatch(/releaseNotesDecidedRef\.current = true;/);
    const before = app.slice(0, app.indexOf('if (decision.reason === "no-version") return;'));
    expect(before).not.toMatch(/releaseNotesDecidedRef\.current = true;/);
  });

  it("shows it at most once even when the store refuses to remember", () => {
    // Without the ref, a blocked profile reads "nothing stored" on every poll,
    // decides "first run" every time — and if the notes had been shown on that
    // branch they would be shown forever. The ref is the belt; first-run being
    // silent is the braces.
    expect(app).toMatch(/if \(releaseNotesDecidedRef\.current\) return;/);
  });

  it("records what the decision said to record, and only that", () => {
    expect(app).toMatch(/if \(decision\.record\) writeSeen\(store, decision\.record\);/);
    // Never a bare `writeSeen(store, running)` — that is the shape that drags
    // the marker backwards on a downgrade.
    expect(app).not.toMatch(/writeSeen\(store, version/);
  });

  it("gates the canvas shortcuts while it is up, like every other dialog", () => {
    // A click on the dialog's prose drops focus to <body>, and from there a
    // stray "c" would reach Clear behind it. The gate is use-modal-gate.ts's;
    // use-dialogs.ts hands it the notes, which App.tsx hands use-dialogs.ts.
    expect(src("../use-modal-gate.ts")).toMatch(/\|\| keyHelpOpen \|\| releaseNotes != null\s*\|\| feedbackOpen \|\| trafficRadarOpen;/);
    expect(src("../use-dialogs.ts")).toMatch(/useModalGate\(\{[^}]*\breleaseNotes\b/);
    expect(src("../App.tsx")).toMatch(/useDialogs\(\{[^}]*\breleaseNotes\b/);
  });

  it("opens the browse route with nothing marked seen, so it shows everything", () => {
    // `since: null` is what makes the browse route a browse: it is not an
    // announcement, so it neither reads nor writes the marker. `firstRun: false`
    // is what keeps it from reading as one — since #717 those are two different
    // dialogs and both of them have a null `since`.
    expect(app).toMatch(/setReleaseNotes\(\{ entries: everyReleaseNote, since: null, firstRun: false \}\)/);
  });

  it("asks the chip for the whole range and never for a single release (#717)", () => {
    // Two functions that differ by everything-but-one-entry now sit next to
    // each other in that module, and the chip is the route that must have all
    // of it: it is the way back to precisely the releases a first run was
    // deliberately not shown. Which release a first run gets is the decision's
    // business, and `notesForVersion` therefore has no business up here at all.
    expect(app).toMatch(/notesBetween\(RELEASE_NOTES, null, chipVersion\)/);
    expect(code(app)).not.toMatch(/notesForVersion/);
  });

  it("tells the dialog which of the two null-since routes raised it (#717)", () => {
    // A first run and a browse both arrive with nothing stored. Passing the
    // same flag for both would give a new install the browse sentence, which
    // promises "everything before it" under a list of exactly one release.
    // Since the tour took the welcome, no route here raises the dialog as a
    // first run any more — so the flag is false on both, and the dialog is
    // still told which one it is rather than left to guess from `since`.
    expect(app).toMatch(/firstRun: false/);
    expect(app).not.toMatch(/firstRun: decision\.reason/);
    // DeckDialogs mounts it in a DialogPresence, which hands the callback the notes.
    expect(app).toMatch(/<DialogPresence when=\{releaseNotes\}>\{notes => \(\s*<ReleaseNotesModal/);
    expect(app).toMatch(/firstRun=\{notes\.firstRun\}/);
  });

  it("sends a first run to the tour and not to the changelog", () => {
    // What a person who has never seen the deck needs is not what changed
    // since a version they never ran; it is what the thing in front of them
    // is for. Both first-run reasons go there — a release with nothing in the
    // changelog still welcomes — and the decision is still recorded first, so
    // the NEXT load is an upgrade rather than a second first run. The routing
    // itself is decideWelcome's, pinned as a pure function below; what the
    // effect owes is to ask it and to obey every one of its three answers.
    const effect = /const decision = decideReleaseNotes\(([\s\S]*?)\}, \[version\?\.running\]\);/.exec(app)?.[0] ?? "";
    expect(effect).toMatch(/let tourSeen = readTourSeen\(store\);/);
    // CHANGED ON PURPOSE (V4's tour): the load also says whether it is a
    // phone's, which decideWelcome answers with the notes alone (pinned below).
    expect(effect).toMatch(/const plan = decideWelcome\(\{ tourSeen, decision, phone: loadsOnPhone\(\) \}\);/);
    // CHANGED ON PURPOSE (short tour): the load that opens the tour by itself
    // opens the three-step one; openTour, which every "Take the tour" calls,
    // puts the full one back.
    expect(effect).toMatch(/if \(plan\.tour\) \{ setTourShort\(true\); setTourOpen\(true\); \}/);
    expect(app).toMatch(/const openTour = useCallback\(\(\) => \{ setTourShort\(false\); setTourOpen\(true\); \}, \[\]\);/);
    // NOT marked on open. The deck reloads its own tab when the bundle
    // changes and updates itself while nobody is looking, so a tour marked on
    // open was a tour recorded as seen in a tab nobody was watching — the
    // defect reported the day 3.21.3 shipped. It is marked when closed.
    expect(effect).not.toMatch(/writeTourSeen/);
    // Two links now, because the close moved out of the markup: the tour calls
    // closeTour, and closeTour closes it and then marks it seen. Both are pinned,
    // so "marked when closed" is proved end to end rather than assumed. Done and
    // every other close each end in closeTour; they differ only in the feature
    // name the usage report gets.
    expect(app).toMatch(/steps=\{tourShort \? SHORT_WELCOME_STEPS : WELCOME_STEPS\}\s*finish=\{\{ label: t\("shell\.done"\), act: \(\) => \{ noteFeature\("tour-done"\); closeTour\(\); \} \}\}\s*onClose=\{\(\) => \{ noteFeature\("tour-skipped"\); closeTour\(\); \}\}/);
    expect(app).toMatch(/const closeTour = useCallback\(\(\) => \{\s*setTourOpen\(false\);[\s\S]{0,400}?writeTourSeen\(localStore\(\)\);/);
    expect([...app.matchAll(/writeTourSeen\(/g)]).toHaveLength(1);
    // The desktop app's prefs file is told the same thing on the same close,
    // and read the same way: an edition, not the 3.x `tourSeen` alone.
    expect(app).toMatch(/export const TOUR_SEEN_PREFS = \{ tourSeen: true, tourEdition: TOUR_EDITION \} as const;/);
    expect([...app.matchAll(/body: JSON\.stringify\(TOUR_SEEN_PREFS\)/g)]).toHaveLength(2);
    expect(app).toMatch(/const persisted = tourEditionOf\(data\.prefs\?\.tourEdition\) >= TOUR_EDITION;/);
    expect(code(app)).not.toMatch(/tourSeen === true/);
    expect(effect).toMatch(/if \(plan\.notes === "now"\) setReleaseNotes\(notes\);\s*else if \(plan\.notes === "after"\) notesAfterTour\.current = notes;/);
    expect(effect.indexOf("writeSeen(store, decision.record)")).toBeLessThan(effect.indexOf("setTourOpen(true)"));
    // And the held notes open when the tour closes — taken out of the ref
    // first, so a tour opened by hand from the empty canvas never replays them.
    expect(app).toMatch(/const held = notesAfterTour\.current;\s*notesAfterTour\.current = null;\s*if \(held\) setReleaseNotes\(held\);/);
    // And the tour is a dialog like the rest: the canvas shortcuts are gated
    // while it is up, and the empty canvas is the way back to it. The gate is
    // use-modal-gate.ts's; use-dialogs.ts hands it the tour's flag, which
    // App.tsx hands use-dialogs.ts.
    expect(src("../use-modal-gate.ts")).toMatch(/modalOpenRef\.current = openedTool != null[\s\S]{0,400}\|\| tourOpen\n/);
    expect(src("../use-dialogs.ts")).toMatch(/useModalGate\(\{[^}]*\btourOpen\b/);
    expect(src("../App.tsx")).toMatch(/useDialogs\(\{[^}]*\btourOpen\b/);
    expect(app).toMatch(/<GuideModal title=\{t\("shell\.guide\.welcome\.title"\)\} steps=\{tourShort \? SHORT_WELCOME_STEPS : WELCOME_STEPS\}/);
    expect(app).toMatch(/className="btn empty-tour" onClick=\{onTour\}/);
  });

  it("does not gate the way back on the run being non-empty (#715)", () => {
    // #712 drew a button only where there was something to read, which was
    // reasonable for a button that would otherwise be an empty word in the
    // topbar. The chip is there either way, so the gate would now only mean a
    // click that does nothing at all — and the dialog has a sentence for the
    // empty case precisely so it does not need one.
    expect(code(app)).not.toMatch(/everyReleaseNote\.length > 0/);
  });

  it("opens the notes before it asks npm, because only one of the two is local", () => {
    // The plain "v3.x.y" chip, whose click did both, left the bar (V4's Figma:
    // the version chip only when needed). The ordering still holds wherever the
    // notes and the check meet: the dialog is drawn from a JSON file inlined
    // into this bundle and the check is a round trip to a registry that may not
    // be reachable at all, so nothing awaits the check ahead of the dialog.
    expect(app).not.toMatch(/loadVersion\(true\)[^}]*openReleaseNotes/);
    expect(app).not.toMatch(/await loadVersion\(true\)/);
    // The drift chip opens the notes first and only then brings its notice
    // back. The ready chip is no longer a door to the notes: V4 draws it as the
    // restart itself ("Restart to finish"), and What's new for that update
    // stays in Settings › About.
    expect(app).toMatch(/onClick=\{\(\) => \{ openReleaseNotes\(\); showNotice\(\); \}\}/);
  });

  it("keeps the forced check the plain chip used to do, in Settings > Updates", () => {
    // #715 gave the chip's click a job without dropping the one that was there:
    // forcing the check is the only way to tell "no update exists" from "no
    // check has run". With the plain chip gone from the bar its two jobs stand
    // where the version always was, About and Settings > Updates: What's new
    // (the notes) and the check (runUpdateCheck -> loadVersion(true)).
    expect(src("../update-check.ts")).toMatch(/loadVersion\(true\)/);
    expect(src("../components/ReleaseActions.tsx")).toMatch(/runUpdateCheck\(versionCheck\.loadVersion\)/);
    expect(src("../components/AboutSection.tsx")).toContain('settingId="whats-new"');
    // The forced round trip moved with `loadVersion` into use-version-check.ts.
    expect(clientText()).toMatch(/fetch\(force \? "\/api\/version\?refresh=1" : "\/api\/version"\)/);
  });

  it("is reachable from the drift branch too, which is the branch that persists", () => {
    // A deck that is behind stays behind until somebody upgrades it, and while
    // the amber chip is the one drawn it is the ONLY way back into a dismissed
    // dialog. Leaving this branch alone would have taken #712's reachability
    // away for exactly as long as the drift lasted.
    expect(app).toMatch(/onClick=\{\(\) => \{ openReleaseNotes\(\); showNotice\(\); \}\}/);
    // And it reveals rather than toggles: a click that opens a modal AND
    // silently reverses the strip behind it is a click nobody can predict the
    // second time. Putting the banner away stayed with the × that spelled it.
    expect(code(app)).not.toMatch(/toggleNotice/);
    expect(app).toMatch(/className="ver-close" onClick=\{dismissNotice\}/);
  });

  it("tells the dialog the same version the chip is wearing", () => {
    // One value, defaulted once, so the sentence in the dialog and the number
    // on the control that opened it cannot disagree about which release the
    // reader is on.
    expect(app).toMatch(/const chipVersion = version\?\.running \?\? __APP_VERSION__;/);
    expect(app).toMatch(/running=\{chipVersion\}/);
    // The dialog is mounted in components/DeckDialogs.tsx, which App.tsx hands
    // the welcome hook whole, chipVersion with it.
    expect(src("../App.tsx")).toMatch(/<DeckDialogs\b[^>]*\bwelcome=\{welcome\}/);
  });

  it("draws the dialog out of the shared modal parts and nothing else", () => {
    expect(modal).toMatch(/const dialogRef = useModalDismiss\(onClose\);/);
    // The scrim, the surface and its role come from the shared shell, which the
    // dialog uses for its own name and label.
    expect(modal).toMatch(/<Dialog scrim=\{scrimPress\} dialogRef=\{dialogRef\} className="release-notes"/);
    expect(modal).toMatch(/labelledBy="release-notes-title"/);
    const shell = src("../components/Dialog.tsx");
    expect(shell).toMatch(/"modal-backdrop"/);
    expect(shell).toMatch(/role="dialog"\s+aria-modal="true"/);
    // No decision logic in the component: it draws what it is handed. The title
    // split is release-notes.ts's for the same reason — the component calls it,
    // it does not carry a regex of its own.
    expect(code(modal)).not.toMatch(/localStorage|decideReleaseNotes/);
    expect(code(modal)).not.toMatch(/Extended_Pictographic/);
    expect(modal).toMatch(/splitNoteTitle\(note\.title\)/);
  });


});
