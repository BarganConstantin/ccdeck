// The first steps a new reader meets, said plainly: the sign-in primer in one
// short line, the empty Accounts panel without jargon and with named provider
// buttons, New session saying why Start is out, and the empty board's one quiet
// way to connect an account.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

vi.mock("react", async () => (await import("./fake-react")).react);

import { all, mount, one, textOf } from "./fake-react";
import { NewSessionForm, type NewSessionFormProps } from "../components/terminal/NewSessionPopover";
import { EmptyHero } from "../components/EmptyHero";
import AccountsSwitch from "../components/AccountsSwitch";
import accountsEn from "../i18n/areas/accounts/en";
import boardEn from "../i18n/areas/board/en";
import { ASSUMED } from "../providers";

const CODES = ["de", "es", "fr", "ja", "ko", "pt-BR", "ro", "zh-CN", "zh-TW"];
const area = (name: string, code: string) =>
  readFileSync(fileURLToPath(new URL(`../i18n/areas/${name}/${code}.ts`, import.meta.url)), "utf8");
const line = (src: string, key: string) => src.split("\n").find(l => l.trimStart().startsWith(`"${key}":`)) ?? "";

describe("the sign-in primer", () => {
  it("says one short thing and never names claude-swap", () => {
    expect(accountsEn["accounts.add.primerNote"]).toBe("Approve in the browser tab. If the page shows a code, paste it here.");
    expect(accountsEn["accounts.add.primerNoteEmail"]).not.toContain("claude-swap");
    expect(accountsEn["accounts.add.primerNoteEmail"]).toContain("If the page shows a code, paste it here.");
    expect(accountsEn).not.toHaveProperty("accounts.add.primerShort");
  });

  it("draws one note, not a short line and a long one", () => {
    const dialog = readFileSync(fileURLToPath(new URL("../components/AddAccountDialog.tsx", import.meta.url)), "utf8");
    expect(dialog).not.toContain("primerShort");
    expect(dialog.match(/className="aa-note">\{t\(email \? "accounts\.add\.primerNoteEmail"/g)).toHaveLength(1);
  });

  it("is translated in every language, with no tool name and no English", () => {
    for (const code of CODES) {
      const src = area("accounts", code);
      for (const key of ["accounts.add.primerNote", "accounts.add.primerNoteEmail", "accounts.empty.noneHint"]) {
        const l = line(src, key);
        expect(l, `${code} ${key}`).not.toBe("");
        expect(l, `${code} ${key}`).not.toContain("claude-swap");
        expect(l, `${code} ${key}`).not.toContain("paste one shared");
      }
      expect(line(src, "accounts.add.primerShort"), code).toBe("");
    }
  });
});

describe("the empty Accounts panel", () => {
  it("asks for a sign-in or a login pasted from another machine", () => {
    expect(accountsEn["accounts.empty.noneHint"]).toBe("Sign in to Claude or Codex, or paste a login from another machine.");
  });

  it("names each provider button by its name, in the label and the tooltip", () => {
    const tree = AccountsSwitch({ shown: "claude", notices: { claude: false, codex: false }, onPick() {} });
    const sides = all(tree, el => el.props.role === "radio");
    expect(sides.map(el => [el.props["aria-label"], el.props.title])).toEqual([["Claude", "Claude"], ["Codex", "Codex"]]);
  });
});

describe("New session with no folder", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 0)); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const memStore = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };
  const form = (projects: NewSessionFormProps["projects"]) => mount(NewSessionForm, {
    projects, shell: true, onStart: vi.fn(), onCancel: vi.fn(),
    deps: { checkFolder: async cwd => ({ ok: true, cwd }), loadProjects: undefined, store: memStore(), now: () => 1_000, apple: false },
  } as NewSessionFormProps);
  const start = (tree: unknown) => one(tree, el => el.type === "button" && /^Start /.test(textOf(el)))!;

  it("says why Start is out, on the note line Start points at", () => {
    const m = form([]);
    const button = start(m.tree);
    expect(button.props.disabled).toBe(true);
    expect(button.props.title).toBe("Choose a folder first.");
    const why = one(m.tree, el => el.props.id === button.props["aria-describedby"])!;
    expect(why).not.toBeNull();
    expect(textOf(why)).toBe("Choose a folder first.");
    expect(boardEn["board.newSession.chooseFirst"]).toBe("Choose a folder first.");
    m.unmount();
  });

  it("is the usual note again, and the button is ready, once a folder is chosen", () => {
    const m = form([{ cwd: "/home/u/code/paycore", name: "paycore", hue: 270 }]);
    const button = start(m.tree);
    expect(button.props.disabled).toBeFalsy();
    expect(button.props["aria-describedby"]).toBeUndefined();
    expect(textOf(one(m.tree, el => el.props.className === "ns-note")!)).toBe("Closing the panel keeps the session running.");
    m.unmount();
  });
});

describe("the empty board's way to Accounts", () => {
  const props = { live: true, everConnected: true, providers: ASSUMED, workspace: null, onTour() {} };
  const connect = (tree: unknown) => one(tree, el => el.type === "button" && textOf(el) === "Connect an account");

  it("is one quiet link on the tour's row, calling the Accounts door", () => {
    const open = vi.fn();
    const tree = EmptyHero({ ...props, onAccounts: open });
    const link = connect(tree);
    expect(link).not.toBeNull();
    const row = one(tree, el => el.props.role === "group")!;
    expect(all(row, el => el.props.className === "btn empty-tour").map(textOf)).toEqual(["Take the tour", "Connect an account"]);
    (link!.props.onClick as () => void)();
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("is not there without a door, or when the server is out of reach", () => {
    expect(connect(EmptyHero(props))).toBeNull();
    expect(connect(EmptyHero({ ...props, live: false, onAccounts() {} }))).toBeNull();
  });

  it("is handed the Accounts door where a CLI exists and no account is known yet", () => {
    const app = readFileSync(fileURLToPath(new URL("../App.tsx", import.meta.url)), "utf8");
    expect(app).toContain("onAccounts={!phone && (providers.claude || providers.codex) && !attention.accounts?.length ? openAccounts : undefined}");
  });
});

describe("the new strings", () => {
  it("exist in all ten languages", () => {
    for (const [name, key] of [["board", "board.newSession.chooseFirst"], ["board", "board.hero.connect"]] as const) {
      expect(boardEn[key as keyof typeof boardEn]).toBeTruthy();
      for (const code of CODES) expect(line(area(name, code), key), `${code} ${key}`).not.toBe("");
    }
  });
});
