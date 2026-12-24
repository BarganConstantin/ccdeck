// What the Sessions list will draw for devices added over SSH, as rules: how a
// device's link reads as one status, and how a session another machine sent
// becomes a row, with its ages on this machine's clock.
import { describe, expect, it } from "vitest";
import {
  NEEDS_SETUP, deviceStatus, deviceViews, deviceWord, isRemoteRowId, needsSetupKey, remoteRowId, remoteRowOf, toRemoteRow,
  type DeviceInfo, type RemoteSession,
} from "../device-groups";
import { rank } from "../components/SessionList";

const NOW = 1_700_000_000_000;
const session = (over: Partial<RemoteSession> = {}): RemoteSession => ({
  key: "d1:s1", id: "s1", device: { id: "d1", name: "Mac" }, provider: "claude", cwd: "/home/me/app", project: "app",
  name: null, model: null, state: "idle", since: null, startedAt: null, lastEventAt: null, waiting: null, ...over,
});
const device = (id: string, link: DeviceInfo["link"]): DeviceInfo => ({ id, name: id.toUpperCase(), alias: id, link });

describe("deviceStatus", () => {
  it("reads the link and its last answer as one status", () => {
    expect(deviceStatus({ state: "connected", last: "ok" })).toEqual({ status: "connected", reason: null });
    expect(deviceStatus({ state: "connected", last: null }).status).toBe("connected");
    expect(deviceStatus({ state: "connecting", last: null }).status).toBe("connecting");
    expect(deviceStatus({ state: "offline", last: null })).toEqual({ status: "offline", reason: null });
    expect(deviceStatus({ state: "offline", last: "ok" }).status).toBe("offline");
    expect(deviceStatus({ state: "offline", last: "unreachable" })).toEqual({ status: "offline", reason: "unreachable" });
    expect(deviceStatus({ state: "offline", last: "failed" }).status).toBe("error");
    expect(deviceStatus(undefined).status).toBe("offline");
  });
  it("calls every answer that needs a person needs-setup", () => {
    for (const last of NEEDS_SETUP) expect(deviceStatus({ state: "offline", last })).toEqual({ status: "needs-setup", reason: last });
    expect(deviceStatus({ state: "connected", last: "auth_failed" }).status).toBe("needs-setup");
  });
});

describe("toRemoteRow", () => {
  it("prefixes the id so it can never be a local session's", () => {
    const row = toRemoteRow(session(), null, NOW);
    expect(row.sessionId).toBe("remote:d1:s1");
    expect(isRemoteRowId(row.sessionId)).toBe(true);
    expect(isRemoteRowId("s1")).toBe(false);
    expect(row.remoteId).toBe("s1");
    expect(row.device).toEqual({ id: "d1", name: "Mac" });
    expect(remoteRowId("d1:s1")).toBe(row.sessionId);
  });
  it("groups working, waiting and finished sessions with the list's own rank", () => {
    expect(rank(toRemoteRow(session({ state: "working" }), null, NOW))).toBe(2);
    const ask = { kind: "permission", message: "Allow Bash?", since: NOW - 5000, tool: "Bash" };
    expect(rank(toRemoteRow(session({ state: "waiting", waiting: ask }), null, NOW))).toBe(0);
    expect(rank(toRemoteRow(session({ state: "waiting", waiting: { ...ask, kind: "asked" } }), null, NOW))).toBe(0);
    expect(rank(toRemoteRow(session({ state: "waiting", waiting: { ...ask, kind: "idle" } }), null, NOW))).toBe(3);
    expect(rank(toRemoteRow(session({ state: "idle" }), null, NOW))).toBe(3);
    expect(rank(toRemoteRow(session({ state: "ended" }), null, NOW))).toBe(3);
  });
  it("titles a row by name, then project, then folder, then id", () => {
    expect(toRemoteRow(session({ name: "Fix login" }), null, NOW).label).toBe("Fix login");
    expect(toRemoteRow(session(), null, NOW).label).toBe("app");
    expect(toRemoteRow(session({ project: null }), null, NOW).label).toBe("app");
    expect(toRemoteRow(session({ project: null, cwd: null }), null, NOW).label).toBe("s1");
  });
  it("moves the device's times by the difference of the two clocks", () => {
    // The device's clock runs a minute behind this machine's.
    const row = toRemoteRow(session({ state: "working", startedAt: 1000, lastEventAt: 5000 }), 10_000, 70_000);
    expect(row.startedAt).toBe(61_000);
    expect(row.lastActivity).toBe(65_000);
    const waiting = toRemoteRow(session({ state: "waiting", lastEventAt: 5000, waiting: { kind: "permission", message: "m", since: 4000, tool: null } }), 10_000, 70_000);
    expect(waiting.waiting?.since).toBe(64_000);
  });
  it("leaves the times alone without the device's clock", () => {
    const row = toRemoteRow(session({ startedAt: 1000, lastEventAt: 5000 }), null, 70_000);
    expect([row.startedAt, row.lastActivity]).toEqual([1000, 5000]);
  });
});

