// The Usage panel's report, as the page asks for it: read from the deck
// (/api/usage-report builds the Markdown, usage-report.mjs says what is in it),
// then copied or saved. Kept out of the menu component so the steps — what the
// request asks, what a failure reads as, what the file is called — are
// functions the suite can call.
import { copyText } from "./copy-text";

/** The report's window, in days. The menu offers one: the week, which is what
 *  somebody asking "where did the tokens go" means by recent. */
export const REPORT_DAYS = 7;

export type ReportRead = { ok: true; markdown: string } | { ok: false };

/** The Markdown for the last `days` days, or `{ ok: false }` when the deck or
 *  ccusage did not answer — never a report with nothing in it. */
export async function readUsageReport(days = REPORT_DAYS, fetcher: typeof fetch = fetch): Promise<ReportRead> {
  try {
    const res = await fetcher(`/api/usage-report?days=${days}`);
    const body = await res.json() as { ok?: unknown; markdown?: unknown };
    return body?.ok === true && typeof body.markdown === "string" && body.markdown
      ? { ok: true, markdown: body.markdown }
      : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** `ccdeck-usage-2026-12-05.md`, the local calendar date. */
export function reportFileName(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `ccdeck-usage-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}.md`;
}

/** Hand the Markdown to the browser as a file. */
export function saveMarkdown(markdown: string, name: string): void {
  const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Read the report and put it on the clipboard. */
export async function copyUsageReport(days = REPORT_DAYS): Promise<"copied" | "unread" | "uncopied"> {
  const got = await readUsageReport(days);
  if (!got.ok) return "unread";
  return (await copyText(got.markdown)) ? "copied" : "uncopied";
}

/** Read the report and save it as a file. */
export async function downloadUsageReport(days = REPORT_DAYS): Promise<"saved" | "unread"> {
  const got = await readUsageReport(days);
  if (!got.ok) return "unread";
  saveMarkdown(got.markdown, reportFileName());
  return "saved";
}
