// The deck's half of interactive alerts: which sessions get a card in the
// alert stack, what a card's buttons do, and the other ways in to the same
// two actions, a system notification's buttons (through the service worker)
// and the desktop app's notification and tray rows (through its preload).
//
// A CARD'S ANSWER MOVES NOTHING. "Allow once", "Deny" and a question's option
// are sent to the session that asked (alert-answer.ts) through whatever
// connection reaches it; the reader's pane, tab, Chat or Term view and focus
// stay put, and the card shows pending, sent, or why it was not. "Open" brings
// the session up in the view it is kept in (Term stays Term); only an "Open in
// Chat" asks for Chat. A notification's "Allow once" is still an intent
// (answer-intent.ts) that a pane showing the session in Chat presses.
//
// A SESSION ON ANOTHER DEVICE gets its card by the same rules, named
// "<session> · <device>" (remote-alerts.ts). Its answers are read off its own
// screen through a hidden link opened the way a pane opens it, and go through
// the same checked keys; with no such link the card offers Open alone.
//
// WHICH SESSIONS GET A CARD: a block that began after the deck went live (the
// ones standing when it opened are on the top bar's count already), not
// dismissed, and whose question the pane the reader is working in does not
// already show, in Chat (the Decision card) or in Term (the live screen, at
// its bottom): see question-in-sight.ts. A session shown in a pane the reader
// is not working in still gets its card. Cards go when the block does; the
// session's Waiting indicator never depends on any of this.
//
// "ALWAYS DELIVER FOR THIS SESSION" (held-deliver.ts): a held message of a
// remembered session has no card here. One window, the one the deck's claim
// went to, presses Deliver for it through the same `answer` a card's button
// uses (which reads the screen first). If that press fails, the card comes
// back with the reason, and nothing tries again by itself.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { alertFor, pendingCall, type AlertChoice, type AlertModel } from "./alert-model";
import { deliverAnswer, sessionLinkFor, type AnswerStatus, type OpenedLink } from "./alert-answer";
import { terminalSessionId } from "./canvas-session";
import { answerIntents, useIntentVersion, type IntentInput, type IntentOutcome } from "./answer-intent";
import { chatLinkTarget, parseWorkerMessage, WORKER_MESSAGE, type OpenRequest } from "./alert-worker";
import { focusedSightKey, onFocusedSight } from "./chat-view-memory";
import type { BlockedSession } from "./ambient-counts";
import type { GraphState } from "./graph-state";
import { blockKey } from "./notify";
import { useLanguage, useT, type TFunction } from "./i18n";
import { useMirroredRef } from "./use-mirrored-ref";
import { isHeldMessage } from "./waiting-subject";
import { isRemoteRowId } from "./device-groups";
import { RemoteWatch, remoteAlert, type RemoteWait } from "./remote-alerts";
import { autoDeliverBlocks, claimHeldDeliver, heldDeliverState, isQuietHeld, pruneShown, setHeldDeliver, showCardFor, useHeldDeliverState } from "./held-deliver";

/** How long a request for a session the deck does not know yet is held: a
 *  deck opened by a notification learns its sessions in its first replay. */
export const OPEN_HOLD_MS = 30_000;
/** What the desktop app raises in the page when a session waits to be taken
 *  (desktop/session-link.mjs SESSION_HELD_EVENT). */
export const DESK_SESSION_EVENT = "ccdeck:session-held";
/** How long a card whose answer went but whose prompt still stands waits before
 *  it takes another answer. */
export const SENT_STANDS_MS = 8000;

export interface ChatAlertsDeps {
  waitingSessions: BlockedSession[];
  stateRef: { readonly current: GraphState };
  /** When the deck finished adopting the world; null before. */
  liveSince: number | null;
  /** Shows a session in a Workspace pane in Chat. */
  openInChat(sessionId: string): void;
  /** Brings a session up in the view it is in or was left in. */
  openSession(sessionId: string): void;
  /** A connection of its own to a session no pane shows, for one answer. */
  openLink?(sessionId: string): Promise<OpenedLink | null>;
  /** The sessions waiting on other devices (remote-alerts.ts remoteWaits). */
  remote?: readonly RemoteWait[];
  /** A hidden link to a session on another device, for reading its prompt
   *  and answering it; null when none can be had. */
  openRemoteLink?(sessionId: string, cwd: string): Promise<OpenedLink | null>;
  /** Where a session goes when Chat cannot be had (a finished turn's click too). */
  focusSession(sessionId: string): void;
}

