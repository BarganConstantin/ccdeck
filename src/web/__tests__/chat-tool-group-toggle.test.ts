// A tool group in Chat, live (ChatTurn.tsx ToolGroup): it stays closed while a
// call runs, and opens only when you open it; once you open or close it, it
// stays as you left it, through the calls that run after.
// CHANGED ON PURPOSE (feedback 2026-12-10): it used to open itself while a call
// ran and fold when the calls finished; people asked for running commands to
// stay closed unless they open them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToolGroup } from "../components/chat/ChatTurn";
import type { ChatTurn } from "../components/chat/chat-model";
import { setLanguage } from "../i18n";
import { mount, type Drawn } from "./fake-react";

vi.mock("react", async () => (await import("./fake-react")).react);

beforeEach(() => setLanguage("en"));
afterEach(() => setLanguage("en"));

describe("a tool group, live", () => {
  type Tool = Extract<ChatTurn, { kind: "tool" }>;
  const call = (running?: boolean): Tool => ({ kind: "tool", name: "Bash", arg: "npm test", ...(running ? { running } : {}) });

  function rig(running: boolean) {
    const view = mount(ToolGroup, { turns: [call(running)] });
    const open = () => Boolean((view.tree as Drawn).props.open);
    /** The browser's toggle event: the details as it is after the change. */
    const toggle = (now: boolean) => ((view.tree as Drawn).props.onToggle as (e: unknown) => void)({ currentTarget: { open: now } });
    const set = (on: boolean) => view.rerender({ turns: [call(on)] });
    return { view, open, toggle, set };
  }

  it("stays closed while a call runs, and after the calls finish", () => {
    const r = rig(true);
    expect(r.open()).toBe(false);
    r.set(false);
    expect(r.open()).toBe(false);
    r.set(true);
    expect(r.open()).toBe(false);
  });

  it("says Running on its closed head while a call runs", () => {
    const r = rig(true);
    expect(JSON.stringify(r.view.tree)).toContain("Running");
    r.set(false);
    expect(JSON.stringify(r.view.tree)).not.toContain("Running");
  });

  it("opens when you open it, and stays open through the next call that runs", () => {
    const r = rig(true);
    r.toggle(true);
    expect(r.open()).toBe(true);
    r.set(false);
    r.set(true);
    expect(r.open()).toBe(true);
  });

  it("stays closed once you closed it again", () => {
    const r = rig(false);
    r.toggle(true);
    expect(r.open()).toBe(true);
    r.toggle(false);
    expect(r.open()).toBe(false);
    r.set(true);
    expect(r.open()).toBe(false);
  });
});
