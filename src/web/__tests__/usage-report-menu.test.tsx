// The Usage panel's ⓘ menu carries two more items beside the video: copy the
// usage report, and save it as a .md file. The panel's header gains no button.
//
// Pinned: they are in the menu the panel already has, after the video; a press
// reads the report from the deck and says what happened in the item's own
// words; a busy press is not a second request; a failure leaves the menu open
// and says so; and the file is named for the day.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { all, flush, mount, one, textOf } from "./fake-react";
vi.mock("react", async () => (await import("./fake-react")).react);
const copied: string[] = [];
let copyAnswer = true;
vi.mock("../copy-text", () => ({ copyText: async (text: string) => { copied.push(text); return copyAnswer; } }));
const { default: PanelInfo } = await import("../components/PanelInfo");
const { default: UsageReportItems } = await import("../components/UsageReportItems");
const { readUsageReport, reportFileName, REPORT_DAYS } = await import("../usage-report-client");

const MARKDOWN = "# ccdeck usage report\n\n## Totals\n";
const timers: Array<{ run: () => void; ms: number }> = [];
const requests: string[] = [];
let answer: unknown = { ok: true, markdown: MARKDOWN };
const saved: Array<{ href: string; download: string; clicked: boolean }> = [];
let lastBlob: Blob | undefined;

beforeEach(() => {
  copied.length = 0; requests.length = 0; timers.length = 0; saved.length = 0;
  copyAnswer = true;
  answer = { ok: true, markdown: MARKDOWN };
  vi.stubGlobal("fetch", async (url: string) => { requests.push(url); return { json: async () => answer }; });
  vi.stubGlobal("window", {
    requestAnimationFrame: (run: () => void) => { run(); return 1; },
    setTimeout: (run: () => void, ms: number) => { timers.push({ run, ms }); return timers.length; },
    clearTimeout: () => {},
  });
  vi.stubGlobal("document", {
    getElementById: () => null,
    body: { appendChild: () => {} },
    createElement: () => {
      const a = { href: "", download: "", rel: "", clicked: false, click() { this.clicked = true; }, remove() {} };
      saved.push(a);
      return a;
    },
  });
  lastBlob = undefined;
  vi.stubGlobal("URL", { createObjectURL: (b: Blob) => { lastBlob = b; return "blob:fake"; }, revokeObjectURL: () => {} });
});
afterEach(() => vi.unstubAllGlobals());

const items = (tree: unknown) => all(tree, e => e.props?.role === "menuitem");
const act = (tree: unknown, name: string) => one(tree, e => e.props?.["data-act"] === name)!;
const press = async (tree: unknown, name: string) => { (act(tree, name).props.onClick as () => void)(); await flush(); };

it("is in the panel's ⓘ menu after the video, and the header gets no other control", () => {
  const close = vi.fn();
  const view = mount(PanelInfo, { film: "usage", panel: "Usage", items: (shut: () => void) => <UsageReportItems close={shut} /> });
  const button = one(view.tree, e => e.type === "button" && String(e.props.className).includes("panel-info"))!;
  expect(one(view.tree, e => e.props?.role === "menuitem")).toBeNull();
  (button.props.onClick as () => void)();
  // The film link, then the two the report adds. The items are a component of
  // their own, which this React does not draw: they are checked below.
  const drawn = items(view.tree);
  expect(drawn).toHaveLength(1);
  expect(drawn[0].type).toBe("a");
  const items2 = mount(UsageReportItems, { close });
  expect(items(items2.tree).map(textOf)).toEqual(["Copy usage report", "Download .md"]);
  expect(items(items2.tree).every(e => e.props.role === "menuitem" && e.type === "button")).toBe(true);
  view.unmount(); items2.unmount();
});

it("copies the week's Markdown, says Copied, and lets the menu go a moment later", async () => {
  const close = vi.fn();
  const view = mount(UsageReportItems, { close });
  await press(view.tree, "copy-usage-report");
  expect(requests).toEqual([`/api/usage-report?days=${REPORT_DAYS}`]);
  expect(REPORT_DAYS).toBe(7);
  expect(copied).toEqual([MARKDOWN]);
  expect(textOf(act(view.tree, "copy-usage-report"))).toBe("Copied");
  expect(close).not.toHaveBeenCalled();
  expect(timers).toHaveLength(1);
  timers[0].run();
  expect(close).toHaveBeenCalledTimes(1);
  view.unmount();
});

