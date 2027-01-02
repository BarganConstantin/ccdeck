// CCD-65: the pane's ⋯ read as one long list of words, and someone who found
// it "functionally very good" did not know half of what it held. Its rows now
// stand in groups, a line between each two: what the pane shows (text size,
// zoom, redraw), the session (rename, mute, always deliver, type into it), the
// Claude's permission mode, and where the pane goes (move to a window, close).
// Each row leads with an icon from the kit, the ones the rest of the deck draws
// for the same thing, in one column, so the words line up under each other.
// No row is added, none is taken away, and every row still says what it did.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MenuIcon, PaneMore, TextSizeRow, menuLabel, CLOSE_LABEL_MSG } from "../components/terminal/StageHeader";
import PermissionMenuRows from "../components/terminal/PermissionMenu";
import ChatMenuRows, { type ChatMenuView } from "../components/terminal/ChatMenu";
import { KitIcon } from "../components/kit-icons";
import { RenameGlyph } from "../components/SessionNameField";
import { en } from "../i18n/en";
import { all, mount, one, textOf, type Drawn } from "./fake-react";

vi.mock("react", async () => (await import("./fake-react")).react);

const source = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

beforeEach(() => {
  vi.stubGlobal("document", { getElementById: () => null });
  vi.stubGlobal("window", {
    requestAnimationFrame: (run: () => void) => { run(); return 0; },
    localStorage: { getItem: () => null, setItem: () => {} },
    dispatchEvent: () => true,
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

type Item = { id: string; label: string; run(): void; always?: true; title?: string };

// The rows a Workspace pane of a Claude the deck started passes, in the order
// StageHeader builds them.
const paneItems = (): Item[] => [
  { id: "rename", label: en["board.rename.action"], run: vi.fn() },
  { id: "mute", label: "Mute notifications", run: vi.fn() },
  { id: "always-deliver", label: "Always deliver for this session", run: vi.fn() },
  { id: "keys", label: en["board.stage.typeInto"], run: vi.fn() },
  { id: "expand", label: "Zoom", run: vi.fn(), always: true },
  { id: "redraw", label: en["board.stage.redraw"], run: vi.fn(), always: true },
  { id: "close", label: en[CLOSE_LABEL_MSG], run: vi.fn() },
];

type Props = Parameters<typeof PaneMore>[0];

function open(props: Props) {
  const m = mount(PaneMore, props);
  const more = one(m.tree, el => el.props["aria-haspopup"] === "menu")!;
  (more.props.onClick as () => void)();
  const menu = one(m.tree, el => el.props.role === "menu")!;
  return { m, menu };
}

// The menu's pieces in the order drawn: a group drawn by a component of its
// own by that component's name, a row by its id, a line as "|".
function pieces(menu: Drawn): string[] {
  return all(menu, el => el.props.role === "separator" || el.type === TextSizeRow || el.type === PermissionMenuRows
    || el.type === ChatMenuRows || (el.type === "button" && el.props.role === "menuitem"))
    .map(el => el.props.role === "separator" ? "|"
      : el.type === TextSizeRow ? "size"
        : el.type === PermissionMenuRows ? "permission"
          : el.type === ChatMenuRows ? "chat"
            : String(el.props["data-row"]));
}

// The icon a row leads with: the kit icon's name, or "rename" for the pencil.
// A row of the pane's own draws it through MenuIcon, a component the harness
// does not render, so its name is read off the element.
function iconOf(row: Drawn): string | null {
  const drawn = one(row, el => el.type === MenuIcon);
  if (drawn) return (drawn.props.name as string | undefined) ?? null;
  const box = one(row, el => typeof el.props.className === "string" && el.props.className.split(" ").includes("ap-menu-ico"));
  if (!box) return null;
  expect(box.props["aria-hidden"]).toBe("true");
  const glyph = one(box, el => el.type === KitIcon || el.type === RenameGlyph);
  if (!glyph) return null;
  return glyph.type === RenameGlyph ? "rename" : String(glyph.props.name);
}

const ROW_ICON: Record<string, string> = {
  rename: "rename", mute: "bell-off", "always-deliver": "feedback", keys: "keyboard",
  expand: "zoom", redraw: "changed", "text-larger": "plus", "text-smaller": "minus",
  "move-window": "external", close: "close", "end-terminal": "restart",
};

describe("the pane's ⋯ in groups (CCD-65)", () => {
  it("shows the view, the session, the permission mode and the window as groups, a line between each two", () => {
    const { menu } = open({
      items: paneItems(), compact: true, pane: true,
      size: { step: 1, onStep: vi.fn() },
      permission: { current: "default", choose: vi.fn() },
      move: { label: en["board.stage.moveWindow"], run: vi.fn() },
    });
    expect(pieces(menu)).toEqual([
      "size", "expand", "redraw", "|",
      "rename", "mute", "always-deliver", "keys", "|",
      "permission", "|",
      "move-window", "close",
    ]);
  });

  it("leads Chat's rows with them, a line after, and draws no line at an end or two in a row", () => {
    const chat: ChatMenuView = { term: vi.fn(), details: [] };
    const { menu } = open({ items: paneItems(), compact: true, pane: true, chat, size: { step: 1, onStep: vi.fn() } });
    const got = pieces(menu);
    expect(got[0]).toBe("chat");
    expect(got[1]).toBe("|");
    expect(got.at(-1)).not.toBe("|");
    expect(got.join(" ")).not.toContain("| |");
  });

  it("a plain terminal on a phone keeps its groups with nothing empty between them", () => {
    const { menu } = open({
      items: [
        { id: "keys", label: en["board.stage.typeInto"], run: vi.fn() },
        { id: "expand", label: "Full screen", run: vi.fn() },
        { id: "close", label: en[CLOSE_LABEL_MSG], run: vi.fn() },
      ],
      compact: true,
      end: { label: en["board.stage.shell.end"], run: vi.fn() },
    });
    expect(pieces(menu)).toEqual(["expand", "|", "keys", "|", "close", "end-terminal"]);
  });

  it("leads every row with its icon, and the row still reads as its words", () => {
    const items = paneItems();
    const { menu } = open({ items, compact: true, pane: true, move: { label: en["board.stage.moveWindow"], run: vi.fn() } });
    const rows = all(menu, el => el.type === "button" && el.props.role === "menuitem");
    expect(rows.map(r => r.props["data-row"])).toEqual(["expand", "redraw", "rename", "mute", "always-deliver", "keys", "move-window", "close"]);
    for (const row of rows) {
      const id = String(row.props["data-row"]);
      expect(iconOf(row), id).toBe(ROW_ICON[id]);
      const item = items.find(x => x.id === id);
      expect(textOf(row)).toBe(item ? menuLabel(item) : en["board.stage.moveWindow"]);
    }
  });

  it("the phone's text size rows and End terminal have theirs too", () => {
    const { menu } = open({
      items: [
        { id: "text-larger", label: en["board.stage.textLarger"], run: vi.fn() },
        { id: "text-smaller", label: en["board.stage.textSmaller"], run: vi.fn() },
        { id: "close", label: en[CLOSE_LABEL_MSG], run: vi.fn() },
      ],
      compact: true,
      end: { label: en["board.stage.shell.end"], run: vi.fn() },
    });
    for (const row of all(menu, el => el.type === "button" && el.props.role === "menuitem")) {
      const id = String(row.props["data-row"]);
      expect(iconOf(row), id).toBe(ROW_ICON[id]);
    }
  });

  it("the text size row leads with the kit's text size icon, before its name", () => {
    const m = mount(TextSizeRow, { size: { step: 1, onStep: vi.fn() } });
    const group = one(m.tree, el => el.props.role === "group")!;
    const kids = ([] as unknown[]).concat(group.props.children).filter(Boolean) as Drawn[];
    expect(iconOf({ type: "div", props: { children: kids[0] } } as Drawn)).toBe("text-size");
    expect(String(kids[1].props.className)).toContain("ts-more-size-name");
  });

  it("the permission mode's name leads with the lock, and its five choices stay the menu's own rows", () => {
    const m = mount(PermissionMenuRows, { view: { current: "plan", choose: vi.fn() }, pick: (run: () => void) => run() });
    const name = one(m.tree, el => typeof el.props.className === "string" && el.props.className.includes("ts-perm-name"))!;
    expect(iconOf(name)).toBe("lock");
    const choices = all(m.tree, el => el.props.role === "menuitemradio");
    expect(choices).toHaveLength(5);
    // No icon of their own: the column stays empty, so the words line up.
    for (const c of choices) {
      expect(iconOf(c)).toBeNull();
      expect(one(c, el => el.props.className === "ap-menu-ico")).not.toBeNull();
    }
  });

  it("Session details' figures keep the icon column empty, so they start under the word", () => {
    const m = mount(ChatMenuRows, { view: { term: vi.fn(), details: ["25% context"] }, pick: (run: () => void) => run() });
    const fold = one(m.tree, el => el.props["data-act"] === "details")!;
    (fold.props.onClick as () => void)();
    const rows = all(m.tree, el => typeof el.props.className === "string" && el.props.className.includes("ts-act-detail"));
    expect(rows).toHaveLength(1);
    expect(one(rows[0], el => el.props.className === "ap-menu-ico")).not.toBeNull();
    expect(textOf(rows[0])).toBe("25% context");
  });

  it("Chat's rows lead with theirs: Compact, Copy last reply, Show on Board, Show Term", () => {
    const m = mount(ChatMenuRows, {
      view: { term: vi.fn(), details: [], compact: { blocked: null, run: vi.fn() }, copy: vi.fn(), board: vi.fn() },
      pick: (run: () => void) => run(),
    });
    const icons = all(m.tree, el => el.props.role === "menuitem").map(r => [r.props["data-act"], iconOf(r)]);
    expect(icons).toEqual([["compact", "context"], ["copy", "copy"], ["board", "board"], ["term", "terminal"]]);
  });

  it("draws the icons in one muted column the words line up after, and the menu wide enough for them", () => {
    const css = source("../styles/terminal-stage.css");
    const rule = css.match(/^\.ap-menu-ico \{[^}]*\}/m)?.[0] ?? "";
    expect(rule).toContain("width: 14px");
    expect(rule).toContain("color: var(--muted)");
    expect(rule).toContain("flex: none");
    // The choices under the permission mode's name, and the figures under
    // Session details, line up by an empty icon column, not a padding of
    // their own (spacing-ladder-887: every padding is a step on the ladder).
    expect(css).not.toMatch(/\.ts-perm-row \{[^}]*padding-left/);
    expect(css).not.toMatch(/\.ts-act-detail \{[^}]*padding-left/);
    // Each choice as wide as the menu, so its fill and the check reach its end.
    expect(css).toMatch(/\.ts-perm-row \{[^}]*width: 100%/);
    expect(css).toMatch(/\.ap-pop\.ts-more-pop \{[^}]*width: 256px/);
    expect(source("../components/terminal/StageHeader.tsx")).toContain("ts-more-pop");
  });
});
