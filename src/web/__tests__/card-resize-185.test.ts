// React's "Maximum update depth exceeded" (#185) on boards with many sessions,
// and the commits a resize of the board costs.
//
// Every agent card measures its foot again when the foot changes width, and it
// flushes that change before paint. Measured on a board of 60 sessions (about
// 450 cards) in the browser: a theme change, a drag or a burst of events
// resized every card at once, and each card's flush was a commit of its own,
// about 660 commits in one task where 9 sessions made 17. The count grew with
// the board. React gives up after 50 commits in a row that each leave a
// synchronous update behind, so a board big enough had nothing between it and
// the error screen but luck.
//
// Every card now shares one observer: a resize of the whole board is one
// flush, one commit, at any size.
//
// Run, not read: a real React root with nothing to draw, cards that hold the
// hook, and a ResizeObserver that delivers the way a browser does, every
// observer with a changed target in turn, all inside one task.
import "./web-globals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, Profiler, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useFootResize, type FootChange } from "../card-foot-resize";

/** An element that only has the two widths the hook reads. */
interface FakeElement { clientWidth: number; offsetWidth: number; resized: boolean }

const observers = new Set<FakeObserver>();
class FakeObserver {
  readonly targets = new Set<FakeElement>();
  constructor(private readonly callback: ResizeObserverCallback) { observers.add(this); }
  observe(target: FakeElement) { this.targets.add(target); }
  unobserve(target: FakeElement) { this.targets.delete(target); }
  disconnect() { this.targets.clear(); observers.delete(this); }
  deliver() {
    const changed = [...this.targets].filter(t => t.resized);
    if (changed.length) this.callback(changed.map(target => ({ target })) as never, this as never);
  }
}
/** One rendering step of the browser: every observer whose targets changed
 *  gets its callback, one after another, in the same task. */
function renderingStep(elements: FakeElement[]) {
  for (const observer of [...observers]) observer.deliver();
  for (const el of elements) el.resized = false;
}

let root: Root;
let commits = 0;
let changes: FootChange[] = [];

function Card({ foot, clock }: { foot: FakeElement; clock: FakeElement }) {
  const footRef = useRef(foot as unknown as HTMLElement);
  const clockRef = useRef(clock as unknown as HTMLElement);
  const [, setNotch] = useState(0);
  const [, setBeat] = useState(0);
  useFootResize(footRef, clockRef, change => {
    changes.push(change);
    setNotch(n => n + 1);
    if (change.clockMoved || change.to < change.from) setBeat(b => b + 1);
  });
  return null;
}

function board(cards: { foot: FakeElement; clock: FakeElement }[]) {
  return createElement(Profiler, { id: "board", onRender: () => { commits += 1; } },
    ...cards.map((card, i) => createElement(Card, { key: i, ...card })));
}

function cardsOf(n: number) {
  return Array.from({ length: n }, () => ({
    foot: { clientWidth: 256, offsetWidth: 256, resized: false },
    clock: { clientWidth: 40, offsetWidth: 40, resized: false },
  }));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", {
    HTMLIFrameElement: class {},
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
  });
  vi.stubGlobal("ResizeObserver", FakeObserver);
  observers.clear();
  commits = 0;
  changes = [];
  const container = {
    nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: null, textContent: "", addEventListener() {}, removeEventListener() {},
  };
  root = createRoot(container as unknown as Element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("a resize of every card on the board", () => {
  for (const n of [10, 100, 450]) {
    it(`is one commit with ${n} cards, and reaches every card`, async () => {
      const cards = cardsOf(n);
      await act(async () => root.render(board(cards)));
      commits = 0;
      // The board narrows every card at once (a theme, a drag, a panel).
      for (const { foot } of cards) { foot.clientWidth = 220; foot.resized = true; }
      act(() => renderingStep(cards.map(c => c.foot)));
      expect(changes).toHaveLength(n);
      expect(changes.every(c => c.from === 256 && c.to === 220 && !c.clockMoved)).toBe(true);
      expect(commits).toBe(1);
    });
  }

  it("is no commit at all when no width changed", async () => {
    const cards = cardsOf(100);
    await act(async () => root.render(board(cards)));
    commits = 0;
    for (const { foot } of cards) foot.resized = true;
    act(() => renderingStep(cards.map(c => c.foot)));
    expect(changes).toHaveLength(0);
    expect(commits).toBe(0);
  });

  it("counts a clock that changed width, with the foot as it was", async () => {
    const cards = cardsOf(3);
    await act(async () => root.render(board(cards)));
    cards[1].clock.offsetWidth = 52;
    cards[1].clock.resized = true;
    act(() => renderingStep([cards[1].clock]));
    expect(changes).toEqual([{ from: 256, to: 256, clockMoved: true }]);
  });

  it("stops watching a card that left the board", async () => {
    const cards = cardsOf(4);
    await act(async () => root.render(board(cards)));
    await act(async () => root.render(board(cards.slice(0, 2))));
    for (const { foot } of cards) { foot.clientWidth = 200; foot.resized = true; }
    act(() => renderingStep(cards.map(c => c.foot)));
    expect(changes).toHaveLength(2);
  });
});
