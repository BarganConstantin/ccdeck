// `ccdeck tui` in a pane WITHOUT tmux: the other way into a session.
//
// On Linux and macOS the TUI hands the terminal to a tmux client (tui-attach.mjs).
// Windows has no tmux: the Command Panel's engine keeps the panes in its session
// host (ConPTY), and the deck shows them to the desktop and the browser through
// ONE WebSocket per view, the Command Panel's (terminal-socket.mjs, protocol in
// src/web/terminal-protocol.ts). This file is the TUI's end of that same socket,
// so a pane in the terminal is exactly what a pane in the browser is: no second
// pty, no second way of starting an agent.
//
//   1. the deck mints a ticket (POST /api/terminal/open, adopt or launch: the
//      TUI already asks those with the deck's token) bound to one pane;
//   2. the TUI opens ws://127.0.0.1:<port>/api/terminal/attach?ticket=... with
//      the Origin and Host of that very deck. None of the socket's gates is
//      loosened: a loopback Host, an Origin that names this server, no foreign
//      fetch metadata, a ticket good once for 30 s;
//   3. `size` goes up first (nothing streams before it), then the deck answers
//      hello, reset + one seed, then the pane's bytes. Input goes up as binary
//      frames, `size` whenever this terminal's box changes, `ack` as the bytes
//      are written (the deck keeps one window in flight).
//
// WHAT THE TUI OWNS WHILE IT IS IN. The terminal, whole: the alternate screen,
// the scroll region of the rows above the hint, the keys. The last row is the
// hint (`<kind> · <project> — Ctrl+Q/F1 ← list`, the words of tmux's status line
// on Linux) and the pane is told one row less. A pane's own bytes can undo that
// — a clear, a reset (the seed begins with one), a program that sets its own
// scroll region or switches screens — so they pass through `paneOutput`, which
// keeps them inside the pane's rows and puts the hint back after any of them.
//
// THE SIZE FOLLOWS THE DEVICE TYPED ON LAST. The engine already moves the pane
// to the size of the client that types (verified against the real engine on
// Linux); a pane that was resized by another view since is put back to this
// terminal's size before the keys are sent, for an engine that does not.
//
// Pure where it can be: the key filter, the output filter, the hint and the
// last-line tracker are functions of their input. `connectPane` and `runPane`
// take the WebSocket class and the terminal streams as arguments.
import { StringDecoder } from "node:string_decoder";
import WebSocket from "ws";
import { clip, textWidth } from "./cli-lines.mjs";
import { lastLine } from "./tui-open.mjs";

/** Whether the deck's panes on `platform` are engine panes this file speaks to
 *  (no tmux to attach a client to). Windows; everywhere else the tmux client. */
export const streamPlatform = (platform) => platform === "win32";

/** The one path the deck's terminal socket answers (terminal-socket.mjs ATTACH_PATH). */
export const ATTACH_PATH = "/api/terminal/attach";

/** How many output bytes are written before the deck is told (the deck's window is 512 KiB). */
export const ACK_EVERY_BYTES = 64 * 1024;

/** What the pane takes of the screen: every row but the hint's. */
export const paneRowsOf = (rows) => Math.max(1, rows - 1);

/** How long after a size change the terminal's size is read again (watchSettledSize). */
export const SETTLE_MS = Object.freeze([150, 700]);

/**
 * A Windows console can report a size change before its window has settled:
 * over SSH, a 45x30 window made 60 columns wide was read as 60x29, and no
 * later change was reported, so the list and the pane stayed one row short.
 * After each `resize` of `output` its size is read again from the console,
 * SETTLE_MS later; Node's own reading (`_refreshSize`) sets the new size and
 * emits `resize` again only when it differs, so every listener follows it.
 * Answers a function that stops watching. A stream without that reading
 * (not a terminal, a test's) is left alone.
 */
