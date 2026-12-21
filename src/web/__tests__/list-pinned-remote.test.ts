// A session that runs on another device can be pinned like a local one: its
// row has the pin, a pinned one is drawn in Pinned (in pin order among the
// sessions and terminals pinned), the pin is the id
// `remote:<device id>:<session id>`, and it goes only with an Unpin: a board
// Clear keeps it, and a device that is away or does not list the session keeps
// the row, drawn dimmed from a small snapshot, saying why: "Connecting…" while
// nothing is known yet, "Offline" while the device is away, "Ended" when the
// device is connected and the session is not in its list.
//
// Run, not read: SessionList is called under fake-react with the devices store
// stubbed; the rules on their own are plain function calls.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("react", async () => (await import("./fake-react")).react);

const listShells = vi.fn();
vi.mock("../terminal-api", () => ({ listShells: (o: unknown) => listShells(o), endTerminal: () => Promise.resolve({ ok: true, ended: true }) }));

const devices = vi.hoisted(() => ({
  state: { loaded: true, devices: [] as unknown[], sessions: {} as Record<string, unknown>, reading: [] as string[], settingUp: {} as Record<string, string>, setUpFailed: {} as Record<string, unknown> },
}));
vi.mock("../use-devices", () => ({
  useDevices: () => devices.state,
  devicesStore: () => ({ connect: vi.fn(), refresh: vi.fn() }),
}));

import { rmTempDir } from "./rm-temp-dir";
import { resetPageReturnForTest } from "../page-return";
import { flush, mount, one, type Drawn } from "./fake-react";
import SessionList, { type Row } from "../components/SessionList";
import { GroupHead, RailRow, ShellRow, type RowPin } from "../components/RailParts";
import { applyEvent, initialState, type GraphState } from "../reducer";
import type { HookEnvelope, HookPayload } from "../types";
import type { DeviceInfo, RemoteSession } from "../device-groups";
import { LIST_PINNED_KEY, shellPinId, isShellPinId } from "../list-pinned";
import { AWAY_WORD_KEY, LIST_PINNED_REMOTE_KEY, REMOTE_PIN_ID_MAX, SNAPSHOT_NAME_MAX, awayWord, cleanSnapshot, isRemotePinId, offlineRowOf, sameSnapshot, snapshotOf } from "../remote-pin";
import { RAIL_PINNED } from "../rail-model";
import { leaveHoldMs } from "../rail-motion";
import { changesBetween, entriesOf } from "../list-marks-sync";
import { readRemoteSnapshots } from "../list-pinned";
// @ts-expect-error — plain .mjs server module, no types
import { applyChanges, listMarkRefusal, readListMarks, resetListMarksForTest, unpinAllSessions, writeListMarks } from "../../server/list-marks.mjs";
// @ts-expect-error — plain .mjs server module, no types
import * as history from "../../server/pinned-history.mjs";

const PINS = "agent-dag.listPinned";
const SNAPS = LIST_PINNED_REMOTE_KEY;
const snap = (over: Record<string, unknown> = {}) => ({ name: "Fix the login", state: "working", provider: "claude", device: { id: "dev1", name: "Studio" }, ...over });

describe("the pin id of a remote row", () => {
  it("is `remote:<device id>:<session id>`, which no session id or terminal id looks like", () => {
    expect(isRemotePinId("remote:dev1:abc-123")).toBe(true);
    expect(isRemotePinId("remote:dev1:a:b")).toBe(true);
    expect(isRemotePinId("0b7c1c1e-6a53-4f06-9a3a-1f2f6f0c2d11")).toBe(false);
    expect(isRemotePinId(shellPinId("remote:dev1:abc"))).toBe(false);
    expect(isShellPinId("remote:dev1:abc")).toBe(false);
  });
  it("is refused when it is malformed, blank or too long", () => {
    for (const bad of ["remote:", "remote:dev1", "remote:dev1:", "remote::x", "remote:dev 1:x", "remote:dev1:a b", "remote:__proto__", "", 7, null]) {
      expect(isRemotePinId(bad)).toBe(false);
    }
    expect(isRemotePinId(`remote:dev1:${"x".repeat(201)}`)).toBe(false);
    expect(`remote:dev1:${"x".repeat(200)}`.length).toBeLessThanOrEqual(REMOTE_PIN_ID_MAX);
    expect(isRemotePinId(`remote:dev1:${"x".repeat(200)}`)).toBe(true);
  });
  it("is the deck's own rule too: a `remote:` id of another shape is not written", () => {
    expect(listMarkRefusal(PINS, [{ id: "remote:dev1:s1", on: true }])).toBeNull();
    expect(listMarkRefusal(PINS, [{ id: "remote:nonsense", on: true }])).toBe("bad_value");
    expect(listMarkRefusal(PINS, [{ id: "remote:__proto__", on: true }])).toBe("bad_value");
    expect(listMarkRefusal(PINS, [{ id: "s1", on: true }, { id: "shell:k", on: true }])).toBeNull();
    expect(listMarkRefusal(SNAPS, [{ id: "s1", on: true, data: snap() }])).toBe("bad_value");
  });
});

