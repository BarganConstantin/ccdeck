// Switching accounts from the tray menu, run rather than read.
//
// The menu is a template (desktop/tray-menu.mjs), the rows come from the page's
// own rules (src/web/tray-accounts.ts), and a click is handed to main.mjs, which
// asks the deck's routes. A real tray cannot be driven headless, so these pin
// each step: which rows, which one is ticked, which are greyed and why, that a
// moving percentage does not redraw the menu, and what a click calls.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
// @ts-expect-error — plain .mjs, no types
import { createMenuSwap, menuSignature } from "../../../desktop/tray-menu-swap.mjs";
// @ts-expect-error — plain .mjs, no types
import { trayMenuItems } from "../../../desktop/tray-menu.mjs";
import { coarse, switchFailureText, trayAccountRows } from "../tray-accounts";
import { LANGUAGES } from "../i18n/registry";
import { translate } from "../i18n/translate";
import type { Account } from "../claude-accounts";

type Item = { label?: string; type?: string; enabled?: boolean; checked?: boolean; submenu?: Item[]; click?: () => unknown };

const NOW_SEC = 1_790_550_000;
const deck = { pid: 1, port: 4317, token: "t", version: "4.16.0" };
const quiet = { icon: "idle", waiting: 0, running: 0, title: "ccdeck", blocked: [] as unknown[] };

function account(num: number, over: Partial<Account> = {}): Account {
  return {
    num, email: `a${num}@corp.com`, alias: null, org: null, active: false, disabled: false,
    lanes: [
      { id: "five_hour", label: "5h", pct: 23, resetAt: NOW_SEC + 3600 },
      { id: "seven_day", label: "7d", pct: 61, resetAt: NOW_SEC + 86400 },
      { id: "scoped-0", label: "Opus", pct: 99, resetAt: NOW_SEC + 86400 },
    ],
    headroom: 39, fetchedAt: NOW_SEC * 1000, nextAt: null, stale: false, error: null, ...over,
  } as Account;
}

const profile = (id: string, over: Record<string, unknown> = {}) => ({
  id, label: `Codex ${id}`, identityVersion: "v", active: false, signedInFilePresent: true, signedIn: true, authSource: "native", available: true, ...over,
});

function menu(accounts: unknown, on = actions()): Item[] {
  return trayMenuItems({
    now: NOW_SEC * 1000, snapshot: quiet, deck, starting: null, restarting: null, notifyOn: true,
    openAtLogin: false, appVersion: "4.16.0", update: { status: "idle" }, accounts,
  }, on);
}
function actions() {
  return {
    openWindow: vi.fn(), startDeck: vi.fn(), openInBrowser: vi.fn(), toggleNotifications: vi.fn(), switchAccount: vi.fn(),
    setOpenAtLogin: vi.fn(), restartToUpdate: vi.fn(), checkForUpdates: vi.fn(), restartDeck: vi.fn(), quit: vi.fn(),
  };
}
const submenuOf = (items: Item[]) => items.find(i => Array.isArray(i.submenu))?.submenu ?? [];

