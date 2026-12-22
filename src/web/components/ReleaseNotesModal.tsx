// Release selection and seen-state stay upstream; this sheet only presents them.
import { useEffect, useId, useRef, useState } from "react";
import { groupReleaseNotes, presentReleaseNotes, splitNoteTitle, isVersion, type ReleaseNote, type VersionNotes } from "../release-notes";
import { Dialog } from "./Dialog";
import { useModalDismiss, useScrimDismiss } from "./use-modal-dismiss";
import { parseInline, type Inline } from "../inline-markdown";
import { restartToUpdate } from "../desktop-update";
import { useT } from "../i18n";
import ReleaseActions, { useReleaseUpdateCheck, type UpdateCheckWiring, restartWhy } from "./ReleaseActions";
import { ownRow } from "../own-row";
import AnchoredPopover from "./AnchoredPopover";
import { ExternalLinkGlyph } from "./action-glyphs";
import DesktopHint from "./DesktopHint";
import { AccountsGlyph, SessionListGlyph, SkillActivityGlyph, UpdateCheckGlyph, RestartGlyph } from "./rail-glyphs";

interface Props {
  entries: VersionNotes[];
  since: string | null;
  running: string | null;
  firstRun: boolean;
  onClose: () => void;
  onTour?: () => void;
  updateVersion?: string;
  updateBusy?: boolean;
  onUpdateRestart?: () => void;
  updateFailure?: string;
  onRestart?: () => void;
  updateCheck?: UpdateCheckWiring;
  /** The one-time desktop app line: the deck says it is due, and is told once it has been shown. */
  desktopHint?: { due: boolean; onSeen: () => void };
}

