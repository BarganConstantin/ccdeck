// The notice that Claude Code's hooks are off: it opens while the server says
// so, a dismissal is remembered by layer, a later "not off" clears it, and the
// strip puts it over a release and under a dropped connection.
//
// Run, not read: the hook and the strip are called on fake-react.ts's React
// with a stand-in for the browser's storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { all, mount, one } from "./fake-react";

vi.mock("react", async () => (await import("./fake-react")).react);

const { useHooksOffNotice } = await import("../use-hooks-off-notice");
const { default: DeckBanner } = await import("../components/DeckBanner");
const { default: HooksOffBanner } = await import("../components/HooksOffBanner");
const { default: VersionBanner } = await import("../components/VersionBanner");
const { default: ConnectionBanner } = await import("../components/ConnectionBanner");

const KEY = "agent-dag.hooksOffNoticeDismissed";
const USER = { where: "user", file: "~/.claude/settings.json" } as const;
const ORG = { where: "organization", file: "~/.claude/remote-settings.json" } as const;
const ver = (hooksOff: unknown) => ({ hooksOff }) as never;

let store: Map<string, string>;
beforeEach(() => {
  store = new Map();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    },
    dispatchEvent: () => true,
    setTimeout, clearTimeout,
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("useHooksOffNotice", () => {
  it("opens while the server reports hooks off, and stays shut when it does not", () => {
    const off = mount(useHooksOffNotice, ver(USER));
    expect((off.tree as { hooksOffOpen: boolean }).hooksOffOpen).toBe(true);
    expect((off.tree as { hooksOff: unknown }).hooksOff).toEqual(USER);
    expect((mount(useHooksOffNotice, ver(null)).tree as { hooksOffOpen: boolean }).hooksOffOpen).toBe(false);
    expect((mount(useHooksOffNotice, null).tree as { hooksOffOpen: boolean }).hooksOffOpen).toBe(false);
  });

  it("remembers a dismissal by layer, across a reload", () => {
    const first = mount(useHooksOffNotice, ver(USER));
    (first.tree as { dismissHooksOff: () => void }).dismissHooksOff();
    expect((first.tree as { hooksOffOpen: boolean }).hooksOffOpen).toBe(false);
    expect(store.get(KEY)).toBe("user");
    expect((mount(useHooksOffNotice, ver(USER)).tree as { hooksOffOpen: boolean }).hooksOffOpen).toBe(false);
    // Another layer is news again.
    expect((mount(useHooksOffNotice, ver(ORG)).tree as { hooksOffOpen: boolean }).hooksOffOpen).toBe(true);
  });

  it("clears the dismissal once the server reports hooks on, so a later change is told again", () => {
    const hook = mount(useHooksOffNotice, ver(USER));
    (hook.tree as { dismissHooksOff: () => void }).dismissHooksOff();
    hook.rerender(null as never);
    expect(store.get(KEY)).toBe("user");
    hook.rerender(ver(null));
    expect(store.get(KEY)).toBe("");
    hook.rerender(ver(USER));
    expect((hook.tree as { hooksOffOpen: boolean }).hooksOffOpen).toBe(true);
  });
});

describe("the strip", () => {
  const noop = () => {};
  const strip = (over: Record<string, unknown> = {}, live = true) => DeckBanner({
    restart: { restartedTo: null } as never,
    versionCheck: { notice: null, noticeOpen: false, ...(over.versionCheck as object) } as never,
    upgrade: {} as never,
    hooksOffNotice: { hooksOff: USER, hooksOffOpen: true, dismissHooksOff: noop } as never,
    oldNameNotice: { oldName: null, oldNameOpen: false } as never,
    rating: { ratingPhase: "hidden", ratingScore: null } as never,
    onFeedback: noop, everConnected: true, live, paused: false,
  });
  const release = { notice: { kind: "upgrade", from: "1.0.0", to: "1.0.1" }, noticeOpen: true, version: {}, restartCopy: {} };

  it("shows it over a waiting release", () => {
    const tree = strip({ versionCheck: release });
    expect(one(tree, el => el.type === HooksOffBanner)).not.toBeNull();
    expect(one(tree, el => el.type === VersionBanner)).toBeNull();
  });

  it("lets a dropped connection outrank it", () => {
    const tree = strip({}, false);
    expect(one(tree, el => el.type === ConnectionBanner)).not.toBeNull();
    expect(all(tree, el => el.type === HooksOffBanner)).toHaveLength(0);
  });
});
