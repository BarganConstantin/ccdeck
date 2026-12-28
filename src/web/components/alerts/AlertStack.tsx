// The alert stack: a compact card in the corner for each session that started
// waiting on you while you were looking at something else. What it asks, and
// up to three ways to answer: "Allow once" and "Deny" for a permission prompt,
// the options of a one-question question, and "Open in Chat" for the rest.
// A question that takes several answers shows its options as tick boxes and
// one Send, which goes once something is ticked.
//
// SEVERAL QUESTIONS, ONE AT A TIME. A call that asks two to four questions,
// each of which a card could answer alone, is stepped: "1 of 3" in the head,
// the current question's words, its options (a press records the pick and
// moves on) or its tick boxes and Next, and "Back" in the actions row to undo
// a mis-press. Nothing is sent while stepping; the last question's pick makes
// Send go, once, with every pick. The step and the picks are the card's own
// (by block); a block that went, or a new one, starts at the first question.
//
// AN ANSWER HERE MOVES NOTHING. A button sends its answer to the session that
// asked (alert-answer.ts), through whatever connection reaches it, once the
// words on its screen are checked; the reader's pane, tab, view and focus stay
// where they are. The card says it is sending, that it went, or why it did not
// (and "Open" is always there to go and look). "Open" keeps the session's own
// view, Term or Chat; only "Open in Chat", where there is no answer to send,
// asks for Chat.
//
// BY ITS ROW. With the Sessions list on screen the stack sits just right of
// the first card's row (its Needs you row), level with it, and that card
// points at it; the session's name stays on the card. With no row to sit by
// (the list folded or covered, the row scrolled away, a window too narrow
// for the stack beside it) the stack keeps to the corner under the top bar.
//
// QUIET BY DESIGN. Three cards at most, then "+N more", which opens the
// waiting queue under the top bar's count (the list of everybody waiting).
// A card goes when its session stops waiting, when the session is shown in
// Chat, or when × or Esc dismisses it. Nothing takes the focus on arrival;
// each card's buttons are in the tab order, Esc inside a card dismisses it,
// and a polite live region says who asks and what.
//
// A session on another device is carded the same way, named with its device.
// Its answers come from its own screen (remote-alerts.ts); with none, the card
// says it cannot answer from here and offers Open. Its held message has no tick.
//
// A held message's card has one tick under its words, "Always deliver for this
// session" (held-deliver.ts). Deliver carries it, so the deck remembers the
// session or forgets it; Deny never does.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import { multiChoice, stepsChoice, type AlertChoice, type AlertModel } from "../../alert-model";
import type { AnswerStatus } from "../../alert-answer";
import { useT } from "../../i18n";
import Checkbox from "../Checkbox";
import { KitIcon } from "../kit-icons";
import { railRowId } from "../RailParts";
import { AlertMark } from "../StateMark";

/** How many cards are drawn; the rest are counted. */
export const MAX_ALERT_CARDS = 3;
/** --dur-exit (tokens.css): how long a card that goes stays to fade out. */
export const ALERT_EXIT_MS = 150;

export interface AlertStackProps {
  /** The sessions to alert about, oldest wait first. */
  alerts: AlertModel[];
  /** Chat can be opened here (Workspace is on offer): answers and "Open in
   *  Chat" are offered. Otherwise "Open" goes to the session. */
  canChat: boolean;
  /** What the live region says, once per change ("" for nothing). */
  said: string;
  /** What became of each answer sent, by `answerKey`. */
  answers?: ReadonlyMap<string, AnswerStatus>;
  /** `opts.always`: a held message's Deliver, with the tick as it was. */
  onAnswer(alert: AlertModel, choice: AlertChoice, opts?: { always?: boolean }): void;
  /** The sessions the deck delivers held messages for by itself: a card's
   *  tick starts on for these (a card shows for one only when that press failed). */
  heldAlways?: ReadonlySet<string>;
  /** `chat`: the button said "Open in Chat", so Chat is what it asks for. */
  onOpen(alert: AlertModel, chat: boolean): void;
  onDismiss(alert: AlertModel): void;
  /** "+N more": the waiting queue. */
  onMore(): void;
}

/** The room between a row and the stack beside it, and kept to the window's edge. */
export const ANCHOR_GAP = 8;
export const ANCHOR_EDGE = 12;
/** The stack's width, as in the corner; beside a row it may narrow to the least
 *  that still holds a card's answers, and below that it keeps to the corner. */
