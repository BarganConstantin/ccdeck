// `ccdeck tui`: the accounts and the sessions waiting on you, on one screen
// that stays up, for somebody on the machine over SSH.
//
// What is pinned here, in the order it can go wrong:
//
//   the frame     exactly as many rows as the screen, none of them reaching its
//                 last column, at every width, in every colour tier and in the
//                 ASCII one, and not one escape under NO_COLOR; the panels, the
//                 lit row, what gives way on a short screen, the selection
//                 always on it;
//   the keys      which key asks for what, and the refusals a switch is told
//                 before it is asked for, in `ccdeck switch`'s words;
//   the sign-in   the deck's stages, the link drawn whole for a terminal to
//                 wrap, the code's field, and which way out lets go of the
//                 deck's sign-in;
//   the screen    only the rows that changed are written, and the terminal is
//                 handed back whole, however many times it is asked;
//   the loop      a fake terminal and a fake deck: the switch goes THROUGH the
//                 deck with the slot chosen, Auto-switch is the deck's own POST,
//                 an account is added with a pasted code, q puts the terminal
//                 back — the sign-in let go of first — and a pipe or `--json`
//                 is refused.
import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { rmTempDir } from "./rm-temp-dir";

// @ts-expect-error — plain .mjs module, no types
const { parseArgs, isOneShot } = await import("../../server/args.mjs");
// @ts-expect-error — plain .mjs module, no types
const view = await import("../../server/tui-view.mjs");
// @ts-expect-error — plain .mjs module, no types
const { codexRows, codexLiveSaid } = await import("../../server/tui-codex.mjs");
// @ts-expect-error — plain .mjs module, no types
const share = await import("../../server/tui-share.mjs");
// @ts-expect-error — plain .mjs module, no types
const { createScreen, framesHeld, clipboardSequence, ALT_SCREEN_ON, ALT_SCREEN_OFF, SYNC_ON, WRAP_ON, WRAP_OFF, PASTE_ON, PASTE_OFF } = await import("../../server/tui-screen.mjs");
// @ts-expect-error — plain .mjs module, no types
const { fitPainted, sliceCells, textWidth } = await import("../../server/cli-lines.mjs");
// @ts-expect-error — plain .mjs module, no types
const { glyphs, palette, stripAnsi, CURSOR_SHOW } = await import("../../server/term.mjs");
// @ts-expect-error — plain .js module, no types
const { runTui: openTui } = await import("../../../bin/cli/tui.js");

/**
 * The screen opens on the Sessions tab, and every loop below is about the
 * accounts: this opens it as the accounts' tab, with the c that tab answers.
 *
 * The test's own keys wait until that c has gone in. A test types as soon as
 * the words it waits for show, and the title bar shows " Codex " on the
 * Sessions tab too: on a busy runner its c, 2, o reached the Sessions tab
 * before this c did, and landed on Claude's accounts instead of Codex's.
 */
function runTui(args: Record<string, unknown>, out: unknown, deps: { input?: { write: (s: string) => unknown }; output?: { __text?: () => string } }) {
  const input = deps.input;
  // No terminal of its own (a refusal before the screen): nothing to type into.
  if (!input) return openTui(args, out, deps);
  const write = input.write.bind(input);
  const held: string[] = [];
  let open = false;
  input.write = (s: string) => (open ? write(s) : (held.push(s), true));
  const done = openTui(args, out, deps);
  const timer = setInterval(() => {
    if (!deps.output?.__text?.().includes("Sessions")) return;
    clearInterval(timer);
    write("c");
    open = true;
    for (const s of held.splice(0)) write(s);
  }, 5);
  void done.finally(() => clearInterval(timer));
  return done;
}

const DECK = fileURLToPath(new URL("../../../bin/deck.js", import.meta.url));

type Row = Record<string, unknown>;
type State = Record<string, unknown>;
const NOW = 1_800_000_000_000;
const lane = (id: string, label: string, pct: number, resetAt: number | null = null) => ({ id, label, pct, resetAt });
function row(num: number, email: string, alias: string | null, over: Row = {}): Row {
  return {
    num, email, alias, org: null, orgUuid: `org-${num}`, alive: true, active: false, disabled: false,
    lanes: [lane("five_hour", "5h", 10 * num, NOW / 1000 + 3600), lane("seven_day", "7d", 20 + num, NOW / 1000 + 86_400)],
    headroom: 90 - 10 * num, fetchedAt: NOW - 60_000, stale: false, error: null, staleCopy: false, stopped: false,
    ...over,
  };
}
const ROWS = [
  row(1, "alice@corp.example", "work", { active: true }),
  row(2, "bob@home.example", "home"),
  row(3, "carol@side.example", null, { error: "invalid_grant" }),
  row(4, "dan@x.example", null, { disabled: true }),
];
const SESSIONS = [
  { id: "a", name: "api-refactor", provider: "claude", model: "claude-opus-4-1-20250805", state: "waiting", since: NOW - 180_000,
    waiting: { kind: "permission", message: "Claude needs your permission to use Bash", tool: "Bash" } },
  { id: "b", name: "docs", provider: "codex", state: "waiting", since: NOW - 720_000, waiting: { kind: "asked", message: "Which branch?" } },
  { id: "c", name: "web", provider: "claude", state: "working", since: NOW - 20_000 },
];
const AUTO = {
  ok: true, enabled: true, external: false, lastTick: null,
  settings: { "autoswitch.threshold": { value: 90 } },
  choice: { next: "room", home: { email: "bob@home.example", orgUuid: "org-2" } },
};

// What `claude auth login` prints, as the deck reports it (cswap-admin.test.ts).
const LOGIN_URL =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e" +
  "&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback" +
  "&scope=org%3Acreate_api_key+user%3Aprofile&code_challenge=ipcF4hM7&state=dSuby3fi";
const WAITING_CODE = { state: "awaiting_code", url: LOGIN_URL, error: null, account: null, expiresAt: NOW + 280_000, step: null, restored: true, activeAccount: null };

const tone = palette("ansi16");
const plainTone = palette("none");
const U = glyphs(true);
const A = glyphs(false);
const PROFILES = ["truecolor", "ansi256", "ansi16", "none"];

function deckState(over: State = {}): State {
  const s = { ...view.initialState(), side: "claude", deck: { port: 4317, version: "3.46.0" }, source: "deck", auto: AUTO, sessions: SESSIONS, readAt: NOW - 2_000 };
  return { ...view.withRoster(s, { ok: true, activeNum: 1, accounts: ROWS }), ...over };
}
const frame = (s: State, columns = 80, rows = 24, unicode = true, profile = unicode ? "ansi16" : "none", links = false) =>
  view.tuiFrame(s, { columns, rows, tone: palette(profile), g: unicode ? U : A, unicode, now: NOW, profile, links });
/** The sign-in page once the deck answered its start with `login`. */
function signingIn(login: Row, over: State = {}, email: string | null = null): State {
  const s = { ...deckState(), signin: { ...view.openSignin(email), started: true, lastLive: "link" } };
  return { ...view.withLogin(s, login), ...over };
}
const text = (lines: string[]) => lines.map((l: string) => stripAnsi(l));
/** A panel row's inside: the borders and the padding off. */
const inside = (l: string) => l.replace(/^[│|] /, "").replace(/ *[│|]$/, "");

// The deck's Codex side: the account Codex runs on, one the deck added and
// holds out of rotation, and one signed out.
const CXA = "a".repeat(20);
const CXB = "b".repeat(20);
const CXC = "c".repeat(20);
function cx(id: string, email: string, over: Row = {}): Row {
  return {
    id, identityVersion: `v-${id.slice(0, 1)}`, label: email, account: email, active: false, available: true,
    signedIn: true, authSource: "native", metadataUnavailable: false, metadataReason: null, signedInFilePresent: true, ...over,
  };
}
const CODEX = {
  profiles: [cx(CXA, "ann@openai.example", { active: true }), cx(CXB, "ben@openai.example", { managed: true, managedLabel: "side" }), cx(CXC, "cal@openai.example", { managed: true, signedIn: false })],
  revision: 7,
  live: { state: "idle", profileId: null, requestedProfileId: null, reason: null, continuation: "none", scope: "shared_native_server" },
};
const CQUOTA = {
  [CXA]: { ok: true, identityVersion: "v-a", fetchedAt: NOW - 30_000, plan: "plus", windows: [{ usedPercent: 63, seconds: 604_800, resetAt: NOW / 1000 + 86_400 }] },
  [CXB]: {
    ok: true, identityVersion: "v-b", fetchedAt: NOW - 120_000, plan: "pro",
    windows: [{ usedPercent: 12, seconds: 18_000, resetAt: NOW / 1000 + 7_200 }, { usedPercent: 40, seconds: 604_800, resetAt: NOW / 1000 + 259_200 }],
  },
};
const CAUTO = { ok: true, enabled: false, external: false, lastTick: null, settings: { "autoswitch.threshold": { value: "90", isDefault: true } }, choice: { next: "room", home: null }, heldOut: [CXB] };
/** A deck with a Codex side, the list still on Claude's unless `over` says. */
function codexState(over: State = {}): State {
  return { ...view.withCodex(deckState(), CODEX), codexQuota: CQUOTA, codexAuto: CAUTO, ...over };
}
const CODE_PAGE = { ok: true, state: "waiting", url: "https://auth.openai.com/codex/device", code: "ABCD-EFGH", expiresAt: NOW + 14 * 60_000, reason: null };

// The deck's Local network, as GET /api/lan serves it: a deck asking to pair,
// one paired and online, one that only calls in, an address being tried, a
// deck nearby and one declined; alice shared, with a key from another deck
// kept beside her.
const LAN = {
  ok: true, enabled: true, running: true, stalled: null, deaf: null, lanTunneled: false, checkedAt: NOW - 40_000,
  name: "desk", fp: "0d2-03d-106-ece", port: 54340, addrs: ["192.168.1.39"], about: null, aliases: {},
  autoAsk: true, autoAccept: true, pairingMode: "automatic", shareActive: true, sendInUse: true,
  tailscale: null, inboundAt: null, listeningSince: NOW - 3_600_000, reach: null,
  shared: ["someone@gone.example@@org-x", "alice@corp.example@@org-1"],
  invite: null, trusted: [{ fp: "peer-1", name: "studio-mac" }, { fp: "peer-2", name: "laptop" }],
  pending: [{ fp: "pend-1", name: "kitchen-pc", addr: "192.168.1.44", at: NOW - 60_000, via: "lan" }],
  strangers: [{ fp: "str-1", name: "nas-box", addr: "192.168.1.60", port: 54340, at: NOW - 20_000, via: "lan" }],
  declined: [{ fp: "dec-1", name: "guest-laptop", addr: "192.168.1.70", at: NOW - 86_400_000 }],
  peers: [
    { fp: "peer-1", name: "studio-mac", addr: "192.168.1.20", port: 54340, via: "lan", paired: true, met: true, lastSeen: NOW - 5_000, last: { at: NOW - 30_000, error: null, done: [] } },
    { fp: "peer-2", name: "laptop", paired: true, met: true, waiting: true, lastSeen: NOW - 10_000, last: null },
    { fp: "192.168.1.50:54340", name: "192.168.1.50", addr: "192.168.1.50", port: 54340, manual: true, paired: false, met: false, last: null },
  ],
};
const LAN_PREFS = { manual: ["192.168.1.50:54340"] };
const INVITE = { token: `ccdeck1.${"x".repeat(150)}`, expiresAt: NOW + 9 * 60_000 };
function lanState(over: State = {}, lan: Row = {}): State {
  return { ...view.withLan(deckState(), { ...LAN, ...lan }), lanPrefs: LAN_PREFS, side: "lan", ...over };
}

// Shares as the decks make them: printable ASCII, long enough to wrap. Made
// up here — not one character of a real login.
const BLOB = `ccdeck2:${"G0x+Rk9/bWFpbC1zaGFyZQ".repeat(70)}=`;
const CBLOB = `ccdeck-codex-v1.${"eyJ2IjoxLCJhY2NvdW50cyI6-_".repeat(40)}`;
/** What an import answered: one new, one already here, one that did not arrive. */
const RESULTS = [
  { email: "erin@new.example", org: "org-9", num: 5, state: "imported" },
  { email: "bob@home.example", org: "org-2", num: 2, state: "present" },
  { email: "fay@far.example", org: "org-8", num: null, state: "failed" },
];
/** The page a share of #2 opens, `over` on its share. */
function shownState(over: Row = {}, body: Row = {}, s: State = deckState({ at: 1 })): State {
  const made = share.shareMade(s, { codex: false, nums: [2], from: "list", several: false }, { ok: true, blob: BLOB, expiresAt: NOW + 600_000, shared: [{ num: 2 }], failed: [], ...body });
  return { ...made, share: { ...made.share, ...over } };
}
function codexShown(): State {
  return share.shareMade(codexState({ side: "codex" }), { codex: true, ids: [CXA], from: "list", several: false }, { ok: true, blob: CBLOB, count: 1 });
}
/** An import's results, the share kept for "update anyway". */
function resultsState(results: Row[] = RESULTS): State {
  const base = view.withRoster(deckState(), { ok: true, activeNum: 1, accounts: [...ROWS, row(5, "erin@new.example", null)] });
  return share.withImported({ ...base, share: { ...share.openPaste(false), sending: true } }, { codex: false, results, blob: BLOB });
}

describe("the frame", () => {
  const states: [string, State][] = [
    ["a deck", deckState()],
    ["help", deckState({ help: true })],
    ["no deck", deckState({ deck: null, source: "local", auto: null, sessions: null })],
    ["nothing read yet", { ...view.initialState(), side: "claude" }],
    ["a long notice", deckState({ notice: view.note("err", "x".repeat(300), NOW) })],
    ["many accounts", { ...deckState(), ...view.withRoster(deckState(), { ok: true, accounts: Array.from({ length: 14 }, (_, i) => row(i + 1, `user${i + 1}@a-rather-long-domain.example`, `alias-${i + 1}`)) }) }],
    ["an account with trouble selected", deckState({ at: 2, sessions: [] })],
    ["the sign-in's first page", { ...deckState(), signin: view.openSignin("carol@side.example") }],
    ["the sign-in waiting for the code", signingIn({ ...WAITING_CODE, error: "that code was not accepted — copy it again from the browser" })],
    ["the sign-in saving", signingIn({ ...WAITING_CODE, state: "registering", step: "save" })],
    ["a sign-in that failed", signingIn({ ...WAITING_CODE, state: "failed", error: "y".repeat(300) })],
    ["a sign-in done", signingIn({ state: "done", account: { num: 5, email: "eve@new.example", added: true }, restored: false, activeAccount: { num: 3, email: "carol@side.example" } })],
    ["the Codex side", codexState({ side: "codex", codexAt: 1 })],
    ["a Codex account's menu", codexState({ side: "codex", codexAt: 1, menu: { num: 2, id: CXB, view: "menu", at: 0, draft: "", error: null } })],
    ["the Codex side before it is read", { ...deckState(), side: "codex", codex: { profiles: [], revision: 0, live: null } }],
    ["the Codex sign-in's first page", codexState({ side: "codex", codexSignin: { id: null, name: null, adding: true, started: false, login: null } })],
    ["the Codex sign-in showing its code", codexState({ side: "codex", codexSignin: { id: CXC, name: "#3 cal@openai.example", adding: false, started: true, login: CODE_PAGE } })],
    ["a Codex sign-in that failed", codexState({ side: "codex", codexSignin: { id: CXC, name: "#3", adding: false, started: true, login: { state: "failed", reason: "z".repeat(300) } } })],
    ["the sign-in link alone", { ...signingIn(WAITING_CODE), signin: { ...signingIn(WAITING_CODE).signin, alone: true } }],
    ["the Codex code alone", codexState({ side: "codex", codexSignin: { id: CXC, name: "#3 cal@openai.example", adding: false, started: true, login: CODE_PAGE, alone: true } })],
    ["the Local network", lanState()],
    ["the Local network, a deck far down selected", lanState({ lanSel: "inviteOnly" })],
    ["the Local network off", lanState({}, { enabled: false })],
    ["the Local network blocked, over Tailscale", lanState({}, {
      reach: { blocked: true, text: "Other decks cannot reach this one: the firewall drops what comes in.", steps: ["sudo ufw allow 54340/tcp", "sudo ufw allow 45317/udp"] },
      lanTunneled: true, tailscale: { found: true, running: true, on: true, ask: true, accept: false, login: "me@ts.example", devices: 3, exitNode: true },
      pairingMode: "invite",
    })],
    ["the Local network before it is read", { ...deckState(), side: "lan" }],
    ["adding a deck", lanState({ lanForm: { view: "add", at: 0, error: null } })],
    ["an address refused", lanState({ lanForm: { view: "address", draft: "fe80::1", error: "Too many colons to split. Use that deck's IPv4 address or its name, like 192.168.1.5:54340." } })],
    ["an invite pasted", lanState({ lanForm: { view: "join", draft: `ccdeck1.${"y".repeat(300)}`, error: null, tried: [{ addr: "192.168.1.20:54340", why: "no answer" }] } })],
    ["unpairing", lanState({ lanForm: { view: "unpair", fp: "peer-1", name: "studio-mac", twins: 1 } })],
    ["the invite to send", lanState({ lanForm: { view: "invite", error: null } }, { invite: INVITE })],
    ["the share picker", { ...deckState(), share: share.openPick(false) }],
    ["the share picker, many accounts and a refusal", {
      ...view.withRoster(deckState(), { ok: true, accounts: Array.from({ length: 14 }, (_, i) => row(i + 1, `user${i + 1}@a-rather-long-domain.example`, `alias-${i + 1}`)) }),
      share: { ...share.openPick(false), at: 12, error: "claude-swap took too long and was stopped — try again" },
    }],
    ["the Codex share picker, to be secured first", codexState({ side: "codex", share: share.openPick(true, { picked: [CXA], protect: true, error: "Windows permissions prevent sharing this login. Secure the selected profiles, then try again." }) })],
    ["a share", shownState()],
    ["a share of several, one left out", shownState({ several: true, count: 3, failed: [{ num: "3", email: "carol@side.example" }] })],
    ["a share that expired, its new one refused", shownState({ expiresAt: NOW - 1_000, error: "claude-swap could not be run — it is not on this deck's PATH" })],
    ["a share alone", shownState({ alone: true })],
    ["a share alone, its second part", shownState({ alone: true, part: 1, parts: 9 })],
    ["a Codex share", codexShown()],
    ["the paste field", { ...deckState(), share: share.openPaste(false) }],
    ["the paste field, a share in it, refused", { ...deckState(), share: { ...share.openPaste(false, "carol@side.example"), draft: BLOB, error: "that share is incomplete — copy the whole thing" } }],
    ["the paste field, importing", { ...deckState(), share: { ...share.openPaste(false), draft: BLOB, sending: true } }],
    ["the Codex paste field", codexState({ side: "codex", share: { ...share.openPaste(true), draft: CBLOB } })],
    ["an import's results", (() => {
      const s = resultsState([...RESULTS, { email: "gus@mac.example", org: "org-7", num: 6, state: "imported", check: "unreadable_here" }]);
      return { ...s, share: { ...s.share, at: 1, rowError: { key: "bob@home.example|org-2", text: "that account could not be updated" } } };
    })()],
    ["a Codex import's results", share.withImported(codexState({ side: "codex", share: share.openPaste(true) }), { codex: true, results: [{ id: CXA, status: "already_imported" }, { id: CXB, status: "imported" }] })],
  ];
  for (const [what, s] of states) {
    for (const [columns, rows] of [[40, 12], [64, 16], [80, 24], [104, 30], [120, 32], [160, 50]]) {
      it(`${what} at ${columns}x${rows}: every row is inside the screen, in every colour tier`, () => {
        for (const profile of PROFILES) {
          for (const unicode of [true, false]) {
            const { lines, run } = frame(s, columns, rows, unicode, profile);
            expect(lines).toHaveLength(rows);
            // The link's rows alone reach the last column: the terminal wraps them.
            const inRun = (i: number) => run != null && i >= run.row && i < run.row + run.rows;
            lines.forEach((line: string, i: number) => expect(textWidth(line)).toBeLessThan(inRun(i) ? columns + 1 : columns));
            if (run) {
              expect(run.row + run.rows).toBeLessThanOrEqual(rows - 2);
              expect(stripAnsi(run.text)).toBe(text(lines.slice(run.row, run.row + run.rows)).join(""));
            }
            if (!unicode) for (const line of text(lines)) expect(line).toMatch(/^[\x20-\x7e]*$/);
            // NO_COLOR: not one escape, the lit row and the keys included.
            if (profile === "none") for (const line of [...lines, run?.text ?? ""]) expect(line).not.toContain("\x1b");
          }
        }
      });
    }
  }

  it("says so on a screen too small to draw on", () => {
    const { lines } = frame(deckState(), 30, 8);
    expect(lines).toHaveLength(8);
    expect(text(lines)[0]).toBe("too small — 40×12 at least");
  });

  it("puts the screen in panels under a title bar, the last panel reaching the foot", () => {
    const lines = text(frame(deckState()).lines);
    expect(lines[0]).toMatch(/^ {2}ccdeck 3\.46\.0 {2,3}Sessions.{1,3}Claude +● live · deck 4317 {2}$/);
    expect(lines[1]).toMatch(/^╭─ Accounts ─+╮$/);
    expect(lines.some(l => l.startsWith("╭─ #1 alice@corp.example (work) ─"))).toBe(true);
    expect(lines.some(l => /^╭─ Waiting on you · 2 ─+ 1 working ─╮$/.test(l))).toBe(true);
    expect(lines[21]).toMatch(/^╰─+╯$/);
    for (const l of lines.slice(1, 22)) expect(textWidth(l)).toBe(79);
  });

  it("says the deck is live while it answers, and how old the reading is once it does not", () => {
    expect(text(frame(deckState()).lines)[0]).toContain("● live · deck 4317");
    expect(text(frame(deckState({ readAt: NOW - 25_000 })).lines)[0]).toContain("○ read 25s ago · deck 4317");
    expect(text(frame(deckState({ readAt: null })).lines)[0]).toMatch(/Claude +deck 4317 {2}$/);
    expect(text(frame(deckState({ deck: null, source: "local" })).lines)[0]).toContain("no deck · claude-swap's store");
  });

  it("names the version beside ccdeck: the deck's while one answers, the screen's own while none does", () => {
    // The deck's, which is the one an update moves: it follows a restart onto
    // a new release with no reopening, the deck record being read again then.
    expect(text(frame(deckState({ own: "3.45.0" })).lines)[0]).toMatch(/^ {2}ccdeck 3\.46\.0 {2,3}Sessions.{1,3}Claude\]? /);
    const restarted = deckState({ own: "3.45.0", deck: { port: 4317, version: "3.47.0" } });
    expect(text(frame(restarted).lines)[0]).toMatch(/^ {2}ccdeck 3\.47\.0 {2,3}Sessions.{1,3}Claude\]? /);
    // No deck, or a deck whose record names no version: this screen's own.
    expect(text(frame(deckState({ own: "3.45.0", deck: null, source: "local" })).lines)[0]).toMatch(/^ {2}ccdeck 3\.45\.0 {2,3}Sessions.{1,3}Claude\]? /);
    expect(text(frame(deckState({ own: "3.45.0", deck: { port: 4317, version: null } })).lines)[0]).toMatch(/^ {2}ccdeck 3\.45\.0 {2,3}Sessions.{1,3}Claude\]? /);
    // Neither known: the name alone, as before.
    expect(text(frame(deckState({ deck: { port: 4317, version: null } })).lines)[0]).toMatch(/^ {2}ccdeck {2,3}Sessions.{1,3}Claude\]? /);
    // ASCII and no colour read the same words, with not one escape.
    const plain = frame(deckState(), 80, 24, false, "none").lines[0];
    expect(plain).toMatch(/^ {2}ccdeck 3\.46\.0 {2,3}Sessions.{1,3}Claude\]? /);
    expect(plain).not.toContain("\x1b");
  });

  it("keeps the version at the narrowest screen, and gives it up before the tabs", () => {
    const narrow = text(frame(deckState(), 40, 12).lines)[0];
    expect(narrow).toMatch(/^ {2}ccdeck 3\.46\.0 {2,3}Sessions.{1,3}Claude/);
    expect(textWidth(narrow)).toBeLessThanOrEqual(39);
    // Three tabs and a long version do not fit 40 columns together: the tabs stay.
    const lan = { ...codexState(), deck: { port: 4317, version: "10.20.30-beta.4" } };
    const tabs = text(frame(lan, 40, 12).lines)[0];
    expect(tabs).toContain("Claude");
    expect(tabs).not.toContain("10.20.30");
  });

  it("points at the selected account, and marks the live one and the home one", () => {
    const lines = text(frame(deckState({ at: 1 })).lines);
    const bob = inside(lines.find(l => l.includes("bob@home.example") && !l.includes("#2"))!);
    expect(bob).toMatch(/^› {3}2 ⌂ {3}home {2}bob@home\.example/);
    const alice = inside(lines.find(l => l.includes("alice@corp.example") && !l.includes("#1"))!);
    expect(alice).toMatch(/^ {2}● 1 {5}work {2}alice@corp\.example/);
    // The detail is the selected account's, with every lane.
    expect(lines.some(l => /^╭─ #2 bob@home\.example \(home\) ─+ home · read 1m ago ─╮$/.test(l))).toBe(true);
    expect(lines.some(l => /^│ 5h {2}[━╸─]+ +20% {3}resets in 1h/.test(l))).toBe(true);
    // Auto-switch, in the list's bottom border.
    expect(lines.some(l => /^╰─+ Auto-switch on · at 90% · next: most room ─╯$/.test(l))).toBe(true);
  });

  it("says what an account's trouble means for a switch to it", () => {
    const lines = text(frame(deckState({ at: 2 })).lines);
    expect(lines.some(l => inside(l).startsWith("sign-in needed — its login has expired"))).toBe(true);
    const off = text(frame(deckState({ at: 3 })).lines);
    expect(off.some(l => inside(l).startsWith("held out of rotation — Auto-switch passes over it"))).toBe(true);
    expect(off.some(l => /^╭─ #4 dan@x\.example ─+ held out · read 1m ago ─╮$/.test(l))).toBe(true);
  });

  it("marks the account held out, its usage still beside it", () => {
    const dan = inside(text(frame(deckState()).lines).find(l => l.includes("dan@x.example"))!);
    expect(dan).toContain("‖");
    expect(dan).toMatch(/5h .*7d/);
    expect(dan).not.toContain("disabled");
    expect(text(frame(deckState(), 80, 24, false, "none").lines).find(l => l.includes("dan@x.example"))).toMatch(/= +dan@x\.example/);
  });

  it("lights the selected row across the panel, as far as the terminal's colours reach", () => {
    const lit = (profile: string) => frame(deckState({ at: 1 }), 80, 24, true, profile).lines.find((l: string) => stripAnsi(l).startsWith("│ ›"))!;
    const SELECT = "\x1b[48;2;46;67;110m";
    expect(lit("truecolor")).toContain(SELECT);
    expect(lit("ansi256")).toContain("\x1b[48;5;60m");
    expect(lit("ansi16")).toContain("\x1b[44;97m");
    expect(lit("none")).not.toContain("\x1b");
    // Every reset inside the row puts the light back, so it runs to the border.
    const row = lit("truecolor");
    const parts = row.slice(row.indexOf(SELECT), row.lastIndexOf("│")).split("\x1b[0m");
    for (const part of parts.slice(1, -1)) expect(part.startsWith(SELECT)).toBe(true);
  });

  it("draws the chrome and the keys only where it has the colours for them", () => {
    const deep = frame(deckState(), 80, 24, true, "truecolor").lines;
    expect(deep[0].startsWith("\x1b[48;2;43;45;48m")).toBe(true);
    expect(deep.at(-1)).toContain("\x1b[48;2;57;59;64m\x1b[38;2;223;225;229m enter ");
    // 256 colours take the grey ramp for the chrome, not the cube's first grey.
    expect(frame(deckState(), 80, 24, true, "ansi256").lines[0].startsWith("\x1b[48;5;236m")).toBe(true);
    const sixteen = frame(deckState(), 80, 24, true, "ansi16").lines;
    expect(sixteen[0]).not.toContain("\x1b[48");
    expect(sixteen.at(-1)).toContain("\x1b[7m enter ");
  });

  it("draws a meter as a line to the half cell, its track in text colour alone", () => {
    // 14% of the detail's 40-cell meter is 5.6 cells: five whole and a half.
    const one = [row(1, "a@x.example", null, { active: true, lanes: [lane("five_hour", "5h", 14, NOW / 1000 + 3600)] })];
    const s = view.withRoster(deckState(), { ok: true, accounts: one });
    for (const profile of PROFILES) {
      const lines = frame(s, 80, 24, true, profile).lines;
      expect(text(lines).some(l => l.startsWith(`│ 5h  ━━━━━╸${"─".repeat(34)}  14%`))).toBe(true);
      // No background under a meter: it sits on a light terminal as on a dark one.
      const meterRow = lines.find((l: string) => stripAnsi(l).startsWith("│ 5h  ━"))!;
      expect(meterRow).not.toContain("\x1b[48");
    }
    expect(frame(s, 80, 24, true, "truecolor").lines.join("")).toContain("\x1b[38;2;78;81;88m─");
    expect(text(frame(s, 80, 24, false, "none").lines).some(l => l.startsWith("| 5h  ######......"))).toBe(true);
  });

  it("from 120 columns puts the detail and the waiting sessions side by side", () => {
    const pair = text(frame(deckState(), 120, 32).lines).find(l => l.includes("#1 alice@corp.example") && l.includes("Waiting on you"));
    expect(pair).toMatch(/^╭─ #1 alice@corp\.example \(work\) ─.*╮ ╭─ Waiting on you · 2 ─.*╮$/);
    expect(text(frame(deckState(), 119, 32).lines).some(l => l.includes("#1 alice") && l.includes("Waiting"))).toBe(false);
  });

  it("opens the keys in a box over the screen, the screen under it faded", () => {
    const f = frame(deckState({ help: true }), 80, 24, true, "truecolor").lines;
    const lines = text(f);
    const top = lines.findIndex(l => l.includes("╭─ Keys "));
    const bottom = lines.findIndex(l => l.includes("any key closes ─╯"));
    expect(top).toBeGreaterThan(0);
    expect(bottom).toBeGreaterThan(top);
    expect(lines.slice(top, bottom).some(l => /enter  s +switch to it, or sign it in again/.test(l))).toBe(true);
    expect(lines.slice(top, bottom).some(l => /← → +the tabs  ·  c Codex  ·  l Local network/.test(l))).toBe(true);
    expect(lines.some(l => l.includes("●  in use    ⌂  Auto-switch's home    ‖  held out of rotation"))).toBe(true);
    expect(lines[bottom][lines[top].indexOf("╭─ Keys")]).toBe("╰");
    // The screen around it is still there, faded.
    expect(lines[0]).toContain("ccdeck 3.46.0   Sessions  Claude");
    expect(f[0].startsWith("\x1b[38;2;92;95;102m")).toBe(true);
  });

  it("lists who is waiting longest first, with the question under each", () => {
    const lines = text(frame(deckState()).lines);
    const title = lines.findIndex(l => l.includes("Waiting on you"));
    expect(lines[title]).toMatch(/Waiting on you · 2 ─+ 1 working ─╮$/);
    expect(inside(lines[title + 1])).toMatch(/^⚠ {2}12m {2}docs +Codex$/);
    expect(inside(lines[title + 2]).trim()).toBe("Which branch?");
    expect(inside(lines[title + 2]).indexOf("Which")).toBe(inside(lines[title + 1]).indexOf("docs"));
    expect(inside(lines[title + 3])).toMatch(/^⚠ {3}3m {2}api-refactor +Claude · opus-4-1$/);
    // CHANGED ON PURPOSE: the shared rule's line (waiting-words.mjs), not
    // Claude Code's sentence.
    expect(inside(lines[title + 4]).trim()).toBe("Allow this command?");
  });

  it("gives the machine the room while nobody is waiting, the sessions at work on its foot", () => {
    const lines = text(frame(deckState({ sessions: [SESSIONS[2]] })).lines);
    expect(lines.some(l => l.includes("Waiting on you") || l.includes("╭─ Sessions"))).toBe(false);
    expect(lines.some(l => /^╭─ Machine ─+╮$/.test(l))).toBe(true);
    expect(lines.some(l => /^╰─ 1 session working ─+╯$/.test(l))).toBe(true);
    expect(lines.some(l => inside(l) === "reading the machine…")).toBe(true);
  });

  it("gives way on a short screen: the waiting count and the selection stay", () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ ...SESSIONS[0], id: `w${i}`, name: `job-${i}`, since: NOW - i * 1000 }));
    const lines = text(frame(deckState({ sessions: many }), 80, 16).lines);
    expect(lines.some(l => l.includes("Waiting on you · 6"))).toBe(true);
    // The detail went before the accounts did, and the waiting kept its question.
    expect(lines.some(l => l.includes("read 1m ago"))).toBe(false);
    expect(lines.filter(l => /@/.test(l))).toHaveLength(4);
    expect(lines.some(l => /^╰─ 5 more — ccdeck sessions ─+╯$/.test(l))).toBe(true);
    expect(lines.some(l => inside(l).trim() === "Allow this command?")).toBe(true);
  });

  it("scrolls a long list so the selection is on it, its border saying which rows show", () => {
    const rows = Array.from({ length: 14 }, (_, i) => row(i + 1, `user${i + 1}@x.example`, null));
    let s: State = view.withRoster({ ...view.initialState(), side: "claude", deck: { port: 4317 }, auto: AUTO, sessions: [] }, { ok: true, accounts: rows });
    s = { ...s, at: 12 };
    const f = frame(s, 80, 14);
    const lines = text(f.lines);
    expect(lines.find(l => l.startsWith("│ ›"))).toContain("user13@x.example");
    expect(lines.some(l => /^╰─ 8–13 of 14 ─/.test(l))).toBe(true);
    // Moving back up keeps the list where it was until the selection leaves it.
    const back = frame({ ...s, top: f.top, at: 11 }, 80, 14);
    expect(text(back.lines).find(l => l.startsWith("│ ›"))).toContain("user12@x.example");
    expect(back.top).toBe(f.top);
  });

  it("shows why the roster is empty, in the commands' own words", () => {
    const s = view.withRoster({ ...view.initialState(), side: "claude", source: "local" }, { ok: false, reason: "no_cswap" }, ["claude-swap is not installed", "or by hand: pipx install claude-swap"]);
    const lines = text(frame(s).lines);
    expect(inside(lines[2])).toBe("claude-swap is not installed");
    expect(inside(lines[3])).toBe("or by hand: pipx install claude-swap");
  });

  it("keeps the keys that leave and explain on a narrow screen", () => {
    const last = text(frame(deckState(), 40, 12).lines)[11];
    expect(last).toMatch(/\? +keys/);
    expect(last).toMatch(/q +quit/);
    const wide = text(frame(deckState(), 100, 24).lines)[23];
    expect(wide).toMatch(/a +auto-switch/);
    const noDeck = text(frame(deckState({ deck: null, source: "local" }), 100, 24).lines)[23];
    expect(noDeck).toMatch(/d +start the deck/);
  });
});

