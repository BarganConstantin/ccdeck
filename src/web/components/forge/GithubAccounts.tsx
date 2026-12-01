import { useEffect, useRef, useState, type FormEvent } from "react";
import { useT } from "../../i18n";
import { ownMessage } from "../../own-error";
import { githubRevisionHeaders, integrationCall, resolveGithubBinding, updateGithubBinding } from "../../integrations/client";
import type { IntegrationConnection } from "../../integrations/types";
import type { ForgeRepo, Page } from "../../forge-types";

type Connection = IntegrationConnection;
export type OpenGithubRepository = (connectionId: string, repo: string) => void;
type AccountPage = { repositories: ForgeRepo[]; next: string | null; error?: string };

export function GithubRepositoryBindings({ connection, onOpen }: { connection: Connection; onOpen?: OpenGithubRepository }) {
  const t = useT();
  const [directory, setDirectory] = useState("");
  const [remote, setRemote] = useState("origin");
  const [repo, setRepo] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ error: boolean; message: string }>();
  const busyRef = useRef(false);
  const enabled = connection.enabled !== false && connection.tokenSaved;

  async function change(remove = false) {
    if (busyRef.current || !enabled || !directory.trim() || !remote.trim() || (!remove && !repo.trim())) return;
    busyRef.current = true;
    setBusy(true);
    setStatus(undefined);
    try {
      await updateGithubBinding(connection, { directory: directory.trim(), remote: remote.trim(), repo: repo.trim(), remove });
      setStatus({ error: false, message: t(remove ? "integrations.github.bindingRemoved" : "integrations.github.bindingSaved") });
    } catch (err) {
      setStatus({ error: true, message: ownMessage(err, t("integrations.settings.changeFailed")) });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function open() {
    if (!onOpen || busyRef.current || !directory.trim() || !remote.trim()) return;
    busyRef.current = true;
    setBusy(true);
    setStatus(undefined);
    try {
      const resolved = await resolveGithubBinding(directory.trim(), remote.trim());
      onOpen(resolved.connectionId, resolved.repo);
    } catch (err) {
      setStatus({ error: true, message: ownMessage(err, t("integrations.settings.changeFailed")) });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void change();
  }

  return <details className="ig-access">
    <summary>{t("integrations.github.bindings")}</summary>
    {(connection.bindings?.length ?? 0) > 0 && <ul>
      {connection.bindings?.map(({ remote: name, repo: path, id }, index) =>
        <li key={`${name}/${id}/${index}`}>{name} · {path}</li>)}
    </ul>}
    {enabled && <form onSubmit={submit}>
      <p>{t("integrations.github.bindingHelp")}</p>
      <div className="ig-form">
        <label>{t("integrations.github.localDirectory")}<input className="ig-input" value={directory} onChange={e => setDirectory(e.currentTarget.value)} required maxLength={4096} /></label>
        <label>{t("integrations.github.gitRemote")}<input className="ig-input" value={remote} onChange={e => setRemote(e.currentTarget.value)} required maxLength={100} /></label>
        <label>{t("integrations.github.repository")}<input className="ig-input" value={repo} onChange={e => setRepo(e.currentTarget.value)} required placeholder="owner/name" maxLength={200} /></label>
      </div>
      <div className="ig-form-actions">
        <button className="btn" type="submit" aria-disabled={busy || undefined}>{t("integrations.github.bind")}</button>
        <button className="btn" type="button" aria-disabled={busy || !directory.trim() || !remote.trim() || undefined} onClick={() => void change(true)}>{t("integrations.github.unbind")}</button>
        {onOpen && <button className="btn" type="button" aria-disabled={busy || !directory.trim() || !remote.trim() || undefined} onClick={() => void open()}>{t("integrations.github.openBinding")}</button>}
      </div>
    </form>}
    {status && <p className="ig-note" role={status.error ? "alert" : "status"}>{status.message}</p>}
  </details>;
}

async function loadPage(connection: Connection, cursor: string | null, signal: AbortSignal) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  const { data } = await integrationCall<{ data: Page<ForgeRepo> }>(
    `/api/integrations/github/${encodeURIComponent(connection.id)}/repos${query}`,
    { signal, headers: githubRevisionHeaders(connection.cacheRevision) },
  );
  return data;
}

/** Browses only on demand. Each result and next cursor keeps its API account. */
export default function GithubAccounts({ connections, onOpen }: { connections: readonly Connection[]; onOpen?: OpenGithubRepository }) {
  const [open, setOpen] = useState(false);
  const t = useT();
  if (!connections.length) return null;
  return <section className="ig-access">
    <button className="btn" type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>{t("integrations.github.browse")}</button>
    {open && <GithubRepositoryList key={JSON.stringify(connections.map(({ id, cacheRevision }) => [id, cacheRevision]))} connections={connections} onOpen={onOpen} />}
  </section>;
}

function GithubRepositoryList({ connections, onOpen }: { connections: readonly Connection[]; onOpen?: OpenGithubRepository }) {
  const t = useT();
  const [account, setAccount] = useState("");
  const [org, setOrg] = useState("");
  const [search, setSearch] = useState("");
  const [pages, setPages] = useState<Record<string, AccountPage>>({});
  const mounted = useRef<AbortController>();
  const inFlight = useRef(new Set<string>());
  const apply = (id: string, update: (prev?: AccountPage) => AccountPage) => setPages(old => ({ ...old, [id]: update(old[id]) }));

  useEffect(() => {
    const controller = new AbortController();
    mounted.current = controller;
    let index = 0;
    const read = async () => {
      while (!controller.signal.aborted && index < connections.length) {
        const connection = connections[index++];
        const { id } = connection;
        try {
          const page = await loadPage(connection, null, controller.signal);
          if (!controller.signal.aborted) setPages(old => ({ ...old, [id]: { repositories: page.items, next: page.next } }));
        } catch (err) {
          if (!controller.signal.aborted) setPages(old => ({ ...old, [id]: { repositories: [], next: null, error: ownMessage(err, t("integrations.error.readConnections")) } }));
        }
      }
    };
    for (let i = 0; i < Math.min(connections.length, 3); i++) void read();
    return () => controller.abort();
    // The parent replaces this list when account identity or configuration changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function more(connection: Connection) {
    const { id } = connection;
    const signal = mounted.current?.signal;
    if (!signal || signal.aborted || inFlight.current.has(id)) return;
    inFlight.current.add(id);
    try {
      const page = await loadPage(connection, pages[id]?.next ?? null, signal);
      if (!signal.aborted) apply(id, previous => ({
        repositories: [...new Map([...(previous?.repositories ?? []), ...page.items].map(repo => [repo.id, repo])).values()],
        next: page.next,
      }));
    } catch (err) {
      if (!signal.aborted) apply(id, previous => ({
        repositories: previous?.repositories ?? [], next: previous?.next ?? null,
        error: ownMessage(err, t("integrations.error.readConnections")),
      }));
    } finally {
      inFlight.current.delete(id);
    }
  }

  const filtered = connections.filter(conn => !account || conn.id === account);
  const organizations = [...new Set(filtered.flatMap(conn => (pages[conn.id]?.repositories ?? [])
    .filter(repo => repo.ownerType === "Organization").map(repo => repo.path.split("/")[0])))].sort();
  const needle = search.trim().toLowerCase();

  return <div>
    <div className="ig-form">
      <label>{t("integrations.conn.account")}<select className="ig-input" value={account} onChange={e => { setAccount(e.currentTarget.value); setOrg(""); }}>
        <option value="">{t("integrations.github.allAccounts")}</option>
        {connections.map(conn => <option key={conn.id} value={conn.id}>{conn.name} · {conn.account.login}</option>)}
      </select></label>
      <label>{t("integrations.github.organization")}<select className="ig-input" value={org} onChange={e => setOrg(e.currentTarget.value)}>
        <option value="">{t("integrations.github.allOrganizations")}</option>
        {organizations.map(owner => <option key={owner} value={owner}>{owner}</option>)}
      </select></label>
      <label>{t("integrations.github.repository")}<input className="ig-input" value={search} onChange={e => setSearch(e.currentTarget.value)} /></label>
    </div>
    {filtered.map(conn => {
      const page = pages[conn.id];
      const repositories = page?.repositories.filter(repo => (!org || repo.path.startsWith(`${org}/`)) && repo.path.toLowerCase().includes(needle)) ?? [];
      return <section key={conn.id}>
        <h3>{conn.name} · {conn.account.login}</h3>
        {!page ? <p role="status">{t("integrations.settings.reading")}</p> : <>
          {page.error && <p role="alert">{page.error}</p>}
          {repositories.length > 0 ? <ul>{repositories.map(repo => <li key={repo.id}>
            {onOpen ? <button className="btn" type="button" onClick={() => onOpen(conn.id, repo.path)}>{repo.path}</button> : repo.path}
          </li>)}</ul> : !page.error && <p>{t("integrations.github.noRepos")}</p>}
          {(page.next || page.error) && <button className="btn" type="button" onClick={() => void more(conn)}>{t(page.error ? "integrations.retry" : "integrations.github.loadMore")}</button>}
        </>}
      </section>;
    })}
  </div>;
}
