// The configured servers and the connection state the selected session can report.
// Portalled to the body, as the memory file viewer is: the Inspector can be a
// sheet with a transform, which would give the fixed scrim the sheet's box.
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { currentLanguage, useT } from "../i18n";
import { MCP_CONNECTION_KEYS, MCP_SOURCE_KEYS, mcpInventory, readSessionMcpServers, type McpRow, type McpServersRead } from "../context-inventory";
import type { ContextSnapshot } from "../types";
import { Dialog, DialogHeader } from "./Dialog";
import { Loader } from "./Loader";
import PathText from "./PathText";
import { useModalDismiss, useScrimDismiss } from "./use-modal-dismiss";

const fmtN = (n: number): string => n.toLocaleString(currentLanguage());

export default function McpServersDialog({ session, codex = false, snapshot, cwd, onClose }: {
  session: string;
  codex?: boolean;
  /** The session's last /context, which says which servers were connected. */
  snapshot: ContextSnapshot | null;
  /** The project the servers are configured for. */
  cwd?: string;
  onClose: () => void;
}) {
  const t = useT();
  // No focusRef: the × is the first control, where the hook starts. Escape and
  // the focus back on the button that opened it are the hook's too.
  const dialogRef = useModalDismiss(onClose);
  const scrimPress = useScrimDismiss(onClose);
  const [read, setRead] = useState<McpServersRead | null>(null);
  const [live, setLive] = useState<McpServersRead | null>(null);
  const [checking, setChecking] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setRead(null);
    void readSessionMcpServers(session, undefined, controller.signal).then(answer => {
      if (!controller.signal.aborted) setRead(answer);
    });
    return () => {
      controller.abort();
      request.current?.abort();
      request.current = null;
    };
  }, [session]);

  const checkStatus = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setChecking(true);
    setLive(null);
    const answer = await readSessionMcpServers(session, undefined, controller.signal, true);
    if (!controller.signal.aborted) {
      request.current = null;
      setChecking(false);
      setLive(answer);
    }
  };

  const ready = read?.kind === "ready" || live?.kind === "ready";
  const rows = useMemo(() => {
    const configured = read?.kind === "ready" ? read.servers : [];
    if (live?.kind !== "ready") return mcpInventory(configured, snapshot);
    const servers = new Map(configured.map(row => [row.name, row]));
    for (const row of live.servers) {
      const config = servers.get(row.name);
      servers.set(row.name, { ...row, scope: config?.scope ?? row.scope,
        transport: config?.transport ?? row.transport, connection: row.connection ?? config?.connection });
    }
    return mcpInventory([...servers.values()], snapshot);
  }, [live, read, snapshot]);
  const status = (row: McpRow): string => {
    if (codex) return t(row.connection ? MCP_CONNECTION_KEYS[row.connection] : "insights.context.codexMcp.unknown");
    return !row.status ? "" : row.status.seen
      ? t("insights.context.mcp.connected", { count: row.status.tools, n: fmtN(row.status.tools) })
      : t("insights.context.mcp.unseen");
  };

  return createPortal(
    <Dialog scrim={scrimPress} dialogRef={dialogRef} className="ctx-inventory" labelledBy="mcp-dialog-title">
      <DialogHeader titleId="mcp-dialog-title" title={t("insights.context.mcp.title")} note={ready ? fmtN(rows.length) : undefined}
        onClose={onClose} closeLabel={t("insights.audit.closeEsc")} />
      <div className="modal-body inv-body">
        {cwd && <PathText className="inv-cwd" path={cwd} keep={2} />}
        {!codex && !snapshot && <p className="inv-note">{t("insights.context.mcp.noSnapshot")}</p>}
        {codex && read?.kind === "ready" && read.unavailable && live?.kind !== "ready" && (
          <p className="inv-note">{t("insights.context.codexMcp.configUnavailable")}</p>
        )}
        {live?.kind === "failed" && <p className="inv-note" role="status">{t("insights.context.codexMcp.liveUnavailable")}</p>}
        {((read?.kind === "ready" && read.truncated) || (live?.kind === "ready" && live.truncated)) && (
          <p className="inv-note">{t("insights.context.codexMcp.moreServers")}</p>
        )}
        {!ready ? (
          <p className="inv-state" role="status">
            {read === null && <Loader />}
            <span>{t(read === null ? "insights.context.mcp.loading" : "insights.context.mcp.failed")}</span>
          </p>
        ) : rows.length === 0 ? (
          read?.kind === "ready" && read.unavailable && live?.kind !== "ready"
            ? null : <p className="inv-state">{t("insights.context.mcp.none")}</p>
        ) : (
          <ul className="inv-list">
            {rows.map(row => (
              <li key={`${row.source}:${row.name}`} className="inv-server">
                <span className="inv-row-top">
                  <span className="inv-row-name">{row.name}</span>
                  <span className="inv-row-state">{[t(MCP_SOURCE_KEYS[row.source]), row.transport ?? ""].filter(Boolean).join(" · ")}</span>
                </span>
                {(codex || row.status) && <span className="inv-row-sub">{status(row)}</span>}
                {!!row.tools?.length && (
                  <details className="inv-server-tools">
                    <summary className="ctx-files-toggle">{t("insights.context.cat.mcpTools")} · {fmtN(row.tools.length)}{row.toolsTruncated ? "+" : ""}</summary>
                    <ul>{row.tools.map(tool => <li key={tool}>{tool}</li>)}</ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {codex ? (
        <footer className="modal-foot mf-foot">
          <span className="inv-note">{t("insights.context.codexMcp.hint")}</span>
          <button type="button" className="btn" aria-disabled={checking} onClick={() => void checkStatus()}>
            {t(checking ? "forge.loading" : "insights.context.codexMcp.check")}
          </button>
        </footer>
      ) : (
        <footer className="modal-foot">
          <span className="mf-readonly">{t("insights.context.mcp.reconnect")}</span>
        </footer>
      )}
    </Dialog>,
    document.body,
  );
}
