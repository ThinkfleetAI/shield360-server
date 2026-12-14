jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/workspaces/groups", () => ({ groupWorkspacesFor: jest.fn(async () => []) }));
jest.mock("@/lib/modules/entitlements", () => ({ modulesEnforced: () => false, holdsModule: jest.fn(async () => true) }));
jest.mock("@/lib/alerts/scope", () => ({
	AlertError: class AlertError extends Error {
		constructor(
			message: string,
			readonly status = 400
		) {
			super(message);
		}
	},
}));
jest.mock("@/lib/rbac/permissions", () => {
	const allows = (grants: Iterable<string>, key: string) => new Set(Array.from(grants)).has(key);
	return { allows, allowsOrganisationWide: (p: { permissions: Iterable<string> }, key: string) => allows(p.permissions, key), currentPrincipal: jest.fn() };
});

import { compareThreshold, parseQueryThresholdParams, reducePoints, stepSecondsFor } from "@/lib/alerts/rules/query-threshold-shared";
import { checkQueryRuleAccess, readQueryThresholdRule } from "@/lib/alerts/rules/query-threshold";
import { parseRuleInput, RULE_TYPE_DEFINITIONS } from "@/lib/alerts/rules/types";

// SHIELD: query-threshold rules — what a migrated Datadog monitor becomes.

describe("query-threshold rule params", () => {
	it("checks the query with the engine's parser and the rest of the params", () => {
		const ok = { expr: "avg(system_cpu_load_average_1m)", reduce: "avg", windowMinutes: 5, op: ">", threshold: 4 };
		expect(parseQueryThresholdParams(ok)).toEqual([null, ok]);
		expect(parseQueryThresholdParams({ ...ok, expr: "sum(" })[0]).toMatch(/query engine/);
		expect(parseQueryThresholdParams({ ...ok, expr: "" })[0]).toBeTruthy();
		expect(parseQueryThresholdParams({ ...ok, reduce: "p99" })[0]).toBeTruthy();
		expect(parseQueryThresholdParams({ ...ok, op: "=>" })[0]).toBeTruthy();
		expect(parseQueryThresholdParams({ ...ok, windowMinutes: 0 })[0]).toBeTruthy();
		expect(parseQueryThresholdParams({ ...ok, windowMinutes: 2000 })[0]).toBeTruthy();
		expect(parseQueryThresholdParams({ ...ok, threshold: "x" })[0]).toBeTruthy();
		expect(RULE_TYPE_DEFINITIONS.query_threshold).toMatchObject({ kind: "query.threshold", cadence: "schedule", everyMinutes: 5 });
		const [err, input] = parseRuleInput({ name: "Load", type: "query_threshold", params: ok, severity: "critical", cooldownMinutes: 30 });
		expect(err).toBeNull();
		expect(input).toMatchObject({ type: "query_threshold", severity: "critical", cooldownMinutes: 30 });
	});

	it("reduces and compares like a Datadog monitor's time aggregation", () => {
		expect(reducePoints("avg", [1, null, 3, "NaN"])).toBe(2);
		expect(reducePoints("sum", [1, 2, 3])).toBe(6);
		expect(reducePoints("max", [1, 5, 3])).toBe(5);
		expect(reducePoints("min", [4, 2, 3])).toBe(2);
		expect(reducePoints("last", [4, 2, null])).toBe(2);
		expect(reducePoints("avg", [null])).toBeNull();
		expect(compareThreshold(">=", 5, 5)).toBe(true);
		expect(compareThreshold("<", 5, 5)).toBe(false);
		expect(stepSecondsFor(5)).toBe(60);
		expect((1440 * 60) / stepSecondsFor(1440)).toBeLessThanOrEqual(1_100);
	});
});

describe("reading a query-threshold rule", () => {
	const rule = { name: "High load", organisationId: "o1", databaseConfigId: "db1", createdByUserId: "u1", params: { expr: 'avg by ("host.name") (system_cpu_load_average_1m)', reduce: "avg", windowMinutes: 10, op: ">", threshold: 4 } };
	const principal = { userId: "u1", organisationId: "o1", permissions: ["metrics.read"] };

	it("reads as the rule's creator over the window and names the worst breaching series", async () => {
		const run = jest.fn(async () => ({
			series: [
				{ labels: { "host.name": "web-1" }, values: [5, 6, 7] },
				{ labels: { "host.name": "web-2" }, values: [1, 1, 1] },
				{ labels: { "host.name": "web-3" }, values: [9, 9, null] },
			],
		}));
		const principalFor = jest.fn(async () => principal);
		const now = new Date("2026-11-18T12:00:00Z");
		const reading = await readQueryThresholdRule(rule, now, { run, principalFor });
		expect(principalFor).toHaveBeenCalledWith("u1", "db1");
		expect(run).toHaveBeenCalledWith(expect.objectContaining({ start: now.getTime() / 1000 - 600, end: now.getTime() / 1000, step: 60 }), expect.objectContaining({ tenant: "db1", principal }));
		expect(reading).toMatchObject({ breached: true, value: 9, attributes: { breaching: 2, series: 3 } });
		expect(reading.title).toMatch(/High load: 9 > 4 \(host\.name=web-3\), and 1 more/);
	});

	it("is clear when no series breaches, and stops when the creator lost access", async () => {
		const clear = await readQueryThresholdRule(rule, new Date(), { run: async () => ({ series: [{ labels: {}, values: [1] }] }), principalFor: async () => principal });
		expect(clear.breached).toBe(false);
		await expect(readQueryThresholdRule(rule, new Date(), { run: jest.fn(), principalFor: async () => null })).rejects.toThrow(/can no longer read/);
		await expect(readQueryThresholdRule({ ...rule, createdByUserId: null }, new Date(), { run: jest.fn() })).rejects.toThrow();
	});
});

describe("saving a query-threshold rule", () => {
	it("refuses a query naming a source the person cannot read", async () => {
		const engineeringOnly = { userId: "u1", organisationId: "o1", permissions: ["metrics.read", "traces.read"] };
		await expect(checkQueryRuleAccess({ userId: "u1", databaseConfigId: "db1" }, { expr: "sum(rate(spans_total[5m]))" }, { principalFor: async () => engineeringOnly })).resolves.toBeUndefined();
		await expect(checkQueryRuleAccess({ userId: "u1", databaseConfigId: "db1" }, { expr: "sum(rate(edge_events_total[5m]))" }, { principalFor: async () => engineeringOnly })).rejects.toMatchObject({ status: 403 });
		await expect(checkQueryRuleAccess({ userId: "u1", databaseConfigId: "db1" }, { expr: "up" }, { principalFor: async () => null })).rejects.toMatchObject({ status: 403 });
	});
});
