// A Workspace pane's tabs, in its header (workspace-split.ts, StageShell.tsx).
//
// ONLY WITH TWO OR MORE. A pane holding one session draws the header it always
// drew: the session's name, and its ✕, which closes that one session and with
// it the pane. Once it holds a second, the name's place is the
// strip: each tab the mark its session's row wears in the Sessions list (Done's
// tick for a turn that ended, as the list says it) and its name, the one on
// show filled, and a state word only where the header would say one ("waiting
// 6m"). The rest of the row, the context chip and the controls, are
// the tab on show's. No new row: the strip is the header.
//
// A TAB STRIP BY THE CONTRACT (tablist-keys.ts), WITH MANUAL ACTIVATION. One
// stop in the tab order; Left and Right walk the focus along the tabs, and the
// stop with it, Home and End are the ends, and the tab on show stays on show:
// showing a tab attaches its terminal, which costs a moment and a connection,
// so the strip does not attach every tab it passes. Space shows the tab under
// the keyboard and leaves the keyboard on the strip; Enter or a press shows it
// and puts the keyboard in its terminal. Delete closes the tab under the
// keyboard, a middle press or the tab's own × the one under the pointer.
// Closing stops nothing: the session runs on, and stays in the list.
//
// CLOSING IS DONE ON THE TAB, NEVER IN THE HEADER'S CORNER. While the strip is
// drawn the header draws no ✕ of its own: each tab closes itself, as a
// browser's tabs do, and the pane closes with its last one. Closing tabs down
// to one gives the one-session header back, with its ✕.
//
// A TAB'S OWN ×. The tab on show always draws its ×, in room of its own after
// the name, so no letter lies under it and a fingertip, which has no hover,
// reaches it as a pointer does. The other tabs draw theirs only under the
// pointer or with the keyboard on them, at their end; at rest they stay their
// names. That × lies over the tab's last letters, which fade out under it, so
// the tab keeps its width and nothing in the strip moves. A press on the
// × closes the tab as a middle press does (closing the tab on show brings the
// one beside it on), never shows the tab first, and takes no focus. Tab and ×
// are two buttons side by side in one slot, never one inside the other, and
// the × is no stop of the strip's: the strip keeps its one stop, its arrows
// and its Delete, and the × keeps its name for a screen reader or a voice.
//
// ONE TERMINAL A PANE. Every tab shows the pane's one stage, which attaches
// the chosen tab's session in place (StageShell.tsx): a tab not on show holds
// no connection, and its session runs on in tmux.
//
// NARROW. The strip scrolls sideways (a wheel scrolls it too), and once it
// holds more than it shows, a chevron after it lists every tab in a menu, so no
// tab is out of reach at 641 wide. A tab's state word gives way before its
// name, and no word leaves its tab (workspace-split.css); at a new width the
// strip keeps the tab on show, or the one under the keyboard, in its view.
//
// ICONS WHEN TIGHT. When every tab cannot show its whole name, the tabs not on
// show keep only their glyph (the Claude, Codex or terminal mark the tab
// already draws), the tab on show its name; when even that does not fit, the
// tab on show goes icon-only too (`data-compact` 0, 1, 2 on the strip). An
// icon-only session tab wears its agent's logo, the one its Sessions row and its
// pane's header draw, with its state mark as a small badge on the logo's corner;
// a plain terminal keeps the terminal glyph. Decided by trying each mode in turn
// at the strip's present width (compactMode), so a mode never changes the width the next decision is made at: one width, one mode. The
// name stays the tab's tooltip and its accessible name (aria-label), and the
// menu below still lists every tab by name. A tab with no glyph keeps its name.
//
// THE MENU CLOSES TABS TOO. Each row shows its tab, and the × after it closes
// that tab without showing it first, through the strip's own close (onClose):
// the same lifecycle as Delete on a tab or the tab's own ×. Row and × are two
// items side by side, never one inside the other. Up and Down walk the rows,
// Right goes on to the row's ×, Left comes back, and a bare Delete on either
// closes the row's tab. The keyboard then lands on the next row (the one
// before, from the last), and the menu stays open, with its chevron, for the
// next close, even once the strip has room for every tab; shut then, the
// chevron goes and the keyboard it was handed lands on the strip.
import { useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent, type FocusEvent, type KeyboardEvent, type WheelEvent } from "react";
import { useT } from "../../i18n";
import { menuMove } from "../../menu-keys";
import { isBrowserChord } from "../../shortcuts";
import { tabStripManualMove, type TabStripKey } from "../../tablist-keys";
import AnchoredPopover from "../AnchoredPopover";
import { KitIcon } from "../kit-icons";
import type { StageStatus } from "./stage-model";
import { CloseGlyph, ShellGlyph, StageGlyph, type StageGlyphKind } from "./stage-icons";
import ProviderAvatar from "../ProviderAvatar";
import type { Provider } from "../../types";
import SharedMark from "./SharedMark";

