// A picture pasted into a session that runs on another device: sent to that
// device, and pasted there as the path its deck kept it at, so Claude Code or
// Codex shows `[Image #N]` exactly as it does for a session on this machine.
//
// WHY A REMOTE PANE SENDS THE PICTURE, NOT ^V. A remote pane's program runs
// on the other machine and would read THAT machine's clipboard, which does
// not hold the picture; and a file dropped here is a path on this machine,
// which means nothing there. (A Claude Code or Codex pane on this machine
// sends its pictures too, to this deck, pane-images.ts; a plain shell pane
// still hands its program ^V.) So a remote pane takes the picture's own bytes, the device's deck
// keeps them as it keeps a picture pasted into its Chat (chat-image.mjs
// there), and the pane pastes the path it answers, quoted for the device's
// own shell (imagePaste, chat-images.ts): PowerShell's quoting on Windows,
// POSIX quoting elsewhere. Only pictures go: any other dropped file is
// refused with a sentence, never pasted as a path from here.
//
// NOTHING LEAVES THIS MACHINE EXCEPT OVER THE DEVICE'S OWN SSH LINK, AND ONLY
// ON A PASTE, OR A DROP. The page hands the bytes to this machine's deck
// (POST /api/devices/image?id=…), which checks them and carries them to the
// device over that device's own SSH link, the one its sessions and panes
// already use; no other place is asked. Nothing is sent ahead of the
// reader's own paste or drop, and only to the device whose
// session the picture was pasted into.
//
// EVERY ANSWER IS A SENTENCE. The deck answers JSON whatever happened; the
// page reads its `ok` and its `code` (or the link's `type`), never the HTTP
// status, and says each in the Devices dialog's words where those fit
// (remote-terminal.ts), and in a picture's own where they do not: too large,
// not a picture, an older ccdeck there, its Command Panel off.
import { CHAT_IMAGE_TYPES, MAX_CHAT_IMAGE_BYTES, MAX_CHAT_IMAGES, imagePaste } from "./chat-images";
import { t, type MessageKey } from "./i18n";
import { quoteDroppedPaths } from "./terminal-file-drop";
import { terminalDevice, terminalDeviceId } from "./terminal-typed";
import type { ApiOptions } from "./terminal-api";
import { devicesStore } from "./use-devices";

export const DEVICE_IMAGE_ROUTE = "/api/devices/image";
/** How long a picture is on its way before the pane says "Sending image…":
 *  one that arrives sooner is never announced, so a quick paste stays quiet. */
export const IMAGE_SENDING_NOTE_MS = 400;

/** The platforms a device answers, for its paths' quoting. */
export type DevicePlatform = "win32" | "darwin" | "linux";

/** One picture, kept by the device: where, and on which platform; or why not, in words. */
export type DeviceImageAnswer =
  | { ok: true; path: string; platform: DevicePlatform | null }
  | { ok: false; code: string; message: string };

export interface DeviceImageOptions extends ApiOptions {
  /** The device's name as the pane shows it; read from the devices list when left out. */
  device?: string;
}

const PLATFORMS: ReadonlySet<string> = new Set(["win32", "darwin", "linux"]);

/** The answers that are this page's own: no answer from the deck at all,
 *  the request called off (a pane closed or switched), Ctrl+V on a Mac with a
 *  clipboard the page may not read, and more pictures than one paste carries. */
type PageCode = "network" | "aborted" | "unreadable" | "count";

/** Each code, said. The Devices dialog's sentences where they fit, the
 *  picture's own where they do not. Anything else is the generic failure. */
const SAID: Readonly<Record<string, MessageKey>> = {
  unreachable: "board.devices.unreachable",
  auth_failed: "board.devices.auth",
  host_key_changed: "board.devices.keyChanged",
  host_key_unknown: "board.devices.verify",
  ssh_missing: "board.devices.sshMissing",
  no_remote_ccdeck: "board.devices.remote",
  // ccdeck is there, and no deck runs to keep the picture.
  no_deck: "board.devices.notRunning",
  version_too_old: "board.devices.image.update",
  workspace_unsupported: "board.devices.image.update",
  terminal_unavailable: "board.devices.image.panelOff",
  "engine-unavailable": "board.devices.image.panelOff",
  "no-terminal": "board.devices.image.panelOff",
  "too-large": "board.devices.image.tooLarge",
  "not-image": "board.devices.image.notImage",
  count: "board.devices.image.count",
  unreadable: "board.devices.image.pressCmdV",
  // The deck there knows no such device (removed from the list meanwhile).
  gone: "board.devices.image.gone",
  not_found: "board.devices.image.gone",
  network: "board.api.unreachable",
  aborted: "board.api.cancelled",
} satisfies Record<PageCode, MessageKey> & Record<string, MessageKey>;

