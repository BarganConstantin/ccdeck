// The pieces the attention rail (SessionList.tsx) is drawn from: the status
// glyph, a row, a group's header, the fold, and the small marks they use. The
// rail's rules are rail-model.ts's and what a row says is rail-row-copy.ts's;
// this only lays them out.
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import type { Row } from "./SessionList";
import { AlertMark, StateMark } from "./StateMark";
import { stateLabel } from "../agent-copy";
import { modelChipText, modelChipTitle } from "../model-label";
import { railSectionLabelMsg, type RailGroup, type RailSection } from "../rail-model";
import { railFailed, railGlyph, railInterrupted, railLine, railTime, rowSpoken, rowTooltip, twinStart, type CompactRowContext, type RailGlyphKind, type RailLine } from "../rail-row-copy";
import { fadeIn, tokenMs } from "../rail-motion";
import { useT } from "../i18n";
import SessionNameField, { useRenaming } from "./SessionNameField";
import { isRenameKey, type RenameFacts } from "../session-rename";
import { beginDrag, endDrag } from "../split-drag";
import ProviderAvatar from "./ProviderAvatar";
import { BrowserWatchGlyph, PinGlyph } from "./rail-glyphs";
import type { PaneLink } from "../workspace-split";
import { providerLabel } from "../provider-copy";
import { withKey } from "../single-key-shortcuts";
import { useWindowHolding } from "../window-holds";
import { ExternalLinkGlyph } from "./action-glyphs";
import { isPinChord, pinChordLabel, pinStepOf } from "../list-pinned";
import { platformName } from "../platform";
import { AWAY_WORD_KEY, type AwayWord } from "../remote-pin";
import type { Provider } from "../types";
import MuteMark from "./MuteMark";
import { useRenderNow, useTimeSignature } from "../use-time-signature";

/** The key that hides a focused row from the list. A named key, so it works
 *  whichever way the single-key switch is set; Backspace is not it, for the
 *  reason the deck's Delete is Delete alone (use-deck-shortcuts.ts). */
const HIDE_PRESS = "Delete";

/** The CLI on a row's meta line: "Claude", as the row has always said it, and
 *  provider-copy.ts's name for every other one. */
export function railProviderWord(provider: Provider): string {
  return provider === "claude" ? "Claude" : providerLabel(provider);
}

/** The 14px status glyph. Working turns steadily (pulses with reduced motion);
 *  nothing else moves on its own. Waiting is the alert mark and holds still, because
 *  what asks for you is the rail's order, not motion. The kind keys the mark,
 *  and the new mark fades in over --dur-fast only when THIS row's kind changes
 *  (a row that is only moved, or drawn again, remounts without playing it). */
export function RailGlyph({ kind }: { kind: RailGlyphKind }) {
  const shown = useRef(kind);
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (shown.current === kind) return;
    shown.current = kind;
    fadeIn(mark.current);
  }, [kind]);
  return (
    <span className="sl-glyph" data-glyph={kind} aria-hidden>
      <span key={kind} ref={mark} className="sl-glyph-mark">
        {kind === "waiting" && <AlertMark size={14} />}
        {kind === "working" && <StateMark kind="live" size={14} />}
        {kind === "done" && <StateMark kind="done" size={14} />}
        {kind === "partial" && <StateMark kind="partial" size={14} />}
        {kind === "error" && <StateMark kind="err" size={14} />}
        {kind === "idle" && <StateMark kind="idle" size={14} />}
      </span>
    </span>
  );
}

/** A chevron that points right and turns a quarter when its group is open. */
export function ChevronGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg className="sl-chev" width={size} height={size} viewBox="0 0 12 12" fill="none" stroke="currentColor"
      strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4.5 2.5L8 6l-3.5 3.5" />
    </svg>
  );
}

/** The close button's 14px mark, drawn on the control glyphs' own spec
 *  (rail-glyphs.tsx): a 14 viewBox, round caps, a 1.4 stroke. */
export function CloseGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor"
      strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" />
    </svg>
  );
}

/** The Plus's 14px mark, on the same spec as the close mark. */
export function PlusGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor"
      strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M7 3v8M3 7h8" />
    </svg>
  );
}

export type FoldMode = "animate" | "fade" | "instant";

/** A row's one act, at its trailing edge: Hide from list, on a row that wants
 *  nothing now (list-hidden.ts canHideRow), or Show in list, on a row the
 *  Hidden line lists. `from` is the control the act came from, which is where
 *  the list finds the row that focus leaves. */
export interface RowAct {
  kind: "hide" | "show";
  run: (sessionId: string, from: HTMLElement) => void;
}

/** A row's pin (list-pinned.ts), drawn before its act at the same trailing
 *  edge: Pin on a row that is not pinned, Unpin on one that is. `run` pins or
 *  unpins; `from` is the control or the row the press came from. */
export interface RowPin {
  pinned: boolean;
  run: (sessionId: string, from: HTMLElement) => void;
}

/** A pinned row's place in Pinned, which the reader can change (list-pinned.ts
 *  movePinned): dragged onto another pinned row, or Alt+Up and Alt+Down on the
 *  focused row. The list builds one per pinned row; a row that is not pinned has
 *  none. `mark` is the edge a dragged row would land at, drawn on this row. */
