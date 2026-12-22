// The dialogs at the end of the deck's markup, in the order they paint over one
// another: the tool inspector, Usage history, Browser Watch, the context
// breakdown, the feedback dialog, the session recap and Settings; then the ones
// that arrive without being asked for, the release notes, a LAN pairing request and an account that needs
// signing in again; then the shortcuts sheet and the tour; and last the clear
// prompt, which is waiting for an answer.
//
// Moved out of App.tsx's markup unchanged, with the notes on the order. Which
// of the first six is open is use-dialogs.ts's; the notes and the tour, the
// pairing request and the clear prompt are their own hooks'. Each hook's return
// comes in whole and is taken apart here under the names the markup already
// used. Usage history and Browser Watch load when they open (#883), so their two
// lazy imports came with them.
import { Suspense, type MutableRefObject } from "react";
import { sessionDisplay } from "../session-display";
import { updateRestartFailureText } from "../desktop-update";
import type { Providers } from "../providers";
import { doorOut } from "../settings";
import type { GraphState } from "../reducer";
import type { useAppearance } from "../use-appearance";
import type { useAutoRestart } from "../use-auto-restart";
import type { useBrowserWatchBadge } from "../use-browser-watch-badge";
import type { useClearFlow } from "../use-clear-flow";
import type { useCustomTones } from "../use-custom-tones";
import type { useDeckUpgrade } from "../use-deck-upgrade";
import type { useDesktopUpdate } from "../use-desktop-update";
import type { useDialogs } from "../use-dialogs";
import type { useLanPairRequests } from "../use-lan-pair-requests";
import type { AccountAttention as Attention } from "../use-account-attention";
import type { useLiveAnnouncements } from "../use-live-announcements";
import type { useOsNotifications } from "../use-os-notifications";
import type { useSettingsMenus } from "../use-settings-menus";
import type { useSoundSwitch } from "../use-sound-switch";
import type { useTonePrefs } from "../use-tone-prefs";
import type { useVersionCheck } from "../use-version-check";
import type { useWelcomeAndNotes } from "../use-welcome-and-notes";
import ClearConfirm from "./ClearConfirm";
import ContextModal from "./ContextModal";
import { DialogPresence } from "./Dialog";
import FeedbackDialog from "./FeedbackDialog";
import GuideModal from "./GuideModal";
import { SHORT_WELCOME_STEPS, WELCOME_STEPS } from "./guide-art";
import { noteFeature } from "../feature-use";
import KeyboardHelp from "./KeyboardHelp";
import { lazyDialog } from "./LazyDialog";
import { usePairRequestDialog } from "./LanPairRequestModal";
import { useLoginAskDialog } from "./LanLoginAskModal";
import { AccountAttention } from "./AccountAttentionModal";
import ReleaseNotesModal from "./ReleaseNotesModal";
import SessionSummary from "./SessionSummary";
import SettingsModal, { type AccountSwitch } from "./SettingsModal";
import { offersWorkspace, type TerminalSwitch } from "./TerminalSection";
import ToolModal from "./ToolModal";
import { t, useLanguage } from "../i18n";
import { useScreenKeys } from "../screen-keys";
// Loaded when they open (#883). Both are opened rarely and each is a large
// file; imported here, they were in the one bundle every reload and every deck
// opened from another machine had to fetch before drawing anything. The topbar
// needs only Browser Watch's unseen count, which lives in browser-watch-seen.
// A chunk that does not arrive — a tab older than an upgrade asking for a name
// the new build no longer has — fails that dialog alone; see LazyDialog.tsx.
const UsageHistoryModal = lazyDialog(() => import("./UsageHistoryModal"), () => t("shell.lazy.usageHistory"));
const BrowserWatchModal = lazyDialog(() => import("./BrowserWatchModal"), () => t("shell.lazy.browserWatch"));
const TrafficRadar = lazyDialog(() => import("./TrafficRadar"), () => t("shell.lazy.radar"));

