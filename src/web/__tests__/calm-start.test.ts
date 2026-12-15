// The calm start (desktop feedback: three ccdecks at once): the board's
// invitation is never said by a pane that already has its session, and a page
// that has not connected yet shows a loader, not "Server unreachable", for its
// first few seconds.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { all, mount, textOf } from "./fake-react";
import StageBody, { StateCard, type StageBodyProps } from "../components/terminal/StageBody";
import type { StagePhase } from "../components/terminal/stage-model";
import { EmptyHero, UNREACHABLE_GRACE_MS, useBootGrace } from "../components/EmptyHero";
import { WaitingLoader } from "../components/Loader";
import { en } from "../i18n/en";
import { resetLanguageForTest } from "../i18n";

vi.mock("react", async () => (await import("./fake-react")).react);

const bodyProps = (phase: StagePhase, hasSession: boolean): StageBodyProps => ({
  hostRef: { current: null }, phase, hasSession,
  onAdopt: vi.fn(), onNotNow: vi.fn(), onRetry: vi.fn(), onNewSession: vi.fn(),
});

beforeEach(() => { resetLanguageForTest(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("a pane that has its session but no controller phase yet", () => {
  const empty: StagePhase = { kind: "empty" };

  it("never says the board's invitation", () => {
    const card = mount(StateCard, bodyProps(empty, true));
    expect(textOf(card.tree)).not.toContain(en["board.stage.emptyBoard"]);
    const body = mount(StageBody, bodyProps(empty, true));
    const cards = all(body.tree, el => el.type === StateCard);
    expect(cards).toHaveLength(0);
  });

  it("waits 150 ms in silence, then draws the attaching card", () => {
    const body = mount(StageBody, bodyProps(empty, true));
    vi.advanceTimersByTime(149);
    expect(all(body.tree, el => el.type === StateCard)).toHaveLength(0);
    vi.advanceTimersByTime(2);
    const cards = all(body.tree, el => el.type === StateCard);
    expect(cards).toHaveLength(1);
    expect((cards[0].props as unknown as StageBodyProps).phase).toEqual({ kind: "attaching", reconnect: false });
  });

  it("still invites on a genuinely empty stage", () => {
    const card = mount(StateCard, bodyProps(empty, false));
    expect(textOf(card.tree)).toContain(en["board.stage.emptyBoard"]);
    const body = mount(StageBody, bodyProps(empty, false));
    const cards = all(body.tree, el => el.type === StateCard);
    expect(cards).toHaveLength(1);
    expect((cards[0].props as unknown as StageBodyProps).phase).toEqual(empty);
  });
});

describe("the empty hero before the first connection", () => {
  const hero = (live: boolean, everConnected: boolean, booting: boolean) => EmptyHero({
    live, everConnected, booting, providers: { claude: true, codex: false } as never, workspace: null, onTour: vi.fn(),
  });

  it("shows a loader, not Server unreachable, while booting", () => {
    const tree = hero(false, false, true);
    expect(textOf(tree)).not.toContain(en["board.hero.unreachable"]);
    expect(all(tree, el => el.type === WaitingLoader)).toHaveLength(1);
  });

  it("says Server unreachable once the grace has passed", () => {
    const tree = hero(false, false, false);
    expect(textOf(tree)).toContain(en["board.hero.unreachable"]);
    expect(all(tree, el => el.type === WaitingLoader)).toHaveLength(0);
  });

  it("says disconnected at once for a page that had connected", () => {
    const tree = hero(false, true, true);
    expect(textOf(tree)).toContain(en["board.hero.disconnected"]);
    expect(all(tree, el => el.type === WaitingLoader)).toHaveLength(0);
  });

  it("the grace hook is true at first and false after the grace", () => {
    const view = mount(useBootGrace as unknown as (p: object) => unknown, {});
    expect(view.tree).toBe(true);
    vi.advanceTimersByTime(UNREACHABLE_GRACE_MS + 1);
    expect(view.tree).toBe(false);
  });
});
