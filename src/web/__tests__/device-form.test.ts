// The Devices dialog's one address field and the sentence each failed answer
// is worded with.
import { describe, expect, it } from "vitest";
import { draftFromFields, keyChangeOf, knownHostsRemoveCommand, parseAddress, replyErrorKey, splitPasted, targetLabel } from "../device-form";

describe("the command that removes a changed host key", () => {
  it("names the host entry and the file", () => {
    expect(knownHostsRemoveCommand({ hostEntry: "[127.0.0.1]:4476", file: "/home/u/.ssh/known_hosts" }))
      .toBe("ssh-keygen -R '[127.0.0.1]:4476' -f '/home/u/.ssh/known_hosts'");
  });
  it("leaves -f out without a file, and says nothing without a host entry", () => {
    expect(knownHostsRemoveCommand({ hostEntry: "studio.lan" })).toBe("ssh-keygen -R 'studio.lan'");
    expect(knownHostsRemoveCommand({ hostEntry: "studio.lan", file: null })).toBe("ssh-keygen -R 'studio.lan'");
    expect(knownHostsRemoveCommand({ file: "/home/u/.ssh/known_hosts" })).toBeNull();
    expect(knownHostsRemoveCommand({ hostEntry: null, file: "/x" })).toBeNull();
  });
  it("quotes a path with a space and a single quote", () => {
    expect(knownHostsRemoveCommand({ hostEntry: "h", file: "/home/o'neil/my files/known_hosts" }))
      .toBe("ssh-keygen -R 'h' -f '/home/o'\\''neil/my files/known_hosts'");
  });
  it("reads what the dialog shows from a changed-key reply, and nothing from another reply", () => {
    expect(keyChangeOf({ ok: false, type: "host_key_changed", fingerprint: "SHA256:y", knownHosts: { file: "/k", line: 3 }, hostEntry: "h" }))
      .toEqual({ fingerprint: "SHA256:y", knownHosts: { file: "/k", line: 3 }, command: "ssh-keygen -R 'h' -f '/k'" });
    expect(keyChangeOf({ ok: false, type: "host_key_changed", fingerprint: null, knownHosts: null, hostEntry: null })).toBeNull();
    expect(keyChangeOf({ ok: false, type: "host_key_changed" })).toBeNull();
    expect(keyChangeOf({ ok: false, type: "auth_failed", fingerprint: "SHA256:y" })).toBeNull();
  });
});

describe("the address a person types", () => {
  it("reads a word as an alias from their ssh config", () => {
    expect(parseAddress(" studio ")).toEqual({ alias: "studio" });
    expect(parseAddress("ssh studio")).toEqual({ alias: "studio" });
    expect(parseAddress("box.home.lan")).toEqual({ alias: "box.home.lan" });
  });
  it("reads user@host, with a port after it or a bracketed IPv6 address", () => {
    expect(parseAddress("ana@10.0.0.5")).toEqual({ host: "10.0.0.5", user: "ana" });
    expect(parseAddress("ana@mac.home:2222")).toEqual({ host: "mac.home", user: "ana", port: 2222 });
    expect(parseAddress("ana@[fe80::1]:22")).toEqual({ host: "fe80::1", user: "ana", port: 22 });
    expect(parseAddress("ana@[fe80::1]")).toEqual({ host: "fe80::1", user: "ana" });
  });
  it("names nothing for an empty field, spaces, a port out of range or half an address", () => {
    for (const text of ["", "   ", "two words", "ana@", "@host", "ana@host:0", "ana@host:70000", "host:22", "ana@a:b:c"]) {
      expect(parseAddress(text), text).toBeNull();
    }
  });
});

describe("an e-mail address as the user", () => {
  it("splits at the last @, so name@outlook.com@host is one e-mail user and a host", () => {
    expect(parseAddress("name@outlook.com@192.168.1.50")).toEqual({ host: "192.168.1.50", user: "name@outlook.com" });
    expect(parseAddress("name@outlook.com@box.lan:2222")).toEqual({ host: "box.lan", user: "name@outlook.com", port: 2222 });
    expect(parseAddress("name@outlook.com@[fe80::1]:22")).toEqual({ host: "fe80::1", user: "name@outlook.com", port: 22 });
  });
});