export default function DeckDialogs({
  dialogs, welcome, desktopUpdate, versionCheck, restart, upgrade, lanPairs, attention, clearFlow, watchBadge, announcements,
  appearance, providers, stateRef, agentCount, menus, sound, tones, customTones, notify, panelDoors, terminal, account, desktopHint,
}: {
  dialogs: ReturnType<typeof useDialogs>;
  welcome: ReturnType<typeof useWelcomeAndNotes>;
  desktopUpdate: ReturnType<typeof useDesktopUpdate>;
  versionCheck: ReturnType<typeof useVersionCheck>;
  restart: ReturnType<typeof useAutoRestart>;
  /** The banner's install and copy, which What's new offers too. */
  upgrade: ReturnType<typeof useDeckUpgrade>;
  lanPairs: ReturnType<typeof useLanPairRequests>;
  attention: Attention;
  clearFlow: ReturnType<typeof useClearFlow>;
  watchBadge: ReturnType<typeof useBrowserWatchBadge>;
  announcements: ReturnType<typeof useLiveAnnouncements>;
  appearance: ReturnType<typeof useAppearance>;
  providers: Providers;
  stateRef: MutableRefObject<GraphState>;
  /** How many agents a Clear would take off the board. */
  agentCount: number;
  /** Whether Settings is up and at which section, and the door into it. */
  menus: ReturnType<typeof useSettingsMenus>;
  /** Everything Settings sets, each hook's return whole. */
  sound: ReturnType<typeof useSoundSwitch>;
  tones: ReturnType<typeof useTonePrefs>;
  customTones: ReturnType<typeof useCustomTones>;
  notify: ReturnType<typeof useOsNotifications>;
  /** The two panels Settings › General points at that are App's to open: the
   *  accounts panel, and the Local network view inside it (#2176). */
  panelDoors: { accounts: () => void; localNetwork: () => void };
  /** The Command Panel's switch, which Settings › General draws, in its Experimental group. */
  terminal?: TerminalSwitch;
  /** Whether Settings draws its hidden Account section (/api/prefs). */
  account?: AccountSwitch;
  /** The one-time desktop app line in What's new (desktop-hint.ts). */
  desktopHint?: { due: boolean; onSeen: () => void };
}) {
  useLanguage(); // the guide's title below is worded for the language on show
  // A question card's keys, while one is drawn: the sheet lists them (screen-keys.ts).
  const screenKeys = useScreenKeys();
  const { openedTool, setOpenedToolKey, usageHistoryOpen, setUsageHistoryOpen, browserWatchOpen,
          setBrowserWatchOpen, contextAgent, setContextFor, summaryFor, setSummaryFor, keyHelpOpen,
          setKeyHelpOpen, feedbackOpen, setFeedbackOpen, feedbackPrefill, setFeedbackPrefill, openFeedback } = dialogs;
  const { trafficRadarOpen, setTrafficRadarOpen, openedToolCwd } = dialogs;
  const { tourOpen, tourShort, openTour, closeTour, releaseNotes, closeReleaseNotes, chipVersion, openReleaseNotes } = welcome;
  const { desktopUpdateRestarting, desktopUpdateFailure, readyAppUpdate, askDesktopUpdateRestart } = desktopUpdate;
  const { version, showNotice } = versionCheck;
  const { askRestart } = restart;
  const { clearConfirmOpen, setClearConfirmOpen, requestClear } = clearFlow;
  const { setWatchOn, markWatchSeen } = watchBadge;
  const { setWatchSaid } = announcements;
  const { palette } = appearance;
  const { settingsOpen, settingsSection, settingsLandOn, showSection, closeSettings, openSettings } = menus;
  return (
    <>
      <DialogPresence when={openedTool}>{tool => <ToolModal tool={tool} cwd={openedToolCwd} onClose={() => setOpenedToolKey(null)} />}</DialogPresence>
      {/* `providers` is what the modal's subtitle falls back to until a ccusage
          run has said whose logs are actually in the figures (#431). It is not
          a gate: ccusage reads the logs on this machine rather than this deck's
          flags, so a deck started with --no-codex can still be shown Codex
          spend, and the subtitle follows the data when there is any. */}
      <DialogPresence when={usageHistoryOpen}>{() => (
        <Suspense fallback={null}>
          <UsageHistoryModal providers={providers} onClose={() => setUsageHistoryOpen(false)} />
        </Suspense>
      )}</DialogPresence>
      <DialogPresence when={browserWatchOpen}>{() => (
        <Suspense fallback={null}>
        <BrowserWatchModal
          onClose={() => setBrowserWatchOpen(false)}
          onSeen={ms => {
            // The reader has just looked, so the count falling to nothing is
            // their own doing and not news: the region goes back to the silence
            // it starts in rather than telling them "no unread findings" about
            // the list they were reading. Only the reducer's all-clear is
            // skipped — the next finding still speaks, because "" is the state
            // a first announcement is made from.
            setWatchSaid("");
            markWatchSeen(ms);
          }}
          /* The switch lives in the dialog and the eye lives up here, reading a
             five-minute poll. Without this the eye stays lit for up to five
             minutes after the watch is turned off — the one control whose whole
             job is to be true at a glance, lying. */
          onWatching={setWatchOn}
          palette={palette}
        />
        </Suspense>
      )}</DialogPresence>
      <DialogPresence when={contextAgent}>{agent => <ContextModal agent={agent} onClose={() => setContextFor(null)} />}</DialogPresence>
      <DialogPresence when={trafficRadarOpen}>{() => <Suspense fallback={null}>
        {/* Radar watches Claude Code's own traffic: it lists Claude sessions only. */}
        <TrafficRadar sessions={[...stateRef.current.agents.values()].filter(agent => agent.kind === "root" && (agent.provider ?? "claude") === "claude").map(agent => ({ id: agent.sessionId, label: sessionDisplay(agent.sessionName, agent.sessionTitle).face ?? agent.cwdBasename ?? agent.label, project: agent.cwdBasename ?? agent.label, workspace: agent.cwd }))} onClose={() => setTrafficRadarOpen(false)} />
      </Suspense>}</DialogPresence>
      <DialogPresence when={feedbackOpen}>{() => (
        <FeedbackDialog
          initialKind={feedbackPrefill?.initialKind}
          initialBody={feedbackPrefill?.initialBody}
          initialTab={feedbackPrefill?.initialTab}
          onClose={() => { setFeedbackOpen(false); setFeedbackPrefill(null); }}
        />
      )}</DialogPresence>
      <DialogPresence when={summaryFor}>{sessionId => (
        <SessionSummary
          state={stateRef.current}
          sessionId={sessionId}
          onClose={() => setSummaryFor(null)}
        />
      )}</DialogPresence>
      {/* Settings, the last of the dialogs the reader opens: opened by the
          topbar's gear, by Cmd/Ctrl+, and by V at Sounds —
          use-settings-menus.ts. Here rather than beside the gear,
          so it is mounted from the top of the tree like every dialog App
          opens, and ahead of everything that arrives on its own, which may
          paint over it. */}
      <DialogPresence when={settingsOpen}>{() => (
        <SettingsModal
          section={settingsSection}
          landOn={settingsLandOn}
          onSection={showSection}
          onClose={closeSettings}
          providers={providers}
          sound={sound}
          tones={tones}
          customTones={customTones}
          notify={notify}
          appearance={appearance}
          terminal={terminal}
          versionCheck={versionCheck}
          desktopUpdate={desktopUpdate}
          restart={restart}
          account={account}
          /* Every door out closes Settings first (doorOut), the way the
             shortcuts sheet hands over to it below, and each opens through
             the deck's own way in: the version chip's (What's new, and for a
             lit chip the banner put back too), the topbar's Feedback, the
             tour's, Browser Watch's stripe button, Radar's toolbar button,
             and App's for the two panels. */
          doors={{
            whatsNew: doorOut(closeSettings, openReleaseNotes),
            update: doorOut(closeSettings, () => { openReleaseNotes(); showNotice(); }),
            tour: doorOut(closeSettings, openTour),
            feedback: doorOut(closeSettings, () => openFeedback()),
            accounts: doorOut(closeSettings, panelDoors.accounts),
            localNetwork: doorOut(closeSettings, panelDoors.localNetwork),
            browserWatch: doorOut(closeSettings, () => setBrowserWatchOpen(true)),
            radar: doorOut(closeSettings, () => setTrafficRadarOpen(true)),
          }}
        />
      )}</DialogPresence>
      {/* Ahead of the shortcuts sheet and the clear prompt, which is where a
          dialog that arrives on its own belongs: it must not paint over the one
          waiting for an answer, and the stack in modal-dismiss.ts settles Esc
          the same way round. */}
      <DialogPresence when={releaseNotes}>{notes => (
        <ReleaseNotesModal
          entries={notes.entries}
          since={notes.since}
          /* Both are null-on-a-browse, and they are not the same thing: a first
             run is the deck announcing one release to somebody who has never
             seen any of them, and its first line has to say so (#717). */
          firstRun={notes.firstRun}
          /* The same number the chip wears, and defaulted the same way, so the
             dialog's first line and the chip that opened it cannot disagree
             about which release the reader is on. */
          running={chipVersion}
          onClose={closeReleaseNotes}
          onTour={() => { closeReleaseNotes(); openTour(); }}
          updateVersion={readyAppUpdate?.version}
          updateBusy={desktopUpdateRestarting}
          /* Said until the next press. A failure for a version the app has
             since replaced is about nothing that is on offer any more, so it
             goes when a different one is ready. */
          updateFailure={desktopUpdateFailure
            && (!readyAppUpdate || readyAppUpdate.version === desktopUpdateFailure.version)
            ? updateRestartFailureText(desktopUpdateFailure.failure, desktopUpdateFailure.version)
            : undefined}
          onUpdateRestart={readyAppUpdate ? () => { void askDesktopUpdateRestart(readyAppUpdate.version); } : undefined}
          /* Only where the server would do it: an unsupervised deck answers
             501 and one without a writable log 409, and the button is not
             offered for either (#1163). */
          onRestart={!readyAppUpdate && version?.canRestart ? () => { closeReleaseNotes(); void askRestart(); } : undefined}
          updateCheck={{ versionCheck, upgrade, restart, desktopUpdate, running: chipVersion, onHandOff: closeReleaseNotes }}
          desktopHint={desktopHint}
        />
      )}</DialogPresence>
      {/* After the release notes and before the clear prompt. Both of those
          also arrive without being asked for, and the order between them is
          the order of what they want: a question that is holding another
          machine up outranks an announcement about this one, and neither
          outranks the prompt somebody is standing in front of deciding
          whether to truncate a log. Like the re-sign-in prompt, it waits for
          any dialog already open to close before it first appears, rather
          than taking the keyboard from under it.
          The re-sign-in prompt comes after the pairing request, which holds
          another machine up, and ahead of the sheet, the tour and the clear
          prompt (#1893). It also waits for any dialog already open to close
          before it first appears, so it never takes the keyboard from
          somebody mid-task — see promptShows — and the two come up one at a
          time: see UnaskedPrompts, below. */}
      <UnaskedPrompts lanPairs={lanPairs} attention={attention} />
      {/* Before the clear prompt and after everything else, which is where a
          reference belongs: it may paint over a tool inspector somebody opened
          the sheet on top of, and it must not paint over the one dialog that is
          waiting for an answer. Escape agrees with the paint order — the prompt
          carries CONFIRM_LAYER and the stack in modal-dismiss.ts resolves layer
          before arrival. */}
      <DialogPresence when={keyHelpOpen}>{() => (
        <KeyboardHelp
          onClose={() => setKeyHelpOpen(false)}
          onTour={() => { setKeyHelpOpen(false); openTour(); }}
          onFeedback={() => { setKeyHelpOpen(false); openFeedback(); }}
          onSettings={() => { setKeyHelpOpen(false); openSettings("keyboard"); }}
          workspace={offersWorkspace(terminal)}
          extraGroups={screenKeys ? [screenKeys.group] : undefined}
        />
      )}</DialogPresence>
      {/* How the tour ended is a feature the usage reports name (feature-use.ts):
          Done on its last step, or closed before it (Skip, ×, Esc, a click
          outside). Either way it closes through closeTour, which stores it seen. */}
      <DialogPresence when={tourOpen}>{() => (
        <GuideModal title={t("shell.guide.welcome.title")} steps={tourShort ? SHORT_WELCOME_STEPS : WELCOME_STEPS}
          finish={{ label: t("shell.done"), act: () => { noteFeature("tour-done"); closeTour(); } }}
          onClose={() => { noteFeature("tour-skipped"); closeTour(); }} />
      )}</DialogPresence>
      {/* Last, so it sits above a session summary that pops in from a Stop
          hook while the user is still deciding. The gate keeps it from opening
          over a modal, but a modal can still arrive over it. */}
      <DialogPresence when={clearConfirmOpen}>{() => (
        <ClearConfirm
          agentCount={agentCount}
          onConfirm={() => requestClear("confirmation")}
          onCancel={() => setClearConfirmOpen(false)}
        />
      )}</DialogPresence>
    </>
  );
}