describe("the snapshot", () => {
  it("keeps what the offline row needs, and nothing else", () => {
    expect(cleanSnapshot({ ...snap({ folder: "app" }), extra: "x", device: { id: "dev1", name: "Studio", host: "h" } })).toEqual(snap({ folder: "app" }));
  });
  it("is ignored when it is of another shape, has an unknown value, or a string over its cap", () => {
    for (const bad of [null, "x", [], 3, {}, snap({ name: "" }), snap({ name: 4 }), snap({ state: "dead" }), snap({ provider: "gemini" }),
      snap({ device: null }), snap({ device: { id: "d" } }), snap({ device: { id: "d", name: "x".repeat(101) } }),
      snap({ name: "x".repeat(SNAPSHOT_NAME_MAX + 1) }), snap({ folder: "x".repeat(SNAPSHOT_NAME_MAX + 1) })]) {
      expect(cleanSnapshot(bad)).toBeNull();
    }
    expect(cleanSnapshot(snap({ name: "x".repeat(SNAPSHOT_NAME_MAX) }))).not.toBeNull();
  });
  it("is read back from storage as untrusted: bad ids and bad snapshots are dropped", () => {
    const text = JSON.stringify({
      "remote:dev1:s1": snap(), "remote:dev1:s2": snap({ state: "dead" }), "s3": snap(), "shell:k": snap(), "remote:dev1:big": snap({ name: "x".repeat(5000) }),
    });
    expect(Object.keys(readRemoteSnapshots({ getItem: () => text }))).toEqual(["remote:dev1:s1"]);
    expect(readRemoteSnapshots({ getItem: () => "not json" })).toEqual({});
    expect(readRemoteSnapshots({ getItem: () => "[1]" })).toEqual({});
    expect(readRemoteSnapshots(null)).toEqual({});
  });
  it("is taken from a live row within the caps, and draws a quiet finished row", () => {
    const row = { sessionId: "remote:dev1:s1", label: "L".repeat(500), state: "active", waiting: null, provider: "codex", folder: "app", device: { id: "dev1", name: "Studio" } } as unknown as Row;
    const s = snapshotOf(row)!;
    expect(s.name).toHaveLength(SNAPSHOT_NAME_MAX);
    expect(s.state).toBe("working");
    expect(cleanSnapshot(s)).toEqual(s);
    expect(snapshotOf({ ...row, device: undefined } as Row)).toBeNull();
    expect(snapshotOf({ ...row, sessionId: "local-1" } as Row)).toBeNull();
    const off = offlineRowOf("remote:dev1:s1", s, 5);
    expect(off).toMatchObject({ sessionId: "remote:dev1:s1", state: "done", waiting: null, remoteId: "s1", device: { id: "dev1", name: "Studio" }, provider: "codex" });
  });
});

