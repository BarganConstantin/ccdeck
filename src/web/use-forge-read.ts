// A GitHub or GitLab panel's reads, as React state (#2179).
//
// forge-panel.ts keeps every answer for the page's life, keyed by the
// connection and the read's path; these hooks are how a component asks. They
// draw what was kept at once, ask again only when it is older than FRESH_MS
// (or the panel's Refresh bumps `refresh`), cancel a read the component no
// longer wants, and keep the last answer on screen when a refresh fails.
//
// A LIST IS ITS PAGES. useForgePages keeps the pages already loaded together,
// so "Load more" appends and re-opening the panel shows everything that was
// loaded; a refresh asks for the first page again and starts over from it,
// because a list that has moved under the reader is not continued from an old
// cursor.
import { useCallback, useEffect, useRef, useState } from "react";
import { t as tGlobal } from "./i18n";
import type { ForgeErrorInfo, Page } from "./forge-types";
import {
  fetchForge, forgeReadPath, ForgeReadError, isStale, keepRead, keptRead, readDue, type ForgeApi, type Kept,
} from "./forge-panel";
import { selfPressAccepted } from "./panel-press";

// ONE READ IN FLIGHT PER ADDRESS. Two components asking for the same read (a
// list and its counts, a tab and the timer's background read) share one
// request; it is cancelled only when every one that asked has gone, checked
// after the commit so a read that is being re-asked is not cancelled and
// started over.
interface Flight { promise: Promise<unknown>; controller: AbortController; users: number }
const flights = new Map<string, Flight>();

function joinFlight<T>(key: string, start: (signal: AbortSignal) => Promise<T>): { promise: Promise<T>; leave: () => void } {
  let flight = flights.get(key);
  if (!flight || flight.controller.signal.aborted) {
    const controller = new AbortController();
    const made: Flight = { promise: start(controller.signal), controller, users: 0 };
    const clear = () => { if (flights.get(key) === made) flights.delete(key); };
    made.promise.then(clear, clear);
    flights.set(key, made);
    flight = made;
  }
  const joined = flight;
  joined.users++;
  let left = false;
  return {
    promise: joined.promise as Promise<T>,
    leave: () => {
      if (left) return;
      left = true;
      joined.users--;
      queueMicrotask(() => {
        if (joined.users > 0) return;
        joined.controller.abort();
        if (flights.get(key) === joined) flights.delete(key);
      });
    },
  };
}

export interface ForgeReadState<T> {
  data: T | null;
  error: ForgeErrorInfo | null;
  loading: boolean;
  loadedAt: number | null;
  /** Drawn from an answer whose latest refresh failed. */
  stale: boolean;
}

type Params = Record<string, string | number | null | undefined>;

function errorInfo(err: unknown): ForgeErrorInfo {
  return err instanceof ForgeReadError ? err.info : { kind: "upstream", message: tGlobal("forge.err.readFailed") };
}

/**
 * One read. `read` null asks nothing (a detail with nothing selected).
 * `scope` is the connection (`kind:connId`), so two connections never share
 * an answer; `refresh` is the panel's Refresh counter.
 */
export function useForgeRead<T>(api: ForgeApi, scope: string, read: string | null, params: Params = {}, refresh = 0): ForgeReadState<T> & { reload: () => void } {
  const path = read ? forgeReadPath(read, params) : null;
  const key = path ? `${scope}\n${path}` : null;
  const [state, setState] = useState<{ key: string | null; read: ForgeReadState<T> }>(() => ({ key, read: view<T>(key ? keptRead<T>(key) : null, false) }));
  const [forced, setForced] = useState(0);
  const lastRefresh = useRef(refresh);

  useEffect(() => {
    if (!key || !path) {
      setState({ key, read: view<T>(null, false) });
      return;
    }
    const entry = keptRead<T>(key);
    const force = forced > 0 || refresh !== lastRefresh.current;
    lastRefresh.current = refresh;
    if (!readDue(entry, Date.now(), force)) {
      setState({ key, read: view(entry, false) });
      return;
    }
    setState({ key, read: view(entry, true) });
    const controller = new AbortController();
    const flight = joinFlight(key, signal => fetchForge<T>(api, path, signal));
    flight.promise.then(
      data => {
        if (controller.signal.aborted) return;
        const next: Kept<T> = { data, loadedAt: Date.now(), error: null };
        keepRead(key, next);
        setState({ key, read: view(next, false) });
      },
      err => {
        if (controller.signal.aborted || (err as Error)?.name === "AbortError") return;
        const next: Kept<T> = { ...keptRead<T>(key), error: errorInfo(err) };
        keepRead(key, next);
        setState({ key, read: view(next, false) });
      },
    );
    return () => { controller.abort(); flight.leave(); };
  }, [api, key, path, refresh, forced]);

  const reload = useCallback(() => setForced(n => n + 1), []);
  // Another read (another project, another filter) draws what was kept for
  // it at once, never the last read's answer for a render: a list that says
  // which rows it drew must not name the other project's.
  const kept = state.key === key || !key ? null : keptRead<T>(key);
  const shown = state.key === key ? state.read : view<T>(kept, kept != null && readDue(kept, Date.now()));
  return { ...shown, reload };
}

