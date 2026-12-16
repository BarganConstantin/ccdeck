// React's "Maximum update depth exceeded" (#185 in a release build), and what
// the deck does about it.
//
// React counts the commits in a row that leave a synchronous update behind,
// and past 50 it throws from the next update anyone asks for. The one that
// throws is not always the one that keeps the run going: it is whoever asks
// first in that commit. The topbar's incident chips asked on every commit (an
// effect with no list), so in any run long enough they were the ones to throw,
// and the report named them and nothing else. They now ask only when the set of
// providers in an incident changes.
//
// And the error boundary gives this one error one quiet redraw: the tree mounts
// again from nothing. A second one inside a minute shows the pane, as every
// other error does at once. The report carries the component path, which is
// what says where a run like this came from.
//
// Run, not read, for the chips: a real React root, with nothing to draw (the
// chip slot is stood in for), and a driver that keeps the run going the way a
// store write from an effect does. Kept by hand for the boundary, the way
// crash-tab-offline.test.ts keeps it: its pane needs a document this file has
// not got.
import "./web-globals";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, Component, createElement, Fragment, useEffect, useSyncExternalStore, type ErrorInfo, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Incident, ProviderStatus } from "../provider-status";
import { incidentOf } from "../provider-status";

vi.mock("../components/ChipPresence", () => ({ default: () => null, CHIP_EXIT_MS: 150 }));
vi.mock("../use-tab-ambient", () => ({ showTabIcon: vi.fn() }));

import { IncidentChips } from "../components/ProviderIncidents";
import ErrorBoundary, { isRedrawError, REDRAW_WINDOW_MS, reportStack } from "../components/ErrorBoundary";
import { showTabIcon } from "../use-tab-ambient";

const NOW = 1_790_662_000_000;
const incident = incidentOf({
  provider: "claude", state: "partial_outage", summary: null, components: ["Claude Code"],
  checkedAt: NOW - 60_000, stale: false, statusPageUrl: "https://status.claude.com",
} satisfies ProviderStatus, NOW) as Incident;

/** A store a component reads with useSyncExternalStore: every write is an
 *  update React runs at once, ahead of anything else. */
function store() {
  let n = 0;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    read: () => n,
    write() { n += 1; listeners.forEach(listener => listener()); },
  };
}
type Store = ReturnType<typeof store>;

/** Keeps a run of commits going: writes the store after every commit. Stops by
 *  itself well past React's limit, so a run React never stops ends anyway. */
function Driver({ s }: { s: Store }) {
  useEffect(() => { if (s.read() < 1000) s.write(); });
  return null;
}

/** The topbar's shape: the chips first, the rest of the app after them. */
function Topbar({ s }: { s: Store }) {
  useSyncExternalStore(s.subscribe, s.read);
  return createElement(Fragment, null, createElement(IncidentChips, { incidents: [incident] }), createElement(Driver, { s }));
}

/** What a boundary hears: the error and the component it came from. */
class Catch extends Component<{ children: ReactNode; seen: { error?: Error; stack?: string } }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) { this.props.seen.error = error; this.props.seen.stack = info.componentStack ?? ""; }
  render() { return this.state.failed ? null : this.props.children; }
}

/** The first component the component path names. */
const thrower = (componentStack = "") => /at (\w+)/.exec(componentStack)?.[1];