/** The cards for `waiting`: the blocks not in `seen` (history) or
 *  `dismissed`, and whose question `inSight` (the sessions the focused pane
 *  shows) does not hold. */
export function alertSessions(
  waiting: readonly BlockedSession[], seen: ReadonlySet<string> | null,
  dismissed: ReadonlySet<string>, inSight: ReadonlySet<string>,
): BlockedSession[] {
  if (!seen) return [];
  return waiting.filter(b => {
    const key = blockKey(b.id, b.waiting);
    return !seen.has(key) && !dismissed.has(key) && !inSight.has(b.id);
  });
}

/** What the stack's live region says about a new card, or an intent's end. */
export function alertSentence(alert: AlertModel, tr: TFunction): string {
  const what = alert.call ? `${alert.what} ${alert.call}` : alert.what;
  return tr("board.chat.alert.said", { name: alert.name, what });
}

const OUTCOME_SAID: Record<IntentOutcome["kind"], string> = {
  answered: "board.chat.alert.outcome.answered",
  changed: "board.chat.alert.outcome.changed",
  locked: "board.chat.alert.outcome.locked",
  timeout: "board.chat.alert.outcome.timeout",
  expired: "board.chat.alert.outcome.timeout",
};

/** Whether an "Allow once" (or a held message's "Deliver") from a
 *  notification may become an intent: the session still waits on a permission
 *  prompt, the same block when the notification named one, and of the kind the
 *  notification offered the button for. */
export function allowable(req: OpenRequest, waiting: readonly BlockedSession[]): BlockedSession | null {
  if (req.action !== "allow") return null;
  const b = waiting.find(w => w.id === req.sessionId);
  if (!b || b.waiting.kind !== "permission") return null;
  if (req.since !== undefined && req.since !== b.waiting.since) return null;
  const held = isHeldMessage(b.waiting.message);
  if (req.kind !== undefined && (req.kind === "message") !== held) return null;
  return b;
}

/** The intent a notification's first button stands for: "Deliver" for a held
 *  message, "Allow once" (the prompt's "Yes") for a permission. */
export function notifiedIntent(block: BlockedSession): IntentInput {
  if (isHeldMessage(block.waiting.message)) {
    return { sessionId: block.id, kind: "message", choiceLabel: "Deliver", choiceIndex: null, since: block.waiting.since };
  }
  return {
    sessionId: block.id, kind: "permission", choiceLabel: "Yes", choiceIndex: 0, since: block.waiting.since,
    ...(block.waiting.tool?.name === "Bash" && block.waiting.tool.preview ? { detail: block.waiting.tool.preview } : null),
  };
}

const NO_REMOTE: readonly RemoteWait[] = [];

