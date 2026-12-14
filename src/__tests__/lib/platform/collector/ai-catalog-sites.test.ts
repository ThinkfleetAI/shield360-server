import { normalizeVendor, vendorForService } from "@/lib/platform/collector/ai-catalog";

// SHIELD: every AI site the collector reports resolves to the vendor a
// subscription is filed under, so a seat with that vendor covers it in
// Shadow AI. The names are the collector's (cli/internal/collector/activity/sites.go).

describe("vendorForService", () => {
	it.each([
		["ChatGPT", "openai"],
		["OpenAI Platform", "openai"],
		["Claude", "anthropic"],
		["Anthropic Console", "anthropic"],
		["Gemini", "google"],
		["Google AI Studio", "google"],
		["GitHub Copilot", "github"],
		["Microsoft Copilot", "microsoft"],
		["DeepSeek", "deepseek"],
		["Mistral", "mistral"],
		["Perplexity", "perplexity"],
		// SHIELD: the catalog's chat sites, which collectors now time too.
		["Poe", "quora"],
		["Grok", "xai"],
		["Meta AI", "meta"],
		["You.com", "you"],
		["Character.AI", "character"],
	])("%s is %s", (site, vendor) => {
		expect(vendorForService(site)).toBe(vendor);
	});

	it("meets the vendor a subscription names", () => {
		// The ChatGPT Pro seat is filed under "openai"; the console must land there too.
		expect(vendorForService("OpenAI Platform")).toBe(normalizeVendor("openai"));
		expect(vendorForService("Anthropic Console")).toBe(normalizeVendor("Claude"));
	});
});
