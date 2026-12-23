// A picture for a Claude Code or Codex pane on this machine (pane-images.ts):
// kept by this deck one after another, its path quoted for the shell the deck
// runs its sessions in, and every refusal said in this machine's words.
import { describe, expect, it, vi } from "vitest";
import { paneImageSentence, pasteForPane, picturesOnly } from "../pane-images";

const png = (name = "shot.png", type = "image/png", size = 4) => new File([new Uint8Array(size)], name, { type });
const KEPT = "/home/u/.local/share/ccdeck/chat-images/0123456789abcdef0123456789abcdef.png";
const SPACED = "/home/u/My Data/ccdeck/chat-images/fedcba9876543210fedcba9876543210.png";
const WINDOWS = "C:\\Users\\o'neil\\AppData\\Local\\ccdeck\\Data\\chat-images\\0123456789abcdef0123456789abcdef.png";

describe("pasteForPane", () => {
  it("keeps each picture in turn and pastes the paths POSIX-quoted, joined as a drop of several files", async () => {
    const order: string[] = [];
    const paths = [KEPT, SPACED];
    const save = vi.fn(async (image: Blob) => { order.push((image as File).name); return paths[order.length - 1]; });
    const answer = await pasteForPane([png("a.png"), png("b.png")], { save });
    expect(order).toEqual(["a.png", "b.png"]);
    expect(answer).toEqual({ ok: true, paste: `'${KEPT}' '${SPACED}' ` });
  });

  it("quotes the PowerShell way when the deck runs its sessions on Windows", async () => {
    const answer = await pasteForPane([png()], { windows: true, save: async () => WINDOWS });
    expect(answer).toEqual({ ok: true, paste: `'${WINDOWS.replace("'", "''")}' ` });
  });

  it("hands the signal to every save", async () => {
    const abort = new AbortController();
    const save = vi.fn(async (_image: Blob, options?: { signal?: AbortSignal }) => { expect(options?.signal).toBe(abort.signal); return KEPT; });
    await pasteForPane([png()], { save, signal: abort.signal });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("refuses at once what the deck would not keep, and saves nothing", async () => {
    const save = vi.fn(async () => KEPT);
    expect(await pasteForPane([png("notes.pdf", "application/pdf")], { save })).toEqual({
      ok: false, code: "not-image", message: "Only PNG, JPEG, GIF and WebP images can be pasted into a session.",
    });
    expect(await pasteForPane([png("big.png", "image/png", 20 * 1024 * 1024 + 1)], { save })).toEqual({
      ok: false, code: "too-large", message: "That image is over 20 MB, too big to paste. Nothing was pasted.",
    });
    expect(await pasteForPane(Array.from({ length: 11 }, (_, i) => png(`${i}.png`)), { save })).toEqual({
      ok: false, code: "count", message: "Up to 10 images can be pasted at once.",
    });
    expect(await pasteForPane([], { save })).toMatchObject({ ok: false, code: "not-image" });
    expect(save).not.toHaveBeenCalled();
  });

  it("stops at the first picture the deck did not keep, and pastes nothing", async () => {
    const save = vi.fn().mockResolvedValueOnce(KEPT).mockResolvedValueOnce(null);
    expect(await pasteForPane([png("a.png"), png("b.png"), png("c.png")], { save })).toEqual({
      ok: false, code: "failed", message: "The image couldn’t be saved for the session. Try again.",
    });
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("a save that throws is a failure, never a throw", async () => {
    const answer = await pasteForPane([png()], { save: async () => { throw new Error("boom"); } });
    expect(answer).toMatchObject({ ok: false, code: "failed" });
  });

  it("an abort mid-way answers aborted and saves no more", async () => {
    const abort = new AbortController();
    const save = vi.fn(async () => { abort.abort(); return KEPT; });
    const answer = await pasteForPane([png("a.png"), png("b.png")], { save, signal: abort.signal });
    expect(answer).toMatchObject({ ok: false, code: "aborted" });
    expect(save).toHaveBeenCalledTimes(1);
  });
});

describe("picturesOnly", () => {
  it("is true for one picture or more the deck keeps, and nothing else", () => {
    expect(picturesOnly([png(), png("b.jpg", "image/jpeg"), png("c.gif", "image/gif"), png("d.webp", "image/webp")])).toBe(true);
    expect(picturesOnly([])).toBe(false);
    expect(picturesOnly([png(), png("notes.pdf", "application/pdf")])).toBe(false);
    expect(picturesOnly([png("scan.tiff", "image/tiff")]), "a kind the deck does not keep goes the terminal's way").toBe(false);
  });
});

describe("paneImageSentence", () => {
  it("says an unknown code as the generic failure", () => {
    expect(paneImageSentence("whatever")).toBe("The image couldn’t be saved for the session. Try again.");
  });
});
