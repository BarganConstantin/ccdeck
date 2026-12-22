// The notice that Claude Code's hooks are turned off, so no session shows its
// state. DeckBanner.tsx decides when the strip shows it; the dismissal is
// use-hooks-off-notice's. Says where to change it, or whom to ask.
import { useT } from "../i18n";
import { sentences } from "../banner-sentences";
import type { HooksOff, HooksOffNotice } from "../use-hooks-off-notice";
import BannerMark from "./BannerMark";
import { KitIcon } from "./kit-icons";

export default function HooksOffBanner({ hooksOff, dismissHooksOff }: {
  hooksOff: HooksOff;
  dismissHooksOff: HooksOffNotice["dismissHooksOff"];
}) {
  const t = useT();
  const fix = hooksOff.where === "user"
    ? t("shell.banner.hooksOff.user", { file: hooksOff.file })
    : t("shell.banner.hooksOff.org");
  return (
    <div className="ver-banner" role="status">
      <BannerMark glyph="info" tone="info" />
      <strong>{sentences(t("shell.banner.hooksOff"), fix)}</strong>
      <button type="button" aria-label={t("shell.dismiss")} className="ver-close" onClick={dismissHooksOff}><KitIcon name="close" /></button>
    </div>
  );
}
