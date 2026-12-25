// The JS terminal backend's session bridge: a tmux control-mode client on a
// ticket's pane, and the protocol between it and the panel.
//
// NOT ON THE PRODUCT'S PATH. The deck serves the Command Panel only through
// the optional local engine (pro-engine-terminal.mjs relays its streams), and
// nothing the deck runs imports this file: terminal-js-routes.mjs, the JS
// backend a test hands startServer as `terminal.jsBackend`, is its one
// caller. It stays, with tmux.mjs, tmux-control.mjs, terminal-target.mjs and
// terminal-sessions.mjs, as the parity oracle the engine is checked against;
// removing it is a separate decision. The engine's bridge speaks this same
// protocol, so the panel cannot tell the two apart
// (docs/contracts/pro-engine-host-v1.md, "Terminal streams").
//
// THE BRIDGE IS THE PROTOCOL src/web/terminal-protocol.ts SPEAKS, in order:
// `hello`; then nothing until the panel's first `size`, so the first frame is
// drawn at the panel's size and not at whatever the pane was; the pane resized
// to it when the panel owns the size; then `reset` and ONE binary frame of
// seed — the bytes that make a reset xterm show what tmux shows — and from
// then on the pane's output as it happens, as fast as the panel says (`ack`)
// its terminal is parsing it. tmux-control.mjs owns the hard part
// (the seed boundary, %pause, the pane dying); this file only keeps the order
// on the wire, never lets two seeds cross, and sends whole characters: a
// frame never ends inside a UTF-8 character that its next bytes finish
// (utf8-carry.mjs, and `carry` below), and a frame longer than xterm.js
// decodes in one piece has no character cut at a piece edge (padPieceEdges,
// in sendBinary).
//
// NOTHING THROWS OUT OF HERE, for the reason terminal-socket.mjs gives: a
// socket callback has nothing above it to catch it.
import { clampSize } from "./terminal-sessions.mjs";
import { openControl } from "./tmux-control.mjs";
import { padPieceEdges, utf8Carry } from "./utf8-carry.mjs";

/** How many bytes may sit unsent on one socket before the pane's output stops
 *  being forwarded. A tab in the background, or a slow link, otherwise makes
 *  the deck hold every byte a busy TUI writes. Above this the stream is let go
 *  and the panel is re-seeded once the socket drains — it then shows what the
 *  pane shows, which is all the skipped bytes were ever going to amount to. */
export const HIGH_WATER_BYTES = 4 << 20;

/** How many bytes of output may be on their way to a panel that acknowledges
 *  what its terminal has parsed (`ack`) before the stream is let go. The
 *  socket's own high-water mark only sees bytes the kernel has not taken, and
 *  a browser takes them as fast as they come and queues them for xterm, which
 *  parses a few megabytes a second: measured on a long-line `cat` loop, 7–8 MB
 *  were still in the browser when Ctrl+C reached the pane, and the flood kept
 *  scrolling for a second and a half after it had stopped. With a window, what
 *  is in flight is bounded by it, and a panel that falls behind is re-seeded
 *  with the screen as it is now — what a native terminal shows when it draws
 *  only the latest frame. A page that never acknowledges is never held to it. */
export const ACK_WINDOW_BYTES = 512 * 1024;

/** The panel sends a size on every frame of a drag. tmux redraws the pane for
 *  each one, so they are settled for this long and only the last is applied. */
export const RESIZE_DEBOUNCE_MS = 50;

/** The least time between two colour reports to tmux. A theme switch is one
 *  message; a page that sends a stream of them gets the latest, this often. */
export const COLOURS_INTERVAL_MS = 250;

/** A colour as the panel may send it: six lowercase hex digits after a #. */
const HEX_COLOUR = /^#[0-9a-f]{6}$/;

/** Lines of scrollback a seed carries above the screen. */
export const SEED_HISTORY = 2000;

/** What tmux-control's exit reasons are called on the wire. `closed` is this
 *  bridge's own close() and is never said to the panel. */
const EXIT_REASONS = Object.freeze({ ended: "ended", detached: "detached", error: "error" });

/** The one sentence an `error` exit carries. tmux's own words are not sent:
 *  they name socket paths, and the panel has no use for them. */
const ERROR_SENTENCE = "The deck lost its connection to tmux.";

