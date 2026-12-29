// The commands of the terminal pane in focus, for Quick open. A pane's header
// (StageHeader) already offers them in its ⋯ menu; while it is drawn it tells
// this registry what they are, keyed by the pane's own element, so Quick open
// (built in the first-load chunk, while the stage loads lazily) can list the
// same rows and run the same handlers without importing the stage.
export interface PaneCommand {
  /** Stable: the row's id is `pane:<id>`. */
  id: "rename" | "mute" | "always-deliver" | "move-window" | "redraw" | "text-larger" | "text-smaller" | "close" | "end-terminal";
  label: string;
  run(): void;
}

// Weak, so a pane that is gone takes its entry with it.
const registry = new WeakMap<Element, () => readonly PaneCommand[]>();

/** The element a terminal stage is: what its header and its terminal share. */
const STAGE_SELECTOR = ".ts-stage";

/** Called by a stage's header (as its ref) with its commands as of this render.
 *  Gone from the page, it offers none. */
export function registerPaneCommands(header: Element | null, commands: readonly PaneCommand[]): void {
  const stage = header?.closest(STAGE_SELECTOR);
  if (header && stage) registry.set(stage, () => (header.isConnected ? commands : []));
}

/** The pane the keyboard focus is in, if any: read when Quick open opens, as
 *  focus then moves into its field. */
export function paneInFocus(active: { closest?: (selector: string) => Element | null } | null | undefined): Element | null {
  return typeof active?.closest === "function" ? active.closest(STAGE_SELECTOR) : null;
}

/** The commands the pane offers now, none once it is gone. */
export function paneCommandsOf(pane: Element | null): readonly PaneCommand[] {
  return (pane && registry.get(pane)?.()) || [];
}
