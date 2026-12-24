import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSshConfig, runSsh, sshArgs, sshConfigArgs } from "./device-ssh.mjs";

const HELPER = fileURLToPath(new URL("./device-askpass.mjs", import.meta.url));
const PRELOAD = fileURLToPath(new URL("./device-askpass-preload.cjs", import.meta.url));
const shellWord = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

/** True when `ssh -V` output names OpenSSH 8.4 or later: the first version that
 *  honours SSH_ASKPASS_REQUIRE=force and that starts every keyboard-interactive
 *  prompt with "(user@host) ", so a prompt can never look like a Node option. */
export function sshSupportsPasswordHelper(versionText) {
  const m = /OpenSSH_(?:for_Windows_)?(\d+)\.(\d+)/.exec(String(versionText ?? ""));
  if (!m) return false;
  const major = Number(m[1]), minor = Number(m[2]);
  return major > 8 || (major === 8 && minor >= 4);
}

/** Whether this computer's ssh can hand ccdeck a password prompt safely.
 *  Always true off Windows (a shell file does it there). */
export async function passwordLoginReady({ platform = process.platform, bin, prefix, env, spawnImpl } = {}) {
  if (platform !== "win32") return true;
  try {
    const r = await runSsh(["-V"], { bin, prefix, env, spawnImpl, timeoutMs: 5_000, maxOut: 4096 });
    return sshSupportsPasswordHelper(r.stdout + "\n" + r.stderr);
  } catch {
    return false;
  }
}

