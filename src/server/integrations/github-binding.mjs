import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { run } from "../exec.mjs";
import { integrationError } from "./errors.mjs";

const fingerprint = value => createHash("sha256").update(value).digest("hex");
const repositoryPath = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function githubRepositoryPath(value) {
  if (typeof value !== "string" || value.length > 200 || !repositoryPath.test(value)) {
    throw integrationError("invalid", "Enter a GitHub repository as owner/name.", { field: "repo" });
  }
  return value;
}

/** Both queries inspect local Git metadata. Neither invokes an SSH command,
 *  makes a network request, or chooses an API account from Git configuration. */
export async function localGithubRemote(directory, remote) {
  if (typeof directory !== "string" || directory.length > 4096 || !isAbsolute(directory) || /[\0\r\n]/.test(directory)) {
    throw integrationError("invalid", "Enter an absolute local repository directory.", { field: "directory" });
  }
  if (typeof remote !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(remote)) {
    throw integrationError("invalid", "Enter a local Git remote name.", { field: "remote" });
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const opts = { cwd: directory, env, timeout: 3000, maxBuffer: 16 * 1024 };
  const common = await run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], opts);
  const commonDir = common.stdout.replace(/\r?\n$/, "");
  if (!common.ok || !isAbsolute(commonDir)) throw integrationError("invalid", "The directory is not a local Git repository.", { field: "directory" });
  const canonical = await realpath(commonDir).catch(() => null);
  if (!canonical) throw integrationError("invalid", "The directory is not a local Git repository.", { field: "directory" });
  const origin = await run("git", ["remote", "get-url", "--", remote], opts);
  const url = origin.stdout.replace(/\r?\n$/, "");
  if (!origin.ok || !url) throw integrationError("invalid", "The selected Git remote does not exist.", { field: "remote" });

  // A recognized github.com remote can be checked locally. SSH aliases and
  // URL rewrites remain explicit selections and are never used to pick a token.
  const dotCom = /^(?:git@github\.com:|(?:https?|ssh):\/\/(?:[^/@]+@)?github\.com\/)\/*([^/?#]+\/[^/?#]+?)\/?$/i.exec(url);
  return {
    key: fingerprint(JSON.stringify([canonical, remote])),
    remoteFingerprint: fingerprint(url),
    remote,
    canonicalRepo: dotCom ? dotCom[1].replace(/\.git$/i, "") : null,
  };
}
