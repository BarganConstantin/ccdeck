// Where this machine's tmux binaries are. Kept apart from tui-routes.mjs so a
// small command (workspace-ssh) can ask without loading the terminal routes.
import { existsSync } from "node:fs";
import { deckDataDir } from "./deck-home.mjs";
import { pathLookup } from "./exec-spec.mjs";
import { managedTmuxPath } from "./tmux-download.mjs";

const TMUX_ENV = "CCDECK_TMUX";
const KNOWN_PLACES = ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"];

/** The tmux binaries there are, in the order to try them. Pure but for `exists`. */
export function tuiTmuxCandidates({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const out = [];
  const add = (p) => { if (typeof p === "string" && p && !out.includes(p) && exists(p)) out.push(p); };
  add(env[TMUX_ENV]);
  add(managedTmuxPath(deckDataDir(platform, env)));
  add(pathLookup("tmux", platform, { pathEnv: env.PATH ?? env.Path ?? "", exists }));
  for (const p of KNOWN_PLACES) add(p);
  return out;
}