describe("the rows", () => {
  const claude = [account(1, { active: true }), account(2, { alias: "work" }), account(3, { error: "invalid_grant" }), account(4, { disabled: true })];
  const rows = trayAccountRows({ claude, locale: "en", nowSec: NOW_SEC });

  it("names each account, ticks the active one and says usage in tens", () => {
    expect(rows.claude.map(r => r.label)).toEqual([
      "a1@corp.com — 5h ~20% · 7d ~60%",
      "work — 5h ~20% · 7d ~60%",
      expect.stringMatching(/^a3@corp.com — /),
      "a4@corp.com — Held out",
    ]);
    expect(rows.claude.map(r => r.checked)).toEqual([true, false, false, false]);
    // A model-only window is not shown: two numbers are what fits a menu row.
    expect(rows.claude[0].label).not.toContain("Opus");
  });

  it("greys an account that cannot be switched to, with the panel's reason", () => {
    expect(rows.claude.map(r => r.enabled)).toEqual([true, true, false, false]);
    expect(rows.claude[2].label.length).toBeGreaterThan("a3@corp.com — ".length);
  });

  it("leaves out a window that has reset since it was read", () => {
    const lapsed = account(2, { lanes: [{ id: "five_hour", label: "5h", pct: 95, resetAt: NOW_SEC - 5 }, { id: "seven_day", label: "7d", pct: 40, resetAt: NOW_SEC + 9 }] });
    expect(trayAccountRows({ claude: [account(1, { active: true }), lapsed], locale: "en", nowSec: NOW_SEC }).claude[1].label).toBe("a2@corp.com — 7d ~40%");
  });

  it("has no rows for one account, or none", () => {
    expect(trayAccountRows({ claude: [account(1, { active: true })], locale: "en", nowSec: NOW_SEC }).claude).toEqual([]);
    expect(trayAccountRows({ claude: [], codex: [], locale: "en", nowSec: NOW_SEC })).toMatchObject({ claude: [], codex: [] });
    expect(trayAccountRows({ claude: null, codex: null, nowSec: NOW_SEC })).toMatchObject({ claude: [], codex: [] });
  });

  it("lists Codex profiles the same way, without the hidden one, and greys a signed-out one", () => {
    const codex = [profile("a", { active: true }), profile("b"), profile("c", { signedIn: false }), profile("h", { hidden: true })];
    const out = trayAccountRows({ codex, locale: "en", nowSec: NOW_SEC }).codex;
    expect(out.map(r => r.name)).toEqual(["Codex a", "Codex b", "Codex c"]);
    expect(out.map(r => r.checked)).toEqual([true, false, false]);
    expect(out.map(r => r.enabled)).toEqual([true, true, false]);
    expect(out[2].label).toMatch(/^Codex c — Not signed in/);
  });

  it("rounds to the nearest ten and never leaves 0 to 100", () => {
    expect([0, 4, 5, 23, 25, 99, 100, 140, -3].map(coarse)).toEqual(["~0%", "~0%", "~10%", "~20%", "~30%", "~100%", "~100%", "~100%", "~0%"]);
  });
});

describe("the menu", () => {
  const both = trayAccountRows({
    claude: [account(1, { active: true }), account(2)],
    codex: [profile("a"), profile("b", { active: true })],
    locale: "en", nowSec: NOW_SEC,
  });

  it("puts an Accounts submenu under the status line, before the first separator", () => {
    const items = menu(both);
    const at = items.findIndex(i => Array.isArray(i.submenu));
    expect(items[0].enabled).toBe(false);
    expect(at).toBeGreaterThan(0);
    expect(items.findIndex(i => i.type === "separator")).toBeGreaterThan(at);
    expect(items[at].label).toBe(both.title);
  });

  it("holds one radio per account, ticked on the active one, headed when there are two groups", () => {
    const sub = submenuOf(menu(both));
    expect(sub.map(i => i.type ?? "normal")).toEqual(["normal", "radio", "radio", "separator", "normal", "radio", "radio"]);
    expect(sub.filter(i => !i.type).map(i => [i.label, i.enabled])).toEqual([["Claude", false], ["Codex", false]]);
    expect(sub.filter(i => i.type === "radio").map(i => i.checked)).toEqual([true, false, false, true]);
  });

  it("has no headings for one group, and shows a greyed row greyed", () => {
    const only = trayAccountRows({ claude: [account(1, { active: true }), account(2, { error: "invalid_grant" })], locale: "en", nowSec: NOW_SEC });
    const sub = submenuOf(menu(only));
    expect(sub.map(i => i.type)).toEqual(["radio", "radio"]);
    expect(sub.map(i => i.enabled)).toEqual([true, false]);
  });

  it("is hidden with one account, with none, with no deck, and with no list yet", () => {
    const one = trayAccountRows({ claude: [account(1, { active: true })], codex: [profile("a")], locale: "en", nowSec: NOW_SEC });
    expect(submenuOf(menu(one))).toEqual([]);
    expect(submenuOf(menu(null))).toEqual([]);
    expect(submenuOf(menu(undefined))).toEqual([]);
    expect(submenuOf(trayMenuItems({
      now: 0, snapshot: quiet, deck: null, starting: null, restarting: null, notifyOn: null, openAtLogin: false,
      appVersion: "4.16.0", update: { status: "idle" }, accounts: both,
    }, actions()))).toEqual([]);
  });

  it("hands the pressed row to the switch", () => {
    const on = actions();
    const radios = submenuOf(menu(both, on)).filter(i => i.type === "radio");
    radios[1].click!();
    expect(on.switchAccount).toHaveBeenCalledWith(expect.objectContaining({ provider: "claude", id: 2, checked: false }));
    radios[3].click!();
    expect(on.switchAccount).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "codex", id: "b" }));
  });
});

