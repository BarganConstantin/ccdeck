// Whether this deck's terminal engine can open a plain terminal (a shell in a
// folder, with no agent): New session's Terminal choice and the Devices
// dialog's Open terminal both ask it.
import { useEffect, useState } from "react";
import { terminalStatus } from "./terminal-api";

/** Whether the engine can open a plain terminal, from the deck's status
 *  (terminal-api.ts): asked once as the caller mounts, false until it says
 *  yes. A deck that does not answer, or an engine that does not say, has no
 *  plain terminal. */
export function useShellAvailable(): boolean {
  const [shell, setShell] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void terminalStatus({ signal: controller.signal }).then(status => {
      if (!controller.signal.aborted && status.ok && status.shell === true) setShell(true);
    });
    return () => controller.abort();
  }, []);
  return shell;
}
