// The one screen the deck shows when its React tree throws while rendering
// (#1853). There was none before: a render error blanked the page to nothing,
// with the browser console the only trace and no way for the person in front of
// it to say what happened. Now a calm full pane says so, offers a reload — which
// clears most of them — and a Send report that opens the feedback dialog already
// filled in as a bug, so the makers hear about the crash from the person it hit.
//
// It wraps the whole app in App.tsx rather than a corner of it: a boundary
// catches only what its children throw, and the crash we cannot predict is the
// one anywhere below, so the fallback stands in for the whole tree. That is also
// why it renders its OWN feedback dialog — the app's dialogs went down with the
// tree — and why the reload is a full `location.reload()` and not a state reset.
//
// With a ccdeck account connected, its report can go as the account, as every
// other door's does. The account is read when the error is caught: what
// publishes it (AccountBridge) is in the tree that went down, and takes the
// account with it as it unmounts.
//
// One kind of error gets one quiet second try: React's "Maximum update depth
// exceeded" (#185 in a release build). It says a run of updates never let the
// screen settle, not that anything drawn was wrong, and a fresh mount of the
// tree starts the run from nothing. So the first one is redrawn without a word;
// a second inside REDRAW_WINDOW_MS shows this pane, as any other error does at
// once. The redraw is decided in componentDidCatch, before the screen is
// painted, so nothing flashes on the way.
//
// The error is never swallowed: it is logged, and forwarded to the deck's own
// server the same way a caught page error is (report-errors.ts / reports.mjs),
// which sends it on only while reports are on. What the dialog opens FILLED IN
// with is scrubbed here, because feedback is not scrubbed on its way through the
// server and the words are on screen before Send — see report-errors' scrubReport.
import { Component, type ErrorInfo, type ReactNode } from "react";
import { isEscapeKey, modalStack } from "../modal-dismiss";
import { forwardCaughtError, scrubReport } from "../report-errors";
import { showTabIcon } from "../use-tab-ambient";
import FeedbackDialog from "./FeedbackDialog";
import { UnreachableGlyph } from "./action-glyphs";
import { DialogPresence } from "./Dialog";
import { readFeedbackAccount, type FeedbackAccount } from "../feedback-unread";
import { t } from "../i18n";

/** How much of the component path to seed: enough to place the crash, not a
 *  wall of frames. Sliced before it is scrubbed, both in report-errors' caps. */
const STACK_LINES = 12;

/** How long the one quiet redraw holds: a second loop inside it gets the pane. */
export const REDRAW_WINDOW_MS = 60_000;

/** The stack field's cap on the deck's server and in report-errors. */
const REPORT_STACK_MAX = 4000;
/** The script stack's share of it, so the component path always fits after. */
const REPORT_SCRIPT_MAX = 2400;
/** Component frames kept in the report: the path from the thrower to the app. */
const REPORT_PATH_LINES = 40;

/** React's update-depth error, as a release build (#185) or a dev build says it. */
export function isRedrawError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /React error #185\b|Maximum update depth exceeded/.test(message);
}

/**
 * The stack an error report carries: the script stack, then the component path
 * React gave, in the one `stack` field the report already has. An update-depth
 * error's script stack is React's own frames under the effect that asked last;
 * which component it was, and under what, is in the path. Within the field's
 * cap; the deck's server scrubs it on the way out, as it does every stack.
 */
export function reportStack(stack: string | undefined, componentStack: string | null | undefined): string | undefined {
  const frames = (componentStack ?? "").split("\n").map(line => line.trim()).filter(Boolean);
  if (!frames.length) return stack;
  const head = (stack ?? "").slice(0, REPORT_SCRIPT_MAX);
  return `${head}\n--- component stack ---\n${frames.slice(0, REPORT_PATH_LINES).join("\n")}`.slice(0, REPORT_STACK_MAX);
}

/**
 * The body the crash report opens with: the error, then the component path React
 * gave, if any — each scrubbed of paths, addresses and keys, so nothing that
 * says who someone is reaches the box (see scrubReport). No file paths, no
 * account, no project: the error text and the component names are all it carries.
 */
