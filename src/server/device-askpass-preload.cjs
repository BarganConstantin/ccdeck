"use strict";
// Windows only. ssh.exe starts SSH_ASKPASS as `<node> "<prompt>"` with this file
// in NODE_OPTIONS (--require), so no shell ever parses the prompt. Node has
// already turned the prompt into path.resolve(prompt) in argv[1]; take the
// folder prefix off, run the real helper with the prompt as its argument, hand
// its answer to ssh and exit, so Node never loads the prompt as a script.
// ssh passes exactly one argument. Any other node that inherits this variable
// from ssh (`node -e`, or a script with arguments) is left to run as it is.
const { spawnSync } = require("node:child_process");
const { writeSync } = require("node:fs");
const path = require("node:path");

if (process.argv.length === 2) {
  const script = process.env.CCDECK_ASKPASS_SCRIPT;
  if (!script) process.exit(1);
  const prefix = path.resolve("x").slice(0, -1);
  const arg = process.argv[1] ?? "";
  const prompt = arg.startsWith(prefix) ? arg.slice(prefix.length) : "";
  const { NODE_OPTIONS: _dropped, ...env } = process.env;
  const run = spawnSync(process.execPath, [script, prompt], {
    env, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 5_000,
  });
  if (run.status === 0 && run.stdout?.length) writeSync(1, run.stdout);
  process.exit(run.status === 0 ? 0 : 1);
}