describe("deviceViews", () => {
  it("keeps one session id and title on two devices as two rows", () => {
    const a = session({ key: "a:s1", device: { id: "a", name: "A" }, name: "Same title" });
    const b = session({ key: "b:s1", device: { id: "b", name: "B" }, name: "Same title" });
    const views = deviceViews(
      [device("a", { state: "connected" }), device("b", { state: "connected" })],
      { a: { rows: [a], remoteNow: null, error: null }, b: { rows: [b], remoteNow: null, error: null } }, NOW, rank,
    );
    const ids = views.flatMap(v => v.rows.map(r => r.sessionId));
    expect(ids).toEqual(["remote:a:s1", "remote:b:s1"]);
    expect(new Set(ids).size).toBe(2);
    expect(views.map(v => v.rows[0].device?.id)).toEqual(["a", "b"]);
  });
  it("orders rows by group, then newest first, and draws none for a device that is not connected", () => {
    const rows = [
      session({ key: "d:1", id: "1", state: "idle", lastEventAt: 9000 }),
      session({ key: "d:2", id: "2", state: "working", lastEventAt: 1000 }),
      session({ key: "d:3", id: "3", state: "idle", lastEventAt: 8000 }),
    ];
    const read = { d: { rows, remoteNow: null, error: null } };
    const [view] = deviceViews([device("d", { state: "connected" })], read, NOW, rank);
    expect(view.rows.map(r => r.remoteId)).toEqual(["2", "1", "3"]);
    const [off] = deviceViews([device("d", { state: "offline", last: "unreachable" })], read, NOW, rank);
    expect(off.rows).toEqual([]);
    expect(off.status).toBe("offline");
  });
  it("shows a device not read yet with no rows", () => {
    const [view] = deviceViews([device("d", { state: "connected" })], {}, NOW, rank);
    expect(view.rows).toEqual([]);
    expect(view.error).toBeNull();
  });
});

describe("what Workspace cannot attach to", () => {
  it("is not listed: a finished session, or a tool other than Claude Code and Codex", () => {
    const rows = [session({ key: "d:1", id: "1", state: "ended" }), session({ key: "d:2", id: "2", provider: "opencode" }), session({ key: "d:3", id: "3", provider: "codex" })];
    const [view] = deviceViews([device("d", { state: "connected" })], { d: { rows, remoteNow: null, error: null } }, NOW, rank);
    expect(view.rows.map(r => r.remoteId)).toEqual(["3"]);
  });
});

describe("the open row and the words for a device that needs setting up", () => {
  it("names the list row a Workspace subject has open, none for a new session", () => {
    expect(remoteRowOf({ id: "d1", device: "Mac", title: "t", action: "open", sessionId: "s1", provider: "claude" })).toBe("remote:d1:s1");
    expect(remoteRowOf({ id: "d1", device: "Mac", title: "t", action: "launch", agent: "codex", cwd: "/x", key: "k" })).toBeNull();
  });
  it("says a changed host key for what it is, and keeps Needs setup for the rest", () => {
    expect(deviceWord(deviceStatus({ state: "offline", last: "host_key_changed" }))).toEqual({ key: "board.devices.keyChangedShort", tone: "warn" });
    expect(deviceWord(deviceStatus({ state: "offline", last: "host_key_unknown" }))).toEqual({ key: "board.devices.needsSetup", tone: "warn" });
  });
  it("reuses the Devices dialog's sentences and falls back to a short one", () => {
    expect(needsSetupKey("auth_failed")).toBe("board.devices.auth");
    expect(needsSetupKey("version_too_old")).toBe("board.devices.update");
    expect(needsSetupKey("host_key_unknown")).toBe("board.devices.needsSetup");
    expect(needsSetupKey(null)).toBe("board.devices.needsSetup");
  });
});
