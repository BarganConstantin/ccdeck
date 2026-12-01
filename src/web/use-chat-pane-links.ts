// What a Workspace pane tells the rest of the deck about its Chat | Term
// switch, and hears from it (chat-view-memory.ts): a request to show a session
// in Chat (an alert, a notification), the chord that turns the focused pane's
// switch, and which session it shows in Chat, which the alert stack leaves to
// the Decision card in front of the reader.
import { useEffect, useRef, useState } from "react";
import { onChatViewRequest, setShownInChat, setViewToggle, setWorkingView } from "./chat-view-memory";
import { reportSight } from "./question-in-sight";

export interface ChatPaneLinks {
  /** The session the pane can show in Chat, or null. */
  chatSession: string | null;
  /** Chat is on screen in this pane. */
  chatOn: boolean;
  /** The pane is the Workspace's focused one: the chord is its. */
  focused: boolean;
  /** The session the pane shows in Term, or null. */
  termSession: string | null;
  /** Term: its connection is live and the pane takes keys. */
  termLive: boolean;
  /** Term: the view is scrolled back from the live screen. */
  scrolledBack: boolean;
  /** The pane's element, read when the pane is drawn (it may not exist yet). */
  element(): HTMLElement | null;
  showChat(): void;
  toggle(): void;
}

/** Whether `el` has a size on screen (not hidden under another view, not
 *  folded to nothing) in a page that is in front. */
export function isDrawn(el: HTMLElement | null): boolean {
  if (!el || (typeof document !== "undefined" && document.hidden)) return false;
  return (el.getClientRects?.().length ?? 0) > 0 && el.offsetWidth > 0 && el.offsetHeight > 0;
}

export function useChatPaneLinks(o: ChatPaneLinks): void {
  const pane = useRef({});
  const live = useRef(o);
  live.current = o;
  const { chatSession, chatOn, focused, termSession, termLive, scrolledBack } = o;
  const [drawn, setDrawn] = useState(false);

  useEffect(() => onChatViewRequest(sessionId => {
    if (sessionId === live.current.chatSession) live.current.showChat();
  }), []);

  useEffect(() => {
    const me = pane.current;
    setViewToggle(me, focused && chatSession !== null ? () => live.current.toggle() : null);
    return () => setViewToggle(me, null);
  }, [focused, chatSession]);

  useEffect(() => {
    const me = pane.current;
    setShownInChat(me, chatOn ? chatSession : null);
    return () => setShownInChat(me, null);
  }, [chatOn, chatSession]);

  // Where the reader can see this pane: followed by size and by the page's
  // own visibility.
  useEffect(() => {
    const el = live.current.element();
    const check = () => setDrawn(isDrawn(live.current.element()));
    check();
    const ro = typeof ResizeObserver === "function" && el ? new ResizeObserver(check) : null;
    if (el) ro?.observe(el);
    const doc = typeof document !== "undefined" ? document : null;
    doc?.addEventListener?.("visibilitychange", check);
    return () => { ro?.disconnect(); doc?.removeEventListener?.("visibilitychange", check); };
  }, []);

  // Whose question this pane shows where the reader is working, which the
  // alert stack leaves without a card (question-in-sight.ts).
  useEffect(() => {
    const me = pane.current;
    reportSight(me, {
      focused, drawn, scrolledBack,
      session: chatOn ? chatSession : termSession,
      view: chatOn ? "chat" : "term",
      live: termLive,
    });
    setWorkingView(me, focused && drawn && (chatOn ? chatSession : termSession) ? (chatOn ? "chat" : "term") : null);
  }, [focused, drawn, scrolledBack, chatOn, chatSession, termSession, termLive]);
  useEffect(() => {
    const me = pane.current;
    return () => {
      setWorkingView(me, null);
      reportSight(me, { focused: false, drawn: false, scrolledBack: false, session: null, view: "term", live: false });
    };
  }, []);
}
