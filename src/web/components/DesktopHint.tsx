// The line in What's new that says ccdeck also exists as a desktop app, shown
// once to somebody running the npm package (desktop-hint.ts). `due` is the
// deck's answer; the line stays on screen for as long as this dialog is open
// even though the deck is told, at the moment it is drawn, never to say it again.
import { useEffect, useState } from "react";
import { useT } from "../i18n";
import { noteFeature } from "../feature-use";
import { isDetachedWindow } from "../window-role";
import { ExternalLinkGlyph } from "./action-glyphs";

export const DESKTOP_APP_URL = "https://ccdeck.dev/#download";

interface Props {
  due: boolean;
  /** The line was shown, opened or dismissed: the deck must not offer it again. */
  onSeen: () => void;
}

export default function DesktopHint({ due, onSeen }: Props) {
  const t = useT();
  const [state, setState] = useState<"idle" | "shown" | "gone">("idle");
  const eligible = due && !isDetachedWindow();
  useEffect(() => {
    if (!eligible || state !== "idle") return;
    setState("shown");
    noteFeature("desktop-hint");
    onSeen();
  }, [eligible, state]);
  if (state !== "shown") return null;
  return <p className="rn-desktop-hint">
    <span>{t("shell.notes.desktopLine")} </span>
    <a href={DESKTOP_APP_URL} target="_blank" rel="noopener noreferrer" aria-label={t("shell.notes.desktopLinkLabel")}
      onClick={() => { noteFeature("desktop-hint-open"); onSeen(); }}>{t("shell.notes.desktopLink")} <ExternalLinkGlyph /></a>
    <button type="button" className="glyph-btn rn-desktop-hide" aria-label={t("shell.notes.desktopHide")} title={t("shell.notes.desktopHide")}
      onClick={() => { noteFeature("desktop-hint-dismiss"); onSeen(); setState("gone"); }}>×</button>
  </p>;
}
