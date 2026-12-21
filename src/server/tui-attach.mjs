// What `ccdeck tui` runs to take the terminal into one of the deck's tmux
// sessions: a single tmux invocation that sets what a person at a terminal
// needs for this client and this session only, then attaches. Pure — the
// caller spawns it (bin/cli/tui.js), and a test reads it.
//
// THE KEY TABLE. A session's `key-table` is the table its clients start in.
// Naming one that holds only its own bindings — Ctrl+Q or F1 detaches — makes
// every other key an unbound key, and an unbound key goes to the program in
// the pane, so the prefix (`prefix None`) and tmux's own keys never get in the
// way of Claude Code or a shell. Every option is set on THIS session or window,
// never with `-g`: the deck's server is shared with the GUI, whose control
// client types with `send-keys`, which ignores key tables, so it is not touched.
//
// The mouse: the wheel, a click and a drag are keys too, looked up in the
// client's table, and `mouse on` is the server's (and a Codex session's own,
// set at launch so Codex asks for the wheel). So the few that matter are
// copied into the table from tmux's root defaults (tmux 3.8 `list-keys -T
// root`), and scrolling back into copy mode and selecting still work.

/** The table the attached client is in. */
export const ATTACH_TABLE = "ccdeck-tui";

/** tmux's root defaults for the pane, copied (tmux 3.8). One command string each. */
export const MOUSE_BINDINGS = Object.freeze([
  ["MouseDown1Pane", "select-pane -t = ; send-keys -M"],
  ["MouseDown2Pane", 'select-pane -t = ; if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { paste-buffer -p }'],
  ["MouseDrag1Pane", 'if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -M }'],
  ["WheelUpPane", 'if-shell -F "#{||:#{alternate_on},#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -e }'],
  ["DoubleClick1Pane", 'select-pane -t = ; if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -H ; send-keys -X select-word ; run-shell -d 0.3 ; send-keys -X copy-pipe-and-cancel }'],
  ["TripleClick1Pane", 'select-pane -t = ; if-shell -F "#{||:#{pane_in_mode},#{mouse_any_flag}}" { send-keys -M } { copy-mode -H ; send-keys -X select-line ; run-shell -d 0.3 ; send-keys -X copy-pipe-and-cancel }'],
]);

/** The hint's text, safe inside a tmux format and a status-left: control
 *  characters out, `#` and `%` doubled so nothing in a folder's name is
 *  expanded, and never a trailing `;` — tmux reads that as the end of a command. */
