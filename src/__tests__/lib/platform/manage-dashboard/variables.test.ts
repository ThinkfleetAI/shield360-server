/**
 * SHIELD: dashboard variables — definitions are checked, $name becomes a
 * bound parameter (never pasted into SQL), chosen values are kept only when
 * allowed, and the choice round-trips through the URL.
 */
import {
	BUILT_IN_QUERIES,
	optionsFromRows,
	parseVariables,
	queryWithSelection,
	readStoredVariables,
	referencedVariables,
	resolveSelection,
	selectionFromQuery,
	substituteVariables,
	type DashboardVariable,
} from "@/lib/platform/manage-dashboard/variables";
import { bindFilterPlaceholders, validateWidgetSql } from "@/lib/platform/manage-dashboard/widget-sql-safety";

const service: DashboardVariable = { name: "service", label: "Service", kind: "service", multi: true, includeAll: true };
const tier: DashboardVariable = { name: "tier", label: "Tier", kind: "custom", values: ["gold", "free"], multi: false, includeAll: false };

describe("parseVariables", () => {
	it("accepts built-in, custom and query variables", () => {
		const out = parseVariables([
			{ name: "service", kind: "service", multi: true, includeAll: true },
			{ name: "tier", label: "Tier", kind: "custom", values: ["gold", " free ", "gold"] },
			{ name: "team", kind: "query", query: "SELECT DISTINCT ResourceAttributes['team'] FROM otel_traces WHERE Timestamp >= now() - INTERVAL 1 DAY LIMIT 50" },
		]);
		expect(out).toEqual({
			variables: [
				{ name: "service", label: "service", kind: "service", multi: true, includeAll: true },
				{ name: "tier", label: "Tier", kind: "custom", values: ["gold", "free"], multi: false, includeAll: false },
				expect.objectContaining({ name: "team", kind: "query" }),
			],
		});
	});

	it("refuses bad names, duplicates, unknown kinds, writes and variables inside a variable's query", () => {
		expect(parseVariables("x")).toEqual({ error: { code: "not_list" } });
		expect(parseVariables([{ name: "Bad-Name", kind: "service" }])).toMatchObject({ error: { code: "name" } });
		expect(parseVariables([{ name: "vars", kind: "service" }])).toMatchObject({ error: { code: "name" } });
		expect(parseVariables([{ name: "a", kind: "service" }, { name: "a", kind: "model" }])).toMatchObject({ error: { code: "duplicate", index: 1 } });
		expect(parseVariables([{ name: "a", kind: "shell" }])).toMatchObject({ error: { code: "kind" } });
		expect(parseVariables([{ name: "a", kind: "query", query: "DROP TABLE otel_traces" }])).toMatchObject({ error: { code: "query" } });
		expect(parseVariables([{ name: "a", kind: "query", query: "SELECT 1 FROM url('http://x', CSV, 'a String')" }])).toMatchObject({ error: { code: "query" } });
		expect(parseVariables([{ name: "a", kind: "query", query: "SELECT ServiceName FROM otel_traces WHERE ServiceName = $b" }])).toMatchObject({ error: { code: "query" } });
		expect(parseVariables([{ name: "a", kind: "custom", values: [] }])).toMatchObject({ error: { code: "values" } });
		expect(parseVariables(Array.from({ length: 11 }, (_, i) => ({ name: `v${i}`, kind: "service" })))).toEqual({ error: { code: "too_many" } });
	});

	it("reads stored JSON leniently", () => {
		expect(readStoredVariables("not json")).toEqual([]);
		expect(readStoredVariables(JSON.stringify([service]))).toEqual([service]);
		expect(readStoredVariables(undefined)).toEqual([]);
	});
});

describe("built-in queries", () => {
	it("each pass the widget statement check and are bounded by time and LIMIT", () => {
		for (const sql of Object.values(BUILT_IN_QUERIES)) {
			expect(validateWidgetSql(sql)).toEqual({ valid: true });
			expect(sql).toMatch(/INTERVAL \d+ DAY/);
			expect(sql).toMatch(/LIMIT 200$/);
		}
	});
});

describe("substituteVariables", () => {
	it("turns $name into a bound parameter, as a list for multi or All", () => {
		const sql = substituteVariables("SELECT count() FROM otel_traces WHERE ServiceName IN $service AND tier = '$tier' AND note = 'costs $5' -- $service", ["service", "tier"]);
		expect(sql).toBe("SELECT count() FROM otel_traces WHERE ServiceName IN {{filter.vars.service}} AND tier = '{{filter.vars.tier}}' AND note = 'costs $5' -- $service");
		const bound = bindFilterPlaceholders(sql, { vars: { service: ["checkout", "x') OR 1=1 --"], tier: "gold'" } });
		expect(bound.query).toBe("SELECT count() FROM otel_traces WHERE ServiceName IN {shield360_f0:Array(String)} AND tier = {shield360_f1:String} AND note = 'costs $5' -- $service");
		expect(bound.params).toEqual({ shield360_f0: ["checkout", "x') OR 1=1 --"], shield360_f1: "gold'" });
	});

	it("leaves unknown names, and a ${name} form works too", () => {
		expect(substituteVariables("SELECT $other, ${service}", ["service"])).toBe("SELECT $other, {{filter.vars.service}}");
		expect(referencedVariables("SELECT 1 WHERE a = $x AND b = '$y' AND c = 'z $w'")).toEqual(new Set(["x", "y"]));
	});
});

describe("resolveSelection", () => {
	const allowed = { service: ["checkout", "search"], tier: ["gold", "free"] };
	it("drops chosen values off the allowed list", () => {
		expect(resolveSelection([service, tier], allowed, { service: ["checkout", "evil"], tier: ["platinum"] })).toEqual({ service: ["checkout"], tier: "gold" });
	});
	it("reads nothing chosen as All for an All-capable variable, else the first value", () => {
		expect(resolveSelection([service, tier], allowed, {})).toEqual({ service: ["checkout", "search"], tier: "gold" });
		expect(resolveSelection([service], { service: [] }, { service: ["x"] })).toEqual({ service: [] });
	});
	it("ignores a malformed selection", () => {
		expect(resolveSelection([tier], allowed, { tier: "free" })).toEqual({ tier: "gold" });
		expect(resolveSelection([tier], allowed, [["tier", ["free"]]])).toEqual({ tier: "gold" });
	});
});

describe("options and the URL", () => {
	it("take the first column of each row, distinct and bounded", () => {
		expect(optionsFromRows([{ value: "a" }, { value: "a" }, { value: "b" }, { value: null }, { value: "c\nd" }])).toEqual(["a", "b"]);
	});
	it("round-trip a selection through the query string, keeping other keys", () => {
		const q = queryWithSelection(new URLSearchParams("tab=x&var-old=1"), [service, tier], { service: ["a", "b"], tier: ["gold"] });
		expect(q).toBe("tab=x&var-service=a&var-service=b&var-tier=gold");
		expect(selectionFromQuery(new URLSearchParams(q), [service, tier])).toEqual({ service: ["a", "b"], tier: ["gold"] });
	});
});
