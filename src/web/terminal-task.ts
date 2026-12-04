// The two hand-offs a session started on a task needs between the page's parts.
//
// FIRST MESSAGE, ONCE. A launch's first message is kept by the launch key and
// taken the first time that session is drawn live, so a reconnect, a reload or
// a Try again, which reach the same agent by the same key, never send it a
// second time. It is never stored: a page that reloads before the agent came
// up opens a session with nothing said to it.
//
// THE TASK NEW SESSION OPENS ON. Where a panel's row asks for a new session
// on its task, the task waits here for the form to take it as it opens.
import type { TaskRef, TaskStart } from "./session-task";

const pending = new Map<string, TaskStart>();
const MAX_PENDING = 8;

/** Keep `task` for the session launched with `key`. */
export function holdFirstMessage(key: string, task: TaskStart): void {
  if (!key || !task.prompt) return;
  pending.delete(key);
  pending.set(key, task);
  while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value!);
}

/** The first message for the session launched with `key`, at most once. */
export function takeFirstMessage(key: string): TaskStart | null {
  const task = pending.get(key) ?? null;
  pending.delete(key);
  return task;
}

let asked: TaskRef | null = null;

/** A panel asks for New session on `task`. */
export function askNewSessionOn(task: TaskRef): void {
  asked = task;
}

/** The task the form opens on, if one was asked for. */
export function askedTask(): TaskRef | null {
  return asked;
}

/** The form has opened on it: it is not asked again. */
export function clearAskedTask(): void {
  asked = null;
}
