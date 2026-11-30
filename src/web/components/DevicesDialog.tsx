import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import type { DeviceWorkspaceSubject } from "../device-workspace";
import { useT, type MessageKey } from "../i18n";
import { deviceStatus } from "../device-groups";
import { devicesStore } from "../use-devices";
import { Dialog, DialogHeader } from "./Dialog";
import ProviderAvatar from "./ProviderAvatar";
import { Loader } from "./Loader";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { useModalDismiss, useScrimDismiss } from "./use-modal-dismiss";
import type { Row } from "./SessionList";
import type { Provider } from "../types";

type Device = {
  id: string;
  name: string;
  alias?: string;
  host?: string;
  user?: string;
  port?: number;
  link: { state: "offline" | "connecting" | "connected"; last?: string | null };
};
type RemoteSession = {
  key: string;
  id: string;
  name: string | null;
  project: string | null;
  provider: string | null;
  state: "working" | "waiting" | "ended" | "idle";
  waiting?: { kind: string } | null;
};
type Draft = { name?: string } & ({ alias: string } | { host: string; user: string; port?: number });
type Reply = {
  ok: boolean;
  type?: string;
  error?: string;
  confirm?: string;
  passwordAvailable?: boolean;
  url?: string;
  keys?: { keyType: string; fingerprint: string }[];
  devices?: Device[];
  device?: Device;
  sessions?: RemoteSession[];
};

async function request(path: string, signal: AbortSignal, body?: object): Promise<Reply> {
  try {
    const response = await fetch(`/api/devices${path}`, body ? {
      method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    } : { signal, cache: "no-store" });
    const reply = await response.json() as Reply;
    return response.ok ? reply : { ok: false, error: reply.error };
  } catch {
    return { ok: false };
  }
}

const errorKeys: Record<string, MessageKey> = {
  auth_failed: "board.devices.auth",
  password_rejected: "board.devices.passwordRejected",
  password_invalid: "board.devices.passwordRejected",
  password_unsupported: "board.devices.passwordUnavailable",
  password_unavailable: "board.devices.passwordUnavailable",
  password_busy: "board.devices.passwordUnavailable",
  key_install_failed: "board.devices.keyInstallFailed",
  key_verify_failed: "board.devices.keyInstallFailed",
  unreachable: "board.devices.unreachable",
  no_remote_ccdeck: "board.devices.remote",
  version_too_old: "board.devices.update",
  ssh_missing: "board.devices.sshMissing",
  host_key_changed: "board.devices.keyChanged",
  trust_expired: "board.devices.expired",
  duplicate: "board.devices.duplicate",
  invalid: "board.devices.invalid",
};
const approvalUrl = (reply: Reply) => reply.type === "tailscale_approval"
  && reply.url && /^https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9_-]{6,128}$/.test(reply.url) ? reply.url : null;

type Tone = "active" | "ok" | "done" | "warn" | "err" | "idle";
type Word = { key: MessageKey; tone: Tone };

/** A device's connection as one word and one tone: the same states the
 *  Sessions list gives a device header, said in the same words. */
function deviceWord(device: Device): Word {
  const { status, reason } = deviceStatus(device.link);
  if (status === "connected") return { key: "board.devices.connected", tone: "ok" };
  if (status === "connecting") return { key: "board.devices.connecting", tone: "active" };
  if (status === "needs-setup") return { key: "board.devices.needsSetup", tone: "warn" };
  if (status === "error") return { key: "board.devices.readFailed", tone: "err" };
  return reason === "unreachable" ? { key: "board.devices.unreachableShort", tone: "err" } : { key: "board.devices.offline", tone: "idle" };
}
/** A session's state, worded as the Sessions list words its groups: a running
 *  turn is Working, a permission or a question is Needs you, the rest is Done. */
