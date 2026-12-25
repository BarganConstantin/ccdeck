// A deck reached over plain http on the LAN is not a secure context: there
// `crypto.randomUUID` is missing, though `crypto.getRandomValues` works.
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomId } from "../random-id";

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SERVER = /^[A-Za-z0-9_-]{1,128}$/;
const original = Object.getOwnPropertyDescriptor(crypto, "randomUUID") ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(crypto), "randomUUID");

function setUuid(value: unknown) {
  Object.defineProperty(crypto, "randomUUID", { value, configurable: true, writable: true });
}
afterEach(() => {
  vi.unstubAllGlobals();
  if (original) Object.defineProperty(crypto, "randomUUID", original);
  else delete (crypto as unknown as Record<string, unknown>).randomUUID;
});

describe("randomId over the LAN", () => {
  it("makes version 4 UUIDs, all different and all fit for the server, when randomUUID is missing", () => {
    setUuid(undefined);
    const ids = Array.from({ length: 1000 }, () => randomId());
    for (const id of ids) {
      expect(id).toMatch(V4);
      expect(id).toMatch(SERVER);
    }
    expect(new Set(ids).size).toBe(1000);
  });

  it("does the same when randomUUID throws", () => {
    setUuid(() => { throw new Error("insecure context"); });
    const ids = Array.from({ length: 1000 }, () => randomId());
    for (const id of ids) {
      expect(id).toMatch(V4);
      expect(id).toMatch(SERVER);
    }
    expect(new Set(ids).size).toBe(1000);
  });

  it("returns randomUUID's own value when it exists", () => {
    setUuid(() => "11111111-2222-4333-8444-555555555555");
    expect(randomId()).toBe("11111111-2222-4333-8444-555555555555");
  });

  it("still returns a usable id with no crypto functions at all", () => {
    vi.stubGlobal("crypto", {});
    const id = randomId();
    expect(id.length).toBeGreaterThan(0);
    expect(id).toMatch(SERVER);
  });
});
