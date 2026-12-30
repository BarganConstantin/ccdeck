// A running Claude's permission mode, changed from its pane's ⋯ menu (CCD-43).
//
// Five choices, in one list so that a further choice is one more entry: Default
// (no flag), Auto, Accept edits, Plan and Skip permission checks. A choice
// restarts the session: the deck ends the pane's tmux session, then reopens the
// SAME conversation with the new mode (terminal-api.ts adoptTerminal). The
// model and the worktree stay what they were, because a reopen never takes them.
//
// WHAT ASKS FIRST, and never more than once:
//   - Skip permission checks asks EVERY time, with New session's own words and
//     a danger button. It is never remembered and never stored anywhere: not in
//     New session's memory, not in this pane, not for the next choice.
//   - Any choice asks while the session is working, waiting (a permission or a
//     question), or when the board cannot say what it is doing, because the
//     restart stops what it is doing. An idle session restarts at once.
//   - Both at once is one question, not two.
//
// Pure, so the suite calls it as it is: the menu (components/terminal/
// PermissionMenu.tsx) draws, the controller (use-terminal-session.ts) restarts.
import type { AdoptOptions, LaunchOptions } from "./terminal-api";

export type PermissionId = "default" | "auto" | "acceptEdits" | "plan" | "skip";

/** The ids in the order the menu lists them. */
export const PERMISSION_IDS: readonly PermissionId[] = ["default", "auto", "acceptEdits", "plan", "skip"];

/** The choice that a launch's or a reopen's options stand for. */
export function permissionIdOf(options: Pick<LaunchOptions, "permissionMode" | "skipPermissions"> | null | undefined): PermissionId {
  if (options?.skipPermissions === true) return "skip";
  return options?.permissionMode ?? "default";
}

/** What the reopen is asked: nothing for Default, one key for the others. */
export function adoptOptionsFor(id: PermissionId): AdoptOptions {
  if (id === "default") return {};
  if (id === "skip") return { skipPermissions: true };
  return { permissionMode: id };
}

/** Whether the board says the session is at rest: idle, or ready for its first
 *  prompt, with nothing running on in the background. */
export function atRest(status: { state: string; background?: unknown } | null | undefined): boolean {
  return !!status && (status.state === "idle" || status.state === "ready") && !status.background;
}

/** What the confirm says, or null when the choice goes straight ahead. `skip`:
 *  the New session words and a danger button; `busy`: the session restarts and
 *  what it is doing stops. */
export interface PermissionAsk { skip: boolean; busy: boolean }

export function askBefore(id: PermissionId, status: { state: string; background?: unknown } | null | undefined): PermissionAsk | null {
  const skip = id === "skip";
  const busy = !atRest(status);
  return skip || busy ? { skip, busy } : null;
}
