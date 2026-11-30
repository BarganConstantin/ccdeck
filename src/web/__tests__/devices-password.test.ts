import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { INSTALL_DEVICE_KEY, runDevicePassword, validDevicePassword } from "../../server/device-password.mjs";

const device = { host: "example.test", user: "ana", port: 22 };
const secret = "sample password for the test only";
const fake = `
  const { spawnSync } = require('node:child_process');
  const { readFileSync } = require('node:fs');
  const args = process.argv.slice(1);
  if (args.includes('-G')) {
    console.log('hostname example.test\\nuser ana');
    process.exit(0);
  }
  const env = process.env;
  const call = text => spawnSync(env.SSH_ASKPASS, [text], { encoding: 'utf8' });
  const unexpected = call('Enter passphrase for key:');
  const expected = call("ana@example.test's password: ");
  const second = call("ana@example.test's password: ");
  const input = readFileSync(0, 'utf8');
  const leaked = [...Object.values(env), ...args, input].some(v => v.includes(expected.stdout.trimEnd()));
  console.log(JSON.stringify({
    unexpected: unexpected.status, expected: expected.status, second: second.status,
    accepted: expected.stdout === 'sample password for the test only\\n',
    leaked, input, args, socket: env.CCDECK_ASKPASS_SOCKET, helper: env.SSH_ASKPASS,
  }));
`;

describe("password exchange for Devices", () => {
  it("rejects empty and multiline passwords while retaining whitespace", () => {
    expect(validDevicePassword(" password ")).toBe(true);
    for (const password of ["", "hello\nworld", "a\rb", "a\0b", "é".repeat(513)]) {
      expect(validDevicePassword(password)).toBe(false);
    }
  });

  it("delivers the password only to the matching prompt, once", async () => {
    const exchange = await runDevicePassword(device, secret, {
      command: "exit", input: "public input", bin: process.execPath, prefix: ["-e", fake, "--"],
    });
    if (process.platform === "win32") {
      expect(exchange.type).toBe("password_unsupported");
      return;
    }
    expect(exchange.type).toBe("attempted");
    const answer = JSON.parse(exchange.result!.stdout);
    expect(answer).toMatchObject({
      unexpected: 1, expected: 0, second: 1, accepted: true, leaked: false, input: "public input",
    });
    expect(answer.args).toEqual(expect.arrayContaining([
      "BatchMode=no", "PreferredAuthentications=password", "NumberOfPasswordPrompts=1", "StrictHostKeyChecking=yes", "ControlPath=none",
    ]));
    expect(answer.args).not.toContain("BatchMode=yes");
    const optionValues = answer.args.flatMap((arg: string, index: number) => arg === "-o" ? [answer.args[index + 1]] : []);
    expect(optionValues.filter((value: string) => !/^[A-Za-z][A-Za-z0-9]*=.+$/.test(value))).toEqual([]);
    expect(existsSync(answer.helper)).toBe(false);
    expect(existsSync(answer.socket)).toBe(false);
  });

  it("answers the prompt OpenSSH words with a host key alias, and only that one", async () => {
    if (process.platform === "win32") return;
    const aliased = fake
      .replace("hostname example.test\\nuser ana", "hostname example.test\\nuser ana\\nhostkeyalias box-alias")
      .replaceAll("ana@example.test's password: ", "ana@box-alias's password: ");
    expect(aliased).toContain("hostkeyalias box-alias");
    const exchange = await runDevicePassword(device, secret, {
      command: "exit", input: "public input", bin: process.execPath, prefix: ["-e", aliased, "--"],
    });
    expect(exchange.type).toBe("attempted");
    expect(JSON.parse(exchange.result!.stdout)).toMatchObject({ unexpected: 1, expected: 0, second: 1, accepted: true });
  });

  it("preserves existing authorized keys and installs the same key only once", async () => {
    if (process.platform === "win32") return;
    const home = await mkdtemp(join(tmpdir(), "ccdeck-enroll-test-"));
    try {
      await mkdir(join(home, ".ssh"));
      const file = join(home, ".ssh", "authorized_keys");
      const old = "ssh-ed25519 existing another-client";
      const key = "ssh-ed25519 example ccdeck-device";
      await writeFile(file, old);
      const install = (input: string) => spawnSync("sh", ["-c", INSTALL_DEVICE_KEY], {
        env: { ...process.env, HOME: home }, input: input + "\n",
      });
      expect(install("malformed").status).toBe(64);
      expect(install(key).status).toBe(0);
      expect(install(key).status).toBe(0);
      expect(await readFile(file, "utf8")).toBe(old + "\n" + key + "\n");
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it("keeps proxy destinations on the regular SSH path", async () => {
    const exchange = await runDevicePassword(device, secret, {
      command: "exit", bin: process.execPath,
      prefix: ["-e", "console.log('hostname example.test\\nuser ana\\nproxyjump bastion')", "--"],
    });
    expect(exchange.type).toBe(process.platform === "win32" ? "password_unsupported" : "password_unavailable");
  });
});
