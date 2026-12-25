// The Devices dialog: the one place a person manages the machines this deck
// reaches over SSH. Their sessions are in the Sessions list, and the picked
// device's are here too; this is where a device is added, connected or
// disconnected, renamed and removed.
//
// SELECTING IS NOT CONNECTING. A press on a device in the list on the left
// shows it; connecting is its own button, so nothing reaches another machine
// because the pointer passed over a name. The list reads every saved device
// on its own (use-devices.ts); what this dialog does goes through the same
// routes and tells that store to read again when it is done.
//
// ONE STATE, A MARK AND A WORD, AND THE ONE THING TO DO ABOUT IT. A device's
// state is the list's own (device-groups.ts deviceStatus): Connected,
// Connecting…, Offline, Disconnected or Needs setup, never colour alone, with
// the sentence that says what is the matter and the button that acts on it. A host key to check, a password
// that sets a key up, and a Tailscale approval each take the dialog's body
// for their step, as before.
//
// TWO WAYS TO A DEVICE, side by side and each with its one button:
//   Sessions   through ccdeck there: its sessions here and in the Sessions
//              list. Where ccdeck is missing, Install sets it up with npm and
//              starts it; where it is stopped, Start starts it.
//   Terminal   a plain shell here that types `ssh` to it, in Workspace. It
//              needs nothing on the device, so it is there for any device
//              SSH reaches, ccdeck or not (terminal-typed.ts).
// A device is saved once SSH reaches it, ccdeck or not, so both ways are
// offered for it.
//
// A NEW SESSION ON A DEVICE opens on the folder and the agent last started
// there (new-session-memory.ts, kept per device); nothing is kept
// until a start is pressed.
//
// ADDING STARTS FROM WHAT THE PERSON HAS: their ssh config's aliases, one
// press each, or one row of User, Host and Port (an e-mail address is a fine
// user; a pasted `user@host:port` is split across them), or an Alias field
// behind a small link, with what the other machine needs said before anything
// is tried.
import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import { createPortal } from "react-dom";
import type { DeviceWorkspaceSubject } from "../device-workspace";
import { autoStartKey, deviceStatus, deviceWord, needsSetupKey, recheckOnShow, remoteRowId, type DeviceInfo, type RemoteSession, type StateTone, type StateWord, type StatusOf } from "../device-groups";
import { draftFromFields, keyChangeOf, namedDraft, parseAddress, replyErrorKey, splitPasted, targetLabel, type AddressDraft, type DeviceReply, type KeyChange } from "../device-form";
import { useT, type MessageKey } from "../i18n";
import type { Provider } from "../types";
import { devicesStore, useDevices } from "../use-devices";
import { useShellAvailable } from "../use-shell-available";
import { localStore } from "../storage";
import { readDeviceMemory, saveDeviceMemory } from "../new-session-memory";
import { Dialog, DialogHeader } from "./Dialog";
import Checkbox from "./Checkbox";
import { namesLine, sessionNames } from "../rail-row-copy";
import { beginDrag, endDrag } from "../split-drag";
import { rememberRemotePane, remotePaneFacts } from "../remote-panes";
import ProviderAvatar from "./ProviderAvatar";
import { Loader } from "./Loader";
import { KitIcon } from "./kit-icons";
import { copyText } from "../copy-text";
import { randomId } from "../random-id";
import { PlusGlyph } from "./RailParts";
import { ClockGlyph } from "./rail-glyphs";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { useModalDismiss, useScrimDismiss } from "./use-modal-dismiss";

type Draft = { name?: string } & AddressDraft;
type Reply = DeviceReply & {
  confirm?: string;
  passwordAvailable?: boolean;
  url?: string;
  keys?: { keyType: string; fingerprint: string }[];
  devices?: DeviceInfo[];
  device?: DeviceInfo;
  sessions?: RemoteSession[];
  hosts?: string[];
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

const approvalUrl = (reply: Reply) => reply.type === "tailscale_approval"
  && reply.url && /^https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9_-]{6,128}$/.test(reply.url) ? reply.url : null;

type Tone = StateTone;
type Word = StateWord;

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
const destination = ({ alias, user, host, port }: DeviceInfo) => alias ?? `${user}@${host}${port ? `:${port}` : ""}`;
const providerName = (value: string | null | undefined) => value === "claude" ? "Claude Code" : value === "codex" ? "Codex" : value;
/** Needs you first, then Working, then Done: the Sessions list's own order. */
const GROUP: Readonly<Record<Tone, number>> = { warn: 0, active: 1, done: 2, ok: 3, err: 3, idle: 3 };
/** What the list shows of a device's sessions, in its order: open ones of the
 *  two tools Workspace attaches to, by group, the newest first. */
const listed = (rows: readonly RemoteSession[]) => rows
  .filter(r => r.state !== "ended" && (r.provider === "claude" || r.provider === "codex"))
  .sort((a, b) => GROUP[sessionWord(a).tone] - GROUP[sessionWord(b).tone] || (b.lastEventAt ?? 0) - (a.lastEventAt ?? 0));

type Problem = {
  key: MessageKey; device?: string; keyChange?: KeyChange; publicKey?: string;
  /** For a changed host key the deck can replace: its single-use confirmation, and what follows it. */
  confirm?: string; target?: { draft?: Draft; device?: DeviceInfo };
};

