// What "New session" remembers between openings: the choices of the last
// session that was STARTED from it, so the form opens on them and the reader
// does not choose the same things again. Written when a start goes through,
// never on a click — a form closed without starting changes nothing.
//
// Remembered: the agent, the folder, and Claude's model, permission mode and
// worktree switch (Codex and a terminal have no choices of their own). Never
// remembered: Skip permission checks. It bypasses every check, so it is off
// each time the form opens and only a press turns it on (NewSessionPopover.tsx).
//
// The Devices dialog's own form keeps the folder and the agent per device, one
// key each, so a machine's last project is not offered on another.
//
// What is read back is only a hint: a value that is not a string, or that the
// form no longer offers, is ignored there and the form's default stands. A
// store that is missing or refuses is no reason to fail (same as project-picker.ts).
import type { ProjectStore } from "./components/terminal/project-picker";

export const NEW_SESSION_MEMORY_KEY = "agent-dag.newSession.last";
/** The device's id follows. */
export const DEVICE_MEMORY_KEY = "agent-dag.newSession.device.";

export type RememberedAgent = "claude" | "codex" | "shell";

export interface NewSessionMemory {
  agent?: RememberedAgent;
  /** The folder the last session started in. */
  cwd?: string;
  /** Claude's own choices; the strings are checked against what the form offers. */
  claude?: { model?: string; mode?: string; worktree?: boolean };
}

export interface DeviceMemory {
  agent?: "claude" | "codex";
  cwd?: string;
}

function readObject(store: ProjectStore | null, key: string): Record<string, unknown> {
  if (!store) return {};
  try {
    const raw = store.getItem(key);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function write(store: ProjectStore | null, key: string, value: unknown): void {
  if (!store) return;
  try {
    store.setItem(key, JSON.stringify(value));
  } catch {
    // Full or refused: a convenience, never a reason to fail.
  }
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export function readNewSessionMemory(store: ProjectStore | null): NewSessionMemory {
  const raw = readObject(store, NEW_SESSION_MEMORY_KEY);
  const out: NewSessionMemory = {};
  if (raw.agent === "claude" || raw.agent === "codex" || raw.agent === "shell") out.agent = raw.agent;
  const cwd = text(raw.cwd);
  if (cwd) out.cwd = cwd;
  const claude = raw.claude && typeof raw.claude === "object" ? raw.claude as Record<string, unknown> : null;
  if (claude) {
    out.claude = {};
    const model = text(claude.model), mode = text(claude.mode);
    if (model) out.claude.model = model;
    if (mode) out.claude.mode = mode;
    if (claude.worktree === true) out.claude.worktree = true;
  }
  return out;
}

/** Keeps what a start chose. Claude's options are replaced only by a start of
 *  Claude: a Codex or terminal session leaves them as they were. */
export function saveNewSessionMemory(store: ProjectStore | null, start: { agent: RememberedAgent; cwd: string; claude?: { model?: string | null; mode?: string | null; worktree: boolean } }): void {
  const next: NewSessionMemory = { ...readNewSessionMemory(store), agent: start.agent, cwd: start.cwd };
  if (start.claude) {
    next.claude = {
      ...(start.claude.model ? { model: start.claude.model } : {}),
      ...(start.claude.mode ? { mode: start.claude.mode } : {}),
      ...(start.claude.worktree ? { worktree: true } : {}),
    };
  }
  write(store, NEW_SESSION_MEMORY_KEY, next);
}

export function readDeviceMemory(store: ProjectStore | null, deviceId: string): DeviceMemory {
  const raw = readObject(store, DEVICE_MEMORY_KEY + deviceId);
  const out: DeviceMemory = {};
  if (raw.agent === "claude" || raw.agent === "codex") out.agent = raw.agent;
  const cwd = text(raw.cwd);
  if (cwd) out.cwd = cwd;
  return out;
}

export function saveDeviceMemory(store: ProjectStore | null, deviceId: string, start: { agent: "claude" | "codex"; cwd: string }): void {
  write(store, DEVICE_MEMORY_KEY + deviceId, start);
}
