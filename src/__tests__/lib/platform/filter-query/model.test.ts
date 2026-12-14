// SHIELD: shared filter bar — the filter model: strict parsing, one URL
// encoding (round trips), include/exclude from a value, and inactive clauses.
import {
	applyValueFilter,
	clauseApplies,
	filterSignalFor,
	legacyCustomFiltersToClauses,
	MAX_FILTER_CLAUSES,
	MAX_FILTER_KEY,
	MAX_FILTER_VALUE,
	MAX_FILTER_VALUES,
	parseFilterClauses,
	partitionClauses,
	valueFilterState,
	type FilterClause,
} from "@/lib/platform/filter-query/model";
import { decodeClauses, decodeQueryState, encodeClauses, encodeQueryState, hrefWithQueryState, MAX_FILTER_PARAM } from "@/lib/platform/filter-query/state";

const service: FilterClause = { scope: "field", key: "service", op: "is", values: ["checkout", "cart"] };
const route: FilterClause = { scope: "attribute", key: "http.route", op: "contains", values: ["/api"] };
const host: FilterClause = { scope: "resource", key: "host.name", op: "exists", values: [] };

describe("parseFilterClauses", () => {
	it("accepts well-formed clauses and treats a missing list as none", () => {
		expect(parseFilterClauses([service, route, host])).toEqual({ ok: true, clauses: [service, route, host] });
		expect(parseFilterClauses(undefined)).toEqual({ ok: true, clauses: [] });
	});

	it("drops repeated values", () => {
		const parsed = parseFilterClauses([{ ...service, values: ["a", "a", "b"] }]);
		expect(parsed.ok && parsed.clauses[0].values).toEqual(["a", "b"]);
	});

	it.each([
		["a list", { scope: "field" }, "not_list"],
		["an operator outside the allow-list", [{ ...service, op: "like" }], "bad_op"],
		["an SQL operator", [{ ...service, op: "= 1 OR 1=1 --" }], "bad_op"],
		["an unknown scope", [{ ...service, scope: "column" }], "bad_scope"],
		["a fixed field that does not exist", [{ ...service, key: "Body; DROP TABLE otel_logs" }], "bad_key"],
		["an injection-shaped attribute key", [{ ...route, key: "x'] OR 1=1 --" }], "bad_key"],
		["a key with a bracket", [{ ...route, key: "a[0]" }], "bad_key"],
		["a key with spaces", [{ ...route, key: "http route" }], "bad_key"],
		["an oversize key", [{ ...route, key: "k".repeat(MAX_FILTER_KEY + 1) }], "bad_key"],
		["an oversize value", [{ ...route, values: ["v".repeat(MAX_FILTER_VALUE + 1)] }], "bad_value"],
		["a NUL byte in a value", [{ ...route, values: ["a\u0000b"] }], "bad_value"],
		["a newline in a value", [{ ...route, values: ["a\n;DROP TABLE x"] }], "bad_value"],
		["a value that is not text", [{ ...route, values: [1] }], "bad_value"],
		["an empty value", [{ ...route, values: [""] }], "bad_value"],
		["too many values", [{ ...service, values: Array.from({ length: MAX_FILTER_VALUES + 1 }, (_, i) => `v${i}`) }], "bad_values"],
		["no values where one is needed", [{ ...service, values: [] }], "bad_values"],
		["values on exists", [{ ...host, values: ["x"] }], "bad_values"],
		["too many clauses", Array.from({ length: MAX_FILTER_CLAUSES + 1 }, () => route), "too_many"],
		["a clause that is not an object", ["service=checkout"], "bad_clause"],
	])("refuses %s", (_label, raw, error) => {
		const parsed = parseFilterClauses(raw);
		expect(parsed.ok).toBe(false);
		expect(!parsed.ok && parsed.error).toBe(error);
	});

	it("keeps quotes in a value (they are bound, never written into SQL)", () => {
		expect(parseFilterClauses([{ ...route, values: ["it's \"quoted\""] }]).ok).toBe(true);
	});
});

