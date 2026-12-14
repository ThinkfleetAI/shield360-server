// SHIELD: spam filters — every field, operator and value is checked against
// an allow-list with caps before a rule is saved, previewed or run.

import { parseSpamFilterRule, SPAM_FILTER_LIMITS, storedSpamFilterRule } from "@/lib/platform/spam-filters/model";

const base = { name: "Health checks", signal: "spans", action: "drop", conditions: [{ field: "http.route", op: "equals", value: "/healthz" }] };

describe("parseSpamFilterRule", () => {
	it("defaults a new rule to monitor-only, keep errors and on", () => {
		const [err, rule] = parseSpamFilterRule(base);
		expect(err).toBeNull();
		expect(rule).toMatchObject({ mode: "monitor", keepErrors: true, enabled: true });
	});

	it("refuses a rule with no condition, or too many", () => {
		expect(parseSpamFilterRule({ ...base, conditions: [] })[0]).toBeTruthy();
		const many = Array.from({ length: SPAM_FILTER_LIMITS.conditions + 1 }, () => base.conditions[0]);
		expect(parseSpamFilterRule({ ...base, conditions: many })[0]).toBeTruthy();
	});

	it("only accepts fields of the rule's signal and operators of the field", () => {
		expect(parseSpamFilterRule({ ...base, conditions: [{ field: "severity", op: "at_most", value: "DEBUG" }] })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, signal: "logs", conditions: [{ field: "severity", op: "contains", value: "DEBUG" }] })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, signal: "logs", conditions: [{ field: "severity", op: "at_most", value: "LOUD" }] })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, conditions: [{ field: "http.route", op: "matches", value: ".*" }] })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, conditions: [{ field: "sql", op: "equals", value: "1" }] })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, signal: "logs", conditions: [{ field: "severity", op: "at_most", value: "DEBUG" }] })[0]).toBeNull();
	});

	it("caps values, refuses control characters and checks attribute keys", () => {
		expect(parseSpamFilterRule({ ...base, conditions: [{ field: "url.path", op: "equals", value: "x".repeat(SPAM_FILTER_LIMITS.valueLength + 1) }] })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, conditions: [{ field: "url.path", op: "equals", value: "a\nb" }] })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, conditions: [{ field: "url.path", op: "equals", value: "" }] })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, conditions: [{ field: "span_attribute", op: "exists" }] })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, conditions: [{ field: "span_attribute", key: "a b", op: "exists" }] })[0]).toBeTruthy();
		// Shield360's own security attributes cannot be targeted.
		expect(parseSpamFilterRule({ ...base, conditions: [{ field: "span_attribute", key: "shield360.rasp.rule", op: "exists" }] })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, conditions: [{ field: "span_attribute", key: "http.method", op: "in", values: [] }] })[0]).toBeTruthy();
		const tooMany = Array.from({ length: SPAM_FILTER_LIMITS.values + 1 }, (_, i) => `v${i}`);
		expect(parseSpamFilterRule({ ...base, conditions: [{ field: "span.name", op: "in", values: tooMany }] })[0]).toBeTruthy();
		const [, ok] = parseSpamFilterRule({ ...base, conditions: [{ field: "span.name", op: "in", values: ["GET /a", "GET /a", "GET /b"] }] });
		expect(ok?.conditions[0].values).toEqual(["GET /a", "GET /b"]);
	});

	it("checks the action: sampling is 1–99% and never on metrics", () => {
		expect(parseSpamFilterRule({ ...base, action: "sample" })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, action: "sample", keepPercent: 100 })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, action: "sample", keepPercent: 2.5 })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, action: "sample", keepPercent: 10 })[1]?.keepPercent).toBe(10);
		expect(parseSpamFilterRule({ ...base, action: "allow" })[0]).toBeTruthy();
		expect(parseSpamFilterRule({ ...base, signal: "metrics", action: "sample", keepPercent: 10, conditions: [{ field: "metric.name", op: "equals", value: "x" }] })[0]).toBeTruthy();
	});

	it("refuses non-objects, bad names, modes and flags", () => {
		for (const body of [null, [], "x", { ...base, name: "" }, { ...base, name: "x".repeat(81) }, { ...base, mode: "loud" }, { ...base, keepErrors: "no" }, { ...base, signal: "events" }]) {
			expect(parseSpamFilterRule(body)[0]).toBeTruthy();
		}
	});

	it("does not run a stored rule that no longer checks", () => {
		const row = { id: "abcdefgh1", position: 0, name: "x", signal: "spans", conditions: [{ field: "nope", op: "equals", value: "x" }], action: "drop", keepPercent: null, keepErrors: true, mode: "enforce", enabled: true };
		expect(storedSpamFilterRule(row)).toBeNull();
		expect(storedSpamFilterRule({ ...row, conditions: base.conditions })?.mode).toBe("enforce");
	});
});
