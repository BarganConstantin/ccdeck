import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const panel = readFileSync(new URL("../components/AccountsPanel.tsx", import.meta.url), "utf8");

describe("a read roster with no accounts", () => {
  it("shows the add-an-account state, not a blank column", () => {
    expect(panel).toMatch(/\(data\.accounts\?\.length \?\? 0\) === 0 && !data\.unlistedLogin \?\s*\(\s*(?:\/\/[^\n]*\n\s*)*<AccountsEmptyState data=\{\{ reason: "no_accounts" \}\} onAdd=/);
  });
});
