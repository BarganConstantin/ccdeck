// What `ccdeck tui` runs to go into a session (tui-attach.mjs): the argv as
// data, and the one case a string cannot settle — tmux itself, on a private
// socket in a temp dir, taking the set/bind part and keeping it to the one
// session. No skip gate, on purpose: a machine without tmux returns early, as
// tmux-control-tmux.test.ts does.
import { describe, it, expect } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";
// @ts-expect-error — plain .mjs module, no types
import { attachArgv, attachEnv, captureArgv, clientOf, clientsArgv, detachArgv, hintText, labelsArgv, paneDeadArgv, pinArgv, unpinArgv, ATTACH_TABLE, MOUSE_BINDINGS, SIZE_HOOK, SIZE_HOOK_COMMAND, ACTIVE_HOOK, ACTIVE_HOOK_COMMAND } from "../../server/tui-attach.mjs";
// @ts-expect-error — plain .mjs module, no types
import { labelledPane } from "../../server/tui-open.mjs";

const TMUX = { path: "/opt/tmux", socket: "/tmp/tmux-1000/ccdeck" };
const base = { tmux: TMUX, name: "ccdeck-claude-0a1b2c3d", kind: "Claude", project: "alpha" };

/** The argv's commands, split at the standalone ";" arguments. */
function commands(argv: string[]): string[][] {
  const out: string[][] = [[]];
  for (const a of argv.slice(4)) { if (a === ";") out.push([]); else out.at(-1)!.push(a); }
  return out.filter(c => c.length);
}

