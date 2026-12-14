/**
 * @jest-environment node
 *
 * SHIELD: span rollups and the trace index against a real ClickHouse. Skipped
 * unless SHIELD360_TEST_CLICKHOUSE_URL is set (for example
 * http://default:password@localhost:8123).
 *
 * Writes a week of varied spans into a scratch database — some before the
 * migration (so only the backfill can know them), some after (so the views
 * fill them) — runs the migration's DDL and the backfill exactly as the job
 * does, and then reads the same questions twice through the product's own
 * functions: once with rollups off (otel_traces, as before) and once with them
 * on. The answers must match: counts exactly, sums and averages to rounding,
 * percentiles to t-digest accuracy, list pages row for row.
 */
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import type { MetricParams } from "@/lib/platform/common";

const URL_ = process.env.SHIELD360_TEST_CLICKHOUSE_URL;
const DB = "s360_rollups_it";
const queries: string[] = [];
let client: ClickHouseClient;

async function runSql(query: string, query_params?: Record<string, unknown>) {
	queries.push(query);
	try {
		const result = await client.query({ query, query_params, format: "JSONEachRow" });
		return { err: null, data: await result.json() };
	} catch (error) {
		return { err: String(error), data: [] };
	}
}
async function execSql(query: string) {
	queries.push(query);
	try {
		await client.command({ query });
		return { err: null, data: {} };
	} catch (error) {
		return { err: String(error), data: [] };
	}
}

jest.mock("@/lib/platform/common", () => {
	const actual = jest.requireActual("@/lib/platform/common");
	// Bound parameters go through, as the real dataCollector sends them.
	const route = (params: { query?: string; query_params?: Record<string, unknown> }, type?: string) =>
		type === "exec" || type === "command" ? execSql(String(params.query)) : runSql(String(params.query), params.query_params);
	return {
		...actual,
		dataCollector: jest.fn(route),
		connectorDataCollector: jest.fn(route),
		connectorReadDataCollector: jest.fn(route),
		intelligenceDataCollector: jest.fn(route),
	};
});
jest.mock("@/lib/platform/traces/clickhouse-read", () => {
	const actual = jest.requireActual("@/lib/platform/traces/clickhouse-read");
	return {
		...actual,
		traceReadScope: jest.fn(async () => ({ table: `${"s360_rollups_it"}.otel_traces`, where: "1 = 1" })),
		queryScopedTracesSql: jest.fn((query: string) => runSql(query)),
	};
});
jest.mock("@/lib/platform/llm/external", () => ({ externalCostByApplication: jest.fn(async () => null) }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
const mockConfigById = jest.fn(async (..._a: unknown[]): Promise<unknown> => null);
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdForBackground: jest.fn(async () => null),
	getDBConfigByUser: jest.fn(async () => null),
	getDBConfigByIdInternal: (...a: unknown[]) => mockConfigById(...a),
}));

const HOUR = 3600;
const DAY = 86_400;

/** Deterministic pseudo-random numbers. */
function rng(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (s * 1664525 + 1013904223) >>> 0;
		return s / 2 ** 32;
	};
}