function sessionWord(row: RemoteSession): Word {
  if (row.state === "working") return { key: "board.railGroup.working", tone: "active" };
  if (row.state === "waiting" && (row.waiting?.kind === "permission" || row.waiting?.kind === "asked")) {
    return { key: "board.railGroup.needs", tone: "warn" };
  }
  return { key: "board.railGroup.done", tone: "done" };
}
/** The state's mark and its word, always both: colour never carries it alone. */
function StateChip({ word, label }: { word: Word; label: string }) {
  return <span className="devices-state" data-tone={word.tone}><span className="devices-dot" data-tone={word.tone} aria-hidden="true" />{label}</span>;
}
const providerOf = (value: string | null | undefined) => value === "claude" || value === "codex" ? value : undefined;
/** Provider mark, then the title above its project: the one shape every row here has. */
function SessionMain({ title, meta, provider }: { title: string; meta: string; provider: Provider | undefined }) {
  return <>
    {provider ? <ProviderAvatar provider={provider} /> : <span className="devices-mark-gap" aria-hidden="true" />}
    <span className="devices-session-title" title={title}>{title}</span>
    {meta && <span className="devices-session-meta" title={meta}>{meta}</span>}
  </>;
}
const destination = ({ alias, user, host, port }: Device) => alias ?? `${user}@${host}${port ? `:${port}` : ""}`;
const providerName = (value: string | null | undefined) => value === "claude" ? "Claude Code" : value === "codex" ? "Codex" : value;

