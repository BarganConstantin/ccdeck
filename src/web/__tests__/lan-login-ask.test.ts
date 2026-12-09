// A deck whose copy of a shared login is dead asks the deck that shares it to
// sign in again (lan-login-ask.mjs): who may ask, what is refused, how often,
// and what the sharer's page is handed. Loopback only, through lan-engine-rig.ts,
// the pairing switches as shipped, every account a synthetic address.
import { describe, it, expect, afterEach } from "vitest";
// @ts-expect-error — plain .mjs server module, no types
import { accountKey } from "../../server/lan-sync.mjs";
// @ts-expect-error — plain .mjs server module, no types
import { connectToPeer } from "../../server/lan-socket.mjs";
// @ts-expect-error — plain .mjs server module, no types
import { ASK_COOLDOWN_MS, ASK_PAIR_MAX, createLoginAsks, readAsk } from "../../server/lan-login-ask.mjs";
import { announce, rigDeck, stopAll, type RigDeck, type StoreRow } from "./lan-engine-rig";

afterEach(stopAll);

const SHIPPED = { autoAsk: true, autoAccept: true, pairingMode: "automatic" };
const WORK = "work@example.test";
const HOME = "home@example.test";
const X = accountKey(WORK, "org-w"); // dead on both decks, shared
const Y = accountKey(HOME, "org-h"); // alive on the sharer, shared
const Z = accountKey("spare@example.test", "org-s"); // dead on the sharer, not shared

const dead = (num: number, email: string, org: string): StoreRow => ({ num, email, orgUuid: org, alive: false });
const rowsOf = (): StoreRow[] => [
  dead(5, WORK, "org-w"),
  { num: 6, email: HOME, orgUuid: "org-h", alive: true },
  dead(7, "spare@example.test", "org-s"),
];

async function rounds(here: RigDeck, most = 4) {
  let done: Array<Record<string, unknown>> = [];
  for (let i = 0; i < most && !done.length; i++) done = await here.e.round();
  return done;
}

/** A sharer holding X dead, and an asker holding X dead, paired and having
 *  heard each other's lists. `told` collects what the sharer's desktop was told. */
async function pair({ sharerSettings = {}, sharerShared = [X, Y], askerRows = [dead(1, WORK, "org-w")], now }: {
  sharerSettings?: Record<string, unknown>; sharerShared?: string[]; askerRows?: StoreRow[]; now?: () => number;
} = {}) {
  const told: Array<Record<string, any>> = [];
  const far = await rigDeck("Studio", {
    rows: rowsOf(), shared: sharerShared, settings: { ...SHIPPED, ...sharerSettings },
    deps: { onLoginAsk: (row: Record<string, any>) => { told.push(row); } },
  });
  const asker = await rigDeck("Laptop", { rows: askerRows, settings: SHIPPED, deps: { ...(now ? { now } : {}) } });
  announce(asker, { fp: far.id.fp, port: far.port, name: "Studio" });
  await rounds(asker);
  return { far, asker, told };
}

/** The asker's own key on its own connection to the sharer, for frames the
 *  engine would never send. */
async function wire(who: RigDeck, far: RigDeck) {
  const conn = await connectToPeer({
    host: "127.0.0.1", port: far.port, fp: who.id.fp, pub: who.id.pub, secret: who.id.secret,
    name: "Laptop", expectPub: far.id.pub,
  });
  const ask = (frame: Record<string, unknown>) => new Promise<Record<string, any>>(resolve => {
    let buf = "";
    const onData = (chunk: string) => {
      buf += chunk;
      const i = buf.indexOf("\n");
      if (i === -1) return;
      conn.sock.off("data", onData);
      resolve(conn.read(JSON.parse(buf.slice(0, i))));
    };
    conn.sock.on("data", onData);
    conn.send(frame);
  });
  const frame = (over: Record<string, unknown> = {}) => ({
    t: "login-ask", key: X, from: who.id.fp, name: "Laptop", at: Date.now(), ...over,
  });
  return { ask, frame, close: () => conn.sock.destroy() };
}

