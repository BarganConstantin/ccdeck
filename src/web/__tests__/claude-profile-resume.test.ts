import { expect, test } from "vitest";
import { claudeProfileResumeCommand } from "../claude-profile-resume";

test("copies only a canonical root session ID for its own profile", () => {
  const sessionId = "claude_foundry_294774d2b3971e9c87b597ba_0a1b2c3d-1234-4abc-82dd-abcdef123456";
  const agent = {
    kind: "root" as const,
    provider: "claude" as const,
    claudeProfile: { id: "foundry", name: "Foundry", provider: "azure" },
    sessionId,
  };
  expect(claudeProfileResumeCommand(agent)).toBe(`ccdeck claude-profile resume ${sessionId}`);
  expect(claudeProfileResumeCommand({ ...agent, kind: "subagent" })).toBeNull();
  expect(claudeProfileResumeCommand({ ...agent, sessionId: sessionId.replace("foundry", "teams") })).toBeNull();
  expect(claudeProfileResumeCommand({ ...agent, sessionId: sessionId + "\n" })).toBeNull();
});
