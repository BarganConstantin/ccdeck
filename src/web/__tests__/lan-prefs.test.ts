// The one secret this deck has ever written to disk, and the two rules that
// keep it from getting out.
//
// prefs.json held nothing but booleans until LAN sync. A booleans file at the
// umask default is unremarkable; this deck's PRIVATE KEY at the umask default
// is handed to every other account on a shared machine, and with it they are
// this deck to every peer that pinned it. So the file has a mode now, and the
// key never reaches a page.
import { describe, it, expect } from "vitest";
// @ts-expect-error — plain .mjs server module, no types
import { ALIAS_MAX, DEFAULTS, cleanAlias, isAliasKey, normalise, pagePatch, publicPrefs, PREFS_MODE, writePrefs } from "../../server/deck-prefs.mjs";

/** An fs failure shaped the way `node:fs/promises` raises one. The `code` is
 *  not decoration here: since #1002 the read turns on it, because "no file yet"
 *  and "a file I could not read" are the two answers that used to be one. A
 *  fake that throws a bare Error is the second of those, and a write refuses on
 *  it — so every case below that means "nothing saved yet" has to say ENOENT. */
const fsError = (code: string) =>
  Object.assign(new Error(`${code}: fake, deck-prefs test`), { code });

/** One recorded staging file, standing in for atomic-write.mjs's `createTemp`.
 *  What the cases below need from it is the name it was given and the mode it
 *  was asked to create with; the real one opens with O_EXCL, which is what
 *  makes that mode binding. */
type Staged = { tmp: string; mode: unknown; body: string };
const recordingTemp = (into: Staged[]) =>
  async (target: string, opts: { mode?: number } = {}) => {
    const row: Staged = { tmp: `${target}.staged.tmp`, mode: opts.mode, body: "" };
    into.push(row);
    return {
      tmp: row.tmp,
      handle: {
        writeFile: async (body: string) => { row.body = body; },
        sync: async () => {},
        close: async () => {},
      },
    };
  };

describe("where the passphrase is written", () => {
  it("creates the file readable by nobody else", () => {
    expect(PREFS_MODE).toBe(0o600);
  });

  it("names the mode on the create itself, so no instant of it is wider", async () => {
    // The difference is the whole point, and claude-swap's transfer.py makes
    // the same argument at length: a write-then-chmod leaves the file at the
    // umask-derived mode for the window between the two, which is exactly when
    // the secret is in it. The chmod that follows the create does not weaken
    // that — it only pins a file the umask may have made NARROWER than 0600,
    // which is a prefs.json this writer could not replace next time.
    const staged: Staged[] = [];
    const chmods: Array<[string, number]> = [];
    await writePrefs({ lan: { secret: "a-private-key" } }, "/tmp/nowhere", {
      readFile: async () => { throw fsError("ENOENT"); },
      mkdir: async () => {},
      createTemp: recordingTemp(staged),
      chmod: async (p: string, mode: number) => { chmods.push([p, mode]); },
      rename: async () => {},
    });
    expect(staged).toHaveLength(1);
    expect(staged[0].mode).toBe(PREFS_MODE);
    expect(chmods).toEqual([[staged[0].tmp, PREFS_MODE]]);
  });

  it("writes to a temp path and renames, so a crash cannot truncate it", async () => {
    const staged: Staged[] = [];
    const paths: string[] = [];
    await writePrefs({ lan: { secret: "x" } }, "/tmp/nowhere", {
      readFile: async () => { throw fsError("ENOENT"); },
      mkdir: async () => {},
      createTemp: recordingTemp(staged),
      chmod: async () => {},
      rename: async (from: string, to: string) => { paths.push(`${from} -> ${to}`); },
    });
    expect(staged[0].tmp).toMatch(/\.tmp$/);
    expect(paths[0]).toMatch(/\.tmp -> .*prefs\.json$/);
  });
});

describe("what a page is allowed to see", () => {
  const withSecret = normalise({
    lan: {
      enabled: true, name: "MacBook", secret: "AAAAsecret-private-keyAAAA",
      trusted: [{ fp: "aaa-bbb-ccc-ddd", pub: "THEIR-PUBLIC-KEY", name: "Desktop" }],
    },
  });

  it("never sends the private key, because anything on loopback can ask", () => {
    const out = JSON.stringify(publicPrefs(withSecret));
    expect(out).not.toContain("AAAAsecret-private-keyAAAA");
    expect(publicPrefs(withSecret).lan).not.toHaveProperty("secret");
    expect(publicPrefs(withSecret).lan).not.toHaveProperty("unpaired");
  });

  it("sends a paired deck as a name and a fingerprint, not as a key", () => {
    // The pinned key is not secret and no page draws it. What a page shows is
    // the name somebody recognises and the fingerprint they compare.
    const out = publicPrefs(withSecret);
    expect(JSON.stringify(out)).not.toContain("THEIR-PUBLIC-KEY");
    expect(out.lan.trusted).toEqual([{ fp: "aaa-bbb-ccc-ddd", name: "Desktop" }]);
  });

  it("still sends everything that is not a secret", () => {
    const out = publicPrefs(withSecret);
    expect(out.lan.enabled).toBe(true);
    expect(out.lan.name).toBe("MacBook");
    expect(out.notifications).toBe(false);
  });
});

