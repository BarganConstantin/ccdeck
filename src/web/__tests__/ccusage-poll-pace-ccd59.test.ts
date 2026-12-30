// The panel's poll waits as long as the last run's cost says it should (CCD-59).
//
// The Usage panel asks for its range once a minute, and the server's cache was
// also a minute, so every poll started a fresh ccusage run. On a history of
// tens of gigabytes one run reads the disk for most of that minute (ccusage
// loads its files once per report section, and the panel asks for two), so a
// deck left open kept the disk busy all day for a figure the canvas already
// moves between readings (live-delta.ts).
//
// The rule pinned here: a POLL is served the last reading until twenty times
// that reading's run time has passed, never less than the old minute and never
// more than half an hour. Anything that is not a poll (a period switch, the
// usage report, a refresh press) keeps the minute it always had.
//
// Real children, launched by absolute path, from a sandboxed HOME. The fake
// ccusage waits for a gate file, so the test can move the clock while a run is
// in flight and give that run whatever cost it needs.
import { describe, it, expect, afterAll, afterEach, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { rmTempDir } from "./rm-temp-dir";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const SANDBOX = mkdtempSync(join(tmpdir(), "ccdeck-ccusage-pace-"));
const prev = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  CODEX_HOME: process.env.CODEX_HOME,
  AGENTS_DECK_NO_INSTALL: process.env.AGENTS_DECK_NO_INSTALL,
  PATH: process.env.PATH,
  AGENTS_DECK_CCUSAGE: process.env.AGENTS_DECK_CCUSAGE,
};
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.CLAUDE_CONFIG_DIR = join(SANDBOX, ".claude");
process.env.CODEX_HOME = join(SANDBOX, ".codex");
process.env.AGENTS_DECK_NO_INSTALL = "1";
// A real ccusage on the developer's PATH would answer with this machine's logs.
process.env.PATH = SANDBOX;
delete process.env.AGENTS_DECK_CCUSAGE;
if (!homedir().startsWith(SANDBOX)) {
  throw new Error(`refusing to run: homedir() is ${homedir()}, outside ${SANDBOX}`);
}

// @ts-expect-error — .mjs server module, no types
const { fetchCcusageDaily, pollFreshFor } = await import("../../server/ccusage.mjs");

const PKG_DIR = join(SANDBOX, ".agents-deck", "ccusage", "node_modules", "ccusage");
if (!PKG_DIR.startsWith(SANDBOX)) throw new Error(`refusing to run: ${PKG_DIR} escaped ${SANDBOX}`);
const RUNS = join(SANDBOX, "runs.log");
const GATE = join(SANDBOX, "gate");

const BOTH = JSON.stringify({
  daily: [{ period: "2026-12-30", agent: "all", totalCost: 12.5, totalTokens: 1000, modelBreakdowns: [] }],
  session: [],
  totals: { totalCost: 12.5, totalTokens: 1000 },
});

/** A ccusage that records its argv, waits for GATE, then answers (or fails). */
function fakeCcusage({ fails = false } = {}) {
  mkdirSync(join(PKG_DIR, "src"), { recursive: true });
  writeFileSync(join(PKG_DIR, "package.json"), JSON.stringify({ version: "0.0.0-test", bin: "./src/cli.js" }));
  writeFileSync(join(PKG_DIR, "src", "cli.js"), [
    'const fs = require("node:fs");',
    `fs.appendFileSync(${JSON.stringify(RUNS)}, process.argv.slice(2).join(" ") + "\\n");`,
    "const nap = new Int32Array(new SharedArrayBuffer(4));",
    `while (!fs.existsSync(${JSON.stringify(GATE)})) Atomics.wait(nap, 0, 0, 20);`,
    fails
      ? 'console.error("ccusage: something went wrong"); process.exit(1);'
      : `process.stdout.write(${JSON.stringify(BOTH)});`,
  ].join("\n"));
  writeFileSync(RUNS, "");
}

const runs = (): number => readFileSync(RUNS, "utf8").split("\n").filter(Boolean).length;
const shut = () => { if (existsSync(GATE)) unlinkSync(GATE); };
const open = () => writeFileSync(GATE, "");

// The module reads Date.now() for the age of a reading and the cost of a run;
// the test owns that clock. Real time still drives the children and the waits.
let clock = 1_000_000_000_000;
const realNow = Date.now.bind(Date);
function ownTheClock() {
  vi.spyOn(Date, "now").mockImplementation(() => clock);
}

