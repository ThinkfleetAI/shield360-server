/**
 * @jest-environment node
 */
// SHIELD: Costs tables show usage tools as products, and counts in the singular when there is one.
import { planLabel, usageToolKey, usageToolLabel } from "@/components/(playground)/costs/tool-label";
import * as m from "@/constants/messages/en";

describe("usage tool labels", () => {
	it("names the product and the plan instead of the raw key", () => {
		expect(usageToolLabel("chatgpt-desktop", "team")).toBe("ChatGPT desktop · Team plan");
		expect(usageToolLabel("cursor", "business")).toBe("Cursor · Business plan");
		expect(usageToolLabel("claude-code", "claude_max")).toBe("Claude Code · Claude Max plan");
		expect(usageToolLabel("codex", "chatgpt")).toBe("Codex · ChatGPT plan");
	});

	it("keeps an unknown tool's key, and leaves the plan out when none was reported", () => {
		expect(usageToolLabel("acme-agent")).toBe("acme-agent");
		expect(usageToolLabel("copilot", "")).toBe("GitHub Copilot");
		expect(planLabel("enterprise")).toBe("Enterprise");
	});

	it("keeps the raw key for a tooltip", () => {
		expect(usageToolKey("chatgpt-desktop", "team")).toBe("chatgpt-desktop (team)");
		expect(usageToolKey("codex")).toBe("codex");
	});
});

describe("costs counts", () => {
	it("says 1 request, not 1 requests", () => {
		expect(m.SPEND_REPORT_REQUESTS_COUNT(1)).toBe("1 request");
		expect(m.SPEND_REPORT_REQUESTS_COUNT(1200)).toBe(`${(1200).toLocaleString()} requests`);
	});

	it("names what a breakdown counts and why people can outnumber computers", () => {
		expect(m.SPEND_REPORT_SHOWING_COUNT(15, 40, m.SPEND_REPORT_PLURAL_PEOPLE)).toBe("Showing 15 of 40 people");
		expect(m.SPEND_REPORT_SHOWING_COUNT(15, 39, m.SPEND_REPORT_PLURAL_MACHINES)).toBe("Showing 15 of 39 computers");
		expect(m.SPEND_REPORT_PEOPLE_COUNT_NOTE(1)).toContain("1 seat holder with none");
		expect(m.SPEND_REPORT_PEOPLE_COUNT_NOTE(0)).not.toContain("seat holder");
	});
});
