// Before a saved login stops working, the row says so. claude-swap reports the
// date as `loginExpiresAt` in `cswap list --json` (0.27.0 and later) and shows
// its own `re-login in …` notice in the last 7 days. Here the row says it in
// days, then in hours, in the warning style the expired state uses, with the
// same sign-in as its action. A login that is further off, or that claude-swap
// gave no date for, says nothing; an expired one keeps its own words.
import { describe, expect, it } from "vitest";

import { accountIssue, LOGIN_WARN_WITHIN_SEC } from "../account-issue";

const NOW_SEC = 1_790_000_000;
const HOUR = 3600;
const DAY = 86400;
const ends = (afterSec: number) => (NOW_SEC + afterSec) * 1000;

describe("the early warning before a login stops working", () => {
  it("says nothing when claude-swap gave no date", () => {
    expect(accountIssue({ error: null }, NOW_SEC)).toBeNull();
    expect(accountIssue({ error: null, loginExpiresAt: null }, NOW_SEC)).toBeNull();
  });

  it("warns inside the 7-day window and says nothing past it", () => {
    expect(LOGIN_WARN_WITHIN_SEC).toBe(7 * DAY);
    expect(accountIssue({ error: null, loginExpiresAt: ends(8 * DAY) }, NOW_SEC)).toBeNull();
    expect(accountIssue({ error: null, loginExpiresAt: ends(6 * DAY) }, NOW_SEC)).not.toBeNull();
  });

  it("names the whole days left when it is a few days away, with the sign-in as the action", () => {
    const i = accountIssue({ error: null, loginExpiresAt: ends(4 * DAY + 5 * HOUR) }, NOW_SEC)!;
    expect(i.text).toBe("Log in again within 4 days");
    expect(i.tone).toBe("warn");
    expect(i.fix).toBe("Sign in again");
    expect(i.blocksSwitch).toBe(false);
    expect(i.kind).toBe("soon");
  });

  it("uses the singular for one day", () => {
    expect(accountIssue({ error: null, loginExpiresAt: ends(DAY + HOUR) }, NOW_SEC)!.text).toBe("Log in again within 1 day");
  });

  it("names hours below a day, and never less than one", () => {
    expect(accountIssue({ error: null, loginExpiresAt: ends(3 * HOUR + 600) }, NOW_SEC)!.text).toBe("Log in again within 3 hours");
    expect(accountIssue({ error: null, loginExpiresAt: ends(20 * 60) }, NOW_SEC)!.text).toBe("Log in again within 1 hour");
  });

  it("leaves an expired login to today's words", () => {
    expect(accountIssue({ error: null, loginExpiresAt: ends(-HOUR) }, NOW_SEC)).toBeNull();
    const dead = accountIssue({ error: null, stopped: true, collector: "relogin_required", loginExpiresAt: ends(-HOUR) }, NOW_SEC)!;
    expect(dead.text).toBe("Login expired");
    expect(dead.blocksSwitch).toBe(true);
    const refused = accountIssue({ error: "invalid_grant", loginExpiresAt: ends(2 * DAY) }, NOW_SEC)!;
    expect(refused.text).toBe("Login expired");
  });
});
