// The corner alert for a session that waits on another device.
//
// WHAT TRAVELS. A device's deck tells this one only that a session waits and
// the sentence Claude Code said (device-remote.mjs), not what the prompt
// offers. So the card is built from the session's own screen: a hidden
// terminal link to it, opened through the device's SSH connection with the
// same ticket a Workspace pane takes (remote-terminal.ts), reads the prompt
// with the readers the Decision card uses (screen-prompt.ts) and a question
// reader of its own below. Nothing new is opened on the device, and nothing
// skips the device's trust checks: it is the path a pane opens by.
//
// ANSWERS ARE THE LOCAL ONES. alert-answer.ts reads the screen again before
// any key, plans the keys from the prompt as it stands, and sends them once;
// a prompt that moved is not answered. Here the link is the remote one.
//
// A CARD THAT CANNOT ANSWER STILL SHOWS. A link that does not open (a ccdeck
// there that is too old, SSH down, a read only terminal), a screen this
// cannot read (a plan, several questions at once), and any provider but
// Claude Code give a card with Open alone and a line that says so. A failed
// link is not tried again for that block.
//
// ONE LINK PER SESSION, ONLY WHILE IT WAITS. A session that a pane already
// shows is read through the pane's link (registerSessionLink). The hidden
// link is closed once its answer has gone, when the card is dismissed, and
// when the session stops waiting.
//
// ONE READ PER BLOCK. What was read belongs to the block it was read for (its
// `since`): a session that asks again, even before the device's next look
// shows it free, is read afresh, and until then its card offers nothing. A
// card never wears the command of a prompt already answered.
import { alertFor, knownPermission, type AlertChoice, type AlertModel } from "./alert-model";
import type { OpenedLink, SessionLink } from "./alert-answer";
import type { BlockedSession } from "./ambient-counts";
import type { DeviceView } from "./device-groups";
import { t as tNow, type TFunction } from "./i18n";
import { bottomRows, cleanLines, promptId, readScreenPrompt } from "./screen-prompt";
import { MAX_ALERT_OPTIONS, type AlertAsk } from "./waiting-subject";

/** How often a waiting remote session's screen is read. */
export const REMOTE_POLL_MS = 500;

/** A device's waiting session, as the waiting queue and the cards name it. */
export interface RemoteWait extends BlockedSession {
  /** The device's name. */
  device: string;
  provider: string | undefined;
  /** The folder it runs in there ("" when the device did not say). */
  cwd: string;
}

/** The waiting sessions of every device's rows, each named "<session> · <device>". */
export function remoteWaits(views: readonly DeviceView[]): RemoteWait[] {
  return views.flatMap(v => v.rows.flatMap(r => (r.waiting
    ? [{ id: r.sessionId, label: r.label, name: `${r.label} · ${v.name}`, waiting: r.waiting, device: v.name, provider: r.provider, cwd: r.cwd ?? "" }]
    : [])));
}

// ── reading a question off the screen ───────────────────────────────────────

/** The rows Claude Code draws under a question's own options. */
const EXTRA_ROW = /^(Type something\b|Chat about this\b)/;
/** A tick box drawn before a several-answer option. */
const TICK_BOX = /^(\[[ xX✔✓]\]|[☐☑☒✔✓])/;
/** The header of a call that asks several questions: tabs, then Submit. */
const TABS = /[←→].*\bSubmit\b|\bSubmit\b.*[←→]/;
/** Lines over the rows that may hold the question, a wrapped one included. */
const QUESTION_LINES = 4;

/** The lines just over row `start`, as one line. */
function over(lines: string[], start: number): string {
  const above: string[] = [];
  let i = start - 1;
  while (i >= 0 && !lines[i]) i--;
  for (; i >= 0 && lines[i] && above.length < QUESTION_LINES; i--) above.unshift(lines[i]);
  return above.join(" ").replace(/\s+/g, " ").trim();
}

/** The one single-choice question the screen asks, with up to four options,
 *  or null: a screen that is not a question prompt (a question prompt always
 *  offers "Type something" or "Chat about this", a permission prompt never
 *  does), a call that asks several questions, a question that takes several
 *  answers, and one with more options than a card offers. */
