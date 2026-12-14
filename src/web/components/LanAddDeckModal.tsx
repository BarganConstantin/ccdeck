// Reaching a deck the network could not offer, in a dialog rather than in a
// drawer inside a 288px column.
//
// It lived in the panel, folded away behind `+ add a deck`, and everything in
// it is the wrong shape for that column: an address is monospace, an invite is
// a 140-character token, and the block that explains a firewall is a paragraph
// and a shell command. Unfolded, the section it belongs to stopped being a list
// of machines and became a form with a list on top of it.
//
// So the two ways in get the room they need. What stays in the panel is the
// word that opens this, because the panel's job is to say who is out there.
//
// THE TWO ROUTES ARE NOT ALTERNATIVES, and the order they are in says which is
// which. An invite is dialled by whoever PASTES it, so a deck nothing can reach
// from outside has to be the one pasting rather than the one minting — that is
// why the reach warning sits above both and points at the paste field. Typing
// an address works the same way round: this deck dials out, and one outbound
// connection is the whole of a round. See lan-reach.mjs.
//
// TWO METHODS AND THREE TASKS, which is the shape a critique found wrong here.
// Minting was a full-width bordered button at the foot of the invite section,
// directly under that section's field and its help — the strongest visual
// weight in the dialog, in the position a form puts its submit, for the one
// action that does not add a deck at all. It is the OTHER DIRECTION of the
// invite method: they add this deck rather than this deck adding them. So it is
// an outlined button of its own under the paste field, at the left edge, as
// V4's Figma draws it — apart from the field's row, so it does not read as that
// field's commit.
//
// What is left below is two methods with identical rhythm — heading, field,
// one sentence — because two things drawn the same way read as two of a kind,
// and that is the whole of "there are two ways in". The one sentence each is
// the difference that decides between them: an address waits on a person, an
// invite does not.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Dialog, DialogClose } from "./Dialog";
import { useModalDismiss, useScrimDismiss } from "./use-modal-dismiss";
import { focusDropped, pressAccepted, pressState } from "../panel-press";
import LanReachNote from "./LanReachNote";
import { hasText, joinToken, leftLabel, parseAddress } from "../lan-add-deck";
import type { LanStatus } from "../lan-types";
import { writeFailure } from "../use-lan-section";
import { t as tNow, useT } from "../i18n";

async function post(url: string, body: Record<string, unknown>) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json().catch(() => null);
}

/**
 * What the engine's refusal MEANS, for the four it can give this dialog.
 *
 * `writeFailure` prints the code — "the deck refused it (expired)" — which is
 * right for a reason nobody predicted and wrong for these, because each one has
 * a next move and the code says none of them. A reason this map has never seen
 * still falls through to the code, so a new one is reported rather than
 * swallowed by a guess.
 */
const JOIN_FAULTS: Record<string, string> = {
  get not_an_invite() { return tNow("lan.add.faultNotInvite"); },
  get expired() { return tNow("lan.add.faultExpired"); },
  get not_running() { return tNow("lan.add.faultJoinOff"); },
};

const MINT_FAULTS: Record<string, string> = {
  get not_running() { return tNow("lan.add.faultMakeOff"); },
};

export function faultLine(
  known: Record<string, string>,
  out: { ok?: boolean; reason?: string } | null,
  what: string,
): string {
  return (out?.reason && known[out.reason]) || writeFailure(what, out);
}

/** Which field a message is about, so the message can be tied to it for a
 *  reader who is not looking at the top of the dialog. */
type Failure = { text: string; field?: "addr" | "join" };

