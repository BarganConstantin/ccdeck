// The two halves of "ask the deck that shares it to log in" that live on the
// page: who can be asked (askableDecks), how the answers are summed into one
// sentence, and which request the dialog puts first.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { askableDecks } from "../account-lan";
import { sumUp } from "../use-ask-login";
import { nextLoginAsk, rowFor } from "../components/LanLoginAskModal";
import type { LanStatus } from "../lan-types";

const KEY = "work@example.test@@org-w";
const NOW = 1_000_000;
const peer = (fp: string, name: string, alive: boolean, extra: Record<string, unknown> = {}) => ({
  fp, name, addr: "10.0.0.2", port: 1, paired: true, lastSeen: NOW - 1_000,
  offers: { at: NOW, accounts: [{ key: KEY, email: "work@example.test", alive }] }, ...extra,
});
const status = (peers: unknown[]) => ({ enabled: true, running: true, peers, aliases: {} }) as unknown as LanStatus;

describe("askableDecks", () => {
  it("lists the online paired decks that offer the login, once per name, when every copy is dead", () => {
    const got = askableDecks(KEY, status([peer("a", "Studio", false), peer("b", "Studio", false), peer("c", "Mini", false)]), NOW);
    expect(got.map(d => d.name)).toEqual(["Studio", "Mini"]);
  });
  it("is empty when any deck holds a working copy, the deck is calling in only, or the network is off", () => {
    expect(askableDecks(KEY, status([peer("a", "Studio", false), peer("b", "Mini", true)]), NOW)).toEqual([]);
    expect(askableDecks(KEY, status([peer("a", "Studio", false, { waiting: true })]), NOW)).toEqual([]);
    expect(askableDecks(KEY, { ...status([peer("a", "Studio", false)]), enabled: false } as LanStatus, NOW)).toEqual([]);
    expect(askableDecks("other@@x", status([peer("a", "Studio", false)]), NOW)).toEqual([]);
  });
});

describe("sumUp", () => {
  const one = (name: string, out: "sent" | "recent" | "off" | "failed") => ({ name, out, until: 5 });
  it("names the decks that took it before the ones that did not", () => {
    expect(sumUp([one("A", "off"), one("B", "sent")])).toMatchObject({ kind: "sent", names: ["B"] });
    expect(sumUp([one("A", "off"), one("B", "recent")])).toMatchObject({ kind: "recent", names: ["B"] });
    expect(sumUp([one("A", "failed"), one("B", "off")])).toMatchObject({ kind: "off", names: ["B"] });
    expect(sumUp([one("A", "failed")])).toMatchObject({ kind: "failed", names: ["A"] });
  });
});

describe("nextLoginAsk", () => {
  const asks = [
    { key: "b@@o", email: "b@x.test", at: 20, by: ["Mini"] },
    { key: KEY, email: "work@example.test", at: 10, by: ["Studio"] },
  ];
  const st = (over: Record<string, unknown> = {}) => ({ enabled: true, loginAsks: asks, ...over }) as unknown as LanStatus;
  it("puts the oldest first and skips what was answered on this page", () => {
    expect(nextLoginAsk(st(), new Set())?.key).toBe(KEY);
    expect(nextLoginAsk(st(), new Set([`${KEY}#10`]))?.key).toBe("b@@o");
  });
  it("shows nothing while the network or the setting is off", () => {
    expect(nextLoginAsk(st({ enabled: false }), new Set())).toBeNull();
    expect(nextLoginAsk(st({ loginAsk: false }), new Set())).toBeNull();
    expect(nextLoginAsk(null, new Set())).toBeNull();
  });
  it("opens the sign-in on the account's own address", () => {
    expect(rowFor(asks[1])).toMatchObject({ email: "work@example.test", name: "work@example.test", num: 0, key: KEY });
  });
});

describe("the ask button's place in the issue popover", () => {
  // fileURLToPath, not .pathname: on Windows .pathname is "/D:/…" and the read fails.
  const dir = fileURLToPath(new URL("..", import.meta.url));
  const tsx = readFileSync(join(dir, "components", "AccountIssuePopover.tsx"), "utf8");
  const css = readFileSync(join(dir, "styles", "accounts-manage.css"), "utf8");
  it("sits on its own row, not among Done and the fix, where its long label wrapped to four lines", () => {
    const actions = tsx.slice(tsx.indexOf('className="ap-pop-actions"'));
    expect(actions).not.toContain("<AskButton");
    expect(tsx.indexOf("<AskButton ask")).toBeLessThan(tsx.indexOf('className="ap-pop-actions"'));
  });
  it("takes the popover's width", () => {
    expect(css).toMatch(/\.ap-pop \.ap-issue-ask \{[^}]*width: 100%/);
  });
});
