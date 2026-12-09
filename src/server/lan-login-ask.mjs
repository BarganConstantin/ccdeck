// "Please log in again": what one paired deck says to another when a login it
// shares has expired on both, and what the deck that hears it does with that.
//
// The sharer is the only machine that can fix such a login — a copy that every
// deck holds dead repairs from nowhere (noCopyWorksNearby in
// src/web/account-lan.ts) — so the deck that cannot is allowed to say so, once
// in a while, to the decks that offer the account.
//
// The message rides the paired connection every other frame does (lan-serve.mjs
// reads it after the pairing check, lan-engine.mjs sends it), carries no
// credential, and says only which account, who is asking and when. Whatever is
// refused is refused here, from state this deck holds, so a peer of any version
// or intent gets the same few answers.
import { cleanName, sharedWith, slotFor } from "./lan-sync.mjs";

/** The verb and its answer, on the wire. */
export const ASK_VERB = "login-ask";
export const ASK_REPLY = "login-ask-reply";

/** One account is asked about once per pair in this long, on both ends. */
export const ASK_COOLDOWN_MS = 10 * 60_000;
/** And one pair may ask this many times in that window, whatever the account. */
export const ASK_PAIR_MAX = 6;
/** How long a request waits for its owner before it is dropped. */
export const ASK_KEEP_MS = 6 * 60 * 60_000;
/** The most requests kept, one per account. */
export const ASK_ROWS_MAX = 16;
/** How far the asker's clock may be from this one's and the stamp still count. */
const AT_SKEW_MS = 24 * 60 * 60_000;
/** An account key is an address, `@@` and an organization: far inside this. */
const KEY_MAX = 320;
const NAME_MAX = 48;
const ASKERS_SHOWN = 4;

const KEY_SHAPE = /^[^\s@]+@[^\s@]+@@[^\s]*$/u;

/** A key in the shape lan-sync builds, or null. Control characters never pass:
 *  the key is drawn in a dialog and printed in a notification. */
export function cleanKey(raw) {
  if (typeof raw !== "string" || raw.length > KEY_MAX || !KEY_SHAPE.test(raw)) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\p{Cf}]/u.test(raw)) return null;
  return raw;
}

/** What a frame is after the asker's own claims are checked against the
 *  connection it came over: null for anything that does not hold. */
export function readAsk(msg, peerFp, now) {
  if (!msg || typeof msg !== "object" || msg.t !== ASK_VERB) return null;
  const key = cleanKey(msg.key);
  if (!key || typeof msg.from !== "string" || msg.from !== peerFp) return null;
  if (typeof msg.name !== "string" || msg.name.length > 200) return null;
  if (typeof msg.at !== "number" || !Number.isFinite(msg.at) || Math.abs(now - msg.at) > AT_SKEW_MS) return null;
  return { key, name: cleanName(msg.name, "").slice(0, NAME_MAX) };
}

/**
 * `settings` answers the engine's settings in force and `now` its clock;
 * `onAsk` is told of each request that is kept, for the desktop notice.
 */
