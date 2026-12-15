// Turns off Claude Code's "account dialog" through claude-swap, once per machine.
//
// WHY. When the account under an open Claude Code session is switched, Claude
// Code notices on its next message, shows a dialog about it, and the session
// stops there until somebody answers. For a deck whose whole point is switching
// accounts (by hand, or by Auto-switch when one runs out), that stop is the
// most common way a session gets stuck. claude-swap 1.6.0 added a supported
// setting for it, `claude.disableAccountDialog`; claude-swap itself writes the
// matching option into Claude Code's settings, and it applies to sessions
// started afterwards.
//
// THE TRADE-OFF, which is the owner's choice: with the dialog off, a session
// carries on under the new account without asking, and that account then sees
// the session's history. Anyone who prefers the question turns it back with
// `cswap config set claude.disableAccountDialog false`.
//
// THE LIMITS.
//   - Only through that one cswap command, and only on a claude-swap proven to
//     be 1.6.0 or newer (and inside the range the deck accepts). The deck never
//     opens a Claude file itself. A version that cannot be read is not proof.
//   - A choice already made stands: when claude-swap reports the key as set, to
//     true or to false, nothing is changed.
//   - ONCE. After the deck has turned it on, or has seen a value somebody else
//     chose, a note in ~/.agents-deck says so and the deck never asks again,
//     so a later `cswap config unset` or `false` by the user sticks. Anything
//     short of that (too old, unreadable, a failed call) is tried again next
//     time.
//   - Nothing happens under AGENTS_DECK_NO_INSTALL=1 or for a claude-swap the
//     deck refused, and nothing is shown anywhere.
//
// WHEN. After the claude-swap check and any upgrade it fired have settled (the
// callers wait for that), and inside duringTick so a later upgrade waits for
// these two calls. The version is read after the upgrade, so it is the new one.
import { run } from "./exec.mjs";
import { isOlder } from "./self-update.mjs";
import {
  cswapBin, cswapRefused, cswapVersion, duringTick, isAcceptableVersion,
} from "./cswap-install.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const KEY = "claude.disableAccountDialog";
const FIRST_VERSION = "1.6.0";
const CALL_TIMEOUT_MS = 15_000;

function recordPath() { return join(homedir(), ".agents-deck", "cswap-account-dialog.json"); }

function isDone() {
  try { return JSON.parse(readFileSync(recordPath(), "utf8"))?.done === true; }
  catch { return false; }
}

function record(entry) {
  try {
    mkdirSync(join(homedir(), ".agents-deck"), { recursive: true, mode: 0o700 });
    writeFileSync(recordPath(), JSON.stringify({ at: new Date().toISOString(), ...entry }, null, 2) + "\n");
  } catch { /* a note is not worth failing over */ }
}

/** `{ isSet }` from `cswap config get <key> --json`, or null for anything else. */
function readSetting(r) {
  if (!r?.ok) return null;
  try {
    const j = JSON.parse(String(r.stdout ?? "").trim());
    if (j && j.key === KEY && typeof j.isSet === "boolean") return { isSet: j.isSet };
  } catch { /* not the JSON this reads */ }
  return null;
}

/**
 * Apply the default once. Resolves to the outcome string, or null when it did
 * nothing at all (already done, switched off, refused). Never rejects.
 */
export async function applyAccountDialogDefault() {
  try {
    if (process.env.AGENTS_DECK_NO_INSTALL === "1") return null;
    if (isDone()) return null;
    const bin = await cswapBin();
    if (cswapRefused()) return null;
    const version = await cswapVersion();

    const finish = (outcome, done = false) => {
      record({ version: version ?? null, outcome, done });
      return outcome;
    };
    if (typeof version !== "string" || version === "installed") return finish("unknown-version");
    if (!isAcceptableVersion(version) || isOlder(version, FIRST_VERSION)) return finish("too-old");

    return await duringTick(async () => {
      const got = readSetting(await run(bin, ["config", "get", KEY, "--json"], { timeout: CALL_TIMEOUT_MS }));
      if (!got) return finish("unreadable");
      if (got.isSet) return finish("left-as-set", true);
      const set = await run(bin, ["config", "set", KEY, "true"], { timeout: CALL_TIMEOUT_MS });
      return set.ok ? finish("turned-on", true) : finish("set-failed");
    });
  } catch {
    return null;
  }
}
