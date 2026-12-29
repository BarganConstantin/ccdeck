// The question before a permission mode restart (CCD-43), in the deck's S
// dialog, the shell Clear and the older-hosts review wear (styles/dialogs.css
// `.clear-confirm`): Cancel first and focused, the answer after it.
//
//   - Skip permission checks: New session's own words, its name as the title
//     and its hint as the sentence, and a danger button. Asked every time, and
//     with no "don't ask again": nothing here is remembered.
//   - A session that is working, waiting or not known: that the session
//     restarts, and the answer is a plain Restart.
//   - Both at once is this one dialog, with both sentences.
import { useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { CONFIRM_LAYER } from "../../modal-dismiss";
import { useT } from "../../i18n";
import type { PermissionAsk as Ask } from "../../permission-mode";
import { Dialog, DialogClose } from "../Dialog";
import { useModalDismiss, useScrimDismiss } from "../use-modal-dismiss";
import { SKIP_PERMISSIONS_HINT_MSG, SKIP_PERMISSIONS_MSG } from "./NewSessionPopover";
import { PERMISSION_NAME_MSG } from "./PermissionMenu";

/** What the dialog says and the two answers it takes, apart from the shell it
 *  is drawn in, so the words are read as they are. */
export function PermissionAsk({ ask, cancelRef, onConfirm, onCancel }: {
  ask: Ask; cancelRef?: RefObject<HTMLButtonElement>; onConfirm(): void; onCancel(): void;
}) {
  const t = useT();
  return (
    <>
      <header className="modal-head">
        <div className="modal-title">
          <span id="permission-confirm-title" className="modal-tool-name">{t(ask.skip ? SKIP_PERMISSIONS_MSG : PERMISSION_NAME_MSG)}</span>
        </div>
        <div className="modal-actions">
          <DialogClose onClick={onCancel} label={t("board.clear.cancelEsc")} />
        </div>
      </header>
      <section className="modal-body">
        {ask.skip && <p data-ask="skip">{t(SKIP_PERMISSIONS_HINT_MSG)}</p>}
        {ask.busy && <p data-ask="restart">{t("board.stage.permission.restartAsk")}</p>}
      </section>
      <footer className="modal-foot">
        <button type="button" ref={cancelRef} className="btn" onClick={onCancel}>{t("board.clear.cancel")}</button>
        <button type="button" className={ask.skip ? "btn danger" : "btn primary"} data-confirm="" onClick={onConfirm}>
          {t(ask.skip ? SKIP_PERMISSIONS_MSG : "board.stage.permission.restart")}
        </button>
      </footer>
    </>
  );
}

export default function PermissionConfirm({ ask, onConfirm, onCancel }: { ask: Ask; onConfirm(): void; onCancel(): void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useModalDismiss(onCancel, { focusRef: cancelRef, layer: CONFIRM_LAYER });
  const scrimPress = useScrimDismiss(onCancel);
  return createPortal(
    <Dialog scrim={scrimPress} dialogRef={dialogRef} className="clear-confirm permission-confirm" labelledBy="permission-confirm-title">
      <PermissionAsk ask={ask} cancelRef={cancelRef} onConfirm={onConfirm} onCancel={onCancel} />
    </Dialog>,
    document.body,
  );
}