export function createLoginAsks({ settings, now, onAsk = null, onChange = null }) {
  /** `fp|key` → when it was last let through. */
  const lastByAccount = new Map();
  /** `fp` → the times it was let through inside the window. */
  const byPair = new Map();
  /** key → { key, email, at, by: [{ fp, name }] } — one per account. */
  const rows = new Map();

  const prune = at => {
    for (const [k, t] of lastByAccount) if (at - t >= ASK_COOLDOWN_MS) lastByAccount.delete(k);
    for (const [fp, list] of byPair) {
      const keep = list.filter(t => at - t < ASK_COOLDOWN_MS);
      if (keep.length) byPair.set(fp, keep); else byPair.delete(fp);
    }
    for (const [k, r] of rows) if (at - r.at >= ASK_KEEP_MS) rows.delete(k);
  };

  return {
    /**
     * The answer to one frame from the paired deck `peerFp`, given this deck's
     * accounts in the rules' shape. The caller has already refused an unpaired
     * deck.
     */
    receive(msg, { peerFp, accounts }) {
      const at = now();
      const reply = (delivered, why) => ({ t: ASK_REPLY, delivered, ...(why ? { why } : {}) });
      const ask = readAsk(msg, peerFp, at);
      if (!ask) return reply(false, "other");
      // The switch first, and the same neutral answer wherever it is asked.
      if (settings().loginAsk === false) return reply(false, "off");
      // Only an account this deck shares with THAT deck, and only one whose
      // login is dead here: a working one needs nobody.
      if (!sharedWith(settings(), peerFp).includes(ask.key)) return reply(false, "other");
      const mine = slotFor(accounts ?? [], ask.key);
      if (!mine || mine.alive) return reply(false, "other");
      prune(at);
      const pairKey = `${peerFp}|${ask.key}`;
      const recent = byPair.get(peerFp) ?? [];
      if (lastByAccount.has(pairKey) || recent.length >= ASK_PAIR_MAX) return reply(false, "limit");
      lastByAccount.set(pairKey, at);
      byPair.set(peerFp, [...recent, at]);
      const had = rows.get(ask.key);
      const by = [...(had?.by ?? []).filter(b => b.fp !== peerFp), { fp: peerFp, name: ask.name }].slice(-ASKERS_SHOWN);
      // The row keeps its first `at`: a second asker joins it, and the open
      // dialog is keyed by it.
      const row = { key: ask.key, email: String(mine.email ?? ""), at: had?.at ?? at, by };
      if (!had && rows.size >= ASK_ROWS_MAX) {
        const oldest = [...rows.values()].sort((a, b) => a.at - b.at)[0];
        if (oldest) rows.delete(oldest.key);
      }
      rows.set(ask.key, row);
      onChange?.();
      // onAsk may be async: a rejection is not caught by the try.
      try { Promise.resolve(onAsk?.(row)).catch(() => {}); } catch { /* the notice is a courtesy */ }
      return reply(true);
    },
    /** What the page draws, newest first. `nameOf` puts the name this deck
     *  gave a machine in place of the one it chose. A request that no longer
     *  holds is dropped here: the switch is off, the account is no longer
     *  shared with that deck, or `alive(key)` says the login works again. */
    list(nameOf = (_fp, name) => name, alive = () => false) {
      prune(now());
      const cfg = settings();
      if (cfg.loginAsk === false) return [];
      for (const r of [...rows.values()]) {
        const by = r.by.filter(b => sharedWith(cfg, b.fp).includes(r.key));
        if (!by.length || alive(r.key)) rows.delete(r.key); else r.by = by;
      }
      return [...rows.values()].sort((a, b) => b.at - a.at)
        .map(r => ({ key: r.key, email: r.email, at: r.at, by: r.by.map(b => nameOf(b.fp, b.name) || b.name) }));
    },
    /** The owner answered, either way. */
    done(key) { const had = rows.delete(key); if (had) onChange?.(); return had; },
    /** Unpaired decks take their requests with them. */
    forget(fp) {
      for (const r of [...rows.values()]) {
        const by = r.by.filter(b => b.fp !== fp);
        if (!by.length) rows.delete(r.key); else r.by = by;
      }
    },
    /** Everything forgotten — a session that ended. */
    clear() { lastByAccount.clear(); byPair.clear(); rows.clear(); },
  };
}

/** The sending side's memory: one ask per (deck, account) per cooldown. */
export function createAskCooldown(now) {
  const at = new Map();
  return {
    /** When asking may happen again, or 0 when it may now. */
    wait(fp, key) {
      const last = at.get(`${fp}|${key}`);
      return last != null && now() - last < ASK_COOLDOWN_MS ? last + ASK_COOLDOWN_MS : 0;
    },
    mark(fp, key) {
      const t = now();
      for (const [k, v] of at) if (t - v >= ASK_COOLDOWN_MS) at.delete(k);
      at.set(`${fp}|${key}`, t);
    },
  };
}
