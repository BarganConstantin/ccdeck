// Ctrl+V on a Mac keyboard (ctrl-v-paste.ts): the text goes up at once, and a
// clipboard with no text, or one the page may not read, still gives the
// program ^V, so a screenshot reaches Claude Code as it did.
import { describe, expect, it, vi } from "vitest";
import { pasteOnCtrlV, readClipboardHere, type ClipboardRead, type CtrlVElsewhere } from "../ctrl-v-paste";

function deps(o: { desktop?: boolean | Error; read?: ClipboardRead | null | Error } = {}) {
  const sendText = vi.fn();
  const sendCtrlV = vi.fn();
  const desktopPaste = vi.fn(() => (o.desktop instanceof Error ? Promise.reject(o.desktop) : Promise.resolve(o.desktop ?? false)));
  const readClipboard = vi.fn(() => (o.read instanceof Error ? Promise.reject(o.read) : Promise.resolve(o.read === undefined ? null : o.read)));
  return { sendText, sendCtrlV, desktopPaste, readClipboard };
}

describe("pasteOnCtrlV", () => {
  it("leaves it to the desktop app when the app pasted: its paste reaches the pane's own listener", async () => {
    const d = deps({ desktop: true, read: { text: "never read", image: false } });
    expect(await pasteOnCtrlV(d)).toBe("desktop");
    expect(d.readClipboard, "the clipboard is not read twice").not.toHaveBeenCalled();
    expect(d.sendText).not.toHaveBeenCalled();
    expect(d.sendCtrlV).not.toHaveBeenCalled();
  });

  it("sends the clipboard's text up whole, at once", async () => {
    const d = deps({ read: { text: "git status\nls -la", image: false } });
    expect(await pasteOnCtrlV(d)).toBe("text");
    expect(d.sendText).toHaveBeenCalledWith("git status\nls -la");
    expect(d.sendCtrlV).not.toHaveBeenCalled();
  });

  it("sends the text where the clipboard holds a picture too, as the browser's paste does", async () => {
    const d = deps({ read: { text: "caption", image: true } });
    expect(await pasteOnCtrlV(d)).toBe("text");
    expect(d.sendText).toHaveBeenCalledWith("caption");
  });

  it("gives the program ^V for a picture alone, so it reads the picture itself", async () => {
    const d = deps({ read: { text: "", image: true } });
    expect(await pasteOnCtrlV(d)).toBe("key");
    expect(d.sendCtrlV).toHaveBeenCalledTimes(1);
    expect(d.sendText).not.toHaveBeenCalled();
  });

  it("gives the program ^V where the page may not read the clipboard, as before", async () => {
    for (const read of [null, new Error("NotAllowedError")]) {
      const d = deps({ read });
      expect(await pasteOnCtrlV(d)).toBe("key");
      expect(d.sendCtrlV).toHaveBeenCalledTimes(1);
    }
  });

  it("sends nothing for an empty clipboard, as Cmd+V does", async () => {
    const d = deps({ read: { text: "", image: false } });
    expect(await pasteOnCtrlV(d)).toBe("none");
    expect(d.sendText).not.toHaveBeenCalled();
    expect(d.sendCtrlV).not.toHaveBeenCalled();
  });

  it("reads the clipboard itself when the app refused or failed", async () => {
    const d = deps({ desktop: new Error("old app"), read: { text: "x", image: false } });
    expect(await pasteOnCtrlV(d)).toBe("text");
  });
});