export const ANCHOR_WIDTH = 320;
export const ANCHOR_MIN_WIDTH = 240;
/** How near a card's corners the point toward its row may come. */
const NOTCH_INSET = 14;

export interface AnchorBox { left: number; top: number; right: number; bottom: number }
/** The stack beside a row: its corner and width, and how far down the row's card its point sits. */
export interface AnchorPlace { left: number; top: number; width: number; notch: number | null }

/** The stack's height, and where the row's own card is in it. */
export interface StackBox { height: number; cardTop: number; cardHeight: number }

/** Where the stack goes beside `row`, or null when it does not fit there and
 *  keeps to the corner. `view.right` is where the free page ends (the right
 *  stripe's edge). The row's card is level with the row, moved up only as far
 *  as the window's bottom needs; the point toward the row is drawn only when
 *  the row's middle falls on that card. */
export function placeBeside(row: AnchorBox, stack: StackBox, view: { right: number; height: number }): AnchorPlace | null {
  const left = Math.round(row.right + ANCHOR_GAP);
  const width = Math.min(ANCHOR_WIDTH, Math.floor(view.right - ANCHOR_EDGE - left));
  if (width < ANCHOR_MIN_WIDTH) return null;
  const lowest = Math.max(ANCHOR_EDGE, view.height - stack.height - ANCHOR_EDGE);
  const top = Math.round(Math.min(Math.max(row.top - stack.cardTop, ANCHOR_EDGE), lowest));
  const mid = Math.round((row.top + row.bottom) / 2 - top - stack.cardTop);
  const notch = mid >= NOTCH_INSET && mid <= stack.cardHeight - NOTCH_INSET ? mid : null;
  return { left, top, width, notch };
}

const samePlace = (a: AnchorPlace | null, b: AnchorPlace | null) =>
  a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.notch === b.notch);

/** Where the free page ends on the right: the right stripe's left edge, as
 *  the stack in the corner keeps clear of it; the window's edge where no
 *  stripe is drawn (a phone). Read off the stripe's box, never its style. */
function freeRight(): number {
  const stripe = document.querySelector(".edge-rail-right")?.getBoundingClientRect();
  return stripe && stripe.width > 0 ? stripe.left : window.innerWidth;
}

/** The session's row in the Sessions list, while it is drawn and seen: a row
 *  of a folded list, scrolled out of its list or under a sheet is not. */
function rowBox(sessionId: string): AnchorBox | null {
  if (typeof document === "undefined") return null;
  const el = document.getElementById(railRowId(sessionId));
  if (!el) return null;
  const box = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (box.width === 0 || box.height === 0 || box.bottom <= 0 || box.top >= vh || box.right <= 0 || box.left >= vw) return null;
  const x = Math.min(Math.max(box.left + 12, 0), vw - 1);
  const y = Math.min(Math.max((box.top + box.bottom) / 2, 0), vh - 1);
  const hit = typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : el;
  return hit && el.contains(hit) ? box : null;
}

/** One drawn card: the alert, and whether it is on its way out. */
interface Drawn { alert: AlertModel; leaving: boolean }

/** The cards to draw after `alerts` arrived: the ones still drawn keep their
 *  place, the ones that went stay as leaving until their exit is over, and new
 *  ones join at the end. */
export function nextDrawn(prev: readonly Drawn[], alerts: readonly AlertModel[]): Drawn[] {
  const now = new Map(alerts.map(a => [a.sessionId, a]));
  const kept: Drawn[] = prev.map(d => {
    const fresh = now.get(d.alert.sessionId);
    return fresh ? { alert: fresh, leaving: false } : { alert: d.alert, leaving: true };
  });
  const have = new Set(prev.map(d => d.alert.sessionId));
  return [...kept, ...alerts.filter(a => !have.has(a.sessionId)).map(alert => ({ alert, leaving: false }))];
}

/** A press on an answer leaves the keyboard focus where it was (the terminal
 *  the reader is typing in): the button takes the press, not the focus. */
const keepFocus = (e: MouseEvent<HTMLElement>) => e.preventDefault();

/** Where a stepped card is, and what each question was picked as (rows, by question). */
interface Walk { at: number; picks: (number[] | undefined)[] }

/** `picks` with question `at` set to `rows`. */
const setAt = (picks: Walk["picks"], at: number, rows: number[]): Walk["picks"] => {
  const next = [...picks];
  next[at] = rows;
  return next;
};