/** One tab of the strip. */
export interface PaneTabItem {
  /** The tab's lasting key (workspace-split.ts tabKey). */
  key: string;
  /** Its element's id. */
  id: string;
  /** The session's name, as the rail and the board name it. */
  name: string;
  sessionId?: string;
  /** A plain terminal's held id (workspace-split heldId): what its drag to another window carries. */
  shellId?: string;
  status: StageStatus;
  /** The mark its row wears in the Sessions list (SessionList.tsx
   *  rowGlyphOf), for a session the board knows; else the header's. */
  mark?: StageGlyphKind;
  /** The session's agent, the logo its Sessions row and its pane's header
   *  draw (ProviderAvatar): what an icon-only tab shows, with its state as a
   *  small badge on the logo's corner. */
  provider?: Provider;
  /** A plain terminal: the terminal mark stands where a session's state mark
   *  would, since it has no session on the board to say one. */
  shell?: true;
  /** How many live Claude processes hold its session, when two or more do:
   *  the tab says so after its name (SharedMark). */
  sharedBy?: number;
  /** On show in its pane. */
  on: boolean;
  /** The id of the pane's stage, the panel every tab of the pane shows. */
  panel?: string;
}

/** The strip, as a pane's header is handed it. */
export interface PaneTabsView {
  items: PaneTabItem[];
  /** A tab shown: by Space on the strip (`keys` false, the keyboard stays on
   *  the strip), or by a press or Enter (the keyboard goes into its
   *  terminal). */
  /** `id`: a session id, or a plain terminal's held id. */
  onDragTab?(e: DragEvent<HTMLElement>, id: string, name: string): void;
  onSelect(key: string, how: { keys: boolean }): void;
  /** A tab closed: from the strip by Delete (`keys`), a middle press or the
   *  tab's own ×, or its row's × or Delete in the strip's menu (`keys` and
   *  `menu`: the menu keeps the keyboard, on its next row, and no terminal
   *  takes it). */
  onClose(key: string, how: { keys: boolean; menu?: boolean }): void;
  /** The strip's menu, open or not, held above the header (TerminalStage.tsx):
   *  the close of the tab on show draws the header afresh for the tab that
   *  comes on, and the menu stays open through that. Left out, the strip
   *  holds it. */
  menu?: { open: TabsMenuOpen | null; set(next: TabsMenuOpen | null): void };
}

/** The strip's menu while open: the end its focus starts at, and the row a
 *  close from it lands on. */
export interface TabsMenuOpen {
  at: "first" | "last";
  land?: string;
}

/** A tab as the header draws it: its glyph, and the words StageHeader has
 *  for its state. */
export interface PaneTabWords {
  glyph: StageGlyphKind | null;
  /** "waiting 6m", or null for a normal state. */
  word: string | null;
  /** The whole sentence, for a screen reader and the tooltip. */
  sentence: string;
}

/** What a key on tab `at` of the strip, the one the keyboard is on, asks:
 *  Delete closes that tab, Space shows it, and the arrows, Home and End move
 *  the keyboard to another (tablist-keys.ts, manual activation); anything
 *  else, Enter among it, is not the strip's. */
export function stripKey(e: TabStripKey, at: number, items: readonly Pick<PaneTabItem, "key">[]): { kind: "close" | "focus" | "show"; key: string } | null {
  if (at < 0 || at >= items.length) return null;
  if (e.key === "Delete" && !e.ctrlKey && !e.metaKey && !e.altKey) return { kind: "close", key: items[at]!.key };
  const move = tabStripManualMove(e, at, items.length);
  if (move.kind === "focus") return { kind: "focus", key: items[move.index]!.key };
  if (move.kind === "activate") return { kind: "show", key: items[move.index]!.key };
  return null;
}

/** The strip's one tab stop: the tab the keyboard moved to while it is on the
 *  strip, else the tab on show. */
