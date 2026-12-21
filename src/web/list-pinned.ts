// Sessions pinned to the top of the Sessions list, the way Claude's desktop
// app pins a conversation: a group of their own, Pinned, above Needs you, in
// the order they were pinned.
//
// A PIN MOVES THE ROW AND NOTHING ELSE. The row keeps its own state: its glyph,
// its clock and its second line are the ones its usual group would draw
// (SessionList.tsx draws every row with rank(), not with the group it sits
// in), so a pinned session that starts waiting on you still says so, in the
// warn tone. It is listed once, in Pinned, never in its state's group as well
// (rail-model.ts railSlots). Going into Pinned or out of it is a group change
// like any other: held while the pointer or the keyboard is on the list, and
// played when they leave (rail-model.ts holdOrder).
//
// A PINNED ROW CANNOT BE HIDDEN. The two acts pull opposite ways, so a pinned
// row has no Hide from list: no crossed eye, and Delete on it is not the
// row's (RailParts.tsx hideOnDelete only answers a row that offers a hide).
// Delete does not unpin either: it is the key that takes things away, and a
// pin is taken off by the same press that put it on. A hidden mark another tab
// left on a pinned session loses to the pin.
//
// IT STAYS WHILE THE PIN IS ON. The board keeps only its last few finished
// sessions (board-limits.ts DONE_SESSION_CAP), and a pinned one is not among
// those it counts or evicts (board-sweeps.ts pruneDoneSessions): it stays on
// top until it is unpinned, like a pinned conversation in Claude's app.
//
// AN UNPINNED SESSION GETS ITS GRACE BACK. A pin can outlast the cap by far, so
// without this the next tick would take an old session the moment its pin came
// off, with the pointer still on the list and no Undo. For the grace a session
// gets once it finishes (DONE_SESSION_GRACE_MS) after its pin comes off, the
// sweep keeps it as it keeps a pinned one; then it is counted like any other.
// The time is stored beside the pins, so another tab's sweep keeps it too.
//
// IT GOES WITH ITS SESSION. When the session leaves the board anyway (the
// agent cap evicts it, or the board is cleared), its row leaves Pinned and the
// pin is dropped from storage, once the deck has heard its whole history: a
// session that comes back later under the same id comes back as a new one,
// not pinned.
//
// A TERMINAL CAN BE PINNED TOO. A plain terminal's row (shell-list-rows.ts) has
// the same pin and the same Pinned group, in the same list of ids, under
// `shell:<launch key>` (shellPinId): no session id has that shape, and the
// launch key is the deck's own name for the shell, the same after a page
// refresh and a deck restart for as long as the shell runs. A terminal's pin
// goes only when it is unpinned or the terminal is ended from the list (End
// terminal): a board Clear keeps it (list-marks.mjs unpinAllSessions), and a
// terminal that is not in the running list for a moment (a refresh, a restart,
// a slow tmux listing) keeps its id stored and comes back pinned. Nothing is
// drawn for a pinned terminal that is not running.
//
// A SESSION OF ANOTHER DEVICE CAN BE PINNED TOO, under its own list id
// `remote:<device id>:<session id>` (remote-pin.ts). It joins Pinned in the same
// order and is moved the same way. It outlives its row: while the device is
// away, or does not list the session, the row is drawn from a small snapshot
// kept beside the pin, dimmed, saying "offline". The pin goes only with an
// Unpin; a board Clear keeps it (list-marks.mjs unpinAllSessions).
//
// THE ORDER CAN BE CHANGED. Dragging a pinned row (Alt+Up and Alt+Down on it
// from the keyboard) moves it within Pinned and nowhere else; the new order of
// the ids is the stored one (movePinned), told to the deck like a pin.
//
// STORED as an array of ids, oldest pin first, under one agent-dag.* key beside
// the hidden marks (list-hidden.ts), capped. A store that is missing, blocked
// or holds anything else reads as nothing pinned.
import { DONE_SESSION_GRACE_MS } from "./board-limits";
import { noteMarkWritten } from "./list-marks-sync";
import { LIST_PINNED_REMOTE_KEY, cleanSnapshot, isRemotePinId, type RemotePinSnapshot } from "./remote-pin";
import { isApplePlatform } from "./platform";

