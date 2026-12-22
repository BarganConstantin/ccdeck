// Another machine's Session history, opened from the Devices dialog: read
// there through its link, its rows resumed there in a Workspace pane. The
// server half (the route, the link's history and adopt actions) is
// devices-routes.test.ts and devices-link.test.ts; here is the page's half.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mount, all, one, flush, textOf } from "./fake-react";

vi.mock("react", async () => (await import("./fake-react")).react);
vi.mock("react-dom", async orig => ({ ...(await orig<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));
vi.mock("../components/use-modal-dismiss", async orig => ({
  ...(await orig<typeof import("../components/use-modal-dismiss")>()),
  useModalDismiss: () => ({ current: null }),
}));
const { deviceHistory, HistoryUnavailable } = await import("../session-history");
const { deviceSavedSession, remotePaneFacts } = await import("../remote-panes");
const { stageShowFor } = await import("../components/terminal/stage-board");
const { default: SessionHistoryDialog } = await import("../components/SessionHistoryDialog");

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const DEVICE = { id: "88f87c6d-48b6-414b-8296-e0f91ef7ae78", name: "studio" };
const row = (over: Record<string, unknown> = {}) => ({
  id: "c1", provider: "claude", cwd: "/home/qa/app", title: "Claude one", updatedAt: 1_700_000_000_000, unavailable: null, ...over,
});
const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the device's History, as the page asks for it", () => {
  it("asks the device route by device, search, provider and page, and keeps the page it gets", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      seen.push(url);
      return reply(200, { type: "ok", ok: true, rows: [row()], next: "n2", limited: true });
    }));
    const page = await deviceHistory(DEVICE.id, "api", "codex", "n1", new AbortController().signal);
    expect(page).toEqual({ rows: [row()], next: "n2", limited: true });
    const url = new URL(seen[0], "http://deck");
    expect(url.pathname).toBe("/api/devices/history");
    expect(Object.fromEntries(url.searchParams)).toEqual({ id: DEVICE.id, q: "api", provider: "codex", after: "n1" });
  });

  it("tells a device too old to read its History from any other failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply(200, { type: "version_too_old", ok: false })));
    const old = await deviceHistory(DEVICE.id, "", "all", null, new AbortController().signal).catch(e => e);
    expect(old).toBeInstanceOf(HistoryUnavailable);
    expect(old.reason).toBe("old");
    for (const [status, body] of [[200, { type: "failed", ok: false }], [404, { error: "not_found" }], [200, { ok: true }]] as const) {
      vi.stubGlobal("fetch", vi.fn(async () => reply(status, body)));
      const failed = await deviceHistory(DEVICE.id, "", "all", null, new AbortController().signal).catch(e => e);
      expect(failed, JSON.stringify(body)).toBeInstanceOf(HistoryUnavailable);
      expect(failed.reason).toBe("failed");
    }
  });
});

describe("a device's saved session, as it opens", () => {
  it("becomes that device's remote row, remembered so its pane is named after a reload", () => {
    const saved = deviceSavedSession(DEVICE, row({ id: "s-9", provider: "codex", title: "Fix the build", cwd: "/srv/api" }) as never);
    expect(saved).toMatchObject({ id: `remote:${DEVICE.id}:s-9`, provider: "codex", title: "Fix the build", cwd: "/srv/api" });
    expect(remotePaneFacts(saved.id)).toMatchObject({ deviceId: DEVICE.id, sessionId: "s-9", device: "studio", provider: "codex", name: "Fix the build", cwd: "/srv/api" });
  });

  it("asks its pane to resume it there when nothing runs it, as a saved session here does", () => {
    const saved = deviceSavedSession(DEVICE, row({ id: "s-10" }) as never);
    const resumeSaved = () => {};
    const show = stageShowFor({ kind: "session", id: saved.id, history: saved, resumeSaved } as never, new Map(), 0);
    expect(show).toMatchObject({ kind: "session", resumeSaved, session: { ref: { sessionId: saved.id, provider: "claude", cwd: "/home/qa/app" } } });
    expect(stageShowFor({ kind: "session", id: saved.id } as never, new Map(), 0)).not.toHaveProperty("resumeSaved");
  });
});

describe("the History dialog on a device", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", Object.assign(Object.create(globalThis), { addEventListener() {}, removeEventListener() {}, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }));
    vi.stubGlobal("document", { createElement: () => ({}), body: { appendChild() {} } });
  });

  async function open(body: unknown, onOpen = vi.fn()) {
    const seen: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => { seen.push(url); return reply(200, body); }));
    const view = mount(SessionHistoryDialog as never, { onClose: vi.fn(), onOpen, draggable: false, device: DEVICE } as never);
    await vi.advanceTimersByTimeAsync(200);
    await flush();
    return { view, seen, onOpen };
  }

  it("is titled for the device, reads the device's route, and opens a row as that device's pane", async () => {
    const { view, seen, onOpen } = await open({ type: "ok", ok: true, rows: [row({ id: "s-1" })], next: null, limited: false });
    expect(textOf(one(view.tree, el => el.type === "h2"))).toBe("Session history on studio");
    expect(seen.every(url => url.startsWith("/api/devices/history?"))).toBe(true);
    const buttons = all(view.tree, el => el.type === "button" && String(el.props.className).includes("session-history-row"));
    (buttons[0].props.onClick as () => void)();
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: `remote:${DEVICE.id}:s-1`, title: "Claude one" }));
  });

  it("says to update ccdeck on a device too old to read, with no Try again", async () => {
    const { view } = await open({ type: "version_too_old", ok: false });
    const status = all(view.tree, el => el.props.role === "status").map(textOf).join(" ");
    expect(status).toContain("Update ccdeck on studio");
    expect(status).not.toContain("Try again");
  });

  it("offers Try again when the device's History could not be read for any other reason", async () => {
    const { view } = await open({ type: "failed", ok: false });
    expect(all(view.tree, el => el.props.role === "status").map(textOf).join(" ")).toContain("Try again");
  });
});

describe("the door to it", () => {
  it("is a button beside New session on a connected device, and App opens History with that device", () => {
    const dialog = read("../components/DevicesDialog.tsx");
    expect(dialog).toMatch(/status === "connected" && onHistory && <Button[^]*?onHistory\(\{ id: device\.id, name: device\.name \}\)[^]*?t\("board\.history\.title"\)/);
    const app = read("../App.tsx");
    expect(app).toMatch(/onHistory=\{stage\.enabled \? device => \{ closeDevices\(\); setSessionHistoryOpen\(\{ device \}\); \} : undefined\}/);
    expect(app).toMatch(/<SessionHistoryDialog device=\{source\.device\}/);
  });
});
