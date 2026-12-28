// What the Devices dialog's add form reads, kept apart from drawing: the
// User, Host and Port fields (and the one address a person may paste into
// them, as VS Code's Remote-SSH and Zed take it), and the sentence each
// answer of a test or a save is worded with.
//
// AN ADDRESS HAS TWO SHAPES. `user@host` (with `:port` after it, or `[v6]:port`)
// is a host, a user and a port; anything without an `@` is a Host alias that
// the person's own ~/.ssh/config resolves — a plain hostname works the same
// way, since ssh treats an alias it has no block for as the host itself. The
// server checks every value again (device-input.mjs); this only splits.
import type { MessageKey } from "./i18n";

export type AddressDraft = { alias: string } | { host: string; user: string; port?: number };

/** The draft a typed address names, or null for one that names nothing. */
export function parseAddress(text: string): AddressDraft | null {
  const value = text.trim().replace(/^ssh\s+/, "");
  if (!value || /\s/.test(value)) return null;
  const at = value.lastIndexOf("@");
  if (at < 0) return /[:[\]]/.test(value) ? null : { alias: value };
  const user = value.slice(0, at);
  let rest = value.slice(at + 1);
  if (!user || !rest) return null;
  let port: number | undefined;
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(rest);
  if (v6) {
    rest = v6[1];
    if (v6[2]) port = Number(v6[2]);
  } else {
    const m = /^([^:]+):(\d+)$/.exec(rest);
    if (m) { rest = m[1]; port = Number(m[2]); }
    else if (rest.includes(":")) return null;
  }
  if (port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535)) return null;
  return port === undefined ? { host: rest, user } : { host: rest, user, port };
}

export type Fields = { user: string; host: string; port: string };

/**
 * What pasting `text` into the User or the Host field fills in, or null when
 * the text is just that field's own value and nothing is to be split.
 *
 * A Host never holds an `@`, so any `@` in it is an address (`user@host:port`,
 * `name@outlook.com@host`): split at the last one. A User may be an e-mail
 * address, so `name@outlook.com` pasted there stays a user name; it is split
 * only when it can no longer be one — a second `@`, or a port, or a bracketed
 * address after the last `@`.
 */
