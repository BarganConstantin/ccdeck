// A picture for a session on another device (remote-image.ts): its bytes go
// to this deck's device route, the body's `ok` and `code` decide (never the
// status), every code is a sentence, and the paths come back quoted for the
// device's own platform. The deck's half is in its own suites; here the route
// is a stub answering what it documents.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const store = vi.hoisted(() => ({ devices: [] as Array<{ id: string; name: string }> }));
vi.mock("../use-devices", () => ({ devicesStore: () => ({ getSnapshot: () => ({ devices: store.devices }) }) }));

import {
  DEVICE_IMAGE_ROUTE, deviceImageSentence, deviceNameFor, devicePlatformOf, devicePictures, IMAGE_SENDING_NOTE_MS, imagesRefusal, pasteForDevice, sendImageToDevice,
} from "../remote-image";
import { MAX_CHAT_IMAGE_BYTES, MAX_CHAT_IMAGES } from "../chat-images";
import { setLanguage } from "../i18n";

beforeEach(() => { setLanguage("en"); store.devices = []; });
afterEach(() => { setLanguage("en"); });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const shot = (type = "image/png", bytes: BlobPart = PNG) => new Blob([bytes], { type });
const DEVICE = "0b6f4c2e-7d1a-4c55-9a3e-5b8f2d9c1e70";
const POSIX = "/home/ana/.local/share/ccdeck/chat-images/0123456789abcdef0123456789abcdef.png";
const WINDOWS = "C:\\Users\\o'neil\\AppData\\Local\\ccdeck\\Data\\chat-images\\0123456789abcdef0123456789abcdef.png";

/** The device route as a stub: each call answers the next of `answers`. */
function route(...answers: Array<{ status?: number; body: unknown } | Error | "not-json">) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} });
    const next = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (next instanceof Error) throw next;
    if (next === "not-json") return new Response("<html>bad gateway</html>", { status: 502 });
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200, headers: { "Content-Type": "application/json" } });
  });
  return { fetchFn, calls };
}