export interface RowReorder {
  mark: "before" | "after" | null;
  start: (e: DragEvent) => void;
  over: (e: DragEvent) => void;
  leave: (e: DragEvent) => void;
  drop: (e: DragEvent) => void;
  end: () => void;
  step: (step: -1 | 1) => void;
}

/** A row's keydown for its place in Pinned: Alt+Up or Alt+Down on the focused
 *  row moves it one place, and is stopped here. False for any other key. */
export function stepOnKey(
  reorder: RowReorder | undefined,
): ((e: { key: string; repeat: boolean; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; preventDefault(): void; stopPropagation(): void }) => boolean) | undefined {
  if (!reorder) return undefined;
  return e => {
    const step = pinStepOf(e);
    if (step === 0) return false;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) reorder.step(step);
    return true;
  };
}

export interface RailRowProps {
  compact?: boolean;
  showContext?: boolean;
  context?: CompactRowContext;
  pane?: PaneLink;
  row: Row;
  group: RailGroup;
  /** The time its age words are read against. Absent: when it renders, and it renders again when those words change. */
  now?: number;
  selected: boolean;
  removed: boolean;
  /** Gone from the list and still drawn, inert, while it fades and its space closes. */
  leaving: boolean;
  /** Set, for one render, on the row the last jump landed on: the highlight's turn. */
  landNonce: number | null;
  onSelect: (sessionId: string) => void;
  /** WORKSPACE: Enter on the row opens the session with the keys in its pane,
   *  where a click leaves them on the list. Absent on the Board, where Enter
   *  is the button's own click. */
  onOpenKeys?: (sessionId: string) => void;
  /** WORKSPACE (internal #102): ⇧↵ on the row opens the session in a pane
   *  beside the one in focus, and the row can be dragged onto a pane. Absent
   *  on the Board, and on a row off the board. */
  onOpenBeside?: (sessionId: string) => void;
  /** A session the deck can name (internal #101): a double click on the row,
   *  or F2 on it, opens the field where its name is. Left out (a row on its
   *  way out), the row only selects. */
  rename?: RenameFacts | null;
  /** The row's trailing act. Absent on a working or waiting row, on a
   *  pinned one, and on one on its way out. */
  act?: RowAct;
  /** The row's pin, before the act. Absent on a row on its way out and on one
   *  the Hidden line lists. */
  pin?: RowPin;
  /** Set on a pinned row: its place in Pinned can be changed. */
  reorder?: RowReorder;
  /** A pinned session of another device that the device does not list now
   *  (remote-pin.ts awayWord): drawn dimmed, with "Connecting…", "Offline" or
   *  "Ended" where the clock would be. */
  away?: AwayWord | null;
}

/** Whether focus came to this control by the keyboard (Tab, or handed on from
 *  a control the keyboard reached), not by a press. */
function keyboardFocused(el: unknown): boolean {
  try { return typeof (el as Element | null)?.matches === "function" && (el as Element).matches(":focus-visible"); } catch { return false; }
}

/** Whether the keyboard is on one of a row's controls, for the row's
 *  data-key-focus: the list shows the row's acts then, as it does under the
 *  pointer (session-list.css). Read from the browser's own :focus-visible as
 *  focus arrives and after each key, since Chromium turns a pressed button
 *  :focus-visible once a key is down on it; gone when focus leaves the row.
 *  The row says it itself, never a `:has(:focus-visible)` in the sheet: a
 *  `:has()` there made every element added anywhere in the app ask the list
 *  again. */
function useKeyFocus() {
  const [on, setOn] = useState(false);
  const read = (e: { target: unknown }) => setOn(keyboardFocused(e.target));
  // Focus moving between the row and its acts stays in the row: the focus
  // that follows reads it again.
  const leave = (e: { currentTarget?: unknown; relatedTarget?: unknown }) => {
    const row = e.currentTarget as Element | null | undefined;
    const to = e.relatedTarget as Node | null | undefined;
    if (!(to && typeof row?.contains === "function" && row.contains(to))) setOn(false);
  };
  return { on, read, leave };
}

/** A row's keydown for Hide from list: a bare, unheld Delete on a row the
 *  keyboard is on hides the row, and is stopped here, so the deck's own Delete
 *  (Remove from board) never hears it as well. A row the mouse pressed keeps
 *  handing Delete to the deck, which is Remove from board for the session it
 *  selected (#1668's rule, shortcuts.ts ownsKeystroke). False for any other
 *  key, which stays the row's.
 *
 *  `cameByKeyboard` is asked how focus came to the row. RailRow answers with
 *  what it read the moment focus ARRIVED: read at the keydown, :focus-visible
 *  says keyboard for a row the mouse pressed too, because Chromium turns a
 *  focused button :focus-visible as soon as a key is pressed on it, and Delete
 *  after a click hid the row instead of removing its card. */
