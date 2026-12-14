/**
 * SHIELD: security drill-down — a rule's hits open only that rule's events in
 * each layer, and a rule test's samples carry the request's trace id.
 */
import { raspReportedRuleId, ruleEdgeEventsHref, ruleRaspEventsHref } from "@/lib/security/drill/rule-links";
import { toSample } from "@/lib/security/rules/traffic";
import type { SecurityRule } from "@/lib/security/rules/model";

const rule = { id: "r1", threat: { kind: "attack", category: "sql_injection" } } as unknown as SecurityRule;

describe("rule links", () => {
	it("opens the rule's Edge events and its RASP reports over the last day", () => {
		expect(ruleEdgeEventsHref("r1")).toBe("/security/waf?srule=r1&window=24h");
		expect(raspReportedRuleId(rule)).toBe("custom.s360-r1");
		expect(ruleRaspEventsHref(rule, "shop")).toBe("/security/rasp?rule=custom.s360-r1&window=24h&app=shop");
	});

	it("keeps a sample's trace id only when it is one", () => {
		expect(toSample({ trace_id: "0af7651916cd43dd8448eb211c80319c" }).traceId).toBe("0af7651916cd43dd8448eb211c80319c");
		expect(toSample({ trace_id: "nope" }).traceId).toBe("");
	});
});