describe("what a pinned row its device does not list says", () => {
  const read0 = { rows: [], remoteNow: null, error: null };
  it("Connecting… while nothing is known yet: the device list unread, the device being reached, or its sessions not read", () => {
    expect(awayWord(false, undefined, undefined)).toBe("connecting");
    expect(awayWord(true, dev("a", "connecting"), undefined)).toBe("connecting");
    expect(awayWord(true, { ...dev("a", "offline"), link: { state: "offline", busy: "starting" } }, undefined)).toBe("connecting");
    expect(awayWord(true, dev("a", "connected", "ok"), undefined)).toBe("connecting");
  });
  it("Ended when the device is connected and has listed its sessions without this one", () => {
    expect(awayWord(true, dev("a", "connected", "ok"), read0)).toBe("ended");
  });
  it("Offline when the device is away, paused, cannot be read, needs setting up, or is gone from Devices", () => {
    expect(awayWord(true, dev("a", "offline"), undefined)).toBe("offline");
    expect(awayWord(true, dev("a", "offline", "unreachable"), read0)).toBe("offline");
    expect(awayWord(true, { ...dev("a", "offline"), link: { state: "offline", paused: true } }, undefined)).toBe("offline");
    expect(awayWord(true, dev("a", "connected", "auth_failed"), read0)).toBe("offline");
    expect(awayWord(true, dev("a", "connected", "ok"), { ...read0, error: "unreachable" })).toBe("offline");
    expect(awayWord(true, undefined, undefined)).toBe("offline");
  });
  it("says each with the Devices dialog's words, and Ended with its own", () => {
    expect(AWAY_WORD_KEY).toEqual({ connecting: "board.devices.connecting", offline: "board.devices.offline", ended: "board.devices.sessionEnded" });
  });
  it("a snapshot is the same only when every field is", () => {
    const a = cleanSnapshot(snap())!;
    expect(sameSnapshot(a, cleanSnapshot(snap())!)).toBe(true);
    expect(sameSnapshot(a, cleanSnapshot(snap({ state: "done" }))!)).toBe(false);
    expect(sameSnapshot(undefined, a)).toBe(false);
  });
});

describe("telling the deck", () => {
  it("a snapshot goes with its data, again only when it changed, and off with the pin", () => {
    const a = entriesOf(SNAPS, { "remote:d:1": snap() });
    expect(changesBetween(SNAPS, [], a)).toEqual([{ id: "remote:d:1", on: true, data: snap() }]);
    expect(changesBetween(SNAPS, a, entriesOf(SNAPS, { "remote:d:1": snap() }))).toEqual([]);
    expect(changesBetween(SNAPS, a, entriesOf(SNAPS, { "remote:d:1": snap({ state: "done" }) }))).toEqual([{ id: "remote:d:1", on: true, data: snap({ state: "done" }) }]);
    expect(changesBetween(SNAPS, a, [])).toEqual([{ id: "remote:d:1", on: false }]);
  });
  it("a stored snapshot that is not one is not sent", () => {
    expect(entriesOf(SNAPS, { "remote:d:1": snap({ state: "dead" }), "s1": snap() })).toEqual([]);
  });
});

