// The accounts panel's roster as Local network reads it: one row per account,
// named by the identity every deck agrees on, with whether its stored copy is
// alive and whether it can be offered to a peer.
//
// Lifted out of AccountsPanel.tsx unchanged, where it was written inline in
// the prop handed to LanSyncSection. It is two rules the server holds too —
// the key and the export preflight — and a pure function is what lets a test
// hold the two copies to each other.
import { type Account } from "./claude-accounts";
import { type CodexProfile } from "./codex-accounts";
import { isOnline, pairedDeckName } from "./lan-roster";
import { type LanAccount, type LanStatus } from "./lan-types";
import { listNames } from "./accounts-time";
import { t as tNow, type TFunction } from "./i18n";

export function lanAccounts(accounts: readonly Account[]): LanAccount[] {
  return accounts.map(a => ({
    // The same key the server builds, from the same two fields: an
    // account is (email, organizationUuid) and never a slot number,
    // because slots are assigned max+1 per store and diverge between
    // two machines that grew in a different order.
    key: `${String(a.email ?? "").trim().toLowerCase()}@@${a.orgUuid ?? ""}`,
    email: a.email ?? "",
    alive: a.alive === true,
    // A valid stored copy can still be unavailable for LAN export
    // (locked Keychain, deferred refresh, or an unknown CLI verdict).
    // The active slot needs a verdict, as on the server: its export is
    // the live login — see cachedExportReadable.
    shareable: a.collector === "ok" || (a.collector == null && !a.active),
    // The one this deck is on, which Local network does not send unless its
    // owner said to — see offeredHere.
    ...(a.active ? { active: true } : {}),
  }));
}

/** A Local network key that names a Codex login (see lan-codex.mjs). */
export const isCodexLanKey = (key: string) => key.startsWith("codex:");

/**
 * This deck's Codex logins as Local network lists them, one row per account:
 * two profiles signed in to one account are one login to offer, and the one
 * Codex runs on here is the one marked. Only a profile with a ChatGPT login on
 * file has a `lan` name — the server's, so a tick is the key the manifest uses.
 */
export function codexLanAccounts(profiles: readonly CodexProfile[]): LanAccount[] {
  const rows = new Map<string, LanAccount>();
  for (const p of profiles) {
    if (!p.lan || p.available === false) continue;
    const had = rows.get(p.lan.key);
    if (had && (had.active || !p.active)) continue;
    rows.set(p.lan.key, {
      key: p.lan.key, email: p.lan.email, alive: true, shareable: true, provider: "codex",
      ...(p.active ? { active: true } : {}),
    });
  }
  return [...rows.values()];
}

/**
 * The name to draw above each row of the share list, or null: "Claude" above
 * the first Claude login and "Codex" above the first Codex one, only on a deck
 * that has both. One address can be an account of each, and two ticks beside
 * one email have to say which is which; a deck with one kind says nothing, as
 * the list always did.
 */
export function lanKindHeads(accounts: readonly LanAccount[]): Array<"Claude" | "Codex" | null> {
  const kind = (a: LanAccount) => (a.provider === "codex" ? "Codex" : "Claude");
  const mixed = new Set(accounts.map(kind)).size > 1;
  return accounts.map((a, i) => (mixed && (i === 0 || kind(accounts[i - 1]) !== kind(a)) ? kind(a) : null));
}

/**
 * This deck's accounts as Local network hands them out: every one but the one
 * it is on, unless its owner turned on sending that too (#2192) — the rule
 * manifestFor and the `want` answer hold on the server. The one in use stays
 * in the list, marked, so the setup dialog and a deck's lanes say why it is not
 * going anywhere rather than drawing a copy that will not cross.
 *
 * BY LOGIN, NOT BY SLOT, as the server keeps it: claude-swap can hold one login
 * in two slots, and the slot this deck is not on is the same login. Marking
 * only the active slot drew the other as going out, and left the share mark to
 * whichever slot came last.
 */