export function splitPasted(text: string, into: "user" | "host"): Fields | null {
  const value = text.trim().replace(/^ssh\s+/, "");
  const at = value.lastIndexOf("@");
  if (at < 0) return null;
  const tail = value.slice(at + 1);
  if (into === "user" && value.indexOf("@") === at && !/:\d+$|^\[/.test(tail)) return null;
  const draft = parseAddress(value);
  if (!draft || !("host" in draft)) return null;
  return { user: draft.user, host: draft.host, port: draft.port === undefined ? "" : String(draft.port) };
}

/** The draft the three fields name, or null while one is missing or wrong.
 *  A Host that still carries an address or a `:port` is read as one. */
export function draftFromFields({ user, host, port }: Fields): AddressDraft | null {
  let u = user.trim(), h = host.trim(), p = port.trim();
  const whole = splitPasted(h, "host");
  if (whole) ({ user: u, host: h, port: p } = { user: whole.user, host: whole.host, port: p || whole.port });
  else {
    const m = /^([^:[\]@\s]+):(\d+)$/.exec(h);
    if (m && !p) { h = m[1]; p = m[2]; }
  }
  if (!u || !h || /\s/.test(u + h) || h.includes("@")) return null;
  if (!p) return { host: h, user: u };
  const n = /^\d{1,5}$/.test(p) ? Number(p) : NaN;
  return n >= 1 && n <= 65535 ? { host: h, user: u, port: n } : null;
}

/** The target a step is for, as a person types it: `user@host`, with `:port`
 *  when one is set, or `host` alone when there is no user; an alias is its own
 *  word. From the draft being added or from the saved device. */
export function targetLabel(source: { alias?: string; host?: string; user?: string; port?: number; name?: string }): string {
  if (source.host) {
    const at = source.user ? `${source.user}@${source.host}` : source.host;
    return source.port ? `${at}:${source.port}` : at;
  }
  return source.alias ?? source.name ?? "";
}

/** The draft to save once its test passed: a Name the person typed always
 *  wins; left empty, the device is called by the host name it reported. */
export function namedDraft<D extends { name?: string }>(draft: D, reply: { hostName?: unknown }): D {
  if (draft.name?.trim()) return draft;
  return typeof reply.hostName === "string" && reply.hostName.trim() ? { ...draft, name: reply.hostName.trim() } : draft;
}

/** A reply from /api/devices, as far as wording it goes. */
export interface DeviceReply {
  /** The device's own host name, on a test that reached it over SSH. */
  hostName?: string;
  ok?: boolean;
  type?: string;
  error?: string;
  detail?: string;
  /** auth_failed on Windows, where the password step does not exist: a key
   *  made by hand is what is needed. */
  keyNeeded?: boolean;
  /** Why a key could not be added (key_install_failed). */
  reason?: string;
  /** The public key line a person may add by hand, when the deck sends it. */
  publicKey?: string;
  /** Whether the deck took a refused key out again (key_verify_failed). */
  removed?: boolean;
  /** What Remove did with ccdeck's key on the device (/api/devices/remove). */
  key?: "removed" | "unreachable" | "failed" | "none";
  /** For a changed host key: the new key's fingerprint, the known_hosts entry
   *  ssh named, and the host field ssh-keygen -R takes. */
  fingerprint?: string | null;
  knownHosts?: { file: string; line: number } | null;
  hostEntry?: string | null;
}

/** What the dialog shows under "the host key changed", or null when the reply
 *  carries nothing beyond the sentence. */
export interface KeyChange {
  fingerprint: string | null;
  knownHosts: { file: string; line: number } | null;
  command: string | null;
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/** The command that removes the old entry: `ssh-keygen -R '<host>' -f '<file>'`,
 *  without `-f` when ssh named no file, and null without a host entry. */
export function knownHostsRemoveCommand({ hostEntry, file }: { hostEntry?: string | null; file?: string | null }): string | null {
  if (!hostEntry) return null;
  return `ssh-keygen -R ${shellQuote(hostEntry)}${file ? ` -f ${shellQuote(file)}` : ""}`;
}

export function keyChangeOf(reply: DeviceReply): KeyChange | null {
  if ((reply.error ?? reply.type) !== "host_key_changed") return null;
  const fingerprint = typeof reply.fingerprint === "string" && reply.fingerprint ? reply.fingerprint : null;
  const kh = reply.knownHosts;
  const knownHosts = kh && typeof kh.file === "string" && Number.isInteger(kh.line) ? { file: kh.file, line: kh.line } : null;
  const command = knownHostsRemoveCommand({ hostEntry: reply.hostEntry, file: knownHosts?.file });
  return fingerprint || knownHosts || command ? { fingerprint, knownHosts, command } : null;
}

const KEYS: Readonly<Record<string, MessageKey>> = {
  auth_failed: "board.devices.auth",
  password_rejected: "board.devices.passwordRejected",
  password_invalid: "board.devices.passwordRejected",
  password_more_needed: "board.devices.passwordMoreNeeded",
  // Windows cannot set a key up with a password yet: say what to do by hand.
  password_unsupported: "board.devices.windowsKeyNeeded",
  password_unavailable: "board.devices.passwordUnavailable",
  password_busy: "board.devices.passwordUnavailable",
  unreachable: "board.devices.unreachable",
  no_remote_ccdeck: "board.devices.remote",
  version_too_old: "board.devices.update",
  ssh_missing: "board.devices.sshMissing",
  host_key_changed: "board.devices.keyChanged",
  trust_expired: "board.devices.expired",
  duplicate: "board.devices.duplicate",
  full: "board.devices.full",
  invalid: "board.devices.invalid",
};

/** The sentence for a reply that did not pass. ccdeck missing on the device
 *  is said two ways: install it there, or start it there. */
export function replyErrorKey(reply: DeviceReply): MessageKey {
  const type = reply.error ?? reply.type ?? "";
  if (type === "auth_failed" && reply.keyNeeded) return "board.devices.windowsKeyNeeded";
  if (type === "no_remote_ccdeck" && reply.detail === "not_installed") return "board.devices.notInstalled";
  if (type === "no_remote_ccdeck" && reply.detail === "not_running") return "board.devices.notRunning";
  if (type === "install_failed") return INSTALL_KEYS[reply.detail ?? ""] ?? "board.devices.installFailed";
  if (type === "start_failed") return "board.devices.startFailed";
  if (type === "failed" && reply.detail === "known_hosts_changed") return "board.devices.keyChangedMoved";
  if (type === "failed" && reply.detail === "known_hosts_denied") return "board.devices.knownHostsDenied";
  if (type === "key_install_failed") return reply.reason === "not_plain_file" ? "board.devices.keyNotPlainFile" : "board.devices.keyWriteFailed";
  if (type === "key_verify_failed") return reply.removed === true ? "board.devices.keyRefusedRemoved" : "board.devices.keyRefusedKept";
  return KEYS[type] ?? "board.devices.failed";
}

/** Why an Install did not finish, as the deck says it (device-remote.mjs). */
const INSTALL_KEYS: Readonly<Record<string, MessageKey>> = {
  npm_missing: "board.devices.npmMissing",
  node_too_old: "board.devices.nodeTooOld",
  no_permission: "board.devices.npmDenied",
};
