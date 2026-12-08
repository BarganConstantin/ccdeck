// #721: the deck printed "login expired" beside an account it was, at that
// same moment, reading live quota numbers for.
//
// MEASURED ON THE MACHINE THAT REPORTED IT, in one instant:
//
//   claude auth status --json  ->  loggedIn: true, carol@example.net
//   cswap list --json          ->  carol@example.net: relogin_required
//   GET /api/quota             ->  source: cli, 5h 33%, 7d 37%
//   GET /api/claude-accounts   ->  carol@example.net: error "invalid_grant"
//
// Two facts had been shipped as one. claude-swap keeps its own COPY of each
// account's credentials, captured when the slot was added; when that copy's
// refresh token dies it can no longer collect, and says so. The user signing in
// again in a terminal refreshes the LIVE credentials and leaves the copy
// exactly as dead — so the deck's badge stayed, its "sign in again" button
// offered a full re-login of the account the user was mid-session in, and
// nothing could ever clear it, because a quarantined row is never re-attempted
// and the fields the badge reads are only written on an attempt.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { authTrouble } from "../../server/claude-accounts.mjs";
import { readVerdicts } from "../../server/claude-verdicts.mjs";
// @ts-expect-error — plain .mjs server module, no types
const verdicts = await import("../../server/claude-verdicts.mjs");
import { autoRecaptureState } from "../../server/cswap-admin.mjs";
import { manifestFor } from "../../server/lan-sync.mjs";
import { troubleLosesCopy } from "../../server/account-health.mjs";
import { accountIssue, collectorText, staleCopyText } from "../account-issue";
import { accountsSurface } from "./accounts-surface";
import { clientText } from "./client-source";
import { sheetText } from "./sheet-source";

const src = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const DEAD = { consecutiveFailures: 1, lastError: "invalid_grant" };
const HERE = { email: "carol@example.net", orgId: "c42" };

describe("an account the collector cannot read", () => {
  it("says nothing red when the CLI says the user is signed in as it", () => {
    // The whole bug in one case. The row is genuinely quarantined and the user
    // genuinely has nothing to fix.
    const out = authTrouble(DEAD, {
      matches: true, isActive: true, identity: HERE, email: "carol@example.net",
    });
    expect(out?.kind).toBe("stale-copy");
    expect(out?.error).toBeNull();
  });

  it("keeps the badge when the signed-in account is a different one", () => {
    // A dead slot the user is NOT signed in as is a real expiry, and the badge
    // is the correct thing to show — this is the case #37 was written for.
    const out = authTrouble(DEAD, {
      matches: true, isActive: true, identity: HERE, email: "alice@example.net",
    });
    expect(out?.kind).toBe("auth");
    expect(out?.error).toBe("invalid_grant");
  });

  it("keeps the badge for an account that is not the active one", () => {
    // The CLI can only answer about the live credentials, which belong to the
    // active slot. It says nothing about any other row, so no other row may
    // borrow its answer.
    const out = authTrouble(DEAD, {
      matches: true, isActive: false, identity: HERE, email: "carol@example.net",
    });
    expect(out?.kind).toBe("auth");
  });

  it("keeps the badge when the CLI could not be asked at all", () => {
    // A subprocess that failed is not evidence of anything. Clearing a real
    // expiry because `claude auth status` timed out is the opposite mistake,
    // and the more dangerous one: it hides a failure the user must act on.
    for (const identity of [null, undefined]) {
      const out = authTrouble(DEAD, {
        matches: true, isActive: true, identity, email: "carol@example.net",
      });
      expect(out?.kind, String(identity)).toBe("auth");
    }
  });

  it("compares the addresses case-insensitively", () => {
    const out = authTrouble(DEAD, {
      matches: true, isActive: true,
      identity: { email: "Carol@Example.NET", orgId: "c42" },
      email: "carol@example.net",
    });
    expect(out?.kind).toBe("stale-copy");
  });

  it("says nothing at all about a healthy row", () => {
    expect(authTrouble({ consecutiveFailures: 0 }, {
      matches: true, isActive: true, identity: HERE, email: "carol@example.net",
    })).toBeNull();
    // And nothing about a row that belongs to a previous occupant of the slot.
    expect(authTrouble(DEAD, {
      matches: false, isActive: true, identity: HERE, email: "carol@example.net",
    })).toBeNull();
  });
});