export function hideOnDelete(
  sessionId: string,
  hide: RowAct["run"] | undefined,
  cameByKeyboard: (target: unknown) => boolean = keyboardFocused,
): ((e: { key: string; repeat: boolean; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; target: unknown; preventDefault(): void; stopPropagation(): void }) => boolean) | undefined {
  if (!hide) return undefined;
  return e => {
    if (e.key !== HIDE_PRESS || e.repeat || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return false;
    if (!cameByKeyboard(e.target)) return false;
    e.preventDefault();
    e.stopPropagation();
    hide(sessionId, e.target as HTMLElement);
    return true;
  };
}

/** A row's keydown for its pin: Alt+P (⌥P on a Mac; list-pinned.ts
 *  isPinChord says why that chord) pins the focused row or takes its pin off,
 *  and is stopped here. Unlike Delete it is nobody else's key, so it answers a
 *  row however focus came to it, the mouse's included. False for any other
 *  key, which stays the row's. */
export function pinOnKey(
  sessionId: string,
  pin: RowPin["run"] | undefined,
): ((e: { key: string; code?: string; repeat: boolean; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; target: unknown; preventDefault(): void; stopPropagation(): void }) => boolean) | undefined {
  if (!pin) return undefined;
  return e => {
    if (!isPinChord(e)) return false;
    e.preventDefault();
    e.stopPropagation();
    pin(sessionId, e.target as HTMLElement);
    return true;
  };
}

/** WORKSPACE: a row's keydown. A bare Enter opens the session and takes the
 *  keys into its pane — not the button's click, which leaves them on the list —
 *  and any other key, or a modified or held Enter, is the row's own. Nothing
 *  where the view gives the row no handler: the Board's Enter is the click. */
export function openKeysOnEnter(
  sessionId: string,
  onOpenKeys: ((sessionId: string) => void) | undefined,
): ((e: { key: string; repeat: boolean; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; preventDefault(): void }) => void) | undefined {
  if (!onOpenKeys) return undefined;
  return e => {
    if (e.key !== "Enter" || e.repeat || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    // Not the button's click: Enter here also takes the keys along.
    e.preventDefault();
    onOpenKeys(sessionId);
  };
}

/** WORKSPACE (internal #102): ⇧↵ on a row, unheld and with no other
 *  modifier, opens the session beside the pane in focus. The bare Enter is
 *  openKeysOnEnter's; any other key is the row's own. */
export function openBesideOnShiftEnter(
  sessionId: string,
  onOpenBeside: ((sessionId: string) => void) | undefined,
): ((e: { key: string; repeat: boolean; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; preventDefault(): void }) => boolean) | undefined {
  if (!onOpenBeside) return undefined;
  return e => {
    if (e.key !== "Enter" || !e.shiftKey || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return false;
    e.preventDefault();
    onOpenBeside(sessionId);
    return true;
  };
}

export function RailRow({ row: r, group, now: nowProp, selected, removed, leaving, landNonce, onSelect, onOpenKeys, onOpenBeside, rename, act, pin, reorder, away = null, compact = false, showContext = false, context, pane }: RailRowProps) {
  const t = useT();
  // The row's age words move on their own: it renders when they change (a
  // minute row once a minute), not when the board's clock beats.
  const aged = useTimeSignature(n => railTime(r, group, n)?.text ?? "");
  const now = useRenderNow(aged, nowProp);
  // The session is on screen in a detached window: a quiet mark.
  const inWindow = useWindowHolding(r.sessionId) !== null;
  // A turn cut short says so, where a finished one with failed calls says
  // "Done · 1 failed": the same slot, never both.
  const interrupted = railInterrupted(r, group, t);
  const failed = interrupted ? null : railFailed(r, group, t);
  // The compact list (the Sessions list) is one line per row: what a second
  // line used to say (the task, the project, a waiting row's question) lives in
  // the tooltip and the screen-reader text, and only what tells rows apart or
  // explains a removed or failed row follows the name, muted, as its suffix.
  // The wide layout (Board, phone) keeps its second line where it explains an
  // action or tells sessions apart.
  const twin = compact && context ? context.twin : r.twin;
  const detail = !compact || showContext || context?.detail === "task" || context?.detail === "project" || group === 0 || !!twin || removed || !!failed || !!interrupted || r.state === "err" || !r.folder;
  const contextual = compact && context && group !== 0 && !removed && !failed && !interrupted && r.state !== "err" && !r.neverPrompted;
  const line = !compact && detail ? contextual && context.text ? { kind: "words" as const, text: context.text } : railLine(r, group) : null;
  // An identical import time does not distinguish twins: keep only their
  // unique suffix here; the full clock remains in the tooltip.
  const start = twin ? compact && context?.idTail ? context.idTail : twinStart(r.startedAt, twin) : null;
  const waitingProject = !compact && context && group === 0 && context.detail !== "none" && !removed && !failed && !interrupted
    ? r.folder ?? r.cwdBasename : null;
  const hiddenTask = compact ? r.fullTask || r.task || (r.neverPrompted ? t("board.row.ready") : null) : null;
  // A waiting row's question or blocked tool, said where the second line was.
  const waitingLine = compact && group === 0 ? railLine(r, group) : null;
  const worded = !!(line || (!compact && (removed || failed || interrupted)));
  const lined = !compact && (worded || !!start);
  const suffixed = compact && (removed || !!failed || !!interrupted || !!start);
  const time = railTime(r, group, now);
  // Done · new: a finished turn you have not looked at, unread until you do.
  // The row's own group, so a row held in place under the pointer shows it too.
  const unread = group === 1;
  const words = <RowWords removed={removed} failed={failed} interrupted={interrupted} line={line} />;
  // The highlight is the row's own once it has been handed over, so it plays
  // out its fade; a row drawn again later has no nonce and does not replay it.
  const [lit, setLit] = useState<number | null>(null);
  useEffect(() => { if (landNonce != null) setLit(landNonce); }, [landNonce]);
  // RENAMING (internal #101): the field takes the row's place, its glyph kept,
  // and the row comes back with the keyboard on it.
  const rowRef = useRef<HTMLButtonElement>(null);
  const renaming = useRenaming(rename?.sessionId, rowRef);
  // WORKSPACE (internal #102): the row, dragged onto a pane, opens there.
  const [dragging, setDragging] = useState(false);
  const beside = removed ? undefined : onOpenBeside;
  const besideKey = openBesideOnShiftEnter(r.sessionId, beside);
  // How focus came to the row, read as it arrives (hideOnDelete says why).
  // Always kept, so a row that turns finished while the keyboard is on it
  // already knows.
  const focusByKeyRef = useRef(false);
  const keyFocus = useKeyFocus();
  const hideKey = hideOnDelete(r.sessionId, act?.kind === "hide" ? act.run : undefined, () => focusByKeyRef.current);
  const pinKey = pinOnKey(r.sessionId, pin?.run);
  const stepKey = stepOnKey(reorder);
  const pinWords = t(pin?.pinned ? "board.list.unpinRow" : "board.list.pinRow");
  // A row the Hidden line lists is not one of the list's own: it carries its
  // id under another name, so the list's motion and its landing never take it
  // for the row it was (rail-motion.ts reads data-rail-id).
  const inHidden = act?.kind === "show";
  if (renaming.on && rename) {
    return (
      <li className="sl-row-item" id={railRowId(r.sessionId)} data-rail-id={r.sessionId}>
        <div className="sl-row-in">
          <div className={`sl-row sl-row-edit${selected ? " selected" : ""}`}>
            <RailGlyph kind={railGlyph(r, group)} />
            <SessionNameField facts={rename} place="row" onDone={renaming.done} />
          </div>
        </div>
      </li>
    );
  }
  return (
    <li className={`sl-row-item${leaving ? " leaving" : ""}`} id={inHidden ? undefined : railRowId(r.sessionId)} data-rail-id={inHidden ? undefined : r.sessionId}
      data-hidden-id={inHidden ? r.sessionId : undefined} data-remote-id={r.device ? r.sessionId : undefined}
      ref={el => { if (el) el.inert = leaving; }}>
      {/* F2, ⇧↵, Delete and the pin key on the row, caught here as they
          bubble: the row's own keydown is the Workspace's Enter (openKeysOnEnter).
          What the list's look asks of the row is said here, on the row, so
          the sheet never asks it with :has() (session-list.css): one line,
          the row open or selected, how many acts, whether one of them waits
          for the pointer, the pin, and the keyboard on a control. */}
      <div
        className="sl-row-in"
        data-dragging={dragging || undefined}
        data-drop={reorder?.mark ?? undefined}
        data-one-line={!lined || undefined}
        data-current={selected || pane?.active || undefined}
        data-acts={act || pin ? (act && pin ? 2 : 1) : undefined}
        data-hover-acts={(act && !inHidden) || pin ? true : undefined}
        data-pin={pin ? true : undefined}
        data-away={away ?? undefined}
        data-key-focus={keyFocus.on || undefined}
        draggable={beside || reorder ? true : undefined}
        onDragStart={beside || reorder ? e => {
          // A pinned row carries its place too: dropped on another pinned row
          // it moves there, dropped on a pane it opens, as it always did.
          reorder?.start(e);
          if (beside) beginDrag(e, { kind: "session", id: r.sessionId, name: r.label });
          setDragging(true);
        } : undefined}
        onDragEnd={beside || reorder ? () => { setDragging(false); if (beside) endDrag(); reorder?.end(); } : undefined}
        onDragOver={reorder?.over}
        onDragLeave={reorder?.leave}
        onDrop={reorder?.drop}
        onFocus={e => { keyFocus.read(e); if ((e.target as EventTarget) === rowRef.current) focusByKeyRef.current = keyboardFocused(e.target); }}
        onBlur={e => { keyFocus.leave(e); if ((e.target as EventTarget) === rowRef.current) focusByKeyRef.current = false; }}
        onKeyUp={keyFocus.read}
        onKeyDown={rename || besideKey || hideKey || pinKey || stepKey ? e => {
          if (e.target !== rowRef.current) return;
          if (hideKey?.(e)) return;
          if (pinKey?.(e)) return;
          if (stepKey?.(e)) return;
          if (besideKey?.(e)) return;
          if (rename && isRenameKey(e)) { e.preventDefault(); renaming.start(); }
        } : undefined}
      >
        <button
          ref={rowRef}
          type="button"
          className={`sl-row${selected ? " selected" : ""}${removed ? " removed" : ""}`}
          aria-current={selected ? "true" : undefined}
          aria-keyshortcuts={rename ? "F2" : undefined}
          data-session={r.sessionId}
          data-one-line={!lined || undefined}
          data-compact={compact || undefined}
          data-pane-active={pane?.active || undefined}
          onClick={() => onSelect(r.sessionId)}
          onDoubleClick={rename ? renaming.start : undefined}
          onKeyDown={openKeysOnEnter(r.sessionId, onOpenKeys)}
          title={[rowTooltip(r, removed, compact), pane ? t(pane.active ? "board.stage.split.activePane" : "board.stage.split.paneNumber", { number: pane.number }) : ""].filter(Boolean).join("\n")}
        >
          {/* Once, on the row a jump arrived at; a new nonce is a new element,
              so the fade runs again for the next jump. */}
          {lit != null && <span key={lit} className="sl-land" aria-hidden onAnimationEnd={() => setLit(null)} />}
          {/* The glyph stays hidden and the state beside it is in words, ahead
              of the name, so the row's name says what the glyph shows (#373). */}
          {compact ? <ProviderAvatar provider={r.provider ?? "claude"} /> : <RailGlyph kind={railGlyph(r, group)} />}
          <span className="vis-hidden">{stateLabel(r.state)}</span>
          {/* What the row no longer draws, for a screen reader and for touch,
              where the tooltip is not reached. */}
          <span className="vis-hidden">{rowSpoken(r)}</span>
          {r.device && <span className="vis-hidden">{t("board.devices.onDevice", { device: r.device.name })}</span>}
          {compact && <span className="vis-hidden">{[r.folder, hiddenTask, waitingLine ? waitingLine.kind === "tool" ? [waitingLine.name, waitingLine.rest].filter(Boolean).join(" · ") : waitingLine.text : null].filter(Boolean).join(" · ")}</span>}
          {compact && !start && <span className="vis-hidden">{r.exactHover}</span>}
          <span className="sl-text">
            <span className="sl-line1">
              {/* Compact rows keep status beside the title; other rows put
                  provider, model and time below it. */}
              <span className="sl-name" data-suffix={suffixed || undefined}>
                <span className="sl-label">{r.label}</span>
                {/* After the name, muted, and the first thing the row cuts
                    when it is narrow (session-list.css, .sl-suffix). */}
                {suffixed && <span className="sl-suffix"><RowWords removed={removed} failed={failed} interrupted={interrupted} line={null} />{(removed || failed || interrupted) && start ? " · " : ""}{start}</span>}
                {!r.device && <MuteMark sessionId={r.sessionId} />}
                {/* Said after the name, as the Feedback list says an unread
                    conversation; the dot is for the eye. */}
                {unread && <span className="vis-hidden">{t("shell.feedback.unreadSuffix")}</span>}
                {/* Said after the name too: a reader moving row to row by Tab
                    never hears the Pinned header the eye sees above them. */}
                {pin?.pinned && <span className="vis-hidden">{t("board.list.pinnedSuffix")}</span>}
              </span>
              {pane && <span className="vis-hidden">{t(pane.active ? "board.stage.split.activePane" : "board.stage.split.paneNumber", { number: pane.number })}</span>}
              {inWindow && <span className="sl-own-window" title={t("board.list.inWindow")}><span aria-hidden className="sl-own-glyph"><ExternalLinkGlyph /></span><span className="vis-hidden">{t("board.list.inWindow")}</span></span>}
              {/* The unread dot, in the accent the stripes' doors use for
                  something unread, just before the age (V4 top-10, inbox). */}
              {unread && <span className="sl-unread" aria-hidden />}
              {/* A session of another machine says which, quietly, before its
                  age: Needs you mixes machines, and this is what tells them
                  apart at a glance. Spoken above (onDevice). */}
              {compact && r.device && <span className="sl-device-tag" aria-hidden>{r.device.name}</span>}
              {compact && <span className="sl-row-status">
                {away
                  ? <span className="sl-time quiet">{t(AWAY_WORD_KEY[away])}</span>
                  : time && <span className={`sl-time ${time.tone}`}><span className="vis-hidden">{time.spoken}</span>{time.text}</span>}
                <RailGlyph kind={railGlyph(r, group)} />
              </span>}
            </span>
            {lined && (start
              ? (
                // Project first; the unique suffix or clock stays whole.
                <span className="sl-line2 sl-twin">
                  {waitingProject && <span className="sl-row-project">{waitingProject} · </span>}
                  {worded && <span className={`sl-words${line?.kind === "tool" ? " mono" : ""}`}>{words}</span>}
                  <span className="sl-start">{worded ? "· " : ""}{start}</span>
                </span>
              )
              : <span className={`sl-line2${waitingProject ? " sl-with-project" : line?.kind === "tool" ? " mono" : ""}`}>
                  {waitingProject && <span className="sl-row-project">{waitingProject} · </span>}
                  {waitingProject ? <span className={`sl-words${line?.kind === "tool" ? " mono" : ""}`}>{words}</span> : words}
                </span>)}
            {!compact && (r.provider || r.modelId || time) && <span className="sl-meta">
              <span className="sl-model" title={r.modelId ? modelChipTitle(r.modelId, r.effort) : undefined}>
                {r.provider && <>{railProviderWord(r.provider)}{r.modelId ? " · " : ""}</>}
                {r.modelId && modelChipText(r.modelId, r.effort)}
              </span>
              {time && <span className={`sl-time ${time.tone}`}><span className="vis-hidden">{time.spoken}</span>{time.text}</span>}
            </span>}
          </span>
        </button>
        {/* The row's acts, after the row in Tab order and drawn over its
            trailing status, which they replace while they show
            (session-list.css): the row never moves for them. Their own
            controls, never inside the row's button, so the row's click and
            Enter stay what they were. The eye first, then the pin at the
            edge: the pin is the act every row has, so it stays where it is
            when the eye comes and goes, and a second press on it is the pin
            again, never the eye. */}
        {act && (
          <button
            type="button"
            className={inHidden ? "sl-row-act" : "sl-row-act sl-row-hide"}
            aria-label={t(act.kind === "hide" ? "board.list.hideRow" : "board.list.showRow")}
            title={act.kind === "hide" ? withKey(t("board.list.hideRow"), HIDE_PRESS, true) : t("board.list.showRow")}
            onClick={e => act.run(r.sessionId, e.currentTarget)}
          >
            <BrowserWatchGlyph watching={act.kind === "show"} />
          </button>
        )}
        {pin && (
          <button
            type="button"
            className="sl-row-act sl-row-pin"
            aria-label={pinWords}
            title={withKey(pinWords, pinChordLabel(platformName()), true)}
            onClick={e => pin.run(r.sessionId, e.currentTarget)}
          >
            <PinGlyph pinned={pin.pinned} />
          </button>
        )}
      </div>
    </li>
  );
}

/** A row's second line in words, so the name keeps the first line whole: that
 *  the session is off the board (the press on this row does something
 *  different), Done and its failed count, then what it waits on or "folder ·
 *  task". */
function RowWords({ removed, failed, interrupted, line }: { removed: boolean; failed: string | null; interrupted: string | null; line: RailLine | null }) {
  const t = useT();
  return (
    <>
      {removed && <span className="sl-off">{t("board.rail.offBoard")}</span>}
      {removed && (failed || interrupted || line) ? " · " : ""}
      {/* Done in the line's own ink, then the count in the warning's: the
          turn finished, and some of its calls did not. */}
      {failed && <>{t("board.card.stateDone")} · <span className="sl-failed">{failed}</span></>}
      {/* A turn cut short: the word alone, in the line's own ink. */}
      {interrupted}
      {(failed || interrupted) && line ? " · " : ""}
      {line && (line.kind === "tool"
        ? <><b className="sl-tool">{line.name}</b>{line.rest ? ` · ${line.rest}` : ""}</>
        : line.text)}
    </>
  );
}

/** The id a list row's item carries, so its group's header can name the rows
 *  it opens and shuts (aria-controls). */
export const railRowId = (sessionId: string) => `sl-row-${sessionId}`;

/** A group's label and how many rows it holds. A group that can fold or be
 *  shut (every group but Pinned, list-collapsed.ts) is a button: shut it
 *  points right, open it has turned. Its name is what it shows, the label and
 *  the count; aria-expanded says which way it stands, and the tooltip says
 *  what a press does. */
export function GroupHead({ group, count, spaced, fold, label: named }: {
  /** Pinned, or one of the five groups, or the list's own Terminals. */
  group: RailSection | "terminals";
  /** The words of a group that is not one of rank()'s (Terminals). */
  label?: string;
  count: number;
  /** Not the first thing in the list: 8px of space above. */
  spaced: boolean;
  fold?: {
    open: boolean;
    motion: FoldMode;
    /** The ids of the rows it draws, named only while they are drawn. */
    controls?: string;
    onToggle: (e: MouseEvent<HTMLButtonElement>) => void;
  };
}) {
  const t = useT();
  const label = named ?? t(railSectionLabelMsg(group as RailSection));
  return (
    <li className={`sl-group-head${spaced ? " spaced" : ""}`} data-group={group} data-fold={fold ? true : undefined}>
      {fold
        ? (
          <button type="button" className="sl-fold-btn" aria-expanded={fold.open} aria-controls={fold.open ? fold.controls || undefined : undefined}
            title={t(fold.open ? "board.list.collapseGroup" : "board.list.expandGroup", { group: label })}
            data-motion={fold.motion} onClick={fold.onToggle}>
            <ChevronGlyph />
            <span className="sl-group-label">{label}</span>
            <span className="sl-group-count">{count}</span>
          </button>
        )
        : (
          <>
            <span className="sl-group-label">{label}</span>
            <span className="sl-group-count">{count}</span>
          </>
        )}
    </li>
  );
}

/** A plain terminal: the window with a prompt that its tab and its pane's
 *  header draw (terminal/stage-icons.tsx ShellGlyph), drawn here so the list
 *  stays first-load code. Same shapes, same .ts-icon stroke. */
export function ShellMark({ size = 16 }: { size?: number }) {
  return (
    <svg className="ts-icon" width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <rect x="1.25" y="2" width="9.5" height="8" rx="1.5" fill="none" />
      <path d="M3.4 4.9 5 6.2 3.4 7.5M6.2 7.7h2.2" fill="none" />
    </svg>
  );
}

/** A plain terminal's row in the Terminals group: the shell mark and its name
 *  on one line, as a Claude row is. The folder and whether it is open in a pane
 *  or runs with no tab are in its tooltip and said to a screen reader. Only a
 *  terminal that would read like another (the same name) gets a second line,
 *  with its folder. One press: the pane in focus, or the terminal brought back.
 *  F2 and a double click rename it, in the field a session's row opens
 *  (`rename`). */
export function ShellRow({ shellKey, name, path, state, active, twin = false, onPress, rename, end, pin, reorder, drag }: {
  shellKey: string;
  name: string;
  /** The folder as the row has room for it. */
  path: string;
  state: "open" | "running";
  /** The pane in focus shows this terminal. */
  active: boolean;
  /** Another terminal in the list has this name: the folder tells them apart. */
  twin?: boolean;
  onPress: () => void;
  rename?: RenameFacts | null;
  /** The trailing act: End terminal, which stops the shell, and the row goes
   *  with it. Absent where the deck has not said which shell this is. `from`
   *  is the control or row the press came from. */
  end?: (from: HTMLElement) => void;
  /** The terminal's pin (list-pinned.ts shellPinId), drawn as a session row's
   *  is: beside End terminal, at the trailing edge. */
  pin?: RowPin;
  /** Set while it is pinned: its place in Pinned can be changed. */
  reorder?: RowReorder;
  /** The terminal's held id and name, where a session's row can be dragged
   *  onto a pane (RailRow's `beside`): the same drag, the same drop targets. */
  drag?: { id: string; name: string };
}) {
  const t = useT();
  const word = t(state === "open" ? "board.list.shellOpen" : "board.list.shellRunning");
  const said = `${path} · ${word}`;
  const rowRef = useRef<HTMLButtonElement>(null);
  const renaming = useRenaming(rename?.sessionId, rowRef);
  // Delete on a row the keyboard is on ends it, as it hides a session's row
  // (hideOnDelete says why only the keyboard's Delete counts).
  const focusByKeyRef = useRef(false);
  const keyFocus = useKeyFocus();
  const [dragging, setDragging] = useState(false);
  const endKey = hideOnDelete(shellKey, end ? (_id, from) => end(from) : undefined, () => focusByKeyRef.current);
  const pinKey = pinOnKey(shellKey, pin?.run);
  const stepKey = stepOnKey(reorder);
  const pinWords = t(pin?.pinned ? "board.list.unpinRow" : "board.list.pinRow");
  if (renaming.on && rename) {
    return (
      <li className="sl-row-item" id={shellRowId(shellKey)}>
        <div className="sl-row-in">
          <div className={`sl-row sl-row-edit${active ? " selected" : ""}`} data-one-line>
            <span className="sl-shell-mark" aria-hidden="true"><ShellMark size={16} /></span>
            <SessionNameField facts={rename} place="row" onDone={renaming.done} />
          </div>
        </div>
      </li>
    );
  }
  return (
    <li className="sl-row-item" id={shellRowId(shellKey)}>
      {/* The row says what the list's look asks of it, as a session's row
          does (RailRow): one line always, the pane's terminal, its one act. */}
      <div className="sl-row-in"
        data-one-line
        data-current={active || undefined}
        data-acts={end || pin ? (end && pin ? 2 : 1) : undefined}
        data-hover-acts={end || pin ? true : undefined}
        data-pin={pin ? true : undefined}
        data-drop={reorder?.mark ?? undefined}
        data-dragging={dragging || undefined}
        data-key-focus={keyFocus.on || undefined}
        draggable={drag || reorder ? true : undefined}
        onDragStart={drag || reorder ? e => {
          // As a session's row: a pinned one carries its place, and where it
          // can be put on a pane it is dragged to one.
          reorder?.start(e);
          if (drag) beginDrag(e, { kind: "shell", id: drag.id, name: drag.name });
          setDragging(true);
        } : undefined}
        onDragEnd={drag || reorder ? () => { setDragging(false); if (drag) endDrag(); reorder?.end(); } : undefined}
        onDragOver={reorder?.over}
        onDragLeave={reorder?.leave}
        onDrop={reorder?.drop}
        onFocus={e => { keyFocus.read(e); if ((e.target as EventTarget) === rowRef.current) focusByKeyRef.current = keyboardFocused(e.target); }}
        onBlur={e => { keyFocus.leave(e); if ((e.target as EventTarget) === rowRef.current) focusByKeyRef.current = false; }}
        onKeyUp={keyFocus.read}
        onKeyDown={endKey || pinKey || stepKey ? e => {
          if (e.target !== rowRef.current) return;
          if (pinKey?.(e)) return;
          if (stepKey?.(e)) return;
          endKey?.(e);
        } : undefined}>
        <button ref={rowRef} type="button" className={`sl-row${active ? " selected" : ""}`} data-compact data-one-line data-shell={shellKey}
          aria-current={active ? "true" : undefined} title={said} onClick={onPress}
          aria-keyshortcuts={rename ? "F2" : undefined}
          onDoubleClick={rename ? renaming.start : undefined}
          onKeyDown={rename ? e => { if (isRenameKey(e)) { e.preventDefault(); renaming.start(); } } : undefined}>
          <span className="sl-shell-mark" aria-hidden="true"><ShellMark size={16} /></span>
          <span className="sl-text">
            <span className="sl-line1"><span className="sl-name" data-suffix={twin || undefined}><span className="sl-label">{name}</span>
              {/* A terminal that would read like another says its folder, after the name. */}
              {twin && <span className="sl-suffix" aria-hidden>{path}</span>}
            </span></span>
            <span className="vis-hidden">{said}</span>
          </span>
        </button>
        {end && (
          <button type="button" className="sl-row-act sl-row-hide"
            aria-label={t("board.stage.shell.end")} title={withKey(t("board.stage.shell.end"), HIDE_PRESS, true)}
            onClick={e => end(e.currentTarget)}>
            <CloseGlyph />
          </button>
        )}
        {pin && (
          <button
            type="button"
            className="sl-row-act sl-row-pin"
            aria-label={pinWords}
            title={withKey(pinWords, pinChordLabel(platformName()), true)}
            onClick={e => pin.run(shellKey, e.currentTarget)}
          >
            <PinGlyph pinned={pin.pinned} />
          </button>
        )}
      </div>
    </li>
  );
}

/** The id a terminal row's item carries, for its group's aria-controls. */
export const shellRowId = (key: string) => `sl-shell-${key}`;

/** The head of the devices at the foot of the Sessions list: their label, and
 *  the + that adds one. */
export function DevicesHead({ spaced, add }: { spaced: boolean; add?: { label: string; run: () => void } }) {
  const t = useT();
  return (
    <li className={`sl-group-head sl-devices-head${spaced ? " spaced" : ""}`}>
      <span className="sl-group-label">{t("board.devices.title")}</span>
      {add && (
        <button type="button" className="sl-icon-btn sl-device-act" aria-label={add.label} title={add.label} onClick={add.run}>
          <PlusGlyph />
        </button>
      )}
    </li>
  );
}

export type DeviceLineStatus = "connected" | "connecting" | "setting-up" | "offline" | "paused" | "needs-setup" | "error";

/** One device at the foot of the Sessions list: a dot for its connection,
 *  its name, what it holds or what is the matter in words, and the one thing
 *  it offers now — a new session there (+), or Connect / Retry. The line
 *  itself opens the device in the Devices dialog. */
export function DeviceLine({ id, name, status, tone, summary, stateLabel, hint, attention = false, act, open }: {
  id: string;
  name: string;
  status: DeviceLineStatus;
  /** The tone the Devices dialog draws this state in (device-groups deviceWord). */
  tone?: string;
  summary: string;
  /** The state in words, for the button's accessible name when the summary
   *  says something else (a connected device's session count). */
  stateLabel?: string;
  /** More to say about it, in the line's title only (no visible text). */
  hint?: string;
  /** One of its sessions needs you: the words in the waiting ink. */
  attention?: boolean;
  act?: { kind: "new" | "text"; label: string; run: () => void };
  open?: { label: string; run: () => void };
}) {
  return (
    <li className="sl-device-line" data-device={id} data-status={status} data-tone={tone}>
      <button type="button" className="sl-device-main" title={[open?.label, hint].filter(Boolean).join(" · ") || undefined} aria-label={stateLabel && stateLabel !== summary ? `${name}, ${stateLabel}, ${summary}` : `${name}, ${summary}`}
        aria-haspopup={open ? "dialog" : undefined} onClick={open?.run} disabled={!open}>
        <span className="sl-device-dot" aria-hidden />
        <span className="sl-device-name">{name}</span>
        <span className={`sl-device-summary${attention ? " waiting" : ""}`}>{summary}</span>
      </button>
      {act?.kind === "new" && (
        <button type="button" className="sl-icon-btn sl-device-act" aria-label={act.label} title={act.label} onClick={act.run}>
          <PlusGlyph />
        </button>
      )}
      {act?.kind === "text" && (
        <button type="button" className="btn sl-device-btn" onClick={act.run}>{act.label}</button>
      )}
    </li>
  );
}

/** "N more", under what is drawn of a group: the way to open the rest. */
export function MoreLine({ count, onToggle }: { count: number; onToggle: (e: MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <li className="sl-more-item">
      <button type="button" className="sl-more" aria-expanded={false} onClick={onToggle}>
        {count} more
        <ChevronGlyph />
      </button>
    </li>
  );
}

/** "Hidden · N", the list's last line while any row is hidden from it: the way
 *  to the rows Hide from list took away, opened in place under it. Drawn
 *  as the "N more" line is, at the list's own edge rather than a group's. */
export function HiddenLine({ count, open, controls, onToggle }: {
  count: number;
  open: boolean;
  /** The list it opens, named only while it is drawn. */
  controls: string;
  onToggle: () => void;
}) {
  const t = useT();
  return (
    <li className="sl-more-item sl-hidden-item">
      <button type="button" className="sl-more sl-hidden-toggle" aria-expanded={open} aria-controls={open ? controls : undefined} onClick={onToggle}>
        {t("board.list.hiddenCount", { n: count })}
        <ChevronGlyph />
      </button>
    </li>
  );
}

/** What a group keeps behind its fold. The space opens as the content fades in
 *  (grid rows 0fr to 1fr, so nothing is measured), and folds the same way a
 *  little quicker; it stays drawn for as long as the fold takes to close. */
export function FoldBody({ open, motion, shutting = false, children }: {
  open: boolean;
  motion: FoldMode;
  /** The rows of a group its header has just shut, drawn shut from the start
   *  and starting from open (the sheet's @starting-style), inert, for as long
   *  as the fold takes to close. */
  shutting?: boolean;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(open || shutting);
  if (open && !mounted) setMounted(true);
  useEffect(() => {
    if (open || !mounted) return;
    const ms = motion === "instant" ? 0 : tokenMs(motion === "fade" ? "--dur-fast" : "--dur-exit");
    const timer = setTimeout(() => setMounted(false), ms);
    return () => clearTimeout(timer);
  }, [open, mounted, motion]);
  if (!mounted) return null;
  return (
    <li className="sl-fold" data-open={open ? "" : undefined} data-shutting={shutting && !open ? "" : undefined} data-motion={motion}
      ref={shutting ? el => { if (el) el.inert = !open; } : undefined}>
      <div className="sl-fold-in"><ul className="sl-fold-list">{children}</ul></div>
    </li>
  );
}