export function stripStop(items: readonly Pick<PaneTabItem, "key" | "on">[], focused: string | null): string | null {
  if (focused && items.some(x => x.key === focused)) return focused;
  return items.find(x => x.on)?.key ?? items[0]?.key ?? null;
}

/** What a key asks on row `at` of the strip's menu, on the row itself or on
 *  its × (`on`): close that row's tab (a bare Delete on either), or move the
 *  keyboard to a row or to a row's ×. Up, Down, Home and End on a row are the
 *  menu's own (AnchoredPopover walks the rows); from a × they walk the rows
 *  as from its row. Enter and Space are the item's own press. */
export function menuRowKey(e: TabStripKey, at: number, count: number, on: "row" | "x"): { kind: "close" | "row" | "x"; index: number } | null {
  if (at < 0 || at >= count || isBrowserChord(e)) return null;
  if (e.key === "Delete") return { kind: "close", index: at };
  if (on === "row") return e.key === "ArrowRight" ? { kind: "x", index: at } : null;
  if (e.key === "ArrowLeft") return { kind: "row", index: at };
  const move = menuMove(e, at, count);
  return move.kind === "focus" ? { kind: "row", index: move.index } : null;
}

/** The row the keyboard lands on once tab `key` is closed from the menu: the
 *  next one, else the one before. None once one tab is left: the strip goes
 *  then, its menu with it, and the pane takes the keys, as after Delete on the
 *  strip (StageShell.tsx). */
export function menuLanding(items: readonly Pick<PaneTabItem, "key">[], key: string): string | null {
  const at = items.findIndex(x => x.key === key);
  if (at < 0 || items.length - 1 < 2) return null;
  return (items[at + 1] ?? items[at - 1])!.key;
}

/** The tab the strip keeps in its view: the one under the keyboard while the
 *  keyboard is on the strip, else the tab on show. At a new width, and once
 *  the keyboard leaves, the strip scrolls to it, so the strip's edge never
 *  cuts the name of the tab on show. */
export function tabInView(strip: Pick<Element, "contains" | "querySelector">, active: Element | null): Element | null {
  const under = active?.closest?.("[role=tab]") ?? null;
  if (under && strip.contains(under)) return under;
  return strip.querySelector("[role=tab][aria-selected=true]");
}

/** How much of the strip's names show: 0 all, 1 all but the tab on show's
 *  (the others icon-only), 2 none. */
export type TabsCompact = 0 | 1 | 2;

/** The first mode that fits, the strip's own `fits` asked in order; the last
 *  (icons only, scrolling and the menu from there) when none does. */
export function compactMode(fits: (mode: 0 | 1) => boolean): TabsCompact {
  return fits(0) ? 0 : fits(1) ? 1 : 2;
}

/** The tab's whole accessible name, which an icon-only tab no longer has as
 *  content: its name and, when it has one, its state sentence. */
export function tabLabel(name: string, sentence: string): string {
  return sentence ? `${name} · ${sentence}` : name;
}

type Span = { left: number; right: number };
/** How far the strip scrolls for `tab` to be in its view: 0 when it already
 *  is; a tab wider than the strip shows its start. */
export function revealBy(strip: Span, tab: Span): number {
  if (tab.left < strip.left) return tab.left - strip.left;
  if (tab.right > strip.right) return Math.min(tab.right - strip.right, tab.left - strip.left);
  return 0;
}

/** Scrolls the strip alone, never a box around it, to `tab`. */
function reveal(strip: HTMLElement, tab: Element | null) {
  const by = tab ? revealBy(strip.getBoundingClientRect(), tab.getBoundingClientRect()) : 0;
  if (by) strip.scrollLeft += by;
}

