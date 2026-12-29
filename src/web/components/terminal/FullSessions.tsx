// The stage's screen for a start the deck cannot make because it is running as
// many sessions as it can (the `full` refusal), for a new session and for a
// Reopen here alike: one calm sentence, then what takes the places, each with
// an End, so the reader never has to leave for the Task Manager (CCD-42).
//
// The rows are the Claude and Codex sessions the deck started that run in the
// session host (GET /api/terminal/sessions) and the plain terminals that run
// (GET /api/terminal/shells). Both are asked once, as the card appears, and
// again once a retry that this card asked for is refused `full` again; never
// on a timer. An End that is answered ok asks the stage to try the refused
// start once more (`onRetry`, the press Try again is); a refused one says so
// and changes nothing. What the rules are (what asks first, which are idle)
// is full-sessions.ts's.
//
// Where nothing can be ended — an empty list, no live terminal, a list the deck
// would not give this page — the sentence stays with Try again and Not now and
// one line says where to end sessions. Sessions the host runs that the deck
// cannot list are counted in a line of their own.
import { useEffect, useState, type ReactNode } from "react";
import { homeRelativePath } from "../../account-project-paths";
import { useT } from "../../i18n";
import { asksBeforeEnd, BULK_MIN, fullRows, idleRows, type FullFact, type FullRow, type FullState } from "../../full-sessions";
import { endTerminal, listSessions, listShells, type HostedSession, type StartedShell } from "../../terminal-api";
import { agentName } from "./stage-model";
import { shellName } from "./stage-board";

/** The deck's three calls, handed in so the suite stands in for the deck. */
export interface FullSessionsApi {
  listSessions: typeof listSessions;
  listShells: typeof listShells;
  endTerminal: typeof endTerminal;
}
const DEFAULT_API: FullSessionsApi = { listSessions, listShells, endTerminal };

export const FULL_LEAD_MSG = "board.stage.full.lead";
const STATE_MSG: Readonly<Record<FullState, string>> = {
  working: "board.stage.phrase.working",
  waiting: "board.queue.waiting",
  idle: "board.stage.phrase.idle",
  unknown: "board.stage.full.state.unknown",
};
const ASK_MSG: Readonly<Record<Exclude<FullState, "idle">, string>> = {
  working: "board.stage.full.ask.working",
  waiting: "board.stage.full.ask.waiting",
  unknown: "board.stage.full.ask.unknown",
};

/** The agent as the row says it: the product's name for Claude and Codex, a
 *  plain terminal's own, and any other value the host gave as it came. */
function agentWords(row: FullRow): string {
  if (row.kind === "terminal") return agentName("shell");
  return row.agent === "claude" || row.agent === "codex" ? agentName(row.agent) : row.agent;
}

export interface FullSessionsProps {
  /** Ask for the refused start again — what Try again presses. Called once per
   *  End that was answered ok, never otherwise. */
  onRetry(): void;
  /** The board's word for a conversation id: its name and what it is doing. */
  facts?(sessionId: string): FullFact | null;
  /** The card is working on a retry: nothing is asked again until it is not. */
  busy?: boolean;
  /** Try again and Not now, drawn by the stage's card where it draws them. */
  children?: ReactNode;
  api?: FullSessionsApi;
}

interface Listed { sessions: readonly HostedSession[]; others: number; shells: readonly StartedShell[] }

/** What a row is asked about before it is ended, or the bulk. */
type Asking = { kind: "row"; id: string } | { kind: "idle" } | null;

