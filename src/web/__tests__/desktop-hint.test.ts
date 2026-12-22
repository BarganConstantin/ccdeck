// The one-time desktop app line in What's new: the deck decides when it is due
// (server/desktop-hint.mjs), the page draws it once and tells the deck.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mount, one, textOf } from "./fake-react";
// @ts-expect-error plain .mjs, no types
import { desktopHintDue } from "../../server/desktop-hint.mjs";
// @ts-expect-error plain .mjs, no types
import { installChannel } from "../../server/install-layout.mjs";
// @ts-expect-error plain .mjs, no types
import { FEATURES } from "../../server/usage-day.mjs";
import { DESKTOP_HINT_PREFS, postDesktopHintSeen } from "../desktop-hint";

const mocks = vi.hoisted(() => ({ notes: [] as string[], detached: false }));
vi.mock("react", async importOriginal => ({ ...await importOriginal<typeof import("react")>(), ...(await import("./fake-react")).react }));
vi.mock("../feature-use", () => ({ noteFeature: (name: string) => { mocks.notes.push(name); } }));
vi.mock("../window-role", () => ({ isDetachedWindow: () => mocks.detached }));
const { default: DesktopHint } = await import("../components/DesktopHint");

afterEach(() => { mocks.notes.length = 0; mocks.detached = false; vi.unstubAllGlobals(); });

describe("when the deck says the line is due", () => {
  const npm = { channel: "npm", host: "127.0.0.1:4317", prefs: { desktopHintSeen: false } };
  it("is due for npm on a loopback page that has not seen it", () => {
    expect(desktopHintDue(npm)).toBe(true);
    expect(desktopHintDue({ ...npm, host: "localhost:4317" })).toBe(true);
    expect(desktopHintDue({ ...npm, prefs: {} })).toBe(true);
  });
  it("is not due inside the desktop app, from a checkout, or once seen", () => {
    expect(desktopHintDue({ ...npm, channel: "desktop" })).toBe(false);
    expect(desktopHintDue({ ...npm, channel: "checkout" })).toBe(false);
    expect(desktopHintDue({ ...npm, prefs: { desktopHintSeen: true } })).toBe(false);
  });
  it("is not due for a page opened on a LAN address, a tunnel or without a host", () => {
    for (const host of ["192.168.1.20:4317", "deck.example.com", "my-mac.local:4317", undefined, ""]) {
      expect(desktopHintDue({ ...npm, host })).toBe(false);
    }
  });
  it("takes the channel from the environment and the install root by default", () => {
    expect(desktopHintDue({ prefs: {}, host: "127.0.0.1:1", env: { CCDECK_APP: "1" } })).toBe(false);
    // This test runs from a git checkout, which is not an npm install.
    expect(desktopHintDue({ prefs: {}, host: "127.0.0.1:1", env: {} })).toBe(false);
  });
  it("names the channel as the usage report does", () => {
    const root = mkdtempSync(join(tmpdir(), "ccdeck-hint-"));
    expect(installChannel(root, {})).toBe("npm");
    expect(installChannel(root, { CCDECK_APP: "1" })).toBe("desktop");
    mkdirSync(join(root, ".git"));
    expect(installChannel(root, {})).toBe("checkout");
    writeFileSync(join(root, "x"), "");
    expect(installChannel(root, { CCDECK_APP: "1" })).toBe("desktop");
  });
});

describe("the counting", () => {
  it("lists the three names on the server within the API's 64", () => {
    for (const n of ["desktop-hint", "desktop-hint-open", "desktop-hint-dismiss"]) expect(FEATURES).toContain(n);
    expect(FEATURES.length).toBeLessThanOrEqual(64);
  });
  it("tells the deck, kept alive, and ignores a failure", async () => {
    const fetchMock = vi.fn(() => Promise.reject(new Error("offline")));
    vi.stubGlobal("fetch", fetchMock);
    postDesktopHintSeen();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/prefs");
    expect(init.keepalive).toBe(true);
    expect(JSON.parse(init.body as string)).toEqual(DESKTOP_HINT_PREFS);
    await Promise.resolve();
  });
});

describe("the line in What's new", () => {
  const hint = (tree: unknown) => one(tree, e => e.props.className === "rn-desktop-hint");
  const link = (tree: unknown) => one(tree, e => e.props.href === "https://ccdeck.dev/#download");
  const hide = (tree: unknown) => one(tree, e => e.props["aria-label"] === "Hide this tip");

  it("shows when due, with its link, and marks it seen and counted as it is drawn", () => {
    const onSeen = vi.fn();
    const view = mount(DesktopHint, { due: true, onSeen });
    expect(hint(view.tree)).not.toBeNull();
    expect(textOf(hint(view.tree))).toContain("Prefer a window of its own? The ccdeck desktop app adds a tray icon and updates itself.");
    expect(link(view.tree)!.props.target).toBe("_blank");
    expect(link(view.tree)!.props.rel).toBe("noopener noreferrer");
    expect(onSeen).toHaveBeenCalledTimes(1);
    expect(mocks.notes).toEqual(["desktop-hint"]);
    view.unmount();
  });

  it("stays in the open dialog although the deck then says it is no longer due", () => {
    const view = mount(DesktopHint, { due: true, onSeen: vi.fn() });
    view.rerender({ due: false, onSeen: vi.fn() });
    expect(hint(view.tree)).not.toBeNull();
    view.unmount();
  });

  it("is absent when not due, and says nothing", () => {
    const onSeen = vi.fn();
    const view = mount(DesktopHint, { due: false, onSeen });
    expect(hint(view.tree)).toBeNull();
    expect(onSeen).not.toHaveBeenCalled();
    expect(mocks.notes).toEqual([]);
    view.unmount();
  });

  it("is absent in a detached window even when due", () => {
    mocks.detached = true;
    const onSeen = vi.fn();
    const view = mount(DesktopHint, { due: true, onSeen });
    expect(hint(view.tree)).toBeNull();
    expect(onSeen).not.toHaveBeenCalled();
    expect(mocks.notes).toEqual([]);
    view.unmount();
  });

  it("is hidden at once by the dismiss button, which counts it and marks it seen", () => {
    const onSeen = vi.fn();
    const view = mount(DesktopHint, { due: true, onSeen });
    (hide(view.tree)!.props.onClick as () => void)();
    expect(hint(view.tree)).toBeNull();
    expect(onSeen).toHaveBeenCalledTimes(2);
    expect(mocks.notes).toEqual(["desktop-hint", "desktop-hint-dismiss"]);
    view.unmount();
  });

  it("counts the link's click and marks it seen", () => {
    const onSeen = vi.fn();
    const view = mount(DesktopHint, { due: true, onSeen });
    (link(view.tree)!.props.onClick as () => void)();
    expect(onSeen).toHaveBeenCalledTimes(2);
    expect(mocks.notes).toEqual(["desktop-hint", "desktop-hint-open"]);
    expect(hint(view.tree)).not.toBeNull();
    view.unmount();
  });

  it("is drawn by the What's new dialog and fed by the prefs read", async () => {
    const { readFileSync } = await import("node:fs");
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
    expect(read("../components/ReleaseNotesModal.tsx")).toContain("<DesktopHint due={desktopHint.due} onSeen={desktopHint.onSeen} />");
    expect(read("../components/DeckDialogs.tsx")).toContain("desktopHint={desktopHint}");
    expect(read("../App.tsx")).toContain("loadDesktopHintPrefs: d => setDesktopHintDue(d.desktopHintDue === true)");
    expect(read("../../server/prefs-routes.mjs")).toContain("desktopHintDue({ prefs, host: req?.headers?.host })");
  });
});
