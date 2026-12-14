/**
 * @jest-environment node
 *
 * SHIELD: app cost from the span rollups. Three things make the rollup read
 * give the same rows as the otel_traces read it replaces:
 *
 *   1. every rollup column it uses is filled by exactly the expression the raw
 *      read groups, filters or sums by (the views run schema.ts DIMENSIONS and
 *      MEASURES over each inserted span);
 *   2. the window is cut so whole hours come from the rollups and the partial
 *      hours at either edge from otel_traces with the raw read's own WHERE;
 *   3. anything the rollups cannot answer exactly reads otel_traces as before.
 *
 * Real-ClickHouse agreement is in trace-rollups.integration.test.ts.
 */
const mockCollector = jest.fn();
jest.mock("@/lib/platform/common", () => ({ dataCollector: (...a: unknown[]) => mockCollector(...a), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { EXCLUDE_CODING_AGENT_WHERE } from "@/helpers/server/platform";
import { getProviderKeyPath } from "@/lib/platform/llm/cost";
import { APP_NAME_SQL, CUSTOMER_SQL, readAppDaily, readAppUsage } from "@/lib/platform/spend/app-cost";
import { appCostExprs, appDailyRollupSql, appUsageRollupSql, ROLLUP_APP_SQL, rollupAppCostExprs } from "@/lib/platform/spend/app-cost-rollup";
import { clearCoverageCache, coverageFromRows, NO_COVERAGE } from "@/lib/platform/telemetry/trace-rollups/coverage";
import { DIMENSIONS, finiteFloat, MEASURES } from "@/lib/platform/telemetry/trace-rollups/schema";

const dim = (column: string) => DIMENSIONS.find((d) => d.column === column)!.expr;
const measure = (column: string) => MEASURES.find((m) => m.column === column)!.fromSpans;

describe("the rollup columns hold exactly what the raw read uses", () => {
	const e = appCostExprs();

	it("the app: APP_NAME_SQL's parts are the ServiceName, resource_service_name and application_name dimensions", () => {
		const overColumns = APP_NAME_SQL.replace(dim("resource_service_name"), "resource_service_name").replace(dim("application_name"), "application_name");
		expect(dim("ServiceName")).toBe("ServiceName");
		expect(overColumns).toBe(ROLLUP_APP_SQL);
	});

	it("the customer is the customer dimension", () => {
		expect(dim("customer")).toBe(CUSTOMER_SQL);
	});

	it("the model and the provider are the model and provider dimensions, nested the same way", () => {
		const rollup = rollupAppCostExprs(e)!;
		expect(rollup).not.toBeNull();
		expect(dim(rollup.model)).toBe(e.model);
		const { paths, keyPath } = getProviderKeyPath();
		expect(paths).toEqual([dim("provider_name"), dim("provider_system")]);
		expect(rollup.provider.replace(/provider_name/g, dim("provider_name")).replace(/provider_system/g, dim("provider_system"))).toBe(keyPath);
	});

	it("priced and not a coding agent are the has_cost and is_coding_agent dimensions", () => {
		expect(dim("has_cost")).toBe(`toUInt8(notEmpty(${e.cost}))`);
		expect(dim("is_coding_agent")).toBe(`toUInt8(NOT (${EXCLUDE_CODING_AGENT_WHERE}))`);
	});

	it("the amount and the tokens are the measures' own sums", () => {
		expect(measure("cost_sum")).toBe(`sum(${finiteFloat(e.cost)})`);
		expect(measure("tokens_input")).toBe(`sum(toInt64OrZero(${e.input}))`);
		expect(measure("tokens_output")).toBe(`sum(toInt64OrZero(${e.output}))`);
	});

	it("refuses when the mapping reads an attribute the rollups do not keep", () => {
		expect(rollupAppCostExprs({ ...e, cost: "SpanAttributes['my.cost']" })).toBeNull();
		expect(rollupAppCostExprs({ ...e, model: "SpanAttributes['gen_ai.response.model']" })).toBeNull();
		expect(rollupAppCostExprs({ ...e, input: "SpanAttributes['prompt_tokens']" })).toBeNull();
	});
});

const DAY = 86_400;
const T0 = Date.UTC(2026, 10, 10, 12, 30, 0) / 1000; // 12:30 UTC
const covered = coverageFromRows([
	{ target: "rollup_1h", kind: "live", day_s: T0 - 40 * DAY, min_value: T0 - 40 * DAY, last_value: T0 - 40 * DAY },
	{ target: "rollup_1d", kind: "through", day_s: 0, min_value: Math.floor(T0 / DAY) * DAY, last_value: Math.floor(T0 / DAY) * DAY },
]);
const RAW_WHERE = "RAW_WINDOW_AND_FILTERS";
const raw = { app: APP_NAME_SQL, customer: CUSTOMER_SQL };
const query = (startS: number, endS: number, extra: Record<string, unknown> = {}) => ({
	tracesTable: "otel_traces",
	start: new Date(startS * 1000),
	end: new Date(endS * 1000),
	rawWhere: RAW_WHERE,
	coverage: covered,
	byCustomer: false,
	raw,
	...extra,
});

describe("planning a read", () => {
	it("cuts a week into raw edges, hours and days, with the raw read's own WHERE on the edges", () => {
		const sql = appUsageRollupSql(query(T0 - 7 * DAY, T0))!.sql;
		const parts = sql.split("UNION ALL");
		expect(parts[0]).toContain("FROM otel_traces WHERE (RAW_WINDOW_AND_FILTERS)");
		expect(sql).toContain("FROM shield360_trace_rollup_1h");
		expect(sql).toContain("FROM shield360_trace_rollup_1d");
		expect(parts[parts.length - 1]).toContain("FROM otel_traces WHERE (RAW_WINDOW_AND_FILTERS)");
		// Every rollup part keeps only priced, non coding-agent spans.
		for (const part of parts.filter((p) => p.includes("shield360_trace_rollup"))) expect(part).toContain("has_cost = 1 AND is_coding_agent = 0");
		expect(sql).toContain("sum(cost_sum) AS p_costSum");
		expect(sql).toContain(`sum(${finiteFloat(appCostExprs().cost)}) AS p_costSum`);
		expect(sql).toMatch(/GROUP BY k_app, k_provider, k_model/);
		expect(sql).not.toContain("k_customer");
	});

	it("groups by customer and narrows to an app and a customer when asked", () => {
		const sql = appUsageRollupSql(query(T0 - 7 * DAY, T0, { byCustomer: true, app: "shop", customer: "acme" }))!.sql;
		expect(sql).toMatch(/GROUP BY k_app, k_customer, k_provider, k_model/);
		expect(sql).toContain(`${ROLLUP_APP_SQL} = {app:String}`);
		expect(sql).toContain("customer = {customer:String}");
		expect(sql).toContain(`${CUSTOMER_SQL} AS k_customer`);
		expect(sql).toContain("customer AS k_customer");
	});

	it("reads otel_traces for a short window, hours the rollups do not hold, or a mapping they cannot follow", () => {
		expect(appUsageRollupSql(query(T0 - 2 * 3600, T0))).toBeNull();
		expect(appUsageRollupSql(query(T0 - 7 * DAY, T0, { coverage: NO_COVERAGE }))).toBeNull();
		const late = coverageFromRows([{ target: "rollup_1h", kind: "live", day_s: T0 - DAY, min_value: T0 - DAY, last_value: T0 - DAY }]);
		expect(appUsageRollupSql(query(T0 - 7 * DAY, T0, { coverage: late }))).toBeNull();
		expect(appUsageRollupSql(query(T0 - 7 * DAY, T0), { ...appCostExprs(), cost: "SpanAttributes['x']" })).toBeNull();
	});

	it("cuts days in UTC from the daily table, in a whole-hour zone from hours only, and refuses a half-hour zone", () => {
		const utc = appDailyRollupSql({ ...query(T0 - 7 * DAY, T0), zone: "UTC" })!.sql;
		expect(utc).toContain("shield360_trace_rollup_1d");
		expect(utc).toContain("toString(toDate(Timestamp, {zone:String})) AS k_day");
		const ny = appDailyRollupSql({ ...query(T0 - 7 * DAY, T0), zone: "America/New_York" })!.sql;
		expect(ny).not.toContain("shield360_trace_rollup_1d");
		expect(ny).toContain("toString(toDate(hour, {zone:String})) AS k_day");
		expect(appDailyRollupSql({ ...query(T0 - 7 * DAY, T0), zone: "Asia/Kolkata" })).toBeNull();
	});
});

describe("readAppUsage and readAppDaily", () => {
	const window = { start: new Date((T0 - 7 * DAY) * 1000), end: new Date(T0 * 1000) };
	const stateRows = [
		{ target: "rollup_1h", kind: "live", day_s: T0 - 40 * DAY, min_value: T0 - 40 * DAY, last_value: T0 - 40 * DAY },
	];
	const ORIGINAL = process.env.SHIELD360_TRACE_ROLLUPS;
	beforeEach(() => {
		mockCollector.mockReset();
		clearCoverageCache();
	});
	afterAll(() => {
		process.env.SHIELD360_TRACE_ROLLUPS = ORIGINAL;
	});

	function respond(rollupResult: { data?: unknown; err?: unknown }) {
		mockCollector.mockImplementation(async (body: { query: string }) => {
			if (body.query.includes("shield360_trace_rollup_state")) return { data: stateRows };
			if (body.query.includes("UNION ALL")) return rollupResult;
			return { data: [{ app: "raw-app", provider: "openai", model: "gpt-5", amount: "1.5", calls: "3", tokens: "30" }] };
		});
	}

	it("reads the rollups, with the bound parameters, when they are on and hold the window", async () => {
		process.env.SHIELD360_TRACE_ROLLUPS = "on";
		respond({ data: [{ app: "shop", customer: "acme", provider: "openai", model: "gpt-5", amount: "2.25", calls: "9", tokens: "900" }] });
		const rows = await readAppUsage("cfg-a", window, { byCustomer: true });
		expect(rows).toEqual([{ app: "shop", customer: "acme", provider: "openai", model: "gpt-5", vendor: expect.any(String), amount: 2.25, calls: 9, tokens: 900 }]);
		const hybrid = mockCollector.mock.calls.find(([body]) => body.query.includes("UNION ALL"))![0];
		expect(hybrid.query_params).toMatchObject({ start: window.start.toISOString(), end: window.end.toISOString() });
		expect(mockCollector.mock.calls.some(([body]) => !body.query.includes("UNION ALL") && body.query.includes("FROM otel_traces WHERE"))).toBe(false);
	});

	it("falls back to otel_traces when the rollup read fails, and when rollups are off", async () => {
		process.env.SHIELD360_TRACE_ROLLUPS = "on";
		respond({ err: "Missing columns: 'customer'" });
		expect((await readAppUsage("cfg-a", window))[0]).toMatchObject({ app: "raw-app", amount: 1.5 });
		mockCollector.mockClear();
		process.env.SHIELD360_TRACE_ROLLUPS = "";
		respond({ data: [] });
		expect((await readAppUsage("cfg-a", window))[0]).toMatchObject({ app: "raw-app" });
		expect(mockCollector.mock.calls.some(([body]) => body.query.includes("shield360_trace_rollup"))).toBe(false);
	});

	it("sums the raw read the way the rollups do", async () => {
		process.env.SHIELD360_TRACE_ROLLUPS = "";
		respond({ data: [] });
		await readAppUsage("cfg-a", window);
		await readAppDaily("cfg-a", window);
		const e = appCostExprs();
		for (const [body] of mockCollector.mock.calls) expect(body.query).toContain(`sum(${finiteFloat(e.cost)}) AS amount`);
		expect(mockCollector.mock.calls[0][0].query).toContain(`sum(toInt64OrZero(${e.input}) + toInt64OrZero(${e.output})) AS tokens`);
	});
});
