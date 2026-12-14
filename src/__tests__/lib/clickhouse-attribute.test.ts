/**
 * @jest-environment node
 */

import { attributeEqualsSql, attributeNotEmptySql } from "@/lib/clickhouse-attribute";
import { getFilterWhereCondition } from "@/helpers/server/platform";

describe("attributeNotEmptySql", () => {
	it("checks the key first for a map lookup, so the key index can skip granules", () => {
		expect(attributeNotEmptySql("SpanAttributes['gen_ai.usage.cost']")).toBe(
			"(mapContains(SpanAttributes, 'gen_ai.usage.cost') AND notEmpty(SpanAttributes['gen_ai.usage.cost']))"
		);
		expect(attributeNotEmptySql("ResourceAttributes['service.name']")).toBe(
			"(mapContains(ResourceAttributes, 'service.name') AND notEmpty(ResourceAttributes['service.name']))"
		);
	});

	it("leaves anything else as a plain notEmpty", () => {
		for (const expr of ["ServiceName", "SpanAttributes['a'] || 'x'", "LogAttributes['k']", "lower(SpanAttributes['k'])"]) {
			expect(attributeNotEmptySql(expr)).toBe(`notEmpty(${expr})`);
		}
	});

	it("keeps an escaped key escaped", () => {
		expect(attributeNotEmptySql("SpanAttributes['it\\'s']")).toBe("(mapContains(SpanAttributes, 'it\\'s') AND notEmpty(SpanAttributes['it\\'s']))");
	});

	it("is what the trace filters write for notEmpty and notOrEmpty keys", () => {
		const where = getFilterWhereCondition({
			timeLimit: { start: "2026-11-01T00:00:00Z", end: "2026-11-02T00:00:00Z" },
			notEmpty: [{ key: "SpanAttributes['gen_ai.usage.cost']" }],
			notOrEmpty: [{ key: "ServiceName" }, { key: "SpanAttributes['gen_ai.application_name']" }],
		} as any);
		expect(where).toContain("(mapContains(SpanAttributes, 'gen_ai.usage.cost') AND notEmpty(SpanAttributes['gen_ai.usage.cost']))");
		expect(where).toContain("( notEmpty(ServiceName) OR (mapContains(SpanAttributes, 'gen_ai.application_name') AND notEmpty(SpanAttributes['gen_ai.application_name'])) )");
	});
});

// SHIELD: unified explore — attribute equality filters check the key first.
describe("attributeEqualsSql", () => {
	it("puts mapContains before the comparison", () => {
		expect(attributeEqualsSql("SpanAttributes", "'http.route'", "'/a'")).toBe("(mapContains(SpanAttributes, 'http.route') AND SpanAttributes['http.route'] = '/a')");
		expect(attributeEqualsSql("LogAttributes", "{k:String}", "{v:String}")).toBe("(mapContains(LogAttributes, {k:String}) AND LogAttributes[{k:String}] = {v:String})");
	});

	it("keeps the plain comparison for an empty value (a missing key reads as it)", () => {
		expect(attributeEqualsSql("ResourceAttributes", "'k'", "''", true)).toBe("ResourceAttributes['k'] = ''");
	});

	it("refuses anything that is not an attribute map", () => {
		expect(() => attributeEqualsSql("SpanName) OR (1", "'k'", "'v'")).toThrow();
	});

	it("is what the trace list writes for a span or resource attribute filter, escaped", () => {
		const where = getFilterWhereCondition({
			timeLimit: { start: "2026-11-01T00:00:00Z", end: "2026-11-02T00:00:00Z" },
			selectedConfig: {
				customFilters: [
					{ attributeType: "SpanAttributes", key: "http.route", value: "/o'rders" },
					{ attributeType: "ResourceAttributes", key: "host.name", value: "pod-1" },
				],
			},
		} as any, true);
		expect(where).toContain("(mapContains(SpanAttributes, 'http.route') AND SpanAttributes['http.route'] = '/o\\'rders')");
		expect(where).toContain("(mapContains(ResourceAttributes, 'host.name') AND ResourceAttributes['host.name'] = 'pod-1')");
	});
});