/** A line the person may copy, read-only and selectable, with Copy after it. */
function KeyLine({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="devices-keyline">
      <code>{text}</code>
      <button type="button" className="glyph-btn"
        aria-label={copied ? t("board.stage.copied") : t("board.stage.copy")}
        title={copied ? t("board.stage.copied") : t("board.stage.copy")}
        onClick={() => { void copyText(text).then(ok => { if (ok) { setCopied(true); window.setTimeout(() => setCopied(false), 1500); } }); }}>
        <KitIcon name="copy" />
      </button>
    </div>
  );
}

/** A test that reached the device over SSH, whatever it found of ccdeck
 *  there: such a device is saved, and its body offers Install, Start or the
 *  terminal. */
const reachedOverSsh = (reply: Reply) => reply.ok || reply.type === "no_remote_ccdeck" || reply.type === "version_too_old";

/** What a terminal on this computer types to reach a device, and the folder
 *  it opens in (POST /api/devices/terminal). */
export interface DeviceTerminal { command: string; cwd: string; device: string; deviceId: string }

export default function DevicesDialog({ onWorkspace, onHistory, onTerminal, onClose, initialDeviceId, startNew, startAdd }: {
  /** Open on this device, from its line in the Sessions list. */
  initialDeviceId?: string;
  /** Open on the add form: the Sessions list's + beside Devices. */
  startAdd?: boolean;
  /** With `initialDeviceId`: on its new-session form. */
  startNew?: boolean;
  onWorkspace?: (subject: DeviceWorkspaceSubject) => void;
  /** Open Session history on this device's saved sessions, to resume one there. */
  onHistory?: (device: { id: string; name: string }) => void;
  /** Open a plain terminal here that types the device's `ssh` line. */
  onTerminal?: (terminal: DeviceTerminal) => void;
  onClose: () => void;
}) {
  const t = useT();
  const dialogRef = useModalDismiss(onClose);
  const scrim = useScrimDismiss(onClose);
  const operation = useRef<AbortController | null>(null);
  const addressField = useRef<HTMLInputElement>(null);
  const userField = useRef<HTMLInputElement>(null);
  const trustCancel = useRef<HTMLButtonElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const renameField = useRef<HTMLInputElement>(null);
  const removeCancel = useRef<HTMLButtonElement>(null);
  const cwdField = useRef<HTMLInputElement>(null);
  /** A session row is carried to a pane: the dialog steps aside until it lands. */
  const [carrying, setCarrying] = useState(false);
  const hide = useRef(0);
  const [loaded, setLoaded] = useState(false);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [sessions, setSessions] = useState<RemoteSession[] | null>(null);
  const [busy, setBusy] = useState(false);
  /** The device a press on Connect or Retry is asking now. */
  const [connecting, setConnecting] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  // A problem shows under the pane; on a short window it can land below the
  // fold, so the column scrolls it into sight when it comes.
  const problemBox = useRef<HTMLDivElement>(null);
  useEffect(() => { if (problem) problemBox.current?.scrollIntoView?.({ block: "nearest" }); }, [problem]);
  const [starting, setStarting] = useState(false);
  // The agent pressed in the form, for the device it was pressed on; until
  // then, the one last started on that device.
  const [pickedAgent, setPickedAgent] = useState<{ id: string; agent: "claude" | "codex" } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  /** The Remove question's checkbox: also take ccdeck's key off the device. */
  const [alsoKey, setAlsoKey] = useState(true);
  /** A device that was removed while its key line could not be taken out: the line, to delete by hand. */
  const [keyNotice, setKeyNotice] = useState<{ device: string; line: string; kind: "unreachable" | "failed" } | null>(null);
  const [hosts, setHosts] = useState<string[]>([]);
  // The add form: User, Host and Port, or one Alias.
  const [byAlias, setByAlias] = useState(false);
  const [alias, setAlias] = useState("");
  const [user, setUser] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [challenge, setChallenge] = useState<{ reply: Reply; draft?: Draft; device?: DeviceInfo } | null>(null);
  // The password step is for a device being added (a draft) or for a saved
  // device whose key login stopped working.
  const [passwordFor, setPasswordFor] = useState<{ draft?: Draft; device?: DeviceInfo } | null>(null);
  const [approval, setApproval] = useState<{ url: string; draft?: Draft; device?: DeviceInfo } | null>(null);
  const [awaitingApproval, setAwaitingApproval] = useState(false);
  // Bumped when a password is rejected; the field is focused again once the
  // check is over, so the next try can be typed straight away.
  const [passwordRetry, setPasswordRetry] = useState(0);
  const approvalLink = useRef<HTMLAnchorElement>(null);
  // The same store the Sessions list draws from: a connected device's sessions
  // here are live, and never cleared while the next read runs.
  const live = useDevices(true);
  const shell = useShellAvailable();
  const remote = adding ? undefined : devices.find(device => device.id === selected);
  const lastStart = starting && remote ? readDeviceMemory(localStore(), remote.id) : {};
  const launchAgent: "claude" | "codex" = (pickedAgent && pickedAgent.id === remote?.id ? pickedAgent.agent : lastStart.agent) ?? "claude";
  const setLaunchAgent = (agent: "claude" | "codex") => { if (remote) setPickedAgent({ id: remote.id, agent }); };
  const step = challenge !== null || passwordFor !== null || approval !== null;

  useEffect(() => {
    if (challenge) trustCancel.current?.focus();
    else if (approval) approvalLink.current?.focus();
    else if (passwordFor) passwordField.current?.focus();
    else if (removing) removeCancel.current?.focus();
    else if (renaming) renameField.current?.select();
    else if (starting) cwdField.current?.focus();
    else if (adding && loaded) (byAlias ? addressField : userField).current?.focus();
  }, [adding, loaded, byAlias, challenge, passwordFor, approval, removing, renaming, starting]);

  useEffect(() => {
    if (passwordRetry && !busy) passwordField.current?.focus();
  }, [passwordRetry, busy]);

  // A device that said "no ccdeck" is not read again by the list (it waits for
  // a person), and the person may have installed or started ccdeck there by
  // hand since: showing the device asks it once more, as Retry does.
  const recheckedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!loaded || adding || busy || !remote || recheckedFor.current === remote.id) return;
    if (!recheckOnShow(linkOf(remote))) return;
    recheckedFor.current = remote.id;
    void connect(remote);
  }, [loaded, adding, busy, remote?.id, remote?.link.last]);

  function start() {
    if (operation.current) return null;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setProblem(null);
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
  /** `target` is what a Trust on a changed key goes on to: save the draft or read the device. */
  function report(reply: Reply, device?: string, target?: { draft?: Draft; device?: DeviceInfo }) {
    const keyChange = keyChangeOf(reply) ?? undefined;
    const confirm = keyChange && target && typeof reply.confirm === "string" ? reply.confirm : undefined;
    const publicKey = typeof reply.publicKey === "string" && reply.publicKey ? reply.publicKey : undefined;
    setProblem({ key: replyErrorKey(reply), device, publicKey, ...(keyChange ? { keyChange } : {}), ...(confirm ? { confirm, target } : {}) });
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
    void Promise.all([refresh(controller.signal), request("/ssh-hosts", controller.signal)]).then(([reply, offered]) => {
      if (controller.signal.aborted) return;
      if (offered.ok) setHosts(offered.hosts ?? []);
      const list = reply.devices ?? [];
      if (!reply.ok) report(reply);
      else if (startAdd) setAdding(true);
      else if (initialDeviceId && list.some(device => device.id === initialDeviceId)) {
        setSelected(initialDeviceId);
        if (startNew && onWorkspace) setStarting(true);
      } else if (list.length > 0) setSelected(list[0].id);
      else setAdding(true);
      setLoaded(true);
      finish(controller.signal);
    });
    return () => operation.current?.abort();
  }, []);

  /** Show another device, or the add form: whatever step was open is let go. */
  function show(id: string | null, add = false) {
    if (operation.current) return;
    recheckedFor.current = null;
    setSelected(id);
    setAdding(add);
    setSessions(null);
    setStarting(false);
    setRenaming(false);
    setRemoving(false);
    setApproval(null);
    setAwaitingApproval(false);
    setPasswordFor(null);
    setChallenge(null);
    setProblem(null);
  }

  async function read(device: DeviceInfo, signal: AbortSignal) {
    const reply = await request(`/sessions?${new URLSearchParams({ id: device.id })}`, signal);
    if (signal.aborted) return;
    if (reply.ok) setSessions(listed(reply.sessions ?? []));
    else {
      setSessions(null);
      if (reply.type === "host_key_unknown") setChallenge({ reply, device });
      // ccdeck missing or stopped there is the body's to say, with Install or Start.
      else if (reply.type === "no_remote_ccdeck") { /* said in the body */ }
      // The key stopped working but the server still takes a password: ask for it.
      else if (reply.passwordAvailable) setPasswordFor({ device });
      else if (!showApproval(reply, { device })) report(reply, device.name, { device });
    }
    await refresh(signal);
  }

  async function save(draft: Draft, signal: AbortSignal) {
    const reply = await request("/add", signal, draft);
    if (signal.aborted) return;
    if (!reply.ok || !reply.device) { report(reply); return; }
    const device = reply.device;
    setDevices(current => [...current.filter(entry => entry.id !== device.id), device]);
    setHosts(current => current.filter(alias => !("alias" in draft) || alias !== draft.alias));
    setSelected(device.id);
    setAdding(false);
    setAlias(""); setUser(""); setHost(""); setPort(""); setByAlias(false);
    setPasswordFor(null);
    setSessions(null);
    await read(device, signal);
  }

  function showApproval(reply: Reply, target: { draft?: Draft; device?: DeviceInfo }) {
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
        setProblem({ key: "board.devices.approvalExpired" });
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
      if (reachedOverSsh(reply)) {
        if (draft) await save(namedDraft(draft, reply), signal);
        else if (device) await read(device, signal);
      } else report(reply, device?.name, { draft, device });
      if (signal.aborted) return;
      setAwaitingApproval(false);
      setApproval(null);
    }
    schedule();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [approval, awaitingApproval]);

  /** `user@host:port` pasted into User or Host fills all three fields. */
  function pasteInto(event: ClipboardEvent<HTMLInputElement>, into: "user" | "host") {
    const parts = splitPasted(event.clipboardData.getData("text"), into);
    if (!parts) return;
    event.preventDefault();
    setUser(parts.user); setHost(parts.host); setPort(parts.port); setProblem(null);
  }
  /** The same for an address typed into Host, once the person leaves it. */
  function splitHost(value: string) {
    const parts = splitPasted(value, "host");
    if (parts) { setUser(parts.user); setHost(parts.host); setPort(parts.port); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const where = byAlias ? parseAddress(alias) : draftFromFields({ user, host, port });
    if (!where || (byAlias && !("alias" in where))) {
      setProblem({ key: "board.devices.invalid" });
      (byAlias ? addressField : userField).current?.focus();
      return;
    }
    const draft: Draft = { ...where };
    const signal = start();
    if (!signal) return;
    const reply = await request("/test", signal, { draft });
    if (signal.aborted) return;
    if (reachedOverSsh(reply)) await save(namedDraft(draft, reply), signal);
    else if (reply.type === "host_key_unknown") setChallenge({ reply, draft });
    else if (reply.passwordAvailable) setPasswordFor({ draft });
    else if (!showApproval(reply, { draft })) report(reply, draft.name ?? ("alias" in draft ? draft.alias : draft.host), { draft });
    finish(signal);
  }

  /** Trust the key a `/test` or a read showed: the unknown one's challenge, or
   *  the changed one's button. Either goes on as the press that asked. */
  async function trustKey(confirm: string | undefined, draft?: Draft, device?: DeviceInfo) {
    if (!confirm) return;
    const signal = start();
    if (!signal) return;
    const result = await request("/trust", signal, { confirm });
    if (signal.aborted) return;
    if (reachedOverSsh(result) && draft) await save(namedDraft(draft, result), signal);
    else if (reachedOverSsh(result) && device) await read(device, signal);
    else if (result.passwordAvailable && (draft || device)) setPasswordFor({ draft, device });
    else if (!showApproval(result, { draft, device })) report(result, device?.name, { draft, device });
    finish(signal);
  }

  async function trust() {
    if (challenge?.reply.confirm) await trustKey(challenge.reply.confirm, challenge.draft, challenge.device);
  }

  async function enroll(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!passwordFor || !passwordField.current?.value) return;
    const signal = start();
    if (!signal) return;
    const password = passwordField.current.value;
    passwordField.current.value = "";
    const { draft, device } = passwordFor;
    const result = await request("/test", signal, draft ? { draft, password, enrollKey: true } : { id: device?.id, password, enrollKey: true });
    if (signal.aborted) return;
    if (reachedOverSsh(result)) {
      if (draft) await save(namedDraft(draft, result), signal);
      else if (device) {
        setPasswordFor(null);
        await read(device, signal);
      }
    } else if (result.type === "host_key_unknown") {
      setPasswordFor(null);
      setChallenge({ reply: result, draft, device });
    } else report(result, device?.name, { draft, device });
    finish(signal);
    if (result.type === "password_rejected") setPasswordRetry(n => n + 1);
  }

  async function connect(device: DeviceInfo) {
    const signal = start();
    if (!signal) return;
    setConnecting(device.id);
    await read(device, signal);
    if (!signal.aborted) setConnecting(null);
    finish(signal);
  }

  /** Install or Start, through the store the Sessions list reads, so both
   *  say Installing… or Starting… while it runs. */
  async function setUp(device: DeviceInfo, verb: "install" | "start") {
    if (operation.current) return;
    setProblem(null);
    const reply = await devicesStore().setUp(device.id, verb);
    // A failure stays on the store (setUpFailed) and the body words it, so
    // one that a press in the Sessions list met is said here too.
    if (reply.ok) setSessions(null);
    // The device's state moved on the deck: this dialog's copy of it too.
    const controller = new AbortController();
    if (!operation.current) await refresh(controller.signal);
  }

  async function openTerminal(device: DeviceInfo) {
    if (!onTerminal) return;
    const signal = start();
    if (!signal) return;
    const reply = await request("/terminal", signal, { id: device.id }) as Reply & { command?: string; cwd?: string };
    if (signal.aborted) return;
    finish(signal);
    if (reply.ok && reply.command && reply.cwd) onTerminal({ command: reply.command, cwd: reply.cwd, device: device.name, deviceId: device.id });
    else setProblem({ key: "board.devices.terminalFailed", device: device.name });
  }

  async function disconnect(device: DeviceInfo) {
    const signal = start();
    if (!signal) return;
    const reply = await request("/disconnect", signal, { id: device.id });
    if (signal.aborted) return;
    if (reply.ok) { setStarting(false); setSessions(null); await refresh(signal); }
    else report(reply, device.name);
    finish(signal);
  }

  async function rename(event: FormEvent<HTMLFormElement>, device: DeviceInfo) {
    event.preventDefault();
    const next = String(new FormData(event.currentTarget).get("name") ?? "").trim();
    const signal = start();
    if (!signal) return;
    const reply = await request("/rename", signal, { id: device.id, name: next });
    if (signal.aborted) return;
    if (reply.ok && reply.device) {
      const renamed = reply.device;
      setDevices(current => current.map(d => (d.id === renamed.id ? renamed : d)));
      setRenaming(false);
    } else report(reply, device.name);
    finish(signal);
  }

  async function remove(device: DeviceInfo) {
    const signal = start();
    if (!signal) return;
    const reply = await request("/remove", signal, { id: device.id, ...(device.managedKey ? { removeKey: alsoKey } : {}) });
    if (signal.aborted) return;
    if (reply.ok) {
      if ((reply.key === "unreachable" || reply.key === "failed") && reply.publicKey) {
        setKeyNotice({ device: device.name, line: reply.publicKey, kind: reply.key });
      }
      const rest = devices.filter(d => d.id !== device.id);
      setDevices(rest);
      setRemoving(false);
      setSessions(null);
      setStarting(false);
      if (rest.length > 0) setSelected(rest[0].id);
      else { setSelected(null); setAdding(true); }
      await refresh(signal);
    } else report(reply, device.name);
    finish(signal);
  }

  function startOnDevice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!remote || !onWorkspace || busy || challenge) return;
    const cwd = String(new FormData(event.currentTarget).get("cwd") ?? "").trim();
    if (!cwd) return;
    saveDeviceMemory(localStore(), remote.id, { agent: launchAgent, cwd });
    onWorkspace({ id: remote.id, device: remote.name, title: cwd, action: "launch", agent: launchAgent, cwd, key: randomId() });
  }

  /** A device's link as the store the Sessions list reads has it, when that
   *  store heard from it after this dialog did: a Start pressed in the list
   *  shows here too, and a press here is not undone by an older read there. */
  const linkOf = (device: DeviceInfo) => {
    const stored = live.devices.find(d => d.id === device.id)?.link;
    if (!stored) return device.link;
    return (device.link.checkedAt ?? 0) >= (stored.checkedAt ?? 0) ? device.link : stored;
  };
  const statusOf = (device: DeviceInfo): StatusOf => {
    const setting = live.settingUp[device.id];
    if (setting) return { status: "setting-up", reason: setting };
    return connecting === device.id ? { status: "connecting", reason: null } : deviceStatus(linkOf(device));
  };

  function deviceBody(device: DeviceInfo) {
    const state = statusOf(device);
    const { status, reason } = state;
    const word = deviceWord(state);
    const stored = live.sessions[device.id];
    const rows: readonly RemoteSession[] | null = status === "connected" ? (stored ? listed(stored.rows) : sessions) : null;
    const detail = linkOf(device).detail;
    const missing = status === "needs-setup" && reason === "no_remote_ccdeck" && detail === "not_installed";
    const stopped = status === "needs-setup" && reason === "no_remote_ccdeck" && detail === "not_running";
    const auto = autoStartKey(linkOf(device));
    // Started again by this computer after the device came back: said where
    // the row already speaks of the device, in place of nothing new.
    const note: string | null = status === "connected"
      ? ([auto === "board.devices.autoStarted" ? t(auto) : null, rows && !rows.length ? t("board.devices.empty") : null].filter(Boolean).join(" ") || null)
      : status === "offline" ? t(reason === "unreachable" ? "board.devices.unreachable" : "board.devices.offlineHint")
      : status === "paused" ? t("board.devices.disconnectedHint")
      : missing ? t("board.devices.notInstalledHere", { device: device.name })
      : stopped ? t(auto === "board.devices.autoStartFailed" ? auto : "board.devices.notRunningHere", { device: device.name })
      : status === "needs-setup" ? t(needsSetupKey(reason, detail), { device: device.name })
      : status === "error" ? t("board.devices.readFailed")
      : null;
    const primary = status === "connected"
      ? (onWorkspace && <Button variant="primary" aria-pressed={starting} aria-disabled={busy || undefined}
          onClick={() => { if (!operation.current) setStarting(value => !value); }}><PlusGlyph />{t("board.newSession.title")}</Button>)
      : status === "connecting" || status === "setting-up" ? null
      : missing ? <Button variant="primary" aria-disabled={busy || undefined} aria-describedby="devices-install-hint"
          onClick={() => void setUp(device, "install")}>{t("board.devices.install")}</Button>
      : stopped ? <Button variant="primary" aria-disabled={busy || undefined} onClick={() => void setUp(device, "start")}>{t("board.devices.start")}</Button>
      : <Button variant="primary" aria-disabled={busy || undefined} onClick={() => void connect(device)}>
          {t(status === "paused" ? "board.devices.connect" : "board.devices.retry")}
        </Button>;
    const failed = status !== "setting-up" ? live.setUpFailed[device.id] : undefined;
    const settingUp = status === "setting-up"
      ? t(reason === "installing" ? "board.devices.installingLong" : "board.devices.startingLong", { device: device.name })
      : null;
    return <>
      <header className="devices-heading">
        <div className="devices-id">
          <div className="devices-title-line">
            <h3>{device.name}</h3>
            <StateChip word={word} label={t(word.key)} />
          </div>
          {destination(device) !== device.name && <p className="devices-destination">{destination(device)}</p>}
        </div>
      </header>
      <div className="devices-way" role="group" aria-labelledby="devices-way-sessions">
        <div className="devices-way-head">
          <h4 id="devices-way-sessions">{t("board.devices.waySessions")}</h4>
          <p>{t("board.devices.waySessionsHint", { device: device.name })}</p>
        </div>
        {status === "connecting" && <p className="loader-line" role="status"><Loader />{t("board.devices.connecting")}</p>}
        {settingUp && <p className="loader-line" role="status"><Loader />{settingUp}</p>}
        {note && <p className={`devices-note${status === "needs-setup" || status === "error" ? " warn" : ""}`}>{note}</p>}
        {(primary || status === "connected") && <div className="devices-actions">
          {primary}
          {status === "connected" && onHistory && <Button aria-disabled={busy || undefined}
            onClick={() => { if (!operation.current) onHistory({ id: device.id, name: device.name }); }}><ClockGlyph />{t("board.history.title")}</Button>}
          {status === "connected" && <Button aria-disabled={busy || undefined} onClick={() => void disconnect(device)}>{t("board.devices.disconnect")}</Button>}
        </div>}
        {missing && <small id="devices-install-hint" className="devices-hint">{t("board.devices.installHint", { device: device.name })}</small>}
        {failed && <p className="devices-error" role="alert">{t(replyErrorKey(failed), { device: device.name })}</p>}
        {starting && onWorkspace && status === "connected" && <form key={device.id} className="devices-form devices-panel" onSubmit={startOnDevice}>
          <fieldset>
            <label>{t("board.devices.remoteProject")}<Input ref={cwdField} required name="cwd" maxLength={4096} defaultValue={lastStart.cwd ?? ""} autoCapitalize="none" spellCheck={false}
              placeholder={t("board.devices.remoteProjectHint")} /></label>
            <div className="devices-choice">
              <span id="devices-agent-label">{t("board.newSession.agent")}</span>
              <div role="group" aria-labelledby="devices-agent-label">
                <Button aria-pressed={launchAgent === "claude"} onClick={() => setLaunchAgent("claude")}>Claude Code</Button>
                <Button aria-pressed={launchAgent === "codex"} onClick={() => setLaunchAgent("codex")}>Codex</Button>
              </div>
            </div>
            <div className="devices-actions">
              <Button type="button" onClick={() => setStarting(false)}>{t("common.cancel")}</Button>
              <Button variant="primary" type="submit">{t("board.newSession.start", { agent: providerName(launchAgent) ?? launchAgent })}</Button>
            </div>
          </fieldset>
        </form>}
        {rows?.length ? <ul className="devices-sessions">
          {rows.map(row => {
            // Named as the Sessions list names it (sessionNames): the name, else
            // the folder; what it was last asked is the second line.
            const names = sessionNames({ label: row.project ?? "", cwdBasename: row.project ?? undefined, sessionName: row.name ?? undefined, prompts: [], firstPrompt: row.task || undefined });
            const title = row.name ?? row.project ?? t("board.devices.session");
            const provider = providerOf(row.provider);
            const state = sessionWord(row);
            const main = <SessionMain title={title} meta={names.task ? namesLine(names) : [providerName(row.provider), row.project].filter(Boolean).join(" · ")} provider={provider} />;
            const open: DeviceWorkspaceSubject | null = onWorkspace && provider ? { id: device.id, device: device.name, title, action: "open", sessionId: row.id, provider } : null;
            return <li key={row.key} draggable={open ? true : undefined}
              onDragStart={open ? e => {
                // The pane opens what a click opens: by the remote row id, from
                // the facts kept here (the drop keeps them again, keepRemotePane).
                const rowId = remoteRowId(`${open.id}:${open.sessionId}`);
                rememberRemotePane(rowId, { device: open.device, provider: open.provider, name: open.title, cwd: remotePaneFacts(rowId)?.cwd ?? row.cwd ?? "" });
                beginDrag(e, { kind: "session", id: rowId, name: open.title });
                // A frame later: a source hidden inside its own dragstart is not dragged.
                hide.current = window.setTimeout(() => setCarrying(true), 0);
              } : undefined}
              onDragEnd={open ? e => {
                window.clearTimeout(hide.current);
                endDrag();
                setCarrying(false);
                // Taken by a pane (the drop said "move"): it opened there, so
                // the dialog leaves as a click on the row would have left it.
                if (e.dataTransfer?.dropEffect && e.dataTransfer.dropEffect !== "none") onClose();
              } : undefined}>
              {open
                ? <Button variant="ghost" className="devices-session-main" aria-disabled={busy || undefined}
                  onClick={() => { if (!operation.current) onWorkspace?.(open); }}>{main}</Button>
                : <div className="devices-session-main">{main}</div>}
              <StateChip word={state} label={t(state.key)} />
            </li>;
          })}
        </ul> : null}
      </div>
      {shell && onTerminal && <div className="devices-way" role="group" aria-labelledby="devices-way-terminal">
        <div className="devices-way-head">
          <h4 id="devices-way-terminal">{t("board.devices.wayTerminal")}</h4>
          <p>{t("board.devices.wayTerminalHint", { device: device.name })}</p>
        </div>
        <div className="devices-actions">
          <Button aria-disabled={busy || undefined} onClick={() => void openTerminal(device)}>{t("board.devices.openTerminal")}</Button>
        </div>
      </div>}
      <div className="devices-manage">
        {renaming
          ? <form className="devices-rename" onSubmit={e => void rename(e, device)}>
              <label>{t("board.devices.nameLabel")}<Input ref={renameField} name="name" defaultValue={device.name} maxLength={64} /></label>
              <div className="devices-actions">
                <Button type="button" onClick={() => setRenaming(false)}>{t("common.cancel")}</Button>
                <Button variant="primary" type="submit" aria-disabled={busy || undefined}>{t("board.devices.save")}</Button>
              </div>
            </form>
          : removing
            ? <div className="devices-remove" role="group" aria-labelledby="devices-remove-q">
                <p id="devices-remove-q">{t("board.devices.removeConfirm", { device: device.name })}</p>
                {device.managedKey && <label className="devices-remove-key">
                  <Checkbox checked={alsoKey} aria-disabled={busy || undefined} onChange={e => { if (!busy) setAlsoKey(e.currentTarget.checked); }} />
                  <span>{t("board.devices.removeKeyAlso", { device: device.name })}</span>
                </label>}
                <div className="devices-actions">
                  <Button ref={removeCancel} type="button" onClick={() => setRemoving(false)}>{t("common.cancel")}</Button>
                  <Button className="devices-remove-btn" type="button" aria-disabled={busy || undefined} onClick={() => void remove(device)}>{t("board.devices.remove")}</Button>
                </div>
              </div>
            : <div className="devices-actions start">
                <Button variant="ghost" onClick={() => { if (!operation.current) setRenaming(true); }}>{t("board.devices.rename")}</Button>
                <Button variant="ghost" className="devices-remove-btn" onClick={() => { if (!operation.current) { setAlsoKey(true); setRemoving(true); } }}>{t("board.devices.remove")}</Button>
              </div>}
      </div>
    </>;
  }

  const addForm = <>
    <h3>{t("board.devices.add")}</h3>
    <p className="devices-note">{t("board.devices.addIntro")}</p>
    <div className="devices-needs-box">
      <p className="devices-needs-title">{t("board.devices.needsTitle")}</p>
      <ul className="devices-needs">
        <li>{t("board.devices.needsSsh")}</li>
        <li>{t("board.devices.needsCcdeck")}</li>
      </ul>
    </div>
    <form className="devices-form" onSubmit={submit}>
      <fieldset>
        {hosts.length > 0 && <div className="devices-choice">
          <span id="devices-hosts-label">{t("board.devices.fromConfig")}</span>
          <div role="group" aria-labelledby="devices-hosts-label" className="devices-hosts">
            {hosts.slice(0, 24).map(name => <Button key={name} aria-pressed={byAlias && alias.trim() === name}
              onClick={() => { setByAlias(true); setAlias(name); setProblem(null); requestAnimationFrame(() => addressField.current?.focus()); }}>{name}</Button>)}
          </div>
        </div>}
        {byAlias
          ? <label>{t("board.devices.alias")}
              <Input ref={addressField} name="alias" required value={alias} onChange={e => { setAlias(e.currentTarget.value); setProblem(null); }}
                autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="studio" />
            </label>
          : <div className="devices-fields">
              <label>{t("board.devices.fieldUser")}
                <Input ref={userField} name="user" required value={user} onChange={e => { setUser(e.currentTarget.value); setProblem(null); }}
                  onPaste={e => pasteInto(e, "user")} autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder={t("board.devices.userPlaceholder")} />
              </label>
              <label>{t("board.devices.fieldHost")}
                <Input name="host" required value={host} onChange={e => { setHost(e.currentTarget.value); setProblem(null); }}
                  onPaste={e => pasteInto(e, "host")} onBlur={e => splitHost(e.currentTarget.value)}
                  autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="192.168.1.50" />
              </label>
              <label className="devices-field-port">{t("board.devices.fieldPort")}
                <Input name="port" value={port} onChange={e => { setPort(e.currentTarget.value); setProblem(null); }}
                  inputMode="numeric" autoComplete="off" spellCheck={false} placeholder="22" />
              </label>
            </div>}
        <button type="button" className="devices-switch" onClick={() => { setByAlias(!byAlias); setProblem(null); }}>
          {t(byAlias ? "board.devices.useFields" : "board.devices.useAlias")}
        </button>
        <div className="devices-actions">
          {devices.length > 0 && <Button type="button" onClick={() => show(devices[0].id)}>{t("common.cancel")}</Button>}
          <Button variant="primary" type="submit" aria-disabled={busy || undefined}>{t("board.devices.testSave")}</Button>
        </div>
      </fieldset>
    </form>
  </>;

  const title = t("board.devices.title");
  return createPortal(
    <Dialog scrim={scrim} dialogRef={dialogRef} className="devices-dialog" labelledBy="devices-dialog-title"
      backdropProps={{ "data-carrying": carrying || undefined }}>
      <DialogHeader titleId="devices-dialog-title" title={title} onClose={onClose} closeLabel={t("common.close")} />
      <div className="devices-layout">
        <div className="devices-list">
          {devices.length > 0 && <ul>
            {devices.map(device => {
              const word = deviceWord(statusOf(device));
              return <li key={device.id}>
                <Button variant="ghost" className="devices-device"
                  aria-current={!adding && selected === device.id ? "true" : undefined}
                  aria-disabled={busy || undefined} onClick={() => show(device.id)}>
                  <span className="devices-dot" data-tone={word.tone} aria-hidden="true" />
                  <span className="devices-device-name">{device.name}</span>
                  <small className="devices-device-state">{t(word.key)}</small>
                </Button>
              </li>;
            })}
          </ul>}
          <Button className="devices-add" aria-current={adding ? "true" : undefined} aria-disabled={busy || undefined}
            onClick={() => show(null, true)}><PlusGlyph />{t("board.devices.add")}</Button>
        </div>
        <section className="devices-content">
          {/* First in the column: Remove has already moved the dialog on to the
              next device, whose sessions load in after it and would push a note
              placed below them out of view. It names the removed device. */}
          {keyNotice && <div className="devices-key-notice" role="status">
            <p>{t(keyNotice.kind === "unreachable" ? "board.devices.removeKeyUnreachable" : "board.devices.removeKeyFailed", { device: keyNotice.device })}</p>
            <p>{t("board.devices.removeKeyManual", { device: keyNotice.device })}</p>
            <KeyLine text={keyNotice.line} />
            <div className="devices-actions">
              <Button type="button" onClick={() => setKeyNotice(null)}>{t("board.devices.removeKeyDismiss")}</Button>
            </div>
          </div>}
          {/* Keyed by what it shows, so moving to another device or to the
              add form arrives with the sheet's short entrance (devices.css). */}
          {!loaded ? <p className="loader-line" role="status"><Loader />{t("board.devices.loading")}</p>
            : step ? null
            : <div className="devices-pane" key={adding ? "add" : remote?.id ?? "none"}>{adding ? addForm : remote ? deviceBody(remote) : null}</div>}
          {approval && <div className="devices-trust devices-pane">
            <h3>{t("board.devices.tailscaleApproval")}</h3>
            <p>{t("board.devices.tailscaleHint")}</p>
            <div className="devices-actions">
              <Button type="button" onClick={() => { setApproval(null); setAwaitingApproval(false); }}>{t("common.cancel")}</Button>
              <a ref={approvalLink} className="btn primary" href={approval.url} target="_blank" rel="noopener noreferrer"
                onClick={() => setAwaitingApproval(true)}>{t("board.devices.openApproval")}</a>
            </div>
          </div>}
          {passwordFor && <form className="devices-form devices-trust devices-pane" onSubmit={enroll}>
            {/* Nothing here turns itself off while the key is authorized (#620):
                the field only stops taking text, and start() refuses a second
                submit, so focus stays where the press left it. */}
            <fieldset aria-busy={busy}>
              <h3>{t("board.devices.passwordTitle")}</h3>
              <p className="devices-hint">{t("board.devices.forTarget", { target: targetLabel(passwordFor.draft ?? passwordFor.device ?? {}) })}</p>
              <label>{t("board.devices.password")}<Input ref={passwordField} required readOnly={busy} type="password" name="password" autoComplete="off" maxLength={1024} /></label>
              <p>{t("board.devices.passwordHint")}</p>
              <div className="devices-actions">
                <Button type="button" onClick={() => { setPasswordFor(null); setProblem(null); }}>{t("common.cancel")}</Button>
                <Button variant="primary" type="submit" aria-disabled={busy || undefined}>{t("board.devices.authorizeKey")}</Button>
              </div>
            </fieldset>
          </form>}
          {challenge && <div className="devices-trust devices-pane">
            <h3>{t("board.devices.verify")}</h3>
            <p className="devices-hint">{t("board.devices.forTarget", { target: targetLabel(challenge.draft ?? challenge.device ?? {}) })}</p>
            <p>{t("board.devices.verifyHint")}</p>
            <ul>{challenge.reply.keys?.map(key => <li key={key.fingerprint}><code>{key.keyType} {key.fingerprint}</code></li>)}</ul>
            <div className="devices-actions">
              <button ref={trustCancel} className="btn" type="button" onClick={() => setChallenge(null)}>{t("common.cancel")}</button>
              <button className="btn primary" type="button" disabled={!challenge.reply.confirm || !challenge.reply.keys?.length} onClick={() => void trust()}>
                {t("board.devices.trust")}
              </button>
            </div>
          </div>}
          {busy && loaded && (adding || step) && <p className="loader-line" role="status"><Loader />{t("board.devices.checking")}</p>}
          {problem && <div ref={problemBox} className="devices-error" role="alert">
            <p>{t(problem.key, { device: problem.device ?? "" })}</p>
            {problem.keyChange && <div className="devices-key">
              <p>{t(problem.confirm ? "board.devices.keyChangedStepsTrust" : "board.devices.keyChangedSteps")}</p>
              {problem.keyChange.fingerprint && <p className="devices-key-line">
                <span>{t("board.devices.keyChangedNew")}</span>
                <code>{problem.keyChange.fingerprint}</code>
              </p>}
              {problem.keyChange.knownHosts && <p className="devices-key-line">
                {t("board.devices.keyChangedEntry", { file: problem.keyChange.knownHosts.file, line: problem.keyChange.knownHosts.line })}
              </p>}
              {problem.keyChange.command && <div className="devices-key-line">
                <span>{t("board.devices.keyChangedCommand")}</span>
                <KeyLine text={problem.keyChange.command} />
              </div>}
              {problem.confirm && <div className="devices-actions">
                <Button variant="primary" aria-disabled={busy || undefined}
                  onClick={() => { if (!operation.current) void trustKey(problem.confirm, problem.target?.draft, problem.target?.device); }}>
                  {t("board.devices.trustNewKey")}
                </Button>
              </div>}
            </div>}
          </div>}
          {problem?.publicKey && <KeyLine text={problem.publicKey} />}
        </section>
      </div>
    </Dialog>, document.body,
  );
}
