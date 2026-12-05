// The usage report (src/server/usage-report.mjs): the Markdown a person pastes
// into an agent to ask where the tokens go.
//
// Pinned, in the order it can go wrong: the sums are ccusage's and the days and
// models add up to them; every table is in the order that answers its
// question; and nothing private gets in — no prompt text, no path, no email,
// no key — whatever a row happens to carry.
import { describe, it, expect } from "vitest";
// @ts-expect-error — plain .mjs module, no types
import { parseArgs } from "../../server/args.mjs";
import {
  buildUsageReport, fmtDuration, fmtTokens, fmtUsd, projectName, reportDays, scrub, TOP_SESSIONS, UNKNOWN_PROJECT,
} from "../../server/usage-report.mjs";

const HOME = "/home/ana";
const NOW = Date.parse("2026-12-05T12:00:00Z");

const model = (modelName: string, cost: number, input: number, output: number, cacheRead: number, cacheCreationTokens: number, extra = {}) =>
  ({ modelName, cost, inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheCreationTokens, ...extra });
const day = (period: string, breakdowns: ReturnType<typeof model>[]) => ({
  period,
  totalCost: breakdowns.reduce((n, b) => n + b.cost, 0),
  inputTokens: breakdowns.reduce((n, b) => n + b.inputTokens, 0),
  outputTokens: breakdowns.reduce((n, b) => n + b.outputTokens, 0),
  cacheReadTokens: breakdowns.reduce((n, b) => n + b.cacheReadTokens, 0),
  cacheCreationTokens: breakdowns.reduce((n, b) => n + b.cacheCreationTokens, 0),
  modelBreakdowns: breakdowns,
});
const ID = (n: number) => `${String(n).padStart(8, "0")}-1111-2222-3333-444444444444`;

const RANGE = {
  ok: true,
  days: [
    // Out of order on purpose: the table is by date.
    day("2026-12-04", [model("claude-opus-5", 10, 1000, 2000, 500_000, 40_000), model("claude-haiku-5", 0.5, 100, 200, 10_000, 0)]),
    day("2026-12-03", [model("claude-opus-5", 5, 500, 1000, 250_000, 20_000)]),
  ],
  totals: { inputTokens: 1600, outputTokens: 3200, cacheReadTokens: 760_000, cacheCreationTokens: 60_000, totalCost: 15.5, totalTokens: 824_800 },
  sessions: [
    { period: ID(1), agent: "claude", totalCost: 2, totalTokens: 200_000, modelsUsed: ["claude-opus-5"], metadata: { lastActivity: "2026-12-04T10:00:00Z" },
      // Fields that must never travel, whatever shape a newer ccusage gives a row.
      prompt: "SECRET PROMPT TEXT", cwd: "/home/ana/clients/acme-shop/api", email: "ana@example.com" },
    { period: ID(2), agent: "claude", totalCost: 9, totalTokens: 500_000, modelsUsed: ["claude-opus-5"], metadata: { lastActivity: "2026-12-04T09:30:00Z" } },
    { period: ID(3), agent: "claude", totalCost: 3, totalTokens: 90_000, modelsUsed: ["claude-opus-5", "claude-haiku-5"], metadata: {} },
    { period: `2026/12/03/rollout-2026-12-03T08-00-00-${ID(4)}`, agent: "codex", totalCost: 1.5, totalTokens: 50_000, modelsUsed: ["gpt-6"], metadata: { lastActivity: "2026-12-03T09:00:00Z" } },
  ],
};

