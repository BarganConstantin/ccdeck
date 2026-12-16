// What the canvas says while it has nothing to draw.
//
// Moved out of App.tsx, where both sat after `Inner` as module-level
// components: the hero for an empty board, which says why it is empty and what
// would fill it, and the one for a tab the browser is holding behind other deck
// tabs (#830). App.tsx picks between them.
import { useEffect, useState } from "react";
import { PRODUCT } from "../brand";
import { captureHints } from "../provider-copy";
import type { Providers } from "../providers";
import { emptyScope } from "../scope";
import FilmLink from "./FilmLink";
import { WaitingLoader } from "./Loader";
import { commandEnd } from "./ClaudeInstall";
import { KitIcon } from "./kit-icons";
import { copyText } from "../copy-text";
import { installLines } from "../install-commands";
import { isWindowsPlatform, platformName } from "../platform";
import { useT, type TFunction } from "../i18n";

/** A translated sentence with the given words set in <code>, wherever the
 *  language put them. */
function coded(text: string, codes: readonly string[]) {
  const parts = text.split(new RegExp(`(${codes.map(c => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`));
  return parts.map((part, i) => (codes.includes(part) ? <code key={i}>{part}</code> : part));
}

/** The 24px icon V4 draws at the head of the two notices — the server out of
 *  reach, too many tabs. Static: it is a notice's mark, not a sign of life.
 *  The empty board draws none (V4 top-10 #10): there it was a chevron and a
 *  blinking cursor over the title, a mark with no job between an empty canvas
 *  and the words that say why it is empty. */
function TerminalSymbol() {
  return <div className="empty-symbol" aria-hidden="true">
    <svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="m6 8 4 4-4 4" /><path d="M13 16h5" /></svg>
  </div>;
}

/** The hero for a tab whose stream is queued behind other deck tabs' streams
 *  (#830). Not the server: the server is fine, and the other deck tabs in this
 *  browser are live. Said as what to do, because the browser connects this tab
 *  the moment one of the others closes. */
export function TabCapHero({ reservedRight = 0 }: { reservedRight?: number }) {
  const t = useT();
  return (
    <div className="empty-stage" style={{ right: reservedRight }}><div className="empty-hero empty-notice">
      <TerminalSymbol />
      <h2>{t("board.hero.tabs", { product: PRODUCT })}</h2>
      <p>{coded(t("board.hero.tabsBody", { product: PRODUCT }), [PRODUCT])}</p>
    </div></div>
  );
}

/** How long a page that has never connected stays quiet before it says the
 *  server is unreachable: the event stream is simply not open yet in the first
 *  moments after a load, and "unreachable" flashed at every start. */
export const UNREACHABLE_GRACE_MS = 4000;

/** True for the first UNREACHABLE_GRACE_MS after the page mounts, for the
 *  caller to hand EmptyHero as `booting` (a hook, so the hero itself stays a
 *  plain function). */
export function useBootGrace(): boolean {
  const [booting, setBooting] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setBooting(false), UNREACHABLE_GRACE_MS);
    return () => clearTimeout(timer);
  }, []);
  return booting;
}

/** One install command with Copy, set as the install card sets its own
 *  (ClaudeInstall.tsx): the command wraps between its parts, its end and Copy
 *  never part. */
