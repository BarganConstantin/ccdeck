// "Always deliver for this session", the page's half that needs no screen: the
// page's copy of the deck's list (held-deliver.ts), which held-message blocks
// are pressed by themselves, and the quiet it brings (no chime, no tab
// notification) for a held message and for nothing else of that session.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  autoDeliverBlocks, claimHeldDeliver, heldDeliverState, isQuietHeld, loadHeldDeliver, resetHeldDeliverForTest,
  setHeldDeliver, showCardFor, deliverRow,
} from "../held-deliver";
import { chimeFor } from "../sound";
import { noticesFor } from "../notify";
import type { BlockedSession } from "../ambient-counts";
import { t } from "../i18n";

const HELD = "A message from another session needs your approval";
const block = (id: string, message = HELD, since = 1000): BlockedSession => ({ id, label: id, waiting: { kind: "permission", message, since } });
const PERM = "Claude needs your permission to use Bash";

beforeEach(() => resetHeldDeliverForTest());
afterEach(() => vi.unstubAllGlobals());

describe("the page's copy of the list", () => {
  it("adopts what the deck says, from a parsed frame or its text, and keeps strings only", () => {
    loadHeldDeliver({ sessions: ["a", 3, "b"] });
    expect([...heldDeliverState().sessions]).toEqual(["a", "b"]);
    loadHeldDeliver(JSON.stringify({ sessions: ["c"] }));
    expect([...heldDeliverState().sessions]).toEqual(["c"]);
    loadHeldDeliver("not json");
    loadHeldDeliver({ nope: true });
    expect([...heldDeliverState().sessions]).toEqual(["c"]);
  });

  it("replaces the state only when the list changed", () => {
    loadHeldDeliver({ sessions: ["a"] });
    const first = heldDeliverState();
    loadHeldDeliver({ sessions: ["a"] });
    expect(heldDeliverState()).toBe(first);
  });

  it("setHeldDeliver shows at once, posts the one session, and slides back when the deck refuses", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, sessions: ["s1"] }) });
    vi.stubGlobal("fetch", fetchMock);
    setHeldDeliver("s1", true);
    expect(heldDeliverState().sessions.has("s1")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/held-deliver");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST" });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ sessionId: "s1", on: true });
    await vi.waitFor(() => expect(heldDeliverState().sessions.has("s1")).toBe(true));

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ ok: false }) }));
    setHeldDeliver("s2", true);
    expect(heldDeliverState().sessions.has("s2")).toBe(true);
    await vi.waitFor(() => expect(heldDeliverState().sessions.has("s2")).toBe(false));
  });

  it("a claim is true when granted, false on a 409, and an error otherwise", async () => {
    const answer = (status: number) => vi.fn().mockResolvedValue({ ok: status === 200, status, json: async () => ({ ok: status === 200 }) });
    vi.stubGlobal("fetch", answer(200));
    await expect(claimHeldDeliver("s1", 5)).resolves.toBe(true);
    const f = answer(409);
    vi.stubGlobal("fetch", f);
    await expect(claimHeldDeliver("s1", 5)).resolves.toBe(false);
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ sessionId: "s1", since: 5 });
    vi.stubGlobal("fetch", answer(500));
    await expect(claimHeldDeliver("s1", 5)).rejects.toBeTruthy();
  });
});

describe("which blocks are pressed by themselves", () => {
  const remembered = new Set(["a", "b"]);
  const waiting = [block("a"), block("b", PERM), block("c"), block("a", HELD, 2000)];

  it("the held messages of remembered Claude sessions, and nothing else", () => {
    expect(autoDeliverBlocks(waiting, remembered, () => "claude").map(b => `${b.id}@${b.waiting.since}`)).toEqual(["a@1000", "a@2000"]);
    expect(autoDeliverBlocks(waiting, remembered, () => undefined)).toHaveLength(2);
    expect(autoDeliverBlocks(waiting, remembered, id => (id === "a" ? "codex" : "claude"))).toEqual([]);
    expect(autoDeliverBlocks(waiting, new Set(), () => "claude")).toEqual([]);
  });

  it("a block asked as a question or an idle turn is never one", () => {
    const asked: BlockedSession = { id: "a", label: "a", waiting: { kind: "asked", message: HELD, since: 1 } };
    expect(autoDeliverBlocks([asked], remembered, () => "claude")).toEqual([]);
  });

  it("is quiet for a held message of a remembered session, until its card is asked for", () => {
    expect(isQuietHeld(block("a"), remembered, new Set())).toBe(true);
    expect(isQuietHeld(block("a", PERM), remembered, new Set())).toBe(false);
    expect(isQuietHeld(block("c"), remembered, new Set())).toBe(false);
    expect(isQuietHeld(block("a"), remembered, new Set(["a@1000"]))).toBe(false);
    expect(isQuietHeld(block("a", HELD, 2000), remembered, new Set(["a@1000"]))).toBe(true);
  });

  it("a card asked for stays asked for until the block is gone", () => {
    showCardFor("a@1000");
    expect(heldDeliverState().shown.has("a@1000")).toBe(true);
    showCardFor("a@1000");
    loadHeldDeliver({ sessions: ["a"] });
    expect(heldDeliverState().shown.has("a@1000")).toBe(true);
  });
});

describe("quiet", () => {
  const env = (name: string, sid: string, message?: string) => ({ payload: { hook_event_name: name, session_id: sid, ...(message ? { message } : null) } });

  it("no chime for a held message of a remembered session; a permission prompt of it still chimes", () => {
    const remembered = new Set(["a"]);
    expect(chimeFor(env("Notification", "a", HELD), false, new Set(), remembered)).toBeNull();
    expect(chimeFor(env("Notification", "a", PERM), false, new Set(), remembered)).toBe("needs-input");
    expect(chimeFor(env("Stop", "a"), false, new Set(), remembered)).toBe("done");
    expect(chimeFor(env("Notification", "z", HELD), false, new Set(), remembered)).toBe("needs-input");
    expect(chimeFor(env("Notification", "a", HELD), false)).toBe("needs-input");
  });

  it("no tab notification for a held message of a remembered session; its permission prompt still notifies", () => {
    const remembered = new Set(["a"]);
    const out = noticesFor([block("a"), block("a", PERM, 2000), block("c")], new Set(), false, true, new Set(), 0, 0, remembered);
    expect(out.map(n => n.sessionId)).toEqual(["a", "c"]);
    expect(out[0].key).toContain("2000");
    expect(noticesFor([block("a")], new Set(), false, true, new Set(), 0, 0)).toHaveLength(1);
  });
});

describe("the menus' one toggle row", () => {
  it("offers Always deliver while off, and while on it reads Stop and forgets the session", () => {
    expect(deliverRow("a", false).label).toBe(t("board.chat.alert.alwaysDeliver"));
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, sessions: [] }) });
    vi.stubGlobal("fetch", fetchMock);
    const row = deliverRow("a", true);
    expect(row.label).toBe(t("board.heldDeliver.stop"));
    row.run();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ sessionId: "a", on: false });
  });
});
