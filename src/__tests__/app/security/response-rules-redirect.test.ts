/**
 * @jest-environment node
 */
const redirect = jest.fn((url: string) => {
	throw new Error(`redirect:${url}`);
});
jest.mock("next/navigation", () => ({ redirect: (url: string) => redirect(url) }));

import Page from "@/app/(playground)/security/response-rules/page";
import { RESPONSE_RULES_PATH } from "@/lib/platform/response-rules/links";
import { responseRuleHref, rulesHubRedirect, rulesPageTabOf, settingsSectionOf, triggerFilterOf } from "@/lib/security/rules/view";
import { legacyRulesPageRedirect } from "@/lib/security/rules/legacy-pages";

// SHIELD: one rules engine — response rules are triggered rules: the Rules tab of Security → Rules, Triggered filter.
describe("response rules as triggered rules of Security → Rules", () => {
	beforeEach(() => redirect.mockClear());

	it("the old page leads to the Triggered filter, keeping its query", async () => {
		await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/security/rules?trigger=threshold");
		await expect(Page({ searchParams: Promise.resolve({ rule: "rr1", tab: "x" }) })).rejects.toThrow("redirect:/security/rules?trigger=threshold&rule=rr1");
	});

	it("links go straight to the rule, opened", () => {
		expect(RESPONSE_RULES_PATH).toBe("/security/rules?trigger=threshold");
		expect(responseRuleHref("rr1")).toBe("/security/rules?trigger=threshold&rule=rr1");
	});

	it("the old Automatic responses tab address becomes the Triggered filter; other addresses stay", () => {
		expect(rulesHubRedirect("tab=responses&app=shop")).toBe("/security/rules?app=shop&trigger=threshold");
		expect(rulesHubRedirect("tab=settings")).toBeNull();
		// SHIELD: one Security command center — the old AI Defense tab is the hub's AI containment tab.
		expect(rulesHubRedirect("tab=defense")).toBe("/security/ai-defense/containment");
		expect(rulesHubRedirect("tab=defense&app=shop")).toBe("/security/ai-defense/containment");
		expect(rulesHubRedirect("")).toBeNull();
	});

	it("reads only the tabs, filters and sections it knows", () => {
		expect(rulesPageTabOf("responses")).toBe("rules");
		expect(rulesPageTabOf(null)).toBe("rules");
		expect(rulesPageTabOf("settings")).toBe("settings");
		// SHIELD: one Security command center — the AI Defense tab left Rules (rulesHubRedirect sends it on).
		expect(rulesPageTabOf("defense")).toBe("rules");
		expect(triggerFilterOf("threshold")).toBe("threshold");
		expect(triggerFilterOf("nope")).toBe("all");
		expect(settingsSectionOf("rasp")).toBe("rasp");
		expect(settingsSectionOf("x")).toBeNull();
	});

	it("the old WAF and RASP rules pages lead to their Protection settings section, query kept; a draft opens the Rules tab", () => {
		expect(legacyRulesPageRedirect("waf", {})).toBe("/security/rules?tab=settings&section=waf");
		expect(legacyRulesPageRedirect("rasp", { app: "shop", ruleAction: "block", tab: "x" })).toBe("/security/rules?tab=settings&section=rasp&app=shop&ruleAction=block");
		expect(legacyRulesPageRedirect("rasp", { app: "shop", draftExpr: "x", draftAction: ["block"] })).toBe("/security/rules?app=shop&draftExpr=x&draftAction=block");
	});
});