describe("desktop onboarding survives a change of localhost origin (#1212)", () => {
  it("defaults to unseen and accepts only an explicit boolean true", () => {
    expect(normalise({}).tourSeen).toBe(false);
    expect(normalise({ tourSeen: "true" }).tourSeen).toBe(false);
    expect(normalise({ tourSeen: true }).tourSeen).toBe(true);
  });

  it("keeps the first session's marker as a boolean, and the page patch carries it", () => {
    expect(normalise({}).firstSessionSeen).toBe(false);
    for (const bad of ["true", 1, null, {}, []]) expect(normalise({ firstSessionSeen: bad }).firstSessionSeen).toBe(false);
    expect(normalise({ firstSessionSeen: true }).firstSessionSeen).toBe(true);
    expect(pagePatch({ firstSessionSeen: true, secret: "x" })).toEqual({ firstSessionSeen: true });
  });

  it("keeps the desktop app line's marker as a boolean, default false, and the page patch carries it", () => {
    expect(normalise({}).desktopHintSeen).toBe(false);
    for (const bad of ["true", 1, null, {}, []]) expect(normalise({ desktopHintSeen: bad }).desktopHintSeen).toBe(false);
    expect(normalise({ desktopHintSeen: true }).desktopHintSeen).toBe(true);
    expect(pagePatch({ desktopHintSeen: true, secret: "x" })).toEqual({ desktopHintSeen: true });
  });

  it("an older file whose own record shows the deck in use is not a first run", () => {
    const old = (report: Record<string, unknown>) => normalise({ report }).firstSessionSeen;
    // Its first session was noted by the reports.
    expect(old({ installId: "i", installedAt: "2026-11-01T00:00:00.000Z", firstSessionAt: "2026-11-01T00:05:00.000Z" })).toBe(true);
    // Its id was made by a deck that ran before installs were dated.
    expect(old({ installId: "i", installedAt: "" })).toBe(true);
    // A dated install with no session yet, and a deck with no id at all, are first runs.
    expect(old({ installId: "i", installedAt: "2026-12-16T00:00:00.000Z", firstSessionAt: "" })).toBe(false);
    expect(old({})).toBe(false);
    // Once the file carries the marker, the marker wins either way.
    expect(normalise({ firstSessionSeen: false, report: { installId: "i", installedAt: "" } }).firstSessionSeen).toBe(false);
    expect(normalise({ firstSessionSeen: true, report: {} }).firstSessionSeen).toBe(true);
  });

  it("persists the marker in the shared deck preferences, independent of the browser origin", async () => {
    let onDisk: string | null = null;
    const writes: Staged[] = [];
    const deps = {
      readFile: async () => {
        if (onDisk === null) throw fsError("ENOENT");
        return onDisk;
      },
      mkdir: async () => {},
      createTemp: recordingTemp(writes),
      chmod: async () => {},
      rename: async () => { onDisk = writes.at(-1)!.body; },
    };
    await writePrefs({ tourSeen: true }, "/tmp/tour-prefs-test", deps);
    expect(publicPrefs(normalise(JSON.parse(onDisk!))).tourSeen).toBe(true);
    await writePrefs({ notifications: true }, "/tmp/tour-prefs-test", deps);
    expect(publicPrefs(normalise(JSON.parse(onDisk!))).tourSeen).toBe(true);
  });
});