describe("pasting an address into the User, Host and Port fields", () => {
  it("splits user@host:port pasted into Host, whatever the user holds", () => {
    expect(splitPasted("bob@host.example:2200", "host")).toEqual({ user: "bob", host: "host.example", port: "2200" });
    expect(splitPasted("name@outlook.com@host.example", "host")).toEqual({ user: "name@outlook.com", host: "host.example", port: "" });
    expect(splitPasted("ssh ana@[fe80::1]:22", "host")).toEqual({ user: "ana", host: "fe80::1", port: "22" });
    expect(splitPasted("bob@host.example", "host")).toEqual({ user: "bob", host: "host.example", port: "" });
  });
  it("leaves a plain host, and a half address, alone", () => {
    for (const text of ["192.168.1.50", "host.example", "bob@", "@host", "a@host:0"]) expect(splitPasted(text, "host"), text).toBeNull();
  });
  it("keeps an e-mail pasted into User as the user, and splits only what cannot be one", () => {
    expect(splitPasted("name@outlook.com", "user")).toBeNull();
    expect(splitPasted("name@outlook.com@host.example", "user")).toEqual({ user: "name@outlook.com", host: "host.example", port: "" });
    expect(splitPasted("bob@host.example:2200", "user")).toEqual({ user: "bob", host: "host.example", port: "2200" });
    expect(splitPasted("bob@[::1]", "user")).toEqual({ user: "bob", host: "::1", port: "" });
  });
  it("builds the draft the server takes: host, user and an optional port", () => {
    expect(draftFromFields({ user: "name@outlook.com", host: "192.168.1.50", port: "2222" }))
      .toEqual({ host: "192.168.1.50", user: "name@outlook.com", port: 2222 });
    expect(draftFromFields({ user: " ana ", host: " mac.home ", port: "" })).toEqual({ host: "mac.home", user: "ana" });
    expect(draftFromFields({ user: "", host: "bob@host.example:2200", port: "" })).toEqual({ host: "host.example", user: "bob", port: 2200 });
    expect(draftFromFields({ user: "ana", host: "mac.home:2222", port: "" })).toEqual({ host: "mac.home", user: "ana", port: 2222 });
    expect(draftFromFields({ user: "ana", host: "fe80::1", port: "22" })).toEqual({ host: "fe80::1", user: "ana", port: 22 });
    for (const f of [
      { user: "", host: "mac.home", port: "" }, { user: "ana", host: "", port: "" },
      { user: "ana", host: "mac.home", port: "0" }, { user: "ana", host: "mac.home", port: "70000" },
      { user: "ana", host: "mac.home", port: "22x" }, { user: "a b", host: "mac.home", port: "" },
    ]) expect(draftFromFields(f), JSON.stringify(f)).toBeNull();
  });
});

describe("the sentence for a failed answer", () => {
  it("says install or start when ccdeck is missing on the device", () => {
    expect(replyErrorKey({ type: "no_remote_ccdeck", detail: "not_installed" })).toBe("board.devices.notInstalled");
    expect(replyErrorKey({ type: "no_remote_ccdeck", detail: "not_running" })).toBe("board.devices.notRunning");
    expect(replyErrorKey({ type: "no_remote_ccdeck" })).toBe("board.devices.remote");
    expect(replyErrorKey({ type: "failed", detail: "known_hosts_denied" })).toBe("board.devices.knownHostsDenied");
  });
  it("tells a server that asks for more than a password apart from a wrong password", () => {
    expect(replyErrorKey({ type: "password_more_needed" })).toBe("board.devices.passwordMoreNeeded");
    expect(replyErrorKey({ type: "password_rejected" })).toBe("board.devices.passwordRejected");
  });
  it("prefers the route's error to the test's type, and falls back to a plain failure", () => {
    expect(replyErrorKey({ error: "duplicate", type: "unreachable" })).toBe("board.devices.duplicate");
    expect(replyErrorKey({ error: "full" })).toBe("board.devices.full");
    expect(replyErrorKey({ type: "unreachable" })).toBe("board.devices.unreachable");
    expect(replyErrorKey({})).toBe("board.devices.failed");
  });
});

