// Naming a session in the deck (internal #101).
//
// Saving asks the provider to rename its actual conversation, then persists
// the deck's display override. Clearing removes only the deck override.
// A provider refusal leaves the name unchanged and reports a failed save.
//
// Kept out of React, so the rules the field follows (what a press saves, which
// key does what) are tested in a plain node environment, and so the field's
// keys are named here rather than in a component.
import type { AgentNodeData } from "./types";
import { sessionListName } from "./session-display";
import { isEventOnly } from "../server/provider-ids.mjs";
import { remoteDefaultName, type RemoteSession } from "./device-groups";
import { saveTerminalTitle, terminalTitle } from "./shell-titles";
import { devicesStore } from "./use-devices";

/** The longest name kept, in characters: the server cuts there too
 *  (session-deck-names.mjs DECK_NAME_MAX). */
export const SESSION_NAME_MAX = 120;

/** What the field needs about the session it renames, read once when it opens:
 *  a field whose session changes under it saves to the one it was opened on. */
export interface RenameFacts {
  /** The provider of a session of this deck; absent for a row `save` names. */
  provider?: "claude" | "codex";
  /** What the field is keyed by: the session's id, a terminal's launch key, or
   *  a remote row's list id. */
  sessionId: string;
  /** The name drawn now: what the field opens holding. */
  current: string;
  /** The name drawn without the deck's: what a reset gives back. */
  fallback: string;
  /** The deck holds a name for it, so there is one to reset. */
  deckNamed: boolean;
  /** How this row is saved, when it is not a session of this deck (a plain
   *  terminal, a session on another machine): the field asks it instead of
   *  /api/session-name. Same answer, so the field is one field. */
  save?: (name: string | null) => Promise<SaveResult>;
}

type Renameable = Pick<AgentNodeData,
  "kind" | "sessionId" | "provider" | "deckName" | "providerSessionName" | "sessionName" | "sessionTitle" | "label" | "cwdBasename">;

/** The facts for a session the deck can name: a root with an id. A subagent is
 *  named by its task, and is left alone.
 *
 *  Claude and Codex only. A save renames the provider's own conversation
 *  first, which the deck can do for no other CLI, and sent as a Claude
 *  session's, an opencode or Copilot id would be looked up among Claude's
 *  files. So those sessions offer no Rename and keep the board's name. */
export function renameFacts(a: Renameable | null | undefined): RenameFacts | null {
  if (!a || a.kind !== "root" || typeof a.sessionId !== "string" || !a.sessionId) return null;
  if (isEventOnly(a.provider)) return null;
  const fallback = sessionListName({
    sessionName: a.providerSessionName ?? (a.deckName ? undefined : a.sessionName),
    sessionTitle: a.sessionTitle,
    label: a.label,
    cwdBasename: a.cwdBasename,
  }) ?? "";
  return {
    provider: a.provider === "codex" ? "codex" : "claude",
    sessionId: a.sessionId,
    current: sessionListName(a) ?? "",
    fallback,
    deckNamed: typeof a.deckName === "string" && a.deckName.trim() !== "",
  };
}

/** One line, its runs of space made one, cut to SESSION_NAME_MAX characters:
 *  the server's own cleaning, so what the field shows is what is kept. */
export function cleanTyped(typed: string): string {
  const one = typed.replace(/\s+/g, " ").trim();
  return Array.from(one).slice(0, SESSION_NAME_MAX).join("");
}

/** What a save of `typed` asks the deck for: nothing, when it would change
 *  nothing; a name; or null, to clear the deck's name. An empty field clears
 *  it, and so does the default name typed back, which then keeps following
 *  the provider. */
export type SaveAsk = { kind: "none" } | { kind: "save"; name: string | null };

export function saveAsk(typed: string, facts: RenameFacts): SaveAsk {
  const name = cleanTyped(typed);
  if (!name || name === facts.fallback) return facts.deckNamed ? { kind: "save", name: null } : { kind: "none" };
  if (name === facts.current) return { kind: "none" };
  return { kind: "save", name };
}

/** What a key pressed in the field does: Enter saves, Escape puts the name back
 *  as it was. Anything else is typing. A key pressed mid-composition (an IME
 *  choosing a word) is the composition's. */
export function nameFieldKey(e: { key: string; isComposing?: boolean }): "save" | "cancel" | null {
  if (e.isComposing) return null;
  if (e.key === "Enter") return "save";
  if (e.key === "Escape") return "cancel";
  return null;
}

