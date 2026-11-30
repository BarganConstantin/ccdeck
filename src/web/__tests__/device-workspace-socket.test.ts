import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error Server module.
import { relayDeviceWorkspace } from "../../server/device-workspace-socket.mjs";
// @ts-expect-error Server module.
import { acceptKey } from "../../server/ws-frames.mjs";

const key = "dGhlIHNhbXBsZSBub25jZQ==";
const ticket = "a".repeat(43);

function fixture() {
  const writes: Buffer[] = [];
  const socket = Object.assign(new PassThrough(), {
    setTimeout: vi.fn(),
    write: (data: Uint8Array | string) => { writes.push(Buffer.from(data)); return true; },
    end: vi.fn((data?: string) => { if (data) writes.push(Buffer.from(data)); }),
  });
  // The two directions are independent, as they are on a TCP socket.
  const browserFrames = new PassThrough();
  socket.pipe = browserFrames.pipe.bind(browserFrames) as typeof socket.pipe;
  const stream = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: undefined,
    kill: vi.fn(),
  });
  const input: Buffer[] = [];
  stream.stdin.on("data", bytes => input.push(bytes));
  const onClose = vi.fn();
  const relay = relayDeviceWorkspace({
    socket, head: Buffer.from("early browser bytes"), key, port: 4317, ticket, connect: async () => stream, onClose,
  });
  return { relay, input, writes, stream, browserFrames, onClose, socket };
}

describe("Workspace socket over SSH", () => {
  it("negotiates only the destination's loopback Workspace socket, then preserves bytes in both directions", async () => {
    const f = fixture();
    await Promise.resolve();
    await new Promise(resolve => setImmediate(resolve));
    const request = Buffer.concat(f.input).toString();
    expect(request).toContain(`GET /api/terminal/attach?ticket=${ticket} HTTP/1.1\r\n`);
    expect(request).toContain("Host: 127.0.0.1:4317\r\nOrigin: http://127.0.0.1:4317\r\n");
    f.stream.stdout.write("HTTP/1.1 101 Switching Protocols\r\n");
    expect(f.writes).toEqual([]);
    f.stream.stdout.write(`Sec-WebSocket-Accept: ${acceptKey(key)}\r\nSet-Cookie: destination=ignored\r\n\r\nseed`);
    expect(Buffer.concat(f.writes).toString()).toMatch(/^HTTP\/1\.1 101[\s\S]+\r\n\r\nseed$/);
    expect(Buffer.concat(f.writes).toString()).not.toContain("Set-Cookie");
    f.browserFrames.write("more browser bytes");
    expect(Buffer.concat(f.input).toString()).toContain("early browser bytesmore browser bytes");
    f.stream.stdout.write("output");
    expect(Buffer.concat(f.writes).toString()).toMatch(/seedoutput$/);
    const closed = once(f.socket, "close");
    f.relay.shutdown();
    await closed;
    expect(f.onClose).toHaveBeenCalledTimes(1);
  });

  it("refuses a destination without an accepted handshake and never exposes its response", async () => {
    const f = fixture();
    await new Promise(resolve => setImmediate(resolve));
    f.stream.stdout.write("HTTP/1.1 302 Moved\r\nLocation: http://127.0.0.1:9999/\r\n\r\n");
    expect(Buffer.concat(f.writes).toString()).toMatch(/^HTTP\/1\.1 503/);
    expect(Buffer.concat(f.writes).toString()).not.toContain("Location");
    expect(f.onClose).toHaveBeenCalledTimes(1);
  });
});
