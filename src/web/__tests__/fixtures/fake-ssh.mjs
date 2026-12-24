// A stand-in for the system `ssh`, for the device tests. No network, no keys:
// every machine it "reaches" is a line in a scenario file, and every call it
// gets is written down so a test can read back exactly what the deck ran.
//
// Everything lives under the directory FAKE_SSH_DIR names:
//
//   scenario.json   { hosts: { <destination>: Host } }
//   calls.jsonl     one line per run: { argv, env: { LC_ALL, SSH_ASKPASS_REQUIRE } }
//   home/.ssh/known_hosts   the "user's" known_hosts, the file `-G` reports
//
// Host: {
//   net:     "ok" | "refused" | "dns" | "hang" | "noroute"   (default ok)
//            | "lost": a live master drops, as a cut network or a
//            restart there would, and new connections are refused
//   key:     base64 host key blob (ssh-ed25519)
//   auth:    "ok" | "denied"                                  (default ok)
//   hostName: what `uname -n` prints there, raw (default: no uname, exit 127)
//   ccdeck:  null (not installed) | { version, path: "plain" | "posix", deck: bool, sessions: [...], raw?: string,
//            startFails?: bool, renames?: false (a ccdeck from before rename answers bad_request),
//            image?: "ok" | "old" (answers bad_request) | "early" (answers without reading stdin) | "badpath" | "windows",
//            history?: false (a ccdeck from before History over SSH answers bad_request), historyRows?: [...] }
//   npm:     what an install of ccdeck meets there (default "missing"):
//            "ok" installs it, under ~/.local, so only the POSIX way finds it,
//            and writes that back to scenario.json; "missing" no npm (127);
//            "old-node" a Node older than 18 (3); "eacces" npm refused (243)
// }
//
// Installing and starting change the machine, so both are written back to
// scenario.json and the next run sees them, as the next `ssh` would.
//
// Run by node: `node fake-ssh.mjs <ssh arguments>`, or through a `ssh` shim on
// PATH that does the same.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { dirname, join } from "node:path";

const dir = process.env.FAKE_SSH_DIR;
if (!dir) { process.stderr.write("fake-ssh: FAKE_SSH_DIR is not set\n"); process.exit(254); }
const argv = process.argv.slice(2);
appendFileSync(join(dir, "calls.jsonl"), JSON.stringify({
  argv, env: { LC_ALL: process.env.LC_ALL ?? null, SSH_ASKPASS_REQUIRE: process.env.SSH_ASKPASS_REQUIRE ?? null },
}) + "\n");

// ── the command line, the way ssh's getopt reads it ─────────────────────────
const WITH_VALUE = new Set(["-o", "-S", "-l", "-p", "-O", "-F", "-i", "-J", "-E"]);
const opts = {};
const flags = new Set();
let socket = null, user = null, port = null, control = null, identity = null;
let i = 0;
for (; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--") { i++; break; }
  if (!a.startsWith("-")) break;
  if (WITH_VALUE.has(a)) {
    const v = argv[++i];
    if (a === "-o") { const eq = v.indexOf("="); opts[v.slice(0, eq).toLowerCase()] = v.slice(eq + 1); }
    else if (a === "-S") socket = v;
    else if (a === "-i") identity = v;
    else if (a === "-l") user = v;
    else if (a === "-p") port = v;
    else if (a === "-O") control = v;
    continue;
  }
  flags.add(a);
}
const dest = argv[i];
const command = argv.slice(i + 1).join(" ");
if (!dest) { process.stderr.write("usage: ssh destination\n"); process.exit(255); }
if (dest.startsWith("-")) { process.stderr.write("hostname contains invalid characters\n"); process.exit(255); }

const scenario = JSON.parse(readFileSync(join(dir, "scenario.json"), "utf8"));
const host = scenario.hosts?.[dest] ?? { net: "dns" };
const userKnownHosts = join(dir, "home", ".ssh", "known_hosts");
const fail = (text, code = 255) => { process.stderr.write(text.endsWith("\n") ? text : `${text}\n`); process.exit(code); };

// `ssh -G`: what the configuration resolves the destination to.
if (flags.has("-G")) {
  process.stdout.write([
    `user ${user ?? "me"}`, `hostname ${dest}`, `port ${port ?? 22}`,
    `userknownhostsfile ${userKnownHosts} ${userKnownHosts}2`, "",
  ].join("\n"));
  process.exit(0);
}

// `ssh -O exit`: tell a master on a socket to go.
if (control) {
  if (socket && existsSync(socket)) { rmSync(socket, { force: true }); process.exit(0); }
  fail(`Control socket connect(${socket}): No such file or directory`);
}

// Through a live master, nothing about the network or the key is asked again.
const viaMaster = socket && !flags.has("-M") && existsSync(socket);

