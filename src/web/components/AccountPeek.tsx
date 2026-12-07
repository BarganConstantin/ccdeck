// The card beside a SHUT account row: what opening the row would show.
//
// The row already draws its bars shut; what an open row adds is the reading's
// age, the saved resets, what the organization sends — and, for a login that
// cannot be read, the bars themselves. Hovering a row to see them cost a press
// and a press back per account, which is the thing this card removes.
//
// IT IS LanPeek's CARD, NOT A NEW ONE: the same `.ap-peek` shell, placed by
// placeBeside against the row, portalled out of the panel that clips its own
// overflow, held open while the pointer is on it and shut on the row's grace
// (account-peek.ts). It renders the pieces the open row renders — LaneBar,
// ResetLines, AccountDetail, from AccountRow.tsx — so the two cannot drift.
//
// READ-ONLY, as LanPeek is: not one control in it, nothing to tab to, no
// focus taken. Press the row and the same facts are inline, with the controls.
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n";
import { type Account } from "../claude-accounts";
import { KitIcon } from "./kit-icons";
import { placeBeside } from "../popover-place";
import { AccountDetail, LaneBar, ResetLines, accountFacts, stateWords, type RowLan, type RowVoice } from "./AccountRow";

export default function AccountPeek({ anchorId, id, a, nowSec, voice, lan, rotating, onHold, onLet }: {
  anchorId: string;
  id: string;
  a: Account;
  nowSec: number;
  voice?: RowVoice;
  lan?: RowLan;
  rotating?: boolean;
  /** The pointer is here: cancel whatever the row scheduled. */
  onHold: () => void;
  /** The pointer left the card: shut it, on the same grace as the row's. */
  onLet: () => void;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const f = accountFacts(a, nowSec, t, { voice, lan, rotating });
  const name = a.alias ?? a.email ?? t("accounts.accountNLower", { n: a.num });
  const words = stateWords(f, t);

  const place = useCallback(() => {
    const el = ref.current;
    const anchor = document.getElementById(anchorId);
    if (!el || !anchor) return;
    // Measured at its natural height, as LanPeek's card is and for its reason.
    el.style.maxHeight = "";
    const p = placeBeside(anchor.getBoundingClientRect(), { width: el.offsetWidth, height: el.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight });
    el.style.top = `${p.top}px`;
    el.style.left = `${p.left}px`;
    el.style.maxHeight = p.maxHeight == null ? "" : `${p.maxHeight}px`;
    el.dataset.side = p.side;
  }, [anchorId]);
  // Before paint, every render: the roster re-polls and a line arriving makes
  // the card taller than the window's margin allows.
  useLayoutEffect(() => { place(); });
  useEffect(() => {
    // Capture: the panel's own scroll does not bubble to window.
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [place]);

  return createPortal(
    <div ref={ref} id={id} className="ap-peek ap-acct-peek" role="tooltip"
      data-frozen={f.frozen ? "" : undefined} onPointerEnter={onHold} onPointerLeave={onLet}>
      <p className="ap-acct-peek-name" title={name}>{name}</p>
      {words && f.state && (
        <p className="ap-issue-line" data-tone={f.state.tone}>
          <KitIcon name={f.state.glyph} className="ap-state-glyph" />
          <span className="ap-issue-text">{words}</span>
        </p>
      )}
      {a.lanes.length > 0 && (
        <div className="ap-lanes">
          {a.lanes.map(l => <LaneBar key={l.id} lane={l} nowSec={nowSec} readAt={a.fetchedAt} frozen={f.frozen} />)}
        </div>
      )}
      {f.noReading && <p className="ap-quota"><span className="ap-q-reset">{voice?.waiting ?? voice?.noReading ?? t("accounts.row.noUsageLower")}</span></p>}
      <ResetLines a={a} f={f} />
      <AccountDetail a={a} nowSec={nowSec} f={f} voice={voice} />
    </div>,
    document.body,
  );
}