function view<T>(entry: Kept<T> | null, loading: boolean): ForgeReadState<T> {
  return {
    data: entry?.data ?? null,
    error: entry?.error ?? null,
    loading,
    loadedAt: entry?.loadedAt ?? null,
    stale: entry ? isStale(entry) : false,
  };
}

export interface ForgePagesState<T> extends ForgeReadState<Page<T>> {
  /** Asking for the next page right now. */
  loadingMore: boolean;
  /** The next page failed; the loaded ones stay. */
  moreError: ForgeErrorInfo | null;
  loadMore: () => void;
  reload: () => void;
}

/**
 * A paged list: the first page through useForgeRead (kept, refreshed), and
 * every page after it appended on "Load more" and kept with it.
 */
export function useForgePages<T>(api: ForgeApi, scope: string, read: string | null, params: Params = {}, refresh = 0): ForgePagesState<T> {
  const first = useForgeRead<Page<T>>(api, scope, read, params, refresh);
  const path = read ? forgeReadPath(read, params) : null;
  const key = path ? `${scope}\n${path}\nmore` : null;
  const [more, setMore] = useState<{ key: string | null; items: T[]; next: string | null | undefined; base: number | null }>(
    () => ({ key, ...restoreMore<T>(key) }),
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<ForgeErrorInfo | null>(null);
  // Load more stays pressable while its page is out (#620): the second press
  // is refused here, off a ref, because the state a handler closed over is a
  // render old and a quick second press would ask for the same page twice.
  const busyRef = useRef(false);
  const pageRequest = useRef<AbortController | null>(null);

  // Another list starts the pages over, unless it is the same answer the
  // appended pages were loaded after. A refresh of the same list swaps in the
  // new first page and keeps the pages already loaded below it (less any row
  // the new first page now holds), so a background read never shortens the
  // list under the reader's scroll.
  const firstAt = first.loadedAt;
  const firstItems = first.data?.items;
  useEffect(() => {
    setMoreError(null);
    const saved = restoreMore<T>(key);
    setMore(m => {
      if (saved.base != null && saved.base === firstAt) return { key, ...saved };
      if (m.key === key && m.items.length > 0 && firstItems) {
        const have = new Set(firstItems.map(identityOf).filter((id): id is string => id != null));
        const items = m.items.filter(item => { const id = identityOf(item); return id == null || !have.has(id); });
        const kept = { key, items, next: m.next, base: firstAt };
        keepRead(key!, { data: kept, loadedAt: Date.now(), error: null });
        return kept;
      }
      return { key, items: [], next: undefined, base: firstAt };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, firstAt]);

  useEffect(() => {
    busyRef.current = false;
    setLoadingMore(false);
    return () => {
      pageRequest.current?.abort();
      pageRequest.current = null;
      busyRef.current = false;
    };
  }, [api, key, firstAt]);

  const next = more.next !== undefined ? more.next : first.data?.next ?? null;
  const loadMore = useCallback(() => {
    if (!read || !next || !key || !selfPressAccepted(busyRef.current)) return;
    busyRef.current = true;
    const controller = new AbortController();
    pageRequest.current = controller;
    setLoadingMore(true);
    setMoreError(null);
    fetchForge<Page<T>>(api, forgeReadPath(read, { ...params, cursor: next }), controller.signal).then(
      page => {
        if (controller.signal.aborted || pageRequest.current !== controller) return;
        setMore(m => {
          const updated = { key, items: [...m.items, ...page.items], next: page.next, base: m.base ?? firstAt };
          keepRead(key, { data: updated, loadedAt: Date.now(), error: null });
          return updated;
        });
      },
      err => { if (!controller.signal.aborted && pageRequest.current === controller) setMoreError(errorInfo(err)); },
    ).finally(() => {
      if (pageRequest.current !== controller) return;
      pageRequest.current = null;
      busyRef.current = false;
      setLoadingMore(false);
    });
  }, [api, read, next, key, params, firstAt]);

  const data: Page<T> | null = first.data
    ? { items: [...first.data.items, ...(more.key === key ? more.items : [])], next, total: first.data.total, ...(first.data.privateTotal !== undefined ? { privateTotal: first.data.privateTotal } : {}) }
    : null;
  return { ...first, data, loadingMore, moreError, loadMore, reload: first.reload };
}

/** What makes two rows the same one across reads, or null for a row with no identity. */
function identityOf(item: unknown): string | null {
  if (!item || typeof item !== "object") return typeof item === "string" ? item : null;
  const o = item as Record<string, unknown>;
  const own = o.id ?? o.number ?? o.sha ?? o.name ?? o.path;
  return own == null ? null : `${typeof o.repo === "string" ? o.repo : ""}\n${String(own)}`;
}

function restoreMore<T>(key: string | null): { items: T[]; next: string | null | undefined; base: number | null } {
  const saved = key ? keptRead<{ items: T[]; next: string | null; base: number | null }>(key).data : null;
  return saved ? { items: saved.items, next: saved.next, base: saved.base } : { items: [], next: undefined, base: null };
}
