import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT, currentLanguage } from "../i18n";
import { deviceHistory, HistoryUnavailable, sessionHistory, type SavedSession, type SessionHistoryPage } from "../session-history";
import { deviceSavedSession } from "../remote-panes";
import ProviderAvatar from "./ProviderAvatar";
import { ClockGlyph, SearchGlyph } from "./rail-glyphs";
import { KitIcon } from "./kit-icons";
import { Dialog, DialogClose } from "./Dialog";
import { useModalDismiss, useScrimDismiss } from "./use-modal-dismiss";
import type { TerminalProvider } from "../terminal-api";
import { beginDrag, endDrag, type Dragged } from "../split-drag";

const PROVIDERS = ["all", "claude", "codex"] as const;
const PLACEHOLDERS = [0, 1, 2, 3, 4];

/** The drag a saved session's row makes: the page's own session drag, with the
 *  row's provider, profile and id riding along for the pane to resume. */
export function historyDrag(row: SavedSession): Dragged {
  return { kind: "session", id: row.id, name: row.title, history: row };
}

const EMPTY: SessionHistoryPage = { rows: [], next: null, limited: false };

export default function SessionHistoryDialog({ onClose, onOpen, draggable = false, device }: {
  onClose(): void;
  /** A device's row comes as the pane that resumes it on that device
   *  (deviceSavedSession): its remote row id, opened as this machine's is. */
  onOpen(session: SavedSession): void;
  /** Workspace is on show: a row can be dragged onto one of its panes, tab
   *  strips or split edges (the same drag a Sessions row makes). */
  draggable?: boolean;
  /** Another machine's History, read there through its link (the Devices
   *  dialog's Session history); none is this machine's. */
  device?: { id: string; name: string };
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
  // ccdeck on the device is too old to read its History: no Try again, which
  // would only meet the same answer, but what to do about it.
  const [old, setOld] = useState(false);
  const deviceId = device?.id;
  // A row on its way to a pane: the dialog and its scrim step aside (still
  // mounted, so the search, the filter and the scroll are there when it is
  // cancelled) and let the pointer through to the Workspace.
  const [carrying, setCarrying] = useState(false);
  const hide = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(hide.current), []);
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
      const read = deviceId ? deviceHistory(deviceId, query, provider, after, controller.signal) : sessionHistory(query, provider, after, controller.signal);
      void read.then(next => {
        if (controller.signal.aborted) return;
        setPage(prev => {
          if (!after) return next;
          const seen = new Set(prev.rows.map(row => `${row.provider}:${row.id}`));
          return { ...next, rows: [...prev.rows, ...next.rows.filter(row => !seen.has(`${row.provider}:${row.id}`))] };
        });
        setState("ready");
      }).catch(error => {
        if (controller.signal.aborted) return;
        setOld(error instanceof HistoryUnavailable && error.reason === "old");
        setState("failed");
      });
    }, after ? 0 : 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, provider, after, retry, deviceId]);
  // What a row opens and drags: on a device, the pane that resumes it there.
  const out = (row: SavedSession) => device ? deviceSavedSession(device, row) : row;

  function change() {
    setAfter(null);
    setPage(EMPTY);
    setState("loading");
  }

  return createPortal(
    <Dialog dialogRef={dialogRef} scrim={scrimPress} className="session-history" labelledBy="session-history-title"
      backdropProps={{ "data-carrying": carrying || undefined }}>
      <header className="modal-head">
        <div className="session-history-heading"><ClockGlyph /><h2 id="session-history-title">{device ? t("board.history.titleOn", { device: device.name }) : t("board.history.title")}</h2></div>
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
            const reason = !unavailable ? ""
              : row.unavailable === "folder" ? t("board.history.folder")
              : row.account ? t("board.history.account", { account: row.account })
              : t("board.history.profile");
            const key = `${row.provider}:${row.id}`;
            return (
              <li key={key} draggable={draggable && !unavailable ? true : undefined}
                onDragStart={draggable && !unavailable ? e => {
                  beginDrag(e, historyDrag(out(row)));
                  // A frame later: a source hidden inside its own dragstart is not dragged.
                  hide.current = window.setTimeout(() => setCarrying(true), 0);
                } : undefined}
                onDragEnd={draggable && !unavailable ? e => {
                  window.clearTimeout(hide.current);
                  endDrag();
                  setCarrying(false);
                  // Taken by a pane (the drop said "move"): it opened there, so
                  // the dialog leaves as a click on the row would have left it.
                  if (e.dataTransfer?.dropEffect && e.dataTransfer.dropEffect !== "none") onClose();
                } : undefined}>
                {/* Unavailable rows stay in the tab order with aria-disabled, so
                    the reason is reachable by keyboard and screen reader too. */}
                <button type="button" className="session-history-row" aria-disabled={unavailable || undefined}
                  aria-describedby={unavailable ? `sh-reason-${key}` : undefined}
                  onClick={() => { if (!unavailable) onOpen(out(row)); }} title={row.cwd}>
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
        {state === "failed" && old && device && <p role="status">{t("board.history.deviceOld", { device: device.name })}</p>}
        {state === "failed" && !(old && device) && (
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