export default function PaneTabs({ view, words, onRename }: {
  view: PaneTabsView;
  words(status: StageStatus): PaneTabWords;
  /** A double press on the tab on show names its session or terminal. */
  onRename?: () => void;
}) {
  const t = useT();
  const listRef = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [compact, setCompact] = useState<TabsCompact>(0);
  // The tab the keyboard is on, while it is on the strip: the strip's one tab
  // stop. Back to the tab on show once the keyboard leaves the strip.
  const [focused, setFocused] = useState<string | null>(null);
  // The menu, open at its first row or its last; open, it keeps its chevron.
  const held = useState<TabsMenuOpen | null>(null);
  const [menu, setMenu] = view.menu ? [view.menu.open, view.menu.set] : held;
  const count = view.items.length;
  const onKey = view.items.find(x => x.on)?.key ?? null;
  const stop = stripStop(view.items, focused);
  // What a tab's width depends on, besides the strip's own: a new name or
  // state decides the mode again.
  const shape = view.items.map(x => `${x.key}:${x.name}:${x.status.state}:${x.shell ? 1 : 0}`).join("|");
  // Whether the strip holds more than it shows: the menu is drawn only then.
  // A new width (a window or a divider moved) keeps its tab in view.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    // Mode 0 is asked with every tab at its whole name (no state word, no
    // shrinking: the names as they are), mode 1 with the tab on show free to
    // shrink to its floor; a strip that holds a tab with no glyph to show.
    const fits = (mode: 0 | 1) => {
      el.dataset.compact = String(mode);
      if (mode === 0) el.setAttribute("data-measure", ""); else el.removeAttribute("data-measure");
      return el.scrollWidth <= el.clientWidth + 1;
    };
    const measure = () => {
      const mode = el.querySelector("[data-able]") ? compactMode(fits) : 0;
      el.dataset.compact = String(mode);
      el.removeAttribute("data-measure");
      setCompact(mode);
      setOver(el.scrollWidth > el.clientWidth + 1);
      reveal(el, tabInView(el, document.activeElement));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    // The strip is as wide as its tabs, so a wider header changes the room and
    // not the strip: the header around it is watched as well.
    if (el.parentElement) watch.observe(el.parentElement);
    // The tab on show grows once its state word arrives, in a strip that
    // keeps its width: that is a new width too.
    const on = el.querySelector("[role=tab][aria-selected=true]");
    if (on) watch.observe(on);
    return () => watch.disconnect();
  }, [count, onKey, shape]);
  // The tab on show is scrolled into the strip's view, and again once the
  // menu's chevron takes its room at the strip's end.
  useEffect(() => {
    const el = onKey ? listRef.current?.querySelector<HTMLElement>("[role=tab][aria-selected=true]") : null;
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [onKey, over]);

  const tabOf = (target: EventTarget | null) => {
    const tab = (target as HTMLElement | null)?.closest?.("[role=tab]");
    return tab ? view.items.find(x => x.id === tab.id) ?? null : null;
  };
  const keyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const tab = tabOf(e.target);
    if (!tab) return;
    const ask = stripKey(e, view.items.indexOf(tab), view.items);
    if (!ask) return;
    // The deck's own Delete (the selected card's) and arrows stay out of it,
    // and Space neither scrolls nor presses the tab (keyUp).
    e.preventDefault();
    e.stopPropagation();
    if (ask.kind === "close") view.onClose(ask.key, { keys: true });
    else if (ask.kind === "show") view.onSelect(ask.key, { keys: false });
    else {
      const to = view.items.find(x => x.key === ask.key);
      const el = to ? document.getElementById(to.id) : null;
      setFocused(ask.key);
      el?.focus();
      el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  };
  // A button presses itself on Space's release: the tab was shown on the
  // press already (keyDown), and a second show would put the keys in the
  // terminal.
  const keyUp = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === " " && tabOf(e.target)) e.preventDefault();
  };
  // Whichever way the keyboard came to a tab, that tab is the strip's stop;
  // once it leaves the strip, the stop is the tab on show again.
  const focusIn = (e: FocusEvent<HTMLDivElement>) => {
    const tab = tabOf(e.target);
    if (tab) setFocused(tab.key);
  };
  const focusOut = (e: FocusEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setFocused(null);
    // Back to the tab on show, which the keyboard may have scrolled away from.
    reveal(e.currentTarget, tabInView(e.currentTarget, null));
  };
  // A wheel turned over the strip scrolls it sideways: the header has nothing
  // to scroll up or down.
  const wheel = (e: WheelEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    el.scrollLeft += e.deltaY;
  };

  return (
    <>
      <div ref={listRef} className="ts-tabs" role="tablist" data-compact={compact} aria-label={t("board.stage.tabs.label")} onKeyDown={keyDown} onKeyUp={keyUp} onFocus={focusIn} onBlur={focusOut} onWheel={wheel}>
        {view.items.map(x => (
          <StripTab key={x.key} x={x} w={words(x.status)} stop={stop} view={view}
            closeName={t("board.stage.tabs.close", { name: x.name })} onRename={onRename} renameTip={t("board.rename.double")} />
        ))}
      </div>
      {(over || menu) && (
        <TabsMenu view={view} words={words} menu={menu} setMenu={setMenu} over={over}
          toStrip={() => { const to = view.items.find(x => x.key === stop); if (to) document.getElementById(to.id)?.focus(); }} />
      )}
    </>
  );
}

