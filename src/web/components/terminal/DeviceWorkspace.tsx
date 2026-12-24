import { useEffect, useMemo, useRef, useState } from "react";
import type { DeviceWorkspaceSubject } from "../../device-workspace";
import { useT, type MessageKey } from "../../i18n";
import { paletteReader, type Palette } from "../../palette";
import { terminalTheme } from "../../terminal-palette";
import { connectTerminal, type TerminalConnection } from "../../terminal-protocol";
import { deviceImageSentence, devicePictures } from "../../remote-image";
import { mountXterm, TERMINAL_FONT_TOKEN, type StageTerminal } from "../../use-terminal-session";
import { Button } from "../ui/button";
import { KitIcon } from "../kit-icons";

/** How long a notice stays, as the Term pane's does (TerminalStage). */
const NOTICE_MS = 6000;

const errors: Record<string, MessageKey> = {
  workspace_unsupported: "board.devices.update",
  no_deck: "board.devices.remote",
  "no-terminal": "board.devices.workspaceUnavailable",
  "engine-unavailable": "board.devices.workspaceUnavailable",
  terminal_unavailable: "board.devices.workspaceUnavailable",
  "tmux-missing": "board.devices.tmuxMissing",
  not_attachable: "board.devices.notAttachable",
  session_unavailable: "board.devices.notAttachable",
  "bad-cwd": "board.devices.remoteFolder",
  "folder-missing": "board.devices.remoteFolder",
  "folder-denied": "board.devices.remoteFolder",
  "folder-unreachable": "board.devices.remoteFolder",
  host_key_changed: "board.devices.keyChanged",
  host_key_unknown: "board.devices.verify",
  auth_failed: "board.devices.auth",
  unreachable: "board.devices.unreachable",
};