/** The key an answer's status is kept under: one block of one session. */
export const answerKey = (alert: { sessionId: string; since: number }) => `${alert.sessionId}@${alert.since}`;

/** The words for a status: what it is sending, that it went, or why not. */
export function statusKey(status: AnswerStatus): string {
  return status.kind === "pending" ? "board.chat.alert.sending" : status.kind === "sent" ? "board.chat.alert.sent" : `board.chat.alert.fail.${status.reason}`;
}

/** The answer drawn as the primary button: a permission prompt's Allow once, a held message's Deliver. */
const leads = (alert: AlertModel, index: number) => index === 0 && (alert.kind === "permission" || alert.kind === "message");

export default function AlertStack(p: AlertStackProps) {
  const t = useT();
  const shownAlerts = p.alerts.slice(0, MAX_ALERT_CARDS);
  const more = p.alerts.length - shownAlerts.length;
  const [drawn, setDrawn] = useState<Drawn[]>([]);
  const timer = useRef<number | undefined>(undefined);
  const key = shownAlerts.map(a => `${a.sessionId}@${a.since}:${a.what}:${a.choices.length}:${a.steps?.length ?? 0}`).join("|");
  // What is ticked on each card that takes several answers, by block: a new
  // block starts with nothing ticked, and a card that went forgets its ticks.
  const [ticks, setTicks] = useState<ReadonlyMap<string, readonly number[]>>(() => new Map());
  const toggle = (alert: AlertModel, n: number) => setTicks(prev => {
    const k = answerKey(alert);
    const now = prev.get(k) ?? [];
    return new Map(prev).set(k, now.includes(n) ? now.filter(i => i !== n) : [...now, n]);
  });
  // Where a stepped card is and what it picked on each question, by block.
  const [stepped, setStepped] = useState<ReadonlyMap<string, Walk>>(() => new Map());
  const walk = (alert: AlertModel, change: (w: Walk) => Walk) => setStepped(prev => {
    const k = answerKey(alert);
    return new Map(prev).set(k, change(prev.get(k) ?? { at: 0, picks: [] }));
  });
  // The "always deliver" tick of a held message's card, by block.
  const [always, setAlways] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  useEffect(() => {
    const live = new Set(shownAlerts.map(answerKey));
    setTicks(prev => {
      const next = new Map([...prev].filter(([k]) => live.has(k)));
      return next.size === prev.size ? prev : next;
    });
    setStepped(prev => {
      const next = new Map([...prev].filter(([k]) => live.has(k)));
      return next.size === prev.size ? prev : next;
    });
    setAlways(prev => {
      const next = new Map([...prev].filter(([k]) => live.has(k)));
      return next.size === prev.size ? prev : next;
    });
    setDrawn(prev => nextDrawn(prev.filter(d => !d.leaving), shownAlerts));
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDrawn(prev => prev.filter(d => !d.leaving)), ALERT_EXIT_MS);
    // The key says when the alerts moved; the list is rebuilt on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Beside the first card's row while there is one to sit by. The rows move
  // (the list scrolls, folds, sorts a newcomer into Needs you), so the place is
  // read again on a scroll, a resize and once a second while cards are up.
  const stack = useRef<HTMLElement>(null);
  const [place, setPlace] = useState<AnchorPlace | null>(null);
  const anchorId = drawn.find(d => !d.leaving)?.alert.sessionId ?? null;
  useLayoutEffect(() => {
    if (!anchorId || typeof document === "undefined") { setPlace(null); return; }
    let frame = 0;
    const measure = () => {
      frame = 0;
      const el = stack.current;
      const card = el?.querySelector<HTMLElement>(".ca-card[data-anchor]");
      const row = el && card ? rowBox(anchorId) : null;
      const next = el && card && row
        ? placeBeside(row, { height: el.offsetHeight, cardTop: card.offsetTop, cardHeight: card.offsetHeight }, { right: freeRight(), height: window.innerHeight })
        : null;
      setPlace(prev => (samePlace(prev, next) ? prev : next));
    };
    const soon = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    window.addEventListener("resize", soon);
    document.addEventListener("scroll", soon, true);
    const every = window.setInterval(soon, 1000);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", soon);
      document.removeEventListener("scroll", soon, true);
      window.clearInterval(every);
    };
  }, [anchorId, drawn.length]);
  const placed = place
    ? ({ "--ca-left": `${place.left}px`, "--ca-top": `${place.top}px`, "--ca-width": `${place.width}px`, ...(place.notch !== null ? { "--ca-notch": `${place.notch}px` } : null) } as CSSProperties)
    : undefined;

  const onKey = (alert: AlertModel) => (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    // The focus stays in the stack: on the next card, else the one before.
    const card = e.currentTarget;
    const near = [card.nextElementSibling, card.previousElementSibling]
      .find(el => el != null && !el.hasAttribute("data-leaving"));
    near?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    p.onDismiss(alert);
  };

  return (
    <section ref={stack} className="ca-stack" aria-label={t("board.chat.alert.region")} data-empty={drawn.length === 0 || undefined}
      data-anchored={place ? "" : undefined} data-notch={place?.notch != null ? "" : undefined} style={placed}>
      {drawn.length > 0 && (
        <ol className="ca-list">
          {drawn.map(({ alert, leaving }) => {
            const answers = p.canChat ? alert.choices : [];
            const status = p.answers?.get(answerKey(alert));
            // Busy while it goes, and once it went: one answer, once.
            const busy = status?.kind === "pending" || status?.kind === "sent";
            // A session on another device has no Chat here: its Open is the plain one.
            const inChat = p.canChat && answers.length === 0 && !alert.remote;
            // Several answers: tick boxes, and one Send for what is ticked.
            const multi = answers.length > 0 && alert.ask?.multi === true;
            const ticked = ticks.get(answerKey(alert)) ?? [];
            const send = multi ? multiChoice(alert, ticked, t("board.chat.ask.send")) : null;
            // Several questions: one at a time, and one Send for all the picks.
            const steps = answers.length > 0 ? alert.steps : undefined;
            const walked = stepped.get(answerKey(alert)) ?? { at: 0, picks: [] };
            const at = steps ? Math.min(walked.at, steps.length - 1) : 0;
            const step = steps?.[at];
            const lastStep = !!steps && at === steps.length - 1;
            const mine = walked.picks[at] ?? [];
            const sendAll = steps ? stepsChoice(alert, steps.map((_, i) => walked.picks[i]), t("board.chat.ask.send")) : null;
            const choose = (i: number) => walk(alert, w => ({ at: lastStep ? w.at : at + 1, picks: setAt(w.picks, at, [i]) }));
            const tick = (n: number) => walk(alert, w => ({ ...w, picks: setAt(w.picks, at, (w.picks[at] ?? []).includes(n) ? (w.picks[at] ?? []).filter(i => i !== n) : [...(w.picks[at] ?? []), n]) }));
            // A held message's tick: on at first when its session is remembered.
            // Not for a session on another device: the deck remembers this machine's sessions only.
            const tickable = alert.kind === "message" && answers.length > 0 && !alert.remote;
            const always1 = always.get(answerKey(alert)) ?? p.heldAlways?.has(alert.sessionId) ?? false;
            const press = (choice: AlertChoice) => (tickable && choice.label === "Deliver" ? p.onAnswer(alert, choice, { always: always1 }) : p.onAnswer(alert, choice));
            return (
              <li
                key={alert.sessionId}
                className="ca-card"
                data-kind={alert.kind}
                data-leaving={leaving || undefined}
                data-anchor={alert.sessionId === anchorId || undefined}
                onKeyDown={leaving ? undefined : onKey(alert)}
                aria-hidden={leaving || undefined}
              >
                <div className="ca-head">
                  <AlertMark size={14} />
                  <span className="ca-name">{alert.name}</span>
                  {steps && <span className="ca-step">{t("board.chat.alert.step", { index: at + 1, total: steps.length })}</span>}
                  <button type="button" className="glyph-btn ca-close" aria-label={t("board.chat.alert.dismiss", { name: alert.name })}
                    title={t("board.chat.alert.dismiss", { name: alert.name })} onClick={() => p.onDismiss(alert)}>
                    <KitIcon name="close" />
                  </button>
                </div>
                <p className="ca-what">{step?.what ?? alert.what}</p>
                {alert.call && <p className="ca-what" data-mono>{alert.call}</p>}
                {alert.remote === "none" && <p className="ca-status" data-status="note">{t("board.chat.alert.remoteOpenOnly")}</p>}
                {multi && (
                  <div className="ca-picks" role="group" aria-label={alert.ask?.question}>
                    {answers.map((choice, i) => (
                      <label key={i} className="ca-pick" onMouseDown={keepFocus}>
                        <Checkbox checked={ticked.includes(i)} aria-disabled={busy || undefined}
                          onChange={() => { if (!busy) toggle(alert, i); }} />
                        <span className="ca-pick-label">{choice.text}</span>
                      </label>
                    ))}
                  </div>
                )}
                {step?.multi && (
                  <div className="ca-picks" role="group" aria-label={step.question}>
                    {step.options.map((label, i) => (
                      <label key={i} className="ca-pick" onMouseDown={keepFocus}>
                        <Checkbox checked={mine.includes(i)} aria-disabled={busy || undefined}
                          onChange={() => { if (!busy) tick(i); }} />
                        <span className="ca-pick-label">{label}</span>
                      </label>
                    ))}
                  </div>
                )}
                {tickable && (
                  <div className="ca-picks">
                    <label className="ca-pick" onMouseDown={keepFocus}>
                      <Checkbox checked={always1} aria-disabled={busy || undefined}
                        onChange={() => { if (!busy) setAlways(prev => new Map(prev).set(answerKey(alert), !always1)); }} />
                      <span className="ca-pick-label">{t("board.chat.alert.alwaysDeliver")}</span>
                    </label>
                  </div>
                )}
                <div className="ca-actions">
                  {multi ? (
                    <button type="button" className="btn primary ca-answer ca-send" aria-disabled={busy || !send || undefined}
                      data-empty={!busy && !send ? "" : undefined} onMouseDown={keepFocus}
                      onClick={() => { if (!busy && send) p.onAnswer(alert, send); }}>{t("board.chat.ask.send")}</button>
                  ) : step ? (
                    <>
                      {!step.multi && step.options.map((label, i) => (
                        <button key={i} type="button" className="btn ca-answer" aria-pressed={mine[0] === i}
                          aria-disabled={busy || undefined} onMouseDown={keepFocus} onClick={() => { if (!busy) choose(i); }}>{label}</button>
                      ))}
                      {lastStep ? (
                        <button type="button" className="btn primary ca-answer ca-send" aria-disabled={busy || !sendAll || undefined}
                          data-empty={!busy && !sendAll ? "" : undefined} onMouseDown={keepFocus}
                          onClick={() => { if (!busy && sendAll) p.onAnswer(alert, sendAll); }}>{t("board.chat.ask.send")}</button>
                      ) : step.multi && (
                        <button type="button" className="btn primary ca-answer ca-next" aria-disabled={busy || !mine.length || undefined}
                          data-empty={!busy && !mine.length ? "" : undefined} onMouseDown={keepFocus}
                          onClick={() => { if (!busy && mine.length) walk(alert, w => ({ ...w, at: at + 1 })); }}>{t("board.chat.alert.next")}</button>
                      )}
                      {at > 0 && (
                        <button type="button" className="btn ts-plain ca-back" aria-disabled={busy || undefined} onMouseDown={keepFocus}
                          onClick={() => { if (!busy) walk(alert, w => ({ ...w, at: at - 1 })); }}>{t("board.chat.alert.back")}</button>
                      )}
                    </>
                  ) : answers.map((choice, i) => (
                    <button key={i} type="button" className={leads(alert, i) ? "btn primary ca-answer" : "btn ca-answer"}
                      aria-disabled={busy || undefined} onMouseDown={keepFocus} onClick={() => { if (!busy) press(choice); }}>{choice.text}</button>
                  ))}
                  <button type="button" className="btn ts-plain ca-open" onClick={() => p.onOpen(alert, inChat)}>
                    {t(inChat ? "board.chat.alert.openInChat" : "board.chat.alert.open")}
                  </button>
                </div>
                {/* Under the buttons, so they do not move under a second press. */}
                {status && <p className="ca-status" data-status={status.kind} aria-busy={status.kind === "pending" || undefined}>{t(statusKey(status))}</p>}
              </li>
            );
          })}
        </ol>
      )}
      {more > 0 && (
        <button type="button" className="btn ts-plain ca-more" onClick={p.onMore}>{t("board.chat.alert.more", { n: more })}</button>
      )}
      <p className="vis-hidden" role="status" aria-live="polite" aria-atomic="true">{p.said}</p>
    </section>
  );
}

/** The two buttons' class names a test can find a card's answers by. */
export const ALERT_ANSWER_CLASS = "ca-answer";
export type { AlertChoice, AlertModel };
