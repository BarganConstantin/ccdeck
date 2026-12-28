// The register of every conditionally-skipped case in the suite, and what each
// one is expected to do on each of the three operating systems CI runs on.
//
// #525 added the three-OS matrix and one assertion to protect one gated case:
// cc-project-slug.test.ts's drive-colon rule, gated `skipIf(platform !==
// "win32")`, which "skipped" and "passed" both report as green, so a Windows
// leg could go green while the one case the Windows leg existed for carried on
// never running. That reasoning was right and it was aimed at one title.
//
// #585 is the audit of every other gate against the same reasoning, and it
// found two things the per-title assertion could not see.
//
//   The gated case the assertion protected did not need its gate. It has since
//   been un-gated — it compares tails, like its three siblings — so the title
//   the workflow looked up is not skipped anywhere any more, and an assertion
//   that only knows that one title now protects nothing.
//
//   Seven gates skip on a *runtime probe* rather than on the platform:
//   `hardLinksWork` (four sites), `readOnlyDirBlocksWrites` and
//   `existsSync(dist/web/index.html)` (two sites). A platform gate cannot lie —
//   process.platform is what it is — but a probe answers a question about the
//   machine at import time, and if the answer changes the case disappears on
//   ALL THREE legs at once, with a green matrix either side of it. The
//   dist ones are the sharpest: their condition is satisfied by a
//   *step in the workflow* (`npm run build`), so deleting that step, renaming
//   vite's `build.outDir`, or moving index.html retires the only assertion in
//   the suite that reads the artifact that actually ships — silently.
//
// So the register below states, per gate site, when the case is expected to
// skip, as a pure function of `platform`. Every claim in it is therefore
// checkable from one machine, which matters because nobody here has all three.
// Two things read it:
//
//   skip-gate-inventory.test.ts re-derives the inventory from the test sources
//   and fails if the two disagree. That is what makes adding a gate without
//   registering it go red instead of passing quietly.
//
//   .github/workflows/publish.yml reads it after the suite and compares the
//   expectations here against what vitest's JSON report actually says was
//   skipped, on every leg rather than only on Windows. That is what catches a
//   probe that started answering the other way.
//
// It is .mjs, not .ts, and it is the one non-.ts module in this directory for
// that reason: the workflow step is plain `node` on a checkout with no
// transpiler in the path, and it has to import exactly the same file the test
// does. A second copy of these numbers in YAML is the drift this issue is
// about.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The platforms the matrix runs. Node's `process.platform` values, not GitHub's
 * runner labels, because that is what the gates themselves are written against.
 */
export const PLATFORMS = ["linux", "win32", "darwin"];

/**
 * Every condition a gate in this suite is written on, and when it holds.
 *
 * Keyed by the source text of the condition exactly as it appears between the
 * parentheses of `skipIf(` / `runIf(`, whitespace collapsed. A condition with
 * no entry here is an unregistered gate, and the inventory test says so.
 *
 * `holdsOn` answers whether the CONDITION is true, not whether the case skips —
 * `skipIf` skips when it holds and `runIf` skips when it does not, and the gate
 * kind supplies that half in `skipsOn` below.
 */
