// SHIELD: shared filter bar — clauses compile to bound predicates only.
import { compileFilterClauses } from "@/lib/platform/filter-query/sql";
import type { FilterClause } from "@/lib/platform/filter-query/model";

const injection = "x' OR 1=1 --";

describe("compileFilterClauses", () => {
	it("binds every value and key; nothing typed reaches the SQL text", () => {
		const bound: Record<string, unknown> = {};
		const where = compileFilterClauses(
			[
				{ scope: "attribute", key: "http.route", op: "is", values: [injection] },
				{ scope: "resource", key: "host.name", op: "not_contains", values: ["pod"] },
			],
			"traces",
			bound
		);
		expect(where).toEqual([
			// SHIELD: unified explore — the key check first, for the bloom filter on mapKeys.
			"(mapContains(SpanAttributes, {fq0_k:String}) AND toString(SpanAttributes[{fq0_k:String}]) IN {fq0_v:Array(String)})",
			"NOT multiSearchAnyCaseInsensitiveUTF8(toString(ResourceAttributes[{fq1_k:String}]), {fq1_v:Array(String)})",
		]);
		expect(bound).toEqual({ fq0_k: "http.route", fq0_v: [injection], fq1_k: "host.name", fq1_v: ["pod"] });
		expect(where.join(" ")).not.toContain("OR 1=1");
		expect(where.join(" ")).not.toContain("http.route");
	});

	// SHIELD: unified explore — index-friendly attribute tests.
	it("checks an attribute's key before a positive value test, and only where that keeps the same rows", () => {
		const where = compileFilterClauses(
			[
				{ scope: "attribute", key: "http.route", op: "contains", values: ["/orders"] },
				{ scope: "resource", key: "host.name", op: "exists", values: [] },
				{ scope: "attribute", key: "user.id", op: "is_not", values: ["u1"] },
				{ scope: "field", key: "service", op: "is", values: ["api"] },
			],
			"traces",
			{}
		);
		expect(where[0]).toBe("(mapContains(SpanAttributes, {fq0_k:String}) AND multiSearchAnyCaseInsensitiveUTF8(toString(SpanAttributes[{fq0_k:String}]), {fq0_v:Array(String)}))");
		expect(where[1]).toBe("mapContains(ResourceAttributes, {fq1_k:String})");
		// A negative test matches rows without the key too.
		expect(where[2]).toBe("toString(SpanAttributes[{fq2_k:String}]) NOT IN {fq2_v:Array(String)}");
		expect(where[3]).toBe("toString(ServiceName) IN {fq3_v:Array(String)}");
		expect(compileFilterClauses([{ scope: "attribute", key: "k", op: "is", values: ["v"] }], "logs", {})[0]).toMatch(/^\(mapContains\(LogAttributes, /);
	});

	it("reads each signal's own attribute map and fixed columns", () => {
		const bound: Record<string, unknown> = {};
		const clauses: FilterClause[] = [
			{ scope: "attribute", key: "a", op: "exists", values: [] },
			{ scope: "field", key: "severity", op: "is_not", values: ["DEBUG"] },
			{ scope: "field", key: "service", op: "not_exists", values: [] },
		];
		expect(compileFilterClauses(clauses, "logs", bound)).toEqual([
			"mapContains(LogAttributes, {fq0_k:String})",
			"toString(lower(SeverityText)) NOT IN {fq1_v:Array(String)}",
			"NOT notEmpty(toString(ServiceName))",
		]);
		expect(bound.fq1_v).toEqual(["debug"]);
		expect(compileFilterClauses([clauses[0]], "metrics", {})).toEqual(["mapContains(Attributes, {fq0_k:String})"]);
	});

	it("skips a clause the signal has no field for (shown as inactive)", () => {
		const bound: Record<string, unknown> = {};
		expect(compileFilterClauses([{ scope: "field", key: "severity", op: "is", values: ["error"] }], "traces", bound)).toEqual([]);
		expect(bound).toEqual({});
	});

	it("matches nothing when handed clauses that do not parse", () => {
		expect(compileFilterClauses([{ scope: "field", key: "service", op: "LIKE", values: ["x"] }], "logs", {})).toEqual(["0 = 1"]);
	});
});
