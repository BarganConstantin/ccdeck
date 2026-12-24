import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSshConfig, runSsh, sshArgs, sshConfigArgs } from "./device-ssh.mjs";

const HELPER = fileURLToPath(new URL("./device-askpass.mjs", import.meta.url));
const shellWord = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

export function validDevicePassword(password) {
  return typeof password === "string" && password.length > 0
    && Buffer.byteLength(password, "utf8") <= 1024 && !/[\r\n\0]/.test(password);
}

/** One non-multiplexed password attempt using the system's trusted host keys.
 * The caller supplies a fixed remote command and optional public input.
 * Keep jump hosts on the system SSH credential flow. */
export async function runDevicePassword(device, password, { command, input, env = process.env, bin, prefix, spawnImpl } = {}) {
  if (process.platform === "win32") return { type: "password_unsupported" };
  if (!validDevicePassword(password)) return { type: "password_invalid" };
  const sshOpts = { env, bin, prefix, spawnImpl };
  const config = await runSsh(sshConfigArgs(device), { ...sshOpts, timeoutMs: 5_000, maxOut: 64 << 10 });
  if (config.code !== 0 || config.overflow) return { type: "password_unavailable" };
  const { hostname, user, proxy, hostKeyAlias } = parseSshConfig(config.stdout);
  if (!hostname || !user || proxy) return { type: "password_unavailable" };
  // OpenSSH words the prompt "%.30s@%.128s's password: ", naming the host
  // key alias when the configuration sets one.
  const prompt = passwordPrompt(user, hostKeyAlias ?? hostname);

  const dir = await mkdtemp(join(tmpdir(), "ccd-auth-"));
  const socketPath = join(dir, "p");
  const helper = join(dir, "ask");
  let served = false;
  const secret = Buffer.from(password + "\n", "utf8");
  const server = createServer((peer) => {
    peer.on("error", () => {});
    peer.setTimeout(2_000, () => peer.destroy());
    if (served) return peer.end();
    served = true;
    peer.end(secret);
  });

  try {
    await writeFile(helper, `#!/bin/sh\nexec ${shellWord(process.execPath)} ${shellWord(HELPER)} "$@"\n`, { flag: "wx", mode: 0o700 });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    const args = sshArgs(device, { mode: "password", command });
    const result = await runSsh(args, {
      ...sshOpts, input, maxOut: 4096, askpass: {
        helper, socketPath, prompt,
      },
    });
    return { type: "attempted", result };
  } finally {
    secret.fill(0);
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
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