describe("a menu that does not change under the pointer", () => {
  const sig = (claude: Account[]) =>
    menuSignature(menu(trayAccountRows({ claude, locale: "en", nowSec: NOW_SEC })));
  const pair = (pct: number) => [account(1, { active: true }), account(2, { lanes: [{ id: "five_hour", label: "5h", pct, resetAt: NOW_SEC + 60 }] })];

  it("says the same menu while usage moves inside one step", () => {
    expect(sig(pair(21))).toBe(sig(pair(24)));
    expect(sig(pair(21))).not.toBe(sig(pair(26)));
  });

  it("is not replaced by a redraw whose usage moved inside the step", () => {
    let claude = pair(21);
    const installed: unknown[] = [];
    const swap = createMenuSwap({
      build: () => menu(trayAccountRows({ claude, locale: "en", nowSec: NOW_SEC })),
      install: (tpl: unknown) => installed.push(tpl),
    });
    expect(swap.refresh()).toBe("installed");
    claude = pair(24);
    expect(swap.refresh()).toBe("unchanged");
    claude = pair(31);
    expect(swap.refresh()).toBe("installed");
    expect(installed).toHaveLength(2);
  });

  it("puts the marks back after a switch that did not take", () => {
    const claude = [account(1, { active: true }), account(2)];
    const on = actions();
    const installed: Item[][] = [];
    const swap = createMenuSwap({ build: () => menu(trayAccountRows({ claude, locale: "en", nowSec: NOW_SEC }), on), install: (tpl: Item[]) => installed.push(tpl) });
    swap.refresh();
    // Electron ticks the radio before calling click; the switch is refused and
    // the roster is the same, so only forgetting the signature redraws it.
    submenuOf(installed[0]).filter(i => i.type === "radio")[1].click!();
    expect(on.switchAccount).toHaveBeenCalledTimes(1);
    expect(swap.refresh()).toBe("installed");
  });
});

describe("a switch that did not take", () => {
  const say = (over: Record<string, unknown>) =>
    switchFailureText({ provider: "claude", name: "work", num: 2, locale: "en", outcome: { status: 400, body: { ok: false } }, ...over } as never);

  it("says nothing when it took", () => {
    expect(say({ outcome: { status: 200, body: { ok: true } } })).toBeNull();
    expect(say({ provider: "codex", outcome: { status: 200, body: { ok: true, live: { state: "applied" } } } })).toBeNull();
  });

  it("says an expired login by name, the gate's refusal, and an unreachable deck, as the panel does", () => {
    expect(say({ outcome: { status: 400, body: { ok: false, reason: "login_expired" } } })).toBe("work's login expired · sign in again to use it");
    expect(say({ outcome: { status: 401, body: null } })).toMatch(/did not accept the page/);
    expect(say({ outcome: { unreachable: true } })).toBe("server unreachable");
    expect(say({ outcome: { status: 400, body: { ok: false } } })).toBeTruthy();
  });

  it("says a Codex conflict, a refusal and a live app that did not follow", () => {
    const codex = (body: Record<string, unknown>, status = 400) => say({ provider: "codex", outcome: { status, body } });
    expect(codex({ ok: false, reason: "selection_conflict" }, 409)).toMatch(/Another change moved the default/);
    expect(codex({ ok: false, reason: "unknown_profile" })).toMatch(/did not go through/);
    expect(codex({ ok: true, live: { state: "failed", reason: "native_timeout" } }, 200)).toMatch(/took too long/);
  });
});