export const CONDITIONS = {
  "process.platform === 'win32'": {
    holdsOn: platform => platform === "win32",
    why: "Codex POSIX file identity and process-group probes have Windows-specific counterparts.",
  },
  "process.platform !== 'win32'": {
    holdsOn: platform => platform !== "win32",
    why: "The Codex DACL, junction and AF_UNIX probes require actual Windows APIs.",
  },
  'process.platform === "win32"': {
    holdsOn: (platform) => platform === "win32",
    why: "Signals, mode bits and /bin/sh are POSIX, and the fake-Windows cases build their fixture out of shell scripts and a ComSpec pointing at one, which cannot stand in for the real cmd.exe on a machine that has it.",
  },
  WIN: {
    holdsOn: platform => platform === "win32",
    why: "Devices uses a connection per command on Windows. OpenSSH control sockets are used on POSIX, and ccdeck makes its own device keys only there.",
  },
  "mode.skip": {
    holdsOn: platform => platform === "win32",
    why: "Only the shared-connection run of the Devices suite is skipped on Windows. The per-command cases still run.",
  },
  posix: {
    holdsOn: (platform) => platform !== "win32",
    why: "`const posix = process.platform !== \"win32\"` in no-shell-hook-commands.test.ts — the cases run a real /bin/sh.",
  },
  "!hardLinksWork": {
    // A runtime probe, and this is a claim about the runners rather than about
    // the code: every GitHub-hosted image answers true, ext4, APFS and NTFS all
    // implement link(2). A container bind-mount, a network share or an overlay
    // that does not would take all four atomic-rename guards with it at once —
    // the ones proving settings.json, the hook script, the sound park and the
    // uv binary are REPLACED rather than written into — so CI asserts the
    // answer rather than trusting it.
    holdsOn: () => false,
    why: "Hard links work on every filesystem the matrix runs on, so these four never skip in CI.",
  },
  "!readOnlyDirBlocksWrites": {
    // The only probe that legitimately answers differently per platform: chmod
    // on Windows toggles a read-only bit that does not stop a write into the
    // directory, so the probe reports false there and the case is skipped. It
    // also answers false for root, which is why moving CI to a container that
    // runs as root would retire the case on Linux too — and why that has to be
    // a deliberate edit here rather than a silent skip.
    holdsOn: (platform) => platform === "win32",
    why: "chmod 0555 does not block writes on Windows (nor for root), so the case cannot fail the write without also failing the read it needs first.",
  },
  "!permissionChecks": {
    holdsOn: platform => platform === "win32",
    why: "Real directory-permission refusals require POSIX and an unprivileged user. The Linux and macOS CI runners must run these cases; root would silently bypass the refusal.",
  },
  "!hasNodeSqlite": {
    // Node 22.5+ ships `node:sqlite`, and every leg of the matrix runs 22 — so
    // like the dist gate this is satisfied by a decision in the workflow rather
    // than by anything about the machine. It guards the two cases that BUILD a
    // Chrome-shaped database and read a genuine 1.34e16 `visit_time` back out;
    // the branch case beside them is deliberately un-gated, because it has
    // something to say on a runtime without the module too.
    holdsOn: () => false,
    why: "publish.yml pins node-version 22 on all three legs, and node:sqlite ships from 22.5.",
  },
  "!existsSync(dist)": {
    // Satisfied by the `Build web bundle` step in publish.yml, not by anything
    // about the machine. The inventory test pins that step's existence for
    // exactly this reason.
    //
    // Four sites now, and each raises the stakes: theme-first-paint's one case
    // reads the built page, tarball-install-smoke's eleven PACK that build and run
    // what comes out, notices-bundle's five read the built chunks to decide
    // what THIRD_PARTY_NOTICES.md must attribute — an artifact question with a
    // licensing answer, which no amount of reading the sources can settle — and
    // guarded-reads' six ask the running server for those files. A leg
    // that stops building loses the only coverage the shipped package has, so
    // this condition answering `true` in CI is the single most expensive silent
    // skip in the register.
    holdsOn: () => false,
    why: "publish.yml runs `npm run build` before the suite, so dist/web/index.html is always on disk in CI.",
  },
  "!hasTar": {
    // A runtime probe, like the hard-link one: every runner image has a system
    // tar — GNU tar on Ubuntu, bsdtar on macOS and in System32 on Windows 10
    // and later — so it never skips in CI, and CI asserts that rather than
    // trusting it. A machine without one skips the cases instead of failing
    // on the missing tool.
    holdsOn: () => false,
    why: "Every runner has a system tar, which the desktop build's engine-packages script unpacks the npm tarball with.",
  },
  elevatedWindows: {
    // A runtime probe that answers per platform, like the read-only-directory
    // one: tui-stream-engine.test.ts asks `whoami /groups` whether its process
    // is elevated. The engine never runs terminals in an elevated process, and
    // GitHub's hosted Windows runner runs every step as an elevated
    // administrator, so on that leg the cases cannot run. If the runner ever
    // stops being elevated, the cases run and this entry is what goes red.
    holdsOn: (platform) => platform === "win32",
    why: "The engine refuses to run terminals as administrator, and the hosted Windows runner is one; a Windows PC with a normal user runs these cases.",
  },
  "!['darwin', 'linux'].includes(process.platform)": {
    holdsOn: (platform) => !["darwin", "linux"].includes(platform),
    why: "The optional local engine is verified and launched on macOS and Linux only; Windows' ownership and ACL checks are not written yet, and pro-engine-client.test.ts asserts its refusal there on every leg.",
  },
};

/**
 * The gate sites, grouped by (file, gate kind, condition) — deliberately with
 * no line numbers, which drift on every edit above them and would make this
 * register a maintenance tax rather than a check.
 *
 * `sites` is how many times that exact gate appears in that file; `cases` is
 * how many test cases sit behind them, which differs only for `describe.skipIf`
 * where one gate carries a whole block.
 */
