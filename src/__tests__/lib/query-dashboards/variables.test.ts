/**
 * @jest-environment node
 *
 * SHIELD: query dashboards — variables are written into a label matcher's
 * value as a PromQL string literal and bound by the engine as a ClickHouse
 * parameter: a chosen value can never change the query's shape or reach SQL
 * as text.
 */
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/rbac/permissions", () => {
	const allows = (grants: Iterable<string>, key: string) => new Set(Array.from(grants)).has(key);
	return { allows, allowsOrganisationWide: (p: { permissions: Iterable<string> }, key: string) => allows(p.permissions, key), currentPrincipal: jest.fn() };
});
jest.mock("@/lib/workspaces/groups", () => ({ groupWorkspacesFor: jest.fn(async () => []) }));
jest.mock("@/lib/modules/entitlements", () => ({ modulesEnforced: () => false, holdsModule: jest.fn(async () => true) }));

import { panelRequest } from "@/lib/query-dashboards/definition";
import { QueryDashboardError } from "@/lib/query-dashboards/errors";
import { escapeRegex, optionsFromSeries, parseVariables, referencedVariables, resolvedValues, substituteVariables, variableOptionsExpr, type QdVariable } from "@/lib/query-dashboards/variables";
import { parsePromQl } from "@/lib/query/promql/parse";
import { selectorsOf } from "@/lib/query/promql/ast";
import { parseQueryRequest, runQueries } from "@/lib/query/run";
import type { BuiltSql } from "@/lib/query/sql";

const APP: QdVariable = { name: "app", label: "App", kind: "custom", values: ["checkout", "billing"], multi: true, includeAll: true };
const ONE: QdVariable = { name: "service", label: "Service", kind: "custom", values: ["api"], multi: false, includeAll: false };

const matchersOf = (expr: string) => selectorsOf(parsePromQl(expr)).flatMap((s) => s.sel.matchers);

const HOSTILE = ['"} or 1=1 --', "a\\\"b", "x'); DROP TABLE t; --", "line\nbreak", "$app", "{{x}}", "a|b.*", "`raw`"];

describe("substitution", () => {
	it("writes a single value into = and != matchers as itself", () => {
		const out = substituteVariables('sum(rate(spans_total{service="$service", kind!="$service"}[5m]))', [ONE], { service: ["api"] });
		expect(matchersOf(out)).toEqual([
			{ label: "service", op: "=", value: "api" },
			{ label: "kind", op: "!=", value: "api" },
		]);
	});

	it.each(HOSTILE)("keeps the hostile value %j as one matcher value, exactly", (value) => {
		const out = substituteVariables('sum(increase(rasp_events_total{app="$app", rule="r1"}[5m]))', [{ ...APP, multi: false }], { app: [value] });
		// Still one selector, with the same two matchers, the value unchanged.
		expect(matchersOf(out)).toEqual([
			{ label: "app", op: "=", value },
			{ label: "rule", op: "=", value: "r1" },
		]);
	});

	it("escapes regex metacharacters, so a value matches only itself in =~", () => {
		const out = substituteVariables('rasp_events_total{app=~"$app"}', [{ ...APP, multi: false }], { app: ["a.b|c"] });
		const [m] = matchersOf(out);
		expect(m).toEqual({ label: "app", op: "=~", value: escapeRegex("a.b|c") });
		expect(new RegExp(`^(?:${m.value})$`).test("a.b|c")).toBe(true);
		expect(new RegExp(`^(?:${m.value})$`).test("aXb")).toBe(false);
	});

	it("turns several values into an escaped alternation, and a negative matcher into !~", () => {
		const out = substituteVariables('rasp_events_total{app="$app", route!="${app}"}', [APP], { app: ["checkout", "a+b"] });
		expect(matchersOf(out)).toEqual([
			{ label: "app", op: "=~", value: "checkout|a\\+b" },
			{ label: "route", op: "!~", value: "checkout|a\\+b" },
		]);
	});

	it("reads All (or nothing chosen) as no filter", () => {
		const out = substituteVariables('rasp_events_total{app="$app"}', [APP], {});
		expect(matchersOf(out)).toEqual([{ label: "app", op: "=~", value: ".*" }]);
		expect(resolvedValues(APP, { app: [] })).toBe("all");
		// A variable without All takes its first option.
		expect(resolvedValues(ONE, {})).toEqual(["api"]);
	});

	it("leaves an expression without variables untouched, and refuses an unknown variable", () => {
		expect(substituteVariables("sum(rate(spans_total[5m]))", [], {})).toBe("sum(rate(spans_total[5m]))");
		expect(() => substituteVariables('spans_total{service="$nope"}', [ONE], {})).toThrow(QueryDashboardError);
		expect(referencedVariables('spans_total{service="$service", "x.y"=~"${app}", kind="$"}')).toEqual(new Set(["service", "app"]));
	});

	it("does not treat $ outside a matcher's value as a variable: the parser refuses it", () => {
		const out = substituteVariables("rate(spans_total[$range])", [ONE], {});
		expect(() => parsePromQl(out)).toThrow();
	});

	it("substitutes builder filters the same way", () => {
		const body = panelRequest(
			{ queries: [{ name: "A", type: "builder", source: "rasp_events_total", filters: [{ label: "app", op: "=", value: "$app" }], fn: "increase", range: "5m", aggregate: "sum", by: [] }], formulas: [] },
			{ start: 0, end: 60, step: 60 },
			[{ ...APP, multi: false }],
			{ app: ['x"}'] }
		);
		expect(matchersOf(body.queries[0].expr)).toEqual([{ label: "app", op: "=", value: 'x"}' }]);
	});
});

