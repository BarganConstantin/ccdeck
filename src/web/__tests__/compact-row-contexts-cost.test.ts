// The Sessions list works out every row's second line on each render. Rows
// that read alike get their start time, and alike rows that share the same
// second also get a short id tail. That used to draw the clock of every pair
// of rows, twice, on every render: with 66 alike sessions in one folder the
// main window spent seconds of a cold start formatting times, before its
// terminal could show. Each row's clock is now drawn once.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Row } from "../components/SessionList";

const drawn = vi.hoisted(() => ({ clocks: 0 }));
vi.mock("../i18n/format", async importOriginal => {
  const real = await importOriginal<typeof import("../i18n/format")>();
  return {
    ...real,
    clockTime: (...args: Parameters<typeof real.clockTime>) => {
      drawn.clocks += 1;
      return real.clockTime(...args);
    },
  };
});

const { compactRowContexts } = await import("../rail-row-copy");

const T0 = new Date(2026, 11, 15, 9, 41, 0).getTime();
const row = (over: Partial<Row> = {}): Row => ({
  sessionId: "session-a", label: "Billing", folder: "web-api",
  task: "Fix the invoice totals", state: "active", toolCount: 0, cost: 0,
  startedAt: T0, lastActivity: T0,
  plan: null, planTitle: "", ...over,
});

describe("Sessions list second lines for look-alike rows", () => {
  beforeEach(() => { drawn.clocks = 0; });

  it("draws each look-alike row's clock once, not once per pair of rows", () => {
    // Forty alike sessions started within one minute, one second apart.
    const rows = Array.from({ length: 40 }, (_, i) => row({
      sessionId: `s-${String(i).padStart(4, "0")}-${i}`,
      startedAt: T0 + i * 1000,
    }));
    const out = compactRowContexts(rows);
    expect(drawn.clocks).toBeLessThanOrEqual(rows.length);
    for (const r of rows) {
      expect(out.get(r.sessionId)?.twin).toBe("second");
      expect(out.get(r.sessionId)?.idTail).toBeUndefined();
    }
  });

  it("still gives an id tail only to rows that read the same down to the second", () => {
    const rows = [
      // Same provider, the same task in other case and spacing, same second.
      row({ sessionId: "a-1111-aaaa", task: "Fix the invoice totals", startedAt: T0 + 5000 }),
      row({ sessionId: "b-2222-bbbb", task: "  fix the INVOICE totals ", startedAt: T0 + 5000 }),
      // Same task, another second: told apart by the clock alone.
      row({ sessionId: "c-3333-cccc", startedAt: T0 + 6000 }),
      // Another provider at the same second: the avatar tells it apart.
      row({ sessionId: "d-4444-dddd", provider: "codex", startedAt: T0 + 5000 }),
      row({ sessionId: "e-5555-eeee", provider: "codex", startedAt: T0 + 7000 }),
    ];
    const out = compactRowContexts(rows);
    expect(out.get("a-1111-aaaa")?.idTail).toBe("aaaa");
    expect(out.get("b-2222-bbbb")?.idTail).toBe("bbbb");
    expect(out.get("c-3333-cccc")?.idTail).toBeUndefined();
    expect(out.get("d-4444-dddd")?.idTail).toBeUndefined();
    expect(out.get("e-5555-eeee")?.idTail).toBeUndefined();
    for (const r of rows) expect(out.get(r.sessionId)?.twin).toBe("second");
  });
});