export default function DevicesDialog({ local, onOpenLocal, onWorkspace, onClose, initialDeviceId, startNew }: {
  local: Row[];
  /** Open on this device, from its group in the Sessions list. */
  initialDeviceId?: string;
  /** With `initialDeviceId`: on its new-session form. */
  startNew?: boolean;
  onOpenLocal: (id: string) => void;
  onWorkspace?: (subject: DeviceWorkspaceSubject) => void;
  onClose: () => void;
}) {
  const t = useT();
  const dialogRef = useModalDismiss(onClose);
  const scrim = useScrimDismiss(onClose);
  const operation = useRef<AbortController | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const trustCancel = useRef<HTMLButtonElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [watching, setWatching] = useState<string | null>(null);
  const [sessions, setSessions] = useState<RemoteSession[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [adding, setAdding] = useState(false);
  const [starting, setStarting] = useState(false);
  const [launchAgent, setLaunchAgent] = useState<"claude" | "codex">("claude");
  const [addressType, setAddressType] = useState<"alias" | "host">("alias");
  const [challenge, setChallenge] = useState<{ reply: Reply; draft?: Draft; device?: Device } | null>(null);
  const [passwordDraft, setPasswordDraft] = useState<Draft | null>(null);
  const [approval, setApproval] = useState<{ url: string; draft?: Draft; device?: Device } | null>(null);
  const [awaitingApproval, setAwaitingApproval] = useState(false);
  // Bumped when a password is rejected; the field is focused again once the
  // check is over, so the next try can be typed straight away.
  const [passwordRetry, setPasswordRetry] = useState(0);
  const approvalLink = useRef<HTMLAnchorElement>(null);
  const remote = devices.find(device => device.id === selected);

  useEffect(() => {
    if (challenge) trustCancel.current?.focus();
    else if (approval) approvalLink.current?.focus();
    else if (passwordDraft) passwordField.current?.focus();
    else if (adding) nameField.current?.focus();
  }, [adding, challenge, passwordDraft, approval]);

  useEffect(() => {
    if (passwordRetry && !busy) passwordField.current?.focus();
  }, [passwordRetry, busy]);

  function start() {
    if (operation.current) return null;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError(null);
    setChallenge(null);
    return controller.signal;
  }
  function finish(signal: AbortSignal) {
    if (signal.aborted) return;
    operation.current = null;
    setBusy(false);
    // The Sessions list reads the same devices: what was added, removed or
    // connected here shows there now.
    void devicesStore().refresh();
  }
  useEffect(() => () => { void devicesStore().refresh(); }, []);
  function report(reply: Reply) {
    setError(errorKeys[reply.error ?? reply.type ?? ""] ?? "board.devices.failed");
  }
  async function refresh(signal: AbortSignal) {
    const reply = await request("", signal);
    if (!signal.aborted && reply.ok) setDevices(reply.devices ?? []);
    return reply;
  }
  useEffect(() => {
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    void refresh(controller.signal).then(reply => {
      if (controller.signal.aborted) return;
      if (!reply.ok) report(reply);
      else if (initialDeviceId && reply.devices?.some(device => device.id === initialDeviceId)) {
        setSelected(initialDeviceId);
        if (startNew && onWorkspace) setStarting(true);
      }
      finish(controller.signal);
    });
    return () => operation.current?.abort();
  }, []);

  useEffect(() => {
    if (!watching || selected !== watching) return;
    const id = watching;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    let retryDelay = 5_000;
    const schedule = (delay: number) => { timer = window.setTimeout(poll, delay); };
    async function poll() {
      if (operation.current) { schedule(5_000); return; }
      const reply = await request(`/sessions?${new URLSearchParams({ id })}`, signal);
      if (signal.aborted) return;
      if (!operation.current) {
        if (reply.ok) {
          setSessions(reply.sessions ?? []);
          setError(null);
        } else {
          setSessions(null);
          if (!remote || !showApproval(reply, { device: remote })) report(reply);
        }
        await refresh(signal);
      }
      if (signal.aborted) return;
      if (reply.ok) {
        retryDelay = 5_000;
        schedule(15_000);
      } else if (reply.type === "unreachable" || (!reply.type && !reply.error)) {
        schedule(retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30_000);
      } else setWatching(null);
    }
    schedule(15_000);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [selected, watching]);

  function select(id: string | null) {
    if (operation.current) return false;
    setSelected(id);
    setWatching(null);
    setSessions(null);
    setAdding(false);
    setStarting(false);
    setApproval(null);
    setAwaitingApproval(false);
    setPasswordDraft(null);
    setChallenge(null);
    setError(null);
    return true;
  }

  async function read(device: Device, signal: AbortSignal) {
    const reply = await request(`/sessions?${new URLSearchParams({ id: device.id })}`, signal);
    if (signal.aborted) return;
    if (reply.ok) {
      setSessions(reply.sessions ?? []);
      setWatching(device.id);
    }
    else {
      setSessions(null);
      if (reply.type === "host_key_unknown") setChallenge({ reply, device });
      else if (!showApproval(reply, { device })) {
        if (reply.type === "unreachable") setWatching(device.id);
        report(reply);
      }
    }
    await refresh(signal);
  }

  async function save(draft: Draft, signal: AbortSignal) {
    const reply = await request("/add", signal, draft);
    if (signal.aborted) return;
    if (!reply.ok || !reply.device) { report(reply); return; }
    const device = reply.device;
    setDevices(current => [...current.filter(entry => entry.id !== device.id), device]);
    setSelected(device.id);
    setAdding(false);
    setPasswordDraft(null);
    setSessions(null);
    await read(device, signal);
  }

  function showApproval(reply: Reply, target: { draft?: Draft; device?: Device }) {
    const url = approvalUrl(reply);
    if (!url) return false;
    setApproval({ url, ...target });
    setAwaitingApproval(false);
    return true;
  }

  useEffect(() => {
    if (!approval || !awaitingApproval) return;
    const controller = new AbortController();
    const { signal } = controller;
    const { draft, device, url } = approval;
    const deadline = Date.now() + 120_000;
    let timer: number;
    const schedule = () => { timer = window.setTimeout(check, 2_000); };
    async function check() {
      if (Date.now() >= deadline) {
        setAwaitingApproval(false);
        setApproval(null);
        setError("board.devices.approvalExpired");
        return;
      }
      if (operation.current) { schedule(); return; }
      const reply = await request("/test", signal, draft ? { draft } : { id: device?.id });
      if (signal.aborted) return;
      const next = approvalUrl(reply);
      if (next === url) { schedule(); return; }
      if (next) {
        showApproval(reply, { draft, device });
        return;
      }
      if (reply.ok) {
        if (draft) await save(draft, signal);
        else if (device) await read(device, signal);
      } else report(reply);
      if (signal.aborted) return;
      setAwaitingApproval(false);
      setApproval(null);
    }
    schedule();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [approval, awaitingApproval]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const input = (name: string) => String(data.get(name) ?? "").trim();
    const name = input("name") || undefined;
    const draft: Draft = addressType === "alias" ? { name, alias: input("alias") } : {
      name, host: input("host"), user: input("user"), port: input("port") ? Number(input("port")) : undefined,
    };
    const signal = start();
    if (!signal) return;
    const reply = await request("/test", signal, { draft });
    if (signal.aborted) return;
    if (reply.ok) await save(draft, signal);
    else if (reply.type === "host_key_unknown") setChallenge({ reply, draft });
    else if (reply.passwordAvailable) setPasswordDraft(draft);
    else if (!showApproval(reply, { draft })) report(reply);
    finish(signal);
  }

  async function trust() {
    if (!challenge?.reply.confirm) return;
    const { reply, draft, device } = challenge;
    const signal = start();
    if (!signal) return;
    const result = await request("/trust", signal, { confirm: reply.confirm });
    if (signal.aborted) return;
    if (result.ok && draft) await save(draft, signal);
    else if (result.ok && device) await read(device, signal);
    else if (result.passwordAvailable && draft) setPasswordDraft(draft);
    else if (!showApproval(result, { draft, device })) report(result);
    finish(signal);
  }

  async function enroll(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!passwordDraft || !passwordField.current?.value) return;
    const signal = start();
    if (!signal) return;
    const password = passwordField.current.value;
    passwordField.current.value = "";
    const draft = passwordDraft;
    const result = await request("/test", signal, { draft, password, enrollKey: true });
    if (signal.aborted) return;
    if (result.ok) await save(draft, signal);
    else if (result.type === "host_key_unknown") {
      setPasswordDraft(null);
      setChallenge({ reply: result, draft });
    } else report(result);
    finish(signal);
    if (result.type === "password_rejected") setPasswordRetry(n => n + 1);
  }

  async function connect(device: Device) {
    const signal = start();
    if (!signal) return;
    await read(device, signal);
    finish(signal);
  }

  async function disconnect(device: Device) {
    const signal = start();
    if (!signal) return;
    setWatching(null);
    const reply = await request("/disconnect", signal, { id: device.id });
    if (signal.aborted) return;
    if (reply.ok) { setStarting(false); setSessions(null); await refresh(signal); }
    else report(reply);
    finish(signal);
  }

  function startOnDevice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!remote || !onWorkspace || busy || challenge) return;
    const cwd = String(new FormData(event.currentTarget).get("cwd") ?? "").trim();
    if (!cwd) return;
    onWorkspace({ id: remote.id, device: remote.name, title: cwd, action: "launch", agent: launchAgent, cwd, key: crypto.randomUUID() });
  }

  const title = t("board.devices.title");
  return createPortal(
    <Dialog scrim={scrim} dialogRef={dialogRef} className="devices-dialog" labelledBy="devices-dialog-title">
      <DialogHeader titleId="devices-dialog-title" title={title} onClose={onClose} closeLabel={t("common.close")} />
      <div className="devices-layout">
        <div className="devices-list">
          <ul>
            <li><Button variant="ghost" className="devices-device" aria-current={!adding && !selected ? "true" : undefined}
              aria-disabled={busy || undefined} onClick={() => select(null)}><span className="devices-device-name">{t("board.devices.local")}</span></Button></li>
            {devices.map(device => (
              <li key={device.id}>
                <Button variant="ghost" className="devices-device" aria-current={!adding && selected === device.id ? "true" : undefined}
                  aria-disabled={busy || undefined} onClick={() => { if (select(device.id)) void connect(device); }}>
                  <span className="devices-dot" data-tone={deviceWord(device).tone} aria-hidden="true" />
                  <span className="devices-device-name">{device.name}</span>
                  <small className="devices-device-state">{t(deviceWord(device).key)}</small>
                </Button>
              </li>
            ))}
          </ul>
          <button className="btn" type="button" aria-disabled={busy || undefined} onClick={() => { if (select(null)) setAdding(true); }}>{t("board.devices.add")}</button>
        </div>
        <section className="devices-content">
          {adding ? <>
            <h3>{t("board.devices.add")}</h3>
            <form className="devices-form" hidden={challenge !== null || passwordDraft !== null || approval !== null} onSubmit={submit}>
              <fieldset>
                <label>{t("board.devices.name")}<Input ref={nameField} name="name" maxLength={64} /></label>
                <div className="devices-address">
                  <span id="devices-address-label">{t("board.devices.address")}</span>
                  <div role="group" aria-labelledby="devices-address-label">
                    <Button aria-pressed={addressType === "alias"} aria-disabled={busy || undefined}
                      onClick={() => { if (!operation.current) setAddressType("alias"); }}>{t("board.devices.alias")}</Button>
                    <Button aria-pressed={addressType === "host"} aria-disabled={busy || undefined}
                      onClick={() => { if (!operation.current) setAddressType("host"); }}>{t("board.devices.host")}</Button>
                  </div>
                </div>
                {addressType === "alias" ? <label>{t("board.devices.alias")}<Input name="alias" required autoCapitalize="none" spellCheck={false} /></label> : <>
                  <label>{t("board.devices.host")}<Input name="host" required autoCapitalize="none" spellCheck={false} /></label>
                  <label>{t("board.devices.user")}<Input name="user" required autoCapitalize="none" spellCheck={false} /></label>
                  <label>{t("board.devices.port")}<Input name="port" type="number" min={1} max={65535} placeholder="22" /></label>
                </>}
                <button className="btn primary" type="submit" aria-disabled={busy || undefined}>{t("board.devices.testSave")}</button>
              </fieldset>
            </form>
          </> : remote ? <>
            <div className="devices-heading">
              <div className="devices-id">
                <div className="devices-title-line">
                  <h3>{remote.name}</h3>
                  <StateChip word={deviceWord(remote)} label={t(deviceWord(remote).key)} />
                </div>
                <p className="devices-destination">{destination(remote)}</p>
              </div>
              <div className="devices-actions">
                {onWorkspace && sessions && !challenge && <Button variant="primary" aria-pressed={starting} aria-disabled={busy || undefined}
                  onClick={() => { if (!operation.current) setStarting(value => !value); }}>{t("board.newSession.title")}</Button>}
                <Button variant={sessions ? "outline" : "primary"} className="devices-refresh" aria-busy={busy && !!sessions || undefined}
                  aria-disabled={busy || !!challenge || undefined} onClick={() => { if (!challenge) void connect(remote); }}>
                  {busy && sessions && <Loader />}{t(sessions ? "board.devices.refresh" : "board.devices.connect")}
                </Button>
                {remote.link.state === "connected" && <Button variant="ghost" aria-disabled={busy || !!challenge || undefined}
                  onClick={() => { if (!challenge) void disconnect(remote); }}>{t("board.devices.disconnect")}</Button>}
              </div>
            </div>
            {starting && onWorkspace && <form className="devices-form" onSubmit={startOnDevice}>
              <fieldset>
                <label>{t("board.devices.remoteProject")}<Input required name="cwd" maxLength={4096} autoCapitalize="none" spellCheck={false} /></label>
                <div className="devices-address">
                  <span id="devices-agent-label">{t("board.newSession.agent")}</span>
                  <div role="group" aria-labelledby="devices-agent-label">
                    <Button aria-pressed={launchAgent === "claude"} onClick={() => setLaunchAgent("claude")}>Claude Code</Button>
                    <Button aria-pressed={launchAgent === "codex"} onClick={() => setLaunchAgent("codex")}>Codex</Button>
                  </div>
                </div>
                <Button variant="primary" type="submit">{t("board.newSession.start", { agent: providerName(launchAgent) ?? launchAgent })}</Button>
              </fieldset>
            </form>}
            {sessions?.length ? <ul className="devices-sessions">
              {sessions.map(row => {
                const title = row.name ?? row.project ?? t("board.devices.session");
                const provider = row.provider;
                const word = sessionWord(row);
                const main = <SessionMain title={title} meta={[providerName(provider), row.project].filter(Boolean).join(" · ")} provider={providerOf(provider)} />;
                return <li key={row.key}>
                  {onWorkspace && row.state !== "ended" && (provider === "claude" || provider === "codex")
                    ? <Button variant="ghost" className="devices-session-main" aria-disabled={busy || !!challenge || undefined}
                      onClick={() => { if (!operation.current && !challenge) onWorkspace({
                        id: remote.id, device: remote.name, title, action: "open", sessionId: row.id, provider,
                      }); }}>{main}</Button>
                    : <div className="devices-session-main">{main}</div>}
                  <StateChip word={word} label={t(word.key)} />
                </li>;
              })}
            </ul> : !busy && !challenge && !error && <p>{t(sessions ? "board.devices.empty" : "board.devices.connectHint")}</p>}
          </> : <>
            <h3>{t("board.devices.local")}</h3>
            {local.length ? <ul className="devices-sessions">
              {local.map(row => <li key={row.sessionId}>
                <Button variant="ghost" className="devices-session-main" onClick={() => onOpenLocal(row.sessionId)}>
                  <SessionMain title={row.label} meta={[providerName(row.provider), row.folder].filter(Boolean).join(" · ")} provider={row.provider} />
                </Button>
              </li>)}
            </ul> : !busy && <p>{t("board.devices.empty")}</p>}
          </>}
          {approval && <div className="devices-trust">
            <h3>{t("board.devices.tailscaleApproval")}</h3>
            <p>{t("board.devices.tailscaleHint")}</p>
            <div className="devices-actions">
              <Button type="button" onClick={() => { setApproval(null); setAwaitingApproval(false); }}>{t("common.cancel")}</Button>
              <a ref={approvalLink} className="btn primary" href={approval.url} target="_blank" rel="noopener noreferrer"
                onClick={() => setAwaitingApproval(true)}>{t("board.devices.openApproval")}</a>
            </div>
          </div>}
          {passwordDraft && <form className="devices-form" onSubmit={enroll}>
            {/* Nothing here turns itself off while the key is authorized (#620):
                the field only stops taking text, and start() refuses a second
                submit, so focus stays where the press left it. */}
            <fieldset aria-busy={busy}>
              <label>{t("board.devices.password")}<Input ref={passwordField} required readOnly={busy} type="password" name="password" autoComplete="off" maxLength={1024} /></label>
              <p>{t("board.devices.passwordHint")}</p>
              <div className="devices-actions">
                <Button type="button" onClick={() => { setPasswordDraft(null); setError(null); }}>{t("common.cancel")}</Button>
                <Button variant="primary" type="submit" aria-disabled={busy || undefined}>{t("board.devices.authorizeKey")}</Button>
              </div>
            </fieldset>
          </form>}
          {challenge && <div className="devices-trust">
            <h3>{t("board.devices.verify")}</h3>
            <p>{t("board.devices.verifyHint")}</p>
            <ul>{challenge.reply.keys?.map(key => <li key={key.fingerprint}><code>{key.keyType} {key.fingerprint}</code></li>)}</ul>
            <div className="devices-actions">
              <button ref={trustCancel} className="btn" type="button" onClick={() => setChallenge(null)}>{t("common.cancel")}</button>
              <button className="btn primary" type="button" disabled={!challenge.reply.confirm || !challenge.reply.keys?.length} onClick={() => void trust()}>
                {t("board.devices.trust")}
              </button>
            </div>
          </div>}
          {busy && (remote && sessions?.length
            // A refresh keeps the list in place: its progress is on the button.
            ? <p className="devices-sr" role="status">{t("board.devices.connecting")}</p>
            : <p className="loader-line" role="status"><Loader />{t("board.devices.connecting")}</p>)}
          {error && <p className="devices-error" role="alert">{t(error)}</p>}
        </section>
      </div>
    </Dialog>, document.body,
  );
}