function spans(count: number, from: number, to: number, seed: number) {
	const r = rng(seed);
	const pick = <T,>(list: T[]) => list[Math.floor(r() * list.length)];
	const rows = [];
	for (let i = 0; i < count; i += 1) {
		const ts = from + r() * (to - from);
		const service = pick(["checkout", "search", "support-bot", ""]);
		const resource: Record<string, string> = {};
		if (r() < 0.8 && service) resource["service.name"] = service;
		const env = pick(["prod", "staging", ""]);
		if (env && r() < 0.7) resource["deployment.environment"] = env;
		const attrs: Record<string, string> = {};
		if (env && !resource["deployment.environment"]) attrs["gen_ai.environment"] = env;
		const op = pick(["chat", "chat", "embeddings", "vectordb", ""]);
		if (op) attrs["gen_ai.operation.name"] = op;
		const model = pick(["gpt-5", "claude-5", "llama", ""]);
		if (model) attrs["gen_ai.request.model"] = model;
		const provider = pick(["openai", "anthropic", ""]);
		if (provider) attrs[r() < 0.5 ? "gen_ai.provider.name" : "gen_ai.system"] = provider;
		if (r() < 0.1) attrs["coding_agent.client"] = "cursor";
		if (r() < 0.6) attrs["gen_ai.usage.cost"] = r() < 0.05 ? "n/a" : (r() * 0.02).toFixed(6);
		if (r() < 0.6) attrs["gen_ai.usage.total_tokens"] = String(Math.floor(r() * 4000));
		if (r() < 0.2) attrs["gen_ai.application_name"] = pick(["portal", "ops"]);
		// SHIELD: app cost — tokens and the end customer, on the span or its resource.
		if (r() < 0.5) attrs["gen_ai.usage.input_tokens"] = String(Math.floor(r() * 3000));
		if (r() < 0.5) attrs["gen_ai.usage.output_tokens"] = String(Math.floor(r() * 1000));
		const customer = pick(["acme", "globex", ""]);
		if (customer) (r() < 0.5 ? attrs : resource)["shield360.customer.tenant_id"] = customer;
		const seconds = Math.floor(ts);
		const nanos = Math.floor((ts - seconds) * 1e9);
		rows.push({
			Timestamp: `${new Date(seconds * 1000).toISOString().slice(0, 19).replace("T", " ")}.${String(nanos).padStart(9, "0")}`,
			TraceId: `t${seed}-${Math.floor(i / 3)}`,
			SpanId: `s${seed}-${i}`,
			SpanName: pick(["chat gpt-5", "embeddings", "retrieve", "coding_agent.tool"]),
			ServiceName: service,
			ResourceAttributes: resource,
			SpanAttributes: attrs,
			Duration: Math.floor(r() * 5e9),
			StatusCode: pick(["STATUS_CODE_OK", "STATUS_CODE_UNSET", "STATUS_CODE_ERROR", "Error"]),
		});
	}
	return rows;
}

const close = (a: unknown, b: unknown, tolerance = 1e-6) => {
	const x = Number(a);
	const y = Number(b);
	if (!Number.isFinite(x) || !Number.isFinite(y)) return String(a) === String(b);
	return Math.abs(x - y) <= tolerance * Math.max(1, Math.abs(x), Math.abs(y));
};

function expectRowsClose(raw: Record<string, unknown>[], rolled: Record<string, unknown>[], tolerance = 1e-5) {
	const key = (row: Record<string, unknown>) =>
		JSON.stringify(Object.entries(row).filter(([, v]) => typeof v === "string" && !/^-?\d+(\.\d+)?(e-?\d+)?$/i.test(v as string)));
	const sortRows = (rows: Record<string, unknown>[]) => [...rows].sort((a, b) => key(a).localeCompare(key(b)));
	const a = sortRows(raw);
	const b = sortRows(rolled);
	expect(b.length).toBe(a.length);
	a.forEach((row, i) => {
		for (const [column, value] of Object.entries(row)) {
			if (!close(value, b[i][column], tolerance)) {
				throw new Error(`column ${column}: raw ${JSON.stringify(row)} vs rollup ${JSON.stringify(b[i])}`);
			}
		}
	});
}

