export type DeviceWorkspaceSubject = {
  id: string;
  device: string;
  title: string;
} & ({ action: "open"; sessionId: string; provider: "claude" | "codex" } |
  { action: "launch"; agent: "claude" | "codex"; cwd: string; key: string });
