// SHIELD: spam filters — the collector extension point renders only
// enforcing drop rules, with every value a quoted literal.

import { ottlRule, renderSpamFilterProcessor } from "@/lib/platform/spam-filters/collector";
import type { SpamFilterRule } from "@/lib/platform/spam-filters/model";

const rule = (over: Partial<SpamFilterRule> = {}): SpamFilterRule => ({
	id: "rule00001",
	position: 0,
	name: "h",
	signal: "spans",
	conditions: [{ field: "service.name", op: "equals", value: `a"b'c` }, { field: "url.path", op: "starts_with", value: "/health." }],
	action: "drop",
	keepErrors: true,
	mode: "enforce",
	enabled: true,
	...over,
});

it("renders OTTL with quoted values and the keep-errors guard", () => {
	expect(ottlRule(rule())).toBe(`resource.attributes["service.name"] == "a\\"b'c" and IsMatch(attributes["url.path"], "^/health\\\\.") and status.code != STATUS_CODE_ERROR`);
	const yaml = renderSpamFilterProcessor([rule()]);
	expect(yaml).toContain("filter/shield360_spam:");
	expect(yaml).toContain("a\\\"b''c");
});

it("leaves out monitor-only, sampling and disabled rules", () => {
	expect(renderSpamFilterProcessor([rule({ mode: "monitor" }), rule({ action: "sample", keepPercent: 5 }), rule({ enabled: false })])).toBe("");
});
