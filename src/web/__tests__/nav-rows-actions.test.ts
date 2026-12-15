// What pressing the lower navigation rows still does (fake-react, no DOM).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async () => (await import("./fake-react")).react);

const { mount, one } = await import("./fake-react");
const { default: LanEntryRow } = await import("../components/LanEntryRow");
const { default: AutoSwitchPolicy } = await import("../components/AutoSwitchPolicy");
import type { AutoStatus } from "../claude-accounts";

type El = import("./fake-react").Drawn;
const noop = () => {};

beforeEach(() => {
  vi.stubGlobal("window", { setTimeout: () => 1, clearTimeout: noop });
});

describe("Local network's row", () => {
  it("drops the peek and opens the section when pressed", () => {
    const calls: string[] = [];
    const view = mount(LanEntryRow as never, {
      entry: { text: "On", tone: "ok", live: false }, rows: [], onOpen: () => calls.push("open"),
      peek: false, openPeek: noop, shutPeek: noop, holdPeek: noop, dropPeek: () => calls.push("drop"),
    } as never);
    const row = one(view.tree, el => el.type === "button" && el.props.id === "ap-lan-entry")!;
    (row.props.onClick as () => void)();
    expect(calls).toEqual(["drop", "open"]);
  });
});

describe("Auto-switch's row", () => {
  const auto: AutoStatus = {
    ok: true, enabled: false, external: false, lastTick: null,
    settings: { "autoswitch.threshold": { value: "90", isDefault: false } }, choice: { next: "room", home: null },
  };
  it("opens its settings dialog from the row's button and leaves the switch to itself", () => {
    const posts: unknown[] = [];
    const view = mount(AutoSwitchPolicy as never, {
      auto, threshold: "90", thresholdPick: "90", thresholdCtl: { sends: false, label: "save", done: "saved", swaps: false, title: "" },
      thresholdSaved: false, thresholdRef: null, thresholdSaveRef: null, thresholdFieldRef: null, thresholdCustom: false,
      thresholdRefusal: null, proposeThreshold: noop, typeThreshold: noop, cancelThreshold: noop, leaveThreshold: noop,
      doThreshold: noop, pressProps: () => ({}), post: async (b: unknown) => { posts.push(b); return null; },
      settingPost: async () => null, settingFailure: null, clearSettingFailure: noop, load: async () => {}, boundaryId: "ap-scroll",
    } as never);
    const opener = () => one(view.tree, el => el.type === "button" && el.props["aria-haspopup"] === "dialog")!;
    expect(opener().props["aria-expanded"]).toBe(false);
    (opener().props.onClick as () => void)();
    expect(opener().props["aria-expanded"]).toBe(true);
    expect(posts).toEqual([]);
    expect(one(view.tree, (el: El) => el.props?.role === "dialog")).not.toBeNull();
  });
});