(URL_ ? describe : describe.skip)("span rollups and the trace index on ClickHouse", () => {
	const now = Math.floor(Date.now() / 1000);
	const today = Math.floor(now / DAY) * DAY;

	// Imported after the mocks.
	const { otelTableQueries } = require("@/lib/platform/otlp/schema");
	const { SPAN_ENVIRONMENT_COLUMN_QUERIES } = require("@/lib/platform/otlp/environment-column");
	const { installOnDatabase, installTraceRollups } = require("@/lib/platform/telemetry/trace-rollups/install");
	const { backfillTenant, backfillLimits } = require("@/lib/platform/telemetry/trace-rollups/backfill");
	const { clearCoverageCache } = require("@/lib/platform/telemetry/trace-rollups/coverage");
	const { getSignalSummary } = require("@/lib/platform/observability");
	const { getRequests } = require("@/lib/platform/request");
	const { getCostByApplication } = require("@/lib/platform/llm/cost");
	const { ClickHouseAdapter } = require("@/lib/platform/connectors/datasource/clickhouse/adapter");

	const adapter = new ClickHouseAdapter({
		type: "clickhouse",
		id: "builtin:cfg",
		isBuiltIn: true,
		settings: {},
		dbConfigId: "cfg",
		signals: ["traces"],
		name: "CH",
	});

	beforeAll(async () => {
		const url = new URL(URL_!);
		const base = { url: `${url.protocol}//${url.host}`, username: decodeURIComponent(url.username || "default"), password: decodeURIComponent(url.password) };
		const admin = createClient(base);
		await admin.command({ query: `DROP DATABASE IF EXISTS ${DB}` });
		await admin.command({ query: `CREATE DATABASE ${DB}` });
		await admin.close();
		client = createClient({ ...base, database: DB, clickhouse_settings: { date_time_input_format: "best_effort" } });
		for (const ddl of otelTableQueries()) await client.command({ query: ddl });
		for (const ddl of SPAN_ENVIRONMENT_COLUMN_QUERIES) await client.command({ query: ddl });
		// Before the migration: six days and today so far.
		await client.insert({ table: "otel_traces", values: spans(12_000, today - 6 * DAY, now - 120, 1), format: "JSONEachRow" });
		// The migration step, as it runs with the views turned on.
		const installed = await installOnDatabase((query: string, type: "query" | "exec") => (type === "exec" ? execSql(query) : runSql(query)), {
			SHIELD360_TRACE_ROLLUP_VIEWS: "on",
		});
		expect(installed.status).toBe("installed");
		// After it: the views fill these (timestamps from the next whole hour on,
		// so they fall in the live range), and a few late spans for old days.
		const live = Math.ceil((now + 1) / HOUR) * HOUR;
		await client.insert({ table: "otel_traces", values: spans(6_000, live, live + 30 * HOUR, 2), format: "JSONEachRow" });
		// The backfill, as the job runs it, "two days later" so today counts as ended.
		const run = (query: string, type: "query" | "exec") => (type === "exec" ? execSql(query) : runSql(query));
		const limits = { ...backfillLimits({}), daysPerRun: 20, graceSeconds: 1 };
		const result = await backfillTenant("cfg", run, { limits, now: (now + 2 * DAY) * 1000, deadline: Date.now() + 120_000 });
		expect(result.error).toBeUndefined();
		expect(result.mismatched).toBe(0);
		expect(result.days).toBeGreaterThanOrEqual(14);
		// Late arrivals for a backfilled day go through the views.
		await client.insert({ table: "otel_traces", values: spans(500, today - 3 * DAY, today - 2 * DAY, 3), format: "JSONEachRow" });
		// The daily table catches up on its next run.
		const again = await backfillTenant("cfg", run, { limits, now: (now + 2 * DAY) * 1000, deadline: Date.now() + 120_000 });
		expect(again.months).toBeGreaterThanOrEqual(1);
	}, 180_000);

	afterAll(async () => {
		if (client) {
			await client.command({ query: `DROP DATABASE IF EXISTS ${DB}` });
			await client.close();
		}
	});

	const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
	const windows = [
		{ name: "five and a half days, odd edges", start: today - 5 * DAY - 7 * HOUR - 1234, end: now + 20 * HOUR + 77 },
		{ name: "six days on whole hours", start: today - 6 * DAY + 3 * HOUR, end: today - 1 * HOUR },
		{ name: "three days around the migration", start: now - 2 * DAY - 59, end: now + 26 * HOUR + 5 },
	];
	const selections: { name: string; params: Partial<MetricParams> & Record<string, unknown> }[] = [
		{ name: "everything", params: { selectedConfig: {} } },
		{ name: "a model and an environment", params: { selectedConfig: { models: ["gpt-5", "claude-5"], environments: ["prod"] } } },
		{ name: "providers across attributes", params: { selectedConfig: { providers: ["openai", "cursor"] } } },
		{ name: "services and span names", params: { selectedConfig: { services: ["checkout"], spanNames: ["chat gpt-5", "retrieve"] } } },
		{ name: "errors", params: { selectedConfig: {}, statusCode: ["STATUS_CODE_ERROR", "Error", "ERROR"] } },
		{ name: "LLM operations only", params: { selectedConfig: { traceTypes: ["chat", "embeddings"] }, operationType: "llm" } },
		{ name: "custom field filter", params: { selectedConfig: { customFilters: [{ attributeType: "Field", key: "ServiceName", value: "search" }] } } },
	];

	async function both(read: () => Promise<any>): Promise<{ raw: any; rolled: any; usedRollups: boolean; sql: string }> {
		process.env.SHIELD360_TRACE_ROLLUPS = "off";
		const raw = await read();
		process.env.SHIELD360_TRACE_ROLLUPS = "on";
		clearCoverageCache();
		const before = queries.length;
		const rolled = await read();
		const usedRollups = queries.slice(before).some((q) => /shield360_trace_(rollup_1h|rollup_1d|index)\b/.test(q));
		delete process.env.SHIELD360_TRACE_ROLLUPS;
		return { raw, rolled, usedRollups, sql: queries.slice(before).join("\n") };
	}

	for (const window of windows) {
		for (const selection of selections) {
			const params = (): MetricParams =>
				({
					timeLimit: { start: iso(window.start), end: iso(window.end), type: "CUSTOM" },
					databaseConfigId: "cfg",
					...selection.params,
				}) as MetricParams;

			it(`summary chart: ${window.name}, ${selection.name}`, async () => {
				for (const timezone of ["UTC", "America/New_York"]) {
					const { raw, rolled, usedRollups, sql } = await both(() => getSignalSummary({ ...params(), timezone }, "traces"));
					expect(usedRollups).toBe(true);
					// Whole UTC days come from the daily table, but only for UTC buckets.
					expect(sql.includes("shield360_trace_rollup_1d")).toBe(timezone === "UTC");
					expect(rolled.err).toBeFalsy();
					expect(rolled.total).toBe(raw.total);
					expect(rolled.buckets.map((b: { label: string }) => b.label)).toEqual(raw.buckets.map((b: { label: string }) => b.label));
					expectRowsClose(raw.buckets, rolled.buckets);
				}
			});

			it(`list page and total: ${window.name}, ${selection.name}`, async () => {
				const { raw, rolled, usedRollups, sql } = await both(() => getRequests({ ...params(), limit: 25, offset: 0 }));
				expect(usedRollups).toBe(true);
				expect(sql).toMatch(/FROM s360_rollups_it\.shield360_trace_index/);
				expect(rolled.err).toBeFalsy();
				expect(rolled.total).toBe(raw.total);
				expect(rolled.records.map((r: { SpanId: string }) => r.SpanId)).toEqual(raw.records.map((r: { SpanId: string }) => r.SpanId));
				expect(rolled.nextCursor).toEqual(raw.nextCursor);
				if (raw.nextCursor) {
					const next = await both(() => getRequests({ ...params(), limit: 25, offset: 0, cursor: raw.nextCursor }));
					expect(next.rolled.records.map((r: { SpanId: string }) => r.SpanId)).toEqual(next.raw.records.map((r: { SpanId: string }) => r.SpanId));
				}
				const deep = await both(() => getRequests({ ...params(), limit: 25, offset: 200 }));
				expect(deep.rolled.records.map((r: { SpanId: string }) => r.SpanId)).toEqual(deep.raw.records.map((r: { SpanId: string }) => r.SpanId));
			});

			it(`aggregates and groups: ${window.name}, ${selection.name}`, async () => {
				const base = {
					signal: "traces",
					timeRange: { start: new Date(window.start * 1000), end: new Date(window.end * 1000) },
					aiSelector: false,
				};
				const { raw, rolled, usedRollups } = await both(() =>
					adapter.aggregateSpans({
						...base,
						filters: (selection.params.selectedConfig as Record<string, unknown>)?.models
							? [{ target: "attribute", scope: "span", key: "gen_ai.request.model", op: "in", value: (selection.params.selectedConfig as { models: string[] }).models }]
							: undefined,
						groupBy: ["gen_ai.request.model", "service.name"],
						aggregations: [
							{ fn: "count", as: "count" },
							{ fn: "sum", field: "gen_ai.usage.cost", as: "cost" },
							{ fn: "sum", field: "gen_ai.usage.total_tokens", as: "tokens" },
							{ fn: "avg", field: "duration", as: "avg_duration" },
							{ fn: "max", field: "duration", as: "max_duration" },
						],
					})
				);
				expect(usedRollups).toBe(true);
				expectRowsClose(raw.rows, rolled.rows);
			});
		}

		it(`Home's application count: ${window.name}`, async () => {
			const params = { timeLimit: { start: iso(window.start), end: iso(window.end), type: "CUSTOM" }, databaseConfigId: "cfg", selectedConfig: {} } as MetricParams;
			const { raw, rolled, usedRollups } = await both(() => getCostByApplication(params));
			expect(usedRollups).toBe(true);
			expectRowsClose((raw as { data: Record<string, unknown>[] }).data, (rolled as { data: Record<string, unknown>[] }).data);
		});

		// SHIELD: app cost (spend/app-cost.ts) — the Home Cost card's read.
		it(`app cost by app, customer, provider and model, and by day: ${window.name}`, async () => {
			const { readAppUsage, readAppDaily } = require("@/lib/platform/spend/app-cost");
			const appWindow = { start: new Date(window.start * 1000), end: new Date(window.end * 1000) };
			for (const options of [{}, { byCustomer: true }, { app: "checkout" }, { customer: "acme" }]) {
				const usage = await both(() => readAppUsage("cfg", appWindow, options));
				expect(usage.usedRollups).toBe(true);
				expectRowsClose(usage.raw, usage.rolled);
			}
			for (const zone of ["UTC", "America/New_York"]) {
				const daily = await both(() => readAppDaily("cfg", appWindow, { zone, byCustomer: true }));
				expect(daily.usedRollups).toBe(true);
				expectRowsClose(daily.raw, daily.rolled);
			}
		});

		it(`duration percentiles agree to t-digest accuracy: ${window.name}`, async () => {
			const { raw, rolled, usedRollups } = await both(() =>
				adapter.aggregateSpans({
					signal: "traces",
					timeRange: { start: new Date(window.start * 1000), end: new Date(window.end * 1000) },
					aiSelector: false,
					aggregations: [
						{ fn: "p50", field: "duration", as: "p50" },
						{ fn: "p95", field: "duration", as: "p95" },
					],
				})
			);
			expect(usedRollups).toBe(true);
			// Durations are spread over 0-5 s; both estimates land within 3% of the range.
			expect(Math.abs(Number(raw.rows[0].p50) - Number(rolled.rows[0].p50))).toBeLessThan(0.15);
			expect(Math.abs(Number(raw.rows[0].p95) - Number(rolled.rows[0].p95))).toBeLessThan(0.15);
		});
	}

	// ------------------------------------------------------------------
	// Production safety. These change the data, so they run last.

	const countRows = async (query: string) => Number(((await runSql(query)).data as { n?: unknown }[])[0]?.n ?? 0);
	const run = (query: string, type: "query" | "exec") => (type === "exec" ? execSql(query) : runSql(query));

	it("a broken view never fails the insert, nor writes the spans twice, with materialized_views_ignore_errors", async () => {
		await client.command({
			query: `CREATE MATERIALIZED VIEW broken_mv TO shield360_trace_rollup_state AS SELECT 'x' AS target, 'y' AS kind, today() AS day, now() AS value, now64(3) AS updated_at FROM otel_traces WHERE throwIf(SpanAttributes['explode'] = 'yes', 'view broken') = 0`,
		});
		const boom = spans(1, now - 3600, now - 3500, 77).map((row) => ({ ...row, SpanId: "boom-1", SpanAttributes: { ...row.SpanAttributes, explode: "yes" } }));
		// Without the setting the insert fails — after the span itself was written, so a retry would write it twice.
		await expect(client.insert({ table: "otel_traces", values: boom, format: "JSONEachRow" })).rejects.toThrow(/view broken/);
		expect(await countRows(`SELECT count() AS n FROM otel_traces WHERE SpanId = 'boom-1'`)).toBe(1);
		// With it — as the platform's write path and the bundled collector send it — the insert succeeds, once.
		const again = boom.map((row) => ({ ...row, SpanId: "boom-2" }));
		await client.insert({
			table: "otel_traces",
			values: again,
			format: "JSONEachRow",
			clickhouse_settings: { materialized_views_ignore_errors: 1, async_insert: 1, wait_for_async_insert: 1 },
		});
		expect(await countRows(`SELECT count() AS n FROM otel_traces WHERE SpanId = 'boom-2'`)).toBe(1);
		// The other views still ran for it.
		expect(await countRows(`SELECT count() AS n FROM shield360_trace_index WHERE SpanId = 'boom-2'`)).toBe(1);
		await client.command({ query: "DROP VIEW broken_mv SYNC" });
	});

	it("keeps NaN and infinity out of the rollups", async () => {
		const odd = spans(3, now - 7200, now - 7100, 78).map((row, i) => ({
			...row,
			SpanId: `odd-${i}`,
			SpanAttributes: { ...row.SpanAttributes, "gen_ai.usage.cost": ["nan", "inf", "-inf"][i], "gen_ai.usage.total_tokens": "1e999" },
		}));
		await client.insert({ table: "otel_traces", values: odd, format: "JSONEachRow" });
		const rows = (await runSql(`SELECT isFinite(sum(cost_sum)) AS a, isFinite(sum(tokens_total_f)) AS b FROM shield360_trace_rollup_1h`)).data as { a: number; b: number }[];
		expect(rows[0]).toEqual({ a: 1, b: 1 });
	});

	it("finds a day written twice (an orphaned rebuild), marks it stale so reads stop trusting it, and rebuilds it exactly", async () => {
		const day = today - 4 * DAY;
		const dayRows = `SELECT sum(span_count) AS n FROM shield360_trace_rollup_1h WHERE hour >= toDateTime(${day}, 'UTC') AND hour < toDateTime(${day + DAY}, 'UTC')`;
		const rawRows = `SELECT count() AS n FROM otel_traces WHERE Timestamp >= toDateTime(${day}, 'UTC') AND Timestamp < toDateTime(${day + DAY}, 'UTC')`;
		const raw = await countRows(rawRows);
		expect(await countRows(dayRows)).toBe(raw);
		// What an orphaned INSERT into a shared staging table, swapped in later, would leave: the day twice.
		await client.command({
			query: `INSERT INTO shield360_trace_rollup_1h SELECT * FROM shield360_trace_rollup_1h WHERE hour >= toDateTime(${day}, 'UTC') AND hour < toDateTime(${day + DAY}, 'UTC')`,
		});
		// And an abandoned staging table of an earlier run, which must not get swapped in.
		const abandoned = `shield360_trace_rollup_1h_stg_${now - 10 * 3600}_dead00`;
		await client.command({ query: `CREATE TABLE ${abandoned} AS shield360_trace_rollup_1h` });
		await client.command({ query: `INSERT INTO ${abandoned} SELECT * FROM shield360_trace_rollup_1h WHERE hour >= toDateTime(${day}, 'UTC') AND hour < toDateTime(${day + DAY}, 'UTC')` });
		expect(await countRows(dayRows)).toBe(2 * raw);

		const limits = { ...backfillLimits({}), daysPerRun: 20, graceSeconds: 1, reconcileEverySeconds: 1 };
		const result = await backfillTenant("cfg", run, { limits, now: (now + 2 * DAY + 2 * 3600) * 1000, deadline: Date.now() + 120_000 });
		expect(result.stale).toBeGreaterThanOrEqual(1);
		expect(result.mismatched).toBe(0);
		expect(await countRows(dayRows)).toBe(raw);
		expect(await countRows(`SELECT count() AS n FROM system.tables WHERE database = currentDatabase() AND name = '${abandoned}'`)).toBe(0);
		expect(await countRows(`SELECT count() AS n FROM system.tables WHERE database = currentDatabase() AND name LIKE '%_stg_%'`)).toBe(0);
	});

	it("never touches a customer's own ClickHouse", async () => {
		process.env.SHIELD360_TRACE_ROLLUP_VIEWS = "on";
		mockConfigById.mockResolvedValueOnce({ id: "cfg-customer", projectId: "p", host: "ch.customer.example", port: "8443", database: "theirs", username: "app" });
		const before = queries.length;
		expect(await installTraceRollups("cfg-customer")).toEqual({ status: "skipped", reason: "customer-owned" });
		expect(queries.length).toBe(before);
		delete process.env.SHIELD360_TRACE_ROLLUP_VIEWS;
	});

	it("drops its views when turned off (the kill switch); inserts and raw reads carry on", async () => {
		const removed = await installOnDatabase(run, {});
		expect(removed.status).toBe("removed");
		expect(await countRows(`SELECT count() AS n FROM system.tables WHERE database = currentDatabase() AND name LIKE 'shield360_trace_%_mv_%'`)).toBe(0);
		expect(await countRows("SELECT count() AS n FROM shield360_trace_rollup_state")).toBe(0);
		await client.insert({ table: "otel_traces", values: spans(10, now - 600, now - 500, 79), format: "JSONEachRow" });
	});

	it("reads otel_traces for a short window and for a filter the rollups do not hold", async () => {
		const short = { timeLimit: { start: iso(now - 20 * HOUR), end: iso(now) , type: "CUSTOM" }, databaseConfigId: "cfg", selectedConfig: {} } as MetricParams;
		const a = await both(() => getSignalSummary(short, "traces"));
		expect(a.usedRollups).toBe(false);
		const capped = { timeLimit: { start: iso(now - 5 * DAY), end: iso(now), type: "CUSTOM" }, databaseConfigId: "cfg", selectedConfig: { maxCost: 0.01 } } as MetricParams;
		const b = await both(() => getSignalSummary(capped, "traces"));
		expect(b.usedRollups).toBe(false);
		expect(b.rolled.total).toBe(b.raw.total);
	});
});