function plain(text) {
  return String(text ?? "").replace(/[\x00-\x1f\x7f]+/g, " ").replace(/#/g, "##").replace(/%/g, "%%");
}

/** The hint row: `<kind> · <project> — Ctrl+Q/F1 ← list`, with an ASCII variant. */
export function hintText({ kind, project, unicode = true }) {
  const k = plain(kind);
  const p = plain(project);
  return unicode ? ` ${k} · ${p} — Ctrl+Q/F1 ← list ` : ` ${k} . ${p} - Ctrl+Q/F1 <- list `;
}

/**
 * The argv to run: `[tmux, "-u", "-S", socket, ...commands, "attach-session",
 * "-t", "=" + name]`, the commands separated by a standalone ";" argument.
 * `tmux` is the deck's `{ path, socket }`.
 */
export function attachArgv({ tmux, name, kind, project, unicode = true, color = true }) {
  const target = `=${name}:`;
  const set = (...rest) => [...rest, ";"];
  const argv = [tmux.path, "-u", "-S", tmux.socket];
  argv.push(...set("set-option", "-t", target, "status", "on"));
  argv.push(...set("set-option", "-t", target, "status-position", "bottom"));
  argv.push(...set("set-option", "-t", target, "status-left", hintText({ kind, project, unicode })));
  argv.push(...set("set-option", "-t", target, "status-left-length", "200"));
  argv.push(...set("set-option", "-t", target, "status-right", ""));
  argv.push(...set("set-option", "-w", "-t", target, "window-status-format", ""));
  argv.push(...set("set-option", "-w", "-t", target, "window-status-current-format", ""));
  argv.push(...set("set-option", "-t", target, "status-style", color ? "fg=colour245,bg=colour236" : "default"));
  argv.push(...set("set-option", "-t", target, "prefix", "None"));
  argv.push(...set("set-option", "-t", target, "prefix2", "None"));
  argv.push(...set("set-option", "-t", target, "key-table", ATTACH_TABLE));
  argv.push(...set("bind-key", "-T", ATTACH_TABLE, "C-q", "detach-client"));
  // F1 leaves too: one key on a phone's extra-keys row (Termux, JuiceSSH,
  // Termius), where Ctrl+Q takes two. Claude Code and Codex bind no F1, and
  // tmux reads both ESC O P and ESC [ 11 ~ as F1, in this table only.
  argv.push(...set("bind-key", "-T", ATTACH_TABLE, "F1", "detach-client"));
  // Shift+Enter, where the terminal over SSH tells it from Enter, reaches the
  // agent as Alt+Enter (ESC CR), which Claude Code and Codex read as a new
  // line. In this table only: no extended-keys, nothing server- or
  // session-wide (-g, -s), so the deck's own panes and the desktop see no
  // change. A terminal that sends plain CR for Shift+Enter still submits;
  // Alt+Enter is the new line there, and the help says so.
  argv.push(...set("bind-key", "-T", ATTACH_TABLE, "S-Enter", "send-keys -H 1b 0d"));
  for (const [key, command] of MOUSE_BINDINGS) argv.push(...set("bind-key", "-T", ATTACH_TABLE, key, command));
  argv.push("attach-session", "-t", `=${name}`);
  return argv;
}

/** The argv that prints a deck pane's screen as plain text, for the last line
 *  a pane that has stopped left (tui-open.mjs lastLine): `[tmux, "-u", "-S",
 *  socket, "capture-pane", "-p", "-J", "-S", "-50", "-t", "=" + name + ":"]`.
 *  -J gives a line the pane wrapped as the one line it was written as, and
 *  the 50 rows above the screen keep its start when it scrolled up: on a
 *  narrow screen the last row alone is the end of a sentence. Reads only. */
export function captureArgv({ tmux, name }) {
  return [tmux.path, "-u", "-S", tmux.socket, "capture-pane", "-p", "-J", "-S", "-50", "-t", `=${name}:`];
}

/** The argv that lists every pane of the deck's tmux with the session it
 *  carries, one a line as `<session name>\t<dead>\t<session id>\t<kind>`
 *  (tui-open.mjs labelledPane reads it), whatever the names. Reads only.
 *  Every read here passes -u, as attachArgv does: under LC_ALL=C or no locale
 *  tmux writes the tabs of a -F list, and any letter past ASCII in it, as
 *  "_" (a pane's screen comes whole either way). */
export function labelsArgv({ tmux }) {
  return [tmux.path, "-u", "-S", tmux.socket, "list-panes", "-a", "-F", "#{session_name}\t#{pane_dead}\t#{@ccdeck-session}\t#{@ccdeck-kind}"];
}

/** The argv that prints whether a deck pane has stopped, as tmux's
 *  `#{pane_dead}`: "1" stopped, "0" running. Reads only. */
export function paneDeadArgv({ tmux, name }) {
  return [tmux.path, "-u", "-S", tmux.socket, "display-message", "-p", "-t", `=${name}:`, "#{pane_dead}"];
}

/** The argv that lists the clients on a deck pane's session, one a line as
 *  `<client pid> <client name>` (clientOf reads it). Reads only. */
export function clientsArgv({ tmux, name }) {
  return [tmux.path, "-u", "-S", tmux.socket, "list-clients", "-t", `=${name}`, "-F", "#{client_pid} #{client_name}"];
}

/** The name of the client whose process is `pid` in clientsArgv's text, or
 *  null: the one this screen attached, never another view's. */
export function clientOf(text, pid) {
  for (const line of String(text ?? "").split("\n")) {
    const m = /^(\d+) (.+)$/.exec(line.trim());
    if (m && Number(m[1]) === pid) return m[2];
  }
  return null;
}

/** The argv that lets the one client `client` go (clientOf), so tmux hands
 *  the terminal back; other clients on the session stay. */
export function detachArgv({ tmux, client }) {
  return [tmux.path, "-u", "-S", tmux.socket, "detach-client", "-t", client];
}

/** The environment the attach runs in: this one, without the marks of a tmux
 *  this screen itself may be running inside (tmux refuses to nest on `TMUX`). */
export function attachEnv(env = process.env) {
  const out = { ...env };
  delete out.TMUX;
  delete out.TMUX_PANE;
  return out;
}