describe("in every language", () => {
  const sample = {
    claude: [account(1, { active: true }), account(2, { disabled: true }), account(3, { error: "invalid_grant" })],
    codex: [profile("a", { active: true }), profile("b", { signedIn: false })],
  };

  it("ships ten", () => {
    expect(LANGUAGES.map(l => l.code)).toHaveLength(10);
  });

  for (const lang of LANGUAGES) {
    it(`${lang.code}: the title, the held-out reason and the failures are that language's own`, () => {
      const t = (key: string) => translate(lang.code, lang.catalog, key);
      const rows = trayAccountRows({ ...sample, locale: lang.code, nowSec: NOW_SEC });
      expect(rows.title).toBe(t("board.rail.accounts"));
      expect(rows.claude[1].label).toContain(t("accounts.heldOut").charAt(0).toUpperCase() + t("accounts.heldOut").slice(1));
      expect(rows.claude[2].label.split(" — ")[1]).toBeTruthy();
      expect(rows.codex[1].label.split(" — ")[1]).toContain(t("codex.issue.notSignedIn").slice(0, 3));
      const failed = switchFailureText({ provider: "claude", name: "w", num: 2, locale: lang.code, outcome: { status: 400, body: { ok: false, reason: "login_expired" } } });
      expect(failed).toBe(translate(lang.code, lang.catalog, "accounts.expiredSwitch.text", { name: "w" }));
      expect(switchFailureText({ provider: "codex", name: "w", locale: lang.code, outcome: { unreachable: true } })).toBe(t("codex.panel.unreachable"));
      if (lang.code !== "en") expect(rows.title).not.toBe(translate("en", undefined, "board.rail.accounts"));
    });
  }

  it("follows the system's tag, and falls back to English", () => {
    expect(trayAccountRows({ ...sample, locale: "de-AT", nowSec: NOW_SEC }).title).toBe(translate("de", LANGUAGES.find(l => l.code === "de")!.catalog, "board.rail.accounts"));
    expect(trayAccountRows({ ...sample, locale: "xx", nowSec: NOW_SEC }).title).toBe("Accounts");
    expect(trayAccountRows({ ...sample, nowSec: NOW_SEC }).title).toBe("Accounts");
  });
});

describe("the app's side of a press", () => {
  const main = readFileSync(fileURLToPath(new URL("../../../desktop/main.mjs", import.meta.url)), "utf8");
  const vite = readFileSync(fileURLToPath(new URL("../../../desktop/vite.tray.config.mjs", import.meta.url)), "utf8");

  it("asks the deck's own routes, with the deck's token, and not a switch of its own", () => {
    expect(main).toContain('"/api/claude-accounts/switch", { method: "POST", body: { account: row.id }');
    expect(main).toContain('"/api/codex-profile-select", { method: "POST"');
    expect(main).toContain('deckJson(asked, "/api/claude-accounts"');
    expect(main).toContain('deckJson(asked, "/api/codex-profiles"');
    expect(main).toContain("switchAccount: row => switchAccount(row)");
    // A failure is a notification, in the words of the panel.
    expect(main).toMatch(/switchFailureText\([\s\S]*showNotification\(\{ title: row\.name/);
  });

  it("reads the lists on the ten-second tick, no oftener than every half minute, and bundles the rules", () => {
    expect(main).toContain("refreshAccounts().catch");
    expect(main).toContain("30_000");
    expect(vite).toContain('"tray-accounts"');
  });
});
