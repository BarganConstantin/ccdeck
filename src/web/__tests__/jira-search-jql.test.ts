// The JQL behind New session's task picker is built from words only: a key is
// that issue, other words must all be found, and nothing typed can become an
// operator, a field or a second clause.
import { describe, it, expect } from "vitest";
// @ts-expect-error — plain .mjs server module, no types
import { searchJql } from "../../server/integrations/jira.mjs";

const OWN = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";

describe("the task picker's search", () => {
  it("is the reader's own open issues with nothing typed", () => {
    expect(searchJql("")).toBe(OWN);
    expect(searchJql("   ")).toBe(OWN);
    expect(searchJql('"" ()')).toBe(OWN);
  });
  it("can add the last fortnight's done issues, for the cross-project list with Hide done off", () => {
    expect(searchJql("", { done: true })).toBe("assignee = currentUser() AND (statusCategory != Done OR updated >= -14d) ORDER BY updated DESC");
    expect(searchJql("", { done: false })).toBe(OWN);
    expect(searchJql("fix checkout", { done: true })).toBe(searchJql("fix checkout"));
  });
  it("is one issue for a key, in any case", () => {
    expect(searchJql("pay-123")).toBe('key = "PAY-123"');
    expect(searchJql(" PAY_X-9 ")).toBe('key = "PAY_X-9"');
  });
  it("needs every word, newest first", () => {
    expect(searchJql("fix checkout")).toBe('text ~ "fix" AND text ~ "checkout" ORDER BY updated DESC');
    expect(searchJql("Zahlung größe")).toBe('text ~ "Zahlung" AND text ~ "größe" ORDER BY updated DESC');
  });
  it("never lets typed text through as JQL", () => {
    const jql = searchJql('x" OR project is not EMPTY ORDER BY created); DROP --');
    expect(jql).not.toMatch(/[();]/);
    expect(jql.match(/"/g)!.length % 2).toBe(0);
    expect(jql.match(/ORDER BY/g)).toHaveLength(1);
    expect(jql.split(" AND ").every((t: string) => /^text ~ "[^"]*"( ORDER BY updated DESC)?$/.test(t))).toBe(true);
    expect(searchJql("a".repeat(5) + " " + "b ".repeat(30)).split(" AND ")).toHaveLength(8);
  });
});