/** NODE_OPTIONS value that preloads a file, quoted for Node's own parser. */
const requireOption = (file) => `--require "${file.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export function validDevicePassword(password) {
  return typeof password === "string" && password.length > 0
    && Buffer.byteLength(password, "utf8") <= 1024 && !/[\r\n\0]/.test(password);
}

/** One non-multiplexed password attempt using the system's trusted host keys.
 * The caller supplies a fixed remote command and optional public input.
 * Keep jump hosts on the system SSH credential flow. */
export async function runDevicePassword(device, password, { command, input, env = process.env, bin, prefix, spawnImpl, platform = process.platform, pipeName = () => "\\\\.\\pipe\\ccdeck-askpass-" + randomBytes(16).toString("hex") } = {}) {
  if (!validDevicePassword(password)) return { type: "password_invalid" };
  const sshOpts = { env, bin, prefix, spawnImpl };
  const config = await runSsh(sshConfigArgs(device), { ...sshOpts, timeoutMs: 5_000, maxOut: 64 << 10 });
  if (config.code !== 0 || config.overflow) return { type: "password_unavailable" };
  const { hostname, user, proxy, hostKeyAlias } = parseSshConfig(config.stdout);
  if (!hostname || !user || proxy) return { type: "password_unavailable" };
  // OpenSSH names the host key alias in its prompts when the configuration
  // sets one.
  const who = { user, host: hostKeyAlias ?? hostname };

  // POSIX: a private folder holds the socket and a tiny shell file ssh runs.
  // Windows: a named pipe, and ssh runs node itself with the preload (a .cmd
  // file would be parsed again by cmd.exe, which can inject the prompt).
  const win = platform === "win32";
  const dir = win ? null : await mkdtemp(join(tmpdir(), "ccd-auth-"));
  const socketPath = win ? pipeName() : join(dir, "p");
  const state = { served: null, extra: false };
  const secret = Buffer.from(password + "\n", "utf8");
  const server = createServer((peer) => {
    peer.on("error", () => {});
    peer.setTimeout(2_000, () => peer.destroy());
    // The helper sends its prompt as one line; the deck decides what to answer.
    let line = Buffer.alloc(0);
    let decided = false;
    peer.on("data", (chunk) => {
      if (decided) return;
      line = Buffer.concat([line, chunk]);
      const end = line.indexOf(10);
      if (end < 0 && line.length <= 1024) return;
      decided = true;
      if (end < 0) return peer.destroy();
      const prompt = line.subarray(0, end).toString("utf8");
      if (answerPrompt(state, prompt, who).answer) peer.end(secret);
      else peer.end();
    });
  });

  try {
    let askpass = { helper: process.execPath, socketPath, env: {
      // Replaces any NODE_OPTIONS the deck had; ELECTRON_RUN_AS_NODE keeps the
      // desktop app from opening a window when ssh starts it.
      ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: requireOption(PRELOAD), CCDECK_ASKPASS_SCRIPT: HELPER,
    } };
    if (!win) {
      const helper = join(dir, "ask");
      await writeFile(helper, `#!/bin/sh\nexec ${shellWord(process.execPath)} ${shellWord(HELPER)} "$@"\n`, { flag: "wx", mode: 0o700 });
      askpass = { helper, socketPath };
    }
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    const args = sshArgs(device, { mode: "password", command });
    const result = await runSsh(args, {
      ...sshOpts, input, maxOut: 4096, askpass,
    });
    return { type: "attempted", result, extraPrompt: state.extra };
  } finally {
    secret.fill(0);
    if (server.listening) await new Promise(resolve => server.close(resolve));
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

/** Decide whether the password goes to one askpass prompt. `state` is
 *  `{ served: null | "password" | "kbd", extra: boolean }` and is updated:
 *  the password is sent at most once, and only for the password method's
 *  prompt or a keyboard-interactive prompt that asks for the password and
 *  nothing else. Any other prompt, or a second keyboard-interactive one,
 *  means the server asks for more (`extra`). */
export function answerPrompt(state, prompt, { user, host }) {
  const text = String(prompt).trimEnd();
  if (text === passwordPrompt(user, host)) {
    if (state.served) return { answer: false };
    state.served = "password";
    return { answer: true };
  }
  if (text === `(${user}@${host}) Password:` || text === "Password:") {
    if (state.served === "password") return { answer: false }; // A wrong password, asked again by the other method.
    if (state.served === "kbd") {
      state.extra = true;
      return { answer: false };
    }
    state.served = "kbd";
    return { answer: true };
  }
  state.extra = true;
  return { answer: false };
}

/** The prompt OpenSSH prints for a password: the user clipped to 30 bytes and
 *  the host to 128, whatever `@` the user holds. Compared as text, not as a
 *  pattern, so nothing in a name needs escaping. */
export function passwordPrompt(user, host) {
  return `${clip(user, 30)}@${clip(host, 128)}'s password:`;
}

/** The first `bytes` bytes of a name, the way a C "%.Ns" prints it. */
function clip(text, bytes) {
  return Buffer.from(text, "utf8").subarray(0, bytes).toString("utf8");
}

// Run a fixed command on the remote user's Unix shell. The public key
// travels as stdin, and private keys and passwords never travel as input.
export const INSTALL_DEVICE_KEY = "sh -c " + shellWord(`
set -eu
umask 077
IFS= read -r key
case "$key" in 'ssh-ed25519 '*" ccdeck-device") ;; *) exit 64 ;; esac
[ -n "$HOME" ]
dir="$HOME/.ssh"
file="$dir/authorized_keys"
[ ! -L "$dir" ] && [ ! -L "$file" ] || exit 65
mkdir -p "$dir"
[ ! -e "$file" ] || [ -f "$file" ] || exit 65
if [ ! -e "$file" ] || ! grep -Fqx -- "$key" "$file"; then
  if [ -s "$file" ] && [ -n "$(tail -c 1 "$file")" ]; then printf '\\n' >> "$file"; fi
  printf '%s\\n' "$key" >> "$file"
fi
`.trim());

// The undo of INSTALL_DEVICE_KEY: same stdin line, same checks. It drops only
// lines that are exactly the key, and leaves every other line as it was.
export const REMOVE_DEVICE_KEY = "sh -c " + shellWord(`
set -eu
umask 077
IFS= read -r key
case "$key" in 'ssh-ed25519 '*" ccdeck-device") ;; *) exit 64 ;; esac
[ -n "$HOME" ]
dir="$HOME/.ssh"
file="$dir/authorized_keys"
[ ! -L "$dir" ] && [ ! -L "$file" ] || exit 65
[ ! -e "$dir" ] || [ -d "$dir" ] || exit 65
[ -e "$file" ] || exit 0
[ -f "$file" ] || exit 65
grep -Fqx -- "$key" "$file" || exit 0
tmp=$(mktemp "$dir/.authorized_keys.XXXXXX") || exit 66
status=0
grep -Fvx -- "$key" "$file" > "$tmp" || status=$?
if [ "$status" -ge 2 ]; then
  rm -f "$tmp"
  exit 66
fi
mv -f "$tmp" "$file" || { rm -f "$tmp"; exit 66; }
`.trim());
