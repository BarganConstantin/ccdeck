// When the alert stack leaves a waiting session without a card: only when the
// pane the reader is working in shows its question, in Chat or in Term. And
// where Open puts a session that needs a new pane.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alertSessions } from "../use-chat-alerts";
import { blockKey } from "../notify";
import type { BlockedSession } from "../ambient-counts";
import {
  focusedSightKey, onFocusedSight, openedFrom, rememberedView, resetChatViews, rememberView, setWorkingView, workingView,
} from "../chat-view-memory";
import { questionInSight, reportSight, type PaneSight } from "../question-in-sight";
import { isDrawn } from "../use-chat-pane-links";

const T0 = 1_000;
const sight = (over: Partial<PaneSight> = {}): PaneSight => ({
  focused: true, session: "a", view: "term", live: true, scrolledBack: false, drawn: true, ...over,
});

beforeEach(() => {
  const items = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => { items.set(k, v); }, removeItem: (k: string) => { items.delete(k); } } });
  resetChatViews();
});
afterEach(() => { vi.unstubAllGlobals(); resetChatViews(); });

describe("the question a pane shows", () => {
  it("Term: the live terminal of the session, at the bottom, in the focused pane", () => {
    expect(questionInSight(sight())).toBe("a");
  });

  it("Chat: the Decision card is in front, whatever Term would be doing", () => {
    expect(questionInSight(sight({ view: "chat", live: false, scrolledBack: true }))).toBe("a");
  });

  it("a pane the reader is not working in shows nothing, in either view", () => {
    expect(questionInSight(sight({ focused: false }))).toBeNull();
    expect(questionInSight(sight({ focused: false, view: "chat" }))).toBeNull();
  });

  it("Term scrolled back, not live (connecting, read only, offline), or no session shows nothing", () => {
    expect(questionInSight(sight({ scrolledBack: true }))).toBeNull();
    expect(questionInSight(sight({ live: false }))).toBeNull();
    expect(questionInSight(sight({ session: null }))).toBeNull();
  });

  it("a pane that is not drawn (folded, under another view, page behind) shows nothing", () => {
    expect(questionInSight(sight({ drawn: false }))).toBeNull();
    expect(questionInSight(sight({ drawn: false, view: "chat" }))).toBeNull();
  });

  it("isDrawn wants a box on screen in a page in front", () => {
    const el = (w: number, h: number, rects = 1) => ({ offsetWidth: w, offsetHeight: h, getClientRects: () => ({ length: rects }) }) as unknown as HTMLElement;
    vi.stubGlobal("document", { hidden: false });
    expect(isDrawn(null)).toBe(false);
    expect(isDrawn(el(400, 300))).toBe(true);
    expect(isDrawn(el(0, 300))).toBe(false);
    expect(isDrawn(el(400, 300, 0))).toBe(false);
    vi.stubGlobal("document", { hidden: true });
    expect(isDrawn(el(400, 300))).toBe(false);
  });
});

describe("the panes' reports", () => {
  it("two split panes: only the focused pane's session is held; focus moving brings the other back", () => {
    const left = {}, right = {};
    const changed = vi.fn();
    onFocusedSight(changed);
    // Left shows A and has the focus; right shows B in Chat without it.
    reportSight(left, sight({ session: "a" }));
    reportSight(right, sight({ session: "b", view: "chat", focused: false }));
    expect(focusedSightKey()).toBe("a");
    // The focus moves to the right pane: A is no longer in sight, B is.
    reportSight(left, sight({ session: "a", focused: false }));
    reportSight(right, sight({ session: "b", view: "chat" }));
    expect(focusedSightKey()).toBe("b");
    // A scroll back in B's Term view (switched to Term) lets B's card return.
    reportSight(right, sight({ session: "b", scrolledBack: true }));
    expect(focusedSightKey()).toBe("");
    expect(changed).toHaveBeenCalled();
  });
});

describe("the cards", () => {
  const block = (id: string): BlockedSession => ({ id, name: id, label: id, waiting: { kind: "question", message: "?", since: T0 } }) as unknown as BlockedSession;
  const ids = (list: BlockedSession[]) => list.map(b => b.id);
  const seen = new Set<string>();

  it("a session whose question the focused pane shows has no card; the other still has", () => {
    expect(ids(alertSessions([block("a"), block("b")], seen, new Set(), new Set(["a"])))).toEqual(["b"]);
  });

  it("with the question out of sight the card is back, unless dismissed", () => {
    expect(ids(alertSessions([block("a")], seen, new Set(), new Set()))).toEqual(["a"]);
    const dismissed = new Set([blockKey("a", block("a").waiting)]);
    expect(alertSessions([block("a")], seen, dismissed, new Set())).toEqual([]);
  });

  it("the session stays in the waiting list that draws the Waiting indicator", () => {
    const waiting = [block("a")];
    alertSessions(waiting, seen, new Set(), new Set(["a"]));
    expect(waiting).toHaveLength(1);
  });
});

describe("Open and the view", () => {
  it("a session no pane has opens in the view the reader comes from", () => {
    rememberView("a", "chat");
    openedFrom("a", false, "term");
    expect(rememberedView("a")).toBe("term");
    openedFrom("b", false, "chat");
    expect(rememberedView("b")).toBe("chat");
  });

  it("a session a pane has keeps its own view, an Open never switches it", () => {
    rememberView("a", "term");
    openedFrom("a", true, "chat");
    expect(rememberedView("a")).toBe("term");
  });

  it("with no view to come from (no pane in work) the session's own memory stands", () => {
    rememberView("a", "chat");
    openedFrom("a", false, null);
    expect(rememberedView("a")).toBe("chat");
  });

  it("the view comes from the pane the reader works in", () => {
    const left = {}, right = {};
    expect(workingView()).toBeNull();
    setWorkingView(left, "term");
    expect(workingView()).toBe("term");
    setWorkingView(right, "chat");
    expect(workingView()).toBe("chat");
    setWorkingView(right, null);
    expect(workingView()).toBe("term");
  });
});
