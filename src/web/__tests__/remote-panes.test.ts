// A session on another machine in a Workspace pane, like one of this
// machine's: its row id names it, the pane opens it through its device's SSH
// connection, and every door to it — its row, the waiting queue, the Devices
// dialog — puts it in a pane. A new session on a device keeps its own view.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parseRemoteRowId } from "../device-groups";
import { openAnywhere, adoptAnywhere, remoteRefusal } from "../remote-terminal";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("a remote row id", () => {
  it("names the device and the session, and nothing else is one", () => {
    expect(parseRemoteRowId("remote:88f87c6d-48b6-414b-8296-e0f91ef7ae78:s-1"))
      .toEqual({ deviceId: "88f87c6d-48b6-414b-8296-e0f91ef7ae78", sessionId: "s-1" });
    expect(parseRemoteRowId("remote:dev:with:colons")).toEqual({ deviceId: "dev", sessionId: "with:colons" });
    for (const id of ["s-1", "remote:", "remote::s", "remote:dev:", "sh:launch-a:/x"]) expect(parseRemoteRowId(id)).toBeNull();
  });
});

describe("the pane's open", () => {
  const ref = (sessionId: string, provider: "claude" | "codex" = "claude") => ({ sessionId, provider, cwd: "/home/qa/app" });
  const fetchOf = (status: number, body: unknown, seen: { url: string; body: unknown }[]) =>
    (async (url: string, init?: RequestInit) => {
      seen.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    }) as (input: string, init?: RequestInit) => Promise<Response>;

  it("asks a remote session's device, by its ids and provider, and lands on the same ticket", async () => {
    const seen: { url: string; body: unknown }[] = [];
    const answer = await openAnywhere(ref("remote:dev-1:s-9", "codex"), { fetchFn: fetchOf(200, { ok: true, type: "ok", ticket: "local-ticket", sessionId: "s-9" }, seen) });
    expect(answer).toMatchObject({ ok: true, ticket: "local-ticket" });
    expect(seen).toEqual([{ url: "/api/devices/workspace", body: { id: "dev-1", action: "open", sessionId: "s-9", provider: "codex" } }]);
  });

  it("reopens a remote session where it runs, never adopting it here", async () => {
    const seen: { url: string; body: unknown }[] = [];
    await adoptAnywhere(ref("remote:dev-1:s-9"), { fetchFn: fetchOf(200, { ok: true, ticket: "t" }, seen) });
    expect(seen.map(s => s.url)).toEqual(["/api/devices/workspace"]);
  });

  it("says a refusal in the Devices dialog's words, as a card rather than a wait", async () => {
    const seen: { url: string; body: unknown }[] = [];
    const answer = await openAnywhere(ref("remote:dev-1:s-9"), { fetchFn: fetchOf(200, { ok: false, type: "unreachable", detail: "dns" }, seen) });
    expect(answer).toMatchObject({ ok: false, status: 409 });
    expect(remoteRefusal({ ok: false, type: "workspace_refused", code: "session_unavailable" })).toBe("board.devices.notAttachable");
    expect(remoteRefusal({ ok: false, type: "auth_failed" })).toBe("board.devices.auth");
    expect(remoteRefusal({ ok: false, error: "not_found" })).toBe("board.devices.notAttachable");
    expect(remoteRefusal({ ok: false, type: "workspace_refused", code: "tmux-missing" })).toBe("board.devices.tmuxMissing");
    expect(remoteRefusal({ ok: false, type: "workspace_refused", code: "terminal_unavailable" })).toBe("board.devices.workspaceUnavailable");
    expect(remoteRefusal(null)).toBe("board.devices.failed");
  });

  it("leaves every other id to this machine's engine", () => {
    const src = read("../remote-terminal.ts");
    expect(src).toMatch(/return ids \? openRemoteTerminal\(ids, ref, options\) : openTerminal\(ref, options, size, colours\);/);
    expect(read("../use-terminal-session.ts")).toMatch(/api: \{ status: terminalStatus, open: openAnywhere, adopt: adoptAnywhere,/);
  });
});

describe("every door to a remote session", () => {
  const app = read("../App.tsx");
  it("opens it in a Workspace pane: its row, the waiting queue and the Devices dialog", () => {
    expect(app).toMatch(/onOpenRemote=\{stage\.enabled \? openRemotePane : undefined\}/);
    expect(app).toMatch(/openRemotePane\(\{ id: v\.id, device: v\.name, title: row\.label, action: "open", sessionId: row\.remoteId, provider: row\.provider \}\);/);
    expect(app).toMatch(/onWorkspace=\{stage\.enabled \? subject => \{ closeDevices\(\); openRemotePane\(subject\); \} : undefined\}/);
    expect(app).toMatch(/openInPane\(rowId, \{ focusPane: true \}\);/);
  });

  it("keeps a new session on a device, and a deck without Workspace, in the device's own view", () => {
    expect(app).toMatch(/if \(subject\.action !== "open" \|\| !stage\.workspaceOffered\) \{ openDeviceWorkspace\(subject\); return; \}/);
  });

  it("names the pane for the session and its device, with no Chat it could not read", () => {
    expect(read("../components/terminal/stage-board.ts")).toMatch(/name: t\("board\.stage\.remote\.name", \{ name: remote\.name, device: remote\.device \}\)/);
    // A row id holds a colon, which no transcript id does: Chat is not offered.
    expect(read("../use-session-transcript.ts")).toMatch(/export const TRANSCRIPT_SESSION_ID = \/\^\[A-Za-z0-9\]\[A-Za-z0-9_-\]\{0,127\}\$\/;/);
  });
});

describe("a remote pane after a reload", () => {
  it("is kept and reopened though the board never hears of it, and its row is lit while it is in focus", () => {
    const stage = read("../use-stage.ts");
    expect(stage).toMatch(/const known = \(id: string\) => stateRef\.current\.agents\.has\(id\) \|\| launchedIdsRef\.current\.has\(id\) \|\| isRemoteRowId\(id\);/);
    expect(stage).toMatch(/if \(!stateRef\.current\.agents\.has\(pending\.id\) && !isRemoteRowId\(pending\.id\)\) return;/);
    const app = read("../App.tsx");
    expect(app).toMatch(/activeRemote=\{deviceWorkspace \? remoteRowOf\(deviceWorkspace\) : focusedRemote\}/);
    expect(read("../components/SessionList.tsx")).toMatch(/selected=\{activeRemote === row\.sessionId \|\| selectedIds\.has\(row\.sessionId\)\}/);
  });
});
