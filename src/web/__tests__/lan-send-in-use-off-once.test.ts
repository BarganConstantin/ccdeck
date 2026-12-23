import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";
// @ts-expect-error — plain JS server module, no types
import { DEFAULTS, loadPrefs, writePrefs, pagePatch, prefsPath } from "../../server/deck-prefs.mjs";
// @ts-expect-error — plain JS server module, no types
import { manifestFor, mayGiveInUse } from "../../server/lan-copies.mjs";

// 4.24.54: "Send the login this deck is using too" is off, and off once for
// every deck, whatever it held before.
//
// From 3.48.1 it was on, so a ticked account went to paired decks while this
// deck was on it. Two machines then hold one login, a Claude login renews only
// once, and whichever copy renews second is signed out: on a Mac that is every
// Claude Code session at once — "Login expired · Please run /login" — on a
// login that was never really expired. So the switch goes off on every deck,
// saved "on" included, exactly once. Anybody who turns it back on afterwards
// keeps it on: nothing turns it off again on the next start.

const WORK = "work@example.com@@org-1";
const HOME = "home@example.com@@org-2";
const accounts = [
  { key: WORK, email: "work@example.com", alive: true, active: true },
  { key: HOME, email: "home@example.com", alive: true, active: false },
];

const common = {
  enabled: true, name: "Work PC", secret: "", shared: [WORK, HOME], onward: [], manual: [], trusted: [],
  unpaired: [], port: 0, autoAsk: true, autoAccept: true, pairingMode: "automatic", aliases: {},
  shareActive: true, tailscale: false, tailscaleAsk: true, tailscaleAccept: true,
};

/** The `lan` blocks decks before 4.24.54 saved: the whole normalised object. */
const saved = {
  // 3.48.1 – 4.24.53, never pressed: the default, on, written back with a tick.
  "the old default, on": { ...common, sendInUse: true, sendInUseSet: false },
  // The same versions, after somebody pressed it on.
  "a press of it, on": { ...common, sendInUse: true, sendInUseSet: true },
  // Before 3.48.1: no marker at all.
  "an older deck's value, on": { ...common, sendInUse: true },
  "the oldest decks' default, off": { ...common, sendInUse: false },
};

function home(lan: Record<string, unknown> | null) {
  const dir = mkdtempSync(join(tmpdir(), "ccdeck-send-in-use-"));
  const file = prefsPath(dir);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(lan ? { lan } : {}));
  return dir;
}
const onDisk = (dir: string) => JSON.parse(readFileSync(prefsPath(dir), "utf8")).lan;
const offeredInUse = (sendInUse: boolean) =>
  manifestFor(accounts, [WORK, HOME], { sendInUse, shareActive: true }).find((a: { key: string }) => a.key === WORK);

describe("the login in use stays here, on every deck, from 4.24.54", () => {
  it("is off by default", () => {
    expect(DEFAULTS.lan.sendInUse).toBe(false);
    expect(DEFAULTS.lan.sendInUseChosen).toBe(false);
  });

  for (const [what, lan] of Object.entries(saved)) {
    it(`turns off over ${what}`, async () => {
      const dir = home(lan);
      try {
        const { prefs } = await loadPrefs(dir);
        expect(prefs.lan.sendInUse).toBe(false);
        expect(mayGiveInUse(accounts, WORK, prefs.lan.sendInUse)).toBe(false);
        // Still listed for paired decks to see, and not given while this deck is on it.
        expect(offeredInUse(prefs.lan.sendInUse)).toMatchObject({ shareable: false, inUse: true });
        // A ticked account this deck is not on goes out as before.
        expect(mayGiveInUse(accounts, HOME, prefs.lan.sendInUse)).toBe(true);
      } finally {
        rmTempDir(dir);
      }
    });
  }

  it("turns off on a deck that never saved anything", async () => {
    const dir = home(null);
    try {
      expect((await loadPrefs(dir)).prefs.lan.sendInUse).toBe(false);
    } finally {
      rmTempDir(dir);
    }
  });

  it("writes the reset back on the next save, and drops the old marker", async () => {
    const dir = home(saved["a press of it, on"]);
    try {
      await writePrefs(pagePatch({ lan: { name: "Renamed" } }), dir);
      const lan = onDisk(dir);
      expect(lan).toMatchObject({ name: "Renamed", sendInUse: false, sendInUseChosen: false });
      expect(lan).not.toHaveProperty("sendInUseSet");
    } finally {
      rmTempDir(dir);
    }
  });
});

describe("a deck turned back on keeps it on", () => {
  it("through later writes of other settings and every later start", async () => {
    const dir = home(saved["the old default, on"]);
    try {
      expect((await loadPrefs(dir)).prefs.lan.sendInUse).toBe(false);
      // The page's own write of the switch, as LanSetupModal and the TUI send it.
      const patch = pagePatch({ lan: { sendInUse: true } });
      expect(patch.lan).toEqual({ sendInUse: true, sendInUseChosen: true });
      await writePrefs(patch, dir);
      // Another setting saved later writes the whole `lan` back: the choice stays.
      await writePrefs(pagePatch({ lan: { name: "Renamed" } }), dir);
      for (let start = 0; start < 3; start++) {
        const { prefs } = await loadPrefs(dir);
        expect(prefs.lan.sendInUse, `start ${start}`).toBe(true);
        expect(prefs.lan.name).toBe("Renamed");
      }
      expect(onDisk(dir)).toMatchObject({ sendInUse: true, sendInUseChosen: true });
      const { prefs } = await loadPrefs(dir);
      expect(mayGiveInUse(accounts, WORK, prefs.lan.sendInUse)).toBe(true);
      const work = offeredInUse(prefs.lan.sendInUse);
      expect(work).not.toHaveProperty("shareable");
      expect(work).not.toHaveProperty("inUse");
    } finally {
      rmTempDir(dir);
    }
  });

  it("and off again when it is pressed off", async () => {
    const dir = home(null);
    try {
      await writePrefs(pagePatch({ lan: { sendInUse: true } }), dir);
      await writePrefs(pagePatch({ lan: { sendInUse: false } }), dir);
      expect((await loadPrefs(dir)).prefs.lan.sendInUse).toBe(false);
      expect(onDisk(dir)).toMatchObject({ sendInUse: false, sendInUseChosen: true });
    } finally {
      rmTempDir(dir);
    }
  });

  it("only by a press: a page cannot set either marker by itself", () => {
    expect(pagePatch({ lan: { sendInUseChosen: true } })).toEqual({});
    expect(pagePatch({ lan: { sendInUseSet: true } })).toEqual({});
  });
});