export function readScreenQuestion(screen: string): AlertAsk | null {
  const lines = cleanLines(screen);
  if (lines.some(line => TABS.test(line))) return null;
  const rows = bottomRows(lines);
  if (!rows) return null;
  const own = rows.options.findIndex(label => EXTRA_ROW.test(label));
  if (own < 1) return null;
  const options = rows.options.slice(0, own);
  if (options.length < 2 || options.length > MAX_ALERT_OPTIONS || options.some(label => TICK_BOX.test(label))) return null;
  const question = over(lines, rows.start);
  return question ? { question, options } : null;
}

/** The call a permission prompt is about, the words standing over its
 *  question: the command, the file. Empty when the screen shows none. */
export function screenCall(screen: string, question: string): string {
  const lines = cleanLines(screen);
  let at = lines.length - 1;
  while (at >= 0 && !lines[at].includes(question)) at--;
  if (at < 0) return "";
  let i = at - 1;
  while (i >= 0 && !lines[i]) i--;
  const block: string[] = [];
  for (; i >= 0 && lines[i] && block.length < 3; i--) block.unshift(lines[i]);
  return block.join(" ").replace(/\s+/g, " ").trim().slice(0, 160);
}

// ── the card ────────────────────────────────────────────────────────────────

/** What is known of a remote session's screen. */
export interface RemoteRead {
  /** The screen as last read; null until it was. */
  screen: string | null;
  /** The link could not be had. */
  failed: boolean;
}

/** The card for a remote session that waits: the board's words for it, with
 *  the answers its screen offers. */
export function remoteAlert(b: RemoteWait, read: RemoteRead, tr: TFunction = tNow): AlertModel {
  const base = alertFor(b, { provider: b.provider }, tr);
  const none: AlertModel = { ...base, choices: [], remote: "none" };
  if ((b.provider ?? "claude") !== "claude" || read.failed) return none;
  if (read.screen === null) return { ...base, choices: [], remote: "pending" };
  const prompt = readScreenPrompt(read.screen);
  if (prompt?.kind === "permission" && base.kind === "permission") {
    const call = screenCall(read.screen, prompt.question);
    // The device does not send the tool's name: the call read off the screen
    // is what this card knows of it, and with none it is not answered.
    if (!call || !knownPermission(b.waiting.message, call)) return none;
    const choices: AlertChoice[] = [
      { text: tr("board.chat.alert.allowOnce"), label: "Yes", index: 0, intent: "permission" },
      { text: tr("board.chat.alert.deny"), label: "No", index: null, intent: "permission" },
    ];
    return { ...base, choices, call, detail: call, remote: "ready" };
  }
  if (prompt?.kind === "message" && base.kind === "message") {
    const choices: AlertChoice[] = [
      { text: tr("board.chat.alert.deliver"), label: "Deliver", index: null, intent: "message" },
      { text: tr("board.chat.alert.deny"), label: "Deny", index: null, intent: "message" },
    ];
    return { ...base, choices, remote: "ready" };
  }
  if (!prompt && base.kind === "question") {
    const ask = readScreenQuestion(read.screen);
    if (!ask) return none;
    const choices: AlertChoice[] = ask.options.map((label, index) => ({ text: label, label, index, intent: "question" as const }));
    const what = tr("board.waiting.withQuestion", { lead: tr("board.waiting.choose"), question: ask.question });
    return { ...base, what, choices, ask, remote: "ready" };
  }
  return none;
}

// ── the links ───────────────────────────────────────────────────────────────

export interface RemoteWatchDeps {
  /** A hidden link to a remote session (alert-link.ts), or null when it cannot be had. */
  open(id: string, cwd: string): Promise<OpenedLink | null>;
  /** The link a pane showing the session holds, if any. */
  pane(id: string): SessionLink | null;
  /** What the card says has changed. */
  changed(): void;
}

interface Entry {
  cwd: string;
  /** The block it was read for: the waiting's `since`. */
  since: number;
  /** idle: no link yet; opening; live: a hidden link is held; failed: it
   *  could not be had, and is not tried again; closed: let go on purpose. */
  phase: "idle" | "opening" | "live" | "failed" | "closed";
  opening?: Promise<OpenedLink | null>;
  opened?: OpenedLink;
  screen: string | null;
  sig: string;
}

