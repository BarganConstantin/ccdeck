// The Host aliases offered when adding a device: the concrete names of the
// user's own ssh configuration, through Include, and nothing else from it.
import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmTempDir } from "./rm-temp-dir";
// @ts-expect-error — plain .mjs server module, no types
import { parseHostLines, sshConfigHosts } from "../../server/device-ssh-hosts.mjs";

const ROOT = mkdtempSync(join(tmpdir(), "ccdeck-ssh-hosts-"));
afterAll(() => rmTempDir(ROOT));

describe("the ssh config's hosts", () => {
  it("keeps concrete names only, each in the shape a device record takes", () => {
    const { hosts, includes } = parseHostLines([
      "# comment",
      "Host studio nas *.corp !bastion",
      "  HostName 10.0.0.2",
      "host=\"quoted-box\"",
      "Host -oProxyCommand=evil web?",
      "Match host x",
      "Include config.d/*",
    ].join("\n"));
    expect(hosts).toEqual(["studio", "nas", "quoted-box"]);
    expect(includes).toEqual(["config.d/*"]);
  });

  it("follows Include, relative and with a pattern, each name once, and survives what it cannot read", async () => {
    const home = join(ROOT, "home");
    mkdirSync(join(home, ".ssh", "config.d"), { recursive: true });
    writeFileSync(join(home, ".ssh", "config"), "Include config.d/*\nInclude ~/missing\nHost studio\n  User ana\nHost *\n  ServerAliveInterval 30\n");
    writeFileSync(join(home, ".ssh", "config.d", "work"), "Host build-box studio\n");
    writeFileSync(join(home, ".ssh", "config.d", "home"), "Host nas\nInclude ../config\n");
    expect(await sshConfigHosts({ home })).toEqual(["studio", "nas", "build-box"]);
    expect(await sshConfigHosts({ home: join(ROOT, "nobody") })).toEqual([]);
  });
});