describe("the keys", () => {
  const key = (s: State, str: string | undefined, k: Row = {}) => view.tuiKey(s, str, { name: str, ...k }, { now: NOW, g: U });

  it("moves, wrapping at both ends, and jumps by slot", () => {
    const s = deckState({ at: 0 });
    expect(key(s, undefined, { name: "up" }).state.at).toBe(3);
    expect(key(s, "j").state.at).toBe(1);
    expect(key(deckState({ at: 3 }), undefined, { name: "down" }).state.at).toBe(0);
    expect(key(s, "3").state.at).toBe(2);
    expect(key(s, "G").state.at).toBe(3);
    expect(key(deckState({ at: 2 }), "g").state.at).toBe(0);
  });

  it("Enter asks for the selected account's switch", () => {
    const { effect } = key(deckState({ at: 1 }), "\r", { name: "return" });
    expect(effect).toEqual({ type: "switch", account: ROWS[1] });
    expect(key(deckState({ at: 1 }), "s").effect?.type).toBe("switch");
  });

  it("answers the switches it can refuse before asking", () => {
    const already = key(deckState({ at: 0 }), "\r", { name: "return" });
    expect(already.effect).toBeNull();
    expect(already.state.notice.text).toBe("already on #1 alice@corp.example (work)");
    // A dead login is not switched to: enter offers its sign-in instead.
    const dead = key(deckState({ at: 2 }), "\r", { name: "return" });
    expect(dead.effect).toBeNull();
    expect(dead.state.signin).toMatchObject({ email: "carol@side.example", started: false });
    const deadNoDeck = key(deckState({ at: 2, deck: null }), "\r", { name: "return" });
    expect(deadNoDeck.state.signin).toBeNull();
    expect(deadNoDeck.state.notice.tone).toBe("err");
    expect(deadNoDeck.state.notice.text).toContain("needs a fresh sign-in");
    expect(deadNoDeck.state.notice.text).toContain("d starts the deck");
    // A disabled slot is somebody's own "keep out of rotation": it switches.
    expect(key(deckState({ at: 3 }), "\r", { name: "return" }).effect?.type).toBe("switch");
    const silent = key(deckState({ at: 1, deck: null, silent: [{ port: 4317 }] }), "\r", { name: "return" });
    expect(silent.effect).toBeNull();
    expect(silent.state.notice.text).toContain("not switching behind its back");
    const busy = key(deckState({ at: 1, busy: { text: "switching to #3", since: NOW } }), "\r", { name: "return" });
    expect(busy.effect).toBeNull();
  });

  it("a turns Auto-switch the other way, through the deck only", () => {
    expect(key(deckState(), "a").effect).toEqual({ type: "auto", enabled: false, codex: false });
    expect(key(deckState({ auto: { ...AUTO, enabled: false } }), "a").effect).toEqual({ type: "auto", enabled: true, codex: false });
    const none = key(deckState({ deck: null }), "a");
    expect(none.effect).toBeNull();
    expect(none.state.notice.text).toContain("Auto-switch runs inside the deck");
    // Not while a switch is under way: one change to the login at a time.
    expect(key(deckState({ busy: { text: "switching to #2", since: NOW } }), "a").effect).toBeNull();
  });

  it("b, r and d ask the app; d only with no deck", () => {
    expect(key(deckState(), "b").effect).toEqual({ type: "best" });
    expect(key(deckState(), "r").effect).toEqual({ type: "refresh" });
    expect(key(deckState({ deck: null }), "d").effect).toEqual({ type: "start" });
    expect(key(deckState(), "d").effect).toBeNull();
    expect(key(deckState({ deck: null, starting: true }), "d").effect).toBeNull();
  });

  it("help is a page any key closes; q quits only from the view, Ctrl+C from anywhere", () => {
    const open = key(deckState(), "?").state;
    expect(open.help).toBe(true);
    const q = key(open, "q");
    expect(q.effect).toBeNull();
    expect(q.state.help).toBe(false);
    expect(key(deckState(), "q").effect).toEqual({ type: "quit" });
    expect(key(open, "c", { name: "c", ctrl: true }).effect).toEqual({ type: "quit" });
  });

  it("Esc never quits: it closes a notice, else does nothing (a phone keeps Esc a thumb away)", () => {
    const s = deckState();
    expect(key(s, undefined, { name: "escape" })).toEqual({ state: s, effect: null });
    const noted = { ...s, notice: { tone: "info", text: "Read again", until: 0 } };
    const r = key(noted, undefined, { name: "escape" });
    expect(r.effect).toBeNull();
    expect(r.state.notice).toBeNull();
  });

  it("a fresh roster keeps the selection on its account, wherever the list moved it", () => {
    const s = deckState({ at: 1 });
    const moved = view.withRoster(s, { ok: true, accounts: [ROWS[2], ROWS[0], ROWS[1], ROWS[3]] });
    expect(moved.at).toBe(2);
    const first = view.withRoster({ ...view.initialState(), side: "claude" }, { ok: true, accounts: [ROWS[1], ROWS[0]] });
    expect(first.at).toBe(1);
  });

  it("a notice that worked fades, a failure stays", () => {
    const ok = deckState({ notice: view.note("ok", "switched", NOW) });
    expect(text(view.tuiFrame(ok, { columns: 80, rows: 24, tone, g: U, now: NOW + view.NOTICE_MS + 1 }).lines)[22]).toBe("");
    const err = deckState({ notice: view.note("err", "could not", NOW) });
    expect(text(view.tuiFrame(err, { columns: 80, rows: 24, tone, g: U, now: NOW + 60 * 60_000 }).lines)[22]).toContain("could not");
  });
});

describe("an account's actions", () => {
  const key = (s: State, str: string | undefined, k: Row = {}) => view.tuiKey(s, str, { name: str, ...k }, { now: NOW, g: U });
  const ids = (s: State, r: Row) => view.menuItems(s, r).map((i: Row) => i.id);
  const enter = (s: State) => key(s, "\r", { name: "return" });
  const shows = (s: State, want: string) => text(frame(s, 100, 30).lines).some(l => l.includes(want));

  it("offers the deck's menu items, by the deck's rules", () => {
    const s = deckState();
    expect(ids(s, ROWS[1])).toEqual(["switch", "rename", "move", "share", "hold", "home", "remove"]);
    // The account in use: nothing to switch to, and it is not held out.
    expect(ids(s, ROWS[0])).toEqual(["rename", "move", "share", "home", "remove"]);
    // An expired login offers its sign-in where the switch would be.
    expect(view.menuItems(s, ROWS[2])[0].label).toBe("Sign in again");
    // Home and rotation say which way they go.
    expect(view.menuItems(s, ROWS[1]).find((i: Row) => i.id === "home").label).toBe("Remove home");
    expect(view.menuItems(s, ROWS[0]).find((i: Row) => i.id === "home").label).toBe("Set as home");
    expect(view.menuItems(s, ROWS[3]).find((i: Row) => i.id === "hold").label).toBe("Put back in rotation");
  });

  it("m opens it over the screen, the arrows walk it, esc and q close it without quitting", () => {
    let s = key(deckState({ at: 1 }), "m").state;
    expect(s.menu).toMatchObject({ num: 2, view: "menu", at: 0 });
    const lines = text(frame(s).lines);
    expect(lines.some(l => l.includes("╭─ #2 bob@home.example (home) ─"))).toBe(true);
    expect(lines.some(l => /│ › Switch to this account +enter │/.test(l))).toBe(true);
    expect(lines.some(l => /│ {3}Remove… +x │/.test(l))).toBe(true);
    s = key(s, undefined, { name: "down" }).state;
    expect(s.menu.at).toBe(1);
    expect(key(s, undefined, { name: "escape" }).state.menu).toBeNull();
    const q = key(s, "q");
    expect(q.state.menu).toBeNull();
    expect(q.effect).toBeNull();
    // Enter on an item is the item: the switch, here.
    expect(enter({ ...s, menu: { ...s.menu, at: 0 } }).effect).toEqual({ type: "switch", account: ROWS[1] });
  });

  it("reaches home and rotation straight from the list, through the deck only", () => {
    expect(key(deckState({ at: 1 }), "h").effect).toEqual({ type: "home", account: ROWS[1], set: false });
    expect(key(deckState({ at: 3 }), "h").effect).toEqual({ type: "home", account: ROWS[3], set: true });
    expect(key(deckState({ at: 1 }), "o").effect).toEqual({ type: "hold", account: ROWS[1], out: true });
    expect(key(deckState({ at: 3 }), "o").effect).toEqual({ type: "hold", account: ROWS[3], out: false });
    const inUse = key(deckState({ at: 0 }), "o");
    expect(inUse.effect).toBeNull();
    expect(inUse.state.notice.text).toBe("#1 alice@corp.example (work) is in use — hold another account out, or switch first");
    const noDeck = key(deckState({ deck: null, at: 1 }), "h");
    expect(noDeck.effect).toBeNull();
    expect(noDeck.state.notice.text).toBe("the account's actions go through the deck — d starts one");
  });

  it("x asks before removing, and only y removes", () => {
    const s = key(deckState({ at: 1 }), "x").state;
    expect(s.menu).toMatchObject({ num: 2, view: "remove" });
    expect(shows(s, "Remove #2 bob@home.example (home)?")).toBe(true);
    expect(shows(s, "deletes this account's stored login")).toBe(true);
    expect(key(s, "y").effect).toEqual({ type: "remove", account: ROWS[1] });
    const kept = key(s, "n");
    expect(kept.effect).toBeNull();
    expect(kept.state.menu.view).toBe("menu");
    expect(key(deckState({ at: 1 }), undefined, { name: "delete" }).state.menu.view).toBe("remove");
    // The account in use is said to stay signed in until the next switch.
    expect(shows(key(deckState({ at: 0 }), "x").state, "It is the account in use")).toBe(true);
  });

  it("renames in a field: typed, checked as claude-swap checks it, empty takes the alias away", () => {
    let s = key(deckState({ at: 1 }), "n").state;
    expect(s.menu).toMatchObject({ view: "rename", draft: "home" });
    s = key(s, undefined, { name: "u", ctrl: true }).state;
    for (const c of "side job") s = key(s, c).state;
    expect(shows(s, "› side job▏")).toBe(true);
    expect(enter(s).effect).toEqual({ type: "alias", account: ROWS[1], alias: "side job" });
    const bad = enter({ ...s, menu: { ...s.menu, draft: "-x" } });
    expect(bad.effect).toBeNull();
    expect(bad.state.menu.error).toContain("not starting with -");
    expect(shows(bad.state, "starting with -")).toBe(true);
    expect(enter({ ...s, menu: { ...s.menu, draft: "" } }).effect).toEqual({ type: "alias", account: ROWS[1], alias: "" });
    // The alias it already has closes the field without asking anything.
    const same = enter({ ...s, menu: { ...s.menu, draft: "home" } });
    expect(same.effect).toBeNull();
    expect(same.state.menu).toBeNull();
    // q is a letter here, not a way out; esc goes back to the menu.
    expect(key(s, "q").state.menu.draft).toBe("side jobq");
    expect(key(s, undefined, { name: "escape" }).state.menu.view).toBe("menu");
  });

  it("moves to a slot, saying who is there before it asks", () => {
    let s = key(deckState({ at: 1 }), "v").state;
    s = key(s, "a").state;
    expect(s.menu.draft).toBe("");
    s = key(s, "3").state;
    expect(shows(s, "slot 3 holds #3 carol@side.example")).toBe(true);
    expect(enter(s).effect).toEqual({ type: "move", account: ROWS[1], slot: 3 });
    s = key(key(s, undefined, { name: "backspace" }).state, "7").state;
    expect(shows(s, "slot 7 is free")).toBe(true);
    const here = enter({ ...s, menu: { ...s.menu, draft: "2" } });
    expect(here.effect).toBeNull();
    expect(here.state.notice.text).toBe("#2 bob@home.example (home) is already in slot 2");
    expect(enter({ ...s, menu: { ...s.menu, draft: "0" } }).state.menu.error).toBe("a slot is a number from 1 to 999");
  });

  it("waits while the deck works, and closes when its account is gone", () => {
    const s = key(deckState({ at: 1 }), "m").state;
    const busy = { ...s, busy: { text: "removing", since: NOW } };
    expect(key(busy, "x")).toEqual({ state: busy, effect: null });
    const gone = view.withRoster(s, { ok: true, accounts: ROWS.filter(r => r.num !== 2) });
    expect(key(gone, undefined, { name: "down" }).state.menu).toBeNull();
  });
});

