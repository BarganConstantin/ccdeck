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
import { attachArgv, attachEnv, captureArgv, hintText, ATTACH_TABLE, MOUSE_BINDINGS } from "../../server/tui-attach.mjs";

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

  it("sets every option on the session or its window, never globally, and binds only Ctrl+Q, Shift+Enter and the mouse", () => {
    const cmds = commands(attachArgv(base));
    expect(argv_has(cmds, "-g")).toBe(false);
    const sets = cmds.filter(c => c[0] === "set-option");
    const named = Object.fromEntries(sets.map(c => [c.at(-2), c.at(-1)]));
    expect(named).toMatchObject({
      status: "on", "status-position": "bottom", "status-left-length": "200", "status-right": "",
      "window-status-format": "", "window-status-current-format": "", prefix: "None", prefix2: "None", "key-table": ATTACH_TABLE,
      "status-left": " Claude · alpha — Ctrl+Q ← list ",
      "status-style": "fg=colour245,bg=colour236",
    });
    for (const c of sets) expect(c).toContain("=ccdeck-claude-0a1b2c3d:");
    expect(sets.filter(c => c.includes("-w")).map(c => c.at(-2)).sort()).toEqual(["window-status-current-format", "window-status-format"]);
    const binds = cmds.filter(c => c[0] === "bind-key");
    expect(binds.every(c => c[1] === "-T" && c[2] === ATTACH_TABLE)).toBe(true);
    expect(binds[0]).toEqual(["bind-key", "-T", ATTACH_TABLE, "C-q", "detach-client"]);
    expect(binds.slice(2).map(c => c[3])).toEqual(MOUSE_BINDINGS.map(([k]: string[]) => k));
    expect(MOUSE_BINDINGS.map(([k]: string[]) => k)).toEqual(expect.arrayContaining(["WheelUpPane", "MouseDrag1Pane", "MouseDown1Pane"]));
  });

  // Shift+Enter reaches the agent as Alt+Enter (ESC CR), its new line, from
  // this table only: no extended-keys, nothing server- or session-wide.
  it("sends Shift+Enter as ESC CR from its own table, and turns no extended keys on", () => {
    const argv = attachArgv(base);
    const binds = commands(argv).filter(c => c[0] === "bind-key");
    expect(binds[1]).toEqual(["bind-key", "-T", ATTACH_TABLE, "S-Enter", "send-keys -H 1b 0d"]);
    expect(argv.some(a => /extended-keys/.test(a))).toBe(false);
    expect(argv_has(commands(argv), "-g")).toBe(false);
    expect(argv_has(commands(argv), "-s")).toBe(false);
  });

  it("reads a pane's screen through the deck's tmux, by its exact name", () => {
    expect(captureArgv({ tmux: TMUX, name: "ccdeck-att-0a1b2c3d" }))
      .toEqual(["/opt/tmux", "-S", "/tmp/tmux-1000/ccdeck", "capture-pane", "-p", "-t", "=ccdeck-att-0a1b2c3d:"]);
  });

  it("escapes # and % in the hint, drops control characters, and never ends it with a semicolon", () => {
    expect(hintText({ kind: "Terminal", project: "a#(rm)b%d", unicode: true })).toBe(" Terminal · a##(rm)b%%d — Ctrl+Q ← list ");
    expect(hintText({ kind: "Claude", project: "x\ny\x1b", unicode: true })).not.toMatch(/[\x00-\x1f]/);
    const argv = attachArgv({ ...base, project: "weird;" });
    expect(argv.filter(a => a.endsWith(";") && a !== ";")).toEqual([]);
  });

  it("has an ASCII hint and no colour when asked", () => {
    const cmds = commands(attachArgv({ ...base, unicode: false, color: false }));
    const named = Object.fromEntries(cmds.filter(c => c[0] === "set-option").map(c => [c.at(-2), c.at(-1)]));
    expect(named["status-left"]).toBe(" Claude . alpha - Ctrl+Q <- list ");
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
  it("sets the options on that session only and binds Ctrl+Q in its own table", () => {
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
      expect(val(mine, "status-left")).toBe(" Claude · alpha — Ctrl+Q ← list ");
      expect(val(mine, "window-status-format", true)).toBe("");
      // Not the other session, and not the server's globals.
      expect(val("=other:", "key-table")).toBe("root");
      expect(val("=other:", "prefix")).toBe("C-b");
      expect(run("show-options", "-g", "-v", "key-table").stdout.trim()).toBe("root");
      expect(run("show-options", "-g", "-v", "prefix").stdout.trim()).toBe("C-b");

      const keys = run("list-keys", "-T", ATTACH_TABLE).stdout;
      expect(keys).toMatch(/-T ccdeck-tui\s+C-q\s+detach-client/);
      expect(keys).toMatch(/-T ccdeck-tui\s+S-Enter\s+send-keys -H 1b 0d/);
      expect(run("show-options", "-s", "-v", "extended-keys").stdout.trim()).toBe("off");
      expect(run("list-keys", "-T", "root").stdout).not.toMatch(/S-Enter/);
      expect(keys).toMatch(/-T ccdeck-tui\s+WheelUpPane\s/);
      expect(run("list-keys", "-T", "root").stdout).not.toMatch(/C-q\s+detach-client/);
    } finally {
      run("kill-server");
      rmTempDir(dir);
    }
  });
});
