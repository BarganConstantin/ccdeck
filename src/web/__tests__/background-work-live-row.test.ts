// Chat's live row for a background workflow (ChatTurn.tsx LiveLine).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LiveLine } from "../components/chat/ChatTurn";
import { setLanguage } from "../i18n";
import { all, mount, one, textOf } from "./fake-react";

vi.mock("react", async () => (await import("./fake-react")).react);

beforeEach(() => setLanguage("en"));

describe("Chat's live row", () => {
  it("counts the workflow with its name and a clock, and says it once to a screen reader", () => {
    const v = mount(LiveLine, { live: { workflows: [{ id: "w1", name: "spec", since: 1_000 }] } });
    const row = one(v.tree, el => el.props["data-live"] === "workflows")!;
    expect(textOf(one(row, el => el.props.className === "chat-progress-text")!)).toBe("Waiting for 1 background workflow");
    expect(textOf(one(v.tree, el => el.props.className === "chat-sr")!)).toBe("Waiting for 1 background workflow");
    expect(all(v.tree, el => el.props["data-live"] === "background")).toHaveLength(0);
  });
  it("sits beside the agents' row, and both are spoken", () => {
    const v = mount(LiveLine, { live: { agents: [{ id: "a", label: "Explore", since: 1 }], workflows: [{ id: "w1", since: 2 }, { id: "w2", since: 3 }] } });
    expect(all(v.tree, el => el.props["data-live"] === "background")).toHaveLength(1);
    expect(textOf(one(v.tree, el => el.props.className === "chat-sr")!)).toBe("Waiting for 1 background agent. Waiting for 2 background workflows");
  });
});
