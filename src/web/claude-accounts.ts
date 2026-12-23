// What the deck's two account routes answer, as the accounts panel reads them:
// the roster from /api/claude-accounts and the auto-switch policy from
// /api/cswap-auto.
//
// Moved out of AccountsPanel.tsx unchanged, because the panel is no longer the
// only file that draws them — its rows are their own component — and a type the
// row and the panel both read belongs to neither of them.
import { type Repair } from "./account-issue";

export interface Lane {
  id: string;
  label: string;
  pct: number;
  resetAt: number | null;   // unix seconds
}

export interface Account {
  num: number;
  email: string | null;
  alias: string | null;
  org: string | null;
  /** The plan the provider reported for THIS account ("max-20x") and as the
   *  panel prints it ("Max 20x"); null when it never reported one. Absent on a
   *  deck older than the field. */
  plan?: string | null;
  planLabel?: string | null;
  /** The saved limit resets this account was last counted with, and when
   *  (#2818): groups in the Usage card's shape, `seenAt` in unix ms. Counted
   *  only while the account is in use, so another row's may be days old. Null
   *  when it has none, and absent on a deck older than the field. */
  resets?: { groups: unknown; seenAt: number } | null;
  active: boolean;
  disabled: boolean;
  lanes: Lane[];
  headroom: number | null;
  fetchedAt: number | null;  // unix ms
  nextAt: number | null;     // unix ms — claude-swap's next planned read
  /** The paired deck these numbers were read on, while this deck takes its
   *  readings instead of polling the account itself (#930). */
  sharedFrom?: string | null;
  stale: boolean;
  error: string | null;
  staleCopy?: boolean;
  /** How the deck's own re-capture of a `staleCopy` row is going. */
  repair?: Repair | null;
  stopped?: boolean;
  collector?: string | null;
  /** When claude-swap says this slot's stored login stops working, unix ms.
   *  Null or absent when it did not say (claude-swap older than 0.27.0). */
  loginExpiresAt?: number | null;
  /** The other half of an account's identity. A slot number is not one:
   *  claude-swap assigns them max+1 per store, so the account that is 4 here
   *  is 2 on another machine. LAN sync matches on this pair. */
  orgUuid?: string | null;
  /** Whether claude-swap's STORED COPY works on this machine — which is not
   *  the same question as whether the user is signed in (#721). The copy is
   *  what a share carries and what a peer's copy heals, so both kinds of
   *  trouble read as not alive. */
  alive?: boolean;
  /** "ccdeck_signin" when the deck's own `+ → Sign in` added this account;
   *  null for a share, Local network, or an account the deck found (#1893). */
  origin?: "ccdeck_signin" | null;
  /** The incident a deck-signed-in account is in once claude-swap has refused
   *  its login since that sign-in, or null. `key` and `since` name it; see
   *  account-origins.mjs. */
  reauth?: Reauth | null;
  /** What this account's organization last turned on for Claude Code's
   *  telemetry export, when the deck has seen its settings; null when it has
   *  not, which is unknown rather than off. See org-telemetry.mjs. */
  telemetry?: OrgTelemetry | null;
  /** When this login's ACCESS token expires, unix ms, and whether a refresh
   *  token exists to renew it (#1715). Never the login's own expiry, and never
   *  a token. Null or absent when unknown. */
  accessTokenExpiresAt?: number | null;
  refreshable?: boolean;
  /** When Claude last refused this account's login on this machine, unix ms,
   *  while nothing has shown it working since (login-refusal.mjs). Absent
   *  when it was not refused. */
  loginRefusedAt?: number | null;
  /** When this account's stored login reached its own end date
   *  (`loginExpiresAt`), unix ms, while nothing since has shown it working
   *  (login-refusal.mjs). Absent otherwise. */
  loginLapsedAt?: number | null;
  /** On the account in use: the oldest Claude Code on disk that is too old
   *  for the hook that reports a refused login, with its path (home as `~`).
   *  Absent when every install is new enough (login-refusal.mjs). */
  loginWatchOff?: { version: string; path: string } | null;
}

/** One organization's telemetry settings, as the deck last saw them. */
export interface OrgTelemetry {
  orgName: string | null;
  /** "content" when prompts, responses or tool data go with the export,
   *  "metrics" for usage data alone, "off" when the settings do not enable it. */
  level: "off" | "metrics" | "content";
  /** The content flags that are on, by their environment names. */
  content: string[];
  /** Where the export goes: scheme, host and port, never a path or a header. */
  destinations: string[];
  /** When the deck read these settings, unix ms. */
  seenAt: number;
}

/** One re-sign-in incident, as the roster names it (#1893). */
export interface Reauth {
  /** The account's identity, `email@@orgUuid` — the key LAN sync uses. */
  key: string;
  /** When the login was last known to work: the later of its last good read
   *  and its last sign-in here. Together with `key`, the incident's name. */
  since: number;
  /** Somebody answered this very incident with "Not now". */
  dismissed: boolean;
}

export interface AccountsData {
  ok: boolean;
  accounts?: Account[];
  activeNum?: number | null;
  /** The address Claude Code is signed in to when claude-swap holds no such
   *  account, so no row is active; null otherwise (claude-login.mjs). */
  unlistedLogin?: string | null;
  reason?: string;
  hint?: string;
  /** `cswap_refused` only: the version that answered, and what was asked for. */
  version?: string;
  want?: string | null;
  fetchedAt?: number;
}

export interface AutoTick {
  at: number;
  event: string;
  reason?: string | null;
  detail?: string | null;
  /** A slot; for Codex, whose accounts have none, a profile's id. */
  to?: number | string | null;
  /** Why it moved: the engine's "proactive"/"at-limit"/"failover", or the
   *  deck's own "home"/"weekly-reset". */
  trigger?: string | null;
}

/** Which account a tick moves to — kept by the deck (cswap-auto-choice.mjs). */
export interface AutoChoice {
  next: "room" | "weekly";
  home: { email: string; orgUuid: string | null } | null;
}

export interface AutoStatus {
  ok: boolean;
  enabled: boolean;
  external: boolean;          // the user runs their own `cswap auto` loop
  lastTick: AutoTick | null;
  settings: Record<string, { value: string | null; isDefault: boolean }>;
  /** Absent from a server older than the two rules. */
  choice?: AutoChoice;
  /** Codex only: the profiles held out of rotation. Claude's roster carries it
   *  per account, as `disabled`. */
  heldOut?: string[];
  /** Codex only: the home profile's id. Claude's home is `choice.home`, an
   *  email and an organization. */
  homeId?: string | null;
}