export default function ReleaseNotesModal({ entries, since, running, firstRun, onClose, onTour, updateVersion, updateBusy, onUpdateRestart, updateFailure, onRestart, updateCheck, desktopHint }: Props) {
  const t = useT();
  const RESTART_WHY = restartWhy();
  const dialogRef = useModalDismiss(onClose);
  const closeRef = useRef<HTMLButtonElement>(null);
  const scrimPress = useScrimDismiss(onClose);
  const id = useId();
  const [menu, setMenu] = useState<"first" | "last" | null>(null);
  const update = useReleaseUpdateCheck(updateCheck);
  const updating = update?.state.line.action?.kind === "install" || update?.state.line.action?.kind === "npx";
  const canRestart = onRestart && !updateVersion && !updating;
  const { latest, visiblePrevious, history } = presentReleaseNotes(entries, since !== null, running);
  const historyId = `${id}-history`;
  const hasMenu = !!canRestart || (!!update?.state.canCheck && !updateVersion);
  // A new available update can remove the menu's last action while it is open.
  useEffect(() => {
    if (!hasMenu && menu) {
      setMenu(null);
      // The removed trigger cannot receive the popover's restored focus.
      if (document.activeElement === document.body) closeRef.current?.focus();
    }
  }, [hasMenu, menu]);
  const range = isVersion(running) ? running : (entries[0]?.version ?? "");
  const context = firstRun && running ? t("shell.notes.contextFirst", { version: running })
    : since ? t("shell.notes.contextSince", { since }) : null;
  const hasLegacyUpgrade = visiblePrevious.some(entry => entry.notes.some(note => !note.priority && !note.notice));

  return <Dialog scrim={scrimPress} dialogRef={dialogRef} className="release-notes" id={`${id}-dialog`}
      labelledBy="release-notes-title">
      <header className="modal-head">
        <div className="modal-title">
          <span id="release-notes-title" className="modal-tool-name">{t("shell.notes.title")}</span>
          {range && <span className="modal-tool-id rn-pill">{range}</span>}
        </div>
        <div className="modal-actions">
          {hasMenu && <button id={`${id}-options`} type="button" className="glyph-btn" aria-label={t("shell.notes.moreOptions")}
            aria-haspopup="menu" aria-expanded={menu !== null} aria-controls={menu ? `${id}-menu` : undefined}
            onClick={() => setMenu(menu ? null : "first")}
            onKeyDown={e => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setMenu(e.key === "ArrowUp" ? "last" : "first"); } }}>
            <svg className="glyph" viewBox="0 0 14 14" width="14" height="14" fill="currentColor" aria-hidden="true"><circle cx="3" cy="7" r="1"/><circle cx="7" cy="7" r="1"/><circle cx="11" cy="7" r="1"/></svg>
          </button>}
          <button ref={closeRef} type="button" className="glyph-btn" onClick={onClose} aria-label={t("shell.closeEsc")} title={t("shell.closeEsc")}>×</button>
        </div>
      </header>
      <span className="rn-live-status" role="status">{updateVersion ? t("shell.notes.downloaded", { version: updateVersion }) : update?.state.line.said}</span>
      <section className="modal-body" role="region" aria-label={t("shell.notes.region")} tabIndex={0}>
        {updateVersion ? <div className="rn-ready">
          <p>{t("shell.notes.downloaded", { version: updateVersion })}</p>
          <p className="rn-update-said" role="status">{updateFailure}</p>
        </div> : <>{update?.needsAttention && <ReleaseActions update={update} />}
          <p className="rn-update-said" role="status">{updateFailure}</p></>}
        {context && <p className="rn-context">{context}</p>}
        {!latest?.notes.length && !visiblePrevious.length && <p className="rn-empty">{t("shell.notes.empty")}</p>}
        {latest && <ReleaseSection key={latest.version} entry={latest} showVersion={since !== null && entries.length > 1} />}
        {visiblePrevious.length > 0 && <section className="rn-upgrade-history" aria-label={t("shell.notes.earlierLabel")}>
          <h2 className="rn-group-title">{t("shell.notes.earlierTitle")}</h2>
          {hasLegacyUpgrade && <p className="rn-context">{t("shell.notes.legacy")}</p>}
          {visiblePrevious.map(entry => <ReleaseSection key={entry.version} entry={entry} showVersion />)}
        </section>}
        {history.length > 0 && <details className="rn-history">
          <summary aria-controls={historyId}>{t("shell.notes.otherSince", { since: since ?? "" })}</summary>
          <div id={historyId}>{history.map(entry => <ReleaseSection key={entry.version} entry={entry} showVersion />)}</div>
        </details>}
        {/* V4 draws the release history as an accent link with its arrow, at
            the foot of the notes. */}
        <p className="rn-history-link">
          <a href="https://ccdeck.dev/changelog/" target="_blank" rel="noopener noreferrer" aria-label={t("shell.notes.historyLabel")}>{t("shell.notes.history")} <ExternalLinkGlyph /></a>
        </p>
        {desktopHint && <DesktopHint due={desktopHint.due} onSeen={desktopHint.onSeen} />}
      </section>
      <footer className="rn-footer">
        <div className="rn-footer-links">
          {onTour && !updateVersion && <button className="btn rn-tour" type="button" onClick={onTour}>{t("shell.notes.tour")}</button>}
        </div>
        {updateVersion && onUpdateRestart ? <button className="btn primary" type="button" onClick={onUpdateRestart} aria-busy={updateBusy || undefined}>
          {updateBusy ? t("shell.notes.restarting") : restartToUpdate()}
        </button> : <button className="btn primary" type="button" onClick={onClose}>{t("shell.done")}</button>}
      </footer>
      {menu && hasMenu && <AnchoredPopover anchorId={`${id}-options`} portalRootId={`${id}-dialog`} id={`${id}-menu`}
        role="menu" labelledBy={`${id}-options`} start={menu} className="ap-pop rn-options-menu" onClose={() => setMenu(null)}>
        {update && <p className="rn-menu-status" id={`${id}-check-status`}>{update.state.line.said}
          {update.state.line.age && <span>{update.state.line.age}</span>}
        </p>}
        {update?.state.canCheck && <button type="button" className="ap-menu-item rn-act" role="menuitem"
          title={update.checkWhy} aria-describedby={`${id}-check-status`} aria-busy={update.state.checking || undefined}
          onClick={() => void update.check()}><UpdateCheckGlyph />{t("shell.notes.check")}</button>}
        {update?.state.canCheck && canRestart && <div className="rn-menu-separator" role="separator" />}
        {canRestart && <button type="button" className="ap-menu-item" role="menuitem" title={RESTART_WHY} aria-describedby={`${id}-restart-why`}
          onClick={() => { setMenu(null); onRestart?.(); }}><RestartGlyph />{t("shell.notes.restart")}</button>}
        <span hidden id={`${id}-restart-why`}>{RESTART_WHY}</span>
      </AnchoredPopover>}
  </Dialog>;
}

