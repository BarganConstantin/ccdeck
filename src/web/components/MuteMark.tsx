// The small bell-with-slash beside a session's name where its notifications are
// muted (muted-sessions.ts): on the card, the rail row and the pane header. It
// draws nothing for a session that is not muted, and it is a mark and a word —
// the sentence is its name and its tooltip — never colour alone.
import { useT } from "../i18n";
import { useMuted } from "../muted-sessions";
import { KitIcon } from "./kit-icons";

export default function MuteMark({ sessionId, className = "mute-mark" }: { sessionId: string | null | undefined; className?: string }) {
  const t = useT();
  const muted = useMuted(sessionId);
  if (!muted) return null;
  const said = t("board.mute.marked");
  return <span className={className} role="img" aria-label={said} title={said}><KitIcon name="bell-off" /></span>;
}