describe("attachArgv", () => {
  it("is one tmux: the deck's binary and socket, the commands, then the attach to the exact name", () => {
    const argv = attachArgv(base);
    expect(argv.slice(0, 4)).toEqual(["/opt/tmux", "-u", "-S", "/tmp/tmux-1000/ccdeck"]);
    expect(argv.slice(-3)).toEqual(["attach-session", "-t", "=ccdeck-claude-0a1b2c3d"]);
    const cmds = commands(argv);
    expect(cmds.at(-1)).toEqual(["attach-session", "-t", "=ccdeck-claude-0a1b2c3d"]);
  });

  it("sets every option on the session or its window, never globally, and binds only Ctrl+Q, F1, Shift+Enter and the mouse", () => {
    const cmds = commands(attachArgv(base));
    expect(argv_has(cmds, "-g")).toBe(false);
    const sets = cmds.filter(c => c[0] === "set-option");
    const named = Object.fromEntries(sets.map(c => [c.at(-2), c.at(-1)]));
    expect(named).toMatchObject({
      status: "on", "status-position": "bottom", "status-left-length": "200", "status-right": "",
      "window-status-format": "", "window-status-current-format": "", prefix: "None", prefix2: "None", "key-table": ATTACH_TABLE,
      "status-left": " Claude · alpha — Ctrl+Q/F1 ← list ",
      "status-style": "fg=colour245,bg=colour236",
    });
    for (const c of sets) expect(c).toContain("=ccdeck-claude-0a1b2c3d:");
    expect(sets.filter(c => c.includes("-w")).map(c => c.at(-2)).sort()).toEqual(["window-status-current-format", "window-status-format"]);
    const binds = cmds.filter(c => c[0] === "bind-key");
    expect(binds.every(c => c[1] === "-T" && c[2] === ATTACH_TABLE)).toBe(true);
    expect(binds[0]).toEqual(["bind-key", "-T", ATTACH_TABLE, "C-q", "detach-client"]);
    expect(binds[1]).toEqual(["bind-key", "-T", ATTACH_TABLE, "F1", "detach-client"]);
    expect(binds.slice(3).map(c => c[3])).toEqual(MOUSE_BINDINGS.map(([k]: string[]) => k));
    expect(MOUSE_BINDINGS.map(([k]: string[]) => k)).toEqual(expect.arrayContaining(["WheelUpPane", "MouseDrag1Pane", "MouseDown1Pane"]));
  });

  // Shift+Enter reaches the agent as Alt+Enter (ESC CR), its new line, from
  // this table only: no extended-keys, nothing server- or session-wide.
  it("sends Shift+Enter as ESC CR from its own table, and turns no extended keys on", () => {
    const argv = attachArgv(base);
    const binds = commands(argv).filter(c => c[0] === "bind-key");
    expect(binds[2]).toEqual(["bind-key", "-T", ATTACH_TABLE, "S-Enter", "send-keys -H 1b 0d"]);
    expect(argv.some(a => /extended-keys/.test(a))).toBe(false);
    expect(argv_has(commands(argv), "-g")).toBe(false);
    expect(argv_has(commands(argv), "-s")).toBe(false);
  });

  it("reads a pane's screen through the deck's tmux, by its exact name", () => {
    expect(captureArgv({ tmux: TMUX, name: "ccdeck-att-0a1b2c3d" }))
      .toEqual(["/opt/tmux", "-u", "-S", "/tmp/tmux-1000/ccdeck", "capture-pane", "-p", "-J", "-S", "-50", "-t", "=ccdeck-att-0a1b2c3d:"]);
  });

  it("asks whether a pane stopped, lists its session's clients and lets one go, by exact names", () => {
    expect(paneDeadArgv({ tmux: TMUX, name: "ccdeck-att-0a1b2c3d" }))
      .toEqual(["/opt/tmux", "-u", "-S", "/tmp/tmux-1000/ccdeck", "display-message", "-p", "-t", "=ccdeck-att-0a1b2c3d:", "#{pane_dead}"]);
    expect(clientsArgv({ tmux: TMUX, name: "ccdeck-att-0a1b2c3d" }))
      .toEqual(["/opt/tmux", "-u", "-S", "/tmp/tmux-1000/ccdeck", "list-clients", "-t", "=ccdeck-att-0a1b2c3d", "-F", "#{client_pid} #{client_name}"]);
    expect(detachArgv({ tmux: TMUX, client: "/dev/pts/7" }))
      .toEqual(["/opt/tmux", "-u", "-S", "/tmp/tmux-1000/ccdeck", "detach-client", "-t", "/dev/pts/7"]);
  });

  it("picks this screen's client by its process, never another view's", () => {
    const text = "1200 /dev/pts/3\n4242 /dev/pts/7\n";
    expect(clientOf(text, 4242)).toBe("/dev/pts/7");
    expect(clientOf(text, 42)).toBeNull();
    expect(clientOf("", 4242)).toBeNull();
    expect(clientOf(undefined, 4242)).toBeNull();
  });

  it("escapes # and % in the hint, drops control characters, and never ends it with a semicolon", () => {
    expect(hintText({ kind: "Terminal", project: "a#(rm)b%d", unicode: true })).toBe(" Terminal · a##(rm)b%%d — Ctrl+Q/F1 ← list ");
    expect(hintText({ kind: "Claude", project: "x\ny\x1b", unicode: true })).not.toMatch(/[\x00-\x1f]/);
    const argv = attachArgv({ ...base, project: "weird;" });
    expect(argv.filter(a => a.endsWith(";") && a !== ";")).toEqual([]);
  });

  it("has an ASCII hint and no colour when asked", () => {
    const cmds = commands(attachArgv({ ...base, unicode: false, color: false }));
    const named = Object.fromEntries(cmds.filter(c => c[0] === "set-option").map(c => [c.at(-2), c.at(-1)]));
    expect(named["status-left"]).toBe(" Claude . alpha - Ctrl+Q/F1 <- list ");
    expect(named["status-left"]).toMatch(/^[\x20-\x7e]*$/);
    expect(named["status-style"]).toBe("default");
  });
});

function argv_has(cmds: string[][], flag: string) { return cmds.some(c => c.includes(flag)); }

