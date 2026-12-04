// How a Jira row's Start session reaches New session, and how New session's
// task reaches the stage: the pieces are tested one by one elsewhere; this
// pins that they are joined.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const src = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("a task on its way to a new session", () => {
  it("goes from the Jira panel's row, through the host, which closes the panel first, to New session", () => {
    expect(src("../components/JiraPanel.tsx")).toMatch(/onStartSession=\{onStartSession \? issue => onStartSession\(taskOf\(conn\.id, issue\)\) : undefined\}/);
    expect(src("../components/JiraBacklog.tsx")).toMatch(/onStartSession=\{props\.onStartSession \? \(\) => props\.onStartSession!\(moveMenu\.issue\) : undefined\}/);
    expect(src("../components/IntegrationModal.tsx")).toMatch(/onStartSession=\{canStart \? task => \{ close\(\); onStartRef\.current\?\.\(task\); \} : undefined\}/);
    const app = src("../App.tsx");
    expect(app).toMatch(/askNewSessionOn\(task\);/);
    expect(app).toMatch(/onStartSession=\{canStartSession \? startSessionOnTask : undefined\}/);
  });

  it("is offered only where a session can be started", () => {
    expect(src("../App.tsx")).toMatch(/const canStartSession = stage\.enabled/);
    expect(src("../App.tsx")).toMatch(/onStartSession=\{canStartSession \?/);
  });

  it("rides the launch by the key, never inside the launch options the deck's engine reads", () => {
    const stage = src("../use-stage.ts");
    expect(stage).toMatch(/if \(\(agent === "claude" \|\| agent === "codex"\) && how\?\.task\) holdFirstMessage\(key, how\.task\);/);
    expect(src("../components/terminal/StageShell.tsx")).toMatch(/stage\.launch\(agent, cwd, options, task \? \{ task \} : undefined\)/);
    const api = src("../terminal-api.ts");
    expect(api.match(/export interface LaunchOptions \{[^}]*\}/)![0]).not.toMatch(/prompt|task/i);
  });

  it("is told to the agent by the pane the first time it is live, and only there", () => {
    const session = src("../use-terminal-session.ts");
    expect(session.match(/takeFirstMessage\(/g)).toHaveLength(1);
    expect(session).toMatch(/subject\.kind === "launch" && \(subject\.agent === "claude" \|\| subject\.agent === "codex"\) && !readOnly/);
  });
});
