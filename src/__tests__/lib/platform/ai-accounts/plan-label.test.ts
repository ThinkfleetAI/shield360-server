/** @jest-environment node */
// SHIELD: AI account identity — plans shown as people name them, not as slugs.
import { planLabel } from "@/lib/platform/ai-accounts/plan-label";
import { ORG_PLANS, PERSONAL_PLANS } from "@/lib/platform/ai-accounts/classify";

describe("planLabel", () => {
	it("names the demo's plans as the vendors sell them", () => {
		expect(planLabel("claude-code", "claude_max")).toBe("Claude Max");
		expect(planLabel("claude-code", "claude_team")).toBe("Claude Team");
		expect(planLabel("codex", "plus")).toBe("ChatGPT Plus");
		expect(planLabel("codex", "team")).toBe("ChatGPT Team");
		expect(planLabel("cursor", "pro")).toBe("Cursor Pro");
		expect(planLabel("cursor", "business")).toBe("Cursor Business");
		expect(planLabel("copilot", "business")).toBe("Copilot Business");
		expect(planLabel("cursor", "pro_plus")).toBe("Cursor Pro+");
	});

	it("labels every plan the classifier knows, never as a slug", () => {
		for (const plans of [PERSONAL_PLANS, ORG_PLANS]) {
			for (const [tool, tiers] of Object.entries(plans)) {
				for (const tier of tiers) expect([tool, tier, planLabel(tool, tier)]).toEqual([tool, tier, expect.not.stringMatching(/_|^[a-z]/)]);
			}
		}
	});

	it("says nothing for no plan, and title-cases one it does not know", () => {
		expect(planLabel("claude-code", "")).toBe("");
		expect(planLabel("cursor", "  ")).toBe("");
		expect(planLabel("cursor", "new_tier")).toBe("Cursor New Tier");
		expect(planLabel("windsurf", "pro")).toBe("Pro");
	});
});