export function offeredHere(accounts: LanAccount[], status: Pick<LanStatus, "sendInUse"> | null): LanAccount[] {
  if (status?.sendInUse === true) return accounts;
  const live = new Set(accounts.filter(a => a.active).map(a => a.key));
  return accounts.map(a => (live.has(a.key) ? { ...a, shareable: false, inUse: true } : a));
}

/**
 * No paired deck holds a working copy of this shared account — so nothing
 * will arrive to repair it, however long the row waits.
 *
 * A login expires everywhere at once more often than it sounds: Claude
 * retires the other copies of a login each time one machine refreshes it, so
 * every deck that shares an account races the others for the one copy that
 * stays alive. When all of them have lost, the round finds nothing alive to
 * copy and says nothing, and the row said only "login expired" for hours.
 *
 * True only on evidence: the network is on, at least one paired deck that is
 * on offers it, and every one that does offers it dead. A deck that does not
 * offer it, or has not said, proves nothing either way — and nor does a deck
 * that has gone quiet: what it offered then is its last word, not its current
 * one, and it may have been signed in again since.
 *
 * WHATEVER IS TICKED HERE, as lanRepairExpected below. A round repairs a login
 * from any paired deck that offers a live copy, ticked here or not, so a login
 * not ticked here waits on the same copies. This still asked for the tick, and
 * such a login said only "login expired" with every copy nearby dead too.
 */
export function noCopyWorksNearby(
  key: string,
  status: Pick<LanStatus, "enabled" | "peers"> | null,
  now: number,
): boolean {
  if (!status?.enabled) return false;
  const online = (status.peers ?? []).filter(p => p.paired && isOnline(p, now));
  // A DECK THAT HIDES WHICH ACCOUNT IT IS ON leaves exactly that login out of
  // its list (#2192), so its silence about this one may be a copy that works:
  // no evidence either way, and the row says no more than it knows.
  if (online.some(p => hidesCurrent(p.offers?.current) && !p.offers?.accounts?.some(o => o.key === key))) return false;
  const copies = online
    .map(p => p.offers?.accounts?.find(o => o.key === key))
    .filter((o): o is NonNullable<typeof o> => o != null);
  return copies.length > 0 && copies.every(o => !o.alive);
}

const hidesCurrent = (current: unknown) =>
  !!current && typeof current === "object" && (current as { hidden?: unknown }).hidden === true;

/**
 * Whether Local network is about to repair this dead login on its own (#1893).
 *
 * A round heals a quarantined account from a paired deck's live copy, and the
 * person should not be asked to sign in while that is on its way. So this is
 * true only when a repair can actually come: the network is on and running,
 * and a paired deck that is online offers a live copy it can hand over —
 * unless that deck's last round already tried to heal this account.
 *
 * WHATEVER IS TICKED HERE. A round repairs a login from any paired deck that
 * offers it, ticked here or not — from a deck somebody chose since 3.37.1, and
 * from one the accept switch paired since 3.38.1 (see roundWith in
 * lan-engine.mjs). This still asked for the tick, and so asked somebody to
 * sign in again to a login the network was about to repair.
 *
 * TRIED AT ALL, NOT TRIED AND FAILED. A heal that took clears claude-swap's
 * failure on the slot as it lands (its import lifts the dead-token quarantine),
 * so a row still in an incident after one is a copy that died again — and
 * waiting on that deck would wait as long as it stays online. A round's record
 * names the account by address only, so one address under two organizations
 * reads as tried for both: the prompt asks rather than waits, which is the side
 * to be wrong on.
 *
 * Everything else is false, including a status not read yet, which the caller
 * waits out rather than reading as "nothing coming".
 */
export function lanRepairExpected(
  key: string,
  email: string | null | undefined,
  status: Pick<LanStatus, "enabled" | "running" | "peers"> | null,
  now: number,
): boolean {
  if (!status?.enabled || status.running === false) return false;
  const who = String(email ?? "").trim().toLowerCase();
  return (status.peers ?? []).some(p => {
    if (!p.paired || !isOnline(p, now)) return false;
    const offer = p.offers?.accounts?.find(o => o.key === key);
    if (!offer?.alive || offer.shareable === false) return false;
    return !p.last?.done?.some(d => d.action === "heal" && String(d.email ?? "").trim().toLowerCase() === who);
  });
}

