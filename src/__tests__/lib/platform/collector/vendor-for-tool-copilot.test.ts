/**
 * @jest-environment node
 */
import { vendorForTool } from "@/lib/platform/collector/ai-catalog";

// GitHub Copilot is matched by explicit GitHub identifiers, so a rule that
// sends Microsoft 365 Copilot elsewhere cannot catch it.
describe("vendorForTool and GitHub Copilot", () => {
	it.each(["copilot", "GitHub Copilot", "github-copilot", "github_copilot", "copilot-cli", "Copilot CLI"])("%s is GitHub", (tool) => {
		expect(vendorForTool(tool)).toBe("github");
	});
});
