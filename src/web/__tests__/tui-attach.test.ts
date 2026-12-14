// What `ccdeck tui` runs to go into a session (tui-attach.mjs): the argv as
// data, and the one case a string cannot settle — tmux itself, on a private
// socket in a temp dir, taking the set/bind part and keeping it to the one
// session. No skip gate, on purpose: a machine without tmux returns early, as
// tmux-control-tmux.test.ts does.
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";
// @ts-expect-error — plain .mjs module, no types
import { attachArgv, attachEnv, captureArgv, clientOf, clientsArgv, detachArgv, hintText, labelsArgv, paneDeadArgv, ATTACH_TABLE, MOUSE_BINDINGS } from "../../server/tui-attach.mjs";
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