/** The two dialogs that arrive on their own and wait their turn: a LAN pairing
 *  request, then an account that needs signing in again — decided together,
 *  in one render, so they come one at a time and in that order.
 *
 *  Each used to decide by itself, from the number of dialogs on the stack, and
 *  a dialog joins the stack only after the render that draws it. So when a
 *  dialog both were waiting on closed, both counted none on the same render
 *  and came up together, the re-sign-in prompt — later in the document, and
 *  the one that can wait — painted over the request and holding the keyboard.
 *  Here the request is decided first, and one going up counts against the
 *  prompt behind it. Its own component, so DeckDialogs stays one that calls no
 *  hooks. */
export function UnaskedPrompts({ lanPairs, attention }: {
  lanPairs: ReturnType<typeof useLanPairRequests>;
  attention: Attention;
}) {
  const { node, pairing } = usePairRequestDialog(lanPairs);
  // A paired deck asking this one to sign in again waits behind the request and
  // goes ahead of the re-sign-in prompt, whose sign-in it opens (LanLoginAskModal).
  const loginAsk = useLoginAskDialog(lanPairs.lanStatus, { pairing, signIn: attention.signIn });
  return (
    <>
      {node}
      {loginAsk.node}
      <AccountAttention {...attention} pairing={pairing || loginAsk.asking} />
    </>
  );
}
