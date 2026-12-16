// The empty board on a first run: no CLI found says how to install one, a CLI
// found offers one primary, and once a session has shown the plain hero stays.
import { describe, expect, it, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EmptyHero } from "../components/EmptyHero";
import { installLines } from "../install-commands";
import { one, textOf } from "./fake-react";
import { ASSUMED, type Providers } from "../providers";
import { FIRST_SESSION_KEY, isFirstRun, postFirstSessionSeen, readFirstSessionSeen, writeFirstSessionSeen } from "../first-session";
// @ts-expect-error plain .mjs, no types
import { claudeInstallCommand } from "../../server/claude-install.mjs";
// @ts-expect-error plain .mjs, no types
import { codexInstallCommand } from "../../server/codex-install.mjs";

const noop = () => {};
type HeroProps = Parameters<typeof EmptyHero>[0];
const hero = (extra: Partial<HeroProps> = {}) => renderToStaticMarkup(createElement(EmptyHero,
  { live: true, everConnected: true, providers: ASSUMED, workspace: null, onTour: noop, firstRun: true, ...extra }));
const NONE: Providers = { kind: "reported", claude: false, codex: false };
const CLAUDE_ONLY: Providers = { kind: "reported", claude: true, codex: false };
/** The page text, tags dropped: a command is split over spans for wrapping. */
const decode = (html: string) => html.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&gt;/g, ">");

describe("first run, no CLI found", () => {
  it("gives the install lines for Windows", () => {
    const html = decode(hero({ providers: NONE, platform: "Windows", onNewSession: noop }));
    expect(html).toContain("irm https://claude.ai/install.ps1 | iex");
    expect(html).toContain("npm install -g @openai/codex");
    expect(html).not.toContain("curl -fsSL");
    expect(html).not.toContain("empty-new");
  });
  it("gives the install lines for macOS and Linux", () => {
    for (const platform of ["MacIntel", "Linux x86_64"]) {
      const html = decode(hero({ providers: NONE, platform }));
      expect(html).toContain("curl -fsSL https://claude.ai/install.sh | bash");
      expect(html).toContain("npm install -g @openai/codex");
      expect(html).not.toContain("irm ");
    }
  });
  it("uses the commands the deck itself gives", () => {
    expect(installLines(true)[0].command).toBe(claudeInstallCommand("win32"));
    expect(installLines(false)[0].command).toBe(claudeInstallCommand("linux"));
    expect(installLines(false)[1].command).toBe(codexInstallCommand());
  });
});

describe("first run, a CLI found", () => {
  it("offers one primary that starts a session", () => {
    const html = hero({ providers: CLAUDE_ONLY, onNewSession: noop });
    expect(html.match(/class="btn primary/g)).toHaveLength(1);
    expect(html).toContain("Start a session");
    expect(html).not.toContain("ci-manual");
  });
  it("presses through to onNewSession", () => {
    const start = vi.fn();
    const button = one(EmptyHero({ live: true, everConnected: true, providers: CLAUDE_ONLY, workspace: null, onTour: noop, firstRun: true, onNewSession: start }),
      el => el.props.className === "btn primary empty-new");
    expect(textOf(button)).toBe("Start a session");
    const pressed = {};
    (button!.props.onClick as (e: { currentTarget: unknown }) => void)({ currentTarget: pressed });
    expect(start).toHaveBeenCalledWith(pressed);
  });
  it("never shows install lines on an assumed answer", () => {
    const html = hero({ providers: ASSUMED, onNewSession: noop });
    expect(html).not.toContain("ci-manual");
    expect(html).toContain("Start a session");
  });
  it("keeps today's line where the deck cannot start a session", () => {
    const html = hero({ providers: CLAUDE_ONLY });
    expect(html).toContain("No sessions yet");
    expect(html).not.toContain("Start a session");
  });
});

describe("after a session has shown", () => {
  it("is the plain hero", () => {
    const html = hero({ providers: NONE, firstRun: false, onNewSession: noop });
    expect(html).toContain("No sessions yet");
    expect(html).toContain(">New session<");
    expect(html).not.toContain("ci-manual");
  });
  it("records the flag once, and reads it back", () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
    expect(readFirstSessionSeen(store)).toBe(false);
    expect(writeFirstSessionSeen(store)).toBe(true);
    expect(data.get(FIRST_SESSION_KEY)).toBe("1");
    expect(readFirstSessionSeen(store)).toBe(true);
  });
  it("counts a store that cannot be read as seen", () => {
    expect(readFirstSessionSeen({ getItem: () => { throw new Error("blocked"); }, setItem: noop })).toBe(true);
    expect(readFirstSessionSeen(null)).toBe(true);
  });
});

describe("the deck's prefs remember it too", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("shows the first run only when both stores say not seen", () => {
    expect(isFirstRun(false, false)).toBe(true);
    expect(isFirstRun(true, false)).toBe(false);
    expect(isFirstRun(false, true)).toBe(false);
  });
  it("is the plain hero when the prefs say seen, with an empty localStorage", () => {
    const html = hero({ providers: NONE, firstRun: isFirstRun(readFirstSessionSeen({ getItem: () => null, setItem: noop }), true), onNewSession: noop });
    expect(html).toContain("No sessions yet");
    expect(html).not.toContain("ci-manual");
  });
  it("is the plain hero until the prefs have answered, and when they cannot be read", () => {
    expect(isFirstRun(false, null)).toBe(false);
    const html = hero({ providers: CLAUDE_ONLY, firstRun: isFirstRun(false, null), onNewSession: noop });
    expect(html).toContain("No sessions yet");
    expect(html).not.toContain("Start your first session");
  });
  it("posts firstSessionSeen true, kept alive, and ignores a failure", async () => {
    const fetchMock = vi.fn(() => Promise.reject(new Error("offline")));
    vi.stubGlobal("fetch", fetchMock);
    postFirstSessionSeen();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/prefs");
    expect(init.method).toBe("POST");
    expect(init.keepalive).toBe(true);
    expect(JSON.parse(init.body as string)).toEqual({ firstSessionSeen: true });
    await Promise.resolve();
  });
  it("is wired: the prefs read feeds App, and the first session writes both stores", () => {
    const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
    expect(read("../use-prefs-read.ts")).toContain("loadFirstSessionPrefs?.(d)");
    const app = read("../App.tsx");
    expect(app).toContain("loadFirstSessionPrefs: d => setPrefsSeen(d.prefs?.firstSessionSeen === true)");
    expect(app).toMatch(/writeFirstSessionSeen\(\);\s*postFirstSessionSeen\(\);/);
    expect(app).toContain("firstRun={isFirstRun(localSeen, prefsSeen)}");
  });
});