// The desktop app's view of a session is a tmux client too, and each fit it
// makes took the window's size from the person at the terminal. While the
// terminal is in, its size holds; when tmux lets go, the view's comes back.
describe("pinArgv and unpinArgv", () => {
  it("pins the exact session's window to the terminal less the status row, and sets the one hook slot that gives it back", () => {
    expect(pinArgv({ tmux: TMUX, name: "ccdeck-claude-0a1b2c3d", columns: 150, rows: 41 })).toEqual([
      "/opt/tmux", "-u", "-S", "/tmp/tmux-1000/ccdeck",
      "resize-window", "-t", "=ccdeck-claude-0a1b2c3d:", "-x", "150", "-y", "40", ";",
      "set-hook", "-t", "=ccdeck-claude-0a1b2c3d:", "client-detached[91]", SIZE_HOOK_COMMAND, ";",
      "set-hook", "-t", "=ccdeck-claude-0a1b2c3d:", "client-active[92]", ACTIVE_HOOK_COMMAND,
    ]);
    expect(SIZE_HOOK).toBe("client-detached[91]");
    expect(ACTIVE_HOOK).toBe("client-active[92]");
  });

  it("sets the client-active hook LAST, so a tmux without it (3.2) fails that one command after the pin and the detach hook ran (CCD-23)", () => {
    const cmds = commands(pinArgv({ tmux: TMUX, name: "s", columns: 80, rows: 24 }));
    expect(cmds.map(c => c[0])).toEqual(["resize-window", "set-hook", "set-hook"]);
    expect(cmds.at(-1)).toEqual(["set-hook", "-t", "=s:", ACTIVE_HOOK, ACTIVE_HOOK_COMMAND]);
    expect(ACTIVE_HOOK_COMMAND).toBe(
      `if-shell -F '#{m:/dev/*,#{hook_client}}' "run-shell -C 'resize-window -x #{client_width} -y #{e|-:#{client_height},1}'"`);
  });

  it("keeps each side between 1 and 10000, whatever the terminal says", () => {
    const sides = (columns: number, rows: number) => {
      const argv = pinArgv({ tmux: TMUX, name: "s", columns, rows });
      return [argv[argv.indexOf("-x") + 1], argv[argv.indexOf("-y") + 1]];
    };
    expect(sides(0, 1)).toEqual(["1", "1"]);
    expect(sides(Number.NaN, Number.NaN)).toEqual(["1", "1"]);
    expect(sides(80.7, 24.9)).toEqual(["80", "23"]);
    expect(sides(50_000, 50_000)).toEqual(["10000", "10000"]);
  });

  it("gives the window back to tmux's own rule and removes only its own hook slot", () => {
    expect(unpinArgv({ tmux: TMUX, name: "ccdeck-claude-0a1b2c3d" })).toEqual([
      "/opt/tmux", "-u", "-S", "/tmp/tmux-1000/ccdeck",
      "set-option", "-w", "-u", "-t", "=ccdeck-claude-0a1b2c3d:", "window-size", ";",
      "set-hook", "-u", "-t", "=ccdeck-claude-0a1b2c3d:", "client-detached[91]", ";",
      "set-hook", "-u", "-t", "=ccdeck-claude-0a1b2c3d:", "client-active[92]",
    ]);
  });

  it("clears the pin only for a client on a terminal, removes itself and the active hook, and carries no session's name", () => {
    expect(SIZE_HOOK_COMMAND).toBe("if-shell -F '#{m:/dev/*,#{hook_client}}' 'set-option -w -u window-size ; set-hook -u client-detached[91] ; set-hook -u client-active[92]'");
  });
});

describe("attachEnv", () => {
  it("drops the marks of an outer tmux and keeps the rest, without touching its input", () => {
    const env = { TMUX: "/x,1,0", TMUX_PANE: "%1", TERM: "xterm-256color", HOME: "/h" };
    expect(attachEnv(env)).toEqual({ TERM: "xterm-256color", HOME: "/h" });
    expect(env.TMUX).toBe("/x,1,0");
  });
});

