// The one line that installs each CLI, for the machine the reader is on, as the
// empty board's first-run hero hands them over. They are the commands the deck
// itself gives for installing by hand (claude-install.mjs claudeInstallCommand,
// codex-install.mjs codexInstallCommand), spelled once more here because the
// hero shows them before it has asked the deck anything. A test pins each
// against the server's own function, so the two cannot drift apart.
import type { InstallAgent } from "./claude-install-api";

export interface InstallLine {
  agent: InstallAgent;
  command: string;
}

/** Claude Code's, then Codex's: PowerShell's on Windows, a shell's elsewhere. */
export function installLines(windows: boolean): InstallLine[] {
  return [
    { agent: "claude", command: windows ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash" },
    { agent: "codex", command: "npm install -g @openai/codex" },
  ];
}