export function crashReportBody(message: string, componentStack?: string | null): string {
  const parts = [scrubReport(message).trim() || t("shell.error.noMessage")];
  const stack = componentStack?.trim();
  if (stack) {
    const trimmed = stack.split("\n").slice(0, STACK_LINES).join("\n");
    parts.push("", scrubReport(trimmed).trim());
  }
  return parts.join("\n");
}

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  /** The component path from the last catch, for the report the boundary seeds. */
  componentStack: string | null;
  /** Whether the Send-report dialog is open over the fallback. */
  reportOpen: boolean;
  /** The ccdeck account as it was when the error was caught, if any. */
  account?: FeedbackAccount | null;
  /** An update-depth error caught, its redraw not yet decided (componentDidCatch). */
  redrawing?: boolean;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: null, reportOpen: false };

  /** When the last quiet redraw was, if there was one. */
  private redrawnAt: number | null = null;

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error, account: readFeedbackAccount(), redrawing: isRedrawError(error) };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const componentStack = info.componentStack ?? null;
    // Not swallowed: logged for anyone with the console open, and forwarded to
    // the deck's own server, which sends it on only while reports are on —
    // with the component path, which is what places an update-depth error.
    console.error("ccdeck hit a render error it could not draw past", error, componentStack);
    forwardCaughtError(error.message, reportStack(error.stack, componentStack));
    const now = Date.now();
    if (isRedrawError(error) && (this.redrawnAt === null || now - this.redrawnAt >= REDRAW_WINDOW_MS)) {
      // The quiet second try: the tree mounts again, from nothing, before the
      // screen is painted. The tab keeps its mark; the deck never went down.
      this.redrawnAt = now;
      this.setState({ error: null, componentStack: null, redrawing: false });
      return;
    }
    this.setState({ componentStack, redrawing: false });
    // The tab, the one part of the deck on screen while it is not, kept the
    // mark useTabAmbient last gave it, and that hook went down with the tree:
    // a waiting or syncing mark, for good, over a deck taking no more events.
    // The offline mark is the true one now (ambient.ts). The count in the
    // title stays, as it does through a lost stream.
    showTabIcon("offline");
  }

  // Escape, for the report dialog. A modal hears it only through
  // modalStack.dismissTop(), and the one listener that calls that is in
  // use-deck-shortcuts.ts, which went down with the tree this pane replaced —
  // so the pane answers the key itself while its dialog is open, and only
  // then: while the deck runs, that listener is Escape's one owner.
  private readonly onKey = (e: KeyboardEvent) => {
    if (isEscapeKey(e.key)) modalStack.dismissTop();
  };

  componentDidUpdate(_prev: Props, prevState: State): void {
    if (this.state.reportOpen === prevState.reportOpen) return;
    if (this.state.reportOpen) window.addEventListener("keydown", this.onKey);
    else window.removeEventListener("keydown", this.onKey);
  }

  componentWillUnmount(): void {
    window.removeEventListener("keydown", this.onKey);
  }

  render(): ReactNode {
    const { error, componentStack, reportOpen, account = null, redrawing = false } = this.state;
    if (!error) return this.props.children;
    // Caught, and componentDidCatch about to decide: nothing to paint meanwhile.
    if (redrawing) return null;
    return (
      <div className="error-fallback">
        {/* The alert is the card, not the pane: the report dialog opens beside
            it, since everything inside an alert is read out, assertively,
            whenever any of it changes. */}
        <div className="error-fallback-card" role="alert">
          <span className="error-fallback-icon" aria-hidden><UnreachableGlyph /></span>
          <p className="error-fallback-title">{t("shell.error.title")}</p>
          <p className="error-fallback-note">{t("shell.error.note")}</p>
          <div className="error-fallback-actions">
            <button type="button" className="btn primary" onClick={() => window.location.reload()}>
              {t("shell.reload")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => this.setState({ reportOpen: true })}
              aria-haspopup="dialog"
            >
              {t("shell.error.report")}
            </button>
          </div>
        </div>
        <DialogPresence when={reportOpen}>{() => (
          <FeedbackDialog
            initialKind="bug"
            initialBody={crashReportBody(error.message, componentStack)}
            account={account}
            onClose={() => this.setState({ reportOpen: false })}
          />
        )}</DialogPresence>
      </div>
    );
  }
}
