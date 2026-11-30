import { describe, expect, it } from "vitest";
import { buildRows, matchesSessionFilters } from "../components/SessionList";
import { boardModelTable } from "../board-usage";
import { agentCostTip, costChip } from "../card-cost";
import { applyEvent, initialState } from "../reducer";
import type { AgentNodeData, HookPayload } from "../types";
import { agentCost, agentFullyPriced, agentUnpricedTokens } from "../usage-models";

const now = Date.UTC(2026, 10, 30);
const teams = {
  provider: "claude",
  claude_profile_id: "teams",
  claude_profile_name: "Claude Teams",
  claude_profile_provider: "anthropic",
} satisfies HookPayload;
const foundry = {
  provider: "claude",
  claude_profile_id: "foundry",
  claude_profile_name: "Microsoft Foundry",
  claude_profile_provider: "azure",
} satisfies HookPayload;

describe("Claude profile attribution", () => {
  it("retains source on live and recovered sessions and scopes compound filters", () => {
    const state = initialState();
    applyEvent(state, { seq: 1, receivedAt: now, payload: {
      ...teams, hook_event_name: "SessionStart", session_id: "teams-session", cwd: "/projects/shared",
    } });
    applyEvent(state, { seq: 2, receivedAt: now, payload: {
      ...foundry, hook_event_name: "ClaudeSessionRecovered", session_id: "foundry-session", cwd: "/projects/shared",
    } });
    applyEvent(state, { seq: 3, receivedAt: now, payload: {
      ...teams, hook_event_name: "SubagentStart", session_id: "teams-session", agent_id: "agent-1",
    } });
    applyEvent(state, { seq: 4, receivedAt: now, payload: {
      ...foundry, hook_event_name: "UserPromptSubmit", session_id: "foundry-session", prompt: "Inspect",
    } });
    const rows = buildRows(state, now);
    expect(rows.map(r => r.claudeProfile?.name).sort()).toEqual(["Claude Teams", "Microsoft Foundry"]);
    expect([...state.agents.values()].find(a => a.kind === "subagent")?.claudeProfile?.id).toBe("teams");
    const filters = { profile: "foundry", provider: "azure", project: "/projects/shared", status: "2" };
    expect(rows.filter(r => matchesSessionFilters(r, filters)).map(r => r.sessionId)).toEqual(["foundry-session"]);
    expect(rows.filter(r => matchesSessionFilters(r, { ...filters, project: "/different" }))).toEqual([]);
    expect(rows.filter(r => matchesSessionFilters(r, { ...filters, status: "4" }))).toEqual([]);
  });

  it("retains Foundry tokens while withholding Anthropic estimates in aggregate rows and cards", () => {
    const state = initialState();
    applyEvent(state, { seq: 1, receivedAt: now, payload: {
      ...foundry, hook_event_name: "SessionStart", session_id: "foundry-session",
      model: "claude-opus-4-6",
    } });
    const foundryAgent = state.agents.get("foundry-session") as AgentNodeData;
    foundryAgent.model = "claude-opus-4-6";
    foundryAgent.usage.inputTokens = 10000;
    const anthropicAgent = { ...foundryAgent, claudeProfile: undefined };
    expect(agentCost(anthropicAgent, now).total).toBeGreaterThan(0);
    expect(agentCost(foundryAgent, now).total).toBe(0);
    expect(agentFullyPriced(foundryAgent, now)).toBe(false);
    expect(agentUnpricedTokens(foundryAgent, now)).toBe(10000);
    expect(boardModelTable([foundryAgent], now)[0]).toMatchObject({
      inputTokens: 10000, priced: false, cost: { total: 0 },
    });
    expect(costChip(foundryAgent)?.kind).toBe("unpriced");
    expect(agentCostTip(foundryAgent).sections).toEqual([]);
  });
});