describe("asking the deck that shares an expired login to sign in again", () => {
  it("is delivered, and the sharer's page and desktop are handed the account and the asker's name", async () => {
    const { far, asker, told } = await pair();
    const out = await asker.e.askLogin(far.id.fp, X);
    expect(out).toMatchObject({ ok: true, delivered: true });
    expect(out.retryAt).toBeGreaterThan(Date.now());
    const rows = far.e.status().loginAsks;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: X, email: WORK, by: ["Laptop"] });
    expect(Object.keys(rows[0]).sort()).toEqual(["at", "by", "email", "key"]);
    expect(told).toHaveLength(1);
    expect(told[0].key).toBe(X);
  }, 30_000);

  it("is not asked twice inside the cooldown, by the asker's own rule", async () => {
    const { far, asker } = await pair();
    expect((await asker.e.askLogin(far.id.fp, X)).delivered).toBe(true);
    const again = await asker.e.askLogin(far.id.fp, X);
    expect(again).toMatchObject({ ok: false, reason: "cooldown" });
    expect(again.retryAt).toBeGreaterThan(Date.now());
    expect(far.e.status().loginAsks).toHaveLength(1);
  }, 30_000);

  it("is asked again once the cooldown has passed", async () => {
    let clock = Date.now();
    const { far, asker } = await pair({ now: () => clock });
    expect((await asker.e.askLogin(far.id.fp, X)).delivered).toBe(true);
    clock += ASK_COOLDOWN_MS + 1_000;
    // The sharer keeps its own clock, so it still holds the earlier one: the
    // asker's cooldown has passed, and the answer is the sharer's.
    expect((await asker.e.askLogin(far.id.fp, X)).ok).toBe(true);
  }, 30_000);

  it("is not sent when the asker's own copy works, or the deck never offered the account", async () => {
    const { far, asker } = await pair({ askerRows: [{ num: 1, email: WORK, orgUuid: "org-w", alive: true }] });
    expect(await asker.e.askLogin(far.id.fp, X)).toMatchObject({ ok: false, reason: "not_needed" });
    expect(await asker.e.askLogin(far.id.fp, accountKey("nobody@example.test", "o"))).toMatchObject({ ok: false, reason: "not_offered" });
    expect(await asker.e.askLogin("not-a-deck", X)).toMatchObject({ ok: false, reason: "not_paired" });
    expect(far.e.status().loginAsks).toEqual([]);
  }, 30_000);

  it("is answered as not accepting, and kept off the page, while its owner has the setting off", async () => {
    const { far, asker, told } = await pair({ sharerSettings: { loginAsk: false } });
    expect(await asker.e.askLogin(far.id.fp, X)).toMatchObject({ ok: true, delivered: false, why: "off" });
    expect(far.e.status().loginAsks).toEqual([]);
    expect(far.e.status().loginAsk).toBe(false);
    expect(told).toEqual([]);
  }, 30_000);

  it("is on unless somebody turned it off", async () => {
    const { far } = await pair();
    expect(far.e.status().loginAsk).toBe(true);
  }, 30_000);
});

