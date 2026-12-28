import SessionHistoryDialog from "./components/SessionHistoryDialog";
import type { SavedSession } from "./session-history";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ReactFlowProvider, useReactFlow } from "reactflow";
// Keeps a side panel mounted long enough to animate out — see panel-exit.ts
// for why `{open && <Panel/>}` cannot do that on its own.
import { usePanelPresence, isMounted, isDrawn, isLeaving, type PanelPhase } from "./panel-exit";
import BoardFlow from "./components/BoardFlow";
import DesktopTitlebar from "./components/DesktopTitlebar";
import SessionList, { buildRows, rank, RAIL_NEW_SESSION_ID } from "./components/SessionList";
import { askNewSessionOn } from "./terminal-task";
import type { TaskRef } from "./session-task";
import QuickOpen from "./components/QuickOpen";
import { DialogPresence } from "./components/Dialog";
import { detachedQuickItems, pickDetachedSession, quickOpenItems, startFolder } from "./quick-open-items";
import { heldBy } from "./window-dock";
import { focusWindow } from "./window-holds";
import { paneCommandsOf, paneInFocus } from "./pane-commands";
import { shellListRows, useRunningShellList } from "./shell-list-rows";
import type { QuickItem } from "./quick-open";
import { indexFor } from "./settings-search";
import { useSingleKeyShortcuts } from "./use-single-key-shortcuts";
import ToolAuditModal, { type ToolActivityView } from "./components/ToolAuditModal";
import UsagePanel from "./components/UsagePanel";
import MachinePanel from "./components/MachinePanel";
import AccountsPanel from "./components/AccountsPanel";
import AccountsSwitch, { type AccountSide } from "./components/AccountsSwitch";
import AccountCapacityDialog from "./components/AccountCapacityDialog";
import type { CapacityView } from "./components/AccountsUsageReport";
import CodexAccountsPanel from "./components/CodexAccountsPanel";
import LeftColumn from "./components/LeftColumn";
import RailEdge from "./components/RailEdge";
import StackSplit from "./components/StackSplit";
import { useDragTrash } from "./use-drag-trash";
import { useBubbleAnimation, useClosingGap } from "./use-bubble-animation";
import { useZoomLod } from "./use-zoom-lod";
import { useEventStream } from "./use-event-stream";
import { useSelection } from "./use-selection";
import { useNowWhen } from "./use-now";
import { BoardHiddenContext, BoardHold, BoardRadioContext } from "./board-hidden";
import { useBoardTick } from "./use-board-tick";
import { useAgentFocus, type LastFocus } from "./use-agent-focus";
import { usePeekReaders } from "./use-peek-readers";
import { useBoardLayout, useLayoutAutosave } from "./use-board-layout";
import { useReframe } from "./use-reframe";
import { useBoardGraph, useLayoutSig } from "./use-board-graph";
import { useAutoFit } from "./use-auto-fit";
import { useRemovalCallBacks, useRemovals } from "./use-removals";
import { useHideFinished } from "./use-hide-finished";
import { useTabAmbient } from "./use-tab-ambient";
import { useCanvasViewport } from "./use-canvas-viewport";
import { useRepackAnchor, type ZoomFocus } from "./use-repack-anchor";
import { useCanvasClicks } from "./use-canvas-clicks";
import { terminalSessionId } from "./canvas-session";
import { useCanvasSize } from "./use-canvas-size";
import { useNodeMeasurements, useSettled } from "./use-node-measurements";
import { useLayoutFrame } from "./use-layout-frame";
import { useCamera } from "./use-camera";
import { usePointerFocus } from "./use-pointer-focus";
import { pickSessionForInspector, stepWaiting, useDeckShortcuts } from "./use-deck-shortcuts";
import { usePanelReturn } from "./use-panel-return";
import { useNodeDrag } from "./use-node-drag";
import { isFirstRun, postFirstSessionSeen, readFirstSessionSeen, writeFirstSessionSeen } from "./first-session";
import { postDesktopHintSeen } from "./desktop-hint";
import { EmptyHero, TabCapHero, useBootGrace } from "./components/EmptyHero";
import DetailAside from "./components/DetailAside";
import { inspectorDoorOpen, inspectorDoorPress, inspectorIsSheet } from "./inspector-corner";
import { CornerRun, EdgeDock, EdgeRail, PHONE_QUERY, UtilityRun } from "./components/EdgeRails";
import { commandPanelMore, railItems } from "./rail-items";
import { unreadOf, useFeedbackAccount } from "./feedback-unread";
import { focusAfterFold } from "./fold-focus";
// The modal and its panels load on demand; this is the light wrapper that
// fetches them (IntegrationModalOnDemand.tsx).
import IntegrationModal, { preloadIntegrationModal } from "./components/IntegrationModalOnDemand";
import type { DeviceWorkspaceSubject } from "./device-workspace";
import DevicesDialog from "./components/DevicesDialog";
import { deviceViews, isRemoteRowId, remoteRowId, remoteRowOf, type DevicesTarget } from "./device-groups";
import { remoteWaits } from "./remote-alerts";
import { keepRemotePane, rememberRemotePane, remotePaneFacts } from "./remote-panes";
import { useDevices } from "./use-devices";
import ExploreIntegrationsModal from "./components/ExploreIntegrationsModal";
import {
  connectionsOf, integrationsReach, kindOffered, kindOpenable, offeredKinds, requestIntegrationAdd, requestIntegrationFocus, useIntegrations,
} from "./integrations/client";
import { integrationDefs } from "./integrations/registry";
import type { IntegrationKind } from "./integrations/types";
import { useMediaQuery } from "./use-media-query";
import { ReadoutGroup } from "./components/TopbarReadouts";
import PhoneBoard from "./components/PhoneBoard";
import RadioExperience from "./components/RadioExperience";
import CanvasMain from "./components/CanvasMain";
import DeckBanner from "./components/DeckBanner";
import { OfflineCard } from "./components/ConnectionBanner";
import { usePhoneSheets } from "./use-phone-sheets";
import { accountsGivesPaneBack, pressSessionsDoor, sheetCloseMs, sheetFadeMs } from "./phone-sheet";
import DeckDialogs from "./components/DeckDialogs";
import StatusBar from "./components/StatusBar";
import ErrorBoundary from "./components/ErrorBoundary";
import { usePauseGate } from "./use-pause-gate";
import { panelId, useAccountSide } from "./use-account-side";
import type { LanAccount } from "./lan-types";
import { useDeckScope } from "./use-deck-scope";
import { useProviderStatus } from "./use-provider-status";
import { incidentsOf } from "./provider-status";
import { useDeckUpgrade } from "./use-deck-upgrade";
import { useBrowserWatchBadge } from "./use-browser-watch-badge";
import { useAppearance } from "./use-appearance";
import { useCategoryFilterBar } from "./use-category-filter-bar";
import { useChimePlayer } from "./use-chime-player";
import { useClaudeFm } from "./use-claude-fm";
import { useDesktopUpdate } from "./use-desktop-update";
import { updateTarget } from "./version-chip";
import { useAutoRestart } from "./use-auto-restart";
import { useLanPairRequests } from "./use-lan-pair-requests";
import { useAccountAttention } from "./use-account-attention";
import { leftColumnWidth, useColumnSettle, useLeftColumn, useRailWidth, useWorkspaceColumn } from "./use-left-column";
import { fitRailWidth, useRailCap, useRailWidthChoice } from "./rail-width";
import { useStackShare } from "./stack-split";
import { foldAwarePress, foldAwareSet, useOneSideColumn } from "./one-side-column";
import { sessionsOf, useMarkSeen } from "./use-mark-seen";
import { useRightPanels } from "./use-right-panels";
import { useLiveAnnouncements } from "./use-live-announcements";
import { useOsNotifications } from "./use-os-notifications";
import { useChatAlerts } from "./use-chat-alerts";
import { requestChatView, workingView } from "./chat-view-memory";
import { openWaitingQueue } from "./waiting-queue";
import { publishNotifyOffer } from "./notify-offer";
import { inDesktopApp } from "./in-app";
import AlertStack from "./components/alerts/AlertStack";
import { useStopContinueFeed } from "./use-stop-continue";
import { useMirroredRef } from "./use-mirrored-ref";
import { useDialogs } from "./use-dialogs";
import { useClearFlow } from "./use-clear-flow";
import { useHooksOffNotice } from "./use-hooks-off-notice";
import { useOldNameNotice } from "./use-old-name-notice";
import { useRatingAsk } from "./use-rating-ask";
import { useCustomTones } from "./use-custom-tones";
import { useTonePrefs } from "./use-tone-prefs";
import { usePresenceBeacon } from "./use-presence-beacon";
import { usePrefsRead } from "./use-prefs-read";
import { useVersionCheck } from "./use-version-check";
import { useWelcomeAndNotes } from "./use-welcome-and-notes";
import { useReports } from "./use-reports";
import { blockedSessions, unmutedBlocked } from "./ambient-counts";
import { useMutedSet } from "./muted-sessions";
import { sessionListName } from "./session-display";
import { sessionCounts } from "./topbar-counts";
import { BoardEmptyContext, boardIsEmpty } from "./board-empty";
import { initialState } from "./reducer";
import { useSoundSwitch } from "./use-sound-switch";
import { useSettingsMenus } from "./use-settings-menus";
import { useAutoFitSwitch } from "./use-auto-fit-switch";
import { useRailPanel, useStage, useStageAsks } from "./use-stage";
import { stageClaimsKeys, targetSession } from "./stage-shell";
import { openShells, shellTab, paneCount, paneSessions, paneWith, sessionPaneLinks, shellStored } from "./workspace-split";
import { useFeatureUse } from "./feature-use";
import { NAV_NEW_SESSION_ID, StageDockSlot, StageNavigatorSlot } from "./components/StageSlots";
import ViewSwitch, { ZenButton } from "./components/ViewSwitch";
import { useZenMode } from "./zen-mode";
import { useWindows } from "./use-windows";
import { usePanelWindows } from "./use-panel-windows";
import type { PanelAsk } from "./panel-windows";
import { isDetachedWindow, readRegistry, registryIds, windowId } from "./window-role";
import { EmptyInspector } from "./components/Inspector";
import RemoteInspector from "./components/RemoteInspector";
import { remoteInspectorFacts } from "./remote-inspector";
import { readView, useView, type View } from "./use-view";
import { useSideColumn, type SidePanel } from "./side-column";
import { useInspectorFold, withInspectorFold } from "./inspector-fold";
import { useWorkspaceInspector } from "./use-workspace-inspector";
import { setStripeWorkspace } from "./stripe-words";
import SideColumn from "./components/SideColumn";
import { SKIP_TO_PANE_MSG, WORKSPACE_PANE_ID, skipToPane } from "./workspace-pane";
import { createChimePlayer } from "./chime-player";
import type { AccountSwitch } from "./components/SettingsModal";
import type { Appliers } from "./account-bridge";
import { useZoomPhase } from "./use-zoom-phase";
import { tokenMs } from "./rail-motion";
import { pinBoard, runSwitch, unpinBoard } from "./view-switch";
import { lastInputWasKey } from "./input-modality";
import { setSingleKeyShortcuts } from "./single-key-shortcuts";
import { setHideFinishedAfter } from "./hide-finished";
import type { Density, TextSize } from "./reading-preferences";
import type { Theme } from "./theme";
import { useScreenKeys } from "./screen-keys";

/** Under this width the Inspector is the detail sheet, not a Workspace column
 *  (workspace.css, "Narrower windows"). */
const DeviceWorkspace = lazy(() => import("./components/terminal/DeviceWorkspace"));

const INSPECTOR_SHEET_QUERY = "(max-width: 1319px)";
/** Under this width the Sessions list is a sheet in Workspace (workspace.css). */
const WORKSPACE_LIST_SHEET_QUERY = "(max-width: 1099px)";
/** Under this width Workspace's side column opens one part at a time (side-column.ts). */
const ONE_PART_QUERY = "(max-width: 1023px)";
/** Usage and Machine are held for their exit: --dur-fast, and --dur-xfade
 *  under reduced motion (machine-panel.css), read from the tokens. */
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

// The ccdeck account's settings sync in this tab — hidden, and its own chunk:
// mounted, and so fetched, only while /api/prefs says the account is on.
const AccountBridge = lazy(() => import("./components/AccountBridge"));
import { useT } from "./i18n";

export default function App() {
  return (
    <ReactFlowProvider>
      {/* The whole deck under one error boundary (#1853): a render error used to
          blank the page to nothing, and now it shows a calm pane with a reload
          and a Send report — see components/ErrorBoundary.tsx. It wraps Inner
          rather than a region of it because the crash we cannot predict is the
          one anywhere below. */}
      <ErrorBoundary>
        <Inner />
      </ErrorBoundary>
    </ReactFlowProvider>
  );
}

