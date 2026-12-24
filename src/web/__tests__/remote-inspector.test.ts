// CCD-13 gap 18: the Inspector stayed on "Choose a session to see its details."
// while the pane in focus drew a session of another machine, because the
// Inspector is drawn from the board's agents, which are this machine's alone.
// It now says what the page already knows of the remote row (name, device,
// tool, state, folder, last activity), read from the devices store and never
// from the device; what the row does not carry is not drawn.
import { describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), useEffect: (run: () => void) => { run(); } }));

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { readFileSync } = await import("node:fs");
const { fileURLToPath } = await import("node:url");
const { remoteInspectorFacts } = await import("../remote-inspector");
const { default: RemoteInspector } = await import("../components/RemoteInspector");
const { toRemoteRow } = await import("../device-groups");
import type { RemoteSession } from "../device-groups";

const NOW = 1_700_000_000_000;
const session = (over: Partial<RemoteSession> = {}): RemoteSession => ({
  key: "dev1:s1", id: "s1", device: { id: "dev1", name: "ccdtest-a" }, provider: "codex", cwd: "/srv/app/api", project: "api",
  name: "Fix the login", model: "gpt-5", state: "working", since: null, startedAt: NOW - 600_000, lastEventAt: NOW - 120_000, waiting: null, ...over,
});
const rowOf = (s: RemoteSession) => toRemoteRow(s, null, NOW);
const html = (facts: NonNullable<ReturnType<typeof remoteInspectorFacts>>) => renderToStaticMarkup(createElement(RemoteInspector, { facts }));

describe("the facts of a remote session", () => {
  it("come from its row in the list: name, device, tool, group, folder, model, last activity", () => {
    const row = rowOf(session());
    expect(remoteInspectorFacts(row.sessionId, row, null)).toEqual({
      rowId: "remote:dev1:s1", name: row.label, device: "ccdtest-a", provider: "codex", group: 2,
      cwd: "/srv/app/api", model: "gpt-5", lastActivity: NOW - 120_000,
    });
  });

  it("put a session that waits on a person in Needs you, and a quiet one in Done, as the list does", () => {
    const asking = rowOf(session({ state: "waiting", waiting: { kind: "asked", message: "Which one?", since: NOW - 5000, tool: null } }));
    expect(remoteInspectorFacts(asking.sessionId, asking, null)?.group).toBe(0);
    const idle = rowOf(session({ state: "idle" }));
    expect(remoteInspectorFacts(idle.sessionId, idle, null)?.group).toBe(3);
  });

  it("fall back to what the pane keeps when its device has not been read, with no state to claim", () => {
    const kept = { deviceId: "dev1", sessionId: "s1", device: "ccdtest-a", provider: "claude" as const, name: "Fix the login", cwd: "/srv/app/api", model: null, state: null };
    expect(remoteInspectorFacts("remote:dev1:s1", null, kept)).toEqual({
      rowId: "remote:dev1:s1", name: "Fix the login", device: "ccdtest-a", provider: "claude", group: null,
      cwd: "/srv/app/api", model: null, lastActivity: null,
    });
    expect(remoteInspectorFacts("remote:dev1:s1", null, null)).toBeNull();
  });
});

describe("the Inspector on a remote session", () => {
  it("draws the title block and the Identity rows the local case does, not the choose-a-session line", () => {
    const row = rowOf(session());
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const out = html(remoteInspectorFacts(row.sessionId, row, null)!);
    vi.useRealTimers();
    expect(out).not.toContain("Choose a session");
    expect(out).toContain('class="hero-title"');
    expect(out).toContain(`>${row.label}</h2>`);
    expect(out).toContain('class="hero-meta-item">Codex<');
    expect(out).toContain("On ccdtest-a");
    expect(out).toContain('class="hero-meta-item">Working<');
    expect(out).toContain('data-state="working"');
    expect(out).toContain('class="k">cwd</span>');
    expect(out).toContain("/srv/app/api");
    expect(out).toContain('class="k">Last activity</span>');
    expect(out).toContain(">2m</span>");
  });

  it("leaves out what it does not know: no spend, no prompts, no state for an unread device", () => {
    const out = html({ rowId: "remote:d:s", name: "task", device: "box", provider: "claude", group: null, cwd: null, model: null, lastActivity: null });
    expect(out).toContain("On box");
    expect(out).toContain('data-state="idle"');
    expect(out).not.toContain("hero-cost");
    expect(out).not.toContain("Last activity");
    expect(out).not.toContain('class="k">cwd');
  });

  it("is what App draws in the empty Inspector's two places, for the pane in focus", () => {
    const app = readFileSync(fileURLToPath(new URL("../App.tsx", import.meta.url)), "utf8");
    expect(app).toContain("remoteInspected ? <RemoteInspector facts={remoteInspected} /> : <EmptyInspector />");
    expect(app).toContain("<RemoteInspector facts={remoteInspected} leaving={detailLeaving} sheet={inspectorSheet} />");
  });
});
