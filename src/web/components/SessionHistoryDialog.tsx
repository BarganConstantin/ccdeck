import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT, currentLanguage } from "../i18n";
import { sessionHistory, type SavedSession, type SessionHistoryPage } from "../session-history";
import ProviderAvatar from "./ProviderAvatar";
import { ClockGlyph, SearchGlyph } from "./rail-glyphs";
import { KitIcon } from "./kit-icons";
import { Dialog, DialogClose } from "./Dialog";
import { useModalDismiss, useScrimDismiss } from "./use-modal-dismiss";
import type { TerminalProvider } from "../terminal-api";

const PROVIDERS = ["all", "claude", "codex"] as const;
const PLACEHOLDERS = [0, 1, 2, 3, 4];

const EMPTY: SessionHistoryPage = { rows: [], next: null, limited: false };

export default function SessionHistoryDialog({ onClose, onOpen }: {
  onClose(): void;
  onOpen(session: SavedSession): void;
}) {
  const t = useT();
  const search = useRef<HTMLInputElement>(null);
  const dialogRef = useModalDismiss(onClose, { focusRef: search });
  const scrimPress = useScrimDismiss(onClose);
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState<TerminalProvider | "all">("all");
  const [after, setAfter] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState(EMPTY);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const language = currentLanguage();
  // Date and time of day together: rows from one afternoon read apart. The
  // year only appears for an older session.
  const thisYear = new Date().getFullYear();
  const recent = new Intl.DateTimeFormat(language, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const earlier = new Intl.DateTimeFormat(language, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const exactDate = new Intl.DateTimeFormat(language, { dateStyle: "full", timeStyle: "medium" });
  const stamp = (at: number) => (new Date(at).getFullYear() === thisYear ? recent : earlier).format(at);
  const older = page.next;

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void sessionHistory(query, provider, after, controller.signal).then(next => {
        if (controller.signal.aborted) return;
        setPage(prev => {
          if (!after) return next;
          const seen = new Set(prev.rows.map(row => `${row.provider}:${row.id}`));
          return { ...next, rows: [...prev.rows, ...next.rows.filter(row => !seen.has(`${row.provider}:${row.id}`))] };
        });
        setState("ready");
      }).catch(() => { if (!controller.signal.aborted) setState("failed"); });
    }, after ? 0 : 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, provider, after, retry]);

  function change() {
    setAfter(null);
    setPage(EMPTY);
    setState("loading");
  }

  return createPortal(
    <Dialog dialogRef={dialogRef} scrim={scrimPress} className="session-history" labelledBy="session-history-title">
      <header className="modal-head">
        <div className="session-history-heading"><ClockGlyph /><h2 id="session-history-title">{t("board.history.title")}</h2></div>
        <div className="modal-actions"><DialogClose onClick={onClose} label={t("board.history.close")} /></div>
      </header>
      <div className="session-history-filters">
        <div className="session-history-search">
          <SearchGlyph />
          <input ref={search} type="search" value={query} aria-label={t("board.history.search")} placeholder={t("board.history.search")}
            onChange={e => { change(); setQuery(e.currentTarget.value); }} />
        </div>
        <div className="uh-range session-history-providers" role="group" aria-label={t("board.history.provider")}>
          {PROVIDERS.map(key => (
            <button key={key} type="button" className="uh-range-btn" aria-pressed={provider === key}
              onClick={() => { if (provider !== key) { change(); setProvider(key); } }}>
              {key === "all" ? t("board.history.all") : key === "claude" ? "Claude" : "Codex"}
            </button>
          ))}
        </div>
      </div>
      <div className="session-history-body" aria-busy={state === "loading"}>
        <ul className="session-history-list">
          {page.rows.map(row => {
            const unavailable = row.unavailable !== null;
            const reason = unavailable ? t(row.unavailable === "folder" ? "board.history.folder" : "board.history.profile") : "";
            const key = `${row.provider}:${row.id}`;
            return (
              <li key={key}>
                {/* Unavailable rows stay in the tab order with aria-disabled, so
                    the reason is reachable by keyboard and screen reader too. */}
                <button type="button" className="session-history-row" aria-disabled={unavailable || undefined}
                  aria-describedby={unavailable ? `sh-reason-${key}` : undefined}
                  onClick={() => { if (!unavailable) onOpen(row); }} title={row.cwd}>
                  <ProviderAvatar provider={row.provider} />
                  <span className="session-history-identity">
                    <span className="session-history-name">{row.title}</span>
                    <span className="session-history-path">
                      <span className="session-history-project">{row.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? row.cwd}</span>
                      {row.profile && <span className="session-history-profile">{row.profile}</span>}
                    </span>
                    {unavailable && <span className="session-history-reason" id={`sh-reason-${key}`} title={reason}>{reason}</span>}
                  </span>
                  <time className="session-history-date" dateTime={new Date(row.updatedAt).toISOString()} title={exactDate.format(row.updatedAt)}>{stamp(row.updatedAt)}</time>
                  {unavailable ? <span aria-hidden="true" /> : <KitIcon name="chevron-right" className="session-history-open" />}
                </button>
              </li>
            );
          })}
        </ul>
        {state === "loading" && !page.rows.length && (
          <>
            <span className="vis-hidden" role="status">{t("board.history.loading")}</span>
            <div className="session-history-skeleton" aria-hidden="true">
              {PLACEHOLDERS.map(index => <div key={index}><span /><span /><span /></div>)}
            </div>
          </>
        )}
        {state === "loading" && page.rows.length > 0 && <p role="status">{t("board.history.loading")}</p>}
        {state === "failed" && (
          <div role="status">{t("board.history.failed")}{" "}
            <button type="button" className="btn" onClick={() => { setState("loading"); setRetry(n => n + 1); }}>{t("board.history.retry")}</button>
          </div>
        )}
        {state === "ready" && !page.rows.length && <p role="status">{t("board.history.empty")}</p>}
        {older !== null && (
          <button type="button" className="ui-button ui-button-ghost session-history-more" aria-disabled={state !== "ready" || undefined}
            onClick={() => { if (state === "ready") { setState("loading"); setAfter(older); } }}>{t("board.history.more")}</button>
        )}
        {state === "ready" && page.limited && <p className="session-history-note">{t("board.history.limited")}</p>}
      </div>
    </Dialog>,
    document.body,
  );
}
