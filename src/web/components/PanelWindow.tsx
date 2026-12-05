// The page at `/#panel=<kind>`: one integration panel (Jira, GitHub, GitLab)
// over a whole window of its own, for a second monitor (panel-windows.ts).
// main.tsx draws this instead of App: no board, no Workspace, no stripes, no
// notifications, sounds or reports, only the panel and what it needs.
//
// What it keeps from the deck:
// - the connections, read and refreshed as the main window reads them
//   (integrations/client.ts), so a connection added or removed in Settings
//   reaches this window within the minute, and the last one removed closes it;
// - the theme, the text size and the density, followed as the main window
//   changes them (the store's `storage` event); the language follows by itself
//   (i18n);
// - Escape for the panel's own popovers, search and detail (modal-dismiss.ts),
//   which in the deck use-deck-shortcuts.ts answers;
// - links, which leave for the browser as the deck's do.
// A row's Start session and Reconnect are the main window's to do
// (use-panel-window.ts); Back to ccdeck closes this and opens the panel there.
import { lazy, Suspense, useCallback, useEffect } from "react";
import { connectionsOf, kindOffered, useIntegrations } from "../integrations/client";
import { integrationDef } from "../integrations/registry";
import type { IntegrationKind } from "../integrations/types";
import { useT } from "../i18n";
import { isEscapeKey, modalStack } from "../modal-dismiss";
import { DENSITY_KEY, TEXT_SIZE_KEY, storedDensity, storedTextSize } from "../reading-preferences";
import { rawLocalStore } from "../storage";
import { THEME_DEFINITIONS, THEME_KEY, storedTheme } from "../theme";
import { usePanelWindow } from "../use-panel-window";
import ErrorBoundary from "./ErrorBoundary";
import { Loader } from "./Loader";

// The modal's chunk, which holds every panel: fetched once, as the modal's is.
const IntegrationWindow = lazy(() => import("./IntegrationModal").then(m => ({ default: m.IntegrationWindow })));

/** The look the main window chose, on this page now and whenever it changes. */
export function applyStoredLook(root: HTMLElement = document.documentElement): void {
  const theme = storedTheme();
  root.dataset.theme = theme;
  root.dataset.colorScheme = THEME_DEFINITIONS[theme].colorScheme;
  root.dataset.textSize = storedTextSize();
  root.dataset.density = storedDensity();
}

const LOOK_KEYS = new Set([THEME_KEY, TEXT_SIZE_KEY, DENSITY_KEY]);

function useFollowLook(): void {
  useEffect(() => {
    applyStoredLook();
    const changed = (event: StorageEvent) => {
      if (event.storageArea !== rawLocalStore()) return;
      if (event.key === null || LOOK_KEYS.has(event.key)) applyStoredLook();
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);
}

function useEscapeForPopovers(): void {
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!isEscapeKey(event.key) || modalStack.depth() === 0) return;
      event.preventDefault();
      modalStack.dismissTop();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
}

export default function PanelWindow({ kind }: { kind: string }) {
  const t = useT();
  useFollowLook();
  useEscapeForPopovers();
  const { canStart, ask, leave } = usePanelWindow(kind);
  const goBack = useCallback(() => leave("back"), [leave]);
  const close = useCallback(() => leave("close"), [leave]);
  const reconnect = useCallback((connectionId: string) => ask({ do: "reconnect", connectionId }), [ask]);
  const integrations = useIntegrations();
  const def = integrationDef(kind as IntegrationKind);
  useEffect(() => { document.title = def ? `${def.label} · ccdeck` : "ccdeck"; }, [def]);
  const connections = def && kindOffered(integrations, def.kind) ? connectionsOf(integrations, def.kind) : [];
  const back = t("board.stage.backToDeck");

  if (!def) {
    return (
      <div className="ig-window ig-window-empty" role="region" aria-label={t("integrations.modal.tracker")}>
        <p>{t("integrations.window.none")}</p>
        <button type="button" className="btn" onClick={goBack}>{back}</button>
      </div>
    );
  }
  // Until the deck has answered the list there is nothing to say about it:
  // the panel's own window waits, as the modal is not offered until then.
  if (integrations.connections === null) {
    return <div className="ig-window ig-window-empty" aria-busy="true"><Loader size="m" /></div>;
  }
  return (
    <ErrorBoundary>
      <Suspense fallback={<div className="ig-window ig-window-empty" aria-busy="true"><Loader size="m" /></div>}>
        <IntegrationWindow kind={def.kind} connections={connections}
          onBack={goBack} onClose={close} onReconnect={reconnect}
          onStartSession={canStart ? task => ask({ do: "start", task }) : undefined} />
      </Suspense>
    </ErrorBoundary>
  );
}
