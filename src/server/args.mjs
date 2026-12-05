// The command line, parsed: everything the deck recognises, and everything it
// does not.
//
// Its own module rather than a function inside bin/deck.js, for one reason —
// importing bin/deck.js RUNS a deck. That file installs hooks, binds a port and
// opens a browser at module scope, so there was no way to ask what `--prot`
// parses to without starting a server to find out. Nothing here does any of
// that: strings in, a plain object out, no I/O, no process, no terminal.
//
// bin/deck.js is the only caller. The parser is the whole of the module's
// surface; the tables it matches against stay inside it.

/**
 * Is this token a flag rather than somebody's value?
 *
 * A leading `-` and nothing else, because the alternatives are worse. Matching
 * the known flag list would refuse `--workspace --prot` — a typo eating the next
 * token is the same accident as a real flag eating it, and the one shape that
 * must be caught is the one nobody spelled right. Refusing every value that
 * begins with `-` would refuse `--port -1`, which is a number the user meant and
 * which deserves the port error below rather than a "missing value" one.
 *
 * So: a leading `-`, except a plain negative number. The negative-number carve
 * is the only exception, and it is small on purpose.
 *
 * WHAT THIS DOES ON EACH PLATFORM. Nothing, is the intent, to any real path.
 * POSIX absolute (`/srv/proj`), POSIX relative (`./sub`, `sub`), `~/proj`, a
 * Windows drive letter (`C:\Users\u\proj`, `c:/users/u/proj`), a UNC share
 * (`\\srv\share\proj`), a Windows long path (`\\?\C:\proj`) and a bare
 * `events.jsonl` all begin with something other than `-`, so all of them are
 * values. A drive letter is not a flag on any platform and is never read as one:
 * `C:` starts with `C`. What IS refused is a directory whose name really begins
 * with a dash, which the user can still pass as `./-weird` — a two-character
 * price for catching `--workspace $UNSET --no-persist`.
 */
export function looksLikeFlag(token) {
  return typeof token === "string" && token.startsWith("-") && !/^-\d+(?:\.\d+)?$/.test(token);
}

/**
 * Is this a port the deck could bind? Digits only, inside the range Node's
 * `listen` accepts.
 *
 * `Number()` alone is far too willing: it takes `" 4500 "`, `0x10e4`, `1e3` and
 * `Infinity`, and turns everything else into the `NaN` that used to reach
 * `listen` and die there. The whole point of asking here is to answer BEFORE the
 * deck has installed hooks and probed for tools, and to answer about the string
 * the user actually typed. See bin/deck.js, which prints the flag and the value
 * back at them.
 */
export function isPortValue(raw) {
  if (typeof raw !== "string" && typeof raw !== "number") return false;
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) return false;
  const n = Number(s);
  return n >= 0 && n <= 65535;
}

/**
 * The port a start binds: `--port`, else AGENT_DAG_PORT, else 4317.
 *
 * An empty `AGENT_DAG_PORT` is an unset one — a variable that did not expand is
 * not a request for port zero. `--port ""` never reaches this, because the
 * parser records an empty value as `incomplete` and leaves the flag unset.
 *
 * Answers `{ port }`, or — for a value that is not a port — `refused`, naming
 * which of the two it came from and what it said, so bin/deck.js can quote the
 * user's own flag and value back at them.
 */
export function startPort({ flag, env } = {}) {
  const envPort = env?.trim();
  const rawPort = flag ?? (envPort ? envPort : null);
  if (rawPort != null && !isPortValue(rawPort)) {
    return { port: null, refused: { named: flag != null ? "--port" : "AGENT_DAG_PORT", raw: rawPort } };
  }
  return { port: rawPort == null ? 4317 : Number(rawPort), refused: null };
}

