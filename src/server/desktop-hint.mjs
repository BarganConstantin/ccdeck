// The one-time line in What's new that says ccdeck also exists as a desktop
// app. It is for people who run the npm package (npx included): a deck inside
// the app has the app already, and one from a git checkout is somebody
// developing ccdeck.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installChannel } from "./install-layout.mjs";
import { isLoopbackHost } from "./request-gates.mjs";

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Whether the line is due on this read: the npm channel, a page opened on this
 *  machine (not a phone, another computer or a tunnel), and not shown before. */
export function desktopHintDue({ prefs, host, env = process.env, channel = installChannel(PKG_ROOT, env) }) {
  return channel === "npm" && isLoopbackHost(host) && prefs?.desktopHintSeen !== true;
}