/** What a card is made of, in one string: a read that leaves it the same redraws nothing. */
function signature(screen: string | null): string {
  if (screen === null) return "";
  const prompt = readScreenPrompt(screen);
  return prompt ? `${promptId(prompt)}\n${screenCall(screen, prompt.question)}` : JSON.stringify(readScreenQuestion(screen));
}

/** The screens of the remote sessions that wait, and the hidden links that read them. */
export class RemoteWatch {
  private readonly entries = new Map<string, Entry>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: RemoteWatchDeps) {}

  /** Watch exactly `wanted`: a session not named is let go and forgotten, and
   *  one that waits on a new block is forgotten and read afresh. */
  sync(wanted: readonly { id: string; cwd: string; since: number }[]): void {
    const since = new Map(wanted.map(w => [w.id, w.since]));
    for (const [id, e] of [...this.entries]) if (since.get(id) !== e.since) this.forget(id);
    for (const w of wanted) if (!this.entries.has(w.id)) this.entries.set(w.id, { cwd: w.cwd, since: w.since, phase: "idle", screen: null, sig: "" });
    if (this.entries.size && !this.timer) this.timer = setInterval(() => this.tick(), REMOTE_POLL_MS);
    if (!this.entries.size && this.timer) { clearInterval(this.timer); this.timer = null; }
    this.tick();
  }

  /** What is known of the session's screen for the block that began at
   *  `since`: nothing yet when what was read is another block's. */
  read(id: string, since: number): RemoteRead {
    const e = this.entries.get(id);
    if (!e || e.since !== since) return { screen: null, failed: false };
    return { screen: e.screen, failed: e.phase === "failed" };
  }

  /** The hidden link, while one is held and live. */
  link(id: string): SessionLink | null {
    const e = this.entries.get(id);
    return e?.phase === "live" && e.opened ? e.opened.link : null;
  }

  /** A link for one answer when none is held: the one on its way, or a fresh
   *  one for a session whose link was let go (the caller closes that). Never
   *  for a link that failed. */
  async reopen(id: string): Promise<OpenedLink | null> {
    const e = this.entries.get(id);
    if (!e || e.phase === "failed") return null;
    if (e.phase === "opening" && e.opening) {
      const o = await e.opening;
      return o ? { link: o.link, close: () => {} } : null;
    }
    return this.deps.open(id, e.cwd);
  }

  /** Close the hidden link; what was read stays for the card. */
  release(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.opened?.close();
    e.opened = undefined;
    e.opening = undefined;
    e.phase = "closed";
  }

  dispose(): void {
    for (const id of [...this.entries.keys()]) this.forget(id);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private forget(id: string): void {
    this.release(id);
    this.entries.delete(id);
  }

  private tick(): void {
    for (const [id, e] of this.entries) {
      if (e.phase === "closed" || e.phase === "failed" || e.phase === "opening") continue;
      const pane = this.deps.pane(id);
      if (pane) {
        // A pane shows it: its link reads, and the hidden one is not needed.
        if (e.opened) { e.opened.close(); e.opened = undefined; e.phase = "idle"; }
        this.readFrom(e, pane);
      } else if (e.phase === "live" && e.opened) this.readFrom(e, e.opened.link);
      else if (e.phase === "idle") this.start(id, e);
    }
  }

  private start(id: string, e: Entry): void {
    e.phase = "opening";
    const promise = this.deps.open(id, e.cwd).then(o => o, () => null);
    e.opening = promise;
    void promise.then(o => {
      // Let go while it was opening: the link that arrives is not wanted.
      if (e.opening !== promise) { o?.close(); return; }
      e.opening = undefined;
      if (!o) { e.phase = "failed"; this.deps.changed(); return; }
      e.opened = o;
      e.phase = "live";
      this.readFrom(e, o.link);
    });
  }

  private readFrom(e: Entry, link: SessionLink): void {
    let screen: string | null = null;
    try { screen = link.readScreen(); } catch { /* unreadable: nothing new */ }
    if (screen === null) return;
    const sig = signature(screen);
    const first = e.screen === null;
    e.screen = screen;
    if (first || sig !== e.sig) { e.sig = sig; this.deps.changed(); }
  }
}