function realTmux(): string | null {
  if (process.platform === "win32") return null;
  for (const bin of [process.env.CCDECK_TMUX, "tmux"]) {
    if (!bin) continue;
    const r = spawnSync(bin, ["-V"], { encoding: "utf8", timeout: 5000 });
    const m = /^tmux (?:next-)?(\d+)\.(\d+)/.exec(r.stdout ?? "");
    if (r.status === 0 && m && (Number(m[1]) > 3 || (Number(m[1]) === 3 && Number(m[2]) >= 2))) return bin;
  }
  return null;
}

describe("against a real tmux", () => {
  it("reads a stopped pane as stopped and a running one as running, its wrapped last line whole, and no client on either", () => {
    const bin = realTmux();
    if (!bin) return;
    const dir = mkdtempSync(join(tmpdir(), "ccdeck-attach-"));
    const socket = join(dir, "sock");
    const tmux = { path: bin, socket };
    const run = (...args: string[]) => spawnSync(bin, ["-S", socket, "-f", "/dev/null", ...args], { encoding: "utf8", timeout: 10_000 });
    const ask = (argv: string[]) => spawnSync(argv[0], argv.slice(1), { encoding: "utf8", timeout: 10_000 });
    try {
      // As the deck keeps a wrapper: the pane stays once its command left.
      expect(run("new-session", "-d", "-s", "ccdeck-att-11111111", "cat").status).toBe(0);
      expect(run("set-option", "-g", "remain-on-exit", "on").status).toBe(0);
      // And without tmux's own "Pane is dead" line, as the deck sets it (3.3+).
      run("set-option", "-g", "-q", "remain-on-exit-format", "");
      // 20 columns by 3 rows: the line it leaves wraps past the top, as on a
      // phone over SSH.
      const said = "The background service has no process for session 0a1b2c3d";
      expect(run("new-session", "-d", "-x", "20", "-y", "3", "-s", "ccdeck-att-0a1b2c3d", "sh", "-c", `echo ${said}; exit 1`).status).toBe(0);
      let dead = "";
      for (let n = 0; n < 50 && dead !== "1"; n++) {
        dead = ask(paneDeadArgv({ tmux, name: "ccdeck-att-0a1b2c3d" })).stdout.trim();
        if (dead !== "1") spawnSync("sleep", ["0.1"]);
      }
      expect(dead).toBe("1");
      expect(ask(paneDeadArgv({ tmux, name: "ccdeck-att-11111111" })).stdout.trim()).toBe("0");
      // The wrapped line comes back whole, not its last rows.
      const rows = ask(captureArgv({ tmux, name: "ccdeck-att-0a1b2c3d" })).stdout.split("\n").map(r => r.trimEnd()).filter(Boolean);
      expect(rows).toContain(said);
      const listed = ask(clientsArgv({ tmux, name: "ccdeck-att-0a1b2c3d" }));
      expect(listed.status, listed.stderr).toBe(0);
      expect(clientOf(listed.stdout, process.pid)).toBeNull();
    } finally {
      run("kill-server");
      rmTempDir(dir);
    }
  });


  // A screen whose SSH sends LC_ALL=C (or no locale at all): tmux without -u
  // writes the tabs of a -F list, and any letter past ASCII, as "_".
  it("reads tmux's lists and a pane's words whole under LC_ALL=C", () => {
    const bin = realTmux();
    if (!bin) return;
    const dir = mkdtempSync(join(tmpdir(), "ccdeck-attach-"));
    const socket = join(dir, "sock");
    const tmux = { path: bin, socket };
    const run = (...args: string[]) => spawnSync(bin, ["-S", socket, "-f", "/dev/null", ...args], { encoding: "utf8", timeout: 10_000 });
    const { LANG: _l, LC_CTYPE: _c, ...rest } = process.env;
    const env = { ...rest, LC_ALL: "C" };
    const ask = (argv: string[]) => spawnSync(argv[0], argv.slice(1), { encoding: "utf8", timeout: 10_000, env });
    const id = "0a1b2c3d-1111-2222-3333-444444444444";
    try {
      expect(run("new-session", "-d", "-x", "40", "-y", "5", "-s", "ccdeck-att-0a1b2c3d", "sh", "-c", "printf '\\342\\234\\273 ready\\n'; exec cat").status).toBe(0);
      expect(run("set-option", "-t", "=ccdeck-att-0a1b2c3d:", "@ccdeck-session", id).status).toBe(0);
      expect(run("set-option", "-t", "=ccdeck-att-0a1b2c3d:", "@ccdeck-kind", "attach").status).toBe(0);
      const listed = ask(labelsArgv({ tmux }));
      expect(listed.status, listed.stderr).toBe(0);
      expect(labelledPane(listed.stdout, id, "attach")).toEqual({ name: "ccdeck-att-0a1b2c3d", dead: false });
      let screen = "";
      for (let n = 0; n < 50 && !screen.includes("ready"); n++) {
        screen = ask(captureArgv({ tmux, name: "ccdeck-att-0a1b2c3d" })).stdout;
        if (!screen.includes("ready")) spawnSync("sleep", ["0.1"]);
      }
      expect(screen).toContain("\u273b ready");
    } finally {
      run("kill-server");
      rmTempDir(dir);
    }
  });

  it("sets the options on that session only and binds Ctrl+Q and F1 in its own table", () => {
    const bin = realTmux();
    if (!bin) return;
    const dir = mkdtempSync(join(tmpdir(), "ccdeck-attach-"));
    const socket = join(dir, "sock");
    const run = (...args: string[]) => spawnSync(bin, ["-S", socket, "-f", "/dev/null", ...args], { encoding: "utf8", timeout: 10_000 });
    try {
      expect(run("new-session", "-d", "-s", "ccdeck-claude-0a1b2c3d", "cat").status).toBe(0);
      expect(run("new-session", "-d", "-s", "other", "cat").status).toBe(0);
      const argv = attachArgv({ ...base, tmux: { path: bin, socket } });
      // The argv as it runs, less the attach (there is no terminal here).
      const setPart = argv.slice(4, argv.lastIndexOf("attach-session") - 1);
      const r = run(...setPart);
      expect(r.status, r.stderr).toBe(0);

      const val = (target: string, name: string, w = false) => run("show-options", "-A", ...(w ? ["-w"] : []), "-v", "-t", target, name).stdout.replace(/\n$/, "");
      const mine = "=ccdeck-claude-0a1b2c3d:";
      expect(val(mine, "key-table")).toBe(ATTACH_TABLE);
      expect(val(mine, "prefix")).toBe("None");
      expect(val(mine, "status-left")).toBe(" Claude · alpha — Ctrl+Q/F1 ← list ");
      expect(val(mine, "window-status-format", true)).toBe("");
      // Not the other session, and not the server's globals.
      expect(val("=other:", "key-table")).toBe("root");
      expect(val("=other:", "prefix")).toBe("C-b");
      expect(run("show-options", "-g", "-v", "key-table").stdout.trim()).toBe("root");
      expect(run("show-options", "-g", "-v", "prefix").stdout.trim()).toBe("C-b");

      const keys = run("list-keys", "-T", ATTACH_TABLE).stdout;
      expect(keys).toMatch(/-T ccdeck-tui\s+C-q\s+detach-client/);
      expect(keys).toMatch(/-T ccdeck-tui\s+F1\s+detach-client/);
      expect(keys).toMatch(/-T ccdeck-tui\s+S-Enter\s+send-keys -H 1b 0d/);
      expect(run("show-options", "-s", "-v", "extended-keys").stdout.trim()).toBe("off");
      expect(run("list-keys", "-T", "root").stdout).not.toMatch(/S-Enter/);
      expect(keys).toMatch(/-T ccdeck-tui\s+WheelUpPane\s/);
      expect(run("list-keys", "-T", "root").stdout).not.toMatch(/C-q\s+detach-client/);
      expect(run("list-keys", "-T", "root").stdout).not.toMatch(/F1\s+detach-client/);
    } finally {
      run("kill-server");
      rmTempDir(dir);
    }
  });
});