describe("a collector that has simply stopped", () => {
  // THE CASE THE COUNTER CANNOT SEE. `consecutiveFailures` counts REJECTIONS,
  // and the failure on the machine that reported this was not one: `cswap list`
  // answered `usageStatus: keychain_unavailable` — claude-swap unable to OPEN
  // the credential rather than having it refused — for three accounts whose
  // counters all read zero, last collected 21 hours, 40 hours and 28 days ago.
  //
  // The cost was not a missing badge. `alive` is `trouble == null`, and that one
  // flag drives three things: what the panel says, whether LAN pairing may heal
  // the account, and what this deck PUBLISHES about it to every paired machine.
  // At `alive: true` the panel was silent, the heal never fired — syncAction
  // only heals a copy this deck calls dead — and the manifest advertised a
  // credential nobody here could read as one a peer could have.
  const QUIET = { consecutiveFailures: 0, lastError: null };
  const HOURS = 60 * 60_000;

  it("is trouble after half a day, whatever the counter says", () => {
    const out = authTrouble(QUIET, {
      matches: true, isActive: false, email: "bob@example.net",
      fetchedAt: 0, now: 21 * HOURS,
    });
    expect(out?.kind).toBe("stopped");
    // NOT an error. All that is known is the silence; the reason lives in
    // claude-swap and may be a dead login, a keychain it cannot open, or a
    // machine that was off. `invalid_grant` here would be inventing evidence.
    expect(out?.error).toBeNull();
  });

  it("leaves a cadence alone, including a laptop closed overnight", () => {
    for (const hours of [0, 1, 9, 11]) {
      expect(authTrouble(QUIET, {
        matches: true, isActive: false, email: "x@y", fetchedAt: 0, now: hours * HOURS,
      }), `${hours}h`).toBeNull();
    }
  });

  it("says nothing about an account nobody has ever collected", () => {
    // Usually one added a minute ago. The panel already has a word for it
    // ("never collected"), and calling a new account broken is a worse first
    // impression than saying nothing.
    expect(authTrouble(QUIET, {
      matches: true, isActive: false, email: "x@y", fetchedAt: null, now: 99 * HOURS,
    })).toBeNull();
  });

  it("still defers to the CLI for the active account", () => {
    // #721's rule survives: if the user is signed in as this account, a
    // collector that stopped is `stale-copy` — quiet, and no offer to sign them
    // in again — rather than a silence of unknown cause.
    const out = authTrouble(QUIET, {
      matches: true, isActive: true, identity: HERE, email: "carol@example.net",
      fetchedAt: 0, now: 21 * HOURS,
    });
    expect(out?.kind).toBe("stale-copy");
  });

  it("does not outrank a failure that was actually reported", () => {
    // A row with both an old fetch and a real rejection is the rejection: it
    // names a cause, and a cause beats a silence.
    const out = authTrouble({ consecutiveFailures: 1, lastError: "invalid_grant" }, {
      matches: true, isActive: false, email: "x@y", fetchedAt: 0, now: 21 * HOURS,
    });
    expect(out?.kind).toBe("auth");
    expect(out?.error).toBe("invalid_grant");
  });

  it("makes the account healable and stops it being advertised", () => {
    // `alive` follows the stored-copy state with collector verdicts taken
    // into account, so a genuine lost copy remains healable.
    const server = src("../../server/claude-accounts.mjs");
    expect(server).toContain("alive:    storedCopyAlive(!troubleLosesCopy(trouble), collector),");
    // A stopped collector and a stale copy still count against the copy; only
    // a read that failed for a reason that is not the login does not.
    expect(troubleLosesCopy({ kind: "stopped", error: null })).toBe(true);
    expect(troubleLosesCopy({ kind: "stale-copy", error: null })).toBe(true);
    expect(troubleLosesCopy({ kind: "auth", error: "invalid_grant" })).toBe(true);
    expect(troubleLosesCopy({ kind: "auth", error: "http-429" })).toBe(false);
    expect(troubleLosesCopy(null)).toBe(false);
    // Which copy wins is lan-copies.mjs's (re-exported by lan-sync.mjs).
    const lan = src("../../server/lan-copies.mjs");
    // A peer heals only what this deck calls dead …
    expect(lan).toContain("return mine.alive ? null : \"heal\";");
    // … and publishes only what it calls alive. A copy this process cannot
    // read is still alive; it goes out as `shareable: false`, so the peer
    // neither asks for it nor calls it broken.
    const rows = [
      { key: "dead@@o", email: "dead@x", alive: false },
      { key: "locked@@o", email: "locked@x", alive: true, readable: false },
    ];
    expect(manifestFor(rows, ["dead@@o", "locked@@o"])).toEqual([
      { key: "dead@@o", email: "dead@x", alive: false },
      { key: "locked@@o", email: "locked@x", alive: true, shareable: false },
    ]);
  });
});