/** The device's name for a sentence: as the pane knows it, else as the
 *  devices list does, else the start of its id, as a session with no name is. */
export function deviceNameFor(deviceId: string, known?: string): string {
  if (known) return known;
  const device = devicesStore().getSnapshot().devices.find(d => d.id === deviceId);
  return device?.name || deviceId.slice(0, 8);
}

/** The device a plain terminal reaches over `ssh` (terminal-typed.ts), for
 *  its pictures: where to send them, or that it is gone from the Devices list
 *  (nothing is sent then), or null for a terminal that reaches no device. A
 *  name saved before the id was kept is looked up by that name. */
export type DeviceTerminalWay = { gone: false; deviceId: string; device: string } | { gone: true; device: string } | null;

export function deviceTerminalWay(key: string): DeviceTerminalWay {
  const device = terminalDevice(key);
  if (!device) return null;
  const { loaded, devices } = devicesStore().getSnapshot();
  const saved = terminalDeviceId(key);
  // The list is read only once Devices is drawn: before that an id kept with
  // the terminal is trusted, and the deck there answers for a device it lost.
  if (saved && (!loaded || devices.some(d => d.id === saved))) return { gone: false, deviceId: saved, device: devices.find(d => d.id === saved)?.name ?? device };
  const named = saved ? [] : devices.filter(d => d.name === device);
  return named.length === 1 ? { gone: false, deviceId: named[0]!.id, device: named[0]!.name } : { gone: true, device };
}

/** The sentence for a code about a picture sent to `device`. `detail` is
 *  what a link that found no ccdeck there adds: missing, or not running. */
export function deviceImageSentence(code: string, device: string, detail?: unknown): string {
  if (code === "no_remote_ccdeck" && detail === "not_installed") return t("board.devices.notInstalled", { device });
  if (code === "no_remote_ccdeck" && detail === "not_running") return t("board.devices.notRunning", { device });
  return t(SAID[code] ?? "board.devices.image.failed", { device, mb: MAX_CHAT_IMAGE_BYTES / (1024 * 1024), max: MAX_CHAT_IMAGES });
}

/** Why `images` cannot go, before any is sent: none, or something that is
 *  not a PNG, JPEG, GIF or WebP picture (a dropped document, a folder), a
 *  picture over Chat's 20 MB, or more than one message carries. Null when
 *  they can. The deck there checks the same again. */
export function imagesRefusal(images: readonly Blob[]): "not-image" | "too-large" | "count" | null {
  if (!images.length || images.some(image => !CHAT_IMAGE_TYPES.includes(image.type))) return "not-image";
  if (images.some(image => image.size > MAX_CHAT_IMAGE_BYTES)) return "too-large";
  return images.length > MAX_CHAT_IMAGES ? "count" : null;
}

/** The platform a device's paths are quoted for: the one it answered, else
 *  what its path says (a drive letter is Windows). Never this machine's. */
export function devicePlatformOf(platform: DevicePlatform | null, path: string): DevicePlatform {
  return platform ?? (/^[a-z]:[\\/]/i.test(path) ? "win32" : "linux");
}

/** Send one picture to the device `deviceId` names, for it to keep. Never throws. */
export async function sendImageToDevice(deviceId: string, blob: Blob, options: DeviceImageOptions = {}): Promise<DeviceImageAnswer> {
  const fetchFn = options.fetchFn ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const refuse = (code: string, detail?: unknown): DeviceImageAnswer =>
    ({ ok: false, code, message: deviceImageSentence(code, deviceNameFor(deviceId, options.device), detail) });
  let res: Response;
  try {
    const init: RequestInit = { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: blob };
    res = await fetchFn(`${DEVICE_IMAGE_ROUTE}?id=${encodeURIComponent(deviceId)}`, options.signal ? { ...init, signal: options.signal } : init);
  } catch {
    return refuse(options.signal?.aborted ? "aborted" : "network");
  }
  const body: unknown = await res.json().catch(() => null);
  if (options.signal?.aborted) return refuse("aborted");
  // The body says how it went, whatever the status: a link's failure comes
  // back 200 with ok false, as the Workspace route's does.
  const said = body && typeof body === "object" ? body as Record<string, unknown> : null;
  if (!said) return refuse("failed");
  if (said.ok === true) {
    const platform = typeof said.platform === "string" && PLATFORMS.has(said.platform) ? said.platform as DevicePlatform : null;
    const path = typeof said.path === "string" ? said.path : "";
    // A path that could not be pasted safely is not one to paste.
    if (!path || imagePaste(path, devicePlatformOf(platform, path)) === null) return refuse("failed");
    return { ok: true, path, platform };
  }
  const code = typeof said.code === "string" && said.code ? said.code : typeof said.type === "string" && said.type ? said.type : "failed";
  return refuse(code, said.detail);
}