function ReleaseSection({ entry, showVersion }: { entry: VersionNotes; showVersion: boolean }) {
  const t = useT();
  const { highlights, visible, more } = groupReleaseNotes(entry.notes);
  const extraHighlights = highlights.filter(note => note.details);
  const moreId = useId();
  return <section className="rn-release">
    {showVersion && <h2 className="rn-version">v{entry.version}</h2>}
    {entry.summary && <h2 className="rn-summary">{entry.summary}</h2>}
    <ul className="rn-notes">
      {highlights.map((note, i) => <Note key={`h${i}`} note={note} highlight />)}
      {visible.map((note, i) => <Note key={`v${i}`} note={note} />)}
    </ul>
    {(more.length > 0 || extraHighlights.length > 0) && <details className="rn-more">
      <summary aria-controls={moreId}>
        <span className="rn-more-start"><span className="rn-chevron" aria-hidden="true">›</span>
          <span className="rn-more-label">{more.length ? t("shell.notes.more", { count: more.length }) : t("shell.notes.moreDetails")}</span>
        </span>
        <span className="rn-more-hint"><span className="rn-show-details">{t("shell.notes.show")}</span><span className="rn-hide-details">{t("shell.notes.hide")}</span></span>
      </summary>
      <div id={moreId}>
        <ul className="rn-notes">{more.map((note, i) => <Note key={i} note={note} />)}</ul>
        {extraHighlights.length > 0 && <div className="rn-highlight-details" role="group" aria-labelledby={`${moreId}-highlights`}>
          <h3 id={`${moreId}-highlights`} className="rn-details-title">{t("shell.notes.aboutHighlights")}</h3>
          {extraHighlights.map((note, i) => <p key={i} className="rn-note-body"><strong className="rn-strong">{splitNoteTitle(note.title).rest.trimStart()}: </strong>{renderInline(parseInline(note.details!))}</p>)}
        </div>}
      </div>
    </details>}
  </section>;
}

const NOTE_ICONS = { plans: SessionListGlyph, accounts: AccountsGlyph, skills: SkillActivityGlyph };

function Note({ note, highlight }: { note: ReleaseNote; highlight?: boolean }) {
  const t = useT();
  // The title's own emoji leads it, as it did before the digest (owner,
  // 2026-10-27), in a box of its own for the side bearing a colour glyph lacks
  // (.rn-note-icon). The semantic glyph stands in only for a title without one,
  // so a note never shows two marks.
  const { icon: emoji, rest } = splitNoteTitle(note.title);
  const Icon = !emoji && note.icon ? ownRow(NOTE_ICONS, note.icon) : undefined;
  return <li className="rn-note" data-highlight={highlight || undefined} data-required={note.priority === "required" || undefined} data-has-icon={!!Icon || undefined}>
    {Icon && <span className="rn-title-icon" aria-hidden="true"><Icon /></span>}
    <div><h3 className="rn-note-title">{emoji && <span className="rn-note-icon">{emoji}</span>}{emoji ? rest : rest.trimStart()}</h3>
      <p className="rn-note-body">{renderInline(parseInline(note.body))}</p>
      {!highlight && note.details && <p className="rn-note-body rn-extra-detail">{renderInline(parseInline(note.details))}</p>}
      {note.notice && <p className="rn-note-notice"><strong>{note.noticeLabel ?? t("shell.notes.important")}: </strong>{renderInline(parseInline(note.notice))}</p>}
    </div>
  </li>;
}

function renderInline(nodes: Inline[]): React.ReactNode[] {
  return nodes.map((n, i) => {
    if (n.kind === "text") return n.text;
    if (n.kind === "code") return <code key={i} className="rn-code">{n.text}</code>;
    return <strong key={i} className="rn-strong">{renderInline(n.kids)}</strong>;
  });
}