export default function LanAddDeckModal({ status, manual, startWith, onClose, onChanged }: {
  status: LanStatus;
  /** Opened from a nearby deck's `invite`, which already said what it wants:
   *  the invite is made on arrival and focus waits on its copy word. */
  startWith?: "invite";
  /** The addresses this deck dials, from prefs. A write replaces the list
   *  wholesale, so adding one means sending all of them. */
  manual: string[];
  onClose: () => void;
  /** Something landed — reload the section behind this. */
  onChanged: () => void;
}) {
  const t = useT();
  const addrRef = useRef<HTMLInputElement>(null);
  const joinRef = useRef<HTMLInputElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const makeRef = useRef<HTMLButtonElement>(null);
  const inviteOnly = status.pairingMode === "invite";
  // The address field takes focus rather than the dialog's first control: the
  // reader pressed `+ add a deck` and the deck they mean is either an address
  // or a token, and only one of the two is something they are holding.
  const dialogRef = useModalDismiss(onClose, { focusRef: inviteOnly ? joinRef : addrRef });
  const scrimPress = useScrimDismiss(onClose);
  const [addrDraft, setAddrDraft] = useState("");
  const [joinDraft, setJoinDraft] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** Which addresses a failed join tried, and what each one said. An invite
   *  carries several because nobody knows which routes; when none did, that
   *  list is the only thing the reader can act on. */
  const [tried, setTried] = useState<Array<{ addr: string; why: string }> | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // The invite has a countdown on it, so this dialog has a clock.
    const iv = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(iv);
  }, []);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const busyRef = useRef<string | null>(null);
  /** The invite press here that worked and whose answer is not drawn yet. The
   *  reload it asks for takes the pressed control away — `make one to send` is
   *  drawn only while no invite is live, `cancel` only inside one — so focus
   *  is handed on once the invite has arrived or gone (#1747). */
  const pressedInvite = useRef<"make" | "withdraw" | null>(null);
  const claim = useCallback((tag: string) => {
    if (!pressAccepted(busyRef.current)) return false;
    busyRef.current = tag;
    setBusy(tag);
    return true;
  }, []);
  const release = useCallback(() => {
    busyRef.current = null;
    if (alive.current) setBusy(null);
  }, []);
  /** Inert while somebody else is working; busy and still focusable while it is
   *  your own request. */
  const pressProps = (tag: string) => {
    const s = pressState(busy, tag);
    return { disabled: s.disabled, "aria-busy": s.busy };
  };
  /** The one alert box, tied to whichever field put it there. */
  const fieldProps = (field: "addr" | "join") => (failure?.field === field
    ? { "aria-invalid": true, "aria-describedby": "lan-add-failure" }
    : {});
  /** Editing a field retires that field's complaint, and only that one: a
   *  failed copy or a refused mint is not answered by typing an address, and
   *  clearing it on any keystroke made the message look like a flicker. */
  const clearFor = (field: "addr" | "join") =>
    setFailure(f => (f && f.field === field ? null : f));

  const addAddress = useCallback(async () => {
    if (inviteOnly) return;
    const parsed = parseAddress(addrDraft);
    if (!parsed) {
      setFailure({ text: addressFault(addrDraft), field: "addr" });
      return;
    }
    const entry = `${parsed.addr}:${parsed.port}`;
    // TWO WAYS THIS ALREADY EXISTS, and neither of them used to say so: the
    // write succeeded, the dialog closed, and the list behind it looked exactly
    // as it had. A person who typed the address of a deck they are already
    // paired with had no way to tell that from a deck that has not answered
    // yet.
    const met = status.peers.find(p => p.addr === parsed.addr && p.port === parsed.port && p.paired);
    if (met) {
      setFailure({ text: t("lan.add.alreadyPaired", { name: met.name }), field: "addr" });
      return;
    }
    if (manual.includes(entry)) {
      setFailure({ text: t("lan.add.alreadyCalls"), field: "addr" });
      return;
    }
    if (!claim("add")) return;
    try {
      const out = await post("/api/prefs", { lan: { manual: [...manual, entry] } });
      if (!alive.current) return;
      if (out?.ok) { setFailure(null); setAddrDraft(""); onChanged(); onClose(); }
      else setFailure({ text: writeFailure("add that address", out), field: "addr" });
    } catch {
      if (alive.current) setFailure({ text: writeFailure("add that address", null), field: "addr" });
    } finally {
      release();
    }
  }, [addrDraft, inviteOnly, manual, status.peers, onChanged, onClose, claim, release, t]);

  const invite = useCallback(async (action: "make" | "withdraw") => {
    if (!claim(`invite:${action}`)) return;
    const what = action === "make" ? "make an invite" : "cancel that invite";
    try {
      const out = await post("/api/lan/invite", { action });
      if (!alive.current) return;
      if (out?.ok) { pressedInvite.current = action; setFailure(null); setCopied(null); onChanged(); }
      else setFailure({ text: faultLine(MINT_FAULTS, out, what) });
    } catch {
      if (alive.current) setFailure({ text: writeFailure(what, null) });
    } finally {
      release();
    }
  }, [onChanged, claim, release]);

  const join = useCallback(async () => {
    const token = joinToken(joinDraft);
    if (!token || !claim("join")) return;
    setTried(null);
    try {
      const out = await post("/api/lan/invite", { action: "join", token });
      if (!alive.current) return;
      if (out?.ok) { setJoinDraft(""); setFailure(null); onChanged(); onClose(); }
      else if (out?.reason === "unreachable" && Array.isArray(out.tried) && out.tried.length) {
        // The list IS the message here, and printing both put the same finding
        // in two places with the dialog's top pushed down between them.
        setTried(out.tried);
        setFailure(null);
      } else {
        setTried(null);
        setFailure({ text: faultLine(JOIN_FAULTS, out, "use that invite"), field: "join" });
      }
    } catch {
      if (alive.current) setFailure({ text: writeFailure("use that invite", null), field: "join" });
    } finally {
      release();
    }
  }, [joinDraft, onChanged, onClose, claim, release]);

  const copyText = useCallback(async (text: string, tag: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(tag);
      window.setTimeout(() => { if (alive.current) setCopied(c => (c === tag ? null : c)); }, 1_600);
    } catch {
      setFailure({ text: t("lan.fail.copyText") });
    }
  }, [t]);

  const live = status.invite && status.invite.expiresAt > now ? status.invite : null;
  // THE DOOR FROM A NEARBY ROW'S INVITE. That press already asked for one, so
  // it is made on arrival rather than behind a second press here — once, and
  // only when none is live, so a live invite is shown rather than replaced.
  const madeOnArrival = useRef(false);
  useEffect(() => {
    if (startWith !== "invite" || madeOnArrival.current || live) return;
    madeOnArrival.current = true;
    void invite("make");
  }, [startWith, live, invite]);
  // And focus waits on its copy word once it is there: copying it and sending
  // it is the only thing left for the reader to do.
  const focusedCopy = useRef(false);
  useEffect(() => {
    if (startWith !== "invite" || focusedCopy.current || !live) return;
    focusedCopy.current = true;
    copyRef.current?.focus();
  }, [startWith, live]);
  // A make or a cancel pressed here takes its own control away once the
  // status catches up, so focus goes to what took its place: the copy word
  // after a make, `make one to send` after a cancel. Only when it fell with
  // the control — whoever tabbed on while the request was out stays put.
  useEffect(() => {
    const pressed = pressedInvite.current;
    if (!pressed || (pressed === "make") !== Boolean(live)) return;
    pressedInvite.current = null;
    if (!focusDropped(document.activeElement?.tagName ?? null)) return;
    (pressed === "make" ? copyRef : makeRef).current?.focus();
  }, [live]);
  // Every address this machine can be dialled at, with the one port that
  // answers on all of them. More than one is ordinary and none of them is
  // preferable from here — a peer on Tailscale cannot use the wifi address and
  // a peer on the wifi cannot use the tailnet one — so they are all offered and
  // whoever is typing picks, which is the same rule the invite follows.
  const mine = status.port != null ? (status.addrs ?? []).map(a => `${a}:${status.port}`) : [];

  // Portalled like every dialog opened from inside the accounts panel: the
  // panel's layout rules are not a modal's to inherit — see AddAccountDialog.
  return createPortal(
    <Dialog scrim={scrimPress} dialogRef={dialogRef} className="lan-add" labelledBy="lan-add-title">
        <header className="modal-head">
          <div className="modal-title">
            <span id="lan-add-title" className="modal-tool-name">{t("lan.add.title")}</span>
          </div>
          <div className="modal-actions">
            <DialogClose onClick={onClose} label={t("lan.closeEsc")} />
          </div>
        </header>

        <section className="modal-body">
          {failure && (
            <div className="ap-failure" role="alert">
              <span id="lan-add-failure" className="ap-failure-text">{failure.text}</span>
              <button type="button" className="ap-failure-x" onClick={() => setFailure(null)}
                aria-label={t("lan.dismissMsg")} title={t("lan.dismiss")}>×</button>
            </div>
          )}

          {/* WHY THE LIST IS EMPTY, WHEN THE MACHINE CAN BE ASKED. "Nothing here
              yet" and "nothing can get in" look identical and are not: the first
              is answered by waiting and the second never is. What comes first is
              the way out that needs no firewall rule at all, because a round is
              one OUTBOUND connection — this deck dialling is the whole of it.
              The panel draws the same finding under the switch, out of the same
              file: this dialog is where somebody who has already gone looking
              lands, and that is too late to be the only place it is said. */}
          <LanReachNote reach={status.reach} where="dialog" />

          {/* Both methods are heading, field, one sentence, and the sentence is
              the same question answered two ways: does anybody have to say yes.
              Nothing else about the network is here — a reader choosing between
              two ways in cannot use a subnet. */}
          {/* One of the two ways in is closed while this deck pairs only by
              invite, and a door that just is not there any more reads as a bug
              — so the place it was says why, in the panel's quiet ink. */}
          {inviteOnly && (
            <div className="modal-section">
              <p className="lan-note">{t("lan.add.inviteOnlyNote")}</p>
            </div>
          )}
          {!inviteOnly && <div className="modal-section">
            <h3 className="lan-h">{t("lan.add.byAddress")}</h3>
            <div className="lan-field">
              <label className="lan-field-label" htmlFor="lan-add-addr">{t("lan.add.addrAria")}</label>
              <div className="ap-lan-row">
                <input
                  id="lan-add-addr"
                  ref={addrRef}
                  className="ap-manage-input ap-lan-input"
                  value={addrDraft}
                  placeholder="192.168.1.5:54340"
                  spellCheck={false}
                  {...fieldProps("addr")}
                  onChange={e => { setAddrDraft(e.target.value); clearFor("addr"); }}
                  onKeyDown={e => { if (e.key === "Enter") void addAddress(); }}
                />
                {/* Drawn from the first frame, outlined, as V4's Figma has it,
                    and inert while there is nothing to commit. #620's rule still
                    holds: a press never disables the control it came from —
                    `pressProps` only goes inert for somebody else's request,
                    and the empty-field half of `disabled` cannot be true while
                    this one's own request is out, because the draft is only
                    cleared once it has landed. */}
                <button type="button" className="btn lan-field-act" {...pressProps("add")}
                  disabled={!hasText(addrDraft) || pressProps("add").disabled}
                  onClick={() => void addAddress()}
                  title={t("lan.add.addTitle")}>{t("lan.add.add")}</button>
              </div>
            </div>
            <p className="lan-note">{t("lan.add.callsNote")} {t("lan.add.vpnNote")}</p>
            {/* THE OTHER HALF OF "TYPE THEIR ADDRESS", and it was missing.
                Nothing in this panel ever printed this deck's own address and
                port, so the person on the far machine had nowhere to read the
                number somebody here is asking them for — and the field's own
                placeholder is the only number on the screen. It was typed as a
                real port, dialled for a minute and reported `handshake timed
                out`, which is the one failure that says nothing about its own
                cause. The port is the deck's for as long as it keeps it: the
                listener asks for the one it had last time, so this is worth
                writing down on the other machine.

                Only while there is a port to print: a deck that is switched
                off, or whose listener has not come up, has no address to give
                and says nothing rather than half of one. */}
            {status.port != null && mine.length > 0 && (
              <p className="lan-note">
                {t("lan.add.theyType")}{" "}
                {mine.map((a, i) => (
                  <span key={a}>
                    {i > 0 && t("lan.or")}
                    <code className="ap-lan-code">{a}</code>
                  </span>
                ))}
                <button type="button" className="ap-lan-word lan-copy" {...pressProps("copy:mine")}
                  onClick={() => void copyText(mine.join(" "), "mine")}
                  title={t("lan.add.copyAddrTitle")}>
                  {copied === "mine" ? t("lan.copied") : t("lan.copy")}
                </button>
              </p>
            )}
          </div>}

          <div className="modal-section">
            <h3 className="lan-h">{t("lan.add.withInvite")}</h3>
            <p className="lan-note">{t("lan.add.inviteIntro")}</p>
            <div className="lan-field">
              <label className="lan-field-label" htmlFor="lan-add-join">{t("lan.add.joinAria")}</label>
              <div className="ap-lan-row">
                <input
                  id="lan-add-join"
                  ref={joinRef}
                  className="ap-manage-input ap-lan-input"
                  value={joinDraft}
                  placeholder={t("lan.add.joinPlaceholder")}
                  spellCheck={false}
                  {...fieldProps("join")}
                  onChange={e => { setJoinDraft(e.target.value); setTried(null); clearFor("join"); }}
                  onKeyDown={e => { if (e.key === "Enter") void join(); }}
                />
                <button type="button" className="btn lan-field-act" {...pressProps("join")}
                  disabled={!hasText(joinDraft) || pressProps("join").disabled}
                  onClick={() => void join()}
                  title={t("lan.add.joinTitle")}>
                  {busy === "join" ? t("lan.add.joining") : t("lan.add.join")}
                </button>
              </div>
            </div>
            <p className="lan-note">{t("lan.add.pasteNote")}</p>

            {/* The other direction of the invite method, as V4's Figma draws
                it: an outlined button under the paste field. It goes away while
                one is live, because the card below is then the thing to act on
                and a deck may only offer one token at a time. */}
            {!live && (
              <button type="button" className="btn lan-make" ref={makeRef} {...pressProps("invite:make")}
                onClick={() => void invite("make")}
                title={t("lan.add.makeTitle")}>
                {busy === "invite:make" ? t("lan.add.making") : t("lan.add.makeOne")}
              </button>
            )}

            {tried && (
              <div className="ap-lan-tried">
                <span className="lan-note">
                  {t("lan.add.triedNote")}
                </span>
                {tried.map(tr => (
                  <span key={tr.addr} className="ap-lan-tried-row">
                    <code className="ap-lan-code">{tr.addr}</code>
                    <span className="ap-lan-bad">{tr.why}</span>
                  </span>
                ))}
              </div>
            )}

            {live && (
              <div className="ap-lan-invite">
                <div className="ap-lan-invite-head">
                  <span className="ap-lan-invite-title">{t("lan.add.sendThis")}</span>
                  <span className="ap-lan-invite-left" id="lan-invite-left">{t("lan.add.left", { time: leftLabel(live.expiresAt, now) })}</span>
                </div>
                <code className="ap-lan-token">{live.token}</code>
                <div className="ap-lan-acts">
                  {/* Focus lands here once an invite is made, so this is the
                      first thing a screen reader says about it: a bare "copy"
                      named nothing. It is named for what it copies and
                      described by how long the invite has left. */}
                  <button type="button" className="ap-manage-btn" ref={copyRef} {...pressProps("copy:invite")}
                    aria-label={copied === "invite" ? t("lan.add.inviteCopied") : t("lan.add.copyInvite")}
                    aria-describedby="lan-invite-left"
                    onClick={() => void copyText(live.token, "invite")}
                    title={t("lan.add.copyInviteTitle")}>
                    {copied === "invite" ? t("lan.copied") : t("lan.copy")}
                  </button>
                  <button type="button" className="ap-manage-btn" {...pressProps("invite:withdraw")}
                    onClick={() => void invite("withdraw")}
                    title={t("lan.add.cancelTitle")}>
                    {t("lan.cancel")}
                  </button>
                </div>
                <p className="lan-warn">
                  {t("lan.add.warn")}
                </p>
              </div>
            )}
          </div>
        </section>

        <footer className="modal-foot">
          <button type="button" className="btn primary" onClick={onClose}>{t("lan.setup.done")}</button>
        </footer>
    </Dialog>,
    document.body,
  );
}

/**
 * Why an address was refused, in the terms of the thing that is wrong with it.
 *
 * One sentence for every case used to be "that is not an address and a port",
 * which is true of a missing port, of a typo, and of an IPv6 address somebody
 * wrote without brackets — three mistakes with three different corrections. The
 * shape is shown rather than described, because a person fixing a typed address
 * copies the example.
 */
export function addressFault(raw: string): string {
  const s = (raw ?? "").trim();
  if (s === "") return tNow("lan.addr.empty");
  // An unbracketed IPv6 address splits on the wrong colon, so it is refused
  // rather than dialled at whatever the last group happens to look like. The
  // message promises nothing about IPv6, because nothing here delivers it: it
  // names the two forms this deck does dial.
  if (!s.startsWith("[") && (s.match(/:/g) ?? []).length > 1) {
    return tNow("lan.addr.colons");
  }
  if (!s.includes(":")) return tNow("lan.addr.noPort", { s });
  const port = s.slice(s.lastIndexOf(":") + 1).trim();
  if (port === "") return tNow("lan.addr.missingPort");
  if (!/^\d+$/.test(port)) return tNow("lan.addr.portNum", { port });
  return tNow("lan.addr.portRange", { port });
}