export function watchSettledSize(output, { delays = SETTLE_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (typeof output?._refreshSize !== "function" || typeof output.on !== "function") return () => {};
  let timers = [];
  const reread = () => {
    // Node emits 'error' when the console cannot be read (gone): nothing to follow then.
    try { output._refreshSize(); } catch { /* the terminal went away */ }
  };
  const onResize = () => {
    for (const t of timers) clearTimer(t);
    timers = delays.map((ms) => {
      const t = setTimer(reread, ms);
      t?.unref?.();
      return t;
    });
  };
  output.on("resize", onResize);
  return () => {
    output.off?.("resize", onResize);
    for (const t of timers) clearTimer(t);
    timers = [];
  };
}

const ESC = "\x1b";

// ── keys ────────────────────────────────────────────────────────────────────

/** ESC CR: Alt+Enter, which Claude Code and Codex read as a new line. */
const ESC_CR = Buffer.from([0x1b, 0x0d]);

// A key the terminal may send with modifiers it was asked for (kitty's CSI u,
// xterm's modifyOtherKeys), as the bytes tmux's own key table would have seen.
const SHIFT_ENTER = /^\x1b\[(?:13;[23](?::[12])?u|27;[23];13~)/;
/** The release of Shift+Enter in kitty's protocol: nothing of it reaches the pane. */
const SHIFT_ENTER_RELEASE = /^\x1b\[13;[23]:3u/;
const CTRL_Q_CSI_U = /^\x1b\[113;5(?::[12])?u/;
const F1 = /^(?:\x1bOP|\x1b\[11~|\x1b\[\[A)/;
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
/** A sequence that may still be coming at the end of a read. */
const SPLIT_TAIL = /\x1b(?:O|\[[0-9;:\[]{0,12})?$/;

/**
 * The keys of one read, for the pane: `{ forward, detach }`.
 *
 *   Ctrl+Q and F1 leave: what was typed before them goes on, nothing after.
 *   Shift+Enter, as the terminal may send it (CSI 13;2u, ESC [ 27;2;13 ~) and
 *   Alt+Enter in the same forms, is ESC CR for the pane, as tmux's `S-Enter`
 *   binding of the attach table does (tui-attach.mjs). Plain Enter is not
 *   touched: it submits.
 *   A bracketed paste is text: nothing in it leaves or is translated.
 *
 * A read can end in the middle of one of those sequences: its start is kept
 * (`held`, an input of its own for the next read) and `flushHeld` gives it up
 * as it is when nothing follows (a lone Esc is a key).
 */
export function createKeyFilter() {
  let held = "";
  let pasting = false;
  const finish = (parts, detach) => ({ forward: parts.length ? Buffer.concat(parts) : null, detach });
  return {
    /** The next read of the keyboard. */
    push(chunk) {
      const text = held + Buffer.from(chunk).toString("latin1");
      held = "";
      const parts = [];
      let raw = "";
      const flush = () => { if (raw) { parts.push(Buffer.from(raw, "latin1")); raw = ""; } };
      let i = 0;
      while (i < text.length) {
        if (pasting) {
          const end = text.indexOf(PASTE_END, i);
          if (end === -1) { raw += text.slice(i); i = text.length; break; }
          raw += text.slice(i, end + PASTE_END.length);
          i = end + PASTE_END.length;
          pasting = false;
          continue;
        }
        const rest = text.slice(i);
        if (rest.startsWith(PASTE_START)) { raw += PASTE_START; i += PASTE_START.length; pasting = true; continue; }
        if (text[i] === "\x11") { flush(); return finish(parts, true); }
        if (text[i] === ESC) {
          let m;
          if ((m = F1.exec(rest)) || (m = CTRL_Q_CSI_U.exec(rest))) { flush(); return finish(parts, true); }
          if ((m = SHIFT_ENTER.exec(rest))) { flush(); parts.push(ESC_CR); i += m[0].length; continue; }
          if ((m = SHIFT_ENTER_RELEASE.exec(rest))) { i += m[0].length; continue; }
          // The start of one of them, cut by the read: wait for the rest.
          if (SPLIT_TAIL.test(rest)) { held = rest; i = text.length; break; }
        }
        raw += text[i];
        i += 1;
      }
      flush();
      return finish(parts, false);
    },
    /** What is held, given up as typed (nothing came to finish it). */
    flushHeld() {
      if (!held) return null;
      const out = Buffer.from(held, "latin1");
      held = "";
      return out;
    },
    get holding() { return held !== ""; },
  };
}

// ── the pane's output ───────────────────────────────────────────────────────

/** A DECSTBM with its defaults filled and its bottom held inside the pane. */
const SCROLL_REGION = /\x1b\[(\d*)(?:;(\d*))?r/g;
/** A reset of the terminal, which would leave the alternate screen and the region. */
const RIS = /\x1bc/g;
/** Switching screens: the TUI owns the only one it can give. */
const SCREEN_SWITCH = /\x1b\[\?(?:1049|1047|47)[hl]/g;
/**
 * A private mode set or reset, for the one mode taken out of it: 9001, the
 * win32-input-mode a Windows console (ConPTY) asks its terminal for as it
 * starts. Passed on, it reaches the console this screen runs in, which then
 * sends every key as an `ESC [ … _` record, Ctrl+Q and F1 too: the pane's own
 * console would read them, and nothing here would see the keys that leave.
 */
const PRIVATE_MODE = /\x1b\[\?([0-9;]*)([hl])/g;
const WIN32_INPUT = "9001";
/** What clears the hint's row with the rest, or resets the region. */
const CLOBBER = /\x1b\[[0-3]?J|\x1b\[!p|\x1b\[\?(?:1049|1047|47)[hl]|\x1bc|\x1b\[(?:\d*(?:;\d*)?)?r/;
/** An escape sequence cut off at the end of a write: held for the next. */
const CUT_TAIL = /\x1b(?:\[[0-?]*[ -\/]*)?$/;
const CLEAR = `${ESC}[0m${ESC}[2J${ESC}[H`;

/**
 * The pane's bytes, made safe for a terminal that is shared with the hint row:
 * `feed(bytes)` answers `{ data, dirty, safe }`.
 *
 *   data   the bytes to write: a reset (ESC c) and a screen switch become a
 *          clear, a scroll region with no or too large a bottom is held to the
 *          pane's rows, and an escape sequence cut by the end of the read waits
 *          for the next one;
 *   dirty  these bytes can have cleared the hint or the region: put them back;
 *   safe   the write ends between sequences (not inside a string, an escape or
 *          a character), so the hint may be drawn now.
 *
 * Strings (OSC, DCS, APC, PM, SOS) are passed as they are and only counted, so
 * a window title or a hyperlink is never taken apart.
 */
export function createPaneOutput({ rows }) {
  let pending = "";
  let inString = false;
  const bytesOf = (s) => Buffer.from(s, "latin1");
  return {
    feed(chunk) {
      let text = pending + Buffer.from(chunk).toString("latin1");
      pending = "";
      // Strings first: what is inside one is not a sequence.
      let out = "";
      let at = 0;
      while (at < text.length) {
        if (inString) {
          const bel = text.indexOf("\x07", at);
          const st = text.indexOf("\x1b\\", at);
          const end = bel === -1 ? st : st === -1 ? bel : Math.min(bel, st);
          if (end === -1) {
            // An ESC at the very end may be the start of the terminator.
            if (text.endsWith(ESC)) { out += text.slice(at, -1); pending = ESC; } else out += text.slice(at);
            at = text.length;
            break;
          }
          const len = end === bel ? 1 : 2;
          out += text.slice(at, end + len);
          at = end + len;
          inString = false;
          continue;
        }
        const open = /\x1b[\]PX^_]/.exec(text.slice(at));
        const stop = open ? at + open.index : text.length;
        out += clean(text.slice(at, stop), stop === text.length);
        if (!open) { at = text.length; break; }
        out += open[0];
        at = stop + 2;
        inString = true;
      }
      const dirty = CLOBBER.test(text);
      const heldBack = pending !== "";
      const tailsInUtf8 = !heldBack && !inString && utf8Cut(out);
      return { data: bytesOf(out), dirty, safe: !heldBack && !inString && !tailsInUtf8 };
    },
    /** The pane's rows changed. */
    resize(next) { rows = next; },
  };

  /** One stretch of plain text and sequences (no strings in it). */
  function clean(part, last) {
    let s = part;
    if (last) {
      const cut = CUT_TAIL.exec(s);
      if (cut) { pending = cut[0]; s = s.slice(0, cut.index); }
    }
    return s
      .replace(PRIVATE_MODE, (all, params, final) => {
        const modes = params.split(";");
        if (!modes.includes(WIN32_INPUT)) return all;
        const kept = modes.filter((m) => m !== WIN32_INPUT);
        return kept.some((m) => m !== "") ? `${ESC}[?${kept.join(";")}${final}` : "";
      })
      .replace(RIS, CLEAR)
      .replace(SCREEN_SWITCH, CLEAR)
      .replace(SCROLL_REGION, (_all, top, bottom) => {
        const b = bottom ? Number(bottom) : rows;
        return `${ESC}[${top ? Number(top) : 1};${Math.min(Math.max(b, 1), rows)}r`;
      });
  }
}

/** Whether `s` (latin1 of UTF-8 bytes) ends inside a multi-byte character. */
function utf8Cut(s) {
  for (let back = 1; back <= 3 && back <= s.length; back++) {
    const c = s.charCodeAt(s.length - back);
    if (c >= 0xf0) return back < 4;
    if (c >= 0xe0) return back < 3;
    if (c >= 0xc0) return back < 2;
    if (c < 0x80) return false;
  }
  return false;
}

// ── what the terminal shows ─────────────────────────────────────────────────

/** The hint's words: `<kind> · <project> — Ctrl+Q/F1 ← list` (tui-attach.mjs hintText, without tmux's escaping). */
export function hintLine({ kind, project, unicode = true }) {
  const k = String(kind ?? "").replace(/[\x00-\x1f\x7f]+/g, " ");
  const p = String(project ?? "").replace(/[\x00-\x1f\x7f]+/g, " ");
  return unicode ? ` ${k} · ${p} — Ctrl+Q/F1 ← list ` : ` ${k} . ${p} - Ctrl+Q/F1 <- list `;
}

/** What the pane's area says while another view holds the pane at a size of its own. */
export function foreignLine({ cols, rows, unicode = true, width = Infinity }) {
  const size = unicode ? `${cols}×${rows}` : `${cols}x${rows}`;
  const dash = unicode ? "—" : "-";
  // The longest wording that fits the width: a phone's 45 columns get the short one.
  const tiers = [
    `Another device is using this session at ${size} ${dash} type to take it back`,
    `Another device has it at ${size} ${dash} type to take it back`,
    `Held at ${size} ${dash} type to take it back`,
  ];
  return tiers.find(t => textWidth(t) <= width) ?? tiers[2];
}

/**
 * The terminal while a pane is in it. `write(text)` is the terminal's, `size()`
 * its columns and rows now.
 *
 *   begin()          the alternate screen, cleared, the scroll region, the hint
 *   restore()        the region and the hint, put back (after a clear, a resize)
 *   clear()          the pane's rows cleared (a reset)
 *   end()            every mode the pane may have turned on, off; the screen given back
 *
 * The hint is drawn with the cursor saved and put back (DECSC/DECRC) and the
 * origin mode off, so the pane's cursor, colours and modes are what the pane
 * left them.
 */
export function createFrame({ write, size, hint, color = true }) {
  const dims = () => {
    const { columns, rows } = size();
    return { cols: Math.max(1, columns), rows: Math.max(2, rows) };
  };
  const style = color ? `${ESC}[0;38;5;245;48;5;236m` : `${ESC}[0;7m`;
  const drawHint = () => {
    const { cols, rows } = dims();
    return `${ESC}[${rows};1H${style}${clip(hint, cols - 1)}${ESC}[K${ESC}[0m`;
  };
  const region = () => `${ESC}[?6l${ESC}[1;${paneRowsOf(dims().rows)}r`;
  return {
    begin() { write(`${ESC}[?1049h${ESC}[0m${CLEAR}${region()}${drawHint()}${ESC}[H`); },
    restore() { write(`${ESC}7${region()}${drawHint()}${ESC}8`); },
    clear() { write(`${CLEAR}`); },
    /** The pane's rows emptied and one line in the middle of them, the hint kept. */
    notice(line) {
      const { cols, rows } = dims();
      const room = paneRowsOf(rows);
      const shown = clip(line, Math.max(1, cols - 2));
      const at = Math.max(1, Math.floor((cols - textWidth(shown)) / 2) + 1);
      write(`${ESC}[0m${ESC}[2J${region()}${ESC}[?25l${ESC}[${Math.max(1, Math.ceil(room / 2))};${at}H${ESC}[2m${shown}${ESC}[0m${drawHint()}${ESC}[H`);
    },
    /** Back from the notice: the pane's rows are the pane's again. */
    resumed() { write(`${ESC}[0m${ESC}[2J${region()}${drawHint()}${ESC}[H${ESC}[?25h`); },
    /** After a resize: the screen is the pane's to redraw, the hint is ours. */
    resized() { write(`${ESC}[0m${ESC}[2J${region()}${drawHint()}${ESC}[H`); },
    end() {
      write([
        `${ESC}[0m${ESC}[r${ESC}[?7h${ESC}[?25h`,
        // What a program in the pane may have switched on in this terminal.
        `${ESC}[?1000l${ESC}[?1002l${ESC}[?1003l${ESC}[?1005l${ESC}[?1006l${ESC}[?1015l${ESC}[?1004l${ESC}[?2004l${ESC}[?1l${ESC}>${ESC}[?6l`,
        `${ESC}[<9u${ESC}[>4;0m`,
        `${ESC}[?1049l`,
      ].join(""));
    },
  };
}

// ── the last thing a stopped pane said ──────────────────────────────────────

/**
 * What a pane has written, as text lines, for the one line it said last when
 * it stops as it opens (tui-open.mjs lastLine reads `tmux capture-pane` on
 * Linux). A plain reading of the stream: characters, CR, LF, backspace and
 * the erase-in-line of CSI K; every other sequence is skipped. Enough for a
 * program that prints a line and leaves, which is what stops as it opens; a
 * screen a full-screen program drew is not rebuilt here.
 */
export function createLastWords({ keep = 200 } = {}) {
  const decoder = new StringDecoder("utf8");
  let lines = [];
  let cur = [];
  let col = 0;
  let mode = "text";
  let csi = "";
  const newline = () => { lines.push(cur.join("")); if (lines.length > keep) lines = lines.slice(-keep); cur = []; col = 0; };
  const put = (ch) => { while (cur.length < col) cur.push(" "); cur[col] = ch; col += 1; };
  const eraseLine = (n) => {
    if (n === 0) cur.length = Math.min(cur.length, col);
    else if (n === 1) for (let k = 0; k < Math.min(col, cur.length); k++) cur[k] = " ";
    else cur = [];
  };
  return {
    feed(chunk) {
      for (const ch of decoder.write(Buffer.from(chunk))) {
        if (mode === "esc") { mode = ch === "[" ? "csi" : ch === "]" || ch === "P" || ch === "_" || ch === "^" || ch === "X" ? "str" : "text"; csi = ""; continue; }
        if (mode === "str") { if (ch === "\x07") mode = "text"; else if (ch === ESC) mode = "stresc"; continue; }
        if (mode === "stresc") { mode = ch === "\\" ? "text" : "str"; continue; }
        if (mode === "csi") {
          if (ch >= "@" && ch <= "~") {
            mode = "text";
            if (ch === "K") eraseLine(Number(csi) || 0);
          } else csi += ch;
          continue;
        }
        if (ch === ESC) { mode = "esc"; continue; }
        if (ch === "\r") { col = 0; continue; }
        if (ch === "\n") { newline(); continue; }
        if (ch === "\b") { col = Math.max(0, col - 1); continue; }
        if (ch < " " || ch === "\x7f") continue;
        put(ch);
      }
    },
    /** The text so far, one entry a line, the one being written last. */
    text() { return [...lines, cur.join("")].join("\n"); },
    /** What was said last, on one line (tui-open.mjs lastLine). */
    last(options) { return lastLine(this.text(), options); },
    /** A new screen (the deck's reset): what came before is not the pane's last words. */
    reset() { lines = []; cur = []; col = 0; mode = "text"; csi = ""; },
  };
}

// ── the socket ──────────────────────────────────────────────────────────────

const text = (data) => (typeof data === "string" ? data : Buffer.from(data).toString("utf8"));

/**
 * Opens the deck's terminal socket for `ticket` and speaks the protocol of
 * src/web/terminal-protocol.ts over it. Answers `{ sendInput, sendSize,
 * sendAck, close }`. Callbacks (all optional):
 *
 *   onHello({ kind, sizeOwner, readOnly })
 *   onReset({ cols, rows, seed })    clear, size, then write seed
 *   onData(bytes)                    the pane's output
 *   onSize({ cols, rows })           another view moved the pane
 *   onExit({ reason, message?, atOpen?, code?, exitStatus?, exitSignal? })
 *   onError({ kind: "refused" | "lost", code, status? })
 *
 * Exactly one ending: an `exit` the deck said, or one error; `close()` is silent.
 * The handshake carries the Origin and Host of the deck itself (127.0.0.1 and
 * its port): the deck's gates ask for them and nothing else is loosened.
 * `WebSocketImpl` is for a test.
 */
export function openPaneStream({ port, ticket, WebSocketImpl = WebSocket, host = "127.0.0.1" }, handlers = {}) {
  const origin = `http://${host}:${port}`;
  const url = `ws://${host}:${port}${ATTACH_PATH}?ticket=${encodeURIComponent(ticket)}`;
  const ws = new WebSocketImpl(url, { headers: { Origin: origin }, perMessageDeflate: false, maxPayload: 16 << 20 });
  ws.binaryType = "arraybuffer";
  let opened = false;
  let finished = false;
  let readOnly = false;
  let pendingReset = null;
  const queued = [];
  const send = (frame) => {
    if (finished) return false;
    if (opened) { try { ws.send(frame); } catch { /* closing */ } } else queued.push(frame);
    return true;
  };
  const end = (fn, arg) => { if (finished) return; finished = true; pendingReset = null; try { fn?.(arg); } catch { /* the caller's */ } };
  ws.on("open", () => {
    if (finished) return;
    opened = true;
    for (const frame of queued.splice(0)) { try { ws.send(frame); } catch { /* closing */ } }
  });
  ws.on("unexpected-response", (_req, res) => {
    res.resume?.();
    end(handlers.onError, { kind: "refused", code: 1006, status: res.statusCode });
  });
  ws.on("error", () => { /* a close follows; one ending only */ });
  ws.on("message", (data, isBinary) => {
    if (finished) return;
    if (!isBinary) {
      let msg;
      try { msg = JSON.parse(text(data)); } catch { return; }
      if (!msg || typeof msg !== "object") return;
      const cells = (n) => (Number.isInteger(n) && n > 0 ? n : null);
      switch (msg.t) {
        case "hello":
          readOnly = msg.readOnly === true;
          handlers.onHello?.({ kind: typeof msg.kind === "string" ? msg.kind : "", sizeOwner: msg.sizeOwner === "pane" ? "pane" : "dock", readOnly });
          return;
        case "reset": {
          const cols = cells(msg.cols);
          const rows = cells(msg.rows);
          if (cols && rows) pendingReset = { cols, rows };
          return;
        }
        case "size": {
          const cols = cells(msg.cols);
          const rows = cells(msg.rows);
          if (cols && rows) handlers.onSize?.({ cols, rows });
          return;
        }
        case "exit": {
          const reasons = ["ended", "detached", "server-shutdown", "error"];
          const exit = {
            reason: reasons.includes(msg.reason) ? msg.reason : "error",
            ...(typeof msg.message === "string" && msg.message ? { message: msg.message } : {}),
            ...(msg.atOpen === true ? { atOpen: true } : {}),
            ...(typeof msg.code === "string" ? { code: msg.code } : {}),
            ...(Number.isSafeInteger(msg.exitStatus) && msg.exitStatus >= 0 ? { exitStatus: msg.exitStatus } : {}),
            ...(Number.isSafeInteger(msg.exitSignal) && msg.exitSignal >= 1 ? { exitSignal: msg.exitSignal } : {}),
          };
          end(handlers.onExit, exit);
          try { ws.close(1000); } catch { /* closing */ }
          return;
        }
        default:
          return;
      }
    }
    const bytes = Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data);
    if (pendingReset) {
      const size = pendingReset;
      pendingReset = null;
      handlers.onReset?.({ ...size, seed: bytes });
      return;
    }
    handlers.onData?.(bytes);
  });
  ws.on("close", (code) => {
    if (finished) return;
    end(handlers.onError, { kind: opened ? "lost" : "refused", code: Number.isInteger(code) ? code : 1006 });
  });
  return {
    sendInput(data) {
      if (readOnly || finished) return false;
      const bytes = Buffer.from(data);
      for (let at = 0; at < bytes.length; at += 64 * 1024) send(bytes.subarray(at, Math.min(at + 64 * 1024, bytes.length)));
      return true;
    },
    sendSize(cols, rows) {
      const c = Math.floor(cols);
      const r = Math.floor(rows);
      if (!(c >= 1 && r >= 1)) return false;
      return send(JSON.stringify({ t: "size", cols: c, rows: r }));
    },
    sendAck(parsed) { return finished ? false : send(JSON.stringify({ t: "ack", bytes: parsed })); },
    close() {
      if (finished) return;
      finished = true;
      pendingReset = null;
      queued.length = 0;
      try { ws.close(1000); } catch { /* already closed */ }
    },
  };
}

/** Why the deck gave no terminal at all (an `exit` with a `code`, or a refused upgrade), in the words of the line it ends. */
export function refusalWhy({ code, status } = {}) {
  switch (code) {
    case "busy": return "the deck already keeps the most terminals it allows";
    case "ticket": return "the deck no longer had a connection ready for it";
    case "unavailable": return "the deck could not reach the Command Panel's engine";
    case "failed": return "the deck could not open it";
    default: break;
  }
  if (status === 404) return "the deck has the Command Panel turned off";
  if (status === 503) return "the deck cannot take the terminal right now";
  if (status === 401 || status === 403) return "the deck refused the connection";
  return "the deck did not answer";
}

/**
 * Connects to a pane and waits for the deck's first word: `{ ok: true,
 * session }`, or `{ ok: false, code | status, kind }` when the deck gave no
 * terminal (a refusal with its code, a refused upgrade, a socket that closed,
 * no answer within `waitMs`). What the pane sends before `session.run` is
 * kept and played into it.
 *
 * `size()` answers the terminal's `{ columns, rows }` and is sent first (the
 * deck streams nothing before it), less the hint's row.
 */
export function connectPane({ port, ticket, size, open = openPaneStream, waitMs = 10_000, WebSocketImpl }) {
  return new Promise((resolve) => {
    const early = [];
    let live = null; // the handlers once run() has them
    let settled = false;
    const stream = open({ port, ticket, ...(WebSocketImpl ? { WebSocketImpl } : {}) }, {
      onHello: (h) => route("hello", h),
      onReset: (r) => route("reset", r),
      onData: (d) => route("data", d),
      onSize: (s) => route("size", s),
      onExit: (x) => route("exit", x),
      onError: (e) => route("error", e),
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { stream.close(); } catch { /* gone */ }
      resolve({ ok: false, kind: "timeout" });
    }, waitMs);
    timer.unref?.();
    const { columns, rows } = size();
    stream.sendSize(columns, paneRowsOf(rows));
    function route(kind, value) {
      if (live) return live[kind]?.(value);
      early.push([kind, value]);
      if (settled) return undefined;
      if (kind === "hello") {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: true, session: { stream, hello: value, run: (handlers) => { live = handlers; for (const [k, v] of early.splice(0)) handlers[k]?.(v); } } });
      } else if (kind === "exit" || kind === "error") {
        settled = true;
        clearTimeout(timer);
        resolve(kind === "exit"
          ? { ok: false, kind, code: value.code, reason: value.reason, message: value.message }
          : { ok: false, kind, status: value.status, closeKind: value.kind });
      }
      return undefined;
    }
  });
}

/**
 * A pane in the terminal until the person leaves it or it ends. `session` is
 * connectPane's; `input` and `output` the terminal's streams (the TUI's
 * screen has been handed back, so nothing else reads or draws). Resolves
 * `{ end, said?, exit?, signal? }`:
 *
 *   detached   Ctrl+Q or F1
 *   stopped    the pane ended within `stopWatchMs` of going in (or had ended
 *              before), `said` its last line: it stopped as it opened
 *   ended      the pane ended later
 *   shutdown   the deck is stopping
 *   lost       the socket went away with no word from the deck
 *   signal     SIGHUP, SIGTERM or SIGQUIT arrived (`signal` names it)
 *
 * Everything this puts on the terminal is taken off again before it resolves.
 */
export function runPane({
  session, input, output, kind, project, unicode = true, color = true, ellipsis = "…",
  clock = Date.now, stopWatchMs = 5_000, signals = ["SIGHUP", "SIGTERM", "SIGQUIT"], holdMs = 30,
  keepTerminal = false,
}) {
  return new Promise((resolve) => {
    const { stream } = session;
    const dims = () => ({
      columns: Number.isInteger(output.columns) && output.columns > 0 ? output.columns : 80,
      rows: Number.isInteger(output.rows) && output.rows > 0 ? output.rows : 24,
    });
    const frame = createFrame({ write: (s) => output.write(s), size: dims, hint: hintLine({ kind, project, unicode }), color });
    const paneOut = createPaneOutput({ rows: paneRowsOf(dims().rows) });
    const keys = createKeyFilter();
    const words = createLastWords();
    const wasRaw = input.isRaw === true;
    const startedAt = clock();
    let over = false;
    // The size the pane has now, as the deck last said it; ours is what the person's terminal is.
    let paneSize = null;
    let written = 0;
    let acked = 0;
    let holdTimer = null;
    let dirty = false;
    // The size another view holds the pane at, while the notice stands in for its output.
    let foreign = null;

    const ack = () => {
      if (written - acked >= ACK_EVERY_BYTES) { acked = written; stream.sendAck(written); }
    };
    const show = (bytes) => {
      const out = paneOut.feed(bytes);
      words.feed(bytes);
      // Another view holds the pane at its own size: its output is not drawn
      // (it would wrap across this terminal), but it is counted and told.
      // What arrived is counted whether or not any of it is drawn: the deck
      // counts what it sent, and bytes held back or taken out arrived all the same.
      written += bytes.length;
      if (foreign) { ack(); return; }
      if (out.data.length) output.write(out.data, ack);
      else ack();
      dirty ||= out.dirty;
      if (dirty && out.safe) { dirty = false; frame.restore(); }
    };
    const differs = (a) => { const o = ours(); return a.cols !== o.cols || a.rows !== o.rows; };
    /** Another view moved the pane: say so in the pane's place. */
    const holdForeign = (size) => {
      foreign = size;
      frame.notice(foreignLine({ ...size, unicode, width: Math.max(1, dims().columns - 2) }));
    };
    /** This terminal's size is the pane's again: draw what it sends. */
    const takeBack = () => {
      foreign = null;
      dirty = false;
      frame.resumed();
    };
    const ours = () => { const { columns, rows } = dims(); return { cols: columns, rows: paneRowsOf(rows) }; };
    const sendSize = () => { const s = ours(); stream.sendSize(s.cols, s.rows); paneSize = s; };

    const onData = (chunk) => {
      if (over) return;
      const { forward, detach } = keys.push(chunk);
      if (forward?.length) typed(forward);
      if (detach) return finish({ end: "detached" });
      clearTimeout(holdTimer);
      if (keys.holding) holdTimer = setTimeout(() => { const rest = keys.flushHeld(); if (rest && !over) typed(rest); }, holdMs);
      return undefined;
    };
    /** Keys for the pane: first its size back to this terminal's, when another view moved it. */
    const typed = (bytes) => {
      const s = ours();
      if (paneSize && (paneSize.cols !== s.cols || paneSize.rows !== s.rows)) sendSize();
      if (foreign) takeBack();
      stream.sendInput(bytes);
    };
    const onResize = () => {
      paneOut.resize(ours().rows);
      sendSize();
      if (foreign) takeBack(); else frame.resized();
    };
    const onSignal = (sig) => finish({ end: "signal", signal: sig });
    const finish = (result) => {
      if (over) return;
      over = true;
      clearTimeout(holdTimer);
      input.off("data", onData);
      output.off?.("resize", onResize);
      for (const sig of signals) process.off(sig, onSignalFor[sig]);
      if (result.end === "detached" || result.end === "signal") stream.close();
      // `keepTerminal`: the caller takes the keys back at once, raw (see runPane's note).
      if (!keepTerminal) {
        input.pause();
        try { input.setRawMode?.(wasRaw); } catch { /* the terminal went away */ }
      }
      frame.end();
      resolve(result);
    };
    const onSignalFor = Object.fromEntries(signals.map((sig) => [sig, () => onSignal(sig)]));

    // The terminal first: what the deck sent while the screen was handed over is played into it.
    frame.begin();
    if (!keepTerminal) {
      try { input.setRawMode?.(true); } catch { /* the keys still arrive */ }
      input.resume();
    }
    input.on("data", onData);
    output.on?.("resize", onResize);
    for (const sig of signals) process.on(sig, onSignalFor[sig]);

    session.run({
      reset: ({ cols, rows, seed }) => {
        paneSize = { cols, rows };
        words.reset();
        if (differs(paneSize)) { holdForeign(paneSize); show(seed); return; }
        if (foreign) takeBack(); else frame.clear();
        show(seed);
        frame.restore();
      },
      data: (bytes) => show(bytes),
      size: (s) => {
        paneSize = s;
        if (differs(s)) { if (!foreign || foreign.cols !== s.cols || foreign.rows !== s.rows) holdForeign(s); } else if (foreign) takeBack();
      },
      exit: (x) => {
        if (over) return;
        const early = clock() - startedAt <= stopWatchMs;
        if (x.reason === "ended" && (x.atOpen === true || early)) return finish({ end: "stopped", said: words.last({ ellipsis }), exit: x });
        if (x.reason === "ended") return finish({ end: "ended", exit: x });
        if (x.reason === "server-shutdown") return finish({ end: "shutdown", exit: x });
        return finish({ end: x.reason === "detached" ? "detached" : "error", exit: x });
      },
      error: (e) => finish({ end: "lost", error: e }),
    });

  });
}