// cc-project-slug.test.ts is deliberately absent: its drive-colon case used to
// be gated `skipIf(process.platform !== "win32")` and is not any more, which is
// why `expectedSkips("linux")` and `expectedSkips("darwin")` are now zero and
// why CI can assert the strongest possible thing on those two legs — that
// nothing was skipped at all.
export const GATES = [
  // Native Codex platform probes, each exercised on its matching CI runner.
  {"file": "codex-engine-adapter.test.ts", "gate": "it.skipIf", "condition": "process.platform === 'win32'", "sites": 1, "cases": 1},
  {"file": "codex-engine-rpc.test.ts", "gate": "it.skipIf", "condition": "process.platform === 'win32'", "sites": 1, "cases": 1},
  {"file": "codex-live-credentials.test.ts", "gate": "it.skipIf", "condition": "process.platform !== 'win32'", "sites": 2, "cases": 2},
  {"file": "codex-live-credentials.test.ts", "gate": "it.skipIf", "condition": "process.platform === 'win32'", "sites": 6, "cases": 6},
  {"file": "codex-live-rpc.test.ts", "gate": "describe.skipIf", "condition": "process.platform === 'win32'", "sites": 1, "cases": 21},
  {"file": "codex-share.test.ts", "gate": "describe.skipIf", "condition": "process.platform !== 'win32'", "sites": 1, "cases": 1},
  {"file": "codex-windows-private.test.ts", "gate": "describe.skipIf", "condition": "process.platform !== 'win32'", "sites": 2, "cases": 7},
  {"file": "codex-windows-rpc.test.ts", "gate": "describe.skipIf", "condition": "process.platform !== 'win32'", "sites": 1, "cases": 1},
  // ccdeck's own device key on Windows, made and checked by the real helpers.
  {"file": "device-identity-windows.test.ts", "gate": "describe.skipIf", "condition": "process.platform !== 'win32'", "sites": 1, "cases": 1},
  // History reopening a Codex session kept in the chosen account's own folder.
  // chosenCodexAccountFolder answers null on Windows by design (a reopened
  // Codex session there gets no pane of its own), and the folder it accepts is
  // one this user owns that nobody else can write: a uid and POSIX mode bits
  // Windows does not have. The same file's case that asks for that folder with
  // platform "win32" checks the Windows answer on every leg.
  { file: "session-history.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 2, cases: 2 },

  // The append queue's deadline answering false for real (log-writer.mjs's
  // withinDeadline). The wedge is a FIFO with no reader, which takes mkfifo, and
  // Windows has neither; the deadline is the same code on all three legs, and
  // the answer once the queue drains is asserted everywhere by
  // drain-before-exit and log-lifecycle-1130.
  { file: "append-deadline.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },
  // #796's tilde, driven through backupRoot() rather than read out of it (#994).
  // The rule under test is Linux's — a value is absolute when it starts with
  // "/" — and `~/data` becomes absolute only once it is joined onto a home
  // directory that is itself "/"-rooted. On Windows node's join hands back a
  // drive letter and backslashes, so the expanded value is "relative" by that
  // rule and correctly ignored: the case would be asserting the fallback there,
  // not the expansion. The rule itself is stated on all three legs by the
  // un-gated cases beside it; only the expansion is POSIX-only.
  { file: "backup-root-shared.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },
  // The pictures Chat keeps: their folder 0700, each file 0600. Windows has no
  // POSIX mode to read; the folder's place and the files' names are checked on
  // every leg by the same file's other cases.
  { file: "chat-image.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },
  { file: "codex-auth-rename-retry.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },
  { file: "codex-auth-temp-collision.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 3 },
  // The desktop launcher fixture is a POSIX shell; Windows exercises its PowerShell launcher in the same suite.
  { file: "codex-terminal-selection.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },
  // The real `--uninstall` run cleans a bash profile in a POSIX sandbox HOME;
  // Windows's PowerShell profiles are covered by the same file's unit cases.
  { file: "uninstall-codex-terminal.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },
  // Three mode assertions on the deck's discovery record, the same shape as
  // prefs-corrupt-1002's two below: the token file's 0600, the same 0600 after
  // the atomic rewrite has replaced the inode, and the 0700 on the directory
  // that rewrite's temp file is born in. Windows has no POSIX mode to read.
  // They used to gate themselves from INSIDE the body — an `if` around the only
  // assertion, and two early `return`s — which this scanner cannot see, so the
  // Windows leg reported all three as passing while running nothing (#994).
  { file: "devices-link.test.ts", gate: "describe.skipIf", condition: "mode.skip", sites: 1, cases: 18 },
  // Two single cases skip on Windows. A known_hosts that is a link is refused
  // before any line is replaced: Windows makes no symlink without developer
  // mode, and the shared-connection run already skips it through mode.skip.
  // ccdeck started again over a kept connection needs the POSIX control socket.
  { file: "devices-link.test.ts", gate: "it.skipIf", condition: "WIN", sites: 2, cases: 2 },
  { file: "devices-link.test.ts", gate: "describe.skipIf", condition: "WIN", sites: 3, cases: 9 },
  // Remove taking ccdeck's key off the device: the key folder, the removal over
  // ssh and the route. ccdeck makes no device key on Windows, so there is none
  // to take off; the page half of the same file runs on every leg.
  { file: "devices-ccd14.test.ts", gate: "describe.skipIf", condition: "WIN", sites: 3, cases: 13 },
  { file: "devices-store.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },
  { file: "discovery-live.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 3, cases: 3 },
  // #1176's swap-script block. The script that replaces an installed Mac app
  // is /bin/sh with mv, rm, kill and sleep, run for real against a bundle in a
  // temp folder with ditto, xattr and open stood in for — which runs on Linux
  // as well as macOS, and cannot run on Windows, which has no /bin/sh. Two of
  // its cases are #1758's: a plain Quit swaps the app in and opens nothing.
  { file: "desktop-updater.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 6 },
  // #1630's relaunch script, the Linux counterpart of the swap script above:
  // bash, kill and /dev/fd, run for real against a stand-in AppImage. The
  // environment it hands on and the packaging check beside it are un-gated.
  { file: "desktop-appimage-relaunch-1630.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 2 },
  // #1756: publish.yml's "Create the release" script, run with bash and a `gh`
  // stub that writes down what it was asked, so a prerelease tag is seen to
  // make a prerelease that is never Latest. Windows has no /bin/sh to hand it.
  { file: "desktop-release-prerelease-1756.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 2 },
  // The desktop app's read of the login shell, run through a real /bin/sh
  // standing in for the user's $SHELL with a profile that exports the opt-outs.
  // The app never asks a shell on Windows, where a GUI app gets the user's own
  // environment; that branch, the parse and the merge are un-gated beside it.
  { file: "desktop-shell-env.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 3 },
  // The deck's own read of the login shell's PATH, end to end, with stand-in
  // shell scripts in a temp folder: one prints the markers around a PATH
  // holding an nvm-style `claude`, which the deck's resolver finds only after
  // adopting that PATH; the other leaves a background job holding stdout, and
  // the read must end on the markers and kill it. The deck never asks a shell
  // on Windows; that branch, the parse, the merge and the fake-spawn cases are
  // un-gated beside it.
  { file: "login-shell-path.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 2 },
  { file: "exec-shim-callers.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 5, cases: 5 },
  // The hook command's fallback to the node on PATH once the recorded one is
  // gone, run through a real /bin/sh with stand-in nodes that write down their
  // argv. Windows keeps the direct command and has no /bin/sh to run it with;
  // its quoting is executed through cmd.exe by no-shell-hook-commands.
  { file: "hook-command-node-fallback.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 3 },
  // The Copilot CLI hooks file's POSIX entry, run through the real /bin/sh it
  // names: hostile paths stay data, and a missing hook.js or node ends with 0
  // rather than denying the tool call. Windows entries start node directly,
  // with no shell, and the same file runs that argv on every leg.
  { file: "copilot-hooks.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 4 },
  { file: "exec-timeout.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 2, cases: 2 },
  { file: "exec-descendants.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 7 },
  { file: "exec-windows.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 3, cases: 3 },
  // A real deck sent SIGHUP, to see its shutdown run, and four more signalled
  // between writing their record and the end of the boot — SIGHUP, SIGTERM,
  // SIGINT, and one that must not finish booting. Windows cannot send a process
  // any of them: there a child.kill of any signal is TerminateProcess.
  { file: "hangup-shuts-down.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 2, cases: 5 },
  // #1002's two mode assertions, the same shape as codex-auth-temp-collision's
  // above and for the same reason: they read POSIX permission bits off a real
  // file — the quarantined prefs.json, and the temp file the private key is
  // staged in — and Windows has none to read. Everything else in that file,
  // including every assertion about what is kept and what refuses to write,
  // runs on all three legs.
  { file: "prefs-corrupt-1002.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 2, cases: 2 },
  // The terminal socket relayed to the optional local engine, against a signed
  // test double started as the engine. An engine installation is verified and
  // launched on macOS and Linux only — Windows' ownership and ACL checks are
  // not there yet — so neither block can start one on Windows. What a deck
  // with no engine does is pro-engine-terminal-off, un-gated, on every leg.
  { file: "pro-engine-terminal.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 2, cases: 28 },
  // The optional engine's own boundary: install verification, the signed
  // handshake and the request lifecycle, against the same test double. Written
  // on the two platforms the installer accepts rather than on win32, so a
  // fourth platform skips rather than failing an installation it never accepts.
  // The step that brings the engine in from its npm package, on real files and
  // symlinks, the Windows rules against a mocked ACL reader, which write the
  // same fixtures to disk, and a folder above the data folder that only the
  // user's own group can write (Linux's rule, asked for as Linux on a Mac too,
  // with mocked account files): four blocks, on the same two platforms.
  { file: "engine-package.test.ts", gate: "describe.skipIf", condition: "!['darwin', 'linux'].includes(process.platform)", sites: 4, cases: 36 },
  // The install's tightening of the deck's own data folder before it checks
  // an engine there: a folder made 0775 under a 0002 umask ends 0755, and a
  // writable folder above it is left alone and makes the check fail. Both read
  // and set POSIX mode bits on real folders, which Windows does not have.
  { file: "engine-install.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 2, cases: 2 },
  // The install cases that end in an installed engine — from the registry,
  // from a file, the floor, the lock, a swap cut short, removing, the route
  // that takes a file — run where the installer verifies an engine, on the
  // same two platforms as engine-package. A Windows runner's temp folder never
  // passes the ACL check. The rest of that file — status, download refusals,
  // cancel, offline, wrong signer, the strict package reader, the routes'
  // refusals — runs on all three legs.
  // Claude's own process start, read off a real child: /proc on Linux, ps in
  // UTC on macOS. Claude Code writes no such record on Windows.
  { file: "claude-recovery-tz.test.ts", gate: "it.skipIf", condition: "!['darwin', 'linux'].includes(process.platform)", sites: 2, cases: 2 },
  { file: "engine-install.test.ts", gate: "it.skipIf", condition: "!['darwin', 'linux'].includes(process.platform)", sites: 8, cases: 8 },
  // The folders the deck's writers make — the data folder, the log folder,
  // agent-dag and any missing folder above them — read back as 0700, and one
  // already there keeps its mode. POSIX mode bits on real folders under a
  // 0002 umask; Windows has neither, and ignores the mode asked for. The
  // same file's scan of the writers' sources is un-gated, on every leg.
  { file: "deck-folders-private.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 5 },
  { file: "pro-engine-client.test.ts", gate: "describe.skipIf", condition: "!['darwin', 'linux'].includes(process.platform)", sites: 1, cases: 21 },
  // The panel's routes answered by the same signed double started as the
  // engine, on a real deck, on the same two platforms. What a deck with no
  // engine answers is pro-engine-routes-off, un-gated, on every leg.
  { file: "pro-engine-routes.test.ts", gate: "describe.skipIf", condition: "!['darwin', 'linux'].includes(process.platform)", sites: 1, cases: 34 },
  // The test-only Windows preview's client started against the same double,
  // answering as a Windows engine under an `.exe` name: a script with a
  // shebang, which macOS and Linux run and Windows cannot, as it is not a PE
  // file. The gate, the preview's verifier and the package's exclusion of it
  // are in the same file, un-gated, on every leg.
  { file: "command-panel-windows-preview.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },
  // The relay's whole characters on a real tmux pane — punctuation cut by
  // tmux, and a seed longer than xterm.js decodes in one piece — with the
  // panel's own emulator. Windows has no tmux. On macOS and Linux CI installs
  // one, and a case that finds none (or no @xterm/headless) fails rather
  // than passing unchecked. The same rules with a stand-in for tmux are
  // terminal-bridge-utf8's, un-gated, on every leg.
  { file: "terminal-utf8-tmux.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 2, cases: 2 },
  { file: "settings-atomic-write.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },
  // The wrapper that moves a new pane into its folder, run by the machine's own
  // /bin/sh. Windows has no /bin/sh, and its sessions never start through tmux;
  // the argv the wrapper gets is asserted on all three legs.
  { file: "terminal-tmux.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },
  // The terminal's ccdeck followed through a real npm prefix: `<prefix>/bin/ccdeck`
  // is a symlink into lib/node_modules, and a file symlink on Windows needs
  // SeCreateSymbolicLinkPrivilege. Windows reads npm's .cmd/.ps1 shim instead,
  // and that path runs on all three legs with injected files.
  { file: "terminal-cli.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 2 },
  // Allow capture's two root scripts, parsed by the machine's own `sh -n`. They
  // run on macOS and Linux only, and Windows has no `sh` to parse them; the
  // assertions on what each script says run on all three legs.
  { file: "traffic-radar-permission.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },
  // #673's end-to-end block. Creating a FILE symlink on Windows needs
  // SeCreateSymbolicLinkPrivilege, so the seven cases that make one, run a
  // writer and look at what is left cannot be built there. The resolver block in
  // the same file is deliberately un-gated and runs on all three legs against a
  // directory junction — a reparse point Windows creates without a privilege —
  // and it carries the assertion that would catch a revert on that leg.
  { file: "settings-symlink-target.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 7 },
  // The conversation route's refusals of a symlinked file, a symlinked folder, a
  // `..` through a link and a FIFO, and its read through a linked config folder:
  // Windows cannot make a file symlink without a privilege and has no mkfifo. The
  // route's other refusals, the path-in-the-id cases among them, run on all three legs.
  { file: "session-transcript-route.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 6 },
  // The memory-file route's two links: a CLAUDE.md linked to AGENTS.md is read,
  // and one linked to a file that is not markdown is refused. Windows cannot
  // make a file symlink without a privilege; the route's other refusals run on
  // all three legs.
  { file: "memory-file-route.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 2 },
  // CHANGED ON PURPOSE (skills inventory): the skills route's link and pipe: a
  // skill folder linked in is read, a SKILL.md linked to another file is
  // refused, and a SKILL.md that is a FIFO is skipped without blocking. Windows
  // cannot make a file symlink without a privilege and has no mkfifo; the
  // route's other refusals run on all three legs.
  { file: "context-inventory-route.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 2 },
  // Stop there and resume here on the machine's real process table: a stand-in
  // Claude started by the case, found by its record and start time, ended with
  // SIGTERM. Windows has no such signal and is never offered the stop, which
  // the route's own cases assert on every leg.
  { file: "stop-elsewhere.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },
  { file: "supervisor-exit.test.ts", gate: "describe.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 3 },
  { file: "uv-bootstrap-atomic.test.ts", gate: "it.skipIf", condition: 'process.platform === "win32"', sites: 1, cases: 1 },

  { file: "no-shell-hook-commands.test.ts", gate: "it.runIf", condition: "posix", sites: 2, cases: 2 },
  // #721's killswitch commands. Six cases RUN the generated block and unblock
  // lines against a fixture built from every adversarial hosts entry, which
  // needs `sh` and `sed`. The Windows pattern is not left unchecked: it is
  // lifted out of the command and evaluated as a JS regex over the same
  // fixture, on all three legs.
  { file: "relay-guard.test.ts", gate: "it.runIf", condition: "posix", sites: 6, cases: 6 },

  { file: "hook-script-atomic.test.ts", gate: "it.skipIf", condition: "!hardLinksWork", sites: 1, cases: 1 },
  { file: "settings-atomic-write.test.ts", gate: "it.skipIf", condition: "!hardLinksWork", sites: 1, cases: 1 },
  { file: "uv-bootstrap-atomic.test.ts", gate: "it.skipIf", condition: "!hardLinksWork", sites: 1, cases: 1 },

  // The desktop build's engine-packages script fetching the other Mac's engine
  // package: a real npm-shaped tarball made here with `tar -czf`, handed over
  // by a stand-in fetch and unpacked by the script with the system tar. Its
  // refusals that never reach tar run beside it, un-gated.
  { file: "desktop-engine-packaging.test.ts", gate: "describe.skipIf", condition: "!hasTar", sites: 1, cases: 3 },

  { file: "sound-hook-park.test.ts", gate: "it.skipIf", condition: "!readOnlyDirBlocksWrites", sites: 1, cases: 1 },
  // #1176: the swap script run against an installed app whose folder the
  // person cannot write to, where its first `mv` fails and it has to stop.
  // Kept out of the block above so the one case is not counted under both
  // gates; the probe is the same one, for the same reason.
  { file: "desktop-updater.test.ts", gate: "it.skipIf", condition: "!readOnlyDirBlocksWrites", sites: 1, cases: 1 },
  // The macOS updater asked about an app in a folder it cannot write to — a
  // disk image's mount, a translocated copy, a standard account's
  // /Applications — which it must not stage an update for, or the swap above
  // is where it ends up. The same probe, for the same reason.
  { file: "desktop-update-unreplaceable-app.test.ts", gate: "it.skipIf", condition: "!readOnlyDirBlocksWrites", sites: 1, cases: 1 },

  // Real EACCES recovery on owned directories. CI runs as an unprivileged
  // user on POSIX; Windows cannot produce these refusals with chmod.
  { file: "boot-lock-recovery.test.ts", gate: "it.skipIf", condition: "!permissionChecks", sites: 1, cases: 1 },
  { file: "integrations-store-quarantine.test.ts", gate: "it.skipIf", condition: "!permissionChecks", sites: 1, cases: 2 },
  // Trust when the .ssh folder cannot be made or known_hosts is read-only (CCD-28).
  // The shared-connection run already skips them on Windows through mode.skip.
  { file: "devices-link.test.ts", gate: "it.skipIf", condition: "!permissionChecks", sites: 2, cases: 2 },

  { file: "browser-history.test.ts", gate: "describe.skipIf", condition: "!hasNodeSqlite", sites: 1, cases: 3 },

  // `ccdeck tui` entering sessions through the deck's terminal socket on the
  // real engine. Linux and macOS run both cases through tmux; on the elevated
  // hosted Windows runner the engine refuses terminals, so the block skips.
  { file: "tui-stream-engine.test.ts", gate: "describe.skipIf", condition: "elevatedWindows", sites: 1, cases: 2 },

  { file: "theme-first-paint.test.ts", gate: "it.skipIf", condition: "!existsSync(dist)", sites: 1, cases: 1 },
  // #962's four cases, which read dist/web/assets rather than dist/web/index
  // .html: what strings the built chunks actually contain, and therefore which
  // packages THIRD_PARTY_NOTICES.md must attribute. Same gate as its two
  // neighbours because the same build step satisfies it, and the same stakes —
  // without a build there is no artifact to derive the notices from, and the
  // document would be checked against nothing at all. Five since the terminal
  // panel's packages arrived: the fifth reads index.html for what every visit
  // loads, and holds xterm out of it.
  { file: "notices-bundle.test.ts", gate: "describe.skipIf", condition: "!existsSync(dist)", sites: 1, cases: 5 },
  // The whole tarball block. It packs what is on disk with `--ignore-scripts`,
  // so a leg that has not built has nothing honest to pack — and a tarball
  // without dist/web does not boot at all, which would make this a timeout
  // rather than a failure with a reason.
  { file: "tarball-install-smoke.test.ts", gate: "describe.skipIf", condition: "!existsSync(dist)", sites: 1, cases: 11 },
  // #1168's static-serving block: the headers, the encodings, the SPA fallback
  // and the traversal spellings, asked of serveStatic through the socket. What
  // it serves is the build, so without one there is nothing to ask it about.
  { file: "guarded-reads.test.ts", gate: "describe.skipIf", condition: "!existsSync(dist)", sites: 1, cases: 6 },
  // V4's Chat and Decision card: what index.html loads on every visit holds none
  // of them (entry script, preloads, stylesheet), and the screens are chunks and
  // async stylesheets of their own. An artifact question, so the same gate.
  { file: "v4-screens-bundle.test.ts", gate: "describe.skipIf", condition: "!existsSync(dist)", sites: 1, cases: 3 },
];

/**
 * Does a gate's cases skip on `platform`?
 *
 * `skipIf(c)` skips when c holds; `runIf(c)` skips when it does not. Written as
 * a function of the platform rather than read off the running one so that all
 * three answers are checkable from any one machine.
 */
export function skipsOn(entry, platform) {
  const condition = CONDITIONS[entry.condition];
  if (!condition) throw new Error(`unregistered gate condition: ${entry.condition}`);
  const holds = condition.holdsOn(platform);
  return entry.gate.endsWith("runIf") ? !holds : holds;
}

/**
 * What the suite is expected to report as skipped on `platform`: a total, and
 * the per-file breakdown CI compares the JSON report against file by file, so a
 * mismatch names the gate that moved instead of only the arithmetic.
 */
export function expectedSkips(platform) {
  if (!PLATFORMS.includes(platform)) throw new Error(`unknown platform: ${platform}`);
  const byFile = {};
  let total = 0;
  for (const entry of GATES) {
    if (!skipsOn(entry, platform)) continue;
    byFile[entry.file] = (byFile[entry.file] ?? 0) + entry.cases;
    total += entry.cases;
  }
  return { total, byFile };
}

// ── What CI checks the report against ───────────────────────────────────────

/**
 * Compare vitest's JSON report against what this register says should have been
 * skipped on `platform`.
 *
 * This is the generalisation of #525's per-title step. That one looked up a
 * single title and asked whether it passed, which covered exactly one gate and
 * only on one leg. This asks the whole question — "did the suite run every case
 * it was supposed to?" — file by file, on every leg, so it is equally red when
 * a probe stops answering the way the register says it does and when a case is
 * skipped that nothing here accounts for.
 *
 * It lives here rather than inline in the workflow so that it is testable: the
 * mutation that proves a guard has teeth is much easier to write against a
 * function than against a YAML step nobody can run locally.
 *
 * Anything vitest did not report as `passed` or `failed` counts as not having
 * run — `pending` for a skip, `todo` for a placeholder. A failure is loud on
 * its own; this step is only about silence.
 */
export function auditReport(report, platform) {
  const expected = expectedSkips(platform);
  const problems = [];
  const lines = [];

  const files = report?.testResults;
  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, lines, problems: ["the vitest report lists no test files at all"] };
  }

  const actual = {};
  for (const file of files) {
    const name = String(file.name).split(/[\\/]/).pop();
    for (const test of file.assertionResults ?? []) {
      if (test.status === "passed" || test.status === "failed") continue;
      actual[name] = (actual[name] ?? 0) + 1;
    }
  }

  lines.push(`platform ${platform}: the register expects ${expected.total} skipped case(s)`);
  for (const [file, n] of Object.entries(expected.byFile).sort()) {
    lines.push(`  expected ${n} in ${file}, report says ${actual[file] ?? 0}`);
  }

  for (const [file, n] of Object.entries(expected.byFile)) {
    const saw = actual[file] ?? 0;
    if (saw === n) continue;
    problems.push(
      `${file}: the register expects ${n} skipped case(s) on ${platform} and vitest reported ${saw}. ` +
      (saw < n
        ? "A gate that was supposed to skip here ran instead — register the change, or find out why the condition moved."
        : "Something skipped that is not registered — most likely a runtime probe answered the other way and took its case with it."),
    );
  }
  for (const [file, n] of Object.entries(actual)) {
    if (file in expected.byFile) continue;
    problems.push(
      `${file}: vitest skipped ${n} case(s) here and the register lists no gate that skips on ${platform}. ` +
      "Either a new gate was added without registering it in src/web/__tests__/skip-gates.mjs, or a probe stopped answering the way the register says it does.",
    );
  }

  const total = Object.values(actual).reduce((n, m) => n + m, 0);
  lines.push(`report total: ${total} skipped case(s) across ${files.length} file(s)`);
  return { ok: problems.length === 0, lines, problems };
}

// ── Deriving the same inventory from the sources ────────────────────────────
// Read rather than parsed: a real parser is a dependency this repo does not
// have, and the shape being looked for is narrow enough that a scanner is
// honest about its own limits. Where it cannot see something it under-counts,
// and an under-count fails against the register rather than passing.

const GATE_RE = /\b(it|test|describe)\.(skipIf|runIf)\(/g;

/** The source text between one balanced pair of parens starting at `open`. */
const balanced = (src, open) => {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error("unbalanced parentheses after a gate");
};

/**
 * How many cases a `describe.skipIf` block carries.
 *
 * Both such blocks in this suite start at column 0 and run to the next
 * column-0 statement or to the end of the file, so the block is that slice and
 * the cases are the `it(` calls in it. A case nested one describe deeper would
 * be counted the same way; a THIRD level of nesting is not something this
 * suite does, and if it ever appears the count here moves and the inventory
 * test says so rather than staying quiet.
 */
// Count literal rows without evaluating test source. A variable/table builder
// needs an explicit scanner extension, rather than silently counting as one.
const eachRows = argument => {
  const value = argument.trim();
  if (!value.startsWith('[') || !value.endsWith(']')) throw new Error('gated each requires a literal table');
  let depth = 0, quote = '', escaped = false, rows = 0, content = false;
  for (const ch of value.slice(1, -1)) {
    if (quote) {
      content = true;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
    } else if (ch === "'" || ch === '"' || ch === '`') { quote = ch; content = true; }
    else if ('[({'.includes(ch)) { depth++; content = true; }
    else if (']})'.includes(ch)) depth--;
    else if (ch === ',' && depth === 0) { if (content) rows++; content = false; }
    else if (!/\s/.test(ch)) content = true;
  }
  if (quote || depth) throw new Error('unbalanced gated each table');
  return rows + Number(content);
};
const casesInBlock = (src, from) => {
  const rest = src.slice(from);
  const end = rest.slice(1).search(/\n(?:describe|it|test)[.(]/);
  const block = end === -1 ? rest : rest.slice(0, end + 1);
  return [...block.matchAll(/^[ \t]*(?:it|test)((?:\.\w+)*)\s*\(/gm)].reduce((count, match) => {
    if (!match[1].split('.').includes('each')) return count + 1;
    const open = match.index + match[0].length - 1;
    return count + eachRows(balanced(block, open));
  }, 0);
};

/**
 * Scan one test source and return its gate sites, one entry per occurrence.
 *
 * A `//` earlier on the same line means the match is prose — several files in
 * this suite explain in a comment why they are NOT gated, and those sentences
 * must not register as gates.
 */
export function scanSource(file, src) {
  const found = [];
  for (const m of src.matchAll(GATE_RE)) {
    const lineStart = src.lastIndexOf("\n", m.index) + 1;
    if (src.slice(lineStart, m.index).includes("//")) continue;
    const gate = `${m[1]}.${m[2]}`;
    const open = m.index + m[0].length - 1;
    const argument = balanced(src, open);
    const condition = argument.trim().replace(/\s+/g, " ");
    const after = open + argument.length + 2;
    const each = /^\s*\.each\s*\(/.exec(src.slice(after));
    const cases = m[1] === "describe" ? casesInBlock(src, m.index)
      : each ? eachRows(balanced(src, after + each[0].length - 1)) : 1;
    found.push({ file, gate, condition, cases });
  }
  return found;
}

/**
 * The register's own shape — grouped by (file, gate, condition) with a site
 * count — derived from a list of per-occurrence sites, so the two are directly
 * comparable.
 */
export function group(sites) {
  const byKey = new Map();
  for (const site of sites) {
    // JSON rather than a separator: a condition can contain anything, and a
    // delimiter that shows up inside one would merge two distinct gates.
    const key = JSON.stringify([site.file, site.gate, site.condition]);
    const seen = byKey.get(key);
    if (seen) { seen.sites++; seen.cases += site.cases; }
    else byKey.set(key, { file: site.file, gate: site.gate, condition: site.condition, sites: 1, cases: site.cases });
  }
  return [...byKey.values()].sort((a, b) =>
    `${a.file}${a.condition}`.localeCompare(`${b.file}${b.condition}`));
}

/**
 * The whole suite's gate inventory, read off disk.
 *
 * The file list comes from the directory rather than from a constant, so a
 * brand-new test file with a brand-new gate in it is scanned the moment it
 * lands — which is the case the register would otherwise be blind to.
 */
export function scanTestSources(files = readdirSync(HERE).filter((f) => f.endsWith(".test.ts")).sort()) {
  return group(files.flatMap((file) => scanSource(file, readFileSync(join(HERE, file), "utf8"))));
}

/** The register in the scan's order, so the two lists compare element by element. */
export function registeredGates() {
  return [...GATES].sort((a, b) => `${a.file}${a.condition}`.localeCompare(`${b.file}${b.condition}`));
}