let root: Root;

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", {
    HTMLIFrameElement: class {},
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
  });
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(() => {
  // React logs what a boundary caught; the boundary logs and forwards it.
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
  vi.mocked(showTabIcon).mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe("a run of commits that never settles", () => {
  beforeEach(() => {
    const container = {
      nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml",
      ownerDocument: null, textContent: "", addEventListener() {}, removeEventListener() {},
    };
    root = createRoot(container as unknown as Element);
  });
  afterEach(async () => { await act(async () => root.unmount()); });

  it("is stopped by React where it starts, not at the incident chips", async () => {
    const seen: { error?: Error; stack?: string } = {};
    const s = store();
    await act(async () => root.render(createElement(Catch, { seen }, createElement(Topbar, { s }))));
    expect(isRedrawError(seen.error)).toBe(true);
    // Before, the chips asked for an update on every commit and so threw first,
    // whoever kept the run going: the path said IncidentChips.
    expect(thrower(seen.stack)).toBe("Driver");
  });
});

/** The boundary, with React's part done by hand: what getDerivedStateFromError
 *  gives is applied, then componentDidCatch runs, and setState lands at once. */
function boundary() {
  const b = new ErrorBoundary({ children: "the deck" });
  b.setState = ((patch: object) => { b.state = { ...b.state, ...patch }; }) as typeof b.setState;
  return b;
}
function crash(b: ErrorBoundary, error: Error, componentStack = "\n    at IncidentChips\n    at header\n    at Inner") {
  b.state = { ...b.state, ...ErrorBoundary.getDerivedStateFromError(error) };
  const decided = b.render();
  b.componentDidCatch(error, { componentStack });
  return decided;
}
const depth = () => new Error("Minified React error #185; visit https://reactjs.org/docs/error-decoder.html?invariant=185 for the full message");
const pane = (node: ReactNode) => (node as ReactElement | null)?.props?.className;

describe("the error boundary and an update-depth error", () => {
  it("knows it in a release build's words and a dev build's, and nothing else", () => {
    expect(isRedrawError(depth())).toBe(true);
    expect(isRedrawError(new Error("Maximum update depth exceeded. This can happen when a component repeatedly calls setState"))).toBe(true);
    expect(isRedrawError(new Error("Minified React error #418; visit https://reactjs.org/docs/error-decoder.html?invariant=418"))).toBe(false);
    expect(isRedrawError(new Error("Cannot read properties of undefined (reading 'agents')"))).toBe(false);
  });

  it("draws the deck again, once, with no pane in between and the tab left as it was", () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const b = boundary();
    expect(crash(b, depth())).toBeNull();
    expect(b.state.error).toBeNull();
    expect(b.render()).toBe("the deck");
    expect(showTabIcon).not.toHaveBeenCalled();
  });

  it("shows the pane for a second one inside the minute", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(NOW);
    const b = boundary();
    crash(b, depth());
    now.mockReturnValue(NOW + REDRAW_WINDOW_MS - 1);
    const second = depth();
    crash(b, second);
    expect(b.state.error).toBe(second);
    expect(pane(b.render())).toBe("error-fallback");
    expect(showTabIcon).toHaveBeenCalledWith("offline");
  });

  it("redraws quietly again once the minute is out", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(NOW);
    const b = boundary();
    crash(b, depth());
    now.mockReturnValue(NOW + REDRAW_WINDOW_MS);
    crash(b, depth());
    expect(b.render()).toBe("the deck");
  });

  it("shows the pane at once for any other error, as before", () => {
    const b = boundary();
    const error = new Error("Cannot read properties of undefined (reading 'agents')");
    expect(pane(crash(b, error))).toBe("error-fallback");
    expect(b.state.error).toBe(error);
    expect(showTabIcon).toHaveBeenCalledWith("offline");
  });
});

describe("the report a caught error forwards", () => {
  const sent = () => JSON.parse(String((vi.mocked(fetch).mock.calls[0]?.[1] as RequestInit).body)) as { message: string; stack?: string };

  it("carries the component path after the script stack, in the one stack field", () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const error = depth();
    error.stack = "Error: Minified React error #185\n    at gi (app.js:1:2)\n    at x1e (app.js:139:1862)";
    crash(boundary(), error, "\n    at x1e (app.js:139:1862)\n    at div\n    at header\n    at Inner");
    const body = sent();
    expect(body.message).toContain("#185");
    expect(body.stack).toBe([
      "Error: Minified React error #185\n    at gi (app.js:1:2)\n    at x1e (app.js:139:1862)",
      "--- component stack ---",
      "at x1e (app.js:139:1862)\nat div\nat header\nat Inner",
    ].join("\n"));
  });

  it("keeps the path within the field's cap, whatever the script stack's length", () => {
    const frames = Array.from({ length: 60 }, (_, n) => `    at Frame${n} (app.js:${n}:1)`).join("\n");
    const stack = reportStack("x".repeat(10_000), `\n${frames}`)!;
    expect(stack.length).toBeLessThanOrEqual(4000);
    expect(stack).toContain("--- component stack ---\nat Frame0 (app.js:0:1)");
    expect(stack).not.toContain("Frame40");
  });

  it("is the script stack alone when React gave no path", () => {
    expect(reportStack("Error: x\n    at a", null)).toBe("Error: x\n    at a");
    expect(reportStack(undefined, "")).toBeUndefined();
  });
});
