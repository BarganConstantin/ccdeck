// The terminal panel's socket: who the upgrade lets in, the tickets that say
// which pane, and the order of everything said down it once it is open.
//
// THE UPGRADE IS THE WHOLE OF THE SOCKET'S PROTECTION. Once a server has an
// 'upgrade' listener, Node gives it every request carrying an Upgrade header
// and the route table's gates never run — so each refusal the gates would
// have made is made again here, against a real listener on 127.0.0.1, with
// requests a browser could never send: no Origin, another site's Origin, a
// rebound Host, a Sec-Fetch-Site the page did not choose, a ticket that was
// never minted, one that expired, one that was already used, and a fifth
// socket. Every one of them that fails a gate must get a plain HTTP status and
// a hung-up socket, never a 101 — and never spend the ticket of somebody who
// was turned away for something else. What the deck's own page is refused after
// the gates (no room, a ticket that is spent, an engine that is absent) is told
// to it in an `exit` frame behind a 101, so the page can say why.
//
// THE BRIDGE IS DRIVEN WITH A STAND-IN tmux CLIENT. The bridge is the JS
// backend's (terminal-bridge.mjs), which a test hands the upgrade; the
// product relays the socket to the engine instead. The protocol is the
// contract with src/web/terminal-protocol.ts, and the interesting orders —
// a %pause in the middle of a seed, a pane that dies before the panel has a
// frame, a socket that falls 4 MiB behind — are hard to provoke on demand in
// real tmux. terminal-socket-tmux.test.ts does the round trip for real.
import { describe, it, expect, afterAll, beforeAll, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { EventEmitter, once } from "node:events";
import net from "node:net";
// @ts-expect-error — plain .mjs server module, no types
import * as ts from "../../server/terminal-socket.mjs";
// @ts-expect-error — plain .mjs server module, no types
import * as tb from "../../server/terminal-bridge.mjs";
// @ts-expect-error — plain .mjs server module, no types
import { acceptKey } from "../../server/ws-frames.mjs";
import { TERMINAL_ATTACH_PATH } from "../terminal-protocol";
import { MAX_DETACHED } from "../window-role";
import { MAX_PANES } from "../workspace-split";
import { handshakeKey, json, openWs, OPS, type Frame, type WsClient } from "./ws-test-client";

const NOT_FOUND = "HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n";

describe("the tickets the routes mint and the upgrade redeems", () => {
  it("are 32 random bytes in base64url, different every time", () => {
    const store = ts.createTicketStore();
    const a = store.mint({ pane: "%1" });
    const b = store.mint({ pane: "%1" });
    expect(a, "32 bytes in base64url is 43 characters with no padding").toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(b).not.toBe(a);
  });

  it("answer their binding exactly once", () => {
    const store = ts.createTicketStore();
    const binding = { kind: "A", pane: "%3" };
    const t = store.mint(binding);
    expect(store.redeem(t)).toBe(binding);
    expect(store.redeem(t), "a ticket is spent by the first socket that uses it").toBeNull();
  });

  it("are no good after thirty seconds, and are spent by the attempt", () => {
    let now = 1_000_000;
    const store = ts.createTicketStore({ now: () => now });
    expect(ts.TICKET_TTL_MS).toBe(30_000);
    const fresh = store.mint({ pane: "%1" });
    now += ts.TICKET_TTL_MS - 1;
    expect(store.redeem(fresh), "one millisecond inside the window").toEqual({ pane: "%1" });
    const stale = store.mint({ pane: "%2" });
    now += ts.TICKET_TTL_MS;
    expect(store.redeem(stale)).toBeNull();
    expect(store.size).toBe(0);
  });

  it("refuse what they never minted", () => {
    const store = ts.createTicketStore();
    store.mint({ pane: "%1" });
    for (const bad of ["", "nope", undefined, null, 42, {}]) expect(store.redeem(bad), String(bad)).toBeNull();
    expect(store.size, "a failed redemption takes nothing out").toBe(1);
  });

  it("hold at most MAX_TICKETS, dropping the oldest", () => {
    const store = ts.createTicketStore({ max: 3 });
    const first = store.mint({ n: 1 });
    for (let n = 2; n <= 4; n++) store.mint({ n });
    expect(store.size).toBe(3);
    expect(store.redeem(first), "the oldest made room for the fourth").toBeNull();
    expect(ts.MAX_TICKETS).toBeGreaterThanOrEqual(ts.MAX_TERMINALS);
  });
});

describe("the questions the upgrade asks, in the order it asks them", () => {
  const port = 4317;
  const here = `127.0.0.1:${port}`;
  const good = {
    method: "GET",
    url: `${ts.ATTACH_PATH}?ticket=abc`,
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    headers: {
      host: here,
      origin: `http://${here}`,
      "sec-fetch-site": "same-origin",
      upgrade: "websocket",
      connection: "Upgrade",
      "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      "sec-websocket-version": "13",
    },
  };
  const on = { enabled: () => true, remoteAddress: "127.0.0.1" };
  const asked = (patch: Record<string, unknown> = {}, headers: Record<string, string | undefined> = {}, opts = {}) =>
    ts.upgradeVerdict({ ...good, ...patch, headers: { ...good.headers, ...headers } }, { ...on, ...opts });

  it("admits the deck's own page with a ticket", () => {
    expect(asked()).toEqual({ ok: true, key: good.headers["sec-websocket-key"], ticket: "abc", origin: `http://${here}` });
  });

  it("is on the same path the page dials", () => {
    expect(ts.ATTACH_PATH).toBe(TERMINAL_ATTACH_PATH);
  });

  it("answers any other path, or a deck with the panel off, as a route that is not there", () => {
    expect(asked({ url: "/" }).status).toBe(404);
    expect(asked({ url: "/events" }).status).toBe(404);
    expect(asked({ url: "/api/terminal/attach/x?ticket=abc" }).status).toBe(404);
    expect(asked({}, {}, { enabled: () => false }).status, "switched off").toBe(404);
    expect(asked({ url: "http://[" }).status, "unparseable").toBe(404);
  });

  it("refuses a Host that is not this machine, before anything else", () => {
    expect(asked({}, { host: "attacker.example:4317", origin: "http://attacker.example:4317" }).status).toBe(403);
    expect(asked({}, { host: undefined }).status).toBe(403);
  });

  it("refuses a peer that is not this machine even when the Host says loopback", () => {
    expect(asked({}, {}, { remoteAddress: "192.168.1.20" }).status).toBe(403);
    expect(asked({}, {}, { remoteAddress: "::ffff:127.0.0.1" }).ok, "a dual-stack loopback peer").toBe(true);
    expect(asked({}, {}, { remoteAddress: "::1" }).ok).toBe(true);
  });

  it("requires an Origin, and the page's own", () => {
    expect(asked({}, { origin: undefined }).status, "no Origin: not a page").toBe(403);
    expect(asked({}, { origin: "https://evil.example" }).status).toBe(403);
    expect(asked({}, { origin: "http://127.0.0.1:8000" }).status, "another port is another origin").toBe(403);
    expect(asked({}, { origin: "null" }).status).toBe(403);
  });

  it("refuses fetch metadata that says anything but same-origin, and allows none at all", () => {
    for (const site of ["cross-site", "same-site", "none"]) expect(asked({}, { "sec-fetch-site": site }).status, site).toBe(403);
    expect(asked({}, { "sec-fetch-site": undefined }).ok, "older Safari sends none").toBe(true);
  });

  it("answers a handshake it does not speak with ws-frames' own status", () => {
    const v = asked({}, { "sec-websocket-version": "8" });
    expect(v.status).toBe(426);
    expect(v.headers).toEqual({ "Sec-WebSocket-Version": "13" });
    expect(asked({ method: "POST" }).status).toBe(405);
  });

  it("is full at 16, and then refuses before the ticket is looked at", () => {
    expect(ts.MAX_TERMINALS).toBe(16);
    expect(asked({}, {}, { live: 15 }).ok).toBe(true);
    expect(asked({}, {}, { live: 16 }).status).toBe(503);
    expect(asked({ url: ts.ATTACH_PATH }, {}, { live: 16 }).status, "503 even with no ticket").toBe(503);
  });

  it("holds every pane of the main window and of a window of its own at once", () => {
    // CHANGED ON PURPOSE (CCD-64): a window holds eight panes now, one socket a
    // pane (StageShell's stageFor). The main window and a window of its own,
    // both full, are within the quota, and so is the most there was before:
    // four panes in the main window and in each of three windows of their own.
    // Past the quota the deck's full path answers, a hidden tab let go first
    // (warm-tabs.ts).
    expect(MAX_PANES).toBe(8);
    expect(ts.MAX_TERMINALS).toBeGreaterThanOrEqual(2 * MAX_PANES);
    expect(ts.MAX_TERMINALS).toBeGreaterThanOrEqual((1 + MAX_DETACHED) * 4);
    // The tickets a full deck may ask for at once still fit the ticket store.
    expect(ts.MAX_TICKETS).toBeGreaterThanOrEqual(ts.MAX_TERMINALS);
  });

  it("tells only the deck's own page why it is full: a request that failed a gate carries no reason", () => {
    // CHANGED ON PURPOSE (windows of their own): the quota went from 4 to 16;
    // "full" is now read from MAX_TERMINALS instead of a literal 4.
    const full = { live: ts.MAX_TERMINALS };
    expect(asked({}, {}, full).exit).toEqual({ code: "busy" });
    for (const verdict of [
      asked({}, { origin: "https://evil.example" }, full),
      asked({}, { host: "attacker.example:4317", origin: "http://attacker.example:4317" }, full),
      asked({}, { origin: undefined }, full),
      asked({ url: "/api/health" }, {}, full),
      asked({}, {}, {}),
      asked({ url: ts.ATTACH_PATH }),
    ]) expect(verdict.exit, JSON.stringify(verdict)).toBeUndefined();
  });

  it("needs a ticket", () => {
    expect(asked({ url: ts.ATTACH_PATH }).status).toBe(401);
    expect(asked({ url: `${ts.ATTACH_PATH}?ticket=` }).status).toBe(401);
  });
});

// ── a real listener ─────────────────────────────────────────────────────────

interface FakeBridge {
  binding: any;
  /** The socket's connection, for a test that closes it from this side. */
  conn: any;
  messages: any[];
  closedWith: unknown[] | null;
  shutdownWith: string | null;
  shutdownText?: string;
}

let enabled = true;
let now = 5_000_000;
const tickets = ts.createTicketStore({ now: () => now });
const bridges: FakeBridge[] = [];
let throwOnOpen = false;
let server: Server;
let port = 0;
const clients: WsClient[] = [];

beforeAll(async () => {
  server = createServer((req, res) => { res.end("routed"); });
  ts.installTerminalUpgrade(server, {
    enabled: () => enabled,
    tickets,
    openBridge: ({ conn, binding }: any) => {
      if (throwOnOpen) throw new Error("no tmux today");
      const b: FakeBridge = { binding, conn, messages: [], closedWith: null, shutdownWith: null };
      bridges.push(b);
      conn.sendText(JSON.stringify({ t: "hello", kind: binding.kind }));
      return {
        message: (m: any) => { b.messages.push(m); },
        closed: (...args: unknown[]) => { b.closedWith = args; },
        shutdown: (reason: string, text?: string) => { b.shutdownWith = reason; b.shutdownText = text; conn.close(1001, reason); },
      };
    },
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
});

afterAll(async () => {
  for (const c of clients) c.socket.destroy();
  await new Promise(r => server.close(r));
});

const page = () => ({ Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, "Sec-Fetch-Site": "same-origin" });

async function dial(path: string, headers: Record<string, string | null> = page()): Promise<WsClient> {
  const c = await openWs({ port, path, headers });
  clients.push(c);
  return c;
}

const attach = (ticket: string) => `${ts.ATTACH_PATH}?ticket=${encodeURIComponent(ticket)}`;

/** A refusal: exactly that status line, Connection: close, and the socket hung up. */
async function expectRefused(c: WsClient, status: number) {
  expect(c.status, c.head).toBe(status);
  expect(c.head).toMatch(new RegExp(`^HTTP/1\\.1 ${status} [^\\r]+\\r\\nConnection: close\\r\\n`));
  await c.closed;
  expect(c.frames, "nothing past the refusal").toEqual([]);
}

/** A page that passed the gates and was given no terminal: the 101, one `exit`
 *  frame with the cause, a normal close — and nothing of a session. */
async function expectExit(c: WsClient, exit: Record<string, unknown>) {
  expect(c.status, c.head).toBe(101);
  expect(json(await c.next())).toEqual({ t: "exit", ...exit });
  const close = await c.until((f: Frame) => f.op === OPS.close);
  expect(close.data.readUInt16BE(0)).toBe(1000);
  c.sendClose(1000);
  await c.closed;
}

describe("the listener, which is there only while the panel is on", () => {
  it("follows the switch: absent while off, armed by the next request after it turns on, gone after it turns off", async () => {
    let on = false;
    const srv = createServer((_req, res) => { res.end("routed"); });
    const handle = ts.installTerminalUpgrade(srv, { enabled: () => on, tickets: ts.createTicketStore(), openBridge: () => ({ message() {}, closed() {}, shutdown() {} }) });
    await new Promise<void>(r => srv.listen(0, "127.0.0.1", r));
    const p = (srv.address() as { port: number }).port;
    const get = () => fetch(`http://127.0.0.1:${p}/x`).then(r => r.text());
    try {
      expect(srv.listenerCount("upgrade"), "off at install: Node routes an offered upgrade like any request").toBe(0);
      on = true;
      expect(await get()).toBe("routed");
      expect(srv.listenerCount("upgrade"), "the request after the switch armed it").toBe(1);
      expect(await get()).toBe("routed");
      expect(srv.listenerCount("upgrade"), "and never twice").toBe(1);
      on = false;
      handle.sync();
      expect(srv.listenerCount("upgrade")).toBe(0);
      on = true;
      handle.sync();
      on = false;
      expect(await get()).toBe("routed");
      expect(srv.listenerCount("upgrade"), "a request disarms it as well").toBe(0);
    } finally {
      await new Promise(r => srv.close(r));
    }
  });

  it("treats a switch that throws as off", () => {
    const srv = createServer();
    ts.installTerminalUpgrade(srv, { enabled: () => { throw new Error("prefs unreadable"); } });
    expect(srv.listenerCount("upgrade")).toBe(0);
  });
});

describe("the upgrade on a real socket", () => {
  it("admits a minted ticket with the exact 101 and hands the bridge its binding", async () => {
    const ticket = tickets.mint({ kind: "A", pane: "%7", origin: `http://127.0.0.1:${port}` });
    const key = "dGhlIHNhbXBsZSBub25jZQ==";
    const c = await dial(attach(ticket), { ...page(), "Sec-WebSocket-Key": key });
    expect(c.head).toBe(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
      + `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
    );
    expect(json(await c.next())).toEqual({ t: "hello", kind: "A" });
    const b = bridges.at(-1)!;
    expect(b.binding.pane).toBe("%7");
    c.sendText(JSON.stringify({ t: "size", cols: 80, rows: 24 }));
    c.sendBinary("ls\r");
    await vi.waitFor(() => expect(b.messages.length).toBe(2));
    expect(b.messages[0].type).toBe("text");
    expect(b.messages[1]).toEqual({ type: "binary", data: Buffer.from("ls\r") });
    c.sendClose(1000);
    await c.closed;
    await vi.waitFor(() => expect(b.closedWith).toEqual([1000, ""]));
    expect(ts.openTerminalCount()).toBe(0);
  });

  it("answers every other path with a 404 and hangs up, even with a good ticket", async () => {
    for (const path of ["/", "/events", "/api/health", "/api/terminal/status"]) {
      const ticket = tickets.mint({ kind: "A" });
      const c = await dial(`${path}?ticket=${ticket}`);
      expect(c.head, path).toBe(NOT_FOUND);
      await c.closed;
      expect(tickets.redeem(ticket), `${path} must not spend the ticket`).not.toBeNull();
    }
  });

  it("answers 404 on the attach path itself while the panel is switched off", async () => {
    enabled = false;
    try {
      const ticket = tickets.mint({ kind: "A" });
      const before = bridges.length;
      const c = await dial(attach(ticket));
      expect(c.head).toBe(NOT_FOUND);
      await c.closed;
      expect(bridges.length, "no bridge, so no tmux client").toBe(before);
      expect(tickets.redeem(ticket), "and the ticket is untouched").not.toBeNull();
    } finally {
      enabled = true;
    }
  });

  it("refuses a rebound Host", async () => {
    const ticket = tickets.mint({ kind: "A" });
    const c = await dial(attach(ticket), { Host: `attacker.example:${port}`, Origin: `http://attacker.example:${port}`, "Sec-Fetch-Site": "same-origin" });
    await expectRefused(c, 403);
    expect(tickets.redeem(ticket), "turned away before the ticket was looked at").not.toBeNull();
  });

  it("refuses a handshake with no Origin", async () => {
    const c = await dial(attach(tickets.mint({ kind: "A" })), { Host: `127.0.0.1:${port}` });
    await expectRefused(c, 403);
  });

  it("refuses another site's page", async () => {
    const c = await dial(attach(tickets.mint({ kind: "A" })), { ...page(), Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" });
    await expectRefused(c, 403);
    const d = await dial(attach(tickets.mint({ kind: "A" })), { ...page(), Origin: "https://evil.example" });
    await expectRefused(d, 403);
  });

  it("refuses Sec-Fetch-Site: cross-site even beside a matching Origin", async () => {
    const c = await dial(attach(tickets.mint({ kind: "A" })), { ...page(), "Sec-Fetch-Site": "cross-site" });
    await expectRefused(c, 403);
  });

  it("tells the page a ticket it never minted is not one it has, and a request with no ticket gets a 401", async () => {
    const before = bridges.length;
    await expectExit(await dial(attach("x".repeat(43))), { reason: "error", code: "ticket", message: expect.any(String) });
    expect(bridges.length, "no bridge, so no tmux client").toBe(before);
    await expectRefused(await dial(ts.ATTACH_PATH), 401);
  });

  it("tells the page an expired ticket is spent", async () => {
    const ticket = tickets.mint({ kind: "A" });
    now += ts.TICKET_TTL_MS + 1;
    await expectExit(await dial(attach(ticket)), { reason: "error", code: "ticket", message: expect.any(String) });
  });

  it("tells the page a ticket is spent the second time, and the first socket is untouched", async () => {
    const ticket = tickets.mint({ kind: "A" });
    const first = await dial(attach(ticket));
    expect(first.status).toBe(101);
    await expectExit(await dial(attach(ticket)), { reason: "error", code: "ticket", message: expect.any(String) });
    first.sendClose();
    await first.closed;
  });

  it("refuses a ticket minted for another origin", async () => {
    const ticket = tickets.mint({ kind: "A", origin: "http://localhost:1" });
    await expectRefused(await dial(attach(ticket)), 403);
  });

  // CHANGED ON PURPOSE (windows of their own): was "a fifth terminal" with a
  // quota of 4; the deck now fills MAX_TERMINALS (16) before it says busy.
  it("tells the page a terminal past the quota has no room, keeps its ticket, and has room again once one closes", async () => {
    const open: WsClient[] = [];
    for (let i = 0; i < ts.MAX_TERMINALS; i++) {
      const c = await dial(attach(tickets.mint({ kind: "A", n: i })));
      expect(c.status, `socket ${i + 1}`).toBe(101);
      open.push(c);
    }
    const past = tickets.mint({ kind: "A", n: ts.MAX_TERMINALS + 1 });
    const before = bridges.length;
    await expectExit(await dial(attach(past)), { reason: "error", code: "busy", message: expect.any(String) });
    expect(bridges.length, "no bridge, so no tmux client").toBe(before);
    expect(ts.openTerminalCount(), "the refusal holds no place").toBe(ts.MAX_TERMINALS);
    open[0].sendClose();
    await open[0].closed;
    await vi.waitFor(() => expect(ts.openTerminalCount()).toBe(ts.MAX_TERMINALS - 1));
    const again = await dial(attach(past));
    expect(again.status, "the refused ticket is still good").toBe(101);
    for (const c of [...open.slice(1), again]) { c.sendClose(); await c.closed; }
    await vi.waitFor(() => expect(ts.openTerminalCount()).toBe(0));
  });

  // A pane of another machine (a device's Workspace, relayed over SSH) takes a
  // place of the same sixteen as a local one, from the upgrade to its close, so
  // a window it moves to never lets the deck hold more than MAX_TERMINALS.
  it("counts a stream relayed from another machine against the same cap, and frees its place when it ends", async () => {
    const open: WsClient[] = [];
    for (let i = 0; i < ts.MAX_TERMINALS - 1; i++) {
      const c = await dial(attach(tickets.mint({ kind: "A", n: i })));
      expect(c.status, `socket ${i + 1}`).toBe(101);
      open.push(c);
    }
    // The device has not answered yet (its connect is pending): the place is held all the same.
    const remote = net.connect(port, "127.0.0.1");
    let lost!: () => void;
    const connect = () => new Promise<null>(resolve => { lost = () => resolve(null); });
    const ticket = tickets.mint({ kind: "A", origin: `http://127.0.0.1:${port}`, remote: { port: 1, ticket: "far", connect } });
    const asked = { ...page(), Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": handshakeKey(), "Sec-WebSocket-Version": "13" };
    remote.write(`GET ${attach(ticket)} HTTP/1.1\r\n${Object.entries(asked).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`);
    try {
      await vi.waitFor(() => expect(ts.openTerminalCount()).toBe(ts.MAX_TERMINALS));
      await expectExit(await dial(attach(tickets.mint({ kind: "A", n: 99 }))), { reason: "error", code: "busy", message: expect.any(String) });
      expect(ts.openTerminalCount(), "the refusal holds no place").toBe(ts.MAX_TERMINALS);
    } finally {
      // The stream ends (here: the device link gives no stream): the place is free.
      lost();
      remote.destroy();
    }
    await vi.waitFor(() => expect(ts.openTerminalCount()).toBe(ts.MAX_TERMINALS - 1));
    for (const c of open) { c.sendClose(); await c.closed; }
    await vi.waitFor(() => expect(ts.openTerminalCount()).toBe(0));
  });

  it("answers a version it does not speak with 426 and the one it does", async () => {
    const c = await dial(attach(tickets.mint({ kind: "A" })), { ...page(), "Sec-WebSocket-Version": "8" });
    await expectRefused(c, 426);
    expect(c.head).toContain("Sec-WebSocket-Version: 13\r\n");
  });

  it("closes 1011 when the bridge cannot be opened, and the deck carries on", async () => {
    throwOnOpen = true;
    try {
      const c = await dial(attach(tickets.mint({ kind: "A" })));
      expect(c.status).toBe(101);
      const close = await c.until((f: Frame) => f.op === OPS.close);
      expect(close.data.readUInt16BE(0)).toBe(1011);
      // Answered, as a browser answers a close; the deck then hangs up.
      c.sendClose(1011);
      await c.closed;
    } finally {
      throwOnOpen = false;
    }
    const after = await dial(attach(tickets.mint({ kind: "A" })));
    expect(after.status).toBe(101);
    after.sendClose();
    await after.closed;
  });

  // A Workspace pane's tabs share one terminal: a switch closes its socket
  // and opens the next at once, with every pane of every window open. A
  // socket on its way out holds no place, or the switch would be refused.
  // CHANGED ON PURPOSE (windows of their own): the cap is MAX_TERMINALS (16),
  // no longer a literal 4.
  it("gives no place to a socket whose close is sent, so a terminal that switches at the cap is admitted", async () => {
    const open: WsClient[] = [];
    for (let i = 0; i < ts.MAX_TERMINALS; i++) {
      const c = await dial(attach(tickets.mint({ kind: "A", n: i })));
      expect(c.status, `socket ${i + 1}`).toBe(101);
      await c.next();
      open.push(c);
    }
    // This side closes the last one (a session that ended) and waits for its answer.
    const last = open.at(-1)!;
    bridges.at(-1)!.conn.close(1000, "ended");
    await last.until((f: Frame) => f.op === OPS.close);
    const next = await dial(attach(tickets.mint({ kind: "A", n: ts.MAX_TERMINALS + 1 })));
    expect(next.status, "admitted while the old one's close is unanswered").toBe(101);
    // Full again: the cap still holds.
    await expectExit(await dial(attach(tickets.mint({ kind: "A", n: ts.MAX_TERMINALS + 2 }))), { reason: "error", code: "busy", message: expect.any(String) });
    last.sendClose();
    for (const c of [...open.slice(0, -1), next]) c.sendClose();
    for (const c of [...open, next]) await c.closed;
    await vi.waitFor(() => expect(ts.openTerminalCount()).toBe(0));
  });

  it("gives no place to an upgrade whose client left while the engine was answering it", async () => {
    const pending: Array<{ socket: net.Socket; answer(v: unknown): void }> = [];
    const relayed = createServer((req, res) => { res.end("routed"); });
    const own = ts.createTicketStore();
    ts.installTerminalUpgrade(relayed, {
      enabled: () => true,
      tickets: own,
      max: 1,
      engine: {
        enabled: true,
        attach: (handle: string, socket: net.Socket) => handle === "slow"
          ? new Promise(answer => { pending.push({ socket, answer }); })
          : Promise.resolve({
            ok: true,
            giveUp() {},
            start: (conn: any) => {
              conn.sendText(JSON.stringify({ t: "hello" }));
              return { message() {}, closed() {}, shutdown(reason: string) { conn.close(1001, reason); } };
            },
          }),
      },
    });
    await new Promise<void>(r => relayed.listen(0, "127.0.0.1", r));
    const at = (relayed.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${at}`;
    const headers = { Host: `127.0.0.1:${at}`, Origin: origin, "Sec-Fetch-Site": "same-origin" };
    try {
      // A panel asks, and switches away before the engine has answered: the
      // browser drops the handshake it no longer wants.
      const left = net.connect(at, "127.0.0.1");
      left.on("error", () => {});
      await once(left, "connect");
      left.write(`GET ${attach(own.mint({ handle: "slow", origin }))} HTTP/1.1\r\n${Object.entries({ ...headers, Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": handshakeKey(), "Sec-WebSocket-Version": "13" }).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`);
      await vi.waitFor(() => expect(pending).toHaveLength(1));
      left.end();
      await vi.waitFor(() => expect(pending[0]!.socket.readableEnded).toBe(true));
      // The one it switched to is admitted, with one place in all.
      const c = await openWs({ port: at, path: attach(own.mint({ handle: "fast", origin })), headers });
      expect(c.status, "the gone client's attach holds no place").toBe(101);
      await c.next();
      pending[0]!.answer({ ok: false, status: 503 });
      c.sendClose();
      await c.closed;
      await vi.waitFor(() => expect(ts.openTerminalCount()).toBe(0));
    } finally {
      for (const p of pending) p.answer({ ok: false, status: 503 });
      await new Promise(r => relayed.close(r));
    }
  });

  // The switch in Settings going off: every open terminal told why and
  // closed, and the next upgrade still admitted — the flag is what refuses it
  // from then on, not this.
  it("closes every open terminal with the sentence it is handed, and still admits the next", async () => {
    const a = await dial(attach(tickets.mint({ kind: "A" })));
    const b = await dial(attach(tickets.mint({ kind: "B" })));
    await a.next();
    await b.next();
    const mine = bridges.slice(-2);
    expect(ts.closeOpenTerminals("error", "The terminal was turned off in Settings.")).toBe(2);
    for (const br of mine) {
      expect(br.shutdownWith).toBe("error");
      expect(br.shutdownText).toBe("The terminal was turned off in Settings.");
    }
    for (const c of [a, b]) await c.closed;
    await vi.waitFor(() => expect(ts.openTerminalCount()).toBe(0));
    const after = await dial(attach(tickets.mint({ kind: "A" })));
    expect(after.status).toBe(101);
    after.sendClose();
    await after.closed;
  });

  // Last: closeAllTerminals is the process going away, and after it this
  // module refuses every upgrade for the rest of the process's life.
  it("tells every open terminal at shutdown, and then refuses new ones", async () => {
    const a = await dial(attach(tickets.mint({ kind: "A" })));
    const b = await dial(attach(tickets.mint({ kind: "B" })));
    await a.next();
    await b.next();
    const mine = bridges.slice(-2);
    expect(ts.closeAllTerminals("server-shutdown")).toBe(2);
    for (const br of mine) expect(br.shutdownWith).toBe("server-shutdown");
    for (const c of [a, b]) {
      const close = await c.until((f: Frame) => f.op === OPS.close);
      expect(close.data.readUInt16BE(0)).toBe(1001);
      await c.closed;
    }
    await vi.waitFor(() => expect(ts.openTerminalCount()).toBe(0));
    // A deck on its way out says so, as it does to an open terminal, so the
    // page asks again once the next one is up.
    await expectExit(await dial(attach(tickets.mint({ kind: "A" }))), { reason: "server-shutdown" });
  });
});

// ── the bridge ──────────────────────────────────────────────────────────────

type Sent = { type: "text"; msg: any } | { type: "binary"; data: Buffer };

class FakeConn {
  sent: Sent[] = [];
  closes: unknown[][] = [];
  bufferedAmount = 0;
  open = true;
  sendText(text: string) { if (!this.open) return false; this.sent.push({ type: "text", msg: JSON.parse(text) }); return true; }
  sendBinary(data: Buffer) { if (!this.open) return false; this.sent.push({ type: "binary", data: Buffer.from(data) }); return true; }
  close(code = 1000, reason = "") { this.closes.push([code, reason]); this.open = false; }
  texts() { return this.sent.filter(s => s.type === "text").map(s => (s as any).msg); }
}

/** What the next FakeControl's serverVersion() answers. */
let nextVersion: Promise<number[] | null> = Promise.resolve(null);

class FakeControl extends EventEmitter {
  opts: any;
  seeds = 0;
  resizes: number[][] = [];
  inputs: Buffer[] = [];
  pastes: string[] = [];
  closes = 0;
  /** Runs inside seed() before it resolves — where tmux-control emits a
   *  stale seed's 'reseed', or a pause lands. */
  duringSeed: ((n: number) => void) | null = null;
  seedFails = false;
  size = { cols: 120, rows: 40 };
  constructor(opts: any) { super(); this.opts = opts; }
  async seed() {
    const n = ++this.seeds;
    await Promise.resolve();
    this.duringSeed?.(n);
    if (this.seedFails) throw new Error("gone");
    return { bytes: Buffer.from(`SEED${n}`), cols: this.size.cols, rows: this.size.rows, cursor: [0, 0], alternate: false };
  }
  async resize(cols: number, rows: number) { this.resizes.push([cols, rows]); this.size = { cols, rows }; return { ok: true, lines: [] }; }
  /** A claim (CCD-23) is a resize that also takes the size from a pin: it is
   *  kept in `claims` and, like the real one, counts as a resize too. */
  claims: number[][] = [];
  async claim(cols: number, rows: number) { this.claims.push([cols, rows]); return this.resize(cols, rows); }
  async input(bytes: Buffer) { this.inputs.push(Buffer.from(bytes)); return { ok: true, lines: [] }; }
  async paste(text: string) { this.pastes.push(text); return { ok: true, lines: [] }; }
  colourReports: string[][] = [];
  versionAsked = 0;
  serverVersion() { this.versionAsked++; return nextVersion; }
  async colours(fg: string, bg: string) { this.colourReports.push([fg, bg]); return { ok: true, lines: [] }; }
  async close() { this.closes++; }
}

function bridge(binding: Record<string, unknown> = {}, opts: Record<string, unknown> = {}) {
  const conn = new FakeConn();
  const socket = new EventEmitter();
  let control!: FakeControl;
  const handle = tb.terminalBridge({
    conn,
    socket,
    binding: { kind: "A", tmux: "/bin/tmux", socket: { name: "ccdeck" }, target: "ccdeck-claude-0a1b2c3d", pane: "%4", ignoreSize: false, ...binding },
    open: (o: any) => (control = new FakeControl(o)),
    debounceMs: 5,
    ...opts,
  });
  const text = (msg: unknown) => handle.message({ type: "text", data: Buffer.from(JSON.stringify(msg)) });
  return { conn, socket, handle, control: () => control, text };
}

const settle = () => new Promise(r => setTimeout(r, 0));

describe("the bridge, in the order the panel expects", () => {
  it("says hello first, and nothing more until the panel's size", async () => {
    const { conn, control } = bridge();
    expect(conn.sent).toEqual([{ type: "text", msg: { t: "hello", kind: "A", sizeOwner: "dock", readOnly: false } }]);
    await settle();
    expect(control().seeds, "no seed before the panel has a size").toBe(0);
    expect(control().opts).toMatchObject({ target: "ccdeck-claude-0a1b2c3d", pane: "%4", ignoreSize: false, socket: { name: "ccdeck" } });
  });

  it("resizes the pane to the panel, then sends reset and ONE binary seed, then the stream", async () => {
    const { conn, control, text } = bridge();
    text({ t: "size", cols: 100, rows: 30 });
    await vi.waitFor(() => expect(conn.sent.length).toBe(3));
    expect(control().resizes).toEqual([[100, 30]]);
    expect(conn.sent[1]).toEqual({ type: "text", msg: { t: "reset", cols: 100, rows: 30 } });
    expect(conn.sent[2]).toEqual({ type: "binary", data: Buffer.from("SEED1") });
    control().emit("output", Buffer.from("hi"));
    expect(conn.sent[3]).toEqual({ type: "binary", data: Buffer.from("hi") });
  });

  it("holds sizes to 20..500 columns and 5..200 rows, and ignores ones that are not numbers", async () => {
    const { control, text } = bridge();
    text({ t: "size", cols: "wide", rows: 30 });
    text({ t: "size", cols: 9000, rows: 1 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    expect(control().resizes).toEqual([[500, 5]]);
  });

  it("settles a drag into one resize, the last", async () => {
    const { control, text } = bridge();
    text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    for (const cols of [81, 82, 83, 84]) text({ t: "size", cols, rows: 24 });
    expect(control().resizes.length, "nothing yet: debounced").toBe(1);
    await vi.waitFor(() => expect(control().resizes).toEqual([[80, 24], [84, 24]]));
  });

  it("lets the pane own the size in the user's own tmux: no resizes, and the pane's size told", async () => {
    const { conn, control, text } = bridge({ kind: "B", ignoreSize: true, target: "%9", pane: "%9", socket: { path: "/tmp/tmux-1000/default" } });
    expect(conn.sent[0].type === "text" && conn.sent[0].msg).toMatchObject({ sizeOwner: "pane" });
    expect(control().opts.ignoreSize).toBe(true);
    text({ t: "size", cols: 100, rows: 30 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    expect(conn.texts()[1], "the reset carries the pane's size, not the panel's").toEqual({ t: "reset", cols: 120, rows: 40 });
    text({ t: "size", cols: 90, rows: 20 });
    await new Promise(r => setTimeout(r, 20));
    expect(control().resizes, "the panel never resizes somebody else's pane").toEqual([]);
    control().emit("size", { cols: 132, rows: 43 });
    expect(conn.texts().at(-1)).toEqual({ t: "size", cols: 132, rows: 43 });
  });

  it("does not tell a panel that owns the size what size it is", async () => {
    const { conn, control, text } = bridge();
    text({ t: "size", cols: 100, rows: 30 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    control().emit("size", { cols: 100, rows: 30 });
    expect(conn.texts().map(m => m.t)).toEqual(["hello", "reset"]);
  });

  it("tells a panel another view resized its pane, and takes the pane back when it is typed in", async () => {
    // Two tabs on one deck session: tmux sizes the shared window for the
    // latest client, so the other one's xterm must hear the real size or it
    // draws one pane at two sizes.
    const { conn, control, text, handle } = bridge();
    text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    expect(control().resizes).toEqual([[80, 24]]);
    control().emit("size", { cols: 150, rows: 45 });
    expect(conn.texts().at(-1), "the loser is told the pane's real size").toEqual({ t: "size", cols: 150, rows: 45 });
    control().emit("size", { cols: 150, rows: 45 });
    expect(conn.texts().filter(m => m.t === "size"), "once").toHaveLength(1);

    handle.message({ type: "binary", data: Buffer.from("y") });
    expect(control().resizes.at(-1), "typing takes the pane back at this panel's size").toEqual([80, 24]);
    await settle();
    expect(control().inputs.map(String)).toEqual(["y"]);
    // tmux answers with the pane at that size, which is news to the panel's
    // xterm (still at 150×45), so it is told.
    control().emit("size", { cols: 80, rows: 24 });
    expect(conn.texts().at(-1)).toEqual({ t: "size", cols: 80, rows: 24 });
    handle.message({ type: "binary", data: Buffer.from("z") });
    expect(control().resizes, "nothing to take back now").toHaveLength(2);

    control().emit("size", { cols: 100, rows: 30 });
    text({ t: "paste", text: "hello" });
    expect(control().resizes.at(-1), "a paste takes it back too").toEqual([80, 24]);
  });

  it("does not take back a pane on a read-only binding, nor one the user's terminal sizes", async () => {
    const ro = bridge({ readOnly: true });
    ro.text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(ro.control().seeds).toBe(1));
    ro.control().emit("size", { cols: 150, rows: 45 });
    ro.handle.message({ type: "binary", data: Buffer.from("y") });
    expect(ro.control().resizes).toEqual([[80, 24]]);

    const b = bridge({ kind: "B", ignoreSize: true, target: "%9", pane: "%9" });
    b.text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(b.control().seeds).toBe(1));
    b.control().emit("size", { cols: 150, rows: 45 });
    b.handle.message({ type: "binary", data: Buffer.from("y") });
    expect(b.control().resizes).toEqual([]);
  });

  it("claims the pane for the first size, except for a read-only view, which only fits (CCD-23)", async () => {
    const rw = bridge();
    rw.text({ t: "size", cols: 100, rows: 30 });
    await vi.waitFor(() => expect(rw.control().seeds).toBe(1));
    expect(rw.control().claims).toEqual([[100, 30]]);
    const ro = bridge({ readOnly: true });
    ro.text({ t: "size", cols: 100, rows: 30 });
    await vi.waitFor(() => expect(ro.control().seeds).toBe(1));
    expect(ro.control().claims).toEqual([]);
    expect(ro.control().resizes).toEqual([[100, 30]]);
  });

  it("claims before the keys when the pane was taken, and on {t:'claim'} only when it was (CCD-23)", async () => {
    const { control, text, handle } = bridge();
    text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    control().emit("size", { cols: 69, rows: 24 });
    handle.message({ type: "binary", data: Buffer.from("k") });
    expect(control().claims, "the first claim is the opening's").toEqual([[80, 24], [80, 24]]);
    await settle();
    expect(control().inputs.map(String)).toEqual(["k"]);
    text({ t: "claim" });
    expect(control().claims, "not lost any more: nothing").toHaveLength(2);
    control().emit("size", { cols: 69, rows: 24 });
    text({ t: "claim" });
    expect(control().claims).toHaveLength(3);
    text({ t: "claim" });
    expect(control().claims, "once per loss").toHaveLength(3);
  });

  it("does nothing for {t:'claim'} on a read-only view, or the user's own tmux (CCD-23)", async () => {
    const ro = bridge({ readOnly: true });
    ro.text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(ro.control().seeds).toBe(1));
    ro.control().emit("size", { cols: 69, rows: 24 });
    ro.text({ t: "claim" });
    expect(ro.control().claims).toEqual([]);
    const b = bridge({ kind: "B", ignoreSize: true, target: "%9", pane: "%9" });
    b.text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(b.control().seeds).toBe(1));
    b.control().emit("size", { cols: 69, rows: 24 });
    b.text({ t: "claim" });
    expect(b.control().claims).toEqual([]);
  });

  it("a passive refit under a pin is a resize and keeps the loss; the pane landing at the size clears it (CCD-23)", async () => {
    const { control, text } = bridge();
    text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    control().emit("size", { cols: 69, rows: 24 });
    text({ t: "size", cols: 90, rows: 30 });
    await vi.waitFor(() => expect(control().resizes).toHaveLength(2));
    expect(control().resizes.at(-1)).toEqual([90, 30]);
    expect(control().claims, "a refit, not a claim").toHaveLength(1);
    // The pin held: the pane is still at 69. A claim asks for the new size.
    text({ t: "claim" });
    expect(control().claims.at(-1)).toEqual([90, 30]);
    // The pane lands at what was asked: nothing is lost any more.
    control().emit("size", { cols: 90, rows: 30 });
    text({ t: "claim" });
    expect(control().claims).toHaveLength(2);
  });

  it("does not count its own resize, pending or landed, as another view's", async () => {
    const { conn, control, text, handle } = bridge();
    text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    text({ t: "size", cols: 90, rows: 30 });
    // The echo of the first resize, arriving while the second waits out the debounce.
    control().emit("size", { cols: 80, rows: 24 });
    await new Promise(r => setTimeout(r, 20));
    expect(control().resizes.at(-1)).toEqual([90, 30]);
    control().emit("size", { cols: 90, rows: 30 });
    expect(conn.texts().filter(m => m.t === "size"), "the panel is never told its own size").toEqual([]);
    handle.message({ type: "binary", data: Buffer.from("y") });
    expect(control().resizes, "and nothing is taken back").toHaveLength(2);
  });

  it("says the size again after a resize that a size it told the panel may have crossed", async () => {
    // A view whose bytes come late — the deck's own view from another device,
    // over SSH: another view takes the pane to 137×40 and this panel is told,
    // but says its own 180×40 again before that reaches it. Applied in that
    // order, the panel would sit at 137 while the pane went back to 180.
    const { conn, control, text } = bridge();
    const sizes = () => conn.texts().filter(m => m.t === "size");
    text({ t: "size", cols: 180, rows: 40 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    control().emit("size", { cols: 137, rows: 40 });
    expect(sizes()).toEqual([{ t: "size", cols: 137, rows: 40 }]);
    text({ t: "size", cols: 180, rows: 40 });
    await vi.waitFor(() => expect(control().resizes).toHaveLength(2));
    expect(control().resizes.at(-1)).toEqual([180, 40]);
    expect(sizes(), "said again, after the one that crossed").toEqual([
      { t: "size", cols: 137, rows: 40 },
      { t: "size", cols: 180, rows: 40 },
    ]);
    // tmux's answer is not news, and a later resize of the panel's own,
    // with nothing told it in between, says nothing.
    control().emit("size", { cols: 180, rows: 40 });
    text({ t: "size", cols: 170, rows: 40 });
    await vi.waitFor(() => expect(control().resizes).toHaveLength(3));
    control().emit("size", { cols: 170, rows: 40 });
    expect(sizes()).toHaveLength(2);
  });

  it("tells the panel the tmux server's version once, before the first reset, asked as the bridge opens", async () => {
    nextVersion = Promise.resolve([3, 4]);
    try {
      const { conn, control, text } = bridge();
      expect(control().versionAsked, "asked before the panel's size is in").toBe(1);
      text({ t: "size", cols: 80, rows: 24 });
      await vi.waitFor(() => expect(control().seeds).toBe(1));
      control().emit("reseed");
      await vi.waitFor(() => expect(control().seeds).toBe(2));
      await settle();
      expect(conn.texts().map(m => m.t)).toEqual(["hello", "tmux", "reset", "reset"]);
      expect(conn.texts()[1]).toEqual({ t: "tmux", version: "3.4" });
    } finally {
      nextVersion = Promise.resolve(null);
    }
  });

  it("holds the first reset behind a version tmux answers late, and says nothing when it will not say", async () => {
    let answer!: (v: number[] | null) => void;
    nextVersion = new Promise(r => { answer = r; });
    try {
      const late = bridge();
      late.text({ t: "size", cols: 80, rows: 24 });
      await settle();
      expect(late.control().seeds, "the seed waits for the one answer queued ahead of it").toBe(0);
      answer([3, 8]);
      await vi.waitFor(() => expect(late.control().seeds).toBe(1));
      await settle();
      expect(late.conn.texts().map(m => m.t)).toEqual(["hello", "tmux", "reset"]);
    } finally {
      nextVersion = Promise.resolve(null);
    }
    const quiet = bridge();
    quiet.text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(quiet.control().seeds).toBe(1));
    expect(quiet.conn.texts().map(m => m.t)).toEqual(["hello", "reset"]);
  });

  it("passes the panel's colours to tmux for the deck's own pane: valid, once per change, the latest after a cooldown", async () => {
    const { control, text } = bridge({}, { coloursMs: 30 });
    text({ t: "colours", fg: "#e6e6e6", bg: "#14161b" });
    expect(control().colourReports).toEqual([["#e6e6e6", "#14161b"]]);
    text({ t: "colours", fg: "#e6e6e6", bg: "#14161b" });
    text({ t: "colours", fg: "#111111", bg: "#ffffff" });
    text({ t: "colours", fg: "#1f2328", bg: "#fafaf8" });
    expect(control().colourReports, "inside the cooldown nothing more goes out").toHaveLength(1);
    await new Promise(r => setTimeout(r, 50));
    expect(control().colourReports.at(-1), "then the latest, and only it").toEqual(["#1f2328", "#fafaf8"]);
    expect(control().colourReports).toHaveLength(2);
    for (const [fg, bg] of [["#FFFFFF", "#000000"], ["#fff", "#000000"], ["red", "#000000"], [1, 2], ["#ffffff", "#000000; kill-server"]]) {
      text({ t: "colours", fg, bg });
    }
    await new Promise(r => setTimeout(r, 50));
    expect(control().colourReports, "anything but #rrggbb in lowercase is dropped").toHaveLength(2);
  });

  it("never tells the user's own tmux, or a read-only view, any colours", async () => {
    const b = bridge({ kind: "B", ignoreSize: true, target: "%9", pane: "%9" });
    b.text({ t: "colours", fg: "#e6e6e6", bg: "#14161b" });
    const ro = bridge({ readOnly: true });
    ro.text({ t: "colours", fg: "#e6e6e6", bg: "#14161b" });
    await settle();
    expect(b.control().colourReports).toEqual([]);
    expect(ro.control().colourReports).toEqual([]);
  });

  it("re-seeds on 'reseed': reset and seed again, and the stream after", async () => {
    const { conn, control, text } = bridge();
    text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    control().emit("reseed");
    await vi.waitFor(() => expect(control().seeds).toBe(2));
    await settle();
    expect(conn.sent.slice(-2)).toEqual([
      { type: "text", msg: { t: "reset", cols: 80, rows: 24 } },
      { type: "binary", data: Buffer.from("SEED2") },
    ]);
  });

  it("drops a seed that went stale while it was captured, and sends only the newer one", async () => {
    const { conn, control, text } = bridge();
    control().duringSeed = (n) => { if (n === 1) control().emit("reseed"); };
    text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(control().seeds).toBe(2));
    await settle();
    const binaries = conn.sent.filter(s => s.type === "binary").map(s => (s as any).data.toString());
    expect(binaries, "SEED1 was out of date before it was sent").toEqual(["SEED2"]);
    expect(conn.texts().filter(m => m.t === "reset").length).toBe(1);
  });

  it("says why it ended, then closes 1000, and lets the tmux client go", async () => {
    for (const [reason, said] of [["ended", "ended"], ["detached", "detached"], ["error", "error"], ["something new", "error"]]) {
      const { conn, control, text } = bridge();
      text({ t: "size", cols: 80, rows: 24 });
      await vi.waitFor(() => expect(control().seeds).toBe(1));
      control().emit("exit", { reason, message: "no server running on /tmp/tmux-1000/ccdeck" });
      await vi.waitFor(() => expect(conn.closes).toEqual([[1000, said]]));
      const exit = conn.texts().at(-1);
      expect(exit.t).toBe("exit");
      expect(exit.reason, reason).toBe(said);
      expect(JSON.stringify(exit), "tmux's own words, and the path in them, stay in the deck").not.toContain("/tmp");
      if (said === "error") expect(exit.message).toBe("The deck lost its connection to tmux.");
      else expect(exit.message).toBeUndefined();
      expect(control().closes).toBe(1);
    }
  });

  it("says how an ended pane's program ended, when tmux said, and nothing of it for any other ending (internal #104)", async () => {
    for (const [said, sent] of [
      [{ reason: "ended", exitStatus: 0 }, { t: "exit", reason: "ended", exitStatus: 0 }],
      [{ reason: "ended", exitStatus: 3 }, { t: "exit", reason: "ended", exitStatus: 3 }],
      [{ reason: "ended", exitSignal: 9 }, { t: "exit", reason: "ended", exitSignal: 9 }],
      [{ reason: "ended" }, { t: "exit", reason: "ended" }],
      [{ reason: "ended", exitStatus: -1, exitSignal: 0 }, { t: "exit", reason: "ended" }],
      [{ reason: "detached", exitStatus: 0 }, { t: "exit", reason: "detached" }],
    ] as const) {
      const { conn, control, text } = bridge();
      text({ t: "size", cols: 80, rows: 24 });
      await vi.waitFor(() => expect(control().seeds).toBe(1));
      control().emit("exit", said);
      await vi.waitFor(() => expect(conn.closes.length).toBe(1));
      expect(conn.texts().at(-1), JSON.stringify(said)).toEqual(sent);
    }
  });

  it("keeps the status on a pane that died before the panel had a frame, which still says it was not looking", async () => {
    const { conn, control } = bridge();
    control().emit("exit", { reason: "ended", exitStatus: 0 });
    await vi.waitFor(() => expect(conn.closes.length).toBe(1));
    expect(conn.texts().at(-1)).toEqual({ t: "exit", reason: "ended", atOpen: true, exitStatus: 0 });
  });

  it("ignores its own close", async () => {
    const { conn, control } = bridge();
    control().emit("exit", { reason: "closed" });
    await settle();
    expect(conn.texts().map(m => m.t)).toEqual(["hello"]);
  });

  it("shows a pane that died before the panel had a frame its last frame, then says ended — before it was looking", async () => {
    const { conn, control } = bridge();
    control().emit("exit", { reason: "ended" });
    await vi.waitFor(() => expect(conn.closes.length).toBe(1));
    expect(conn.sent.map(s => (s.type === "text" ? s.msg.t : "seed"))).toEqual(["hello", "reset", "seed", "exit"]);
    expect(conn.texts().at(-1)).toEqual({ t: "exit", reason: "ended", atOpen: true });
  });

  it("says a pane that was already dead at attach has ended right after its last frame, not a second later", async () => {
    // An ended session's deck pane, opened read-only for its last frame:
    // tmux's dead-pane subscription only reports once a second, and by then
    // the panel would have drawn the frame as live.
    const { conn, control, text } = bridge({ ignoreSize: true, readOnly: true });
    (control() as any).ready = Promise.resolve({ pane: "%4", cols: 120, rows: 40, dead: true });
    text({ t: "size", cols: 100, rows: 30 });
    await vi.waitFor(() => expect(conn.closes.length).toBe(1));
    expect(conn.sent.map(s => (s.type === "text" ? s.msg.t : "seed"))).toEqual(["hello", "reset", "seed", "exit"]);
    expect(conn.texts().at(-1)).toEqual({ t: "exit", reason: "ended", atOpen: true });
    expect(control().resizes, "a dead pane keeps its own size").toEqual([]);
  });

  it("keeps streaming a pane that was alive at attach", async () => {
    const { conn, control, text } = bridge();
    (control() as any).ready = Promise.resolve({ pane: "%4", cols: 120, rows: 40, dead: false });
    text({ t: "size", cols: 100, rows: 30 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    await settle();
    expect(conn.closes).toEqual([]);
    expect(conn.texts().map(m => m.t)).toEqual(["hello", "reset"]);
  });

  it("says ended without a frame when the pane cannot be captured any more", async () => {
    const { conn, control } = bridge();
    control().seedFails = true;
    control().emit("exit", { reason: "ended" });
    await vi.waitFor(() => expect(conn.closes.length).toBe(1));
    expect(conn.texts().map(m => m.t)).toEqual(["hello", "exit"]);
  });

  it("types binary frames into the pane and pastes paste messages", async () => {
    const { control, handle, text } = bridge();
    handle.message({ type: "binary", data: Buffer.from("\x1b[A") });
    text({ t: "paste", text: "line one\nline two" });
    expect(control().inputs).toEqual([Buffer.from("\x1b[A")]);
    expect(control().pastes).toEqual(["line one\nline two"]);
  });

  it("ignores what it cannot read, and what it has never heard of", async () => {
    const { conn, control, handle, text } = bridge();
    handle.message({ type: "text", data: Buffer.from("{not json") });
    text({ t: "telepathy" });
    text({ t: "paste", text: 42 });
    text(null);
    await settle();
    expect(control().pastes).toEqual([]);
    expect(conn.closes, "a page newer than this deck is not cut off").toEqual([]);
  });

  it("types nothing on a read-only binding, and says so in its hello", async () => {
    const { conn, control, handle, text } = bridge({ readOnly: true });
    expect(conn.texts()[0].readOnly).toBe(true);
    handle.message({ type: "binary", data: Buffer.from("rm -rf /\r") });
    text({ t: "paste", text: "x" });
    expect(control().inputs).toEqual([]);
    expect(control().pastes).toEqual([]);
  });

  it("stops forwarding past 4 MiB unsent, and re-seeds once the socket drains", async () => {
    expect(tb.HIGH_WATER_BYTES).toBe(4 * 1024 * 1024);
    const { conn, socket, control, text } = bridge();
    text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    conn.bufferedAmount = tb.HIGH_WATER_BYTES + 1;
    const before = conn.sent.length;
    control().emit("output", Buffer.from("lost"));
    control().emit("output", Buffer.from("lost too"));
    expect(conn.sent.length, "nothing queued behind a socket that is not reading").toBe(before);
    conn.bufferedAmount = 0;
    socket.emit("drain");
    await vi.waitFor(() => expect(control().seeds).toBe(2));
    await settle();
    expect(conn.sent.slice(before).map(s => (s.type === "text" ? s.msg.t : s.data.toString()))).toEqual(["reset", "SEED2"]);
    control().emit("output", Buffer.from("back"));
    expect(conn.sent.at(-1)).toEqual({ type: "binary", data: Buffer.from("back") });
  });

  it("keeps no more than a window in flight past what the panel parsed, and re-seeds it once it catches up", async () => {
    expect(tb.ACK_WINDOW_BYTES).toBe(512 * 1024);
    const { conn, control, text } = bridge({}, { ackWindow: 100 });
    text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    await settle();
    const binaries = () => conn.sent.filter(x => x.type === "binary").map(x => (x as { data: Buffer }).data.toString());
    text({ t: "ack", bytes: 5 }); // the seed, "SEED1": this panel acknowledges
    const chunk = "x".repeat(60);
    control().emit("output", Buffer.from(chunk)); // 60 in flight
    control().emit("output", Buffer.from(chunk)); // 120: over the window once more is sent
    control().emit("output", Buffer.from("dropped"));
    expect(binaries(), "past the window the stream is let go").toEqual(["SEED1", chunk, chunk]);
    text({ t: "ack", bytes: 5 + 60 }); // 60 still in flight: over half the window
    await settle();
    expect(control().seeds, "not yet: more than half a window is still unparsed").toBe(1);
    text({ t: "ack", bytes: 5 + 120 });
    await vi.waitFor(() => expect(control().seeds).toBe(2));
    await settle();
    expect(binaries().at(-1), "caught up: the screen as it is now").toBe("SEED2");
    control().emit("output", Buffer.from("live"));
    expect(binaries().at(-1)).toBe("live");
  });

  it("counts the window from the last seed, so a seed larger than it neither stops the stream nor re-seeds in a loop", async () => {
    const { conn, control, text } = bridge({}, { ackWindow: 3 });
    text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    await settle();
    text({ t: "ack", bytes: 0 }); // acknowledges, but has not parsed the 5-byte seed yet
    control().emit("output", Buffer.from("ab"));
    control().emit("output", Buffer.from("cd")); // 4 after the seed: over the window of 3
    control().emit("output", Buffer.from("ef"));
    const binaries = conn.sent.filter(x => x.type === "binary").map(x => (x as { data: Buffer }).data.toString());
    expect(binaries, "the seed's own size is not held against the output after it").toEqual(["SEED1", "ab", "cd"]);
    text({ t: "ack", bytes: 9 });
    await vi.waitFor(() => expect(control().seeds).toBe(2));
    text({ t: "ack", bytes: 14 }); // SEED2 parsed
    control().emit("output", Buffer.from("gh"));
    await settle();
    expect(control().seeds, "one reseed for one fall behind, not one per ack").toBe(2);
    expect(conn.sent.at(-1)).toEqual({ type: "binary", data: Buffer.from("gh") });
  });

  it("never holds a page that does not acknowledge to the window, and believes no ack past what was sent", async () => {
    const { conn, control, text } = bridge({}, { ackWindow: 10 });
    text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    await settle();
    for (let i = 0; i < 5; i++) control().emit("output", Buffer.from("0123456789"));
    expect(conn.sent.filter(x => x.type === "binary"), "an older page gets every byte, as before").toHaveLength(6);
    text({ t: "ack", bytes: 10_000 });
    text({ t: "ack", bytes: -3 });
    text({ t: "ack", bytes: "55" });
    control().emit("output", Buffer.from("still here"));
    expect(conn.sent.at(-1)).toEqual({ type: "binary", data: Buffer.from("still here") });
  });

  it("lets the tmux client go and says nothing more when the socket goes away", async () => {
    const { conn, control, handle, text } = bridge();
    text({ t: "size", cols: 80, rows: 24 });
    await vi.waitFor(() => expect(control().seeds).toBe(1));
    handle.closed(1006, "");
    expect(control().closes).toBe(1);
    const before = conn.sent.length;
    control().emit("output", Buffer.from("late"));
    control().emit("exit", { reason: "ended" });
    await settle();
    expect(conn.sent.length).toBe(before);
  });

  it("says server-shutdown and closes 1001 when the deck goes away", () => {
    const { conn, control, handle } = bridge();
    handle.shutdown("server-shutdown");
    expect(conn.texts().at(-1)).toEqual({ t: "exit", reason: "server-shutdown" });
    expect(conn.closes).toEqual([[1001, "server-shutdown"]]);
    expect(control().closes).toBe(1);
  });

  it("says the sentence and closes 1000 when the switch in Settings goes off", () => {
    const { conn, control, handle } = bridge();
    handle.shutdown("error", "The terminal was turned off in Settings.");
    expect(conn.texts().at(-1)).toEqual({ t: "exit", reason: "error", message: "The terminal was turned off in Settings." });
    expect(conn.closes).toEqual([[1000, "error"]]);
    expect(control().closes).toBe(1);
  });

  it("ends with an error, not a throw, when the tmux client cannot be opened", () => {
    const conn = new FakeConn();
    tb.terminalBridge({ conn, socket: new EventEmitter(), binding: { kind: "A" }, open: () => { throw new TypeError("openControl needs the tmux binary"); } });
    expect(conn.texts().map(m => m.t)).toEqual(["hello", "exit"]);
    expect(conn.texts()[1]).toEqual({ t: "exit", reason: "error", message: "The deck lost its connection to tmux." });
  });
});