const SESSIONS = [
  { id: ID(1), provider: "claude", cwd: "/home/ana/clients/acme-shop/api", startedAt: Date.parse("2026-12-04T08:00:00Z"), lastEventAt: Date.parse("2026-12-04T10:00:00Z"),
    name: "SECRET SESSION NAME", waiting: { message: "SECRET QUESTION" } },
  { id: ID(2), provider: "claude", cwd: "/home/ana/clients/acme-shop/api", startedAt: Date.parse("2026-12-04T09:00:00Z"), lastEventAt: Date.parse("2026-12-04T09:30:00Z") },
  { id: ID(4), provider: "codex", cwd: "/home/ana", startedAt: Date.parse("2026-12-03T08:00:00Z"), lastEventAt: Date.parse("2026-12-03T08:30:00Z") },
];

const ACCOUNTS = [
  { num: 1, email: "ana@example.com", alias: "ana-work", org: "Acme Corp", active: true,
    lanes: [{ id: "five_hour", label: "5h", pct: 42, resetAt: NOW / 1000 + 4320 }, { id: "seven_day", label: "7d", pct: 80, resetAt: NOW / 1000 + 86_400 * 2 }] },
  { num: 2, email: "second@example.com", alias: null, lanes: [{ id: "five_hour", label: "5h", pct: 5, resetAt: null }], stale: true },
  { num: 3, email: "off@example.com", disabled: true, lanes: [{ id: "five_hour", label: "5h", pct: 99 }] },
];

const report = (over: Record<string, unknown> = {}) =>
  buildUsageReport({ range: RANGE, days: 7, now: NOW, version: "4.17.0", home: HOME, sessions: SESSIONS, accounts: ACCOUNTS, ...over }) as string;
/** The session column of the top-sessions table, in row order. */
const topIds = (md: string) => section(md, "Top 10 sessions by cost").split("\n")
  .filter(l => /^\| .* \| \d{8} \| /.test(l)).map(l => l.split(" | ")[2]);
const section = (md: string, title: string) => {
  const from = md.indexOf(`## ${title}`);
  expect(from, title).toBeGreaterThan(-1);
  const next = md.indexOf("\n## ", from + 1);
  return md.slice(from, next === -1 ? undefined : next);
};

