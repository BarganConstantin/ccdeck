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
});
