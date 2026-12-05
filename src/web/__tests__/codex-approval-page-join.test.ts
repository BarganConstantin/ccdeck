// A page that connects is told what the Codex bridge still has standing
// (codex-approval-watch.mjs, `restate`): the broadcast that first announced a
// prompt may have left the ring before this page's replay could carry it. The
// deck hears the page join once its replay is done (onPageJoined in
// sse-clients.mjs), and what is said then reaches that page live, after the
// sentinel. The desktop app's tray connection is no page and is not told.
//
// Through the real server; no Codex.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { get, type ClientRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";

const DIR = mkdtempSync(join(tmpdir(), "ccdeck-page-join-"));
const KEYS = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "CCDECK_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME"] as const;
const prevEnv = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
process.env.HOME = DIR;
process.env.USERPROFILE = DIR;
process.env.CLAUDE_CONFIG_DIR = join(DIR, "claude");
process.env.CODEX_HOME = join(DIR, "codex");
process.env.CCDECK_HOME = join(DIR, "deck");
process.env.XDG_CONFIG_HOME = join(DIR, "config");
process.env.XDG_STATE_HOME = join(DIR, "state");
process.env.XDG_DATA_HOME = join(DIR, "data");

// @ts-expect-error — plain .mjs server module, no types
const { startServer, hookToken } = await import("../../server/index.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { onPageJoined } = await import("../../server/sse-clients.mjs");
// @ts-expect-error — plain .mjs server module, no types
const { pushEvent } = await import("../../server/event-sink.mjs");

const SESSION = "019ff475-79c7-7783-97e6-414efa702b67";
let server: Server;
let port = 0;
const open: ClientRequest[] = [];

beforeAll(async () => {
  server = await startServer({ port: 0, host: "127.0.0.1", persist: null, codex: false, claude: false });
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  for (const r of open.splice(0)) r.destroy();
  await new Promise<void>(done => {
    server.closeAllConnections?.();
    server.close(() => done());
  });
  for (const k of KEYS) {
    if (prevEnv[k] === undefined) delete process.env[k];
    else process.env[k] = prevEnv[k];
  }
  rmTempDir(DIR);
});

/** A stream left open, its text so far. */
function connect(path: string): Promise<() => string> {
  return new Promise((resolve, reject) => {
    let text = "";
    const req = get({ host: "127.0.0.1", port, path, headers: { accept: "text/event-stream", "x-ccdeck-token": hookToken() } }, res => {
      res.setEncoding("utf8");
      res.on("data", c => { text += c; });
      resolve(() => text);
    });
    req.on("error", reject);
    open.push(req);
  });
}

async function until(fn: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("a page joining", () => {
  it("is heard once its replay is done, and what is said for it then reaches it live", async () => {
    let joined = 0;
    const stop = onPageJoined(() => {
      joined++;
      pushEvent({
        hook_event_name: "Notification", session_id: SESSION, cwd: "/repo", provider: "codex",
        notification_type: "permission_prompt", message: "", waiting_held: true, waiting_since: 1, waiting_repeat: true,
      }, "codex", { persist: false });
    });
    try {
      const text = await connect("/events");
      await until(() => text().includes("waiting_repeat"), "the page to be told");
      expect(joined).toBe(1);
      const body = text();
      const sentinel = body.indexOf("event: replay-end");
      expect(sentinel).toBeGreaterThan(-1);
      const line = body.slice(sentinel).split("\n").find(l => l.startsWith("data: ") && l.includes("waiting_repeat"));
      expect(line).toBeDefined();
      // Live, not history: the page's chime gate would ignore a replay anyway,
      // and the frame must not be mistaken for one.
      expect(JSON.parse(line!.slice("data: ".length)).replay).toBeUndefined();
    } finally {
      stop();
    }
  });

  it("is not the desktop app's tray connection", async () => {
    let joined = 0;
    const stop = onPageJoined(() => { joined++; });
    try {
      const text = await connect("/events?role=tray");
      await until(() => text().includes("event: replay-end"), "the tray's replay");
      await new Promise(r => setTimeout(r, 100));
      expect(joined).toBe(0);
    } finally {
      stop();
    }
  });

  it("subscribes the page even when a listener throws", async () => {
    const stop = onPageJoined(() => { throw new Error("listener broke"); });
    try {
      const text = await connect("/events");
      await until(() => text().includes("event: replay-end"), "the replay");
      pushEvent({ hook_event_name: "SessionStart", session_id: "after-join", cwd: "/repo" }, "hook", { persist: false });
      await until(() => text().includes("after-join"), "a live frame");
    } finally {
      stop();
    }
  });
});