describe("what the report says", () => {
  it("opens with the period, the version and the clock it was made on", () => {
    const md = report();
    expect(md.split("\n")[0]).toBe("# ccdeck usage report");
    expect(md).toContain("Period: last 7 days (2026-12-03 to 2026-12-04) | ccdeck 4.17.0 | generated 2026-12-05 12:00 UTC");
  });

  it("totals are ccusage's own, and the day and model rows add up to them", () => {
    const md = report();
    expect(section(md, "Totals")).toContain("| 1.6k | 3.2k | 760.0k | 60.0k | $15.50 |");
    // The days sum to the total's cost: 10.5 + 5.
    const perDay = section(md, "Per day");
    expect(perDay).toContain("| 2026-12-03 | 500 | 1.0k | 250.0k | 20.0k | $5.00 |");
    expect(perDay).toContain("| 2026-12-04 | 1.1k | 2.2k | 510.0k | 40.0k | $10.50 |");
    // Models fold across days: Opus is 10 + 5, once.
    const perModel = section(md, "Per model");
    expect(perModel).toContain("| claude-opus-5 | 1.5k | 3.0k | 750.0k | 60.0k | $15.00 |");
    expect(perModel).toContain("| claude-haiku-5 | 100 | 200 | 10.0k | 0 | $0.50 |");
  });

  it("falls back to the days when the answer has no totals block", () => {
    const md = report({ range: { ...RANGE, totals: null } });
    expect(section(md, "Totals")).toContain("| 1.6k | 3.2k | 760.0k | 60.0k | $15.50 |");
  });

  it("orders each table by what its question asks: days by date, the rest by cost", () => {
    const md = report();
    const days = [...section(md, "Per day").matchAll(/^\| (2026-\d\d-\d\d) /gm)].map(m => m[1]);
    expect(days).toEqual(["2026-12-03", "2026-12-04"]);
    const models = [...section(md, "Per model").matchAll(/^\| (claude-\S+) /gm)].map(m => m[1]);
    expect(models).toEqual(["claude-opus-5", "claude-haiku-5"]);
    const top = topIds(md);
    expect(top).toEqual(["00000002", "00000003", "00000001", "00000004"]);
  });

  it("files sessions under their project's folder name and the rest under one label", () => {
    const perProject = section(report(), "Per project");
    expect(perProject).toContain("| api | 2 | 700.0k | $11.00 |");
    expect(perProject).toContain("| ~ | 1 | 50.0k | $1.50 |");
    expect(perProject).toContain(`| ${UNKNOWN_PROJECT} | 1 | 90.0k | $3.00 |`);
    // Most expensive project first.
    expect(perProject.indexOf("| api |")).toBeLessThan(perProject.indexOf(`| ${UNKNOWN_PROJECT} |`));
    expect(perProject.indexOf(`| ${UNKNOWN_PROJECT} |`)).toBeLessThan(perProject.indexOf("| ~ |"));
  });

  it("names start and duration where the deck heard the session, and a dash where it did not", () => {
    const top = section(report(), "Top 10 sessions by cost");
    expect(top).toContain("| api | claude | 00000002 | 2026-12-04 09:00 | 30m | 500.0k | $9.00 |");
    expect(top).toContain("| api | claude | 00000001 | 2026-12-04 08:00 | 2h 00m | 200.0k | $2.00 |");
    expect(top).toContain(`| ${UNKNOWN_PROJECT} | claude | 00000003 | - | - | 90.0k | $3.00 |`);
    // A Codex row's period is a rollout path: the uuid at its end is the id.
    expect(top).toContain("| ~ | codex | 00000004 | 2026-12-03 08:00 | 1h 00m | 50.0k | $1.50 |");
  });

  it("keeps ten sessions, the costliest", () => {
    const sessions = Array.from({ length: 14 }, (_, i) => ({ period: ID(i + 1), agent: "claude", totalCost: i + 1, totalTokens: 1000 }));
    const ids = topIds(report({ range: { ...RANGE, sessions } }));
    expect(ids).toHaveLength(TOP_SESSIONS);
    expect(ids[0]).toBe("00000014");
    expect(ids.at(-1)).toBe("00000005");
  });

  it("says the limits of each enabled account, as numbers and without a name", () => {
    const limits = section(report(), "Account limits now");
    expect(limits).toContain("- Account 1 (active): 5h 42% used, resets in 1h 12m; 7d 80% used, resets in 2d 0h");
    expect(limits).toContain("- Account 2: 5h 5% used (reading is old)");
    expect(limits).not.toContain("Account 3");
    expect(section(report({ accounts: [] }), "Account limits now")).toContain("Not known.");
  });

  it("ends with how to use it", () => {
    const md = report();
    expect(md.trimEnd().split("\n").at(-1)).toContain("Paste this report to your agent");
    expect(md.trimEnd().split("\n").at(-1)).toContain("Where can I save tokens?");
    expect(md.endsWith("\n")).toBe(true);
  });

  it("is a report, not a crash, for a range with nothing in it", () => {
    const md = buildUsageReport({ range: { ok: true, days: [], sessions: [], totals: null }, days: 1, now: NOW, version: "4.17.0", home: HOME });
    expect(md).toContain("last 1 day (the last 1 day)");
    expect(md).toContain("No usage in this period.");
    expect(md).toContain("No sessions in this period.");
    expect(md).toContain("| $0.00 |");
    expect(() => buildUsageReport({})).not.toThrow();
  });
});

