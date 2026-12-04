// Two live Claude Code processes or more on one conversation
// (session-holders.mjs): each appends to the same transcript, so their turns
// and names mix there. The pane says so where the session is named: after the
// name in its header, and on its tab in a pane that holds several. A tab is
// at most 200 wide, so there it is `compact`: the glyph and the count, "⚠ 2";
// the header beside the strip says the words for the tab on show.
//
// A mark and a word, never colour alone (DESIGN.md, States): the kit's
// warning glyph and "open in 2 terminals", in --err, since it is a fault the
// reader fixes by closing a terminal. --warn stays reserved for a session
// waiting on its reader. The whole sentence, with what to do, is the mark's
// name and its tooltip.
import { useT } from "../../i18n";
import { KitIcon } from "../kit-icons";

export default function SharedMark({ count, className, compact = false }: { count: number; className: string; compact?: boolean }) {
  const t = useT();
  const sentence = t("board.stage.shared.sentence", { count });
  return (
    <span className={className} role="img" aria-label={sentence} title={sentence}>
      <KitIcon name="warning" />
      <span aria-hidden="true">{compact ? count : t("board.stage.shared.word", { count })}</span>
    </span>
  );
}
