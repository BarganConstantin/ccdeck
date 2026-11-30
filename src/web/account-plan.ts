// What the plan tag after an account's name says, and what tells two accounts
// at one address apart.
//
// The plan is the provider's word for THAT account (`planLabel` on its roster
// row, from account-plans.mjs), never the live account's; an account the
// provider has not reported one for says so, in words, rather than nothing.
//
// Two accounts at one address (claude-swap keys an account on address plus
// organization) often differ in plan, and then the plan is the difference. When
// they do not, the tag adds the first verified detail that does: the
// organization's name, then the slot. An alias needs no help, it is the name.
import type { Account } from "./claude-accounts";
import type { TFunction } from "./i18n";

export interface PlanTag {
  /** The plan, or its fallback. */
  plan: string;
  /** What tells this account from another at the same address and plan. */
  detail: string | null;
}

const addressOf = (a: Account) => (a.email ?? "").trim().toLowerCase();
const same = (x: string | null | undefined, y: string | null | undefined) =>
  (x ?? "").trim().toLowerCase() === (y ?? "").trim().toLowerCase();

export function planTag(a: Account, roster: readonly Account[], t: TFunction): PlanTag {
  const plan = a.planLabel || t("accounts.row.planUnknown");
  const address = addressOf(a);
  const twins = address
    ? roster.filter(o => o.num !== a.num && addressOf(o) === address && same(o.planLabel, a.planLabel))
    : [];
  if (twins.length === 0) return { plan, detail: null };
  if (a.alias && twins.every(o => !same(o.alias, a.alias))) return { plan, detail: null };
  const org = a.org?.trim();
  if (org && twins.every(o => !same(o.org, org))) return { plan, detail: org };
  return { plan, detail: t("accounts.row.slotTitle", { n: a.num }) };
}