describe("sendImageToDevice", () => {
  it("posts the picture's own bytes to the device route, as octet-stream, with the device's id", async () => {
    const { fetchFn, calls } = route({ body: { ok: true, path: POSIX, platform: "linux" } });
    const blob = shot();
    const signal = new AbortController().signal;
    expect(await sendImageToDevice(DEVICE, blob, { fetchFn, signal, device: "studio" })).toEqual({ ok: true, path: POSIX, platform: "linux" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${DEVICE_IMAGE_ROUTE}?id=${DEVICE}`);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers).toEqual({ "Content-Type": "application/octet-stream" });
    expect(calls[0].init.body, "the bytes as they are, never re-encoded").toBe(blob);
    expect(calls[0].init.signal).toBe(signal);
  });

  it("escapes an id that is not URL-safe, and keeps a platform only when it is one it knows", async () => {
    const { fetchFn, calls } = route({ body: { ok: true, path: POSIX, platform: "plan9" } });
    expect(await sendImageToDevice("a b&c", shot(), { fetchFn })).toEqual({ ok: true, path: POSIX, platform: null });
    expect(calls[0].url).toBe(`${DEVICE_IMAGE_ROUTE}?id=a%20b%26c`);
    for (const platform of ["win32", "darwin", "linux"]) {
      const ok = route({ body: { ok: true, path: platform === "win32" ? WINDOWS : POSIX, platform } });
      expect(await sendImageToDevice(DEVICE, shot(), { fetchFn: ok.fetchFn })).toMatchObject({ ok: true, platform });
    }
  });

  it("refuses a path that could not be pasted safely: relative, with a control character, or none", async () => {
    for (const path of ["chat-images/a.png", "/tmp/a\npng", "", 42]) {
      const { fetchFn } = route({ body: { ok: true, path, platform: "linux" } });
      expect(await sendImageToDevice(DEVICE, shot(), { fetchFn, device: "studio" }))
        .toEqual({ ok: false, code: "failed", message: "The image couldn’t be sent to studio. Try again." });
    }
  });

  // Every code the route documents, at the status it gives it: the body
  // decides, so a link's failure at 200 reads the same as one at 409.
  const SAID: Array<[string, number, Record<string, unknown>, string]> = [
    ["too-large", 413, { code: "too-large" }, "That image is over 20 MB, too big to send to studio. Nothing was pasted."],
    ["not-image", 415, { code: "not-image" }, "Only PNG, JPEG, GIF and WebP images can be sent to a session on studio."],
    ["not_found", 404, { code: "not_found" }, "studio is no longer in your Devices list, so the image wasn’t sent. Nothing was pasted."],
    ["version_too_old", 409, { code: "version_too_old", version: "4.24.30", minimum: "4.24.42" }, "Update ccdeck on studio to paste images there."],
    ["terminal_unavailable", 409, { code: "terminal_unavailable" },
      "studio can’t take images while its Command Panel is off or its terminal engine is missing. Check ccdeck there."],
    ["engine-unavailable", 409, { code: "engine-unavailable" },
      "studio can’t take images while its Command Panel is off or its terminal engine is missing. Check ccdeck there."],
    ["failed", 502, { code: "failed" }, "The image couldn’t be sent to studio. Try again."],
    ["no_deck", 200, { code: "no_deck", type: "no_deck" }, "ccdeck is installed on studio but not running. Start it there, then retry."],
    ["unreachable", 200, { code: "unreachable", type: "unreachable" }, "The device could not be reached. Check the address and network, then retry."],
    ["auth_failed", 200, { code: "auth_failed", type: "auth_failed" }, "SSH authentication failed. Check your SSH user and agent."],
    ["host_key_changed", 200, { code: "host_key_changed", type: "host_key_changed", fingerprint: "SHA256:x" },
      "The SSH host key changed. Verify the change on the device before updating known_hosts."],
    ["host_key_unknown", 200, { code: "host_key_unknown", type: "host_key_unknown" }, "Verify the SSH host key"],
    ["no_remote_ccdeck", 200, { code: "no_remote_ccdeck", type: "no_remote_ccdeck" }, "Install and start ccdeck on the remote device, then retry."],
    ["no_remote_ccdeck", 200, { code: "no_remote_ccdeck", type: "no_remote_ccdeck", detail: "not_installed" },
      "ccdeck isn’t installed on studio. Install it there and start it, then retry."],
    ["no_remote_ccdeck", 200, { code: "no_remote_ccdeck", type: "no_remote_ccdeck", detail: "not_running" },
      "ccdeck is installed on studio but not running. Start it there, then retry."],
    ["ssh_missing", 200, { code: "ssh_missing", type: "ssh_missing" }, "Install the system SSH client, then retry."],
    ["something_new", 200, { code: "something_new", type: "something_new" }, "The image couldn’t be sent to studio. Try again."],
  ];
  it.each(SAID)("says %s (HTTP %i) in plain words", async (code, status, body, sentence) => {
    const { fetchFn } = route({ status, body: { ok: false, ...body } });
    expect(await sendImageToDevice(DEVICE, shot(), { fetchFn, device: "studio" })).toEqual({ ok: false, code, message: sentence });
  });

  it("reads a link's type where an answer carries no code", async () => {
    const { fetchFn } = route({ body: { ok: false, type: "unreachable" } });
    expect(await sendImageToDevice(DEVICE, shot(), { fetchFn, device: "studio" })).toMatchObject({ ok: false, code: "unreachable" });
  });

  it("never takes a status for an answer: a 200 that is not ok is a refusal, a 409 that is ok is not", async () => {
    const refused = route({ status: 200, body: { ok: false, code: "version_too_old" } });
    expect(await sendImageToDevice(DEVICE, shot(), { fetchFn: refused.fetchFn, device: "studio" })).toMatchObject({ ok: false, code: "version_too_old" });
    const kept = route({ status: 409, body: { ok: true, path: POSIX, platform: "linux" } });
    expect(await sendImageToDevice(DEVICE, shot(), { fetchFn: kept.fetchFn })).toMatchObject({ ok: true, path: POSIX });
  });

  it("a body that is not JSON is the generic failure; no answer at all is the deck's silence", async () => {
    expect(await sendImageToDevice(DEVICE, shot(), { fetchFn: route("not-json").fetchFn, device: "studio" }))
      .toEqual({ ok: false, code: "failed", message: "The image couldn’t be sent to studio. Try again." });
    expect(await sendImageToDevice(DEVICE, shot(), { fetchFn: route(new TypeError("Failed to fetch")).fetchFn, device: "studio" }))
      .toEqual({ ok: false, code: "network", message: "The deck did not answer." });
  });

  it("an abort is its own answer, before or after the deck answered", async () => {
    const before = new AbortController();
    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      before.abort();
      throw Object.assign(new Error("aborted"), { name: "AbortError", signal: init?.signal });
    });
    expect(await sendImageToDevice(DEVICE, shot(), { fetchFn, signal: before.signal }))
      .toEqual({ ok: false, code: "aborted", message: "The request was cancelled." });
    const after = new AbortController();
    const late = vi.fn(async () => { after.abort(); return new Response(JSON.stringify({ ok: true, path: POSIX, platform: "linux" })); });
    expect(await sendImageToDevice(DEVICE, shot(), { fetchFn: late, signal: after.signal }), "a path that arrives after the abort is not used")
      .toMatchObject({ ok: false, code: "aborted" });
  });

  it("names the device as the pane knows it, else as the devices list does, else by the start of its id", async () => {
    const { fetchFn } = route({ body: { ok: false, code: "version_too_old" } });
    store.devices = [{ id: DEVICE, name: "build box" }];
    expect(await sendImageToDevice(DEVICE, shot(), { fetchFn, device: "studio" }), "the pane's name first")
      .toMatchObject({ message: "Update ccdeck on studio to paste images there." });
    expect(await sendImageToDevice(DEVICE, shot(), { fetchFn })).toMatchObject({ message: "Update ccdeck on build box to paste images there." });
    store.devices = [];
    expect(deviceNameFor(DEVICE)).toBe("0b6f4c2e");
  });

  it("says each sentence in the reader's language", async () => {
    setLanguage("ro");
    const { fetchFn } = route({ body: { ok: false, code: "version_too_old" } });
    expect(await sendImageToDevice(DEVICE, shot(), { fetchFn, device: "studio" }))
      .toMatchObject({ message: "Actualizează ccdeck pe studio ca să poți lipi imagini acolo." });
    expect(deviceImageSentence("unreadable", "studio")).toBe("Ca să lipești într-o sesiune de pe studio, apasă ⌘V.");
  });
});

describe("what cannot go before anything is sent", () => {
  it("refuses a file that is not a PNG, JPEG, GIF or WebP picture, one over 20 MB, more than ten, or none", () => {
    expect(imagesRefusal([shot()])).toBeNull();
    expect(imagesRefusal([shot("image/jpeg"), shot("image/gif"), shot("image/webp")])).toBeNull();
    expect(imagesRefusal([])).toBe("not-image");
    expect(imagesRefusal([new File(["%PDF"], "plan.pdf", { type: "application/pdf" })])).toBe("not-image");
    expect(imagesRefusal([shot(), new File([""], "folder")]), "a folder dropped beside a picture").toBe("not-image");
    expect(imagesRefusal([shot("image/heic")])).toBe("not-image");
    expect(imagesRefusal([shot("image/png", new Uint8Array(MAX_CHAT_IMAGE_BYTES + 1))])).toBe("too-large");
    expect(imagesRefusal(Array.from({ length: MAX_CHAT_IMAGES + 1 }, () => shot()))).toBe("count");
  });

  it("words the page's own refusals for the device", () => {
    expect(deviceImageSentence("count", "studio")).toBe("Up to 10 images can be sent to studio at once.");
    expect(deviceImageSentence("unreadable", "studio")).toBe("To paste into a session on studio, press ⌘V.");
  });

  it("says a device the deck no longer knows is gone from the list, not 'try again'", () => {
    const gone = "studio is no longer in your Devices list, so the image wasn’t sent. Nothing was pasted.";
    expect(deviceImageSentence("gone", "studio")).toBe(gone);
    expect(deviceImageSentence("not_found", "studio")).toBe(gone);
  });
});

describe("pasteForDevice", () => {
  it("sends the pictures one after another and pastes their paths joined, POSIX-quoted for Linux and macOS", async () => {
    const second = "/Users/o'neil/Library/Application Support/ccdeck/chat-images/fedcba9876543210fedcba9876543210.png";
    const { fetchFn, calls } = route({ body: { ok: true, path: POSIX, platform: "linux" } }, { body: { ok: true, path: second, platform: "darwin" } });
    const one = shot();
    const two = shot("image/jpeg");
    expect(await pasteForDevice(DEVICE, [one, two], { fetchFn, device: "studio" }))
      .toEqual({ ok: true, paste: `'${POSIX}' '${second.replace("'", "'\\''")}' ` });
    expect(calls.map(c => c.init.body), "in the order they were pasted").toEqual([one, two]);
  });

  it("quotes a Windows device's path the PowerShell way, whatever this machine is", async () => {
    const { fetchFn } = route({ body: { ok: true, path: WINDOWS, platform: "win32" } });
    expect(await pasteForDevice(DEVICE, [shot()], { fetchFn })).toEqual({ ok: true, paste: `'${WINDOWS.replace("'", "''")}' ` });
    const unsaid = route({ body: { ok: true, path: WINDOWS, platform: null } });
    expect(await pasteForDevice(DEVICE, [shot()], { fetchFn: unsaid.fetchFn }), "no platform said: the drive letter says Windows")
      .toEqual({ ok: true, paste: `'${WINDOWS.replace("'", "''")}' ` });
  });

  it("refuses at once, sending nothing, what cannot go", async () => {
    const { fetchFn } = route({ body: { ok: true, path: POSIX, platform: "linux" } });
    expect(await pasteForDevice(DEVICE, [new File(["x"], "notes.txt", { type: "text/plain" })], { fetchFn, device: "studio" }))
      .toEqual({ ok: false, code: "not-image", message: "Only PNG, JPEG, GIF and WebP images can be sent to a session on studio." });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("stops at the first refusal: nothing is pasted, and the rest are not sent", async () => {
    const { fetchFn, calls } = route({ body: { ok: true, path: POSIX, platform: "linux" } }, { status: 413, body: { ok: false, code: "too-large" } });
    expect(await pasteForDevice(DEVICE, [shot(), shot(), shot()], { fetchFn, device: "studio" }))
      .toEqual({ ok: false, code: "too-large", message: "That image is over 20 MB, too big to send to studio. Nothing was pasted." });
    expect(calls).toHaveLength(2);
  });

  it("knows a platform from the path when the device did not say one", () => {
    expect(devicePlatformOf("darwin", "C:\\x.png")).toBe("darwin");
    expect(devicePlatformOf(null, "C:\\x.png")).toBe("win32");
    expect(devicePlatformOf(null, "d:/x.png")).toBe("win32");
    expect(devicePlatformOf(null, "/x.png")).toBe("linux");
  });
});

// The stage's half (source-pinned).
describe("the stage's wiring", () => {
  const stage = readFileSync(fileURLToPath(new URL("../components/terminal/TerminalStage.tsx", import.meta.url)), "utf8");

  it("says Sending image in the pane's notice line, behind any refusal", () => {
    expect(stage).toMatch(/notice=\{notice \?\? \(session\.subject === key && session\.sendingImages\s*\? t\("board\.devices\.image\.sending", \{ count: session\.sendingImages \}\) : null\)\}/);
  });
});

// DeviceWorkspace's pictures: the queue it hands its events (devicePictures).
describe("devicePictures (a device Workspace's pictures)", () => {
  type Sent = Awaited<ReturnType<typeof pasteForDevice>>;
  function rig(over: { live?: boolean } = {}) {
    const abort = new AbortController();
    const out = { notices: [] as string[], sending: [] as number[], pasted: [] as string[], live: over.live ?? true };
    const pending: Array<(a: Sent) => void> = [];
    const pictures = devicePictures({
      deviceId: DEVICE, device: "studio", signal: abort.signal,
      paste: text => { if (!out.live) return false; out.pasted.push(text); return true; },
      notice: text => out.notices.push(text),
      sending: count => out.sending.push(count),
      notPasted: "NOT PASTED",
      send: () => new Promise<Sent>(resolve => { pending.push(resolve); }),
    });
    return { abort, out, pending, pictures };
  }
  const flushAll = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("refuses at once what cannot go, in words, and sends nothing", async () => {
    const { out, pending, pictures } = rig();
    pictures.send([new Blob(["%PDF"], { type: "application/pdf" })]);
    await flushAll();
    expect(out.notices).toEqual(["Only PNG, JPEG, GIF and WebP images can be sent to a session on studio."]);
    expect(pending).toHaveLength(0);
    expect(out.pasted).toEqual([]);
  });

  it("says Sending image only once a send has taken longer than the note's delay, and not at all for a quick one", async () => {
    const quick = rig();
    quick.pictures.send([shot()]);
    await vi.advanceTimersByTimeAsync(IMAGE_SENDING_NOTE_MS - 1);
    quick.pending[0]({ ok: true, paste: "'/a.png' " });
    await flushAll();
    await vi.advanceTimersByTimeAsync(IMAGE_SENDING_NOTE_MS);
    expect(quick.out.sending).toEqual([]);
    expect(quick.out.pasted).toEqual(["'/a.png' "]);
    const slow = rig();
    slow.pictures.send([shot()]);
    await vi.advanceTimersByTimeAsync(IMAGE_SENDING_NOTE_MS);
    expect(slow.out.sending).toEqual([1]);
    slow.pending[0]({ ok: true, paste: "'/a.png' " });
    await flushAll();
    expect(slow.out.sending).toEqual([1, 0]);
  });

  it("pastes one at a time in order when live", async () => {
    const { out, pending, pictures } = rig();
    pictures.send([shot()]);
    pictures.send([shot()]);
    await flushAll();
    expect(pending, "the second waits for the first").toHaveLength(1);
    pending[0]({ ok: true, paste: "one " });
    await flushAll();
    expect(pending).toHaveLength(2);
    pending[1]({ ok: true, paste: "two " });
    await flushAll();
    expect(out.pasted).toEqual(["one ", "two "]);
    expect(out.notices).toEqual([]);
  });

  it("says the image was not pasted when the view is not live, and a refusal in its own words", async () => {
    const { out, pending, pictures } = rig({ live: false });
    pictures.send([shot()]);
    await flushAll();
    pending[0]({ ok: true, paste: "x " });
    await flushAll();
    expect(out.pasted).toEqual([]);
    expect(out.notices).toEqual(["NOT PASTED"]);
    pictures.send([shot()]);
    await flushAll();
    pending[1]({ ok: false, code: "unreachable", message: "The device could not be reached." });
    await flushAll();
    expect(out.notices[1]).toBe("The device could not be reached.");
    pictures.unreadable();
    expect(out.notices[2]).toBe("To paste into a session on studio, press ⌘V.");
  });

  it("called off, pastes nothing and says nothing after", async () => {
    const { abort, out, pending, pictures } = rig();
    pictures.send([shot()]);
    await vi.advanceTimersByTimeAsync(IMAGE_SENDING_NOTE_MS);
    abort.abort();
    pending[0]({ ok: true, paste: "x " });
    await flushAll();
    expect(out.pasted).toEqual([]);
    expect(out.notices).toEqual([]);
    pictures.send([shot()]);
    pictures.unreadable();
    await flushAll();
    expect(pending).toHaveLength(1);
    expect(out.notices).toEqual([]);
  });
});
