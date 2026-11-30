import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error desktop JavaScript is untyped.
import { openMemoryFileInApp } from "../../../desktop/deck-link.mjs";

const deck = { port: 4317, token: "fixture" };
const ref = { session: "session-1", provider: "codex", path: resolve("in scope", "AGENTS.md") };

describe("the desktop memory file opener", () => {
  it("asks the current deck to revalidate the session and opens the returned path", async () => {
    const path = resolve("in scope", "instructions.md");
    const ask = vi.fn(async (_deck: typeof deck, _route: string) => ({ status: 200, json: { path } }));
    const openPath = vi.fn(async (_path: string) => "");
    expect(await openMemoryFileInApp(deck, ref, { ask, openPath, canOpen: () => true })).toBe(true);
    expect(openPath.mock.calls).toEqual([[path]]);
    const url = new URL(String(ask.mock.calls[0]?.[1]), "http://localhost");
    expect(url.pathname).toBe("/api/session/memory-file");
    expect(Object.fromEntries(url.searchParams)).toEqual({ ...ref, editor: "1" });
  });

  it("does not open a refused, unexpected or stale file", async () => {
    for (const [status, path, allowed] of [
      [404, ref.path, true],
      [200, "https://example.invalid/AGENTS.md", true],
      [200, "//host/share/AGENTS.md", true],
      [200, resolve("script.exe"), true],
      [200, ref.path, false],
    ] as const) {
      const openPath = vi.fn();
      const ask = vi.fn(async () => ({ status, json: { path } }));
      expect(await openMemoryFileInApp(deck, ref, { ask, openPath, canOpen: () => allowed })).toBe(false);
      expect(openPath).not.toHaveBeenCalled();
    }
  });

  it("reports native app errors without exposing platform diagnostics", async () => {
    const ask = vi.fn(async () => ({ status: 200, json: { path: ref.path } }));
    const openPath = vi.fn(async () => "No association");
    expect(await openMemoryFileInApp(deck, ref, { ask, openPath, canOpen: () => true })).toBe(false);
  });
});
