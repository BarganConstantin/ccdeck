// The Decision card: the question docked under the chat, in twelve states.
// Nothing is typed into the terminal until the prompt is checked again.
//
// ON PROPS, AND ON NOTHING ELSE. The card draws the model it is handed and
// asks its host for the one thing it cannot know, whether the live prompt is
// still the one it shows (`recheck`). The deck passes no model and no hooks, so
// the deck draws nothing and sends nothing; a harness or a test passes a
// stand-in. The state is decision-machine.ts's, a pure reducer; this file
// wires its events to the keyboard and the pointer and runs its effects.
//
// FOCUS NEVER MOVES ON ITS OWN. The card does not take focus on arrival. Once
// focus is inside, 1 to 9 pick, the arrows and Tab move the ring, Enter sends
// the answer the ring is on, and Esc picks the prompt's No, or with none
// closes and never answers (decision-keys.ts). From the rest of its Chat pane
// (not a text field, or the reply box while empty) the digits and Esc reach it
// too, once it has been up for ARM_MS (answer-keys.ts); anywhere else they are
// not the card's.
//
// A held message's card can carry one tick, "Always deliver for this session"
// (`always`, held-deliver.ts): a checkbox among the words, reached by Tab and
// checked with Space like any other. It is not a row, so the card's own keys
// (digits, arrows, Enter, Esc) never act on it.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useT, type MessageKey } from "../../i18n";
import Checkbox from "../Checkbox";
import { showScreenKeys } from "../../screen-keys";
import { useSingleKeyShortcuts } from "../../use-single-key-shortcuts";
import { usePaneAnswerKeys } from "../chat/answer-keys";
import {
  cancelRow, initialState, LOCKED_ANNOUNCE, step,
  type DecisionContext, type DecisionEffect, type DecisionEvent, type DecisionState,
} from "./decision-machine";
import { cardKeyEvent, decisionKeyGroup, decisionStatusView, keyTargetOf, paneKeyEvent } from "./decision-keys";
import type { DecisionHooks, DecisionModel, DecisionOutcomeInput } from "./decision-model";
import DecisionFooter from "./DecisionFooter";
import DecisionOption from "./DecisionOption";
import DecisionOutcome from "./DecisionOutcome";
import "./decision.css";

export { LOCKED_ANNOUNCE };

export interface DecisionCardProps extends DecisionHooks {
  model: DecisionModel;
  /** What the host reports on its own: the question changed, the session ended,
   *  the terminal holds text, the terminal answered first. */
  outcome?: DecisionOutcomeInput;
  /** The card's state at first draw. For a harness and for tests; the deck has none. */
  initial?: Partial<DecisionState>;
  size?: "desktop" | "phone";
  /** An answer chosen on an alert (use-intent-press.ts): row `index` is picked
   *  once, as a press of it would be, on the card whose model id is `for`. */
  press?: { id: number; index: number; for: string };
  /** A held message's tick: drawn under its words only for a message card. */
  always?: { checked: boolean; onChange(on: boolean): void };
}

let nextId = 0;

