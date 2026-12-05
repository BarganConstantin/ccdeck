// The two menu items the Usage panel's ⓘ menu carries beside its video: copy
// the usage report, or save it as a .md file. They live in the menu the panel
// already has, so the panel's header gains no button.
//
// Feedback is in the item's own words. A press reads the report (ccusage walks
// the transcripts, which takes a moment the first time), the item says
// "Reading usage…" while it does, "Copied" when it is on the clipboard, and the
// menu goes a moment later; a failure stays in the item, where the reader is
// looking, and the menu stays open.
import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { copyUsageReport, downloadUsageReport } from "../usage-report-client";

type Phase = "idle" | "busy" | "copied" | "failed" | "uncopied";

export default function UsageReportItems({ close }: { close: () => void }) {
  const t = useT();
  const [phase, setPhase] = useState<Phase>("idle");
  const busy = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const run = async (act: () => Promise<"copied" | "uncopied" | "saved" | "unread">) => {
    // Busy is aria-disabled, never disabled: a disabled button drops the focus
    // the menu's arrows are on.
    if (busy.current) return;
    busy.current = true;
    setPhase("busy");
    const result = await act();
    busy.current = false;
    if (result === "copied" || result === "saved") {
      setPhase(result === "copied" ? "copied" : "idle");
      timer.current = window.setTimeout(close, result === "copied" ? 900 : 0);
    } else {
      setPhase(result === "unread" ? "failed" : "uncopied");
    }
  };

  const copyLabel = phase === "busy" ? t("usage.report.reading")
    : phase === "copied" ? t("usage.report.copied")
    : phase === "failed" ? t("usage.report.failed")
    : phase === "uncopied" ? t("usage.report.copyFailed")
    : t("usage.report.copy");
  return (
    <>
      <button type="button" role="menuitem" className="ap-menu-item" data-act="copy-usage-report"
        aria-disabled={phase === "busy" || undefined} title={t("usage.report.tip")}
        onClick={() => { void run(() => copyUsageReport()); }}>{copyLabel}</button>
      <button type="button" role="menuitem" className="ap-menu-item" data-act="download-usage-report"
        aria-disabled={phase === "busy" || undefined} title={t("usage.report.tip")}
        onClick={() => { void run(() => downloadUsageReport()); }}>{t("usage.report.download")}</button>
    </>
  );
}
