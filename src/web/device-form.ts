// What the Devices dialog's add form reads, kept apart from drawing: the one
// address field a person types (as VS Code's Remote-SSH and Zed take it), and
// the sentence each answer of a test or a save is worded with.
//
// ONE FIELD, TWO SHAPES. `user@host` (with `:port` after it, or `[v6]:port`)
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

/** A reply from /api/devices, as far as wording it goes. */
export interface DeviceReply {
  ok?: boolean;
  type?: string;
  error?: string;
  detail?: string;
}

const KEYS: Readonly<Record<string, MessageKey>> = {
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
  full: "board.devices.full",
  invalid: "board.devices.invalid",
};

/** The sentence for a reply that did not pass. ccdeck missing on the device
 *  is said two ways: install it there, or start it there. */
export function replyErrorKey(reply: DeviceReply): MessageKey {
  const type = reply.error ?? reply.type ?? "";
  if (type === "no_remote_ccdeck" && reply.detail === "not_installed") return "board.devices.notInstalled";
  if (type === "no_remote_ccdeck" && reply.detail === "not_running") return "board.devices.notRunning";
  if (type === "install_failed") return INSTALL_KEYS[reply.detail ?? ""] ?? "board.devices.installFailed";
  if (type === "start_failed") return "board.devices.startFailed";
  return KEYS[type] ?? "board.devices.failed";
}

/** Why an Install did not finish, as the deck says it (device-remote.mjs). */
const INSTALL_KEYS: Readonly<Record<string, MessageKey>> = {
  npm_missing: "board.devices.npmMissing",
  node_too_old: "board.devices.nodeTooOld",
  no_permission: "board.devices.npmDenied",
};