/**
 * Parse `process.argv.slice(2)`.
 *
 * Returns the flags that were set, plus two lists that are always present and
 * always arrays:
 *
 *   `unknown`     — every token the loop did not recognise, in the order it met
 *                   them. That list is the point of this module: the loop used
 *                   to have no `else`, so `ccdeck --prot 4500` booted on 4317 and
 *                   said nothing, and a typo was indistinguishable from a flag
 *                   that worked.
 *   `incomplete`  — every value-taking flag that was given no value it could
 *                   use, as `{ flag, expects }`, `flag` spelled the way the user
 *                   spelled it. bin/deck.js prints one row per entry.
 *
 * THE THREE FLAGS THAT TAKE A VALUE (`--port`/`-p`, `--workspace`, `--history`)
 * used to consume the next token with `args[++i]` whatever it was. That is right
 * for `--port 4500` — the value must never be re-examined as a token of its own,
 * or every correct command line would report its own port as an unknown option,
 * and a warning that fires on correct input is a warning everybody learns to
 * ignore. It was wrong for a value that is itself a flag (#697): `ccdeck
 * --workspace $PROJ --no-persist` with `PROJ` unset is, after word splitting,
 * `ccdeck --workspace --no-persist`. The deck scoped itself to a directory
 * called `--no-persist`, wrote to the shared events log anyway, and reported
 * neither — `unknown` stayed empty, because the token that would have gone in it
 * had been eaten.
 *
 * So the consume is conditional now, and it refuses three shapes:
 *
 *   * the next token looks like a flag — NOT consumed, so the loop meets it on
 *     the next pass and it is parsed as the flag it is, or reported as unknown.
 *     That is also what fixes the supervisor case in bin/agent-dag.js: a
 *     respawn appends `--port <bound>` to the user's argv, and an argv ending in
 *     a bare `--workspace` used to eat the `--port` and drop the deck back on
 *     4317, out from under the tab the user was looking at.
 *   * there is no next token at all — the trailing `--workspace`, which used to
 *     set `undefined` and mean "the default", silently.
 *   * the next token is empty or blank — consumed (it was quoted, so it was
 *     meant as the value) but not used. `--workspace ""` is a variable that did
 *     not expand, not a request for machine-wide capture, and answering it with
 *     the widest possible scope is the one answer that cannot be recovered from.
 *
 * In all three the flag is left UNSET, so the deck falls back to its documented
 * default, and the flag is named in `incomplete` so the fallback is said out
 * loud rather than discovered later.
 *
 * A bare word is `unknown` too, and deliberately: the deck takes no positional
 * arguments at all, so `ccdeck ~/proj` is the same mistake as `ccdeck --workpace
 * ~/proj` — something the deck read and then did nothing with. It is also how
 * an unquoted path with a space in it becomes visible, which is a failure this
 * repo already knew about and could not previously report: `--workspace
 * C:\Users\John Smith\proj` reaches the parser as two arguments, and the second
 * one used to be dropped in silence (see launchNpx in bin/agent-dag.js).
 */
/**
 * Whether a start serves one of the two CLIs: never with its `--no-` flag,
 * always with its plain one, and otherwise when it looks installed. The same
 * rule for Claude Code and for Codex, with the opt-out first so `--no-codex
 * --codex` is a no. `installed` is a function because it looks at the disk,
 * and a flag that already answered the question should not.
 */
export function wantsCli({ off, on, installed }) {
  return off ? false : (on === true || installed());
}

/**
 * The flags that do a thing and exit, rather than starting a deck.
 *
 * bin/agent-dag.js asks this, through shouldDetach in detach.mjs, before it
 * decides whether to detach, and that is the whole reason it exists as a list
 * rather than as a condition written out at the call site: a one-shot that
 * detached would print its answer into a log file and hand the terminal back
 * empty. `ccdeck --version` detaching itself is the shape of the bug this
 * prevents.
 */
export const ONE_SHOT = Object.freeze([
  "help", "version", "uninstall", "stop", "status", "logs",
  "install", "installService", "uninstallService",
  // `--purge` is here on its own rather than only as a modifier of
  // `--uninstall`, because bin/deck.js runs the uninstall path for either of
  // them. A one-shot that detached would print where somebody's private key is
  // into a log file and hand the terminal back empty.
  "purge",
]);

/**
 * The words the deck answers as commands (#2183), by every spelling it takes.
 *
 * Two kinds. A COMMAND is something the flags never did — read the accounts,
 * switch one, list the sessions — and lands in `command`, answered by
 * bin/cli/commands.js. A FLAG WORD is a flag that already existed under a
 * second spelling: `ccdeck stop` is `ccdeck --stop`, set as that very flag, so
 * the one-shot that answers it cannot tell the two apart and there is one
 * implementation of each. `start` is the bare start, spelled out by people who
 * type a verb first, and sets nothing at all.
 *
 * `swap` is a switch here, not claude-swap's "exchange two slots": that is the
 * word the people asking for this used, and a switch is what they meant. Two
 * account operands are answered with where the slot exchange lives instead
 * (see bin/cli/commands.js).
 */
