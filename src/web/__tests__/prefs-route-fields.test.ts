// POST /api/prefs writes the fields the page edits, and keeps every other one
// as it was on disk.
//
// The route is a patch: whatever the body names is merged over the file. That
// is right for the switches the page draws, and wrong for the fields the deck
// writes itself — its LAN key, the decks somebody accepted or unpaired, which
// ticks an arrival made, the port it listens on — which the deck reads back at
// its next start. So the body is narrowed to the page's own fields first, and
// these tests post through the real route into a real prefs.json and read it
// back the way a restart does.
//
// The LAN engine is stood in for: this file is about what lands in the file.
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-prefs-route-fields-"));
const DECK = join(DIR, "deck");
const FILE = join(DECK, "prefs.json");
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.CCDECK_HOME = DECK;
process.env.AGENTS_DECK_NO_LAN = "1";
if (!resolve(DECK).startsWith(resolve(DIR))) throw new Error("sandbox escaped");
afterAll(() => rmTempDir(DIR));

/** What the deck itself wrote before any page posted: a key, two pairings, an
 *  unpair, an arrival's tick, a port, a name for another deck, the reporter's
 *  state and the accounts it signed in. */
const MINE = { fp: "aaa-bbb-ccc-ddd", pub: "cHViLWtleS1taW5l", name: "laptop", at: 1_700_000_000_000 };
const ON_DISK = {
  notifications: false,
  tourSeen: false,
  autoUpdate: true,
  reports: true,
  report: {
    installId: "install-1", lastVersion: "3.36.0", lastActiveDay: "2026-10-04",
    rating: { askedAt: "", answer: "", snoozedUntil: "" },
  },
  accounts: { "work@example.com|org-1": { origin: "signed-in-here", signedInAt: 1_700_000_000_000 } },
  lan: {
    enabled: true, name: "desk", secret: "the-deck-key", shared: ["acct-1", "acct-2"], onward: ["acct-2"],
    manual: ["10.0.0.1:5000"], trusted: [MINE], unpaired: ["eee-fff-000-111"], port: 41234,
    aliases: { "aaa-bbb-ccc-ddd": "the laptop" },
  },
};
/** Every case starts from what the deck wrote, so none leans on another. */
const putBack = () => writeFileSync(FILE, JSON.stringify(ON_DISK) + "\n", { mode: 0o600 });
mkdirSync(DECK, { recursive: true });
putBack();

vi.mock("../../server/lan-deck.mjs", () => ({
  applyLanPrefs: vi.fn(async () => {}),
  resetLanLoaded: vi.fn(),
  forgetReach: vi.fn(),
}));
// And the terminals: what this file asks of them is whether they were closed.
const closeOpenTerminals = vi.hoisted(() => vi.fn(() => 0));
vi.mock("../../server/terminal-socket.mjs", () => ({ closeOpenTerminals }));