/** One run that costs `cost` ms on the module's clock. */
async function runThatCosts(ask: () => Promise<unknown>, cost: number, before: number) {
  shut();
  const answer = ask();
  await waitReal(() => runs() > before);
  clock += cost;
  open();
  return answer;
}

async function waitReal(done: () => boolean) {
  const until = realNow() + 10_000;
  while (!done()) {
    if (realNow() > until) throw new Error("timed out waiting for a ccusage run to start");
    await new Promise(r => setTimeout(r, 20));
  }
}

// Every case asks for its own range, since readings are cached per range.
let day = 20261201;
const range = () => String(++day);

afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => {
  for (const [key, was] of Object.entries(prev)) {
    if (was === undefined) delete process.env[key];
    else process.env[key] = was;
  }
  rmTempDir(SANDBOX);
});

describe("the pace a reading's cost sets for the panel's polls", () => {
  it("is the old minute for a cheap run, twenty times the run for a dear one, and half an hour at most", () => {
    expect(pollFreshFor(0)).toBe(60_000);
    expect(pollFreshFor(2_000)).toBe(60_000);
    expect(pollFreshFor(3_000)).toBe(60_000);
    expect(pollFreshFor(4_000)).toBe(80_000);
    expect(pollFreshFor(45_000)).toBe(15 * 60_000);
    expect(pollFreshFor(90_000)).toBe(30 * 60_000);
    expect(pollFreshFor(10 * 60_000)).toBe(30 * 60_000);
    expect(pollFreshFor(Number.NaN)).toBe(60_000);
    expect(pollFreshFor(-5)).toBe(60_000);
  });
});

describe("a poll after a dear run", () => {
  it("is answered from the last reading until the pace runs out, then reads again", async () => {
    fakeCcusage();
    ownTheClock();
    const since = range();
    const t0 = clock;
    const first = await runThatCosts(() => fetchCcusageDaily({ since, poll: true }), 45_000, 0) as { ok: boolean; fetchedAt: number };
    expect(first.ok).toBe(true);
    expect(runs()).toBe(1);

    // The old rule ran again here, a minute and a bit after the last run.
    clock = t0 + 61_000;
    expect(await fetchCcusageDaily({ since, poll: true })).toBe(first);
    clock = t0 + 15 * 60_000 - 1;
    expect(await fetchCcusageDaily({ since, poll: true })).toBe(first);
    expect(runs()).toBe(1);

    clock = t0 + 15 * 60_000;
    open();
    const next = await fetchCcusageDaily({ since, poll: true }) as { ok: boolean; fetchedAt: number };
    expect(runs()).toBe(2);
    expect(next.ok).toBe(true);
    expect(next.fetchedAt).toBe(t0 + 15 * 60_000);
  });

  it("does not hold back a question that is not a poll: those keep the minute", async () => {
    fakeCcusage();
    ownTheClock();
    const since = range();
    const t0 = clock;
    await runThatCosts(() => fetchCcusageDaily({ since, poll: true }), 45_000, 0);
    expect(runs()).toBe(1);

    clock = t0 + 61_000;
    open();
    const asked = await fetchCcusageDaily({ since }) as { fetchedAt: number };
    expect(runs()).toBe(2);
    expect(asked.fetchedAt).toBe(t0 + 61_000);
  });

  it("paces a dear run that failed as well, so a machine timing out is not asked every minute", async () => {
    fakeCcusage({ fails: true });
    ownTheClock();
    const since = range();
    const t0 = clock;
    const failed = await runThatCosts(() => fetchCcusageDaily({ since, poll: true }), 45_000, 0) as { ok: boolean };
    expect(failed.ok).toBe(false);
    const children = runs();

    clock = t0 + 61_000;
    expect(await fetchCcusageDaily({ since, poll: true })).toBe(failed);
    expect(runs()).toBe(children);
  });
});

describe("a poll after a cheap run", () => {
  it("reads again after the minute, as it always did", async () => {
    fakeCcusage();
    ownTheClock();
    open();
    const since = range();
    const t0 = clock;
    await fetchCcusageDaily({ since, poll: true });
    expect(runs()).toBe(1);

    clock = t0 + 59_000;
    await fetchCcusageDaily({ since, poll: true });
    expect(runs()).toBe(1);

    clock = t0 + 61_000;
    await fetchCcusageDaily({ since, poll: true });
    expect(runs()).toBe(2);
  });
});