export const LIST_PINNED_KEY = "agent-dag.listPinned";
/** When each recently unpinned session's pin came off: `{ id: ms }`. */
export const LIST_UNPINNED_KEY = "agent-dag.listUnpinned";

/** How many pins are kept. Pins go with their sessions, so a list never comes
 *  near it; the cap is for a store that is never pruned, and drops the oldest. */
export const LIST_PINNED_CAP = 100;

/** The pinned sessions' ids, oldest pin first. */
export type PinnedIds = readonly string[];

function capped(ids: string[]): string[] {
  return ids.length <= LIST_PINNED_CAP ? ids : ids.slice(ids.length - LIST_PINNED_CAP);
}

export function readListPinned(store: Pick<Storage, "getItem"> | null): PinnedIds {
  try {
    const value: unknown = JSON.parse(store?.getItem(LIST_PINNED_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    const ids: string[] = [];
    for (const id of value) {
      // A repeated id keeps its first place: the order is when it was pinned.
      if (typeof id === "string" && id !== "" && !ids.includes(id)) ids.push(id);
    }
    return capped(ids);
  } catch { return []; }
}

export function saveListPinned(store: Pick<Storage, "setItem"> | null, ids: PinnedIds): void {
  try { store?.setItem(LIST_PINNED_KEY, JSON.stringify(ids)); noteMarkWritten(LIST_PINNED_KEY); } catch { /* disabled storage, full quota */ }
}

/** The pins with `id` added as the newest: the SAME array when it is pinned
 *  already, so a caller can tell a change from nothing. */
export function withPinned(ids: PinnedIds, id: string): PinnedIds {
  return ids.includes(id) ? ids : capped([...ids, id]);
}

/** The snapshots of the pinned remote rows, by pin id. Read back as untrusted:
 *  an id that is not a remote pin's and a snapshot that is not one are dropped. */
export type RemoteSnapshots = Readonly<Record<string, RemotePinSnapshot>>;

export function readRemoteSnapshots(store: Pick<Storage, "getItem"> | null): RemoteSnapshots {
  const out: Record<string, RemotePinSnapshot> = Object.create(null);
  try {
    const value: unknown = JSON.parse(store?.getItem(LIST_PINNED_REMOTE_KEY) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return out;
    for (const [id, v] of Object.entries(value)) {
      const snap = cleanSnapshot(v);
      if (isRemotePinId(id) && snap) out[id] = snap;
    }
  } catch { /* missing, blocked or not JSON: none */ }
  return out;
}

export function saveRemoteSnapshots(store: Pick<Storage, "setItem"> | null, snaps: RemoteSnapshots): void {
  try { store?.setItem(LIST_PINNED_REMOTE_KEY, JSON.stringify(snaps)); noteMarkWritten(LIST_PINNED_REMOTE_KEY); } catch { /* disabled storage, full quota */ }
}

/** The pin id of a plain terminal, from the launch key the deck names it by. */
export const SHELL_PIN_PREFIX = "shell:";
export const shellPinId = (key: string): string => `${SHELL_PIN_PREFIX}${key}`;
export const isShellPinId = (id: string): boolean => id.startsWith(SHELL_PIN_PREFIX);

/** The pins with `id` moved to just before `target`, or just after it: the
 *  SAME array when it would not move (the same row, a row that is not pinned,
 *  or a place it already holds). Pins that are not drawn (a terminal that is
 *  not running) keep their places among the rest. */
export function movePinned(ids: PinnedIds, id: string, target: string, edge: "before" | "after"): PinnedIds {
  if (id === target || !ids.includes(id) || !ids.includes(target)) return ids;
  const rest = ids.filter(x => x !== id);
  const at = rest.indexOf(target) + (edge === "after" ? 1 : 0);
  const next = [...rest.slice(0, at), id, ...rest.slice(at)];
  return next.every((x, i) => x === ids[i]) ? ids : next;
}

/** Where Alt+Up (-1) or Alt+Down (1) puts `id` among the pinned rows that are
 *  drawn, in drawn order: next to the neighbour it passes. Null at the end of
 *  the group. */
export function stepPinned(drawn: readonly string[], id: string, step: -1 | 1): { target: string; edge: "before" | "after" } | null {
  const at = drawn.indexOf(id);
  const target = at < 0 ? undefined : drawn[at + step];
  return target === undefined ? null : { target, edge: step < 0 ? "before" : "after" };
}

/** The pins without `drop`: the SAME array when none of them was pinned. */
export function withoutPinned(ids: PinnedIds, drop: Iterable<string>): PinnedIds {
  const gone = new Set(drop);
  return ids.some(id => gone.has(id)) ? ids.filter(id => !gone.has(id)) : ids;
}

/** Pinned if it was not, not pinned if it was. */
export function togglePinned(ids: PinnedIds, id: string): PinnedIds {
  return ids.includes(id) ? withoutPinned(ids, [id]) : withPinned(ids, id);
}

/** The unpin times in storage; anything else in it reads as none. */
function readUnpinned(store: Pick<Storage, "getItem"> | null): Record<string, number> {
  try {
    const value: unknown = JSON.parse(store?.getItem(LIST_UNPINNED_KEY) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const times: Record<string, number> = {};
    for (const [id, at] of Object.entries(value)) {
      if (id !== "" && typeof at === "number" && Number.isFinite(at)) times[id] = at;
    }
    return times;
  } catch { return {}; }
}

/** Notes that `id`'s pin came off at `at`, dropping the times whose grace has
 *  run out, so the record stays as short as the grace. */
export function noteUnpinned(store: Pick<Storage, "getItem" | "setItem"> | null, id: string, at: number): void {
  const times = Object.fromEntries(Object.entries(readUnpinned(store)).filter(([, t]) => at - t <= DONE_SESSION_GRACE_MS));
  times[id] = at;
  try { store?.setItem(LIST_UNPINNED_KEY, JSON.stringify(times)); noteMarkWritten(LIST_UNPINNED_KEY); } catch { /* disabled storage, full quota */ }
}

/** The sessions the board's sweep keeps whatever the cap says: the pinned
 *  ones, and the ones unpinned less than the grace ago. */
export function sweepKeeps(store: Pick<Storage, "getItem"> | null, now: number): Set<string> {
  const keep = new Set<string>(readListPinned(store));
  for (const [id, at] of Object.entries(readUnpinned(store))) {
    if (now - at <= DONE_SESSION_GRACE_MS) keep.add(id);
  }
  return keep;
}

/**
 * THE PIN KEY: Alt+P (⌥P on a Mac), on a focused row, pins it or takes the
 * pin off.
 *
 * P is pin's letter, but a bare P is the deck's peek, and so is Shift+P (the
 * deck reads "P" as P whatever Shift says, use-deck-shortcuts.ts); N, Shift+N
 * and L are taken too, and the few letters left free say nothing about a pin.
 * With Alt the letter is nobody's: the deck hands every Alt chord to the
 * browser before it reads a letter (shortcuts.ts isBrowserChord), and no
 * browser binds Alt+P. A chord is not a single-key shortcut, so like Delete
 * (hide) and F2 (rename) on the same row it keeps working with Settings ›
 * Keyboard's single-key switch off, and dictation never types it.
 *
 * Read as the release chord reads its X (terminal-keys.ts): by the letter where
 * the layout types a Latin one, else by the key's place. Option+P types π on a
 * Mac, and a Cyrillic layout types з on that key.
 */
export function isPinChord(e: { key: string; code?: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; repeat: boolean }): boolean {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return false;
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase() === "p";
  return e.key === "π" || e.code === "KeyP";
}

/** Alt+Up or Alt+Down on a pinned row: which way it moves, else 0. Alt is
 *  nobody's here as it is not for the pin key, and the arrows are the row's
 *  own only bare. */
export function pinStepOf(e: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; repeat?: boolean }): -1 | 0 | 1 {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return 0;
  return e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
}

/** The pin key as the keys in front of the reader label it, for its tooltip. */
export function pinChordLabel(platform: string): string {
  return isApplePlatform(platform) ? "⌥P" : "Alt+P";
}