describe("binding", () => {
	const principal = { userId: "u1", organisationId: "org1", roleKey: "custom", permissions: new Set(["workspace.security", "compliance.dataprotection.view"]) };

	async function sqlFor(value: string): Promise<BuiltSql[]> {
		const calls: BuiltSql[] = [];
		const body = panelRequest({ queries: [{ name: "A", type: "promql", expr: 'sum(increase(rasp_events_total{app="$app"}[5m]))' }], formulas: [] }, { start: 1_700_000_000, end: 1_700_003_600, step: 60 }, [{ ...APP, multi: false }], { app: [value] });
		await runQueries(parseQueryRequest(body), {
			tenant: "cfg_org1",
			principal,
			reveal: { person: false, address: false },
			salt: "salt",
			fetch: async (built) => {
				calls.push(built);
				return [];
			},
			otelCatalog: async () => [],
		});
		return calls;
	}

	it("sends the chosen value to ClickHouse as a bound parameter; the SQL text never changes", async () => {
		const plain = await sqlFor("checkout");
		expect(plain).toHaveLength(1);
		expect(Object.values(plain[0].params)).toContain("checkout");
		for (const value of HOSTILE) {
			const hostile = await sqlFor(value);
			expect(hostile[0].sql).toBe(plain[0].sql);
			expect(hostile[0].sql).not.toContain(value);
			expect(Object.values(hostile[0].params)).toContain(value);
		}
	});
});

describe("definitions", () => {
	it("checks names, lists and sources", () => {
		expect(parseVariables([APP, { name: "svc", kind: "query", source: "spans_total", labelKey: "service", multi: false, includeAll: true }])).toHaveLength(2);
		for (const bad of [
			[{ name: "Bad Name", kind: "custom", values: ["a"] }],
			[{ name: "a", kind: "custom", values: [] }],
			[APP, APP],
			[{ name: "q", kind: "query", source: "spans_total", labelKey: "1abc" }],
			[{ name: "q", kind: "sql", query: "SELECT 1" }],
			"not a list",
		]) {
			expect(() => parseVariables(bad)).toThrow(QueryDashboardError);
		}
	});

	it("reads a query variable's options from the engine: the label's values, sorted and distinct", () => {
		expect(variableOptionsExpr({ name: "svc", label: "s", kind: "query", source: "spans_total", labelKey: "service", multi: false, includeAll: true })).toBe("count by (service) (count_over_time(spans_total[1h]))");
		expect(optionsFromSeries([{ labels: { service: "b" } }, { labels: { service: "a" } }, { labels: { service: "b" } }, { labels: {} }], "service")).toEqual(["a", "b"]);
	});
});