// The pin and its hook on a real tmux, with the two kinds of client the deck
// has: the view's control client (pipes, no terminal, as tmux-control.mjs and
// the engine attach it) and a person's terminal — a tmux client running in a
// pane of a second, outer tmux, which gives it a real tty without a pty
// library. Every server here is this test's own, on sockets in a temp dir.
describe("the window's size against a real tmux", () => {
  const NAME = "ccdeck-claude-0a1b2c3d";
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.TMUX;
  delete env.TMUX_PANE;
  const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

  async function world(bin: string) {
    const dir = mkdtempSync(join(tmpdir(), "ccdeck-size-"));
    const inner = join(dir, "in");
    const outer = join(dir, "out");
    const run = (socket: string, ...args: string[]) => spawnSync(bin, ["-S", socket, "-f", "/dev/null", ...args], { encoding: "utf8", timeout: 10_000, env });
    const ask = (argv: string[]) => spawnSync(argv[0], argv.slice(1), { encoding: "utf8", timeout: 10_000, env });
    expect(run(inner, "new-session", "-d", "-s", NAME, "-x", "115", "-y", "34", "cat").status).toBe(0);
    // As the attach sets it: the status line takes the terminal's last row.
    expect(run(inner, "set-option", "-t", `=${NAME}:`, "status", "on").status).toBe(0);
    const windowId = run(inner, "display-message", "-p", "-t", `=${NAME}:`, "#{window_id}").stdout.trim();
    const size = () => run(inner, "display-message", "-p", "-t", `=${NAME}:`, "#{window_width}x#{window_height}").stdout.trim();
    const pinned = () => run(inner, "show-options", "-w", "-v", "-t", `=${NAME}:`, "window-size").stdout.trim();
    const hooks = () => run(inner, "show-hooks", "-t", `=${NAME}:`).stdout;
    const clients = () => run(inner, "list-clients", "-F", "#{client_name} #{client_control_mode}").stdout.split("\n").filter(Boolean);
    const until = async (what: () => boolean, ms = 5_000) => {
      const end = Date.now() + ms;
      while (!what() && Date.now() < end) await pause(50);
      return what();
    };
    // The view: a control client that fits the window to itself, as tmux-control.mjs resize() does.
    const view = spawn(bin, ["-S", inner, "-C", "attach-session", "-t", `=${NAME}`], { stdio: ["pipe", "pipe", "ignore"], env });
    view.stdout?.resume();
    const fit = async (cols: number, rows: number) => {
      view.stdin?.write(`refresh-client -C ${cols}x${rows}\nselect-window -t ${windowId}\n`);
      await pause(400);
    };
    expect(await until(() => clients().some(c => c.endsWith(" 1")))).toBe(true);
    await fit(115, 34);
    // The person's terminal: 150 x 41, a tmux client of the deck's server in it.
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    expect(run(outer, "new-session", "-d", "-s", "terminal", "-x", "150", "-y", "41",
      `env -u TMUX -u TMUX_PANE ${q(bin)} -S ${q(inner)} attach-session -t ${q(`=${NAME}`)}`).status).toBe(0);
    expect(await until(() => clients().some(c => c.startsWith("/dev/")))).toBe(true);
    const terminalClient = () => clients().find(c => c.startsWith("/dev/"))?.split(" ")[0] ?? null;
    const close = async () => {
      view.stdin?.end();
      run(outer, "kill-server");
      run(inner, "kill-server");
      await until(() => view.exitCode !== null || view.signalCode !== null, 3_000);
      rmTempDir(dir);
    };
    return { tmux: { path: bin, socket: inner }, run, ask, inner, outer, size, pinned, hooks, clients, until, fit, view, terminalClient, close };
  }

  it("holds the terminal's size against the view's fits, and gives it back when the terminal's client leaves", async () => {
    const bin = realTmux();
    if (!bin) return;
    const w = await world(bin);
    try {
      // The fault, as reported: the terminal came in last and has the
      // window, and one fit of the view takes it from under it.
      expect(await w.until(() => w.size() === "150x40")).toBe(true);
      await w.fit(130, 36);
      expect(w.size()).toBe("130x36");
      const pin = w.ask(pinArgv({ tmux: w.tmux, name: NAME, columns: 150, rows: 41 }));
      expect(pin.status, pin.stderr).toBe(0);
      expect(w.size()).toBe("150x40");
      expect(w.pinned()).toBe("manual");
      // Before: each fit of the view took the window. Now it holds.
      await w.fit(115, 34);
      await w.fit(130, 40);
      expect(w.size()).toBe("150x40");
      // Ctrl+Q: the terminal's client detaches; the hook gives the size back
      // and removes itself, and the view's next fit is the window's again.
      const client = w.terminalClient();
      expect(client).toMatch(/^\/dev\//);
      expect(w.run(w.inner, "detach-client", "-t", client!).status).toBe(0);
      expect(await w.until(() => w.pinned() === "")).toBe(true);
      expect(w.hooks()).not.toContain("client-detached[91]");
      expect(w.hooks(), "the detach hook removes the active one with itself (CCD-23)").not.toContain("client-active[92]");
      await w.fit(120, 30);
      expect(w.size()).toBe("120x30");
    } finally {
      await w.close();
    }
  });

  it("gives the size back when the terminal itself goes away, with nothing left to unpin it", async () => {
    const bin = realTmux();
    if (!bin) return;
    const w = await world(bin);
    try {
      expect(w.ask(pinArgv({ tmux: w.tmux, name: NAME, columns: 150, rows: 41 })).status).toBe(0);
      expect(w.pinned()).toBe("manual");
      // The window the client ran in is closed under it: no Ctrl+Q, and no
      // `ccdeck tui` to run the unpin.
      expect(w.run(w.outer, "kill-server").status).toBe(0);
      expect(await w.until(() => w.pinned() === "")).toBe(true);
      await w.fit(120, 30);
      expect(w.size()).toBe("120x30");
    } finally {
      await w.close();
    }
  });

  it("keeps the pin when the view's own client leaves, and the unpin clears it and its hook", async () => {
    const bin = realTmux();
    if (!bin) return;
    const w = await world(bin);
    try {
      expect(w.ask(pinArgv({ tmux: w.tmux, name: NAME, columns: 150, rows: 41 })).status).toBe(0);
      w.view.stdin?.end();
      expect(await w.until(() => !w.clients().some(c => c.endsWith(" 1")))).toBe(true);
      await pause(300);
      expect(w.pinned()).toBe("manual");
      expect(w.size()).toBe("150x40");
      expect(w.hooks()).toContain("client-detached[91]");
      // What `ccdeck tui` runs once tmux lets go: twice is no error.
      for (let n = 0; n < 2; n++) {
        const r = w.ask(unpinArgv({ tmux: w.tmux, name: NAME }));
        expect(r.status, r.stderr).toBe(0);
      }
      expect(w.pinned()).toBe("");
      expect(w.hooks()).not.toContain("client-detached[91]");
      expect(w.hooks()).not.toContain("client-active[92]");
    } finally {
      await w.close();
    }
  });

  it("a last command tmux refuses (a hook it does not have, as client-active on 3.2) fails alone: the commands before it still applied (CCD-23)", async () => {
    const bin = realTmux();
    if (!bin) return;
    const w = await world(bin);
    try {
      const argv = pinArgv({ tmux: w.tmux, name: NAME, columns: 90, rows: 41 });
      const last = argv.lastIndexOf(ACTIVE_HOOK);
      expect(last).toBeGreaterThan(-1);
      argv[last] = "client-no-such-hook[92]";
      const r = w.ask(argv);
      expect(r.status, "the refused command is the exit status").not.toBe(0);
      expect(w.size()).toBe("90x40");
      expect(w.pinned()).toBe("manual");
      expect(w.hooks()).toContain("client-detached[91]");
    } finally {
      await w.close();
    }
  });

  it("a deck pane that is opened takes the size back from a pinned terminal (CCD-23)", async () => {
    const bin = realTmux();
    if (!bin) return;
    const w = await world(bin);
    try {
      const version = w.run(w.inner, "display-message", "-p", "#{version}").stdout.trim().match(/^(\d+)\.(\d+)/);
      const atLeast33 = !!version && (Number(version[1]) > 3 || (Number(version[1]) === 3 && Number(version[2]) >= 3));
      // A phone: the terminal is pinned at 69 columns.
      const pin = w.ask(pinArgv({ tmux: w.tmux, name: NAME, columns: 69, rows: 41 }));
      expect(pin.status, pin.stderr).toBe(atLeast33 ? 0 : pin.status);
      expect(w.size()).toBe("69x40");
      expect(w.pinned()).toBe("manual");
      // The deck's pane is opened: the same three commands as TmuxControl.claim().
      const windowId = w.run(w.inner, "display-message", "-p", "-t", `=${NAME}:`, "#{window_id}").stdout.trim();
      w.view.stdin?.write(`set-option -w -u -t ${windowId} window-size\nrefresh-client -C 110x34\nselect-window -t ${windowId}\n`);
      expect(await w.until(() => w.size() === "110x34")).toBe(true);
      expect(w.pinned(), "the pin is gone").toBe("");
      expect(w.run(w.inner, "display-message", "-p", "-t", `=${NAME}:`, "#{pane_width}").stdout.trim()).toBe("110");
      if (process.platform === "linux") {
        const tty = w.run(w.inner, "display-message", "-p", "-t", `=${NAME}:`, "#{pane_tty}").stdout.trim();
        const ptySize = () => spawnSync("stty", ["-F", tty, "size"], { encoding: "utf8", timeout: 10_000 }).stdout.trim();
        // tmux sizes the pty when it next draws, so it is waited for.
        await w.until(() => ptySize() === "34 110");
        expect(ptySize(), "the pty itself").toBe("34 110");
      }
      if (atLeast33) {
        // The pin is set again after the claim, as the terminal's hook would
        // leave it: a claim took the pin away, so put it back first.
        expect(w.ask(pinArgv({ tmux: w.tmux, name: NAME, columns: 69, rows: 41 })).status).toBe(0);
        expect(w.size()).toBe("69x40");
        w.view.stdin?.write(`set-option -w -u -t ${windowId} window-size\nrefresh-client -C 110x34\nselect-window -t ${windowId}\n`);
        expect(await w.until(() => w.size() === "110x34")).toBe(true);
        // A key in the terminal: the window is the terminal's again, pinned.
        expect(w.run(w.outer, "send-keys", "-t", "terminal:", "x").status).toBe(0);
        expect(await w.until(() => w.size() === "150x40")).toBe(true);
        expect(w.pinned()).toBe("manual");
        // A passive fit of the view cannot take it.
        await w.fit(100, 30);
        expect(w.size()).toBe("150x40");
      }
      // What `ccdeck tui` runs once tmux lets go.
      const r = w.ask(unpinArgv({ tmux: w.tmux, name: NAME }));
      expect(r.status, r.stderr).toBe(0);
      expect(w.hooks()).not.toContain("client-detached[91]");
      expect(w.hooks()).not.toContain("client-active[92]");
    } finally {
      await w.close();
    }
  });
});
