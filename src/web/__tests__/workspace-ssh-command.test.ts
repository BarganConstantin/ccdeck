import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error Server modules are exercised through their JavaScript interface.
import { workspaceSshRequest } from "../../server/workspace-ssh-command.mjs";
// @ts-expect-error Server modules are exercised through their JavaScript interface.
import { askDeck } from "../../server/deck-client.mjs";

const ticket = "A".repeat(43);
const deck = { port: 4321, token: "destination-only" };
const cwd = resolve("ssh-project");
const key = "d6a7a663-175e-402f-a6d9-bf46b5551795";
const input = (question: object) => Readable.from([JSON.stringify({ version: 1, ...question })]);
const answer = (body: object) => ({ ok: true, status: 200, body });

describe("the destination's Workspace SSH command", () => {
  it("opens the matching provider's session in its destination folder", async () => {
    const discover = vi.fn().mockResolvedValue(deck);
    const ask = vi.fn()
      .mockResolvedValueOnce(answer({ sessions: [
        { id: "same", provider: "claude", cwd: resolve("other-project") },
        { id: "same", provider: "codex", cwd },
      ] }))
      .mockResolvedValueOnce(answer({ ok: true, ticket }));
    const result = await workspaceSshRequest(input({ action: "open", provider: "codex", sessionId: "same", cwd: "forged" }), { discover, ask });
    expect(ask).toHaveBeenNthCalledWith(1, deck, { path: "/api/sessions" });
    expect(ask).toHaveBeenNthCalledWith(2, deck, {
      method: "POST", path: "/api/terminal/open", body: { sessionId: "same", provider: "codex", cwd }, timeoutMs: 15_000,
    });
    expect(result).toEqual({ version: 1, ok: true, port: 4321, sessionId: "same", ticket });
  });

  it("forwards stable launch identity and only supported launch fields", async () => {
    const ask = vi.fn().mockResolvedValue(answer({ ok: true, sessionId: "new", ticket }));
    const result = await workspaceSshRequest(input({
      action: "launch", agent: "claude", cwd, key, options: { skipPermissions: true },
    }), { discover: async () => deck, ask });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(deck, {
      method: "POST", path: "/api/terminal/launch", body: { agent: "claude", cwd, key }, timeoutMs: 15_000,
    });
    expect(result).toEqual({ version: 1, ok: true, port: 4321, sessionId: "new", launchKey: key, ticket });
  });

  it("keeps a launch identifiable while Codex has not written its conversation ID", async () => {
    const ask = vi.fn().mockResolvedValue(answer({ ok: true, ticket }));
    const result = await workspaceSshRequest(input({ action: "launch", agent: "codex", cwd, key }), {
      discover: async () => deck, ask,
    });
    expect(result).toEqual({ version: 1, ok: true, port: 4321, sessionId: null, launchKey: key, ticket });
  });

  it("has no terminal fallback for a different or missing session", async () => {
    const ask = vi.fn().mockResolvedValue(answer({ sessions: [{ id: "same", provider: "claude", cwd }] }));
    const result = await workspaceSshRequest(input({ action: "open", provider: "codex", sessionId: "same" }), { discover: async () => deck, ask });
    expect(result).toEqual({ version: 1, ok: false, code: "session_unavailable" });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("rejects oversized requests, unknown actions, and relative launch folders before discovery", async () => {
    const discover = vi.fn();
    for (const stream of [
      Readable.from([Buffer.alloc(8193)]),
      input({ action: "stop", sessionId: "same" }),
      input({ action: "launch", agent: "codex", cwd: "project", key }),
    ]) {
      await expect(workspaceSshRequest(stream, { discover })).resolves.toEqual({ version: 1, ok: false, code: "bad_request" });
    }
    expect(discover).not.toHaveBeenCalled();
  });

  it("returns a typed refusal when the destination cannot attach", async () => {
    const ask = vi.fn()
      .mockResolvedValueOnce(answer({ sessions: [{ id: "one", provider: "claude", cwd }] }))
      .mockResolvedValueOnce(answer({ ok: false, target: { kind: "C" } }));
    await expect(workspaceSshRequest(input({ action: "open", provider: "claude", sessionId: "one" }), {
      discover: async () => deck, ask,
    })).resolves.toEqual({ version: 1, ok: false, code: "not_attachable" });
  });

  describe("rename", () => {
    const sid = "0b9a2f7e-1c3d-4e5f-8a9b-0c1d2e3f4a5b";
    const sent = (ask: ReturnType<typeof vi.fn>, n = 1) => ask.mock.calls[n - 1];

    it("names the session through this machine's deck, by its own name route", async () => {
      const ask = vi.fn().mockResolvedValue(answer({ ok: true, name: "Fix login" }));
      const result = await workspaceSshRequest(input({ action: "rename", provider: "claude", sessionId: sid, name: "  Fix \n login " }), { discover: async () => deck, ask });
      expect(ask).toHaveBeenCalledTimes(1);
      expect(sent(ask)).toEqual([deck, {
        method: "POST", path: "/api/session-name", body: { provider: "claude", sessionId: sid, name: "Fix login", syncProvider: true }, timeoutMs: 15_000,
      }]);
      expect(result).toEqual({ version: 1, ok: true, name: "Fix login" });
    });

    it("clears the name with an empty one or null, and cuts a long one at 120 characters", async () => {
      const ask = vi.fn().mockResolvedValue(answer({ ok: true, name: null }));
      for (const name of ["", null, "   "]) {
        await workspaceSshRequest(input({ action: "rename", provider: "codex", sessionId: sid, name }), { discover: async () => deck, ask });
      }
      for (const call of ask.mock.calls) expect(call[1].body).toEqual({ provider: "codex", sessionId: sid, name: null, syncProvider: true });
      ask.mockClear();
      await workspaceSshRequest(input({ action: "rename", provider: "claude", sessionId: sid, name: "é".repeat(3000) }), { discover: async () => deck, ask });
      expect([...sent(ask)[1].body.name]).toHaveLength(120);
      // Past the 8 KiB the command reads, the request is refused unread.
      const discover = vi.fn();
      await expect(workspaceSshRequest(input({ action: "rename", provider: "claude", sessionId: sid, name: "x".repeat(10_000) }), { discover })).resolves.toEqual({ version: 1, ok: false, code: "bad_request" });
      expect(discover).not.toHaveBeenCalled();
    });

    it("keeps a Claude name under the deck's alone when Claude will not take it, as the page does", async () => {
      const ask = vi.fn()
        .mockResolvedValueOnce({ ok: false, status: 409, body: { ok: false, reason: "provider_name_not_saved" } })
        .mockResolvedValueOnce(answer({ ok: true, name: "n" }));
      const result = await workspaceSshRequest(input({ action: "rename", provider: "claude", sessionId: sid, name: "n" }), { discover: async () => deck, ask });
      expect(ask.mock.calls.map(c => c[1].body.syncProvider)).toEqual([true, false]);
      expect(result).toEqual({ version: 1, ok: true, name: "n" });
      const codex = vi.fn().mockResolvedValue({ ok: false, status: 409, body: { ok: false, reason: "provider_name_not_saved" } });
      await expect(workspaceSshRequest(input({ action: "rename", provider: "codex", sessionId: sid, name: "n" }), { discover: async () => deck, ask: codex }))
        .resolves.toEqual({ version: 1, ok: false, code: "provider_name_not_saved" });
      expect(codex).toHaveBeenCalledTimes(1);
    });

    it("says what failed in words the deck here can read, and no_deck when none runs", async () => {
      const ask = vi.fn().mockResolvedValue({ ok: false, status: 500, body: { ok: false, reason: "not_saved" } });
      await expect(workspaceSshRequest(input({ action: "rename", provider: "claude", sessionId: sid, name: "n" }), { discover: async () => deck, ask }))
        .resolves.toEqual({ version: 1, ok: false, code: "not_saved" });
      const gone = vi.fn().mockResolvedValue({ ok: false, status: 0, body: null });
      await expect(workspaceSshRequest(input({ action: "rename", provider: "claude", sessionId: sid, name: "n" }), { discover: async () => deck, ask: gone }))
        .resolves.toEqual({ version: 1, ok: false, code: "rename_failed" });
      await expect(workspaceSshRequest(input({ action: "rename", provider: "claude", sessionId: sid, name: "n" }), { discover: async () => null }))
        .resolves.toEqual({ version: 1, ok: false, code: "no_deck" });
    });

    it("refuses a request that is not a rename before it looks for a deck", async () => {
      const discover = vi.fn();
      for (const q of [
        { provider: "opencode", sessionId: sid, name: "n" }, { provider: "claude", sessionId: "../etc/passwd", name: "n" },
        { provider: "claude", sessionId: "a b", name: "n" }, { provider: "claude", sessionId: "$(id)", name: "n" },
        { provider: "claude", sessionId: "x".repeat(200), name: "n" }, { provider: "claude", sessionId: sid, name: 5 },
        { provider: "claude", sessionId: sid, name: { a: 1 } }, { provider: "claude", name: "n" },
      ]) {
        await expect(workspaceSshRequest(input({ action: "rename", ...q }), { discover })).resolves.toEqual({ version: 1, ok: false, code: "bad_request" });
      }
      expect(discover).not.toHaveBeenCalled();
    });
  });

  describe("image", () => {
    const png = (extra = 100) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(extra, 3)]);
    const picture = (bytes: Buffer) => input({ action: "image", data: bytes.toString("base64") });
    const saved = { ok: true, status: 200, body: { ok: true, path: "/home/ana/.ccdeck/chat-images/x.png" } };

    it("hands the bytes to the deck's image route with its token's client and answers the path and platform", async () => {
      const bytes = png();
      const ask = vi.fn().mockResolvedValue(saved);
      const result = await workspaceSshRequest(picture(bytes), { discover: async () => deck, ask });
      expect(ask).toHaveBeenCalledTimes(1);
      const [rec, options] = ask.mock.calls[0];
      expect(rec).toBe(deck);
      expect(options).toMatchObject({ method: "POST", path: "/api/terminal/image" });
      expect(Buffer.compare(options.rawBody, bytes)).toBe(0);
      expect(result).toEqual({ version: 1, ok: true, path: "/home/ana/.ccdeck/chat-images/x.png", platform: process.platform });
    });

    it("refuses what is not a picture, a picture too large, and bad base64, before asking the deck", async () => {
      const ask = vi.fn();
      const discover = vi.fn().mockResolvedValue(deck);
      expect(await workspaceSshRequest(picture(Buffer.from("plain text, not a picture")), { discover, ask })).toEqual({ version: 1, ok: false, code: "not-image" });
      expect(await workspaceSshRequest(picture(png(20 * 1024 * 1024)), { discover, ask })).toEqual({ version: 1, ok: false, code: "too-large" });
      for (const data of ["not base64!!", "abc", "====", ""]) {
        expect(await workspaceSshRequest(input({ action: "image", data }), { discover, ask })).toEqual({ version: 1, ok: false, code: "bad_request" });
      }
      expect(await workspaceSshRequest(input({ action: "image" }), { discover, ask })).toEqual({ version: 1, ok: false, code: "bad_request" });
      expect(ask).not.toHaveBeenCalled();
    });

    it("maps the deck's refusals", async () => {
      const run = (reply: object) => workspaceSshRequest(picture(png()), { discover: async () => deck, ask: async () => reply as never });
      expect(await run({ ok: false, status: 404, body: null })).toEqual({ version: 1, ok: false, code: "terminal_unavailable" });
      expect(await run({ ok: false, status: 409, body: { ok: false, code: "not-installed" } })).toEqual({ version: 1, ok: false, code: "engine-unavailable" });
      expect(await run({ ok: false, status: 500, body: { ok: false, code: "failed" } })).toEqual({ version: 1, ok: false, code: "failed" });
      expect(await run({ ok: false, status: 0, body: null, reason: "timeout" })).toEqual({ version: 1, ok: false, code: "failed" });
      expect(await run({ ok: true, status: 200, body: { ok: true, path: "relative" } })).toEqual({ version: 1, ok: false, code: "failed" });
    });

    it("answers no_deck when no deck runs there", async () => {
      const ask = vi.fn();
      expect(await workspaceSshRequest(picture(png()), { discover: async () => null, ask })).toEqual({ version: 1, ok: false, code: "no_deck" });
      expect(ask).not.toHaveBeenCalled();
    });

    it("lets only an image question past 8 KiB, and not past its own cap", async () => {
      const discover = vi.fn().mockResolvedValue(deck);
      const ask = vi.fn().mockResolvedValue(saved);
      // 1 MiB of picture is fine as an image question…
      expect((await workspaceSshRequest(picture(png(1024 * 1024)), { discover, ask })).ok).toBe(true);
      // …but the same weight under any other action keeps the 8 KiB cap.
      const pad = "x".repeat(9000);
      for (const q of [
        { action: "open", provider: "claude", sessionId: "s", pad },
        { action: "launch", agent: "claude", cwd: resolve("p"), key, pad },
        { action: "rename", provider: "claude", sessionId: "0b9a2f7e-1c3d-4e5f-8a9b-0c1d2e3f4a5b", name: "n", pad },
      ]) {
        expect(await workspaceSshRequest(input(q), { discover, ask })).toEqual({ version: 1, ok: false, code: "bad_request" });
      }
      // Past the image cap: bad_request, nothing asked.
      const calls = ask.mock.calls.length;
      const huge = Buffer.from(JSON.stringify({ version: 1, action: "image", data: "A".repeat(28 * 1024 * 1024) }));
      expect(await workspaceSshRequest(Readable.from([huge]), { discover, ask })).toEqual({ version: 1, ok: false, code: "bad_request" });
      expect(ask.mock.calls.length).toBe(calls);
    });
  });
});