describe("what the deck that shares the login refuses", () => {
  it("answers an account it does not share to that deck, one that works and one it does not hold alike", async () => {
    const { far, asker, told } = await pair();
    const w = await wire(asker, far);
    try {
      for (const key of [Z, Y, accountKey("ghost@example.test", "g")]) {
        expect(await w.ask(w.frame({ key })), key).toEqual({ t: "login-ask-reply", delivered: false, why: "other" });
      }
      expect(far.e.status().loginAsks).toEqual([]);
      expect(told).toEqual([]);
    } finally { w.close(); }
  }, 30_000);

  it("refuses a frame whose fields do not hold: another deck's name, a bad key, a long name, a stale stamp, a wrong type", async () => {
    const { far, asker } = await pair();
    const w = await wire(asker, far);
    try {
      const bad: Array<Record<string, unknown>> = [
        { from: "000-000-000-000" },
        { key: "no-at-sign" },
        { key: `${"a".repeat(400)}@x@@o` },
        { key: `${WORK}\n@@org-w` },
        { key: 42 },
        { name: "n".repeat(500) },
        { name: 7 },
        { at: Date.now() - 3 * 24 * 3600_000 },
        { at: "now" },
        { at: Number.NaN },
      ];
      for (const over of bad) {
        expect(await w.ask(w.frame(over)), JSON.stringify(over).slice(0, 60))
          .toEqual({ t: "login-ask-reply", delivered: false, why: "other" });
      }
      expect(far.e.status().loginAsks).toEqual([]);
      // None of that used up the account's turn.
      expect((await w.ask(w.frame())).delivered).toBe(true);
    } finally { w.close(); }
  }, 30_000);

  it("lets one account through once per pair in ten minutes, and answers the next as a limit", async () => {
    const { far, asker } = await pair();
    const w = await wire(asker, far);
    try {
      expect((await w.ask(w.frame())).delivered).toBe(true);
      expect(await w.ask(w.frame())).toEqual({ t: "login-ask-reply", delivered: false, why: "limit" });
      expect(far.e.status().loginAsks).toHaveLength(1);
    } finally { w.close(); }
  }, 30_000);

  it("caps a pair's requests overall, however many accounts it names", async () => {
    const many = Array.from({ length: ASK_PAIR_MAX + 2 }, (_, i) => ({ email: `m${i}@example.test`, org: `o${i}` }));
    const keys = many.map(m => accountKey(m.email, m.org));
    const far = await rigDeck("Studio", {
      rows: many.map((m, i) => dead(10 + i, m.email, m.org)), shared: keys, settings: SHIPPED,
    });
    const asker = await rigDeck("Laptop", { settings: SHIPPED });
    announce(asker, { fp: far.id.fp, port: far.port, name: "Studio" });
    await rounds(asker);
    const w = await wire(asker, far);
    try {
      const said: unknown[] = [];
      for (const key of keys) said.push((await w.ask(w.frame({ key }))).why ?? "ok");
      expect(said).toEqual([...Array(ASK_PAIR_MAX).fill("ok"), "limit", "limit"]);
    } finally { w.close(); }
  }, 30_000);

  it("takes no request from a deck that is not paired, or that was unpaired while connected", async () => {
    const { far, asker } = await pair();
    const w = await wire(asker, far);
    try {
      expect(far.e.unpair(asker.id.fp)).toBe(true);
      expect(await w.ask(w.frame())).toEqual({ t: "no", why: "not paired" });
    } finally { w.close(); }
    expect(far.e.status().loginAsks).toEqual([]);

    // A deck nobody accepted never gets as far as a frame.
    const shut = await rigDeck("Shut", { rows: rowsOf(), shared: [X], settings: { ...SHIPPED, autoAccept: false } });
    const stranger = await rigDeck("Stranger", { settings: SHIPPED });
    await expect(wire(stranger, shut)).rejects.toThrow();
    expect(shut.e.status().loginAsks).toEqual([]);
  }, 30_000);

  it("is switched off with the network: a deck with sharing off asks nobody and keeps nothing", async () => {
    const off = await rigDeck("Off", { rows: [dead(1, WORK, "org-w")], settings: { enabled: false } });
    expect(await off.e.askLogin("fp", X)).toMatchObject({ ok: false, reason: "not_running" });
    expect(off.e.status().loginAsks).toEqual([]);
  });

  it("drops a deck's requests when it is unpaired", async () => {
    const { far, asker } = await pair();
    await asker.e.askLogin(far.id.fp, X);
    expect(far.e.status().loginAsks).toHaveLength(1);
    far.e.unpair(asker.id.fp);
    expect(far.e.status().loginAsks).toEqual([]);
  }, 30_000);
});

describe("the requests waiting on their owner", () => {
  const settings = { loginAsk: true, shared: [X], trusted: [{ fp: "a" }, { fp: "b" }] };
  const accounts = [{ key: X, email: WORK, alive: false }];
  const frame = (fp: string, name: string) => ({ t: "login-ask", key: X, from: fp, name, at: Date.now() });

  it("collapse into one per account, naming each asker once", () => {
    const asks = createLoginAsks({ settings: () => settings, now: Date.now });
    expect(asks.receive(frame("a", "Laptop"), { peerFp: "a", accounts }).delivered).toBe(true);
    expect(asks.receive(frame("b", "Mac mini"), { peerFp: "b", accounts }).delivered).toBe(true);
    const rows = asks.list();
    expect(rows).toHaveLength(1);
    expect(rows[0].by).toEqual(["Laptop", "Mac mini"]);
    expect(asks.done(X)).toBe(true);
    expect(asks.list()).toEqual([]);
  });

  it("are dropped after six hours", () => {
    let clock = Date.now();
    const asks = createLoginAsks({ settings: () => settings, now: () => clock });
    asks.receive(frame("a", "Laptop"), { peerFp: "a", accounts });
    clock += 6 * 3600_000 + 1;
    expect(asks.list()).toEqual([]);
  });

  it("read a name without escape sequences or direction marks", () => {
    const got = readAsk({ ...frame("a", "Lap\u001b[31mtop‮"), }, "a", Date.now());
    expect(got?.name).not.toMatch(/[\u001b‮]/);
  });
});