/**
 * The paired decks this deck offers a login to, by the names Local network's
 * list gives them — or null when it offers it to nobody (#2170).
 *
 * The one place this used to be answered was the "Share these accounts" ticks
 * in Local network's setup dialog, two presses from the account it is about,
 * so somebody keeping a personal login to themselves went there every time to
 * make sure. The accounts' rows say it now, from the same list those ticks
 * write.
 *
 * NULL WHILE THE NETWORK IS OFF, ticked or not: an off deck offers nothing, and
 * a mark over a login nothing can reach would be the false alarm this exists to
 * end. An EMPTY list is a login that is ticked with no deck paired yet — what
 * it is offered to is every deck paired from now on, so it is still marked.
 *
 * Per deck, as sharedWith in lan-sync.mjs decides it: a deck the accept switch
 * paired is not offered what was ticked after it arrived, and the status says
 * so in that deck's `notOffered`. One machine paired under several keys is one
 * name, as the list counts it.
 */
export function sharedTo(
  key: string,
  status: Pick<LanStatus, "enabled" | "shared" | "peers" | "aliases"> | null,
): string[] | null {
  if (!status?.enabled || !(status.shared ?? []).includes(key)) return null;
  const names = (status.peers ?? [])
    .filter(p => p.paired && !(p.notOffered ?? []).includes(key))
    .map(p => pairedDeckName(p, status.aliases ?? {}))
    .filter(Boolean);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/** What an account's row is told about its share mark: the decks it is offered
 *  to (sharedTo), and whether this deck is on it and so keeps it here (#2192). */
export interface SharedMark { to: readonly string[]; inUse: boolean }

/** The share marks of this deck's accounts, keyed as the rows find them: one
 *  for every account sharedTo offers, from the list offeredHere marked. */
export function sharedMarks(
  accounts: readonly LanAccount[],
  status: Pick<LanStatus, "enabled" | "shared" | "peers" | "aliases"> | null,
): Array<[string, SharedMark]> {
  return accounts.flatMap(a => {
    const to = sharedTo(a.key, status);
    return to ? [[a.key, { to, inUse: a.inUse === true }] as [string, SharedMark]] : [];
  });
}

/** What the share mark says, in its title and to a screen reader.
 *
 *  THE LOGIN THIS DECK IS ON is still ticked, and still marked, but it is not
 *  sent while this deck is on it (#2192) — so its line says that, in the setup
 *  dialog's own words, instead of naming decks it is not going to. */
export function sharedLine(to: readonly string[], inUse = false, t: TFunction = tNow): string {
  const names = listNames(to);
  if (inUse) {
    return to.length
      ? t("accounts.lan.sharedInUse", { names })
      : t("accounts.lan.sharedInUseNone");
  }
  if (!to.length) return t("accounts.lan.sharedNone");
  return t("accounts.lan.shared", { names });
}

/** A paired deck that can be asked to sign in again. */
export interface AskDeck { fp: string; name: string }

/**
 * The paired decks that can be asked to sign in to this expired login again
 * (lan-login-ask.mjs): only where no deck's copy works — otherwise a repair is
 * coming by itself — and only the decks that are on, that this one has an
 * address for, and that offered the account in their last list. One name once,
 * whatever number of keys that machine is paired under.
 */
export function askableDecks(
  key: string,
  status: Pick<LanStatus, "enabled" | "peers" | "aliases"> | null,
  now: number,
): AskDeck[] {
  if (!noCopyWorksNearby(key, status, now)) return [];
  const seen = new Set<string>();
  const out: AskDeck[] = [];
  for (const p of status?.peers ?? []) {
    if (!p.paired || p.waiting || !isOnline(p, now) || !p.offers?.accounts?.some(o => o.key === key)) continue;
    const name = pairedDeckName(p, status?.aliases ?? {});
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ fp: p.peerFp ?? p.fp, name });
  }
  return out;
}