describe("the words for a key that could not be added", () => {
  it("tells a link or odd file from a file that could not be written", () => {
    expect(replyErrorKey({ type: "key_install_failed", reason: "not_plain_file" })).toBe("board.devices.keyNotPlainFile");
    expect(replyErrorKey({ type: "key_install_failed", reason: "write_failed" })).toBe("board.devices.keyWriteFailed");
    expect(replyErrorKey({ type: "key_install_failed" })).toBe("board.devices.keyWriteFailed");
  });
  it("tells a refused key that was taken out from one that is still there", () => {
    expect(replyErrorKey({ type: "key_verify_failed", removed: true })).toBe("board.devices.keyRefusedRemoved");
    expect(replyErrorKey({ type: "key_verify_failed", removed: false })).toBe("board.devices.keyRefusedKept");
    expect(replyErrorKey({ type: "key_verify_failed" })).toBe("board.devices.keyRefusedKept");
  });
});

describe("the words for an Install or a Start that did not bring a device up", () => {
  it("names what is missing there, and sends the rest to a terminal", () => {
    expect(replyErrorKey({ ok: false, type: "install_failed", detail: "npm_missing" })).toBe("board.devices.npmMissing");
    expect(replyErrorKey({ ok: false, type: "install_failed", detail: "node_too_old" })).toBe("board.devices.nodeTooOld");
    expect(replyErrorKey({ ok: false, type: "install_failed", detail: "no_permission" })).toBe("board.devices.npmDenied");
    expect(replyErrorKey({ ok: false, type: "install_failed", detail: "npm_failed" })).toBe("board.devices.installFailed");
    expect(replyErrorKey({ ok: false, type: "install_failed", detail: "timeout" })).toBe("board.devices.installFailed");
    expect(replyErrorKey({ ok: false, type: "start_failed", detail: "exited" })).toBe("board.devices.startFailed");
  });
});

describe("what a Windows computer is told when the password step is not there (CCD-13)", () => {
  it("words auth_failed with keyNeeded, and password_unsupported, as the way to make a key by hand", () => {
    expect(replyErrorKey({ ok: false, type: "auth_failed", keyNeeded: true })).toBe("board.devices.windowsKeyNeeded");
    expect(replyErrorKey({ ok: false, type: "password_unsupported" })).toBe("board.devices.windowsKeyNeeded");
  });
  it("leaves every other auth_failed, and the other password answers, as they were", () => {
    expect(replyErrorKey({ ok: false, type: "auth_failed" })).toBe("board.devices.auth");
    expect(replyErrorKey({ ok: false, type: "password_unavailable" })).toBe("board.devices.passwordUnavailable");
    expect(replyErrorKey({ ok: false, type: "password_busy" })).toBe("board.devices.passwordUnavailable");
  });
});

describe("the target a key or fingerprint step is for", () => {
  it("is user@host, with :port when one is set", () => {
    expect(targetLabel({ host: "10.0.0.5", user: "ana" })).toBe("ana@10.0.0.5");
    expect(targetLabel({ host: "mac.home", user: "ana", port: 2222 })).toBe("ana@mac.home:2222");
  });
  it("is the host alone when there is no user, and an alias or name when there is no host", () => {
    expect(targetLabel({ host: "10.0.0.5" })).toBe("10.0.0.5");
    expect(targetLabel({ host: "10.0.0.5", port: 2200 })).toBe("10.0.0.5:2200");
    expect(targetLabel({ alias: "studio" })).toBe("studio");
    expect(targetLabel({ name: "Studio Mac" })).toBe("Studio Mac");
    expect(targetLabel({})).toBe("");
  });
});