function InstallRow({ label, command }: { label: string; command: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const [head, end] = commandEnd(command);
  return (
    <p className="ci-manual empty-install" data-place="stage">
      <span>{label}</span>
      <span className="ci-cmd">
        {head && <code>{head}</code>}
        <span className="ci-end">
          <code>{end}</code>
          <button type="button" className="glyph-btn"
            aria-label={copied ? t("board.stage.copied") : t("board.stage.copyCommand")}
            title={copied ? t("board.stage.copied") : t("board.stage.copy")}
            onClick={() => { void copyText(command).then(ok => { if (ok) { setCopied(true); window.setTimeout(() => setCopied(false), 1500); } }); }}>
            <KitIcon name="copy" />
          </button>
        </span>
      </span>
    </p>
  );
}

export function EmptyHero({ live, everConnected, booting = false, providers, workspace, onTour, onAccounts, onNewSession, firstRun = false, platform, reservedRight = 0 }: {
  live: boolean; everConnected: boolean;
  /** The page has only just loaded (useBootGrace): until it has connected once,
   *  that is a wait, not an unreachable server. */
  booting?: boolean; providers: Providers; workspace: string | null;
  onTour: () => void;
  /** Opens the Accounts panel, as the rail's door does. Absent where the deck
   *  has no CLI to sign in to, and once the Claude roster has been read with
   *  an account in it: the link is for a deck nobody has signed in to yet. */
  onAccounts?: () => void;
  /** Start a session from the deck (use-stage.ts newSessionFromBoard), handed
   *  the button the stage grows out of. Absent where the deck cannot start one
   *  — the Command Panel off, a platform without it, its code not loaded — and
   *  with it the button: the hero is then the one it always was. */
  onNewSession?: (button: HTMLElement) => void;
  /** No session has ever shown in this browser (first-session.ts): the hero
   *  says how to start one, or how to install what starts one. */
  firstRun?: boolean;
  /** The platform the install lines are for; the browser's own unless a test says. */
  platform?: string;
  reservedRight?: number;
}) {
  const t = useT();
  const offline = !live;
  // Never connected and still inside the grace: a loader, no words.
  if (offline && !everConnected && booting) {
    return (
      <div className="empty-stage" style={{ right: reservedRight }}><div className="empty-hero empty-notice">
        <WaitingLoader busy size="m" />
      </div></div>
    );
  }
  return (
    <div className="empty-stage" style={{ right: reservedRight }}><div className={offline ? "empty-hero empty-notice" : "empty-hero"}>
      {offline ? (
        <>
          <TerminalSymbol />
          <h2>{everConnected ? t("board.hero.disconnected") : t("board.hero.unreachable")}</h2>
          {/* In the reader's words, not the route's (#832): `/events` is the
              stream's endpoint and means nothing to somebody who typed
              `npx ccdeck`. What they need is which of the two happened and
              where to look. */}
          <p>{coded(t(everConnected ? "board.hero.lost" : "board.hero.cannotReach", { product: PRODUCT }), [PRODUCT])}</p>
        </>
      ) : agentNoneCopy(providers, workspace, t, onNewSession, firstRun ? { windows: isWindowsPlatform(platform ?? platformName()) } : undefined)}
      {/* THE WAY BACK TO THE TOUR, on the one screen a person who has not yet
          seen anything is looking at. It is a control on a hero that is
          pointer-transparent by design (a drag starting here still pans), so
          the sheet gives this one element its pointer back. Offline, the hero
          is about the server, and the tour would be a promise about a canvas
          that cannot fill. Beside New session the tour is a quiet way to learn
          the deck, as the film beside it is (`data-quiet`, guides.css): one
          primary on the screen, and it is the one that starts something. */}
      {!offline && (
        <div className="empty-actions" role="group" aria-label={t("board.hero.explore")} data-quiet={onNewSession ? "" : undefined}>
          <button type="button" className="btn empty-tour" onClick={onTour}>{t("board.hero.tour")}</button>
          <FilmLink film="tour" action />
          {onAccounts && <button type="button" className="btn empty-tour" onClick={onAccounts}>{t("board.hero.connect")}</button>}
        </div>
      )}
    </div></div>
  );
}

/** The two commands the hero's second way names, set in <code>. */
const RUN_COMMANDS = ["claude", "codex"] as const;

function agentNoneCopy(providers: Providers, workspace: string | null, t: TFunction, start?: (button: HTMLElement) => void, first?: { windows: boolean }) {
  // THE SCOPE SENTENCE BELONGS HERE, not only in the detail rail (#802). This
  // hero said "run it in any folder" whatever the deck was watching, and the
  // one user for whom the canvas stays empty is exactly the one who started it
  // with --scope or --workspace and then ran an agent outside that tree. They
  // were told to do the thing that will not work, and then sent to inspect
  // ~/.claude/settings.json and $CODEX_HOME for a filter they had set
  // themselves. scope.ts's own header says it exists because "the one piece of
  // text that appears when nothing shows up told that user scope could not be
  // the cause" — and it still did, for anyone who had not opened the rail,
  // which is closed on a fresh install.
  //
  // PLAIN WORDS (V4 top-10 #10): a title and one line. The line said how the
  // canvas draws a session — a node that grows as subagents fork — to somebody
  // who has not started one; it says what to do now, in the products' names.
  //
  // A WAY IN WHERE THE DECK HAS ONE (V4 onboarding). A deck that can start a
  // session says so first: New session, the screen's one primary, under the
  // title, and the terminal as the second way in the line under it. Where it
  // cannot, there is no button that would lead nowhere, and the line is the
  // one way there is.
  const scope = emptyScope(workspace, t);
  // THE FIRST RUN, before any session has shown in this browser. No CLI found
  // (the deck said so, for both: an assumed answer is never read as none) means
  // the one thing to do is install one, and the lines say how, for this
  // machine. A CLI found, and a deck that can start a session, means one
  // primary. A watched folder keeps its own sentence below, and so does a deck
  // that cannot start a session: the hero is then the one it always was.
  if (first && scope.kind !== "scoped") {
    if (providers.kind === "reported" && !providers.claude && !providers.codex) {
      return (
        <>
          <h2>{t("board.hero.first.noCliTitle")}</h2>
          <p>{t("board.hero.first.noCliBody")}</p>
          {installLines(first.windows).map(line => (
            <InstallRow key={line.agent} label={t(line.agent === "claude" ? "board.hero.first.claude" : "board.hero.first.codex")} command={line.command} />
          ))}
        </>
      );
    }
    if (start) {
      return (
        <>
          <h2>{t("board.hero.first.title")}</h2>
          <p>{t("board.hero.first.body")}</p>
          <button type="button" className="btn primary empty-new" aria-haspopup="dialog" title={t("board.newSession.hint")}
            onClick={e => start(e.currentTarget)}>
            {t("board.hero.first.start")}
          </button>
        </>
      );
    }
  }
  return (
    <>
      <h2>{t("board.hero.noSessions")}</h2>
      {start && (
        <button type="button" className="btn primary empty-new" aria-haspopup="dialog" title={t("board.newSession.hint")}
          onClick={e => start(e.currentTarget)}>
          {t("board.newSession.title")}
        </button>
      )}
      {scope.kind === "scoped" ? (
        <p>
          {scope.lead} <code>{scope.workspace}</code>{scope.tail}
        </p>
      ) : start ? (
        <p className="empty-or">{coded(t("board.hero.orRun"), RUN_COMMANDS)}</p>
      ) : (
        <p>{t("board.hero.startHint")}</p>
      )}
      {/* This used to be one sentence for both CLIs, and it sent Codex users to
          install `~/.codex/hooks.json` and grant it `/hooks` trust — work the
          deck stopped doing before it ever shipped, on a file it opens only to
          uninstall (#404). One line per capture path now, each naming what that
          path really depends on, and each able to say the deck is not watching
          that CLI at all. The words live in provider-copy.ts so the branches can
          be tested without a DOM. */}
      {/* No "make sure ccdeck is running" line (#831). This copy renders only
          while the stream is live — the offline branch has its own words — so
          it told a connected reader to check the one thing the page already
          knew. What can really keep the canvas empty is a capture path, and
          each of those says so below. */}
      <details className="empty-help"><summary>{t("board.hero.notShowing")}</summary>
      {captureHints(providers).map(hint => (
        <p className="hint-row" key={hint.provider}>
          {hint.spans.map((span, i) =>
            span.code
              ? <code key={i}>{span.text}</code>
              : <span key={i}>{span.text}</span>,
          )}
        </p>
      ))}</details>
    </>
  );
}