export default function DeviceWorkspace({ subject, palette, phone, onClose, onDevices }: {
  subject: DeviceWorkspaceSubject;
  palette: Palette;
  phone: boolean;
  onClose: () => void;
  onDevices: () => void;
}) {
  const t = useT();
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<StageTerminal | null>(null);
  const theme = useMemo(() => terminalTheme(paletteReader(palette), "--sunken"), [palette]);
  const latestTheme = useRef(theme);
  const fontFamily = paletteReader(palette)(TERMINAL_FONT_TOKEN).trim() || "monospace";
  latestTheme.current = theme;
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<"connecting" | "live" | "lost" | "ended">("connecting");
  const [error, setError] = useState<MessageKey | null>(null);
  // A picture's word for the reader: what became of it, or that it is on its way.
  const [notice, setNotice] = useState<string | null>(null);
  const [sendingImages, setSendingImages] = useState(0);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => { terminal.current?.setTheme(theme); }, [theme]);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const abort = new AbortController();
    let term: StageTerminal | null = null;
    let conn: TerminalConnection | null = null;
    let paneOwnsSize = false;
    let parsed = 0;
    // Whether the view is connected now; state would be stale in this closure.
    let live = false;
    const pictures = devicePictures({
      deviceId: subject.id,
      device: subject.device,
      signal: abort.signal,
      paste: text => {
        if (!live || !conn) return false;
        conn.sendPaste(text);
        return true;
      },
      notice: text => setNotice(text),
      sending: count => setSendingImages(count),
      notPasted: t("board.devices.image.notPasted", { device: subject.device }),
    });
    let lastSize = "";
    const fit = () => {
      const cell = term?.cell();
      if (!cell || !conn || paneOwnsSize) return;
      const cols = Math.max(2, Math.min(300, Math.floor(element.clientWidth / cell.w)));
      const rows = Math.max(2, Math.min(150, Math.floor(element.clientHeight / cell.h)));
      const size = `${cols}:${rows}`;
      if (size === lastSize) return;
      lastSize = size;
      conn.sendSize(cols, rows);
    };
    const lose = (key: MessageKey) => {
      live = false;
      if (abort.signal.aborted) return;
      setError(key);
      setPhase("lost");
    };
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    setPhase("connecting");
    setError(null);
    setNotice(null);
    setSendingImages(0);
    void (async () => {
      term = await mountXterm(element, {
        cols: 80, rows: 24, theme: latestTheme.current, fontFamily,
      }, {
        onInput: data => { conn?.sendInput(data); },
        onBinary: data => { conn?.sendInput(Uint8Array.from(data, c => c.charCodeAt(0))); },
        onPaste: text => { conn?.sendPaste(text); },
        // A picture goes to the device the session runs on; ^V or a path from
        // this machine would mean nothing there.
        imagesElsewhere: () => pictures,
        onKey: () => true,
        onFocusChange: () => {},
        onRender: fit,
      });
      if (abort.signal.aborted) { term.dispose(); return; }
      terminal.current = term;
      const { id, action } = subject;
      const params = action === "open" ? { sessionId: subject.sessionId, provider: subject.provider }
        : { key: subject.key, cwd: subject.cwd, agent: subject.agent };
      const response = await fetch("/api/devices/workspace", {
        method: "POST", signal: abort.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action, ...params }),
      });
      const reply = await response.json();
      if (abort.signal.aborted) return;
      if (!response.ok || reply.ok !== true || typeof reply.ticket !== "string") {
        lose(errors[reply.code] ?? errors[reply.type] ?? "board.devices.failed");
        return;
      }
      const write = (bytes: Uint8Array) => term?.write(bytes, () => {
        if (abort.signal.aborted) return;
        parsed += bytes.byteLength;
        conn?.sendAck(parsed);
      });
      conn = connectTerminal({
        ticket: reply.ticket,
        onHello: hello => { paneOwnsSize = hello.sizeOwner === "pane"; },
        onReset: reset => {
          term?.reset();
          term?.resize(reset.cols, reset.rows);
          write(reset.seed);
          live = true;
          setPhase("live");
        },
        onData: bytes => { write(bytes); live = true; setPhase("live"); },
        onSize: ({ cols, rows }) => term?.resize(cols, rows),
        onTmux: version => term?.tmuxVersion(version),
        onReplies: kinds => term?.viewAnswers(kinds),
        onExit: exit => {
          live = false;
          if (exit.reason === "ended") setPhase("ended");
          else lose("board.devices.workspaceLost");
        },
        onError: () => lose("board.devices.workspaceLost"),
      });
      fit();
      if (!lastSize) conn.sendSize(80, 24);
    })().catch(() => lose("board.devices.failed"));

    return () => {
      abort.abort();
      observer.disconnect();
      conn?.close();
      terminal.current = null;
      term?.dispose();
    };
  }, [subject, attempt, fontFamily]);

  const who = (subject.action === "open" ? subject.provider : subject.agent) === "claude" ? "Claude Code" : "Codex";
  return (
    <div className="stage-dock" data-fill="" data-phase="open">
      <div className="stage-in">
        <section className="ts-stage" data-fill="" data-takeover={phone || undefined} aria-label={`${subject.title} · ${subject.device}`}>
          <header className="ts-head">
            <div className="ts-id device-workspace-id">
              <span className="ts-name" title={subject.title}>{subject.title}</span>
              <span className="ts-meta">{subject.device} · {who}</span>
            </div>
            <Button variant="ghost" onClick={onDevices}>{t("board.devices.title")}</Button>
            <Button variant="ghost" size="icon" onClick={onClose} aria-label={t("common.close")}>
              <KitIcon name="close" />
            </Button>
          </header>
          <div className="ts-body">
            <div ref={host} className="ts-host device-workspace-host" data-terminal-panel=""
              data-terminal-name={subject.title} data-shown={phase === "live" || phase === "ended" ? "" : undefined} />
            {phase !== "live" && (
              <div className="device-workspace-note" role="status">
                {phase === "connecting" ? t("board.devices.connecting") : phase === "ended" ? t("board.stage.phrase.ended")
                  : <><span>{t(error ?? "board.devices.workspaceLost")}</span>
                    <Button onClick={() => setAttempt(value => value + 1)}>{t("board.stage.tryAgain")}</Button></>}
              </div>
            )}
            {/* What became of a picture, over the overlay too: a picture not pasted
                because the view lost its link is said, not hidden. */}
            {(notice || (phase === "live" && sendingImages > 0)) && (
              <div className="device-workspace-picture-note" role="status" aria-live="polite">
                {notice ?? t("board.devices.image.sending", { count: sendingImages })}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