describe("requests that no longer hold, and the sending side", () => {
  const settings = { loginAsk: true, shared: [X], trusted: [{ fp: "a" }, { fp: "b" }] } as Record<string, any>;
  const dying = [{ key: X, email: WORK, alive: false }];
  const frame = (fp: string, name: string) => ({ t: "login-ask", key: X, from: fp, name, at: Date.now() });

  it("drop off the list when the switch goes off, the account stops being shared, or the login works again", () => {
    const cfg = { ...settings };
    const asks = createLoginAsks({ settings: () => cfg, now: Date.now });
    asks.receive(frame("a", "Laptop"), { peerFp: "a", accounts: dying });
    expect(asks.list()).toHaveLength(1);
    cfg.loginAsk = false;
    expect(asks.list()).toEqual([]);
    cfg.loginAsk = true;
    asks.receive(frame("b", "Mini"), { peerFp: "b", accounts: dying });
    expect(asks.list()).toHaveLength(1);
    expect(asks.list(undefined, () => true)).toEqual([]);
    asks.receive(frame("a", "Laptop"), { peerFp: "a", accounts: dying }); // cooldown: not kept again
    cfg.shared = [];
    expect(asks.list()).toEqual([]);
  });

  it("are forgotten by clear, and a stopped engine's page is not handed them", async () => {
    const { far, asker } = await pair();
    expect((await asker.e.askLogin(far.id.fp, X)).delivered).toBe(true);
    expect(far.e.status().loginAsks).toHaveLength(1);
    far.e.stop();
    expect(far.e.status().loginAsks).toEqual([]);
  }, 30_000);

  it("name the asker for the desktop notice as this deck does, not as the frame does", async () => {
    const { far, asker, told } = await pair();
    const w = await wire(asker, far);
    try {
      await w.ask(w.frame({ name: "Evil\u202e deck" }));
      expect(told).toHaveLength(1);
      expect(told[0].by.map((b: any) => b.name)).toEqual(["Laptop"]);
    } finally { w.close(); }
  }, 30_000);

  it("send one frame for two presses at once", async () => {
    const { far, asker } = await pair();
    const [one, two] = await Promise.all([asker.e.askLogin(far.id.fp, X), asker.e.askLogin(far.id.fp, X)]);
    const got = [one, two].filter(o => o.ok && o.delivered);
    expect(got).toHaveLength(1);
    expect([one, two].find(o => !o.ok)).toMatchObject({ reason: "cooldown" });
  }, 30_000);

  it("keep the first time when a second deck asks about the same account", () => {
    let clock = Date.now();
    const asks = createLoginAsks({ settings: () => settings, now: () => clock });
    asks.receive(frame("a", "Laptop"), { peerFp: "a", accounts: dying });
    const first = asks.list()[0].at;
    clock += 60_000;
    asks.receive(frame("b", "Mini"), { peerFp: "b", accounts: dying });
    expect(asks.list()[0].at).toBe(first);
    expect(asks.list()[0].by).toEqual(["Laptop", "Mini"]);
  });

  it("are refused with the neutral answers when the switch is off or the key is malformed", async () => {
    const { far, asker } = await pair({ sharerSettings: { loginAsk: false } });
    const w = await wire(asker, far);
    try {
      expect(await w.ask(w.frame())).toEqual({ t: "login-ask-reply", delivered: false, why: "off" });
      expect(await w.ask(w.frame({ key: "nope" }))).toEqual({ t: "login-ask-reply", delivered: false, why: "other" });
    } finally { w.close(); }
  }, 30_000);

  it("do not become an unhandled rejection when the notice fails", async () => {
    const seen: unknown[] = [];
    const on = (e: unknown) => { seen.push(e); };
    process.on("unhandledRejection", on);
    try {
      const asks = createLoginAsks({ settings: () => settings, now: Date.now, onAsk: async () => { throw new Error("no notice"); } });
      expect(asks.receive(frame("a", "Laptop"), { peerFp: "a", accounts: dying }).delivered).toBe(true);
      await new Promise(r => setTimeout(r, 20));
      expect(seen).toEqual([]);
    } finally { process.off("unhandledRejection", on); }
  });
});