/**
 * The session bridge for one admitted socket: a tmux control-mode client on
 * the ticket's pane, and the protocol between it and the panel. Answers `{
 * message(m), closed(code, reason), shutdown(reason) }` for the upgrade to
 * call. See the header for the conversation.
 *
 *   conn       the wsConnection
 *   socket     the raw socket, for its 'drain' (see HIGH_WATER_BYTES)
 *   binding    what the ticket was minted for: { kind, tmux, socket, target,
 *              pane, ignoreSize, readOnly? }
 *   open       openControl, or a stand-in
 *   history, debounceMs, highWater   SEED_HISTORY, RESIZE_DEBOUNCE_MS,
 *              HIGH_WATER_BYTES
 *
 * The pane owns the size when the binding says ignoreSize (the user's own
 * tmux, case B): the panel is then told the pane's size whenever it changes,
 * and its own sizes after the first are ignored. Otherwise the panel owns it,
 * and its sizes resize the pane.
 */
export function terminalBridge({
  conn, socket, binding,
  open = openControl, history = SEED_HISTORY, debounceMs = RESIZE_DEBOUNCE_MS, highWater = HIGH_WATER_BYTES,
  coloursMs = COLOURS_INTERVAL_MS, ackWindow = ACK_WINDOW_BYTES,
}) {
  const paneOwned = binding?.ignoreSize === true;
  const readOnly = binding?.readOnly === true;
  // `ended` once an exit has been said or the socket has gone; nothing is
  // sent after it. `started` once the panel's first size has arrived, which
  // is what the first seed waits for. `seeded` once a reset and its seed have
  // gone out, so an `ended` exit knows whether there is a frame on screen.
  let ended = false;
  let started = false;
  let seeded = false;
  let congested = false;
  // Flow control by acknowledgement (ACK_WINDOW_BYTES). `sentBytes`: every
  // binary byte this bridge has put on the wire, seeds included. `ackedBytes`:
  // the most the panel has said its terminal parsed, -1 until it first says —
  // a page that predates acks is never held to the window. `behind`: output
  // is being let go because the window is full; the next ack that brings it
  // back under half asks for a seed.
  let sentBytes = 0;
  let ackedBytes = -1;
  let behind = false;
  // Where the last seed ended. The window is counted from there: a seed is a
  // one-off, and one larger than the window (2000 lines of coloured history
  // can be) would otherwise let go of the output after it, and the reseed its
  // ack asks for would do the same again, for as long as the pane writes.
  let seedMark = 0;
  const inFlight = () => sentBytes - Math.max(ackedBytes, seedMark);
  // Reseeds asked for, and the latest of those a delivered seed answered. A
  // %pause during a seed asks for another, and the one in flight is then
  // stale: comparing the two is how it knows not to send itself.
  let asks = 0;
  let queued = false;
  let resizeTimer = null;
  let pendingSize = null;
  // Sizes, for a pane the panel sizes (case A, D). `asked`: the last size this
  // panel gave tmux. `shown`: the size its xterm is at, as far as this side
  // knows — every reset, every size it sends and every size the panel says it
  // took. `lost`: the pane went to a size this panel did not ask for, because
  // another view of the same session sized it — a second tab, a `claude
  // attach` wrapper two panels share, `tmux attach` by hand. tmux sizes a
  // shared window for the latest client only, so the two would otherwise draw
  // one pane at two sizes, and the one that lost would garble everything.
  // Instead the loser is told the pane's real size, and takes the pane back
  // the moment it is typed in: the view in use is the one the pane fits.
  let asked = null;
  let shown = null;
  let lost = false;
  // `unheard`: a size went to the panel since it last said its own, so it may
  // still be on its way, crossing the panel's on the wire, and be applied
  // after it. (A reset needs none of this: the panel puts its own size back
  // after one.) `recheck`: one crossed this panel's resize, so the resize that
  // claims the pane says the size once more, last.
  let unheard = false;
  let recheck = false;
  // The panel's theme colours, for a pane the deck owns (case A, D): tmux
  // answers a program's OSC 10/11 question itself, from what its control
  // client said, and says black when nobody did — which Claude Code's auto
  // theme reads as a dark terminal on every deck theme. `told` is what tmux
  // has, `wanted` the latest the panel sent, `coloursTimer` the cooldown.
  let told = "";
  let wanted = "";
  let coloursTimer = null;
  // Every seed and the exit go through this one chain, so two seeds never
  // cross on the wire and an exit is never said ahead of the seed before it.
  let chain = Promise.resolve();
  const later = (fn) => {
    chain = chain.then(fn).catch(() => {});
    return chain;
  };
  // Whole characters on the wire. tmux ends a %output line where its read of
  // the pane ended, sometimes inside a character, and the panel's xterm.js
  // loses a character cut right after a 0x80 byte ("—" as E2 80 | 94). So the
  // bytes at a frame's end that begin a character are held — three at most —
  // and sent in front of the next frame (utf8-carry.mjs). They are never
  // counted in `sentBytes` until they are on the wire.
  //
  // Held bytes belong to the stream they came from, which runs from one seed
  // to whatever breaks it, and they are dropped there, never sent late: every
  // break is followed by a seed — the screen as tmux has it, which already
  // shows the character if tmux ever finished it — or by nothing at all. So
  // they are dropped when output is let go (congested, behind: the bytes that
  // would finish them are among the ones let go), when a reseed is asked for
  // (a %pause: tmux skipped output), when a seed is sent (a new stream), and
  // at the end. A new socket is a new bridge, with a carry of its own.
  const carry = utf8Carry();

  const handle = { message, closed, shutdown };

  conn.sendText(JSON.stringify({ t: "hello", kind: String(binding?.kind ?? ""), sizeOwner: paneOwned ? "pane" : "dock", readOnly }));

  let control = null;
  try {
    control = open({
      tmux: binding?.tmux,
      socket: binding?.socket,
      target: binding?.target,
      pane: binding?.pane,
      ignoreSize: paneOwned,
      readOnly,
    });
  } catch {
    end("error", ERROR_SENTENCE);
    return handle;
  }
  control.on("output", onOutput);
  control.on("reseed", askReseed);
  control.on("size", onPaneSize);
  control.on("exit", onExit);

  // The tmux server's version, for the panel to know which of the pane's
  // questions that tmux answers itself (terminal-replies.ts) — first in the
  // chain, so it is on the wire before the first reset. Asked now, before the
  // panel's size has arrived, and queued behind tmux's attach, so its answer
  // comes back ahead of the resize and the seed it might otherwise delay.
  const version = typeof control.serverVersion === "function" ? control.serverVersion() : Promise.resolve(null);
  later(async () => {
    const v = await version;
    if (ended || !Array.isArray(v)) return;
    conn.sendText(JSON.stringify({ t: "tmux", version: `${v[0]}.${v[1]}` }));
  });

  /** Capture and send one seed. Nothing is awaited between the capture and
   *  the two writes: tmux-control starts the stream the moment seed()
   *  resolves, and output must follow the seed on the wire, not precede it. */
  async function deliverSeed() {
    if (ended) return;
    const at = asks;
    let seed;
    try {
      seed = await control.seed({ history });
    } catch {
      // The pane could not be captured: it has gone, and the control client's
      // 'exit' says how.
      return;
    }
    if (ended) return;
    // A reseed was asked for while this one was being captured, and is queued
    // behind it: this frame is already out of date and the stream is shut.
    if (asks !== at && queued) return;
    // A new stream. The seed itself goes through the carry: tmux-control
    // appends the output just past the capture to it, and that can end inside
    // a character the first frame after it finishes. The seed always has
    // bytes left to send — it opens with RIS — so it is still ONE frame.
    carry.drop();
    conn.sendText(JSON.stringify({ t: "reset", cols: seed.cols, rows: seed.rows }));
    sendBinary(carry.frame(seed.bytes));
    seedMark = sentBytes;
    shown = { cols: seed.cols, rows: seed.rows };
    seeded = true;
  }

  /** A binary frame, counted for the window. The panel writes each frame in
   *  one write, and xterm.js decodes a write longer than 131072 bytes in
   *  pieces that can cut a character as two writes do — a long seed is the
   *  usual one, a long output line could be — so the frame is padded first
   *  (utf8-carry.mjs). The filler is counted: the panel acknowledges what it
   *  was sent. */
  function sendBinary(bytes) {
    const frame = padPieceEdges(bytes);
    sentBytes += frame.length;
    return conn.sendBinary(frame);
  }

  /** The panel's terminal has parsed `n` of the bytes sent so far. A count
   *  past what was sent, or going backwards, is not believed. */
  function onAck(n) {
    if (!Number.isSafeInteger(n) || n < 0 || n > sentBytes || n <= ackedBytes) return;
    ackedBytes = n;
    if (behind && inFlight() <= ackWindow / 2) {
      behind = false;
      askReseed();
    }
  }

  function askReseed() {
    asks += 1;
    // The stream has broken (a %pause, output let go): what it held goes
    // with it, and the seed asked for draws the screen as tmux has it.
    carry.drop();
    // Before the first size there is nothing on screen to replace; the first
    // seed, when it comes, is newer than whatever asked.
    if (ended || !started || queued) return;
    queued = true;
    later(async () => {
      queued = false;
      await deliverSeed();
    });
  }

  function onOutput(data) {
    if (ended || congested || behind) return;
    if (ackedBytes >= 0 && inFlight() > ackWindow) {
      // The panel has more in flight than its terminal has parsed by a whole
      // window: let the stream go, as for a socket that stopped reading, and
      // seed what tmux shows once it has caught up (onAck). A character it
      // had begun is let go with it.
      behind = true;
      carry.drop();
      return;
    }
    if (conn.bufferedAmount > highWater) {
      // Let the stream go rather than queue it: what was skipped is redrawn by
      // a seed once the socket has caught up.
      congested = true;
      carry.drop();
      const drained = () => {
        congested = false;
        askReseed();
      };
      if (typeof socket?.once === "function") socket.once("drain", drained);
      else drained();
      return;
    }
    // Whole characters only. A frame all of whose bytes are held (one byte of
    // a character, say) sends nothing.
    const frame = carry.frame(data);
    if (frame.length) sendBinary(frame);
  }

  function onPaneSize({ cols, rows }) {
    // Only once a frame is on screen: before that, the reset that comes with
    // the first seed carries the size.
    if (ended || !seeded) return;
    if (paneOwned) return void conn.sendText(JSON.stringify({ t: "size", cols, rows }));
    // A resize of the panel's own is about to claim the pane anyway, and a
    // size seen meanwhile may be the echo of its previous one.
    if (resizeTimer) return;
    // The panel's own resize landing is not news to it; any other size is.
    // Lost clears only when the pane lands at the size asked for (CCD-23): a
    // passive refit cannot undo a pin, so asking again proves nothing.
    if (asked) lost = cols !== asked.cols || rows !== asked.rows;
    if (shown && cols === shown.cols && rows === shown.rows) return;
    shown = { cols, rows };
    unheard = true;
    conn.sendText(JSON.stringify({ t: "size", cols, rows }));
  }

  /** Before this panel types into a pane another view has resized, give the
   *  pane back its size. Not awaited: tmux runs one client's commands in the
   *  order they were written, so the keys land after the resize. */
  function reclaim() {
    if (!lost || paneOwned || !asked) return;
    lost = false;
    // A claim, not a fit: it also takes the size back from a pin (CCD-23).
    control.claim(asked.cols, asked.rows);
  }

  function onExit({ reason, exitStatus, exitSignal } = {}) {
    if (ended || reason === "closed") return;
    const said = EXIT_REASONS[reason] ?? "error";
    later(async () => {
      if (ended) return;
      // A pane that died under remain-on-exit still has its last frame, and
      // the client stays attached so it can be read: a panel that never got a
      // frame is shown that one, frozen, rather than an empty box — and told
      // the ending came before it was looking (`atOpen`).
      const first = said === "ended" && !seeded;
      if (first) await deliverSeed();
      end(said, said === "error" ? ERROR_SENTENCE : undefined, { atOpen: first, exitStatus, exitSignal });
    });
  }

  /** Whether tmux said the pane was already dead when this client attached. */
  async function paneWasDead() {
    try {
      return (await control.ready)?.dead === true;
    } catch {
      return false;
    }
  }

  function message({ type, data } = {}) {
    if (ended) return;
    if (type === "binary") {
      if (!readOnly) {
        reclaim();
        control.input(data);
      }
      return;
    }
    let msg;
    try { msg = JSON.parse(Buffer.from(data ?? "").toString("utf8")); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    if (msg.t === "size") onPanelSize(msg.cols, msg.rows);
    else if (msg.t === "paste" && typeof msg.text === "string" && !readOnly) {
      reclaim();
      control.paste(msg.text);
    } else if (msg.t === "claim") {
      // The panel was focused or clicked (CCD-23): the pane takes its size
      // back if another view or a pinned terminal has it.
      if (!readOnly) reclaim();
    } else if (msg.t === "colours") onColours(msg.fg, msg.bg);
    else if (msg.t === "ack") onAck(msg.bytes);
    // Anything else is a newer page saying something this deck has not heard
    // of. Ignored, like the page ignores what it does not know.
  }

  /** The panel's colours, told to tmux at most once per `coloursMs`, the
   *  latest winning. Never for the user's own tmux (case B): tmux keeps them
   *  per pane, so they would change what the user's own terminal programs are
   *  told about the user's own terminal. Never for a read-only view. */
  function onColours(fg, bg) {
    if (paneOwned || readOnly) return;
    if (typeof fg !== "string" || typeof bg !== "string" || !HEX_COLOUR.test(fg) || !HEX_COLOUR.test(bg)) return;
    wanted = `${fg} ${bg}`;
    if (!coloursTimer) tellColours();
  }

  function tellColours() {
    coloursTimer = null;
    if (ended || !wanted || wanted === told) return;
    told = wanted;
    const [fg, bg] = told.split(" ");
    control.colours?.(fg, bg);
    coloursTimer = setTimeout(tellColours, coloursMs);
    coloursTimer.unref?.();
  }

  function onPanelSize(cols, rows) {
    if (!Number.isFinite(cols) || !Number.isFinite(rows)) return;
    const size = clampSize(cols, rows);
    // What the panel's xterm is at now: it resizes itself before it says so.
    shown = { cols: Math.round(cols), rows: Math.round(rows) };
    if (!started) {
      started = true;
      later(async () => {
        if (ended) return;
        // The resize first, and its reply awaited: the seed is then captured
        // at the panel's size, and the first frame is drawn once, not twice.
        if (!paneOwned) {
          asked = size;
          // A view that can type claims the pane (CCD-23: it takes the size
          // from a pinned terminal); a read-only one only fits.
          await (readOnly ? control.resize(size.cols, size.rows) : control.claim(size.cols, size.rows));
        }
        await deliverSeed();
        // A pane that was already dead when this client attached — an ended
        // session's deck pane, opened for its last frame — is said to have
        // ended now, with that frame on screen, rather than whenever tmux's
        // once-a-second dead-pane subscription gets to it: by then the panel
        // has drawn it as live, and would say it ended "just now".
        if (seeded && !ended && await paneWasDead()) end("ended", undefined, { atOpen: true });
      });
      return;
    }
    if (paneOwned) return;
    // A size said to the panel since it last spoke may land after this one,
    // and leave its terminal at that size while the pane takes this one —
    // with nothing after to say so: the pane's size is then the one `shown`
    // holds. Seen with a view whose bytes come late, over SSH from another
    // device: the panel drew every line at the wrong width.
    if (unheard) recheck = true;
    unheard = false;
    pendingSize = size;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      if (ended || !pendingSize) return;
      // A resize claims the pane as well (tmux-control's resize), so whatever
      // another view had done to it is undone with it — except a pin (CCD-23):
      // `lost` stays as it is and clears when the pane lands at `asked`.
      asked = pendingSize;
      control.resize(pendingSize.cols, pendingSize.rows);
      // Said after whatever crossed the panel's size, so it is the one the
      // panel applies last; a terminal already at it does nothing.
      if (recheck) {
        recheck = false;
        shown = { cols: asked.cols, rows: asked.rows };
        conn.sendText(JSON.stringify({ t: "size", cols: asked.cols, rows: asked.rows }));
      }
    }, debounceMs);
    resizeTimer.unref?.();
  }

  // Say why, close, and let the tmux client go. The session it was attached to
  // keeps running whatever the reason — closing a panel is never stopping an
  // agent.
  // `atOpen`: the session had ended before this panel first saw it, so the
  // panel does not say it ended "just now". `exitStatus`/`exitSignal`: how an
  // ended pane's program ended, when tmux said; the stage closes a pane whose
  // agent ended itself with status 0 (internal #104).
  function end(reason, text, { atOpen = false, exitStatus, exitSignal } = {}) {
    if (ended) return;
    ended = true;
    // A character the pane began and never finished is not sent: tmux draws
    // nothing for it either.
    carry.drop();
    clearTimeout(resizeTimer);
    clearTimeout(coloursTimer);
    const how = reason === "ended" ? {
      ...(Number.isInteger(exitStatus) && exitStatus >= 0 ? { exitStatus } : {}),
      ...(Number.isInteger(exitSignal) && exitSignal > 0 ? { exitSignal } : {}),
    } : {};
    conn.sendText(JSON.stringify({ t: "exit", reason, ...(text ? { message: text } : {}), ...(atOpen ? { atOpen: true } : {}), ...how }));
    try {
      conn.close(reason === "server-shutdown" ? 1001 : 1000, reason);
    } catch { /* already closing */ }
    release();
  }

  function release() {
    try { control?.close(); } catch { /* the client is already gone */ }
  }

  /** The socket went away, from either side. */
  function closed() {
    ended = true;
    carry.drop();
    clearTimeout(resizeTimer);
    clearTimeout(coloursTimer);
    release();
  }

  /** The deck is going away, or the switch went off: closeOpenTerminals. */
  function shutdown(reason = "server-shutdown", text) {
    end(reason, text);
  }

  return handle;
}