/** One tab of the strip and its ×: two buttons side by side in a slot, which
 *  is no item of the tablist's (role="presentation"), so the tabs stay the
 *  tablist's own. No hooks, so a plain-node test can read its presses. */
export function StripTab({ x, w, stop, view, closeName, onRename, renameTip }: {
  x: PaneTabItem;
  w: PaneTabWords;
  /** The strip's one tab stop (stripStop). */
  stop: string | null;
  view: Pick<PaneTabsView, "onSelect" | "onClose" | "onDragTab">;
  /** "Close <name>": the ×'s name and tooltip. */
  closeName: string;
  onRename?: () => void;
  /** "Double-click to rename": said in the tooltip of the tab on show, which
   *  a double press renames. */
  renameTip?: string;
}) {
  const glyph = x.mark ?? w.glyph;
  return (
    <div role="presentation" className="ts-tab-slot" data-on={x.on || undefined} data-able={(x.shell || !!glyph) || undefined}>
      <button
        type="button"
        role="tab"
        id={x.id}
        className="wsp-tab ts-tab"
        aria-selected={x.on}
        aria-controls={x.panel}
        aria-label={tabLabel(x.name, w.sentence)}
        tabIndex={x.key === stop ? 0 : -1}
        data-on={x.on || undefined}
        title={[x.name, w.word ? w.sentence : "", x.on && onRename ? renameTip : ""].filter(Boolean).join(" · ")}
        draggable={!!(x.sessionId ?? x.shellId) && !!view.onDragTab}
        onDragStart={e => {
          const held = x.sessionId ?? x.shellId;
          if (!held || !view.onDragTab) return;
          e.stopPropagation();
          view.onDragTab(e, held, x.name);
        }}
        onClick={() => view.onSelect(x.key, { keys: true })}
        // A middle press closes the tab, and is never the browser's
        // scroll-by-dragging that a middle press starts elsewhere.
        onMouseDown={e => { if (e.button === 1) e.preventDefault(); }}
        onAuxClick={e => {
          if (e.button !== 1) return;
          e.preventDefault();
          view.onClose(x.key, { keys: false });
        }}
        onDoubleClick={x.on ? onRename : undefined}
      >
        {/* What fades under the × (workspace-split.css); the tab's fill stays. */}
        <span className="ts-tab-in">
          {x.shell ? <ShellGlyph /> : glyph && <StageGlyph kind={glyph} />}
          {x.provider && (
            <span className="ts-tab-logo" aria-hidden="true">
              <ProviderAvatar provider={x.provider} decorative />
              {glyph && <span className="ts-tab-badge"><StageGlyph kind={glyph} /></span>}
            </span>
          )}
          <span className="wsp-tab-name">{x.name}</span>
          {x.sharedBy != null && x.sharedBy >= 2 && <SharedMark count={x.sharedBy} className="ts-tab-shared" compact />}
          {w.word && <span className="ts-tab-word" data-state={x.status.state} aria-hidden="true">{w.word}</span>}
        </span>
        {w.sentence && <span className="vis-hidden">{` · ${w.sentence}`}</span>}
      </button>
      {/* Its press is a middle press's: the tab closes, and it is neither
          shown nor handed the keyboard. A press takes no focus, so the
          keyboard stays where it was and no stop is added to the strip. */}
      <button
        type="button"
        tabIndex={-1}
        className="glyph-btn ts-tab-x"
        aria-label={closeName}
        title={closeName}
        onMouseDown={e => e.preventDefault()}
        onClick={() => view.onClose(x.key, { keys: false })}
        onAuxClick={e => {
          if (e.button !== 1) return;
          e.preventDefault();
          view.onClose(x.key, { keys: false });
        }}
      >
        <CloseGlyph />
      </button>
    </div>
  );
}

/** Every tab of the pane in a menu, for a strip that holds more than it shows:
 *  each row shows its tab, the × after it closes it. */
