// "{deck} asks you to log in to {account} again."
//
// A paired deck that shares a login with this one found it dead on every deck
// and asked this one to sign in (lan-login-ask.mjs). It arrives on the same
// poll as a pairing request and is drawn the same way — one dialog, one
// sentence, two answers — and waits its turn behind whatever dialog is already
// open. One dialog per account, whoever asked and however many times.
//
// "Log in" opens the sign-in the deck already has for an expired login, with
// that account's address filled in; "Not now" is an answer, not a failure, and
// so are Escape, the backdrop and the ×. Both clear the request on this deck.
import { useCallback, useRef, useState } from "react";
import { modalStack } from "../modal-dismiss";
import { promptShows, type AttentionRow } from "../reauth-attention";
import { Dialog, DialogClose, DialogPresence } from "./Dialog";
import { useModalDismiss, useScrimDismiss } from "./use-modal-dismiss";
import { listNames } from "../accounts-time";
import { useT } from "../i18n";
import { Fill } from "./LanAsks";
import type { LanLoginAsk, LanStatus } from "../lan-types";

/** The request to put in front of somebody: the oldest not answered on this page. */
export function nextLoginAsk(status: LanStatus | null | undefined, answered: ReadonlySet<string>): LanLoginAsk | null {
  if (!status?.enabled || status.loginAsk === false) return null;
  const live = (status.loginAsks ?? []).filter(a => a && typeof a.key === "string" && !answered.has(`${a.key}#${a.at}`));
  return [...live].sort((a, b) => a.at - b.at)[0] ?? null;
}

/** The row the sign-in is opened with: the account's own address, no slot. */
export function rowFor(ask: LanLoginAsk): AttentionRow {
  const email = ask.email || ask.key.split("@@")[0];
  return { id: `ask:${ask.key}#${ask.at}`, key: ask.key, since: ask.at, num: 0, email, name: email, alias: null };
}

interface Props {
  ask: LanLoginAsk;
  onLogin: () => void;
  onLater: () => void;
}

export default function LanLoginAskModal({ ask, onLogin, onLater }: Props) {
  const t = useT();
  // Not now takes focus, as Decline does on a pairing request: a stray Enter
  // costs nothing, where a sign-in window opening under somebody typing does.
  const laterRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useModalDismiss(onLater, { focusRef: laterRef });
  const scrimPress = useScrimDismiss(onLater);
  const email = ask.email || ask.key.split("@@")[0];
  return (
    <Dialog scrim={scrimPress} dialogRef={dialogRef} className="lan-ask" labelledBy="lan-login-ask-title"
      aria-describedby="lan-login-ask-who" data-login-ask-modal>
      <header className="modal-head">
        <div className="modal-title">
          <span id="lan-login-ask-title" className="modal-tool-name">{t("lan.loginAsk.title")}</span>
        </div>
        <div className="modal-actions">
          <DialogClose onClick={onLater} label={t("lan.loginAsk.laterEsc")} />
        </div>
      </header>
      <section className="modal-body">
        <p id="lan-login-ask-who" className="lan-ask-who">
          <Fill text={t("lan.loginAsk.body", { who: "{who}", account: "{account}" })} parts={{
            who: <strong className="lan-ask-name">{listNames(ask.by)}</strong>,
            account: <strong className="lan-ask-name">{email}</strong>,
          }} />
        </p>
        <p className="lan-ask-note">{t("lan.loginAsk.note")}</p>
      </section>
      <footer className="modal-foot lan-ask-foot">
        <button type="button" ref={laterRef} className="btn" data-login-ask-later onClick={onLater}>{t("lan.loginAsk.later")}</button>
        <button type="button" className="btn primary" data-login-ask-login onClick={onLogin}>{t("lan.loginAsk.login")}</button>
      </footer>
    </Dialog>
  );
}

/**
 * The dialog's state and its place in the queue of dialogs that arrive on
 * their own: after a pairing request (`pairing`, which counts as one more
 * dialog before it is on the stack), before the re-sign-in prompt.
 * `signIn` opens the deck's sign-in for a row; `refresh` rereads the status.
 */
export function useLoginAskDialog(
  status: LanStatus | null | undefined,
  { pairing, signIn }: { pairing: boolean; signIn: (row: AttentionRow) => void },
) {
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());
  const oursRef = useRef(false);
  const ask = nextLoginAsk(status, answered);
  const shows = promptShows({ rows: ask ? 1 : 0, ours: oursRef.current, dialogs: modalStack.dialogDepth() + (pairing ? 1 : 0) });
  oursRef.current = shows;
  const up = shows && ask ? ask : null;

  const answer = useCallback((a: LanLoginAsk, login: boolean) => {
    setAnswered(prev => new Set([...prev, `${a.key}#${a.at}`]));
    void fetch("/api/lan/peer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "login-ask-done", key: a.key }),
    }).catch(() => { /* answered for this page; the server drops it in hours */ });
    if (login) signIn(rowFor(a));
  }, [signIn]);

  return {
    asking: up != null,
    node: (
      <DialogPresence when={up}>
        {a => <LanLoginAskModal key={`${a.key}#${a.at}`} ask={a} onLogin={() => answer(a, true)} onLater={() => answer(a, false)} />}
      </DialogPresence>
    ),
  };
}