let hung = false;
if (!viaMaster) {
  const net = host.net ?? "ok";
  if (net === "dns") fail(`ssh: Could not resolve hostname ${dest}: Name or service not known`);
  if (net === "refused" || net === "lost") fail(`ssh: connect to host ${dest} port ${port ?? 22}: Connection refused`);
  if (net === "noroute") fail(`ssh: connect to host ${dest} port ${port ?? 22}: No route to host`);
  if (net === "hang") { hung = true; setInterval(() => {}, 1 << 30); }
  else checkHostKey();
}

function checkHostKey() {
  const name = port && port !== "22" ? `[${dest}]:${port}` : dest;
  const file = opts.userknownhostsfile ? opts.userknownhostsfile.replace(/^"|"$/g, "") : userKnownHosts;
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : [];
  // A host field is the name, a comma list holding it, or its salted hash.
  const matches = (field) => {
    if (field === name) return true;
    const hashed = /^\|1\|([^|]+)\|([^|]+)$/.exec(field ?? "");
    if (hashed) return createHmac("sha1", Buffer.from(hashed[1], "base64")).update(name).digest("base64") === hashed[2];
    return (field ?? "").split(",").includes(name);
  };
  const known = lines.map(l => l.trim().split(/\s+/)).filter(f => matches(f[0]));
  const strict = opts.stricthostkeychecking;
  if (known.length && !known.some(f => f[2] === host.key)) {
    const at = lines.findIndex(l => matches(l.trim().split(/\s+/)[0]));
    fail([
      "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@",
      "@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @",
      "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@",
      "The fingerprint for the ED25519 key sent by the remote host is",
      `${host.fingerprint ?? "SHA256:unknown"}.`,
      `Offending ED25519 key in ${host.offendingFile ?? file}:${at + 1}`,
      `Host key for ${name} has changed and you have requested strict checking.`,
      "Host key verification failed.",
    ].join("\n"));
  }
  if (!known.length) {
    if (strict === "accept-new") {
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, `${name} ssh-ed25519 ${host.key}\n`);
    } else {
      fail(`No ED25519 host key is known for ${name} and you have requested strict checking.\nHost key verification failed.`);
    }
  }
  // Every way of authenticating switched off: how the deck's learning run ends.
  if (opts.pubkeyauthentication === "no") fail(`${user ?? "me"}@${dest}: Permission denied (publickey).`);
  if (host.auth === "password" && (!host.authorizedIdentity || host.authorizedIdentity !== identity)) fail(`${user ?? "me"}@${dest}: Permission denied (publickey,password).`);
  if (host.auth === "denied") fail(`${user ?? "me"}@${dest}: Permission denied (publickey).`);
}