function Inner() {
  const t = useT();
  const rf = useReactFlow();
  // The graph itself, held in a ref because `applyEvent` mutates it and hands
  // the SAME object back — `revision` is what moves so a `useMemo` has anything
  // to watch. Built in a `useState` initialiser rather than as the `useRef`
  // argument: that argument is re-evaluated on every render and the result
  // discarded (#612), which is five fresh Maps a render for a value that is
  // wanted once. `stateRef.current` is still assigned from `applyEvent`, so the
  // ref stays.
  const initialGraph = useState(initialState)[0];
  const stateRef = useRef(initialGraph);
  const [, force] = useState(0);
  const rerender = useCallback(() => force(x => x + 1), []);
  // The left column: the session list and the accounts panel, each opened by
  // its own door, and one under the other when both are open. Both panels'
  // state and persistence live in use-left-column.ts. Restored first, because
  // the right-hand panels' room depends on its width.
  const leftColumn = useLeftColumn();
  const { sessionListOpen, accountsPanelOpen, panel: leftPanel, toggleSessionList, toggleAccountsPanel,
          openAccountsPanel, closeSessionList, closeSessionListToCanvas, closeAccountsPanel, holdAccounts } = leftColumn;
  // The rail's width at the density in force (--rail-w), which the column and
  // the right-hand panels' room both follow.
  const railWidth = useRailWidth();
  // The list's own width, its edge's to drag and kept in the browser, held to
  // the window (rail-width.ts). Accounts shares this width and its resize edge.
  const railChoice = useRailWidthChoice();
  const railCapNow = useRailCap(railWidth);
  const listWidth = fitRailWidth(railChoice.chosen, railWidth, railCapNow);
  // The height Sessions and Accounts share, one under the other: the split's
  // to drag and kept in the browser (stack-split.ts).
  const stackChoice = useStackShare();
  // The detail, Usage and Machine panels' open flags, each kept in the browser
  // across a refresh — use-right-panels.ts. Called ahead of the selection
  // below, because a plain selection opens the detail panel (#814). A load in
  // Workspace has the two in one side column, not side by side over the board.
  const { detailOpen, setDetailOpen: setDetailStored, usagePanelOpen, setUsagePanelOpen, machinePanelOpen, setMachinePanelOpen, hold: holdRight }
    = useRightPanels(leftColumnWidth(leftPanel, railWidth, listWidth), readView() === "workspace");
  // ONE SIDE COLUMN BETWEEN 641 AND 839: the one opened last is drawn, and the
  // other folds to its stripe, its stored flags untouched (one-side-column.ts).
  // Read here, ahead of every panel's presence; the open flags it decides on
  // are settled further down, once the selection and the stage are known.
  const sides = useOneSideColumn({ left: leftPanel !== null, right: usagePanelOpen || machinePanelOpen, board: readView() !== "workspace" });
  const { fold: sideFold, foldRef: sideFoldRef, raise: raiseSide } = sides;
  const rightFolded = useCallback(() => sideFoldRef.current.right, [sideFoldRef]);
  const raiseRight = useCallback(() => raiseSide("right"), [raiseSide]);
  /** The detail panel's setter as the doors, D and a selection reach it: an open
   *  while the right column is folded brings the column back. */
  const setDetailOpen = useMemo(() => foldAwareSet(setDetailStored, rightFolded, raiseRight), [setDetailStored, rightFolded, raiseRight]);
  // The left column's doors and keys the same way: folded, a press opens it,
  // and opens the door's panel in it when that one is not open already.
  const leftOpenRef = useMirroredRef({ list: sessionListOpen, accounts: accountsPanelOpen });
  const pressSessionList = useMemo(() => foldAwarePress(toggleSessionList, {
    folded: () => sideFoldRef.current.left, holds: () => leftOpenRef.current.list, raise: () => raiseSide("left"),
  }), [toggleSessionList, sideFoldRef, leftOpenRef, raiseSide]);
  const pressAccounts = useMemo(() => foldAwarePress(toggleAccountsPanel, {
    folded: () => sideFoldRef.current.left, holds: () => leftOpenRef.current.accounts, raise: () => raiseSide("left"),
  }), [toggleAccountsPanel, sideFoldRef, leftOpenRef, raiseSide]);
  /** Each left panel open on screen: open, and its column not folded. */
  const listOnScreen = sessionListOpen && !sideFold.left;
  const accountsOnScreen = accountsPanelOpen && !sideFold.left;

  const { selectedIds, primarySelectedId, selectAgent, clearSelection, pruneSelectionToBoard } =
    useSelection(stateRef, setDetailOpen);
  /** A card in the Inspector's tree was pressed. One function for the life of
   *  the selection hook's callback, so the tree's memoised rows see no new prop
   *  on every render. */
  const selectInspected = useCallback((id: string) => selectAgent(id, false, false), [selectAgent]);
  /** Both panels outlive their own `false` by the length of their exit: a
   *  close slides the panel out with the column's edge, and a switch fades the
   *  one leaving under the one arriving. Must match `--side-exit` in the sheet. */
  const accountsPhase = usePanelPresence(accountsOnScreen, 200);
  const sessionListPhase = usePanelPresence(listOnScreen, 200);
  /** Drawn, and leaving, from the render that flips the flag: the same render
   *  the column's width changes in (panel-exit.ts, isDrawn). */
  const sessionListDrawn = isDrawn(listOnScreen, sessionListPhase);
  /** The rail's two panels leave the same way, by a fade alone: held for its
   *  length, --dur-fast, or --dur-xfade under reduced motion (the sheet,
   *  machine-panel.css). */
  const reducedMotion = useMediaQuery(REDUCED_MOTION_QUERY);
  // A phone is the Board alone (and the dock instead of the stripes): asked
  // here because Workspace, which the stage hook decides, is never on one, and
  // because a sheet on a phone is held for its own, longer, exit.
  // A detached window is Workspace at any width: a narrow one is
  // the split's own narrow strip, never the phone's Board.
  const phone = useMediaQuery(PHONE_QUERY) && !isDetachedWindow();
  // A question card's keys, while one is drawn: the status bar names them (screen-keys.ts).
  const screenKeys = useScreenKeys();
  const railExitMs = useMemo(
    () => phone ? (reducedMotion ? sheetFadeMs() : sheetCloseMs()) : tokenMs(reducedMotion ? "--dur-xfade" : "--dur-fast"),
    [reducedMotion, phone]);
  // A folded right column takes both out the way a close does.
  const usagePhase = usePanelPresence(usagePanelOpen && !sideFold.right, railExitMs);
  const machinePhase = usePanelPresence(machinePanelOpen && !sideFold.right, railExitMs);

  // ── the deck's own two tones (#704) ───────────────────────────────────────
  // Built lazily on the first gesture rather than here: an AudioContext
  // constructed before the page has been interacted with is created suspended,
  // and a suspended one is what you are then stuck with. The ref holds null
  // until `unlock` runs — and holds a FUNCTION rather than the result, because
  // a `useRef` seed that does work runs on every render and throws the result
  // away (#612).
  const chimesRef = useRef<ReturnType<typeof createChimePlayer> | null>(null);

  const sound = useSoundSwitch(chimesRef);
  const { activateSoundRef, soundOnRef } = sound;

  // What each tone is set to, how a change is written and auditioned, and the
  // preview timer behind it, live in use-tone-prefs.ts. The chime player reads
  // the settings through `tonePrefsRef` at play time; the custom-sound layer
  // below writes `setTonePrefs` when a clip it points at goes away.
  const tones = useTonePrefs(chimesRef);
  const { setTonePrefs, tonePrefsRef, previewTone } = tones;

  // Custom sounds — the clips somebody imported or recorded, which tone points
  // at which, and every way one is added, renamed, chosen or removed — live in
  // use-custom-tones.ts. It sits on the tone settings above: removing a clip a
  // tone points at resets that tone's figure, which is the one write it makes
  // outside its own state.
  const customTones = useCustomTones({ chimesRef, setTonePrefs, tonePrefsRef, previewTone });
  const { customSelectionsRef, fallbackCustomRef } = customTones;

  // The Settings dialog, and the door into it every way in shares —
  // use-settings-menus.ts.
  const menus = useSettingsMenus();
  const { openSettings } = menus;

  // The player behind the deck's own two tones, built once on mount and woken by
  // the first gesture anywhere — use-chime-player.ts. It reads every setting
  // through a ref at play time, so it never has to be rebuilt.
  useChimePlayer({ chimesRef, soundOnRef, tonePrefsRef, customSelectionsRef, fallbackCustomRef });

  // ── version drift ─────────────────────────────────────────────────────────
  // The stream of hook events from the server, and what it says about the
  // connection, in use-event-stream.ts. Called here, above everything that
  // keys off `live`: the version check, the desktop updater and the scope all
  // re-ask when a restart ends with the stream reconnecting. The pause gate
  // comes first because every envelope passes through it. Pause freezes the
  // canvas; it does not drop the connection. The gate, the mirrored flag and
  // the toggle's eviction accounting live in use-pause-gate.ts, which carries
  // the reasoning.
  const pause = usePauseGate(stateRef);
  const { pauseGate, paused, togglePause } = pause;
  // The desktop app's update frames arrive on the same stream, and the handler
  // for them comes out of useDesktopUpdate below, which itself keys off `live`.
  // Bound once that hook has run; it is a stable callback.
  const desktopUpdateRef = useRef<(data: string) => void>(() => {});
  const { live, tabCapped, everConnected, liveSince, lastNewsAt } =
    useEventStream({ stateRef, rerender, pauseGate, chimesRef, desktopUpdateRef });
  // The deck's own version check — the banner, the chip and the poll behind
  // them — lives in use-version-check.ts. `live` drives the reconnect refresh.
  const versionCheck = useVersionCheck(live);
  const { version, notice, noticeOpen, loadVersion } = versionCheck;
  // Everything about the desktop app's own updater — its state, the press rule
  // behind Restart to update, and the stream event that releases a press — is in
  // use-desktop-update.ts. `live` drives the read on every (re)connect.
  const desktopUpdate = useDesktopUpdate(live);
  const { readyAppUpdate, onDesktopUpdateEvent } = desktopUpdate;
  desktopUpdateRef.current = onDesktopUpdateEvent;

  // Telling the server somebody is looking at this deck lives in
  // use-presence-beacon.ts. It takes nothing and returns nothing.
  usePresenceBeacon();

  // What changed since you last looked (#712), and the four-picture tour that
  // comes before it the first time: when each one opens, the notes an upgrade
  // holds back until the tour is closed, and the version chip's way back to
  // them. All of it, closing included, is in use-welcome-and-notes.ts.
  const welcome = useWelcomeAndNotes({ version, readyAppUpdate });
  const { tourOpen, openTour, releaseNotes } = welcome;

  // What this deck may see — its workspace scope and which CLIs it watches —
  // comes from /api/health, re-asked on every reconnect, in use-deck-scope.ts.
  const { workspace, providers, providersRef } = useDeckScope(live);
  // One Accounts panel with a Claude/Codex switch, or the one CLI this deck has.
  const accountSide = useAccountSide(providers, accountsPanelOpen);
  const shownAccountProvider = accountSide.shown;
  /** The doors that name a side: opened on it, moved to it if already open. */
  const openAccountSide = (side: AccountSide) => {
    accountSide.remember(side);
    // Folded, the door reads closed: it brings the column back, on that side.
    if (sideFold.left) { raiseSide("left"); if (!accountsPanelOpen) toggleAccountsPanel(); return; }
    if (!accountsPanelOpen || shownAccountProvider === side) toggleAccountsPanel();
  };
  /** How wide the left column is drawn: the open panel's own width, or 0 —
   *  never anything the two panels make between them (LeftColumn.tsx). The
   *  accounts panel has no width when neither provider is installed. */
  const leftColumnWanted = leftColumnWidth(
    // On a phone the column holds the list alone: Accounts is a sheet over it.
    phone ? (sessionListOpen ? "session-list" : null)
      : leftPanel === "accounts" && !(providers.claude || providers.codex) ? null : leftPanel,
    railWidth, phone ? railWidth : listWidth);
  // Folded, the column closes as it does for a close: the stored flags stay.
  const leftColumnTarget = sideFold.left ? 0 : leftColumnWanted;
  const columnSettleRef = useColumnSettle(leftColumnTarget);
  const accountsDrawn = isDrawn(accountsOnScreen, accountsPhase) && (providers.claude || providers.codex);
  // Settings › General's door to Local network (#2176), which is the accounts
  // panel's own view: the panel opened (use-left-column.ts), and the view
  // asked for. The panel shows it once its roster has arrived — the moment
  // its own way in, the row at its foot, appears — so the ask waits for that,
  // and is dropped if the panel is shut first, rather than springing the view
  // open on some later visit nobody asked it of.
  const [lanWanted, setLanWanted] = useState(false);
  const rememberAccountSide = accountSide.remember;
  // Settings' two doors open the panel, so its column is the one opened last.
  const raiseAccounts = useCallback(() => { raiseSide("left"); openAccountsPanel(); }, [raiseSide, openAccountsPanel]);
  // Settings' door names Claude's accounts where Claude Code is, so it opens that side.
  const openAccounts = useCallback(() => { rememberAccountSide(providers.claude ? "claude" : "codex"); raiseAccounts(); }, [raiseAccounts, providers.claude, rememberAccountSide]);
  // Both sides of the panel draw Local network (#2472), so it opens on
  // whichever side is up — and on a deck with only Codex, it opens at all.
  const openLocalNetwork = useCallback(() => {
    raiseAccounts();
    setLanWanted(true);
  }, [raiseAccounts]);
  // What Local network offers from this deck, read by Claude's side and drawn
  // by Codex's too (#2472). Null until Claude's side has read its roster.
  const [claudeLan, setClaudeLan] = useState<LanAccount[] | null>(null);
  // And its Codex logins, read by Codex's side: both sides share them from the
  // same dialog, after Claude's.
  const [codexLan, setCodexLan] = useState<LanAccount[]>([]);
  const lanOffered = useMemo(() => [...(claudeLan ?? []), ...codexLan], [claudeLan, codexLan]);
  useEffect(() => { if (!accountsPanelOpen) setLanWanted(false); }, [accountsPanelOpen]);
  const lanShown = useCallback(() => setLanWanted(false), []);

  // The "started under an old npm name" notice lives in use-old-name-notice.ts.
  const oldNameNotice = useOldNameNotice(version);
  // Claude Code's hooks turned off (use-hooks-off-notice.ts).
  const hooksOffNotice = useHooksOffNotice(version);
  // Upgrading the deck from its banner — the press, the faster poll while npm
  // runs, and copying the command for anyone who would rather type it — lives
  // in use-deck-upgrade.ts.
  const upgrade = useDeckUpgrade({ version, loadVersion });
  const { upgradeFailure } = upgrade;

  // The six dialogs the reader opens — the tool, context and recap modals, the
  // shortcuts sheet, Usage history and Browser Watch — what each is open on, and
  // the gate the keys ask before reaching past one: use-dialogs.ts.
  const dialogs = useDialogs({ stateRef, tourOpen, releaseNotes });
  // The one question the deck asks about itself, once, after a week of use.
  const rating = useRatingAsk({ modalOpenRef: dialogs.modalOpenRef });
  const { openTool, setSummaryFor, setContextFor, openContext, setKeyHelpOpen, setUsageHistoryOpen,
          setBrowserWatchOpen, keyHelpOpenRef, modalOpenRef } = dialogs;
  // Usage reports (#1853): whether they are on, and the page's own errors,
  // forwarded while they are: use-reports.ts.
  const reports = useReports();
  // The Browser Watch badge — what it counts, the slow poll behind it, and when
  // the reader last looked — lives in use-browser-watch-badge.ts.
  const watchBadge = useBrowserWatchBadge();
  const { watchOn, watchUnseen } = watchBadge;
  // The trackers this deck is connected to (#2178): one rail button per kind
  // with a connection, which opens that kind's large modal. The list is the
  // one Settings › Integrations edits, so a connection added there puts the
  // button up at once and the last one removed takes it away. A kind this deck
  // does not offer has no button, no key and no modal, connected or not: its
  // connections wait in Settings, where Disconnect removes them.
  const integrations = useIntegrations();
  const [integrationOpen, setIntegrationOpen] = useState<IntegrationKind | null>(null);
  const [devicesOpen, setDevicesOpen] = useState(false);
  // The device the Devices dialog opens on, from a device's group in the
  // Sessions list, and whether on its new-session form.
  const [devicesTarget, setDevicesTarget] = useState<DevicesTarget | null>(null);
  const [deviceWorkspace, setDeviceWorkspace] = useState<DeviceWorkspaceSubject | null>(null);
  const closeDevices = useCallback(() => setDevicesOpen(false), []);
  const openDevicesOn = useCallback((target?: DevicesTarget) => {
    setDevicesTarget(target ?? null);
    setDevicesOpen(true);
  }, []);
  const [exploreIntegrationsOpen, setExploreIntegrationsOpen] = useState(false);
  const closeExploreIntegrations = useCallback(() => setExploreIntegrationsOpen(false), []);
  const connectIntegration = (kind: IntegrationKind) => {
    requestIntegrationAdd(kind);
    openSettings("integrations");
  };
  const manageIntegration = (connectionId?: string) => {
    if (connectionId) requestIntegrationFocus(connectionId);
    openSettings("integrations");
  };
  const closeIntegration = useCallback(() => setIntegrationOpen(null), []);
  const connectedKinds = integrationDefs().filter(p => kindOpenable(integrations, p.kind));
  const openIntegrationRef = useMirroredRef((kind: string) => {
    const def = connectedKinds.find(p => p.kind === kind);
    if (def) openTracker(def.kind);
  });
  // A tracker's door, I, Explore and Quick open: its modal here, or, while the
  // panel is in a window of its own, that window brought forward (one place
  // at a time, as a terminal moved out is). panelWindows is further down.
  const openTracker = (kind: IntegrationKind) => {
    if (panelWindows.isOut(kind)) panelWindows.focus(kind);
    else setIntegrationOpen(kind);
  };
  const reconnectIntegration = useCallback((connId: string) => {
    requestIntegrationFocus(connId);
    openSettings("integrations");
  }, [openSettings]);
  // The modal's chunk, fetched the moment a rail control is up, so the first
  // press opens it at once; a deck with none to show never fetches it.
  const integrationShown = connectedKinds.length > 0;
  useEffect(() => { if (integrationShown) preloadIntegrationModal(); }, [integrationShown]);

  // A LAN pairing request waiting on this deck — the poll that finds one, and
  // the one answer at a time the dialog over the canvas gives — lives in
  // use-lan-pair-requests.ts.
  const lanPairs = useLanPairRequests();

  /** Bumped on each group-drag move so snapshotToFlow recomputes immediately
   *  (reads the freshly-pinned positions) rather than waiting for the 250ms
   *  tick. A plain counter — value is irrelevant, only the change matters. */
  const [dragTick, setDragTick] = useState(0);

  // The tool filter: which categories are on the board and which ones somebody
  // muted — in use-category-filter-bar.ts. Its control is the last group of
  // the canvas bar's ⋯ menu (CanvasControls.tsx).
  const { presentCats, hiddenCats, toggleCat } = useCategoryFilterBar(stateRef);

  /**
   * Live positions of whatever is being dragged, applied over the rendered
   * array. Held in a ref and paired with a counter: the values change on every
   * pointer move, and putting them in state would deep-compare a Map on each
   * one for no benefit.
   */
  const dragPatchRef = useRef<Map<string, { x: number; y: number }> | null>(null);
  const [dragMoveTick, setDragMoveTick] = useState(0);

  // The board's sweeps and the one-shot exit deadline — use-board-tick.ts. No
  // clock ticks the deck: `now` is the time of this render.
  // The sessions this window's Workspace tabs hold, which the sweeps keep: the
  // stage is made further down, and sets this there.
  const tabsHeldRef = useRef<() => Iterable<string>>(() => []);
  const now = useBoardTick({ stateRef, rerender, pruneSelectionToBoard, setContextFor, setSummaryFor, tabsHeld: tabsHeldRef });

  // Continue for turns that stopped on a login or a usage limit (#2193): asks
  // the server while a card is stopped, for the store the cards and the
  // detail panel read (use-stop-continue.ts).
  useStopContinueFeed({ stateRef, enabled: providers.claude });

  // What the providers' status pages report (#1311): use-provider-status.ts
  // asks, provider-status.ts decides which lines are an incident. Read against
  // the board's clock, so an answer the page is still holding expires on
  // screen even while the deck itself has stopped answering.
  const providerStatus = useProviderStatus(providers.claude || providers.codex);
  // A slow beat while a report holds an incident, so it goes stale and expires
  // on screen (minutes, not seconds); no beat at all when there is none.
  const incidentClock = useNowWhen(providerStatus?.ok === true && Array.isArray(providerStatus.providers) && providerStatus.providers.some(p => p.state !== "operational" && p.state !== "unknown"), 10_000);
  const incidents = incidentsOf(providerStatus, incidentClock);

  // An account the deck signed in whose login has stopped working, asked about
  // over the canvas (#1893) — from the rosters the accounts panel reads, one
  // read when the deck opens, and what the pairing poll above knows about Local
  // network: use-account-attention.ts. Claude-only, like the panel itself.
  const lanClock = useNowWhen(providers.claude && lanPairs.lanStatus?.enabled === true, 15_000);
  const attention = useAccountAttention({ enabled: providers.claude, lanStatus: lanPairs.lanStatus, now: lanClock });

  // Restarting the deck: the auto-update switch, the press behind the banner's
  // Restart, the idle stretch an automatic one waits for, and what the banner
  // says about it — in use-auto-restart.ts.
  const restart = useAutoRestart({ stateRef, version, notice, noticeOpen, upgradeFailure, paused: pause.paused });
  const { askRestart, loadAutoRestartPrefs } = restart;

  // The deck's look — the theme, the pixel character, and the canvas palette
  // read from the theme's tokens — with the effects that keep the DOM, storage
  // and the window's title bar in step, in use-appearance.ts.
  const appearance = useAppearance();
  const { setTheme, palette } = appearance;
  // Claude FM's configuration — volume, mute, which station, the stations
  // somebody added, and which of them are not answering — with its storage, in
  // use-claude-fm.ts. Stations and the selection change only through its named
  // operations, which keep the two consistent.
  const fm = useClaudeFm();

  // The camera's primitives — the one door every viewport the deck sets goes
  // through, the fit every structural change runs, and the bookkeeping that
  // lets a move tell it has been superseded: see use-camera.ts.
  const camera = useCamera();
  const { applyViewport, moveCamera, fitLeft, cameraEpochRef, lastFitTimeRef } = camera;

  // The board's arrangement — the stored positions and pins it was restored
  // from, the placeholders, the layout signature, the epoch R and the reframe
  // move, and the frame it was packed for — and R itself, in use-board-layout.ts.
  const layout = useBoardLayout(camera);
  const { pinnedRef, positionsRef, lastLayoutSigRef, handleRelayout, rearrangeUndo } = layout;

  /** The card the last focus or selection brought into view, and when — so a
   *  re-pack that lands just after it (the reframe effect below) can frame it
   *  again where it went, the same way. */
  const lastFocusRef = useRef<LastFocus | null>(null);
  /** That jump made again (use-agent-focus.ts), for an effect declared above it. */
  const focusAgentRef = useRef<(id: string) => void>(() => {});


  /** The same boundary as a flag, for the layout: positions restored from
   *  storage are only pruned against the agents once all of them are back. */
  const historyReplayed = liveSince !== null;


  const lastInteractRef = useRef(0);
  const markInteract = useCallback(() => { lastInteractRef.current = Date.now(); }, []);
  // How big the canvas is, measured once by one observer and kept two ways:
  // quantised for the layout, whole for the drift watchdog below. See
  // use-canvas-size.ts.
  // Held while the left column moves, so the board is re-packed once, after.
  const { canvasRef, canvasSize, paneSizeRef, remeasureCanvas } = useCanvasSize(columnSettleRef);
  // Fit all and the recenter button turn the auto-fit back on with a fit of
  // the whole board, below the auto-fit's floor where it takes that.
  const autoFit = useAutoFitSwitch(camera.fitAll);
  const { autoFitDisabledRef, disableAutoFit } = autoFit;

  // True for the length of a drag gesture. A ref as well as state: the
  // measurement effect below reads it without wanting to re-run when it
  // changes, and the layout memo needs the state to recompute.
  const draggingRef = useRef(false);

  // Every card's size, from React Flow's store and from the DOM, with the two
  // counters the layout keys off: see use-node-measurements.ts.
  const { measuredRef, measuredVersionRef, sizeVersion, domSizeVersion } = useNodeMeasurements(draggingRef, stateRef);

  // What Remove node has taken off the board, the way back, and the sentence
  // that says so — use-removals.ts.
  const { removedNodes, removedAgentIds, removeNode, removeSelectedNode, removalNotice,
          hideSessions, bringBack, bringBackAll, forgetRemovals }
    = useRemovals({ stateRef, pinnedRef, positionsRef, returningRef: layout.returningRef, canvasRef, clearSelection, primarySelectedId });
  // What the layout keys off: the visible, not-removed agents and their
  // parents, plus the two size versions — use-board-graph.ts.
  const layoutSig = useLayoutSig({ stateRef, now, removedAgentIds, sizeVersion, domSizeVersion });

  // Stored whenever the arrangement's signature moves — use-board-layout.ts.
  const { saveSoon } = useLayoutAutosave(layoutSig, layout);

  // The two things that bring the board back into view on their own — a
  // layout that changed shape, and a board that drifted off the pane — both
  // stand down while the user has the wheel: use-auto-fit.ts.
  const { fitSoon } = useAutoFit({
    layoutSig, rf, stateRef, measuredRef, pinnedRef, positionsRef, paneSizeRef, lastInteractRef,
    autoFitDisabledRef, lastFitTimeRef, fitLeft,
  });

  // Sizes only mean something once the cards have all mounted and measured —
  // use-node-measurements.ts.
  const settled = useSettled();
  const { bubbling, endBubble, onBubble } = useBubbleAnimation();
  // True for the length of any drag gesture. React Flow marks the node under
  // the cursor with .dragging, and the stylesheet drops its transition — but
  // dragging a SESSION moves its member cards through state rather than
  // through the gesture, so they keep the transition and trail the cursor by
  // its full duration. That is the "dragging isn't smooth" everyone notices
  // and nobody can point at. A flag on the pane covers every node a gesture
  // can move, whichever way it moves them.
  const [dragging, setDragging] = useState(false);
  const trash = useDragTrash();
  const { beginTrashDrag, trackTrashDrag, endTrashDrag } = trash;
  const zoom = useZoomLod({ stateRef, measuredRef, measuredVersionRef, canvasRef });
  const { lodRef, applyZoom } = zoom;
  // The viewport: the one restored from storage, the one stored on every move,
  // and whether a move was the user's or the deck's — use-canvas-viewport.ts.
  // A pan or a zoom by hand: auto-fit stands down, and a Fit all stops holding.
  const { releaseFitAll } = camera;
  const tookWheel = useCallback(() => { disableAutoFit(); releaseFitAll(); }, [disableAutoFit, releaseFitAll]);
  // Where each zoom holds still, for the switch to and from the packed board.
  const zoomFocusRef = useRef<ZoomFocus | null>(null);
  const viewport = useCanvasViewport({
    applyViewport, takeOver: camera.takeOver, lastFitTimeRef, cameraEpochRef, disableAutoFit: tookWheel, markInteract, canvasRef, applyZoom,
    zoomFocusRef,
  });

  // The selected agent. Declared this high because the rail measurement below
  // has to know whether the detail panel is MOUNTED, and `detailOpen && selected`
  // is what mounts it — see the `<DetailAside>` near the end of this file
  // (components/DetailAside.tsx). Nothing between here and there reassigns `stateRef.current`
  // during render (the two writes are inside a replay effect and the SSE
  // handler), so reading it here is the same read it was 150 lines further on.
  const selected = primarySelectedId ? stateRef.current.agents.get(primarySelectedId) : null;
  // THE INSPECTOR ON NOTHING (the owner's call, 2026-11-18). The door, or D,
  // with nothing selected and no session to pick (a first run's empty board)
  // drew nothing at all, and a new user pressed it again. It opens the
  // Inspector on one line saying what to do instead (Inspector.tsx,
  // EmptyInspector), until the door, D or Escape closes it or a session is
  // chosen. Set with the panel's own open flag, so every way that closes the
  // panel closes it too. Workspace's column draws the same Inspector by itself
  // whenever no session is in focus, and never sets it.
  const [inspectingNothing, setInspectingNothing] = useState(false);
  /** Whether `.detail` is in the DOM, which is what the sheet keys the rail's
   *  horizontal position off: `--rail-r` is 368px with it and 8px without
   *  (`.app:not(:has(.detail))`), and `.usage-panel` takes the same 360px step.
   *  Not `detailOpen` on its own — the panel is `detailOpen && selected`, so a
   *  deck with the panel enabled and nothing selected is 360px out. Nor while
   *  the right column is folded (one-side-column.ts): `detailWanted` is the
   *  panel the reader has open, folded or not. With nothing selected it is
   *  the Inspector on nothing, asked for by the door or D. */
  const detailWanted = detailOpen && (selected != null || inspectingNothing);
  const detailShown = detailWanted && !sideFold.right;
  const lastSelected = useRef(selected);
  if (selected) lastSelected.current = selected;
  // Where keyboard focus goes when a panel's own × or ‹ takes it away with the
  // panel: the topbar button that opens it, or the card the detail panel was
  // about — use-panel-return.ts.
  const panelReturn = usePanelReturn({
    sessionListShown: sessionListDrawn, usageShown: isMounted(usagePhase), machineShown: isMounted(machinePhase),
    // One rail button for both sides where Claude Code is; Codex's own only where it is all there is.
    accountsShown: accountsDrawn && providers.claude, codexShown: accountsDrawn && !providers.claude, detailShown, primarySelectedId, canvasRef,
  });

  // The Inspector open folds the open floating panels to their header, and
  // closing it gives them back (inspector-fold.ts). Workspace keeps its own.
  // Read from the open flags, not the screen: a right column folded and
  // brought back comes back with its panels as they were.
  const inspectorFold = useInspectorFold(!phone && detailWanted, { usage: usagePanelOpen, machine: machinePanelOpen });

  // What the floating panels cover of the canvas, and the frame the layout and
  // every fit pack the board for: see use-layout-frame.ts.
  const { railInsetRef, availableWidth, availableHeight } =
    useLayoutFrame({ canvasRef, canvasSize, machinePhase, usagePhase, usagePanelOpen, detailShown, folds: inspectorFold.folds });

  // A layout pass moved the cards with the signature unmoved (the first flow,
  // a push, a restored board's hold lifting): the camera frames the board
  // again and the stored board becomes the moved one.
  const boardMoved = useCallback(() => { fitSoon(); saveSoon(); }, [fitSoon, saveSoon]);
  // Which agents are drawn and which are spotlit, and the arrays React Flow is
  // handed, a drag in flight patched over them — use-board-graph.ts.
  const graph = useBoardGraph({
    stateRef, now, availableWidth, availableHeight, layout, measuredRef, onBubble, settled, dragging,
    layoutSig, selectedIds, openContext, historyReplayed, removedNodes, removedAgentIds,
    dragTick, dragPatchRef, dragMoveTick, onMoved: boardMoved,
    // Below the full card the faces draw the board packed (packed-board.ts).
    packed: zoom.lod !== "detail",
  });
  const { nodes, edges } = graph;
  // The fit reads the board's own places, not the packed ones (use-camera.ts).
  camera.boardRef.current = nodes;
  // Crossing to or from the packed board keeps the card the reader is zooming
  // at where it is — use-repack-anchor.ts.
  useRepackAnchor({
    packed: zoom.lod !== "detail", nodes, squeeze: graph.squeeze, focusRef: zoomFocusRef, canvasRef,
    getViewport: camera.currentViewport, panBy: camera.panBy,
  });
  // A card has just left: its neighbours close the gap after a hold (canvas-motion.css).
  const closing = useClosingGap(graph.visibleAgentIds);

  // Frame the board again when the canvas changes size, moving no card —
  // use-reframe.ts.
  const primarySelectedIdRef = useMirroredRef(primarySelectedId);
  useReframe({
    settled, dragging, availableWidth, availableHeight, layout, camera, lastFocusRef, focusAgentRef, autoFitDisabledRef,
  });

  // `selected` is declared with the rail measurement further up this file,
  // which needs to know whether the detail panel is mounted.

  // Clear, the confirmation it waits on, and the one door to it — use-clear-flow.ts.
  const clearFlow = useClearFlow({
    stateRef, pinnedRef, measuredRef, positionsRef, lastLayoutSigRef, forgetRemovals, clearSelection, rerender, modalOpenRef,
  });
  const { requestClear } = clearFlow;

  // The three handlers of a drag on the canvas — a card, or a whole session
  // by its box — and what they leave behind: see use-node-drag.ts.
  const drag = useNodeDrag({
    nodes, shown: graph.shown, squeeze: graph.squeeze, stateRef, pinnedRef, positionsRef, draggingRef, dragPatchRef,
    setDragging, setDragMoveTick, setDragTick, endBubble, markInteract, disableAutoFit,
    beginTrashDrag, trackTrashDrag, endTrashDrag, removeNode, dismissUndo: rearrangeUndo.dismiss,
  });

  // Same anchoring as relayout — F and the fit button land where it does,
  // the whole board, as Fit all does.
  const handleFit = camera.fitAll;

  // `nodes` is rebuilt by the snapshotToFlow memo on every 250ms tick, so a
  // callback that closes over it is a new function four times a second — and
  // the keydown effect below, which lists that callback in its deps, would
  // unsubscribe and resubscribe the window listener at the same rate. Read
  // both the node array and the current selection through refs (the pattern
  // stateRef already uses) so stepAgent is created once and the listener is
  // registered once. Assigned during render so a keystroke in the same commit
  // sees the array that was just drawn.
  const nodesRef = useMirroredRef(nodes);
  // And the board as drawn (packed below the full card), where a selection
  // is brought into view at the zoom the reader is at.
  const shownRef = useMirroredRef(graph.shown);

  // Bringing a card and its session into view, and stepping between cards —
  // use-agent-focus.ts.
  // Where the last jump to a session landed, for the rail: its row scrolls into
  // view and says "here" once. Every jump — N, W, a notification, ⌘K, a
  // cluster's name — comes through focusSession (use-agent-focus.ts) or, once
  // the stage follows the session instead, through openSession below. The
  // nonce makes the same session twice two jumps.
  const [landed, setLanded] = useState<{ id: string; nonce: number } | null>(null);
  const markLanded = useCallback((sessionId: string) => setLanded(prev => ({ id: sessionId, nonce: (prev?.nonce ?? 0) + 1 })), []);
  const { focusAgent, revealAgent, stepAgent, focusSession } = useAgentFocus({
    canvasRef, stateRef, measuredRef, nodesRef, shownRef, lodRef, railInsetRef, moveCamera,
    currentViewport: camera.currentViewport, disableAutoFit,
    lastFocusRef, focusAgentRef, selectAgent, primarySelectedIdRef, onLand: markLanded,
  });

  // The terminal stage, behind its switch in Settings: a session's live terminal on
  // the right of the canvas, the board gathered into a navigator on its left,
  // and every way in and out of it — use-stage.ts. With the flag off it is
  // inert: every entry point below answers "not mine".
  // Board or Workspace, as the browser remembered it (use-view.ts). Whether the
  // layout follows it is the stage hook's: it holds the gate (use-stage.ts).
  const viewState = useView();
  // The stage and the detail panel evict each other by the reader's own flags,
  // so a folded right column changes nothing between them.
  const stage = useStage({
    stateRef, canvasRef, detailOpen, detailShown: detailWanted, setDetailOpen, primarySelectedIdRef, selectAgent,
    view: viewState.stored, phone, clearSelection, ready: historyReplayed,
  });
  const inWorkspace = stage.workspace;
  // The board held under Workspace (BoardHold, board-hidden.ts) did not take
  // the new shapes it was given while hidden, so the fits they asked for framed
  // the old one. On its way back, a board whose shape changed meanwhile is
  // fitted once, on the same trailing timer as any other fit, and only while
  // auto-fit is on.
  const layoutSigNow = useMirroredRef(layoutSig);
  const hiddenSigRef = useRef<string | null>(null);
  useEffect(() => {
    if (inWorkspace) {
      if (hiddenSigRef.current === null) hiddenSigRef.current = layoutSigNow.current;
      return;
    }
    const was = hiddenSigRef.current;
    hiddenSigRef.current = null;
    if (was !== null && was !== layoutSigNow.current) fitSoon();
  }, [inWorkspace, fitSoon, layoutSigNow]);

  tabsHeldRef.current = stage.heldSessions;
  // This window's panes moving to and from windows of their own (use-windows.ts).
  // Back from a detached window puts Workspace in front, which switchView does
  // further down: reached through a ref, set there.
  const showWorkspaceRef = useRef<() => void>(() => {});
  const windows = useWindows({ stage, stateRef, phone, showWorkspace: () => showWorkspaceRef.current() });
  // A tracker's panel in a window of its own, for a second monitor
  // (use-panel-windows.ts): Back from it opens the modal here, and what it
  // asks (Start session on a row, Reconnect) reaches the handlers further
  // down, through a ref set there.
  const panelAsksRef = useRef<(ask: PanelAsk) => void>(() => {});
  const panelWindows = usePanelWindows({
    enabled: !phone,
    canStart: stage.enabled && stage.supported !== false && !stage.chunkFailed,
    openHere: kind => { const def = connectedKinds.find(p => p.kind === kind); if (def) setIntegrationOpen(def.kind); },
    onAsk: ask => panelAsksRef.current(ask),
  });
  // A panel that has moved out is not also the modal here.
  useEffect(() => {
    if (integrationOpen && panelWindows.out.has(integrationOpen)) setIntegrationOpen(null);
  }, [integrationOpen, panelWindows.out]);
  const detachRef = useMirroredRef<(() => void) | null>(!phone && inWorkspace && stage.enabled ? windows.detachFocused : null);
  // Workspace in use, and two or more sessions side by side in it: features
  // the usage reports name (feature-use.ts). Only once the Command Panel's
  // gate has answered, so a view the browser remembers from before it was
  // switched off says nothing while the prefs are read.
  useFeatureUse("workspace", inWorkspace && stage.workspaceOffered);
  useFeatureUse("workspace-split", inWorkspace && stage.workspaceOffered && paneCount(stage.split) > 1);
  // Zoom's fold and unfold: the panels slide, the grid follows at the end
  // (use-zoom-phase.ts).
  const zoomPhase = useZoomPhase(inWorkspace && stage.expanded);
  // Workspace puts the Sessions list in the left column when it is entered at
  // 1100px and wider, and gives the column back on leaving (use-left-column.ts).
  const wideWindow = !useMediaQuery(WORKSPACE_LIST_SHEET_QUERY);
  useWorkspaceColumn({ active: inWorkspace && stage.enabled, wide: wideWindow, column: leftColumn });
  // The Inspector is a column in Workspace down to 1320px, and the detail sheet
  // (D, the ribbon) under it: workspace.css says why.
  const inspectorColumn = !useMediaQuery(INSPECTOR_SHEET_QUERY);
  // From 1100 to 1319 Workspace's Inspector is a sheet over the pane that starts
  // folded: its door on the right stripe (rail-items.tsx) is what the reader sees.
  const inspectorSheet = inspectorIsSheet({ workspace: inWorkspace && stage.enabled, wide: wideWindow, column: inspectorColumn });
  // On a phone the Inspector is a sheet, and leaves down the bottom edge as the
  // other three do: its element is held for the slide, the flag already
  // dropped. Workspace's sheet leaves the way it came, off the right edge, on
  // the panels' fold timing; by a key or under reduced motion it goes at once.
  // Never held otherwise, where it goes at once as it did.
  const sheetExitMs = inspectorSheet && !reducedMotion && !lastInputWasKey() ? tokenMs("--dur-stage-out") : 0;
  const detailPhase = usePanelPresence(detailShown, phone ? railExitMs : sheetExitMs);
  const detailLeaving = (phone || sheetExitMs > 0) && isLeaving(detailShown, detailPhase);
  // What the Inspector is about while it shows and while it leaves: a session,
  // or nothing, the one line. Never a second empty Inspector beside
  // Workspace's column, which draws its own.
  const lastNothing = useRef(false);
  if (detailShown) lastNothing.current = selected == null;
  const nothingOnScreen = !(inWorkspace && inspectorColumn) && (detailShown ? selected == null : detailLeaving && lastNothing.current);
  const detailOnScreen = detailShown ? selected : detailLeaving && !lastNothing.current ? lastSelected.current : null;
  // The Board's stored Inspector choice is not the sheet width's: entering
  // Workspace here, or narrowing into this range, folds it in memory alone
  // (use-right-panels.ts, the same hold the panels use).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { if (inspectorSheet) holdRight.detail(); }, [inspectorSheet]);
  // The Inspector's Fold folds the Inspector alone, at any width: the list and
  // the pane stay (folding both is Zoom's). D, or choosing a session to
  // inspect, opens it again; the grid drops its track while it is folded.
  const [inspectorFolded, setInspectorFolded] = useState(false);
  // An open unfolds it, not the flag as it stands: a load that lands in
  // Workspace holds the Board's open flag shut below, and the flag it had
  // before the hold must not unfold the column after it.
  const detailWasOpen = useRef(detailOpen);
  useEffect(() => {
    if (detailOpen && !detailWasOpen.current) setInspectorFolded(false);
    detailWasOpen.current = detailOpen;
  }, [detailOpen]);
  // Workspace opens on the pane: entering closes the Inspector, at every
  // width, and an entry on a new terminal unfolds the column with it; an entry
  // back to a pane that was open finds it as it was left. A session chosen
  // once Workspace is up leaves the Inspector as the reader has it. Leaving
  // gives the Board the one it had (use-workspace-inspector.ts).
  const paneUp = inWorkspace && stageClaimsKeys(stage.shell.phase);
  useWorkspaceInspector({
    active: inWorkspace, detailOpen,
    fold: () => setInspectorFolded(true), hold: holdRight.detail, restore: setDetailStored,
    pane: paneUp ? targetSession(stage.shell.target) : undefined,
    unfold: () => setInspectorFolded(false),
    folded: inspectorFolded, panes: paneUp ? paneSessions(stage.split, stage.shell.target) : undefined,
  });
  // The stripes are icons while Workspace is up (stripe-words.ts), in the
  // commit that draws it.
  useLayoutEffect(() => { setStripeWorkspace(inWorkspace); }, [inWorkspace]);
  const foldInspector = useCallback(() => {
    setInspectorFolded(true);
    setDetailOpen(false);
    // The keyboard goes to the pane, never the page; failing that, to the
    // Inspector's door (fold-focus.ts).
    requestAnimationFrame(() => { focusAfterFold(document); });
  }, [setDetailOpen]);
  // The sheet closed some way that is not Fold (D, a deselect) with the keys
  // still in it, or on nothing: the same hand-off.
  const sheetWasShown = useRef(false);
  useEffect(() => {
    const was = sheetWasShown.current;
    sheetWasShown.current = inspectorSheet && detailShown;
    if (!was || sheetWasShown.current || !inspectorSheet) return;
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!at || at === document.body || at.closest(".detail")) focusAfterFold(document);
    });
  }, [inspectorSheet, detailShown]);
  // The Inspector's door on the right stripe (rail-items.tsx). It reads Open
  // while the Inspector shows: the column in Workspace from 1320 (until it is
  // folded), the sheet from 1100 to 1319, or the detail panel on the Board and
  // under 1100. Never under Zoom, which folds the panels away.
  const zoomed = inWorkspace && (zoomPhase !== undefined || stage.expanded);
  const inspectorOpen = inspectorDoorOpen({
    workspace: inWorkspace, column: inspectorColumn, folded: inspectorFolded, shown: detailShown, zoomed,
  });
  // No session to pick: the Inspector on its one line. Through the panel's own
  // setter, which brings a folded right column back as any open does.
  const inspectNothing = useCallback(() => { setInspectingNothing(true); setDetailOpen(true); }, [setDetailOpen]);
  // Escape clears the selection, which takes a session's Inspector away; the
  // Inspector on nothing goes on the same press.
  const clearInspection = useCallback(() => { clearSelection(); setInspectingNothing(false); }, [clearSelection]);
  // The line is done once the panel closes or a session is chosen, so a later
  // open (leaving Workspace gives the Board its own back) never brings it back
  // unasked. Workspace's column draws the line by itself.
  useEffect(() => {
    if (!detailOpen || primarySelectedId || (inWorkspace && inspectorColumn)) setInspectingNothing(false);
  }, [detailOpen, primarySelectedId, inWorkspace, inspectorColumn]);
  const showInspector = useCallback(() => {
    setInspectorFolded(false);
    if (primarySelectedIdRef.current) setDetailOpen(true);
    // The column, unfolded, draws the line by itself; the sheet needs it asked for.
    else if (!pickSessionForInspector(stateRef.current, focusSession, stepAgent) && inspectorSheet) inspectNothing();
    // The door is not what the keys are for once the Inspector is drawn: they go into it.
    requestAnimationFrame(() => { document.querySelector<HTMLElement>(".detail .insp-tab[aria-selected=\"true\"]")?.focus(); });
  }, [setDetailOpen, primarySelectedIdRef, stateRef, focusSession, stepAgent, inspectorSheet, inspectNothing]);
  // In Workspace the door folds and unfolds the column or the sheet; on the
  // Board and under 1100 it is exactly D (inspector-corner.ts says which), and
  // with nothing to pick it opens the Inspector on its line, and closes it.
  const toggleInspector = useCallback(() => {
    const press = inspectorDoorPress({ workspace: inWorkspace, column: inspectorColumn, sheet: inspectorSheet, open: inspectorOpen });
    if (press === "fold") foldInspector();
    else if (press === "show") showInspector();
    else if (primarySelectedIdRef.current) setDetailOpen(o => !o);
    else if (inspectorOpen) setInspectingNothing(false);
    else if (!pickSessionForInspector(stateRef.current, focusSession, stepAgent)) inspectNothing();
  }, [inWorkspace, inspectorColumn, inspectorSheet, inspectorOpen, foldInspector, showInspector, setDetailOpen, primarySelectedIdRef, stateRef, focusSession, stepAgent, inspectNothing]);
  // D with nothing selected and no session to pick presses the door
  // (use-deck-shortcuts.ts).
  const inspectorDoorRef = useMirroredRef<(() => void) | null>(toggleInspector);
  const sheetFoldRef = useMirroredRef<(() => void) | null>(inspectorSheet && detailShown ? foldInspector : null);
  // Usage and Machine dock in a side column in Workspace, beside the pane, and
  // sit in the right column on the Board (side-column.ts). One open flag each for
  // both views, so a panel open on one side of the switch is open on the other.
  const onePart = useMediaQuery(ONE_PART_QUERY);
  const side = useSideColumn({
    workspace: inWorkspace && !phone,
    open: { usage: usagePanelOpen, machine: machinePanelOpen },
    mounted: { usage: isMounted(usagePhase), machine: isMounted(machinePhase) },
    narrow: onePart,
  });
  // On the Board each panel's dock carries the Inspector's fold: a folded panel
  // is one row at the top of the right column, above the Inspector
  // (inspector-fold.ts, panel-place.css); opened there, it folds back to that
  // row. Workspace's column and a phone's sheets are left as they are.
  const refold = (k: SidePanel) => (inspectorFold.on ? () => inspectorFold.fold(k) : undefined);
  const docks = {
    usage: withInspectorFold(side.dock.usage, inspectorFold.folds.usage, () => inspectorFold.unfold("usage"), refold("usage")),
    machine: withInspectorFold(side.dock.machine, inspectorFold.folds.machine, () => inspectorFold.unfold("machine"), refold("machine")),
  };
  // UNDER 1320 THE COLUMN TAKES THE INSPECTOR'S PLACE: an Inspector sheet up
  // when the column arrives is held, and given back when the column goes (both
  // parts closed or popped out). One opened while the column is up comes in
  // over it, as the sheet always does.
  const sideTookInspector = useRef(false);
  useLayoutEffect(() => {
    if (!inWorkspace || inspectorColumn) { sideTookInspector.current = false; return; }
    if (side.on && detailShown) {
      sideTookInspector.current = true;
      holdRight.detail();
    } else if (!side.on && sideTookInspector.current) {
      sideTookInspector.current = false;
      if (primarySelectedIdRef.current) setDetailOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side.on, inWorkspace, inspectorColumn]);
  // A click on the switch crossfades the two views on Fast; a key switches in
  // one frame (view-switch.ts). The Board's canvas is held at its box while
  // Workspace is up, so it neither narrows nor re-fits on the way in or out.
  const appRef = useRef<HTMLDivElement>(null);
  // Workspace ended some way other than the switch (a phone-sized window, the
  // Command Panel turned off): the canvas goes back to the grid.
  useEffect(() => { if (!inWorkspace) unpinBoard(appRef.current); }, [inWorkspace]);
  const { leaveWorkspace, openInPane } = stage;
  const switchView = useCallback((next: View, how: "pointer" | "key", sessionId?: string, keys = true) => {
    // A detached window is Workspace and nothing else (window-role.ts).
    if (isDetachedWindow()) return;
    runSwitch(how, () => {
      if (next === "workspace") {
        if (!workspaceRef.current) pinBoard(appRef.current, canvasRef.current);
        // A card clicked on the Board: its pane takes the keys, as the stage's
        // click did (use-stage.ts onNodeClick). Left on the deck, the first
        // letters meant for the agent fired the deck's shortcuts instead.
        // An alert's Open in Chat leaves them: the keys would bring Term.
        if (sessionId) setDeviceWorkspace(null);
        if (sessionId) {
          openInPane(sessionId, { focusPane: keys });
          markLanded(sessionId);
        }
      } else {
        // Leaving takes the stage down in this same update, with no morph.
        unpinBoard(appRef.current);
        setDeviceWorkspace(null);
        leaveWorkspace();
      }
      viewState.set(next);
    });
  }, [leaveWorkspace, openInPane, markLanded, viewState.set]);
  const switchViewRef = useMirroredRef(switchView);
  const workspaceRef = useMirroredRef(inWorkspace);
  // Ctrl + backtick: read through a ref by the one key listener (use-deck-shortcuts.ts).
  const toggleView = useCallback(
    () => switchViewRef.current(workspaceRef.current ? "board" : "workspace", "key"),
    [switchViewRef, workspaceRef],
  );
  const viewShortcutRef = useMirroredRef({ available: stage.workspaceOffered, toggle: toggleView });
  showWorkspaceRef.current = () => {
    if (!workspaceRef.current) switchView("workspace", "key");
    requestAnimationFrame(() => stage.focusPane());
  };
  // What you have open is what you have seen: the rail's Done · unseen group
  // keeps only turns that ended while nobody was looking (session-seen.ts).
  // After a /clear the tab on the stage keeps the id it was opened on while
  // the pane draws the session its terminal went on as (cleared-session.ts):
  // that one is on screen, and its turns are seen as they end. The tab's own
  // session stays watched too: it ended in that same terminal, at the /clear
  // typed there, not while nobody was looking, and it has no turn to come.
  const stageTab = stage.enabled && stage.shell.phase !== "closed" ? targetSession(stage.shell.target) : null;
  const stageDraws = stageTab === null ? null : terminalSessionId(stateRef.current.agents, stageTab);
  useMarkSeen(stateRef, [...selectedIds, stageTab, stageDraws], stateRef.current.revision);
  // The same sessions, for the rail's row model: they are seen the moment a turn
  // ends under them, not on the effect after, so they never pass through Done · unseen.
  const watchingSessions = sessionsOf(stateRef.current, [...selectedIds, stageTab, stageDraws]);
  // Each pane's number, and the active mark, on the row of the session its
  // tab draws: after a /clear, the new conversation's, not the ended one's.
  const openPanes = inWorkspace && stage.enabled && stage.shell.phase !== "closed"
    ? sessionPaneLinks(stage.split, stage.shell.target, stage.arrangement?.order, id => terminalSessionId(stateRef.current.agents, id)) : undefined;
  // The remote session the pane in focus draws, lit in the Sessions list as a
  // local one is: it is never on the board, so the board's selection cannot.
  const focusedTarget = inWorkspace && stage.enabled && stage.shell.phase !== "closed" ? targetSession(stage.shell.target) : null;
  const shellOnStage = stage.shell.phase !== "closed" ? stage.shell.target : null;
  const focusedRemote = focusedTarget && isRemoteRowId(focusedTarget) ? focusedTarget : null;
  // Finished sessions taking themselves off the board after the delay picked
  // in Settings › General — use-hide-finished.ts. After the stage, whose
  // session is kept as the selected card's is.
  useHideFinished({
    stateRef, removedNodes, hideSessions, ready: historyReplayed,
    keepSessionId: primarySelectedId ? stateRef.current.agents.get(primarySelectedId)?.sessionId ?? primarySelectedId : null,
    stageSessionId: stage.enabled && stage.shell.phase !== "closed" ? targetSession(stage.shell.target) : null,
  });
  // Usage and Machine as their stripe buttons and their keys reach them: one
  // asked for takes the right of the deck back from the stage, as the detail
  // panel does, and one the stage hides reads as closed — use-stage.ts
  // useRailPanel. The panels themselves, their own ×, the machine panel's
  // slot and the board's frame keep the plain flags.
  const usageAsked = useRailPanel(stage, usagePanelOpen, setUsagePanelOpen);
  const machineAsked = useRailPanel(stage, machinePanelOpen, setMachinePanelOpen);
  // And a folded right column reads as closed, the same way: a press opens.
  const setUsageRail = useMemo(() => foldAwareSet(usageAsked.set, rightFolded, raiseRight), [usageAsked.set, rightFolded, raiseRight]);
  const setMachineRail = useMemo(() => foldAwareSet(machineAsked.set, rightFolded, raiseRight), [machineAsked.set, rightFolded, raiseRight]);
  const usageRail = { shown: usageAsked.shown && !sideFold.right, set: setUsageRail };
  const machineRail = { shown: machineAsked.shown && !sideFold.right, set: setMachineRail };
  // THE BOARD'S RIGHT COLUMN: on a desktop Board, Usage, This machine and the
  // Inspector share one grid column and the canvas ends at its edge, so none
  // of them floats over the board and every fit has the room that is left
  // (panel-place.css). A panel stays in it for its exit fade; one the stage
  // hides is out of it, as the Inspector the stage evicts is.
  const inRightCol = (shown: boolean, phase: PanelPhase) => (shown ? isMounted(phase) : phase === "leaving");
  const rightCol = !phone && !inWorkspace
    && (detailShown || inRightCol(usageRail.shown, usagePhase) || inRightCol(machineRail.shown, machinePhase));
  // Which side columns the reader has open, folded or not, now that the
  // selection and the stage are known: a change runs this render again before
  // it is drawn, with the fold it makes (one-side-column.ts).
  sides.settle({
    left: leftColumnWanted > 0,
    right: !phone && (detailWanted || usageAsked.shown || machineAsked.shown),
    board: !inWorkspace,
  });

  const openBoardNode = (id: string, el: Element | null) => {
    if (!stage.workspaceOffered) return stage.onNodeClick(id, el);
    switchView("workspace", "pointer", terminalSessionId(stateRef.current.agents, id));
    return true;
  };

  // What a click, a double-click and a hover on the canvas do — use-canvas-clicks.ts.
  const clicks = useCanvasClicks({
    clearSelection, selectAgent, detailOpen, setDetailOpen, detailShown, focusAgent, revealAgent, draggingRef, lodRef, stage: { onNodeClick: openBoardNode },
  });

  // What the peek reads, made once — use-peek-readers.ts.
  const peek = usePeekReaders({ nodesRef, stateRef, canvasRef, railInsetRef });
  // Delete reaches the removal through a ref for the same reason: the handler
  // below is registered once, and the callback moves with the selection.
  const removeSelectedRef = useMirroredRef(removeSelectedNode);

  /** The blocked session W went to last (#825), so the next press moves on to
   *  the one after it. The waiting button writes it too: the two are one way in. */
  const waitingCursorRef = useRef<string | null>(null);

  // A session list row for a removed session brings it back as it focuses it:
  // selecting a card that is not drawn would open a panel for nothing.
  // With the terminal stage up, a row moves the stage to that session the way
  // picking a conversation does in the Claude app, rather than opening the
  // detail panel that would evict it.
  const { followSession } = stage;
  // Every jump to a session — the list, ⌘K, a notification, the waiting names,
  // N and W — in Workspace puts it on the pane; the board's camera is behind it
  // and has nothing to move. Everywhere else it is the camera's, as it was.
  // A session of another machine (a "remote:" row id, device-groups.ts) is
  // opened on its own device, by the opener set once Workspace's device
  // subject exists below. Never on this machine.
  const openRemoteRef = useRef<((rowId: string) => void) | null>(null);
  const focusSessionOnView = useCallback((sessionId: string) => {
    if (isRemoteRowId(sessionId)) { openRemoteRef.current?.(sessionId); return; }
    if (workspaceRef.current && stage.enabled) { openInPane(sessionId); markLanded(sessionId); return; }
    focusSession(sessionId);
  }, [workspaceRef, stage.enabled, openInPane, markLanded, focusSession]);
  // OPEN, from an alert, a notification or the desktop app: the session in the
  // Workspace pane, in the view it is in or was left in (chat-view-memory.ts),
  // so Term stays Term and Chat stays Chat; a session not remembered opens in
  // the pane's normal view. From the Board the view switches first. Where
  // there is no Workspace (a phone, the Command Panel off) it is the jump
  // every other way in makes.
  const openKeepingView = useCallback((sessionId: string) => {
    if (isRemoteRowId(sessionId)) { openRemoteRef.current?.(sessionId); return; }
    if (removedAgentIds.has(sessionId)) bringBack([sessionId]);
    if (!stage.enabled || !stage.workspaceOffered || phone) { focusSessionOnView(sessionId); return; }
    const fromStack = typeof document !== "undefined" && !!document.activeElement?.closest?.(".ca-stack");
    if (workspaceRef.current) { openInPane(sessionId, { fromView: workingView() }); markLanded(sessionId); }
    else switchView("workspace", "pointer", sessionId, false);
    // A keyboard press on a card that is about to go lands in the pane, not on <body>.
    if (fromStack) requestAnimationFrame(() => document.getElementById(WORKSPACE_PANE_ID)?.focus({ preventScroll: true }));
  }, [removedAgentIds, bringBack, stage.enabled, stage.workspaceOffered, phone, focusSessionOnView, workspaceRef, openInPane, markLanded, switchView]);
  // OPEN IN CHAT: the same, and the pane on Chat. Only what is labelled so asks for it.
  const openInChat = useCallback((sessionId: string) => {
    if (!isRemoteRowId(sessionId)) requestChatView(sessionId);
    openKeepingView(sessionId);
  }, [openKeepingView]);
  // A connection of its own to a session no pane shows, for one answer chosen
  // on an alert (alert-link.ts).
  // Loaded when the first one is wanted: it carries the terminal's code.
  const openAlertLink = useCallback((sessionId: string) =>
    import("./alert-link").then(m => m.hiddenLinkFor(stateRef.current.agents, sessionId, { palette, windows: stage.windows })),
  [stateRef, palette, stage.windows]);
  // The same for a session on another device: opened through the device's
  // terminal, as a pane opens it (remote-terminal.ts).
  const openRemoteAlertLink = useCallback((sessionId: string, cwd: string) =>
    import("./alert-link").then(m => m.openHiddenLink({ sessionId, provider: "claude", cwd }, { palette, windows: stage.windows })),
  [palette, stage.windows]);
  const openSession = useCallback((sessionId: string) => {
    setDeviceWorkspace(null);
    // In Workspace a row opens that session in the pane, whatever the stage is
    // doing: a pane still on its way, or the empty one. followSession answers
    // only a stage that is up (the Board's rule), which left a click on a row
    // doing nothing in a Workspace whose pane had not opened yet.
    if (workspaceRef.current && stage.enabled) {
      if (removedAgentIds.has(sessionId)) bringBack([sessionId]);
      openInPane(sessionId);
      markLanded(sessionId);
      return;
    }
    if (followSession(sessionId)) {
      markLanded(sessionId);
      if (removedAgentIds.has(sessionId)) bringBack([sessionId]);
      return;
    }
    if (removedAgentIds.has(sessionId)) bringBack([sessionId]);
    focusSession(sessionId);
  }, [removedAgentIds, bringBack, focusSession, followSession, markLanded, workspaceRef, stage.enabled, openInPane]);
  // SHOW ON BOARD, from Chat's ⋯ in a Workspace pane: the Board, and the
  // session's card brought into view and landed on, as any jump to it there
  // does. A removed session comes back first. The jump waits for the switch to
  // be drawn: a pointer's crossfade runs its update a frame or two later.
  const showOnBoard = useCallback((sessionId: string) => {
    if (removedAgentIds.has(sessionId)) bringBack([sessionId]);
    switchView("board", lastInputWasKey() ? "key" : "pointer");
    requestAnimationFrame(() => requestAnimationFrame(() => focusSession(sessionId)));
  }, [removedAgentIds, bringBack, switchView, focusSession]);
  // Enter on a row, in Workspace: the session in the pane, the keys in it.
  const openSessionWithKeys = useCallback((sessionId: string) => {
    if (removedAgentIds.has(sessionId)) bringBack([sessionId]);
    openInPane(sessionId, { focusPane: true });
    setDeviceWorkspace(null);
  }, [removedAgentIds, bringBack, openInPane]);
  // ⇧↵ on a row, in Workspace (internal #102): the session in a pane beside
  // the one in focus, with the keys.
  const openSessionBeside = useCallback((sessionId: string) => {
    if (removedAgentIds.has(sessionId)) bringBack([sessionId]);
    if (isRemoteRowId(sessionId)) keepRemotePane(sessionId);
    stage.openBeside(sessionId);
    setDeviceWorkspace(null);
  }, [removedAgentIds, bringBack, stage.openBeside]);

  // A plain terminal's row in the Sessions list: the Workspace comes up when it
  // is closed, then the terminal's pane takes the keys, or the terminal that has
  // no tab is opened again in one.
  const pickShell = useCallback((key: string, cwd: string) => {
    setDeviceWorkspace(null);
    if (!workspaceRef.current) switchView("workspace", lastInputWasKey() ? "key" : "pointer");
    stage.openShell(key, cwd);
  }, [switchView, stage.openShell]);
  // End terminal from the list stopped a shell: the tab it was open in goes too.
  const closeShellTab = useCallback((key: string) => {
    const at = shellTab(stage.split, key, shellOnStage);
    if (at) stage.closeTab(at.pane, at.target, { keys: false });
  }, [stage.split, stage.closeTab, shellOnStage]);
  // Open, with whose History: this machine's, or a device's from the Devices
  // dialog, read there and resumed there (remote-panes.ts deviceSavedSession).
  const [sessionHistoryOpen, setSessionHistoryOpen] = useState<{ device?: { id: string; name: string } } | null>(null);
  const openSavedSession = (saved: SavedSession) => {
    setDeviceWorkspace(null);
    setSessionHistoryOpen(null);
    if (!workspaceRef.current) switchView("workspace", "key");
    stage.openHistorySession(saved);
  };

  // Which element a POINTER put focus on, so a button the mouse pressed stops
  // swallowing the single-key shortcuts (#851): see use-pointer-focus.ts.
  const pointerFocusRef = usePointerFocus();

  // Quick open (⌘K): one field for every door, session, setting, action and
  // theme — quick-open.ts, drawn by components/QuickOpen.tsx. A chosen row
  // shuts the field and runs in the same render, so what it opens is drawn
  // with nothing left over it.
  const [quickOpenOpen, setQuickOpenOpen] = useState(false);
  // The terminal pane the keyboard focus was in as it opened (focus then moves
  // into the field): its commands lead the list (pane-commands.ts).
  const quickPaneRef = useRef<Element | null>(null);
  const openQuickOpen = useCallback(() => { quickPaneRef.current = paneInFocus(document.activeElement); setQuickOpenOpen(true); }, []);
  const closeQuickOpen = useCallback(() => setQuickOpenOpen(false), []);
  // The plain terminals Quick open lists after the sessions: the ones open in
  // panes and the ones the deck says run on, asked once as the field opens.
  const quickShellsOn = stage.enabled && stage.workspaceOffered && !phone;
  const quickShellOpen = quickShellsOn ? openShells(stage.split, shellOnStage) : [];
  const quickRunning = useRunningShellList(quickOpenOpen && quickShellsOn, quickShellOpen.map(s => s.key).join(","), false);
  const runQuick = useCallback((item: QuickItem) => { setQuickOpenOpen(false); item.run(); }, []);
  // A separate window's short Quick open (CCD-27) picks a session without ever
  // taking a pane from another window: a pane here is focused, a window that
  // holds it is brought forward (the app's own focus message, which raises the
  // window; it has no message that selects a pane inside it), else it opens
  // here, as a pane is added to this Workspace (a full one gets a tab and its note).
  // Read while the field is drawn, so the panes and the registry are current.
  const heldElsewhere = (held: string): string | null => {
    const me = windowId();
    const others = ["main", ...registryIds(readRegistry())].filter(w => w !== me);
    for (const [win, sessions] of heldBy(others)) if (sessions.includes(held)) return win;
    return null;
  };
  const pickInDetachedWindow = (sessionId: string) => {
    const shows = (a: string) => terminalSessionId(stateRef.current.agents, a);
    const held = shows(sessionId);
    pickDetachedSession(sessionId, {
      here: () => paneWith(stage.split, held, shellOnStage, undefined, shows) !== null,
      holder: () => heldElsewhere(held),
      focusHere: id => stage.openInPane(id, { focusPane: true }),
      focusWindow,
      openHere: id => stage.openBeside(id),
    });
  };
  // A plain terminal, by the same three ways. A separate window is only a
  // Workspace, so pickShell's view switch and device-workspace reset do not
  // apply; openShell brings a terminal that has a pane here forward with the
  // keys and opens one that has none (it never ends or restarts a shell).
  const pickShellInDetachedWindow = (key: string, cwd: string) => {
    const held = shellStored({ kind: "launch", agent: "shell", cwd, key }) ?? key;
    pickDetachedSession(held, {
      here: () => shellTab(stage.split, key, shellOnStage) !== null,
      holder: () => heldElsewhere(held),
      focusHere: () => stage.openShell(key, cwd),
      focusWindow,
      openHere: () => stage.openShell(key, cwd),
    });
  };
  // N, as the menu's "Next waiting" row: the key's own move, cursor and all.
  const quickNextWaiting = useCallback(() => stepWaiting(stateRef.current, waitingCursorRef, focusSessionOnView),
    [stateRef, focusSessionOnView]);
  // The menu's Start rows: the launch the New session popover's Start makes,
  // where the Command Panel is on and the board has a folder to start in.
  // Read while the menu is drawn, which is only while it is open.
  const quickStart = () => {
    if (!stage.enabled) return undefined;
    if (deviceWorkspace) return undefined;
    const onStage = stage.shell.phase !== "closed" ? targetSession(stage.shell.target) : null;
    const selected = primarySelectedId ? stateRef.current.agents.get(primarySelectedId)?.sessionId ?? null : null;
    const folder = startFolder(stateRef.current.agents.values(), onStage ?? selected);
    return folder ? { folder, launch: stage.launch } : undefined;
  };
  const singleKeys = useSingleKeyShortcuts();

  // The L key is the Sessions door's press: with a sheet up over the list it
  // means "go to Sessions" (the sheet closes, the list stays), set once the
  // sheets are known (below); until then, and with no sheet, the door's press.
  const sessionsKeyRef = useRef<() => void>(pressSessionList);
  const pressSessionsKey = useCallback(() => sessionsKeyRef.current(), []);
  // Every key the deck answers, and what each one reaches: see
  // use-deck-shortcuts.ts, whose parameter list is that list.
  useDeckShortcuts({
    // What the keys read.
    pointerFocusRef, nodesRef, stateRef, primarySelectedIdRef, providersRef, soundOnRef,
    keyHelpOpenRef, modalOpenRef, waitingCursorRef, removeSelectedRef, activateSoundRef,
    viewRef: viewShortcutRef, detachRef,
    stageRef: stage.keysRef, lodRef, inspectorSheetFoldRef: sheetFoldRef, inspectorDoorRef,
    // What the keys do. Escape's clear is the selection's, and with it the
    // Inspector's on nothing: either way the Inspector closes.
    clearSelection: clearInspection, selectAgent, focusAgent, stepAgent, focusSession: focusSessionOnView, requestClear,
    handleRelayout, undoRearrange: rearrangeUndo.undo, handleFit, togglePause, toggleSessionList: pressSessionsKey, toggleAccountsPanel: pressAccounts,
    setDetailOpen, setUsageHistoryOpen, setUsagePanelOpen: usageRail.set, setMachinePanelOpen: machineRail.set,
    setBrowserWatchOpen, setKeyHelpOpen, setTheme, openSettings, openIntegrationRef, openQuickOpen,
  });

  /** Not a topbar readout any more — the "agents" counter went with the
   *  sessions and events ones. It is the number ClearConfirm counts to say
   *  what clearing destroys. */
  const agentCount = stateRef.current.agents.size;
  /** The emptiness test, in one place (board-empty.ts): no session puts the
   *  hero on the canvas alone, and the parts that act on sessions read it
   *  through the context below and stay out until the first one arrives. */
  const boardEmpty = boardIsEmpty(stateRef.current);
  /** A session has shown in this browser (localStorage) or on this deck (its
   *  prefs file, which outlives the desktop window's changing port): the empty
   *  board is then the plain one, not the first run's (first-session.ts).
   *  `prefsSeen` is null until the prefs answer, and the plain one stands till
   *  then. Both are written the moment a session shows. */
  const [localSeen, setLocalSeen] = useState(() => readFirstSessionSeen());
  const [prefsSeen, setPrefsSeen] = useState<boolean | null>(null);
  useEffect(() => {
    if (boardEmpty || (localSeen && prefsSeen !== false)) return;
    writeFirstSessionSeen();
    postFirstSessionSeen();
    setLocalSeen(true);
    setPrefsSeen(true);
  }, [boardEmpty, localSeen, prefsSeen]);
  /** The two numbers the topbar chip and the tab strip are driven from —
   *  sessions blocked on a human, longest-blocked first, and sessions with an
   *  agent still moving. Both are recomputed from the agents map on every frame
   *  rather than kept as a tally, because the map is the thing that forgets;
   *  ambient-counts.ts holds that reasoning along with why only a `permission`
   *  block is an alarm.
   *
   *  In a module rather than inline here because a rule that is spelled out
   *  inside a React component is a rule a bare-node suite cannot call, and what
   *  cannot be called gets copied instead. It was, twice, and #348 reached the
   *  original and not the copies — so the suite spent thirty releases asserting
   *  the superseded counting as correct (#377). The tests now import these two
   *  functions, which is what makes a change to the rule a failing test rather
   *  than a passing one. */
  const waitingSessions = useMemo(
    () => blockedSessions(stateRef.current.agents.values()),
    [stateRef.current, stateRef.current.revision],
  );
  // THE OTHER MACHINES' WAITS (use-devices.ts): read while Workspace is on,
  // whether or not the Sessions list is drawn, so a session on a device that
  // needs you reaches the top bar's count, its queue, the tab's title, the
  // spoken announcement and the OS notification as this machine's do. Each is
  // named with its device. The stage and asks stay this machine's: they answer
  // in a local terminal. Chat alerts take the device's sessions too: a card
  // named with its device, whose answers are read off that session's own
  // screen through a hidden link opened as a pane opens it, and sent through
  // the same checked keys (remote-alerts.ts); with no link it offers Open.
  const devicesNow = useDevices(stage.enabled);
  const remoteViews = useMemo(() => deviceViews(devicesNow.devices, devicesNow.sessions, Date.now(), rank), [devicesNow]);
  // What the Inspector says of the remote session the pane in focus draws: the
  // board holds this machine's sessions only, so it knew nothing of it.
  const remoteInspected = useMemo(() => focusedRemote
    ? remoteInspectorFacts(focusedRemote, remoteViews.flatMap(v => v.rows).find(r => r.sessionId === focusedRemote), remotePaneFacts(focusedRemote))
    : null, [focusedRemote, remoteViews]);
  const remoteWaiting = useMemo(() => remoteWaits(remoteViews), [remoteViews]);
  const anyWaiting = useMemo(() => {
    return remoteWaiting.length === 0 ? waitingSessions : [...waitingSessions, ...remoteWaiting].sort((a, b) => a.waiting.since - b.waiting.since);
  }, [waitingSessions, remoteWaiting]);
  // The top bar's working and done pills (topbar-counts.ts), by the same words
  // the cards wear; waiting is the queue above.
  const counts = useMemo(
    () => sessionCounts(stateRef.current.agents.values()),
    [stateRef.current, stateRef.current.revision],
  );
  // A removed session that starts waiting or working again comes back —
  // use-removals.ts.
  useRemovalCallBacks({ stateRef, waitingSessions, removedAgentIds, removedNodes, bringBack });
  // The tab strip's title and icon, which say what the deck says while it is
  // not on screen — use-tab-ambient.ts.
  // The tab's count leaves out the sessions the user muted (muted-sessions.ts).
  const mutedIds = useMutedSet();
  const tabWaiting = useMemo(() => unmutedBlocked(anyWaiting, mutedIds), [anyWaiting, mutedIds]);
  useTabAmbient({ stateRef, waitingSessions: tabWaiting, live });
  // Said aloud for a screen reader: that a session is waiting on you, and that
  // Browser Watch has something unread — in use-live-announcements.ts.
  const announcements = useLiveAnnouncements({ waitingSessions: anyWaiting, watchUnseen, incidents });

  // OS notifications for a session that is waiting on you, and for a turn that
  // finished while the page was hidden: the permission, the switch, asking for
  // it, and what has already been raised — in use-os-notifications.ts. It is
  // fed the same waiting set the sidebar draws, and the graph for finished turns.
  const notify = useOsNotifications({ waitingSessions: anyWaiting, liveSince, focusSession: focusSessionOnView, openInChat, stateRef });
  const { loadNotifyPrefs } = notify;
  // The alert stack and every way in to its two actions — use-chat-alerts.ts.
  const chatAlerts = useChatAlerts({ waitingSessions, stateRef, liveSince, openInChat, openSession: openKeepingView, openLink: openAlertLink, remote: remoteWaiting, openRemoteLink: openRemoteAlertLink, focusSession: focusSessionOnView });
  // Chat's one-time offer of alerts reads the switch held here (notify-offer.ts).
  const turnNotifyOn = useCallback(() => {
    if (!notify.notifyOn) notify.toggleNotify();
    else if (notify.notifyPermission === "default") notify.askForNotifications();
  }, [notify.notifyOn, notify.toggleNotify, notify.notifyPermission, notify.askForNotifications]);
  useEffect(() => {
    publishNotifyOffer({
      supported: notify.notifySupported, permission: notify.notifyPermission, on: notify.notifyOn,
      vetoed: notify.notifyVetoed, desktop: inDesktopApp(), turnOn: turnNotifyOn,
    });
  }, [notify.notifySupported, notify.notifyPermission, notify.notifyOn, notify.notifyVetoed, turnNotifyOn]);
  // The terminal's run through the waiting sessions, and the stage's half of
  // the keys, which need the waiting list built just above — use-stage.ts.
  const asks = useStageAsks(stage, waitingSessions, canvasRef);
  // One read of the deck's server-side prefs, each hook handed its half —
  // use-prefs-read.ts.
  // Whether this deck has the hidden ccdeck account (account-flag.mjs), on the
  // same read: off until the deck says otherwise, and with it off nothing of
  // the account is drawn, fetched or run.
  const [account, setAccount] = useState<AccountSwitch>({ on: false, vetoed: false });
  // Whether What's new says once that the desktop app exists: the deck's
  // answer on the prefs read (desktop-hint.ts), false once it has been shown.
  const [desktopHintDue, setDesktopHintDue] = useState(false);
  const markDesktopHintSeen = useCallback(() => { setDesktopHintDue(false); postDesktopHintSeen(); }, []);
  usePrefsRead({
    loadAutoRestartPrefs, loadNotifyPrefs, loadReportsPrefs: reports.loadReportsPrefs,
    loadTerminalPrefs: stage.loadTerminalPrefs,
    loadFirstSessionPrefs: d => setPrefsSeen(d.prefs?.firstSessionSeen === true),
    loadDesktopHintPrefs: d => setDesktopHintDue(d.desktopHintDue === true),
    loadAccountPrefs: d => setAccount({ on: d.accountOn === true, vetoed: d.accountVetoed === true }),
  });
  // The setter behind each setting the account can carry, by its schema key
  // (account-ui-fields.ts): applying the account's value is the same act as
  // the reader changing it here.
  const accountAppliers: Appliers = {
    theme: v => setTheme(v as Theme),
    textSize: v => appearance.setTextSize(v as TextSize),
    density: v => appearance.setDensity(v as Density),
    "panels.sessionList": v => { if (v) { if (!sessionListOpen) toggleSessionList(); } else closeSessionList(); },
    "panels.accounts": v => { if (v) openAccountsPanel(); else closeAccountsPanel(); },
    "panels.detail": v => setDetailStored(v === true),
    "panels.usage": v => setUsagePanelOpen(v === true),
    "panels.machine": v => setMachinePanelOpen(v === true),
    singleKeyShortcuts: v => setSingleKeyShortcuts(v === true),
    hideFinishedAfter: v => setHideFinishedAfter(Number(v)),
    character: v => appearance.setCharacterEnabled(v === true),
    sound: v => sound.setSound(v === true),
  };

  // The controls of the chrome, each defined once, and the edge and group each
  // lives in — rail-items.tsx; drawn by components/EdgeRails.tsx. Under 641px
  // the two stripes and the utilities are one dock along the bottom. (`phone`
  // is asked above, ahead of the stage.)
  const [radioOpen, setRadioOpen] = useState(false);
  // Tool activity, on the view its door names: tools or skills.
  const [toolAuditView, setToolAuditView] = useState<ToolActivityView | null>(null);
  const closeToolAudit = useCallback(() => setToolAuditView(null), []);
  // Skill activity names a session as its rail row does, and opens it on its
  // card, while the card is still drawn.
  const toolAuditSessionLabel = useCallback((sessionId: string) => {
    const card = stateRef.current.agents.get(sessionId);
    return card ? sessionListName(card) ?? "session" : null;
  }, []);
  const openToolAuditSession = useCallback((sessionId: string) => { setToolAuditView(null); openSession(sessionId); }, [openSession]);
  const closeRadio = useCallback(() => setRadioOpen(false), []);
  // The board's radio plays and opens from Workspace too, past the hold that
  // keeps the board as it was (board-hidden.ts BoardRadioContext).
  const boardRadio = useMemo(() => ({ fm, open: radioOpen, onClose: closeRadio }), [fm, radioOpen, closeRadio]);
  // Account capacity from the left stripe, on the view its door names —
  // components/AccountCapacityDialog.tsx.
  const [capacityView, setCapacityView] = useState<CapacityView | null>(null);
  const closeCapacity = useCallback(() => setCapacityView(null), []);
  // A ccdeck account's unread conversations, for Feedback's dot: none, and
  // nothing drawn, unless the account's own chunk has published an account.
  const feedbackUnread = unreadOf(useFeedbackAccount());
  const openFeedbackConversations = useCallback(() => dialogs.openFeedback({ initialTab: "conversations" }), [dialogs.openFeedback]);
  const rails = railItems({
    // A folded column's doors read closed (one-side-column.ts).
    providers, sessionListOpen: listOnScreen, toggleSessionList: pressSessionList,
    accountsPanelOpen: accountsOnScreen, toggleAccountsPanel: pressAccounts, accountsPanelId: panelId(shownAccountProvider),
    codexPanelOpen: accountsOnScreen && shownAccountProvider === "codex",
    toggleCodexPanel: () => openAccountSide("codex"),
    usagePanelOpen: usageRail.shown, setUsagePanelOpen: usageRail.set,
    machinePanelOpen: machineRail.shown, setMachinePanelOpen: machineRail.set, setUsageHistoryOpen,
    watchOn, watchUnseen, setBrowserWatchOpen, setTrafficRadarOpen: dialogs.setTrafficRadarOpen, openSettings, onFeedback: dialogs.openFeedback,
    setRadioOpen,
    openToolActivity: setToolAuditView,
    openCapacity: setCapacityView,
    toggles: panelReturn.toggles,
    integrations: connectedKinds.map(provider => ({ provider, onPress: () => openTracker(provider.kind), elsewhere: panelWindows.out.has(provider.kind) })),
    openExploreIntegrations: () => setExploreIntegrationsOpen(true),
    openDevices: () => openDevicesOn(),
    openQuickOpen,
    feedbackUnread, openFeedbackConversations,
    inspectorOpen, toggleInspector,
  });
  /** A phone opens on Sessions, and a row there opens that session's pane when
   *  the deck has a terminal for it (the Command Panel is on), else the
   *  Inspector, a sheet over the list. The pane covers the list, so the list
   *  closes to show it and comes back when the pane is left. */
  const paneFromListRef = useRef(false);
  const pickSession = useCallback((sessionId: string) => {
    if (phone && stage.enabled) {
      if (removedAgentIds.has(sessionId)) bringBack([sessionId]);
      setDeviceWorkspace(null);
      openInPane(sessionId);
      markLanded(sessionId);
      paneFromListRef.current = true;
      closeSessionListToCanvas();
      return;
    }
    // No terminal: the Inspector opens as a sheet and the list stays under it.
    openSession(sessionId);
  }, [openSession, phone, closeSessionListToCanvas, stage.enabled, openInPane, markLanded, removedAgentIds, bringBack]);
  /** A card on the phone's Board opens its session with the Sessions row's own
   *  press, and leaving the pane comes back to the Board, where the tap was. */
  const pickFromBoard = useCallback((sessionId: string) => {
    pickSession(sessionId);
    paneFromListRef.current = false;
  }, [pickSession]);
  /** A session or a new one on another machine, in Workspace on that machine:
   *  from the Devices dialog and from a remote row of the Sessions list alike.
   *  It never falls back to this machine. */
  const openDeviceWorkspace = useCallback((subject: DeviceWorkspaceSubject) => {
    setDeviceWorkspace(subject);
    if (phone && sessionListOpen) closeSessionListToCanvas();
    if (stage.workspaceOffered) switchView("workspace", lastInputWasKey() ? "key" : "pointer");
  }, [phone, sessionListOpen, closeSessionListToCanvas, stage.workspaceOffered, switchView]);
  /** A plain terminal on this computer that types the `ssh` reaching a
   *  device: the Devices dialog's Open terminal. A local terminal like any
   *  other, so it leaves another machine's Workspace for this one's. */
  const openDeviceTerminal = useCallback((cwd: string, command: string, device: string, deviceId: string) => {
    setDeviceWorkspace(null);
    if (phone && sessionListOpen) closeSessionListToCanvas();
    if (stage.workspaceOffered && !workspaceRef.current) switchView("workspace", lastInputWasKey() ? "key" : "pointer");
    stage.launch("shell", cwd, undefined, { typed: `${command}\r`, device, deviceId });
  }, [phone, sessionListOpen, closeSessionListToCanvas, stage.workspaceOffered, stage.launch, switchView]);
  /** A session on another machine, in a Workspace pane as one of this
   *  machine's is (remote-panes.ts): from its row, the waiting queue and the
   *  Devices dialog alike, with its tab, its split and its place after a
   *  reload. A new session on a device still opens in that device's own view. */
  const openRemotePane = useCallback((subject: DeviceWorkspaceSubject) => {
    if (subject.action !== "open" || !stage.workspaceOffered) { openDeviceWorkspace(subject); return; }
    const rowId = remoteRowId(`${subject.id}:${subject.sessionId}`);
    rememberRemotePane(rowId, { device: subject.device, provider: subject.provider, name: subject.title, cwd: remotePaneFacts(rowId)?.cwd ?? "" });
    setDeviceWorkspace(null);
    if (phone && sessionListOpen) closeSessionListToCanvas();
    if (!workspaceRef.current) switchView("workspace", lastInputWasKey() ? "key" : "pointer");
    openInPane(rowId, { focusPane: true });
  }, [openDeviceWorkspace, stage.workspaceOffered, phone, sessionListOpen, closeSessionListToCanvas, switchView, openInPane]);
  // A remote row's id, from the top bar's queue or a notification: its own
  // device's Workspace, the way its row in the Sessions list opens it.
  openRemoteRef.current = (rowId: string) => {
    if (!stage.enabled) return;
    for (const v of remoteViews) {
      const row = v.rows.find(r => r.sessionId === rowId);
      if (!row?.remoteId || (row.provider !== "claude" && row.provider !== "codex")) continue;
      openRemotePane({ id: v.id, device: v.name, title: row.label, action: "open", sessionId: row.remoteId, provider: row.provider });
      return;
    }
  };
  // Back from the pane, the phone is on Sessions again.
  const paneOpen = stage.enabled && stage.shell.phase !== "closed";
  useEffect(() => { if (!stage.enabled) setDeviceWorkspace(null); }, [stage.enabled]);
  useEffect(() => {
    if (phone && deviceWorkspace) closeSessionListToCanvas();
  }, [phone, deviceWorkspace, closeSessionListToCanvas]);
  // Zen Mode: Workspace's panes alone, over the whole window (zen-mode.ts).
  // Offered while Workspace has its panes, and over the moment it has not.
  const zen = useZenMode(inWorkspace && paneOpen);
  const paneWasOpen = useRef(false);
  useEffect(() => {
    if (paneWasOpen.current && !paneOpen) {
      const back = phone && paneFromListRef.current;
      paneFromListRef.current = false;
      if (back && !sessionListOpen) toggleSessionList();
    }
    paneWasOpen.current = paneOpen;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone, paneOpen]);
  /** More's Command Panel row (a phone's dock only, rail-items.tsx
   *  commandPanelMore): the canvas button's press, and the Sessions list makes
   *  way for the stage as it does for a row's press, coming back when the pane
   *  is left. Left open, the list covered the stage, and the press seemed to do
   *  nothing. */
  const { openFromButton } = stage;
  const openPanelFromMore = useCallback((opener: Element | null) => {
    openFromButton(opener);
    if (phone && sessionListOpen) {
      paneFromListRef.current = true;
      closeSessionListToCanvas();
    }
  }, [openFromButton, phone, sessionListOpen, closeSessionListToCanvas]);
  // ACCOUNTS OVER A PANE. A pane on a phone is the whole screen under the top
  // bar, and a sheet drawn over its header would cover the buttons there (and
  // the Inspector and the other two already give the pane back). So Accounts,
  // asked for from any door or key while a pane is up, takes the right of the
  // deck back from it: the pane goes at once, the list comes back as it does on
  // leaving a pane, and the sheet comes up over the list.
  const accountsWasOpen = useRef(accountsPanelOpen);
  const { giveRightBack } = stage;
  useLayoutEffect(() => {
    const give = accountsGivesPaneBack({ phone, accountsOpen: accountsPanelOpen, accountsWasOpen: accountsWasOpen.current, paneOpen });
    accountsWasOpen.current = accountsPanelOpen;
    if (give) giveRightBack();
  }, [phone, accountsPanelOpen, paneOpen, giveRightBack]);
  const closeAccounts = () => { (providers.claude ? panelReturn.accounts : panelReturn.codex)(); closeAccountsPanel(); };
  // THE EMPTY BOARD'S NEW SESSION, where the deck can start one: the Command
  // Panel on, on a platform that has it, its code loaded. Those are what the
  // deck's other ways to a New session stand on (the canvas's Command Panel
  // button, the navigator's +); the engine is not asked here, because a stage
  // without it shows the engine's own card, which installs it. Nor is tmux,
  // and the button stays on a Mac or Linux machine with none it can use: the
  // engine refuses the launch the form starts, the stage asks the deck's
  // status, which fetches ccdeck's own tmux where it can, shows how far it
  // has got and then starts the session, or says the tmux message where it
  // cannot (use-terminal-session.ts tmuxOr, terminal-routes.mjs withOwnTmux).
  // On a phone the hero is the Sessions list's, and the list covers the pane:
  // it makes way, as a row's press does, and comes back when the pane is left.
  const canStartSession = stage.enabled && stage.supported !== false && !stage.chunkFailed;
  const { newSessionFromBoard } = stage;
  // A tracker panel's row asks for a new session on its task: the panel has
  // closed, and New session opens with the task chosen, off the Sessions
  // list's own button where there is one, else on the stage as the empty
  // board's does.
  const startSessionOnTask = useCallback((task: TaskRef) => {
    askNewSessionOn(task);
    window.setTimeout(() => {
      const own = document.getElementById(RAIL_NEW_SESSION_ID) ?? document.getElementById(NAV_NEW_SESSION_ID);
      if (own && inWorkspace) stage.newSessionFrom(own);
      else newSessionFromBoard(own ?? document.querySelector<HTMLElement>('[data-rail-item="integration-jira"]') ?? document.body);
    }, 120);
  }, [inWorkspace, stage, newSessionFromBoard]);
  panelAsksRef.current = (ask: PanelAsk) => {
    if (ask.do === "reconnect") reconnectIntegration(ask.connectionId);
    else if (canStartSession) startSessionOnTask(ask.task);
  };
  const newSessionFromHero = useCallback((button: HTMLElement) => {
    newSessionFromBoard(button);
    if (phone && sessionListOpen) {
      paneFromListRef.current = true;
      closeSessionListToCanvas();
    }
  }, [newSessionFromBoard, phone, sessionListOpen, closeSessionListToCanvas]);
  // The empty board's notice (nothing seen yet, the stream unreachable, too many
  // tabs). On a phone the Sessions list covers the canvas it would sit on, so
  // the notice is the list's own empty state, the panel's width less 8 a side;
  // the card for a dropped connection already says that one.
  // Connect an account is left out on a phone: its dock already has Accounts.
  const booting = useBootGrace();
  const emptyHero = (reservedRight: number) => boardEmpty ? (!live && tabCapped
    ? <TabCapHero reservedRight={reservedRight} />
    : <EmptyHero live={live} everConnected={everConnected} booting={booting} providers={providers} workspace={workspace} onTour={openTour}
      onAccounts={!phone && (providers.claude || providers.codex) && !attention.accounts?.length ? openAccounts : undefined}
      onNewSession={canStartSession ? newSessionFromHero : undefined} firstRun={isFirstRun(localSeen, prefsSeen)} reservedRight={reservedRight} />) : null;
  const heroInList = phone && sessionListDrawn && !(everConnected && !live);
  // The four panels that are sheets on a phone: one at a time, Esc and a flick
  // close the one up (use-phone-sheets.ts); nothing here opens or sends.
  const sheets = usePhoneSheets({
    phone,
    open: { accounts: accountsDrawn && accountsPanelOpen, usage: usageRail.shown, machine: machineRail.shown, inspector: detailShown },
    close: {
      accounts: closeAccounts,
      usage: () => { panelReturn.usage(); usageRail.set(false); },
      machine: () => { panelReturn.machine(); machineRail.set(false); },
      inspector: () => { panelReturn.detail(); setDetailOpen(false); },
    },
    // What focus goes back to when a sheet closes: the dock's door, or the
    // session's row in the list.
    openers: {
      accounts: () => (providers.claude ? panelReturn.toggles.accounts : panelReturn.toggles.codex)?.current ?? null,
      usage: () => panelReturn.toggles.usage.current,
      machine: () => panelReturn.toggles.machine.current,
      inspector: () => (primarySelectedId
        ? document.querySelector<HTMLElement>(`.session-list .sl-row[data-session="${CSS.escape(primarySelectedId)}"], .phone-board .pb-card[data-session="${CSS.escape(primarySelectedId)}"]`)
        : null),
    },
    modalOpenRef,
    // The window growing past a phone's width asks nothing of the left column:
    // Accounts, a sheet over the list there, is drawn under it in the column.
    // A window narrowed to a phone's width with several panels open draws the
    // one on top; the rest wait shut, in memory, not stored.
    hold: { accounts: holdAccounts, usage: holdRight.usage, machine: holdRight.machine },
    // Where focus goes when what opened a sheet is gone.
    home: () => panelReturn.toggles.sessionList.current,
  });
  /** The Sessions door with a sheet up over the list: it reads not pressed, and
   *  its press is "go to Sessions" (phone-sheet.ts pressSessionsDoor). */
  const sessionsDoorUnderSheet = <T extends { id: string; open?: boolean; onPress: () => void }>(item: T): T =>
    item.id === "session-list" && sheets.sheet != null
      ? { ...item, open: false, onPress: () => pressSessionsDoor({
        sheet: sheets.sheet, listOpen: sessionListOpen, closeSheet: sheets.closeSheet, toggleList: item.onPress,
      }) }
      : item;
  // The L key goes the same way, and so does Quick Open's Sessions row (built
  // from these mapped doors): one path, whoever asks.
  sessionsKeyRef.current = () => pressSessionsDoor({
    sheet: sheets.sheet, listOpen: sessionListOpen, closeSheet: sheets.closeSheet, toggleList: pressSessionList,
  });
  const quickRails = {
    ...rails,
    left: rails.left.map(sessionsDoorUnderSheet),
    right: rails.right.map(group => group.map(sessionsDoorUnderSheet)),
  };
  /** A sheet's × on a phone is the sheet's one close, whichever sheet it is. */
  const sheetClose = (name: "accounts" | "usage" | "machine" | "inspector", plain: () => void) => (phone ? () => sheets.closeSheet(name) : plain);
  const accountsSwitch = accountSide.both
    ? <AccountsSwitch shown={shownAccountProvider} notices={accountSide.notices} onPick={accountSide.pick} />
    : undefined;
  const sideState = (side: AccountSide) => accountSide.bothMounted ? (side === shownAccountProvider ? "shown" : "hidden") : undefined;
  // One Accounts panel: with both CLIs a switch in its header shows one side
  // and keeps the other mounted (use-account-side.ts).
  const accountsNodes = (
    <>
      {accountsDrawn && (shownAccountProvider === "claude" || accountSide.bothMounted) && (
        <AccountsPanel leaving={isLeaving(accountsOnScreen, accountsPhase)} onReport={dialogs.openFeedback}
          onRoster={attention.observe} onClose={sheetClose("accounts", closeAccounts)}
          lanWanted={lanWanted} onLanShown={lanShown} onLanAccounts={setClaudeLan} codexLanAccounts={codexLan} switcher={accountsSwitch}
          side={sideState("claude")} onNotice={accountSide.noteClaude} />
      )}
      {accountsDrawn && (shownAccountProvider === "codex" || accountSide.bothMounted) && (
        <CodexAccountsPanel leaving={isLeaving(accountsOnScreen, accountsPhase)}
          onClose={sheetClose("accounts", closeAccounts)} switcher={accountsSwitch}
          side={sideState("codex")} onNotice={accountSide.noteCodex}
          lanAccounts={lanOffered} lanReady={!providers.claude || claudeLan != null}
          lanWanted={lanWanted} onLanShown={lanShown} onLanAccounts={setCodexLan} />
      )}
    </>
  );

  return (
    // data-view exists only in Workspace, so with the Command Panel off the
    // root is the root it was; data-zoom folds the list and the Inspector
    // (workspace.css); data-zen leaves the panes alone on screen (zen-mode.css);
    // the switch between the views is view-switch.ts.
    <div ref={appRef} className="app" data-view={inWorkspace ? "workspace" : undefined} data-zoom={zoomPhase} data-side={side.on ? "" : undefined} data-right-col={rightCol ? "" : undefined}
      data-zen={zen.on ? (zen.full ? "full" : "") : undefined}
      data-detached={isDetachedWindow() ? "" : undefined}
      style={side.on ? { "--workspace-side-w": `${side.width}px` } as CSSProperties : undefined}>
      {/* Whether the deck has a session yet, for every part drawn below that
          stays out until it does (board-empty.ts). No element: the grid's
          children are the ones they were. */}
      <BoardEmptyContext.Provider value={boardEmpty}>
      {/* The deck's regions, and why each one is the element it is (#381).
          Before this the whole page was <div>s apart from the topbar, so a
          screen reader's landmark rotor listed one entry — Banner — for an
          application with five regions, and there was no way to move between
          them except Tab.
          Four landmarks, each of which is a region a reader would actually
          jump to: the topbar is the banner it already was, the canvas is
          <main> because it is this page's subject and everything else on
          screen is beside it, and the three panels are <aside>s because each
          one is commentary on the canvas that comes and goes without changing
          what the canvas shows. None of them is invented for the rotor's sake:
          the two that were already <aside> — the session list and the detail
          panel — are unchanged in shape here and only gained the name one of
          them was missing.
          Deliberately NOT added: a <nav>, because this deck has no navigation
          — the session list moves the camera, it does not move the user
          between documents — and a role="search" around the filter box, which
          would be a landmark wrapped around a single input that the rotor
          already lists under Form Controls by its own aria-label. A landmark
          list padded with regions nobody would navigate to is the same defect
          as no landmarks at all, one direction over.
          The panels are conditional (#402 made the accounts one conditional on
          Claude Code being installed at all), so the rotor's contents change
          with what is open. That is correct: an <aside> that is not rendered
          is not a region that is empty, and the toggles that mount them
          already carry aria-expanded. */}
      {/* First in the DOM so it is the first Tab of the page, and out of flow
          so it is not a grid item — .app auto-places its children, and a link
          that took a cell would push the topbar into row 2.
          It exists because there are ~166 focusable controls between the top
          of the document and the canvas once the panels are open, and until
          now a keyboard user had to walk every one of them to reach the thing
          the deck is for. WCAG 2.4.1. The target is <main> rather than the
          first card: cards come and go with the sessions, main is always
          there, and landing on it puts the deck's own single-key shortcuts
          back in play (ownsKeystroke() leaves a <main> alone). */}
      {inWorkspace
        ? <a className="skip-link" href={`#${WORKSPACE_PANE_ID}`} onClick={e => { if (skipToPane()) e.preventDefault(); }}>{t(SKIP_TO_PANE_MSG)}</a>
        : <a className="skip-link" href="#canvas">{t("shell.skipToCanvas")}</a>}
      <header className="topbar">
        <DesktopTitlebar />
        {/* The observation group, and the notes on each readout in it — components/TopbarReadouts.tsx. */}
        <ReadoutGroup
          versionCheck={versionCheck} welcome={welcome} desktopUpdate={desktopUpdate} pause={pause}
          announcements={announcements} notify={notify} waitingSessions={anyWaiting}
          waitingCursorRef={waitingCursorRef} focusSession={focusSessionOnView} live={live}
          incidents={incidents} counts={counts} asksSaid={stage.enabled ? asks.said : undefined}
        >
          {/* Board | Workspace, left of the search field in the right-hand
              group: only where the Command Panel is on (use-view.ts), and never
              on a phone, where the Board is the whole of the deck. */}
          {!phone && stage.workspaceOffered && <ViewSwitch view={inWorkspace ? "workspace" : "board"} onChange={switchView} />}
          {/* Zen Mode, beside the switch while Workspace has its panes. */}
          {inWorkspace && paneOpen && <ZenButton onEnter={zen.enter} />}
          {/* Search, at the end of the bar (Settings is at the Panel bar's
              foot, Feedback in the corner after it). Who is waiting, by name,
              is the waiting pill's popover, and the selected session is named
              by the Inspector: the ribbon that used to sit between them is gone
              (V4's Figma) — Esc clears the selection, Z frames it. */}
          {!phone && <div className="actions"><UtilityRun items={[rails.search]} /></div>}
        </ReadoutGroup>
        {/* Feedback's own cell, the bar's top-right corner, on every size: over
            the right stripe with the stripe's line beside it, just before the
            OS's window buttons in the desktop app, at the end of the phone's
            bar. Next after Search in the Tab order. With its word while the
            stripes show theirs (CornerRun). */}
        <div className="tb-corner"><CornerRun item={rails.corner} /></div>
      </header>

      {/* The left stripe, ahead of the column it opens so Tab reaches the
          control before the region it discloses — or, on a phone, the dock
          that stands in for both stripes and the utilities. */}
      {phone
        // Five doors, as the phone frame draws them: Accounts, Sessions, Usage,
        // Machine and More. Settings and the rest are in More, and so is Send
        // feedback, beside its glyph in the bar's corner: the glyph alone was
        // rarely found, and More is where a phone looks for the rest. One door is
        // active at a time: Sessions gives way while a sheet is up over it, and
        // then its press means "go to Sessions" (the sheet closes, the list
        // stays), so the door never says closed and does the other thing.
        // The Command Panel is a row of More, after Search, while the deck has a
        // terminal: the phone's Board draws no canvas bar to hold its button.
        ? <EdgeDock
            items={[...rails.left, ...rails.right[0]].map(sessionsDoorUnderSheet)}
            more={[rails.search, ...commandPanelMore(stage.enabled ? openPanelFromMore : undefined), ...rails.capacity, ...rails.right.slice(1).flat(), ...rails.integrations, ...rails.explore, ...(rails.devices ?? []), ...rails.utilities]}
            offline={everConnected && !live} />
        : <EdgeRail side="left" label={t("board.rail.tools")} groups={rails.leftStripe} foot={rails.leftFoot} />}

      {/* Mounted whether or not anything was removed, for the reason the
          topbar's alarm region is (#372): words that arrive with their region
          are the ones screen readers drop. */}
      <div className="vis-hidden" role="status" aria-atomic="true">
        {removalNotice ? t("shell.board.removed", { label: removalNotice.label }) : ""}
      </div>
      {/* What the terminal stage says — a session on the stage, ended, closed
          and still running — once per change and never its output (#372).
          Mounted as soon as the flag is known to be on, for the same reason as
          the region above; never while it is off. */}
      {stage.enabled && <div className="vis-hidden" role="status" aria-atomic="true">{stage.said}</div>}
      {/* At most one banner under the topbar, and which — components/DeckBanner.tsx. */}
      <DeckBanner
        restart={restart} versionCheck={versionCheck} upgrade={upgrade} hooksOffNotice={hooksOffNotice} oldNameNotice={oldNameNotice}
        rating={rating} onFeedback={dialogs.openFeedback}
        everConnected={everConnected} live={live} paused={paused} phone={phone}
        lastNewsAt={lastNewsAt} cardInList={sessionListDrawn}
      />

      {/* The left column, one element both panels are drawn in: its width is
          the panels' one width, eased from the last one, and with both open
          Sessions is on top and Accounts under it, top to bottom in the
          document as on screen — components/LeftColumn.tsx. */}
      {/* On a phone Accounts is a sheet over Sessions, so it is drawn outside the
          column (a sheet inside the column's stacking layer would sit under the
          scrim) and the column holds the list alone. */}
      {phone && accountsNodes}
      {(sessionListDrawn || accountsDrawn) && (
        <LeftColumn width={leftColumnTarget} listWidth={phone ? undefined : listWidth}
          stackShare={phone ? null : stackChoice.share}
          edge={phone ? undefined : <RailEdge width={listWidth} cap={railCapNow} onWidth={railChoice.choose} onReset={railChoice.reset} />}>
          {sessionListDrawn && (
            <SessionList
              historyReady={historyReplayed}
              leaving={isLeaving(listOnScreen, sessionListPhase)}
              state={stateRef.current}
              now={now}
              selectedIds={selectedIds}
              onSelect={pickSession}
              onClose={() => { panelReturn.sessionList(); closeSessionList(); }}
              removedIds={removedAgentIds}
              onBringBackAll={bringBackAll}
              landed={landed}
              watching={watchingSessions}
              openPanes={openPanes}
              onOpenKeys={inWorkspace ? openSessionWithKeys : undefined}
              onOpenBeside={inWorkspace && stage.enabled ? openSessionBeside : undefined}
              onOpenHistory={stage.enabled ? () => setSessionHistoryOpen({}) : undefined}
              shells={stage.enabled && stage.workspaceOffered && !phone ? {
                open: openShells(stage.split, shellOnStage),
                activeKey: inWorkspace && shellOnStage?.kind === "launch" && shellOnStage.agent === "shell" ? shellOnStage.key : null,
                onPress: pickShell,
                onClose: closeShellTab,
              } : undefined}
              deviceGroups={stage.enabled}
              scopeAlways={!phone}
              onOpenRemote={stage.enabled ? openRemotePane : undefined}
              onOpenDevices={openDevicesOn}
              activeRemote={deviceWorkspace ? remoteRowOf(deviceWorkspace) : focusedRemote}
              onNewSession={inWorkspace && stage.enabled ? stage.newSessionFrom : undefined}
              offline={phone && everConnected && !live && !restart.restarting ? <OfflineCard lastNewsAt={lastNewsAt} /> : undefined}
              emptyNotice={heroInList ? emptyHero(0) : undefined}
            />
          )}
          {/* The split between the two, while both are drawn (StackSplit.tsx). */}
          {!phone && sessionListDrawn && accountsDrawn && (
            <StackSplit share={stackChoice.share} onShare={stackChoice.choose} onReset={stackChoice.reset}
              leaving={isLeaving(listOnScreen, sessionListPhase) || isLeaving(accountsOnScreen, accountsPhase)} />
          )}
          {!phone && accountsNodes}
        </LeftColumn>
      )}
      {/* WORKSPACE: the cell the canvas would have, measured for the pane while
          the canvas itself is held at the Board's box (view-switch.ts). */}
      {inWorkspace && <div className="ws-cell" aria-hidden="true" />}
      {/* <main>, the canvas: the listeners that have to sit on all of it, and
          the drag-to-remove zone and the peek drawn over it —
          components/CanvasMain.tsx. What is drawn on it is App's, below. */}
      <BoardHiddenContext.Provider value={inWorkspace}>
      <CanvasMain
        canvasRef={canvasRef} bubbling={bubbling} dragging={dragging} trash={trash} zoom={zoom}
        viewport={viewport} stateRef={stateRef} peek={peek}
        stagePhase={stage.enabled && stage.shell.phase !== "closed" ? stage.shell.phase : undefined}
        joins={historyReplayed && settled} closing={closing}
      >
        {!heroInList && emptyHero(phone ? 0 : railInsetRef.current)}
        {/* The tool filter no longer floats over the canvas's top left (V4
            top-10 #5): it is the last group of the control bar's ⋯ menu,
            under the same rule — calls of two kinds on the board, or a kind
            hidden (#783: a filter kept with its control taken away was
            recoverable only by a reload) — CanvasControls.tsx toolFilterShown. */}
        {/* A phone's Board is a stack of readable cards, with no free canvas
            and none of its controls — components/PhoneBoard.tsx. The radio
            plays on there without its companion, which would stand on the
            cards. Wider, React Flow and everything drawn in its pane —
            components/BoardFlow.tsx. */}
        {phone ? (
          <>
            <PhoneBoard state={stateRef.current} now={now} watching={watchingSessions} removedIds={removedAgentIds}
              selectedIds={selectedIds} onOpen={pickFromBoard} />
            <RadioExperience fm={fm} character={appearance.character} characterEnabled={false} open={radioOpen} onClose={closeRadio} />
          </>
        ) : (
        <BoardRadioContext.Provider value={boardRadio}>
        <BoardHold hidden={inWorkspace}>
        <BoardFlow
          graph={graph} layout={layout} viewport={viewport} clicks={clicks} drag={drag}
          appearance={appearance} autoFit={autoFit} pause={pause}
          stateRef={stateRef} measuredRef={measuredRef} hiddenCats={hiddenCats} now={now}
          openTool={openTool} focusAgent={focusAgent} requestClear={requestClear} setKeyHelpOpen={setKeyHelpOpen}
          zoomBy={camera.zoomBy} zoomReset={camera.zoomReset}
          onTerminal={stage.enabled ? stage.openFromButton : undefined}
          notesDrawn={zoom.lod === "detail"}
          presentCats={presentCats} toggleCat={toggleCat}
        />
        </BoardHold>
        </BoardRadioContext.Provider>
        )}
        {/* The board's compact form while the stage is open, in the canvas's
            place and inside <main> with the board it stands for — components/
            StageSlots.tsx. Nothing at all with the terminal flag off. */}
        <StageNavigatorSlot stage={stage} />
      </CanvasMain>
      </BoardHiddenContext.Provider>

      {/* The terminal stage itself: laid over the canvas cell's right-hand
          side, but after <main> in the document, so the canvas's capture
          listeners never see a press or a key meant for the terminal and Tab
          reaches it after the board — components/StageSlots.tsx. */}
      {deviceWorkspace && stage.enabled ? (
        <Suspense fallback={null}>
          <DeviceWorkspace subject={deviceWorkspace} palette={palette} phone={phone} onClose={() => setDeviceWorkspace(null)}
            onDevices={() => openDevicesOn()} />
        </Suspense>
      ) : <StageDockSlot
        stage={stage} stateRef={stateRef} canvasRef={canvasRef} palette={palette}
        asks={asks} waitingSessions={waitingSessions} anyWaiting={anyWaiting} onOpenRemote={rowId => openRemoteRef.current?.(rowId)}
        onBoard={() => switchView("board", lastInputWasKey() ? "key" : "pointer")}
        zen={zen.on ? { full: zen.full, exit: zen.exit } : null}
        tearoff={phone ? undefined : windows}
        backToDeck={isDetachedWindow() ? windows.backToDeck : undefined}
        onShowOnBoard={showOnBoard}
      />}

      <DialogPresence when={sessionHistoryOpen}>{source => (
        <SessionHistoryDialog device={source.device} onClose={() => setSessionHistoryOpen(null)} onOpen={openSavedSession} draggable={inWorkspace} />
      )}</DialogPresence>
      <DialogPresence when={toolAuditView}>{view => <ToolAuditModal view={view} onClose={closeToolAudit} sessionLabel={toolAuditSessionLabel} onOpenSession={openToolAuditSession} />}</DialogPresence>
      <DialogPresence when={capacityView}>{view => <AccountCapacityDialog view={view} onClose={closeCapacity} />}</DialogPresence>
      <DialogPresence when={integrationOpen}>{kind => (
        <IntegrationModal kind={kind} connections={kindOffered(integrations, kind) ? connectionsOf(integrations, kind) : []}
          onClose={closeIntegration} onReconnect={reconnectIntegration} onStartSession={canStartSession ? startSessionOnTask : undefined}
          onMoveOut={panelWindows.enabled ? place => panelWindows.moveOut(kind, place) : undefined} moveNote={panelWindows.note} />
      )}</DialogPresence>
      <DialogPresence when={devicesOpen}>{() => <DevicesDialog
        onClose={closeDevices}
        initialDeviceId={devicesTarget?.id} startNew={devicesTarget?.startNew} startAdd={devicesTarget?.add}
        onWorkspace={stage.enabled ? subject => { closeDevices(); openRemotePane(subject); } : undefined}
        onHistory={stage.enabled ? device => { closeDevices(); setSessionHistoryOpen({ device }); } : undefined}
        onTerminal={stage.enabled ? ({ cwd, command, device, deviceId }) => { closeDevices(); openDeviceTerminal(cwd, command, device, deviceId); } : undefined} />}</DialogPresence>
      <DialogPresence when={exploreIntegrationsOpen}>{() => <ExploreIntegrationsModal integrations={integrations} onClose={closeExploreIntegrations}
        onOpen={openTracker} onConnect={connectIntegration} onManage={manageIntegration} />}</DialogPresence>
      {/* Built while it is open only, from the same doors, rows and presses
          the chrome draws, so it can never offer something the deck does not. */}
      {quickOpenOpen && (
        <QuickOpen onClose={closeQuickOpen} onRun={runQuick} short={isDetachedWindow()} items={isDetachedWindow() ? detachedQuickItems({
          sessions: buildRows(stateRef.current, now), openSession: pickInDetachedWindow, paneCommands: paneCommandsOf(quickPaneRef.current),
          shells: quickShellsOn ? { rows: shellListRows(quickShellOpen, quickRunning), open: pickShellInDetachedWindow } : undefined,
        }) : quickOpenItems({
          rails: quickRails, sessions: buildRows(stateRef.current, now), openSession: pickSession,
          shells: quickShellsOn ? { rows: shellListRows(quickShellOpen, quickRunning), open: pickShell } : undefined,
          settings: indexFor(providers.claude, integrationsReach(integrations), offeredKinds(integrations)), openSettings,
          singleKeys, fit: handleFit, rearrange: handleRelayout, phone, paused, togglePause,
          clear: boardEmpty ? undefined : () => requestClear("button"),
          nextWaiting: blockedSessions(stateRef.current.agents.values()).length > 0 ? quickNextWaiting : undefined,
          zen: inWorkspace && paneOpen ? { on: zen.on, toggle: zen.toggle } : undefined,
          start: quickStart(),
          paneCommands: paneCommandsOf(quickPaneRef.current),
          keyHelp: () => setKeyHelpOpen(true), tour: openTour, theme: appearance.theme, setTheme,
        })} />
      )}

      {/* THE RIGHT-HAND RAILS COME AFTER THE CANVAS (#880). Both are position:
          fixed, so where they sit in the DOM changes nothing on screen — only
          where Tab goes. Rendered ahead of the left column, as they used to be,
          they sent a keyboard reader's focus topbar, right, left, right, centre;
          here it reads the way the page does: the left column, the canvas,
          these two, then the detail panel at the far right. */}
      {/* THE RIGHT STRIPE, ahead of the panels it opens so Tab reaches the
          control before the region it discloses: the left stripe, the left
          column, the canvas, this stripe, then its panels and the Inspector.
          Fixed to the window's right edge, so where it sits in the document
          changes nothing on screen. */}
      {!phone && <EdgeRail side="right" label={t("shell.rail.right")} groups={rails.rightStripe} />}

      {/* The Board's right column: Usage, This machine, then the Inspector, top
          to bottom (panel-place.css). Always drawn, so nothing in it remounts
          when it comes and goes; no box at all in Workspace, on a phone, or
          with nothing in it, where each part is laid out as it always was. */}
      <div className="right-col">
      {/* Both inside Workspace's side column, which is a track of the grid
          there with a part docked and nothing on the Board (SideColumn.tsx), so
          a panel never remounts when it docks, floats or the view switches. */}
      <SideColumn on={side.on} split={side.split} width={side.width} share={side.share} onWidth={side.setWidth} onShare={side.setShare}>
      {isMounted(usagePhase) && (
        <UsagePanel
          state={stateRef.current}
          providers={providers}
          incidents={incidents}
          liveSince={liveSince}
          leaving={usagePhase === "leaving"}
          dock={docks.usage}
          onClose={sheetClose("usage", () => { panelReturn.usage(); setUsagePanelOpen(false); })}
        />
      )}

      {/* Mounted only while it is open, which is also what starts its poll: the
          topbar meter used to keep /api/system running for the life of the tab
          on behalf of a readout that is gone. `usageOpen` moves it one rail
          slot left when usage has the first one — see .sysdetail.shifted. */}
      {isMounted(machinePhase) && (
        <MachinePanel usageOpen={usagePanelOpen} leaving={machinePhase === "leaving"} dock={docks.machine}
          onClose={sheetClose("machine", () => { panelReturn.machine(); setMachinePanelOpen(false); })} />
      )}
      </SideColumn>

      {/* NOTHING SELECTED, NO PANEL. It used to draw an `EmptyDetail` — a title,
          "Click an agent to see its tools", and a fifteen-row shortcut list —
          which is a 360px column of the canvas spent on a sentence and a copy
          of a reference that already has a complete version behind `?`. The
          panel is about an agent; with no agent there is nothing for it to be
          about, and the canvas gets the width back.
          `:not(:has(.detail))` in the sheet already drops the column, so this
          needed no layout change of its own. */}
      {/* WORKSPACE draws the Inspector as a column whether or not a session is in
          focus (an empty pane means none, and the column says so), down to 1320px,
          once it is unfolded. Entering Workspace on a session unfolds the
          column; a session chosen inside leaves it as it is
          (use-workspace-inspector.ts). Under that it is the detail sheet, opened
          as on the Board. */}
      {inWorkspace && inspectorColumn && !inspectorFolded && !(detailOpen && selected) ? (
        selected ? (
          <DetailAside
            selected={selected} openTool={openTool} setSummaryFor={setSummaryFor}
            stateRef={stateRef} removeSelectedNode={removeSelectedNode}
            onSelectAgent={selectInspected}
            onOpenSession={stage.enabled ? openSessionWithKeys : undefined} stageSession={stage.enabled && stageClaimsKeys(stage.shell.phase) ? targetSession(stage.shell.target) : null}
            workspace
            onClose={foldInspector}
          />
        ) : remoteInspected ? <RemoteInspector facts={remoteInspected} /> : <EmptyInspector />
      ) : null}
      {detailOnScreen ? (
        <DetailAside
          workspace={inWorkspace} leaving={detailLeaving} sheet={inspectorSheet}
          selected={detailOnScreen} openTool={openTool} setSummaryFor={setSummaryFor}
          stateRef={stateRef} removeSelectedNode={removeSelectedNode}
          onSelectAgent={selectInspected}
          onOpenSession={stage.enabled ? openSessionWithKeys : undefined} stageSession={stage.enabled && stageClaimsKeys(stage.shell.phase) ? targetSession(stage.shell.target) : null}
          onClose={inWorkspace && (inspectorColumn || inspectorSheet) ? foldInspector : sheetClose("inspector", () => { panelReturn.detail(); setDetailOpen(false); })}
        />
      ) : nothingOnScreen ? (remoteInspected
        ? <RemoteInspector facts={remoteInspected} leaving={detailLeaving} sheet={inspectorSheet} />
        : <EmptyInspector leaving={detailLeaving} sheet={inspectorSheet} />) : null}
      </div>

      {/* A phone's sheets lie over a scrim; a press on it closes the one up. */}
      {phone && <div className="phone-scrim" data-open={sheets.sheet ? "" : undefined} aria-hidden="true" onClick={() => sheets.closeSheet()} />}

      {account.on && <Suspense fallback={null}><AccountBridge appliers={accountAppliers} /></Suspense>}

      {/* Sessions that started waiting on you, answerable from the corner —
          components/alerts/AlertStack.tsx. */}
      <AlertStack
        alerts={chatAlerts.alerts} canChat={stage.enabled && stage.workspaceOffered && !phone} said={chatAlerts.said}
        answers={chatAlerts.answers} onAnswer={chatAlerts.answer} heldAlways={chatAlerts.remembered} onOpen={chatAlerts.open} onDismiss={chatAlerts.dismiss} onMore={openWaitingQueue}
      />

      {/* The foot of the shell: the grid's fourth row, under the canvas, the
          columns and the stripes (not drawn on a phone, where the dock is) —
          components/StatusBar.tsx. */}
      {!phone && <StatusBar stageOpen={stage.enabled && stageClaimsKeys(stage.shell.phase)} zoomedOut={zoom.lod !== "detail"} viewChord={stage.workspaceOffered ? (inWorkspace ? "board" : "workspace") : null} splitPanes={stage.arrangement?.mode === "split"} waiting={waitingSessions.length > 0} version={version?.running ?? null} updateTo={updateTarget({ readyAppUpdate, appUpdate: desktopUpdate.appUpdate, notice: versionCheck.notice })} onVersion={welcome.openReleaseNotes} setKeyHelpOpen={setKeyHelpOpen} extra={screenKeys?.status} />}
      </BoardEmptyContext.Provider>

      {/* The dialogs, in the order they paint over one another — components/DeckDialogs.tsx. */}
      <DeckDialogs
        dialogs={dialogs} welcome={welcome} desktopUpdate={desktopUpdate} versionCheck={versionCheck} restart={restart}
        upgrade={upgrade} lanPairs={lanPairs} attention={attention} clearFlow={clearFlow} watchBadge={watchBadge} announcements={announcements}
        appearance={appearance} providers={providers} stateRef={stateRef} agentCount={agentCount}
        menus={menus} sound={sound} tones={tones} customTones={customTones} notify={notify}
        terminal={{ on: stage.enabled, supported: stage.supported, windows: stage.windows, phone, failed: stage.chunkFailed, toggle: stage.toggleTerminal }}
        panelDoors={{ accounts: openAccounts, localNetwork: openLocalNetwork }}
        account={account}
        desktopHint={{ due: desktopHintDue, onSeen: markDesktopHintSeen }}
      />
    </div>
  );
}