// @ts-expect-error — plain .mjs server module, no types
const { handlePrefsWrite, TERMINAL_TURNED_OFF } = await import("../../server/prefs-routes.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { prefsRead } = await import("../../server/prefs-state.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { loadPrefs, normalise, PAGE_FIELDS } = await import("../../server/deck-prefs.mjs");

let before: Record<string, any>;
beforeAll(async () => {
  await prefsRead;
  before = await restart();
});
beforeEach(putBack);

/** POST `body` through the route, as a page would. */
async function post(body: unknown) {
  const req = Object.assign(new PassThrough(), { method: "POST", headers: { "content-type": "application/json" } });
  req.end(JSON.stringify(body));
  let status = 0, text = "";
  const res = {
    headersSent: false,
    writeHead: (s: number) => { status = s; return res; },
    end: (b?: string) => { text = b ?? ""; },
  };
  await handlePrefsWrite(req, res);
  return { status, out: JSON.parse(text) };
}

/** What a deck starting now would read. */
async function restart() {
  const { prefs, source } = await loadPrefs(DECK);
  expect(source).toBe("file");
  return prefs;
}

describe("POST /api/prefs and the fields the deck writes itself", () => {
  it("does not take a LAN key or a pairing from a page", async () => {
    const { status } = await post({
      lan: { secret: "a-key-from-a-page", trusted: [{ fp: "999-999-999-999", pub: "cGFnZQ==", name: "page" }] },
    });
    expect(status).toBe(200);
    const now = await restart();
    expect(now.lan.secret).toBe("the-deck-key");
    expect(now.lan.trusted).toEqual([MINE]);
  });

  it("keeps every other field the deck writes itself as it was on disk", async () => {
    await post({
      reports: false,
      report: { installId: "page-id", rating: { answer: "5" } },
      accounts: { "page@example.com|": { origin: "signed-in-here", signedInAt: 1 } },
      lan: { unpaired: [], onward: ["acct-1", "acct-2"], port: 1, aliases: { "999-999-999-999": "page" } },
    });
    const now = await restart();
    expect(now.reports).toBe(before.reports);
    expect(now.report).toEqual(before.report);
    expect(now.accounts).toEqual(before.accounts);
    for (const field of ["secret", "trusted", "unpaired", "onward", "port", "aliases"]) {
      expect(now.lan[field], `lan.${field}`).toEqual(before.lan[field]);
    }
  });

  it("does not take the ccdeck account's switch from a page, in either direction", async () => {
    // Hidden, so deck-owned: a page that could set it could make the deck open
    // a connection to the API nobody asked for (account-flag.mjs).
    const { out } = await post({ account: true });
    expect((await restart()).account).toBe(false);
    expect(out.accountOn).toBe(false);
    writeFileSync(FILE, JSON.stringify({ ...ON_DISK, account: true }) + "\n", { mode: 0o600 });
    await post({ account: false, notifications: true });
    const now = await restart();
    expect(now.account, "a hand-edited switch survives a page's write").toBe(true);
    expect(now.notifications).toBe(true);
  });

  it("takes the page's half of a body that names both", async () => {
    await post({ notifications: true, lan: { name: "renamed", secret: "a-key-from-a-page", port: 1 } });
    const now = await restart();
    expect(now.notifications).toBe(true);
    expect(now.lan.name).toBe("renamed");
    expect(now.lan.secret).toBe("the-deck-key");
    expect(now.lan.port).toBe(41234);
  });
});

// Every write the page and the desktop app make, in the shape they make it:
// use-os-notifications.ts and desktop/main.mjs, use-welcome-and-notes.ts,
// use-auto-restart.ts, use-lan-section.ts, LanAddDeckModal.tsx and
// LanSetupModal.tsx.
const WRITES: [string, unknown, (p: any) => unknown, unknown][] = [
  ["notifications", { notifications: true }, p => p.notifications, true],
  // The five account notifications, each from its own switch in the sound
  // menu (use-os-notifications.ts toggleAccountNotify), each to the opposite
  // of what it starts as.
  // Per-session mute (muted-sessions.ts): the page writes the whole list.
  ["mutedSessions", { mutedSessions: ["s-1", "s-2", "s-1"] }, p => p.mutedSessions, ["s-1", "s-2"]],
  // Settings › Notifications: notify only after a session has waited (#2050).
  ["notifyWaitSec", { notifyWaitSec: 120 }, p => p.notifyWaitSec, 120],
  ["notifySwap", { notifySwap: false }, p => p.notifySwap, false],
  ["notifyQuota", { notifyQuota: true }, p => p.notifyQuota, true],
  ["notifyReset", { notifyReset: true }, p => p.notifyReset, true],
  ["notifyStopped", { notifyStopped: false }, p => p.notifyStopped, false],
  // Settings › General › Claude sessions (SessionRecoverySettings.tsx), off
  // until somebody turns it on (#2193).
  ["continueStopped", { continueStopped: true }, p => p.continueStopped, true],
  ["statusLine", { statusLine: true }, p => p.statusLine, true],
  ["tourSeen", { tourSeen: true }, p => p.tourSeen, true],
  // V4's tour (use-welcome-and-notes.ts TOUR_SEEN_PREFS): the edition, posted
  // beside the 3.x marker in the one body.
  ["tourEdition", { tourSeen: true, tourEdition: 2 }, p => p.tourEdition, 2],
  // The empty board's first run, once a session has shown (first-session.ts).
  ["firstSessionSeen", { firstSessionSeen: true }, p => p.firstSessionSeen, true],
  // The one-time desktop app line in What's new (desktop-hint.ts).
  ["desktopHintSeen", { desktopHintSeen: true }, p => p.desktopHintSeen, true],
  ["autoUpdate", { autoUpdate: false }, p => p.autoUpdate, false],
  ["recoverClaudeSessions", { recoverClaudeSessions: false }, p => p.recoverClaudeSessions, false],
  ["recoverCodexSessions", { recoverCodexSessions: false }, p => p.recoverCodexSessions, false],
  // The Command Panel's switch in Settings › Experimental (use-stage.ts
  // toggleTerminal), from off — every deck's start — to on.
  ["terminal", { terminal: true }, p => p.terminal, true],
  ["lan.enabled", { lan: { enabled: false } }, p => p.lan.enabled, false],
  ["lan.manual", { lan: { manual: ["10.0.0.1:5000", "10.0.0.2:5001"] } }, p => p.lan.manual, ["10.0.0.1:5000", "10.0.0.2:5001"]],
  ["lan.name", { lan: { name: "studio" } }, p => p.lan.name, "studio"],
  ["lan.shared", { lan: { shared: ["acct-1", "acct-2", "acct-3"] } }, p => p.lan.shared, ["acct-1", "acct-2", "acct-3"]],
  ["lan.shareActive", { lan: { shareActive: false } }, p => p.lan.shareActive, false],
  ["lan.loginAsk", { lan: { loginAsk: false } }, p => p.lan.loginAsk, false],
  // Sending the login this deck is on, from its switch in the setup (#2192).
  ["lan.sendInUse", { lan: { sendInUse: false } }, p => p.lan.sendInUse, false],
  ["lan.pairingMode", { lan: { pairingMode: "invite" } }, p => p.lan.pairingMode, "invite"],
  ["lan.autoAsk", { lan: { autoAsk: false } }, p => p.lan.autoAsk, false],
  ["lan.autoAccept", { lan: { autoAccept: false } }, p => p.lan.autoAccept, false],
  ["lan.tailscale", { lan: { tailscale: true } }, p => p.lan.tailscale, true],
  ["lan.tailscaleAsk", { lan: { tailscaleAsk: false } }, p => p.lan.tailscaleAsk, false],
  ["lan.tailscaleAccept", { lan: { tailscaleAccept: false } }, p => p.lan.tailscaleAccept, false],
];

describe("POST /api/prefs and the fields the page edits", () => {
  for (const [name, body, read, want] of WRITES) {
    it(`takes ${name}`, async () => {
      const { status, out } = await post(body);
      expect(status).toBe(200);
      expect(out.ok).toBe(true);
      expect(read(await restart())).toEqual(want);
    });
  }

  it("still takes an arrival's mark away with an untick", async () => {
    // The one deck-written field a page write moves: `onward` is only ever a
    // subset of `shared`, so unticking acct-2 drops its mark, and ticking it
    // again is a person's tick.
    await post({ lan: { shared: ["acct-1"] } });
    expect((await restart()).lan.onward).toEqual([]);
    await post({ lan: { shared: ["acct-1", "acct-2"] } });
    expect((await restart()).lan.onward).toEqual([]);
  });
});

describe("POST /api/prefs and the terminal's switch", () => {
  beforeEach(() => closeOpenTerminals.mockClear());

  it("closes every open terminal, with a sentence, when the switch goes off", async () => {
    await post({ terminal: true });
    expect(closeOpenTerminals).not.toHaveBeenCalled();
    const { out } = await post({ terminal: false });
    expect(out.terminalOn).toBe(false);
    expect(closeOpenTerminals).toHaveBeenCalledTimes(1);
    expect(closeOpenTerminals).toHaveBeenCalledWith("error", TERMINAL_TURNED_OFF);
  });

  it("takes only a real false as the switch going off: any other value is no choice, and the default (on) stands", async () => {
    // CHANGED ON PURPOSE: the panel is on by default, so null no longer reads as off.
    await post({ terminal: true });
    const { out } = await post({ terminal: null });
    expect(out.terminalOn).toBe(true);
    expect(closeOpenTerminals).not.toHaveBeenCalled();
  });

  it("leaves them open for a write about anything else", async () => {
    await post({ notifications: true });
    await post({ lan: { name: "studio" } });
    expect(closeOpenTerminals).not.toHaveBeenCalled();
  });

  it("answers the switch alone: a launch variable from before it turns nothing on", async () => {
    process.env.CCDECK_TERMINAL = "1";
    try {
      const { out } = await post({ terminal: false });
      expect(out.terminalOn).toBe(false);
      expect(out).not.toHaveProperty("terminalForced");
      // CHANGED ON PURPOSE (the engine ships on Windows, so a Windows deck has the panel): Windows joins Linux and macOS.
      expect(out.terminalSupported, "whether this platform has the panel").toBe(["linux", "darwin", "win32"].includes(process.platform));
    } finally {
      delete process.env.CCDECK_TERMINAL;
    }
  });
});

describe("the fields a page may write", () => {
  // A LIST, ON PURPOSE. Naming a field here is deciding that anything able to
  // post to the deck's port may set it, so a new preference stays the deck's
  // own until somebody makes that decision in PAGE_FIELDS and in this test.
  it("are these, and no others", () => {
    // CHANGED ON PURPOSE (first run): `firstSessionSeen` joined, the desktop
    // window's record that a session has shown, as `tourSeen` is for the tour.
    // CHANGED ON PURPOSE (desktop app line): `desktopHintSeen` joined, the
    // desktop window's record that the one-time line was shown, as above.
    // CHANGED ON PURPOSE (V4's tour): `tourEdition` joined, decided here — it
    // is the desktop window's record of WHICH tour it saw, written by the same
    // page that writes `tourSeen`, and worth nothing to anybody else.
    expect(PAGE_FIELDS).toEqual({
      top: [
        "notifications", "mutedSessions", "notifyWaitSec", "notifySwap", "notifyQuota", "notifyReset", "notifyStopped", "continueStopped", "statusLine",
        "tourSeen", "tourEdition", "firstSessionSeen", "desktopHintSeen", "autoUpdate", "recoverCodexSessions", "recoverClaudeSessions", "terminal",
      ],
      lan: [
        "enabled", "name", "shared", "manual", "shareActive", "loginAsk", "sendInUse", "pairingMode",
        "autoAsk", "autoAccept", "tailscale", "tailscaleAsk", "tailscaleAccept",
      ],
    });
  });

  it("leave every other preference to the deck, by name", () => {
    // Every field the file holds is on one list or the other, so a new one
    // cannot be added to the file without being sorted onto one.
    const DECKS_OWN = {
      // `account` is the hidden ccdeck account's switch (account-flag.mjs):
      // hand-edited, never a page's while the feature is hidden.
      top: ["reports", "report", "accounts", "account"],
      // sendInUseChosen: set by pagePatch when the page writes sendInUse, never
      // by a page itself (4.24.54).
      lan: ["secret", "onward", "trusted", "unpaired", "port", "aliases", "sendInUseChosen"],
    };
    const held = normalise({});
    expect([...PAGE_FIELDS.top, ...DECKS_OWN.top].sort()).toEqual(Object.keys(held).filter(k => k !== "lan").sort());
    expect([...PAGE_FIELDS.lan, ...DECKS_OWN.lan].sort()).toEqual(Object.keys(held.lan).sort());
  });

  it("are each written through the route above", () => {
    const named = [...PAGE_FIELDS.top, ...PAGE_FIELDS.lan.map((k: string) => `lan.${k}`)];
    expect(WRITES.map(([name]) => name).sort()).toEqual(named.sort());
  });
});
