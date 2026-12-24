// What the Inspector knows about a session of another machine (CCD-13). The
// Inspector is drawn from the board's own agents, which hold this machine's
// sessions only, so a pane on a remote session used to leave it on "Choose a
// session to see its details". The page already holds the facts the Sessions
// list draws that row from (the devices store: name, device, tool, state,
// folder, last activity); this reads them. No SSH read, no route: whatever the
// row does not carry is left out.
import { isAlarming } from "./ambient-counts";
import type { Row } from "./components/SessionList";
import type { RemotePaneFacts } from "./remote-panes";
import type { Provider } from "./types";

/** The rail group the session is in, as the list says it: 0 Needs you, 2
 *  Working, 3 Done; null when the page cannot tell (a pane restored before its
 *  device was read). */
export type RemoteGroup = 0 | 2 | 3 | null;

export interface RemoteInspectorFacts {
  rowId: string;
  name: string;
  device: string;
  provider: Provider | null;
  group: RemoteGroup;
  /** The folder it runs in, whole. */
  cwd: string | null;
  model: string | null;
  /** When it last did anything, on this machine's clock; null when unknown. */
  lastActivity: number | null;
}

/** The facts for the remote row `rowId`: from its row in the list when its
 *  device has been read, else from what the pane keeps of it. Null when
 *  neither knows it. */
export function remoteInspectorFacts(rowId: string, row: Row | null | undefined, pane: RemotePaneFacts | null): RemoteInspectorFacts | null {
  if (row) {
    return {
      rowId, name: row.label, device: row.device?.name ?? pane?.device ?? "", provider: row.provider ?? null,
      group: isAlarming(row.waiting) ? 0 : row.state === "active" ? 2 : 3,
      cwd: row.cwd ?? null, model: row.modelId ?? null, lastActivity: row.lastActivity,
    };
  }
  if (!pane) return null;
  const group: RemoteGroup = pane.state === "waiting" ? 0 : pane.state === "working" ? 2 : pane.state === "idle" || pane.state === "ended" ? 3 : null;
  return { rowId, name: pane.name, device: pane.device, provider: pane.provider, group, cwd: pane.cwd || null, model: pane.model, lastActivity: null };
}