it("says it is reading while the deck works, and a second press is not a second read", async () => {
  let release: (v: unknown) => void = () => {};
  vi.stubGlobal("fetch", (url: string) => { requests.push(url); return new Promise(r => { release = r; }); });
  const view = mount(UsageReportItems, { close: vi.fn() });
  (act(view.tree, "copy-usage-report").props.onClick as () => void)();
  expect(textOf(act(view.tree, "copy-usage-report"))).toBe("Reading usage…");
  // Busy is aria-disabled, never disabled: the menu's focus stays where it is.
  expect(act(view.tree, "copy-usage-report").props["aria-disabled"]).toBe(true);
  expect(act(view.tree, "copy-usage-report").props.disabled).toBeUndefined();
  (act(view.tree, "download-usage-report").props.onClick as () => void)();
  (act(view.tree, "copy-usage-report").props.onClick as () => void)();
  expect(requests).toHaveLength(1);
  release({ json: async () => answer });
  await flush();
  expect(copied).toEqual([MARKDOWN]);
  view.unmount();
});

it("says so, and stays open, when the usage could not be read", async () => {
  answer = { ok: false, reason: "no_install", error: "ccusage is not installed" };
  const close = vi.fn();
  const view = mount(UsageReportItems, { close });
  await press(view.tree, "copy-usage-report");
  expect(textOf(act(view.tree, "copy-usage-report"))).toBe("Couldn't read usage");
  expect(act(view.tree, "copy-usage-report").props["aria-disabled"]).toBeUndefined();
  expect(copied).toEqual([]);
  expect(timers).toEqual([]);
  expect(close).not.toHaveBeenCalled();
  // A deck that does not answer at all reads the same.
  vi.stubGlobal("fetch", async () => { throw new Error("offline"); });
  await press(view.tree, "download-usage-report");
  expect(saved).toEqual([]);
  view.unmount();
});

it("says so when the clipboard refused, rather than Copied", async () => {
  copyAnswer = false;
  const close = vi.fn();
  const view = mount(UsageReportItems, { close });
  await press(view.tree, "copy-usage-report");
  expect(textOf(act(view.tree, "copy-usage-report"))).toBe("Couldn't copy");
  expect(close).not.toHaveBeenCalled();
  view.unmount();
});

it("saves the Markdown as a file named for the day, and closes", async () => {
  const close = vi.fn();
  const view = mount(UsageReportItems, { close });
  await press(view.tree, "download-usage-report");
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ href: "blob:fake", clicked: true });
  expect(saved[0].download).toMatch(/^ccdeck-usage-\d{4}-\d{2}-\d{2}\.md$/);
  const blob = lastBlob!;
  expect(blob.type).toBe("text/markdown;charset=utf-8");
  expect(await blob.text()).toBe(MARKDOWN);
  timers.find(t => t.ms === 0)!.run();
  expect(close).toHaveBeenCalledTimes(1);
  view.unmount();
});

it("names the file for the local calendar day and reads nothing from a malformed answer", async () => {
  expect(reportFileName(new Date(2026, 11, 5, 23, 59))).toBe("ccdeck-usage-2026-12-05.md");
  expect(reportFileName(new Date(2026, 0, 9))).toBe("ccdeck-usage-2026-01-09.md");
  for (const bad of [null, {}, { ok: true }, { ok: true, markdown: "" }, { ok: false, markdown: "x" }, { ok: true, markdown: 5 }]) {
    answer = bad;
    expect(await readUsageReport(), JSON.stringify(bad)).toEqual({ ok: false });
  }
  answer = { ok: true, markdown: MARKDOWN };
  expect(await readUsageReport(30)).toEqual({ ok: true, markdown: MARKDOWN });
  expect(requests.at(-1)).toBe("/api/usage-report?days=30");
});
