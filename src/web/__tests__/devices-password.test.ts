import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  INSTALL_DEVICE_KEY, REMOVE_DEVICE_KEY, answerPrompt, passwordLoginReady, passwordPrompt, runDevicePassword,
  sshSupportsPasswordHelper, validDevicePassword,
} from "../../server/device-password.mjs";
import { runSsh } from "../../server/device-ssh.mjs";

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
    if (process.platform === "win32") return; // this stand-in runs the shell-file helper
    expect(exchange.type).toBe("attempted");
    const answer = JSON.parse(exchange.result!.stdout);
    expect(answer).toMatchObject({
      unexpected: 1, expected: 0, second: 1, accepted: true, leaked: false, input: "public input",
    });
    expect(answer.args).toEqual(expect.arrayContaining([
      "BatchMode=no", "PreferredAuthentications=password,keyboard-interactive", "KbdInteractiveAuthentication=yes",
      "NumberOfPasswordPrompts=1", "StrictHostKeyChecking=yes", "ControlPath=none",
    ]));
    expect(answer.args).not.toContain("BatchMode=yes");
    const optionValues = answer.args.flatMap((arg: string, index: number) => arg === "-o" ? [answer.args[index + 1]] : []);
    expect(optionValues.filter((value: string) => !/^[A-Za-z][A-Za-z0-9]*=.+$/.test(value))).toEqual([]);
    expect(existsSync(answer.helper)).toBe(false);
    expect(existsSync(answer.socket)).toBe(false);
  });

  // CCD-21: the Windows gate (OpenSSH older than 8.4) lives in device-link, which
  // tests it in devices-link.test.ts. Here: the version check and the Windows
  // chain itself. Platforms are named, never faked on the process, so all of
  // this runs on every OS.
  it("reads OpenSSH 8.4 or later from the text of ssh -V", () => {
    const ok = (text: string) => sshSupportsPasswordHelper(text);
    expect(ok("OpenSSH_for_Windows_9.5p2, LibreSSL 3.8.2")).toBe(true);
    expect(ok("OpenSSH_for_Windows_8.1p1, LibreSSL 3.0.2")).toBe(false);
    expect(ok("OpenSSH_8.4p1 Ubuntu-6, OpenSSL 1.1.1")).toBe(true);
    expect(ok("OpenSSH_8.3p1")).toBe(false);
    expect(ok("OpenSSH_10.0p2")).toBe(true);
    expect(ok("OpenSSH_9.0p1")).toBe(true);
    expect(ok("")).toBe(false);
    expect(ok("not ssh at all 9.9")).toBe(false);
    expect(ok(undefined as unknown as string)).toBe(false);
  });

  it("asks ssh for its version only on Windows", async () => {
    const version = (text: string) => ({ bin: process.execPath, prefix: ["-e", `console.error(${JSON.stringify(text)})`, "--"] });
    let spawned = 0;
    const spawnImpl = () => { spawned++; throw new Error("must not start"); };
    for (const platform of ["linux", "darwin"] as const) {
      expect(await passwordLoginReady({ platform, spawnImpl })).toBe(true);
    }
    expect(spawned).toBe(0);
    expect(await passwordLoginReady({ platform: "win32", ...version("OpenSSH_for_Windows_9.5p2, LibreSSL 3.8.2") })).toBe(true);
    expect(await passwordLoginReady({ platform: "win32", ...version("OpenSSH_for_Windows_8.1p1, LibreSSL 3.0.2") })).toBe(false);
    expect(await passwordLoginReady({ platform: "win32", bin: process.execPath, prefix: ["-e", "process.exit(3)", "--"] })).toBe(false);
    expect(await passwordLoginReady({ platform: "win32", spawnImpl })).toBe(false);
  });

  const preloadFile = fileURLToPath(new URL("../../server/device-askpass-preload.cjs", import.meta.url));
  const quoted = (file: string) => `--require "${file.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

  it("the Windows preload hands the prompt on byte for byte and never loads it as a script", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ccdeck-preload-test-"));
    try {
      const script = join(dir, "print.mjs");
      await writeFile(script, "process.stdout.write(JSON.stringify(process.argv[2]));\n");
      // No / or \ : path.resolve would rewrite those in the argument Node sees.
      const hostile = `(dev@127.0.0.1) it's "x" & echo INJECTED & %PATH% ^ y:z`;
      const env = { PATH: process.env.PATH ?? "", ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
      const run = spawnSync(process.execPath, [hostile], {
        cwd: dir, encoding: "utf8",
        env: { ...env, NODE_OPTIONS: quoted(preloadFile), CCDECK_ASKPASS_SCRIPT: script },
      });
      expect(run.stdout).toBe(JSON.stringify(hostile));
      expect(run.status).toBe(0);
      const none = spawnSync(process.execPath, [hostile], { cwd: dir, encoding: "utf8", env: { ...env, NODE_OPTIONS: quoted(preloadFile) } });
      expect(none.status).toBe(1);
      expect(none.stdout).toBe("");
      // Another node that inherits the variable from ssh (a script with
      // arguments, or -e) runs as it is: the preload only acts on one argument.
      const other = join(dir, "other.mjs");
      await writeFile(other, "process.stdout.write('own:' + process.argv.slice(2).join(','));\n");
      const passed = spawnSync(process.execPath, [other, "a", "b"], {
        cwd: dir, encoding: "utf8", env: { ...env, NODE_OPTIONS: quoted(preloadFile), CCDECK_ASKPASS_SCRIPT: script },
      });
      expect(passed.stdout).toBe("own:a,b");
      expect(passed.status).toBe(0);
      const evaluated = spawnSync(process.execPath, ["-e", "process.stdout.write('e')"], {
        cwd: dir, encoding: "utf8", env: { ...env, NODE_OPTIONS: quoted(preloadFile), CCDECK_ASKPASS_SCRIPT: script },
      });
      expect(evaluated.stdout).toBe("e");
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("carries a password through a Windows-style attempt: preload, askpass script, pipe, answerPrompt", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ccdeck-winchain-test-"));
    try {
      // On Windows a server listens only on a \\.\pipe\ name; elsewhere a unix socket
      // in the test folder stands in for it.
      const pipe = process.platform === "win32"
        ? `\\\\.\\pipe\\ccdeck-askpass-test-${randomUUID()}`
        : join(dir, "p");
      // The stand-in ssh is itself node, so the NODE_OPTIONS meant for the askpass
      // helper is held back from it and put back only when it calls SSH_ASKPASS.
      const spawnImpl = (bin: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => {
        const { NODE_OPTIONS, ...rest } = opts.env;
        return spawn(bin, args, { ...opts, env: { ...rest, HELD_NODE_OPTIONS: NODE_OPTIONS } } as never);
      };
      const winFake = `
        const { spawnSync } = require('node:child_process');
        if (process.argv.includes('-G')) { console.log('hostname example.test\\nuser ana'); process.exit(0); }
        const env = process.env;
        const got = spawnSync(env.SSH_ASKPASS, ["ana@example.test's password: "], {
          env: { ...env, NODE_OPTIONS: env.HELD_NODE_OPTIONS }, encoding: 'utf8',
        });
        console.log(JSON.stringify({
          electron: env.ELECTRON_RUN_AS_NODE, askpass: env.SSH_ASKPASS, held: env.HELD_NODE_OPTIONS,
          script: env.CCDECK_ASKPASS_SCRIPT, socket: env.CCDECK_ASKPASS_SOCKET, require: env.SSH_ASKPASS_REQUIRE,
          status: got.status, match: got.stdout === 'sample password for the test only\\n',
        }));
      `;
      const exchange = await runDevicePassword(device, secret, {
        command: "exit", platform: "win32", pipeName: () => pipe, spawnImpl: spawnImpl as never,
        bin: process.execPath, prefix: ["-e", winFake, "--"],
      });
      expect(exchange.type).toBe("attempted");
      const seen = JSON.parse(exchange.result!.stdout);
      expect(seen).toMatchObject({
        electron: "1", askpass: process.execPath, socket: pipe, require: "force", status: 0, match: true,
      });
      expect(seen.held).toContain(preloadFile.replace(/\\/g, "\\\\"));
      expect(seen.script).toMatch(/device-askpass\.mjs$/);
      // No shell file and no private folder: only the socket's own folder, now empty.
      expect(await readdir(dir)).toEqual([]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("puts the askpass helper's variables in the environment, but never over the three that make it work", async () => {
    const result = await runSsh(["x"], {
      bin: process.execPath,
      prefix: ["-e", "const e = process.env; console.log(JSON.stringify([e.SSH_ASKPASS, e.SSH_ASKPASS_REQUIRE, e.CCDECK_ASKPASS_SOCKET, e.EXTRA]))", "--"],
      askpass: {
        helper: "H", socketPath: "S",
        env: { EXTRA: "1", SSH_ASKPASS: "evil", SSH_ASKPASS_REQUIRE: "never", CCDECK_ASKPASS_SOCKET: "evil" },
      },
    });
    expect(JSON.parse(result.stdout)).toEqual(["H", "force", "S", "1"]);
  });

  it("words the prompt for an e-mail user, clipping the user at 30 bytes as OpenSSH does", () => {
    expect(passwordPrompt("name@outlook.com", "192.168.1.50")).toBe("name@outlook.com@192.168.1.50's password:");
    const long = "first.middle.last.long-name@corp.example.com";
    expect(long.length).toBeGreaterThan(30);
    expect(passwordPrompt(long, "box.lan")).toBe("first.middle.last.long-name@co@box.lan's password:");
    expect(passwordPrompt("a".repeat(40), "h")).toBe(`${"a".repeat(30)}@h's password:`);
  });

  it("answers the prompt for an e-mail user longer than 30 characters, clipped", async () => {
    if (process.platform === "win32") return;
    const user = "first.middle.last.long-name@corp.example.com";
    const clipped = "first.middle.last.long-name@co";
    const mail = fake
      .replace("hostname example.test\\nuser ana", `hostname example.test\\nuser ${user}`)
      .replaceAll("ana@example.test's password: ", `${clipped}@example.test's password: `);
    expect(mail).toContain(`user ${user}`);
    const exchange = await runDevicePassword({ ...device, user }, secret, {
      command: "exit", input: "public input", bin: process.execPath, prefix: ["-e", mail, "--"],
    });
    expect(exchange.type).toBe("attempted");
    expect(JSON.parse(exchange.result!.stdout)).toMatchObject({ unexpected: 1, expected: 0, second: 1, accepted: true });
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

  // A fake ssh that shows each prompt to askpass in order and reports, per
  // prompt, whether the password came back.
  const scripted = (prompts: string[]) => `
    const { spawnSync } = require('node:child_process');
    if (process.argv.includes('-G')) { console.log('hostname example.test\\nuser ana'); process.exit(0); }
    const got = ${JSON.stringify(prompts)}.map(p => spawnSync(process.env.SSH_ASKPASS, [p], { encoding: 'utf8' }).stdout === 'sample password for the test only\\n');
    console.log(JSON.stringify(got));
  `;
  const run = async (prompts: string[]) => {
    const exchange = await runDevicePassword(device, secret, {
      command: "exit", bin: process.execPath, prefix: ["-e", scripted(prompts), "--"],
    });
    return { got: JSON.parse(exchange.result!.stdout) as boolean[], extra: exchange.extraPrompt };
  };

  it("answers a keyboard-interactive password prompt once, and the bare one", async () => {
    if (process.platform === "win32") return;
    expect(await run(["(ana@example.test) Password: ", "(ana@example.test) Password: "]))
      .toEqual({ got: [true, false], extra: true });
    expect(await run(["Password: "])).toEqual({ got: [true], extra: false });
  });

  it("treats a keyboard-interactive password after the password method as a wrong password", async () => {
    if (process.platform === "win32") return;
    expect(await run(["ana@example.test's password: ", "(ana@example.test) Password: "]))
      .toEqual({ got: [true, false], extra: false });
  });

  it("stops when the server asks for more than the password", async () => {
    if (process.platform === "win32") return;
    expect(await run(["(ana@example.test) Password: ", "(ana@example.test) Verification code: "]))
      .toEqual({ got: [true, false], extra: true });
    expect(await run(["(ana@example.test) Verification code: "])).toEqual({ got: [false], extra: true });
  });

  it("sends nothing to a keyboard-interactive prompt for another user or host", async () => {
    if (process.platform === "win32") return;
    expect((await run(["(bob@example.test) Password: "])).got).toEqual([false]);
    expect((await run(["(ana@other.test) Password: "])).got).toEqual([false]);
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

  it("adds no blank line before the key, whatever the file ends with", async () => {
    if (process.platform === "win32") return;
    const key = "ssh-ed25519 example ccdeck-device";
    const cases: [string, string | null, string][] = [
      ["no file", null, key + "\n"],
      ["empty file", "", key + "\n"],
      ["ends with a newline", "ssh-ed25519 a x\n", "ssh-ed25519 a x\n" + key + "\n"],
      ["no newline at the end", "ssh-ed25519 a x", "ssh-ed25519 a x\n" + key + "\n"],
    ];
    for (const [name, before, after] of cases) {
      const home = await mkdtemp(join(tmpdir(), "ccdeck-enroll-test-"));
      try {
        if (before !== null) {
          await mkdir(join(home, ".ssh"));
          await writeFile(join(home, ".ssh", "authorized_keys"), before);
        }
        const run = spawnSync("sh", ["-c", INSTALL_DEVICE_KEY], { env: { ...process.env, HOME: home }, input: key + "\n" });
        expect(run.status, name).toBe(0);
        expect(await readFile(join(home, ".ssh", "authorized_keys"), "utf8"), name).toBe(after);
      } finally { await rm(home, { recursive: true, force: true }); }
    }
  });

  it("refuses a link or a non-regular file with 65, install and remove alike", async () => {
    if (process.platform === "win32") return;
    const key = "ssh-ed25519 example ccdeck-device";
    for (const script of [INSTALL_DEVICE_KEY, REMOVE_DEVICE_KEY]) {
      const home = await mkdtemp(join(tmpdir(), "ccdeck-enroll-test-"));
      try {
        await mkdir(join(home, ".ssh"));
        await writeFile(join(home, "elsewhere"), key + "\n");
        await symlink(join(home, "elsewhere"), join(home, ".ssh", "authorized_keys"));
        const run = spawnSync("sh", ["-c", script], { env: { ...process.env, HOME: home }, input: key + "\n" });
        expect(run.status).toBe(65);
        expect(await readFile(join(home, "elsewhere"), "utf8")).toBe(key + "\n");
      } finally { await rm(home, { recursive: true, force: true }); }
    }
  });

  it("takes out only the lines that are exactly the key", async () => {
    if (process.platform === "win32") return;
    const key = "ssh-ed25519 example ccdeck-device";
    const near = [key + " ", " " + key, "ssh-ed25519 example ccdeck-device2", "ssh-ed25519 example2 ccdeck-device"];
    const cases: [string, string | null, string | null][] = [
      ["among others", ["ssh-ed25519 a x", key, ...near, key, "ssh-ed25519 b y"].join("\n") + "\n",
        ["ssh-ed25519 a x", ...near, "ssh-ed25519 b y"].join("\n") + "\n"],
      ["only the key", key + "\n", ""],
      ["not there", "ssh-ed25519 a x\n" + near.join("\n") + "\n", "ssh-ed25519 a x\n" + near.join("\n") + "\n"],
      ["no file", null, null],
    ];
    for (const [name, before, after] of cases) {
      const home = await mkdtemp(join(tmpdir(), "ccdeck-enroll-test-"));
      try {
        await mkdir(join(home, ".ssh"));
        const file = join(home, ".ssh", "authorized_keys");
        if (before !== null) await writeFile(file, before);
        const run = spawnSync("sh", ["-c", REMOVE_DEVICE_KEY], { env: { ...process.env, HOME: home }, input: key + "\n" });
        expect(run.status, name).toBe(0);
        if (after !== null) expect(await readFile(file, "utf8"), name).toBe(after);
        else expect(existsSync(file), name).toBe(false);
        expect((await readdir(join(home, ".ssh"))).filter(f => f.startsWith(".authorized_keys.")), name).toEqual([]);
      } finally { await rm(home, { recursive: true, force: true }); }
    }
    const home = await mkdtemp(join(tmpdir(), "ccdeck-enroll-test-"));
    try {
      const run = spawnSync("sh", ["-c", REMOVE_DEVICE_KEY], { env: { ...process.env, HOME: home }, input: "malformed\n" });
      expect(run.status).toBe(64);
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it("decides each prompt with answerPrompt", () => {
    const who = { user: "ana", host: "example.test" };
    const fresh = () => ({ served: null as null | "password" | "kbd", extra: false });
    const pw = "ana@example.test's password: ";
    let s = fresh();
    expect(answerPrompt(s, pw, who)).toEqual({ answer: true });
    expect(answerPrompt(s, pw, who)).toEqual({ answer: false });
    expect(s).toEqual({ served: "password", extra: false });
    s = fresh();
    expect(answerPrompt(s, "(ana@example.test) Password: ", who)).toEqual({ answer: true });
    expect(s).toEqual({ served: "kbd", extra: false });
    expect(answerPrompt(s, "Password:", who)).toEqual({ answer: false });
    expect(s.extra).toBe(true);
    s = fresh();
    expect(answerPrompt(s, "(ana@example.test) password:", who)).toEqual({ answer: false });
    expect(s).toEqual({ served: null, extra: true });
    s = fresh();
    expect(answerPrompt(s, "(ana@example.test) Password: x", who)).toEqual({ answer: false });
    expect(s.extra).toBe(true);
  });

  it("keeps proxy destinations on the regular SSH path", async () => {
    const exchange = await runDevicePassword(device, secret, {
      command: "exit", bin: process.execPath,
      prefix: ["-e", "console.log('hostname example.test\\nuser ana\\nproxyjump bastion')", "--"],
    });
    expect(exchange.type).toBe("password_unavailable");
  });
});
