// The pane's open, for a session on this machine or on another one: a remote
// row id (remote-panes.ts) is opened through the device's SSH connection
// (POST /api/devices/workspace), whose answer is a ticket for the same
// terminal socket a local pane attaches to, so everything after the open —
// the stream, the size, a reconnect — is the pane's ordinary path. Any other
// id goes to this machine's engine, as before (terminal-api.ts).
//
// WHAT WENT WRONG IS SAID IN THE DEVICES DIALOG'S WORDS: the SSH connection's
// answer (unreachable, a host key, a login), ccdeck missing or too old there,
// or the device's own Workspace refusing (its engine, the session gone).
import { parseRemoteRowId } from "./device-groups";
import { t, type MessageKey } from "./i18n";
import { rememberRemotePane, remotePaneFacts } from "./remote-panes";
import {
  adoptTerminal, openTerminal, type ApiFailure, type ApiOptions, type NotAttachable, type PaneColours, type PaneSize, type SessionRef, type Ticketed,
} from "./terminal-api";

export const DEVICE_WORKSPACE_ROUTE = "/api/devices/workspace";

const REFUSALS: Readonly<Record<string, MessageKey>> = {
  workspace_unsupported: "board.devices.update",
  version_too_old: "board.devices.update",
  no_remote_ccdeck: "board.devices.remote",
  no_deck: "board.devices.remote",
  "no-terminal": "board.devices.workspaceUnavailable",
  "engine-unavailable": "board.devices.workspaceUnavailable",
  terminal_unavailable: "board.devices.workspaceUnavailable",
  not_attachable: "board.devices.notAttachable",
  session_unavailable: "board.devices.notAttachable",
  sessions_unavailable: "board.devices.notAttachable",
  host_key_changed: "board.devices.keyChanged",
  host_key_unknown: "board.devices.verify",
  auth_failed: "board.devices.auth",
  unreachable: "board.devices.unreachable",
  not_found: "board.devices.notAttachable",
};

/** The sentence for a device's refusal: its Workspace's own code first, then the type. */
export function remoteRefusal(body: unknown): MessageKey {
  const said = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const code = typeof said.code === "string" ? said.code : "";
  const type = typeof said.type === "string" ? said.type : typeof said.error === "string" ? said.error : "";
  return REFUSALS[code] ?? REFUSALS[type] ?? "board.devices.failed";
}

/** A ticket, as terminal-api.ts reads one: the deck's own, minted for this page. */
const TICKET = /^[\x21-\x7e]{1,512}$/;
/** What an open of a remote session stands on: nothing this machine's engine resolved. */
const REMOTE_TARGET = { kind: "A", label: "" } as const;

/** Open the remote session `ids` names, through its device. */
export async function openRemoteTerminal(
  ids: { deviceId: string; sessionId: string },
  ref: SessionRef,
  options: ApiOptions = {},
): Promise<Ticketed | ApiFailure> {
  const fetchFn = options.fetchFn ?? ((input: string, init?: RequestInit) => fetch(input, init));
  if (ref.provider !== "claude" && ref.provider !== "codex") return { ok: false, status: 409, error: t("board.devices.notAttachable") };
  let res: Response;
  try {
    res = await fetchFn(DEVICE_WORKSPACE_ROUTE, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: ids.deviceId, action: "open", sessionId: ids.sessionId, provider: ref.provider }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch {
    return { ok: false, status: null, error: t(options.signal?.aborted ? "board.api.cancelled" : "board.api.unreachable") };
  }
  const body: unknown = await res.json().catch(() => null);
  const ticket = body && typeof body === "object" ? (body as Record<string, unknown>).ticket : null;
  if (res.ok && (body as { ok?: unknown } | null)?.ok === true && typeof ticket === "string" && TICKET.test(ticket)) {
    const facts = remotePaneFacts(`remote:${ids.deviceId}:${ids.sessionId}`);
    if (facts?.state) rememberRemotePane(`remote:${ids.deviceId}:${ids.sessionId}`, facts);
    return { ok: true, ticket, target: { ...REMOTE_TARGET } };
  }
  // A typed refusal is the device's state, not a moment to wait out: a card
  // with Try again, never the reconnect loop a 503 starts.
  return { ok: false, status: res.ok ? 409 : res.status, error: t(remoteRefusal(body)) };
}

/** The pane's open: through the device for a remote row id, else this machine's engine. */
export function openAnywhere(ref: SessionRef, options: ApiOptions = {}, size?: PaneSize, colours?: PaneColours): Promise<Ticketed | NotAttachable | ApiFailure> {
  const ids = parseRemoteRowId(ref.sessionId);
  return ids ? openRemoteTerminal(ids, ref, options) : openTerminal(ref, options, size, colours);
}

/** Reopen: a remote session is opened again where it runs; nothing is
 *  adopted onto this machine. */
export function adoptAnywhere(ref: SessionRef, options: ApiOptions = {}, size?: PaneSize, colours?: PaneColours): Promise<Ticketed | ApiFailure> {
  const ids = parseRemoteRowId(ref.sessionId);
  return ids ? openRemoteTerminal(ids, ref, options) : adoptTerminal(ref, options, size, colours);
}
