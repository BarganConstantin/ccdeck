// The plain terminals in the Sessions list: one "Terminals" group at the end of
// this device's groups, drawn only while at least one terminal exists. A
// terminal counts when it is open in a tab of a Workspace pane, or when it runs
// on in the deck with no tab (closing a tab leaves its shell running). One that
// has ended is not listed.
//
// The running ones come from the deck (terminal-api.ts listShells), which
// answers only on this machine's own page; where it refuses, the list shows
// the terminals open in panes alone.
import { useEffect, useState } from "react";
import { homeRelativePath } from "./account-project-paths";
import { endTerminal, listShells, type StartedShell } from "./terminal-api";
import { terminalDevice } from "./terminal-typed";
import { terminalTitle } from "./shell-titles";
import { onPageReturn, returnQueued, RETURN_ORDER } from "./page-return";

export interface ShellListRow {
  key: string;
  cwd: string;
  /** In a pane's tab now; else it runs in the deck with no tab. */
  open: boolean;
}

/** How often a list that is open and on screen asks again, on top of the asks
 *  a change of open terminals and a return to the page cause. */
export const SHELL_POLL_MS = 20_000;

/** The rows, in the order drawn: the terminals open in panes (pane order),
 *  then the ones running with no tab, newest first as the deck says them. */
export function shellListRows(open: readonly { key: string; cwd: string }[], running: readonly StartedShell[]): ShellListRow[] {
  const rows: ShellListRow[] = [];
  const seen = new Set<string>();
  for (const s of open) {
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    rows.push({ key: s.key, cwd: s.cwd, open: true });
  }
  for (const s of running) {
    if (!s.live || seen.has(s.key)) continue;
    seen.add(s.key);
    rows.push({ key: s.key, cwd: s.cwd, open: false });
  }
  return rows;
}

/** End terminal from the list: the deck's own route, the one the pane's
 *  End terminal uses (terminal-api.ts endTerminal). */
export const endListedShell = (name: string) => endTerminal(name);

/** The folder's last name, either separator, trailing ones ignored. */
function folderOf(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1]! : path;
}

/** A path cut to `max` characters from the front, keeping the end, which is
 *  what tells two folders apart: "…/personal/ccdeck". */
function cutPath(path: string, max: number): string {
  if (path.length <= max) return path;
  const parts = path.split("/").filter(Boolean);
  const two = parts.slice(-2).join("/");
  if (two.length + 2 <= max) return `…/${two}`;
  const last = parts[parts.length - 1] ?? path;
  return last.length + 2 <= max ? `…/${last}` : `…/${last.slice(0, Math.max(1, max - 3))}…`;
}

/** The name a terminal has when nobody has named it: the one it opened for a
 *  device carries ("SSH · home", `deviceName` says it), else its folder. What
 *  a Rename's reset gives back. */
export function shellDefaultName(row: ShellListRow, deviceName: (device: string) => string): string {
  const device = terminalDevice(row.key);
  return device ? deviceName(device) : folderOf(row.cwd);
}

/** A row's words: the name the reader gave the terminal (shell-titles.ts),
 *  else its default; and the folder as the row has room for it. */
export function shellRowWords(row: ShellListRow, deviceName: (device: string) => string): { name: string; path: string } {
  return {
    name: terminalTitle(row.key) ?? shellDefaultName(row, deviceName),
    path: cutPath(homeRelativePath(row.cwd), 40),
  };
}

const sameShells = (a: readonly StartedShell[], b: readonly StartedShell[]) =>
  a.length === b.length && a.every((s, i) => s.key === b[i]!.key && s.cwd === b[i]!.cwd);

/** The shells running in the deck, asked while `on`: at once, whenever
 *  `changes` changes (the terminals open in panes), when the page is shown or
 *  focused again, and every SHELL_POLL_MS while `polling`. A refusal or no
 *  answer is none. Every ask in flight is dropped when the list goes. */
export function useRunningShellList(on: boolean, changes: string, polling: boolean): StartedShell[] {
  const [running, setRunning] = useState<StartedShell[]>([]);
  useEffect(() => {
    if (!on) { setRunning(prev => (prev.length ? [] : prev)); return; }
    let controller: AbortController | null = null;
    const ask = () => {
      controller?.abort();
      const mine = new AbortController();
      controller = mine;
      void listShells({ signal: mine.signal }).then(said => {
        if (mine.signal.aborted) return;
        const live = said.ok ? said.shells.filter(s => s.live) : [];
        setRunning(prev => (sameShells(prev, live) ? prev : live));
      }).catch(() => {});
    };
    const wake = () => { if (document.visibilityState !== "hidden") ask(); };
    ask();
    const unreturn = onPageReturn(wake, { order: RETURN_ORDER.shellRows });
    // A poll that lands while the return's read waits in line leaves it to that read.
    const timer = polling ? window.setInterval(() => { if (!returnQueued(wake)) wake(); }, SHELL_POLL_MS) : undefined;
    return () => {
      controller?.abort();
      unreturn();
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [on, changes, polling]);
  return running;
}
