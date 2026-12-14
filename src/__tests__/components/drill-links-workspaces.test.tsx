/**
 * SHIELD: drill-down — the links Engineering, Finance and Security summaries
 * now open: each goes to its own record, not a list page.
 */
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));
import { budgetSpendHref } from "@/components/(playground)/costs/budgets";
import { bucketEventsHref } from "@/components/(playground)/security/overview/security-overview";
import { hostHref, monitorHref, operationTracesHref, releaseHref } from "@/lib/command/engineering/view";

describe("workspace drill links", () => {
	it("opens a budget's own spending", () => {
		expect(budgetSpendHref({ scopeType: "person", scopeValue: "ana@example.com" })).toBe("/costs?user=ana%40example.com");
		expect(budgetSpendHref({ scopeType: "app", scopeValue: "shop" })).toBe("/costs?tab=apps");
		expect(budgetSpendHref({ scopeType: "project", scopeValue: "" })).toBe("/costs");
	});

	it("opens an Engineering record from the command center", () => {
		expect(releaseHref("checkout", "2.4.1")).toBe("/releases?app=checkout&release=2.4.1");
		expect(hostHref("web-1")).toBe("/telemetry/infrastructure?host=web-1");
		expect(monitorHref("m1")).toBe("/telemetry/uptime?monitor=m1");
		expect(operationTracesHref("checkout", "POST /pay")).toBe("/logs/traces?services=checkout&spanNames=POST+%2Fpay");
	});

	it("opens an overview column as its exact WAF time range", () => {
		const b = [{ at: "2026-11-20T10:00:00.000Z" }, { at: "2026-11-20T10:05:00.000Z" }];
		expect(bucketEventsHref(b, b[0].at)).toBe("/security/waf?from=2026-11-20T10%3A00%3A00.000Z&to=2026-11-20T10%3A05%3A00.000Z");
		expect(bucketEventsHref(b, "nope")).toBeNull();
	});
});