export default function FullSessions({ onRetry, facts, busy = false, children, api = DEFAULT_API }: FullSessionsProps) {
  const t = useT();
  const [listed, setListed] = useState<Listed | null>(null);
  const [asking, setAsking] = useState<Asking>(null);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);

  // As the card appears, and again when a retry it asked for has been refused
  // `full` once more (busy going back down): a fresh list each time.
  useEffect(() => {
    if (busy) return;
    let live = true;
    const settle = <T,>(p: Promise<T>) => p.catch(() => null);
    void Promise.all([settle(api.listSessions()), settle(api.listShells())]).then(([s, sh]) => {
      if (!live) return;
      setAsking(null);
      setWorking(false);
      setListed({
        sessions: s && s.ok ? s.sessions : [],
        others: s && s.ok ? s.others : 0,
        shells: sh && sh.ok ? sh.shells : [],
      });
    });
    return () => { live = false; };
  }, [busy, api]);

  const rows: FullRow[] = listed
    ? fullRows(listed.sessions, listed.shells, facts, sh => shellName(sh.key, sh.cwd))
    : [];
  const idle = idleRows(rows);

  /** End `ended` (one row, or the idle ones): each name asked to end once, in
   *  order, stopping at the first that is refused. The stage retries once if
   *  at least one End was answered ok (a place is free), never otherwise. */
  const end = async (ended: readonly FullRow[]) => {
    if (working || ended.length === 0) return;
    setAsking(null);
    setFailed(false);
    setWorking(true);
    let done = 0;
    for (const row of ended) {
      const answer = await api.endTerminal(row.end).catch(() => ({ ok: false as const }));
      if (!answer.ok) break;
      done += 1;
    }
    if (done > 0) { onRetry(); return; }
    setWorking(false);
    setFailed(true);
  };

  const press = (row: FullRow) => {
    if (working) return;
    if (asksBeforeEnd(row)) { setFailed(false); setAsking({ kind: "row", id: row.id }); return; }
    void end([row]);
  };

  const askedRow = asking?.kind === "row" ? rows.find(r => r.id === asking.id) ?? null : null;

  if (asking?.kind === "idle" || askedRow) {
    const sentence = asking?.kind === "idle"
      ? t("board.stage.full.askIdle", { count: idle.length })
      : t(ASK_MSG[askedRow!.state === "working" || askedRow!.state === "waiting" ? askedRow!.state : "unknown"], { name: askedRow!.name });
    return (
      <>
        <p className="ts-text" role="alert">{sentence}</p>
        <div className="ts-acts">
          <button type="button" className="btn primary" data-stage-land onClick={() => void end(asking?.kind === "idle" ? idle : [askedRow!])}>
            {asking?.kind === "idle" ? t("board.stage.full.confirmIdle", { count: idle.length }) : t("board.stage.full.confirm")}
          </button>
          <button type="button" className="btn" onClick={() => setAsking(null)}>{t("common.cancel")}</button>
        </div>
      </>
    );
  }

  const nothing = listed !== null && rows.length === 0;
  return (
    <>
      <p className="ts-text">{t(FULL_LEAD_MSG)}</p>
      {rows.length > 0 && (
        <ul className="ts-full-list" role="list" aria-label={t("board.stage.full.list")}>
          {rows.map(row => (
            <li key={row.id} className="ts-full-row" data-full-row={row.id}>
              <span className="ts-full-name">{row.name}</span>
              <span className="ts-full-meta">
                {[agentWords(row), homeRelativePath(row.cwd), row.state ? t(STATE_MSG[row.state]) : ""].filter(Boolean).join(" · ")}
              </span>
              <button type="button" className="btn" aria-busy={working || undefined} aria-label={t("board.stage.full.endNamed", { name: row.name })} onClick={() => press(row)}>
                {t("board.stage.full.end")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {idle.length >= BULK_MIN && (
        <div className="ts-acts">
          <button type="button" className="btn" aria-busy={working || undefined} onClick={() => { if (!working) setAsking({ kind: "idle" }); }}>
            {t("board.stage.full.endIdle", { count: idle.length })}
          </button>
        </div>
      )}
      {failed && <p className="ts-note" role="status">{t("board.stage.full.endFailed")}</p>}
      {nothing && <p className="ts-note">{t("board.stage.full.where")}</p>}
      {listed !== null && listed.others > 0 && <p className="ts-note">{t("board.stage.full.others", { count: listed.others })}</p>}
      {children}
    </>
  );
}
