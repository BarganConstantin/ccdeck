// An API-key install has no quota window, and the panel used to invent one.
//
// Every source in quota.mjs needs a Claude.ai OAuth credential: the claude-swap
// store, `claudeAiOauth` in the credentials file, and `claude --print /usage`,
// which prints windows only for a session signed in with one. An API-key,
// Bedrock or Vertex install has none — those are billed per token and have no
// five-hour window at all.
//
// What happened on such a machine: the CLI RAN, printed no quota lines, and the
// server read that as "genuine <1%", publishing ok:true with two zeroes. The
// panel drew two empty bars for a measurement nobody took. The other branch was
// no better: `QuotaData` had no `reason` field, so the server's own reason was
// dropped and every failure printed one sentence — "Run /usage in a claude
// session" — which on that machine is advice that cannot work.
//
// Codex has answered this properly all along, with `api_key_mode` as its own
// reason and its own sentence. This is the Claude half catching up.
import { describe, it, expect, afterAll } from "vitest";
import { en } from "../i18n/en";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { rmTempDir } from "./rm-temp-dir";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-quota-sub-"));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
mkdirSync(join(DIR, "claude"), { recursive: true });
afterAll(() => rmTempDir(DIR));

// @ts-expect-error — .mjs server module, no types
const { hasSubscriptionCredential, credentialsPath } = await import("../../server/quota-oauth.mjs");

// The Claude section, and the hint it prints, were lifted out of UsagePanel.tsx.
const panel = readFileSync(fileURLToPath(new URL("../components/QuotaSections.tsx", import.meta.url)), "utf8");
// The quota read, and the shape its route answers in, moved to use-quota.ts.
const quotaReads = readFileSync(fileURLToPath(new URL("../use-quota.ts", import.meta.url)), "utf8");
const server = readFileSync(fileURLToPath(new URL("../../server/quota.mjs", import.meta.url)), "utf8");
// One run of the CLI, and what it reports about itself, moved to quota-cli.mjs.
const cli = readFileSync(fileURLToPath(new URL("../../server/quota-cli.mjs", import.meta.url)), "utf8");

describe("whether this machine has a subscription to report on", () => {
  it("says no for Bedrock and for Vertex, whatever else is on disk", async () => {
    writeFileSync(credentialsPath(), JSON.stringify({ claudeAiOauth: { accessToken: "sk-live" } }));
    expect(await hasSubscriptionCredential({ CLAUDE_CODE_USE_BEDROCK: "1" })).toBe(false);
    expect(await hasSubscriptionCredential({ CLAUDE_CODE_USE_VERTEX: "1" })).toBe(false);
  });

  it("says yes when the OAuth block is there, even if the token has expired", async () => {
    // An expired subscription is still a subscription: the CLI will refresh it,
    // and "no quota to show" would be the wrong sentence for a machine that has
    // one. `readOAuthToken` deliberately answers the other question.
    writeFileSync(credentialsPath(), JSON.stringify({ claudeAiOauth: { accessToken: "sk-old", expiresAt: 1 } }));
    expect(await hasSubscriptionCredential({})).toBe(true);
    expect(await hasSubscriptionCredential({ ANTHROPIC_API_KEY: "sk-ant-key" })).toBe(true);
  });

  it("says no for an API key with no OAuth block beside it", async () => {
    writeFileSync(credentialsPath(), JSON.stringify({ somethingElse: true }));
    expect(await hasSubscriptionCredential({ ANTHROPIC_API_KEY: "sk-ant-key" })).toBe(false);
    expect(await hasSubscriptionCredential({ ANTHROPIC_AUTH_TOKEN: "tok" })).toBe(false);
  });

  it("says yes on a machine that is simply not signed in yet", async () => {
    // No credentials, no key: this deck has not been signed in, and "sign in"
    // is the right thing to say — which is the waiting branch, not this one.
    writeFileSync(credentialsPath(), "{}");
    expect(await hasSubscriptionCredential({})).toBe(true);
  });
});

describe("what the server publishes when the CLI prints no windows", () => {
  it("only calls it <1% on a machine that has a subscription", () => {
    expect(server).toContain("const subscribed = cliOk && cliRan ? await hasSubscriptionCredential() : false;");
    expect(server).toContain("const result = cliOk && cliRan && subscribed");
    expect(server).toContain('reason: cliOk && cliRan ? "no_subscription" : "cli_failed"');
  });

  it("and only when the run itself succeeded, not merely when its output was recognised", () => {
    // `cliOk` is a regex over stdout+stderr — it means "we recognised what came
    // back", and a CLI that printed its banner and THEN failed satisfies it.
    // Resting the <1% branch on it alone published {ok:true, 0%, 0%} for a run
    // that errored, while the deck logged `claude CLI failed` in the same
    // second. `cliRan` carries the exit status the parse deliberately ignores.
    expect(cli).toContain("return { cliOk, ran: r.ok, missing, rateLimited: !parsed && CLI_RATE_LIMITED.test(combined), parsed };");
    expect(server).toContain("cliRan = r.ran || cliRan;");
    // And the gate is on the FALLBACK only: the parse above still keeps its
    // output on a non-zero exit, because the quota lines can be printed and the
    // exit still be non-zero. quota-quiet-failure.test.ts drives both halves.
    expect(cli).toContain("const combined = r.stdout + \"\\n\" + r.stderr;");
  });
});

describe("what the panel says about it", () => {
  it("carries the reason it used to drop on the floor", () => {
    expect(quotaReads).toMatch(/reason\?: string;/);
    // CHANGED ON PURPOSE (owner, 2026-11-11): the reason is the info mark's hint
    // beside the line, still in the page for a screen reader and a touch screen.
    expect(panel).toContain("why={claudeQuotaHint(t, quota.reason, quota.retryAt)}");
    expect(panel).toContain('<span className="up-quota-hint" id={whyId}>{why}</span>');
  });

  it("does not tell an API-key install to run /usage", () => {
    // The sentence is still there for the case it fits — a subscription install
    // whose CLI has not printed the lines yet — and no longer for the one it
    // does not.
    expect(panel).toContain('t("usage.quota.hint.runUsage")');
    // No "then click ↻" (owner, 2026-11-11): the foot's Refresh is the one retry.
    expect(en["usage.quota.hint.runUsage"]).toBe("Run /usage in a Claude session.");
    const hint = panel.slice(panel.indexOf("function claudeQuotaHint"), panel.indexOf("function codexHint"));
    expect(hint).toContain('case "no_subscription":');
    expect(hint).toContain('t("usage.quota.hint.noSubscription")');
    expect(en["usage.quota.hint.noSubscription"]).toMatch(/billed per token and has no session window/);
    expect(hint).toContain('case "rate_limited":');
    expect(hint).toContain('case "waiting":');
  });

  it("changes the headline too, because 'unavailable' implies a retry", () => {
    expect(panel).toContain('headline={quota.reason === "no_subscription" ? t("usage.quota.none")\n            : quota.reason === "blocked" ? t("usage.quota.blocked")\n            : quota.reason === "paused" ? pausedLabel(t, quota.retryAt) : t("usage.quota.unavailable")}');
  });
});
