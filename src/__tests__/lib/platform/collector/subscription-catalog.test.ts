/**
 * @jest-environment node
 */
import { normalizeVendor, vendorForTool } from "@/lib/platform/collector/ai-catalog";
import {
	OTHER_VENDOR,
	SUBSCRIPTION_CATALOG,
	catalogPlanFor,
	catalogVendor,
	planDefaults,
} from "@/lib/platform/collector/subscription-catalog";

describe("subscription catalog", () => {
	it("keys every vendor and plan uniquely, and every vendor has a plan", () => {
		const vendorKeys = SUBSCRIPTION_CATALOG.map((v) => v.key);
		expect(new Set(vendorKeys).size).toBe(vendorKeys.length);
		expect(vendorKeys).not.toContain(OTHER_VENDOR);
		const planKeys = SUBSCRIPTION_CATALOG.flatMap((v) => v.plans.map((p) => p.key));
		expect(new Set(planKeys).size).toBe(planKeys.length);
		for (const vendor of SUBSCRIPTION_CATALOG) expect(vendor.plans.length).toBeGreaterThan(0);
	});

	it("lists, under each vendor, only tools the vendor id resolver also attributes to it", () => {
		// Otherwise a seat would cover a tool the shadow-AI view files under another vendor.
		for (const vendor of SUBSCRIPTION_CATALOG) {
			expect(normalizeVendor(vendor.key)).toBe(vendor.key);
			for (const tool of vendor.tools) expect([tool, vendorForTool(tool)]).toEqual([tool, vendor.key]);
		}
	});

	it("covers Codex and the ChatGPT app under an OpenAI plan, spelled as the hooks report them", () => {
		const openai = catalogVendor("openai");
		expect(openai?.tools).toEqual(expect.arrayContaining(["codex", "chatgpt"]));
		expect(planDefaults("openai", "chatgpt-plus")).toEqual({
			name: "ChatGPT Plus",
			plan: "ChatGPT Plus",
			seatCostMonthly: "20",
			matchTools: "codex,chatgpt,chatgpt-desktop",
			matchPlans: "chatgpt",
		});
		expect(planDefaults("anthropic", "claude-max-20x")).toMatchObject({ matchTools: "claude-code,claude-desktop,claude", matchPlans: "claude_max" });
	});

	it("leaves the price blank when the vendor quotes it, and knows nothing about made-up plans", () => {
		expect(planDefaults("openai", "chatgpt-enterprise")?.seatCostMonthly).toBe("");
		expect(planDefaults("openai", "nope")).toBeNull();
		expect(planDefaults("nobody", "chatgpt-plus")).toBeNull();
	});

	it("finds the catalog plan a saved subscription came from by its name", () => {
		expect(catalogPlanFor("openai", "ChatGPT Pro")?.key).toBe("chatgpt-pro");
		expect(catalogPlanFor("openai", "chatgpt pro ")?.key).toBe("chatgpt-pro");
		expect(catalogPlanFor("openai", "Team of one")).toBeUndefined();
	});
});