// A session on another device (remote-image.ts): its program reads that
// machine's clipboard, so ^V would never reach the picture here. The picture
// is read and sent there; a clipboard the page may not read is said.
describe("pasteOnCtrlV for a pane whose session runs on another device", () => {
  const remote = (o: Parameters<typeof deps>[0] = {}) => {
    const elsewhere: CtrlVElsewhere = { sendImages: vi.fn(), unreadable: vi.fn() };
    return { ...deps(o), elsewhere };
  };
  const SHOT = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });

  it("sends the picture to the device, never ^V", async () => {
    const d = remote({ read: { text: "", image: true, images: [SHOT] } });
    expect(await pasteOnCtrlV(d)).toBe("image");
    expect(d.elsewhere.sendImages).toHaveBeenCalledWith([SHOT]);
    expect(d.sendCtrlV).not.toHaveBeenCalled();
    expect(d.sendText).not.toHaveBeenCalled();
  });

  it("says the clipboard could not be read, and sends the program nothing", async () => {
    for (const read of [null, new Error("NotAllowedError")]) {
      const d = remote({ read });
      expect(await pasteOnCtrlV(d)).toBe("unreadable");
      expect(d.elsewhere.unreadable).toHaveBeenCalledTimes(1);
      expect(d.sendCtrlV, "^V would make the program read the other machine's clipboard").not.toHaveBeenCalled();
    }
  });

  it("still sends text up whole, and nothing for an empty clipboard", async () => {
    const text = remote({ read: { text: "ls -la", image: true, images: [] } });
    expect(await pasteOnCtrlV(text)).toBe("text");
    expect(text.sendText).toHaveBeenCalledWith("ls -la");
    expect(text.elsewhere.sendImages).not.toHaveBeenCalled();
    const empty = remote({ read: { text: "", image: false } });
    expect(await pasteOnCtrlV(empty)).toBe("none");
    expect(empty.sendCtrlV).not.toHaveBeenCalled();
    expect(empty.elsewhere.sendImages).not.toHaveBeenCalled();
  });

  it("leaves it to the desktop app when the app pasted: its paste event sends the picture", async () => {
    const d = remote({ desktop: true });
    expect(await pasteOnCtrlV(d)).toBe("desktop");
    expect(d.readClipboard).not.toHaveBeenCalled();
    expect(d.elsewhere.unreadable).not.toHaveBeenCalled();
  });
});

/** A navigator with the parts readClipboardHere uses. */
function nav(o: { state?: PermissionState | Error; items?: { types: string[]; text?: string }[]; read?: boolean; query?: boolean } = {}): Navigator {
  const items = (o.items ?? []).map(i => ({
    types: i.types,
    getType: vi.fn(async (type: string) => (type.startsWith("image/") ? new Blob(["png"], { type }) : { text: async () => i.text ?? "" })),
  }));
  return {
    clipboard: o.read === false ? {} : { read: vi.fn(async () => items) },
    permissions: o.query === false ? {} : {
      query: vi.fn(async () => { if (o.state instanceof Error) throw o.state; return { state: o.state ?? "granted" }; }),
    },
  } as unknown as Navigator;
}

describe("readClipboardHere", () => {
  it("reads the text and says whether a picture is there", async () => {
    expect(await readClipboardHere(nav({ items: [{ types: ["text/plain", "text/html"], text: "hello" }] }))).toEqual({ text: "hello", image: false });
    expect(await readClipboardHere(nav({ items: [{ types: ["image/png"] }] }))).toEqual({ text: "", image: true });
    expect(await readClipboardHere(nav({ state: "prompt", items: [{ types: ["text/plain"], text: "a" }, { types: ["image/png"] }] })))
      .toEqual({ text: "a", image: true });
  });

  it("reads the picture itself only when asked, and only with no text to paste", async () => {
    const shot = await readClipboardHere(nav({ items: [{ types: ["image/png"] }] }), { images: true });
    expect(shot?.text).toBe("");
    expect(shot?.images).toHaveLength(1);
    expect(shot?.images?.[0].type).toBe("image/png");
    expect(await readClipboardHere(nav({ items: [{ types: ["image/png"] }] })), "a local pane never asks for the bytes").toEqual({ text: "", image: true });
    expect(await readClipboardHere(nav({ items: [{ types: ["text/plain"], text: "a" }, { types: ["image/png"] }] }), { images: true }), "the text wins")
      .toEqual({ text: "a", image: true });
  });

  it("is null where reading is not a standing permission: Safari and Firefox, or denied", async () => {
    expect(await readClipboardHere(nav({ query: false })), "no permissions query").toBeNull();
    expect(await readClipboardHere(nav({ state: new TypeError("clipboard-read is not a permission name") })), "Firefox").toBeNull();
    expect(await readClipboardHere(nav({ read: false })), "no clipboard.read").toBeNull();
    expect(await readClipboardHere(nav({ state: "denied", items: [{ types: ["text/plain"], text: "secret" }] }))).toBeNull();
    expect(await readClipboardHere(undefined)).toBeNull();
  });
});