describe("the Codex side", () => {
  const key = (s: State, str: string | undefined, k: Row = {}) => view.tuiKey(s, str, { name: str, ...k }, { now: NOW, g: U });
  const enter = (s: State) => key(s, "\r", { name: "return" });
  const onCodex = (over: State = {}) => key(codexState(over), "c").state;
  const lines = (s: State, cols = 100, rows = 30, unicode = true, profile?: string) => text(frame(s, cols, rows, unicode, profile).lines);

  it("puts Claude | Codex at the top once the deck has a Codex account, and c turns the list over", () => {
    expect(lines(deckState(), 100, 30, false, "none")[0]).toMatch(/^ {2}ccdeck 3\.46\.0 {2,3}Sessions.{1,3}Claude\]? /);
    expect(lines(codexState(), 100, 30, false, "none")[0]).toMatch(/^ {2}ccdeck 3\.46\.0 {2,3}Sessions \[Claude\] Codex /);
    const s = onCodex();
    expect(s.side).toBe("codex");
    // The first look lands on the account Codex runs on.
    expect(s.codexAt).toBe(0);
    const shown = lines(s, 100, 30, false, "none");
    expect(shown[0]).toMatch(/^ {2}ccdeck 3\.46\.0 {2,3}Sessions {1,2}Claude \[Codex\] /);
    expect(shown.some(l => l.includes("ann@openai.example"))).toBe(true);
    expect(shown.some(l => l.includes("alice@corp.example"))).toBe(false);
    expect(shown.at(-1)).toContain("left/right tabs");
    // And back, the Claude selection where it was.
    const back = key(s, "c").state;
    expect(back.side).toBe("claude");
    expect(back.at).toBe(0);
    expect(key(s, undefined, { name: "left" }).state.side).toBe("claude");
    expect(key(codexState(), undefined, { name: "right" }).state.side).toBe("codex");
  });

  it("offers the arrows for the tabs in the footer, where a tab bar is walked anywhere else", () => {
    const foot = (s: State, unicode = true) => lines(s, 120, 30, unicode, "none").at(-1);
    // Sessions and Claude are always two tabs: the arrows are always offered.
    expect(foot(deckState())).toMatch(/←→ +tabs/);
    for (const s of [codexState(), onCodex(), view.withLan(deckState(), LAN), lanState()]) {
      expect(foot(s)).toMatch(/←→ +tabs/);
      // c and l are shortcuts the keys page lists, not the way in.
      expect(foot(s)).not.toMatch(/\bc +(Codex|Claude)\b|\bl +(network|accounts)\b/);
    }
    expect(foot(codexState(), false)).toMatch(/left\/right +tabs/);
  });

  it("says why there is no Codex side, and opens an empty one to add the first account", () => {
    expect(key(deckState(), undefined, { name: "right" })).toEqual({ state: deckState(), effect: null });
    expect(key(deckState(), "c").state.notice.text).toBe("this deck does not serve Codex accounts — an update of ccdeck brings them");
    expect(key(deckState({ deck: null }), "c").state.notice.text).toBe("the Codex accounts are the deck's — d starts one");
    const empty = key(deckState({ codex: { profiles: [], revision: 0, live: null } }), "c").state;
    expect(empty.side).toBe("codex");
    expect(lines(empty).some(l => inside(l) === "no Codex accounts yet — + signs one in")).toBe(true);
  });

  it("draws each account's windows by their own length, the held-out mark and a signed-out account's word", () => {
    const shown = lines(onCodex());
    const ann = inside(shown.find(l => l.includes("ann@openai.example") && !l.includes("#1"))!);
    expect(ann).toMatch(/^› ● 1 +ann@openai\.example +7d .* 63%/);
    expect(ann).not.toMatch(/ 5h /);
    const ben = inside(shown.find(l => l.includes("ben@openai.example") && !l.includes("#2"))!);
    expect(ben).toMatch(/2 ‖ side {2}ben@openai\.example +5h .* 12% .* 7d .* 40%/);
    expect(inside(shown.find(l => l.includes("cal@openai.example"))!)).toMatch(/cal@openai\.example +not signed in$/);
    // The detail: in use, the plan, the reading's age; Codex Auto-switch's state on the list's foot.
    expect(shown.some(l => /^╭─ #1 ann@openai\.example ─+ in use · Plus · read 30s ago ─╮$/.test(l))).toBe(true);
    expect(shown.some(l => /^╰─+ Auto-switch off ─╯$/.test(l))).toBe(true);
  });

  it("says what is wrong with a signed-out account, in the deck's words", () => {
    const shown = lines(onCodex({ codexAt: 2 }));
    expect(shown.some(l => inside(l).startsWith("not signed in — this account has no Codex login yet"))).toBe(true);
  });

  it("does not draw a reading taken for an earlier login of the account", () => {
    const s = onCodex({ codexQuota: { ...CQUOTA, [CXA]: { ...CQUOTA[CXA], identityVersion: "v-old" } } });
    expect(inside(lines(s).find(l => l.includes("ann@openai.example") && !l.includes("#1"))!)).toMatch(/not read yet$/);
  });

  it("calls a reading stale as the panel does: too old, or the last one failed — not by the deck's own flag", () => {
    const at = (q: Row, now = NOW) => codexRows({ ...codexState(), codexQuota: { [CXA]: q } }, now)[0].stale;
    expect(at({ ...CQUOTA[CXA], stale: true })).toBe(false);
    expect(at(CQUOTA[CXA], NOW + 20 * 60_000)).toBe(true);
    expect(at({ ok: false, reason: "http_429", lastGood: CQUOTA[CXA] })).toBe(true);
  });

  it("keeps the last good reading, stale, when a reading fails", () => {
    const s = onCodex({ codexQuota: { ...CQUOTA, [CXA]: { ok: false, reason: "http_429", lastGood: CQUOTA[CXA] } } });
    const shown = lines(s);
    expect(inside(shown.find(l => l.includes("ann@openai.example") && !l.includes("#1"))!)).toMatch(/rate limited$/);
    expect(shown.some(l => /^│ 7d .* 63%/.test(l))).toBe(true);
  });

  it("enter switches Codex to the account, through the deck; a signed-out one is signed in instead", () => {
    const s = onCodex({ codexAt: 1 });
    const sw = enter(s);
    expect(sw.effect).toMatchObject({ type: "switch", account: { codex: true, id: CXB, num: 2 } });
    expect(enter(onCodex()).state.notice.text).toBe("Codex already runs on #1 ann@openai.example");
    const signIn = enter(onCodex({ codexAt: 2 }));
    expect(signIn.effect).toBeNull();
    expect(signIn.state.codexSignin).toEqual({ id: CXC, name: "#3 cal@openai.example", adding: false, started: false, login: null });
  });

  it("says what a switch did to the running Codex, and names /model when the account lacks the conversation's model", () => {
    const said = (live: Row) => codexLiveSaid(live, "#2 ben@openai.example");
    expect(said({ state: "applied", continuation: "manual_required", reason: "native_model_unavailable" }))
      .toEqual({ tone: "warn", text: "switched to #2 ben@openai.example — it lacks the conversation's model; choose one with /model in Codex" });
    expect(said({ state: "applied", continuation: "manual_required", reason: "native_continue_unconfirmed" }))
      .toEqual({ tone: "warn", text: "switched to #2 ben@openai.example — automatic continuation could not be confirmed; check the conversation" });
    expect(said({ state: "applied", continuation: "automatic" }))
      .toEqual({ tone: "ok", text: "switched to #2 ben@openai.example — connected Codex conversations use it now" });
  });

  it("offers the deck's Codex menu, by its rules", () => {
    const items = (at: number) => view.menuItems(onCodex(), codexRows(onCodex())[at]).map((i: Row) => i.label);
    const s = key(onCodex({ codexAt: 1 }), "m").state;
    expect(s.menu).toMatchObject({ id: CXB, view: "menu" });
    expect(lines(s).some(l => /│ › Switch to this account +enter │/.test(l))).toBe(true);
    // The default, Codex's own login: no switch, no rotation, no removal.
    expect(items(0)).toEqual(["Sign in again", "Rename…", "Share…", "Set as home"]);
    // Added in the deck and held out: everything, the way back into rotation among it.
    expect(items(1)).toEqual(["Switch to this account", "Sign in again", "Rename…", "Share…", "Put back in rotation", "Set as home", "Remove…"]);
    // Signed out: no switch to it, its sign-in first, and no login to share.
    expect(items(2)).toEqual(["Sign in", "Rename…", "Hold out of rotation", "Set as home", "Remove…"]);
    // Home is Codex Auto-switch's: not offered before it is read, removable once set.
    const unread = onCodex({ codexAuto: null });
    expect(view.menuItems(unread, codexRows(unread)[0]).map((i: Row) => i.label)).toEqual(["Sign in again", "Rename…", "Share…"]);
    const homed = onCodex({ codexAuto: { ...CAUTO, homeId: CXB } });
    expect(view.menuItems(homed, codexRows(homed)[1]).map((i: Row) => i.label)).toContain("Remove home");
  });

  it("h sets or removes a Codex home, and the list marks it with ⌂", () => {
    expect(key(onCodex(), "h").effect).toMatchObject({ type: "home", account: { codex: true, id: CXA }, set: true });
    const homed = onCodex({ codexAuto: { ...CAUTO, homeId: CXB }, codexAt: 1 });
    expect(view.homeSlot(homed)).toBe(2);
    expect(key(homed, "h").effect).toMatchObject({ type: "home", account: { id: CXB }, set: false });
    expect(lines(homed).some(l => /⌂ +ben@openai\.example|2 ⌂ /.test(l))).toBe(true);
    // Claude's home (slot 2 in the fixture) never shows on the Codex side.
    expect(view.homeSlot({ ...homed, side: "claude" })).toBe(2);
    expect(view.homeSlot(onCodex())).toBeNull();
    expect(key(onCodex({ codexAuto: null }), "h").state.notice.text).toBe("Codex Auto-switch is not read yet — home waits for it");
  });

  it("holds out, renames and removes through the keys, and says what Codex has not got", () => {
    expect(key(onCodex({ codexAt: 1 }), "o").effect).toMatchObject({ type: "hold", account: { id: CXB }, out: false });
    expect(key(onCodex({ codexAt: 2 }), "o").effect).toMatchObject({ type: "hold", account: { id: CXC }, out: true });
    expect(key(onCodex(), "v").state.notice.text).toBe("Codex accounts have no slots — the list is the deck's order");
    expect(key(onCodex(), "x").state.notice.text).toBe("#1 ann@openai.example is Codex's own login — only accounts added in the deck can be removed");
    const remove = key(onCodex({ codexAt: 1 }), "x").state;
    expect(remove.menu).toMatchObject({ id: CXB, view: "remove" });
    expect(lines(remove).some(l => l.includes("kept aside in the deck's data folder"))).toBe(true);
    expect(key(remove, "y").effect).toMatchObject({ type: "remove", account: { id: CXB } });
    let rename = key(onCodex({ codexAt: 1 }), "n").state;
    expect(rename.menu).toMatchObject({ view: "rename", draft: "side" });
    rename = key(rename, "/").state;
    const slash = enter(rename);
    expect(slash.effect).toBeNull();
    expect(slash.state.menu.error).toBe("a name cannot hold a slash");
    expect(enter({ ...rename, menu: { ...rename.menu, draft: "work stuff" } }).effect).toMatchObject({ type: "alias", account: { id: CXB }, alias: "work stuff" });
  });

  it("a and b are Codex Auto-switch's and Codex's room on its side", () => {
    expect(key(onCodex(), "a").effect).toEqual({ type: "auto", enabled: true, codex: true });
    // ben is held out and cal signed out: ann, in use, has the most room.
    expect(key(onCodex({ codexAt: 2 }), "b").state).toMatchObject({ codexAt: 0, notice: { text: "Codex already runs on the most room: #1 ann@openai.example" } });
    const roomy = onCodex({ codexAuto: { ...CAUTO, heldOut: [] } });
    expect(key(roomy, "b").state).toMatchObject({ codexAt: 1, notice: { text: "enter switches Codex to #2 ben@openai.example (side) — the most room" } });
  });

  it("keeps the selection on its account when the list changes, and goes back to Claude when the deck goes", () => {
    const s = onCodex({ codexAt: 1 });
    const reordered = view.withCodex(s, { ...CODEX, profiles: [CODEX.profiles[1], CODEX.profiles[0], CODEX.profiles[2]] });
    expect(reordered.codexAt).toBe(0);
    const gone = view.withCodex(s, null);
    expect(gone.side).toBe("claude");
    expect(lines(gone)[0]).toContain("Claude");
  });

  it("the sign-in shows the link and the code, and leaving it lets the deck's login go", () => {
    let s = key(onCodex(), "+").state;
    expect(s.codexSignin).toMatchObject({ id: null, adding: true, started: false });
    expect(lines(s).some(l => l.includes("Add a Codex account"))).toBe(true);
    const start = enter(s);
    expect(start.effect).toEqual({ type: "codex-signin-start" });
    s = { ...start.state, codexSignin: { ...start.state.codexSignin, id: CXC, login: CODE_PAGE } };
    const f = frame(s, 100, 30);
    const shown = text(f.lines);
    expect(shown.some(l => l.trim() === "ABCD-EFGH")).toBe(true);
    expect(f.run).toMatchObject({ rows: 1 });
    expect(stripAnsi(f.run!.text)).toBe("https://auth.openai.com/codex/device");
    expect(shown.some(l => l.includes("14 min left"))).toBe(true);
    // Nothing is typed here: letters do nothing, esc lets the login go.
    expect(key(s, "a")).toEqual({ state: s, effect: null });
    const left = key(s, undefined, { name: "escape" });
    expect(left.state.codexSignin).toBeNull();
    expect(left.effect).toEqual({ type: "codex-signin-cancel", id: CXC });
    // Done: enter closes it; failed: enter tries again.
    const done = { ...s, codexSignin: { ...s.codexSignin, login: { state: "done" }, account: "cal@openai.example" } };
    expect(lines(done).some(l => l.includes("Signed in as cal@openai.example"))).toBe(true);
    expect(enter(done).effect).toEqual({ type: "codex-signin-done" });
    const failed = { ...s, codexSignin: { ...s.codexSignin, login: { state: "expired", reason: "code_expired" } } };
    expect(lines(failed).some(l => l.includes("The code expired before it was entered"))).toBe(true);
    expect(enter(failed).effect).toEqual({ type: "codex-signin-start" });
  });
});

describe("the Local network", () => {
  const key = (s: State, str: string | undefined, k: Row = {}) => view.tuiKey(s, str, { name: str, ...k }, { now: NOW, g: U });
  const enter = (s: State) => key(s, "\r", { name: "return" });
  const space = (s: State) => key(s, " ", { name: "space" });
  const lines = (s: State, cols = 100, rows = 40, unicode = true, profile?: string) => text(frame(s, cols, rows, unicode, profile).lines);
  /** The Network list with `id` selected. */
  const at = (id: string, over: State = {}, lan: Row = {}) => lanState({ lanSel: id, ...over }, lan);

  it("is a tab of its own once the deck serves it: l opens it, and l goes back where it came from", () => {
    const s = view.withLan(deckState(), LAN);
    expect(lines(s, 100, 30, false, "none")[0]).toMatch(/^ {2}ccdeck 3\.46\.0 {2,3}Sessions \[Claude\] Network 1 /);
    const open = key(s, "l").state;
    expect(open.side).toBe("lan");
    expect(lines(open, 100, 30, false, "none")[0]).toMatch(/\[Network 1\]/);
    expect(key(open, "l").state.side).toBe("claude");
    // From Codex's list, l comes back to Codex's.
    const codex = { ...view.withLan(codexState(), LAN), side: "codex", codexAt: 0 };
    const fromCodex = key(codex, "l").state;
    expect(key(fromCodex, "l").state.side).toBe("codex");
    // The arrows walk the tabs and stop at either end; c goes back to the accounts.
    expect(key(codex, undefined, { name: "right" }).state.side).toBe("lan");
    expect(key(fromCodex, undefined, { name: "right" }).state.side).toBe("lan");
    expect(key(fromCodex, undefined, { name: "left" }).state.side).toBe("codex");
    expect(key(fromCodex, "c").state.side).toBe("claude");
    // A deck without it, and none at all, say so.
    expect(key({ ...deckState(), lanMissing: true }, "l").state.notice.text).toBe("this deck has no Local network — an update of ccdeck brings it");
    expect(key(deckState({ deck: null }), "l").state.notice.text).toBe("Local network is the deck's — d starts one");
  });

  it("lists the switch, this deck, the decks — the one asking first — what it shares and how it pairs", () => {
    const shown = lines(lanState());
    const order = ["Sync with paired decks", "This deck  desk", "Decks ─", "kitchen-pc  wants to pair", "laptop",
      "studio-mac  online", "192.168.1.50:54340  trying", "nas-box  not paired yet", "guest-laptop  you said no",
      "Share these accounts ─", "[✓] alice@corp.example", "[ ] bob@home.example", "Show paired decks which",
      "Send the login this deck", "Pairing ─", "[ ] Pair new decks only by invite", "Automatic pairing", "[✓] Ask every deck", "[✓] Say yes to every deck"];
    const where = order.map(t => shown.findIndex(l => l.includes(t)));
    expect(where.every(i => i > 0)).toBe(true);
    expect(where).toEqual([...where].sort((a, b) => a - b));
    expect(lines(lanState(), 100, 40, true, "none")[0]).toMatch(/\[Network 1\]/);
    expect(shown.find(l => l.includes("Sync with paired decks"))).toContain("1 deck is waiting for your answer");
    expect(shown.find(l => l.includes("This deck"))).toContain("192.168.1.39:54340");
    // Off, the decks go: nothing reaches them. What it shares can still be set.
    const off = lines(lanState({}, { enabled: false }));
    expect(off.find(l => l.includes("Sync with paired decks"))).toMatch(/\[ \] Sync with paired decks +Off/);
    expect(off.some(l => l.includes("kitchen-pc"))).toBe(false);
    expect(off.some(l => l.includes("[✓] alice@corp.example"))).toBe(true);
  });

  it("moves over the rows that do something, and the footer says what keys do on each", () => {
    const foot = (s: State) => lines(s).at(-1);
    let s = lanState();
    expect(foot(s)).toContain("space  turn off");
    s = key(s, "j").state;
    expect(s.lanSel).toBe("self");
    expect(foot(s)).toContain("n  rename this deck");
    s = key(s, undefined, { name: "down" }).state;
    expect(s.lanSel).toBe("deck:pend-1");
    expect(foot(s)).toMatch(/enter +accept +x +decline/);
    expect(key(s, undefined, { name: "up" }).state.lanSel).toBe("self");
    expect(key(lanState(), "G").state.lanSel).toBe("autoAccept");
    // The row the arrows are on is the one drawn selected. It was none: the
    // list compared rows built twice by identity, so moving showed nothing.
    const SELECT = "\x1b[44;97m";
    const marked = (s: State, cols = 100, rows = 40) => frame(s, cols, rows, true, "ansi16").lines
      .filter((l: string) => l.includes(SELECT) && stripAnsi(l).startsWith("│")).map((l: string) => stripAnsi(l));
    expect(marked(lanState())).toEqual([expect.stringContaining("Sync with paired decks")]);
    expect(marked(key(lanState(), "j").state)).toEqual([expect.stringContaining("This deck")]);
    expect(marked(at("deck:pend-1"))).toEqual([expect.stringContaining("kitchen-pc")]);
    expect(marked(at("share:alice@corp.example@@org-1"))).toEqual([expect.stringContaining("alice@corp.example")]);
    // On a short screen the list scrolls to it, however far down it is.
    expect(marked(at("autoAccept"), 80, 16)).toEqual([expect.stringContaining("Say yes to every deck")]);
    // The accounts' keys do nothing here.
    for (const k of ["a", "b", "1", "m", "h", "o", "v"]) expect(key(at("deck:peer-1"), k).effect).toBeNull();
  });

  it("turns the switch and each setting through the deck's settings, as the setup dialog does", () => {
    expect(space(lanState()).effect).toMatchObject({ type: "lan-prefs", patch: { enabled: false } });
    expect(enter(lanState({}, { enabled: false })).effect).toMatchObject({ type: "lan-prefs", patch: { enabled: true } });
    expect(space(at("shareActive")).effect).toMatchObject({ patch: { shareActive: false } });
    expect(space(at("sendInUse")).effect).toMatchObject({ patch: { sendInUse: false } });
    expect(space(at("inviteOnly")).effect).toMatchObject({ patch: { pairingMode: "invite" } });
    expect(space(at("inviteOnly", {}, { pairingMode: "invite" })).effect).toMatchObject({ patch: { pairingMode: "automatic" } });
    expect(space(at("autoAsk")).effect).toMatchObject({ patch: { autoAsk: false } });
    // Invite-only pauses the automatic ones, as the dialog does.
    const paused = space(at("autoAccept", {}, { pairingMode: "invite" }));
    expect(paused.effect).toBeNull();
    expect(paused.state.notice.text).toBe("Paused while this deck pairs only by invite. Turn that off above to use it.");
    const ts = { tailscale: { found: true, running: true, on: true, ask: false, accept: true, login: null, devices: 2 } };
    expect(lines(lanState({}, ts)).some(l => /\[✓\] Look for my devices +2 online · your Tailscale account/.test(l))).toBe(true);
    expect(space(at("tailscale", {}, ts)).effect).toMatchObject({ patch: { tailscale: false } });
    expect(space(at("tailscaleAsk", {}, ts)).effect).toMatchObject({ patch: { tailscaleAsk: true } });
  });

  it("ticks an account to share, sending the whole list with the keys of other decks kept", () => {
    const share = space(at("share:bob@home.example@@org-2")).effect;
    expect(share).toMatchObject({ type: "lan-prefs", patch: { shared: ["someone@gone.example@@org-x", "alice@corp.example@@org-1", "bob@home.example@@org-2"] } });
    const unshare = space(at("share:alice@corp.example@@org-1")).effect;
    expect(unshare.patch).toEqual({ shared: ["someone@gone.example@@org-x"] });
    expect(unshare.said).toBe("alice@corp.example is no longer offered — a copy a deck already has stays there");
  });

  it("answers a deck's request, checks, names and unpairs a paired one, asks a nearby one, lets a declined one ask again", () => {
    expect(enter(at("deck:pend-1")).effect).toMatchObject({ type: "lan-peer", action: "accept", fp: "pend-1", said: "paired with kitchen-pc" });
    expect(key(at("deck:pend-1"), "x").effect).toMatchObject({ type: "lan-peer", action: "dismiss", fp: "pend-1" });
    expect(enter(at("deck:peer-1")).effect).toMatchObject({ type: "lan-sync", fp: "peer-1" });
    // One that only calls in has no address to call.
    expect(enter(at("deck:peer-2")).state.notice.text).toMatch(/^There is no address here to call it on/);
    const unpair = key(at("deck:peer-1"), "x").state;
    expect(unpair.lanForm).toMatchObject({ view: "unpair", fp: "peer-1", name: "studio-mac" });
    expect(lines(unpair).some(l => l.includes("Unpair studio-mac?"))).toBe(true);
    expect(key(unpair, "n").state.lanForm).toBeNull();
    expect(key(unpair, "y").effect).toMatchObject({ type: "lan-peer", action: "unpair", fp: "peer-1" });
    let alias = key(at("deck:peer-1"), "n").state;
    expect(alias.lanForm).toMatchObject({ view: "alias", fp: "peer-1", draft: "" });
    for (const c of "studio") alias = key(alias, c).state;
    expect(enter(alias).effect).toMatchObject({ type: "lan-peer", action: "alias", fp: "peer-1", name: "studio" });
    expect(enter(at("deck:str-1")).effect).toMatchObject({ type: "lan-peer", action: "accept", fp: "str-1" });
    // Invite-only: a nearby deck takes an invite instead.
    const invite = enter(at("deck:str-1", {}, { pairingMode: "invite" }));
    expect(invite.effect).toMatchObject({ type: "lan-invite", action: "make" });
    expect(invite.state.lanForm).toMatchObject({ view: "invite" });
    expect(enter(at("deck:dec-1")).effect).toMatchObject({ type: "lan-peer", action: "allow", fp: "dec-1" });
    // An address being tried: x stops it, the others' addresses kept.
    expect(key(at("deck:192.168.1.50:54340", { lanPrefs: { manual: ["10.0.0.9:54340", "192.168.1.50:54340"] } }), "x").effect)
      .toMatchObject({ type: "lan-prefs", patch: { manual: ["10.0.0.9:54340"] } });
    expect(key(at("deck:peer-1"), "r").effect).toMatchObject({ type: "lan-sync" });
    expect(key(at("deck:peer-1"), "r").effect.fp).toBeUndefined();
  });

  it("names this deck, empty taking the name back to the machine's", () => {
    let s = key(at("self"), "n").state;
    expect(s.lanForm).toEqual({ view: "name", draft: "desk", error: null });
    for (let i = 0; i < 4; i++) s = key(s, undefined, { name: "backspace" }).state;
    expect(enter(s).effect).toMatchObject({ type: "lan-prefs", patch: { name: "" }, said: "other decks see this one by its machine's name" });
  });

  it("adds a deck by its address, refusing what it cannot dial, or pairs with an invite", () => {
    const add = key(lanState(), "+").state;
    expect(add.lanForm).toEqual({ view: "add", at: 0, error: null });
    expect(lines(add).some(l => l.includes("They type this deck's own address into the same field"))).toBe(true);
    let s = key(add, "a").state;
    expect(s.lanForm.view).toBe("address");
    const type = (st: State, t: string) => [...t].reduce((x, c) => key(x, c).state, st);
    expect(enter(type(s, "fe80::1")).state.lanForm.error).toBe("Too many colons to split. Use that deck's IPv4 address or its name, like 192.168.1.5:54340.");
    expect(enter(type(s, "studio")).state.lanForm.error).toBe("Add the port too, like studio:54340.");
    expect(enter(type(s, "192.168.1.50:54340")).state.lanForm.error).toBe("This deck already calls that address.");
    expect(enter(type(s, "192.168.1.20:54340")).state.lanForm.error).toBe("Already paired with studio-mac at that address.");
    expect(enter(type(s, " 10.0.0.7:5000 ")).effect).toMatchObject({ type: "lan-prefs", patch: { manual: ["192.168.1.50:54340", "10.0.0.7:5000"] } });
    // Esc goes back to the three ways, then closes.
    s = key(s, undefined, { name: "escape" }).state;
    expect(s.lanForm.view).toBe("add");
    expect(key(s, undefined, { name: "escape" }).state.lanForm).toBeNull();
    // Paste an invite.
    s = key(add, "p").state;
    expect(enter(type(s, "hello")).state.lanForm.error).toBe("That is not an invite — paste the whole line they sent you.");
    expect(enter(type(s, INVITE.token)).effect).toEqual({ type: "lan-invite", action: "join", token: INVITE.token, doing: "joining with the invite" });
    // Invite-only: no address.
    const only = key(lanState({}, { pairingMode: "invite" }), "+").state;
    expect(only.lanForm.at).toBe(1);
    expect(key(only, "a").state.lanForm.error).toBe("Adding by address is off while this deck pairs only by invite.");
  });

  it("shows an invite to send as a page, its text one run edge to edge, and x cancels it", () => {
    const made = key(lanState(), "+").state;
    const make = key(made, "i");
    expect(make.effect).toMatchObject({ type: "lan-invite", action: "make" });
    const page = { ...make.state, lan: { ...make.state.lan, invite: INVITE } };
    const f = frame(page, 80, 24);
    expect(f.run).not.toBeNull();
    expect(stripAnsi(f.run.text)).toBe(INVITE.token);
    expect(text(f.lines).some(l => l.includes("Send this to them  · 9:00 left"))).toBe(true);
    expect(text(f.lines).at(-1)).toMatch(/x +cancel it +esc +close/);
    expect(key(page, "x").effect).toMatchObject({ type: "lan-invite", action: "withdraw" });
    expect(key(page, undefined, { name: "escape" }).state.lanForm).toBeNull();
  });

  it("says what stops other decks finding this one, with the commands that open the way", () => {
    const shown = lines(lanState({}, {
      reach: { blocked: true, text: "Other decks cannot reach this one: the firewall drops what comes in.", steps: ["sudo ufw allow 54340/tcp"] },
      lanTunneled: true, tailscale: { found: false, exitNode: false },
    }), 120, 40);
    expect(shown.some(l => l.includes("! Other decks cannot reach this one: the firewall drops what comes in."))).toBe(true);
    expect(shown.some(l => l.includes("$ sudo ufw allow 54340/tcp"))).toBe(true);
    expect(shown.some(l => l.includes("This machine sends its local network through a VPN"))).toBe(true);
  });

  it("leaves the tab when the deck goes, and keys that need the deck say so", () => {
    const s = lanState();
    expect(view.withLan(s, null).side).toBe("claude");
    expect(space({ ...s, deck: null }).state.notice.text).toBe("Local network is the deck's — d starts one");
    expect(space({ ...s, busy: { text: "sharing x", since: NOW } }).state.notice.text).toBe("sharing x — one thing at a time");
  });
});

describe("the sign-in", () => {
  const key = (s: State, str: string | undefined, k: Row = {}) => view.tuiKey(s, str, { name: str, ...k }, { now: NOW, g: U });
  const enter = (s: State) => key(s, "\r", { name: "return" });
  const esc = (s: State) => key(s, undefined, { name: "escape" });
  /** The page's words as one text, the borders and the wrapping off. */
  const prose = (lines: string[]) => text(lines).map(l => inside(l).trim()).filter(Boolean).join(" ");

  it("+ opens it, and is refused where no sign-in could end well", () => {
    expect(key(deckState(), "+").state.signin).toMatchObject({ email: null, started: false, code: "" });
    const told = (s: State) => { const r = key(s, "+"); expect(r.state.signin).toBeNull(); return r.state.notice; };
    expect(told(deckState({ deck: null })).text).toBe("accounts are added through the deck — d starts one");
    expect(told(deckState({ busy: { text: "switching to #2", since: NOW } })).text).toContain("one thing at a time");
    const noCswap = view.withRoster(deckState(), { ok: false, reason: "no_cswap" }, ["claude-swap is not installed"]);
    expect(told(noCswap)).toMatchObject({ tone: "err", text: "claude-swap is not installed" });
    // No accounts yet is where the first one comes from.
    const none = view.withRoster(deckState(), { ok: false, reason: "no_accounts" }, ["no accounts yet"]);
    expect(key(none, "+").state.signin).not.toBeNull();
    expect(text(frame(none).lines).some(l => inside(l) === "no Claude accounts yet — + signs one in")).toBe(true);
  });

  it("says what will happen first: enter asks for the link, esc and q go back", () => {
    const s = key(deckState(), "+").state;
    const lines = text(frame(s).lines);
    // The Add dialog's two tabs on its border, the one shown first.
    expect(lines[1]).toMatch(/^╭─ Add a Claude account ─+ Sign in · Paste a share ─╮$/);
    expect(inside(lines[2])).toBe("Sign in to Anthropic");
    expect(prose(frame(s).lines)).toContain("anywhere else the page shows a code to paste here.");
    expect(prose(frame(s).lines)).toContain("the account you use now stays active.");
    expect(lines[23]).toMatch(/^ {2}enter +get the sign-in link +tab +paste a share +esc +back/);
    expect(enter(s).effect).toEqual({ type: "signin-start" });
    for (const back of [esc(s), key(s, "q")]) {
      expect(back.state.signin).toBeNull();
      expect(back.effect).toBeNull();
    }
    // An expired login is signed in again in place, for its own address.
    const again = enter(deckState({ at: 2 })).state;
    const said = text(frame(again).lines);
    expect(said[1]).toMatch(/^╭─ Sign in again ─/);
    expect(inside(said[2])).toBe("Sign in again as carol@side.example");
    expect(prose(frame(again).lines)).toContain("keeps its slot, its alias and its history");
  });

  it("follows the deck's stages, the one under way spinning", () => {
    const stages = (login: Row) => text(frame(signingIn(login)).lines).slice(2, 6).map(inside);
    expect(stages({ state: "awaiting_url", url: null })).toEqual([
      expect.stringMatching(/^\S {2}Asking the claude CLI for a sign-in link$/),
      "·  Approve in your browser", "·  Confirm who signed in", "·  Save the credentials",
    ]);
    expect(stages(WAITING_CODE).slice(0, 2)).toEqual(["✓  Sign-in link ready", expect.stringMatching(/^\S {2}Waiting for you to approve in the browser$/)]);
    expect(stages({ ...WAITING_CODE, state: "registering", step: "confirm" })[2]).toMatch(/^\S {2}Confirming who signed in$/);
    expect(stages({ ...WAITING_CODE, state: "registering", step: "restore" })[3]).toMatch(/^\S {2}Saving the credentials$/);
    expect(stages({ state: "done", account: { num: 5 } })).toEqual(["✓  Sign-in link ready", "✓  Approved in the browser", "✓  Sign-in confirmed", "✓  Credentials saved"]);
    // A failure is marked where it happened.
    expect(view.signinStage({ started: true, login: { state: "failed", step: "save" } })).toEqual({ failed: "save" });
    expect(view.signinStage({ started: true, login: { state: "failed", url: LOGIN_URL } })).toEqual({ failed: "approve" });
    expect(view.signinStage({ started: true, login: { state: "failed" } })).toEqual({ failed: "link" });
    // A flow the deck no longer has ended where it was last seen.
    const gone = view.withLogin(signingIn(WAITING_CODE), { state: "idle" });
    expect(view.signinStage(gone.signin)).toEqual({ failed: "approve", vanished: true });
    expect(view.signinRunning(gone.signin)).toBe(false);
    expect(prose(frame(gone).lines)).toContain("The sign-in ended before it finished — the deck restarted, or it was cancelled elsewhere.");
    // The deck is asked more often while it writes the account.
    expect(view.signinPollMs(signingIn(WAITING_CODE).signin)).toBe(1_500);
    expect(view.signinPollMs(signingIn({ ...WAITING_CODE, state: "registering" }).signin)).toBe(400);
  });

  it("draws the link whole, as one run the terminal wraps, the code's field under it", () => {
    const f = frame(signingIn(WAITING_CODE));
    const lines = text(f.lines);
    expect(lines[1]).toMatch(/^╭─ Add a Claude account ─+ 5 min left ─╮$/);
    expect(f.run).toMatchObject({ rows: Math.ceil(LOGIN_URL.length / 80), full: LOGIN_URL.length % 80 === 0 });
    expect(stripAnsi(f.run.text)).toBe(LOGIN_URL);
    expect(lines.slice(f.run.row, f.run.row + f.run.rows).join("")).toBe(LOGIN_URL);
    expect(lines[f.run.row - 1]).toBe("  Open this link in any browser and approve the sign-in:");
    expect(lines).toContain("  › ▏");
    expect(lines[23]).toMatch(/^ {2}enter +send the code +ctrl\+o +copy the link +tab +link alone +esc +cancel$/);
    // Where the terminal knows links, the run is one: OSC 8 around it.
    expect(frame(signingIn(WAITING_CODE), 80, 24, true, "ansi16", true).run.text).toContain(`\x1b]8;;${LOGIN_URL}`);
    expect(text(frame(signingIn(WAITING_CODE), 80, 24, false).lines)).toContain("  > _");
    // A last piece that reaches the last column says so: clearing the row would take its last character.
    const exact = "https://x.example/" + "a".repeat(80 * 2 - 18);
    expect(frame(signingIn({ ...WAITING_CODE, url: exact })).run).toMatchObject({ rows: 2, full: true });
  });

  it("draws a link it cannot vouch for as a warning, never as a run", () => {
    for (const url of ["http://claude.ai/oauth", `https://claude.ai/\x1b]8;;evil\x07x`, "https://claude.ai/a b", 42]) {
      const f = frame(signingIn({ ...WAITING_CODE, url }));
      expect(f.run).toBeNull();
      expect(prose(f.lines)).toContain("the deck's sign-in link could not be shown — sign in from its Accounts panel");
    }
  });

  it("gives way on a short screen, the link and the field last of all", () => {
    const short = text(frame(signingIn(WAITING_CODE), 80, 16).lines);
    expect(short.join("")).toContain(LOGIN_URL);
    expect(short).toContain("  › ▏");
    expect(short.some(l => l.includes("is not kept"))).toBe(false);
    expect(frame(signingIn(WAITING_CODE), 40, 12).run).toMatchObject({ rows: Math.ceil(LOGIN_URL.length / 40) });
    // A link that cannot fit whole is no link at all: it says so.
    const long = `${LOGIN_URL}&scope_more=${"x".repeat(120)}`;
    const tiny = frame(signingIn({ ...WAITING_CODE, url: long }), 40, 12);
    expect(tiny.run).toBeNull();
    expect(prose(tiny.lines)).toContain(`make the window taller to see the sign-in link — it needs ${Math.ceil(long.length / 40)} rows`);
    expect(text(tiny.lines)).toContain("  › ▏");
  });

  it("takes the code as typed or pasted, q and all, and enter sends it once", () => {
    let s = signingIn(WAITING_CODE);
    for (const ch of ["a", "q", "-", "Z", "9"]) s = key(s, ch).state;
    expect(s.signin.code).toBe("aq-Z9");
    expect(key(s, undefined, { name: "backspace" }).state.signin.code).toBe("aq-Z");
    expect(key(s, "u", { name: "u", ctrl: true }).state.signin.code).toBe("");
    // A space, a tab or a control key is not a character of a code.
    for (const [str, k] of [[" ", { name: "space" }], ["\t", { name: "tab" }], ["\x1b[A", { name: "up" }]] as [string, Row][]) {
      expect(key(s, str, k).state.signin.code).toBe("aq-Z9");
    }
    expect(key(s, "x".repeat(5_000)).state.signin.code).toHaveLength(1_024);
    const sent = enter(s);
    expect(sent.effect).toEqual({ type: "signin-code", code: "aq-Z9" });
    expect(sent.state.signin.sending).toBe(true);
    expect(text(frame(sent.state).lines).some(l => l.includes("aq-Z9  sending the code…"))).toBe(true);
    expect(enter(sent.state).effect).toBeNull();
    expect(enter(signingIn(WAITING_CODE)).effect).toBeNull();
    // Before the link there is no field to type into.
    expect(key(signingIn({ state: "awaiting_url", url: null }), "a").state.signin.code).toBe("");
  });

  it("puts a refused code's reason under the field, for the next one", () => {
    const why = "that code was not accepted — copy it again from the browser";
    const lines = text(frame(signingIn({ ...WAITING_CODE, error: why })).lines);
    expect(lines[lines.indexOf("  › ▏") + 1]).toBe(`  ✗  ${why}`);
    // What the CLI printed is shown, never obeyed: no escape reaches the terminal.
    const hostile = frame(signingIn({ ...WAITING_CODE, error: "rejected\x1b]0;owned\x07 \x1b[2Jcode\nagain" }, {}, "x\x1b[31m@y.example"), 80, 24, true, "none");
    expect(hostile.lines.join("")).not.toContain("\x1b");
    expect(text(hostile.lines)).toContain("  ✗  rejected ]0;owned [2Jcode again");
    // On a console that draws ASCII alone, the deck's own sentence is ASCII too.
    expect(text(frame(signingIn({ ...WAITING_CODE, error: why }), 80, 24, false).lines)).toContain("  x  that code was not accepted - copy it again from the browser");
  });

  it("esc lets go of the deck's sign-in while it waits, and not once it writes the account", () => {
    for (const login of [{ state: "awaiting_url", url: null }, WAITING_CODE]) {
      const r = esc(signingIn(login));
      expect(r.effect).toEqual({ type: "signin-cancel" });
      expect(r.state.signin).toBeNull();
    }
    const saving = esc(signingIn({ ...WAITING_CODE, state: "registering", step: "save" }));
    expect(saving.effect).toBeNull();
    expect(saving.state.signin).not.toBeNull();
    expect(saving.state.notice.text).toBe("saving the account — a moment");
    // q is a character of the code there, and quits nowhere on the page but the first.
    expect(key(signingIn(WAITING_CODE), "q").effect).toBeNull();
    expect(key(signingIn(WAITING_CODE), "c", { name: "c", ctrl: true }).effect).toEqual({ type: "quit" });
  });

  it("says how it ended: added, refreshed, or why not, and enter tries again", () => {
    const added = signingIn({ state: "done", account: { num: 5, email: "eve@new.example", added: true }, restored: true });
    const said = prose(frame(added).lines);
    expect(said).toContain("✓  Account 5 added");
    expect(said).toContain("eve@new.example is in the rotation. The account you were using is still active.");
    expect(enter(added)).toMatchObject({ state: { signin: null }, effect: { type: "signin-done", account: { num: 5, email: "eve@new.example" } } });
    expect(esc(added).effect?.type).toBe("signin-done");
    const again = signingIn({ state: "done", account: { num: 3, email: "carol@side.example", added: false }, restored: true }, {}, "carol@side.example");
    expect(text(frame(again).lines).join("\n")).toContain("✓  Credentials refreshed");
    // The one outcome nobody may miss: the account in use did not go back.
    const moved = signingIn({ state: "done", account: { num: 5, email: "eve@new.example" }, restored: false, activeAccount: { num: 5, email: "eve@new.example" } });
    expect(prose(frame(moved).lines)).toContain("This machine is now signed in as eve@new.example — the account you were using could not be put back.");

    const failed = signingIn({ ...WAITING_CODE, state: "failed", error: "the sign-in window expired" });
    const lines = text(frame(failed).lines);
    expect(inside(lines[3])).toBe("✗  The sign-in did not finish in the browser");
    expect(lines).toContain("  The sign-in window expired.");
    expect(lines[23]).toMatch(/^ {2}enter +try again +esc +back/);
    expect(enter(failed).effect).toEqual({ type: "signin-start" });
    expect(esc(failed)).toMatchObject({ state: { signin: null }, effect: { type: "signin-cancel", quiet: true } });
    // A start the deck refused holds nothing of ours to let go of.
    const refused = signingIn({ state: "failed", error: "another sign-in is saving an account right now", local: true });
    expect(esc(refused)).toMatchObject({ state: { signin: null }, effect: null });
  });
});

// What the person carries to the browser on their own machine — Claude's link,
// Codex's one-time code — sent to the terminal's clipboard on a key, said to
// be sent and never said to have landed, or shown alone for a selection.
describe("copying what the sign-in gives", () => {
  const key = (s: State, str: string | undefined, k: Row = {}) => view.tuiKey(s, str, { name: str, ...k }, { now: NOW, g: U });
  const ctrlO = (s: State) => key(s, "\x0f", { name: "o", ctrl: true });
  const tab = (s: State) => key(s, "\t", { name: "tab" });
  const enter = (s: State) => key(s, "\r", { name: "return" });
  const esc = (s: State) => key(s, undefined, { name: "escape" });
  const codexPage = (login: Row = CODE_PAGE) =>
    codexState({ side: "codex", codexSignin: { id: CXC, name: "#3 cal@openai.example", adding: false, started: true, login } });
  const SENT = "sent to your terminal's clipboard — if nothing pastes, tab shows it alone";
  const SENT_ALONE = "sent to your terminal's clipboard — if nothing pastes, select it here";
  const prose = (lines: string[]) => text(lines).map(l => l.trim()).filter(Boolean).join(" ");

  it("ctrl+o sends Claude's link, and the page says it was sent, not that it landed", () => {
    const s = signingIn(WAITING_CODE);
    const r = ctrlO(s);
    expect(r.effect).toEqual({ type: "copy", text: LOGIN_URL });
    expect(r.state.notice).toMatchObject({ tone: "info", text: SENT, until: null });
    // Not a character of the code.
    expect(r.state.signin.code).toBe("");
    const lines = text(frame(r.state).lines);
    expect(lines[22]).toBe(`  →  ${SENT}`);
    expect(lines[23]).toMatch(/^ {2}enter +send the code +ctrl\+o +copy the link +tab +link alone +esc +cancel$/);
    // The notice names neither the link nor anything of it.
    expect(r.state.notice.text).not.toContain("https");
    // A letter on this page is the code's, c included.
    expect(key(s, "c").effect).toBeNull();
    expect(key(s, "c").state.signin.code).toBe("c");
  });

  it("c sends Codex's code, as does the Claude page's ctrl+o", () => {
    const s = codexPage();
    const r = key(s, "c");
    expect(r.effect).toEqual({ type: "copy", text: "ABCD-EFGH" });
    expect(r.state.notice).toMatchObject({ tone: "info", text: SENT, until: null });
    expect(ctrlO(s).effect).toEqual({ type: "copy", text: "ABCD-EFGH" });
    const lines = text(frame(r.state, 100, 30).lines);
    expect(lines.at(-2)).toBe(`  →  ${SENT}`);
    expect(lines.at(-1)).toMatch(/^ {2}c +copy the code +tab +code alone +esc +cancel$/);
  });

  it("keeps the copy keys and a whole hint on a narrow screen, a phone over SSH", () => {
    // enter goes first: the page itself says to press it after the paste.
    const claude = ctrlO(signingIn(WAITING_CODE)).state;
    const at64 = text(frame(claude, 64, 24).lines);
    expect(at64.at(-1)).toMatch(/^ {2}ctrl\+o +copy the link +tab +link alone +esc +cancel$/);
    const at40 = text(frame(claude, 40, 12).lines);
    expect(at40.at(-1)).toMatch(/^ {2}ctrl\+o +copy the link +esc +cancel$/);
    // The long hint would be cut at 40 columns; the short one says the same, whole.
    expect(at40.at(-2)).toBe("  →  sent — if not, tab shows it alone");
    expect(text(frame(claude, 80, 24).lines).at(-2)).toBe(`  →  ${SENT}`);
    const alone = ctrlO(tab(signingIn(WAITING_CODE)).state).state;
    expect(text(frame(alone, 40, 12).lines).at(-2)).toBe("  →  sent — if not, select it here");
    const codex = key(codexPage(), "c").state;
    const narrow = text(frame(codex, 40, 12).lines);
    expect(narrow.at(-1)).toMatch(/^ {2}c +copy the code +esc +cancel$/);
    expect(narrow.at(-2)).toBe("  →  sent — if not, tab shows it alone");
  });

  it("is not offered, and does nothing, while there is no link or code to copy", () => {
    const claude = [
      key(deckState(), "+").state,
      signingIn({ state: "awaiting_url", url: null }),
      signingIn({ ...WAITING_CODE, url: "http://claude.ai/oauth" }),
      signingIn({ ...WAITING_CODE, state: "registering", step: "save" }),
      signingIn({ ...WAITING_CODE, state: "failed", error: "the sign-in window expired" }),
      signingIn({ state: "done", account: { num: 5, email: "eve@new.example", added: true }, restored: true }),
    ];
    for (const s of claude) {
      expect(ctrlO(s).effect).toBeNull();
      expect(tab(s).state.signin?.alone).toBeFalsy();
      expect(text(frame(s).lines)[23]).not.toMatch(/copy|alone/);
    }
    const codex = [
      codexState({ side: "codex", codexSignin: { id: null, name: null, adding: true, started: false, login: null } }),
      codexPage({ state: "starting" }),
      codexPage({ ...CODE_PAGE, code: null }),
      codexPage({ ...CODE_PAGE, code: "AB CD" }),
      codexPage({ state: "expired", reason: "code_expired" }),
      codexPage({ state: "done" }),
    ];
    for (const s of codex) {
      for (const r of [key(s, "c"), ctrlO(s)]) expect(r.effect?.type).not.toBe("copy");
      expect(tab(s).state.codexSignin?.alone).toBeFalsy();
      expect(text(frame(s, 100, 30).lines).at(-1)).not.toMatch(/copy|alone/);
    }
  });

  it("tab shows Claude's link alone: from the first column, nothing inserted, nothing else on its rows", () => {
    const s = tab(signingIn(WAITING_CODE)).state;
    expect(s.signin.alone).toBe(true);
    for (const [columns, rows] of [[80, 24], [40, 12], [160, 50]]) {
      for (const unicode of [true, false]) {
        const f = frame(s, columns, rows, unicode);
        const lines = text(f.lines);
        expect(stripAnsi(f.run.text)).toBe(LOGIN_URL);
        expect(lines.slice(f.run.row, f.run.row + f.run.rows).join("")).toBe(LOGIN_URL);
        expect(lines[f.run.row].startsWith("https://")).toBe(true);
        expect(lines[f.run.row - 1].endsWith(":")).toBe(true);
        expect(lines[f.run.row + f.run.rows]).toBe("");
        // No panel, no field, no spinner: nothing on screen moves under a selection.
        const around = lines.filter((_, i) => i < f.run.row || i >= f.run.row + f.run.rows).slice(0, -1);
        expect(around.join("\n")).not.toMatch(/[╭╰│›▏|]|\+-|min left|[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);
      }
    }
    const lines = text(frame(s).lines);
    expect(lines[23]).toMatch(/^ {2}ctrl\+o +copy the link +esc +back$/);
    expect(prose(lines)).toContain("The sign-in keeps waiting: tab or esc goes back to it, and a code pasted here goes into its field.");
    expect(prose(lines)).toContain("Some terminals do not allow it, and tmux lets it through only with set -g set-clipboard on.");
    // From here ctrl+o copies too, and says the link is right here to select.
    const r = ctrlO(s);
    expect(r.effect).toEqual({ type: "copy", text: LOGIN_URL });
    expect(r.state.notice.text).toBe(SENT_ALONE);
    expect(r.state.signin.alone).toBe(true);
  });

  it("tab shows Codex's code alone on its row, the link on its own above it", () => {
    const s = tab(codexPage()).state;
    expect(s.codexSignin.alone).toBe(true);
    for (const [columns, rows] of [[80, 24], [40, 12]]) {
      const f = frame(s, columns, rows);
      const lines = text(f.lines);
      // The whole row, nothing before or after it.
      expect(lines).toContain("ABCD-EFGH");
      expect(stripAnsi(f.run.text)).toBe("https://auth.openai.com/codex/device");
      expect(lines[f.run.row]).toBe("https://auth.openai.com/codex/device");
      expect(lines.indexOf("ABCD-EFGH")).toBeGreaterThan(f.run.row);
      expect(lines.join("\n")).not.toMatch(/[╭╰│]|min left/);
    }
    expect(text(frame(s).lines)[23]).toMatch(/^ {2}c +copy the code +esc +back$/);
    expect(prose(frame(s).lines)).toContain("Codex keeps waiting for the code: tab or esc goes back.");
    const r = key(s, "c");
    expect(r.effect).toEqual({ type: "copy", text: "ABCD-EFGH" });
    expect(r.state.notice.text).toBe(SENT_ALONE);
  });

  it("goes back to the page with the sign-in still waiting: nothing cancelled, nothing sent", () => {
    const alone = tab(signingIn(WAITING_CODE)).state;
    for (const back of [esc(alone), tab(alone), enter(alone)]) {
      expect(back.effect).toBeNull();
      expect(back.state.signin).toMatchObject({ started: true, alone: false, code: "", sending: false });
      expect(view.signinRunning(back.state.signin)).toBe(true);
      expect(text(frame(back.state).lines)).toContain("  › ▏");
    }
    // A code pasted while the link is alone goes into the field, the page back.
    let s = alone;
    for (const ch of ["q", "a", "-", "Z"]) s = key(s, ch).state;
    expect(s.signin).toMatchObject({ alone: false, code: "qa-Z" });
    expect(enter(s).effect).toEqual({ type: "signin-code", code: "qa-Z" });
    // From the page, esc lets go of the deck's sign-in, as it always did.
    expect(esc(s).effect).toEqual({ type: "signin-cancel" });

    const calone = tab(codexPage()).state;
    for (const back of [esc(calone), tab(calone), enter(calone), key(calone, "q")]) {
      expect(back.effect).toBeNull();
      expect(back.state.codexSignin).toMatchObject({ id: CXC, started: true, alone: false, login: CODE_PAGE });
    }
    expect(key(calone, "a")).toEqual({ state: calone, effect: null });
    expect(esc(codexPage()).effect).toEqual({ type: "codex-signin-cancel", id: CXC });
  });

  it("says it was sent while the value is on the page, and not past it", () => {
    const sent = ctrlO(signingIn(WAITING_CODE)).state;
    const noticeOf = (s: State) => text(frame(s).lines)[22];
    expect(noticeOf(sent)).toBe(`  →  ${SENT}`);
    // The code was taken: no link on the page, and no notice about one.
    expect(noticeOf(view.withLogin(sent, { ...WAITING_CODE, state: "registering", step: "save" }))).toBe("");
    // A fresh start is a fresh link: neither the notice nor the old one's view comes back.
    const failed = view.withLogin({ ...sent, signin: { ...sent.signin, alone: true } }, { ...WAITING_CODE, state: "failed", error: "the sign-in window expired" });
    const again = enter(failed);
    expect(again.effect).toEqual({ type: "signin-start" });
    expect(again.state.notice).toBeNull();
    expect(again.state.signin.alone).toBe(false);
    expect(esc(failed).state.notice).toBeNull();
    expect(esc(sent).state.notice).toBeNull();
    // It says where to look next, which tab changes: in or out, it goes.
    expect(tab(sent).state.notice).toBeNull();
    expect(tab(ctrlO(tab(signingIn(WAITING_CODE)).state).state).state.notice).toBeNull();
    expect(tab(key(codexPage(), "c").state).state.notice).toBeNull();
    // Another notice is not taken away with the page.
    const told = { ...signingIn(WAITING_CODE), notice: view.note("warn", "something else", NOW) };
    expect(esc(told).state.notice?.text).toBe("something else");

    const csent = key(codexPage(), "c").state;
    expect(esc(csent).state.notice).toBeNull();
    const cdone = { ...csent, codexSignin: { ...csent.codexSignin, login: { state: "done" } } };
    expect(text(frame(cdone, 100, 30).lines).at(-2)).toBe("");
    const cagain = enter({ ...csent, codexSignin: { ...csent.codexSignin, alone: true, login: { state: "expired", reason: "code_expired" } } });
    expect(cagain.state.notice).toBeNull();
    expect(cagain.state.codexSignin.alone).toBe(false);
  });

  it("the screen sends one OSC 52 of the value's UTF-8, bare, only while it is up, and then writes the frame whole", () => {
    const value = "https://a.example/ü?x=1";
    expect(clipboardSequence(value)).toBe(`\x1b]52;c;${Buffer.from(value, "utf8").toString("base64")}\x07`);
    const writes: string[] = [];
    const screen = createScreen((s: string) => writes.push(s), { held: false });
    screen.copy("before");
    expect(writes).toEqual([]);
    screen.enter();
    screen.paint(["one", "two"]);
    const n = writes.length;
    screen.copy(value);
    expect(writes.slice(n)).toEqual([clipboardSequence(value)]);
    // Not tmux's passthrough as well: that would set the clipboard twice.
    expect(writes.join("")).not.toContain("\x1bP");
    // A terminal that printed the sequence instead of taking it has it painted over.
    screen.paint(["one", "two"]);
    expect(writes.at(-1)).toContain("\x1b[2J");
    screen.leave();
    screen.copy("after");
    expect(writes.join("").split("\x1b]52;").length - 1).toBe(1);
  });
});

describe("sharing accounts", () => {
  const key = (s: State, str: string | undefined, k: Row = {}) => view.tuiKey(s, str, { name: str, ...k }, { now: NOW, g: U });
  const enter = (s: State) => key(s, "\r", { name: "return" });
  const esc = (s: State) => key(s, undefined, { name: "escape" });
  const tab = (s: State) => key(s, "\t", { name: "tab" });
  const space = (s: State) => key(s, " ", { name: "space" });
  const down = (s: State) => key(s, undefined, { name: "down" });
  const paste = (s: State, str: string) => key(s, str, { name: "paste" });
  const lines = (s: State, cols = 100, rows = 30, unicode = true) => text(frame(s, cols, rows, unicode).lines);
  const shows = (s: State, want: string, cols = 100, rows = 30) => lines(s, cols, rows).some(l => l.includes(want));
  const onCodex = (over: State = {}) => key(codexState(over), "c").state;
  const SENT = "sent to your terminal's clipboard — if nothing pastes, tab shows it alone";
  const SENT_ALONE = "sent to your terminal's clipboard — if nothing pastes, select it here";
  const NAME_2 = "#2 bob@home.example (home)";

  it("offers Share… in an account's menu and e on the list, both asking for that one account", () => {
    expect(view.menuItems(deckState(), ROWS[1]).find((i: Row) => i.id === "share")).toEqual({ id: "share", key: "e", label: "Share…" });
    const want = { type: "share", codex: false, nums: [2], several: false, name: NAME_2 };
    expect(key(deckState({ at: 1 }), "e")).toMatchObject({ effect: { ...want, from: "list" } });
    const menu = key(deckState({ at: 1 }), "m").state;
    expect(lines(menu).some(l => /│ {3}Share… +e │/.test(l))).toBe(true);
    expect(key(menu, "e").effect).toEqual({ ...want, from: "menu" });
    // The list's footer names it where there is room; the help always does.
    expect(lines(deckState(), 140, 30).at(-1)).toMatch(/ \+ {2}add {3}e {2}share /);
    expect(lines(deckState({ help: true }), 80, 24).some(l => /n {2}v {2}e {2}x +rename {2}· {2}move to a slot {2}· {2}share {2}· {2}remove/.test(l))).toBe(true);
    expect(lines(deckState({ help: true }), 80, 24).some(l => /\+ {2}E +add an account or paste one {2}· {2}share several/.test(l))).toBe(true);
  });

  it("shares a Codex account through Codex's own route, and not one with no login to share", () => {
    const s = onCodex();
    const rows = codexRows(s);
    expect(view.menuItems(s, rows[0]).map((i: Row) => i.label)).toContain("Share…");
    expect(view.menuItems(s, rows[2]).map((i: Row) => i.label)).not.toContain("Share…");
    // e opens Codex's picker with that account ticked: its warning is read
    // before a code is made, and enter makes it.
    const e = key(s, "e");
    expect(e.effect).toBeNull();
    expect(e.state.share).toMatchObject({ view: "pick", codex: true, picked: [CXA], protect: false });
    expect(enter(e.state).effect).toMatchObject({ type: "share", codex: true, ids: [CXA], protect: false, from: "pick", several: true });
    const signedOut = key({ ...s, codexAt: 2 }, "e");
    expect(signedOut.effect).toBeNull();
    expect(signedOut.state.notice.text).toMatch(/cal@openai\.example is not signed in — there is no login to share; i signs it in$/);
  });

  it("with no deck running, says sharing goes through the deck, as the other actions do", () => {
    const noDeck = deckState({ deck: null, at: 1 });
    const e = key(noDeck, "e");
    expect(e.effect).toBeNull();
    expect(e.state.notice.text).toBe("the account's actions go through the deck — d starts one");
    expect(key(noDeck, "E").state).toMatchObject({ share: null, notice: { text: "accounts are shared through the deck — d starts one" } });
    expect(key({ ...onCodex(), deck: null }, "E").state.notice.text).toBe("Codex accounts are shared through the deck — d starts one");
    expect(key(deckState({ busy: { text: "removing", since: NOW } }), "E").state.notice.text).toBe("removing — one thing at a time");
    // A deck gone while a page is up: the page says so where enter was pressed.
    const picking = { ...key(deckState(), "E").state, deck: null };
    expect(enter(picking)).toMatchObject({ effect: null, state: { share: { error: "sharing goes through the deck — esc, then d starts one" } } });
    const pasted = { ...deckState({ deck: null }), share: { ...share.openPaste(false), draft: BLOB } };
    expect(enter(pasted)).toMatchObject({ effect: null, state: { share: { error: "an import goes through the deck — esc, then d starts one" } } });
    const dead = { ...shownState({ expiresAt: NOW - 1 }), deck: null };
    expect(enter(dead)).toMatchObject({ effect: null, state: { share: { error: "a new share goes through the deck — esc, then d starts one" } } });
    const results = { ...resultsState(), deck: null };
    expect(key(down(results).state, "u")).toMatchObject({ effect: null, state: { share: { rowError: { text: "an update goes through the deck — esc, then d starts one" } } } });
  });

  it("shows the share whole, edge to edge, with its warning and how long another deck takes it", () => {
    const s = shownState();
    expect(s.menu).toBeNull();
    const f = frame(s, 100, 30);
    const l = text(f.lines);
    expect(l).toContain("  Share account  ·  1 account, ready to paste");
    expect(l).toContain("  this is the password · expires in 10m");
    // One run the terminal wraps: a selection takes it whole.
    expect(stripAnsi(f.run.text)).toBe(BLOB);
    expect(l.some(x => x.includes("Paste it into the other deck with + → Paste a share."))).toBe(true);
    expect(l.at(-1)).toMatch(/^ {2}c +copy +tab +text alone +esc +close$/);
    // Under a minute it counts seconds, by the deck's clock.
    expect(shows(shownState({ expiresAt: NOW + 42_000 }), "this is the password · expires in 42s")).toBe(true);
    expect(shows({ ...shownState({ expiresAt: NOW + 42_000 }), skew: 60_000 }, "This share has expired")).toBe(true);
    // Several, one of them not in it.
    const set = shownState({ several: true, count: 2, failed: [{ num: "3", email: "carol@side.example" }] });
    expect(shows(set, "Share accounts  ·  2 accounts, ready to paste")).toBe(true);
    expect(shows(set, "this is 2 passwords")).toBe(true);
    expect(shows(set, "One account is not in this bundle:")).toBe(true);
    expect(lines(set).some(x => /carol@side\.example {2}could not be exported/.test(x))).toBe(true);
    // A screen too short for the text says where it is instead of cutting it.
    const short = frame(s, 40, 12);
    expect(short.run).toBeNull();
    expect(text(short.lines).join(" ").replace(/ +/g, " ")).toMatch(/the text needs \d+ rows here — tab shows it alone, c sends it to your clipboard/);
  });

  it("c sends the share to the terminal's clipboard and says only that it was sent", () => {
    const s = shownState();
    for (const r of [key(s, "c"), key(s, "\x0f", { name: "o", ctrl: true }), enter(s)]) {
      expect(r.effect).toEqual({ type: "copy", text: BLOB });
      expect(r.state.notice).toMatchObject({ tone: "info", text: SENT, until: null, copy: true });
    }
    const after = key(s, "c").state;
    expect(lines(after).at(-2)).toBe(`  →  ${SENT}`);
    // esc closes the page, and the share and the copy's notice go with it.
    const closed = esc(after).state;
    expect(closed.share).toBeNull();
    expect(closed.notice).toBeNull();
    expect(JSON.stringify(closed)).not.toContain(BLOB.slice(8, 48));
    expect(key(s, "q").state.share).toBeNull();
  });

  it("tab shows the text alone, in parts where the screen cannot hold it, and the parts make the whole", () => {
    const alone = tab(shownState()).state;
    expect(alone.share).toMatchObject({ alone: true, part: 0 });
    const f = frame(alone, 100, 30);
    expect(text(f.lines)).toContain("  Select this text to copy it:");
    expect(stripAnsi(f.run.text)).toBe(BLOB);
    expect(text(f.lines).at(-1)).toMatch(/^ {2}c +copy +esc +back$/);
    const sent = key(alone, "c");
    expect(sent.effect).toEqual({ type: "copy", text: BLOB });
    expect(sent.state.notice.text).toBe(SENT_ALONE);
    for (const back of [esc(alone), tab(alone), enter(alone)]) expect(back.state.share).toMatchObject({ view: "shown", alone: false });
    // On 40x12 it takes several screens: n and p walk them, the loop telling the page how many.
    const { parts } = frame(alone, 40, 12);
    expect(parts).toBeGreaterThan(1);
    let s = { ...alone, share: { ...alone.share, parts } };
    expect(text(frame(s, 40, 12).lines).at(-1)).toMatch(/^ {2}←→ +parts +c +copy +esc +back$/);
    const got: string[] = [];
    for (let i = 0; i < parts; i++) {
      const at = frame(s, 40, 12);
      expect(text(at.lines).some(l => l.includes(`Part ${i + 1} of ${parts}`))).toBe(true);
      got.push(stripAnsi(at.run.text));
      s = key(s, "n").state;
    }
    expect(got.join("")).toBe(BLOB);
    expect(s.share.part).toBe(parts - 1);
    expect(key(s, undefined, { name: "left" }).state.share.part).toBe(parts - 2);
  });

  it("an expired share copies nothing, and enter asks for a new one of the same accounts", () => {
    const s = shownState({ expiresAt: NOW - 1_000, several: true, nums: [1, 3] });
    expect(shows(s, "This share has expired")).toBe(true);
    expect(shows(s, "Another deck will refuse this text now. Make a new one — the same accounts are still picked.")).toBe(true);
    expect(lines(s).at(-1)).toMatch(/^ {2}enter +make a new share +esc +close$/);
    const c = key(s, "c");
    expect(c.effect).toBeNull();
    expect(c.state.notice.text).toBe("this share has expired — enter makes a new one");
    expect(enter(s).effect).toEqual({ type: "share", codex: false, nums: [1, 3], from: "again", several: true });
  });

  it("E opens the picker with every account ticked; space and a choose, and enter asks for one share", () => {
    let s = key(deckState(), "E").state;
    expect(s.share).toMatchObject({ view: "pick", codex: false });
    expect(shows(s, "Which accounts go to the other ccdeck?")).toBe(true);
    expect(shows(s, "4 accounts — 4 sign-in tokens will be on your clipboard.")).toBe(true);
    expect(lines(s).some(l => /› \[✓\] work {2}alice@corp\.example/.test(l))).toBe(true);
    expect(enter(s).effect).toEqual({ type: "share", codex: false, nums: [1, 2, 3, 4], from: "pick", several: true });
    s = space(down(s).state).state;
    expect(lines(s).some(l => /› \[ \] home/.test(l))).toBe(true);
    expect(enter(s).effect).toEqual({ type: "share", codex: false, nums: [1, 3, 4], from: "pick", several: true });
    expect(lines(s).at(-1)).toMatch(/a +select all/);
    s = key(s, "a").state;
    expect(enter(s).effect.nums).toEqual([1, 2, 3, 4]);
    s = key(s, "a").state;
    expect(shows(s, "Nothing picked yet.")).toBe(true);
    expect(enter(s).effect).toBeNull();
    expect(esc(s).state.share).toBeNull();
  });

  it("the Codex picker starts with none ticked, as the Codex panel's does, and takes twenty at most", () => {
    let s = key(onCodex(), "E").state;
    expect(s.share).toMatchObject({ view: "pick", codex: true, picked: [] });
    expect(shows(s, "Share Codex accounts")).toBe(true);
    expect(enter(s).effect).toBeNull();
    s = space(s).state;
    expect(enter(s).effect).toEqual({ type: "share", codex: true, ids: [CXA], protect: false, from: "pick", several: true });
    const many = Array.from({ length: 21 }, (_, i) => cx(String(i).padStart(20, "0"), `u${i}@openai.example`));
    const full = { ...view.withCodex(deckState(), { ...CODEX, profiles: many }), side: "codex" };
    const over = enter({ ...full, share: share.openPick(true, { picked: many.map(p => p.id) }) });
    expect(over.effect).toBeNull();
    expect(over.state.share.error).toBe("Choose up to 20 accounts. Only ChatGPT logins stored in auth.json can be shared.");
  });

  it("a Codex login Windows guards opens the picker on it, offering to secure it first", () => {
    const e = { type: "share", codex: true, ids: [CXA], from: "list", several: false, name: "#1 ann@openai.example" };
    const why = share.shareTrouble({ ok: false, status: 409, body: { ok: false, reason: "windows_permissions_required" } }, { codex: true, fallback: "x" });
    const s = share.shareFailed(onCodex(), e, why, "windows_permissions_required", { note: view.note, now: NOW, g: U });
    expect(s.share).toMatchObject({ view: "pick", codex: true, picked: [CXA], protect: true, error: why });
    expect(lines(s).at(-1)).toMatch(/enter +secure and share/);
    expect(enter(s).effect).toMatchObject({ type: "share", ids: [CXA], protect: true });
  });

  it("a tick changed in Codex's picker drops the offer to secure first, and enter then shares as plainly asked", () => {
    const e = { type: "share", codex: true, ids: [CXA], from: "list", several: false, name: "#1 ann@openai.example" };
    const why = share.shareTrouble({ ok: false, status: 409, body: { ok: false, reason: "windows_permissions_required" } }, { codex: true, fallback: "x" });
    const guarded = share.shareFailed(onCodex(), e, why, "windows_permissions_required", { note: view.note, now: NOW, g: U });
    const off = space(guarded).state;
    expect(off.share).toMatchObject({ picked: [], protect: false, error: null });
    const on = space(off).state;
    expect(on.share).toMatchObject({ picked: [CXA], protect: false });
    expect(lines(on).at(-1)).toMatch(/enter +make the share/);
    expect(enter(on).effect).toMatchObject({ type: "share", ids: [CXA], protect: false });
  });

  it("a picker with nothing ticked offers no enter, and enter there sends nothing", () => {
    const none = key(key(deckState(), "E").state, "a").state;
    expect(share.pickedOf(none)).toEqual([]);
    expect(lines(none).at(-1)).not.toMatch(/enter/);
    expect(lines(none).at(-1)).toMatch(/a +select all/);
    expect(enter(none).effect).toBeNull();
    const codexNone = { ...onCodex(), share: share.openPick(true) };
    expect(lines(codexNone).at(-1)).not.toMatch(/enter/);
    expect(enter(codexNone).effect).toBeNull();
  });

  it("an expired share shown alone says so in place of the text's lead, and c copies nothing", () => {
    const dead = tab(shownState({ expiresAt: NOW - 1 })).state;
    expect(dead.share).toMatchObject({ alone: true });
    const said = text(frame(dead, 120, 30).lines).map(l => l.trim()).join(" ");
    expect(said).toContain("This share has expired — the other deck will refuse it. tab goes back, where enter makes a new one.");
    expect(text(frame(dead, 120, 30).lines).at(-1)).toMatch(/^ {2}esc +back$/);
    const c = key(dead, "c");
    expect(c.effect).toBeNull();
    expect(c.state.notice.text).toBe("this share has expired — tab goes back, where enter makes a new one");
    // On the page itself enter is right there.
    const page = key(shownState({ expiresAt: NOW - 1 }), "c");
    expect(page.effect).toBeNull();
    expect(page.state.notice.text).toBe("this share has expired — enter makes a new one");
  });

  it("claude-swap's own sentence for an account it could not export is said, unless it carries a share or a key", () => {
    const refused = (detail: string) => ({ ok: false, status: 500, body: { ok: false, reason: "export_failed", detail } });
    expect(share.shareTrouble(refused("account 2 has no stored login"), { fallback: "x", detail: true })).toBe("account 2 has no stored login");
    // Asked without it, and for every other answer, the reason's words.
    expect(share.shareTrouble(refused("account 2 has no stored login"), { fallback: "x" })).toBe("claude-swap could not export that account");
    for (const leak of [`cswap: ${BLOB}`, `refresh ${"k".repeat(48)}`, `${CBLOB}`]) {
      expect(share.shareTrouble(refused(leak), { fallback: "x", detail: true })).toBe("claude-swap could not export that account");
    }
    // A terminal's controls in it are spaces, and Codex never says its detail.
    expect(share.shareTrouble(refused("no\x1b]52;c;eA==\x07 login"), { fallback: "x", detail: true })).not.toMatch(/[\x00-\x1f]/);
    expect(share.shareTrouble({ ok: false, status: 500, body: { ok: false, detail: "plain words" } }, { codex: true, fallback: "x", detail: true }))
      .toBe("The transfer could not finish. Reload the accounts and try again.");
    // An account left out of a share made of several: its row says claude-swap's reason, or that it could not be exported.
    const s = shownState({}, { failed: [{ num: 3, email: "carol@side.example", detail: "no stored login" }, { num: 4, email: "dan@far.example", detail: BLOB }] });
    expect(s.share.failed).toEqual([{ num: "3", email: "carol@side.example", detail: "no stored login" }, { num: "4", email: "dan@far.example", detail: "" }]);
    expect(shows(s, "carol@side.example  no stored login")).toBe(true);
    expect(shows(s, "dan@far.example  could not be exported")).toBe(true);
    expect(JSON.stringify(s.share.failed)).not.toContain(BLOB.slice(8, 48));
  });

  it("says a refusal by its reason code, never by the deck's own text", () => {
    const leak = { ok: false, status: 500, body: { ok: false, reason: "import_failed", detail: `cswap: ${BLOB}`, error: BLOB } };
    expect(share.shareTrouble(leak, { fallback: "the import failed" })).toBe("claude-swap refused the import");
    expect(share.shareTrouble({ ...leak, body: { ...leak.body, reason: "something_new" } }, { fallback: "the import failed" })).toBe("the import failed");
    expect(share.shareTrouble({ ok: false, status: 404, body: null }, { fallback: "x", deck: { port: 4317 } })).toBe("the deck on 4317 predates sharing from here — an update of ccdeck brings it");
    expect(share.shareTrouble({ ok: false, status: 400, body: { ok: false, reason: "invalid_share", detail: CBLOB } }, { codex: true, fallback: "x" }))
      .toBe("Invalid share code. Paste the entire ccdeck-codex-v1. code, with no extra text.");
    expect(share.shareTrouble({ ok: false, status: 500, body: { ok: false, detail: CBLOB } }, { codex: true, fallback: "x" })).toBe("The transfer could not finish. Reload the accounts and try again.");
    // From the list a refusal is a notice: the account and the words.
    const e = { type: "share", codex: false, nums: [2], from: "list", several: false, name: NAME_2 };
    const why = share.shareTrouble({ ok: false, status: 500, body: { ok: false, reason: "timeout", detail: BLOB } }, { fallback: "x" });
    const s = share.shareFailed(deckState({ at: 1 }), e, why, "timeout", { note: view.note, now: NOW, g: U });
    expect(s.notice.text).toBe(`could not share ${NAME_2} — claude-swap took too long and was stopped — try again`);
    // From the menu, under it.
    const m = share.shareFailed(key(deckState({ at: 1 }), "m").state, { ...e, from: "menu" }, why, "timeout", { note: view.note, now: NOW, g: U });
    expect(m.menu.error).toBe(why);
    // An answer that is not a share as the deck makes one is not drawn.
    expect(share.shareMade(deckState(), e, { ok: true, blob: "ccdeck2:\x1b]52;c;eA==\x07" })).toBeNull();
    expect(share.shareMade(deckState(), e, { ok: true, blob: "" })).toBeNull();
  });

  it("+ then tab is the paste field: one bracketed paste whole, its newlines dropped, and enter imports it", () => {
    let s = key(deckState(), "+").state;
    expect(lines(s).at(-1)).toMatch(/^ {2}enter +get the sign-in link +tab +paste a share +esc +back$/);
    s = tab(s).state;
    expect(s.signin).toBeNull();
    expect(s.share).toMatchObject({ view: "paste", codex: false, draft: "" });
    expect(view.takesPaste(s)).toBe(true);
    const l = lines(s);
    expect(l.some(x => /^╭─ Add a Claude account ─+ Sign in · Paste a share ─╮$/.test(x))).toBe(true);
    expect(l.some(x => x.includes("Paste an account shared from another deck"))).toBe(true);
    expect(l.some(x => x.includes("› ▏ccdeck2:…"))).toBe(true);
    expect(l.at(-1)).toMatch(/^ {2}enter +import +tab +sign in +esc +close$/);
    // As a terminal brackets it: copied off wrapped rows, a newline at each row's end.
    s = paste(s, `${BLOB.slice(0, 99)}\n${BLOB.slice(99, 500)}\r\n${BLOB.slice(500)}\n`).state;
    expect(s.share.draft).toBe(BLOB);
    expect(shows(s, `${BLOB.length.toLocaleString("en-US")} characters`)).toBe(true);
    // Its two ends only: the field is not where it is read.
    expect(lines(s).join("")).not.toContain(BLOB.slice(0, 120));
    const r = enter(s);
    expect(r.effect).toEqual({ type: "share-import", codex: false, blob: BLOB });
    expect(r.state.share.sending).toBe(true);
    expect(shows(r.state, "claude-swap is adding the accounts in this share.")).toBe(true);
    // While it goes in, the field takes nothing more.
    expect(key(r.state, "x").state.share.draft).toBe(BLOB);
    expect(paste(r.state, "more").state.share.draft).toBe(BLOB);
    expect(esc(r.state).state.share).not.toBeNull();
  });

  it("the field takes typing too, and its keys: backspace, ctrl+u, tab back to the sign-in, esc out", () => {
    let s = { ...deckState(), share: share.openPaste(false) };
    for (const c of "ccdeck2:q") s = key(s, c).state;
    expect(s.share.draft).toBe("ccdeck2:q");
    s = key(s, undefined, { name: "backspace" }).state;
    expect(s.share.draft).toBe("ccdeck2:");
    expect(key(s, "\x15", { name: "u", ctrl: true }).state.share.draft).toBe("");
    expect(tab(s).state).toMatchObject({ share: null, signin: { started: false } });
    expect(esc(s).state.share).toBeNull();
    // No more than the import route reads, and the field says why it stopped.
    const long = paste(s, "A".repeat(70_000)).state.share;
    expect(long.draft).toHaveLength(63_900);
    expect(long.error).toBe("that is longer than a share can be — ctrl+u clears it, then paste the share alone");
    expect(enter({ ...s, share: { ...s.share, draft: "" } }).effect).toBeNull();
    // From "Sign in again", tab goes back to that account's sign-in.
    const again = tab(tab({ ...deckState(), signin: view.openSignin("carol@side.example") }).state).state;
    expect(again.signin.email).toBe("carol@side.example");
  });

  it("Codex's add page has the same second tab, and its import sends the list's revision", () => {
    let s = key(onCodex(), "+").state;
    expect(s.codexSignin).toMatchObject({ adding: true, started: false });
    expect(lines(s).at(-1)).toMatch(/tab +paste a share/);
    s = tab(s).state;
    expect(s.share).toMatchObject({ view: "paste", codex: true });
    expect(shows(s, "› ▏ccdeck-codex-v1.…")).toBe(true);
    s = paste(s, `${CBLOB}\n`).state;
    expect(enter(s).effect).toEqual({ type: "share-import", codex: true, blob: CBLOB, revision: 7 });
    const unread = { ...s, codex: { ...s.codex, revision: undefined } };
    expect(enter(unread)).toMatchObject({ effect: null, state: { share: { error: "reading the Codex accounts… try again in a moment" } } });
    expect(tab(s).state.codexSignin).toMatchObject({ adding: true, started: false });
    // A Codex code is longer than a Claude share may be.
    expect(paste({ ...s, share: share.openPaste(true) }, "A".repeat(70_000)).state.share.draft).toHaveLength(70_000);
  });

  it("a share made on the other tab is said as such, as it is pasted and on enter, and nothing goes to the deck", () => {
    const codexHere = paste({ ...deckState(), share: share.openPaste(false) }, `${CBLOB}\n`).state;
    expect(codexHere.share.error).toBe("that is a Codex share — paste it on the Codex tab");
    expect(shows(codexHere, "that is a Codex share — paste it on the Codex tab")).toBe(true);
    expect(enter(codexHere)).toMatchObject({ effect: null, state: { share: { error: "that is a Codex share — paste it on the Codex tab" } } });
    const claudeHere = paste({ ...onCodex(), share: share.openPaste(true) }, BLOB).state;
    expect(claudeHere.share.error).toBe("that is a Claude share — paste it on the Claude tab");
    expect(enter(claudeHere).effect).toBeNull();
    // Its own kind goes in as before, typed or pasted.
    expect(paste({ ...deckState(), share: share.openPaste(false) }, BLOB).state.share.error).toBeNull();
    expect(enter(paste({ ...deckState(), share: share.openPaste(false) }, BLOB).state).effect).toEqual({ type: "share-import", codex: false, blob: BLOB });
  });

  it("a paste goes as text only into a Network field: this deck's name, a name, an address, an invite", () => {
    for (const v of ["name", "alias", "address", "join"]) expect(view.takesText(lanState({ lanForm: { view: v, draft: "", error: null } }))).toBe(true);
    for (const v of ["add", "invite", "unpair"]) expect(view.takesText(lanState({ lanForm: { view: v, error: null } }))).toBe(false);
    expect(view.takesText(lanState())).toBe(false);
    expect(view.takesText({ ...deckState(), share: share.openPaste(false) })).toBe(false);
  });

  it("the import's results, account by account in the deck's words; u updates one already here", () => {
    let s = resultsState();
    const l = lines(s);
    expect(l.some(x => x.includes("1 of 3 imported, 1 already here, 1 did not arrive."))).toBe(true);
    expect(l.some(x => /› erin@new\.example +imported/.test(x))).toBe(true);
    expect(l.some(x => /bob@home\.example +already here/.test(x))).toBe(true);
    expect(l.some(x => /fay@far\.example +not imported/.test(x))).toBe(true);
    expect(l.at(-1)).toMatch(/^ {2}↑↓ +move +a +import another +enter +done$/);
    s = down(s).state;
    expect(shows(s, "u overwrites the stored login for bob@home.example with the one in this share.")).toBe(true);
    expect(lines(s).at(-1)).toMatch(/u +update anyway/);
    const u = key(s, "u");
    expect(u.effect).toEqual({ type: "share-update", key: "bob@home.example|org-2" });
    expect(shows(u.state, "updating…")).toBe(true);
    s = share.withUpdated(u.state, "bob@home.example|org-2", { email: "bob@home.example", org: "org-2", num: 2, state: "updated" });
    expect(lines(s).some(x => /bob@home\.example +updated/.test(x))).toBe(true);
    expect(key(s, "u").effect).toBeNull();
    // A Mac that could not read what arrived says so under the account.
    const mac = resultsState([{ email: "gus@mac.example", org: "", num: 6, state: "imported", check: "unreadable_here" }]);
    expect(shows(mac, "1 of 1 imported, Keychain locked on this Mac.")).toBe(true);
    expect(shows(mac, "claude-swap could not read the login keychain")).toBe(true);
    // a: another paste. Done: the page and its share go, the one account that came selected.
    expect(key(s, "a").state.share).toMatchObject({ view: "paste", draft: "" });
    const done = enter(s).state;
    expect(done.share).toBeNull();
    expect(done.at).toBe(4);
    expect(JSON.stringify(done)).not.toContain(BLOB.slice(8, 48));
  });

  it("Codex's results say what was added and what it already had", () => {
    const s = share.withImported({ ...onCodex(), share: share.openPaste(true) }, { codex: true, results: [{ id: CXA, status: "already_imported" }, { id: CXB, status: "imported" }] });
    const l = lines(s);
    expect(l.some(x => x.includes("Added: 1. Already imported: 1."))).toBe(true);
    expect(l.some(x => /ann@openai\.example +already imported/.test(x))).toBe(true);
    expect(l.some(x => /ben@openai\.example \(side\) +added/.test(x))).toBe(true);
    expect(key(s, "u").effect).toBeNull();
    expect(enter(s).state.share).toBeNull();
  });

  it("draws the pages in plain ASCII where the console has nothing more", () => {
    const pick = text(frame(key(deckState(), "E").state, 80, 24, false).lines);
    expect(pick.some(l => /> \[x\] work/.test(l))).toBe(true);
    expect(pick.some(l => l.includes("4 accounts - 4 sign-in tokens will be on your clipboard."))).toBe(true);
    const shown = frame(shownState(), 100, 30, false);
    expect(text(shown.lines)).toContain("  Share account  -  1 account, ready to paste");
    expect(stripAnsi(shown.run.text)).toBe(BLOB);
    expect(text(shown.lines).some(l => l.includes("Paste it into the other deck with + -> Paste a share."))).toBe(true);
    const field = text(frame({ ...deckState(), share: share.openPaste(false) }, 80, 24, false).lines);
    expect(field.some(l => /^\+- Add a Claude account -+ Sign in - Paste a share -\+$/.test(l))).toBe(true);
    expect(field.some(l => l.includes("> _ccdeck2:..."))).toBe(true);
    expect(text(frame(resultsState(), 80, 24, false).lines).at(-1)).toMatch(/^ {2}up\/down +move/);
  });

  it("never puts a share in a notice, whatever key is pressed on whatever page", () => {
    const secrets = [BLOB.slice(20, 60), CBLOB.slice(20, 60)];
    const pages: State[] = [
      shownState(), shownState({ expiresAt: NOW - 1 }), tab(shownState()).state, codexShown(), tab(codexShown()).state,
      { ...deckState(), share: { ...share.openPaste(false), draft: BLOB } },
      codexState({ side: "codex", share: { ...share.openPaste(true), draft: CBLOB } }),
      down(resultsState()).state,
    ];
    const presses: [string | undefined, Row][] = [
      ["c", {}], ["\x0f", { name: "o", ctrl: true }], ["\r", { name: "return" }], ["\t", { name: "tab" }], [undefined, { name: "escape" }],
      ["q", {}], ["n", {}], ["p", {}], ["u", {}], ["a", {}], [" ", { name: "space" }], [undefined, { name: "backspace" }], ["?", {}],
    ];
    for (const page of [...pages, ...pages.map(p => ({ ...p, deck: null })), ...pages.map(p => ({ ...p, busy: { text: "importing the share", since: NOW } }))]) {
      for (const [str, k] of presses) {
        const r = key(page, str, k);
        const said = [JSON.stringify(r.state.notice ?? null), text(frame(r.state, 100, 30).lines).at(-2) ?? "", JSON.stringify(r.state.share?.error ?? null)];
        if (r.effect && r.effect.type !== "copy" && r.effect.type !== "share-import") said.push(JSON.stringify(r.effect));
        for (const secret of secrets) for (const s of said) expect(s).not.toContain(secret);
      }
    }
  });
});

describe("the screen", () => {
  // A paste into a share's field comes whole between the terminal's brackets,
  // and only while that field is up: anywhere else a paste is keys, as before.
  it("brackets a paste only while asked, writes it once, and turns it off on the way out", () => {
    const writes: string[] = [];
    const screen = createScreen((s: string) => writes.push(s));
    screen.bracketPaste(true);
    expect(writes).toEqual([]);
    screen.enter();
    screen.bracketPaste(true);
    screen.bracketPaste(true);
    expect(writes.filter(w => w === PASTE_ON)).toHaveLength(1);
    screen.bracketPaste(false);
    expect(writes.at(-1)).toBe(PASTE_OFF);
    screen.bracketPaste(true);
    screen.leave();
    expect(writes.at(-1)!.startsWith(PASTE_OFF)).toBe(true);
    expect(writes.at(-1)).toContain(ALT_SCREEN_OFF);
    // A screen that never turned it on leaves it alone.
    const quiet: string[] = [];
    const plain = createScreen((s: string) => quiet.push(s));
    plain.enter();
    plain.leave();
    expect(quiet.join("")).not.toContain(PASTE_OFF);
  });

  it("writes only the rows that changed, and everything after a resize", () => {
    const writes: string[] = [];
    const screen = createScreen((s: string) => writes.push(s));
    screen.enter();
    expect(writes[0]).toContain(ALT_SCREEN_ON);
    screen.paint(["one", "two", "three"]);
    expect(writes.at(-1)).toContain("\x1b[1;1Hone");
    expect(writes.at(-1)).toContain("\x1b[3;1Hthree");
    const before = writes.length;
    screen.paint(["one", "two", "three"]);
    expect(writes.length).toBe(before);
    screen.paint(["one", "TWO", "three"]);
    expect(writes.at(-1)).toContain("\x1b[2;1HTWO");
    expect(writes.at(-1)).not.toContain("one");
    screen.invalidate();
    screen.paint(["one", "TWO", "three"]);
    expect(writes.at(-1)).toContain("\x1b[1;1Hone");
  });

  // A sign-in link, written edge to edge with wrapping on so the terminal
  // knows it for one line: one a mouse copies whole and a click opens.
  it("writes a frame's run with wrapping on, and again only when it changed", () => {
    const writes: string[] = [];
    const screen = createScreen((s: string) => writes.push(s), { held: false });
    screen.enter();
    const run = { row: 1, rows: 2, text: "https://a.example/0123456789", full: false };
    screen.paint(["title", "https://a.example/01", "23456789", "below"], run);
    const first = writes.at(-1)!;
    expect(first).toContain(`\x1b[2;1H\x1b[0m${WRAP_ON}https://a.example/0123456789\x1b[0m${WRAP_OFF}\x1b[K`);
    // Its rows are the run's: not written a second time, cut, over it.
    expect(first).not.toContain("\x1b[3;1H");
    expect(first).toContain("\x1b[4;1Hbelow");
    const before = writes.length;
    screen.paint(["title", "https://a.example/01", "23456789", "below"], run);
    expect(writes.length).toBe(before);
    screen.paint(["title", "https://a.example/01", "23456789", "BELOW"], run);
    expect(writes.at(-1)).not.toContain(WRAP_ON);
    // A run gone leaves its rows marked as wrapped in the terminal, joined to
    // the row above for selecting and for finding links: the screen is cleared
    // and written whole, the one erase that takes the mark off everywhere —
    // over conhost too, which passes on only what changed.
    screen.paint(["title", "two", "three", "BELOW"]);
    expect(writes.at(-1)).toContain("\x1b[2J");
    expect(writes.at(-1)).toContain("\x1b[1;1Htitle");
    screen.paint(["title", "two", "THREE", "BELOW"]);
    expect(writes.at(-1)).toBe("\x1b[3;1HTHREE\x1b[0m\x1b[K");
    // A run that grows in place keeps its rows: no clear.
    screen.paint(["title", "ab", "cd", "BELOW"], { row: 1, rows: 2, text: "abcd", full: false });
    screen.paint(["title", "ab", "cd", "ef"], { row: 1, rows: 3, text: "abcdef", full: false });
    expect(writes.at(-1)).not.toContain("\x1b[2J");
  });

  it("does not clear the row after a run that reaches the last column", () => {
    const writes: string[] = [];
    const screen = createScreen((s: string) => writes.push(s), { held: false });
    screen.enter();
    screen.paint(["title", "abcd", "efgh"], { row: 1, rows: 2, text: "abcdefgh", full: true });
    expect(writes.at(-1)).toContain(`abcdefgh\x1b[0m${WRAP_OFF}`);
    expect(writes.at(-1)).not.toContain(`${WRAP_OFF}\x1b[K`);
  });

  it("hands the terminal back once, however many ways out ask", () => {
    const writes: string[] = [];
    const screen = createScreen((s: string) => writes.push(s));
    screen.leave();
    expect(writes).toHaveLength(0);
    screen.enter();
    screen.leave();
    screen.leave();
    const back = writes.filter(w => w.includes(ALT_SCREEN_OFF));
    expect(back).toHaveLength(1);
    expect(back[0]).toContain(CURSOR_SHOW);
    expect(back[0]).toContain(WRAP_ON);
  });

  it("survives a terminal that went away", () => {
    const screen = createScreen(() => { throw new Error("EIO"); });
    expect(() => { screen.enter(); screen.paint(["x"]); screen.leave(); }).not.toThrow();
  });

  // Conhost froze on the first frame held between the marks (Windows 11 24H2,
  // under sshd): the accounts were read in 0.4 s and shown only on the way out.
  it("holds a frame between the synchronized-output marks except on Windows", () => {
    expect(framesHeld("linux")).toBe(true);
    expect(framesHeld("darwin")).toBe(true);
    expect(framesHeld("win32")).toBe(false);
    const sent = (held: boolean) => {
      const writes: string[] = [];
      const screen = createScreen((s: string) => writes.push(s), { held });
      screen.enter();
      screen.paint(["one", "two"]);
      screen.paint(["one", "TWO"]);
      screen.leave();
      return writes.join("");
    };
    expect(sent(true)).toContain(`${SYNC_ON}\x1b[2;1HTWO`);
    expect(sent(false)).not.toMatch(/\x1b\[\?2026[hl]/);
    expect(sent(false)).toContain("\x1b[2;1HTWO");
    expect(sent(false)).toContain(ALT_SCREEN_OFF);
  });
});

describe("the painted lines", () => {
  it("cut a painted line by what shows, keeping its colours", () => {
    const line = `${tone.ok}abcdef${tone.reset}ghij`;
    const cut = fitPainted(line, 6, "…");
    expect(stripAnsi(cut)).toBe("abcde…");
    expect(cut.startsWith(tone.ok)).toBe(true);
    expect(fitPainted("short", 10, "…")).toBe("short");
    // A line with no colour is cut without gaining any: NO_COLOR stays escape-free.
    expect(fitPainted("abcdefghij", 6, "…")).toBe("abcde…");
  });

  it("slice a plain line by columns, a wide character cut in half a space", () => {
    expect(sliceCells("ab日本c", 1, 4)).toBe("b日");
    expect(sliceCells("ab日本c", 3, 6)).toBe(" 本");
    expect(sliceCells("ab", 1, 5)).toBe("b   ");
    expect(textWidth(sliceCells("日本語のテキスト", 0, 7))).toBe(7);
  });
});

// ── the loop, with a fake terminal and a fake deck ─────────────────────────

function fakeTerminal(columns = 100, rows = 30) {
  const input = new PassThrough() as PassThrough & { isTTY: boolean; isRaw: boolean; setRawMode: (on: boolean) => void; raw: boolean[]; order: string[] };
  input.isTTY = true;
  input.isRaw = false;
  input.raw = [];
  input.order = [];
  input.setRawMode = (on: boolean) => { input.raw.push(on); input.order.push(`raw ${on}`); input.isRaw = on; };
  const pause = input.pause.bind(input);
  input.pause = () => { input.order.push("pause"); return pause(); };
  let written = "";
  const output = new Writable({ write(chunk, _enc, done) { written += String(chunk); done(); } }) as Writable & { isTTY: boolean; columns: number; rows: number };
  output.isTTY = true;
  output.columns = columns;
  output.rows = rows;
  (output as unknown as { __text: () => string }).__text = () => written;
  return { input, output, written: () => written, screenText: () => stripAnsi(written) };
}

function fakeDeck(over: Row = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const switched: number[] = [];
  let accounts = ROWS.map(r => ({ ...r }));
  const source = {
    find: async () => ({ port: 4999, version: "3.46.0", token: "t" }),
    silent: async () => [],
    ask: async (_deck: unknown, { method = "GET", path, body }: { method?: string; path: string; body?: unknown }) => {
      calls.push({ method, path, body });
      if (path.startsWith("/api/claude-accounts")) return { ok: true, status: 200, body: { ok: true, activeNum: 1, accounts } };
      if (path === "/api/cswap-auto" && method === "POST") return { ok: true, status: 200, body: { ok: true } };
      if (path === "/api/cswap-auto") return { ok: true, status: 200, body: AUTO };
      if (path === "/api/sessions") return { ok: true, status: 200, body: { ok: true, now: Date.now(), sessions: SESSIONS } };
      return { ok: false, status: 404, body: null };
    },
    localRoster: async () => ({ ok: false, reason: "no_cswap" }),
    switchDeck: async (_deck: unknown, num: number) => {
      switched.push(num);
      accounts = accounts.map(a => ({ ...a, active: a.num === num }));
      return { ok: true, output: "switched" };
    },
    switchHere: async () => ({ ok: false, reason: "should_not_be_called" }),
    rules: async () => null,
    startDeck: () => {},
    wait: (ms: number) => new Promise(r => setTimeout(r, ms)),
    ...over,
  };
  return { source, calls, switched };
}

function quietOut() {
  const failed: { code: number; reason: string; text: unknown }[] = [];
  return {
    failed,
    out: {
      json: false, say() {}, done: (_d: unknown, code = 0) => code,
      fail(code: number, reason: string, t: unknown) { failed.push({ code, reason, text: t }); return code; },
    },
  };
}

async function until(cond: () => boolean, ms = 5_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise(r => setTimeout(r, 10));
  }
}

// The loop is drawn in the Unicode look whatever runs the tests: the host's own
// answer is ASCII on a Windows runner and under TERM=linux, and the words these
// tests wait for carry the Unicode dash, dot and corners.
// The loop's cases are about a normal account, whoever runs the tests: a
// Windows CI runner runs as administrator, and what the loop says to an
// administrator is admin-ssh-elevated.test.ts's.
const LOOK = { unicode: true, g: glyphs(true), identity: async () => ({ user: "me", elevated: false }) };

describe("the loop", () => {
  it("switches through the deck to the account chosen, and q hands the terminal back", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    expect(term.written()).toContain(ALT_SCREEN_ON);
    expect(term.input.raw).toEqual([true]);
    term.input.write("\x1b[B");      // down, onto #2
    term.input.write("\r");
    await until(() => deck.switched.length > 0);
    expect(deck.switched).toEqual([2]);
    await until(() => term.screenText().includes("switched to #2 bob@home.example (home)"));
    // Two Claude sessions are running, and the notice says they follow.
    expect(term.screenText()).toContain("2 Claude sessions move with it");
    // The roster was read again, forced, after the switch.
    expect(deck.calls.filter(c => c.path === "/api/claude-accounts?refresh=1").length).toBeGreaterThanOrEqual(2);
    term.input.write("q");
    expect(await done).toBe(0);
    expect(term.written().endsWith(ALT_SCREEN_OFF)).toBe(true);
    expect(term.input.raw).toEqual([true, false]);
  });

  // On Windows, raw mode ended while the keys were still being read left the
  // PowerShell that ran `ccdeck tui` dead behind it: not one more line ran, and
  // the SSH session closed with the screen.
  it("stops reading the keys before it gives the terminal its mode back", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("q");
    expect(await done).toBe(0);
    expect(term.input.order.slice(-2)).toEqual(["pause", "raw false"]);
  });

  it("a turns Auto-switch off with the deck's own POST", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("Auto-switch on"));
    term.input.write("a");
    await until(() => deck.calls.some(c => c.method === "POST"));
    expect(deck.calls.find(c => c.method === "POST")).toEqual({ method: "POST", path: "/api/cswap-auto", body: { action: "enable", enabled: false } });
    term.input.write("\x03");        // Ctrl+C quits
    expect(await done).toBe(0);
  });

  it("o holds an account out with the deck's own POST, and reads the list again", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("\x1b[B");      // down, onto #2
    term.input.write("o");
    await until(() => term.screenText().includes("#2 bob@home.example (home) is held out of rotation — o puts it back"));
    expect(deck.calls.filter(c => c.method === "POST")).toEqual([
      { method: "POST", path: "/api/cswap-auto", body: { action: "account", account: 2, enabled: false } },
    ]);
    expect(deck.calls.filter(c => c.path === "/api/claude-accounts?refresh=1").length).toBeGreaterThanOrEqual(2);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("removes only after y, through the deck's admin route", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("\x1b[B");
    term.input.write("x");
    await until(() => term.screenText().includes("Remove #2 bob@home.example (home)?"));
    expect(deck.calls.some(c => c.method === "POST")).toBe(false);
    term.input.write("y");
    await until(() => term.screenText().includes("removed #2 bob@home.example (home)"));
    expect(deck.calls.find(c => c.method === "POST")).toEqual({ method: "POST", path: "/api/claude-accounts/admin", body: { action: "remove", account: 2 } });
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("keeps the menu up with the deck's reason when it refuses, and esc then closes it", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck();
    const ask = deck.source.ask;
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: unknown }) =>
      (o.method === "POST" && o.path === "/api/claude-accounts/admin"
        ? (deck.calls.push({ method: "POST", path: o.path, body: o.body }), { ok: false, status: 500, body: { ok: false, reason: "alias_failed", detail: "claude-swap: account 2 is locked" } })
        : ask(d, o));
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("\x1b[B");
    term.input.write("n");
    await until(() => term.screenText().includes("Rename #2 bob@home.example (home)"));
    term.input.write("\x15");        // Ctrl+U empties the field
    term.input.write("side");
    term.input.write("\r");
    await until(() => term.screenText().includes("claude-swap: account 2 is locked"));
    expect(deck.calls.find(c => c.method === "POST")?.body).toEqual({ action: "alias", account: 2, alias: "side" });
    term.input.write("\x1b");        // esc, back to the menu
    await until(() => term.screenText().includes("Switch to this account"));
    term.input.write("q");           // closes the menu, it does not quit
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("moves an account to another slot and the selection follows it", async () => {
    const term = fakeTerminal();
    let accounts = ROWS.map(r => ({ ...r }));
    const deck = fakeDeck();
    const ask = deck.source.ask;
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: unknown }) => {
      if (o.method === "POST" && o.path === "/api/claude-accounts/admin") {
        deck.calls.push({ method: "POST", path: o.path, body: o.body });
        accounts = accounts.map(a => (a.num === 2 ? { ...a, num: 7 } : a));
        return { ok: true, status: 200, body: { ok: true, from: 2, to: 7, swapped: false } };
      }
      if (o.path.startsWith("/api/claude-accounts")) return { ok: true, status: 200, body: { ok: true, accounts } };
      return ask(d, o);
    };
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("\x1b[B");
    term.input.write("v");
    term.input.write("7");
    term.input.write("\r");
    await until(() => term.screenText().includes("#2 bob@home.example (home) is in slot 7"));
    expect(deck.calls.find(c => c.method === "POST")?.body).toEqual({ action: "move", account: 2, slot: 7 });
    await until(() => term.screenText().includes("#7 bob@home.example (home)"));
    term.input.write("q");
    expect(await done).toBe(0);
  });

  /** The fake deck with a Codex side: its routes answered from `codex`, every
   *  call recorded, the sign-in's state whatever the test sets `login` to. */
  function codexDeck() {
    const deck = fakeDeck();
    const ask = deck.source.ask;
    const box = { login: { ok: true, state: "starting" } as Row, codex: JSON.parse(JSON.stringify(CODEX)), auto: { ...CAUTO } as Row };
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: unknown }) => {
      const { method = "GET", path, body } = o;
      const reply = (b: unknown, status = 200) => { deck.calls.push({ method, path, body }); return { ok: status < 400, status, body: b }; };
      if (path === "/api/codex-profiles") return reply(box.codex);
      if (path === "/api/codex-auto" && method === "GET") return reply(box.auto);
      if (path === "/api/codex-auto") {
        const b = body as Row;
        if (b.action === "account") box.auto = { ...box.auto, heldOut: b.enabled ? [] : [b.id] };
        if (b.action === "home") box.auto = { ...box.auto, homeId: b.id };
        return reply(box.auto);
      }
      if (path.startsWith("/api/codex-profile-quota?id=")) return reply(CQUOTA[decodeURIComponent(path.split("=")[1]) as keyof typeof CQUOTA] ?? { ok: false, reason: "unsupported" });
      if (path === "/api/codex-profile-select") return reply({ ok: true, id: (body as Row).id, revision: 8, status: "requested_for_managed_sessions", live: { state: "applied", continuation: "none" } });
      if (path === "/api/codex-profile-add") return reply({ ok: true, id: "d".repeat(20), revision: 8, status: "added" });
      if (path === "/api/codex-profile-login-start") return reply({ ok: true, state: "starting" });
      if (path.startsWith("/api/codex-profile-login-state")) return reply(box.login);
      if (path === "/api/codex-profile-login-cancel") return reply({ ok: true, state: "cancelled" });
      return ask(d, o);
    };
    return { ...deck, box };
  }
  const posts = (calls: { method: string; path: string; body?: unknown }[], path: string) => calls.filter(c => c.method === "POST" && c.path === path);

  it("c shows the Codex accounts, and enter switches Codex through the deck against the list it saw", async () => {
    const term = fakeTerminal();
    const deck = codexDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes(" Codex "));
    term.input.write("c");
    await until(() => term.screenText().includes("ann@openai.example"));
    // Each account's quota is read, one request an account.
    await until(() => deck.calls.some(c => c.path === `/api/codex-profile-quota?id=${CXB}`));
    term.input.write("\x1b[B");      // down, onto ben
    term.input.write("\r");
    await until(() => term.screenText().includes("switched to #2 ben@openai.example (side) — connected Codex conversations use it now"));
    const [select] = posts(deck.calls, "/api/codex-profile-select");
    expect(select.body).toMatchObject({ id: CXB, expectedRevision: 7 });
    expect((select.body as Row).operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(deck.switched).toEqual([]);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("o puts a Codex account back in rotation with Codex Auto-switch's own POST", async () => {
    const term = fakeTerminal();
    const deck = codexDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes(" Codex "));
    term.input.write("c");
    term.input.write("2");
    term.input.write("o");
    await until(() => term.screenText().includes("#2 ben@openai.example (side) is back in Codex's rotation"));
    expect(posts(deck.calls, "/api/codex-auto").map(c => c.body)).toEqual([{ action: "account", id: CXB, enabled: true }]);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("h makes a Codex account home with Codex Auto-switch's own POST, and the row shows ⌂", async () => {
    const term = fakeTerminal();
    const deck = codexDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes(" Codex "));
    term.input.write("c");
    await until(() => term.screenText().includes("ben@openai.example"));
    term.input.write("2");
    term.input.write("h");
    await until(() => term.screenText().includes("#2 ben@openai.example (side) is home"));
    expect(posts(deck.calls, "/api/codex-auto").map(c => c.body)).toEqual([{ action: "home", id: CXB }]);
    await until(() => term.screenText().split("\n").some(l => l.includes("⌂") && l.includes("ben@openai.example")));
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("adds a Codex account: the deck makes it, codex shows a code, and it finishes by itself", async () => {
    const term = fakeTerminal();
    const deck = codexDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes(" Codex "));
    term.input.write("c");
    term.input.write("+");
    await until(() => term.screenText().includes("Add a Codex account"));
    expect(posts(deck.calls, "/api/codex-profile-add")).toEqual([]);
    deck.box.login = { ...CODE_PAGE, expiresAt: Date.now() + 14 * 60_000 };
    term.input.write("\r");
    await until(() => term.screenText().includes("ABCD-EFGH"));
    expect(posts(deck.calls, "/api/codex-profile-add")[0].body).toMatchObject({ expectedRevision: 7 });
    expect(posts(deck.calls, "/api/codex-profile-login-start")[0].body).toEqual({ id: "d".repeat(20) });
    expect(term.screenText()).toContain("https://auth.openai.com/codex/device");
    deck.box.codex.profiles.push(cx("d".repeat(20), "dee@openai.example", { managed: true }));
    deck.box.login = { ok: true, state: "done" };
    await until(() => term.screenText().includes("Signed in as dee@openai.example"));
    term.input.write("\r");
    await until(() => term.screenText().includes("signed in to Codex"));
    expect(posts(deck.calls, "/api/codex-profile-login-cancel")).toEqual([]);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("q while the Codex sign-in waits lets the deck's codex login go before it leaves", async () => {
    const term = fakeTerminal();
    const deck = codexDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes(" Codex "));
    term.input.write("c");
    term.input.write("3");           // cal, signed out: enter signs it in
    term.input.write("\r");
    await until(() => term.screenText().includes("Sign in: #3 cal@openai.example"));
    deck.box.login = { ...CODE_PAGE, expiresAt: Date.now() + 14 * 60_000 };
    term.input.write("\r");
    await until(() => term.screenText().includes("ABCD-EFGH"));
    expect(posts(deck.calls, "/api/codex-profile-add")).toEqual([]);
    term.input.write("\x03");        // Ctrl+C
    expect(await done).toBe(0);
    expect(posts(deck.calls, "/api/codex-profile-login-cancel").map(c => c.body)).toEqual([{ id: CXC }]);
  });

  it("b selects the account with the most room and says Enter switches to it", async () => {
    const term = fakeTerminal();
    const roomy = ROWS.map(r => (r.num === 2 ? { ...r, headroom: 95 } : r));
    const deck = fakeDeck();
    const ask = deck.source.ask;
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: unknown }) =>
      (o.path.startsWith("/api/claude-accounts") ? { ok: true, status: 200, body: { ok: true, accounts: roomy } } : ask(d, o));
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("b");
    await until(() => term.screenText().includes("enter switches to #2 bob@home.example (home) — the most room"));
    expect(deck.switched).toEqual([]);
    term.input.write("q");
    await done;
  });

  it("a deck that stops answering is looked for again, and the store read meanwhile", async () => {
    const term = fakeTerminal();
    let up = true;
    const deck = fakeDeck({
      find: async () => (up ? { port: 4999, version: "3.46.0" } : null),
      localRoster: async () => ({ ok: true, accounts: ROWS }),
    });
    const ask = deck.source.ask;
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: unknown }) =>
      (up ? ask(d, o) : { ok: false, status: 0, reason: "ECONNREFUSED", body: null });
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("deck 4999"));
    up = false;
    term.input.write("r");
    await until(() => term.screenText().includes("no deck · claude-swap's store"));
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("names a --port nobody listens on before taking the screen", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck({ find: async () => null });
    const { out, failed } = quietOut();
    const code = await runTui({ port: "4321" }, out, { input: term.input, output: term.output, source: deck.source });
    expect(code).toBe(3);
    expect(failed[0].reason).toBe("no_deck");
    expect(term.written()).toBe("");
  });

  it("with no deck, reads the store and offers to start one", async () => {
    const term = fakeTerminal();
    let started = 0;
    const deck = fakeDeck({
      find: async () => (started ? { port: 4998, version: "3.46.0" } : null),
      localRoster: async () => ({ ok: true, accounts: ROWS }),
      startDeck: () => { started++; },
      wait: () => new Promise(r => setTimeout(r, 5)),
    });
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("no deck is running"));
    term.input.write("d");
    await until(() => term.screenText().includes("the deck is running on 4998"));
    expect(started).toBe(1);
    term.input.write("q");
    await done;
  });

  it("a deck that will not start says why at once, in its launcher's last words", async () => {
    const term = fakeTerminal();
    const deck = fakeDeck({
      find: async () => null,
      localRoster: async () => ({ ok: true, accounts: ROWS }),
      startDeck: () => ({ exited: Promise.resolve({ code: 1, said: "ccdeck: ui not built. run `npm run build` first." }) }),
      wait: () => new Promise(r => setTimeout(r, 5)),
    });
    const { out } = quietOut();
    const started = Date.now();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("no deck is running"));
    term.input.write("d");
    await until(() => term.screenText().includes("the deck did not start — ccdeck: ui not built."));
    expect(Date.now() - started).toBeLessThan(5_000);
    term.input.write("q");
    await done;
  });

  // The deck's sign-in as cswap-admin.mjs runs it: a link once the CLI printed
  // one, a wrong code asked for again, a right one saved as a new slot.
  function signinDeck(over: { start?: (body: Row) => { status: number; body: Row } } = {}) {
    const deck = fakeDeck();
    let login: Row = { state: "idle" };
    let accounts = ROWS;
    const ask = deck.source.ask;
    const answer = (status: number, body: Row) => ({ ok: status === 200, status, body });
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: Row }) => {
      if (o.path === "/api/claude-accounts/login") {
        deck.calls.push({ method: "GET", path: o.path });
        return answer(200, { ok: true, ...login });
      }
      if (o.path === "/api/claude-accounts/admin") {
        deck.calls.push({ method: "POST", path: o.path, body: o.body });
        const b = o.body ?? {};
        if (b.action === "login") {
          if (over.start) return over.start(b);
          login = { ...WAITING_CODE, expiresAt: Date.now() + 300_000 };
          return answer(200, { ok: true, ...login });
        }
        if (b.action === "login-code" && b.code === "good") {
          accounts = [...ROWS, row(5, "eve@new.example", null)];
          login = { state: "done", url: LOGIN_URL, account: { num: 5, email: "eve@new.example", added: true }, restored: true };
          return answer(200, { ok: true, ...login });
        }
        if (b.action === "login-code") {
          login = { ...login, error: "that code was not accepted — copy it again from the browser" };
          return answer(400, { ok: false, reason: "code_rejected", ...login });
        }
        if (b.action === "login-cancel") {
          login = { state: "idle" };
          return answer(200, { ok: true, state: "idle", restored: true, activeAccount: null });
        }
      }
      if (o.path.startsWith("/api/claude-accounts")) {
        deck.calls.push({ method: "GET", path: o.path });
        return answer(200, { ok: true, activeNum: 1, accounts });
      }
      return ask(d, o);
    };
    const posts = () => deck.calls.filter(c => c.method === "POST").map(c => c.body);
    return { ...deck, posts };
  }

  it("adds an account: the link, a code pasted, and the new slot selected", async () => {
    const term = fakeTerminal(80, 24);
    const deck = signinDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("+");
    await until(() => term.screenText().includes("Sign in to Anthropic"));
    term.input.write("\r");
    await until(() => term.screenText().includes("Open this link in any browser"));
    // The link went out whole, with wrapping on for the terminal to wrap it.
    expect(term.written()).toContain(`${WRAP_ON}`);
    expect(term.screenText()).toContain(LOGIN_URL);
    term.input.write("bad\r");
    await until(() => term.screenText().includes("that code was not accepted"));
    term.input.write("good\r");
    await until(() => term.screenText().includes("Account 5 added"));
    term.input.write("\r");
    await until(() => term.screenText().includes("added: eve@new.example"));
    // The account just added is the one selected, its detail under the list.
    await until(() => term.screenText().includes("╭─ #5 eve@new.example"));
    expect(deck.posts()).toEqual([
      { action: "login" },
      { action: "login-code", code: "bad" },
      { action: "login-code", code: "good" },
    ]);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("signs an expired login in again for its own address, and esc lets the deck's go", async () => {
    const term = fakeTerminal(80, 24);
    const deck = signinDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("carol@side.example"));
    term.input.write("3");
    term.input.write("\r");
    await until(() => term.screenText().includes("Sign in again as carol@side.example"));
    term.input.write("\r");
    await until(() => term.screenText().includes("Open this link in any browser"));
    term.input.write("\x1b");
    await until(() => term.screenText().includes("sign-in cancelled"));
    expect(deck.posts()).toEqual([{ action: "login", email: "carol@side.example" }, { action: "login-cancel" }]);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  // Left running, `claude auth login` would hold the next sign-in for the
  // rest of its five minutes.
  it("quitting in the middle of a sign-in lets go of the deck's first", async () => {
    const term = fakeTerminal(80, 24);
    const deck = signinDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("+");
    term.input.write("\r");
    await until(() => term.screenText().includes("Open this link in any browser"));
    term.input.write("\x03");
    expect(await done).toBe(0);
    expect(deck.posts().at(-1)).toEqual({ action: "login-cancel" });
    expect(term.written().endsWith(ALT_SCREEN_OFF)).toBe(true);
  });

  it("a start the deck refused is not cancelled: the sign-in it holds is somebody else's", async () => {
    const term = fakeTerminal(80, 24);
    const deck = signinDeck({ start: () => ({ ok: false, status: 400, body: { ok: false, reason: "already_running", state: "registering", step: "save" } }) as never });
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("+");
    term.input.write("\r");
    await until(() => term.screenText().includes("Another sign-in is saving an account right now"));
    term.input.write("\x1b");
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("+");
    term.input.write("\r");
    // Quit once the second refusal is on screen, not once it is asked: a quit
    // while a start is still waiting on the deck lets go of it, as the test
    // above wants, and which of the two came first was the order of a few
    // promise steps.
    const refusals = () => term.screenText().split("Another sign-in is saving an account right now").length - 1;
    await until(() => deck.posts().length === 2 && refusals() >= 2);
    term.input.write("\x03");
    expect(await done).toBe(0);
    expect(deck.posts()).toEqual([{ action: "login" }, { action: "login" }]);
  });

  /** How many OSC 52 clipboard writes went to the terminal. */
  const osc52 = (written: string) => written.split("\x1b]52;").length - 1;
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

  it("ctrl+o sends the sign-in link to the terminal's clipboard once, tab shows it alone, and the sign-in still takes the code", async () => {
    const term = fakeTerminal(80, 24);
    const deck = signinDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("+");
    await until(() => term.screenText().includes("Sign in to Anthropic"));
    term.input.write("\r");
    await until(() => term.screenText().includes("Open this link in any browser"));
    // Nothing goes to the clipboard unasked: not with the page, not with the link on it.
    await new Promise(r => setTimeout(r, 120));
    expect(osc52(term.written())).toBe(0);
    term.input.write("\x0f");          // ctrl+o
    await until(() => term.screenText().includes("if nothing pastes, tab shows it alone"));
    expect(osc52(term.written())).toBe(1);
    expect(term.written()).toContain(`\x1b]52;c;${b64(LOGIN_URL)}\x07`);
    expect(term.written()).not.toContain("\x1bPtmux;");
    term.input.write("\t");
    await until(() => term.screenText().includes("The sign-in keeps waiting"));
    // Back with esc: the page again, its sign-in not let go of.
    const pages = () => term.screenText().split("Open this link in any browser and approve").length - 1;
    const before = pages();
    term.input.write("\x1b");
    await until(() => pages() > before);
    term.input.write("good\r");
    await until(() => term.screenText().includes("Account 5 added"));
    expect(deck.posts()).toEqual([{ action: "login" }, { action: "login-code", code: "good" }]);
    // The link went to the terminal and nowhere else: no request carried it.
    expect(JSON.stringify(deck.calls)).not.toContain(b64(LOGIN_URL));
    expect(osc52(term.written())).toBe(1);
    term.input.write("\r");
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("c sends the Codex code to the terminal's clipboard, once a key, and the code alone keeps the sign-in waiting", async () => {
    const term = fakeTerminal();
    const deck = codexDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes(" Codex "));
    term.input.write("c");
    term.input.write("+");
    await until(() => term.screenText().includes("Add a Codex account"));
    deck.box.login = { ...CODE_PAGE, expiresAt: Date.now() + 14 * 60_000 };
    term.input.write("\r");
    await until(() => term.screenText().includes("ABCD-EFGH"));
    await new Promise(r => setTimeout(r, 120));
    expect(osc52(term.written())).toBe(0);
    term.input.write("c");
    await until(() => term.screenText().includes("if nothing pastes, tab shows it alone"));
    expect(osc52(term.written())).toBe(1);
    expect(term.written()).toContain(`\x1b]52;c;${b64("ABCD-EFGH")}\x07`);
    term.input.write("\t");
    await until(() => term.screenText().includes("Codex keeps waiting for the code"));
    term.input.write("c");
    await until(() => term.screenText().includes("if nothing pastes, select it here"));
    expect(osc52(term.written())).toBe(2);
    // Back to the page, and the sign-in finishes by itself as before.
    term.input.write("\x1b");
    deck.box.codex.profiles.push(cx("d".repeat(20), "dee@openai.example", { managed: true }));
    deck.box.login = { ok: true, state: "done" };
    await until(() => term.screenText().includes("Signed in as dee@openai.example"));
    expect(posts(deck.calls, "/api/codex-profile-login-cancel")).toEqual([]);
    expect(JSON.stringify(deck.calls)).not.toContain("ABCD-EFGH");
    term.input.write("\r");
    await until(() => term.screenText().includes("signed in to Codex"));
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("refuses --json and a pipe, pointing at the commands that print once", async () => {
    const { out, failed } = quietOut();
    expect(await runTui({}, { ...out, json: true }, {})).toBe(2);
    expect(failed[0].reason).toBe("interactive_only");
    const home = mkdtempSync(join(tmpdir(), "ccdeck-tui-"));
    try {
      const r = await new Promise<{ code: number | null; err: string }>((resolve, reject) => {
        let err = "";
        const c = spawn(process.execPath, [DECK, "tui"], {
          stdio: ["pipe", "pipe", "pipe"],
          env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), NO_COLOR: "1", AGENTS_DECK_NO_LAN: "1" },
        });
        c.stderr!.on("data", d => { err += String(d); });
        c.on("error", reject);
        c.on("exit", code => resolve({ code, err }));
      });
      expect(r.code).toBe(2);
      expect(r.err).toContain("needs a terminal at both ends");
    } finally {
      rmTempDir(home);
    }
  });

  /** The fake deck with a Local network: its status in `box.lan`, the
   *  settings it keeps, a write refused while `prefsFail`, and what a join
   *  answers in `join`. */
  function lanDeck() {
    const deck = fakeDeck();
    const ask = deck.source.ask;
    const now = Date.now();
    const box = {
      lan: {
        ...LAN, checkedAt: now - 40_000,
        pending: [{ ...LAN.pending[0], at: now - 60_000 }],
        peers: [{ ...LAN.peers[0], lastSeen: now - 5_000, last: { at: now - 30_000, error: null, done: [] } }],
        strangers: [], declined: [],
      } as Row,
      prefsFail: false,
      join: null as Row | null,
    };
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: unknown }) => {
      const { method = "GET", path, body } = o;
      const reply = (b: unknown, status = 200) => { deck.calls.push({ method, path, body }); return { ok: status < 400, status, body: b }; };
      if (path === "/api/lan") return reply(box.lan);
      if (path === "/api/prefs" && method === "GET") return reply({ ok: true, prefs: { lan: { ...LAN_PREFS } } });
      if (path === "/api/prefs") {
        if (box.prefsFail) return reply({ ok: false, reason: "prefs_not_writable" }, 500);
        box.lan = { ...box.lan, ...((body as Row).lan as Row) };
        return reply({ ok: true });
      }
      if (path === "/api/lan/peer") {
        const b = body as Row;
        if (b.action === "accept") {
          box.lan = { ...box.lan, pending: [], peers: [...(box.lan.peers as Row[]), { fp: b.fp, name: "kitchen-pc", addr: "192.168.1.44", port: 54340, paired: true, met: true, lastSeen: Date.now(), last: null }] };
        }
        return reply({ ok: true, ...box.lan });
      }
      if (path === "/api/lan/invite") return reply(box.join ?? { ok: true, ...box.lan });
      return ask(d, o);
    };
    return { ...deck, box };
  }

  it("says a deck asking to pair from the accounts, and l then enter accepts it through the deck", async () => {
    const term = fakeTerminal();
    const deck = lanDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("kitchen-pc wants to pair — answer it on the Network tab"));
    expect(term.screenText()).toContain(" Network ");
    term.input.write("l");
    await until(() => term.screenText().includes("╭─ Local network"));
    await until(() => deck.calls.some(c => c.path === "/api/prefs"));
    term.input.write("j");
    term.input.write("j");
    await until(() => /enter +accept/.test(term.screenText()));
    term.input.write("\r");
    await until(() => term.screenText().includes("paired with kitchen-pc"));
    expect(posts(deck.calls, "/api/lan/peer").map(c => c.body)).toEqual([{ action: "accept", fp: "pend-1" }]);
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("an invite pasted bracketed into the Network's invite field goes in as one line, its line end not enter", async () => {
    const term = fakeTerminal();
    const deck = lanDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes(" Network "));
    term.input.write("l");
    await until(() => term.screenText().includes("╭─ Local network"));
    term.input.write("+");
    term.input.write("p");
    await until(() => term.screenText().includes("Pasting one pairs both decks on the spot"));
    term.input.write(`\x1b[200~${INVITE.token}\n\x1b[201~`);
    await new Promise(r => setTimeout(r, 80));
    expect(posts(deck.calls, "/api/lan/invite")).toEqual([]);
    term.input.write("\r");
    await until(() => posts(deck.calls, "/api/lan/invite").length === 1);
    expect(posts(deck.calls, "/api/lan/invite")[0].body).toMatchObject({ action: "join", token: INVITE.token });
    await until(() => term.screenText().includes("paired with that deck"));
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("reads Local network as its Network tab while the tab is on screen, so the deck counts the tab as used", async () => {
    const term = fakeTerminal();
    const deck = lanDeck();
    const lanReads: (string | undefined)[] = [];
    const ask = deck.source.ask;
    deck.source.ask = async (d: unknown, o: { method?: string; path: string; body?: unknown; client?: string }) => {
      if (o.path === "/api/lan") lanReads.push(o.client);
      return ask(d, o);
    };
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes(" Network "));
    await until(() => lanReads.length > 0);
    // Off the tab, the reading says nothing more than the screen does.
    expect(lanReads.every(c => c === undefined)).toBe(true);
    const before = lanReads.length;
    term.input.write("l");
    await until(() => lanReads.length > before);
    expect(lanReads.slice(before)[0]).toBe("tui-network");
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("space turns Local network off with the deck's settings POST, and a write it refuses says why", async () => {
    const term = fakeTerminal();
    const deck = lanDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes(" Network "));
    term.input.write("l");
    await until(() => term.screenText().includes("[✓] Sync with paired decks"));
    term.input.write(" ");
    await until(() => term.screenText().includes("Local network off — nothing goes out or comes in"));
    expect(posts(deck.calls, "/api/prefs").map(c => c.body)).toEqual([{ lan: { enabled: false } }]);
    expect(term.screenText()).toContain("[ ] Sync with paired decks");
    deck.box.prefsFail = true;
    term.input.write(" ");
    await until(() => term.screenText().includes("this deck is not allowed to save its settings"));
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("joins with a pasted invite, and one nothing answers says where it tried", async () => {
    const term = fakeTerminal();
    const deck = lanDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes(" Network "));
    term.input.write("l");
    await until(() => term.screenText().includes("╭─ Local network"));
    term.input.write("+");
    term.input.write("p");
    await until(() => term.screenText().includes("Paste an invite"));
    deck.box.join = { ...deck.box.lan, ok: false, reason: "unreachable", tried: [{ addr: "192.168.1.20:54340", why: "no answer" }] };
    term.input.write(INVITE.token);
    term.input.write("\r");
    await until(() => term.screenText().includes("Nothing answered at any address"));
    expect(term.screenText()).toContain("192.168.1.20:54340: no answer");
    expect(posts(deck.calls, "/api/lan/invite").map(c => c.body)).toEqual([{ action: "join", token: INVITE.token }]);
    // Ctrl+C leaves from inside a form too.
    term.input.write("\x03");
    expect(await done).toBe(0);
  });

  // ── sharing ─────────────────────────────────────────────────────────────

  type Asked = { method?: string; path: string; body?: unknown };
  type Answer = { status: number; body: unknown };
  /** The fake deck's share and import, on the admin route: a share of the
   *  slots asked, and an import that answers RESULTS' first two. */
  function shareDeck(over: { share?: (b: Row) => Answer; imp?: (b: Row) => Answer } = {}) {
    const deck = fakeDeck();
    const ask = deck.source.ask;
    const bodies: Row[] = [];
    deck.source.ask = async (d: unknown, o: Asked) => {
      const b = (o.body ?? {}) as Row;
      if (o.method === "POST" && o.path === "/api/claude-accounts/admin" && (b.action === "share" || b.action === "import")) {
        deck.calls.push({ method: "POST", path: o.path, body: o.body });
        bodies.push(b);
        const r = b.action === "share"
          ? over.share?.(b) ?? { status: 200, body: { ok: true, blob: BLOB, expiresAt: Date.now() + 600_000, shared: (b.accounts as number[]).map(num => ({ num })), failed: [] } }
          : over.imp?.(b) ?? { status: 200, body: { ok: true, results: b.force ? [{ email: "bob@home.example", org: "org-2", num: 2, state: "updated" }] : RESULTS.slice(0, 2) } };
        return { ok: r.status < 400, ...r };
      }
      return ask(d, o);
    };
    return { ...deck, bodies };
  }
  /** What reached the screen since `from` characters had been written. */
  const since = (term: ReturnType<typeof fakeTerminal>, from: number) => stripAnsi(term.written().slice(from));

  it("e shares the account through the deck, and c sends it to the terminal's clipboard", async () => {
    const term = fakeTerminal();
    const deck = shareDeck();
    const { out, failed } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("\x1b[B");
    term.input.write("e");
    await until(() => term.screenText().includes("1 account, ready to paste"));
    expect(deck.bodies).toEqual([{ action: "share", accounts: [2] }]);
    expect(term.screenText()).toContain("this is the password · expires in 10m");
    // Written whole, edge to edge, for a selection to take.
    expect(term.screenText()).toContain(BLOB);
    expect(term.written()).not.toContain(clipboardSequence(BLOB));
    term.input.write("c");
    await until(() => term.written().includes(clipboardSequence(BLOB)));
    await until(() => term.screenText().includes("sent to your terminal's clipboard — if nothing pastes, tab shows it alone"));
    const before = term.written().length;
    term.input.write("\x1b");
    await until(() => since(term, before).includes("alice@corp.example"));
    term.input.write("q");
    expect(await done).toBe(0);
    expect(failed).toEqual([]);
  });

  it("E shares the accounts left ticked, in one share", async () => {
    const term = fakeTerminal();
    const deck = shareDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("E");
    await until(() => term.screenText().includes("Which accounts go to the other ccdeck?"));
    term.input.write("\x1b[B");
    term.input.write(" ");
    term.input.write("\r");
    await until(() => term.screenText().includes("3 accounts, ready to paste"));
    expect(deck.bodies).toEqual([{ action: "share", accounts: [1, 3, 4] }]);
    expect(term.screenText()).toContain("this is 3 passwords");
    term.input.write("\x03");
    expect(await done).toBe(0);
  });

  it("a share refused from the list is a notice of the reason's words, nothing of the deck's text", async () => {
    const term = fakeTerminal();
    const deck = shareDeck({ share: () => ({ status: 500, body: { ok: false, reason: "keychain_unavailable", detail: `cswap export: ${BLOB}` } }) });
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("\x1b[B");
    term.input.write("e");
    await until(() => term.screenText().includes("could not share #2 bob@home.example (home) — claude-swap could not read the login keychain"));
    expect(term.screenText()).not.toContain("cswap export");
    expect(term.screenText()).not.toContain(BLOB.slice(20, 60));
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("a share pasted whole goes in on enter, the newlines inside it not taken for enter, and u updates one", async () => {
    const term = fakeTerminal();
    const deck = shareDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("+");
    await until(() => term.screenText().includes("Add a Claude account"));
    // The terminal brackets a paste from the start: one anywhere else is set aside whole.
    expect(term.written()).toContain(PASTE_ON);
    term.input.write("\t");
    await until(() => term.screenText().includes("Paste an account shared from another deck"));
    term.input.write(`\x1b[200~${BLOB.slice(0, 700)}\r\n${BLOB.slice(700)}\n\x1b[201~`);
    await until(() => term.screenText().includes(`${BLOB.length.toLocaleString("en-US")} characters`));
    expect(deck.bodies).toEqual([]);
    term.input.write("\r");
    await until(() => term.screenText().includes("1 of 2 imported, 1 already here."));
    expect(deck.bodies).toEqual([{ action: "import", blob: BLOB }]);
    // The field is gone; the brackets stay on while the screen is up.
    expect(term.written()).not.toContain(PASTE_OFF);
    term.input.write("\x1b[B");
    term.input.write("u");
    await until(() => deck.bodies.length === 2);
    expect(deck.bodies[1]).toEqual({ action: "import", blob: BLOB, force: true, only: { email: "bob@home.example", org: "org-2" } });
    await until(() => /bob@home\.example +updated/.test(term.screenText()));
    // The whole share never reached the screen: the field shows its ends.
    expect(term.screenText()).not.toContain(BLOB);
    const before = term.written().length;
    term.input.write("\r");
    await until(() => since(term, before).includes("alice@corp.example"));
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("a paste over the list is set aside whole: none of its characters is a key, and the notice says where a share goes", async () => {
    const term = fakeTerminal();
    const deck = shareDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    await until(() => term.written().includes(PASTE_ON));
    const from = deck.calls.length;
    term.input.write(`\x1b[200~${BLOB}\x1b[201~`);
    await until(() => term.screenText().includes("nothing was pasted — to take in that share, press + on the Claude tab, then tab"));
    term.input.write(`\x1b[200~${CBLOB}\x1b[201~`);
    await until(() => term.screenText().includes("nothing was pasted — to take in that share, press + on the Codex tab, then tab"));
    // Keys this screen answers — quit, best, update, auto-switch, share, switch — pasted: none of them runs.
    term.input.write("\x1b[200~qbuaex\r\x1b[201~");
    await until(() => term.screenText().includes("nothing was pasted — only a field takes a paste"));
    await new Promise(r => setTimeout(r, 80));
    expect(deck.calls.slice(from).filter(c => c.method === "POST")).toEqual([]);
    expect(deck.bodies).toEqual([]);
    expect(term.screenText()).toContain("bob@home.example");
    expect(term.screenText()).not.toContain(BLOB.slice(8, 48));
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("takes a long bracketed paste as one key: one redraw of the field, not one a character", async () => {
    const term = fakeTerminal();
    const deck = shareDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("+");
    term.input.write("\t");
    await until(() => term.screenText().includes("Paste an account shared from another deck"));
    const before = term.written().length;
    const long = `ccdeck2:${"x".repeat(60_000)}`;
    term.input.write(`\x1b[200~${long}\x1b[201~`);
    await until(() => term.screenText().includes("60,008 characters"));
    expect(since(term, before).split("characters").length - 1).toBe(1);
    term.input.write("\x03");
    expect(await done).toBe(0);
  });

  it("an import the deck refuses is said by its reason, never by claude-swap's text", async () => {
    const term = fakeTerminal();
    const deck = shareDeck({ imp: () => ({ status: 400, body: { ok: false, reason: "expired", detail: `cswap import: ${BLOB}` } }) });
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("+");
    term.input.write("\t");
    await until(() => term.screenText().includes("Paste an account shared from another deck"));
    term.input.write(`\x1b[200~${BLOB}\x1b[201~`);
    await until(() => term.screenText().includes(`${BLOB.length.toLocaleString("en-US")} characters`));
    term.input.write("\r");
    await until(() => term.screenText().includes("that share has expired — make a new one"));
    expect(term.screenText()).not.toContain("cswap import");
    expect(term.screenText()).not.toContain(BLOB);
    const before = term.written().length;
    term.input.write("\x1b");
    await until(() => since(term, before).includes("alice@corp.example"));
    term.input.write("q");
    expect(await done).toBe(0);
    // Handed back as it was found: no brackets after the screen.
    expect(term.written().lastIndexOf(PASTE_OFF)).toBeGreaterThan(term.written().lastIndexOf(PASTE_ON));
  });

  it("a terminal that does not bracket a paste: the share's own line ends are not enter, a later enter imports it", async () => {
    const term = fakeTerminal();
    const deck = shareDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    term.input.write("+");
    term.input.write("\t");
    await until(() => term.screenText().includes("Paste an account shared from another deck"));
    // One chunk, as a terminal without bracketed paste types a paste: every
    // character a key, the line ends among them, and one at the end.
    term.input.write(`${BLOB.slice(0, 700)}\r${BLOB.slice(700)}\r`);
    await until(() => term.screenText().includes(`${BLOB.length.toLocaleString("en-US")} characters`));
    await new Promise(r => setTimeout(r, 80));
    expect(deck.bodies).toEqual([]);
    term.input.write("\r");
    await until(() => term.screenText().includes("1 of 2 imported, 1 already here."));
    expect(deck.bodies).toEqual([{ action: "import", blob: BLOB }]);
    term.input.write("\x03");
    expect(await done).toBe(0);
  });

  it("the text alone on a small screen, at its last part, keeps to the parts there are once the screen grows, and starts over from there", async () => {
    const term = fakeTerminal(50, 16);
    const deck = shareDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@h"));
    term.input.write("\x1b[B");
    term.input.write("e");
    await until(() => term.screenText().includes("1 account, ready to paste"));
    term.input.write("\t");
    await until(() => term.screenText().includes("Part 1 of 3"));
    for (let i = 0; i < 5; i++) term.input.write("n");
    await until(() => term.screenText().includes("Part 3 of 3"));
    const before = term.written().length;
    term.output.columns = 120;
    term.output.rows = 40;
    term.output.emit("resize");
    // The whole share on one screen again: its first part, which is all of it.
    await until(() => since(term, before).includes("Select this text to copy it:"));
    expect(since(term, before)).toContain(BLOB);
    expect(since(term, before)).not.toMatch(/Part \d of/);
    // Small again: the part on screen was the first, and the first comes back.
    const grown = term.written().length;
    term.output.columns = 50;
    term.output.rows = 16;
    term.output.emit("resize");
    await until(() => /Part \d of 3/.test(since(term, grown)));
    expect(since(term, grown)).toContain("Part 1 of 3");
    term.input.write("\x03");
    expect(await done).toBe(0);
  });

  it("Codex: e shares through Codex's route, and a pasted code goes in against the list's revision", async () => {
    const term = fakeTerminal();
    const deck = codexDeck();
    const ask = deck.source.ask;
    deck.source.ask = async (d: unknown, o: Asked) => {
      if (o.path === "/api/codex-accounts-share") {
        deck.calls.push({ method: o.method ?? "GET", path: o.path, body: o.body });
        return { ok: true, status: 200, body: { ok: true, blob: CBLOB, count: 1 } };
      }
      if (o.path === "/api/codex-accounts-import") {
        deck.calls.push({ method: o.method ?? "GET", path: o.path, body: o.body });
        return { ok: true, status: 200, body: { ok: true, results: [{ id: CXB, status: "already_imported" }, { id: "d".repeat(20), status: "imported" }], revision: 8 } };
      }
      return ask(d, o);
    };
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes(" Codex "));
    term.input.write("c");
    await until(() => term.screenText().includes("ann@openai.example"));
    term.input.write("e");
    // The picker first, with its warning, and nothing asked of the deck yet.
    await until(() => term.screenText().includes("Share Codex accounts"));
    expect(term.screenText()).toContain("The share code contains live sign-in credentials.");
    expect(posts(deck.calls, "/api/codex-accounts-share")).toEqual([]);
    term.input.write("\r");
    await until(() => term.screenText().includes(CBLOB));
    expect(posts(deck.calls, "/api/codex-accounts-share").map(c => c.body)).toEqual([{ ids: [CXA] }]);
    expect(term.screenText()).toContain("The share code contains live sign-in credentials.");
    const before = term.written().length;
    term.input.write("\x1b");
    await until(() => since(term, before).includes("ann@openai.example"));
    term.input.write("+");
    await until(() => term.screenText().includes("Add a Codex account"));
    term.input.write("\t");
    await until(() => term.screenText().includes("Paste an account shared from another deck"));
    term.input.write(`\x1b[200~${CBLOB}\n\x1b[201~`);
    await until(() => term.screenText().includes(`${CBLOB.length.toLocaleString("en-US")} characters`));
    term.input.write("\r");
    await until(() => term.screenText().includes("Added: 1. Already imported: 1."));
    expect(posts(deck.calls, "/api/codex-accounts-import").map(c => c.body)).toEqual([{ blob: CBLOB, expectedRevision: 7 }]);
    expect(posts(deck.calls, "/api/claude-accounts/admin")).toEqual([]);
    term.input.write("q");
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("Codex: an import refused because the list moved reads the list again, and enter sends the new revision", async () => {
    const term = fakeTerminal();
    const deck = codexDeck();
    const ask = deck.source.ask;
    let tries = 0;
    deck.source.ask = async (d: unknown, o: Asked) => {
      if (o.path === "/api/codex-accounts-import") {
        deck.calls.push({ method: o.method ?? "GET", path: o.path, body: o.body });
        tries += 1;
        if (tries === 1) {
          deck.box.codex = { ...deck.box.codex, revision: 9 };
          return { ok: false, status: 409, body: { ok: false, reason: "selection_conflict" } };
        }
        return { ok: true, status: 200, body: { ok: true, results: [{ id: "d".repeat(20), status: "imported" }], revision: 10 } };
      }
      return ask(d, o);
    };
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes(" Codex "));
    term.input.write("c");
    await until(() => term.screenText().includes("ann@openai.example"));
    term.input.write("+");
    await until(() => term.screenText().includes("Add a Codex account"));
    term.input.write("\t");
    await until(() => term.screenText().includes("Paste an account shared from another deck"));
    term.input.write(`\x1b[200~${CBLOB}\x1b[201~`);
    await until(() => term.screenText().includes(`${CBLOB.length.toLocaleString("en-US")} characters`));
    const reads = () => deck.calls.filter(c => c.path === "/api/codex-profiles").length;
    const before = reads();
    term.input.write("\r");
    await until(() => term.screenText().includes("The account list changed. It has been read again — enter tries once more."));
    expect(reads()).toBeGreaterThan(before);
    term.input.write("\r");
    await until(() => posts(deck.calls, "/api/codex-accounts-import").length === 2);
    expect(posts(deck.calls, "/api/codex-accounts-import").map(c => (c.body as Row).expectedRevision)).toEqual([7, 9]);
    term.input.write("\x03");
    expect(await done).toBe(0);
  });
});

// #100: the screen stayed on the numbers it had while it stayed up, and only
// quitting and opening it again brought the new ones. A deck that restarts —
// an update, the banner's Restart, a CLI installed while it ran — is up again
// on the same port within a second with a new token, and every reading asked
// with the old one was refused 401 from then on.
describe("a deck that restarted under the screen (#100)", () => {
  type Asked = { method?: string; path: string; body?: unknown };
  /** A deck whose token is the one it was started with, as the deck's request
   *  gates make it; `restart` gives it a new one, and `five` is #1's five-hour
   *  figure. `roster` holds statuses the next account reads answer with. */
  function restartingDeck() {
    const st = { token: "first", five: 10, roster: [] as number[], asked: [] as string[], switched: [] as number[], finds: 0 };
    const rows = () => ROWS.map(r => (r.num === 1
      ? { ...r, lanes: [lane("five_hour", "5h", st.five, Date.now() / 1000 + 3600), lane("seven_day", "7d", 21, Date.now() / 1000 + 86_400)] }
      : r));
    const plain = fakeDeck();
    const deck = fakeDeck({
      find: async () => { st.finds++; return { port: 4999, version: "3.46.0", token: st.token }; },
      ask: async (d: unknown, o: Asked) => {
        const token = (d as { token?: string }).token;
        st.asked.push(`${token} ${o.method ?? "GET"} ${o.path}`);
        if (token !== st.token) return { ok: false, status: 401, body: { error: "unauthenticated" } };
        if (o.path.startsWith("/api/claude-accounts")) {
          const status = st.roster.shift() ?? 200;
          return status === 200
            ? { ok: true, status, body: { ok: true, activeNum: 1, accounts: rows() } }
            : { ok: false, status, body: null };
        }
        return plain.source.ask(d, o);
      },
      // The deck's own switch answers a refused token with its body, as
      // switchThroughDeck hands it on.
      switchDeck: async (d: unknown, num: number) => {
        const token = (d as { token?: string }).token;
        st.asked.push(`${token} POST /api/claude-accounts/switch`);
        if (token !== st.token) return { error: "unauthenticated" };
        st.switched.push(num);
        return { ok: true, output: "switched" };
      },
    });
    return { deck, st, restart: () => { st.token = "second"; } };
  }

  it("reads on from the deck found again, with no notice and nothing to reopen", async () => {
    let t = Date.now();
    const term = fakeTerminal(120, 30);
    const { deck, st, restart } = restartingDeck();
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, now: () => t, ...LOOK });
    await until(() => term.screenText().includes("alice@corp.example") && st.asked.some(a => a.startsWith("first GET /api/claude-accounts")));
    expect(term.screenText()).not.toContain("77%");
    const found = st.finds;
    restart();
    st.five = 77;
    t += 20_000;                      // every reading due again
    await until(() => term.screenText().includes("77%"));
    // Asked with the old token, refused, and asked again with the new one.
    expect(st.asked.filter(a => a.startsWith("second GET /api/claude-accounts")).length).toBeGreaterThan(0);
    expect(term.screenText()).not.toContain("answered 401");
    // Every reading was refused at once, and one look for the deck served them all.
    expect(st.finds - found).toBe(1);
    const before = st.finds;
    t += 20_000;
    await until(() => st.asked.filter(a => a.startsWith("second GET /api/claude-accounts")).length >= 2);
    expect(st.finds).toBe(before);    // nothing refused, nothing looked for
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("enter after a restart switches once, through the deck found again", async () => {
    const term = fakeTerminal(120, 30);
    const { deck, st, restart } = restartingDeck();
    const { out } = quietOut();
    // The clock stands still: no reading finds the new deck before the key.
    const t = Date.now();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, now: () => t, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    restart();
    term.input.write("\x1b[B");      // down, onto #2
    term.input.write("\r");
    await until(() => term.screenText().includes("switched to #2 bob@home.example (home)"));
    expect(st.switched).toEqual([2]);
    expect(st.asked.filter(a => a.endsWith("/api/claude-accounts/switch"))).toEqual([
      "first POST /api/claude-accounts/switch", "second POST /api/claude-accounts/switch",
    ]);
    expect(term.screenText()).not.toContain("unauthenticated");
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("takes its own failure notice down once the accounts read well again", async () => {
    let t = Date.now();
    const term = fakeTerminal(120, 30);
    const { deck, st } = restartingDeck();
    st.roster.push(500);
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, now: () => t, ...LOOK });
    await until(() => term.screenText().includes("the deck on 4999 answered 500"));
    st.five = 42;
    t += 20_000;
    await until(() => term.screenText().includes("42%"));
    // The whole screen again, as a resize draws it: the notice is not on it.
    const mark = term.written().length;
    term.output.emit("resize");
    await until(() => stripAnsi(term.written().slice(mark)).includes("42%"));
    expect(stripAnsi(term.written().slice(mark))).not.toContain("answered 500");
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("a notice that is not the roster's own stays up through a good read", async () => {
    const term = fakeTerminal(120, 30);
    const deck = fakeDeck({ switchDeck: async () => ({ ok: false, reason: "timeout" }) });
    const forced = () => deck.calls.filter(c => c.path === "/api/claude-accounts?refresh=1").length;
    const { out } = quietOut();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, ...LOOK });
    await until(() => term.screenText().includes("bob@home.example"));
    const before = forced();
    term.input.write("\x1b[B");       // down, onto #2
    term.input.write("\r");
    await until(() => term.screenText().includes("claude-swap took too long to answer"));
    // The switch reads the accounts again, and that good read leaves a
    // notice it did not put up where it is.
    await until(() => forced() > before);
    await new Promise(r => setTimeout(r, 50));
    const mark = term.written().length;
    term.output.emit("resize");
    await until(() => stripAnsi(term.written().slice(mark)).includes("bob@home.example"));
    expect(stripAnsi(term.written().slice(mark))).toContain("claude-swap took too long to answer");
    term.input.write("q");
    expect(await done).toBe(0);
  });

  it("a deck that answers 401 with its token unchanged is asked each reading once", async () => {
    const term = fakeTerminal(120, 30);
    const asked: string[] = [];
    const deck = fakeDeck({
      ask: async (_d: unknown, o: Asked) => {
        asked.push(`${o.method ?? "GET"} ${o.path}`);
        return { ok: false, status: 401, body: { error: "unauthenticated" } };
      },
    });
    const { out } = quietOut();
    // The clock stands still: each reading runs once, at the start.
    const t = Date.now();
    const done = runTui({}, out, { input: term.input, output: term.output, source: deck.source, tickMs: 20, now: () => t, ...LOOK });
    await until(() => term.screenText().includes("the deck on 4999 answered 401"));
    await new Promise(r => setTimeout(r, 200));
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked).size).toBe(asked.length);
    term.input.write("q");
    expect(await done).toBe(0);
  });
});

// #100: a window whose reset passed since claude-swap read it went on showing
// its old number, the countdown gone, under "live". The Accounts panel draws
// it as reset (lane-view.ts `lapsed`), and the screen now does too.
describe("a window whose reset has passed (#100)", () => {
  const passed = () => view.withRoster(deckState(), {
    ok: true, activeNum: 1,
    accounts: ROWS.map(r => (r.num === 1
      ? { ...r, lanes: [lane("five_hour", "5h", 95, NOW / 1000 - 60), lane("seven_day", "7d", 21, NOW / 1000 + 86_400)] }
      : r)),
  });

  it("says reset where the number was, in the list and the detail, at every width", () => {
    for (const columns of [160, 120, 100, 80, 60]) {
      const lines = text(frame(passed(), columns, 30).lines);
      const alice = lines.find(l => l.includes("alice@corp.example") || l.includes("work"))!;
      const bob = lines.find(l => l.includes("bob@home.example") || l.includes("home"))!;
      expect(alice, `${columns}: #1's row`).toBeDefined();
      expect(alice, `${columns}: #1's row`).not.toContain("95%");
      expect(alice, `${columns}: #1's row`).toMatch(/reset|↻/);
      expect(alice.length, `${columns}: the row keeps its width`).toBe(bob.length);
      if (alice.includes("7d")) expect(alice.indexOf("7d"), `${columns}: 7d lines up`).toBe(bob.indexOf("7d"));
      if (bob.includes("21%") || bob.includes("22%")) {
        expect(alice.indexOf("21%"), `${columns}: the 7d figure lines up`).toBe(bob.indexOf("22%"));
      }
    }
  });

  it("the detail says reset with its bar empty, and the 7d line is untouched", () => {
    const lines = text(frame(passed(), 120, 30).lines);
    const five = lines.filter(l => /\b5h\b/.test(l) && !l.includes("@"));
    expect(five.some(l => l.includes("reset") && !l.includes("95%")), five.join("\n")).toBe(true);
    // A space between the meter and the word, and the word where the
    // percentage ends on the 7d line below it.
    const word = five.find(l => l.includes("reset"))!;
    expect(word).toMatch(/\S reset/);
    const seven7 = lines.find(l => /\b7d\b/.test(l) && !l.includes("@") && l.includes("21%"))!;
    expect(word.indexOf("reset") + "reset".length).toBe(seven7.indexOf("21%") + "21%".length);
    const seven = lines.filter(l => /\b7d\b/.test(l) && !l.includes("@"));
    expect(seven.some(l => l.includes("21%")), seven.join("\n")).toBe(true);
  });

  it("is not reset a second before, and lapsed() keeps the panel's rule", () => {
    expect(view.lapsed({ resetAt: NOW / 1000 }, NOW)).toBe(true);
    expect(view.lapsed({ resetAt: NOW / 1000 + 1 }, NOW)).toBe(false);
    expect(view.lapsed({ resetAt: null }, NOW)).toBe(false);
    expect(view.lapsed({ resetAt: 0 }, NOW)).toBe(false);
    expect(view.lapsed({}, NOW)).toBe(false);
    const lines = text(frame(deckState(), 120, 30).lines);
    expect(lines.find(l => l.includes("alice@corp.example"))).toContain("10%");
  });
});