/** What one paste of pictures types into a remote session: their paths
 *  there, quoted for the device and joined as a drop of several files is. */
export type DevicePaste = { ok: true; paste: string } | { ok: false; code: string; message: string };

/** Send each of `images` to the device, one after another, and answer the
 *  paste of their paths; the first refusal stops it, and nothing is pasted. */
export async function pasteForDevice(deviceId: string, images: readonly Blob[], options: DeviceImageOptions = {}): Promise<DevicePaste> {
  const device = deviceNameFor(deviceId, options.device);
  const early = imagesRefusal(images);
  if (early) return { ok: false, code: early, message: deviceImageSentence(early, device) };
  const paths: string[] = [];
  let platform: DevicePlatform | null = null;
  for (const image of images) {
    const answer = await sendImageToDevice(deviceId, image, { ...options, device });
    if (!answer.ok) return answer;
    paths.push(answer.path);
    platform ??= answer.platform;
  }
  const paste = quoteDroppedPaths(paths, devicePlatformOf(platform, paths[0]));
  return paste ? { ok: true, paste } : { ok: false, code: "failed", message: deviceImageSentence("failed", device) };
}

/** What a view with no pane of its own around it (DeviceWorkspace) gives the
 *  pictures' queue: where the paste lands, and where its words show. */
export interface DevicePicturesHost {
  deviceId: string;
  /** The device's name as the view shows it. */
  device: string;
  /** Calls every picture off: nothing is pasted or said after it aborts. */
  signal: AbortSignal;
  /** Types the paste into the session and answers true, or answers false
   *  when the view is not connected to it now (nothing is typed then). */
  paste(text: string): boolean;
  /** A sentence for the reader. */
  notice(text: string): void;
  /** How many pictures are on their way, once that has taken longer than
   *  IMAGE_SENDING_NOTE_MS; 0 when none is. */
  sending(count: number): void;
  /** Stands in for pasteForDevice. */
  send?: typeof pasteForDevice;
  /** The sentence for a paste that found the view not connected. */
  notPasted: string;
}

/** A view's pictures: one paste at a time, in the order they came, each
 *  answered by a paste or a sentence, never by silence. */
export function devicePictures(host: DevicePicturesHost) {
  let pending = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let announced = false;
  let queue: Promise<void> = Promise.resolve();
  const toDevice = host.send ?? pasteForDevice;
  const quiet = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (announced) host.sending(0);
    announced = false;
  };
  host.signal.addEventListener("abort", () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    announced = false;
  }, { once: true });
  return {
    send(images: readonly Blob[]): void {
      if (host.signal.aborted) return;
      const refused = imagesRefusal(images);
      // What cannot go is said at once, without waiting behind one that can.
      if (refused) { host.notice(deviceImageSentence(refused, host.device)); return; }
      pending += images.length;
      if (announced) host.sending(pending);
      else if (timer === null) {
        timer = setTimeout(() => {
          timer = null;
          if (pending > 0 && !host.signal.aborted) { announced = true; host.sending(pending); }
        }, IMAGE_SENDING_NOTE_MS);
      }
      queue = queue.then(async () => {
        if (host.signal.aborted) return;
        let answer: DevicePaste | null;
        try { answer = await toDevice(host.deviceId, images, { signal: host.signal, device: host.device }); }
        catch { answer = null; }
        if (host.signal.aborted) return;
        pending -= images.length;
        if (pending <= 0) quiet();
        else if (announced) host.sending(pending);
        if (answer?.ok) {
          if (!host.paste(answer.paste)) host.notice(host.notPasted);
          return;
        }
        host.notice(answer ? answer.message : deviceImageSentence("failed", host.device));
      }).catch(() => {});
    },
    unreadable(): void {
      if (!host.signal.aborted) host.notice(deviceImageSentence("unreadable", host.device));
    },
  };
}
