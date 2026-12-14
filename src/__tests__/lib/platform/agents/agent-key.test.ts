import { codingAgentKey, computeAgentKey } from "@/lib/platform/agents/agent-key";

// A coding agent's key is derived one way everywhere: the materializer that
// creates the agent and the sessions API that links to it must agree.

describe("codingAgentKey", () => {
	it("is the materializer's key for the vendor under the fixed coding cluster", () => {
		expect(codingAgentKey("claude-code")).toBe(computeAgentKey("coding", "default", "claude-code"));
	});

	it("is stable and sixteen hex characters, one per vendor", () => {
		expect(codingAgentKey("cursor")).toMatch(/^[0-9a-f]{16}$/);
		expect(codingAgentKey("cursor")).toBe(codingAgentKey("cursor"));
		expect(codingAgentKey("cursor")).not.toBe(codingAgentKey("codex"));
	});
});
