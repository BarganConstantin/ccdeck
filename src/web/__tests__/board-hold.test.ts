// The board held under Workspace.
//
// App renders once per live event, and every render used to reach the board
// hidden under Workspace. BoardHold hands React the element it already had, so
// the board does not render at all while hidden and catches up in one render
// when it is shown; the radio the board carries still takes what it plays and
// whether its dialog is open, through BoardRadioContext, since it is heard and
// opened from Workspace too.
import "./web-globals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BoardHold, BoardRadioContext, type BoardRadioState } from "../board-hidden";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
beforeEach(() => {
  // No DOM in this suite: a container with nothing to draw, as idle-tick-p1 does.
  vi.stubGlobal("window", { HTMLIFrameElement: class {} });
  const container = {
    nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: null, textContent: "", addEventListener() {}, removeEventListener() {},
  };
  root = createRoot(container as unknown as Element);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

const fm = {} as BoardRadioState["fm"];
const onClose = () => {};

function Radio(p: { heard: (open: boolean) => void }) {
  const radio = useContext(BoardRadioContext);
  p.heard(radio?.open ?? false);
  return null;
}
function Board(p: { events: number; drawn: (events: number) => void; heard: (open: boolean) => void }) {
  p.drawn(p.events);
  return createElement(Radio, { heard: p.heard });
}

function deck(hidden: boolean, events: number, open: boolean, drawn: (n: number) => void, heard: (o: boolean) => void) {
  return createElement(BoardRadioContext.Provider, { value: { fm, open, onClose } },
    createElement(BoardHold, { hidden }, createElement(Board, { events, drawn, heard })));
}
const mount = (node: ReturnType<typeof deck>) => act(() => { root.render(node); });

describe("the board held while Workspace hides it", () => {
  it("renders on every event while shown", () => {
    const drawn = vi.fn(), heard = vi.fn();
    for (let n = 1; n <= 3; n++) mount(deck(false, n, false, drawn, heard));
    expect(drawn.mock.calls.map(c => c[0])).toEqual([1, 2, 3]);
  });

  it("does not render while hidden, and catches up with the newest events in one render when shown", () => {
    const drawn = vi.fn(), heard = vi.fn();
    mount(deck(false, 1, false, drawn, heard));
    mount(deck(true, 1, false, drawn, heard));
    for (let n = 2; n <= 40; n++) mount(deck(true, n, false, drawn, heard));
    expect(drawn.mock.calls.map(c => c[0])).toEqual([1]);
    mount(deck(false, 41, false, drawn, heard));
    expect(drawn.mock.calls.map(c => c[0])).toEqual([1, 41]);
  });

  it("still opens and closes the radio it carries while hidden, without rendering the board", () => {
    const drawn = vi.fn(), heard = vi.fn();
    mount(deck(false, 1, false, drawn, heard));
    mount(deck(true, 2, false, drawn, heard));
    mount(deck(true, 3, true, drawn, heard));
    expect(heard).toHaveBeenLastCalledWith(true);
    mount(deck(true, 4, false, drawn, heard));
    expect(heard).toHaveBeenLastCalledWith(false);
    expect(drawn).toHaveBeenCalledTimes(1);
  });
});