export const COMMANDS = Object.freeze({
  accounts: "accounts", account: "accounts", ls: "accounts",
  switch: "switch", swap: "switch", use: "switch",
  usage: "usage", quota: "usage",
  sessions: "sessions", ps: "sessions",
  open: "open",
  tui: "tui",
});
const FLAG_WORDS = Object.freeze({
  status: "status", stop: "stop", logs: "logs", help: "help", version: "version",
});
const BARE_START = "start";

/**
 * The flags only a START reads. A line carrying one is a deck being started,
 * whatever else is on it, and its bare words are what they always were —
 * unknown options, named, and the deck starts — rather than commands.
 *
 * Two lines need that and neither can say so any other way. An unquoted path
 * with a space in it: `--workspace /home/ana/Face Swap` is `--workspace
 * /home/ana/Face` and a bare `Swap`, which is a switch to whoever reads words
 * as commands. And the npx relaunch of an upgrade (npxRelaunchArgs in
 * supervisor.mjs), which replays the user's own argv with `--no-open` added —
 * an argv an older deck booted on, where `ccdeck myproj` was a warning and a
 * start, and where a newer parser reading `myproj` as a misspelled command
 * would end the deck it was upgrading.
 */
const START_FLAGS = new Set([
  "--no-open", "--new", "--foreground", "--at-login", "--workspace", "--scope",
  "--no-persist", "--history", "--codex", "--no-codex", "--claude", "--no-claude", "--ref",
]);

/**
 * Could this token have been meant as a command?
 *
 * A word — letters, digits and dashes, starting with a letter. Anything with a
 * separator, a dot or a tilde in it is a path, and a path in first position is
 * the old mistake `ccdeck ~/proj`, reported the old way: an unknown option, and
 * the deck still starts.
 */
function wordShaped(token) {
  return /^[a-z][a-z0-9-]*$/i.test(token);
}

/** Is this a command line that answers and leaves? */
export function isOneShot(flags = {}) {
  // A command, and a word that was not one, answer and leave too: a command
  // that detached would print its answer into deck.log, and a misspelled one
  // that started a deck would leave a server behind on a machine reached over
  // SSH, where there is no tab to show it in.
  if (typeof flags.command === "string" || typeof flags.unknownCommand === "string") return true;
  return ONE_SHOT.some((k) => flags[k] === true);
}

/**
 * `commands: false` reads every bare word the way the parser did before there
 * were commands, which is how a RESPAWNED worker reads its argv (bin/deck.js):
 * the line is one a deck already booted on — perhaps an older deck, for which
 * `ccdeck serve` was a warning and a start — and a worker that answered it as
 * a command would exit, and the supervisor would count each exit as a crash.
 */
