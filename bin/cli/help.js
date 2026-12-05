// The `--help` text, and nothing else.
//
// Lifted out of bin/deck.js, which answers `--help` before anything else in the
// boot has run and was carrying sixty lines of prose it prints once and never
// reads. A leaf, like the modules that file imports at the top: brand.mjs and
// nothing more, so asking for help still starts nothing.
import { PRODUCT } from "../../src/server/brand.mjs";

export function printHelp() {
  process.stdout.write(`${PRODUCT} — live deck of Claude Code + Codex agents

Usage:
  ${PRODUCT} [options]             Start the deck (or open the one already running)
  ${PRODUCT} <command> [options]   Ask the running deck from any terminal, SSH included

Commands:
  accounts                 Every Claude account, with 5h / 7d usage and resets.
                           Aliases: ls, account
  switch [n|email|alias]   Move the live Claude login to that account. With no
                           account named, pick one from a list (on a terminal).
                           --best picks what Auto-switch would: the home
                           account or soonest weekly reset when one is set,
                           else the most room.
                           Aliases: swap, use
  usage                    The active account's limits, every lane.
                           --md [--days N] prints a Markdown report of the last
                           N days (default 7) to paste into an agent
  sessions                 What every session is doing, the ones waiting on
                           you first. --all adds the ended ones. Alias: ps
  open                     Open the deck in a browser. Over SSH, print the
                           \`ssh -L\` line that opens it on your own computer
  tui                      A full-screen view of the accounts and the sessions
                           waiting on you: move with the arrows, Enter
                           switches, b picks the best, a turns Auto-switch on
                           or off, + signs an account in, ? lists the keys,
                           q quits
  status, stop, logs       The same as --status, --stop and --logs

  Every command takes --port <n> to name a deck, and all but tui take --json
  (one object on stdout, with schemaVersion). Without a running deck,
  accounts, switch, usage and tui read claude-swap's store directly. Exit
  codes: 0 done, 1 failed, 2 the command line was wrong, 3 no deck is running.

Options:
  -p, --port <number>      Preferred port (default: 4317; falls back to random 4318–4400)
      --no-open            Don't open the browser automatically
      --foreground         Hold the terminal, the way every version before 3.20
                           did. Ctrl+C stops the deck again
      --new                Replace the running deck with a fresh one.
                           Without it, a bare \`${PRODUCT}\` beside a deck that is
                           already up opens that deck's tab instead of building
                           a rival on another port
      --stop               Stop the running deck.
                           With --port <n>, stop that one; with --all, stop every
                           deck on this machine
      --status             What is running on this machine, and on which ports
      --logs               What the deck wrote where a terminal would have shown
                           it, and where that file is
      --install            Put the deck on your PATH and start it at login.
                           What an \`npx\` run needs to survive a reboot
      --install-service    Start the deck when you log in. Set up on first run;
                           this is only for putting it back
      --uninstall-service  Stop starting at login. \`--uninstall\` does this too
      --at-login           What the login item starts the deck with. Beside a
                           deck that is already running, it leaves that one be
      --workspace <path>   Only capture sessions whose cwd is inside <path>
      --scope              Restrict to current working directory
      --all                Capture every session (default). Accepted and
                           ignored — it is what a bare run already does, and
                           \`--stop --port <n>\` is the only way to narrow a stop
      --history <path>     Override events log file (default: this platform's log directory)
      --no-persist         Don't write or replay events log (RAM-only)
      --codex              Force-enable Codex capture even if ~/.codex/ missing
      --no-codex           Skip Codex capture (Claude only)
      --claude             Force-enable Claude capture even if Claude Code wasn't found
      --no-claude          Skip Claude entirely: no hooks or claude-swap; Codex accounts remain
      --ref <name>         The site page this command was copied from (first run)
      --uninstall          Remove ${PRODUCT}'s hooks from ~/.claude/settings.json and
                           ~/.codex/hooks.json and Codex's terminal selection from
                           your shell profile, and restore any sound hooks of yours it parked.
                           Otherwise nothing is deleted: the forwarder script under
                           ~/.claude/agent-dag/, the deck's own state and log
                           directories (\`--status\` names them), ~/.agents-deck/
                           and claude-swap all stay. It NAMES the prefs.json
                           files that still hold this deck's LAN private key
      --purge              With --uninstall: delete those prefs.json files too, so the
                           private key every deck you paired with has pinned does not
                           outlive the uninstall. Your ${PRODUCT} settings go with them
  -h, --help               Show this help
  -v, --version            Print the version and exit

A first word that is not a command is refused, so \`${PRODUCT} acounts\` never
starts a deck by mistake. Anything else on the command line is reported as an
unknown option and then ignored: the deck still starts.

A flag that takes a value never swallows the next flag. If the value is missing,
empty, or itself looks like a flag — \`${PRODUCT} --workspace \$UNSET --no-persist\`
after the shell has dropped an unset variable — the flag is reported, left on its
default, and the token it would have eaten is parsed as the flag it is.
`);
}
