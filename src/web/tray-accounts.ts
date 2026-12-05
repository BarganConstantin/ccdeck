// The accounts the tray menu switches between, in the words the Accounts panel
// uses for the same rows.
//
// The tray's menu is built in the desktop app's main process (desktop/
// tray-menu.mjs), which knows no React and no catalogs. This file is bundled
// into dist/lib by vite.tray.config.mjs, like the board the icon counts with,
// and does the part that needs the page's own rules: which accounts can be
// switched to, what is said of one that cannot (account-issue.ts, the same
// text the panel's fold gives), and what is said when a switch fails.
//
// Pure: rosters in, rows out. The desktop reads the rosters from the deck
// (GET /api/claude-accounts, GET /api/codex-profiles) and sends the switch
// through the deck's own routes, so none of the switching rules live there.
import { accountIssue, sentence } from "./account-issue";
import { explainCommandFailure } from "./admin-failure";
import { type Account } from "./claude-accounts";
import { type CodexProfile, codexIssue } from "./codex-accounts";
import { expiredSwitch } from "./expired-switch";
import { detectLanguage } from "./i18n/detect";
import { LANGUAGES } from "./i18n/registry";
import { translate } from "./i18n/translate";
import type { MessageKey } from "./i18n";
import { lapsed } from "./lane-view";

/** Usage is said in steps of this many percent, so a menu that is open, or
 *  drawn again every ten seconds, does not change under the pointer for a
 *  reading that moved a point (desktop/tray-menu-swap.mjs). */
export const COARSE_STEP = 10;

/** The lanes the tray shows: the two windows every account has. */
const SHOWN_LANES = ["five_hour", "seven_day"];

export interface TrayAccountRow {
  /** What the switch is asked for: a Claude slot number, a Codex profile id. */
  id: number | string;
  provider: "claude" | "codex";
  /** The name the notification of a failed switch gives it. */
  name: string;
  label: string;
  checked: boolean;
  enabled: boolean;
}

export interface TrayAccountGroups {
  /** The submenu's own name. */
  title: string;
  claude: TrayAccountRow[];
  codex: TrayAccountRow[];
}

function translator(locale: string | undefined) {
  const code = detectLanguage(locale ? [locale] : []);
  const catalog = LANGUAGES.find(l => l.code === code)?.catalog;
  return (key: MessageKey, vars?: Record<string, string | number>) => translate(code, catalog, key, vars);
}

/** A percentage in steps of COARSE_STEP, with a mark that it is rounded. */
export function coarse(pct: number): string {
  const step = Math.round(Math.min(100, Math.max(0, pct)) / COARSE_STEP) * COARSE_STEP;
  return `~${step}%`;
}

/** "5h ~20% · 7d ~60%": the windows whose reading still holds. */
function usageText(a: Account, nowSec: number): string {
  return a.lanes
    .filter(l => SHOWN_LANES.includes(l.id) && !lapsed(l, nowSec))
    .map(l => `${l.label} ${coarse(l.pct)}`)
    .join(" · ");
}

const claudeName = (a: Account, t: ReturnType<typeof translator>) => a.alias ?? a.email ?? t("accounts.accountNLower", { n: a.num });

/**
 * The rows of both groups. A group with fewer than two accounts is empty: with
 * one account there is nothing to switch to, and the menu has no row for it.
 *
 * @param o.claude  GET /api/claude-accounts `accounts`
 * @param o.codex   GET /api/codex-profiles `profiles`
 * @param o.locale  the app's language tag (Electron's app.getLocale())
 * @param o.nowSec  unix seconds
 */
export function trayAccountRows({ claude, codex, locale, nowSec }: {
  claude?: readonly Account[] | null;
  codex?: readonly CodexProfile[] | null;
  locale?: string;
  nowSec: number;
}): TrayAccountGroups {
  const t = translator(locale);
  const claudeRows: TrayAccountRow[] = (claude ?? []).map(a => {
    const issue = accountIssue(a, nowSec, undefined, t);
    // The fold's own rule (account-fold.ts peersOf): held out of rotation, or a
    // login only a sign-in brings back. The active account is where it is.
    const why = a.disabled ? t("accounts.heldOut") : issue?.blocksSwitch ? issue.text : null;
    const name = claudeName(a, t);
    const usage = usageText(a, nowSec);
    const detail = why ? sentence(why) : usage;
    return {
      id: a.num, provider: "claude" as const, name,
      label: detail ? `${name} — ${detail}` : name,
      checked: a.active === true,
      enabled: a.active === true || !why,
    };
  });
  const roster = (codex ?? []).filter(p => !p.hidden);
  const codexRows: TrayAccountRow[] = roster.map(p => {
    const issue = codexIssue(p, null, roster, t);
    const why = issue?.blocksSwitch ? issue.text : null;
    return {
      id: p.id, provider: "codex" as const, name: p.label,
      label: why ? `${p.label} — ${sentence(why)}` : p.label,
      checked: p.active === true,
      enabled: p.active === true || !why,
    };
  });
  return {
    title: t("board.rail.accounts"),
    claude: claudeRows.length > 1 ? claudeRows : [],
    codex: codexRows.length > 1 ? codexRows : [],
  };
}

/** What the deck answered to a switch, or that it did not answer. */
export type SwitchOutcome =
  | { unreachable: true }
  | { status: number; body: { ok?: boolean; reason?: string; live?: { state?: string; reason?: string } } | null };

/**
 * The sentence for a switch that did not take, the panel's own: the expired
 * login by name, the gate's refusal, a conflict. Null when it took.
 */
export function switchFailureText({ provider, outcome, name, num, locale }: {
  provider: "claude" | "codex";
  outcome: SwitchOutcome;
  name: string;
  num?: number;
  locale?: string;
}): string | null {
  const t = translator(locale);
  if ("unreachable" in outcome) return t(provider === "claude" ? "accounts.net.unreachable" : "codex.panel.unreachable");
  const { status, body } = outcome;
  if (provider === "claude") {
    if (body?.ok && status < 400) return null;
    const expired = expiredSwitch(body, name, num ?? 0, t);
    if (expired) return expired.text;
    return explainCommandFailure(body, t("accounts.net.switchFailed"), status, t);
  }
  if (body?.ok === true && status < 400) {
    // The default is saved but the open Codex app did not follow: the panel says so.
    if (body.live?.state !== "failed") return null;
    return t(body.live.reason === "native_timeout" ? "codex.panel.liveSwitchTimeout"
      : body.live.reason === "credential_file_unsafe" ? "codex.panel.liveSwitchPrivateLogin" : "codex.panel.liveSwitchFailed");
  }
  const conflict = ["selection_conflict", "operation_conflict", "selection_busy"].includes(body?.reason ?? "");
  return t(conflict ? "codex.panel.switchConflict" : "codex.panel.switchFailed");
}
