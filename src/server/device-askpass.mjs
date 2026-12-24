// OpenSSH invokes this helper only during explicitly authorized password
// operations. The per-operation socket carries the password in memory.
import { connect } from "node:net";

const [prompt] = process.argv.slice(2);
const { CCDECK_ASKPASS_SOCKET: path } = process.env;
if (!path || typeof prompt !== "string") {
  process.exitCode = 1;
} else {
  // The deck decides: send it the prompt (one line, at most 512 bytes) and
  // print whatever it answers.
  const line = Buffer.from(prompt.replace(/[\r\n]+/g, " "), "utf8").subarray(0, 512).toString("utf8");
  const socket = connect(path);
  socket.setTimeout(2_000, () => socket.destroy(new Error("timeout")));
  socket.on("error", () => { process.exitCode = 1; });
  socket.on("connect", () => socket.write(line + "\n"));
  let received = false;
  socket.on("data", (chunk) => {
    received = true;
    process.stdout.write(chunk);
  });
  socket.on("end", () => {
    if (!received) process.exitCode = 1;
  });
}
