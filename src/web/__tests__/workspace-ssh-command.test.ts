import { Readable } from "node:stream";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error Server modules are exercised through their JavaScript interface.
import { workspaceSshRequest } from "../../server/workspace-ssh-command.mjs";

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
});