describe("which tour the desktop window saw (V4)", () => {
  // `tourSeen: true` is all a 3.x deck wrote, and the 3.x tour; 4.0 reads the
  // edition beside it, and keeps `tourSeen` for the older deck reading the
  // same file.
  it("is a whole number, and none for anything else", () => {
    expect(normalise({}).tourEdition).toBe(0);
    expect(normalise({ tourSeen: true }).tourEdition).toBe(0);
    expect(normalise({ tourEdition: 2 }).tourEdition).toBe(2);
    for (const junk of ["2", 1.5, -1, 0, null, true, 10_000, {}]) {
      expect(normalise({ tourEdition: junk }).tourEdition, String(junk)).toBe(0);
    }
  });

  it("is kept beside the 3.x marker, and survives a write of something else", async () => {
    let onDisk: string | null = null;
    const writes: Staged[] = [];
    const deps = {
      readFile: async () => {
        if (onDisk === null) throw fsError("ENOENT");
        return onDisk;
      },
      mkdir: async () => {},
      createTemp: recordingTemp(writes),
      chmod: async () => {},
      rename: async () => { onDisk = writes.at(-1)!.body; },
    };
    await writePrefs({ tourSeen: true, tourEdition: 2 }, "/tmp/tour-edition-test", deps);
    const once = publicPrefs(normalise(JSON.parse(onDisk!)));
    expect([once.tourSeen, once.tourEdition]).toEqual([true, 2]);
    await writePrefs({ notifications: true }, "/tmp/tour-edition-test", deps);
    const twice = publicPrefs(normalise(JSON.parse(onDisk!)));
    expect([twice.tourSeen, twice.tourEdition]).toEqual([true, 2]);
  });
});

describe("the shape on disk", () => {
  it("is on, and pairs only when the other machine says yes", () => {
    expect(DEFAULTS.lan.enabled).toBe(true);
    // `port` is 0 until this deck has listened once. It is remembered so an
    // address typed on the other machine still reaches this one after a
    // restart — broadcast not arriving is the whole reason that field exists.
    // Asking and saying yes both ship ON, so two decks on one network pair
    // without anybody walking to either machine. What keeps that safe is the
    // next field and not this one: `shared` is empty, so a deck that pairs is
    // offered nothing until a person ticks a login here.
    expect(normalise({}).lan).toEqual({
      enabled: true, name: "", secret: "", shared: [], onward: [], manual: [], trusted: [], unpaired: [], port: 0,
      autoAsk: true, autoAccept: true, pairingMode: "automatic", aliases: {}, shareActive: true, loginAsk: true,
      // The login this deck is on goes out with the other ticked ones unless
      // somebody turns it off (3.48.1; #2192 has why that has a cost), and
      // only a press of the switch from then on is a choice.
      sendInUse: true, sendInUseSet: false,
      // Tailscale discovery is off until somebody turns it on; its own two
      // permissions ship on, and answer only for the owner's own machines.
      tailscale: false, tailscaleAsk: true, tailscaleAccept: true,
    });
    // Absent is the default; only a real boolean overrides it, because a
    // truthy string from a hand-edited file is not an answer.
    expect(normalise({ lan: { autoAccept: false } }).lan.autoAccept).toBe(false);
    expect(normalise({ lan: { autoAsk: "yes" } }).lan.autoAsk).toBe(true);
    expect(normalise({ lan: { tailscale: true } }).lan.tailscale).toBe(true);
    expect(normalise({ lan: { tailscale: "yes" } }).lan.tailscale).toBe(false);
    expect(normalise({ lan: { tailscaleAccept: false } }).lan.tailscaleAccept).toBe(false);
    expect(normalise({ lan: { sendInUse: false, sendInUseSet: true } }).lan.sendInUse).toBe(false);
    expect(normalise({ lan: { sendInUse: "no", sendInUseSet: true } }).lan.sendInUse).toBe(true);
  });

  it("does not lose the private key when a page toggles the switch", async () => {
    // The LAN section merges rather than replaces, which is what lets a page
    // change one field without sending back a secret it was never given.
    const staged: Staged[] = [];
    const deps = {
      readFile: async () => JSON.stringify({ lan: { enabled: false, secret: "kept", shared: ["a@@1"] } }),
      mkdir: async () => {},
      createTemp: recordingTemp(staged),
      chmod: async () => {},
      rename: async () => {},
    };
    await writePrefs({ lan: { enabled: true } }, "/tmp/nowhere", deps);
    const saved = JSON.parse(staged[0].body) as Record<string, unknown>;
    expect(saved.lan).toEqual({
      enabled: true, name: "", secret: "kept", shared: ["a@@1"], onward: [], manual: [], trusted: [], unpaired: [], port: 0,
      autoAsk: true, autoAccept: true, pairingMode: "automatic", aliases: {}, shareActive: true, loginAsk: true,
      sendInUse: true, sendInUseSet: false, tailscale: false, tailscaleAsk: true, tailscaleAccept: true,
    });
  });

  it("refuses a paired deck that has no key to check it against later", () => {
    // The pinned public key is the load-bearing half: a fingerprint is a hash
    // of it, so an entry without one cannot be checked against whatever answers
    // at that address later — and an entry that cannot be checked is worse than
    // no entry, because it looks like a pairing and is not one.
    const good = { fp: "aaa-bbb-ccc-ddd", pub: "PUB", name: "Desktop" };
    expect(normalise({ lan: { trusted: [good] } }).lan.trusted).toEqual([good]);
    for (const junk of [{ fp: "aaa-bbb-ccc-ddd" }, { pub: "PUB" }, "nope", 5, null, {}]) {
      expect(normalise({ lan: { trusted: [junk] } }).lan.trusted, JSON.stringify(junk)).toEqual([]);
    }
  });

  it("keeps the private key exactly as it was written", () => {
    // It is base64 of a DER key. Anything else is replaced on the next start
    // rather than refused here — see identityFrom, which owns that decision.
    expect(normalise({ lan: { secret: "AAAA" } }).lan.secret).toBe("AAAA");
    for (const junk of [5, null, {}, []]) {
      expect(normalise({ lan: { secret: junk } }).lan.secret, String(junk)).toBe("");
    }
  });

  it("refuses anything in the lists that is not a string", () => {
    const p = normalise({ lan: {
      shared: ["a@@1", 5, null, { x: 1 }],
      manual: ["1.2.3.4:5", 9],
      unpaired: ["fp-1", 7],
    } });
    expect(p.lan.shared).toEqual(["a@@1"]);
    expect(p.lan.manual).toEqual(["1.2.3.4:5"]);
    expect(p.lan.unpaired).toEqual(["fp-1"]);
  });

  it("survives a file written by a build that had never heard of LAN sync", () => {
    expect(normalise({ notifications: false }).lan).toEqual(DEFAULTS.lan);
    expect(normalise({ notifications: false, lan: "yes" }).lan).toEqual(DEFAULTS.lan);
  });

  it("keeps dropping keys it does not understand", () => {
    const p = normalise({ notifications: true, somethingNewer: 1, lan: { enabled: true, futureField: 2 } });
    expect(p).not.toHaveProperty("somethingNewer");
    expect(p.lan).not.toHaveProperty("futureField");
  });

  it("keeps when a deck was accepted, and invents no date for one that has none", () => {
    const dated = { fp: "aaa-bbb-ccc-ddd", pub: "PUB", name: "Desktop", at: 1_790_000_000_000 };
    expect(normalise({ lan: { trusted: [dated] } }).lan.trusted).toEqual([dated]);
    // Pinned before the date was kept: it stays undated rather than getting
    // today's, which would be a lie about when somebody said yes.
    const old = { fp: "aaa-bbb-ccc-ddd", pub: "PUB", name: "Desktop" };
    expect(normalise({ lan: { trusted: [old] } }).lan.trusted).toEqual([old]);
    for (const junk of ["yesterday", -5, 0, NaN, null]) {
      expect(normalise({ lan: { trusted: [{ ...old, at: junk }] } }).lan.trusted, String(junk)).toEqual([old]);
    }
  });
});