export function TabsMenu({ view, words, menu, setMenu, over, toStrip }: {
  view: PaneTabsView;
  words(status: StageStatus): PaneTabWords;
  menu: TabsMenuOpen | null;
  setMenu(next: TabsMenuOpen | null): void;
  /** The strip holds more than it shows: the chevron stays once the menu shuts. */
  over: boolean;
  /** The keyboard to the strip, for a chevron that goes as the menu shuts. */
  toStrip(): void;
}) {
  const t = useT();
  const id = `ts-tabs-${useId()}`;
  const menuId = `${id}-menu`;
  const open = menu !== null;
  const label = t("board.stage.tabs.all", { count: view.items.length });
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const xs = useRef(new Map<string, HTMLButtonElement>());
  // The row the keyboard goes to once a close is drawn: the × that was
  // pressed has gone with its row. A close of the tab on show draws the
  // header afresh, and this menu with it: the row comes with the open state.
  const land = useRef<string | null | undefined>(menu?.land);
  // Drawn afresh by such a close, the menu was on screen already: no entrance.
  const [kept] = useState(() => menu?.land != null);
  // After the menu's own first focus (AnchoredPopover's, an effect of a child,
  // so it runs before this one), which it overrides.
  useEffect(() => {
    const key = land.current;
    if (key == null) return;
    land.current = null;
    rows.current.get(key)?.focus();
  });
  const close = (key: string) => {
    const next = menuLanding(view.items, key);
    land.current = next;
    // The strip's last close takes the strip, and the menu with it.
    setMenu(next == null ? null : { at: menu?.at ?? "first", land: next });
    view.onClose(key, { keys: true, menu: true });
  };
  const rowKey = (e: KeyboardEvent<HTMLButtonElement>, at: number, on: "row" | "x") => {
    const ask = menuRowKey(e, at, view.items.length, on);
    if (!ask) return;
    // The deck's own Delete (the selected card's) stays out of it.
    e.preventDefault();
    e.stopPropagation();
    const key = view.items[ask.index]!.key;
    if (ask.kind === "close") close(key);
    else (ask.kind === "x" ? xs : rows).current.get(key)?.focus();
  };
  // Escape and Tab hand the keyboard to the chevron. Once closes have left
  // the strip room for every tab, the chevron goes as the menu shuts, and the
  // keyboard goes on to the strip.
  const shut = () => {
    setMenu(null);
    if (!over && document.activeElement === document.getElementById(id)) toStrip();
  };
  return (
    <>
      <button
        type="button"
        id={id}
        className="glyph-btn ts-tabs-more"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onKeyDown={e => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          setMenu({ at: e.key === "ArrowUp" ? "last" : "first" });
        }}
        onClick={() => setMenu(open ? null : { at: "first" })}
      >
        <KitIcon name="chevron-down" />
      </button>
      {open && (
        <AnchoredPopover anchorId={id} id={menuId} className={`ap-pop dock-more-pop${kept ? " ts-tabs-pop-kept" : ""}`} role="menu" labelledBy={id}
          start={menu?.at} onClose={shut}>
          {view.items.map((x, i) => {
            const w = words(x.status);
            const glyph = x.mark ?? w.glyph;
            const closeName = t("board.stage.tabs.close", { name: x.name });
            return (
              <div key={x.key} role="none" className="ts-tabs-row">
                <button type="button" role="menuitemradio" aria-checked={x.on} aria-posinset={i + 1} aria-setsize={view.items.length}
                  className="ap-menu-item ts-tabs-item"
                  ref={el => { if (el) rows.current.set(x.key, el); else rows.current.delete(x.key); }}
                  onKeyDown={e => rowKey(e, i, "row")}
                  onClick={() => {
                    setMenu(null);
                    view.onSelect(x.key, { keys: true });
                  }}>
                  {x.shell ? <ShellGlyph /> : glyph && <StageGlyph kind={glyph} />}
                  <span className="wsp-tab-name">{x.name}</span>
                  {x.sharedBy != null && x.sharedBy >= 2 && <SharedMark count={x.sharedBy} className="ts-tab-shared" />}
                  {w.word && <span className="ts-tab-word" data-state={x.status.state}>{w.word}</span>}
                </button>
                <button type="button" role="menuitem" tabIndex={-1} data-menu-aside="" aria-keyshortcuts="Delete"
                  className="glyph-btn ts-tabs-x" aria-label={closeName} title={closeName}
                  ref={el => { if (el) xs.current.set(x.key, el); else xs.current.delete(x.key); }}
                  onKeyDown={e => rowKey(e, i, "x")}
                  onClick={() => close(x.key)}>
                  <CloseGlyph />
                </button>
              </div>
            );
          })}
        </AnchoredPopover>
      )}
    </>
  );
}