describe("what the panel is allowed to offer", () => {
  const panel = src("../components/AccountsPanel.tsx");

  it("does not offer to sign the user in again while they are signed in", () => {
    // `sign in again` runs `claude auth login`, a full interactive re-login of
    // the account the user is mid-session in. It is gated on `fixable`, which
    // is reached only through `a.error` — so the server returning a null error
    // for this case is what withholds the button, and this pins that the button
    // has no other route to the screen.
    // The dialog has two openers and only one of them is a claim about an
    // account: the header's `+ Add`, which is the user deciding to add one, and
    // this row button, which is the deck telling them they must. `.ap-fix` is
    // no help either — the panel's retry button wears it too and signs nobody
    // in. So this pins the chain that leads to the row button specifically:
    // it renders only under `e.fixable`, which is reached only through
    // `a.error`, which authTrouble now returns null for in this case.
    //
    // THE OFFER IS ONE VALUE NOW: the `fix` accountIssue hands back, which it
    // hands back only for a login claude-swap rejected or never stored. The
    // popover a warning opens and the notice over the list both render it and
    // nothing else; the header's `+` is the third opener and the only one that
    // is the user deciding rather than the deck telling them.
    //
    // #721's harm cannot be reached: an account the CLI says the user is signed
    // in as is `staleCopy`, and that has no fix at all.
    expect(accountIssue({ error: null, stopped: false, staleCopy: true, repair: { state: "running" } }, 0)?.fix).toBeNull();
    expect(accountIssue({ error: "invalid_grant", stopped: false, staleCopy: false }, 0)?.fix).toBe("Sign in again");
    //
    // The popover is its own component now, so the chain is three links, each
    // asked of the file that holds it: the button renders only under
    // `issue.fix` and is the popover's one call to `onSignIn`, and the panel
    // hands it the dialog's opener and nothing else.
    //
    // CHANGED ON PURPOSE (user feedback): both open the dialog filled in with
    // the account's address, as the row's own Sign in does, so the server can
    // refuse a sign-in that comes back as somebody else.
    const popover = src("../components/AccountIssuePopover.tsx");
    expect(popover).toMatch(/\{issue\.fix && \(\s*<button type="button" className="btn primary" onClick=\{\(\) => \{ onClose\(true\); onSignIn\(\); \}\}/);
    expect((popover.match(/onSignIn\(\)/g) ?? []).length, "the popover signs in from somewhere other than its fix").toBe(1);
    expect(panel).toMatch(/<AccountIssuePopover[^>]*onSignIn=\{\(\) => signInAgain\(a\.email\)\}/);
    expect(panel).toMatch(/\{activeIssue\.fix && \(\s*<button type="button" className="ap-notice-fix" onClick=\{\(\) => signInAgain\(activeAcct\.email\)\}/);
    // The ⋯ menu's item is the third door onto the same fix, and stands on the
    // same verdict: the menu asks accountIssue for `fix` and draws the item
    // only under it.
    const menu = src("../components/AccountMenuPopover.tsx");
    expect(menu).toMatch(/const fix = onSignIn \? accountIssue\(a, nowSec, undefined, t\)\?\.fix \?\? null : null;/);
    expect(menu).toMatch(/\{fix && onSignIn && \(\s*<button type="button" role="menuitem" className="ap-menu-item"/);
    expect((menu.match(/onSignIn\(\)/g) ?? []).length, "the menu signs in outside its gated item").toBe(1);
    expect(panel).toMatch(/onSignIn=\{\(\) => \{ signInAgain\(a\.email\); closeMenu\(a\.num\); \}\}/);
    expect((accountsSurface().match(/signInAgain\(/g) ?? []).length, "the dialog is opened for an account from an ungated place").toBe(3);
    //
    // The fourth opener is a refused switch's remedy (#2184): the deck would
    // not put an expired login live and says so on the row pressed. That is a
    // claim about an account too, and it cannot be about the one the user is
    // signed in as: the server refuses only a switch to another account, the
    // refusal is drawn only for that answer, and the row offers the dialog
    // only under that refusal.
    expect(src("../../server/claude-accounts.mjs")).toMatch(/export async function expiredSwitchTarget[\s\S]*?if \(!t \|\| t\.active\) return null;/);
    expect(src("../expired-switch.ts")).toMatch(/if \(body\?\.reason !== LOGIN_EXPIRED\) return null;\s*return \{[^\n]*, signIn: true \};/);
    expect((accountsSurface().match(/signIn: true/g) ?? []).length, "a refusal offers the dialog from somewhere other than the expired login's").toBe(1);
    const row = src("../components/AccountRow.tsx");
    expect(row).toMatch(/\{refusal\.signIn && onSignIn && \(\s*<button type="button" className="ap-fix ap-failure-fix" onClick=\{\(\) => onSignIn\(a\.email\)\}/);
    // A visible recovery action is also allowed when the same issue.fix
    // verdict authorizes it. Stale-copy repair still produces no fix.
    expect(row).toMatch(/\{issue\.fix && onSignIn && \(\s*<button type="button" className="ap-sign-in"/);
    expect((row.match(/onSignIn\(/g) ?? []).length, "the row signs in outside a refusal or a gated fix").toBe(2);
    expect(panel).toMatch(/const signInAgain = \(email: string \| null\) => \{ setSignInAs\(email\); setAddOpen\(true\); \};/);
    expect(panel).toMatch(/<AccountRow[\s\S]*?onSignIn=\{signInAgain\}/);
    //
    // The fifth is the notice for a login claude-swap does not hold: Claude
    // Code is signed in as an account that is not in the list, and the add is
    // what ends that. It claims no login is broken, and it cannot be about an
    // account the user is signed in as: it renders only when no row is active,
    // which is exactly when the live login is in no row.
    //
    // CHANGED ON PURPOSE: the notice moved to UnlistedLoginNotice.tsx, so its
    // sentence can be drawn and read on its own (unlisted-login-notice.test.tsx).
    // The panel still renders it only under that condition and hands it the
    // plain add, and its one button is that add and nothing else.
    expect(panel).toMatch(/\{!activeAcct && data\.unlistedLogin && \(\s*<UnlistedLoginNotice email=\{data\.unlistedLogin\} onAdd=\{\(\) => setAddOpen\(true\)\} \/>/);
    const notice = src("../components/UnlistedLoginNotice.tsx");
    expect(notice).toMatch(/<button type="button" className="ap-notice-fix" onClick=\{onAdd\}/);
    expect((notice.match(/onClick=/g) ?? []).length, "the unlisted-login notice presses something other than the add").toBe(1);
    const openers = (accountsSurface().match(/setAddOpen\(true\)/g) ?? []).length;
    // CHANGED ON PURPOSE (V4's Figma): the "No accounts" state's Add account
    // button is the header's + by another door. CHANGED ON PURPOSE again (user
    // feedback): the issue popover and the notice now open it through
    // signInAgain, pinned above, which leaves four — signInAgain itself, the
    // header's +, the empty state's and the unlisted-login notice.
    //
    // CHANGED ON PURPOSE (empty roster): a roster that was read and holds no
    // account draws the same "No accounts" state, a fifth door onto the plain
    // add. It cannot be about an account the user is signed in as: it renders
    // only when the list is empty and no unlisted login is reported.
    expect(panel).toMatch(/\) : \(data\.accounts\?\.length \?\? 0\) === 0 && !data\.unlistedLogin \? \([\s\S]*?<AccountsEmptyState data=\{\{ reason: "no_accounts" \}\} onAdd=\{\(\) => setAddOpen\(true\)\} \/>/);
    expect(openers, "something opens the sign-in dialog outside the gated fixes and the header's +").toBe(5);
  });

  it("offers nothing for a silence it will not explain, and the fix when it will", () => {
    // This branch HAD no button, and the reasoning was right at the time: a
    // full interactive re-login under a sentence saying the deck would not
    // guess WAS the deck guessing. Then claude-swap started saying which of
    // three states it is, and two of them are fixed by exactly that.
    //
    // So the offer is gated on the verdict rather than on the branch.
    expect(collectorText("no_credentials")?.fix).toBe("sign in");
    expect(collectorText("relogin_required")?.fix).toBe("sign in again");
    // The one that must never offer it: nothing is wrong with the account, and
    // a sign-in here would have somebody replace a working login to repair a
    // deck that was started in the wrong place.
    expect(collectorText("keychain_unavailable")?.fix).toBeUndefined();
    // And no verdict at all is still no button.
    expect(collectorText(null)).toBeNull();
    expect(collectorText("something_new")?.fix).toBeUndefined();
    // The panel asks `fix` rather than deciding for itself.
    expect(clientText()).toContain("fix: v.fix ? sentence(v.fix) : null,");
    expect(accountIssue({ error: null, stopped: true, collector: null }, 0)?.fix).toBeNull();
    expect(accountIssue({ error: null, stopped: true, collector: "keychain_unavailable" }, 0)?.fix).toBeNull();
    expect(accountIssue({ error: null, stopped: true, collector: "no_credentials" }, 0)?.fix).toBe("Sign in");
    expect(accountIssue({ error: null, stopped: true, collector: "relogin_required" }, 0)?.fix).toBe("Sign in again");
  });

  it("does the repair itself, so there is nothing to press", () => {
    // The user pressed Refresh and nothing moved, which is correct and useless:
    // Refresh re-reads the store, and claude-swap had stopped attempting the
    // row. Re-capturing the credentials is what ends that, and there is one way
    // to do it — so `resume` was a button asking a person to confirm the only
    // answer there is. The server starts it now, and the row says how it went.
    expect(accountsSurface()).not.toMatch(/action: "recapture"/);
    expect(accountsSurface()).not.toMatch(/pressProps\("recapture"\)/);
    expect(clientText()).toMatch(/const s = staleCopyText\(a\.repair \?\? null, nowSec, t\);/);
  });

  it("says the quieter true thing instead", () => {
    expect(clientText()).toMatch(/if \(a\.staleCopy\) \{/);
    expect(accountIssue({ error: null, staleCopy: true, repair: { state: "running" } }, 0))
      .toMatchObject({ text: "Resuming…", tone: "quiet", fix: null, blocksSwitch: false });
    // And names the remedy that actually applies, rather than the one that
    // would log the user out of a working session.
    const running = staleCopyText({ state: "running" }, 0);
    expect(running.text).toBe("resuming…");
    expect(running.hint).toMatch(/re-capturing it from the login you already have/);
    expect(running.hint).toMatch(/No sign-in, no switch/);
  });

  it("says when an attempt did not take, and when the next one is", () => {
    const now = 1_000;
    const held = staleCopyText({ state: "failed", reason: null, retryAt: (now + 7 * 60) * 1000 }, now);
    expect(held.text).toBe("numbers paused");
    expect(held.hint).toMatch(/still cannot read it/);
    expect(held.hint).toMatch(/tries again in 7m/);
    const refused = staleCopyText({ state: "failed", reason: "add_failed", retryAt: (now + 30) * 1000 }, now);
    expect(refused.hint).toMatch(/did not work \(add_failed\)/);
    // Never "in 0m": a retry that is due any moment reads as a minute away.
    expect(refused.hint).toMatch(/tries again in 1m/);
  });

  it("promises nothing on a deck that is not repairing", () => {
    const none = staleCopyText(null, 0);
    expect(none.text).toBe("numbers paused");
    expect(none.hint).not.toMatch(/re-captur|tries again/);
  });
});

describe("the repair itself", () => {
  const adminSrc = src("../../server/cswap-admin.mjs");

  it("re-captures rather than logs anybody in", () => {
    // `cswap add` on an account already in the store is an idempotent
    // credential refresh — registerSignedIn says so in its own words. It
    // captures what is signed in right now, which for the active slot is this
    // account, with the working credentials the user already has.
    expect(adminSrc).toMatch(/export async function recaptureActive\(/);
    const body = adminSrc.slice(adminSrc.indexOf("export async function recaptureActive"));
    const fn = body.slice(0, body.indexOf("\nexport "));
    expect(fn).toMatch(/\["add"\]/);
    // Never these: they would sign the user out of the session they are in.
    expect(fn).not.toMatch(/auth", "login|startLogin|"switch"/);
  });

  it("takes the store lock, like every other mutation here", () => {
    const body = adminSrc.slice(adminSrc.indexOf("export async function recaptureActive"));
    expect(body.slice(0, 400)).toMatch(/withStoreLock/);
  });

  it("waits for the collection, so the press has something to show for itself", () => {
    // `cswap add` clears the strike instantly and the collection takes seconds.
    // Detached, that left a window where the badge was gone but the numbers were
    // twenty hours old and the row still said "due" — a press that looked like
    // it had done nothing, which is the complaint the button exists to answer.
    const body = adminSrc.slice(adminSrc.indexOf("export async function recaptureActive"));
    const fn = body.slice(0, body.indexOf("\nexport "));
    expect(fn).toMatch(/await run\(await cswapBin\(\), \["list"\]/);
    expect(fn, "a detached collection is the bug this replaced").not.toMatch(/runDetached/);
  });

  it("still succeeds when that collection does not, because the capture held", () => {
    // The credentials are captured either way and claude-swap's own schedule
    // will collect within minutes. Failing the press over a slow subprocess
    // would report a repair that did happen as one that did not.
    const body = adminSrc.slice(adminSrc.indexOf("export async function recaptureActive"));
    const fn = body.slice(0, body.indexOf("\nexport "));
    expect(fn).toMatch(/\.catch\(\(\) => null\)/);
    expect(fn).toMatch(/ok: true, email: before\.email, collected:/);
  });

  it("refuses when nobody is signed in, rather than capturing nothing", () => {
    const body = adminSrc.slice(adminSrc.indexOf("export async function recaptureActive"));
    expect(body.slice(0, 700)).toMatch(/not_signed_in/);
  });

  it("captures only the active slot's account, and the one it was asked for", () => {
    // `cswap add` takes whatever is signed in. Started by the deck with nobody
    // watching, a CLI signed in as another account would have had THAT account
    // refreshed — or added — in place of the row that was paused.
    const body = adminSrc.slice(adminSrc.indexOf("export async function recaptureActive"));
    const fn = body.slice(0, body.indexOf("\nexport "));
    expect(fn).toMatch(/export async function recaptureActive\(\{ expect = null \} = \{\}\)/);
    expect(fn).toMatch(/who !== activeEmail/);
    expect(fn.indexOf("not_active_account")).toBeGreaterThan(-1);
    expect(fn.indexOf("not_active_account")).toBeLessThan(fn.indexOf('["add"]'));
  });
});

describe("the repair runs itself", () => {
  const server = src("../../server/claude-accounts.mjs");
  const index = src("../../server/index.mjs");
  // Where startServer's hand-over lives — see wireStaleCopyRepair.
  const routes = src("../../server/account-routes.mjs");
  const MIN = 60_000;

  it("starts once, then waits, then tries again", () => {
    expect(autoRecaptureState(undefined, 0)).toEqual({ state: "start" });
    expect(autoRecaptureState({ at: 0, reason: null }, 0, { inFlight: true })).toEqual({ state: "running" });
    // Inside the window the row is still paused, so that attempt did not take.
    expect(autoRecaptureState({ at: 0, reason: "add_failed" }, 9 * MIN))
      .toEqual({ state: "failed", reason: "add_failed", retryAt: 10 * MIN });
    expect(autoRecaptureState({ at: 0, reason: null }, 9 * MIN))
      .toEqual({ state: "failed", reason: null, retryAt: 10 * MIN });
    expect(autoRecaptureState({ at: 0, reason: null }, 10 * MIN)).toEqual({ state: "start" });
  });

  it("is started by the read that finds a stale copy, and by nothing else", () => {
    expect(server).toContain('repair: trouble?.kind === "stale-copy" ? repairFor(');
    // The definition and that one call.
    expect(server.match(/repairFor\(/g) ?? []).toHaveLength(2);
  });

  it("is handed in by the server when it starts, never imported by the read", () => {
    // The read runs in dozens of tests against fixture stores, and none of
    // them may be able to reach `cswap add`.
    expect(server).not.toMatch(/import \{[^}]*autoRecapture[^}]*\} from/);
    // Inside startServer rather than at module scope, which every test that
    // imports index.mjs would evaluate. startServer calls wireStaleCopyRepair,
    // and the hand-over is inside that function — account-routes.mjs is
    // imported by index.mjs, so its module scope would be evaluated as well.
    const start = index.indexOf("export async function startServer(");
    expect(start).toBeGreaterThan(-1);
    expect(index.indexOf("wireStaleCopyRepair();", start)).toBeGreaterThan(start);
    const wire = routes.indexOf("export function wireStaleCopyRepair() {");
    expect(wire).toBeGreaterThan(-1);
    const end = routes.indexOf("\n}\n", wire);
    expect(end).toBeGreaterThan(wire);
    expect(routes.slice(wire, end)).toContain("repairStaleCopyWith(admin.autoRecapture)");
    // One hand-over, in that one function.
    expect(routes.split("repairStaleCopyWith(admin.autoRecapture)")).toHaveLength(2);
  });

  it("lets the next read say how the attempt went", () => {
    // Found by running the real server against a `cswap add` that fails: the
    // roster had cached the row as `running`, a forced read is floored at a
    // minute, and the panel said `resuming…` over a repair that had already
    // failed. The attempt drops the cache on its way out, success or not.
    const adminSrc = src("../../server/cswap-admin.mjs");
    const fn = adminSrc.slice(adminSrc.indexOf("export function autoRecapture("));
    expect(fn.slice(0, fn.indexOf("\n}\n")))
      .toMatch(/\.finally\(\(\) => \{ _autoRunning\.delete\(key\); invalidateClaudeAccountsCache\(\); \}\);/);
  });

  it("keeps one account's attempt from standing in for another's", () => {
    // Only the active account can be a stale copy, but the active account can
    // change: after an auto-switch the new one may pause while the old one's
    // attempt still waits on the store lock. A single in-flight flag drew the
    // new row as `running` with nothing running for it.
    const adminSrc = src("../../server/cswap-admin.mjs");
    expect(adminSrc).toMatch(/\{ inFlight: _autoRunning\.has\(key\) \}/);
    expect(adminSrc).not.toMatch(/_autoInFlight/);
  });
});

describe("what it costs to ask", () => {
  const server = src("../../server/claude-accounts.mjs");

  it("asks the CLI only when the store already claims trouble", () => {
    // A healthy machine must never spend a subprocess on this. The guard is the
    // active row's own failure count, which is already in hand.
    expect(server).toMatch(/\(activeRow\?\.consecutiveFailures \?\? 0\) > 0\s*\n\s*\? await currentIdentity\(\)/);
  });

  it("never lets that subprocess fail the whole read", () => {
    expect(server).toMatch(/currentIdentity\(\)\.catch\(\(\) => null\)/);
  });
});

describe("what claude-swap says, in its own words", () => {
  // `usage.json` records numbers and a failure COUNTER; `cswap list --json`
  // records a per-slot VERDICT, and the two answer different questions.
  // Measured at one instant, same account:
  //
  //   usage.json  ->  consecutiveFailures: 0, lastError: null
  //   cswap list  ->  usageStatus: "no_credentials"
  it("reads the verdicts out of claude-swap's own listing", () => {
    const out = readVerdicts(JSON.stringify({
      accounts: [
        { number: 1, email: "a@b", usageStatus: "no_credentials" },
        { number: 2, email: "c@d", usageStatus: "ok" },
        { number: 4, email: "e@f", usageStatus: "relogin_required" },
      ],
    }));
    expect(out).toEqual({ 1: "no_credentials", 2: "ok", 4: "relogin_required" });
  });

  it("treats a shape it does not know as no verdicts, never as a throw", () => {
    // Another tool's output, on a boot path. A version that changes its JSON
    // must cost the reason, not the deck.
    expect(readVerdicts("not json at all")).toEqual({});
    expect(readVerdicts("{}")).toEqual({});
    expect(readVerdicts(JSON.stringify({ accounts: "no" }))).toEqual({});
    expect(readVerdicts(JSON.stringify({ accounts: [{ number: "1", usageStatus: "ok" }] }))).toEqual({});
    expect(readVerdicts(JSON.stringify({ accounts: [{ number: 1 }] }))).toEqual({});
  });

  it("gives each state the sentence its remedy needs", () => {
    // Three states, three different things for a person to do. Until this
    // existed the panel collapsed all of them into one silence.
    expect(collectorText("no_credentials")?.text).toBe("no stored login");
    expect(collectorText("no_credentials")?.hint).toMatch(/paired deck/);
    expect(collectorText("relogin_required")?.text).toBe("login expired");
    expect(collectorText("relogin_required")?.hint).toMatch(/[Ss]igning in again/);
  });

  it("says a keychain failure is about the DECK, not the account", () => {
    // The one that would send a person to fix something that is not broken.
    // Measured on one machine, one command, one instant, two sessions:
    //
    //   from a background session  ->  keychain_unavailable, keychain_unavailable
    //   from the GUI session       ->  no_credentials,       relogin_required
    const v = collectorText("keychain_unavailable");
    expect(v?.text).toBe("keychain unreadable");
    expect(v?.hint).toMatch(/about the deck, not the account/);
    expect(v?.hint).toMatch(/background session/);
  });

  it("says nothing at all when there is no verdict yet", () => {
    // The first minutes of every boot, before the collector has been asked.
    expect(collectorText(null)).toBeNull();
    // And an unknown code is shown as a code rather than dressed as a sentence.
    expect(collectorText("something_new")?.text).toBe("something_new");
  });
});

describe("which half of the row is allowed to be loud", () => {
  const panel = src("../components/AccountsPanel.tsx");
  const css = sheetText();

  it("draws a broken account at the rank of the other faults, and a repairing one below them", () => {
    // `staleCopy` is quiet on purpose: #721 means the collector cannot read an
    // account the user IS signed in as — nothing to fix, and a warning would
    // send them to re-log in for a problem they do not have. A dead or missing
    // login is the opposite state: the account cannot be used from this deck.
    expect(accountIssue({ error: null, stopped: true, collector: "relogin_required" }, 0)?.tone).toBe("warn");
    expect(accountIssue({ error: null, stopped: true, collector: "no_credentials" }, 0)?.tone).toBe("warn");
    expect(accountIssue({ error: "invalid_grant" }, 0)?.tone).toBe("warn");
    // The keychain is not the account's fault and is still the reader's to fix.
    expect(accountIssue({ error: null, stopped: true, collector: "keychain_unavailable" }, 0)?.tone).toBe("warn");
    expect(accountIssue({ error: null, staleCopy: true }, 0)?.tone).toBe("quiet");
    expect(accountIssue({ error: null, stopped: true, collector: null }, 0)?.tone).toBe("quiet");
    expect(accountIssue({ error: "http-429" }, 0)?.tone).toBe("quiet");
    // And the ink is the tone's, from one rule.
    expect(css).toContain('.ap-issue[data-tone="warn"] { color: var(--warn); }');
  });

  it("does not offer a switch to a login that cannot be used", () => {
    expect(accountIssue({ error: "invalid_grant" }, 0)?.blocksSwitch).toBe(true);
    expect(accountIssue({ error: null, stopped: true, collector: "no_credentials" }, 0)?.blocksSwitch).toBe(true);
    expect(accountIssue({ error: null, stopped: true, collector: "keychain_unavailable" }, 0)?.blocksSwitch).toBe(false);
    expect(accountIssue({ error: "http-429" }, 0)?.blocksSwitch).toBe(false);
    expect(clientText()).toMatch(/\{!a\.active && !a\.disabled && !issue\?\.blocksSwitch && \(/);
  });

  it("stops painting the symptom when the cause is already on the row", () => {
    // An account that cannot be collected has numbers that are old BECAUSE of
    // that. Two ambers on one row gave the louder half to the consequence:
    // "no stored login" in the dimmest tone the panel has, beside "collected
    // 22h ago · due" in the warning one.
    // CHANGED ON PURPOSE (V4's Figma): an old reading is a state line of its
    // own, in the quiet ink, and it is drawn only when nothing is wrong with
    // the account; the open row's age is plain.
    expect(clientText()).toMatch(/\{!issue && !weekFull && a\.stale && state && \(\s*<p className="ap-issue-line" data-tone=\{state\.tone\}>/);
    expect(clientText()).toContain('a.stale ? { tone: "quiet", glyph: "info" }');
    expect(clientText()).not.toContain("ap-stale");
  });
});

describe("asking claude-swap about one account, now", () => {
  // The cached verdicts are up to ten minutes old, which is right for a label
  // and wrong for a decision that writes a credential: somebody who signed in
  // two minutes ago still reads as `no_credentials` there.
  const { verdictNow } = verdicts as {
    verdictNow: (email: string, org: string, o?: Record<string, unknown>) => Promise<string | null>;
  };
  const LIST = JSON.stringify({
    accounts: [
      { number: 2, email: "alice@example.net", organizationUuid: "bfaf", usageStatus: "ok" },
      { number: 5, email: "bob@example.net", organizationUuid: "d8a2", usageStatus: "no_credentials" },
    ],
  });
  const answering = (out: Record<string, unknown>) => ({
    runner: async () => out, bin: async () => "cswap",
  });

  it("matches on identity, not on a slot number", () => {
    // A number is a position in one machine's store; the caller is holding an
    // account. The same email under two organisations is two accounts.
    return Promise.all([
      expect(verdictNow("bob@example.net", "d8a2", answering({ ok: true, stdout: LIST })))
        .resolves.toBe("no_credentials"),
      expect(verdictNow("BOB@EXAMPLE.NET", "d8a2", answering({ ok: true, stdout: LIST })))
        .resolves.toBe("no_credentials"),
      expect(verdictNow("bob@example.net", "wrong-org", answering({ ok: true, stdout: LIST })))
        .resolves.toBeNull(),
    ]);
  });

  it("answers null rather than guessing, and null is not `no_credentials`", async () => {
    // No claude-swap, a refusal, an account it does not know. The one caller
    // treats null as "do not act", which is the safe direction: the forced
    // import happens only on a definite answer.
    await expect(verdictNow("x@y", "", answering({ ok: false }))).resolves.toBeNull();
    await expect(verdictNow("x@y", "", answering({ ok: true, stdout: "not json" }))).resolves.toBeNull();
    await expect(verdictNow("", "", answering({ ok: true, stdout: LIST }))).resolves.toBeNull();
    await expect(verdictNow("nobody@here", "", answering({ ok: true, stdout: LIST }))).resolves.toBeNull();
  });

  it("never throws on a path that is about to write a credential", async () => {
    const boom = { runner: async () => { throw new Error("no cswap"); }, bin: async () => "cswap" };
    await expect(verdictNow("x@y", "", boom)).resolves.toBeNull();
  });
});
