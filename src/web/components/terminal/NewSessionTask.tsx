// New session's one optional "Task" row: a Jira task the new Claude or Codex
// starts on. Closed it is a single line in the form's own Options rhythm —
// "Task · Link a Jira task", or the key and title once one is picked; open it
// is the search field and the list the project picker uses, a dozen tasks at
// most. Drawn only where a Jira connection can be read, and never for a plain
// terminal. The task is read, never written: the agent is told about it in
// words (session-task.ts) and holds no token.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useT } from "../../i18n";
import { KitIcon } from "../kit-icons";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import type { TaskRef } from "../../session-task";

/** How long typing rests before the search is asked. */
export const TASK_SEARCH_DELAY_MS = 250;

interface Props {
  task: TaskRef | null;
  onTask(task: TaskRef | null): void;
  /** The tasks matching `words` (the reader's own open ones when empty). */
  search(words: string, signal: AbortSignal): Promise<TaskRef[]>;
}

export default function NewSessionTask({ task, onTask, search }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<TaskRef[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);
  const fieldRef = useRef<HTMLInputElement | null>(null);
  const searchRef = useRef(search);
  searchRef.current = search;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setFound(null);
    setFailed(false);
    const timer = setTimeout(() => {
      searchRef.current(query, controller.signal).then(list => {
        if (controller.signal.aborted) return;
        setFound(list);
        setActive(0);
      }).catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    }, query ? TASK_SEARCH_DELAY_MS : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, query]);

  const pick = (next: TaskRef) => {
    onTask(next);
    setOpen(false);
    setQuery("");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const list = found ?? [];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!list.length) return;
      e.preventDefault();
      setActive(a => (a + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (list[active]) pick(list[active]);
    } else if (e.key === "Escape") {
      // The row closes first; a second Escape closes the popover.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  const listId = "ns-task-list";
  return (
    <details className="ns-options ns-task" open={open} onToggle={e => {
      const now = (e.currentTarget as HTMLDetailsElement).open;
      if (now !== open) setOpen(now);
      if (now) requestAnimationFrame(() => fieldRef.current?.focus());
    }}>
      <summary className="ns-options-summary">
        <span>{t("board.newSession.task")}</span>
        <span className="ns-options-value ns-task-value" title={task ? `${task.key} ${task.summary}` : undefined}>
          {task ? `${task.key} ${task.summary}` : t("board.newSession.taskNone")}
        </span>
        <svg className="ns-options-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="m3 4.5 3 3 3-3" /></svg>
      </summary>
      <div className="ns-search">
        <KitIcon name="search" />
        <Input
          ref={fieldRef}
          className="ns-field"
          type="text"
          name="task-search"
          role="combobox"
          aria-expanded={(found?.length ?? 0) > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-label={t("board.newSession.taskSearch")}
          spellCheck={false}
          autoComplete="off"
          placeholder={t("board.newSession.taskSearch")}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={onKey}
        />
      </div>
      {found && found.length > 0 ? (
        <div className="ns-list" id={listId} role="listbox" aria-label={t("board.newSession.task")}>
          {found.map((item, i) => (
            <div
              key={item.key}
              className="ns-option"
              role="option"
              aria-selected={task?.key === item.key}
              data-highlighted={i === active || undefined}
              data-chosen={task?.key === item.key || undefined}
              title={`${item.key} ${item.summary}`}
              onMouseDown={e => e.preventDefault()}
              onClick={() => pick(item)}
            >
              <span className="ns-project-copy">
                <span className="ns-name">{item.summary}</span>
                <span className="ns-path">{[item.key, item.type, item.status].filter(Boolean).join(" · ")}</span>
              </span>
              {task?.key === item.key && (
                <svg className="ns-check" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="M2.5 6.5l2.25 2.25L9.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className="ns-empty" role="status" id={listId}>
          {failed ? t("board.newSession.taskError") : found === null ? t("board.newSession.taskLoading") : t("board.newSession.taskEmpty")}
        </p>
      )}
      {task && <Button variant="ghost" className="ns-choose" onClick={() => { onTask(null); setOpen(false); }}>{t("board.newSession.taskRemove")}</Button>}
    </details>
  );
}