describe("the deck's marks", () => {
  const DIR = mkdtempSync(join(tmpdir(), "ccdeck-pinned-remote-"));
  afterAll(() => rmTempDir(DIR));
  beforeEach(() => { resetListMarksForTest(); history.resetPinnedHistoryForTest(); });
  const seed = (name: string) => { const path = join(DIR, name); writeFileSync(path, JSON.stringify({ rev: 1, epoch: "x", entries: {} })); return path; };

  it("a board Clear takes every session's pin off and keeps a remote one, with its snapshot", async () => {
    const path = seed("clear.json");
    await writeListMarks(PINS, [{ id: "s1", on: true }, { id: "remote:dev1:r1", on: true }, { id: "shell:k1", on: true }, { id: "s2", on: true }], { path, now: 1_000 });
    await writeListMarks(SNAPS, [{ id: "remote:dev1:r1", on: true, data: snap() }], { path, now: 1_100 });
    const announce = vi.fn();
    expect(await unpinAllSessions({ path, announce, now: 2_000 })).toBe(2);
    const marks = (await readListMarks({ path })).marks;
    expect(marks[PINS]).toEqual(["remote:dev1:r1", "shell:k1"]);
    expect(marks[SNAPS]).toEqual({ "remote:dev1:r1": snap() });
    // The history the deck keeps is for local sessions: no remote or terminal id.
    expect([...history.pinnedSessions()]).toEqual([]);
    await writeListMarks(PINS, [{ id: "s3", on: true }], { path, now: 3_000 });
    expect([...history.pinnedSessions()]).toEqual(["s3"]);
    announce.mockClear();
    await unpinAllSessions({ path, announce, now: 4_000 });
    expect((await readListMarks({ path })).marks[PINS]).toEqual(["remote:dev1:r1", "shell:k1"]);
    // Only the unpinnable-by-Clear pins left: a second Clear has nothing to take.
    announce.mockClear();
    expect(await unpinAllSessions({ path, announce, now: 5_000 })).toBe(0);
    expect(announce).not.toHaveBeenCalled();
  });

  it("an Unpin takes the pin and its snapshot, and a late older write does not bring them back", async () => {
    const path = seed("unpin.json");
    await writeListMarks(PINS, [{ id: "remote:dev1:r1", on: true }], { path, now: 1_000 });
    await writeListMarks(SNAPS, [{ id: "remote:dev1:r1", on: true, data: snap() }], { path, now: 1_100 });
    const r = await writeListMarks(PINS, [{ id: "remote:dev1:r1", on: false }], { path, now: 2_000 });
    expect(r.also.map((x: { key: string }) => x.key)).toContain(SNAPS);
    const marks = (await readListMarks({ path })).marks;
    expect(marks[PINS]).toEqual([]);
    expect(marks[SNAPS]).toEqual({});
    await writeListMarks(SNAPS, [{ id: "remote:dev1:r1", on: true, at: 500, data: snap() }], { path, now: 3_000 });
    expect((await readListMarks({ path })).marks[SNAPS]).toEqual({});
  });

  it("keeps only snapshots of the shape, for remote ids only", () => {
    const none = Object.create(null);
    const kept = applyChanges(none, [{ id: "remote:dev1:r1", on: true, data: snap({ name: "ok", junk: 1 }) }], 1_000, SNAPS);
    expect(kept.entries["remote:dev1:r1"].data).toEqual(snap({ name: "ok" }));
    expect(applyChanges(none, [{ id: "remote:dev1:r1", on: true, data: snap({ state: "x" }) }], 1_000, SNAPS).changed).toBe(false);
    expect(applyChanges(none, [{ id: "s1", on: true, data: snap() }], 1_000, SNAPS).changed).toBe(false);
    expect(applyChanges(none, [{ id: "remote:dev1:r1", on: true }], 1_000, SNAPS).changed).toBe(false);
  });

  it("reads a file with a bad snapshot as no snapshot, and keeps the pin", async () => {
    const path = join(DIR, "bad.json");
    writeFileSync(path, JSON.stringify({ rev: 3, epoch: "abcdef0123", entries: {
      [PINS]: { "remote:dev1:r1": { on: true, at: 1 }, "remote:junk": { on: true, at: 2 } },
      [SNAPS]: { "remote:dev1:r1": { on: true, at: 1, data: { name: "x".repeat(900) } }, "remote:dev1:r2": { on: true, at: 1, data: snap() } },
    } }));
    const marks = (await readListMarks({ path })).marks;
    expect(marks[PINS]).toEqual(["remote:dev1:r1"]);
    expect(marks[SNAPS]).toEqual({ "remote:dev1:r2": snap() });
  });
});

// ── the list ────────────────────────────────────────────────────────────────

let seq = 0;
const T0 = 1_700_000_000_000;
const NOW = T0 + 60_000;
const begin = (s: GraphState, sid: string, at: number) => {
  const send = (payload: Record<string, unknown>, t: number) =>
    (s = applyEvent(s, { seq: ++seq, receivedAt: T0 + t, source: "hook", payload: { session_id: sid, ...payload } as HookPayload } as HookEnvelope));
  send({ hook_event_name: "SessionStart", cwd: `/code/${sid}` }, at);
  send({ hook_event_name: "UserPromptSubmit", prompt: `Work on ${sid}` }, at + 1);
  return s;
};
const dev = (id: string, state: DeviceInfo["link"]["state"], last: string | null = null): DeviceInfo => ({ id, name: `Host ${id}`, alias: id, link: { state, last, paused: false } });
const remote = (deviceId: string, id: string, over: Partial<RemoteSession> = {}): RemoteSession => ({
  key: `${deviceId}:${id}`, id, device: { id: deviceId, name: `Host ${deviceId}` }, provider: "claude", cwd: "/srv/app", project: "app",
  name: `Remote ${id}`, model: null, state: "working", since: null, startedAt: null, lastEventAt: null, waiting: null, ...over,
});
const read = (...rows: RemoteSession[]) => ({ rows, remoteNow: null, error: null });