export function useChatAlerts({ waitingSessions: local, remote = NO_REMOTE, stateRef, liveSince, openInChat, openSession, openLink, openRemoteLink, focusSession }: ChatAlertsDeps) {
  const t = useT();
  // This machine's waits, and the other devices' that began after the deck
  // went live (what stood when it opened is on the top bar's count already).
  const waitingSessions = useMemo<BlockedSession[]>(() => {
    const theirs = liveSince == null ? [] : remote.filter(r => r.waiting.since >= liveSince);
    return theirs.length === 0 ? local : [...local, ...theirs].sort((a, b) => a.waiting.since - b.waiting.since);
  }, [local, remote, liveSince]);
  const remoteIds = useMemo(() => new Map(remote.map(r => [r.id, r])), [remote]);
  // What the memos below hang on: useT hands out a new function every render.
  const lang = useLanguage();
  const waitKey = waitingSessions.map(b => blockKey(b.id, b.waiting)).join("|");

  // History: what was standing when the deck went live.
  const seen = useRef<ReadonlySet<string> | null>(null);
  if (seen.current === null && liveSince != null) seen.current = new Set(local.map(b => blockKey(b.id, b.waiting)));

  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  // Forget what is no longer waiting, and every intent with it.
  useEffect(() => {
    answerIntents.prune(waitingSessions.map(b => ({ id: b.id, since: b.waiting.since })));
    const live = new Set(waitKey.split("|"));
    setDismissed(prev => (([...prev].every(k => live.has(k))) ? prev : new Set([...prev].filter(k => live.has(k)))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitKey]);

  const [screens, setScreens] = useState(0);
  const openRemoteRef = useRef(openRemoteLink);
  openRemoteRef.current = openRemoteLink;
  const watchRef = useRef<RemoteWatch | null>(null);
  if (!watchRef.current) {
    watchRef.current = new RemoteWatch({
      open: (id, cwd) => openRemoteRef.current?.(id, cwd) ?? Promise.resolve(null),
      pane: id => sessionLinkFor(id),
      changed: () => setScreens(n => n + 1),
    });
  }
  const watch = watchRef.current;

  const sightKey = useSyncExternalStore(onFocusedSight, focusedSightKey, focusedSightKey);
  const delivering = useHeldDeliverState();
  const alerts = useMemo(() => {
    const state = stateRef.current;
    // A pane names the session it shows; a block may belong to an agent of it.
    const sights = new Set(sightKey ? sightKey.split("|") : []);
    const inSight = new Set(waitingSessions.filter(b => sights.has(b.id) || sights.has(terminalSessionId(state.agents, b.id))).map(b => b.id));
    const owner = (agentId: string | undefined) => (agentId ? state.agents.get(agentId)?.sessionId : undefined);
    // A held message of a remembered session is delivered by itself: no card.
    const cards = waitingSessions.filter(b => !isQuietHeld(b, delivering.sessions, delivering.shown));
    return alertSessions(cards, seen.current, dismissed, inSight).map(b => {
      // Another device's session: its card is what its own screen shows.
      const far = remoteIds.get(b.id);
      if (far) return remoteAlert(far, watch.read(b.id, b.waiting.since), t);
      return alertFor(b, {
        provider: state.agents.get(b.id)?.provider,
        pending: pendingCall(state.toolIndex.values(), owner, b.id, b.waiting.since),
      }, t);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitKey, dismissed, sightKey, lang, liveSince, delivering, screens]);

  // The hidden links that read the cards of other devices' sessions: one per
  // session that has a card, closed when the card goes (remote-alerts.ts).
  useEffect(() => {
    const wanted = alerts.flatMap(a => {
      const far = remoteIds.get(a.sessionId);
      return far && (far.provider ?? "claude") === "claude" ? [{ id: far.id, cwd: far.cwd, since: a.since }] : [];
    });
    watch.sync(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alerts]);
  useEffect(() => () => watch.dispose(), []);

  // The live region: a new card is said once, and so is what became of an
  // answer chosen on one.
  const [said, setSaid] = useState("");
  const told = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const fresh = alerts.filter(a => !told.current.has(`${a.sessionId}@${a.since}`));
    told.current = new Set(alerts.map(a => `${a.sessionId}@${a.since}`));
    if (fresh.length) setSaid(fresh.map(a => alertSentence(a, t)).join(" "));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alerts]);
  const intents = useIntentVersion();
  const lastOutcome = useRef(0);
  useEffect(() => {
    const outcome = answerIntents.outcomes().at(-1);
    if (!outcome || outcome.at <= lastOutcome.current) return;
    lastOutcome.current = outcome.at;
    const name = waitingSessions.find(b => b.id === outcome.sessionId);
    setSaid(t(OUTCOME_SAID[outcome.kind], { name: name?.name ?? name?.label ?? "" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intents]);

  // What became of each answer sent from a card, by block. A block with an
  // answer pending or sent takes no second one (the card's buttons say busy,
  // and a press that gets through all the same is dropped here).
  const live = useMirroredRef({ waitingSessions, stateRef, openInChat, focusSession, openLink, t });
  const [answers, setAnswers] = useState<ReadonlyMap<string, AnswerStatus>>(() => new Map());
  const busy = useRef(new Set<string>());
  // The blocks this window has already tried to press by itself, once each.
  const pressed = useRef(new Set<string>());
  useEffect(() => {
    setAnswers(prev => {
      const next = new Map([...prev].filter(([k]) => waitingSessions.some(b => `${b.id}@${b.waiting.since}` === k)));
      return next.size === prev.size ? prev : next;
    });
    for (const k of [...busy.current]) if (!waitingSessions.some(b => `${b.id}@${b.waiting.since}` === k)) busy.current.delete(k);
    for (const k of [...pressed.current]) if (!waitingSessions.some(b => `${b.id}@${b.waiting.since}` === k)) pressed.current.delete(k);
    pruneShown(new Set(waitingSessions.map(b => `${b.id}@${b.waiting.since}`)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitKey]);
  const press = useCallback((alert: AlertModel, choice: AlertChoice, always: boolean | undefined, auto: boolean) => {
    const key = `${alert.sessionId}@${alert.since}`;
    if (busy.current.has(key)) return;
    busy.current.add(key);
    // From a card: the tick says whether the session stays remembered. Set
    // before the press, so a card that goes on to fail still says so.
    if (always !== undefined && always !== heldDeliverState().sessions.has(alert.sessionId)) setHeldDeliver(alert.sessionId, always);
    // The card that sent an answer stays to say what became of it, even if
    // this answer made its session remembered.
    if (!auto) showCardFor(key);
    const set = (status: AnswerStatus) => setAnswers(prev => new Map(prev).set(key, status));
    set({ kind: "pending" });
    const now = live.current;
    const agents = now.stateRef.current.agents;
    const paneId = terminalSessionId(agents, alert.sessionId);
    const far = isRemoteRowId(alert.sessionId);
    void deliverAnswer(alert, choice, {
      // A device's session: a pane's link, else the hidden one that read it.
      link: far ? id => sessionLinkFor(id) ?? watch.link(id)
        : id => sessionLinkFor(terminalSessionId(agents, id)) ?? sessionLinkFor(id) ?? (paneId !== id ? sessionLinkFor(paneId) : null),
      open: far ? id => watch.reopen(id) : now.openLink,
      waiting: a => live.current.waitingSessions.some(b => b.id === a.sessionId && b.waiting.since === a.since),
    }).then(status => {
      // The answer went: the hidden link has done its work.
      if (far && status.kind === "sent") watch.release(alert.sessionId);
      // A failure can be tried again; a sent answer is final.
      if (status.kind === "failed") busy.current.delete(key);
      // An automatic press that failed: the card, with its reason, for the person to act.
      if (status.kind === "failed" && auto) showCardFor(key);
      set(status);
      if (status.kind === "failed") setSaid(`${alert.name}: ${live.current.t(`board.chat.alert.fail.${status.reason}`)}`);
      // Sent, and the prompt still stands (the program did not take the keys):
      // the card is let go of, to answer again or to open. One pressed by
      // itself had no card yet: it gets one now, as a failed press would.
      if (status.kind === "sent") {
        setTimeout(() => {
          if (!live.current.waitingSessions.some(b => b.id === alert.sessionId && b.waiting.since === alert.since)) return;
          busy.current.delete(key);
          setAnswers(prev => { const next = new Map(prev); next.delete(key); return next; });
          if (auto) showCardFor(key);
        }, SENT_STANDS_MS);
      }
    });
  }, []);
  /** A card's answer. `always`, from a held message's tick: whether the
   *  session is delivered to by itself from now on. */
  const answer = useCallback((alert: AlertModel, choice: AlertChoice, opts?: { always?: boolean }) => {
    press(alert, choice, opts?.always, false);
  }, [press]);

  // A held message of a remembered session: this window asks the deck for the
  // press (one window gets it), then presses Deliver as the card's button
  // would. Once per block; nothing here retries.
  const remembered = delivering.sessions;
  useEffect(() => {
    if (liveSince == null) return;
    const now = live.current;
    const blocks = autoDeliverBlocks(now.waitingSessions, remembered, id => now.stateRef.current.agents.get(id)?.provider);
    for (const b of blocks) {
      const key = `${b.id}@${b.waiting.since}`;
      if (pressed.current.has(key)) continue;
      pressed.current.add(key);
      claimHeldDeliver(b.id, b.waiting.since).then(granted => {
        if (!granted) return;
        const alert = alertFor(b, { provider: live.current.stateRef.current.agents.get(b.id)?.provider }, live.current.t);
        const deliver = alert.choices.find(c => c.label === "Deliver");
        if (deliver) press(alert, deliver, undefined, true);
        else showCardFor(key);
      }, () => showCardFor(key));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitKey, remembered, liveSince]);
  const open = useCallback((alert: AlertModel, chat = false) => (chat ? openInChat : openSession)(alert.sessionId), [openInChat, openSession]);
  const dismiss = useCallback((alert: AlertModel) => {
    if (isRemoteRowId(alert.sessionId)) watch.release(alert.sessionId);
    setDismissed(prev => new Set([...prev, blockKey(alert.sessionId, { kind: "permission", message: "", since: alert.since })]));
  }, []);

  // A press from outside the page: a notification's button or body (the
  // worker), the desktop app's notification or tray row, or a deck opened on
  // `#chat=<id>`. Held until the session is on the board, for a little while.
  const held = useRef<{ req: OpenRequest; at: number } | null>(null);
  const act = useCallback((req: OpenRequest): boolean => {
    const now = live.current;
    if (!now.stateRef.current.agents.has(req.sessionId)) return false;
    if (req.kind === "finished") { now.focusSession(req.sessionId); return true; }
    const block = allowable(req, now.waitingSessions);
    if (block) answerIntents.put(notifiedIntent(block));
    now.openInChat(req.sessionId);
    return true;
  }, []);
  const take = useCallback((req: OpenRequest) => {
    if (!act(req)) held.current = { req, at: Date.now() };
  }, [act]);
  useEffect(() => {
    const h = held.current;
    if (!h) return;
    if (Date.now() - h.at > OPEN_HOLD_MS) { held.current = null; return; }
    if (act(h.req)) held.current = null;
  });

  useEffect(() => {
    // A deck opened on a session: open it, and take the link out of the address.
    if (typeof window === "undefined") return;
    const target = chatLinkTarget(window.location?.hash ?? "");
    if (target) {
      try { window.history.replaceState(null, "", window.location.pathname + window.location.search); } catch { /* the link stays, harmlessly */ }
      take({ sessionId: target, action: "open" });
    }
    const sw = typeof navigator !== "undefined" ? (navigator as Navigator & { serviceWorker?: ServiceWorkerContainer }).serviceWorker : undefined;
    const onMessage = (e: MessageEvent) => {
      const req = parseWorkerMessage(e.data);
      if (req) take(req);
    };
    sw?.addEventListener?.("message", onMessage);
    // The desktop app's notification and tray rows (desktop/session-link.mjs):
    // the session the window was opened on, taken as the deck starts and
    // whenever the app says one is waiting.
    const desk = (window as Window & { ccdeckSession?: { take?: () => Promise<unknown> } }).ccdeckSession;
    const fromDesk = () => {
      desk?.take?.().then(id => {
        const req = parseWorkerMessage({ type: WORKER_MESSAGE, sessionId: id, action: "open" });
        if (req) take(req);
      }, () => { /* no session waiting: nothing to open */ });
    };
    if (desk?.take) {
      fromDesk();
      window.addEventListener?.(DESK_SESSION_EVENT, fromDesk);
    }
    return () => {
      sw?.removeEventListener?.("message", onMessage);
      if (desk?.take) window.removeEventListener?.(DESK_SESSION_EVENT, fromDesk);
    };
  }, [take]);

  return { alerts, said, answers, answer, open, dismiss, remembered };
}