describe("askDeck with a raw body", () => {
  function stand(reply: string) {
    const sent: { options?: any; chunks: Buffer[] } = { chunks: [] };
    const request = (options: any, onResponse: (res: any) => void) => {
      sent.options = options;
      const req: any = new EventEmitter();
      req.write = (c: Buffer | string) => { sent.chunks.push(Buffer.from(c)); };
      req.end = () => {
        const res: any = new EventEmitter();
        res.statusCode = 200; res.complete = true; res.setEncoding = () => {};
        onResponse(res);
        res.emit("data", reply); res.emit("end");
      };
      req.destroy = () => {};
      return req;
    };
    return { sent, request };
  }

  it("sends the bytes as they are, as octet-stream", async () => {
    const { sent, request } = stand('{"ok":true,"path":"/x"}');
    const bytes = Buffer.from([0x89, 0x50, 0, 255, 1]);
    const r = await askDeck({ port: 1, token: "t" }, { method: "POST", path: "/api/terminal/image", rawBody: bytes, request });
    expect(r).toEqual({ ok: true, status: 200, body: { ok: true, path: "/x" } });
    expect(sent.options.headers["content-type"]).toBe("application/octet-stream");
    expect(sent.options.headers["content-length"]).toBe("5");
    expect(Buffer.compare(Buffer.concat(sent.chunks), bytes)).toBe(0);
  });

  it("keeps JSON for a body, unchanged", async () => {
    const { sent, request } = stand("{}");
    await askDeck({ port: 1, token: "t" }, { method: "POST", path: "/p", body: { a: 1 }, request });
    expect(sent.options.headers["content-type"]).toBe("application/json");
    expect(Buffer.concat(sent.chunks).toString()).toBe('{"a":1}');
  });
});