export function parseArgs(args, { commands = true } = {}) {
  const out = { unknown: [], incomplete: [] };
  // END OF OPTIONS. A bare `--` is the POSIX separator, and reporting it as an
  // unknown option warned about a token the user typed on purpose. After a
  // command, what follows it is operands — `ccdeck switch -- -odd-alias` —
  // which is the separator's whole purpose.
  const end = args.indexOf("--");
  const argv = end === -1 ? args : args.slice(0, end);
  const afterEnd = end === -1 ? [] : args.slice(end + 1);
  const words = commands && !argv.some(t => START_FLAGS.has(t.startsWith("--") ? t.split("=")[0] : t));
  // A bare word, sorted by where it stands. Only the FIRST bare word on a line
  // can be a command, and it can be one wherever it stands among the flags, so
  // `ccdeck --json accounts` reads the same as `ccdeck accounts --json`; every
  // bare word after it is one of its operands. A word-shaped token in first
  // position that is not a command is a command misspelled — `ccdeck acounts` —
  // and is refused rather than starting a deck. Any other bare word is what it
  // always was: an unknown option, named, and the deck starts — so is every
  // bare word on a start line (START_FLAGS) and behind a word that was not a
  // command (`ccdeck ~/my swap`).
  let bare = 0;
  const positional = (token, first) => {
    if (out.command) { out.operands.push(token); return; }
    const word = String(token).toLowerCase();
    const lead = bare++ === 0;
    if (lead && word === BARE_START) return;
    if (lead && words) {
      if (Object.hasOwn(COMMANDS, word)) {
        out.command = COMMANDS[word];
        out.commandWord = word;
        out.operands = [];
        return;
      }
      if (Object.hasOwn(FLAG_WORDS, word)) { out[FLAG_WORDS[word]] = true; return; }
      if (first && wordShaped(token)) { out.unknownCommand = token; return; }
    }
    out.unknown.push(token);
  };
  for (let i = 0; i < argv.length; i++) {
    // `--port=4400`, split here so the dispatch below sees the two halves it
    // already knows how to read.
    //
    // WHY IT MATTERS MORE THAN THE CONVENTION. Unsplit, `--port=4400` landed in
    // `unknown` and `flags.port` stayed undefined — and bin/deck.js reads "no
    // usable port" and "no port asked for" as the same thing, so
    // `ccdeck --stop --port=4317` did not narrow the stop, it ended every deck
    // on the machine. The `=` form is the commonest CLI convention there is,
    // and this module's own header names this class of mistake as its reason
    // for existing: "`ccdeck --prot 4500` booted on 4317 and said nothing."
    //
    // AND `-p4317`, `-p=4317`, the short option with its value attached, which
    // is the same fail-open by another spelling (#1780): it went to `unknown`
    // too, and `ccdeck --stop -p4317` ended every deck. Read as `-p` with that
    // value — `-p=` included, which is a missing value exactly as `--port=` is.
    const short = /^-p=?/.exec(argv[i]);
    const attached = short !== null && argv[i] !== "-p";
    const eq = argv[i].startsWith("--") ? argv[i].indexOf("=") : -1;
    const a = attached ? "-p" : eq > 2 ? argv[i].slice(0, eq) : argv[i];
    const joined = attached ? argv[i].slice(short[0].length) : eq > 2 ? argv[i].slice(eq + 1) : undefined;
    // The value of the flag just matched, or `undefined` when there is nothing
    // usable there. Closes over `i` so it can decline to advance it: not
    // consuming is what hands the token back to the loop.
    const value = (expects) => {
      if (joined !== undefined) {
        if (joined.trim() === "") { out.incomplete.push({ flag: a, expects }); return undefined; }
        return joined;
      }
      const next = argv[i + 1];
      if (next === undefined || looksLikeFlag(next)) {
        out.incomplete.push({ flag: a, expects });
        return undefined;
      }
      i++;
      if (String(next).trim() === "") {
        out.incomplete.push({ flag: a, expects });
        return undefined;
      }
      return next;
    };
    // Assigned only when there is a value, so an unusable one leaves the key
    // absent and the deck on its default — see the doc comment.
    const set = (key, expects) => {
      const v = value(expects);
      if (v !== undefined) out[key] = v;
    };
    if (a === "-h" || a === "--help") out.help = true;
    else if (a === "-v" || a === "--version") out.version = true;
    else if (a === "-p" || a === "--port") set("port", "a port number");
    else if (a === "--no-open") out.noOpen = true;
    else if (a === "--new") out.new = true;
    else if (a === "--foreground") out.foreground = true;
    else if (a === "--stop") out.stop = true;
    else if (a === "--status") out.status = true;
    else if (a === "--logs") out.logs = true;
    else if (a === "--install") out.install = true;
    else if (a === "--install-service") out.installService = true;
    else if (a === "--uninstall-service") out.uninstallService = true;
    // What the login item's job starts the deck with, and nothing a person is
    // expected to type: a start at login leaves a running deck alone (#1778).
    else if (a === "--at-login") out.atLogin = true;
    else if (a === "--uninstall") out.uninstall = true;
    else if (a === "--purge") out.purge = true;
    else if (a === "--workspace") set("workspace", "a path");
    else if (a === "--scope") out.scope = true;
    else if (a === "--all") out.all = true; // legacy no-op (now default)
    else if (a === "--no-persist") out.noPersist = true;
    else if (a === "--history") set("history", "a path");
    else if (a === "--codex") out.codex = true;
    else if (a === "--no-codex") out.noCodex = true;
    else if (a === "--claude") out.claude = true;
    else if (a === "--no-claude") out.noClaude = true;
    // The ccdeck.dev page the command was copied from, for the first install
    // report (install-ref.mjs). A value that is not a ref is dropped there.
    else if (a === "--ref") set("ref", "a page name");
    // What the commands read (#2183): machine-readable output on stdout, and
    // the account with the most room rather than a named one.
    else if (a === "--json") out.json = true;
    else if (a === "--best") out.best = true;
    // `ccdeck usage --md [--days N]`: the usage report as Markdown.
    else if (a === "--md") out.md = true;
    else if (a === "--days") set("days", "a number of days");
    else if (!looksLikeFlag(argv[i])) positional(argv[i], i === 0);
    else out.unknown.push(argv[i]);   // the token as typed, `=` half included
  }
  for (const token of afterEnd) {
    if (out.command) out.operands.push(token);
  }
  return out;
}