describe("what somebody here calls another deck", () => {
  it("keeps a name per fingerprint, cleaned", () => {
    const p = normalise({ lan: { aliases: { "aaa-bbb-ccc-ddd": "  Dorin   Office  " } } });
    expect(p.lan.aliases).toEqual({ "aaa-bbb-ccc-ddd": "Dorin Office" });
  });

  it("drops an empty name, which is how an alias is taken away", () => {
    expect(normalise({ lan: { aliases: { "aaa-bbb-ccc-ddd": "   " } } }).lan.aliases).toEqual({});
  });

  it("never keys one by a typed address, which names no deck", () => {
    // A row nothing has answered at carries `manual:host:port` as its
    // fingerprint. An alias stored under that would follow an address, not a
    // machine, and outlive whatever answers there next.
    const p = normalise({ lan: { aliases: { "manual:192.168.1.5:5000": "Office", __proto__x: "x" } } });
    expect(p.lan.aliases).toEqual({});
    expect(isAliasKey("manual:192.168.1.5:5000")).toBe(false);
    expect(isAliasKey("aaa-bbb-ccc-ddd")).toBe(true);
  });

  it("takes control characters out and stops at the length the column can hold", () => {
    const esc = String.fromCharCode(27);
    expect(cleanAlias(`Dorin${esc}[2J Office`)).toBe("Dorin [2J Office");
    expect([...cleanAlias("x".repeat(200))]).toHaveLength(ALIAS_MAX);
    for (const junk of [5, null, {}, []]) expect(cleanAlias(junk), String(junk)).toBe("");
  });

  it("refuses a map that is not a map", () => {
    for (const junk of ["Office", 5, null, ["a"]]) {
      expect(normalise({ lan: { aliases: junk } }).lan.aliases, JSON.stringify(junk)).toEqual({});
    }
  });

  it("is sent to the page, because the page is what draws it", () => {
    const p = normalise({ lan: { aliases: { "aaa-bbb-ccc-ddd": "Dorin Office" } } });
    expect(publicPrefs(p).lan.aliases).toEqual({ "aaa-bbb-ccc-ddd": "Dorin Office" });
  });
});