describe("the Sessions list", () => {
  let store: Map<string, string>;
  const shell = (key: string, cwd: string) => ({ name: `ccdeck-shell-${key}`, key, cwd, live: true, created: 1 });
  const draw = (state: GraphState, extra: Record<string, unknown> = {}) => {
    const props = { state, now: NOW, historyReady: true, selectedIds: new Set<string>(), onSelect: () => {}, onClose: () => {}, removedIds: new Set<string>(), landed: null,
      deviceGroups: true, onOpenRemote: vi.fn(), shells: { open: [], activeKey: null, onPress: () => {} }, ...extra };
    return Object.assign(mount(SessionList as (p: typeof props) => unknown, props), { props });
  };
  const nodes = (m: { tree: unknown }) => ([] as unknown[]).concat(one(m.tree, e => e.props.className === "sl-rows")!.props.children as unknown[]).flat()
    .filter((n): n is Drawn => !!n && typeof n === "object");
  const groups = (m: { tree: unknown }): Array<[string | number, string[]]> => {
    const out: Array<[string | number, string[]]> = [];
    for (const n of nodes(m)) {
      if (n.type === GroupHead) out.push([n.props.group as string | number, []]);
      else if (n.type === RailRow && !n.props.leaving) out.at(-1)![1].push((n.props.row as Row).sessionId);
      else if (n.type === ShellRow) out.at(-1)![1].push(shellPinId(n.props.shellKey as string));
    }
    return out;
  };
  const rowOf = (m: { tree: unknown }, id: string) => nodes(m).find(n => n.type === RailRow && (n.props.row as Row).sessionId === id)!;
  const stored = () => JSON.parse(store.get(LIST_PINNED_KEY) ?? "[]") as string[];
  const storedSnaps = () => JSON.parse(store.get(SNAPS) ?? "{}") as Record<string, unknown>;
  const press = (n: Drawn) => (n.props.pin as RowPin).run((n.props.row as Row).sessionId, {} as HTMLElement);

  beforeEach(() => {
    seq = 0;
    vi.useFakeTimers();
    resetPageReturnForTest();
    listShells.mockReset();
    listShells.mockResolvedValue({ ok: true, shells: [] });
    store = new Map();
    devices.state = { loaded: true, devices: [dev("a", "connected", "ok")], sessions: { a: read(remote("a", "r1"), remote("a", "r2")) }, reading: [], settingUp: {}, setUpFailed: {} };
    vi.stubGlobal("document", { activeElement: null, hidden: false, visibilityState: "visible", documentElement: {}, addEventListener: () => {}, removeEventListener: () => {} });
    vi.stubGlobal("window", {
      localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } },
      setTimeout, clearTimeout, setInterval, clearInterval, addEventListener: () => {}, removeEventListener: () => {},
    });
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
    vi.stubGlobal("CSS", { escape: (s: string) => s });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("offers a pin on a remote row, and no Hide from list once it is pinned", () => {
    const m = draw(initialState());
    expect((rowOf(m, "remote:a:r1").props.pin as RowPin).pinned).toBe(false);
    expect(rowOf(m, "remote:a:r1").props.reorder).toBeUndefined();
    press(rowOf(m, "remote:a:r1"));
    expect((rowOf(m, "remote:a:r1").props.pin as RowPin).pinned).toBe(true);
    expect(rowOf(m, "remote:a:r1").props.act).toBeUndefined();
    expect(rowOf(m, "remote:a:r1").props.reorder).toBeDefined();
  });

  it("moves a pinned remote row into Pinned in pin order among sessions and terminals, and an Unpin puts it back", async () => {
    listShells.mockResolvedValue({ ok: true, shells: [shell("ka", "/w/a")] });
    const m = draw(begin(initialState(), "s1", 0));
    await flush();
    press(rowOf(m, "remote:a:r2"));
    (one(m.tree, e => e.type === RailRow && (e.props.row as Row).sessionId === "s1")!.props.pin as RowPin).run("s1", {} as HTMLElement);
    (nodes(m).find(n => n.type === ShellRow)!.props.pin as RowPin).run("ka", {} as HTMLElement);
    press(rowOf(m, "remote:a:r1"));
    expect(stored()).toEqual(["remote:a:r2", "s1", "shell:ka", "remote:a:r1"]);
    expect(groups(m)).toEqual([[RAIL_PINNED, ["remote:a:r2", "s1", "shell:ka", "remote:a:r1"]]]);
    // Taken off, it goes back to its state's group, and its snapshot with it.
    press(rowOf(m, "remote:a:r2"));
    expect(stored()).toEqual(["s1", "shell:ka", "remote:a:r1"]);
    expect(Object.keys(storedSnaps())).toEqual(["remote:a:r1"]);
    expect(groups(m).find(g => g[0] === 2)![1]).toContain("remote:a:r2");
  });

  it("keeps a snapshot of a pinned live row, and writes it again only when the row changed", () => {
    store.set(LIST_PINNED_KEY, JSON.stringify(["remote:a:r1"]));
    const m = draw(initialState());
    const first = store.get(SNAPS);
    expect(cleanSnapshot(storedSnaps()["remote:a:r1"])).toMatchObject({ provider: "claude", state: "working", device: { id: "a", name: "Host a" } });
    m.rerender(m.props);
    expect(store.get(SNAPS)).toBe(first);
    expect(Object.keys(storedSnaps())).toEqual(["remote:a:r1"]);
    devices.state = { ...devices.state, sessions: { a: read(remote("a", "r1", { state: "idle" })) } };
    m.rerender(m.props);
    expect(storedSnaps()["remote:a:r1"]).toMatchObject({ state: "done" });
  });

  it("draws a pinned row whose device is away dimmed, with the device name, from its snapshot, and keeps the pin", () => {
    store.set(LIST_PINNED_KEY, JSON.stringify(["remote:a:r1"]));
    store.set(SNAPS, JSON.stringify({ "remote:a:r1": snap({ name: "Fix the login", device: { id: "a", name: "Host a" } }) }));
    devices.state = { ...devices.state, devices: [dev("a", "offline")], sessions: {} };
    const m = draw(initialState());
    expect(groups(m)[0]).toEqual([RAIL_PINNED, ["remote:a:r1"]]);
    const n = rowOf(m, "remote:a:r1");
    expect(n.props.away).toBe("offline");
    expect(n.props.row).toMatchObject({ label: "Fix the login", state: "done", device: { id: "a", name: "Host a" } });
    expect((n.props.pin as RowPin).pinned).toBe(true);
    expect(stored()).toEqual(["remote:a:r1"]);
    // The device comes back and lists the session: the live row, not dimmed.
    devices.state = { ...devices.state, devices: [dev("a", "connected", "ok")], sessions: { a: read(remote("a", "r1")) } };
    m.rerender(m.props);
    expect(rowOf(m, "remote:a:r1").props.away).toBeNull();
  });

  it("says Ended when the device is connected and does not list the session, and Connecting… before it is heard from", () => {
    store.set(LIST_PINNED_KEY, JSON.stringify(["remote:a:gone"]));
    store.set(SNAPS, JSON.stringify({ "remote:a:gone": snap({ device: { id: "a", name: "Host a" } }) }));
    const m = draw(initialState());
    expect(groups(m)[0]).toEqual([RAIL_PINNED, ["remote:a:gone"]]);
    expect(rowOf(m, "remote:a:gone").props.away).toBe("ended");
    // The page's first seconds: no device list yet. The pin is drawn at once.
    devices.state = { loaded: false, devices: [], sessions: {}, reading: [], settingUp: {}, setUpFailed: {} };
    const first = draw(initialState());
    expect(groups(first)).toEqual([[RAIL_PINNED, ["remote:a:gone"]]]);
    expect(rowOf(first, "remote:a:gone").props.away).toBe("connecting");
    // The device is connected and its sessions are not read yet: still Connecting….
    devices.state = { ...devices.state, loaded: true, devices: [dev("a", "connected", "ok")] };
    first.rerender(first.props);
    expect(rowOf(first, "remote:a:gone").props.away).toBe("connecting");
    // Read, and the session is not among them: Ended. The pin stays.
    devices.state = { ...devices.state, sessions: { a: read(remote("a", "r1")) } };
    first.rerender(first.props);
    expect(rowOf(first, "remote:a:gone").props.away).toBe("ended");
    expect(stored()).toEqual(["remote:a:gone"]);
  });

  it("an Unpin on an Ended row leaves the list once its fade is done, with nothing else rendering it", () => {
    store.set(LIST_PINNED_KEY, JSON.stringify(["remote:a:gone"]));
    store.set(SNAPS, JSON.stringify({ "remote:a:gone": snap({ device: { id: "a", name: "Host a" } }) }));
    const m = draw(initialState());
    const drawn = () => nodes(m).filter(n => n.type === RailRow && (n.props.row as Row).sessionId === "remote:a:gone");
    expect(drawn().map(n => n.props.leaving)).toEqual([false]);
    press(rowOf(m, "remote:a:gone"));
    // It fades where it was, inert, and is not in any group.
    expect(stored()).toEqual([]);
    expect(drawn().map(n => n.props.leaving)).toEqual([true]);
    expect(groups(m).flatMap(g => g[1])).not.toContain("remote:a:gone");
    // The board renders nothing on a clock: the list's own timer drops it.
    vi.advanceTimersByTime(leaveHoldMs(false) + 50);
    expect(drawn()).toEqual([]);
  });

  it("draws no row for a pin whose snapshot is missing or bad, and still keeps the pin", () => {
    store.set(LIST_PINNED_KEY, JSON.stringify(["remote:a:gone", "remote:a:bad"]));
    store.set(SNAPS, JSON.stringify({ "remote:a:bad": snap({ state: "dead" }) }));
    const m = draw(initialState());
    expect(groups(m).flatMap(g => g[1])).toEqual(["remote:a:r1", "remote:a:r2"]);
    expect(stored()).toEqual(["remote:a:gone", "remote:a:bad"]);
  });

  it("an offline row of another device is listed under All", () => {
    store.set(LIST_PINNED_KEY, JSON.stringify(["remote:b:x"]));
    store.set(SNAPS, JSON.stringify({ "remote:b:x": snap({ device: { id: "b", name: "Host b" } }) }));
    devices.state = { ...devices.state, devices: [dev("a", "connected", "ok"), dev("b", "offline")] };
    expect(groups(draw(initialState()))[0]).toEqual([RAIL_PINNED, ["remote:b:x"]]);
  });

  it("a press on an offline row does nothing and does not throw, and it cannot be dragged to a pane", () => {
    store.set(LIST_PINNED_KEY, JSON.stringify(["remote:a:r1"]));
    store.set(SNAPS, JSON.stringify({ "remote:a:r1": snap({ device: { id: "a", name: "Host a" } }) }));
    devices.state = { ...devices.state, devices: [dev("a", "offline")], sessions: {} };
    const onOpenRemote = vi.fn();
    const m = draw(initialState(), { onOpenRemote, onOpenBeside: vi.fn() });
    const n = rowOf(m, "remote:a:r1");
    expect(() => (n.props.onSelect as (id: string) => void)("remote:a:r1")).not.toThrow();
    expect(onOpenRemote).not.toHaveBeenCalled();
    expect(n.props.onOpenBeside).toBeUndefined();
    expect(n.props.rename).toBeNull();
  });

  it("a drag within Pinned changes a remote pin's place like any other", () => {
    store.set(LIST_PINNED_KEY, JSON.stringify(["remote:a:r1", "remote:a:r2"]));
    const m = draw(initialState());
    (rowOf(m, "remote:a:r2").props.reorder as { step: (n: -1 | 1) => void }).step(-1);
    expect(stored()).toEqual(["remote:a:r2", "remote:a:r1"]);
  });
});