describe("what never gets in", () => {
  const md = report();

  it("no prompt text, session name or question", () => {
    for (const word of ["SECRET PROMPT TEXT", "SECRET SESSION NAME", "SECRET QUESTION"]) expect(md).not.toContain(word);
  });

  it("no email address, account alias or organisation", () => {
    for (const word of ["@example.com", "ana-work", "Acme Corp", "ana@"]) expect(md).not.toContain(word);
  });

  it("no path: a project is its folder's name, and home is a tilde", () => {
    expect(md).not.toContain("/home/ana");
    expect(md).not.toContain("clients");
    expect(md).not.toContain("acme-shop");
    expect(md).toContain("| ~ |");
  });

  it("scrubs a name somebody chose, whatever it holds", () => {
    const sessions = [{ id: ID(1), provider: "claude", cwd: "/home/ana/work/bob@corp.example", startedAt: NOW - 60_000, lastEventAt: NOW }];
    const out = report({ sessions });
    expect(out).not.toContain("bob@corp.example");
    expect(out).toContain("[email]");
    expect(scrub("key sk-abcdefghijklmnop1234 and ghp_abcdefghijklmnopqrstuvwxyz0123", HOME)).toBe("key [secret] and [secret]");
    expect(scrub("/home/ana/x and C:\\Users\\ana\\y", "C:\\Users\\ana")).toBe("/home/ana/x and ~\\y");
    expect(scrub("/home/ana/x", "/home/ana/")).toBe("~/x");
  });

  it("does not turn a table cell into markup", () => {
    const sessions = [{ id: ID(1), provider: "claude", cwd: "/work/a|b`c\nd", startedAt: NOW - 60_000, lastEventAt: NOW }];
    const row = section(report({ sessions }), "Top 10 sessions by cost").split("\n").find(l => l.includes("00000001"))!;
    // Seven cells, so the pipe in the name did not make an eighth.
    expect(row.replace(/\\\|/g, "").split("|")).toHaveLength(9);
    expect(row).not.toContain("`");
  });
});

describe("the small rules", () => {
  it("projectName is the folder, ~ for home itself, nothing for nothing", () => {
    expect(projectName("/home/ana/a/b/", HOME)).toBe("b");
    expect(projectName("/home/ana", HOME)).toBe("~");
    expect(projectName("C:\\Users\\ana\\proj", "C:\\Users\\ana")).toBe("proj");
    expect(projectName("", HOME)).toBeNull();
    expect(projectName(undefined, HOME)).toBeNull();
  });

  it("reportDays is a whole number of days from 1 to 365, 7 when none is named", () => {
    expect(reportDays(undefined)).toBe(7);
    expect(reportDays("30")).toBe(30);
    expect(reportDays("365")).toBe(365);
    for (const bad of ["0", "-1", "366", "2.5", "x", "7d"]) expect(reportDays(bad), bad).toBeNull();
  });

  it("figures read the way the panel's do", () => {
    expect(fmtTokens(999)).toBe("999");
    expect(fmtTokens(1500)).toBe("1.5k");
    expect(fmtTokens(999_950)).toBe("1.00M");
    expect(fmtTokens(2_300_000_000)).toBe("2.30B");
    expect(fmtUsd(0)).toBe("$0.00");
    expect(fmtUsd(0.004)).toBe("<$0.01");
    expect(fmtUsd(1234.5)).toBe("$1234.50");
    expect(fmtDuration(20_000)).toBe("<1m");
    expect(fmtDuration(95 * 60_000)).toBe("1h 35m");
    expect(fmtDuration(50 * 3_600_000)).toBe("2d 2h");
    expect(fmtDuration(-1)).toBeNull();
  });

  it("`ccdeck usage --md --days N` parses, and --days with no number is reported", () => {
    const f = parseArgs(["usage", "--md", "--days", "30"]);
    expect(f).toMatchObject({ command: "usage", md: true, days: "30" });
    expect(f.unknown).toEqual([]);
    expect(parseArgs(["usage", "--md", "--days=3"]).days).toBe("3");
    const bare = parseArgs(["usage", "--md", "--days"]);
    expect(bare.incomplete).toEqual([{ flag: "--days", expects: "a number of days" }]);
    expect(parseArgs(["usage"]).md).toBeUndefined();
  });
});