// A master: hold the socket until told to stop.
if (hung) { /* never answers */ }
else if (flags.has("-M")) {
  if (host.approval) {
    process.stderr.write("To authenticate, visit:\n" + host.approval + "\n");
    const wait = setInterval(() => {
      if (!existsSync(join(dir, "approved"))) return;
      clearInterval(wait);
      writeFileSync(socket, "");
    }, 30);
  } else writeFileSync(socket, "");
  const stop = () => { rmSync(socket, { force: true }); process.exit(0); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  // The connection is cut while the master holds it.
  setInterval(() => {
    let now;
    try { now = JSON.parse(readFileSync(join(dir, "scenario.json"), "utf8")).hosts?.[dest]; } catch { return; }
    if (now?.net !== "lost") return;
    rmSync(socket, { force: true });
    process.stderr.write(`Connection to ${dest} closed by remote host.\n`);
    process.exit(255);
  }, 30);
  setInterval(() => {}, 1 << 30);
} else {
  runRemote(command);
}

function remember(change) {
  change(scenario.hosts[dest]);
  writeFileSync(join(dir, "scenario.json"), JSON.stringify(scenario));
}

function runInstall(posix) {
  appendFileSync(join(dir, "installs.jsonl"), JSON.stringify({ dest, posix }) + "\n");
  if (!posix) fail("bash: line 1: npm: command not found", 127);
  const npm = host.npm ?? "missing";
  if (npm === "missing") process.exit(127);
  if (npm === "old-node") process.exit(3);
  if (npm === "eacces") fail("npm ERR! code EACCES\nnpm ERR! Error: EACCES: permission denied", 243);
  remember(h => { h.ccdeck = { version: "4.8.0", path: "posix", deck: false, sessions: [] }; });
  process.stdout.write("added 193 packages in 9s\n");
  process.exit(0);
}

function runRemote(cmd) {
  if (cmd === "exit") process.exit(0);
  // The host name probe: a machine with no `hostName` here has no `uname`.
  if (cmd === "uname -n") {
    if (host.hostName === undefined) fail("sh: uname: command not found", 127);
    process.stdout.write(host.hostName);
    process.exit(0);
  }
  const ccdeck = host.ccdeck ?? null;
  const posix = cmd.startsWith("sh -c '");
  if (/npm install -g --no-fund --no-audit (--prefix "\$HOME\/\.local" )?ccdeck@latest/.test(cmd)) runInstall(posix);
  const verb = cmd.endsWith(" sessions --json") ? "sessions" : cmd.endsWith(" --version") ? "version"
    : cmd.endsWith(" workspace-ssh") ? "workspace" : cmd.endsWith(" --no-open") ? "start" : null;
  const known = cmd === "ccdeck --version" || cmd === "ccdeck sessions --json" || cmd === "ccdeck workspace-ssh" || cmd === "ccdeck --no-open"
    || (posix && /' ccdeck (--version|sessions --json|workspace-ssh|--no-open)$/.test(cmd));
  if (!known || !verb) fail(`fake-ssh: unexpected remote command: ${cmd}`, 99);
  const found = ccdeck && (posix || (ccdeck.path ?? "plain") === "plain");
  if (!found) fail(posix ? "" : "bash: line 1: ccdeck: command not found", 127);
  if (verb === "version") { process.stdout.write(`${ccdeck.version}\n`); process.exit(0); }
  if (verb === "start") {
    appendFileSync(join(dir, "starts.jsonl"), JSON.stringify({ dest }) + "\n");
    if (ccdeck.startFails) fail("ccdeck: the deck did not come up", 1);
    remember(h => { h.ccdeck.deck = true; });
    process.stdout.write("  ✓  server ready    http://127.0.0.1:4317\n");
    process.exit(0);
  }
  if (verb === "workspace") {
    const image = ccdeck.image ?? null;
    // A picture: the question is large, so only its size is written down. An
    // "early" device never reads stdin: ssh's write to it ends in EPIPE.
    if (image === "early") {
      appendFileSync(join(dir, "workspace.jsonl"), JSON.stringify({ action: "image", early: true }) + "\n");
      process.stdout.write(JSON.stringify({ version: 1, ok: true, path: "/home/ana/.ccdeck/chat-images/a.png", platform: "linux" }) + "\n");
      process.exit(0);
    }
    const question = JSON.parse(readFileSync(0, "utf8"));
    if (question.action === "image") {
      appendFileSync(join(dir, "workspace.jsonl"), JSON.stringify({ action: "image", length: question.data.length }) + "\n");
      const answers = {
        old: [{ version: 1, ok: false, code: "bad_request" }, 1],
        badpath: [{ version: 1, ok: true, path: "relative/a.png", platform: "linux" }, 0],
        windows: [{ version: 1, ok: true, path: "C:\\Users\\ana\\a.png", platform: "win32" }, 0],
      };
      const [body, code] = answers[image] ?? [{ version: 1, ok: true, path: "/home/ana/.ccdeck/chat-images/a.png", platform: "linux" }, 0];
      process.stdout.write(JSON.stringify(body) + "\n");
      process.exit(code);
    }
    appendFileSync(join(dir, "workspace.jsonl"), JSON.stringify(question) + "\n");
    // A rename: a ccdeck from before it answers bad_request (ccdeck.renames
    // false), and a current one says the name it kept.
    // A page of History: a ccdeck from before it answers bad_request.
    if (question.action === "history") {
      const old = ccdeck.history === false;
      process.stdout.write(JSON.stringify(old
        ? { version: 1, ok: false, code: "bad_request" }
        : { version: 1, ok: true, rows: ccdeck.historyRows ?? [], next: ccdeck.historyNext ?? null, limited: false }) + "\n");
      process.exit(old ? 1 : 0);
    }
    if (question.action === "rename") {
      const old = ccdeck.renames === false;
      process.stdout.write(JSON.stringify(old
        ? { version: 1, ok: false, code: "bad_request" }
        : { version: 1, ok: true, name: question.name }) + "\n");
      process.exit(old ? 1 : 0);
    }
    process.stdout.write(JSON.stringify({
      version: question.version, ok: true, port: 4317, ticket: "A".repeat(43),
      sessionId: question.sessionId ?? null, launchKey: question.key,
    }) + "\n");
    process.exit(0);
  }
  if (ccdeck.raw !== undefined) { process.stdout.write(ccdeck.raw); process.exit(ccdeck.rawCode ?? 0); }
  if (!ccdeck.deck) {
    process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: false, error: { code: "no_deck", message: "no deck is running" } }) + "\n");
    process.exit(3);
  }
  process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: true, deck: { port: 4317, version: ccdeck.deckVersion ?? ccdeck.version }, sessions: ccdeck.sessions ?? [] }) + "\n");
  process.exit(0);
}