/** Whether F2 on a focused row starts renaming it, as it does on a file in a
 *  file manager. No modifier: F2 with one is somebody else's. */
export function isRenameKey(e: { key: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }): boolean {
  return e.key === "F2" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
}

/** `reason` says why a save of a remote session failed when the field can say
 *  more than "not saved": `unsupported` is a ccdeck there too old to rename. */
export type SaveResult = { ok: true; name: string | null } | { ok: false; reason?: "unsupported" };

/** Saves for `facts`, by the way the row is named: its own `save`, else the
 *  deck's session-name route. */
export function saveNameFor(facts: RenameFacts, name: string | null, send: typeof fetch = fetch): Promise<SaveResult> {
  if (facts.save) return facts.save(name);
  return saveSessionName({ provider: facts.provider ?? "claude", sessionId: facts.sessionId }, name, send);
}

/** The facts for a plain terminal's row: keyed by its launch key, named by
 *  what the row draws (`current`), reset to the name it has with none. */
export function shellRenameFacts(key: string, current: string, fallback: string): RenameFacts {
  return {
    sessionId: key, current, fallback, deckNamed: terminalTitle(key) !== null,
    save: name => saveTerminalTitle(key, name),
  };
}

/** Names a session on another machine, there: the deck asks that machine's
 *  ccdeck over the saved SSH link (POST /api/devices/session-name). The page
 *  shows the name at once when it was kept, and the next read says the same.
 *  Never throws: a ccdeck too old to rename is `{ ok: false, reason:
 *  "unsupported" }`, any other failure `{ ok: false }`. */
export async function saveRemoteSessionName(
  target: { deviceId: string; provider: "claude" | "codex"; sessionId: string },
  name: string | null,
  send: typeof fetch = fetch,
  store = devicesStore(),
): Promise<SaveResult> {
  try {
    const res = await send("/api/devices/session-name", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: target.deviceId, provider: target.provider, sessionId: target.sessionId, name }),
    });
    const body = await res.json().catch(() => null) as { ok?: unknown; type?: unknown; name?: unknown } | null;
    if (res.ok && body?.ok === true) {
      const kept = typeof body.name === "string" && body.name ? body.name : null;
      store.renamed(target.deviceId, target.sessionId, kept);
      return { ok: true, name: kept };
    }
    return body?.type === "rename_unsupported" ? { ok: false, reason: "unsupported" } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** The facts for a session on another machine, from what that machine said
 *  of it. Claude and Codex only, as a local session is; `rowId` keys the
 *  field. `current` is the name the row draws now. */
export function remoteRenameFacts(session: RemoteSession, deviceId: string, rowId: string, current: string): RenameFacts | null {
  if (session.provider !== "claude" && session.provider !== "codex") return null;
  const provider = session.provider;
  return {
    provider, sessionId: rowId, current, fallback: remoteDefaultName(session),
    // The name there is the provider's or the deck's; either way a reset
    // clears the deck's name on that machine.
    deckNamed: session.name != null,
    save: name => saveRemoteSessionName({ deviceId, provider, sessionId: session.id }, name),
  };
}

/** Asks the deck to keep `name` for the session (null clears it). The deck
 *  announces it to every page itself, this one included; the answer only says
 *  whether it was kept. Never throws: a failure is `{ ok: false }`, and the
 *  field keeps what was typed. */
export async function saveSessionName(
  facts: { provider: "claude" | "codex"; sessionId: string },
  name: string | null,
  send: typeof fetch = fetch,
): Promise<SaveResult> {
  try {
    const write = (syncProvider: boolean) => send("/api/session-name", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: facts.provider, sessionId: facts.sessionId, name, syncProvider }),
    });
    const read = async (response: Response) =>
      await response.json().catch(() => null) as { ok?: unknown; name?: unknown; reason?: unknown } | null;

    let res = await write(true);
    let body = await read(res);
    // The server rejects native rename before writing the deck name. A
    // session without a writable Claude transcript can still have a deck name.
    if (facts.provider === "claude" && name !== null && res.status === 409 && body?.reason === "provider_name_not_saved") {
      res = await write(false);
      body = await read(res);
    }
    if (!res.ok || !body || body.ok !== true) return { ok: false };
    return { ok: true, name: typeof body.name === "string" ? body.name : null };
  } catch {
    return { ok: false };
  }
}
