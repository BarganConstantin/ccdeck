// Before a switch puts a login live, the deck asks the paired decks that hold
// it for their copy (freshenBeforeSwitch in claude-accounts.mjs). These are the
// engine's two halves of that: which paired decks may be asked about an account
// (`loginSources`), and one sealed copy fetched from one of them (`copyFrom`).
// Loopback only, through lan-engine-rig.ts, the pairing switches as shipped,
// every account a synthetic address and every "login" a placeholder string.
import { describe, it, expect, afterEach } from "vitest";
// @ts-expect-error — plain .mjs server module, no types
import { accountKey } from "../../server/lan-sync.mjs";
import { announce, rigDeck, stopAll, type RigDeck, type StoreRow } from "./lan-engine-rig";

afterEach(stopAll);

const SHIPPED = { autoAsk: true, autoAccept: true, pairingMode: "automatic" };
const WORK = "work@example.test";
const X = accountKey(WORK, "org-w");
const NOBODY = accountKey("nobody@example.test", "org-n");

async function rounds(here: RigDeck, most = 4) {
  let done: Array<Record<string, unknown>> = [];
  for (let i = 0; i < most && !done.length; i++) done = await here.e.round();
  return done;
}

/** A deck sharing X, and this deck holding its own copy of X, paired and
 *  having heard the other's list. */
async function pair({ far: farRow = {}, farSettings = {} }: {
  far?: Partial<StoreRow> & { collector?: string }; farSettings?: Record<string, unknown>;
} = {}) {
  const far = await rigDeck("Studio", {
    rows: [{ num: 5, email: WORK, orgUuid: "org-w", alive: true, ...farRow }],
    shared: [X], settings: { ...SHIPPED, ...farSettings },
    // The login that deck is signed in to, which it checks before it hands
    // out the account it is on.
    deps: { liveLogin: async () => ({ email: WORK, orgId: "org-w" }) },
  });
  const here = await rigDeck("Mac", {
    rows: [{ num: 2, email: WORK, orgUuid: "org-w", alive: true }], settings: SHIPPED,
  });
  announce(here, { fp: far.id.fp, port: far.port, name: "Studio" });
  await rounds(here);
  return { far, here };
}

describe("the paired decks a switch may ask for a login", () => {
  it("are the trusted ones whose last list offered it alive", async () => {
    const { far, here } = await pair();
    expect(here.e.loginSources(X)).toEqual([far.id.fp]);
  });

  it("are none for an account no paired deck offered, or for no account at all", async () => {
    const { here } = await pair();
    expect(here.e.loginSources(NOBODY)).toEqual([]);
    expect(here.e.loginSources("")).toEqual([]);
    expect(here.e.loginSources(undefined)).toEqual([]);
  });

  it("are none for an account a paired deck offered dead", async () => {
    const { here } = await pair({ far: { alive: false } });
    expect(here.e.loginSources(X)).toEqual([]);
  });
});

describe("one copy of a login, fetched from a paired deck", () => {
  it("is that deck's own export, sealed for this deck and opened here", async () => {
    const { far, here } = await pair();
    far.exported.length = 0;
    expect(await here.e.copyFrom(far.id.fp, X)).toEqual({ blob: "ccdeck2:slot-5" });
    expect(far.exported).toEqual([5]);
    // Fetched only: nothing is written into this deck's store by the engine.
    expect(here.imported).toEqual([]);
  });

  it("is refused for the login that deck is on, unless it sends that one too", async () => {
    // The deck is on X, and its own check of that login came back good.
    const ON_IT = { active: true, collector: "ok" };
    const { far, here } = await pair({ far: ON_IT });
    far.exported.length = 0;
    const out = await here.e.copyFrom(far.id.fp, X);
    expect(out).not.toHaveProperty("blob");
    expect(far.exported).toEqual([]);

    const sends = await pair({ far: ON_IT, farSettings: { sendInUse: true } });
    expect(await sends.here.e.copyFrom(sends.far.id.fp, X)).toEqual({ blob: "ccdeck2:slot-5" });
  });

  it("is never asked of a deck this one is not paired with", async () => {
    const { far, here } = await pair();
    far.exported.length = 0;
    const stranger = await rigDeck("Stranger", { rows: [{ num: 9, email: WORK, orgUuid: "org-w", alive: true }], shared: [X], settings: SHIPPED });
    expect(await here.e.copyFrom(stranger.id.fp, X)).not.toHaveProperty("blob");
    expect(await here.e.copyFrom("", X)).not.toHaveProperty("blob");
    expect(await here.e.copyFrom(far.id.fp, "")).not.toHaveProperty("blob");
    expect(stranger.exported).toEqual([]);
    expect(far.exported).toEqual([]);
  });
});