describe("one URL encoding", () => {
	it("round-trips clauses through fq", () => {
		const raw = encodeClauses([service, route, host]);
		expect(decodeClauses(raw)).toEqual([service, route, host]);
	});

	it("round-trips the filter and a custom range through URL parameters", () => {
		const state = { clauses: [service, host], time: { type: "CUSTOM" as const, start: "2026-11-01T00:00:00.000Z", end: "2026-11-02T00:00:00.000Z" } };
		const params = encodeQueryState(state, new URLSearchParams("tab=spans&selected=abc"));
		expect(params.get("tab")).toBe("spans");
		expect(params.get("selected")).toBe("abc");
		expect(decodeQueryState(new URLSearchParams(params.toString()))).toEqual(state);
	});

	it("drops ts/te for a preset range and clears fq when empty", () => {
		const params = encodeQueryState({ clauses: [], time: { type: "7D" } }, new URLSearchParams("fq=x&ts=a&te=b"));
		expect(params.get("fq")).toBeNull();
		expect(params.get("ts")).toBeNull();
		expect(params.get("tr")).toBe("7D");
	});

	it.each([
		["not JSON", "{"],
		["an object", JSON.stringify({ scope: "field" })],
		["a bad operator", JSON.stringify([["field", "service", "LIKE", "x"]])],
		["an injection-shaped key", JSON.stringify([["attribute", "a'] OR 1=1", "is", "x"]])],
		["one bad clause among good ones", JSON.stringify([["field", "service", "is", "a"], ["field", "nope", "is", "b"]])],
		["an oversize parameter", JSON.stringify([["attribute", "k", "is", "v".repeat(MAX_FILTER_PARAM)]])],
	])("reads no clauses from %s", (_label, raw) => {
		expect(decodeClauses(raw)).toEqual([]);
	});

	it("ignores a range it cannot read", () => {
		expect(decodeQueryState(new URLSearchParams("tr=CUSTOM&ts=nope&te=2026-01-01")).time).toBeNull();
		expect(decodeQueryState(new URLSearchParams("tr=5Y")).time).toBeNull();
	});

	it("carries the state onto a link to another list", () => {
		const href = hrefWithQueryState("/telemetry?tab=metrics", { clauses: [service], time: { type: "24H" } });
		const params = new URLSearchParams(href.split("?")[1]);
		expect(href.startsWith("/telemetry?")).toBe(true);
		expect(params.get("tab")).toBe("metrics");
		expect(decodeClauses(params.get("fq"))).toEqual([service]);
		expect(params.get("tr")).toBe("24H");
	});
});

describe("fields per signal", () => {
	it("shows a field another signal owns as inactive, never dropped", () => {
		const severity: FilterClause = { scope: "field", key: "severity", op: "is", values: ["error"] };
		expect(clauseApplies(severity, "logs")).toBe(true);
		expect(clauseApplies(severity, "traces")).toBe(false);
		expect(partitionClauses([severity, route], "metrics")).toEqual({ active: [route], inactive: [severity] });
	});

	it("maps the lists to signals", () => {
		expect(filterSignalFor("spans")).toBe("traces");
		expect(filterSignalFor("exceptions")).toBe("traces");
		expect(filterSignalFor("logs")).toBe("logs");
		expect(filterSignalFor("metrics")).toBe("metrics");
		expect(filterSignalFor("sessions")).toBeNull();
	});
});

describe("include and exclude from a value", () => {
	const target = { scope: "attribute" as const, key: "http.route", value: "/orders" };

	it("adds an is clause, then joins it", () => {
		const once = applyValueFilter([], target, "include");
		expect(once).toEqual([{ scope: "attribute", key: "http.route", op: "is", values: ["/orders"] }]);
		const twice = applyValueFilter(once, { ...target, value: "/cart" }, "include");
		expect(twice).toEqual([{ scope: "attribute", key: "http.route", op: "is", values: ["/orders", "/cart"] }]);
		expect(valueFilterState(twice, target)).toBe("include");
	});

	it("excluding an included value flips it", () => {
		const included = applyValueFilter([], target, "include");
		const flipped = applyValueFilter(included, target, "exclude");
		expect(flipped).toEqual([{ scope: "attribute", key: "http.route", op: "is_not", values: ["/orders"] }]);
		expect(valueFilterState(flipped, target)).toBe("exclude");
	});

	it("leaves other fields alone", () => {
		expect(applyValueFilter([service], target, "exclude")).toEqual([service, { scope: "attribute", key: "http.route", op: "is_not", values: ["/orders"] }]);
	});
});

it("turns the older attribute filters into clauses", () => {
	expect(
		legacyCustomFiltersToClauses([
			{ attributeType: "ResourceAttributes", key: "host.name", value: "pod-1" },
			{ attributeType: "SpanAttributes", key: "http.route", value: "/x" },
			{ attributeType: "Field", key: "SpanName", value: "GET" },
			{ attributeType: "Field", key: "Nope", value: "x" },
			{ attributeType: "LogAttributes", key: "bad key", value: "x" },
		])
	).toEqual([
		{ scope: "resource", key: "host.name", op: "is", values: ["pod-1"] },
		{ scope: "attribute", key: "http.route", op: "is", values: ["/x"] },
		{ scope: "field", key: "span_name", op: "is", values: ["GET"] },
	]);
});
