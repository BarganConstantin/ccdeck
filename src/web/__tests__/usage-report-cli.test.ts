// `ccdeck usage --md [--days N]`: the usage report on stdout, from the deck
// that is running. The deck here is a fake — a registry record naming a process
// of this test and a server of this test's own, as cli-commands-2183.test.ts
// has — so what is pinned is the command: what it asks, what it prints, and
// how it refuses a line it cannot read.
import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { rmTempDir } from "./rm-temp-dir";

// @ts-expect-error — plain .mjs module, no types
const { challengeProof } = await import("../../server/deck-probe.mjs");

const DECK = fileURLToPath(new URL("../../../bin/deck.js", import.meta.url));
const SANDBOX = mkdtempSync(join(tmpdir(), "ccdeck-usage-md-"));
const CFG = join(SANDBOX, ".claude");
const REGISTRY = join(CFG, "agent-dag");
const MARKDOWN = "# ccdeck usage report\n\nPeriod: last 3 days\n\n## Totals\n";

const CHILD_ENV: Record<string, string | undefined> = {
  ...process.env,
  HOME: SANDBOX, USERPROFILE: SANDBOX, CLAUDE_CONFIG_DIR: CFG,
  CODEX_HOME: join(SANDBOX, ".codex"), CCDECK_HOME: join(SANDBOX, "deck-data"),
  XDG_CONFIG_HOME: join(SANDBOX, "xdg-config"), XDG_DATA_HOME: join(SANDBOX, "xdg-data"),
  XDG_STATE_HOME: join(SANDBOX, "xdg-state"), XDG_CACHE_HOME: join(SANDBOX, "xdg-cache"),
  AGENTS_DECK_NO_INSTALL: "1", AGENTS_DECK_NO_LAN: "1", AGENTS_DECK_NO_NOTIFY: "1",
  AGENTS_DECK_NO_MUSIC: "1", AGENTS_DECK_NO_UPDATE_CHECK: "1", AGENTS_DECK_NO_DOWNLOAD: "1",
  AGENT_DAG_PORT: "", NO_COLOR: "1", FORCE_COLOR: undefined, COLUMNS: "120",
  SSH_CONNECTION: undefined, SSH_CLIENT: undefined, SSH_TTY: undefined,
};

function run(args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done, fail) => {
    let out = "";
    let err = "";
    const c = spawn(process.execPath, [DECK, ...args], { stdio: ["ignore", "pipe", "pipe"], env: CHILD_ENV, cwd: SANDBOX });
    c.stdout!.on("data", d => { out += String(d); });
    c.stderr!.on("data", d => { err += String(d); });
    const timer = setTimeout(() => { c.kill("SIGKILL"); fail(new Error(`ccdeck ${args.join(" ")} did not exit:\n${out}\n${err}`)); }, 30_000);
    c.on("error", e => { clearTimeout(timer); fail(e); });
    c.on("exit", code => { clearTimeout(timer); done({ code, out, err }); });
  });
}

describe("ccdeck usage --md", () => {
  let deckPid: ChildProcess | null = null;
  let server: Server | null = null;
  const asked: string[] = [];
  let answer: Record<string, unknown> = { ok: true, markdown: MARKDOWN };

  beforeAll(async () => {
    mkdirSync(REGISTRY, { recursive: true });
    deckPid = spawn(process.execPath, ["-e", "setInterval(() => {}, 1 << 30)"], { stdio: "ignore" });
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      res.setHeader("content-type", "application/json");
      if (url.pathname === "/api/hook-challenge") {
        res.end(JSON.stringify({ proof: challengeProof("tok", url.searchParams.get("nonce") ?? "") }));
        return;
      }
      asked.push(`${url.pathname}${url.search}`);
      if (req.headers["x-ccdeck-token"] !== "tok") { res.statusCode = 401; res.end("{}"); return; }
      if (url.pathname === "/api/usage-report") { res.end(JSON.stringify(answer)); return; }
      res.statusCode = 404;
      res.end("{}");
    });
    await new Promise<void>(done => server!.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    writeFileSync(join(REGISTRY, `${deckPid.pid}.json`), JSON.stringify({
      pid: deckPid.pid, parent: null, port, token: "tok", workspace: "", persist: null, codex: false, claude: true,
      version: "4.17.0", startedAt: new Date(Date.now() - 60_000).toISOString(),
    }));
  });

  afterAll(async () => {
    deckPid?.kill("SIGKILL");
    const s = server;
    if (s) await new Promise(done => s.close(done));
    rmTempDir(SANDBOX);
  });

  it("prints the deck's Markdown and nothing else, asking for the days named", async () => {
    asked.length = 0;
    const { code, out } = await run(["usage", "--md", "--days", "3"]);
    expect(code).toBe(0);
    expect(out).toBe(MARKDOWN);
    expect(asked).toEqual(["/api/usage-report?days=3"]);
  }, 45_000);

  it("asks for a week when no days are named, and `quota` is the same command", async () => {
    asked.length = 0;
    const { code, out } = await run(["quota", "--md"]);
    expect(code).toBe(0);
    expect(out).toBe(MARKDOWN);
    expect(asked).toEqual(["/api/usage-report?days=7"]);
  }, 45_000);

  it("gives the Markdown inside the one JSON object under --json", async () => {
    const { code, out } = await run(["usage", "--md", "--json", "--days", "30"]);
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ schemaVersion: 1, ok: true, source: "deck", days: 30, markdown: MARKDOWN });
  }, 45_000);

  it("refuses days it cannot read before asking anyone", async () => {
    asked.length = 0;
    for (const days of ["0", "366", "2.5", "week"]) {
      const { code, out } = await run(["usage", "--md", "--days", days, "--json"]);
      expect(code, days).toBe(2);
      expect(JSON.parse(out).error.code, days).toBe("bad_days");
    }
    expect(asked).toEqual([]);
    // A `--days` with no number is said to be missing its value, as every flag's
    // is, and the week it stands for is what is asked.
    const missing = await run(["usage", "--md", "--days"]);
    expect(missing.err).toContain("missing value");
    expect(missing.err).toContain("--days");
    expect(asked).toEqual(["/api/usage-report?days=7"]);
  }, 90_000);

  it("does not let --days stand alone: it would be ignored, and nothing says so", async () => {
    asked.length = 0;
    const { code, out } = await run(["usage", "--days", "3", "--json"]);
    expect(code).toBe(2);
    expect(JSON.parse(out).error.code).toBe("days_without_md");
    expect(asked).toEqual([]);
  }, 45_000);

  it("fails with the reason when the deck could not read the usage", async () => {
    answer = { ok: false, reason: "no_install", error: "ccusage is not installed" };
    try {
      const { code, out } = await run(["usage", "--md", "--json"]);
      expect(code).toBe(1);
      const body = JSON.parse(out);
      expect(body).toMatchObject({ ok: false, error: { code: "no_install" } });
      expect(body.error.message).toContain("ccusage is not installed");
      expect(body.markdown).toBeUndefined();
    } finally {
      answer = { ok: true, markdown: MARKDOWN };
    }
  }, 45_000);
});

