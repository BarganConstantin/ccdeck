// OpenSSH invokes this helper only during explicitly authorized password
// operations. The per-operation socket carries the password in memory.
import { connect } from "node:net";

const [prompt] = process.argv.slice(2);
const { CCDECK_ASKPASS_SOCKET: path, CCDECK_ASKPASS_PROMPT: expected } = process.env;
if (!path || !expected || prompt?.trimEnd() !== expected) {
  process.exitCode = 1;
} else {
  const socket = connect(path);
  socket.setTimeout(2_000, () => socket.destroy(new Error("timeout")));
  socket.on("error", () => { process.exitCode = 1; });
  let received = false;
  socket.on("data", (chunk) => {
    received = true;
    process.stdout.write(chunk);
  });
  socket.on("end", () => {
    if (!received) process.exitCode = 1;
  });
}
