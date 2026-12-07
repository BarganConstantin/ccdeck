// WHAT THE ACCOUNTS PANEL SAYS ABOUT AN ACCESS TOKEN (#1715), as pure rules so
// the cases run in plain node. It is the ACCESS token that runs out: Claude Code
// renews it with the refresh token by itself, so nothing here ever says the
// login is dead. The server sends only the expiry time and whether a refresh
// token exists (claude-token-expiry.mjs), never a token.
import { clockTime, durationLabel } from "./i18n/format";
import type { TFunction } from "./i18n";

export interface TokenExpiryFields {
  /** The access token's expiry, unix ms; null or absent when unknown. */
  accessTokenExpiresAt?: number | null;
  /** A refresh token exists. Absent for a row whose source did not say. */
  refreshable?: boolean;
}

export type TokenExpiry =
  | { kind: "left"; at: number; secondsLeft: number }
  | { kind: "renews"; at: number }
  | { kind: "expired"; at: number };

/** The state of the token at `nowSec`, or null when its expiry is not known —
 *  never a guess. An expired token is "renews" only when a refresh token is
 *  known to exist; with none, or no word on it, it is plainly "expired". */
export function tokenExpiry(a: TokenExpiryFields, nowSec: number): TokenExpiry | null {
  const at = a.accessTokenExpiresAt;
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return null;
  const secondsLeft = Math.floor(at / 1000) - nowSec;
  if (secondsLeft > 0) return { kind: "left", at, secondsLeft };
  return a.refreshable === true ? { kind: "renews", at } : { kind: "expired", at };
}

/** The value and tooltip the detail line prints beside the key "Token". */
export function tokenWords(x: TokenExpiry, t: TFunction): { value: string; title: string } {
  const time = clockTime(x.at);
  if (x.kind === "left") {
    return {
      value: x.secondsLeft < 60 ? t("accounts.token.underMinute") : durationLabel(t, x.secondsLeft),
      title: t("accounts.token.expiresAt", { time }),
    };
  }
  return x.kind === "renews"
    ? { value: t("accounts.token.renews"), title: t("accounts.token.expiredRenews", { time }) }
    : { value: t("accounts.token.expired"), title: t("accounts.token.expiredAt", { time }) };
}
