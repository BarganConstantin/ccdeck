// The Sessions list's scope button: "All ▾" in the header, opening a menu of
// where the list reads from — every device, this one, or one saved over SSH
// (sessions-scope.ts). On a phone it is drawn only while a device is saved; on
// a desktop it is always there, and the menu's last line (`action`) is the way
// into the Devices dialog: Add device… while none is saved, Manage devices…
// after.
//
// The menu is the deck's anchored menu (AnchoredPopover), so its keys, its
// outside press and the way focus goes back to the button are the ones every
// other menu has.
import { useRef, useState } from "react";
import AnchoredPopover from "./AnchoredPopover";
import { ChevronGlyph } from "./RailParts";
import { useT } from "../i18n";
import type { SessionsScope } from "../sessions-scope";

export const SCOPE_BUTTON_ID = "sl-scope";
const SCOPE_MENU_ID = "sl-scope-menu";

export interface ScopeItem {
  scope: SessionsScope;
  label: string;
  /** A device's state, for the dot its line at the foot of the list draws. */
  status?: string;
  tone?: string;
}

export default function SessionsScopeMenu({ current, items, onPick, action }: {
  current: SessionsScope;
  items: readonly ScopeItem[];
  onPick: (scope: SessionsScope) => void;
  /** A last line under a rule: it opens something rather than choosing a scope. */
  action?: { label: string; run: () => void };
}) {
  const t = useT();
  const [open, setOpen] = useState<"first" | "last" | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const name = items.find(i => i.scope === current)?.label ?? "";
  const close = () => { setOpen(null); button.current?.focus({ preventScroll: true }); };
  return (
    <>
      <button ref={button} type="button" id={SCOPE_BUTTON_ID} className="sl-scope"
        aria-haspopup="menu" aria-expanded={open !== null} aria-controls={open !== null ? SCOPE_MENU_ID : undefined}
        aria-label={t("board.list.scopeLabel", { scope: name })} title={t("board.list.scopeLabel", { scope: name })}
        onKeyDown={e => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          setOpen(e.key === "ArrowUp" ? "last" : "first");
        }}
        onClick={() => setOpen(open ? null : "first")}>
        <span className="sl-scope-name">{name}</span>
        <ChevronGlyph size={10} />
      </button>
      {open && (
        <AnchoredPopover anchorId={SCOPE_BUTTON_ID} id={SCOPE_MENU_ID} className="ap-pop sl-scope-pop" role="menu"
          labelledBy={SCOPE_BUTTON_ID} start={open} align="start" onClose={() => setOpen(null)}>
          {items.map(item => (
            <button key={item.scope} type="button" role="menuitemradio" aria-checked={item.scope === current}
              className="ap-menu-item sl-scope-item" data-scope={item.scope}
              onClick={() => { onPick(item.scope); close(); }}>
              {item.status && <span className="sl-scope-dot" data-status={item.status} data-tone={item.tone} aria-hidden />}
              <span className="sl-scope-label">{item.label}</span>
            </button>
          ))}
          {action && <div className="ap-menu-sep" role="separator" />}
          {action && (
            <button type="button" role="menuitem" className="ap-menu-item sl-scope-item"
              onClick={() => { close(); action.run(); }}>
              <span className="sl-scope-label">{action.label}</span>
            </button>
          )}
        </AnchoredPopover>
      )}
    </>
  );
}