export default function DecisionCard(p: DecisionCardProps) {
  const { model } = p;
  const t = useT();
  const singleKeys = useSingleKeyShortcuts();
  const [id] = useState(() => `dc-${++nextId}`);
  const [state, setState] = useState<DecisionState>(() => ({
    ...initialState(model),
    ...(p.outcome ? { outcome: p.outcome } : null),
    ...p.initial,
  }));
  // What the live region says, as its message key: worded at render, so it
  // follows the reader's language.
  const [said, setSaid] = useState<MessageKey | "">("");
  const stateRef = useRef(state);
  const hooks = useRef(p);
  hooks.current = p;
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const input = useRef<HTMLInputElement | null>(null);
  const ring = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const canRecheck = typeof p.recheck === "function";
  const ctx = useMemo<DecisionContext>(() => ({ model, canRecheck }), [model, canRecheck]);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const dispatch = useCallback((event: DecisionEvent) => {
    const out = step(stateRef.current, event, ctxRef.current);
    stateRef.current = out.state;
    setState(out.state);
    for (const effect of out.effects) run(effect);
    // The effects close over refs only, so this is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function run(effect: DecisionEffect) {
    const h = hooks.current;
    switch (effect.type) {
      case "recheck":
        // A check that fails to answer sends nothing and lets the card go back.
        // The answer carries its pick's token: one that is no longer the current pick is ignored.
        { const token = stateRef.current.token;
          h.recheck?.(effect.answer).then(
            result => { if (alive.current) dispatch({ type: "result", result, token }); },
            () => { if (alive.current) dispatch({ type: "checkFailed", token }); },
          ); }
        break;
      case "send": h.onAnswer?.(effect.answer); break;
      case "record": h.onRecord?.(effect.answer); break;
      case "close": h.onClose?.(); break;
      case "showTerm": h.onShowTerm?.(); break;
      case "showNew": h.onShowNew?.(); break;
      case "announce": setSaid(effect.text); break;
    }
  }

  // The host's own report (the question changed, the session ended…) arrives as a prop.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (p.outcome) dispatch({ type: "outcome", input: p.outcome });
  }, [p.outcome, dispatch]);

  // A different question starts the card over (a keyed card is new anyway).
  const seenId = useRef(model.id);
  useEffect(() => {
    if (seenId.current === model.id) return;
    seenId.current = model.id;
    setSaid("");
    dispatch({ type: "reset" });
    if (hooks.current.outcome) dispatch({ type: "outcome", input: hooks.current.outcome });
  }, [model.id, dispatch]);

  // An answer chosen on an alert: a pick like any other (the re-read, then the
  // keys), once per intent, and never on a card that replaced its own. The
  // ring stays where it is: focus does not move on its own.
  const pressedId = useRef(0);
  useEffect(() => {
    const press = p.press;
    if (!press || press.id === pressedId.current || press.for !== model.id) return;
    pressedId.current = press.id;
    dispatch({ type: "pick", index: press.index });
  }, [p.press, model.id, dispatch]);

  // The ring moves the browser's focus with it, but only once the card has it.
  useEffect(() => {
    if (state.focus != null && ring.current) rows.current[state.focus]?.focus();
  }, [state.focus]);
  // Focus goes into the field only when the reader moves into free mode, never
  // on arrival; and Esc in the field gives it back to the free row.
  const prevMode = useRef(state.mode);
  const backToRow = useRef(false);
  useEffect(() => {
    const was = prevMode.current;
    prevMode.current = state.mode;
    if (state.mode === "free" && was !== "free") input.current?.focus();
    else if (was === "free" && state.mode !== "free" && backToRow.current) {
      backToRow.current = false;
      if (state.focus != null) rows.current[state.focus]?.focus();
    }
  }, [state.mode, state.focus]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const s = stateRef.current;
    if (s.mode === "readOnly") return;
    // Only a row and the free field are the card's: a link or button keeps its own Enter and Tab.
    const target = keyTargetOf(e.target as Element | null);
    const event = cardKeyEvent(e, target, singleKeys, model.options.length, { multi: s.mode === "multi", focus: s.focus });
    if (!event) return;
    if (event.type === "move" && (e.key === "Tab")) {
      // Tab leaves the card from the first or last row instead of trapping it.
      const at = s.focus;
      const edge = event.by === 1 ? at === model.options.length - 1 : at === 0;
      if (at == null ? false : edge) return;
    }
    e.preventDefault();
    e.stopPropagation();
    ring.current = true;
    dispatch(event);
  };

  // The pane's keys: a digit or Esc pressed in Chat outside the card picks as
  // a press on the row does. One answer at a time: a key while the last pick
  // is checked is held, and one after an outcome settled is not the card's.
  const dock = useRef<HTMLDivElement | null>(null);
  const keysLive = state.mode !== "readOnly" && !state.closed;
  const paneHasKeys = usePaneAnswerKeys(dock, keysLive, e => {
    const s = stateRef.current;
    if (s.mode === "readOnly" || s.mode === "free" || s.closed) return false;
    const event = paneKeyEvent(e, singleKeys, ctxRef.current.model);
    if (!event) return false;
    if (s.outcome.kind === "checking") return true;
    if (s.outcome.kind !== "none" && s.outcome.kind !== "held") return false;
    dispatch(event);
    return true;
  });
  // The sheet lists the card's keys while it is up; the status bar names them
  // while the keys are in its pane.
  const keysOwner = useRef({});
  useEffect(() => {
    showScreenKeys(keysOwner.current, keysLive
      ? { group: decisionKeyGroup(singleKeys), ...(paneHasKeys ? { status: decisionStatusView(singleKeys) } : {}) }
      : null);
  }, [keysLive, singleKeys, paneHasKeys]);
  useEffect(() => { const me = keysOwner.current; return () => showScreenKeys(me, null); }, []);

  const o = state.outcome;
  const answered = o.kind === "checking" || o.kind === "sent" ? o.answer : null;
  const answeredIndex = answered && answered.kind !== "many" ? answered.index : -1;
  const titleId = `${id}-title`;
  const multi = state.mode === "multi";
  const tabStop = state.focus ?? 0;
  const noRow = multi ? -1 : cancelRow(model);

  if (state.closed) return null;
  return (
    <div
      ref={dock}
      className="dc-dock"
      data-size={p.size === "phone" ? "phone" : undefined}
      data-mode={state.mode}
      data-outcome={o.kind}
      data-kind={model.kind}
    >
      <div
        className="dc-decision"
        role="group"
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
        onBlur={e => {
          // Focus left the card: the ring goes with it, and the keys are the page's again.
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          ring.current = false;
          if (stateRef.current.focus != null && stateRef.current.mode !== "free") dispatch({ type: "focus", index: null });
        }}
      >
        <div className="dc-dq" data-outcome={o.kind}>
          <h3 className="dc-title" id={titleId}>{model.title}</h3>
          {model.plan ? (
            <ol className="dc-plan">
              {model.plan.map((line, i) => <li key={i}><span className="dc-plan-n">{i + 1}</span>{line}</li>)}
            </ol>
          ) : model.command ? (
            <code className="dc-cmd">{model.command}</code>
          ) : null}
          <p className="dc-caption">{model.caption}</p>
          {model.kind === "message" && p.always && (
            <label className="ca-pick dc-always">
              <Checkbox checked={p.always.checked} onChange={e => p.always?.onChange(e.target.checked)} />
              <span className="ca-pick-label">{t("board.chat.alert.alwaysDeliver")}</span>
            </label>
          )}
        </div>
        <div className="dc-tree" aria-hidden="true">
          <i className="dc-stub" />
          {model.options.map((_, i) => (
            <i className="dc-tick" key={i} data-typing={(state.mode === "free" && state.focus === i) || undefined} />
          ))}
        </div>
        <div className="dc-opts" role={multi ? "group" : "radiogroup"} aria-labelledby={titleId}>
          {model.options.map((option, i) => (
            <DecisionOption
              key={i}
              index={i}
              option={option}
              selection={multi ? "checkbox" : "radio"}
              focused={state.focus === i}
              checked={multi ? state.checked.includes(i) : answeredIndex === i}
              typing={state.mode === "free" && state.focus === i}
              text={state.text}
              readOnly={state.mode === "readOnly"}
              singleKeys={singleKeys}
              escKey={noRow === i}
              tabStop={tabStop === i}
              rowRef={el => { rows.current[i] = el; }}
              inputRef={input}
              onPick={() => { ring.current = true; dispatch({ type: "pick", index: i }); }}
              onFocus={() => dispatch({ type: "focus", index: i })}
              onText={text => dispatch({ type: "typeFree", text })}
              onFieldKey={e => {
                if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); dispatch({ type: "submit" }); }
                else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); backToRow.current = true; dispatch({ type: "escape" }); }
              }}
            />
          ))}
        </div>
          <DecisionOutcome
            outcome={o}
            model={model}
            onShowNew={() => dispatch({ type: "showNew" })}
            onShowTerm={() => dispatch({ type: "showTerm" })}
            onOpenTranscript={() => hooks.current.onOpenTranscript?.()}
          />
      </div>
      <DecisionFooter
        mode={state.mode}
        focused={state.focus != null}
        checked={state.checked.length}
        rows={model.options.length}
        singleKeys={singleKeys}
        onShowTerm={() => dispatch({ type: "showTerm" })}
      />
      <div className="vis-hidden" role="status" aria-atomic="true">{said && t(said)}</div>
    </div>
  );
}
